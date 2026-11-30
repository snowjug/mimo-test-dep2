import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowUpRight, Check, Copy, FileText, Image as ImageIcon, Loader2, MapPin, Plus, Printer, RotateCcw,
  ShieldCheck, TicketPercent, Trash2, UploadCloud, X,
} from 'lucide-react';
import {
  ActionBar, ActionBarSpacer, ChoiceRow, Group, PrimaryButton, Row, Segmented, StatusPill, Stepper, TextButton, Wordmark, inputClass,
} from '../app/components/mimo/ui';

/* ────────────────────────────────────────────────────────────────────────────────────────────────
   MIMO Print — Telegram Mini App (printmimo.tech/tg)
   Same features and design language as printmimo.tech: upload, per-file pages (all or a custom range),
   B&W / colour, sides, copies, printer, promo code, Cashfree, 4-digit code. Session comes from Telegram's
   signed launch data (POST /telegram/session), so there is no login. Telegram MainButton / BackButton /
   haptics are used inside Telegram; an in-page ActionBar is the fallback.
   ──────────────────────────────────────────────────────────────────────────────────────────────── */

const API_URL = import.meta.env.DEV ? (import.meta.env.VITE_API_URL || 'http://localhost:3000') : 'https://api-upqxuj7evq-uc.a.run.app';
const SESSION_KEY = 'mimo_tg_token';
const PENDING_KEY = 'mimo_tg_pending';
const LAST_CODE_KEY = 'mimo_tg_last_code';
const MAX_MB = 25;
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.txt,application/pdf,image/*';

const api = axios.create({ baseURL: API_URL, timeout: 180000 });
api.interceptors.request.use((c) => {
  const t = localStorage.getItem(SESSION_KEY);
  if (t) c.headers.Authorization = `Bearer ${t}`;
  return c;
});
// Keep the Telegram session alive too (backend sends a renewed token while the app is used).
api.interceptors.response.use((r) => {
  const fresh = r.headers?.['x-session-token'];
  if (typeof fresh === 'string' && fresh.split('.').length === 3) localStorage.setItem(SESSION_KEY, fresh);
  return r;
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
interface Machine { machineId: string; displayName: string; locationName: string | null; details: string | null; capabilities?: any; available: boolean; online: boolean }
interface Prices { bw: number; color: number; bwDuplex: number }
interface UFile { id: string; file?: File; name: string; size: number; type: string; progress: number; status: 'uploading' | 'ready' | 'error'; jobId?: string; pages?: number; error?: string; mode: 'all' | 'custom'; range: string }
interface Done { code: string; kioskId: string | null }

const inr = (n: number) => `₹${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
const kb = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const supportsColor = (m: Machine) => Boolean(m.capabilities?.colour || m.capabilities?.color);
const fallbackName = (id: string | null) => (id === 'CV-001' ? 'MIMO 1.0' : id === 'SV-002' ? 'MIMO 2.0' : id === 'SV-003' ? 'MIMO 3.0' : 'any MIMO machine');
const errText = (e: any, fallback: string) => (typeof e?.response?.data?.error === 'string' ? e.response.data.error : fallback);

/** Pages a custom range selects, counted exactly like the backend (order.service.js): "1-3, 5" -> 4. 0 = invalid. */
function countRange(range: string, total: number): number {
  let count = 0;
  for (const part of range.split(',')) {
    const bits = part.split('-').map((x) => parseInt(x.trim(), 10));
    if (bits.length === 1 && !isNaN(bits[0])) {
      if (bits[0] >= 1 && bits[0] <= total) count += 1;
    } else if (bits.length === 2 && !isNaN(bits[0]) && !isNaN(bits[1])) {
      if (bits[0] >= 1 && bits[1] <= total && bits[0] <= bits[1]) count += bits[1] - bits[0] + 1;
    }
  }
  return count;
}
const filePages = (f: UFile) => {
  const total = f.pages || 1;
  if (f.mode !== 'custom') return total;
  const c = countRange(f.range, total);
  return c > 0 ? c : total;
};
const rangeInvalid = (f: UFile) => f.mode === 'custom' && countRange(f.range, f.pages || 1) === 0;

/* Price that rolls to its new value. */
const Rolling: React.FC<{ value: number }> = ({ value }) => {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / 420);
      setShown(a + (value - a) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{inr(shown)}</>;
};

export const TgApp: React.FC = () => {
  const reduce = useReducedMotion();
  const [step, setStep] = useState<Step>('home');
  const [ready, setReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [firstName, setFirstName] = useState<string>(tg?.initDataUnsafe?.user?.first_name || '');
  const [machines, setMachines] = useState<Machine[]>([]);
  const [machinesLoaded, setMachinesLoaded] = useState(false);
  const [prices, setPrices] = useState<Prices>({ bw: 2.8, color: 10, bwDuplex: 3.3 });
  const [files, setFiles] = useState<UFile[]>([]);
  const [colorMode, setColorMode] = useState<'bw' | 'color'>('bw');
  const [sides, setSides] = useState<'single' | 'double'>('single');
  const [copies, setCopies] = useState(1);
  const [kioskId, setKioskId] = useState<string | null>(null);
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState<{ code: string; pct: number } | null>(null);
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [failMsg, setFailMsg] = useState('');
  const [lastCode, setLastCode] = useState<Done | null>(() => { try { return JSON.parse(localStorage.getItem(LAST_CODE_KEY) || 'null'); } catch { return null; } });
  const [copied, setCopied] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const flash = useCallback((t: string) => { setToast(t); window.setTimeout(() => setToast(null), 3200); }, []);
  const nameOf = (id: string | null) => machines.find((m) => m.machineId === id)?.displayName || fallbackName(id);

  /* ── Telegram chrome + session ── */
  useEffect(() => {
    if (tg) {
      tg.ready();
      tg.expand();
      try { tg.disableVerticalSwipes?.(); } catch { /* older clients */ }
      try { tg.setHeaderColor?.('#f3f4f6'); tg.setBackgroundColor?.('#f3f4f6'); tg.setBottomBarColor?.('#f3f4f6'); } catch { /* ignore */ }
    }
    (async () => {
      try {
        if (inTelegram) {
          const r = await api.post('/telegram/session', { initData: tg.initData });
          localStorage.setItem(SESSION_KEY, r.data.jwtToken);
          if (r.data.firstName) setFirstName(r.data.firstName);
        } else if (!localStorage.getItem(SESSION_KEY)) {
          setSessionError('Open MIMO from Telegram to print.');
        }
      } catch (e: any) {
        setSessionError(errText(e, 'Could not connect. Please close and open MIMO again.'));
      } finally {
        setReady(true);
      }
    })();
    api.get('/api/machines').then((r) => setMachines((r.data?.machines || []).filter((m: Machine) => m.available))).catch(() => {}).finally(() => setMachinesLoaded(true));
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

  /* ── "Pay" tapped in the chat: /tg?pay=<paymentSessionId>&order=<orderId> → straight to Cashfree ── */
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    const sessionId = qs.get('pay');
    const orderId = qs.get('order');
    if (!sessionId || !orderId || !ready || sessionError) return;
    setStep('paying');
    localStorage.setItem(PENDING_KEY, JSON.stringify({ orderId, kioskId: null, at: Date.now() }));
    let tries = 0;
    const go = async () => {
      const Cashfree = (window as any).Cashfree;
      if (typeof Cashfree !== 'function') {
        if (tries++ < 20) { window.setTimeout(go, 250); return; }
        flash('Payment could not load. Please tap Pay in the chat again.');
        setStep('home');
        return;
      }
      try {
        await Cashfree({ mode: 'production' }).checkout({ paymentSessionId: sessionId, redirectTarget: '_self' });
      } catch {
        flash('Payment could not start. Please tap Pay in the chat again.');
        setStep('home');
      }
    };
    go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sessionError]);

  /* ── Back from Cashfree: /tg?order_id=… ── */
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
          if (r.data?.printCode) { finish({ code: r.data.printCode, kioskId: r.data.directKioskId || null }); return; }
          if (['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED', 'USER_DROPPED'].includes(s) || (s === 'ACTIVE' && i >= 3)) {
            setFailMsg('The payment was not completed, so you were not charged. You can try again.');
            setStep('failed'); haptic.error(); return;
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
  const totalPages = readyFiles.reduce((a, f) => a + filePages(f), 0);
  const anyUploading = files.some((f) => f.status === 'uploading');
  const anyBadRange = readyFiles.some(rangeInvalid);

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
      const pages = f0.pageCount || 1;
      update({ status: 'ready', progress: 100, jobId: f0.jobId, pages, range: `1-${pages}`, file: undefined });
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
      picked.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, file, name: file.name, size: file.size, type: file.type, progress: 2, status: 'uploading', mode: 'all', range: '' });
    }
    if (!picked.length) return;
    setFiles((all) => [...all, ...picked]);
    setStep((s) => (s === 'home' ? 'uploading' : s));
    await Promise.all(picked.map(uploadOne));
  };

  useEffect(() => {
    if (step === 'uploading' && files.length && !anyUploading) {
      if (files.some((f) => f.status === 'ready')) { setStep('options'); haptic.success(); }
    }
  }, [files, step, anyUploading]);

  const updateFile = (id: string, p: Partial<UFile>) => setFiles((all) => all.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const removeFile = (id: string) => { haptic.tap(); setFiles((all) => all.filter((f) => f.id !== id)); };

  /* ── Options / price ── */
  const usable = useMemo(() => machines.filter((m) => (colorMode === 'color' ? supportsColor(m) : true)), [machines, colorMode]);
  useEffect(() => {
    if (!usable.length) return;
    if (!kioskId || !usable.some((m) => m.machineId === kioskId)) setKioskId((usable.find((m) => m.online) || usable[0]).machineId);
  }, [usable, kioskId]);
  useEffect(() => { if (colorMode === 'color') setSides('single'); }, [colorMode]);

  const sheets = sides === 'double' ? Math.ceil(totalPages / 2) : totalPages;
  const rate = colorMode === 'color' ? prices.color : sides === 'double' ? prices.bwDuplex : prices.bw;
  const subtotal = Math.round(sheets * copies * rate * 100) / 100;
  const discount = promo ? Math.round(subtotal * (promo.pct / 100) * 100) / 100 : 0;
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);

  const applyPromo = async () => {
    const code = promoInput.trim().toUpperCase();
    if (!code) return;
    haptic.tap();
    setPromoBusy(true); setPromoError(null);
    try {
      const { data } = await api.get(`/validate-coupon/${encodeURIComponent(code)}`);
      const pct = Number(data?.discountPercentage) || 0;
      if (pct <= 0) throw new Error('This code gives no discount');
      setPromo({ code, pct }); setPromoInput(''); haptic.success();
    } catch (e: any) {
      setPromoError(errText(e, e?.message || 'Invalid promo code')); haptic.error();
    } finally {
      setPromoBusy(false);
    }
  };

  /* ── Pay ── */
  const pay = async () => {
    if (!readyFiles.length || !kioskId || step === 'paying' || anyBadRange) return;
    haptic.tap();
    setStep('paying');
    try {
      const fileConfigs = Object.fromEntries(readyFiles.map((f) => [f.name, f.mode === 'custom' ? { pageSelection: 'custom', pageRange: f.range.replace(/\s+/g, '') } : { pageSelection: 'all', pageRange: `1-${f.pages}` }]));
      const { data } = await api.post('/create-order', {
        jobIds: readyFiles.map((f) => f.jobId),
        printOptions: { colorMode, copies, doubleSided: sides, directKioskId: kioskId, fileConfigs },
        couponCode: promo?.code,
        returnTo: 'telegram',
        customerName: firstName || undefined,
      });
      if (data.printCode) { finish({ code: data.printCode, kioskId }); return; }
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
    setFiles([]); setCopies(1); setSides('single'); setColorMode('bw'); setDone(null); setPromo(null); setPromoInput('');
    window.history.replaceState(null, '', '/tg');
    setStep('home');
  };

  /* ── Telegram MainButton / BackButton ── */
  const primary = useMemo(() => {
    if (sessionError) return null;
    if (step === 'home') return { text: 'Upload a file', onClick: () => fileInput.current?.click(), active: true };
    if (step === 'uploading') return { text: 'Preparing your file…', onClick: () => {}, active: false, progress: true };
    if (step === 'options') return { text: total > 0 ? `Pay ${inr(total)}` : 'Get my code', onClick: pay, active: readyFiles.length > 0 && Boolean(kioskId) && !anyUploading && !anyBadRange };
    if (step === 'paying') return { text: 'Opening payment…', onClick: () => {}, active: false, progress: true };
    if (step === 'done') return { text: 'Print another file', onClick: reset, active: true };
    if (step === 'failed') return { text: 'Try again', onClick: () => { window.history.replaceState(null, '', '/tg'); setStep(readyFiles.length ? 'options' : 'home'); }, active: true };
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, total, readyFiles.length, kioskId, anyUploading, anyBadRange, sessionError]);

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
    btn.setParams({ text: primary.text, color: '#093765', text_color: '#FFFFFF', is_active: primary.active, is_visible: true });
    if ((primary as any).progress) btn.showProgress(false); else btn.hideProgress();
  }, [primary]);

  const canGoBack = step === 'options' || step === 'failed';
  useEffect(() => {
    if (!inTelegram) return;
    const bb = tg.BackButton;
    const handler = () => { haptic.tap(); setStep('home'); setFiles([]); setPromo(null); };
    if (canGoBack) { bb.show(); bb.onClick(handler); } else bb.hide();
    return () => bb.offClick(handler);
  }, [canGoBack]);

  const copyCode = async () => {
    if (!done) return;
    try { await navigator.clipboard.writeText(done.code); } catch { /* ignore */ }
    haptic.success(); setCopied(true); window.setTimeout(() => setCopied(false), 1600);
  };

  /* ───────────────────────────── render ───────────────────────────── */
  const enter = reduce ? {} : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -8 }, transition: { duration: 0.3, ease: [0.16, 1, 0.3, 1] } };
  const onlineCount = machines.filter((m) => m.online).length;

  return (
    <div className="tg-shell mx-auto min-h-[100dvh] w-full max-w-[440px] bg-canvas text-ink">
      <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { onPick(e.target.files); e.target.value = ''; }} />

      <header className="flex h-14 items-center justify-between px-4">
        <Wordmark className="text-[24px]" />
        {ready && !sessionError && step === 'home' && (
          <StatusPill tone={onlineCount ? 'success' : 'neutral'}>{machinesLoaded ? `${onlineCount} machine${onlineCount === 1 ? '' : 's'} ready` : 'Checking…'}</StatusPill>
        )}
        {!inTelegram && canGoBack && <TextButton onClick={() => { setStep('home'); setFiles([]); }}>Start over</TextButton>}
      </header>

      <AnimatePresence mode="wait">
        {!ready && (
          <motion.div key="boot" {...enter} className="flex min-h-[70dvh] items-center justify-center"><Loader2 className="size-7 animate-spin text-brand-text" /></motion.div>
        )}

        {ready && sessionError && (
          <motion.main key="err" {...enter} className="flex min-h-[70dvh] flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="flex size-16 items-center justify-center rounded-[20px] bg-brand-soft text-brand-text"><ShieldCheck className="size-8" /></span>
            <h1 className="text-[24px] font-semibold tracking-tight">Open MIMO in Telegram</h1>
            <p className="text-[15px] text-ink-2">{sessionError}</p>
            <a className="mt-2 inline-flex h-[52px] items-center justify-center rounded-[14px] bg-brand px-6 text-[16px] font-semibold text-on-brand" href="https://t.me/MimoPrint_bot">Open @MimoPrint_bot</a>
          </motion.main>
        )}

        {/* ── HOME ── */}
        {ready && !sessionError && step === 'home' && (
          <motion.main key="home" {...enter} className="px-4 pb-6">
            <section className="tg-hero relative overflow-hidden rounded-[20px] bg-brand px-5 pb-5 pt-6 text-on-brand">
              <div className="relative z-10 max-w-[64%]">
                <p className="text-[14px] font-medium text-white/70">{firstName ? `Hi ${firstName}` : 'Welcome'}</p>
                <h1 className="mt-1.5 text-[28px] font-semibold leading-[1.08] tracking-[-0.03em]">Print anything. Collect it in seconds.</h1>
              </div>
              <div className="tg-printer" aria-hidden>
                <div className="tg-printer-body"><span className="tg-printer-screen" /><span className="tg-printer-slot" /></div>
                <div className="tg-paper tg-paper--a"><i /><i /><i /><i /></div>
                <div className="tg-paper tg-paper--b"><i /><i /><i /></div>
              </div>
            </section>

            <motion.button
              type="button"
              whileTap={reduce ? undefined : { scale: 0.985 }}
              onClick={() => { haptic.tap(); fileInput.current?.click(); }}
              className="tg-drop mt-4 flex w-full items-center gap-4 rounded-[20px] bg-surface p-4 text-left"
            >
              <span className="flex size-14 shrink-0 items-center justify-center rounded-[14px] bg-brand-soft text-brand-text"><UploadCloud className="size-7" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-semibold tracking-tight">Upload files</span>
                <span className="mt-0.5 block text-[13px] text-ink-3">PDF, photos, Word, PowerPoint up to {MAX_MB} MB</span>
              </span>
              <ArrowUpRight className="tg-nudge size-5 text-brand-text" />
            </motion.button>

            {lastCode && (
              <Group title="Your last code">
                <Row label={<span className="text-[24px] font-semibold tracking-[0.2em] tabular-nums">{lastCode.code}</span>} detail={`Type it on ${nameOf(lastCode.kioskId)}`} />
              </Group>
            )}

            <Group title="Machines" footer="Live status. Pick your machine after you upload.">
              {!machinesLoaded && <div className="tg-skel h-[60px]" />}
              {machinesLoaded && machines.length === 0 && <Row label="No machine is available right now" />}
              {machines.map((m) => (
                <Row
                  key={m.machineId}
                  icon={<Printer className="size-5" />}
                  label={m.displayName}
                  detail={<span className="inline-flex items-center gap-1"><MapPin className="size-3" />{m.locationName ? `${m.locationName}${m.details ? `, ${m.details}` : ''}` : 'Location coming soon'}</span>}
                  trailing={<span className="flex shrink-0 items-center gap-1.5">{supportsColor(m) && <StatusPill tone="brand">Colour</StatusPill>}<StatusPill tone={m.online ? 'success' : 'neutral'}>{m.online ? 'Ready' : 'Offline'}</StatusPill></span>}
                />
              ))}
            </Group>

            <Group title="How it works">
              {[['Upload your file', 'Documents and photos'], ['Choose pages, colour and printer', 'See the price as you go'], ['Pay with UPI or card', 'Secured by Cashfree'], ['Type your 4-digit code at the machine', 'Collect your pages from the slot']].map(([a, b], i) => (
                <Row key={a} icon={<span className="flex size-7 items-center justify-center rounded-full bg-brand-soft text-[13px] font-semibold text-brand-text">{i + 1}</span>} label={a} detail={b} />
              ))}
            </Group>
            {!inTelegram && <ActionBarSpacer />}
          </motion.main>
        )}

        {/* ── UPLOAD + OPTIONS ── */}
        {ready && !sessionError && step === 'paying' && files.length === 0 && (
          <motion.main key="chatpay" {...enter} className="flex min-h-[70dvh] flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="tg-pulse flex size-[72px] items-center justify-center rounded-[22px] bg-brand-soft text-brand-text"><ShieldCheck className="size-8" /></span>
            <h1 className="text-[24px] font-semibold tracking-tight">Opening secure payment</h1>
            <p className="text-[15px] text-ink-2">UPI or card, secured by Cashfree.</p>
          </motion.main>
        )}

        {ready && !sessionError && (step === 'uploading' || step === 'options' || (step === 'paying' && files.length > 0)) && (
          <motion.main key="flow" {...enter} className="px-4 pb-6">
            <div className="pb-1 pt-1">
              <h1 className="text-[30px] font-semibold leading-[1.1] tracking-[-0.03em]">{step === 'uploading' ? 'Preparing your files' : 'Print options'}</h1>
              <p className="mt-1.5 text-[15px] text-ink-2">{step === 'uploading' ? 'Counting pages and getting them ready to print.' : `${totalPages} page${totalPages === 1 ? '' : 's'} selected`}</p>
            </div>

            <Group title="Files" footer={step !== 'paying' ? <TextButton className="-ml-2" onClick={() => fileInput.current?.click()}><Plus className="size-4" /> Add another file</TextButton> : undefined}>
              <AnimatePresence initial={false}>
                {files.map((f) => (
                  <motion.div key={f.id} layout={!reduce} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} className="border-t border-hairline px-4 py-3 first:border-t-0">
                    <div className="flex items-center gap-3">
                      <span className={`flex size-10 shrink-0 items-center justify-center rounded-[12px] ${f.status === 'error' ? 'bg-danger-soft text-danger' : 'bg-brand-soft text-brand-text'}`}>
                        {f.type.startsWith('image/') ? <ImageIcon className="size-5" /> : <FileText className="size-5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{f.name}</span>
                        <span className="mt-0.5 block text-[13px] text-ink-3">
                          {f.status === 'uploading' && `Uploading ${f.progress}%`}
                          {f.status === 'ready' && `${f.pages} page${f.pages === 1 ? '' : 's'}, ${kb(f.size)}`}
                          {f.status === 'error' && <span className="text-danger">{f.error}</span>}
                        </span>
                      </span>
                      {f.status === 'uploading' && <Loader2 className="size-5 animate-spin text-brand-text" />}
                      {f.status !== 'uploading' && step !== 'paying' && (
                        <button type="button" onClick={() => removeFile(f.id)} aria-label={`Remove ${f.name}`} className="press flex size-9 items-center justify-center rounded-full text-ink-3 active:bg-surface-2"><Trash2 className="size-[18px]" /></button>
                      )}
                    </div>
                    {f.status === 'uploading' && <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-surface-2"><div className="tg-bar h-full rounded-full bg-brand" style={{ transform: `scaleX(${f.progress / 100})` }} /></div>}
                    {f.status === 'ready' && (f.pages || 1) > 1 && (
                      <div className="mt-3 space-y-2">
                        <Segmented label={`Pages of ${f.name}`} value={f.mode} onChange={(v) => { haptic.select(); updateFile(f.id, { mode: v, range: v === 'custom' ? '' : `1-${f.pages}` }); }} options={[{ value: 'all', label: `All ${f.pages}` }, { value: 'custom', label: 'Custom' }]} />
                        {f.mode === 'custom' && (
                          <div>
                            <input
                              className={`${inputClass} h-11 text-[15px]`}
                              inputMode="numeric"
                              value={f.range}
                              placeholder={`e.g. 1-3, 5 (max ${f.pages})`}
                              onChange={(e) => updateFile(f.id, { range: e.target.value.replace(/[^\d,\-\s]/g, '') })}
                              aria-label={`Pages to print from ${f.name}`}
                            />
                            <p className={`mt-1.5 px-1 text-[13px] ${rangeInvalid(f) ? 'text-danger' : 'text-ink-3'}`}>
                              {rangeInvalid(f) ? `Use page numbers from 1 to ${f.pages}, like 1-3, 5` : `${filePages(f)} of ${f.pages} pages will print`}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                ))}
              </AnimatePresence>
            </Group>

            {step !== 'uploading' && (
              <>
                <Group title="Print in" bodyClassName="bg-transparent overflow-visible">
                  <div className="grid grid-cols-2 gap-3">
                    {([['bw', 'Black & white', prices.bw], ['color', 'Colour', prices.color]] as const).map(([v, label, p]) => {
                      const on = colorMode === v;
                      const disabled = step === 'paying' || (v === 'color' && !machines.some(supportsColor));
                      return (
                        <motion.button
                          key={v}
                          type="button"
                          whileTap={reduce || disabled ? undefined : { scale: 0.97 }}
                          disabled={disabled}
                          onClick={() => { haptic.select(); setColorMode(v); }}
                          aria-pressed={on}
                          className={`relative flex flex-col items-start gap-1 rounded-[20px] bg-surface p-4 text-left transition-shadow disabled:opacity-40 ${on ? 'shadow-[0_0_0_2px_var(--brand)]' : ''}`}
                        >
                          <span className={`tg-swatch ${v === 'color' ? 'tg-swatch--color' : 'tg-swatch--bw'}`} />
                          <span className="mt-2 text-[16px] font-semibold">{label}</span>
                          <span className="text-[13px] tabular-nums text-ink-3">{inr(p)} per page</span>
                          {on && <span className="absolute right-3 top-3 flex size-6 items-center justify-center rounded-full bg-brand text-on-brand"><Check className="size-3.5" strokeWidth={3} /></span>}
                        </motion.button>
                      );
                    })}
                  </div>
                </Group>

                <Group title="Layout">
                  <Row label="Sides" detail={colorMode === 'color' ? 'Colour prints on one side' : sides === 'double' ? `${inr(prices.bwDuplex)} per sheet` : undefined} trailing={
                    <Segmented className="w-[150px]" label="Sides" value={sides} onChange={(v) => { haptic.select(); setSides(v); }} options={[{ value: 'single', label: 'One' }, { value: 'double', label: 'Both', disabled: colorMode === 'color' }]} />
                  } />
                  <Row label="Copies" trailing={<Stepper value={copies} min={1} max={20} onDecrement={() => { haptic.select(); setCopies((c) => Math.max(1, c - 1)); }} onIncrement={() => { haptic.select(); setCopies((c) => Math.min(20, c + 1)); }} />} />
                </Group>

                <Group title="Printer" footer={colorMode === 'color' ? 'Only machines that print colour are shown.' : undefined}>
                  {usable.map((m) => (
                    <ChoiceRow
                      key={m.machineId}
                      label={m.displayName}
                      badge={<StatusPill tone={m.online ? 'success' : 'neutral'}>{m.online ? 'Ready' : 'Offline'}</StatusPill>}
                      detail={m.locationName ? `${m.locationName}${m.details ? `, ${m.details}` : ''}` : 'Location coming soon'}
                      selected={kioskId === m.machineId}
                      onSelect={() => { haptic.select(); setKioskId(m.machineId); }}
                      disabled={step === 'paying'}
                    />
                  ))}
                  {usable.length === 0 && <Row label="No machine is available for this right now" />}
                </Group>

                <Group title="Promo code">
                  {promo ? (
                    <Row icon={<TicketPercent className="size-5 text-success" />} label={<span className="font-semibold tracking-wide">{promo.code}</span>} detail={`${promo.pct}% off applied`} trailing={
                      <button type="button" onClick={() => { haptic.tap(); setPromo(null); }} className="press flex size-9 items-center justify-center rounded-full text-ink-3 active:bg-surface-2" aria-label="Remove promo code"><X className="size-[18px]" /></button>
                    } />
                  ) : (
                    <div className="px-4 py-3">
                      <div className="flex gap-2">
                        <input
                          className={`${inputClass} h-11 flex-1 uppercase text-[15px] tracking-wide`}
                          value={promoInput}
                          placeholder="Enter code"
                          autoCapitalize="characters"
                          onChange={(e) => { setPromoInput(e.target.value); setPromoError(null); }}
                          onKeyDown={(e) => { if (e.key === 'Enter') applyPromo(); }}
                          aria-label="Promo code"
                        />
                        <button type="button" onClick={applyPromo} disabled={!promoInput.trim() || promoBusy} className="press inline-flex h-11 min-w-[84px] items-center justify-center rounded-[14px] bg-brand-soft px-4 text-[15px] font-semibold text-brand-text disabled:opacity-40">
                          {promoBusy ? <Loader2 className="size-4 animate-spin" /> : 'Apply'}
                        </button>
                      </div>
                      {promoError && <p className="mt-1.5 px-1 text-[13px] text-danger">{promoError}</p>}
                    </div>
                  )}
                </Group>

                <section className="tg-ticket mt-6 rounded-[20px] bg-surface">
                  <div className="space-y-2 px-4 pb-3 pt-4 text-[15px]">
                    <div className="flex justify-between text-ink-2"><span>{sheets} {sides === 'double' ? 'sheet' : 'page'}{sheets === 1 ? '' : 's'} × {copies} {copies === 1 ? 'copy' : 'copies'}</span><span className="tabular-nums">{inr(subtotal)}</span></div>
                    {promo && <div className="flex justify-between text-success"><span>Promo {promo.code}</span><span className="tabular-nums">-{inr(discount)}</span></div>}
                  </div>
                  <div className="tg-perf" aria-hidden />
                  <div className="flex items-end justify-between px-4 pb-4 pt-3">
                    <div>
                      <p className="text-[13px] text-ink-3">Total</p>
                      <p className="mt-0.5 flex items-center gap-1 text-[12px] text-ink-3"><ShieldCheck className="size-3.5" /> UPI and cards via Cashfree</p>
                    </div>
                    <p className="text-[34px] font-semibold leading-none tracking-[-0.03em] tabular-nums"><Rolling value={total} /></p>
                  </div>
                </section>
                {!inTelegram && <ActionBarSpacer />}
              </>
            )}
          </motion.main>
        )}

        {/* ── VERIFYING ── */}
        {ready && !sessionError && step === 'verifying' && (
          <motion.main key="verify" {...enter} className="flex min-h-[70dvh] flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="tg-pulse flex size-[72px] items-center justify-center rounded-[22px] bg-brand-soft text-brand-text"><Printer className="size-8" /></span>
            <h1 className="text-[24px] font-semibold tracking-tight">Confirming your payment</h1>
            <p className="text-[15px] text-ink-2">This takes a few seconds.</p>
          </motion.main>
        )}

        {/* ── DONE ── */}
        {ready && !sessionError && step === 'done' && done && (
          <motion.main key="done" {...enter} className="px-4 pb-6 text-center">
            <div className="relative flex flex-col items-center pt-6">
              {!reduce && <div className="tg-burst" aria-hidden>{Array.from({ length: 20 }).map((_, i) => <span key={i} style={{ '--a': `${(i / 20) * 360}deg`, '--d': `${64 + (i % 5) * 16}px`, '--t': `${(i % 4) * 40}ms`, '--c': i % 3 === 0 ? 'var(--brand)' : i % 3 === 1 ? 'var(--success)' : '#9db5d4' } as React.CSSProperties} />)}</div>}
              <motion.span initial={reduce ? false : { scale: 0.4, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 18 }} className="flex size-16 items-center justify-center rounded-[20px] bg-success-soft text-success"><Check className="size-8" strokeWidth={2.5} /></motion.span>
              <h1 className="mt-4 text-[30px] font-semibold leading-[1.1] tracking-[-0.03em]">You're all set</h1>
              <p className="mt-1.5 text-[15px] text-ink-2">Type this code on <span className="font-semibold text-ink">{nameOf(done.kioskId)}</span></p>
            </div>
            <div className="mt-6 flex justify-center gap-2.5 [perspective:700px]" aria-label={`Print code ${done.code.split('').join(' ')}`}>
              {done.code.split('').map((d, i) => (
                <motion.span key={i} initial={reduce ? false : { rotateX: -90, opacity: 0 }} animate={{ rotateX: 0, opacity: 1 }} transition={{ delay: 0.15 + i * 0.09, type: 'spring', stiffness: 260, damping: 20 }} className="tg-digit flex h-[84px] w-[66px] items-center justify-center rounded-[18px] bg-brand text-[44px] font-semibold tabular-nums text-on-brand">{d}</motion.span>
              ))}
            </div>
            <TextButton className="mx-auto mt-3" onClick={copyCode}>{copied ? <><Check className="size-4" /> Copied</> : <><Copy className="size-4" /> Copy code</>}</TextButton>
            <Group title="At the machine" className="text-left" footer="We also sent this code to your Telegram chat.">
              <Row icon={<span className="flex size-7 items-center justify-center rounded-full bg-brand-soft text-[13px] font-semibold text-brand-text">1</span>} label={`Tap the screen on ${nameOf(done.kioskId)}`} />
              <Row icon={<span className="flex size-7 items-center justify-center rounded-full bg-brand-soft text-[13px] font-semibold text-brand-text">2</span>} label={<>Type <span className="font-semibold tabular-nums">{done.code}</span></>} />
              <Row icon={<span className="flex size-7 items-center justify-center rounded-full bg-brand-soft text-[13px] font-semibold text-brand-text">3</span>} label="Collect your pages from the slot below" />
            </Group>
            {!inTelegram && <ActionBarSpacer />}
          </motion.main>
        )}

        {/* ── FAILED ── */}
        {ready && !sessionError && step === 'failed' && (
          <motion.main key="failed" {...enter} className="flex min-h-[70dvh] flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="flex size-16 items-center justify-center rounded-[20px] bg-danger-soft text-danger"><X className="size-8" /></span>
            <h1 className="text-[24px] font-semibold tracking-tight">Payment not completed</h1>
            <p className="text-[15px] text-ink-2">{failMsg}</p>
            {!inTelegram && <TextButton onClick={() => setStep(readyFiles.length ? 'options' : 'home')}><RotateCcw className="size-4" /> Try again</TextButton>}
          </motion.main>
        )}
      </AnimatePresence>

      {!inTelegram && primary && ready && !sessionError && (
        <ActionBar>
          <PrimaryButton onClick={primary.onClick} disabled={!primary.active} loading={Boolean((primary as any).progress)}>{primary.text}</PrimaryButton>
        </ActionBar>
      )}

      <AnimatePresence>
        {toast && (
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 16 }} className="fixed inset-x-4 bottom-[104px] z-40 mx-auto max-w-[408px] rounded-[14px] bg-ink px-4 py-3 text-[14px] font-medium text-white shadow-lg">{toast}</motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
