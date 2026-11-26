import React, { useEffect, useState } from 'react';
import { ArrowClockwise, HandHeart, Pause } from '@phosphor-icons/react';
import { OakScreen, OakMark, OakSheet, OakSeam, icon } from './oak/OakShell';
import { Mimo3XmasError } from '../festive/christmas/screens/mimo3/Mimo3XmasError';

interface Mimo3ErrorScreenProps {
  isActive: boolean;
  onReset: () => void;
  onRetry: () => void;
  errorMsg?: string;
  showRefundBanner?: boolean;
  jobData: {
    userName: string;
    fileName: string;
  } | null;
  kioskId?: string | null;
  /** Christmas theme: same countdown and handlers, festive presentation (the default look is unchanged). */
  christmas?: boolean;
}

const AUTO_RESET_SECONDS = 15;

/** Customer-facing wording for the error the printer / backend reported (no device or spooler jargon). */
function friendlyReason(msg?: string): string {
  const m = (msg || '').toLowerCase();
  if (/jam/.test(m)) return 'The printer reported a paper jam.';
  if (/timeout|timed out|reach the job|not able to reach/.test(m)) return 'The printer didn’t pick up your job in time.';
  if (/offline|not working/.test(m)) return 'This machine is offline right now.';
  if (/(paper|tray)/.test(m) && /(out|empty|low)/.test(m)) return 'The printer is out of paper.';
  if (/toner|ink|cartridge/.test(m)) return 'The printer needs attention from our team.';
  if (msg && msg.length <= 110 && !/\b(pi|cups|spool|spooler|http|exception|stack|errno)\b/i.test(msg)) return msg;
  return 'Something went wrong while printing your document.';
}

export const Mimo3ErrorScreen: React.FC<Mimo3ErrorScreenProps> = ({
  isActive,
  onReset,
  onRetry,
  errorMsg,
  showRefundBanner = false,
  jobData,
  kioskId = 'SV-003',
  christmas = false,
}) => {
  const [countdown, setCountdown] = useState(AUTO_RESET_SECONDS);
  const firstName = jobData?.userName?.split(' ')[0] || 'Customer';

  useEffect(() => {
    if (!isActive) {
      setCountdown(AUTO_RESET_SECONDS);
      return;
    }
    setCountdown(AUTO_RESET_SECONDS);
    const interval = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [isActive]);

  useEffect(() => {
    if (isActive && countdown === 0) {
      onReset();
    }
  }, [isActive, countdown, onReset]);

  if (!isActive) return null;

  if (christmas) {
    return (
      <Mimo3XmasError
        countdown={countdown}
        firstName={firstName}
        errorMsg={errorMsg}
        showRefundBanner={showRefundBanner}
        kioskId={kioskId}
        onRetry={onRetry}
        onHome={onReset}
      />
    );
  }

  // ---- "Oak & Light" presentation (default theme) ----
  const named = firstName && !/^customer$/i.test(firstName);

  return (
    <OakScreen>
      <OakMark />

      <section className="ok-err-copy">
        <p className="ok-eyebrow ok-in" style={{ '--d': '0.05s' } as React.CSSProperties}>
          {named ? `Sorry, ${firstName}` : 'Print not completed'}
        </p>
        <h2 className="ok-h1 ok-in" style={{ '--d': '0.12s' } as React.CSSProperties}>
          We couldn’t finish
          <br />
          your print.
        </h2>
        <p className="ok-lead ok-in" style={{ '--d': '0.18s' } as React.CSSProperties}>
          {friendlyReason(errorMsg)}
        </p>

        {showRefundBanner && (
          <div className="ok-refund ok-in" style={{ '--d': '0.24s' } as React.CSSProperties}>
            <i>
              <HandHeart {...icon(34)} weight="bold" />
            </i>
            <div>
              <strong>Your payment will be refunded</strong>
              <p>It goes back to your original payment method within 2–4 hours. You don’t need to do anything.</p>
            </div>
          </div>
        )}

        <div className="ok-actions ok-in" style={{ '--d': '0.3s' } as React.CSSProperties}>
          <button onClick={onRetry} id="error-retry-btn" className="ok-btn ok-btn--ink">
            <ArrowClockwise {...icon(34)} weight="bold" />
            Enter code again
          </button>
          <button onClick={onReset} id="error-home-btn" className="ok-btn ok-btn--ghost">
            Back to start
            <span className="ok-count" aria-label={`Returning to start in ${countdown} seconds`}>
              {countdown}
            </span>
            <span className="ok-btn-timer" style={{ '--dur': `${AUTO_RESET_SECONDS}s` } as React.CSSProperties} />
          </button>
        </div>
      </section>

      <div className="ok-glass ok-err-window ok-in-fade" aria-hidden>
        <OakSheet>
          <span className="ok-machine-cover" />
        </OakSheet>
        <span className="ok-err-badge">
          <Pause {...icon(52)} weight="fill" />
        </span>
      </div>

      <OakSeam mode="calm" />
    </OakScreen>
  );
};
