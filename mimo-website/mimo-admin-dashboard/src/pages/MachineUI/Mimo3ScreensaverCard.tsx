import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Upload, Volume2, VolumeX } from 'lucide-react';
import api from '../../api';
import { errorMessage } from '../../hooks/useLiveQuery';

const KIOSK_ID = 'SV-003';
const MAX_MB = 25;

interface Saved {
  video: string | null;
  playSound: boolean;
}

/** True when the file holds H.265 video (iPhone "High Efficiency"), which the kiosk's browser cannot play. */
async function isH265(file: File) {
  const text = new TextDecoder('latin1').decode(await file.arrayBuffer());
  return text.includes('hvc1') || text.includes('hev1');
}

/** Why this file cannot be used on the kiosk, or null when it is fine. */
async function fileProblem(file: File): Promise<string | null> {
  if (!['video/mp4', 'video/webm'].includes(file.type)) {
    return 'Please choose an MP4 video. Tip: send the video to yourself on WhatsApp and download it, which turns it into MP4.';
  }
  if (file.size > MAX_MB * 1024 * 1024) {
    return `This video is ${(file.size / 1024 / 1024).toFixed(0)} MB. The limit is ${MAX_MB} MB, so please shorten or compress it.`;
  }
  if (await isH265(file)) {
    return 'The machine cannot play this video format (H.265). Tip: send it to yourself on WhatsApp and upload the downloaded copy.';
  }
  return null;
}

/** MIMO 3.0 screensaver: one uploaded video, or the built-in screensaver when there is none. */
export const Mimo3ScreensaverCard: React.FC = () => {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .get('/admin/screensaver', { params: { kioskId: KIOSK_ID } })
      .then(({ data }) => setSaved({ video: (!data.useGlobalFallback && data.videos?.[0]) || null, playSound: Boolean(data.playSound) }))
      .catch((err) => setNotice({ ok: false, text: errorMessage(err) }));
  }, []);

  const store = async (next: Saved) => {
    await api.post('/admin/screensaver', {
      kioskId: KIOSK_ID,
      videos: next.video ? [next.video] : [],
      playSound: next.playSound,
      useGlobalFallback: !next.video,
    });
    setSaved(next);
  };

  const run = async (label: string, success: string, action: () => Promise<void>) => {
    setBusy(label);
    setNotice(null);
    try {
      await action();
      setNotice({ ok: true, text: success });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const upload = (file: File) =>
    run('Uploading…', 'Saved. MIMO 3.0 shows this video within about a minute.', async () => {
      const problem = await fileProblem(file);
      if (problem) throw new Error(problem);
      const { data } = await api.post('/admin/upload-url', {
        fileName: file.name,
        contentType: file.type,
        purpose: 'screensaver',
        kioskId: KIOSK_ID,
        fileSizeBytes: file.size,
      });
      const put = await fetch(data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': data.contentType }, body: file });
      if (!put.ok) throw new Error(`The upload failed (${put.status}). Please try again.`);
      await store({ video: data.fileUrl, playSound: saved?.playSound ?? false });
    });

  const button = 'h-10 px-4 inline-flex items-center gap-2 rounded-xl text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
  const secondary = `${button} border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-1)]`;

  return (
    <section aria-label="MIMO 3.0 screensaver" className="p-4 sm:p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-4">
      <div>
        <h2 className="font-semibold text-[var(--text-1)]">MIMO 3.0 screensaver</h2>
        <p className="text-xs text-[var(--text-3)] mt-0.5">
          {!saved ? 'Loading…' : saved.video ? 'Showing your video when nobody is using the machine.' : 'Showing the built-in screensaver. Upload a video to replace it.'}
        </p>
      </div>

      {saved?.video && (
        <video key={saved.video} src={saved.video} controls muted loop playsInline preload="metadata" className="w-full aspect-video rounded-xl bg-black object-cover" />
      )}

      {notice && (
        <p role="status" className={`text-sm font-medium ${notice.ok ? 'text-emerald-600' : 'text-red-500'}`}>{notice.text}</p>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/webm"
        aria-label="Choose a screensaver video"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) upload(file);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!saved || !!busy}
          onClick={() => fileRef.current?.click()}
          className={`${button} bg-[var(--text-1)] text-[var(--surface)]`}
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
          {busy || (saved?.video ? 'Change video' : 'Upload video')}
        </button>
        {saved?.video && (
          <>
            <button
              type="button"
              aria-pressed={saved.playSound}
              disabled={!!busy}
              onClick={() => run('Saving…', saved.playSound ? 'Sound is off.' : 'Sound is on.', () => store({ ...saved, playSound: !saved.playSound }))}
              className={secondary}
            >
              {saved.playSound ? <Volume2 size={15} /> : <VolumeX size={15} />}
              {saved.playSound ? 'Sound on' : 'Sound off'}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run('Saving…', 'MIMO 3.0 goes back to the built-in screensaver.', () => store({ video: null, playSound: false }))}
              className={secondary}
            >
              Use built-in
            </button>
          </>
        )}
        <button
          type="button"
          disabled={!!busy}
          onClick={() =>
            run('Sending…', 'Refresh sent. MIMO 3.0 reloads within 30 seconds, once nobody is using it.', async () => {
              await api.post(`/admin/kiosk-themes/refresh/${KIOSK_ID}`);
            })
          }
          className={secondary}
        >
          <RefreshCw size={15} /> Refresh 3.0 screen
        </button>
      </div>
      <p className="text-xs text-[var(--text-3)]">MP4, up to {MAX_MB} MB. Wide (landscape) videos fill the screen best.</p>
    </section>
  );
};
