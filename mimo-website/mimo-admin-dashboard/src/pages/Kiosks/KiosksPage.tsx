import React, { useState } from 'react';
import { Printer, Wifi, WifiOff, Loader2, PackagePlus, Droplets, Power, Sparkles, Eye, EyeOff, Tv, RotateCcw } from 'lucide-react';
import api from '../../api';
import { useRange } from '../../context/RangeContext';
import { useLiveQuery, errorMessage } from '../../hooks/useLiveQuery';
import { insights } from '../../services/insights.service';
import { DateRangePicker } from '../../components/ui/DateRangePicker';
import { LiveIndicator } from '../../components/ui/LiveIndicator';
import { ErrorBanner } from '../../components/insights/InsightBits';
import { LevelBar } from '../../components/ui/shared';
import { describeRange } from '../../lib/dateRange';
import { inr, timeAgo, statFontSize, clockTime } from '../../lib/format';
import type { KioskLive, KioskRestart, KioskCleaning, KioskTonerReset, KioskDrumReset, PrinterInfo } from '../../types/insights.types';

const RESTART_LABEL: Record<string, string> = {
  pending: 'Restart requested',
  waiting_idle: 'Waiting for the print to finish',
  rebooting: 'Restarting…',
  done: 'Restarted',
  failed: 'Restart failed',
  expired: 'Restart request expired',
};
const RESTART_RUNNING = ['pending', 'waiting_idle', 'rebooting'];

const CLEANING_LABEL: Record<string, string> = {
  pending: 'Colour clean requested',
  waiting_idle: 'Waiting for customer print to finish',
  cleaning: 'Cleaning colour printhead…',
  done: 'Colour printhead clean complete',
  failed: 'Colour clean failed',
};
const CLEANING_RUNNING = ['pending', 'waiting_idle', 'cleaning'];

const TONER_RESET_LABEL: Record<string, string> = {
  pending: 'Toner reset requested',
  waiting_idle: 'Waiting for customer print to finish',
  resetting_toner: 'Resetting toner on printer…',
  done: 'Toner reset complete',
  failed: 'Toner reset failed',
  expired: 'Toner reset expired',
};
const TONER_RESET_RUNNING = ['pending', 'waiting_idle', 'resetting_toner'];

const DRUM_RESET_LABEL: Record<string, string> = {
  pending: 'Drum reset requested',
  waiting_idle: 'Waiting for customer print to finish',
  resetting_drum: 'Resetting drum on printer…',
  done: 'Drum reset complete',
  failed: 'Drum reset failed',
  expired: 'Drum reset expired',
};
const DRUM_RESET_RUNNING = ['pending', 'waiting_idle', 'resetting_drum'];

interface CommandView {
  status: string | null;
  message: string | null;
  requestedAt: string | null;
  updatedAt: string | null;
  completedAt: string | null;
}

const IN_FLIGHT_MAX_MS = 10 * 60 * 1000;
const isCommandActive = (cmd: CommandView | null | undefined, running: string[]) => {
  if (!cmd?.status || !running.includes(cmd.status)) return false;
  const ts = cmd.updatedAt || cmd.requestedAt;
  if (!ts) return true;
  const ms = Date.parse(ts);
  return !Number.isFinite(ms) || Date.now() - ms < IN_FLIGHT_MAX_MS;
};

const CommandStatusLine: React.FC<{
  cmd: CommandView;
  labels: Record<string, string>;
  running: string[];
  activeTone?: string;
}> = ({ cmd, labels, running, activeTone = 'text-amber-600' }) => {
  if (!cmd.status) return null;
  const isFailure = cmd.status === 'failed' || cmd.status === 'expired';
  const active = isCommandActive(cmd, running);
  const tone = cmd.status === 'done' ? 'text-emerald-600' : isFailure ? 'text-rose-600' : activeTone;
  return (
    <p className={`mt-1 text-xs ${tone}`}>
      {active && <Loader2 size={11} className="inline animate-spin mr-1 -mt-0.5" />}
      <span className="font-bold">{labels[cmd.status] ?? cmd.status}</span>
      {cmd.message && !['pending', 'waiting_idle'].includes(cmd.status) && <span className="text-[var(--text-2)]"> · {cmd.message}</span>}
      <span className="text-[var(--text-3)]"> · {clockTime(cmd.completedAt || cmd.updatedAt || cmd.requestedAt)}</span>
    </p>
  );
};

const RestartStatus: React.FC<{ r: KioskRestart }> = ({ r }) => (
  <CommandStatusLine cmd={r} labels={RESTART_LABEL} running={RESTART_RUNNING} />
);

const CleanStatus: React.FC<{ c: KioskCleaning }> = ({ c }) => (
  <CommandStatusLine cmd={c} labels={CLEANING_LABEL} running={CLEANING_RUNNING} activeTone="text-indigo-600" />
);

const TonerResetStatus: React.FC<{ t: KioskTonerReset }> = ({ t }) => (
  <CommandStatusLine cmd={t} labels={TONER_RESET_LABEL} running={TONER_RESET_RUNNING} activeTone="text-blue-600" />
);

const DrumResetStatus: React.FC<{ d: KioskDrumReset }> = ({ d }) => (
  <CommandStatusLine cmd={d} labels={DRUM_RESET_LABEL} running={DRUM_RESET_RUNNING} activeTone="text-violet-600" />
);


/** Live machine status. Online = the Raspberry Pi sent a heartbeat in the last 5 minutes. */
export const KiosksPage: React.FC = () => {
  const { range, setRange, current } = useRange();
  // Machine health is always live, whatever range is selected for the activity numbers.
  const q = useLiveQuery(() => insights.kiosks(current()), [range], { live: true });
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [confirmRestart, setConfirmRestart] = useState<KioskLive | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [restartPassword, setRestartPassword] = useState('');
  const [showRestartPassword, setShowRestartPassword] = useState(false);

  const requestRestart = async () => {
    if (!confirmRestart) return;
    setRestarting(true);
    setActionError('');
    try {
      await api.post(`/admin/kiosks/${encodeURIComponent(confirmRestart.kioskId)}/restart`, {
        password: restartPassword.trim(),
      });
      setConfirmRestart(null);
      q.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
      setConfirmRestart(null);
    } finally {
      setRestarting(false);
    }
  };

  const [confirmClean, setConfirmClean] = useState<KioskLive | null>(null);
  const [cleaningActive, setCleaningActive] = useState(false);
  const [confirmSupplyReset, setConfirmSupplyReset] = useState<{ kind: 'toner' | 'drum'; kiosk: KioskLive; printer: PrinterInfo; supply: number } | null>(null);
  const [supplyResetting, setSupplyResetting] = useState(false);
  const [supplyModalError, setSupplyModalError] = useState('');

  const requestClean = async () => {
    if (!confirmClean) return;
    setCleaningActive(true);
    setActionError('');
    try {
      await api.post(`/admin/kiosks/${encodeURIComponent(confirmClean.kioskId)}/clean-color-head`);
      setConfirmClean(null);
      q.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
      setConfirmClean(null);
    } finally {
      setCleaningActive(false);
    }
  };

  const requestSupplyReset = async () => {
    if (!confirmSupplyReset) return;
    setSupplyResetting(true);
    setActionError('');
    setSupplyModalError('');
    const endpoint = confirmSupplyReset.kind === 'drum' ? 'reset-drum' : 'reset-toner';
    try {
      await api.post(`/admin/kiosks/${encodeURIComponent(confirmSupplyReset.kiosk.kioskId)}/${endpoint}`, {
        printerKey: confirmSupplyReset.printer.key,
      });
      setConfirmSupplyReset(null);
      q.refresh();
    } catch (err) {
      const msg = errorMessage(err);
      setActionError(msg);
      setSupplyModalError(msg);
    } finally {
      setSupplyResetting(false);
    }
  };


  const restock = async (printer: PrinterInfo, what: 'paper' | 'supply') => {
    const id = `${printer.key}:${what}`;
    setBusy(id);
    setActionError('');
    try {
      if (what === 'paper') {
        const kioskId = printer.key.split('-').slice(0, 2).join('-');
        await api.post(`/admin/kiosks/${encodeURIComponent(kioskId)}/refill-paper`, { printerKey: printer.key });
      } else {
        const patch = printer.type === 'color' ? { inkLevel: 100 } : { tonerLevel: 100 };
        await api.post('/admin/hardware', { updates: { [printer.key]: patch } });
      }
      q.refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn font-sans select-none">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="hidden lg:block text-2xl sm:text-3xl font-black tracking-tight text-[var(--text-1)]">Kiosk Network</h1>
            {q.data && (
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold border ${q.data.summary.offline === 0 ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : 'bg-amber-500/10 text-amber-600 border-amber-500/30'}`}>
                {q.data.summary.online}/{q.data.summary.total} online
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-[var(--text-2)] mt-1">Machine health, paper &amp; toner, and print activity for {describeRange(range).toLowerCase()}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <LiveIndicator updatedAt={q.updatedAt} live fetching={q.fetching} onRefresh={q.refresh} />
          <DateRangePicker value={range} onChange={setRange} tone="admin" />
        </div>
      </div>

      {q.error && <ErrorBanner message={q.error} onRetry={q.refresh} />}
      {actionError && <ErrorBanner message={actionError} />}

      {q.loading && <div className="grid grid-cols-1 xl:grid-cols-2 gap-6"><div className="skeleton h-72" /><div className="skeleton h-72" /></div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {q.data?.kiosks.map((k: KioskLive) => (
          <section key={k.kioskId} className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-[var(--primary-light)] text-[var(--primary)] flex items-center justify-center flex-shrink-0"><Printer size={20} /></div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-lg font-black text-[var(--text-1)]">{k.name}</h2>
                    <span className="font-mono text-xs text-[var(--text-3)]">{k.kioskId}</span>
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${k.type === 'color' ? 'bg-fuchsia-500/10 text-fuchsia-600' : 'bg-slate-500/10 text-slate-500'}`}>{k.type === 'color' ? 'Colour' : 'B&W'}</span>
                  </div>
                  <p className="text-xs text-[var(--text-3)]">{k.description}</p>
                </div>
              </div>
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold ${k.online ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'}`}>
                {k.online ? <Wifi size={13} /> : <WifiOff size={13} />}{k.online ? 'Online' : 'Offline'}
              </span>
            </div>

            <div className="mt-3 text-xs text-[var(--text-2)]">
              <p><span className="text-[var(--text-3)]">Last heartbeat:</span> {k.lastSeen ? `${timeAgo(k.lastSeen)} (${new Date(k.lastSeen).toLocaleTimeString()})` : 'never'}</p>
              {k.printerStatus && <p className="mt-0.5 break-words"><span className="text-[var(--text-3)]">Printer status:</span> {k.printerStatus}</p>}
              {k.wifiQualityPct !== null && (
                <p className="mt-0.5">
                  <span className="text-[var(--text-3)]">WiFi signal:</span>{' '}
                  <span className={k.wifiQualityPct < 25 ? 'text-rose-600 font-bold' : k.wifiQualityPct < 50 ? 'text-amber-600 font-bold' : ''}>
                    {k.wifiQualityPct}% ({k.wifiSignalDbm} dBm)
                  </span>
                </p>
              )}
              {k.restart && <RestartStatus r={k.restart} />}
              {k.cleaning && <CleanStatus c={k.cleaning} />}
              {k.tonerReset && <TonerResetStatus t={k.tonerReset} />}
              {k.drumReset && <DrumResetStatus d={k.drumReset} />}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <a
                href={`/admin/configuration?kioskId=${k.kioskId}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border border-purple-500/30 text-purple-600 hover:bg-purple-500/10 cursor-pointer transition-colors"
                title={`Configure screensaver playlist for ${k.kioskId}`}
              >
                <Tv size={12} /> Screensaver
              </a>
              <button
                type="button"
                onClick={() => setConfirmRestart(k)}
                disabled={!!k.restart?.status && RESTART_RUNNING.includes(k.restart.status)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border border-rose-500/30 text-rose-600 hover:bg-rose-500/10 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Power size={12} /> Restart Pi
              </button>
              {(k.type === 'color' || k.printers?.some((p) => p.type === 'color') || k.kioskId === 'SV-002') && (
                <button
                  type="button"
                  onClick={() => setConfirmClean(k)}
                  disabled={!!k.cleaning?.status && CLEANING_RUNNING.includes(k.cleaning.status)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border border-fuchsia-500/30 text-fuchsia-600 hover:bg-fuchsia-500/10 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles size={12} /> Clean Colour Ink
                </button>
              )}
            </div>

            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[['Jobs', String(k.stats.jobs)], ['Printed', String(k.stats.completed)], ['Failed', String(k.stats.failed)], ['Revenue', inr(k.stats.revenue)]].map(([label, value]) => (
                <div key={label} className="p-2.5 sm:p-3 rounded-xl bg-[var(--surface-2)]/60 border border-[var(--border)] min-w-0 overflow-hidden">
                  <p className="text-[10px] font-bold text-[var(--text-3)] truncate">{label}</p>
                  <p className={`font-black tabular-nums tracking-tight truncate ${label === 'Failed' && k.stats.failed > 0 ? 'text-rose-600' : 'text-[var(--text-1)]'} ${statFontSize(value)}`}>{value}</p>
                </div>
              ))}
            </div>
            {(k.queue.paid + k.queue.printing) > 0 && (
              <p className="mt-3 text-xs font-bold text-amber-600 dark:text-amber-400">Queue: {k.queue.printing} printing · {k.queue.paid} waiting to be collected</p>
            )}

            <div className="mt-4 space-y-4">
              {k.printers.length === 0 && <p className="text-xs text-[var(--text-3)]">No paper/toner levels have been reported for this machine yet.</p>}
              {k.printers.map((p) => {
                const supply = p.tonerLevel ?? p.inkLevel;
                return (
                  <div key={p.key} className="p-3 rounded-xl border border-[var(--border)]">
                    <p className="text-[11px] font-bold text-[var(--text-2)] mb-2">{p.type === 'color' ? 'Colour printer' : 'B&W printer'} <span className="font-mono text-[var(--text-3)]">({p.key})</span></p>
                    {p.paperPct !== null && <LevelBar value={p.paperPct} label={`Paper tray · ${p.paperLevel}/${p.paperCapacity} sheets`} />}
                    {supply !== null && <div className="mt-3"><LevelBar value={supply} label={p.type === 'color' ? 'Ink reserve' : 'Toner'} /></div>}
                    {p.type !== 'color' && p.drumLevel !== undefined && p.drumLevel !== null && (
                      <div className="mt-3"><LevelBar value={p.drumLevel} label="Drum" /></div>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {p.paperPct !== null && (
                        <button type="button" disabled={busy !== null} onClick={() => restock(p, 'paper')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--surface-2)] cursor-pointer disabled:opacity-50">
                          {busy === `${p.key}:paper` ? <Loader2 size={12} className="animate-spin" /> : <PackagePlus size={12} />} Paper refilled ({p.paperCapacity})
                        </button>
                      )}
                      {supply !== null && p.type === 'color' && (
                        <button type="button" disabled={busy !== null} onClick={() => restock(p, 'supply')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border border-[var(--border)] text-[var(--text-2)] hover:bg-[var(--surface-2)] cursor-pointer disabled:opacity-50">
                          {busy === `${p.key}:supply` ? <Loader2 size={12} className="animate-spin" /> : <Droplets size={12} />} Ink refilled
                        </button>
                      )}
                      {supply !== null && p.type !== 'color' && (
                        <>
                          {(['toner', 'drum'] as const).map((kind) => {
                            const isDrum = kind === 'drum';
                            const cmdRunning = isCommandActive(k.tonerReset, TONER_RESET_RUNNING) || isCommandActive(k.drumReset, DRUM_RESET_RUNNING);
                            const isThisSpinning = supplyResetting && confirmSupplyReset?.printer.key === p.key && confirmSupplyReset?.kind === kind;
                            const targetSupply = isDrum ? (p.drumLevel ?? supply) : supply;
                            const colorCls = isDrum
                              ? 'border-violet-500/30 text-violet-600 hover:bg-violet-500/10'
                              : 'border-blue-500/30 text-blue-600 hover:bg-blue-500/10';
                            return (
                              <button
                                key={kind}
                                type="button"
                                disabled={busy !== null || supplyResetting || cmdRunning}
                                onClick={() => {
                                  setSupplyModalError('');
                                  setConfirmSupplyReset({ kind, kiosk: k, printer: p, supply: targetSupply });
                                }}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border ${colorCls} cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
                              >
                                {isThisSpinning ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} {isDrum ? 'Reset Drum' : 'Reset Toner'}
                              </button>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {confirmRestart && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fadeIn" role="dialog" aria-modal="true">
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-2">
              <Power size={18} className="text-rose-500" />
              <h3 className="font-bold text-base text-[var(--text-1)]">Restart {confirmRestart.name}?</h3>
            </div>
            <ul className="text-xs text-[var(--text-2)] space-y-1.5 list-disc pl-4">
              <li>The Pi first waits for any print in progress to finish (up to 5 minutes), then reboots.</li>
              <li>The kiosk is offline for about 1–2 minutes and comes back on its own.</li>
              {!confirmRestart.online && <li className="text-amber-600 font-semibold">This kiosk is offline right now. It will only restart if it reconnects within 15 minutes.</li>}
            </ul>
            <div className="space-y-1.5 pt-1">
              <label className="block text-xs font-bold text-[var(--text-1)]">
                Pi Sudo Password
              </label>
              <div className="relative">
                <input
                  type={showRestartPassword ? 'text' : 'password'}
                  value={restartPassword}
                  onChange={(e) => setRestartPassword(e.target.value)}
                  placeholder="Enter Pi sudo password (e.g. printpi)"
                  className="w-full px-3 py-2 pr-10 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-xs text-[var(--text-1)] placeholder-[var(--text-3)] focus:outline-none focus:border-rose-500 transition-colors"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShowRestartPassword(!showRestartPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-3)] hover:text-[var(--text-1)] p-1 rounded-md cursor-pointer"
                  aria-label={showRestartPassword ? 'Hide password' : 'Show password'}
                >
                  {showRestartPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              <p className="text-[11px] text-[var(--text-3)]">
                Required for machines that enforce sudo authentication (e.g. MIMO 2.0). Default password is <span className="font-mono font-semibold text-[var(--text-2)]">printpi</span>.
              </p>
            </div>
            <div className="pt-3 flex items-center justify-end gap-2 border-t border-[var(--border)]">
              <button type="button" onClick={() => setConfirmRestart(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border)] text-xs font-bold text-[var(--text-2)] hover:bg-[var(--surface-2)] cursor-pointer">
                Cancel
              </button>
              <button type="button" onClick={requestRestart} disabled={restarting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50">
                {restarting ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />} Restart Pi
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmClean && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fadeIn" role="dialog" aria-modal="true">
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-2">
              <Sparkles size={18} className="text-fuchsia-500" />
              <h3 className="font-bold text-base text-[var(--text-1)]">Clean Colour Printhead on {confirmClean.name}?</h3>
            </div>
            <ul className="text-xs text-[var(--text-2)] space-y-1.5 list-disc pl-4">
              <li>Verifies the printer queue is completely idle so customer prints are <strong>never interrupted or disturbed</strong>.</li>
              <li>Sends ESC/P-R raw printhead cleaning sequence to the colour printer (Epson L3250).</li>
              <li>Sends an automated email notification to <span className="font-mono">visionprintt@gmail.com</span> and records the maintenance event in Firestore.</li>
              {!confirmClean.online && <li className="text-amber-600 font-semibold">This kiosk is offline right now. It will trigger once the Pi connects.</li>}
            </ul>
            <div className="pt-3 flex items-center justify-end gap-2 border-t border-[var(--border)]">
              <button type="button" onClick={() => setConfirmClean(null)}
                className="px-4 py-2 rounded-xl border border-[var(--border)] text-xs font-bold text-[var(--text-2)] hover:bg-[var(--surface-2)] cursor-pointer">
                Cancel
              </button>
              <button type="button" onClick={requestClean} disabled={cleaningActive}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-fuchsia-600 hover:bg-fuchsia-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50">
                {cleaningActive ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} Clean Printhead Now
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmSupplyReset && (() => {
        const isDrum = confirmSupplyReset.kind === 'drum';
        const label = isDrum ? 'Drum' : 'Toner';
        const lower = label.toLowerCase();
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fadeIn" role="dialog" aria-modal="true">
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
              <div className="flex items-center gap-2">
                <RotateCcw size={18} className={isDrum ? 'text-violet-500' : 'text-blue-500'} />
                <h3 className="font-bold text-base text-[var(--text-1)]">
                  Reset {label} on {confirmSupplyReset.kiosk.name} ({confirmSupplyReset.printer.key})?
                </h3>
              </div>
              <p className="text-xs text-[var(--text-2)]">
                Current indicator: <span className="font-bold text-[var(--text-1)]">{confirmSupplyReset.supply}%</span>
                {confirmSupplyReset.printer.panelMessage && (
                  <> · Printer panel: <span className="font-mono">{confirmSupplyReset.printer.panelMessage}</span></>
                )}
              </p>
              <ul className="text-xs text-[var(--text-2)] space-y-1.5 list-disc pl-4">
                <li>Verifies no customer print is running (waits up to 5 minutes for active prints to finish before touching the printer).</li>
                <li>Sends a safe CUPS/USB PJL {lower} reset command to the B&amp;W printer on the Pi, re-reads printer health, and resets the dashboard indicator to 100%.</li>
                <li>Sends a confirmation email alert to <span className="font-mono">visionprintt@gmail.com</span> and records the reset in maintenance history.</li>
                <li>Note: If Brother hardware firmware is holding a hard &quot;{isDrum ? 'Replace Drum / Drum Stop' : 'Replace Toner'}&quot; motor stop on its LCD, confirm physical {isDrum ? 'drum counter' : 'cartridge/front-panel'} reset on-site if it stays blocked.</li>
                {!confirmSupplyReset.kiosk.online && (
                  <li className="text-amber-600 font-semibold">This kiosk is offline right now. Dashboard resets immediately and the Pi executes when it reconnects.</li>
                )}
              </ul>
              {supplyModalError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-600 font-semibold">
                  {supplyModalError}
                </div>
              )}
              <div className="pt-3 flex items-center justify-end gap-2 border-t border-[var(--border)]">
                <button type="button" onClick={() => { setSupplyModalError(''); setConfirmSupplyReset(null); }}
                  className="px-4 py-2 rounded-xl border border-[var(--border)] text-xs font-bold text-[var(--text-2)] hover:bg-[var(--surface-2)] cursor-pointer">
                  Cancel
                </button>
                <button type="button" onClick={requestSupplyReset} disabled={supplyResetting}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl ${isDrum ? 'bg-violet-600 hover:bg-violet-700' : 'bg-blue-600 hover:bg-blue-700'} text-white text-xs font-bold cursor-pointer disabled:opacity-50`}>
                  {supplyResetting ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} Reset {label} Now
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
