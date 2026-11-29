import React, { useEffect, useCallback } from 'react';

interface CV001PrintFailedScreenProps {
  isActive: boolean;
  onReset: () => void;
}

const CLEAN_PLATE = '/cv001-print-failed-clean.png';

// Preload the plate into browser cache so it renders instantaneously
if (typeof window !== 'undefined') {
  const preloadImg = new Image();
  preloadImg.src = CLEAN_PLATE;
}

export const CV001PrintFailedScreen: React.FC<CV001PrintFailedScreenProps> = ({
  isActive,
  onReset,
}) => {
  const handleGoBack = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(50);
      } catch { }
    }
    onReset();
  }, [onReset]);


  // Keyboard accessibility (Enter, Space, Escape, Backspace trigger GO BACK)
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        handleGoBack();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, handleGoBack]);

  if (!isActive) return null;

  return (
    <div
      className="screen visible"
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        userSelect: 'none',
        overflow: 'hidden',
        backgroundColor: '#FAF4E8',
        width: '1440px',
        height: '810px',
      }}
    >
      {/* 1440x810 Centered Canvas matching MIMO 1.0 Master Coordinates */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: '1440px',
          height: '810px',
          transform: 'translate(-50%, -50%)',
          userSelect: 'none',
          overflow: 'hidden',
        }}
      >
        {/* Approved CV-001 Print Failed Master Plate */}
        <img
          src={CLEAN_PLATE}
          alt="Print Failed"
          draggable={false}
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            inset: 0,
            display: 'block',
            width: '1440px',
            height: '810px',
            userSelect: 'none',
          }}
        />

        {/* Interactive "GO BACK" Pill Button with Tactile Feedback */}
        <button
          type="button"
          onClick={handleGoBack}
          className="active:scale-95"
          style={{
            position: 'absolute',
            zIndex: 20,
            left: '720px',
            top: '648px',
            transform: 'translate(-50%, -50%)',
            width: '338px',
            height: '78px',
            paddingLeft: '10px',
            paddingRight: '28px',
            display: 'flex',
            alignItems: 'center',
            borderRadius: '9999px',
            backgroundColor: '#FAF5EE',
            border: '1px solid rgba(232, 222, 200, 0.9)',
            boxShadow: '0 4px 16px rgba(80, 50, 30, 0.08)',
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
          aria-label="Go Back to Home"
        >
          {/* Left Dark Circle with Right Arrow */}
          <div
            style={{
              display: 'flex',
              height: '58px',
              width: '58px',
              flexShrink: 0,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '9999px',
              backgroundColor: '#26221F',
              color: '#FFFFFF',
              boxShadow: '0 2px 6px rgba(0,0,0,0.2)',
            }}
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="5" y1="12" x2="19" y2="12" />
              <polyline points="13 6 19 12 13 18" />
            </svg>
          </div>

          {/* "GO BACK" Typography matching master reference */}
          <span
            style={{
              flex: 1,
              textAlign: 'center',
              fontFamily: "'Plus Jakarta Sans', sans-serif",
              fontSize: '18px',
              fontWeight: 700,
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: '#26221F',
            }}
          >
            GO BACK
          </span>
        </button>
      </div>
    </div>
  );
};
