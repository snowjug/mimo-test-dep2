import React from 'react';

/**
 * The real MIMO 3.0 output, drawn from the machine: walnut side pillars, a wood band that steps up on the right,
 * the dark slot with the printer's parts behind it, and the wood shelf the paper comes out over. Every corner is
 * rounded. Colour prints leave from the left half of the slot, black & white from the right half; the half that
 * is printing glows warm white and its rollers turn. Drawn once; only opacity and transforms animate.
 *
 * viewBox 1440 x 600. The paper exit (slot) is at y 272-352, the shelf at y 336-400.
 */
export const SlitFace: React.FC = () => (
  <svg className="ok-face" viewBox="0 0 1440 600" preserveAspectRatio="xMidYMid meet" aria-hidden>
    <defs>
      <clipPath id="okf-round">
        <rect x="0" y="0" width="1440" height="600" rx="44" />
      </clipPath>
      <linearGradient id="okf-body" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#2D2D30" />
        <stop offset="1" stopColor="#1E1E20" />
      </linearGradient>
      <linearGradient id="okf-wood-v" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#9C5626" />
        <stop offset="0.35" stopColor="#B4682F" />
        <stop offset="0.7" stopColor="#A75E2A" />
        <stop offset="1" stopColor="#8E4D21" />
      </linearGradient>
      <linearGradient id="okf-pillar" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#6E3A17" />
        <stop offset="0.45" stopColor="#A35C29" />
        <stop offset="1" stopColor="#7A421B" />
      </linearGradient>
      <linearGradient id="okf-shelf" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#D08A4C" />
        <stop offset="0.2" stopColor="#B8692F" />
        <stop offset="0.75" stopColor="#9B5425" />
        <stop offset="1" stopColor="#6E3916" />
      </linearGradient>
      <linearGradient id="okf-slot" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#030303" />
        <stop offset="0.55" stopColor="#0E0E10" />
        <stop offset="1" stopColor="#1A1A1C" />
      </linearGradient>
      <radialGradient id="okf-warm" cx="0.5" cy="0.75" r="0.6">
        <stop offset="0" stopColor="#FFF4E0" stopOpacity="0.95" />
        <stop offset="0.45" stopColor="#FFE2B8" stopOpacity="0.45" />
        <stop offset="1" stopColor="#FFD9A6" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="okf-spill" cx="0.5" cy="0" r="0.7">
        <stop offset="0" stopColor="#FFE7C2" stopOpacity="0.55" />
        <stop offset="1" stopColor="#FFE7C2" stopOpacity="0" />
      </radialGradient>
      {/* Wood grain: stretched noise tinted dark brown, laid over the base colour. */}
      <filter id="okf-grain-v" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.045 0.0035" numOctaves="2" seed="7" />
        <feColorMatrix values="0 0 0 0 0.22  0 0 0 0 0.10  0 0 0 0 0.03  2.6 0 0 0 -1.05" />
      </filter>
      <filter id="okf-grain-h" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.0035 0.09" numOctaves="2" seed="3" />
        <feColorMatrix values="0 0 0 0 0.24  0 0 0 0 0.11  0 0 0 0 0.03  2.6 0 0 0 -1.05" />
      </filter>
      <filter id="okf-soft" x="-10%" y="-60%" width="120%" height="220%">
        <feGaussianBlur stdDeviation="9" />
      </filter>
      <clipPath id="okf-band-top">
        <path d="M40 170 L430 170 Q470 170 503 148 L617 72 Q650 50 690 50 L1400 50 L1400 282 L40 282 Z" />
      </clipPath>
      <clipPath id="okf-band-bottom">
        <path d="M40 392 L1400 392 L1400 440 L690 440 Q650 440 617 462 L503 538 Q470 560 430 560 L40 560 Z" />
      </clipPath>
      <clipPath id="okf-shelf-clip">
        <rect x="18" y="336" width="1404" height="64" rx="16" />
      </clipPath>
      <clipPath id="okf-slot-clip">
        <rect x="72" y="272" width="1296" height="80" rx="14" />
      </clipPath>
    </defs>

    <g clipPath="url(#okf-round)">
      {/* Machine body */}
      <rect width="1440" height="600" fill="url(#okf-body)" />

      {/* Upper wood band, stepping up on the right */}
      <g clipPath="url(#okf-band-top)">
        <rect width="1440" height="600" fill="url(#okf-wood-v)" />
        <rect width="1440" height="600" filter="url(#okf-grain-v)" opacity="0.75" />
        <rect x="0" y="262" width="1440" height="20" fill="#000" opacity="0.28" />
      </g>
      <path d="M40 170 L430 170 Q470 170 503 148 L617 72 Q650 50 690 50 L1400 50" fill="none" stroke="#E0A06A" strokeOpacity="0.55" strokeWidth="3" strokeLinecap="round" />

      {/* Lower wood band */}
      <g clipPath="url(#okf-band-bottom)">
        <rect width="1440" height="600" fill="url(#okf-wood-v)" />
        <rect width="1440" height="600" filter="url(#okf-grain-v)" opacity="0.75" />
        <rect x="0" y="392" width="1440" height="34" fill="#000" opacity="0.35" />
      </g>

      {/* The slot: dark cavity with the printer's parts, lit warm white on the side that is printing */}
      <g clipPath="url(#okf-slot-clip)">
        <rect x="72" y="272" width="1296" height="80" fill="url(#okf-slot)" />
        <path d="M84 300 L120 330 L84 330 Z" fill="#7C7C80" opacity="0.55" />
        <path d="M1356 300 L1320 330 L1356 330 Z" fill="#7C7C80" opacity="0.55" />
        <path d="M232 330 L262 296 L276 296 L276 330 Z" fill="#6B3A18" opacity="0.8" />
        <rect x="300" y="296" width="380" height="34" rx="5" fill="#18181A" />
        <rect x="360" y="318" width="250" height="8" rx="4" fill="#3A3A3E" />
        <g className="okf-rollers">
          {[700, 726, 752, 778].map((x) => (
            <g key={x}>
              <rect x={x} y="300" width="20" height="30" rx="6" fill="#3B3B3F" />
              <rect className="okf-roll" x={x + 3} y="300" width="14" height="3" rx="1.5" fill="#8D8D93" />
            </g>
          ))}
        </g>
        <rect x="810" y="303" width="530" height="27" rx="4" fill="#141416" />
        <rect className="okf-glow okf-glow--colour" x="80" y="266" width="640" height="96" fill="url(#okf-warm)" />
        <rect className="okf-glow okf-glow--bw" x="720" y="266" width="640" height="96" fill="url(#okf-warm)" />
        <rect x="72" y="272" width="1296" height="14" fill="#000" opacity="0.55" />
      </g>

      {/* Side pillars */}
      {[0, 1396].map((x) => (
        <g key={x}>
          <rect x={x} y="0" width="44" height="600" fill="url(#okf-pillar)" />
          <rect x={x} y="0" width="44" height="600" filter="url(#okf-grain-v)" opacity="0.6" />
        </g>
      ))}
      <rect x="44" y="0" width="5" height="600" fill="#000" opacity="0.35" />
      <rect x="1391" y="0" width="5" height="600" fill="#000" opacity="0.35" />
      {/* Shelf in front of the slot and the pillars */}
      <rect x="40" y="398" width="1360" height="26" fill="#000" opacity="0.5" filter="url(#okf-soft)" />
      <g clipPath="url(#okf-shelf-clip)">
        <rect x="18" y="336" width="1404" height="64" fill="url(#okf-shelf)" />
        <rect x="18" y="336" width="1404" height="64" filter="url(#okf-grain-h)" opacity="0.7" />
        <rect x="18" y="336" width="1404" height="3" fill="#F2C08E" opacity="0.7" />
        <rect x="18" y="352" width="1404" height="2" fill="#5A2E10" opacity="0.35" />
        <ellipse className="okf-glow okf-glow--colour" cx="400" cy="336" rx="290" ry="40" fill="url(#okf-spill)" />
        <ellipse className="okf-glow okf-glow--bw" cx="1040" cy="336" rx="290" ry="40" fill="url(#okf-spill)" />
      </g>

    </g>
  </svg>
);
