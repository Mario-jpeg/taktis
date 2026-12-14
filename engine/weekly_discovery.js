/**
 * Weekly External Discovery Service for Taktis Engine 3.0.
 * Fetches, normalizes, and caches weekly playlists from ListenBrainz (JSPF)
 * and Last.fm using credentials configured on Taktis Engine.
 * Zero external dependencies — Node.js 20 built-ins only.
 */

const fs = require('fs');
const path = require('path');

const CACHE_FILENAME = 'weekly_discovery_cache.json';
const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour
const DEFAULT_LISTENBRAINZ_URL = 'https://api.listenbrainz.org';
const DEFAULT_LASTFM_URL = 'https://ws.audioscrobbler.com/2.0/';
const JSPF_PLAYLIST_EXT = 'https://musicbrainz.org/doc/jspf#playlist';
const JSPF_TRACK_EXT = 'https://musicbrainz.org/doc/jspf#track';

function extractMbidFromIdentifier(identifier) {
  if (!identifier) return null;
  const match = String(identifier).match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  return match ? match[1] : null;
}

function stripHtmlTags(raw) {
  if (!raw) return undefined;
  const cleaned = String(raw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || undefined;
}

function classifyListenBrainzPlaylist(playlistObj) {
  const ext = playlistObj?.extension?.[JSPF_PLAYLIST_EXT];
  const sourcePatch = String(
    ext?.additional_metadata?.algorithm_metadata?.source_patch || ''
  )
    .toLowerCase()
    .replace(/_/g, '-');
  const title = String(playlistObj?.title || '').toLowerCase();

  if (
    sourcePatch.includes('weekly-exploration') ||
    sourcePatch.includes('top-discoveries') ||
    title.includes('weekly exploration') ||
    title.includes('top discoveries')
  ) {
    return {
      kind: 'weekly_exploration',
      label: 'Weekly Exploration',
      accent: '#E97451',
      icon: 'compass-outline',
    };
  }
  if (sourcePatch.includes('weekly-jams') || title.includes('weekly jams')) {
    return {
      kind: 'weekly_jams',
      label: 'Weekly Jams',
      accent: '#8B5CF6',
      icon: 'sparkles-outline',
    };
  }
  if (sourcePatch.includes('daily-jams') || title.includes('daily jams')) {
    return {
      kind: 'daily_jams',
      label: 'Daily Jams',
      accent: '#14B8A6',
      icon: 'sunny-outline',
    };
  }
  if (title.includes('weekly') || sourcePatch.includes('weekly')) {
    return {
      kind: 'custom',
      label: String(playlistObj?.title || 'Weekly Playlist').split(',')[0].trim(),
      accent: '#E97451',
      icon: 'headset-outline',
    };
  }
  return null;
}

function parseJspfTracks(playlistObj) {
  const rawTracks = Array.isArray(playlistObj?.track) ? playlistObj.track : [];
  const parsed = [];
  for (const item of rawTracks) {
    const title = String(item?.title || '').trim();
    const artist = String(item?.creator || '').trim();
    if (!title || !artist) continue;

    const idList = Array.isArray(item?.identifier)
      ? item.identifier
      : item?.identifier
        ? [item.identifier]
        : [];
    const mbid = idList.map(extractMbidFromIdentifier).find(Boolean) || undefined;
    const durationMs = Number(item?.duration);
    const duration =
      Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : undefined;
    const trackExt = item?.extension?.[JSPF_TRACK_EXT];
    const album =
      String(item?.album || trackExt?.additional_metadata?.caa_release_name || '').trim() ||
      undefined;
    const caaId = trackExt?.additional_metadata?.caa_id;
    const caaReleaseMbid = trackExt?.additional_metadata?.caa_release_mbid;
    const coverUrl =
      caaId && caaReleaseMbid
        ? `https://coverartarchive.org/release/${caaReleaseMbid}/${caaId}-250.jpg`
        : undefined;

    parsed.push({
      title,
      artist,
      album,
      mbid,
      duration,
      coverUrl,
      sourceUrl: idList[0] ? String(idList[0]) : undefined,
    });
  }
  return parsed;
}

async function fetchListenBrainzPlaylists({ username, token, baseUrl }) {
  const cleanUser = String(username || '').trim();
  if (!cleanUser) return [];

  const apiBase = String(baseUrl || DEFAULT_LISTENBRAINZ_URL).trim().replace(/\/+$/, '') || DEFAULT_LISTENBRAINZ_URL;
  const headers = { Accept: 'application/json', 'User-Agent': 'TaktisEngine/3.0' };
  const cleanToken = String(token || '').trim();
  if (cleanToken) {
    headers.Authorization = `Token ${cleanToken}`;
  }

  const listUrl = `${apiBase}/1/user/${encodeURIComponent(cleanUser)}/playlists/createdfor?count=25`;
  const res = await fetch(listUrl, { method: 'GET', headers, signal: AbortSignal.timeout(12000) });
  if (!res.ok) {
    throw new Error(`ListenBrainz HTTP ${res.status}`);
  }
  const payload = await res.json();
  const entries = Array.isArray(payload?.playlists) ? payload.playlists : [];

  const selectedByKind = new Map();
  for (const entry of entries) {
    const pl = entry?.playlist;
    if (!pl) continue;
    const meta = classifyListenBrainzPlaylist(pl);
    if (!meta || selectedByKind.has(meta.kind)) continue;
    const mbid = extractMbidFromIdentifier(pl.identifier);
    if (!mbid) continue;
    selectedByKind.set(meta.kind, { mbid, meta, summary: pl });
    if (selectedByKind.size >= 3) break;
  }

  const order = ['weekly_exploration', 'weekly_jams', 'daily_jams'];
  const targets = order.map((k) => selectedByKind.get(k)).filter(Boolean);

  const results = await Promise.allSettled(
    targets.map(async ({ mbid, meta, summary }) => {
      let plObj = summary;
      const summaryTracks = parseJspfTracks(summary);
      if (summaryTracks.length === 0) {
        const detailUrl = `${apiBase}/1/playlist/${encodeURIComponent(mbid)}`;
        const detailRes = await fetch(detailUrl, { method: 'GET', headers, signal: AbortSignal.timeout(12000) });
        if (!detailRes.ok) {
          throw new Error(`ListenBrainz playlist HTTP ${detailRes.status}`);
        }
        const detailPayload = await detailRes.json();
        plObj = detailPayload?.playlist || summary;
      }
      const tracks = parseJspfTracks(plObj);
      if (tracks.length === 0) return null;

      return {
        id: `lb-${mbid}`,
        providerId: 'listenbrainz',
        providerName: 'ListenBrainz',
        kind: meta.kind,
        title: meta.label,
        subtitle: `ListenBrainz • ${cleanUser}`,
        description: stripHtmlTags(plObj?.annotation),
        updatedAt: plObj?.date ? String(plObj.date) : undefined,
        accentColor: meta.accent,
        icon: meta.icon,
        tracks,
      };
    })
  );

  return results
    .filter((r) => r.status === 'fulfilled' && r.value !== null)
    .map((r) => r.value);
}

function buildLastFmUrl(method, params) {
  const search = new URLSearchParams({
    method,
    format: 'json',
    ...params,
  });
  return `${DEFAULT_LASTFM_URL}?${search.toString()}`;
}

function extractLastFmImage(images) {
  if (!Array.isArray(images)) return undefined;
  const preferred = ['extralarge', 'large', 'medium'];
  for (const size of preferred) {
    const found = images.find((img) => img?.size === size && img?.['#text']);
    if (found?.['#text'] && !String(found['#text']).includes('2a96cbd8b46e442fc41c2b86b821562f')) {
      return String(found['#text']);
    }
  }
  return undefined;
}

function parseLastFmTrack(item) {
  const title = String(item?.name || '').trim();
  const artist = String(
    typeof item?.artist === 'string'
      ? item.artist
      : item?.artist?.['#text'] || item?.artist?.name || ''
  ).trim();
  if (!title || !artist) return null;

  const durationRaw = Number(item?.duration);
  const duration =
    Number.isFinite(durationRaw) && durationRaw > 0
      ? durationRaw > 10000
        ? Math.round(durationRaw / 1000)
        : Math.round(durationRaw)
      : undefined;

  const playCount = Number(item?.playcount);

  return {
    title,
    artist,
    mbid: item?.mbid ? String(item.mbid) : undefined,
    duration,
    coverUrl: extractLastFmImage(item?.image),
    sourceUrl: item?.url ? String(item.url) : undefined,
    playCount: Number.isFinite(playCount) && playCount > 0 ? playCount : undefined,
  };
}

async function fetchLastFmPlaylists({ username, apiKey }) {
  const cleanUser = String(username || '').trim();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanUser || !cleanKey) return [];

  const weeklyUrl = buildLastFmUrl('user.getweeklytrackchart', {
    user: cleanUser,
    api_key: cleanKey,
    limit: '30',
  });
  const lovedUrl = buildLastFmUrl('user.getlovedtracks', {
    user: cleanUser,
    api_key: cleanKey,
    limit: '30',
  });

  const [weeklyRes, lovedRes] = await Promise.allSettled([
    fetch(weeklyUrl, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()),
    fetch(lovedUrl, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()),
  ]);

  const playlists = [];
  const rawWeekly = weeklyRes.status === 'fulfilled' ? weeklyRes.value?.weeklytrackchart?.track : null;
  const weeklyList = Array.isArray(rawWeekly) ? rawWeekly : rawWeekly ? [rawWeekly] : [];
  const weeklyTracks = weeklyList.map(parseLastFmTrack).filter(Boolean);

  if (weeklyTracks.length > 0) {
    playlists.push({
      id: `lfm-weekly-${cleanUser.toLowerCase()}`,
      providerId: 'lastfm',
      providerName: 'Last.fm',
      kind: 'weekly_top',
      title: 'Weekly Top',
      subtitle: `Last.fm • ${cleanUser}`,
      accentColor: '#D51007',
      icon: 'flame-outline',
      tracks: weeklyTracks,
    });
  }

  const rawLoved = lovedRes.status === 'fulfilled' ? lovedRes.value?.lovedtracks?.track : null;
  const lovedList = Array.isArray(rawLoved) ? rawLoved : rawLoved ? [rawLoved] : [];
  const lovedTracks = lovedList.map(parseLastFmTrack).filter(Boolean);

  if (lovedTracks.length > 0) {
    playlists.push({
      id: `lfm-loved-${cleanUser.toLowerCase()}`,
      providerId: 'lastfm',
      providerName: 'Last.fm',
      kind: 'loved_mix',
      title: 'Loved Mix',
      subtitle: `Last.fm • ${cleanUser}`,
      accentColor: '#EC4899',
      icon: 'heart-outline',
      tracks: lovedTracks,
    });
  }

  const seeds = (weeklyTracks.length > 0 ? weeklyTracks : lovedTracks).slice(0, 3);
  if (seeds.length > 0) {
    const similarResponses = await Promise.allSettled(
      seeds.map((seed) => {
        const url = buildLastFmUrl('track.getsimilar', {
          artist: seed.artist,
          track: seed.title,
          api_key: cleanKey,
          limit: '10',
          autocorrect: '1',
        });
        return fetch(url, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
      })
    );

    const seen = new Set(seeds.map((s) => `${s.artist.toLowerCase()}::${s.title.toLowerCase()}`));
    const similarTracks = [];
    for (const sr of similarResponses) {
      if (sr.status !== 'fulfilled') continue;
      const list = sr.value?.similartracks?.track;
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        const parsed = parseLastFmTrack(raw);
        if (!parsed) continue;
        const sig = `${parsed.artist.toLowerCase()}::${parsed.title.toLowerCase()}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        similarTracks.push(parsed);
        if (similarTracks.length >= 25) break;
      }
      if (similarTracks.length >= 25) break;
    }

    if (similarTracks.length > 0) {
      playlists.push({
        id: `lfm-similar-${cleanUser.toLowerCase()}`,
        providerId: 'lastfm',
        providerName: 'Last.fm',
        kind: 'similar_mix',
        title: 'Similar Discovery',
        subtitle: `Last.fm • ${cleanUser}`,
        accentColor: '#F59E0B',
        icon: 'compass-outline',
        tracks: similarTracks,
      });
    }
  }

  return playlists;
}

class WeeklyDiscoveryService {
  constructor({ dataDir, getConfig, ttlMs = DEFAULT_TTL_MS }) {
    this.dataDir = dataDir;
    this.getConfig = getConfig;
    this.ttlMs = ttlMs;
    this.cachePath = path.join(dataDir, CACHE_FILENAME);
    this.cache = null;
    this.userCaches = new Map();
    this.userInflight = new Map();
    this.inflight = null;
    this.loadCache();
  }

  normalizeUserKey(username) {
    return String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  }

  getUserCachePath(userKey) {
    if (!userKey || userKey === '_default') return this.cachePath;
    return path.join(this.dataDir, `weekly_discovery_cache_${userKey}.json`);
  }

  loadUserCache(userKey) {
    if (!userKey || userKey === '_default') return this.cache;
    if (this.userCaches.has(userKey)) return this.userCaches.get(userKey);
    try {
      const p = this.getUserCachePath(userKey);
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (parsed && Array.isArray(parsed.playlists)) {
          this.userCaches.set(userKey, parsed);
          return parsed;
        }
      }
    } catch {}
    return null;
  }

  saveUserCache(userKey, snapshot) {
    if (!userKey || userKey === '_default') {
      this.saveCache(snapshot);
      return;
    }
    this.userCaches.set(userKey, snapshot);
    try {
      const p = this.getUserCachePath(userKey);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tempPath = `${p}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tempPath, p);
    } catch (err) {
      console.warn(`[Taktis Engine] Failed to save user weekly discovery cache (${userKey}): ${err.message}`);
    }
  }

  loadCache() {
    try {
      if (fs.existsSync(this.cachePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
        if (parsed && Array.isArray(parsed.playlists)) {
          this.cache = parsed;
        }
      }
    } catch (err) {
      console.warn(`[Taktis Engine] Failed to load weekly discovery cache: ${err.message}`);
      this.cache = null;
    }
  }

  saveCache(snapshot) {
    this.cache = snapshot;
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      const tempPath = `${this.cachePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tempPath, this.cachePath);
    } catch (err) {
      console.warn(`[Taktis Engine] Failed to save weekly discovery cache: ${err.message}`);
    }
  }

  clearCache(username = '') {
    const userKey = this.normalizeUserKey(username);
    if (userKey) {
      this.userCaches.delete(userKey);
      try {
        const p = this.getUserCachePath(userKey);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {}
      return;
    }
    this.cache = null;
    this.userCaches.clear();
    try {
      if (fs.existsSync(this.cachePath)) {
        fs.unlinkSync(this.cachePath);
      }
    } catch {}
  }

  getConfiguredProvidersMeta(username = '') {
    const cfg = this.getConfig(username);
    const lbConfigured = Boolean((cfg.listenbrainzUser || '').trim());
    const lfmConfigured = Boolean((cfg.lastfmUser || '').trim() && (cfg.lastfmApiKey || '').trim());
    const configuredList = [];
    if (lbConfigured) configuredList.push('listenbrainz');
    if (lfmConfigured) configuredList.push('lastfm');
    return {
      cfg,
      lbConfigured,
      lfmConfigured,
      configuredList,
      configSignature: `${cfg.listenbrainzUser || ''}|${cfg.listenbrainzBaseUrl || ''}|${cfg.lastfmUser || ''}|${Boolean(cfg.lastfmApiKey)}`,
    };
  }

  getStatusSummary() {
    const { lbConfigured, lfmConfigured, configuredList } = this.getConfiguredProvidersMeta();
    return {
      configuredProviders: configuredList,
      hasConfiguredProviders: configuredList.length > 0,
      playlistCount: Array.isArray(this.cache?.playlists) ? this.cache.playlists.length : 0,
      updatedAt: this.cache?.updatedAt || null,
      providers: this.cache?.providers || {
        listenbrainz: { configured: lbConfigured, count: 0, error: null },
        lastfm: { configured: lfmConfigured, count: 0, error: null },
      },
    };
  }

  async getWeeklyPlaylists(force = false, username = '') {
    const { cfg, lbConfigured, lfmConfigured, configuredList, configSignature } =
      this.getConfiguredProvidersMeta(username);
    const defaultSig = this.getConfiguredProvidersMeta('').configSignature;
    const rawUserKey = this.normalizeUserKey(username);
    const cacheKey = rawUserKey && configSignature !== defaultSig ? rawUserKey : '_default';
    const activeCache = this.loadUserCache(cacheKey);

    if (configuredList.length === 0) {
      return {
        ok: true,
        cached: false,
        hasConfiguredProviders: false,
        configuredProviders: [],
        updatedAt: null,
        providers: {
          listenbrainz: { configured: false, username: '', count: 0, error: null },
          lastfm: { configured: false, username: '', count: 0, error: null },
        },
        playlists: [],
      };
    }

    const now = Date.now();
    if (
      !force &&
      activeCache &&
      activeCache.configSignature === configSignature &&
      activeCache.timestamp &&
      now - activeCache.timestamp < this.ttlMs
    ) {
      return {
        ok: true,
        cached: true,
        hasConfiguredProviders: true,
        configuredProviders: configuredList,
        updatedAt: activeCache.updatedAt,
        providers: activeCache.providers,
        playlists: activeCache.playlists,
      };
    }

    if (this.userInflight.has(cacheKey)) {
      return this.userInflight.get(cacheKey);
    }

    const promise = (async () => {
      try {
        const playlists = [];
        const providers = {
          listenbrainz: {
            configured: lbConfigured,
            username: (cfg.listenbrainzUser || '').trim(),
            count: 0,
            error: null,
          },
          lastfm: {
            configured: lfmConfigured,
            username: (cfg.lastfmUser || '').trim(),
            count: 0,
            error: null,
          },
        };

        const tasks = [];
        if (lbConfigured) {
          tasks.push(
            fetchListenBrainzPlaylists({
              username: cfg.listenbrainzUser,
              token: cfg.listenbrainzToken,
              baseUrl: cfg.listenbrainzBaseUrl,
            })
              .then((pls) => {
                providers.listenbrainz.count = pls.length;
                playlists.push(...pls);
              })
              .catch((err) => {
                providers.listenbrainz.error = err?.message || 'ListenBrainz fetch failed';
                console.warn(`[Taktis Engine] Weekly ListenBrainz error: ${providers.listenbrainz.error}`);
              })
          );
        }

        if (lfmConfigured) {
          tasks.push(
            fetchLastFmPlaylists({
              username: cfg.lastfmUser,
              apiKey: cfg.lastfmApiKey,
            })
              .then((pls) => {
                providers.lastfm.count = pls.length;
                playlists.push(...pls);
              })
              .catch((err) => {
                providers.lastfm.error = err?.message || 'Last.fm fetch failed';
                console.warn(`[Taktis Engine] Weekly Last.fm error: ${providers.lastfm.error}`);
              })
          );
        }

        await Promise.allSettled(tasks);

        const snapshot = {
          timestamp: Date.now(),
          updatedAt: new Date().toISOString(),
          configSignature,
          providers,
          playlists,
        };
        this.saveUserCache(cacheKey, snapshot);
        console.log(
          `[Taktis Engine] Weekly discovery refreshed (${cacheKey}): ${playlists.length} playlists (LB=${providers.listenbrainz.count}, LFM=${providers.lastfm.count})`
        );

        return {
          ok: true,
          cached: false,
          hasConfiguredProviders: true,
          configuredProviders: configuredList,
          updatedAt: snapshot.updatedAt,
          providers,
          playlists,
        };
      } finally {
        this.userInflight.delete(cacheKey);
      }
    })();

    this.userInflight.set(cacheKey, promise);
    return promise;
  }
}

module.exports = { WeeklyDiscoveryService };
