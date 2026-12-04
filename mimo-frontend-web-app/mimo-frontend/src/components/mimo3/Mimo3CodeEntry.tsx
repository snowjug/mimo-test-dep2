import React, { useState, useEffect, useRef, useCallback, memo } from 'react';
import { ArrowLeft, ArrowRight, Backspace, CheckCircle, CircleNotch, WarningCircle } from '@phosphor-icons/react';
import { OakScreen, OakMark, OakSeam, icon } from './oak/OakShell';
import { oakSound } from './oak/oakSound';
import { Mimo3XmasCodeEntry } from '../festive/christmas/screens/mimo3/Mimo3XmasCodeEntry';

interface Mimo3CodeEntryProps {
  isActive: boolean;
  code: string;
  setCode: React.Dispatch<React.SetStateAction<string>>;
  onSuccess: () => Promise<void>;
  onBack: () => void;
  hasError?: boolean;
  /** 'ok' = code accepted (slots glow green), 'bad' = wrong code (slots flash red). */
  codeFx?: 'idle' | 'ok' | 'bad';
  kioskId?: string | null;
  /** Christmas theme: same state and handlers, festive presentation (the default look is unchanged). */
  christmas?: boolean;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/**
 * Default-theme keypad. Memoised with stable handlers, so a key press re-renders only the code slots and the
 * light line, never the twelve keys (it re-renders only when the Print key becomes ready or starts loading).
 */
const OakKeypad = memo(function OakKeypad({
  ready,
  loading,
  onKey,
  onSubmit,
}: {
  ready: boolean;
  loading: boolean;
  onKey: (val: string) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="ok-glass ok-pad ok-in-fade" style={{ '--d': '0.05s' } as React.CSSProperties}>
      {ready && <span className="ok-key-halo" aria-hidden />}
      <div className="ok-keys">
        {KEYS.map((k) => (
          <button key={k} onClick={() => onKey(k)} id={`keypad-btn-${k}`} className="ok-key">
            {k}
          </button>
        ))}

        <button onClick={() => onKey('del')} id="keypad-btn-del" aria-label="Delete last digit" className="ok-key ok-key--del">
          <Backspace {...icon(64)} weight="regular" />
        </button>

        <button onClick={() => onKey('0')} id="keypad-btn-0" className="ok-key">
          0
        </button>

        <button
          onClick={onSubmit}
          id="keypad-btn-submit"
          disabled={!ready}
          aria-label="Submit print code"
          className={`ok-key ok-key--go${ready ? ' is-ready' : ''}`}
        >
          {loading ? (
            <CircleNotch {...icon(56)} weight="bold" className="ok-spin" />
          ) : (
            <>
              Print
              <ArrowRight {...icon(40)} weight="bold" />
            </>
          )}
        </button>
      </div>
    </div>
  );
});

export const Mimo3CodeEntry: React.FC<Mimo3CodeEntryProps> = ({
  isActive,
  code,
  setCode,
  onSuccess,
  onBack,
  hasError,
  codeFx = 'idle',
  kioskId = 'SV-003',
  christmas = false,
}) => {
  const [isShaking, setIsShaking] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (hasError) {
      setIsShaking(true);
      const timer = setTimeout(() => setIsShaking(false), 500);
      return () => clearTimeout(timer);
    }
  }, [hasError]);

  const handleNumClick = (val: string) => {
    if (loading) return;
    if (val === 'del') oakSound.tap();
    else if (code.length < 4) oakSound.key();
    if (val === 'del') {
      setCode((prev) => prev.slice(0, -1));
    } else if (code.length < 4) {
      setCode((prev) => prev + val);
    }
  };

  const handleSubmit = async () => {
    if (code.length !== 4 || loading) return;
    oakSound.tap();
    try {
      setLoading(true);
      await onSuccess();
    } catch (err) {
      setIsShaking(true);
      setTimeout(() => setIsShaking(false), 500);
      setTimeout(() => setCode(''), 600);
    } finally {
      setLoading(false);
    }
  };

  // Stable references to the latest handlers for the memoised default keypad.
  const numRef = useRef(handleNumClick);
  numRef.current = handleNumClick;
  const submitRef = useRef(handleSubmit);
  submitRef.current = handleSubmit;
  const onKeyStable = useCallback((val: string) => numRef.current(val), []);
  const onSubmitStable = useCallback(() => {
    void submitRef.current();
  }, []);

  if (!isActive) return null;

  if (christmas) {
    return (
      <Mimo3XmasCodeEntry
        code={code}
        isShaking={isShaking}
        loading={loading}
        hasError={hasError}
        kioskId={kioskId}
        onKey={handleNumClick}
        onSubmit={handleSubmit}
        onBack={onBack}
      />
    );
  }

  const ready = code.length === 4 && !loading;

  return (
    <OakScreen>
      <OakMark />

      <section className="ok-code-copy">
        <p className="ok-eyebrow ok-in" style={{ '--d': '0.02s' } as React.CSSProperties}>
          Print code
        </p>
        <h2 className="ok-h1 ok-in" style={{ '--d': '0.08s' } as React.CSSProperties}>
          Enter your
          <br />
          print code
        </h2>
        <p className="ok-lead ok-in" style={{ '--d': '0.14s' } as React.CSSProperties}>
          Your code is on your phone, or on the MIMO website after payment.
        </p>

        <div className="ok-in" style={{ '--d': '0.2s' } as React.CSSProperties}>
          <div className={`ok-slots${isShaking ? ' is-shaking' : ''}${codeFx === 'ok' ? ' is-ok' : ''}${codeFx === 'bad' ? ' is-bad' : ''}`} aria-label={`${code.length} of 4 digits entered`}>
            {[0, 1, 2, 3].map((idx) => {
              const char = code[idx];
              const isCurrent = code.length === idx;
              return (
                <div key={idx} className={`ok-slot${char ? ' is-filled' : ''}${isCurrent ? ' is-current' : ''}`}>
                  {char ? (
                    <span key={char + idx} className="ok-digit">
                      {char}
                    </span>
                  ) : isCurrent ? (
                    <span className="ok-caret" />
                  ) : (
                    <span className="ok-dot" />
                  )}
                  <span className="ok-slot-bar" />
                </div>
              );
            })}
          </div>
        </div>

        {codeFx === 'ok' && (
          <p className="ok-code-error ok-code-ok" role="status">
            <CheckCircle {...icon(30)} weight="fill" />
            Code accepted. Starting your print…
          </p>
        )}
        {hasError && codeFx !== 'ok' && (
          <p className="ok-code-error" role="alert">
            <WarningCircle {...icon(30)} weight="bold" />
            That code didn’t work. Please check it and try again.
          </p>
        )}
      </section>

      <button
        onClick={onBack}
        id="code-entry-back-btn"
        aria-label="Back to main screen"
        className="ok-btn ok-btn--ghost ok-back ok-in-fade"
        style={{ '--d': '0.3s' } as React.CSSProperties}
      >
        <ArrowLeft {...icon(30)} weight="bold" />
        Back
      </button>

      <OakKeypad ready={ready} loading={loading} onKey={onKeyStable} onSubmit={onSubmitStable} />

      <OakSeam mode="input" level={code.length} />
    </OakScreen>
  );
};
