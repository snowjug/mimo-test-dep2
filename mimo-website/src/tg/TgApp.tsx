import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowRight, Check, ChevronLeft, Copy, FileText, Image as ImageIcon, Loader2, MapPin, Minus, Plus,
  Printer, RotateCcw, ShieldCheck, Sparkles, Trash2, UploadCloud, Wifi, X,
} from 'lucide-react';

/* ────────────────────────────────────────────────────────────────────────────────────────────────
   MIMO Print — Telegram Mini App (printmimo.tech/tg)
   Upload → options → pay (Cashfree) → 4-digit code. Reuses the website's backend endpoints; the
   session comes from Telegram's signed launch data (POST /telegram/session), so there is no login.
   Telegram's own MainButton / BackButton / haptics are used when present, with an in-page fallback.
   ──────────────────────────────────────────────────────────────────────────────────────────────── */

const API_URL = import.meta.env.DEV ? (import.meta.env.VITE_API_URL || 'http://localhost:3000') : 'https://api-upqxuj7evq-uc.a.run.app';
const TOKEN_KEY = 'mimo_tg_token';
const PENDING_KEY = 'mimo_tg_pending';
const LAST_CODE_KEY = 'mimo_tg_last_code';
const MAX_MB = 25;
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.txt,application/pdf,image/*';

const api = axios.create({ baseURL: API_URL, timeout: 180000 });
api.interceptors.request.use((c) => {
  const t = localStorage.getItem(TOKEN_KEY);
  if (t) c.headers.Authorization = `Bearer ${t}`;
  return c;
});

const tg: any = typeof window !== 'undefined' ? (window as any).Telegram?.WebApp : null;
const inTelegram = Boolean(tg && tg.initData);
const haptic = {
  tap: () => tg?.HapticFeedback?.impactOccurred?.('light'),
  select: () => tg?.HapticFeedback?.selectionChanged?.(),
  success: () => tg?.HapticFeedback?.notificationOccurred?.('success'),
  error: () => tg?.HapticFeedback?.notificationOccurred?.('error'),
};

type Step = 'home' | 'uploading' | 'options' | 'paying' | 'verifying' | 'done' | 'failed';
interface Machine { machineId: string; displayName: string; locationName: string | null; details: string | null; capabilities?: any; available: boolean; online: boolean; liveState?: string }
interface Prices { bw: number; color: number; bwDuplex: number }
interface UFile { id: string; file?: File; name: string; size: number; type: string; progress: number; status: 'uploading' | 'ready' | 'error'; jobId?: string; pages?: number; error?: string }
interface Done { code: string; kioskId: string | null; colorMode: string }

const inr = (n: number) => `₹${n.toFixed(2).replace(/\.00$/, '')}`;
const mb = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const supportsColor = (m: Machine) => Boolean(m.capabilities?.colour || m.capabilities?.color);
const machineName = (id: string | null, list: Machine[]) => list.find((m) => m.machineId === id)?.displayName || (id === 'CV-001' ? 'MIMO 1.0' : id === 'SV-002' ? 'MIMO 2.0' : id === 'SV-003' ? 'MIMO 3.0' : 'any MIMO machine');
const errText = (e: any, fallback: string) => (typeof e?.response?.data?.error === 'string' ? e.response.data.error : fallback);

/* Animated number that rolls to its new value (price). */
const Rolling: React.FC<{ value: number }> = ({ value }) => {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / 380);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(a + (value - a) * e);
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{inr(Math.round(shown * 100) / 100)}</>;
};

/* The MIMO machine printing a sheet — hero illustration (transform/opacity only). */
const HeroPrinter: React.FC = () => (
  <div className="t-hero-art" aria-hidden>
    <div className="t-machine">
      <div className="t-machine-screen"><span /><span /><span /></div>
      <div className="t-machine-slot" />
    </div>
    <div className="t-sheet t-sheet--a"><i /><i /><i /><i /></div>
    <div className="t-sheet t-sheet--b"><i /><i /><i /></div>
    <span className="t-glow" />
  </div>
);

/* Confetti burst for the code reveal. */
const Burst: React.FC = () => (
  <div className="t-burst" aria-hidden>
    {Array.from({ length: 22 }).map((_, i) => (
      <span key={i} style={{ '--a': `${(i / 22) * 360}deg`, '--d': `${70 + (i % 5) * 18}px`, '--c': ['#2F6BFF', '#12B76A', '#FFB020', '#E04F8B', '#22C3E6'][i % 5], '--t': `${(i % 4) * 40}ms` } as React.CSSProperties} />
    ))}
  </div>
);

export const TgApp: React.FC = () => {
  const [step, setStep] = useState<Step>('home');
  const [ready, setReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [firstName, setFirstName] = useState<string>(tg?.initDataUnsafe?.user?.first_name || '');
  const [machines, setMachines] = useState<Machine[]>([]);
  const [prices, setPrices] = useState<Prices>({ bw: 2.8, color: 10, bwDuplex: 3.3 });
  const [files, setFiles] = useState<UFile[]>([]);
  const [colorMode, setColorMode] = useState<'bw' | 'color'>('bw');
  const [sides, setSides] = useState<'single' | 'double'>('single');
  const [copies, setCopies] = useState(1);
  const [kioskId, setKioskId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [failMsg, setFailMsg] = useState('');
  const [lastCode, setLastCode] = useState<Done | null>(() => { try { return JSON.parse(localStorage.getItem(LAST_CODE_KEY) || 'null'); } catch { return null; } });
  const [copied, setCopied] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const flash = useCallback((t: string) => { setToast(t); window.setTimeout(() => setToast(null), 3200); }, []);

  /* ── Telegram chrome + session ── */
  useEffect(() => {
    if (tg) {
      tg.ready();
      tg.expand();
      try { tg.disableVerticalSwipes?.(); } catch { /* older clients */ }
      const dark = tg.colorScheme === 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      try { tg.setHeaderColor?.(dark ? '#0B1220' : '#F4F6FA'); tg.setBackgroundColor?.(dark ? '#0B1220' : '#F4F6FA'); } catch { /* ignore */ }
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      document.documentElement.dataset.theme = 'dark';
    }
    (async () => {
      try {
        if (inTelegram) {
          const r = await api.post('/telegram/session', { initData: tg.initData });
          localStorage.setItem(TOKEN_KEY, r.data.jwtToken);
          if (r.data.firstName) setFirstName(r.data.firstName);
        } else if (!localStorage.getItem(TOKEN_KEY)) {
          setSessionError('Open MIMO from Telegram to print.');
        }
      } catch (e: any) {
        setSessionError(errText(e, 'Could not connect. Please close and open MIMO again.'));
      } finally {
        setReady(true);
      }
    })();
    api.get('/api/machines').then((r) => {
      const list: Machine[] = (r.data?.machines || []).filter((m: Machine) => m.available);
      setMachines(list);
    }).catch(() => {});
    api.get('/api/settings').then((r) => {
      const d = r.data || {};
      setPrices({ bw: Number(d.pricePerPageBW) || 2.8, color: Number(d.pricePerPageColor) || 10, bwDuplex: Number(d.pricePerPageBWDuplex) || 3.3 });
    }).catch(() => {});
  }, []);

  const finish = (d: Done) => {
    window.history.replaceState(null, '', '/tg');
    localStorage.removeItem(PENDING_KEY);
    localStorage.setItem(LAST_CODE_KEY, JSON.stringify(d));
    setLastCode(d);
    setDone(d);
    setStep('done');
    haptic.success();
  };

  /* ── Coming back from Cashfree: /tg?order_id=… ── */
  useEffect(() => {
    const orderId = new URLSearchParams(window.location.search).get('order_id');
    if (!orderId || !ready || sessionError) return;
    let cancelled = false;
    setStep('verifying');
    (async () => {
      for (let i = 0; i < 30 && !cancelled; i++) {
        try {
          const r = await api.get(`/verify-payment/${encodeURIComponent(orderId)}`);
          const s = String(r.data?.order_status || '').toUpperCase();
          if (r.data?.printCode) {
            finish({ code: r.data.printCode, kioskId: r.data.directKioskId || null, colorMode: 'bw' });
            return;
          }
          if (['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED', 'USER_DROPPED'].includes(s) || (s === 'ACTIVE' && i >= 3)) {
            setFailMsg('The payment was not completed. You were not charged. You can try again.');
            setStep('failed');
            haptic.error();
            return;
          }
        } catch { /* keep polling */ }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!cancelled) { setFailMsg('We could not confirm the payment yet. If money was taken, your code will arrive in this chat shortly.'); setStep('failed'); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sessionError]);

  /* ── Upload ── */
  const readyFiles = files.filter((f) => f.status === 'ready');
  const totalPages = readyFiles.reduce((a, f) => a + (f.pages || 1), 0);

  const uploadOne = async (uf: UFile) => {
    const update = (p: Partial<UFile>) => setFiles((all) => all.map((x) => (x.id === uf.id ? { ...x, ...p } : x)));
    try {
      const file = uf.file!;
      const { data: u } = await api.post('/upload-url', { fileName: file.name, contentType: file.type || 'application/octet-stream', purpose: 'document' });
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) update({ progress: Math.min(92, Math.round((e.loaded / e.total) * 92)) }); };
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
        xhr.onerror = () => reject(new Error('Network error while uploading'));
        xhr.open('PUT', u.uploadUrl);
        xhr.setRequestHeader('Content-Type', u.contentType);
        xhr.send(file);
      });
      update({ progress: 96 });
      const { data: fin } = await api.post('/finalize-upload', { files: [{ clientUploadId: uf.id, name: file.name, url: u.fileUrl, type: file.type, size: file.size, pageCount: 1 }] });
      const f0 = (fin.files || [])[0];
      if (!f0?.jobId) throw new Error('Could not prepare this file');
      update({ status: 'ready', progress: 100, jobId: f0.jobId, pages: f0.pageCount || 1, file: undefined });
    } catch (e: any) {
      update({ status: 'error', error: errText(e, e?.message || 'Upload failed') });
      haptic.error();
    }
  };

  const onPick = async (list: FileList | null) => {
    if (!list || !list.length) return;
    haptic.tap();
    const picked: UFile[] = [];
    for (const file of Array.from(list).slice(0, 10)) {
      if (file.size > MAX_MB * 1024 * 1024) { flash(`${file.name} is over ${MAX_MB} MB`); continue; }
      picked.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, file, name: file.name, size: file.size, type: file.type, progress: 2, status: 'uploading' });
    }
    if (!picked.length) return;
    setFiles((all) => [...all, ...picked]);
    setStep((s) => (s === 'home' ? 'uploading' : s));
    await Promise.all(picked.map(uploadOne));
  };

  // Move on to options as soon as every upload has finished and at least one worked.
  useEffect(() => {
    if (step === 'uploading' && files.length && files.every((f) => f.status !== 'uploading')) {
      if (files.some((f) => f.status === 'ready')) { setStep('options'); haptic.success(); }
    }
  }, [files, step]);

  const removeFile = (id: string) => { haptic.tap(); setFiles((all) => all.filter((f) => f.id !== id)); };

  /* ── Options / price ── */
  const usable = useMemo(() => machines.filter((m) => (colorMode === 'color' ? supportsColor(m) : true)), [machines, colorMode]);
  useEffect(() => {
    if (!usable.length) return;
    if (!kioskId || !usable.some((m) => m.machineId === kioskId)) {
      setKioskId((usable.find((m) => m.online) || usable[0]).machineId);
    }
  }, [usable, kioskId]);
  useEffect(() => { if (colorMode === 'color') setSides('single'); }, [colorMode]);

  const sheets = sides === 'double' ? Math.ceil(totalPages / 2) : totalPages;
  const rate = colorMode === 'color' ? prices.color : sides === 'double' ? prices.bwDuplex : prices.bw;
  const amount = Math.round(sheets * copies * rate * 100) / 100;

  /* ── Pay ── */
  const pay = async () => {
    if (!readyFiles.length || !kioskId || step === 'paying') return;
    haptic.tap();
    setStep('paying');
    try {
      const { data } = await api.post('/create-order', {
        jobIds: readyFiles.map((f) => f.jobId),
        printOptions: { colorMode, copies, doubleSided: sides, directKioskId: kioskId },
        returnTo: 'telegram',
        customerName: firstName || undefined,
      });
      if (data.printCode) { finish({ code: data.printCode, kioskId, colorMode }); return; }
      localStorage.setItem(PENDING_KEY, JSON.stringify({ orderId: data.orderId, kioskId, at: Date.now() }));
      const Cashfree = (window as any).Cashfree;
      if (typeof Cashfree !== 'function') throw new Error('Payment is still loading. Please tap Pay again.');
      await Cashfree({ mode: 'production' }).checkout({ paymentSessionId: data.paymentSessionId, redirectTarget: '_self' });
    } catch (e: any) {
      haptic.error();
      flash(errText(e, e?.message || 'Could not start the payment'));
      setStep('options');
    }
  };

  const reset = () => {
    haptic.tap();
    setFiles([]); setCopies(1); setSides('single'); setColorMode('bw'); setDone(null);
    window.history.replaceState(null, '', '/tg');
    setStep('home');
  };

  /* ── Telegram MainButton / BackButton ── */
  const primary = useMemo(() => {
    if (sessionError) return null;
    if (step === 'home') return { text: 'Upload a file', onClick: () => fileInput.current?.click(), active: true };
    if (step === 'uploading') return { text: 'Preparing your file…', onClick: () => {}, active: false, progress: true };
    if (step === 'options') return { text: amount > 0 ? `Pay ${inr(amount)}` : 'Get my code', onClick: pay, active: readyFiles.length > 0 && Boolean(kioskId) && !files.some((f) => f.status === 'uploading') };
    if (step === 'paying') return { text: 'Opening payment…', onClick: () => {}, active: false, progress: true };
    if (step === 'done' || step === 'failed') return { text: step === 'done' ? 'Print another file' : 'Try again', onClick: step === 'done' ? reset : () => { window.history.replaceState(null, '', '/tg'); setStep(readyFiles.length ? 'options' : 'home'); }, active: true };
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, amount, readyFiles.length, kioskId, files, sessionError]);

  const primaryRef = useRef(primary);
  primaryRef.current = primary;
  useEffect(() => {
    if (!inTelegram) return;
    const btn = tg.MainButton;
    const handler = () => primaryRef.current?.active && primaryRef.current.onClick();
    btn.onClick(handler);
    return () => btn.offClick(handler);
  }, []);
  useEffect(() => {
    if (!inTelegram) return;
    const btn = tg.MainButton;
    if (!primary) { btn.hide(); return; }
    btn.setParams({ text: primary.text, color: '#2F6BFF', text_color: '#FFFFFF', is_active: primary.active, is_visible: true });
    if ((primary as any).progress) btn.showProgress(false); else btn.hideProgress();
  }, [primary]);

  const canGoBack = step === 'options' || step === 'failed';
  useEffect(() => {
    if (!inTelegram) return;
    const bb = tg.BackButton;
    const handler = () => { haptic.tap(); setStep('home'); setFiles([]); };
    if (canGoBack) { bb.show(); bb.onClick(handler); } else bb.hide();
    return () => bb.offClick(handler);
  }, [canGoBack]);

  const copyCode = async () => {
    if (!done) return;
    try { await navigator.clipboard.writeText(done.code); } catch { /* ignore */ }
    haptic.success(); setCopied(true); window.setTimeout(() => setCopied(false), 1600);
  };

  /* ───────────────────────────── render ───────────────────────────── */
  const greeting = firstName ? `Hi ${firstName}` : 'Hi there';
  const page = { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -10 }, transition: { duration: 0.28, ease: [0.16, 1, 0.3, 1] } } as const;

  return (
    <div className="t-app">
      <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { onPick(e.target.files); e.target.value = ''; }} />

      <header className="t-top">
        <div className="t-brand"><span className="t-logo">M</span><span>MIMO</span></div>
        {!inTelegram && canGoBack && <button className="t-icon-btn" onClick={() => setStep('home')} aria-label="Back"><ChevronLeft size={20} /></button>}
      </header>

      <AnimatePresence mode="wait">
        {!ready && (
          <motion.div key="boot" {...page} className="t-center"><Loader2 className="t-spin" size={28} /></motion.div>
        )}

        {ready && sessionError && (
          <motion.div key="err" {...page} className="t-center t-pad">
            <div className="t-state-icon t-state-icon--warn"><ShieldCheck size={28} /></div>
            <h2 className="t-h2">Open MIMO in Telegram</h2>
            <p className="t-muted">{sessionError}</p>
            <a className="t-btn t-btn--primary" href="https://t.me/MimoPrint_bot">Open @MimoPrint_bot</a>
          </motion.div>
        )}

        {ready && !sessionError && step === 'home' && (
          <motion.main key="home" {...page} className="t-pad t-stack">
            <section className="t-hero">
              <div className="t-hero-copy">
                <p className="t-eyebrow">{greeting} 👋</p>
                <h1 className="t-h1">Print anything.<br /><span>Pick it up in seconds.</span></h1>
              </div>
              <HeroPrinter />
            </section>

            <button className="t-drop" onClick={() => { haptic.tap(); fileInput.current?.click(); }}>
              <span className="t-drop-icon"><UploadCloud size={26} /></span>
              <span className="t-drop-text">
                <b>Upload files</b>
                <small>PDF, photos, Word, PowerPoint · up to {MAX_MB} MB</small>
              </span>
              <ArrowRight size={20} className="t-drop-arrow" />
            </button>

            <ol className="t-steps">
              {['Upload', 'Choose', 'Pay', 'Type code'].map((s, i) => (
                <li key={s}><span>{i + 1}</span>{s}</li>
              ))}
            </ol>

            {lastCode && (
              <section className="t-card t-last">
                <div>
                  <p className="t-label">Your last code</p>
                  <p className="t-last-code">{lastCode.code}</p>
                </div>
                <p className="t-muted t-small">Type it on {machineName(lastCode.kioskId, machines)}</p>
              </section>
            )}

            <section>
              <div className="t-section-head"><h3>Machines near you</h3><span className="t-live"><i />Live</span></div>
              <div className="t-machines">
                {machines.length === 0 && <div className="t-card t-skel" />}
                {machines.map((m) => (
                  <div key={m.machineId} className="t-card t-mcard">
                    <div className="t-mcard-top">
                      <span className="t-mname">{m.displayName}</span>
                      <span className={`t-dot ${m.online ? 'is-on' : ''}`}>{m.online ? 'Ready' : 'Offline'}</span>
                    </div>
                    <p className="t-muted t-small t-ellipsis"><MapPin size={12} /> {m.locationName ? `${m.locationName}${m.details ? ` · ${m.details}` : ''}` : 'Location coming soon'}</p>
                    <div className="t-chips"><span>B&amp;W</span>{supportsColor(m) && <span className="t-chip-color">Colour</span>}</div>
                  </div>
                ))}
              </div>
            </section>
          </motion.main>
        )}

        {ready && !sessionError && (step === 'uploading' || step === 'options' || step === 'paying') && (
          <motion.main key="flow" {...page} className="t-pad t-stack t-flow">
            <section className="t-card">
              <div className="t-section-head">
                <h3>{readyFiles.length ? `${totalPages} page${totalPages === 1 ? '' : 's'}` : 'Your files'}</h3>
                {step !== 'paying' && <button className="t-link" onClick={() => fileInput.current?.click()}><Plus size={15} /> Add</button>}
              </div>
              <ul className="t-files">
                <AnimatePresence initial={false}>
                  {files.map((f) => (
                    <motion.li key={f.id} layout initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, height: 0, marginTop: 0 }} className={`t-file is-${f.status}`}>
                      <span className="t-file-icon">{f.type.startsWith('image/') ? <ImageIcon size={18} /> : <FileText size={18} />}</span>
                      <span className="t-file-main">
                        <span className="t-file-name">{f.name}</span>
                        <span className="t-file-meta">
                          {f.status === 'uploading' && <>Uploading · {f.progress}%</>}
                          {f.status === 'ready' && <>{f.pages} page{f.pages === 1 ? '' : 's'} · {mb(f.size)}</>}
                          {f.status === 'error' && <span className="t-err">{f.error}</span>}
                        </span>
                        {f.status === 'uploading' && <span className="t-bar"><i style={{ transform: `scaleX(${f.progress / 100})` }} /></span>}
                      </span>
                      {f.status === 'ready' && <Check size={18} className="t-ok" />}
                      {f.status !== 'uploading' && step !== 'paying' && <button className="t-icon-btn t-icon-btn--sm" onClick={() => removeFile(f.id)} aria-label={`Remove ${f.name}`}><Trash2 size={16} /></button>}
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            </section>

            {step !== 'uploading' && (
              <>
                <section>
                  <h3 className="t-h3">Print in</h3>
                  <div className="t-tiles">
                    <button className={`t-tile ${colorMode === 'bw' ? 'is-on' : ''}`} onClick={() => { haptic.select(); setColorMode('bw'); }} disabled={step === 'paying'}>
                      <span className="t-swatch t-swatch--bw" />
                      <b>Black &amp; white</b>
                      <small>{inr(prices.bw)} / page</small>
                    </button>
                    <button className={`t-tile ${colorMode === 'color' ? 'is-on' : ''}`} onClick={() => { haptic.select(); setColorMode('color'); }} disabled={step === 'paying' || !machines.some(supportsColor)}>
                      <span className="t-swatch t-swatch--color" />
                      <b>Colour</b>
                      <small>{inr(prices.color)} / page</small>
                    </button>
                  </div>
                </section>

                <section className="t-row2">
                  <div>
                    <h3 className="t-h3">Sides</h3>
                    <div className="t-seg">
                      <button className={sides === 'single' ? 'is-on' : ''} onClick={() => { haptic.select(); setSides('single'); }} disabled={step === 'paying'}>One</button>
                      <button className={sides === 'double' ? 'is-on' : ''} onClick={() => { haptic.select(); setSides('double'); }} disabled={step === 'paying' || colorMode === 'color'}>Both</button>
                    </div>
                  </div>
                  <div>
                    <h3 className="t-h3">Copies</h3>
                    <div className="t-stepper">
                      <button onClick={() => { haptic.select(); setCopies((c) => Math.max(1, c - 1)); }} disabled={copies <= 1 || step === 'paying'} aria-label="Fewer copies"><Minus size={16} /></button>
                      <motion.span key={copies} initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }}>{copies}</motion.span>
                      <button onClick={() => { haptic.select(); setCopies((c) => Math.min(20, c + 1)); }} disabled={copies >= 20 || step === 'paying'} aria-label="More copies"><Plus size={16} /></button>
                    </div>
                  </div>
                </section>

                <section>
                  <h3 className="t-h3">Machine</h3>
                  <div className="t-mpick">
                    {usable.map((m) => (
                      <button key={m.machineId} className={`t-mopt ${kioskId === m.machineId ? 'is-on' : ''}`} onClick={() => { haptic.select(); setKioskId(m.machineId); }} disabled={step === 'paying'}>
                        <span className="t-radio" />
                        <span className="t-mopt-main">
                          <b>{m.displayName}</b>
                          <small className="t-ellipsis">{m.locationName ? `${m.locationName}${m.details ? ` · ${m.details}` : ''}` : 'Location coming soon'}</small>
                        </span>
                        <span className={`t-dot ${m.online ? 'is-on' : ''}`}>{m.online ? <><Wifi size={11} /> Ready</> : 'Offline'}</span>
                      </button>
                    ))}
                    {usable.length === 0 && <p className="t-muted t-small">No machine is available for this right now.</p>}
                  </div>
                </section>

                <section className="t-card t-total">
                  <div className="t-total-lines">
                    <span>{sheets} {sides === 'double' ? 'sheet' : 'page'}{sheets === 1 ? '' : 's'} × {copies} × {inr(rate)}</span>
                    <span className="t-muted t-small"><ShieldCheck size={12} /> Secure payment by Cashfree · UPI, cards</span>
                  </div>
                  <span className="t-total-amt"><Rolling value={amount} /></span>
                </section>
              </>
            )}
          </motion.main>
        )}

        {ready && !sessionError && step === 'verifying' && (
          <motion.div key="verify" {...page} className="t-center t-pad">
            <div className="t-pulse"><Printer size={30} /></div>
            <h2 className="t-h2">Confirming your payment</h2>
            <p className="t-muted">This takes a few seconds.</p>
          </motion.div>
        )}

        {ready && !sessionError && step === 'done' && done && (
          <motion.main key="done" {...page} className="t-pad t-stack t-done">
            <div className="t-done-head">
              <Burst />
              <motion.div className="t-state-icon t-state-icon--ok" initial={{ scale: 0.4, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 18 }}><Check size={30} /></motion.div>
              <h2 className="t-h2">You're all set!</h2>
              <p className="t-muted">Type this code on <b>{machineName(done.kioskId, machines)}</b></p>
            </div>
            <div className="t-code" aria-label={`Print code ${done.code.split('').join(' ')}`}>
              {done.code.split('').map((d, i) => (
                <motion.span key={i} initial={{ rotateX: -90, opacity: 0 }} animate={{ rotateX: 0, opacity: 1 }} transition={{ delay: 0.15 + i * 0.09, type: 'spring', stiffness: 260, damping: 20 }}>{d}</motion.span>
              ))}
            </div>
            <button className="t-btn t-btn--soft" onClick={copyCode}>{copied ? <><Check size={16} /> Copied</> : <><Copy size={16} /> Copy code</>}</button>
            <section className="t-card t-how">
              <p className="t-label"><Sparkles size={13} /> At the machine</p>
              <ol>
                <li>Tap the screen on {machineName(done.kioskId, machines)}</li>
                <li>Type <b>{done.code}</b></li>
                <li>Collect your pages from the slot below</li>
              </ol>
              <p className="t-muted t-small">We also sent this code to your chat, so you won't lose it.</p>
            </section>
          </motion.main>
        )}

        {ready && !sessionError && step === 'failed' && (
          <motion.div key="failed" {...page} className="t-center t-pad">
            <div className="t-state-icon t-state-icon--warn"><X size={28} /></div>
            <h2 className="t-h2">Payment not completed</h2>
            <p className="t-muted">{failMsg}</p>
            {!inTelegram && <button className="t-btn t-btn--soft" onClick={() => setStep(readyFiles.length ? 'options' : 'home')}><RotateCcw size={16} /> Try again</button>}
          </motion.div>
        )}
      </AnimatePresence>

      {/* In-page primary button when not inside Telegram (Telegram shows its own MainButton). */}
      {!inTelegram && primary && ready && !sessionError && (
        <div className="t-dock">
          <button className="t-btn t-btn--primary t-btn--block" onClick={primary.onClick} disabled={!primary.active}>
            {(primary as any).progress && <Loader2 size={18} className="t-spin" />} {primary.text}
          </button>
        </div>
      )}

      <AnimatePresence>
        {toast && (
          <motion.div className="t-toast" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }}>{toast}</motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
