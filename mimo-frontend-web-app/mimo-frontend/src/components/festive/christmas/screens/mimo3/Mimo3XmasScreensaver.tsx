import React from 'react';
import heroPhoto from '../../../../../assets/christmas/mimo3-hero.jpg';
import { ChristmasSnow } from '../../ChristmasWelcome';
import { useMinuteClock, splitTime, formatDate } from '../../../../mimo3/oak/OakShell';
import './mimo3-xmas-saver.css';

interface Mimo3XmasScreensaverProps {
  isActive: boolean;
  onTap: () => void;
}

/** After a touch wake-up the browser may still send a click; eat it once so it never lands on the welcome screen. */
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

/** Clock in its own component so the once-a-minute update re-renders only these nodes. */
const SaverClock: React.FC = () => {
  const now = useMinuteClock();
  const { hm, period } = splitTime(now);
  const [h, m] = hm.split(':');
  return (
    <div className="x3s-clock">
      <div className="x3s-time">
        <span>{h}</span>
        <span className="x3s-colon">:</span>
        <span>{m}</span>
        {period && <span className="x3s-ampm">{period}</span>}
      </div>
      <div className="x3s-date">{formatDate(now)}</div>
    </div>
  );
};

/**
 * MIMO 3.0 Christmas screensaver ("Candlelight"): the candle-lit house photo (same CC0 photo as the other 3.0
 * Christmas screens) fills the screen and slowly drifts, the candles flicker, snow falls, a few gold sparkles
 * twinkle around the little house; a warm evening shade on the left carries the clock and "Tap to print".
 * Same tap handling as the default screensaver: the whole overlay is one tap target (touch-action: none), touch
 * wakes on pointerup so a slightly sliding finger still counts. Raspberry Pi budget: transform / opacity only.
 */
export const Mimo3XmasScreensaver: React.FC<Mimo3XmasScreensaverProps> = ({ isActive, onTap }) => {
  if (!isActive) return null;
  return (
    <div
      className="x3s"
      data-theme="christmas"
      role="button"
      aria-label="Screensaver. Tap to print"
      onClick={onTap}
      onPointerUp={(e) => {
        if (e.pointerType === 'mouse') return;
        swallowNextClick();
        onTap();
      }}
    >
      <div className="x3s-stage">
        <div className="x3s-bg" aria-hidden>
          <img className="x3s-photo" src={heroPhoto} alt="" draggable={false} />
          <span className="x3s-flame x3s-flame--a" />
          <span className="x3s-flame x3s-flame--b" />
          <span className="x3s-flame x3s-flame--c" />
          <span className="x3s-shade" />
          <span className="x3s-spark x3s-spark--a" />
          <span className="x3s-spark x3s-spark--b" />
          <span className="x3s-spark x3s-spark--c" />
        </div>

        <ChristmasSnow color="#FFF8EC" dense />

        <div className="x3s-mark" aria-hidden>
          MIMO
          <i />
        </div>

        <div className="x3s-copy">
          <div className="x3s-eyebrow">Merry Christmas</div>
          <SaverClock />
          <div className="x3s-cta">
            <span className="x3s-cta-dot" />
            Tap to print
          </div>
        </div>
      </div>
    </div>
  );
};
