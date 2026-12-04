import React from 'react';
import './aura.css';

/**
 * Gemini-style living glow along the bottom of the MIMO 3.0 screen. Three soft colour clouds drift and breathe
 * above a thin bright light line on the very bottom edge. Its colours follow what the screen is doing:
 *   calm     apricot / cream / sage   (screensaver, welcome, typing a code)
 *   print    warm gold                (printing)
 *   success  sage green / mint        (code accepted, printed)
 *   error    warm red / coral         (wrong code, print failed)
 * Every mood is a separate layer that cross-fades (opacity only); only the visible mood animates, so the Pi
 * runs at most 4 transform animations here. No blur / filter / blend modes; reduced-motion = static glow.
 */
export type AuraMood = 'calm' | 'print' | 'success' | 'error';
const MOODS: AuraMood[] = ['calm', 'print', 'success', 'error'];

/** One wavelength (1440 units) repeated twice, so sliding the 200%-wide SVG by -50% loops seamlessly. */
const WAVE = 'M0 100 Q 360 30 720 100 T 1440 100 T 2160 100 T 2880 100 V 200 H 0 Z';
const WAVE_FILL: Record<AuraMood, string> = {
  calm: 'url(#okWaveGrad)',
  print: 'url(#okWaveGrad)',
  success: 'url(#okWaveGold)',
  error: '#F0463C',
};

export const OakAura: React.FC<{ mood: AuraMood; low?: boolean; mid?: boolean }> = ({ mood, low, mid }) => (
  <div className={`ok-aura${low ? ' ok-aura--low' : ''}${mid ? ' ok-aura--mid' : ''}`} aria-hidden>
    <svg width="0" height="0" style={{ position: 'absolute' }}>
      <defs>
        <linearGradient id="okWaveGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="2880" y2="0">
          <stop offset="0" stopColor="#3D7BFF" />
          <stop offset="0.125" stopColor="#8E5CFF" />
          <stop offset="0.25" stopColor="#FF4FA3" />
          <stop offset="0.375" stopColor="#FF9A3D" />
          <stop offset="0.5" stopColor="#3D7BFF" />
          <stop offset="0.625" stopColor="#8E5CFF" />
          <stop offset="0.75" stopColor="#FF4FA3" />
          <stop offset="0.875" stopColor="#FF9A3D" />
          <stop offset="1" stopColor="#3D7BFF" />
        </linearGradient>
        <linearGradient id="okWaveGold" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="2880" y2="0">
          <stop offset="0" stopColor="#F2A93B" />
          <stop offset="0.25" stopColor="#FFD27A" />
          <stop offset="0.5" stopColor="#F2A93B" />
          <stop offset="0.75" stopColor="#FFD27A" />
          <stop offset="1" stopColor="#F2A93B" />
        </linearGradient>
      </defs>
    </svg>
    {MOODS.map((m) => (
      <div key={m} className={`ok-aura-mood ok-aura--${m}${m === mood ? ' is-on' : ''}`}>
        <div className="ok-waves">
          {['a', 'b', 'c'].map((w) => (
            <svg key={w} className={`ok-wave ok-wave--${w}`} viewBox="0 0 2880 200" preserveAspectRatio="none">
              <path d={WAVE} fill={WAVE_FILL[m]} />
            </svg>
          ))}
        </div>
        <span className="ok-aura-cloud ok-aura-cloud--a" />
        <span className="ok-aura-cloud ok-aura-cloud--b" />
        <span className="ok-aura-cloud ok-aura-cloud--c" />
        <span className="ok-aura-edge">
          <i />
        </span>
      </div>
    ))}
  </div>
);
