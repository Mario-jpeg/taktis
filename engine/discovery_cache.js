'use strict';

/**
 * Taktis Engine 3.0 — Persistent LRU Discovery Cache (/cache/discoveries)
 *
 * Pure Node.js 20 (zero npm dependencies).
 * Features:
 *   - Configurable size cap (default 4 GB via TAKTIS_DISCOVERY_CACHE_MAX_MB)
 *   - Cache-first lookup before external API calls
 *   - Metadata normalization via metadata_normalizer.js + genre resolution on genre_atlas.json
 *     (plus optional MusicBrainz enrichment cache lookup)
 *   - Real disk & index removal on quick-skip, repeated-skip, dislike, TTL expiry, and LRU eviction
 *     with explicit, traceable logs
 *   - Promotion flagging (`promoteToNas`) on user love or >= 2 full plays
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const normalizer = require('./metadata_normalizer');
const matrix = require('./genre_matrix_3d');

const DEFAULT_CACHE_MAX_MB = 4096; // 4 GB (recommended range 3-5 GB)
const DEFAULT_TTL_HOURS = 72;
const DEFAULT_QUICK_SKIP_SEC = 30;
const CATALOG_SCHEMA_VERSION = 13;
const CACHE_JUNK_FALLBACK_RE = /\b(biper|y\s+sus\s+amigos|reggaetones|regueton\s+viejo|rap\s+sin\s+coro|karaoke|backing\s+track|pistas|lullaby|kids?|children|infantil|nursery|workout|fitness|zumba|various\s+artists|megamix)\b/i;

function atomicWriteJsonSync(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function safeFileNameHash(key) {
  return crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 16);
}

function sanitizeExt(ext) {
  const cleaned = String(ext || 'meta.json').replace(/[^a-z0-9.]/gi, '').replace(/^\.+/, '');
  return cleaned || 'meta.json';
}

class DiscoveryCache {
  constructor(opts = {}) {
    const dataDir = opts.dataDir || process.env.DATA_DIR || __dirname;
    this.cacheDir =
      opts.cacheDir ||
      process.env.TAKTIS_DISCOVERY_CACHE_DIR ||
      path.join(dataDir, 'cache', 'discoveries');

    const envMaxMb = Number(process.env.TAKTIS_DISCOVERY_CACHE_MAX_MB);
    const maxMb = Number.isFinite(Number(opts.maxBytes))
      ? null
      : Math.max(1, Number.isFinite(envMaxMb) && envMaxMb > 0 ? envMaxMb : DEFAULT_CACHE_MAX_MB);
    this.maxBytes = Number.isFinite(Number(opts.maxBytes))
      ? Math.max(1, Number(opts.maxBytes))
      : maxMb * 1024 * 1024;

    const envTtlH = Number(process.env.TAKTIS_DISCOVERY_TTL_HOURS);
    this.ttlMs = Number.isFinite(Number(opts.ttlMs))
      ? Math.max(1000, Number(opts.ttlMs))
      : Math.max(1, Number.isFinite(envTtlH) && envTtlH > 0 ? envTtlH : DEFAULT_TTL_HOURS) * 3600 * 1000;

    const envQuickSkip = Number(process.env.TAKTIS_DISCOVERY_QUICK_SKIP_SEC);
    this.quickSkipSec = Number.isFinite(Number(opts.quickSkipSec))
      ? Math.max(1, Number(opts.quickSkipSec))
      : (Number.isFinite(envQuickSkip) && envQuickSkip > 0 ? envQuickSkip : DEFAULT_QUICK_SKIP_SEC);

    this.mbEnrichmentLookup = typeof opts.mbEnrichmentLookup === 'function' ? opts.mbEnrichmentLookup : null;
    this.logger = opts.logger || console;
    this.indexPath = path.join(this.cacheDir, 'index.json');
    this.entries = new Map(); // canonicalKey -> entry
    this.idToKey = new Map(); // track.id -> canonicalKey

    this._ensureDir();
    this._loadIndex();
  }

  _ensureDir() {
    if (!fs.existsSync(this.cacheDir)) {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    }
  }

  resolveSafeCachePath(fileName) {
    if (!fileName || typeof fileName !== 'string') return null;
    const baseName = path.basename(fileName);
    if (!baseName || baseName === '.' || baseName === '..') return null;
    const baseDir = path.resolve(this.cacheDir);
    const fullPath = path.resolve(baseDir, baseName);
    if (!fullPath.startsWith(baseDir + path.sep)) return null;
    return fullPath;
  }

  _loadIndex() {
    this.entries.clear();
    this.idToKey.clear();
    if (!fs.existsSync(this.indexPath)) return;

    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      const list = Array.isArray(raw?.entries) ? raw.entries : [];
      let dirty = false;
      for (const item of list) {
        if (!item || !item.key) continue;
        // Auto-regenerate / purge stale schema entries (prevents dirty legacy seed-inherited genres/years)
        if ((Number(item.catalogSchemaVersion) || 0) < CATALOG_SCHEMA_VERSION) {
          if (item.fileName) {
            const oldPath = this.resolveSafeCachePath(item.fileName);
            if (oldPath && fs.existsSync(oldPath)) {
              try { fs.unlinkSync(oldPath); } catch {}
            }
          }
          this.logger.log(
            `[DiscoveryCache] PURGED_STALE_SCHEMA key="${item.key}" schema=${item.catalogSchemaVersion || 0} < ${CATALOG_SCHEMA_VERSION}`
          );
          dirty = true;
          continue;
        }
        if (item.fileName) {
          const fullPath = this.resolveSafeCachePath(item.fileName);
          if (!fullPath || !fs.existsSync(fullPath)) {
            this.logger.log(
              `[DiscoveryCache] REMOVED_MISSING key="${item.key}" id="${item.id || ''}" reason="missing_disk_file"`
            );
            dirty = true;
            continue;
          }
          try {
            const st = fs.statSync(fullPath);
            if (st.size !== item.sizeBytes) {
              item.sizeBytes = st.size;
              dirty = true;
            }
          } catch {
            dirty = true;
            continue;
          }
        }
        this.entries.set(item.key, item);
        if (item.id) this.idToKey.set(String(item.id), item.key);
      }
      if (dirty) this._saveIndex();
    } catch (err) {
      this.logger.warn('[DiscoveryCache] Failed to load index, starting clean:', err.message);
    }
  }

  _saveIndex() {
    this._ensureDir();
    const payload = {
      version: 2,
      catalogSchemaVersion: CATALOG_SCHEMA_VERSION,
      updatedAt: Date.now(),
      maxBytes: this.maxBytes,
      ttlMs: this.ttlMs,
      entries: [...this.entries.values()],
    };
    atomicWriteJsonSync(this.indexPath, payload);
  }

  _canonicalize(artist, title) {
    const canonical = normalizer.buildCanonicalTrackKey(artist || '', title || '');
    const key = canonical.canonicalKey || '';
    return { key, canonical };
  }

  _resolveAtlasGenres(track, mbMeta) {
    const rawTags = [];
    if (Array.isArray(track?.genres)) rawTags.push(...track.genres);
    if (track?.genre) rawTags.push(...String(track.genre).split(/[,;/|]+/));
    if (Array.isArray(mbMeta?.genres)) rawTags.push(...mbMeta.genres);
    if (Array.isArray(mbMeta?.tags)) rawTags.push(...mbMeta.tags);

    const resolved = [];
    const seen = new Set();
    for (const raw of rawTags) {
      const cleaned = String(raw || '').trim();
      if (!cleaned) continue;
      let slug = matrix.GENRE_NODES[cleaned] ? cleaned : matrix.normalizeRawTagToGenre(cleaned);
      if (!slug || !matrix.GENRE_NODES[slug]) {
        const desc = matrix.resolveGenreDescriptor(cleaned);
        if (desc?.isExactNode && desc.slug) {
          slug = desc.slug;
        } else if (desc?.matchedSlugs?.length > 0) {
          slug = desc.matchedSlugs[0];
        }
      }
      if (slug && matrix.GENRE_NODES[slug] && !seen.has(slug)) {
        seen.add(slug);
        resolved.push(slug);
        if (resolved.length >= 4) break;
      }
    }

    if (resolved.length === 0) {
      resolved.push('pop-rock');
    }
    return resolved;
  }

  _buildReturnedTrack(entry) {
    return {
      id: entry.id,
      artist: entry.artist,
      title: entry.title,
      primaryArtist: entry.primaryArtist,
      featuredArtists: entry.featuredArtists || [],
      cleanTitle: entry.cleanTitle,
      canonicalKey: entry.key,
      canonicalTitleKey: entry.canonicalTitleKey,
      album: entry.album || 'Discovery Mix',
      duration: entry.duration || 210,
      coverArt: entry.coverArt || entry.id,
      contentType: entry.contentType || 'audio/mpeg',
      suffix: entry.suffix || 'mp3',
      year: entry.year || undefined,
      bpm: entry.bpm || undefined,
      genre: entry.genres[0] || '',
      genres: [...entry.genres],
      coords: [...entry.coords],
      scene: entry.scene || 'global',
      source: entry.source || 'deezer',
      isDiscovery: true,
      fromDiscoveryCache: true,
      promoteToNas: Boolean(entry.promoteToNas),
      loved: Boolean(entry.loved),
      fullPlayCount: entry.fullPlayCount || 0,
      cacheFilePath: entry.fileName ? this.resolveSafeCachePath(entry.fileName) : null,
    };
  }

  /**
   * Lookup by canonical key (`artist::title`). Touches `lastAccessedAt` on hit.
   */
  getByKey(canonicalKey) {
    if (!canonicalKey) return null;
    const entry = this.entries.get(canonicalKey);
    if (!entry) return null;

    if (entry.fileName) {
      const fullPath = this.resolveSafeCachePath(entry.fileName);
      if (!fullPath || !fs.existsSync(fullPath)) {
        this.removeEntry(canonicalKey, 'missing_disk_file');
        return null;
      }
    }

    entry.lastAccessedAt = Date.now();
    this._saveIndex();
    this.logger.log(`[DiscoveryCache] HIT key="${entry.key}" id="${entry.id}"`);
    return this._buildReturnedTrack(entry);
  }

  /**
   * Touch access time for rotation/LRU (no disk verification or log spam).
   */
  touch(canonicalKey) {
    if (!canonicalKey) return false;
    const entry = this.entries.get(canonicalKey);
    if (!entry) return false;
    entry.lastAccessedAt = Date.now();
    this._saveIndex();
    return true;
  }

  /**
   * Cache-first lookup by artist + title (normalized with metadata_normalizer.js).
   */
  get(artist, title) {
    const { key } = this._canonicalize(artist, title);
    if (!key) return null;
    return this.getByKey(key);
  }

  /**
   * Cache-first lookup by track ID.
   */
  getById(id) {
    if (!id) return null;
    const key = this.idToKey.get(String(id));
    if (!key) return null;
    return this.getByKey(key);
  }

  /**
   * Return cached discovery tracks matching target genres & scene (zero external calls).
   */
  findByGenres(targetGenres = [], excludeKeys = new Set(), limit = 4, opts = {}) {
    const targets = Array.isArray(targetGenres) ? targetGenres.filter(Boolean) : [];
    const targetScene = opts?.scene ? String(opts.scene).toLowerCase() : null;
    const minScore = typeof opts?.minScore === 'number' ? opts.minScore : 0.64;
    const seedFamily = opts?.seedFamily ? String(opts.seedFamily).toLowerCase() : (targets[0] ? matrix.getGenreMacro(targets[0]) : null);
    const seedEnergy = typeof opts?.seedEnergy === 'number' ? opts.seedEnergy : null;
    const seedYear = Number(opts?.seedYear || 0);
    const results = [];
    for (const entry of this.entries.values()) {
      if (excludeKeys.has(entry.key) || excludeKeys.has(String(entry.id))) continue;
      if ((Number(entry.catalogSchemaVersion) || 0) < CATALOG_SCHEMA_VERSION) continue;
      if (CACHE_JUNK_FALLBACK_RE.test(`${entry.artist || ''} ${entry.title || ''} ${entry.album || ''}`)) continue;
      if (entry.fileName) {
        const safePath = this.resolveSafeCachePath(entry.fileName);
        if (!safePath || !fs.existsSync(safePath)) continue;
      }
      const entryScene = String(entry.scene || 'global').toLowerCase();
      if (targetScene) {
        if (targetScene === 'italian' && entryScene !== 'italian') continue;
        if (targetScene === 'latin' && entryScene !== 'latin') continue;
        if (targetScene === 'french' && entryScene !== 'french') continue;
        if ((targetScene === 'kpop' || targetScene === 'jpop') && entryScene !== targetScene) continue;
        if (targetScene === 'global') {
          if (['italian', 'kpop', 'jpop', 'french', 'nordic', 'german', 'slavic', 'turkish'].includes(entryScene)) continue;
          const targetsWantLatin = targets.some((t) => /^(latin-|reggaeton|salsa|bachata|samba|bossa)/.test(t));
          if (entryScene === 'latin' && !targetsWantLatin) continue;
        }
      }
      // Universal Macro-Family Veto (replaces ad-hoc family sets)
      const entryG1 = entry.genres?.[0] || '';
      const entryG1Family = entryG1 ? matrix.getGenreMacro(entryG1) : '';
      if (seedFamily && entryG1Family && seedFamily !== 'other' && entryG1Family !== 'other') {
        if (matrix.getMacroCompatibility(seedFamily, entryG1Family) <= matrix.MACRO_VETO_THRESHOLD) continue;
      }
      if (targets[0] && entryG1 && matrix.isMacroVetoed(targets[0], entryG1)) continue;
      // Energy continuity guard
      const entryEnergy = Array.isArray(entry.coords) && typeof entry.coords[1] === 'number' ? entry.coords[1] : null;
      if (seedEnergy !== null && entryEnergy !== null && Math.abs(seedEnergy - entryEnergy) > 0.34) continue;
      // Era continuity guard
      const entryYear = Number(entry.year || 0);
      if (seedYear > 1950 && entryYear > 1950 && Math.abs(seedYear - entryYear) > 25) continue;
      let score = 0;
      if (targets.length === 0) {
        score = 1;
      } else {
        const match = matrix.computeFourGenreMatch(targets, entry.genres || []);
        const primaryProx = (targets[0] && entry.genres?.[0])
          ? matrix.getGenreProximity(targets[0], entry.genres[0])
          : match.score;
        score = 0.65 * match.score + 0.35 * primaryProx;
        // Require coherent multi-genre alignment (prevents secondary tag hijacking like dance-pop/electropop)
        if (score < minScore || match.score < Math.min(minScore, 0.60)) continue;
      }
      results.push({ entry, sim: score });
    }
    // Near-equal scores rotate by least-recently-used first so the same perfect matches
    // do not occupy the top on every consecutive queue. Higher buckets still win.
    const simBucket = (v) => Math.round(v * 50) / 50;
    results.sort((a, b) => {
      const bucketDiff = simBucket(b.sim) - simBucket(a.sim);
      if (bucketDiff !== 0) return bucketDiff;
      const accessDiff = (a.entry.lastAccessedAt || 0) - (b.entry.lastAccessedAt || 0);
      if (accessDiff !== 0) return accessDiff;
      return b.sim - a.sim;
    });
    return results.slice(0, limit).map(({ entry }) => this._buildReturnedTrack(entry));
  }

  /**
   * Store a discovery track in `/cache/discoveries` (normalizing metadata, resolving genres
   * against `genre_atlas.json` + optional MusicBrainz cache, writing disk payload, enforcing LRU).
   */
  put(track, payloadBufferOrPath = null, ext = null) {
    if (!track || !track.artist || !track.title) return null;
    this._ensureDir();

    const { key, canonical } = this._canonicalize(track.artist, track.title);
    if (!key) return null;

    let mbMeta = null;
    if (this.mbEnrichmentLookup) {
      try {
        mbMeta = this.mbEnrichmentLookup(canonical.primaryArtist || track.artist, canonical.cleanTitle || track.title);
      } catch {}
    }

    const genres = this._resolveAtlasGenres(track, mbMeta);
    const coords = matrix.computeTrack3DCoords(genres, {
      bpm: track.bpm || null,
      energy: track.energy ?? null,
    });

    const prev = this.entries.get(key);
    const trackId = String(track.id || prev?.id || `disc-cache-${safeFileNameHash(key)}`);
    const resolvedExt = sanitizeExt(ext || (Buffer.isBuffer(payloadBufferOrPath) ? (track.suffix || 'mp3') : 'meta.json'));
    const fileName = `${safeFileNameHash(key)}.${resolvedExt}`;
    const fullPath = this.resolveSafeCachePath(fileName);
    if (!fullPath) return null;

    // If extension changed from previous entry, clean up old file
    if (prev?.fileName && prev.fileName !== fileName) {
      const oldPath = this.resolveSafeCachePath(prev.fileName);
      if (oldPath && fs.existsSync(oldPath)) {
        try { fs.unlinkSync(oldPath); } catch {}
      }
    }

    if (Buffer.isBuffer(payloadBufferOrPath) || typeof payloadBufferOrPath === 'string') {
      if (typeof payloadBufferOrPath === 'string' && payloadBufferOrPath !== fullPath && fs.existsSync(payloadBufferOrPath)) {
        fs.copyFileSync(payloadBufferOrPath, fullPath);
      } else {
        fs.writeFileSync(fullPath, payloadBufferOrPath);
      }
    } else {
      const metaSnapshot = {
        id: trackId,
        key,
        artist: track.artist,
        title: track.title,
        primaryArtist: canonical.primaryArtist,
        featuredArtists: canonical.featuredArtists,
        cleanTitle: canonical.cleanTitle,
        album: track.album || mbMeta?.album || 'Discovery Mix',
        year: track.year || mbMeta?.year || null,
        bpm: track.bpm || null,
        genres,
        coords,
        scene: track.scene || prev?.scene || 'global',
        source: track.source || prev?.source || 'deezer',
        coverArt: track.coverArt || mbMeta?.coverArt || trackId,
        cachedAt: Date.now(),
      };
      fs.writeFileSync(fullPath, JSON.stringify(metaSnapshot, null, 2), 'utf8');
    }

    const sizeBytes = fs.existsSync(fullPath) ? fs.statSync(fullPath).size : 0;
    const now = Date.now();
    const entry = {
      key,
      id: trackId,
      artist: String(track.artist),
      title: String(track.title),
      primaryArtist: canonical.primaryArtist || String(track.artist),
      featuredArtists: canonical.featuredArtists || [],
      cleanTitle: canonical.cleanTitle || String(track.title),
      canonicalTitleKey: canonical.canonicalTitleKey || '',
      album: track.album || mbMeta?.album || 'Discovery Mix',
      duration: Number(track.duration) || 210,
      coverArt: track.coverArt || mbMeta?.coverArt || trackId,
      contentType: track.contentType || 'audio/mpeg',
      suffix: track.suffix || 'mp3',
      year: track.year || mbMeta?.year || null,
      bpm: track.bpm || null,
      genres,
      coords,
      scene: track.scene || prev?.scene || 'global',
      source: track.source || prev?.source || 'deezer',
      catalogSchemaVersion: CATALOG_SCHEMA_VERSION,
      fileName,
      sizeBytes,
      createdAt: prev?.createdAt || now,
      lastAccessedAt: now,
      skipCount: prev?.skipCount || 0,
      fullPlayCount: prev?.fullPlayCount || 0,
      loved: Boolean(prev?.loved || track.loved),
      promoteToNas: Boolean(prev?.promoteToNas || track.promoteToNas || prev?.loved || track.loved),
    };

    this.entries.set(key, entry);
    this.idToKey.set(trackId, key);
    this._saveIndex();
    this.logger.log(
      `[DiscoveryCache] STORED key="${key}" id="${trackId}" genres=[${genres.join(',')}] bytes=${sizeBytes}`
    );

    this.pruneExpiredAndEnforceLru(now);
    return this._buildReturnedTrack(entry);
  }

  /**
   * Remove an entry from both disk and index, writing an explicit traceable log.
   */
  removeEntry(key, reason = 'manual') {
    const entry = this.entries.get(key);
    if (!entry) return { removed: false, key, reason, freedBytes: 0, fileDeleted: false };

    let fileDeleted = false;
    let freedBytes = entry.sizeBytes || 0;
    if (entry.fileName) {
      const fullPath = this.resolveSafeCachePath(entry.fileName);
      if (fullPath && fs.existsSync(fullPath)) {
        try {
          freedBytes = fs.statSync(fullPath).size;
          fs.unlinkSync(fullPath);
          fileDeleted = true;
        } catch (err) {
          this.logger.warn(`[DiscoveryCache] Failed to delete file ${fullPath}:`, err.message);
        }
      }
    }

    this.entries.delete(key);
    if (entry.id && this.idToKey.get(String(entry.id)) === key) {
      this.idToKey.delete(String(entry.id));
    }
    this._saveIndex();

    this.logger.log(
      `[DiscoveryCache] REMOVED key="${key}" id="${entry.id}" reason="${reason}" freedBytes=${freedBytes} fileDeleted=${fileDeleted}`
    );
    return { removed: true, key, id: entry.id, reason, freedBytes, fileDeleted };
  }

  /**
   * Lookup and remove by `{ id, artist, title }`.
   */
  removeByTrack({ id, artist, title } = {}, reason = 'manual') {
    const key = (id && this.idToKey.get(String(id))) || this._canonicalize(artist, title).key;
    if (!key || !this.entries.has(key)) {
      return { removed: false, key: key || null, reason, freedBytes: 0, fileDeleted: false };
    }
    return this.removeEntry(key, reason);
  }

  /**
   * Handle a user skip on a Discovery track:
   * - Protected if `loved || promoteToNas`
   * - Real deletion on quick skip (`playedSeconds <= quickSkipSec` or `< 25%` of duration)
   * - Real deletion on repeated skip (`skipCount >= 2`)
   */
  recordSkip({ id, artist, title, playedSeconds = 0, duration = 0 } = {}) {
    const key = (id && this.idToKey.get(String(id))) || this._canonicalize(artist, title).key;
    if (!key || !this.entries.has(key)) {
      this.logger.log(`[DiscoveryCache] SKIP_MISS id="${id || ''}" artist="${artist || ''}" title="${title || ''}"`);
      return { action: 'not_cached', key: key || null };
    }

    const entry = this.entries.get(key);
    if (entry.loved || entry.promoteToNas) {
      this.logger.log(
        `[DiscoveryCache] KEPT key="${key}" id="${entry.id}" reason="protected_promoted_or_loved"`
      );
      return { action: 'kept', key, id: entry.id, reason: 'protected_promoted_or_loved' };
    }

    const played = Number(playedSeconds) || 0;
    const dur = Number(duration) || entry.duration || 0;
    const isQuickSkip = played <= this.quickSkipSec || (dur > 0 && played / dur < 0.25);

    if (isQuickSkip) {
      const res = this.removeEntry(key, 'quick_skip');
      return { action: 'removed', ...res };
    }

    entry.skipCount = (entry.skipCount || 0) + 1;
    entry.lastAccessedAt = Date.now();
    if (entry.skipCount >= 2) {
      const res = this.removeEntry(key, 'repeated_skip');
      return { action: 'removed', ...res };
    }

    this._saveIndex();
    this.logger.log(
      `[DiscoveryCache] KEPT key="${key}" id="${entry.id}" reason="single_late_skip" skipCount=${entry.skipCount} playedSeconds=${played}`
    );
    return { action: 'kept', key, id: entry.id, reason: 'single_late_skip', skipCount: entry.skipCount };
  }

  /**
   * Record positive engagement (`love`, `unlove`, `full_play`) and update `promoteToNas`.
   */
  recordEngagement({ id, artist, title, event = 'full_play' } = {}) {
    const key = (id && this.idToKey.get(String(id))) || this._canonicalize(artist, title).key;
    if (!key || !this.entries.has(key)) {
      return { found: false, key: key || null, promoteToNas: false };
    }

    const entry = this.entries.get(key);
    const wasPromoted = Boolean(entry.promoteToNas);

    if (event === 'love') {
      entry.loved = true;
      entry.promoteToNas = true;
    } else if (event === 'unlove') {
      entry.loved = false;
      entry.promoteToNas = (entry.fullPlayCount || 0) >= 2;
    } else if (event === 'full_play' || event === 'play') {
      entry.fullPlayCount = (entry.fullPlayCount || 0) + 1;
      if (entry.fullPlayCount >= 2) {
        entry.promoteToNas = true;
      }
    }

    entry.lastAccessedAt = Date.now();
    this._saveIndex();

    if (!wasPromoted && entry.promoteToNas) {
      this.logger.log(
        `[DiscoveryCache] PROMOTE_FLAGGED key="${key}" id="${entry.id}" event="${event}" loved=${entry.loved} fullPlayCount=${entry.fullPlayCount}`
      );
    } else {
      this.logger.log(
        `[DiscoveryCache] ENGAGEMENT key="${key}" id="${entry.id}" event="${event}" loved=${entry.loved} fullPlayCount=${entry.fullPlayCount} promoteToNas=${entry.promoteToNas}`
      );
    }

    return {
      found: true,
      key,
      id: entry.id,
      loved: Boolean(entry.loved),
      fullPlayCount: entry.fullPlayCount || 0,
      promoteToNas: Boolean(entry.promoteToNas),
    };
  }

  /**
   * Prune expired/unused entries, orphan disk files, and enforce `maxBytes` via LRU eviction.
   */
  pruneExpiredAndEnforceLru(nowMs = Date.now()) {
    let removedExpired = 0;
    let removedOrphans = 0;
    let evictedLru = 0;
    let freedBytes = 0;

    // 1. Expire unused non-promoted entries older than ttlMs
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.loved || entry.promoteToNas) continue;
      const ageMs = nowMs - (entry.lastAccessedAt || entry.createdAt || 0);
      if (ageMs > this.ttlMs) {
        const res = this.removeEntry(key, 'expired_unused');
        if (res.removed) {
          removedExpired++;
          freedBytes += res.freedBytes;
        }
      }
    }

    // 2. Remove orphan files on disk not present in index
    const referencedFiles = new Set();
    for (const entry of this.entries.values()) {
      if (entry.fileName) referencedFiles.add(entry.fileName);
    }
    try {
      const files = fs.readdirSync(this.cacheDir);
      for (const f of files) {
        if (f === 'index.json' || f.endsWith('.tmp')) continue;
        if (!referencedFiles.has(f)) {
          const fullPath = this.resolveSafeCachePath(f);
          if (!fullPath) continue;
          try {
            const st = fs.statSync(fullPath);
            if (st.isFile()) {
              fs.unlinkSync(fullPath);
              removedOrphans++;
              freedBytes += st.size;
              this.logger.log(`[DiscoveryCache] REMOVED_ORPHAN file="${f}" freedBytes=${st.size}`);
            }
          } catch {}
        }
      }
    } catch {}

    // 3. Enforce maxBytes via LRU eviction (unprotected entries first)
    const calcTotalBytes = () => {
      let sum = 0;
      for (const e of this.entries.values()) sum += Number(e.sizeBytes) || 0;
      return sum;
    };

    let totalBytes = calcTotalBytes();
    if (totalBytes > this.maxBytes) {
      const sorted = [...this.entries.values()].sort((a, b) => {
        const aProt = (a.loved || a.promoteToNas) ? 1 : 0;
        const bProt = (b.loved || b.promoteToNas) ? 1 : 0;
        if (aProt !== bProt) return aProt - bProt;
        return (a.lastAccessedAt || 0) - (b.lastAccessedAt || 0);
      });

      for (const candidate of sorted) {
        if (totalBytes <= this.maxBytes) break;
        const res = this.removeEntry(candidate.key, 'lru_eviction');
        if (res.removed) {
          evictedLru++;
          freedBytes += res.freedBytes;
          totalBytes = calcTotalBytes();
        }
      }
    }

    return {
      removedExpired,
      removedOrphans,
      evictedLru,
      freedBytes,
      totalEntries: this.entries.size,
      totalBytes,
      maxBytes: this.maxBytes,
    };
  }

  getStats() {
    let totalBytes = 0;
    let promotedCount = 0;
    let lovedCount = 0;
    for (const entry of this.entries.values()) {
      totalBytes += Number(entry.sizeBytes) || 0;
      if (entry.promoteToNas) promotedCount++;
      if (entry.loved) lovedCount++;
    }
    return {
      cacheDir: this.cacheDir,
      entries: this.entries.size,
      totalBytes,
      maxBytes: this.maxBytes,
      promotedCount,
      lovedCount,
      ttlMs: this.ttlMs,
      quickSkipSec: this.quickSkipSec,
    };
  }
}

module.exports = {
  DiscoveryCache,
  DEFAULT_CACHE_MAX_MB,
  DEFAULT_TTL_HOURS,
  DEFAULT_QUICK_SKIP_SEC,
};
