import { useEffect, useState } from 'react';

/**
 * The screensaver video an admin chose for MIMO 3.0 (admin dashboard → My Machines → Change UI), or null for the
 * built-in screensaver.
 *
 * Only a video saved for this machine counts (`isCustom`): the API otherwise answers with the shared video of the
 * other machines, which must never appear here. The video is kept in the browser's Cache Storage, so it downloads
 * once and still plays when the kiosk is offline. Any failure means the built-in screensaver.
 */
export interface ScreensaverVideo {
  src: string;
  playSound: boolean;
}

const BACKEND_URL = 'https://api-upqxuj7evq-uc.a.run.app';
const CONFIG_KEY = 'mimo3_screensaver_video';
const CACHE_NAME = 'mimo3-screensaver';
const POLL_MS = 60000;

interface Config {
  url: string;
  playSound: boolean;
}

const readSaved = (): Config | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
    return saved && typeof saved.url === 'string' ? { url: saved.url, playSound: saved.playSound === true } : null;
  } catch {
    return null;
  }
};

const save = (config: Config | null) => {
  try {
    if (config) localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    else localStorage.removeItem(CONFIG_KEY);
  } catch {
    // storage full or blocked: the next poll sets it again
  }
};

/** The video's bytes, from the local copy when there is one. Older videos are dropped from the cache. */
async function loadVideo(url: string): Promise<Blob> {
  const cache = await caches.open(CACHE_NAME);
  let hit = await cache.match(url);
  if (!hit) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await cache.put(url, res);
    hit = await cache.match(url);
    if (!hit) throw new Error('not cached');
  }
  for (const key of await cache.keys()) {
    if (key.url !== new URL(url).href) await cache.delete(key);
  }
  return hit.blob();
}

export function useMimo3ScreensaverVideo(kioskId: string): ScreensaverVideo | null {
  const [config, setConfig] = useState<Config | null>(readSaved);
  const [loaded, setLoaded] = useState<{ url: string; src: string } | null>(null);
  // A failed download is tried again on the next poll.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`${BACKEND_URL}/api/screensaver?kioskId=${encodeURIComponent(kioskId)}`, { cache: 'no-store' });
        if (!res.ok) return; // keep the current screensaver on a server error
        const data = await res.json();
        const url = data?.isCustom === true && Array.isArray(data.videos) ? data.videos[0] : null;
        const next: Config | null = typeof url === 'string' && url ? { url, playSound: data.playSound === true } : null;
        if (cancelled) return;
        save(next);
        setConfig((prev) => (prev?.url === next?.url && prev?.playSound === next?.playSound ? prev : next));
        setAttempt((n) => n + 1);
      } catch {
        // offline: keep the current screensaver
      }
    };
    poll();
    const id = window.setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [kioskId]);

  const url = config?.url ?? null;
  const isLoaded = loaded !== null && loaded.url === url;

  useEffect(() => {
    if (!url || isLoaded) return;
    let cancelled = false;
    loadVideo(url)
      .then((blob) => {
        if (!cancelled) setLoaded({ url, src: URL.createObjectURL(blob) });
      })
      .catch((err) => console.warn('[screensaver] video not loaded, using the built-in one:', err));
    return () => {
      cancelled = true;
    };
  }, [url, isLoaded, attempt]);

  // Free the previous video's memory once it is replaced.
  const loadedSrc = loaded?.src;
  useEffect(() => () => {
    if (loadedSrc) URL.revokeObjectURL(loadedSrc);
  }, [loadedSrc]);

  return config && loaded && isLoaded ? { src: loaded.src, playSound: config.playSound } : null;
}
