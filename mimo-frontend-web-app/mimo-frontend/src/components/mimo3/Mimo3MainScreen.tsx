import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CaretRight } from '@phosphor-icons/react';
import { OakScreen, OakMark, OakSeam, OakSheet, OakClock, icon } from './oak/OakShell';
import { oakSound } from './oak/oakSound';

interface Mimo3MainScreenProps {
  isActive: boolean;
  onNext: () => void;
  kioskId?: string | null;
  onOmTap?: () => void;
  onOpenScreensaver?: () => void;
  isOnline?: boolean;
}

// Fraction of the track the thumb must travel before the swipe counts (same feel as MIMO 1.0 / 2.0).
const UNLOCK_AT = 0.82;

type CSSVars = React.CSSProperties & Record<`--${string}`, string | number>;

/**
 * MIMO 3.0 (SV-003) welcome screen, "Oak & Light": oak and linen like the cabinet, a black-glass window where
 * sheets of paper float under a scanning line of light, the seam light breathing at the right edge, and the
 * same swipe-to-start interaction as MIMO 1.0 and 2.0. Pointer events cover touch, pen and mouse.
 *
 * While the finger moves, the thumb, the light fill and the hint are written straight to the DOM (transform /
 * opacity), so dragging never re-renders React; state changes only when the swipe starts, ends or unlocks.
 */
export const Mimo3MainScreen: React.FC<Mimo3MainScreenProps> = ({ isActive, onNext, isOnline = true }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const geo = useRef({ track: 0, thumb: 0, pad: 0 });
  const dragStart = useRef<{ pointerX: number; thumbX: number } | null>(null);
  const xRef = useRef(0);
  const unlockedRef = useRef(false);
  const [isUnlocked, setIsUnlocked] = useState(false);

  const maxTravel = () => Math.max(0, geo.current.track - geo.current.thumb - geo.current.pad * 2);

  const paint = useCallback((x: number) => {
    xRef.current = x;
    const { track, thumb, pad } = geo.current;
    const max = Math.max(0, track - thumb - pad * 2);
    if (thumbRef.current) {
      thumbRef.current.style.transform = `translate3d(${x}px,0,0)`;
      thumbRef.current.setAttribute('aria-valuenow', String(max > 0 ? Math.round((x / max) * 100) : 0));
    }
    if (fillRef.current) fillRef.current.style.transform = `translate3d(${x + thumb + pad * 2 - track}px,0,0)`;
    if (hintRef.current) hintRef.current.style.opacity = String(max > 0 ? Math.max(0, 1 - (x / max) * 1.6) : 1);
  }, []);

  // Reset the slider whenever the welcome screen is shown again.
  useEffect(() => {
    if (!isActive) return;
    xRef.current = 0;
    unlockedRef.current = false;
    dragStart.current = null;
    setIsUnlocked(false);
  }, [isActive]);

  // Track geometry in layout pixels (the kiosk canvas can be CSS-scaled).
  useEffect(() => {
    if (!isActive || !trackRef.current) return;
    const el = trackRef.current;
    const measure = () => {
      const th = thumbRef.current;
      geo.current = { track: el.clientWidth, thumb: th ? th.offsetWidth : 0, pad: th ? th.offsetLeft : 0 };
      paint(unlockedRef.current ? maxTravel() : xRef.current);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isActive, paint]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (unlockedRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    oakSound.grab();
    dragStart.current = { pointerX: e.clientX, thumbX: xRef.current };
    trackRef.current?.classList.add('is-dragging');
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart.current || unlockedRef.current) return;
    const track = trackRef.current;
    const scale = track && track.clientWidth ? track.getBoundingClientRect().width / track.clientWidth : 1;
    const delta = (e.clientX - dragStart.current.pointerX) / (scale || 1);
    paint(Math.min(maxTravel(), Math.max(0, dragStart.current.thumbX + delta)));
  };

  const finishDrag = () => {
    if (!dragStart.current || unlockedRef.current) return;
    dragStart.current = null;
    trackRef.current?.classList.remove('is-dragging');
    const max = maxTravel();
    if (max > 0 && xRef.current >= max * UNLOCK_AT) {
      unlockedRef.current = true;
      paint(max);
      setIsUnlocked(true);
      oakSound.unlock();
      window.setTimeout(onNext, 320);
    } else {
      paint(0);
    }
  };

  if (!isActive) return null;

  const d = (s: number) => ({ '--d': `${s}s` }) as CSSVars;

  return (
    <OakScreen>
      <OakMark />

      <div className="ok-top-right ok-in-fade" style={d(0.2)}>
        <OakClock />
        <span className={`ok-status${isOnline ? '' : ' is-off'}`}>
          <i />
          {isOnline ? 'Ready' : 'Offline'}
        </span>
      </div>

      <main className="ok-welcome-copy">
        <p className="ok-eyebrow ok-in" style={d(0.05)}>
          Self-service printing
        </p>
        <h1 className="ok-h1 ok-in" style={d(0.12)}>
          Print your
          <br />
          documents.
        </h1>
        <p className="ok-lead ok-in" style={d(0.2)}>
          Have your 4-digit print code ready.
        </p>

        <div
          ref={trackRef}
          className={`ok-swipe mimo3-swipe-track ok-in${isUnlocked ? ' is-unlocked' : ''}`}
          style={d(0.3)}
        >
          <div ref={fillRef} className="ok-swipe-fill" />
          <div ref={hintRef} className="ok-swipe-hint">
            Swipe to start
            <span className="ok-swipe-chev">
              <CaretRight {...icon(30)} weight="bold" />
            </span>
          </div>
          <div
            ref={thumbRef}
            role="slider"
            aria-label="Swipe to start"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            className="ok-swipe-thumb mimo3-swipe-thumb"
          >
            {isUnlocked ? <Check {...icon(44)} weight="bold" /> : <ArrowRight {...icon(42)} weight="bold" />}
          </div>
        </div>
      </main>

      <div className="ok-glass ok-window ok-in-fade" style={d(0.1)} aria-hidden>
        <span className="ok-window-pool" />
        <div className="ok-stack">
          <OakSheet style={{ '--x': 'calc(var(--u) * -70)', '--r': '-8deg', '--t': '8s', '--d': '-2s', '--k': 'ok-float' } as CSSVars} />
          <OakSheet colour style={{ '--x': 'calc(var(--u) * 64)', '--r': '6deg', '--t': '9s', '--d': '-5s', '--k': 'ok-float-b' } as CSSVars} />
          <OakSheet style={{ '--x': '0px', '--r': '-1deg', '--t': '7s', '--k': 'ok-float-c' } as CSSVars}>
            <span className="ok-scanwrap">
              <span className="ok-scan" />
            </span>
          </OakSheet>
        </div>
      </div>

      <footer className="ok-foot ok-in-fade" style={d(0.4)}>
        &copy; 2026 VisionPrintt
      </footer>

      <OakSeam mode="breathe" />
    </OakScreen>
  );
};
