import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, MapPin, Power, RefreshCw, Wifi } from 'lucide-react';
import api from '../../api';
import { GuardianPage } from '../Guardian/GuardianPage';
import { Mimo3ScreensaverCard } from './Mimo3ScreensaverCard';

/**
 * My Machines: every machine's name, location and screen look, in one place.
 * - Name / location / details / map pin: saved to the machine registry (PUT /admin/machines/:kioskId), which the
 *   customer website reads for its machine choice, find-a-machine map and QR page, so a change shows there at once.
 * - Screen look: the current look is the filled, ticked option; tapping the other switches it (kiosks follow within
 *   ~30 s). "Refresh all" asks every kiosk to reload its screen the next time it is idle.
 * Backend: GET /admin/machines, PUT /admin/machines/:kioskId, GET/POST /admin/kiosk-themes, POST /admin/kiosk-themes/refresh.
 */
type Theme = 'default' | 'christmas';
const LABEL: Record<string, string> = { default: 'Default', christmas: 'Christmas' };
const THEME_KIOSKS = ['CV-001', 'SV-002', 'SV-003'];

interface Machine {
  kioskId: string;
  name: string;
  status: string;
  locationName: string;
  details: string;
  latitude: number | null;
  longitude: number | null;
  online: boolean;
  lastSeen: string | null;
  printerStatus?: string | null;
  wifiQualityPct?: number | null;
}
interface Draft {
  name: string;
  locationName: string;
  details: string;
  latitude: string;
  longitude: string;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');
const toDraft = (m: Machine): Draft => ({
  name: m.name || '',
  locationName: m.locationName || '',
  details: m.details || '',
  latitude: m.latitude == null ? '' : String(m.latitude),
  longitude: m.longitude == null ? '' : String(m.longitude),
});
const sameDraft = (a: Draft, b: Draft) => (Object.keys(a) as (keyof Draft)[]).every((k) => a[k].trim() === b[k].trim());

/** Two-option switch: the current option is filled and ticked; the other applies on tap. */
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

const Field: React.FC<{
  label: string;
  value: string;
  placeholder?: string;
  inputMode?: 'decimal' | 'text';
  onChange: (v: string) => void;
}> = ({ label, value, placeholder, inputMode = 'text', onChange }) => (
  <label className="block min-w-0">
    <span className="block text-xs font-medium text-[var(--text-3)] mb-1">{label}</span>
    <input
      value={value}
      placeholder={placeholder}
      inputMode={inputMode}
      onChange={(e) => onChange(e.target.value)}
      className="w-full h-10 px-3 rounded-lg text-sm bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:outline-none focus:border-[var(--text-3)]"
    />
  </label>
);

type Tab = 'machines' | 'screen' | 'health';

export const MachineUIPage: React.FC = () => {
  const [tab, setTab] = useState<Tab>(() => (window.location.pathname.includes('guardian') ? 'health' : 'machines'));
  const [machines, setMachines] = useState<Machine[]>([]);
  const [powering, setPowering] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [themes, setThemes] = useState<Record<string, Theme>>({});
  const [available, setAvailable] = useState<Theme[]>(['default', 'christmas']);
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
      const [m, t] = await Promise.all([api.get('/admin/machines'), api.get('/admin/kiosk-themes')]);
      const list: Machine[] = (m.data && m.data.machines) || [];
      setMachines(list);
      setDrafts(Object.fromEntries(list.map((x) => [x.kioskId, toDraft(x)])));
      setThemes((t.data && t.data.themes) || {});
      if (Array.isArray(t.data?.available)) setAvailable(t.data.available);
      setRefreshAt(t.data?.refreshAt || null);
      setLoaded(true);
    } catch (err) {
      console.error('Failed to load machines:', err);
      flash(false, 'Could not load your machines.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const saveMachine = async (kioskId: string) => {
    const d = drafts[kioskId];
    if (!d) return;
    if (!d.name.trim()) return flash(false, 'Machine name cannot be empty.');
    setSaving(kioskId);
    try {
      const res = await api.put(`/admin/machines/${encodeURIComponent(kioskId)}`, {
        name: d.name,
        locationName: d.locationName,
        details: d.details,
        latitude: d.latitude,
        longitude: d.longitude,
      });
      const updated: Machine | null = res.data?.machine || null;
      if (updated) {
        setMachines((list) => list.map((x) => (x.kioskId === kioskId ? updated : x)));
        setDrafts((all) => ({ ...all, [kioskId]: toDraft(updated) }));
      }
      flash(true, `${d.name.trim()} saved. The website shows it now.`);
    } catch (err: any) {
      console.error('Failed to save machine:', err);
      flash(false, err?.response?.data?.error || 'Could not save. Nothing was changed.');
    } finally {
      setSaving(null);
    }
  };

  const setPower = async (m: Machine, on: boolean) => {
    if (!on && !window.confirm(`Turn off ${m.name}? Customers will not see it on the website and its codes will not print until you turn it on again.`)) return;
    setPowering(m.kioskId);
    try {
      const res = await api.post(`/admin/machines/${encodeURIComponent(m.kioskId)}/power`, { on });
      const updated: Machine | null = res.data?.machine || null;
      if (updated) setMachines((list) => list.map((x) => (x.kioskId === m.kioskId ? updated : x)));
      flash(true, on ? `${m.name} is on. Customers can use it again.` : `${m.name} is off. It is hidden from the website.`);
    } catch (err: any) {
      console.error('Failed to change machine power:', err);
      flash(false, err?.response?.data?.error || 'Could not change it. Nothing was changed.');
    } finally {
      setPowering(null);
    }
  };

  const applyTheme = async (next: Record<string, Theme>, target: string, theme: Theme) => {
    setBusy({ target, theme });
    try {
      const res = await api.post('/admin/kiosk-themes', { themes: next });
      setThemes((s) => (res.data && res.data.themes) || { ...s, ...next });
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

  const themeIds = machines.map((m) => m.kioskId).filter((id) => id in themes || THEME_KIOSKS.includes(id));
  const themeOf = (id: string): Theme => (themes[id] as Theme) || 'default';
  const first = themeIds.length ? themeOf(themeIds[0]) : 'default';
  const allCurrent: Theme | null = loaded && themeIds.every((id) => themeOf(id) === first) ? first : null;
  const setDraft = (id: string, k: keyof Draft, v: string) => setDrafts((all) => ({ ...all, [id]: { ...all[id], [k]: v } }));

  const tabs = (
    <div className="flex items-center gap-1.5 border-b border-[var(--border)]">
      {([['machines', 'Machines'], ['screen', 'Change UI'], ['health', 'Health & network']] as [Tab, string][]).map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => setTab(id)}
          className={`px-3.5 py-2 text-sm font-bold border-b-2 -mb-px cursor-pointer transition-colors ${
            tab === id ? 'border-[var(--primary)] text-[var(--primary)]' : 'border-transparent text-[var(--text-3)] hover:text-[var(--text-1)]'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  if (tab === 'screen') {
    return (
      <div className="max-w-3xl space-y-4">
        {tabs}
        {notice && (
          <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${notice.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300'}`}>
            {notice.text}
          </div>
        )}
        <section className="p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
          <h2 className="font-semibold text-[var(--text-1)] mb-3">Each machine</h2>
          <div className="divide-y divide-[var(--border)]">
            {machines.filter((m) => themeIds.includes(m.kioskId)).map((m) => (
              <div key={m.kioskId} className="py-3 first:pt-0 last:pb-0 grid grid-cols-[1fr_minmax(0,15rem)] items-center gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[var(--text-1)] truncate">{m.name}</div>
                  <div className="text-xs text-[var(--text-3)]">Showing <span className="font-semibold text-emerald-600">{LABEL[themeOf(m.kioskId)]}</span></div>
                </div>
                <ThemeSwitch
                  options={available}
                  current={loaded ? themeOf(m.kioskId) : null}
                  busy={busy?.target === m.kioskId ? busy.theme || null : null}
                  disabled={!loaded || !!busy}
                  onPick={(t) => applyTheme({ [m.kioskId]: t }, m.kioskId, t)}
                />
              </div>
            ))}
          </div>
        </section>
        {loaded && themeIds.length > 1 && (
          <section className="p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-3">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-semibold text-[var(--text-1)]">Screen on all machines</h2>
              <span className="text-xs text-[var(--text-3)]">
                {allCurrent ? <>All showing <span className="font-semibold text-emerald-600">{LABEL[allCurrent]}</span></> : 'Mixed'}
              </span>
            </div>
            <ThemeSwitch
              options={available}
              current={allCurrent}
              busy={busy?.target === 'all' ? busy.theme || null : null}
              disabled={!!busy}
              onPick={(t) => applyTheme(Object.fromEntries(themeIds.map((id) => [id, t])), 'all', t)}
            />
          </section>
        )}

        <Mimo3ScreensaverCard />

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
  }

  if (tab === 'health') {
    return (
      <div className="space-y-4">
        {tabs}
        <GuardianPage embedded />
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-4">
      {tabs}
      {notice && (
        <div className={`rounded-xl border px-4 py-3 text-sm font-medium ${notice.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300'}`}>
          {notice.text}
        </div>
      )}

      {!loaded && (
        <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] text-sm text-[var(--text-3)] flex items-center gap-2">
          <Loader2 size={15} className="animate-spin" /> Loading machines…
        </div>
      )}

      {machines.map((m) => {
        const d = drafts[m.kioskId] || toDraft(m);
        const dirty = !sameDraft(d, toDraft(m));
        const isOn = m.status === 'ACTIVE';
        return (
          <section key={m.kioskId} className={`p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-4 ${isOn ? '' : 'opacity-80'}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-semibold text-[var(--text-1)] truncate">{m.name}</h2>
                <p className="text-xs text-[var(--text-3)] flex items-center gap-1 truncate">
                  <MapPin size={12} className="shrink-0" />
                  {m.locationName ? `${m.locationName}${m.details ? ` · ${m.details}` : ''}` : 'No location set'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isOn}
                aria-label={`${m.name} is ${isOn ? 'on' : 'off'}`}
                onClick={() => setPower(m, !isOn)}
                disabled={powering === m.kioskId}
                className={`shrink-0 h-10 pl-3 pr-1 flex items-center gap-2 rounded-full text-sm font-bold border cursor-pointer disabled:opacity-60 transition-colors ${
                  isOn ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'bg-[var(--surface-2)] border-[var(--border)] text-[var(--text-3)]'
                }`}
              >
                {powering === m.kioskId ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
                {isOn ? 'On' : 'Off'}
                <span className={`w-12 h-8 rounded-full p-1 flex transition-colors ${isOn ? 'bg-emerald-500 justify-end' : 'bg-[var(--border)] justify-start'}`}>
                  <span className="w-6 h-6 rounded-full bg-white shadow-sm" />
                </span>
              </button>
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <span className={`inline-flex items-center gap-1.5 font-semibold ${m.online ? 'text-emerald-600' : 'text-red-500'}`}>
                <span className={`w-2 h-2 rounded-full ${m.online ? 'bg-emerald-500' : 'bg-red-500'}`} />
                {m.online ? 'Online' : `Offline${m.lastSeen ? ` · last seen ${when(m.lastSeen)}` : ''}`}
              </span>
              {m.wifiQualityPct != null && (
                <span className="inline-flex items-center gap-1 text-[var(--text-3)]">
                  <Wifi size={12} /> Wi-Fi {m.wifiQualityPct}%
                </span>
              )}
              {m.printerStatus && <span className="text-[var(--text-3)]">{m.printerStatus}</span>}
              <span className="text-[var(--text-3)]">{m.kioskId}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Machine name" value={d.name} placeholder="MIMO 3.0" onChange={(v) => setDraft(m.kioskId, 'name', v)} />
              <Field label="Location" value={d.locationName} placeholder="Central Library" onChange={(v) => setDraft(m.kioskId, 'locationName', v)} />
              <Field label="Where exactly" value={d.details} placeholder="Ground floor, near the entrance" onChange={(v) => setDraft(m.kioskId, 'details', v)} />
              <div className="grid grid-cols-2 gap-3">
                <Field label="Latitude" value={d.latitude} placeholder="13.1147" inputMode="decimal" onChange={(v) => setDraft(m.kioskId, 'latitude', v)} />
                <Field label="Longitude" value={d.longitude} placeholder="77.6353" inputMode="decimal" onChange={(v) => setDraft(m.kioskId, 'longitude', v)} />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
              <div className="flex gap-2 sm:ml-auto">
                {dirty && (
                  <button
                    type="button"
                    onClick={() => setDrafts((all) => ({ ...all, [m.kioskId]: toDraft(m) }))}
                    disabled={saving === m.kioskId}
                    className="h-10 px-4 rounded-xl text-sm font-semibold text-[var(--text-3)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    Undo
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => saveMachine(m.kioskId)}
                  disabled={!dirty || saving === m.kioskId}
                  className="h-10 px-5 flex items-center gap-2 rounded-xl text-sm font-semibold bg-[var(--text-1)] text-[var(--surface)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {saving === m.kioskId ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                  {dirty ? 'Save' : 'Saved'}
                </button>
              </div>
            </div>
          </section>
        );
      })}

    </div>
  );
};
