import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, RefreshCw } from 'lucide-react';
import api from '../../api';

/**
 * Machine UI: which look each kiosk shows. The current look is always the filled, ticked option (and "Showing …");
 * tapping the other option switches it in one tap (kiosks follow within ~30 s). "Refresh all machines" asks every
 * kiosk to reload its screen the next time it is idle, so no print is interrupted.
 * Backend: GET/POST /admin/kiosk-themes, POST /admin/kiosk-themes/refresh.
 */
type Theme = 'default' | 'christmas';
const LABEL: Record<string, string> = { default: 'Default', christmas: 'Christmas' };
const MACHINES = [
  { kioskId: 'CV-001', name: 'MIMO 1.0' },
  { kioskId: 'SV-002', name: 'MIMO 2.0' },
  { kioskId: 'SV-003', name: 'MIMO 3.0' },
];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

/** Two-option switch: the current option is filled and marked "Current"; the other applies on tap. */
const ThemeSwitch: React.FC<{
  options: Theme[];
  current: Theme | null;
  busy: Theme | null;
  disabled: boolean;
  onPick: (t: Theme) => void;
}> = ({ options, current, busy, disabled, onPick }) => (
  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
    {options.map((t) => {
      const isCurrent = current === t;
      return (
        <button
          key={t}
          type="button"
          disabled={disabled || isCurrent}
          onClick={() => onPick(t)}
          aria-pressed={isCurrent}
          className={`h-10 flex items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${
            isCurrent
              ? 'bg-[var(--surface)] text-[var(--text-1)] shadow-xs border border-[var(--border)] cursor-default'
              : 'text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer disabled:cursor-not-allowed'
          }`}
        >
          {busy === t ? <Loader2 size={14} className="animate-spin" /> : isCurrent ? <Check size={14} className="text-emerald-600" /> : null}
          {LABEL[t]}
        </button>
      );
    })}
  </div>
);

export const MachineUIPage: React.FC = () => {
  const [saved, setSaved] = useState<Record<string, Theme>>({});
  const [available, setAvailable] = useState<Theme[]>(['default', 'christmas']);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [refreshAt, setRefreshAt] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<{ target: string; theme?: Theme } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const flash = (ok: boolean, text: string) => {
    setNotice({ ok, text });
    window.setTimeout(() => setNotice(null), 5000);
  };

  const load = useCallback(async () => {
    try {
      const res = await api.get('/admin/kiosk-themes');
      setSaved((res.data && res.data.themes) || {});
      if (Array.isArray(res.data?.available)) setAvailable(res.data.available);
      setUpdatedAt(res.data?.updatedAt || null);
      setRefreshAt(res.data?.refreshAt || null);
      setLoaded(true);
    } catch (err) {
      console.error('Failed to load machine UI settings:', err);
      flash(false, 'Could not load the current machine UI.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const apply = async (themes: Record<string, Theme>, target: string, theme: Theme) => {
    setBusy({ target, theme });
    try {
      const res = await api.post('/admin/kiosk-themes', { themes });
      setSaved((s) => (res.data && res.data.themes) || { ...s, ...themes });
      setUpdatedAt(res.data?.updatedAt || new Date().toISOString());
      flash(true, `Switched to ${LABEL[theme]}. Machines update within 30 seconds.`);
    } catch (err) {
      console.error('Failed to save machine UI:', err);
      flash(false, 'Could not switch. Nothing was changed.');
    } finally {
      setBusy(null);
    }
  };

  const refreshAll = async () => {
    setBusy({ target: 'refresh' });
    try {
      const res = await api.post('/admin/kiosk-themes/refresh', {});
      setRefreshAt(res.data?.refreshAt || new Date().toISOString());
      flash(true, 'Refresh sent. Each machine reloads when it is free.');
    } catch (err) {
      console.error('Failed to refresh machines:', err);
      flash(false, 'Could not send the refresh.');
    } finally {
      setBusy(null);
    }
  };

  const themeOf = (id: string): Theme => (saved[id] as Theme) || 'default';
  const first = themeOf(MACHINES[0].kioskId);
  const allCurrent: Theme | null = loaded && MACHINES.every((m) => themeOf(m.kioskId) === first) ? first : null;

  return (
    <div className="max-w-2xl space-y-4">
      {notice && (
        <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${notice.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300'}`}>
          {notice.text}
        </div>
      )}

      {/* All machines */}
      <section className="p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-semibold text-[var(--text-1)]">All machines</h2>
          <span className="text-xs text-[var(--text-3)]">
            {!loaded ? 'Loading…' : allCurrent ? <>All showing <span className="font-semibold text-emerald-600">{LABEL[allCurrent]}</span></> : 'Mixed'}
          </span>
        </div>
        <ThemeSwitch
          options={available}
          current={allCurrent}
          busy={busy?.target === 'all' ? busy.theme || null : null}
          disabled={!loaded || !!busy}
          onPick={(t) => apply(Object.fromEntries(MACHINES.map((m) => [m.kioskId, t])), 'all', t)}
        />
      </section>

      {/* Each machine */}
      <section className="p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
        <div className="flex items-baseline justify-between gap-3 mb-3">
          <h2 className="font-semibold text-[var(--text-1)]">Each machine</h2>
          <span className="text-xs text-[var(--text-3)]">Changed: {when(updatedAt)}</span>
        </div>
        <div className="divide-y divide-[var(--border)]">
          {MACHINES.map((m) => (
            <div key={m.kioskId} className="py-3 first:pt-0 last:pb-0 grid grid-cols-[1fr_minmax(0,15rem)] items-center gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[var(--text-1)]">{m.name}</div>
                <div className="text-xs text-[var(--text-3)]">{loaded ? <>Showing <span className="font-semibold text-emerald-600">{LABEL[themeOf(m.kioskId)]}</span></> : m.kioskId}</div>
              </div>
              <ThemeSwitch
                options={available}
                current={loaded ? themeOf(m.kioskId) : null}
                busy={busy?.target === m.kioskId ? busy.theme || null : null}
                disabled={!loaded || !!busy}
                onPick={(t) => apply({ [m.kioskId]: t }, m.kioskId, t)}
              />
            </div>
          ))}
        </div>
      </section>

      {/* Refresh */}
      <section className="p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold text-[var(--text-1)]">Refresh screens</h2>
          <p className="text-xs text-[var(--text-3)]">Last: {when(refreshAt)}</p>
        </div>
        <button
          type="button"
          onClick={refreshAll}
          disabled={!loaded || !!busy}
          className="shrink-0 h-10 px-4 flex items-center gap-2 rounded-xl text-sm font-semibold border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-1)] hover:border-[var(--text-3)] disabled:opacity-60 cursor-pointer"
        >
          <RefreshCw size={15} className={busy?.target === 'refresh' ? 'animate-spin' : ''} />
          Refresh all
        </button>
      </section>
    </div>
  );
};
