import React, { useEffect, useState } from 'react';
import './oak.css';

/**
 * Building blocks of the MIMO 3.0 "Oak & Light" default UI (see oak.css for the design notes).
 * Everything here is presentation only; the screens keep their own logic.
 */

type CSSVars = React.CSSProperties & Record<`--${string}`, string | number>;

/** Props for a Phosphor icon sized in design pixels, so icons scale with the rest of the layout. */
export const icon = (n: number) => ({ size: '1em', style: { fontSize: `calc(var(--u) * ${n})` } });

/** Full-screen oak / linen surface every 3.0 default screen sits on. */
export const OakScreen: React.FC<{ className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>> = ({
  className = '',
  children,
  ...rest
}) => (
  <div className={`ok ${className}`} {...rest}>
    <div className="ok-stage">
      <div className="ok-bg" aria-hidden />
      {children}
    </div>
  </div>
);

/** The MIMO wordmark (top-left; the staff diagnostics hotspot sits over it). */
export const OakMark: React.FC<{ light?: boolean }> = ({ light }) => (
  <div className={`ok-mark${light ? ' ok-mark--light' : ''}`} aria-hidden>
    MIMO
    <i />
  </div>
);

export type OakSeamMode = 'breathe' | 'input' | 'progress' | 'calm';

/**
 * The warm-white light line in the seam along the right edge, like the LED strip between the cabinet's front
 * frame and its slats. breathe: idle. input: one segment per digit (level 0-4). progress: fills top to bottom
 * with a glowing head (progress 0-100). calm: slow sage breath for the error screen.
 */
export const OakSeam: React.FC<{ mode: OakSeamMode; level?: number; progress?: number }> = ({ mode, level = 0, progress = 0 }) => {
  if (mode === 'input') return <InputSeam level={level} />;

  if (mode === 'progress') {
    const p = Math.max(0, Math.min(100, progress)) / 100;
    return (
      <div className="ok-seam ok-seam--progress" style={{ '--p': p } as CSSVars} aria-hidden>
        <span className="ok-seam-glow" />
        <span className="ok-seam-groove">
          <span className="ok-seam-line" />
          <span className="ok-seam-fill" />
        </span>
        <span className="ok-seam-headwrap">
          <span className="ok-seam-head" />
        </span>
      </div>
    );
  }

  return (
    <div className={`ok-seam ok-seam--${mode}`} aria-hidden>
      <span className="ok-seam-glow" />
      <span className="ok-seam-groove">
        <span className="ok-seam-line" />
        {mode === 'breathe' && (
          <span className="ok-seam-runner">
            <span className="ok-seam-spark" />
          </span>
        )}
      </span>
    </div>
  );
};

/**
 * Code-entry seam: one segment of light per digit. The big glow layer stays mounted and only follows the level
 * with a transform transition; the per-digit flash is a small burst element re-mounted at the new segment, so a
 * key press never re-rasterises a large layer and every animation stays on the compositor.
 */
const InputSeam: React.FC<{ level: number }> = ({ level }) => {
  const lv = Math.max(0, Math.min(4, level));
  return (
    <div className={`ok-seam ok-seam--input${lv >= 4 ? ' is-ready' : ''}`} style={{ '--lv': Math.max(0.08, lv / 4) } as CSSVars} aria-hidden>
      <span className="ok-seam-glow" />
      {lv >= 4 && <span className="ok-seam-glow ok-seam-glow--ready" />}
      {lv > 0 && <span key={lv} className="ok-seam-burst" style={{ top: `${(lv - 0.5) * 25}%` }} />}
      <span className="ok-seam-groove">
        <span className="ok-seam-line" />
        {[0, 1, 2, 3].map((i) =>
          i < lv ? <span key={i} className="ok-seam-seg" style={{ top: `calc(${i * 25}% + var(--u) * 6)` }} /> : null,
        )}
      </span>
    </div>
  );
};

/** Summary screen: the light runs down the side seam, turns along the bottom edge and ends at the paper slot. */
export const OakSeamRun: React.FC = () => (
  <>
    <div className="ok-run" aria-hidden>
      <span className="ok-run-glow-v" />
      <span className="ok-run-glow-h" />
      <span className="ok-run-gv" />
      <span className="ok-run-gc" />
      <span className="ok-run-gh" />
      <span className="ok-run-lv" />
      <span className="ok-run-lc" />
      <span className="ok-run-lh" />
      <span className="ok-run-cometpath">
        <span className="ok-run-comet" />
      </span>
    </div>
    <div className="ok-pool" aria-hidden>
      <span />
    </div>
    <div className="ok-slot-mouth" aria-hidden />
  </>
);

const LINE_WIDTHS = ['92%', '100%', '84%', '96%', '70%'];

/** A sheet of paper with a title bar, an image block and text lines. */
export const OakSheet: React.FC<{ className?: string; colour?: boolean; style?: React.CSSProperties; children?: React.ReactNode }> = ({
  className = '',
  colour,
  style,
  children,
}) => (
  <div className={`ok-sheet${colour ? ' ok-sheet--colour' : ''} ${className}`} style={style} aria-hidden>
    <span className="ok-sheet-title" />
    <span className="ok-sheet-img" />
    <span className="ok-sheet-lines">
      {LINE_WIDTHS.map((w, i) => (
        <i key={i} style={{ width: w }} />
      ))}
    </span>
    {children}
  </div>
);

/** Wall clock that re-renders once a minute (never per frame). */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let iv: number | undefined;
    const first = window.setTimeout(() => {
      setNow(new Date());
      iv = window.setInterval(() => setNow(new Date()), 60000);
    }, 60000 - (Date.now() % 60000) + 50);
    return () => {
      window.clearTimeout(first);
      if (iv) window.clearInterval(iv);
    };
  }, []);
  return now;
}

export function splitTime(d: Date): { hm: string; period: string } {
  const s = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  const m = s.match(/^(\d{1,2}:\d{2})\s*(.*)$/);
  return m ? { hm: m[1], period: m[2].toLowerCase() } : { hm: s, period: '' };
}

export function formatDate(d: Date): string {
  return d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** Small clock for the welcome header. */
export const OakClock: React.FC = () => {
  const now = useMinuteClock();
  const { hm, period } = splitTime(now);
  return (
    <span className="ok-clock">
      {hm}
      {period && <small>{period}</small>}
    </span>
  );
};
