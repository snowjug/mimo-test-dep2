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

export const OakAura: React.FC<{ mood: AuraMood }> = ({ mood }) => (
  <div className="ok-aura" aria-hidden>
    {MOODS.map((m) => (
      <div key={m} className={`ok-aura-mood ok-aura--${m}${m === mood ? ' is-on' : ''}`}>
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
