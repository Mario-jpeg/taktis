/**
 * Optional (100% opt-in) AudioMuse-AI client for Taktis Engine 3.0.
 * Zero external dependencies — Node.js 20 built-ins only.
 *
 * When AUDIOMUSE_URL is empty (default), every call is an instant no-op.
 * When configured by the user in the Engine Dashboard, Taktis fetches acoustic
 * similarity scores with a strict timeout and short in-memory cache, failing
 * silently if the AudioMuse-AI server is offline or unreachable.
 */

const { sanitizeHttpUrl } = require('./engine_config');

const DEFAULT_TIMEOUT_MS = 600;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

const similarityCache = new Map();

function normalizeMatchKey(artist, title) {
  const clean = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\((remaster(?:ed)?|deluxe|live|acoustic|radio edit|feat\.?[^)]*|ft\.?[^)]*)\)/gi, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const a = clean(artist);
  const t = clean(title);
  return a && t ? `${a}::${t}` : '';
}

function pruneCacheIfNeeded() {
  if (similarityCache.size <= MAX_CACHE_ENTRIES) return;
  const oldestKey = similarityCache.keys().next().value;
  if (oldestKey !== undefined) similarityCache.delete(oldestKey);
}

/**
 * Queries an optional AudioMuse-AI instance for acoustically similar tracks.
 * Returns a Map<normalizedKey, similarityScore (0..1)>.
 */
async function fetchAudioMuseSimilar({
  baseUrl,
  artist,
  title,
  limit = 40,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const safeBase = sanitizeHttpUrl(baseUrl);
  if (!safeBase || !artist || !title) return new Map();

  const cacheKey = `${safeBase}::${normalizeMatchKey(artist, title)}::${limit}`;
  const cached = similarityCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.scores;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(200, Math.min(3000, timeoutMs)));

  const scores = new Map();
  try {
    const params = new URLSearchParams({
      artist: String(artist),
      title: String(title),
      n: String(Math.max(10, Math.min(80, limit))),
    });
    const url = `${safeBase}/api/similar_tracks?${params.toString()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return scores;

    const data = await res.json();
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data?.tracks)
      ? data.tracks
      : Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data?.similar)
      ? data.similar
      : [];

    for (let i = 0; i < list.length; i++) {
      const row = list[i];
      if (!row || typeof row !== 'object') continue;
      const rArtist = row.artist || row.artist_name || row.album_artist || '';
      const rTitle = row.title || row.track_title || row.name || '';
      const key = normalizeMatchKey(rArtist, rTitle);
      if (!key) continue;

      let sim = Number(row.similarity ?? row.score ?? row.cosine_similarity);
      if (!Number.isFinite(sim)) {
        const dist = Number(row.distance);
        sim = Number.isFinite(dist) ? Math.max(0, 1 - dist) : Math.max(0.25, 1 - i / Math.max(1, list.length));
      }
      if (sim > 1 && sim <= 100) sim = sim / 100;
      sim = Math.max(0, Math.min(1, sim));
      const prev = scores.get(key) || 0;
      if (sim > prev) scores.set(key, sim);
    }

    if (scores.size > 0) {
      pruneCacheIfNeeded();
      similarityCache.set(cacheKey, { ts: Date.now(), scores });
    }
  } catch {
    // Fail silently — Taktis Engine works 100% independently without AudioMuse-AI
  } finally {
    clearTimeout(timer);
  }
  return scores;
}

const COMMON_AUDIOMUSE_PORTS = [8000, 8080, 5000, 8008];

/**
 * Probes a single AudioMuse-AI base URL on common health/config endpoints.
 */
async function probeSingleAudioMuseUrl(safeBase, timeoutMs = 2500) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (const ep of ['/api/health', '/health', '/api/config', '/']) {
      try {
        const res = await fetch(`${safeBase}${ep}`, { method: 'GET', signal: controller.signal });
        if (res.ok) {
          return { ok: true, url: safeBase, latencyMs: Date.now() - t0, endpoint: ep };
        }
      } catch {}
    }
    return { ok: false, url: safeBase, latencyMs: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tests connectivity to AudioMuse-AI. If the user omitted the port (e.g. http://192.168.1.67),
 * automatically tries common AudioMuse-AI ports (8000, 8080, 5000, 8008) to discover it.
 */
async function testAudioMuseConnection(rawInput) {
  let candidate = String(rawInput || '').trim();
  if (!candidate) {
    // Auto-probe common local/Docker host locations on the NAS
    const localCandidates = [
      'http://127.0.0.1:8000',
      'http://host.docker.internal:8000',
      'http://172.17.0.1:8000',
    ];
    const results = await Promise.all(localCandidates.map((u) => probeSingleAudioMuseUrl(u, 2000)));
    const hit = results.find((r) => r.ok);
    if (hit) {
      return { ...hit, autoDetected: true };
    }
    return { ok: false, error: 'Enter AudioMuse-AI URL (e.g. http://192.168.1.67:8000)' };
  }
  if (candidate && !/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  const safeBase = sanitizeHttpUrl(candidate);
  if (!safeBase) {
    return { ok: false, error: 'Invalid AudioMuse-AI URL (e.g. http://192.168.1.67:8000)' };
  }

  let parsed;
  try {
    parsed = new URL(safeBase);
  } catch {
    return { ok: false, error: 'Invalid AudioMuse-AI URL' };
  }

  // If a port was explicitly specified, probe that exact URL
  if (parsed.port) {
    const res = await probeSingleAudioMuseUrl(safeBase, 3500);
    return res.ok
      ? res
      : { ok: false, latencyMs: res.latencyMs, error: `AudioMuse-AI did not respond at ${safeBase}` };
  }

  // No port specified: try common AudioMuse-AI ports in parallel
  const originHost = `${parsed.protocol}//${parsed.hostname}`;
  const candidates = COMMON_AUDIOMUSE_PORTS.map((p) => `${originHost}:${p}`);
  const results = await Promise.all(candidates.map((u) => probeSingleAudioMuseUrl(u, 2200)));
  const hit = results.find((r) => r.ok);
  if (hit) {
    return { ...hit, autoDetected: true };
  }
  return {
    ok: false,
    error: `AudioMuse-AI not found on ${parsed.hostname} (tried ports ${COMMON_AUDIOMUSE_PORTS.join(', ')}). Specify the port manually.`,
  };
}

module.exports = {
  fetchAudioMuseSimilar,
  testAudioMuseConnection,
  normalizeMatchKey,
};
