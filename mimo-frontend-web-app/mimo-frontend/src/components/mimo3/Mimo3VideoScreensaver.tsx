import React, { useEffect, useRef } from 'react';
import { OakScreen } from './oak/OakShell';
import { swallowNextClick } from './oak/swallowNextClick';

interface Mimo3VideoScreensaverProps {
  src: string;
  playSound: boolean;
  onTap: () => void;
  /** The video cannot play here; the caller shows the built-in screensaver instead. */
  onError: () => void;
}

/** MIMO 3.0 screensaver with the admin's own video: full screen, looping, one big tap target. */
export const Mimo3VideoScreensaver: React.FC<Mimo3VideoScreensaverProps> = ({ src, playSound, onTap, onError }) => {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.src = src; // set here, not in JSX: the cleanup below removes it
    video.muted = !playSound;
    video.play().catch(() => {
      // Browsers may block sound before the first touch: play silently instead.
      video.muted = true;
      video.play().catch(() => undefined);
    });
    return () => {
      // Release the decoder's memory straight away (the Pi has 1 GB).
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [src, playSound]);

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
      <video ref={videoRef} className="ok-saver-video" loop playsInline preload="auto" onError={onError} />
      <div className="ok-saver-cta ok-saver-cta--video">
        <span className="ok-tapdot" />
        Tap to print
      </div>
    </OakScreen>
  );
};
