import React, { useEffect, useState, useRef, useCallback } from 'react';
import { OakScreen, OakMark, OakSeam } from './oak/OakShell';
import { Mimo3XmasPrinting } from '../festive/christmas/screens/mimo3/Mimo3XmasPrinting';
import { TIMING, DROP_MS, exitTimes, laneState, sheetsOut, type LaneTiming } from './oak/sheetTimeline';

interface Mimo3PrintingScreenProps {
  isActive: boolean;
  pages?: number;
  copies?: number;
  printCode?: string;
  colorMode?: 'color' | 'bw';
  kioskId?: string | null;
  statusTitle?: string;
  statusSub?: string;
  /** Customer's name, greeted on the default (Oak & Light) printing screen. */
  customerName?: string;
  onComplete: () => void;
  onError?: (errorMsg?: string) => void;
  /** Christmas theme: same print logic, festive presentation (the default look is unchanged). */
  christmas?: boolean;
  /** Exact physical sheets per printer (colour: left of the slit, B&W: right). Both 0 = use pages x copies. */
  colourSheets?: number;
  bwSheets?: number;
  /** The B&W part prints double-sided (slower per sheet). */
  bwDoubleSided?: boolean;
}

/** Pile offsets so landed sheets look hand-stacked, not perfectly aligned. */
const PILE_TILT = [-1.4, 0.9, -0.5, 1.2, -1.0, 0.4];
const PILE_SHIFT = [0, 3, -2, 4, -3, 1];
/** Where the pile sits, as a share of the sheet height below the slit. */
const PILE_Y = 58;
/** Most pile sheets drawn (the counter shows the exact number). */
const PILE_MAX = 14;
const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

const BACKEND_URL = 'https://api-upqxuj7evq-uc.a.run.app';
const isDemoCode = (c?: string) => c === '0000' || c === '9999';

/** Counts smoothly from the shown number to the new one (eased, ~0.7 s) instead of jumping. Writes to the DOM. */
const CountUp: React.FC<{ value: number; className?: string }> = ({ value, className }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  useEffect(() => {
    const from = shown.current;
    const to = value;
    if (from === to) {
      if (ref.current) ref.current.textContent = String(to);
      return;
    }
    const t0 = performance.now();
    const dur = 700;
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - k, 3);
      const v = Math.round(from + (to - from) * eased);
      shown.current = v;
      if (ref.current) ref.current.textContent = String(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span ref={ref} className={className}>{shown.current}</span>;
};

/** The printed page: a heading bar, an image block (in colour for colour jobs) and text lines. */
const PaperFace: React.FC<{ colour: boolean }> = ({ colour }) => (
  <>
    <span className="ok-pp-title" />
    <span className={`ok-pp-img${colour ? ' is-colour' : ''}`} />
    <span className="ok-pp-line" style={{ width: '92%' }} />
    <span className="ok-pp-line" style={{ width: '84%' }} />
    <span className="ok-pp-line" style={{ width: '88%' }} />
    <span className="ok-pp-line" style={{ width: '60%' }} />
  </>
);

export const Mimo3PrintingScreen: React.FC<Mimo3PrintingScreenProps> = ({
  isActive,
  pages = 1,
  copies = 1,
  printCode,
  colorMode = 'bw',
  kioskId = 'SV-003',
  statusTitle,
  customerName,
  onComplete,
  onError,
  christmas = false,
  colourSheets = 0,
  bwSheets = 0,
  bwDoubleSided = false,
}) => {
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState('Initiating secure print spooler…');
  const [, setStage] = useState<'warmup' | 'spooling' | 'printing' | 'completed'>('warmup');
  // Printer timeline: `anchor` = wall-clock ms when the printer accepted the job (sentToPrinterAt);
  // `confirmedAt` = ms after the anchor when the printer reported the job physically finished.
  const [anchor, setAnchor] = useState<number | null>(null);
  const [confirmedAt, setConfirmedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const pollTimerRef = useRef<number | null>(null);
  const isCompletingRef = useRef(false);
  const piReachedRef = useRef(false);
  const startTimeRef = useRef(Date.now());
  const anchorRef = useRef<number | null>(null);

  // Safe print timeout (10 minutes) and 60s (+5s slack) Pi-pickup fallback
  const timeoutMs = 600000;
  const piPickupFallbackMs = 65000;

  // Exact sheets per side of the slit.
  const demo = isDemoCode(printCode);
  const fallbackTotal = Math.max(1, pages * copies);
  const known = colourSheets + bwSheets > 0;
  const cCount = known ? colourSheets : colorMode === 'color' ? fallbackTotal : 0;
  const bCount = known ? bwSheets : colorMode === 'color' ? 0 : fallbackTotal;
  const totalSheets = Math.max(1, cCount + bCount);
  const cTiming: LaneTiming = demo ? TIMING.demo : TIMING.colour;
  const bTiming: LaneTiming = demo ? TIMING.demo : bwDoubleSided ? TIMING.bwDuplex : TIMING.bw;

  const clearTimers = useCallback(() => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
  }, []);

  const startTimeline = useCallback((at: number) => {
    if (anchorRef.current !== null) return;
    anchorRef.current = at;
    setAnchor(at);
  }, []);

  const finishJob = useCallback(() => {
    if (isCompletingRef.current) return;
    isCompletingRef.current = true;
    clearTimers();
    setProgress(100);
    setStage('completed');
    setStatusMsg('Document verified and printed successfully! ✅');
    // Leave the finished pile on screen for a moment before the summary.
    setTimeout(() => {
      onComplete();
    }, 1400);
  }, [clearTimers, onComplete]);

  // New job: reset the timeline.
  useEffect(() => {
    if (!isActive) return;
    anchorRef.current = null;
    setAnchor(null);
    setConfirmedAt(null);
    setNow(Date.now());
  }, [isActive, printCode]);

  // Demo (0000 / 9999): a short run of the same timeline; the "printer" confirms when the last sheet is out.
  useEffect(() => {
    if (!isActive || !demo) return;
    isCompletingRef.current = false;
    setProgress(0);
    setStatusMsg('Simulating hardware print execution (Demo Mode)…');
    setStage('printing');
    const at = Date.now() + 500;
    anchorRef.current = at;
    setAnchor(at);
    const lastC = cCount ? cTiming.first + (cCount - 1) * cTiming.every : 0;
    const lastB = bCount ? bTiming.first + (bCount - 1) * bTiming.every : 0;
    setConfirmedAt(Math.max(lastC, lastB));
  }, [isActive, demo, printCode, cCount, bCount, cTiming, bTiming]);

  // Real backend polling
  useEffect(() => {
    if (!isActive || demo || !printCode) return;

    isCompletingRef.current = false;
    piReachedRef.current = false;
    startTimeRef.current = Date.now();
    setProgress(10);
    setStatusMsg('Warming up printer & rasterizing document…');
    setStage('warmup');

    const pollStatus = async () => {
      const elapsedMs = Date.now() - startTimeRef.current;
      if (!piReachedRef.current && elapsedMs >= piPickupFallbackMs) {
        clearTimers();
        if (onError) onError('Print job failed: Pi is not able to reach the job (timeout after 60s).');
        return;
      }
      if (elapsedMs >= timeoutMs) {
        clearTimers();
        if (onError) onError('Print timed out. Your job was not completed. Please contact support.');
        return;
      }

      try {
        const res = await fetch(
          `${BACKEND_URL}/kiosk/job-status?printCode=${encodeURIComponent(printCode)}`,
          { cache: 'no-store' }
        );
        if (!res.ok) throw new Error('Status poll failed');
        const data = await res.json();

        if (
          data.piReceivedAt ||
          data.sentToPrinterAt ||
          Number(data.sheetsCompleted) > 0 ||
          data.status === 'completed' ||
          data.isPrinted === true
        ) {
          piReachedRef.current = true;
        }

        // The printer accepted the job: sheets are timed from this moment. Use the Pi's own timestamp when the
        // clocks agree; otherwise (or on an older backend) the moment we first see it.
        if (data.sentToPrinterAt) {
          const sent = Date.parse(data.sentToPrinterAt);
          const t = Date.now();
          startTimeline(Number.isFinite(sent) && Math.abs(t - sent) < 120000 ? Math.min(sent, t) : t);
        }

        if (data.status === 'completed' || data.isPrinted === true) {
          // The printer confirmed: let any sheet not yet shown come out, then finish (see the effect below).
          const t = Date.now();
          startTimeline(t);
          setConfirmedAt(t - (anchorRef.current ?? t));
          setStage('printing');
          clearTimers();
          return;
        }

        if (data.status === 'failed') {
          clearTimers();
          if (onError) onError(data.printerStatus || 'Printer reported a hardware error during execution.');
          return;
        }

        if (data.status === 'printing') {
          setStage('printing');
          setStatusMsg(data.printerStatus || 'Printing in progress…');
          setProgress((p) => Math.max(p, 12));
          // Older backend without stage timestamps: start the timeline when the Pi takes the job.
          if (!('sentToPrinterAt' in data)) startTimeline(Date.now());
        } else if (data.status === 'paid') {
          setStage('spooling');
          setStatusMsg('Spooling job to printer…');
        }

        pollTimerRef.current = window.setTimeout(pollStatus, 1200);
      } catch {
        pollTimerRef.current = window.setTimeout(pollStatus, 2000);
      }
    };

    pollTimerRef.current = window.setTimeout(pollStatus, 1000);

    return () => {
      clearTimers();
    };
  }, [isActive, demo, printCode, clearTimers, onError, startTimeline]);

  // Sheet positions for this moment.
  const confirmed = confirmedAt !== null;
  const t = anchor === null ? -Infinity : now - anchor;
  const cExits = exitTimes(cCount, cTiming, confirmedAt);
  const bExits = exitTimes(bCount, bTiming, confirmedAt);
  const lastExit = Math.max(cExits[cExits.length - 1] ?? 0, bExits[bExits.length - 1] ?? 0);
  const endAt = lastExit + DROP_MS + 300;
  const finishedOnScreen = progress >= 100;

  // Frame clock: runs while sheets can move (about 30 updates a second is smooth and light on the Pi).
  useEffect(() => {
    if (!isActive || christmas || finishedOnScreen) return;
    let raf = 0;
    let last = 0;
    const loop = (ts: number) => {
      if (ts - last >= 32) {
        last = ts;
        setNow(Date.now());
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isActive, christmas, finishedOnScreen]);

  // Finish once the printer confirmed and the last sheet has landed.
  useEffect(() => {
    if (confirmed && anchor !== null && t >= endAt) finishJob();
  }, [confirmed, anchor, t, endAt, finishJob]);

  if (!isActive) return null;

  if (christmas) {
    // The festive screen keeps its own progress bar: give it the same timeline-derived percentage.
    const xmasPct = progress >= 100 ? 100 : anchor === null ? progress : Math.min(95, 15 + 80 * Math.max(0, t) / Math.max(1, endAt));
    return (
      <Mimo3XmasPrinting
        progress={xmasPct}
        statusMsg={statusMsg}
        statusTitle={statusTitle}
        pages={pages}
        copies={copies}
        printCode={printCode}
        colorMode={colorMode}
        kioskId={kioskId}
      />
    );
  }

  // ---- "Oak & Light" presentation (default theme) ----
  const cState = laneState(t, cExits, cTiming, confirmed || demo);
  const bState = laneState(t, bExits, bTiming, confirmed || demo);
  const out = sheetsOut(t, cExits, confirmed || demo) + sheetsOut(t, bExits, confirmed || demo);
  // Percentage follows the printer's clock; it waits at 95 % until the printer confirms.
  const timePct = anchor === null ? progress : 15 + 80 * Math.min(1, Math.max(0, t) / Math.max(1, endAt));
  const pct = finishedOnScreen ? 100 : Math.round(Math.min(confirmed ? 99 : 95, Math.max(progress, timePct)));
  const done = pct >= 100;
  const shownOut = done ? totalSheets : out;
  const currentSheet = Math.min(totalSheets, shownOut + (done ? 0 : 1));
  // The side of the slit that is printing right now glows; both lanes can be in one order.
  const cBusy = cCount > 0 && (cState.emerging !== null || cState.dropping !== null || cState.landed < cCount);
  const bBusy = bCount > 0 && (bState.emerging !== null || bState.dropping !== null || bState.landed < bCount);
  const activeSide = cBusy && (!bBusy || (cState.emerging && !bState.emerging)) ? 'is-colour' : bBusy ? 'is-bw' : cCount ? 'is-colour' : 'is-bw';
  const printLabel = cCount && bCount ? 'Colour + B&W' : cCount ? 'Colour' : 'Black & white';
  const firstName = (customerName || '').trim().split(/\s+/)[0];
  const greet = firstName && !/^customer$/i.test(firstName) ? `Hey ${firstName}` : 'Printing';
  const status = done ? 'Printed' : anchor === null || t < 0 || (shownOut === 0 && !cState.emerging && !bState.emerging) ? 'Getting ready' : 'Printing';

  const renderLane = (side: 'colour' | 'bw', count: number, state: ReturnType<typeof laneState>) => {
    if (count <= 0) return null;
    const colour = side === 'colour';
    const landed = done ? count : state.landed;
    const pileFrom = Math.max(0, landed - PILE_MAX);
    const pile = [];
    for (let i = pileFrom; i < landed; i++) {
      const k = i - pileFrom;
      pile.push(
        <div
          key={`p-${i}`}
          className="ok-pp-sheet ok-pp-sheet--pile"
          style={{
            transform: `translate3d(calc(var(--u) * ${PILE_SHIFT[i % 6]}), calc(${PILE_Y}% - var(--u) * ${k * 4}), 0) rotate(${PILE_TILT[i % 6]}deg)`,
          }}
        >
          <PaperFace colour={colour} />
        </div>
      );
    }
    const moving: React.ReactNode[] = [];
    if (!done && state.dropping) {
      const k = easeInOut(Math.min(1, state.dropping.frac));
      const i = state.dropping.index;
      const target = Math.min(landed, PILE_MAX) * 4;
      moving.push(
        <div
          key={`m-${i}`}
          className="ok-pp-sheet ok-pp-sheet--moving"
          style={{
            transform: `translate3d(calc(var(--u) * ${PILE_SHIFT[i % 6] * k}), calc(${PILE_Y * k}% - var(--u) * ${target * k}), 0) rotate(${PILE_TILT[i % 6] * k}deg)`,
          }}
        >
          <PaperFace colour={colour} />
        </div>
      );
    }
    if (!done && state.emerging) {
      const f = Math.max(0, Math.min(1, state.emerging.frac));
      moving.push(
        <div
          key={`m-${state.emerging.index}`}
          className="ok-pp-sheet ok-pp-sheet--moving"
          style={{ transform: `translate3d(0, ${(f - 1) * 100}%, 0)` }}
        >
          <PaperFace colour={colour} />
        </div>
      );
    }
    return (
      <div className={`ok-slit-lane ok-slit-lane--${side}`}>
        {pile}
        {moving}
      </div>
    );
  };

  return (
    <OakScreen data-progress={pct}>
      <OakMark />

      <section className="ok-print-copy" aria-live="polite">
        <p className={`${greet === 'Printing' ? 'ok-hello ok-hello--plain' : 'ok-hello'} ok-in`} style={{ '--d': '0.02s' } as React.CSSProperties}>
          {greet}
        </p>
        <dl className="ok-print-facts ok-in" style={{ '--d': '0.12s' } as React.CSSProperties}>
          <div>
            <dt>Sheets</dt>
            <dd>{`${currentSheet} of ${totalSheets}`}</dd>
          </div>
          <div>
            <dt>Print</dt>
            <dd>{printLabel}</dd>
          </div>
        </dl>
      </section>

      {/* The real MIMO 3.0 output: one wide walnut slit lit warm white from inside. Colour prints come out of the
          left half, black & white out of the right half. Every real sheet comes out when the printer pushes it out
          (timed from the printer, see sheetTimeline.ts) and lands on the pile below. */}
      <div
        className={`ok-slit ${activeSide}${done ? ' is-done' : ''} ok-in-fade`}
        style={{ '--d': '0.1s' } as React.CSSProperties}
        aria-hidden
      >
        <div className="ok-slit-frame">
          <div className="ok-slit-opening">
            <span className="ok-slit-glow ok-slit-glow--colour" />
            <span className="ok-slit-glow ok-slit-glow--bw" />
          </div>
        </div>
        <span className="ok-slit-spill" />
        <div className="ok-slit-out">
          {renderLane('colour', cCount, cState)}
          {renderLane('bw', bCount, bState)}
        </div>
      </div>

      <section className="ok-print-right ok-in" style={{ '--d': '0.08s' } as React.CSSProperties}>
        <div className="ok-pct" aria-label={`${pct} percent`}>
          <CountUp value={pct} className="ok-pct-val" />
          <small>%</small>
        </div>
        <p className="ok-print-status">{status}</p>
      </section>

      <OakSeam mode="progress" progress={pct} />
    </OakScreen>
  );
};
