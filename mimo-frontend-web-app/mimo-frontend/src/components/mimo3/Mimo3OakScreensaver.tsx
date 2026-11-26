import React from 'react';
import { OakScreen, OakMark, OakSeam, useMinuteClock, splitTime, formatDate } from './oak/OakShell';

interface Mimo3OakScreensaverProps {
  isActive: boolean;
  onTap: () => void;
}

function swallowNextClick() {
  const swallow = (ev: Event) => {
    ev.stopPropagation();
    ev.preventDefault();
    done();
  };
  const timer = window.setTimeout(() => done(), 700);
  const done = () => {
    window.clearTimeout(timer);
    window.removeEventListener('click', swallow, true);
  };
  window.addEventListener('click', swallow, true);
}

/** Clock in its own component so the once-a-minute update re-renders only these few nodes. */
const SaverClock: React.FC = () => {
  const now = useMinuteClock();
  const { hm, period } = splitTime(now);
  const [h, m] = hm.split(':');
  return (
    <div className="ok-saver-clock ok-in-fade" style={{ '--d': '0.15s' } as React.CSSProperties}>
      <div className="ok-saver-time">
        <span>{h}</span>
        <span className="ok-saver-colon">:</span>
        <span>{m}</span>
        {period && <span className="ok-saver-ampm">{period}</span>}
      </div>
      <div className="ok-saver-date">{formatDate(now)}</div>
    </div>
  );
};

/**
 * MIMO 3.0 default screensaver, "Oak & Light": the screen goes dark like the machine's black glass inside its
 * oak frame, the light line in the seam breathes and a spark of light runs down it, a warm pool of light and
 * faint sheets of paper drift behind the clock.
 *
 * The whole overlay is one tap target (touch-action: none, so the browser never turns the touch into a scroll).
 * Mouse: reacts on `click`. Touch / pen: reacts on `pointerup`, so a finger that slides a little (which the
 * browser no longer reports as a click) still wakes the kiosk; the click the browser may send right after is
 * swallowed once, so the tap can never fall through as a "ghost click" onto the welcome screen.
 */
export const Mimo3OakScreensaver: React.FC<Mimo3OakScreensaverProps> = ({ isActive, onTap }) => {
  if (!isActive) return null;
  return (
    <OakScreen
      className="ok-saver"
      role="button"
      aria-label="Screensaver. Tap to print"
      onClick={onTap}
      onPointerUp={(e) => {
        if (e.pointerType === 'mouse') return;
        swallowNextClick();
        onTap();
      }}
    >
      <div className="ok-glass ok-saver-glass ok-in-fade">
        <span className="ok-saver-pool" />
        <span className="ok-sheen" />
        <span
          className="ok-ghost"
          style={{ left: '58%', top: '18%', width: 'calc(var(--u) * 250)', height: 'calc(var(--u) * 340)', '--r': '-9deg', '--t': '17s', '--k': 'ok-ghost' } as React.CSSProperties}
        />
        <span
          className="ok-ghost"
          style={{ left: '72%', top: '40%', width: 'calc(var(--u) * 300)', height: 'calc(var(--u) * 410)', '--r': '6deg', '--t': '21s', '--d': '-7s', '--k': 'ok-ghost-b' } as React.CSSProperties}
        />
        <span
          className="ok-ghost"
          style={{ left: '64%', top: '62%', width: 'calc(var(--u) * 200)', height: 'calc(var(--u) * 270)', '--r': '-3deg', '--t': '15s', '--d': '-4s', '--k': 'ok-ghost-c' } as React.CSSProperties}
        />
      </div>

      <OakMark light />
      <SaverClock />

      <div className="ok-saver-cta ok-in" style={{ '--d': '0.4s' } as React.CSSProperties}>
        <span className="ok-tapdot" />
        Tap to print
      </div>

      <OakSeam mode="breathe" />
    </OakScreen>
  );
};
