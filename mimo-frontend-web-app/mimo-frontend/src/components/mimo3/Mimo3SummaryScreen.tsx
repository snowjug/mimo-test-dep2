import React, { useEffect, useState } from 'react';
import { Check, ArrowDown, X } from '@phosphor-icons/react';
import { OakScreen, OakMark, OakSheet, OakSeamRun, icon } from './oak/OakShell';
import { Mimo3XmasSummary } from '../festive/christmas/screens/mimo3/Mimo3XmasSummary';

interface Mimo3SummaryScreenProps {
  isActive: boolean;
  onReset: () => void;
  jobData: {
    userName: string;
    fileName: string;
    pages: number;
    copies: number;
    mode: string;
  } | null;
  kioskId?: string | null;
  printCode?: string;
  /** Christmas theme: same countdown and report logic, festive presentation (the default look is unchanged). */
  christmas?: boolean;
}

const BACKEND_URL = 'https://api-upqxuj7evq-uc.a.run.app';
const DEMO_CODES = ['0000', '9999'];
const AUTO_RESET_SECONDS = 10;
// Labels shown on the default screen; `issue` is the value the backend already receives.
const REPORT_OPTIONS = [
  { issue: 'Paper Jam', label: 'Paper jam' },
  { issue: 'Poor Quality', label: 'Poor print quality' },
  { issue: 'Wrong Page Count', label: 'Wrong number of pages' },
  { issue: 'Did not print', label: 'Nothing printed' },
];

export const Mimo3SummaryScreen: React.FC<Mimo3SummaryScreenProps> = ({
  isActive,
  onReset,
  jobData,
  kioskId = 'SV-003',
  printCode,
  christmas = false,
}) => {
  const [countdown, setCountdown] = useState(AUTO_RESET_SECONDS);
  const [isReporting, setIsReporting] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);

  useEffect(() => {
    if (!isActive) {
      setCountdown(AUTO_RESET_SECONDS);
      setIsReporting(false);
      setReportSuccess(false);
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

  const handleReport = async (issue: string) => {
    if (!printCode || DEMO_CODES.includes(printCode)) {
      setReportSuccess(true);
      return;
    }
    try {
      await fetch(`${BACKEND_URL}/kiosk/report-problem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ printCode, kioskId, issue }),
      });
      setReportSuccess(true);
    } catch {
      setReportSuccess(true); // Don't block user
    }
  };

  if (!isActive) return null;

  if (christmas) {
    return (
      <Mimo3XmasSummary
        countdown={countdown}
        fileName={jobData?.fileName}
        sheets={(jobData?.pages || 1) * (jobData?.copies || 1)}
        isReporting={isReporting}
        reportSuccess={reportSuccess}
        onDone={onReset}
        onToggleReport={() => setIsReporting(!isReporting)}
        onReport={handleReport}
      />
    );
  }

  // ---- "Oak & Light" presentation (default theme) ----
  const sheets = (jobData?.pages || 1) * (jobData?.copies || 1);
  const firstName = String(jobData?.userName || '').trim().split(/\s+/)[0];
  const showName = Boolean(firstName) && !/^(customer|guest|mimo|user|demo)$/i.test(firstName) && !/^WA$/i.test(firstName);
  const isColour = /colou?r/i.test(jobData?.mode || '');

  return (
    <OakScreen>
      <OakMark />

      <section className="ok-done-copy">
        {showName && (
          <p className="ok-hello ok-in" style={{ '--d': '0.02s' } as React.CSSProperties}>
            Thanks, {firstName}!
          </p>
        )}
        <p className="ok-eyebrow ok-in" style={{ '--d': '0.05s' } as React.CSSProperties}>
          <span className="ok-tick">
            <Check {...icon(22)} weight="bold" />
          </span>
          Printed
        </p>
        <h2 className="ok-h1 ok-in" style={{ '--d': '0.12s' } as React.CSSProperties}>
          Collect your
          <br />
          pages
        </h2>
        <p className="ok-lead ok-in" style={{ '--d': '0.2s' } as React.CSSProperties}>
          From the slot below the screen.
          <span className="ok-bob">
            <ArrowDown {...icon(34)} weight="bold" />
          </span>
        </p>
        <p className="ok-file ok-in" style={{ '--d': '0.26s' } as React.CSSProperties}>
          <span>{jobData?.fileName || 'Your document'}</span>
          <span>
            {sheets} {sheets === 1 ? 'sheet' : 'sheets'} · {isColour ? 'Colour' : 'B&W'}
          </span>
        </p>
        <div className="ok-actions ok-in" style={{ '--d': '0.32s' } as React.CSSProperties}>
          <button onClick={onReset} id="summary-done-btn" className="ok-btn ok-btn--primary">
            Done
            <span className="ok-count" aria-label={`Returning to start in ${countdown} seconds`}>
              {countdown}
            </span>
            <span className="ok-btn-timer" style={{ '--dur': `${AUTO_RESET_SECONDS}s` } as React.CSSProperties} />
          </button>
          <button onClick={() => setIsReporting(!isReporting)} id="summary-report-btn" className="ok-linkbtn">
            Report a problem
          </button>
        </div>
      </section>

      <div className="ok-chute ok-chute--done" aria-hidden>
        <OakSheet colour={isColour} style={{ '--d': '0.9s' } as React.CSSProperties} />
        <OakSheet colour={isColour} style={{ '--d': '2.7s' } as React.CSSProperties} />
      </div>
      <OakSeamRun />

      {isReporting && (
        <div className="ok-glass ok-report" role="dialog" aria-label="Report a problem">
          <div className="ok-report-head">
            <h2>{reportSuccess ? 'Thank you' : 'What went wrong?'}</h2>
            <button onClick={() => setIsReporting(false)} className="ok-report-x" aria-label="Close">
              <X {...icon(34)} weight="bold" />
            </button>
          </div>
          {reportSuccess ? (
            <p className="ok-report-ok">
              <i>
                <Check {...icon(36)} weight="bold" />
              </i>
              We’ve let the MIMO team know. We’ll look into it.
            </p>
          ) : (
            <div className="ok-report-opts">
              {REPORT_OPTIONS.map((opt) => (
                <button key={opt.issue} onClick={() => handleReport(opt.issue)} className="ok-opt">
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </OakScreen>
  );
};
