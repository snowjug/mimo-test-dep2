import React, { useEffect, useState, useRef, useCallback } from 'react';
import { OakScreen, OakMark, OakSeam } from './oak/OakShell';
import { Mimo3XmasPrinting } from '../festive/christmas/screens/mimo3/Mimo3XmasPrinting';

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
}

const BACKEND_URL = 'https://api-upqxuj7evq-uc.a.run.app';
const isDemoCode = (c?: string) => c === '0000' || c === '9999';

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
}) => {
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState('Initiating secure print spooler…');
  const [, setStage] = useState<'warmup' | 'spooling' | 'printing' | 'completed'>('warmup');

  const pollTimerRef = useRef<number | null>(null);
  const isCompletingRef = useRef(false);
  const piReachedRef = useRef(false);
  const startTimeRef = useRef(Date.now());

  // Safe print timeout (10 minutes) and 60s (+5s slack) Pi-pickup fallback
  const timeoutMs = 600000;
  const piPickupFallbackMs = 65000;

  const clearTimers = useCallback(() => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
  }, []);

  const finishJob = useCallback(() => {
    if (isCompletingRef.current) return;
    isCompletingRef.current = true;
    clearTimers();
    setProgress(100);
    setStage('completed');
    setStatusMsg('Document verified and printed successfully! ✅');
    setTimeout(() => {
      onComplete();
    }, 600);
  }, [clearTimers, onComplete]);

  // Demo Simulation runner (for 0000 and 9999)
  useEffect(() => {
    if (!isActive || !isDemoCode(printCode)) return;

    let current = 0;
    setStatusMsg('Simulating hardware print execution (Demo Mode)…');
    setStage('spooling');

    const interval = setInterval(() => {
      current += 5;
      if (current >= 100) {
        clearInterval(interval);
        finishJob();
      } else {
        setProgress(current);
        if (current > 30 && current < 70) {
          setStage('printing');
          setStatusMsg(`Printing sheet 1 of ${pages * copies}…`);
        } else if (current >= 70) {
          setStatusMsg('Completing final page ejection…');
        }
      }
    }, 150);

    return () => clearInterval(interval);
  }, [isActive, printCode, pages, copies, finishJob]);

  // Real backend polling (with safe 1200ms adaptive interval instead of 200ms)
  useEffect(() => {
    if (!isActive || isDemoCode(printCode) || !printCode) return;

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

        if (data.status === 'completed' || data.isPrinted === true) {
          finishJob();
          return;
        }

        if (data.status === 'failed') {
          clearTimers();
          if (onError) onError(data.printerStatus || 'Printer reported a hardware error during execution.');
          return;
        }

        if (data.status === 'printing') {
          setStage('printing');
          const completed = data.sheetsCompleted || 1;
          const total = data.totalSheets || (pages * copies) || 1;
          setStatusMsg(data.printerStatus || `Printing in progress (${completed}/${total} sheets)…`);
          const ratio = Math.min(85, Math.max(15, Math.round((completed / total) * 80) + 10));
          setProgress(ratio);
        } else if (data.status === 'paid') {
          setStage('spooling');
          setStatusMsg('Spooling job to printer…');
          setProgress(15);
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
  }, [isActive, printCode, pages, copies, clearTimers, finishJob, onError]);

  if (!isActive) return null;

  if (christmas) {
    return (
      <Mimo3XmasPrinting
        progress={progress}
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
  const pct = Math.max(0, Math.min(100, Math.round(progress)));
  const done = pct >= 100;
  const totalSheets = Math.max(1, pages * copies);
  // Real jobs report 10-85 % while sheets come out (see the polling above); the demo runs 0-100 %.
  const frac = done ? 1 : isDemoCode(printCode) ? pct / 100 : Math.max(0, Math.min(1, (pct - 10) / 80));
  const sheetsDone = done ? totalSheets : Math.min(totalSheets, Math.floor(frac * totalSheets + 1e-6));
  const currentSheet = Math.min(totalSheets, sheetsDone + 1);
  const isColour = colorMode === 'color';
  const firstName = (customerName || '').trim().split(/\s+/)[0];
  const greet = firstName && !/^customer$/i.test(firstName) ? `Hi ${firstName}` : 'Printing';
  const status = done ? 'Printed' : pct < 12 && sheetsDone === 0 ? 'Getting ready' : 'Printing';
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
            <dd>{done ? `${totalSheets} of ${totalSheets}` : `${currentSheet} of ${totalSheets}`}</dd>
          </div>
          <div>
            <dt>Print</dt>
            <dd>{isColour ? 'Colour' : 'Black & white'}</dd>
          </div>
        </dl>
      </section>

      <section className="ok-print-right ok-in" style={{ '--d': '0.08s' } as React.CSSProperties}>
        <div className="ok-pct" aria-label={`${pct} percent`}>
          <span key={pct} className="ok-pct-val">
            {pct}
          </span>
          <small>%</small>
        </div>
        <div className="ok-pbar" aria-hidden>
          <span className="ok-pbar-fill" style={{ transform: `scaleX(${Math.max(0.02, frac)})` }}>
            {!done && <i />}
          </span>
        </div>
        <p className="ok-print-status">{status}</p>
      </section>

      <OakSeam mode="progress" progress={pct} />
    </OakScreen>
  );
};
