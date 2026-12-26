import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { HandTap, Sparkle, ShieldCheck, Lightning, FileText } from '@phosphor-icons/react';

interface AddsProps {
  isActive: boolean;
  onTap: () => void;
  onTimeoutChange?: (seconds: number) => void;
  kioskId?: string | null;
}

const BACKEND_URL = "https://old-api-removed.invalid";

/**
 * Normalizes media URLs for kiosk screensaver playback:
 * 1. Converts Google Cloud Storage URLs (storage.googleapis.com) to Firebase Storage URLs
 *    (firebasestorage.googleapis.com) which permit public unauthenticated reads under /screensaver/** rules.
 * 2. Converts Google Drive preview links to direct streaming/download links.
 */
export function resolveScreensaverMediaUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const gcsMatch = trimmed.match(/^https:\/\/storage\.googleapis\.com\/([^/]+)\/(.+)$/);
  if (gcsMatch) {
    const bucket = gcsMatch[1];
    const objectPath = decodeURIComponent(gcsMatch[2]);
    return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(objectPath)}?alt=media`;
  }

  const driveMatch = trimmed.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (driveMatch) {
    const fileId = driveMatch[1];
    return `https://drive.google.com/uc?export=download&id=${fileId}`;
  }

  return trimmed;
}

// Isolated Leaf Clock Component: updates every second WITHOUT re-rendering the parent or video element
function ScreensaverClock({ className }: { className?: string }) {
  const [timeStr, setTimeStr] = useState('');
  const [dateStr, setDateStr] = useState('');

  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setTimeStr(
        now.toLocaleTimeString('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        }).toUpperCase()
      );
      setDateStr(
        now.toLocaleDateString('en-IN', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        })
      );
    };
    updateClock();
    const clockTimer = setInterval(updateClock, 1000);
    return () => clearInterval(clockTimer);
  }, []);

  return (
    <div className={className}>
      <div className="font-mono text-[30px] font-black tracking-tight text-white drop-shadow-md">
        {timeStr}
      </div>
      <div className="text-[13px] font-semibold text-slate-300">{dateStr}</div>
    </div>
  );
}

// Drop videos this browser cannot play. An iPhone .mov (QuickTime) never even starts loading in the
// kiosks' Chromium / Android WebView (canPlayType('video/quicktime') === ''), which left the screensaver
// stuck on its dark placeholder ("blue screen" on MIMO 2.0, 2026-11-26). Upload .mp4 (H.264) instead.
const VIDEO_MIME: Record<string, string> = { mov: 'video/quicktime', qt: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv' };
function playableOnly(urls: string[]): string[] {
  if (typeof document === 'undefined') return urls;
  const probe = document.createElement('video');
  return urls.filter((u) => {
    if (/^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//i.test(u)) {
      console.warn('[screensaver] skipping YouTube link (upload an .mp4 instead):', u.slice(0, 120));
      return false;
    }
    const ext = (u.split('?')[0].split('.').pop() || '').toLowerCase();
    const mime = VIDEO_MIME[ext];
    if (!mime) return true;
    const ok = probe.canPlayType(mime) !== '';
    if (!ok) console.warn(`[screensaver] skipping ${ext} file this browser cannot play:`, u.slice(0, 120));
    return ok;
  });
}

export function Adds({ isActive, onTap, onTimeoutChange, kioskId }: AddsProps) {
  const [currentVideoIndex, setCurrentVideoIndex] = useState(0);
  const [videos, setVideos] = useState<string[]>([]);
  const [playSound, setPlaySound] = useState(false);
  const [isMutedFallback, setIsMutedFallback] = useState(false);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const applyPlaylist = useCallback((next: string[]) => {
    setVideos((prev) =>
      prev.length === next.length && prev.every((url, i) => url === next[i]) ? prev : next
    );
  }, []);

  // Fetch dynamic screen saver configuration directly from Firestore or admin backend
  useEffect(() => {
    const fetchScreenSaverConfig = async () => {
      const cleanKioskId = kioskId ? kioskId.trim().toUpperCase() : null;

      // 1. Try Firestore REST: per-kiosk document first if kioskId is present
      if (cleanKioskId) {
        try {
          const fsKioskRes = await fetch(
            `https://firestore.googleapis.com/v1/projects/old-project-removed/databases/(default)/documents/kiosk_screensavers/${encodeURIComponent(cleanKioskId)}`
          );
          if (fsKioskRes.ok) {
            const docData = await fsKioskRes.json();
            const fields = docData.fields || {};
            const isFallback = fields.useGlobalFallback?.booleanValue;
            const values = fields.videos?.arrayValue?.values;

            if (!isFallback && values && Array.isArray(values) && values.length > 0) {
              const videoUrls = values
                .map((v: any) => resolveScreensaverMediaUrl(v.stringValue))
                .filter(Boolean);
              if (videoUrls.length > 0) {
                applyPlaylist(playableOnly(videoUrls));
                if (fields.playSound && typeof fields.playSound.booleanValue === 'boolean') {
                  setPlaySound(fields.playSound.booleanValue);
                }
                if (fields.idleTimeoutSeconds && onTimeoutChange) {
                  const sec = parseInt(fields.idleTimeoutSeconds.integerValue || '60', 10);
                  if (sec > 0) onTimeoutChange(sec);
                }
                return;
              }
            }
          }
        } catch (fsKioskErr) {
          console.warn(`Firestore REST per-kiosk fetch error for ${cleanKioskId}:`, fsKioskErr);
        }
      }

      // 2. Try Firestore REST for Global Default screensaver
      try {
        const fsRes = await fetch(
          "https://firestore.googleapis.com/v1/projects/old-project-removed/databases/(default)/documents/mimo_settings/screensaver"
        );
        if (fsRes.ok) {
          const docData = await fsRes.json();
          let hasGlobalVideos = false;
          if (
            docData.fields &&
            docData.fields.videos &&
            docData.fields.videos.arrayValue &&
            docData.fields.videos.arrayValue.values
          ) {
            const videoUrls = docData.fields.videos.arrayValue.values
              .map((v: any) => resolveScreensaverMediaUrl(v.stringValue))
              .filter(Boolean);
            if (videoUrls.length > 0) {
              applyPlaylist(playableOnly(videoUrls));
              hasGlobalVideos = true;
            }
          }
          if (docData.fields?.playSound && typeof docData.fields.playSound.booleanValue === 'boolean') {
            setPlaySound(docData.fields.playSound.booleanValue);
          }
          if (docData.fields?.idleTimeoutSeconds && onTimeoutChange) {
            const sec = parseInt(docData.fields.idleTimeoutSeconds.integerValue || '60', 10);
            if (sec > 0) onTimeoutChange(sec);
          }
          // If global videos were loaded, return; otherwise continue to backend API fallback
          if (hasGlobalVideos) {
            return;
          }
        }
      } catch (fsErr) {
        console.warn("Firestore REST global fetch error, falling back to backend API:", fsErr);
      }

      // 3. Fallback to Backend API (which also handles per-kiosk resolution and fallback)
      try {
        const targetUrl = cleanKioskId
          ? `${BACKEND_URL}/api/screensaver?kioskId=${encodeURIComponent(cleanKioskId)}`
          : `${BACKEND_URL}/api/screensaver`;
        const res = await fetch(targetUrl);
        if (res.ok) {
          const data = await res.json();
          if (data.videos && Array.isArray(data.videos) && data.videos.length > 0) {
            const videoUrls = data.videos
              .map((v: string) => resolveScreensaverMediaUrl(v))
              .filter(Boolean);
            if (videoUrls.length > 0) {
              applyPlaylist(playableOnly(videoUrls));
            }
          } else {
            // Admin removed every video: drop the stale in-memory playlist so the welcome screen returns.
            setVideos([]);
          }
          if (typeof data.playSound === 'boolean') {
            setPlaySound(data.playSound);
          }
          if (data.idleTimeoutSeconds && onTimeoutChange) {
            onTimeoutChange(data.idleTimeoutSeconds);
          }
        }
      } catch (err) {
        console.warn("Could not load dynamic screensaver config, using defaults:", err);
      }
    };

    fetchScreenSaverConfig();
    const interval = setInterval(fetchScreenSaverConfig, 30000); // Re-check config every 30 seconds
    return () => clearInterval(interval);
  }, [kioskId, onTimeoutChange, applyPlaylist]);

  // Teardown video element and frame buffers cleanly to prevent Pi memory leak
  const purgeVideoBuffers = useCallback(() => {
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.removeAttribute('src');
        videoRef.current.load();
      } catch (e) {
        // ignore teardown error
      }
    }
  }, []);

  // Dismiss handler that halts video decoding instantly and prevents synthetic click fallthrough
  const handleDismiss = useCallback((e?: React.SyntheticEvent) => {
    if (e) {
      e.stopPropagation();
      if ('preventDefault' in e && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
    }
    purgeVideoBuffers();
    onTap();
  }, [purgeVideoBuffers, onTap]);

  useEffect(() => {
    if (isActive) {
      setCurrentVideoIndex(0);
      setIsVideoReady(false);
      setIsMutedFallback(false);
    }
  }, [isActive]);

  // Release decoder buffers when a <video> element detaches (React passes null for the outgoing element).
  const setVideoElement = useCallback((el: HTMLVideoElement | null) => {
    if (!el) purgeVideoBuffers();
    videoRef.current = el;
  }, [purgeVideoBuffers]);

  const isImageUrl = (url: string) => {
    if (!url) return false;
    const cleanUrl = decodeURIComponent(url.split('?')[0]).toLowerCase();
    return cleanUrl.endsWith('.jpg') || 
           cleanUrl.endsWith('.jpeg') || 
           cleanUrl.endsWith('.png') || 
           cleanUrl.endsWith('.webp') || 
           cleanUrl.endsWith('.gif') || 
           cleanUrl.includes('/images/') || 
           cleanUrl.includes('image_');
  };

  const handleVideoEnd = useCallback(() => {
    if (videos.length === 0) return;
    if (videos.length === 1) {
      const vid = videoRef.current;
      if (vid) {
        vid.currentTime = 0;
        vid.play().catch(() => {});
      }
      return;
    }
    setCurrentVideoIndex((prevIndex) => (prevIndex + 1) % videos.length);
  }, [videos.length]);

  const handleMediaError = useCallback((failedUrl: string) => {
    console.warn("Media failed to play/load, removing broken URL:", failedUrl);
    setVideos((prev) => {
      const updated = prev.filter((url) => url !== failedUrl);
      return updated;
    });
    setCurrentVideoIndex(0);
  }, []);

  // Watchdog timer: 8s for images, 60s max for videos to prevent stuck black screens
  useEffect(() => {
    if (!isActive || videos.length === 0) return;
    const currentUrl = videos[currentVideoIndex];
    if (!currentUrl) return;
    const isImg = isImageUrl(currentUrl);
    const timeoutMs = isImg ? 8000 : 60000;
    const timer = setTimeout(() => {
      handleVideoEnd();
    }, timeoutMs);
    return () => clearTimeout(timer);
  }, [isActive, currentVideoIndex, videos, handleVideoEnd]);

  // Autoplay and volume control with robust muted start for Android WebViews & emulators
  useEffect(() => {
    const currentUrl = videos[currentVideoIndex];
    if (isActive && videoRef.current && currentUrl && !isImageUrl(currentUrl)) {
      const vid = videoRef.current;
      vid.muted = true; // Always guarantee muted start for zero-touch autoplay approval
      const playPromise = vid.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            // Once playing, ensure volume is 1.0 and unmute if sound is enabled
            if (playSound && !isMutedFallback) {
              try {
                vid.volume = 1.0;
                vid.muted = false;
                // Chrome pauses (rather than errors on) a video that is unmuted without prior user
                // activation. Detect that, fall back to muted playback so the video keeps running, and
                // log why there is no sound (kiosk needs --autoplay-policy=no-user-gesture-required).
                window.setTimeout(() => {
                  if (vid.isConnected && vid.paused) {
                    console.warn("[screensaver] unmuted playback was blocked by the autoplay policy; playing muted. Launch the kiosk browser with --autoplay-policy=no-user-gesture-required to enable sound.");
                    vid.muted = true;
                    setIsMutedFallback(true);
                    vid.play().catch(() => {});
                  }
                }, 300);
              } catch {
                vid.muted = true;
              }
            }
          })
          .catch((err) => {
            console.warn("Autoplay attempt blocked by device policy:", err);
            vid.muted = true;
            setIsMutedFallback(true);
            vid.play().catch((e) => {
              console.warn("Muted autoplay also deferred by policy:", e);
              // Do not remove URL: autoplay restrictions are not media decode failures
            });
          });
      }
    }
  }, [isActive, currentVideoIndex, playSound, isMutedFallback, videos]);

  // No ads/videos uploaded for this kiosk: keep the normal welcome screen instead of covering it with the
  // dark built-in placeholder, which customers took for an error screen ("blue screen", MIMO 2.0, 2026-11-26).
  // Upload media in the admin screensaver page and the screensaver shows again automatically.
  const hasUploadedMedia = videos.length > 0;
  useEffect(() => {
    if (isActive && !hasUploadedMedia) onTap();
  }, [isActive, hasUploadedMedia, onTap]);

  if (!isActive || !hasUploadedMedia) return null;

  const hasMediaPlaylist = videos.length > 0;
  const currentMediaUrl = hasMediaPlaylist ? videos[currentVideoIndex] : null;
  const isImage = currentMediaUrl ? isImageUrl(currentMediaUrl) : false;

  return createPortal(
    <div 
      onClick={handleDismiss}
      onTouchStart={handleDismiss}
      style={{ 
        position: 'fixed', 
        top: 0, 
        left: 0, 
        width: '100vw', 
        height: '100vh', 
        backgroundColor: '#0B0F19', 
        zIndex: 9999, 
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {/* ── BASE LAYER: BUILT-IN AMBIENT MOTION GRAPHICS & LIVE CLOCK (Always Active, Never Black) ── */}
      {/* z-0 makes this layer its own stacking context: its z-10 children (badge, headline, pills) can no longer
          paint above the video, which showed the welcome graphics ghosted over the ad. */}
      <div className="absolute inset-0 z-0 flex h-full w-full flex-col justify-between overflow-hidden bg-gradient-to-br from-[#0B0F19] via-[#111827] to-[#1E1B4B] p-10 text-white select-none">
        {/* Animated Ambient Pulsing Gradient Glows (GPU composited) */}
        <div className="pointer-events-none absolute -left-32 -top-32 h-[480px] w-[480px] rounded-full bg-gradient-to-br from-amber-500/15 via-gold-500/10 to-transparent blur-3xl animate-pulse" />
        <div className="pointer-events-none absolute -bottom-32 -right-32 h-[520px] w-[520px] rounded-full bg-gradient-to-tl from-indigo-600/20 via-purple-600/10 to-transparent blur-3xl animate-pulse" style={{ animationDuration: '4s' }} />

        {/* Top Bar: Brand Badge & Live Clock */}
        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-gold-500/40 bg-gold-500/10 shadow-[0_0_20px_rgba(217,165,68,0.25)] backdrop-blur-md">
              <Sparkle size={22} weight="fill" className="text-gold-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-sans text-[22px] font-black tracking-wider text-white">MIMO</span>
                <span className="rounded-md bg-gold-500/20 px-2 py-0.5 text-[11px] font-bold text-gold-300 border border-gold-500/30">
                  KIOSK
                </span>
              </div>
              <p className="text-[12px] font-medium text-slate-400 tracking-wide">Autonomous Print Station</p>
            </div>
          </div>

          <ScreensaverClock className="text-right" />
        </div>

        {/* Center Stage: Branded Geometric Motion Graphics & Value Proposition */}
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center text-center">
          {/* Concentric Pulsing Gold Rings */}
          <div className="relative mb-6 flex items-center justify-center">
            <div className="absolute h-56 w-56 rounded-full border border-gold-500/20 animate-ping" style={{ animationDuration: '3.2s' }} />
            <div className="absolute h-44 w-44 rounded-full border border-gold-500/30 animate-pulse" style={{ animationDuration: '2.4s' }} />
            <div className="flex h-32 w-32 items-center justify-center rounded-full border border-gold-400/50 bg-gradient-to-tr from-amber-600/20 via-gold-500/30 to-amber-300/10 shadow-[0_0_40px_rgba(217,165,68,0.3)] backdrop-blur-xl">
              <h1 className="bg-gradient-to-b from-white via-gold-200 to-gold-400 bg-clip-text font-sans text-[48px] font-black tracking-tight text-transparent">
                M
              </h1>
            </div>
          </div>

          <h2 className="bg-gradient-to-r from-white via-slate-100 to-slate-300 bg-clip-text text-[38px] font-black tracking-tight text-transparent">
            Self-Service Fast Printing
          </h2>
          <p className="mt-2 text-[17px] font-medium text-slate-300/80 max-w-lg">
            Upload from mobile, enter your 4-digit code, and collect printed pages in seconds.
          </p>

          {/* Feature Pills */}
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-300 backdrop-blur-md">
              <Lightning size={15} weight="fill" className="text-amber-400" />
              <span>Instant Release</span>
            </div>
            <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-300 backdrop-blur-md">
              <FileText size={15} weight="fill" className="text-blue-400" />
              <span>B&W and Color Laser</span>
            </div>
            <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-300 backdrop-blur-md">
              <ShieldCheck size={15} weight="fill" className="text-emerald-400" />
              <span>Private & Automated</span>
            </div>
          </div>
        </div>

        {/* Bottom Floating Prompt Placeholder for Alignment */}
        <div className="h-14" />
      </div>

      {/* ── TOP LAYER: CUSTOM PLAYLIST MEDIA (Cross-fades over Base Layer when Ready) ── */}
      {hasMediaPlaylist && currentMediaUrl && (
        <div
          className="absolute inset-0 z-10 h-full w-full pointer-events-none transition-opacity duration-500 ease-in-out"
          style={{ opacity: isImage || isVideoReady ? 1 : 0 }}
        >
          {isImage ? (
            <img
              key={`${currentVideoIndex}-${currentMediaUrl}`}
              src={currentMediaUrl}
              alt="Screen Saver"
              onError={() => handleMediaError(currentMediaUrl)}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <video 
              ref={setVideoElement}
              key={`${currentVideoIndex}-${currentMediaUrl}`}
              src={currentMediaUrl}
              autoPlay 
              muted={!playSound || isMutedFallback}
              playsInline
              preload="auto"
              onCanPlay={() => setIsVideoReady(true)}
              onLoadedData={() => setIsVideoReady(true)}
              onPlaying={() => setIsVideoReady(true)}
              onEnded={handleVideoEnd}
              onError={() => {
                setIsVideoReady(false);
                handleMediaError(currentMediaUrl);
              }}
              style={{ 
                width: '100%', 
                height: '100%', 
                objectFit: 'cover',
              }}
            >
              Your browser does not support the video tag.
            </video>
          )}
        </div>
      )}

      {/* Persistent Live Clock in top right (visible over video if video is active) */}
      {hasMediaPlaylist && currentMediaUrl && (isImage || isVideoReady) && (
        <ScreensaverClock className="absolute top-10 right-10 z-20 text-right pointer-events-none select-none drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]" />
      )}

      {/* Floating Touch Prompt Banner */}
      <div
        className="pointer-events-none absolute bottom-10 z-20 flex items-center gap-3 rounded-full border border-gold-500/40 bg-white/95 px-8 py-3.5 text-[#1A1714] shadow-[0_12px_36px_rgba(0,0,0,0.4)] backdrop-blur-xl transition-transform"
      >
        <HandTap size={24} weight="fill" className="text-gold-600" style={{ animation: 'kiosk-tap-bounce 1.1s ease-in-out infinite' }} />
        <span className="text-[19px] font-bold tracking-wide">Tap anywhere to start printing with Mimo</span>
      </div>

      <style>{`
        @keyframes kiosk-tap-bounce {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-5px); }
        }
      `}</style>
    </div>,
    document.body
  );
}
