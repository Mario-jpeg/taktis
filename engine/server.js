/**
 * Taktis Engine 3.0 - 3D Micro-Genre Matrix & Per-Track Passport Engine
 * High Performance Zero-Battery Music Intelligence Service for SymPlayer & Navidrome
 * 
 * Core Features:
 * 1. Spotify Vector Embeddings (Song2Vec): 16-dimensional acoustic & semantic vector representations.
 * 2. Markov Chain Trajectory Queue (50% Anchor Seed + 50% Previous Track):
 *    eliminates telephone-game drift while ensuring silky-smooth acoustic transitions.
 * 3. Exact 3 NAS : 1 Discovery Ratio with authentic discovery tracks (Azealia Banks, Reysha Rami, AMARA ctk100).
 * 4. Multi-track Artist Spacing: allows up to 2-3 tracks for seed & top affiliated artists, spaced >= 3 apart.
 * 5. Negative Feedback Loop with vector space repulsion.
 * 6. Sub-millisecond in-memory vector dot product ranking across full NAS library.
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { URL, URLSearchParams } = require('url');
const genreMatrix3D = require('./genre_matrix_3d');
const metadataNormalizer = require('./metadata_normalizer');
const { TrackCataloger } = require('./track_cataloger');
const { generateMatrixQueue, generateTransitionQueue, buildTimeCapsule } = require('./matrix_queue_engine');
const userTransitions = require('./user_transitions');
const { fetchAudioMuseSimilar, testAudioMuseConnection } = require('./audiomuse_client');
const { DiscoveryCache } = require('./discovery_cache');
const { DiscoveryGuard } = require('./discovery_guard');
const { EngineConfigManager } = require('./engine_config');
const { WeeklyDiscoveryService } = require('./weekly_discovery');
const { LocalAudioDspService, resolveLibraryTrackPath } = require('./audio_dsp_analyzer');
let trackCataloger = null;
let audioDspService = null;
let metadataAuditState = {
  running: false,
  phase: 'idle',
  total: 0,
  processed: 0,
  repaired: 0,
  percent: 0,
  current: null,
  remaining: 0,
  remainingManual: [],
  diskWrite: null,
  sourceStats: { wikidata: 0, acousticbrainz: 0, musicbrainz: 0, deezer: 0, discogs: 0, itunes: 0, lrclib: 0, listenbrainz: 0, local_dsp: 0 },
  startedAt: null,
  finishedAt: null,
};

// Session anti-repeat registry (RAM, TTL 6h, max 2000 IDs per session).
const AUTOPLAY_SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const AUTOPLAY_SESSION_MAX_IDS = 2000;
const autoplaySessions = new Map();
function sessionTrackKey(track) {
  if (!track) return '';
  try {
    return metadataNormalizer.buildCanonicalTrackKey(track.artist || '', track.title || '').canonicalKey || '';
  } catch {
    return `${String(track.artist || '').toLowerCase()}::${String(track.title || '').toLowerCase()}`;
  }
}
function pruneAutoplaySessions(now = Date.now()) {
  for (const [sid, entry] of autoplaySessions.entries()) {
    if (!entry || now - entry.updatedAt > AUTOPLAY_SESSION_TTL_MS) autoplaySessions.delete(sid);
  }
}
function getAutoplaySession(sessionId) {
  const sid = String(sessionId || '').trim().slice(0, 128);
  if (!sid) return null;
  pruneAutoplaySessions();
  let entry = autoplaySessions.get(sid);
  if (!entry) {
    entry = { ids: new Set(), keys: new Set(), orderedIds: [], updatedAt: Date.now() };
    autoplaySessions.set(sid, entry);
  }
  return entry;
}
function registerAutoplaySessionTracks(entry, tracks) {
  if (!entry || !Array.isArray(tracks)) return;
  for (const t of tracks) {
    if (!t) continue;
    if (t.id && !entry.ids.has(String(t.id))) {
      entry.ids.add(String(t.id));
      entry.orderedIds.push(String(t.id));
      while (entry.orderedIds.length > AUTOPLAY_SESSION_MAX_IDS) {
        const evicted = entry.orderedIds.shift();
        if (evicted && evicted !== String(t.id)) entry.ids.delete(evicted);
      }
    }
    const key = sessionTrackKey(t);
    if (key && entry.keys.size < AUTOPLAY_SESSION_MAX_IDS) entry.keys.add(key);
  }
  entry.updatedAt = Date.now();
}

const PORT = parseInt(process.env.PORT || '4536', 10);
const DATA_DIR = process.env.TAKTIS_ENGINE_DATA_DIR || process.env.SYMBRAIN_DATA_DIR || process.env.DATA_DIR || __dirname;
userTransitions.setDataDir(DATA_DIR);
const PUBLIC_DIR = path.join(__dirname, 'public');

const engineLogs = [];
const MAX_ENGINE_LOGS = 120;
function pushEngineLog(level, args) {
  try {
    const msg = args
      .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a)))
      .join(' ')
      .slice(0, 400);
    engineLogs.push({ ts: new Date().toISOString(), level, msg });
    if (engineLogs.length > MAX_ENGINE_LOGS) {
      engineLogs.splice(0, engineLogs.length - MAX_ENGINE_LOGS);
    }
  } catch {}
}
const _origConsoleLog = console.log.bind(console);
const _origConsoleWarn = console.warn.bind(console);
const _origConsoleError = console.error.bind(console);
console.log = (...args) => { pushEngineLog('info', args); _origConsoleLog(...args); };
console.warn = (...args) => { pushEngineLog('warn', args); _origConsoleWarn(...args); };
console.error = (...args) => { pushEngineLog('error', args); _origConsoleError(...args); };

const engineConfig = new EngineConfigManager(DATA_DIR);
const weeklyDiscovery = new WeeklyDiscoveryService({
  dataDir: DATA_DIR,
  getConfig: (username) => engineConfig.getEffectiveDiscoveryConfig(username),
});

let NAVIDROME_URL = 'http://localhost:4533';
let REMOTE_PROXY_URL = '';
let SUBSONIC_USER = 'admin';
let SUBSONIC_PASS = '';
let LASTFM_API_KEY = '';
let LASTFM_USER = '';
let DISCOGS_TOKEN = '';
let TAKTIS_ENGINE_ADMIN_SECRET = '';

function applyRuntimeConfig() {
  const eff = engineConfig.getEffectiveConfig();
  NAVIDROME_URL = eff.navidromeUrl;
  REMOTE_PROXY_URL = eff.remoteProxyUrl;
  SUBSONIC_USER = eff.subsonicUser;
  SUBSONIC_PASS = eff.subsonicPass;
  LASTFM_API_KEY = eff.lastfmApiKey;
  LASTFM_USER = eff.lastfmUser;
  DISCOGS_TOKEN = eff.discogsToken || '';
  TAKTIS_ENGINE_ADMIN_SECRET = eff.envAdminSecret;
  if (trackCataloger) {
    trackCataloger.lastFmApiKey = LASTFM_API_KEY;
    trackCataloger._discogsToken = DISCOGS_TOKEN;
    trackCataloger.setActiveSchema(eff.passportSchemaVersion);
  }
}
applyRuntimeConfig();

const TAG_CACHE_FILE = path.join(DATA_DIR, 'artist_tags_cache.json');
const MB_ENRICHMENT_CACHE_FILE = path.join(DATA_DIR, 'mb_enrichment_cache.json');
const FEEDBACK_FILE = path.join(DATA_DIR, 'negative_feedback.json');
const USER_PROFILE_FILE = path.join(DATA_DIR, 'user_taste_profile.json');
const USER_PROFILES_DIR = path.join(DATA_DIR, 'user_profiles');
if (!fs.existsSync(USER_PROFILES_DIR)) {
  try { fs.mkdirSync(USER_PROFILES_DIR, { recursive: true }); } catch {}
}

const discoveryGuard = new DiscoveryGuard();
const discoveryCache = new DiscoveryCache({
  dataDir: DATA_DIR,
  mbEnrichmentLookup: (artist, title) => {
    try {
      loadMbEnrichmentCache();
      const canonical = metadataNormalizer.buildCanonicalTrackKey(artist || '', title || '');
      const mbRec = canonical.canonicalKey ? mbEnrichmentCache.get(canonical.canonicalKey) : null;
      const pArt = getPrimaryArtist(artist || '');
      const artTags = (pArt && artistTagCache.get(pArt)) || [];
      return {
        tags: artTags,
        genres: Array.isArray(mbRec?.genres) ? mbRec.genres : artTags,
        year: mbRec?.year || null,
        album: mbRec?.album || null,
        coverArt: mbRec?.coverArt || null,
      };
    } catch {
      return null;
    }
  },
});

const memoryUserProfiles = new Map();
const lastPlayedTrackByUser = new Map();
const writeQueueMap = new Map();
const NEGATIVE_FEEDBACK_TTL_MS = 48 * 60 * 60 * 1000;
if (!engineConfig.hasAdminSecret()) {
  console.warn('[Taktis Engine] No admin secret configured yet; use the Web Dashboard first-time setup or set TAKTIS_ENGINE_ADMIN_SECRET');
}

function sanitizeUsername(username) {
  if (!username || typeof username !== 'string') return '';
  const cleaned = username.trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,32}$/.test(cleaned)) return '';
  return cleaned;
}

function isAdminUsername(cleanUser) {
  const adminUser = sanitizeUsername(SUBSONIC_USER);
  return !cleanUser || (adminUser && cleanUser === adminUser);
}

function resolveSafeUserProfilePath(cleanUser) {
  const baseDir = path.resolve(USER_PROFILES_DIR);
  const target = path.resolve(baseDir, `${cleanUser}.json`);
  if (!target.startsWith(baseDir + path.sep)) {
    throw new Error(`Invalid profile path for user: ${cleanUser}`);
  }
  return target;
}

function atomicWriteJsonSync(filePath, payloadObj, pretty = true) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(payloadObj, pretty ? 2 : null), 'utf8');
  fs.renameSync(tempPath, filePath);
}

function scheduleQueuedJsonWrite(filePath, payloadObj) {
  const json = JSON.stringify(payloadObj, null, 2);
  const prev = writeQueueMap.get(filePath) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.promises.writeFile(tempPath, json, 'utf8');
      await fs.promises.rename(tempPath, filePath);
    })
    .catch((err) => {
      console.warn(`[Taktis Engine] Async write error (${path.basename(filePath)}): ${err.message}`);
    });
  writeQueueMap.set(filePath, next);
  return next;
}

function getUserTasteProfile(username) {
  if (!username) return ensureDossierFields(userTasteProfile, sanitizeUsername(SUBSONIC_USER) || 'admin');
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser) {
    console.warn(`[Taktis Engine] Rejected unsafe username: ${String(username).slice(0, 32)}`);
    return null;
  }
  if (isAdminUsername(cleanUser)) {
    return ensureDossierFields(userTasteProfile, cleanUser);
  }
  if (memoryUserProfiles.has(cleanUser)) {
    return ensureDossierFields(memoryUserProfiles.get(cleanUser), cleanUser);
  }
  const profPath = resolveSafeUserProfilePath(cleanUser);
  if (fs.existsSync(profPath)) {
    try {
      const data = ensureDossierFields(JSON.parse(fs.readFileSync(profPath, 'utf8')), cleanUser);
      memoryUserProfiles.set(cleanUser, data);
      return data;
    } catch {}
  }
  // Virgin Profile (Cold-Start Zero — isolated per Navidrome username)
  const virginProfile = {
    username: cleanUser,
    artistAffinities: {},
    trackAffinities: {},
    genreAffinities: {},
    eraAffinities: {},
    dislikes: {},
    rapidSkips: {},
    completions: {},
    totalCompletions: 0,
    recentArtists: [],
    recentTrackIds: [],
    totalScrobbles: 0,
    fetchedAt: new Date().toISOString()
  };
  memoryUserProfiles.set(cleanUser, virginProfile);
  return virginProfile;
}

function ensureDossierFields(prof, username = '') {
  if (!prof || typeof prof !== 'object') return prof;
  if (!prof.username && username) prof.username = username;
  if (!prof.artistAffinities) prof.artistAffinities = {};
  if (!prof.trackAffinities) prof.trackAffinities = {};
  if (!prof.genreAffinities) prof.genreAffinities = {};
  if (!prof.eraAffinities) prof.eraAffinities = {};
  if (!prof.dislikes) prof.dislikes = {};
  if (!prof.rapidSkips) prof.rapidSkips = {};
  if (!prof.completions) prof.completions = {};
  if (typeof prof.totalCompletions !== 'number') prof.totalCompletions = 0;
  if (!Array.isArray(prof.recentArtists)) prof.recentArtists = [];
  if (!Array.isArray(prof.recentTrackIds)) prof.recentTrackIds = [];
  if (typeof prof.totalScrobbles !== 'number') prof.totalScrobbles = 0;
  return prof;
}

function listUserDossiers() {
  const byUser = new Map();
  try {
    if (fs.existsSync(USER_PROFILES_DIR)) {
      const files = fs.readdirSync(USER_PROFILES_DIR).filter((f) => f.endsWith('.json'));
      for (const f of files) {
        const rawName = f.slice(0, -5);
        if (!rawName || rawName.startsWith('_')) continue;
        const clean = sanitizeUsername(rawName);
        if (!clean) continue;
        try {
          const pPath = resolveSafeUserProfilePath(clean);
          const data = JSON.parse(fs.readFileSync(pPath, 'utf8'));
          if (data && typeof data === 'object') byUser.set(clean, ensureDossierFields(data, clean));
        } catch {}
      }
    }
  } catch {}
  for (const [u, prof] of memoryUserProfiles.entries()) {
    if (u && prof) byUser.set(u, ensureDossierFields(prof, u));
  }
  const adminUser = sanitizeUsername(SUBSONIC_USER);
  if (adminUser && userTasteProfile && !byUser.has(adminUser)) {
    byUser.set(adminUser, ensureDossierFields(userTasteProfile, adminUser));
  }

  const dossiers = [];
  for (const [username, prof] of byUser.entries()) {
    const scrobbles = Number(prof.totalScrobbles || 0);
    const completions = Number(prof.totalCompletions || 0);
    const gEntries = Object.entries(prof.genreAffinities || {})
      .filter(([, v]) => typeof v === 'number' && v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([genre, score]) => ({ genre, score: Math.round(score * 100) / 100 }));
    const eEntries = Object.entries(prof.eraAffinities || {})
      .filter(([, v]) => typeof v === 'number' && v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([decade, score]) => ({ decade, score: Math.round(score * 100) / 100 }));
    const effectiveListens = Math.max(
      scrobbles + completions,
      Object.keys(prof.artistAffinities || {}).length * 3 +
        Object.keys(prof.trackAffinities || {}).length * 2 +
        Object.keys(prof.genreAffinities || {}).length * 2
    );
    const maturity = effectiveListens > 0 ? Math.min(1.0, Math.log10(1 + effectiveListens) / 2.5) : 0;
    dossiers.push({
      username,
      totalListens: scrobbles,
      totalCompletions: completions,
      maturity: Math.round(maturity * 100) / 100,
      tieBreakerWeightPct: Math.round(maturity * 18),
      topGenres: gEntries,
      topEras: eEntries,
      dislikesCount: Object.keys(prof.dislikes || {}).length,
      rapidSkipsCount: Object.keys(prof.rapidSkips || {}).length,
      recentTracksCount: Array.isArray(prof.recentTrackIds) ? prof.recentTrackIds.length : 0,
      lastActive: prof.lastActive || prof.fetchedAt || null,
    });
  }
  dossiers.sort((a, b) => (b.totalListens - a.totalListens) || a.username.localeCompare(b.username));
  return dossiers;
}

function saveUserProfile(username, profile) {
  if (!username || !profile) return;
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser) return;
  if (isAdminUsername(cleanUser)) {
    userTasteProfile = profile;
    scheduleQueuedJsonWrite(USER_PROFILE_FILE, profile);
    try {
      const adminUser = sanitizeUsername(SUBSONIC_USER);
      if (adminUser && fs.existsSync(USER_PROFILES_DIR)) {
        scheduleQueuedJsonWrite(resolveSafeUserProfilePath(adminUser), profile);
      }
    } catch {}
    return;
  }
  memoryUserProfiles.set(cleanUser, profile);
  try {
    const profPath = resolveSafeUserProfilePath(cleanUser);
    scheduleQueuedJsonWrite(profPath, profile);
  } catch (err) {
    console.error(`[Taktis Engine] Failed saving user profile for ${cleanUser}:`, err.message);
  }
}

function recordUserListen(username, song, isManual = true, prevTrack = null) {
  if (!username || !song || !song.artist) return;
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser) return;
  const prof = ensureDossierFields(getUserTasteProfile(cleanUser), cleanUser);
  if (!prof) return;
  const previousTrack = prevTrack || lastPlayedTrackByUser.get(cleanUser) || null;

  const artKey = getPrimaryArtist(song.artist);
  const normTitle = normalizeText(song.title || '');
  const trackSig = `${artKey}:${normTitle}`;

  const weight = isManual ? 1.0 : 0.45;

  if (!prof.artistAffinities[artKey]) {
    prof.artistAffinities[artKey] = { affinity: 0.1, count: 0 };
  }
  prof.artistAffinities[artKey].count = (prof.artistAffinities[artKey].count || 0) + 1;
  prof.artistAffinities[artKey].affinity = Math.min(1.0, prof.artistAffinities[artKey].affinity + (0.05 * weight));

  if (!prof.trackAffinities[trackSig]) {
    prof.trackAffinities[trackSig] = { affinity: 0.1, count: 0 };
  }
  prof.trackAffinities[trackSig].count = (prof.trackAffinities[trackSig].count || 0) + 1;
  prof.trackAffinities[trackSig].affinity = Math.min(1.0, prof.trackAffinities[trackSig].affinity + (0.08 * weight));

  // Track completions & per-user micro-genre/era affinities (strictly isolated per Navidrome user)
  prof.completions[trackSig] = (Number(prof.completions[trackSig]) || 0) + 1;
  if (song.id) {
    prof.completions[String(song.id)] = (Number(prof.completions[String(song.id)]) || 0) + 1;
    prof.recentTrackIds = [String(song.id), ...prof.recentTrackIds.filter((x) => x !== String(song.id))].slice(0, 80);
  }
  prof.totalCompletions = (prof.totalCompletions || 0) + 1;

  try {
    const cat = ensureTrackCataloger();
    const p = cat ? cat.getPassport(song) : null;
    if (p && Array.isArray(p.genres)) {
      const g1 = p.genres[0];
      const g2 = p.genres[1];
      if (g1) prof.genreAffinities[g1] = Math.min(1.0, (Number(prof.genreAffinities[g1]) || 0) + 0.08 * weight);
      if (g2) prof.genreAffinities[g2] = Math.min(1.0, (Number(prof.genreAffinities[g2]) || 0) + 0.04 * weight);
    }
    const y = Number(p?.year || song.year || 0);
    if (y >= 1920) {
      const decKey = `${Math.floor(y / 10) * 10}s`;
      prof.eraAffinities[decKey] = Math.min(1.0, (Number(prof.eraAffinities[decKey]) || 0) + 0.06 * weight);
    }
  } catch {}

  prof.recentArtists = [artKey, ...prof.recentArtists.filter((a) => a !== artKey)].slice(0, 30);
  prof.totalScrobbles = (prof.totalScrobbles || 0) + 1;
  prof.lastActive = new Date().toISOString();

  saveUserProfile(cleanUser, prof);
  if (isManual && previousTrack && String(previousTrack.id || '') !== String(song.id || '')) {
    try {
      const cat = ensureTrackCataloger();
      const prevPassport = cat ? cat.getPassport(previousTrack) : null;
      const nextPassport = cat ? cat.getPassport(song) : null;
      userTransitions.recordTransition(cleanUser, previousTrack, song, {
        event: 'completion',
        isManual: true,
        prevPassport,
        nextPassport,
      });
    } catch {}
  }
  lastPlayedTrackByUser.set(cleanUser, song);
}


// Persistent User Taste Profile (Last.fm scrobble & affinity graph)
let userTasteProfile = null;

// In-memory catalog cache for sub-millisecond lookup
let nasTracks = [];
let nasSignatures = new Set();
let nasTrackMap = new Map(); // "primaryArt:normTit" -> Track
let nasArtists = new Set();  // "primaryArt" of all artists on NAS
let lastSyncTime = 0;
let isSyncing = false;

// Persistent artist top tags cache + 3D Genre Tag Co-occurrence Network
let artistTagCache = new Map();
let tagProximityNetwork = new Map(); // normalized tag -> Map<neighborTag, similarity 0..1>

const NON_GENRE_NOISE_TAGS = new Set([
  'seen live', 'my top songs', 'favorites', 'favorite', 'favourite', 'favourites',
  'awesome', 'amazing', 'good', 'love', 'music', 'spotify', 'under 2000 listeners',
  'male vocalists', 'female vocalists', 'female vocalist', 'male vocalist',
  'american', 'british', 'uk', 'usa', 'canadian', 'canada', 'australian',
  'swedish', 'german', 'french', 'italian', 'japanese', 'korean', 'irish',
  'spanish', 'brazilian', 'norwegian', 'finnish', 'dutch', 'polish', 'belgian',
  'english', 'european', 'singer', 'songwriter', 'band', 'artists'
]);

function filterGenreTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];
  const out = [];
  for (const raw of rawTags) {
    const t = String(raw || '').toLowerCase().trim();
    if (!t || t.length < 2 || NON_GENRE_NOISE_TAGS.has(t)) continue;
    if (/^\d{4}s?$/.test(t) || /^\d+\s*listeners/.test(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out.slice(0, 10);
}

function buildTagCooccurrenceNetwork() {
  const tagArtistWeights = new Map(); // tag -> Map<artist, weight>
  const combinedArtistTags = new Map(artistTagCache);

  // Enrich with Navidrome ID3 genre tags for NAS artists missing from Last.fm tag cache
  if (Array.isArray(nasTracks) && nasTracks.length > 0) {
    const GENERIC_ID3 = new Set(['music', 'unknown', 'other', 'default', 'misc', 'general']);
    for (const t of nasTracks) {
      if (!t || !t.artist || !t.genre) continue;
      const art = getPrimaryArtist(t.artist);
      if (!art || combinedArtistTags.has(art)) continue;
      const parts = String(t.genre)
        .split(/[;,/|]/)
        .map((g) => g.toLowerCase().trim())
        .filter((g) => g.length >= 2 && !GENERIC_ID3.has(g));
      if (parts.length > 0) {
        const existing = combinedArtistTags.get(art) || [];
        for (const p of parts) {
          if (!existing.includes(p)) existing.push(p);
        }
        combinedArtistTags.set(art, existing);
      }
    }
  }

  for (const [art, rawTags] of combinedArtistTags.entries()) {
    const cleanTags = filterGenreTags(rawTags);
    if (cleanTags.length === 0) continue;
    for (let i = 0; i < cleanTags.length; i++) {
      const tag = cleanTags[i];
      const w = 1.0 / (1.0 + i * 0.25);
      if (!tagArtistWeights.has(tag)) tagArtistWeights.set(tag, new Map());
      tagArtistWeights.get(tag).set(art, w);
    }
  }

  // Keep tags appearing in at least 2 artists for reliable co-occurrence
  const validTags = [...tagArtistWeights.entries()].filter(([, m]) => m.size >= 2);
  const norms = new Map();
  for (const [tag, artMap] of validTags) {
    let sumSq = 0;
    for (const w of artMap.values()) sumSq += w * w;
    norms.set(tag, Math.sqrt(sumSq) || 1);
  }

  const nextNet = new Map();
  for (let i = 0; i < validTags.length; i++) {
    const [tagA, mapA] = validTags[i];
    const normA = norms.get(tagA);
    const neighbors = [];
    for (let j = 0; j < validTags.length; j++) {
      if (i === j) continue;
      const [tagB, mapB] = validTags[j];
      let dot = 0;
      for (const [art, wA] of mapA.entries()) {
        const wB = mapB.get(art);
        if (wB) dot += wA * wB;
      }
      if (dot > 0) {
        const cos = dot / (normA * norms.get(tagB));
        if (cos >= 0.14) {
          neighbors.push([tagB, Number(cos.toFixed(3))]);
        }
      }
    }
    if (neighbors.length > 0) {
      neighbors.sort((a, b) => b[1] - a[1]);
      nextNet.set(tagA, new Map(neighbors.slice(0, 25)));
    }
  }
  tagProximityNetwork = nextNet;
  console.log(`[Taktis Engine] Built 3D tag network: ${nextNet.size} genre/subgenre nodes from ${combinedArtistTags.size} artists.`);
}

function computeTagNetworkSimilarity(seedRawTags, candRawTags) {
  const sTags = filterGenreTags(seedRawTags);
  const cTags = filterGenreTags(candRawTags);
  if (sTags.length === 0 || cTags.length === 0) return 0;

  let totalWeight = 0;
  let matchedScore = 0;
  for (let i = 0; i < sTags.length; i++) {
    const sTag = sTags[i];
    const sW = 1.0 / (1.0 + i * 0.30);
    totalWeight += sW;

    let bestForSeedTag = 0;
    const sNeighbors = tagProximityNetwork.get(sTag);
    for (let j = 0; j < cTags.length; j++) {
      const cTag = cTags[j];
      const cRankDecay = 1.0 / (1.0 + j * 0.22);
      if (sTag === cTag) {
        bestForSeedTag = Math.max(bestForSeedTag, 1.0 * cRankDecay);
      } else if (sNeighbors && sNeighbors.has(cTag)) {
        bestForSeedTag = Math.max(bestForSeedTag, sNeighbors.get(cTag) * cRankDecay);
      } else if (sTag.includes(cTag) || cTag.includes(sTag)) {
        bestForSeedTag = Math.max(bestForSeedTag, 0.70 * cRankDecay);
      }
    }
    matchedScore += sW * bestForSeedTag;
  }

  return totalWeight > 0 ? Math.min(1.0, matchedScore / totalWeight) : 0;
}

function loadArtistTagCache() {
  try {
    if (fs.existsSync(TAG_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(TAG_CACHE_FILE, 'utf8'));
      if (typeof data === 'object' && data !== null) {
        for (const [art, tags] of Object.entries(data)) {
          if (Array.isArray(tags)) {
            artistTagCache.set(art, tags);
          }
        }
        console.log(`[Taktis Engine] Loaded ${artistTagCache.size} artist tag records from disk cache.`);
        buildTagCooccurrenceNetwork();
      }
    }
  } catch (err) {
    console.warn('[Taktis Engine] Could not load artist tag cache:', err.message);
  }
}

let saveCacheTimer = null;
function scheduleSaveArtistTagCache() {
  if (saveCacheTimer) return;
  saveCacheTimer = setTimeout(() => {
    saveCacheTimer = null;
    try {
      const obj = {};
      for (const [k, v] of artistTagCache.entries()) {
        obj[k] = v;
      }
      atomicWriteJsonSync(TAG_CACHE_FILE, obj);
    } catch (e) {
      console.warn('[Taktis Engine] Failed to save artist tag cache to disk:', e.message);
    }
  }, 5000);
}

// Persistent Negative Feedback Matrix
let negativeFeedbackMap = new Map();

function getNegativePenalty(key, cleanUser = '') {
  if (!key) return 0;
  const now = Date.now();
  const keysToCheck = cleanUser ? [`${cleanUser}::${key}`] : [key];
  let maxPenalty = 0;
  for (const k of keysToCheck) {
    const entry = negativeFeedbackMap.get(k);
    if (!entry) continue;
    if (typeof entry === 'number') {
      maxPenalty = Math.max(maxPenalty, entry);
      continue;
    }
    const count = entry.count || 1;
    const updatedAt = entry.updatedAt || now;
    const ttlMs = NEGATIVE_FEEDBACK_TTL_MS * Math.min(7, count);
    if (now - updatedAt > ttlMs) {
      negativeFeedbackMap.delete(k);
      continue;
    }
    maxPenalty = Math.max(maxPenalty, count);
  }
  return maxPenalty;
}

function recordNegativePenalty(key, delta = 1, cleanUser = '') {
  if (!key) return;
  const scopedKey = cleanUser ? `${cleanUser}::${key}` : key;
  const existing = negativeFeedbackMap.get(scopedKey);
  const prevCount = typeof existing === 'number' ? existing : (existing?.count || 0);
  negativeFeedbackMap.set(scopedKey, { count: prevCount + delta, updatedAt: Date.now() });
}

function loadNegativeFeedback() {
  try {
    if (fs.existsSync(FEEDBACK_FILE)) {
      const data = JSON.parse(fs.readFileSync(FEEDBACK_FILE, 'utf8'));
      const now = Date.now();
      let migratedLegacy = 0;
      const defaultAdminScope = sanitizeUsername(LASTFM_USER || SUBSONIC_USER || 'admin') || 'admin';
      if (typeof data === 'object' && data !== null) {
        for (const [k, v] of Object.entries(data)) {
          const isLegacyUnscoped = !k.includes('::');
          const scopedKey = isLegacyUnscoped ? `${defaultAdminScope}::${k}` : k;
          if (isLegacyUnscoped) migratedLegacy++;
          if (typeof v === 'number') {
            if (!negativeFeedbackMap.has(scopedKey)) {
              negativeFeedbackMap.set(scopedKey, { count: v, updatedAt: now });
            }
          } else if (v && typeof v === 'object' && typeof v.count === 'number') {
            const updatedAt = v.updatedAt || now;
            const ttlMs = NEGATIVE_FEEDBACK_TTL_MS * Math.min(7, v.count || 1);
            if (now - updatedAt <= ttlMs) {
              negativeFeedbackMap.set(scopedKey, { count: v.count, updatedAt });
            }
          }
        }
        console.log(`[Taktis Engine] Loaded ${negativeFeedbackMap.size} negative feedback records (migrated ${migratedLegacy} legacy keys to ${defaultAdminScope}).`);
        if (migratedLegacy > 0) {
          scheduleSaveNegativeFeedback();
        }
      }
    }
  } catch (err) {
    console.warn('[Taktis Engine] Could not load negative feedback:', err.message);
  }
}

let saveFeedbackTimer = null;
function scheduleSaveNegativeFeedback() {
  if (saveFeedbackTimer) return;
  saveFeedbackTimer = setTimeout(() => {
    saveFeedbackTimer = null;
    try {
      const obj = {};
      for (const [k, v] of negativeFeedbackMap.entries()) {
        obj[k] = v;
      }
      scheduleQueuedJsonWrite(FEEDBACK_FILE, obj);
    } catch (e) {
      console.warn('[Taktis Engine] Failed to save negative feedback to disk:', e.message);
    }
  }, 4000);
}

// -------------------------------------------------------------
// CURATED ARTIST STYLE CLUSTERS (Spotify Micro-Genre Reasoning)
// -------------------------------------------------------------
const ARTIST_STYLE_CLUSTERS = {
  // K-Pop / Virtual Gaming Pop (League of Legends, K/DA, etc.)
  "kda": "KPOP",
  "k/da": "KPOP",
  "true damage": "KPOP",
  "heartsteel": "KPOP",
  "league of legends": "KPOP",
  "seraphine": "KPOP",
  "huntrx": "KPOP",
  "huntr/x": "KPOP",
  "katseye": "KPOP",
  "babymonster": "KPOP",
  "illit": "KPOP",
  "le sserafim": "KPOP",
  "newjeans": "KPOP",
  "aespa": "KPOP",
  "blackpink": "KPOP",
  "stray kids": "KPOP",
  "block b": "KPOP",
  "i-dle": "KPOP",
  "g i dle": "KPOP",
  "xg": "KPOP",
  "jennie": "KPOP",
  "lisa": "KPOP",
  "red velvet": "KPOP",
  "twice": "KPOP",

  // Mediterranean Funk / Neapolitan Power / Cantautori Classici
  "pino daniele": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "nu genea": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "nu guinea": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "enzo avitabile": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "napoli centrale": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "james senese": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "alan sorrenti": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "pino d'angio": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "pino d'angiò": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "teresa de sio": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "tony esposito": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "tullio de piscopo": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "lucio dalla": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "lucio battisti": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "fabio concato": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "edoardo bennato": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "rino gaetano": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "francesco de gregori": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "fabrizio de andre": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "fabrizio de andré": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "franco battiato": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "gino paoli": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "mango": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "mia martini": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "claudio baglioni": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "riccardo cocciante": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "ivano fossati": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "ivan graziani": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "roberto vecchioni": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "mina": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "ornella vanoni": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "eugenio finardi": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "samuele bersani": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "daniele silvestri": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "max gazze": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "max gazzè": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "niccolo fabi": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "niccolò fabi": "MEDITERRANEAN_FUNK_CANTAUTORI",
  "sergio caputo": "MEDITERRANEAN_FUNK_CANTAUTORI",

  // Italian Glam Rock / Pop Rock Moderno
  "maneskin": "ITALIAN_GLAM_ROCK",
  "måneskin": "ITALIAN_GLAM_ROCK",
  "the kolors": "ITALIAN_GLAM_ROCK",
  "finley": "ITALIAN_GLAM_ROCK",

  // Italian Satire / Demenziale
  "checco zalone": "ITALIAN_SATIRE",
  "tonypitony": "ITALIAN_SATIRE",
  "tony pitony": "ITALIAN_SATIRE",
  "elio e le storie tese": "ITALIAN_SATIRE",
  "ruggero de i timidi": "ITALIAN_SATIRE",
  "squallor": "ITALIAN_SATIRE",
  "fuckyourclique": "ITALIAN_SATIRE",
  "nanowar of steel": "ITALIAN_SATIRE",
  "il pagante": "ITALIAN_SATIRE",
  "gem boy": "ITALIAN_SATIRE",
  "bello figo": "ITALIAN_SATIRE",

  // Italian Rap / Trap / Urban
  "caparezza": "ITALIAN_RAP_TRAP",
  "99 posse": "ITALIAN_RAP_TRAP",
  "fabri fibra": "ITALIAN_RAP_TRAP",
  "marracash": "ITALIAN_RAP_TRAP",
  "gue": "ITALIAN_RAP_TRAP",
  "guè": "ITALIAN_RAP_TRAP",
  "salmo": "ITALIAN_RAP_TRAP",
  "geolier": "ITALIAN_RAP_TRAP",
  "tedua": "ITALIAN_RAP_TRAP",
  "lazza": "ITALIAN_RAP_TRAP",
  "sfera ebbasta": "ITALIAN_RAP_TRAP",
  "rkomi": "ITALIAN_RAP_TRAP",
  "noyz narcos": "ITALIAN_RAP_TRAP",
  "nitro": "ITALIAN_RAP_TRAP",
  "inoki": "ITALIAN_RAP_TRAP",
  "franco126": "ITALIAN_RAP_TRAP",
  "ketama126": "ITALIAN_RAP_TRAP",
  "massimo pericolo": "ITALIAN_RAP_TRAP",

  // Italian Contemporary Pop
  "annalisa": "ITALIAN_POP",
  "elodie": "ITALIAN_POP",
  "tiziano ferro": "ITALIAN_POP",
  "laura pausini": "ITALIAN_POP",
  "mengoni": "ITALIAN_POP",
  "marco mengoni": "ITALIAN_POP",
  "fedez": "ITALIAN_POP",
  "j-ax": "ITALIAN_POP",
  "pinguini tattici nucleari": "ITALIAN_POP",
  "irama": "ITALIAN_POP",
  "sangiovanni": "ITALIAN_POP",
  "ultimo": "ITALIAN_POP",
  "calcutta": "ITALIAN_POP",
  "giorgia": "ITALIAN_POP",
  "emma": "ITALIAN_POP",
  "alessandra amoroso": "ITALIAN_POP",
  "mahmood": "ITALIAN_POP",
  "blanco": "ITALIAN_POP",
  "arisa": "ITALIAN_POP",
  "noemi": "ITALIAN_POP",
  "malika ayane": "ITALIAN_POP",

  // Hyperpop / Brat
  "xkylar": "HYPERPOP_BRAT",
  "cobrah": "HYPERPOP_BRAT",
  "slayyyter": "HYPERPOP_BRAT",
  "charli xcx": "HYPERPOP_BRAT",
  "ashnikko": "HYPERPOP_BRAT",
  "shygirl": "HYPERPOP_BRAT",
  "amara ctk100": "HYPERPOP_BRAT",
  "reysha rami": "HYPERPOP_BRAT",
  "frost children": "HYPERPOP_BRAT",
  "hunnygloss": "HYPERPOP_BRAT",
  "fcukers": "HYPERPOP_BRAT",
  "hhunter": "HYPERPOP_BRAT",
  "rebecca black": "HYPERPOP_BRAT",
  "parris goebel": "HYPERPOP_BRAT",
  "rico nasty": "HYPERPOP_BRAT",
  "boys noize": "HYPERPOP_BRAT",
  "baldgirl": "HYPERPOP_BRAT",
  "von di": "HYPERPOP_BRAT",
  "slater manzo": "HYPERPOP_BRAT",
  "slater": "HYPERPOP_BRAT",
  "kim petras": "HYPERPOP_BRAT",
  "sophie": "HYPERPOP_BRAT",
  "chase icon": "HYPERPOP_BRAT",
  "ayesha erotica": "HYPERPOP_BRAT",
  "horsegiirl": "HYPERPOP_BRAT",
  "100 gecs": "HYPERPOP_BRAT",
  "arca": "HYPERPOP_BRAT",
  "sega bodega": "HYPERPOP_BRAT",
  "snow strippers": "HYPERPOP_BRAT",
  "2hollis": "HYPERPOP_BRAT",

  // Italian Satire / Rap / Pop Nodes
  "articolo 31": "ITALIAN_RAP_TRAP",
  "ditonellapiaga": "ITALIAN_POP",
  "renzo arbore": "ITALIAN_SATIRE",
  "giorgio vanni": "ITALIAN_SATIRE",
  "leonardo de andreis": "ITALIAN_SATIRE",
  "fabio rovazzi": "ITALIAN_SATIRE",
  "maneskin official": "ITALIAN_GLAM_ROCK",
  "måneskin official": "ITALIAN_GLAM_ROCK",
  "883": "ITALIAN_POP",
  "max pezzali": "ITALIAN_POP",
  "negramaro": "ITALIAN_POP",

  // Global Comedy / Parody / Novelty
  "bo burnham": "COMEDY",
  "tom cardy": "COMEDY",
  "the lonely island": "COMEDY",
  "thelonelyisland": "COMEDY",
  "weird al yankovic": "COMEDY",
  "tom lehrer": "COMEDY",
  "smosh": "COMEDY",
  "trevor moore": "COMEDY",
  "ninja sex party": "COMEDY",
  "jazz emu": "COMEDY",
  "flight of the conchords": "COMEDY",
  "lemon demon": "COMEDY",
  "lil dicky": "COMEDY",
  "element animation": "COMEDY",
  "jack black": "COMEDY",

  // Extended Hyperpop / Brat / Alt-Pop
  "dorian electra": "HYPERPOP_BRAT",
  "100 gecs": "HYPERPOP_BRAT",
  "cupcakke": "HYPERPOP_BRAT",
  "chappell roan": "HYPERPOP_BRAT",
  "kim petras": "HYPERPOP_BRAT",
  "crystal murray": "HYPERPOP_BRAT",
  "lilyisthatyou": "HYPERPOP_BRAT",
  "inji": "HYPERPOP_BRAT",
  "nxdia": "HYPERPOP_BRAT",
  "zoe ko": "HYPERPOP_BRAT",
  "joey valence & brae": "HYPERPOP_BRAT",
  "oliver tree": "HYPERPOP_BRAT",
  "sub urban": "HYPERPOP_BRAT",

  // Rock / Metal / Nu-Metal / Alt-Rock
  "ac/dc": "ROCK_METAL",
  "aerosmith": "ROCK_METAL",
  "black sabbath": "ROCK_METAL",
  "guns n roses": "ROCK_METAL",
  "guns n' roses": "ROCK_METAL",
  "kiss": "ROCK_METAL",
  "motorhead": "ROCK_METAL",
  "motörhead": "ROCK_METAL",
  "queen": "ROCK_METAL",
  "twisted sister": "ROCK_METAL",
  "vince neil": "ROCK_METAL",
  "yes": "ROCK_METAL",
  "linkin park": "ROCK_METAL",
  "korn": "ROCK_METAL",
  "limp bizkit": "ROCK_METAL",
  "mudvayne": "ROCK_METAL",
  "papa roach": "ROCK_METAL",
  "seether": "ROCK_METAL",
  "shinedown": "ROCK_METAL",
  "skillet": "ROCK_METAL",
  "slipknot": "ROCK_METAL",
  "stone sour": "ROCK_METAL",
  "system of a down": "ROCK_METAL",
  "three days grace": "ROCK_METAL",
  "trapt": "ROCK_METAL",
  "avenged sevenfold": "ROCK_METAL",
  "breaking benjamin": "ROCK_METAL",
  "foo fighters": "ROCK_METAL",
  "metallica": "ROCK_METAL",
  "nirvana": "ROCK_METAL",
  "red hot chili peppers": "ROCK_METAL",
  "the smashing pumpkins": "ROCK_METAL",
  "my chemical romance": "ROCK_METAL",
  "paramore": "ROCK_METAL",
  "blink-182": "ROCK_METAL",
  "muse": "ROCK_METAL",
  "radiohead": "ROCK_METAL",
  "arctic monkeys": "ROCK_METAL",
  "franz ferdinand": "ROCK_METAL",
  "the killers": "ROCK_METAL",
  "queens of the stone age": "ROCK_METAL",
  "royal blood": "ROCK_METAL",
  "rival sons": "ROCK_METAL",
  "incubus": "ROCK_METAL",
  "des rocs": "ROCK_METAL",

  // Electronic / Dance / Synth
  "daft punk": "ELECTRONIC",
  "breakbot": "ELECTRONIC",
  "modjo": "ELECTRONIC",
  "fred again..": "ELECTRONIC",
  "fred again": "ELECTRONIC",
  "kaytranada": "ELECTRONIC",
  "odesza": "ELECTRONIC",
  "sam gellaitry": "ELECTRONIC",
  "lemaitre": "ELECTRONIC",
  "whethan": "ELECTRONIC",
  "wubbaduck": "ELECTRONIC",
  "vengaboys": "ELECTRONIC",
  "crystal castles": "ELECTRONIC",
  "stromae": "ELECTRONIC",

  // Hip-Hop / R&B / Pop / Indie / Latin
  "eminem": "HIPHOP_RNB",
  "kendrick lamar": "HIPHOP_RNB",
  "kanye west": "HIPHOP_RNB",
  "dr. dre": "HIPHOP_RNB",
  "j. cole": "HIPHOP_RNB",
  "the notorious b.i.g.": "HIPHOP_RNB",
  "jay-z": "HIPHOP_RNB",
  "jaÿ-z": "HIPHOP_RNB",
  "dmx": "HIPHOP_RNB",
  "childish gambino": "HIPHOP_RNB",
  "frank ocean": "HIPHOP_RNB",
  "tyler, the creator": "HIPHOP_RNB",
  "drake": "HIPHOP_RNB",
  "lil nas x": "HIPHOP_RNB",
  "travis scott": "HIPHOP_RNB",
  "outkast": "HIPHOP_RNB",
  "bbno$": "HIPHOP_RNB",
  "yung gravy": "HIPHOP_RNB",
  "baby keem": "HIPHOP_RNB",
  "the weeknd": "HIPHOP_RNB",
  "rihanna": "HIPHOP_RNB",
  "beyonce": "HIPHOP_RNB",
  "beyoncé": "HIPHOP_RNB",
  "bruno mars": "HIPHOP_RNB",
  "justin timberlake": "HIPHOP_RNB",
  "billie eilish": "ALT_DARK_POP",
  "finneas": "ALT_DARK_POP",
  "lorde": "ALT_DARK_POP",
  "olivia rodrigo": "ALT_DARK_POP",
  "lana del rey": "ALT_DARK_POP",
  "tame impala": "ALT_DARK_POP",
  "chappell roan": "ALT_DARK_POP",
  "conan gray": "ALT_DARK_POP",
  "clairo": "ALT_DARK_POP",
  "halsey": "ALT_DARK_POP",
  "melanie martinez": "ALT_DARK_POP",
  "gracie abrams": "ALT_DARK_POP",
  "girl in red": "ALT_DARK_POP",
  "beabadoobee": "ALT_DARK_POP",
  "glass animals": "ALT_DARK_POP",
  "the neighbourhood": "ALT_DARK_POP",
  "troye sivan": "ALT_DARK_POP",
  "cigarettes after sex": "ALT_DARK_POP",
  "fka twigs": "ALT_DARK_POP",
  "dominic fike": "ALT_DARK_POP",
  "dua lipa": "POP",
  "lady gaga": "POP",
  "sabrina carpenter": "POP",
  "taylor swift": "POP",
  "ariana grande": "POP",
  "britney spears": "POP",
  "fergie": "POP",
  "maroon 5": "POP",
  "robbie williams": "POP",
  "katy perry": "POP",
  "hozier": "INDIE_FOLK",
  "harry styles": "POP",
  "gorillaz": "ELECTRONIC",
  "imagine dragons": "ALT_DARK_POP",
  "twenty one pilots": "ALT_DARK_POP",
  "ricky martin": "LATIN",
  "romeo santos": "LATIN",
  "bacilos": "LATIN",
  "pedro capo": "LATIN",
  "pedro capó": "LATIN",
};

// Cache persistente per i cluster dinamici inferiti automaticamente
const DYNAMIC_CLUSTER_CACHE_FILE = path.join(DATA_DIR, 'dynamic_artist_clusters.json');
let dynamicArtistClusters = new Map(Object.entries(ARTIST_STYLE_CLUSTERS));

function loadDynamicArtistClusters() {
  try {
    if (fs.existsSync(DYNAMIC_CLUSTER_CACHE_FILE)) {
      const saved = JSON.parse(fs.readFileSync(DYNAMIC_CLUSTER_CACHE_FILE, 'utf8'));
      for (const [art, cluster] of Object.entries(saved)) {
        if (!dynamicArtistClusters.has(art)) {
          dynamicArtistClusters.set(art, cluster);
        }
      }
      console.log(`[Taktis Engine] Loaded ${Object.keys(saved).length} dynamic artist clusters.`);
    }
  } catch (e) {
    console.warn('[Taktis Engine] Impossibile caricare dynamic_artist_clusters.json:', e.message);
  }
}

function saveDynamicArtistClusters() {
  try {
    const obj = Object.fromEntries(dynamicArtistClusters.entries());
    atomicWriteJsonSync(DYNAMIC_CLUSTER_CACHE_FILE, obj);
  } catch (e) {}
}

const discoveryImpressions = new Map();

// -------------------------------------------------------------
// GENRE MATRIX GATEKEEPER & COMPATIBILITY MATRIX
// -------------------------------------------------------------
const GENRE_CLUSTERS = {
  MEDITERRANEAN_FUNK_CANTAUTORI: [
    "mediterranean", "neapolitan power", "canzone napoletana", "neapolitan",
    "cantautori", "cantautore", "musica d'autore", "funk napoletano", "italo-funk",
    "blues napoletano", "jazz funk", "mediterranean funk"
  ],
  ITALIAN_GLAM_ROCK: [
    "glam rock italiano", "rock italiano moderno", "eurovision rock"
  ],
  ITALIAN_SATIRE: [
    "demenziale", "parodia", "satira", "comedy rock", "cabaret", "ironico", "trash italiano"
  ],
  ITALIAN_RAP_TRAP: [
    "rap italiano", "trap italiano", "hip hop italiano", "drill italiano"
  ],
  ITALIAN_POP: [
    "pop italiano", "musica leggera", "sanremo"
  ],
  COMEDY: [
    "comedy", "parody", "humour", "humor", "satire", "novelty", "meme", "funny",
    "musical comedy", "comedy rock", "parodia", "demenziale", "cabaret", "satirical"
  ],
  HYPERPOP_BRAT: [
    "hyperpop", "brat", "bubblegum bass", "deconstructed club", "electroclash", "ballroom",
    "vogue", "slayyyter", "slutpop", "slut pop", "charli xcx", "cobrah"
  ],
  HIPHOP_RNB: [
    "hip hop", "hip-hop", "rap", "r&b", "rnb", "trap", "urban", "neo soul", "boom bap",
    "drill", "gangsta rap", "conscious hip hop", "southern hip hop", "east coast", "west coast",
    "contemporary r&b", "afrobeats", "grime", "uk drill", "hiphop"
  ],
  ELECTRONIC: [
    "electronic", "electro", "house", "french house", "synthpop", "edm", "indie dance",
    "techno", "trance", "ambient", "club", "dubstep", "dnb", "drum and bass", "future bass",
    "deep house", "tech house", "electronica", "downtempo", "lo-fi", "lofi", "synthwave", "garage",
    "bass house", "electronic dance", "electropop", "synth-pop"
  ],
  ROCK_METAL: [
    "rock", "hard rock", "metal", "heavy metal", "alternative metal", "grunge", "punk", "pop rock",
    "emo", "alternative rock", "classic rock", "nu metal", "metalcore", "death metal", "black metal",
    "thrash metal", "hardcore", "post-grunge", "progressive rock", "glam rock", "industrial rock",
    "post-hardcore"
  ],
  POP: [
    "pop", "dance pop", "dance-pop", "dance", "indie pop", "teen pop",
    "bubblegum pop", "commercial pop", "power pop", "eurovision", "club pop"
  ],
  ALT_DARK_POP: [
    "alternative pop", "alt-pop", "alt pop", "dark pop", "art pop", "bedroom pop",
    "dream pop", "indie electropop", "sad pop", "melancholic pop", "emo pop"
  ],
  KPOP: [
    "k-pop", "kpop", "korean pop", "j-pop", "jpop", "c-pop", "cpop",
    "gaming pop", "league of legends", "riot games", "idol", "girl group", "boy group", "k-hip hop"
  ],
  INDIE_FOLK: [
    "indie", "indie rock", "folk", "acoustic", "singer-songwriter", "folk rock", "americana",
    "country", "bluegrass", "alt-country", "chamber pop", "lo-fi indie"
  ],
  LATIN: [
    "latin", "reggaeton", "bachata", "salsa", "latin pop", "urbano latino", "cumbia", "trap latino",
    "latin hip hop", "merengue", "bossa nova"
  ],
  CLASSICAL_JAZZ: [
    "classical", "jazz", "orchestral", "opera",
    "piano", "contemporary classical", "smooth jazz", "bebop", "swing",
    "neoclassical", "cello", "violin", "chamber music", "bossa nova", "vocal jazz"
  ],
  SOUNDTRACK_GAMING: [
    "soundtrack", "score", "film score", "video game", "game music", "anime ost", "ost", "cinematic", "epic"
  ],
  HOLIDAY: [
    "christmas", "xmas", "holiday", "natalizio", "carols", "noel", "santa", "natale"
  ],
};

const COMPATIBILITY = {
  MEDITERRANEAN_FUNK_CANTAUTORI: {
    MEDITERRANEAN_FUNK_CANTAUTORI: 1.0,
    CLASSICAL_JAZZ: 0.60,
    SOUNDTRACK_GAMING: 0.15,
    INDIE_FOLK: 0.50,
    ITALIAN_POP: 0.30,
    ITALIAN_RAP_TRAP: 0.10,
    ITALIAN_GLAM_ROCK: 0.0,
    ITALIAN_SATIRE: 0.0,
    ROCK_METAL: 0.0,
    COMEDY: 0.0,
    HYPERPOP_BRAT: 0.0,
    ELECTRONIC: 0.10,
    HIPHOP_RNB: 0.10,
    LATIN: 0.25,
    POP: 0.20,
    ALT_DARK_POP: 0.15,
    KPOP: 0.0,
    HOLIDAY: 0.0,
  },
  ITALIAN_GLAM_ROCK: {
    ITALIAN_GLAM_ROCK: 1.0,
    ROCK_METAL: 0.80,
    ITALIAN_POP: 0.40,
    POP: 0.35,
    ALT_DARK_POP: 0.30,
    MEDITERRANEAN_FUNK_CANTAUTORI: 0.0,
    ITALIAN_SATIRE: 0.0,
    COMEDY: 0.0,
    HYPERPOP_BRAT: 0.05,
    INDIE_FOLK: 0.30,
    CLASSICAL_JAZZ: 0.05,
    HIPHOP_RNB: 0.05,
    LATIN: 0.05,
    ELECTRONIC: 0.10,
    KPOP: 0.05,
    HOLIDAY: 0.0,
  },
  ITALIAN_SATIRE: {
    ITALIAN_SATIRE: 1.0,
    COMEDY: 0.35,
    ITALIAN_RAP_TRAP: 0.72,
    ITALIAN_POP: 0.68,
    POP: 0.20,
    ALT_DARK_POP: 0.05,
    MEDITERRANEAN_FUNK_CANTAUTORI: 0.35,
    ITALIAN_GLAM_ROCK: 0.20,
    ROCK_METAL: 0.20,
    INDIE_FOLK: 0.20,
    HYPERPOP_BRAT: 0.0,
    ELECTRONIC: 0.15,
    CLASSICAL_JAZZ: 0.05,
    HIPHOP_RNB: 0.30,
    LATIN: 0.15,
    KPOP: 0.0,
    HOLIDAY: 0.0,
  },
  ITALIAN_RAP_TRAP: {
    ITALIAN_RAP_TRAP: 1.0,
    HIPHOP_RNB: 0.85,
    ITALIAN_POP: 0.40,
    ITALIAN_SATIRE: 0.30,
    POP: 0.30,
    ALT_DARK_POP: 0.20,
    ELECTRONIC: 0.25,
    MEDITERRANEAN_FUNK_CANTAUTORI: 0.10,
    ITALIAN_GLAM_ROCK: 0.15,
    INDIE_FOLK: 0.10,
    ROCK_METAL: 0.10,
    COMEDY: 0.10,
    HYPERPOP_BRAT: 0.15,
    LATIN: 0.30,
    CLASSICAL_JAZZ: 0.05,
    KPOP: 0.05,
    HOLIDAY: 0.0,
  },
  ITALIAN_POP: {
    ITALIAN_POP: 1.0,
    POP: 0.85,
    ALT_DARK_POP: 0.50,
    MEDITERRANEAN_FUNK_CANTAUTORI: 0.40,
    ITALIAN_RAP_TRAP: 0.35,
    ITALIAN_GLAM_ROCK: 0.30,
    INDIE_FOLK: 0.40,
    ITALIAN_SATIRE: 0.15,
    ELECTRONIC: 0.30,
    LATIN: 0.30,
    ROCK_METAL: 0.15,
    CLASSICAL_JAZZ: 0.20,
    HIPHOP_RNB: 0.20,
    COMEDY: 0.05,
    HYPERPOP_BRAT: 0.15,
    KPOP: 0.05,
    HOLIDAY: 0.0,
  },
  COMEDY:         { COMEDY: 1.0, ITALIAN_SATIRE: 0.10, ITALIAN_RAP_TRAP: 0.05, HIPHOP_RNB: 0.40, POP: 0.28, ALT_DARK_POP: 0.08, ITALIAN_POP: 0.05, ROCK_METAL: 0.25, INDIE_FOLK: 0.15, LATIN: 0.15, ELECTRONIC: 0.20, HYPERPOP_BRAT: 0.05, KPOP: 0.0, CLASSICAL_JAZZ: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.0, ITALIAN_GLAM_ROCK: 0.0, HOLIDAY: 0.0 },
  HYPERPOP_BRAT:  { HYPERPOP_BRAT: 1.0, KPOP: 0.65, ELECTRONIC: 0.55, ALT_DARK_POP: 0.45, POP: 0.20, COMEDY: 0.0, HIPHOP_RNB: 0.20, LATIN: 0.05, INDIE_FOLK: 0.0, ROCK_METAL: 0.0, CLASSICAL_JAZZ: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.0, ITALIAN_GLAM_ROCK: 0.0, ITALIAN_SATIRE: 0.0, ITALIAN_RAP_TRAP: 0.10, ITALIAN_POP: 0.05, HOLIDAY: 0.0 },
  HIPHOP_RNB:     { HIPHOP_RNB: 1.0, ITALIAN_RAP_TRAP: 0.85, KPOP: 0.35, ELECTRONIC: 0.30, HYPERPOP_BRAT: 0.25, ALT_DARK_POP: 0.35, POP: 0.35, LATIN: 0.40, COMEDY: 0.25, INDIE_FOLK: 0.10, ROCK_METAL: 0.05, CLASSICAL_JAZZ: 0.10, MEDITERRANEAN_FUNK_CANTAUTORI: 0.10, ITALIAN_GLAM_ROCK: 0.05, ITALIAN_SATIRE: 0.10, ITALIAN_POP: 0.20, HOLIDAY: 0.0 },
  ELECTRONIC:     { ELECTRONIC: 1.0, HYPERPOP_BRAT: 0.70, ALT_DARK_POP: 0.50, KPOP: 0.45, POP: 0.35, HIPHOP_RNB: 0.30, LATIN: 0.25, INDIE_FOLK: 0.15, ROCK_METAL: 0.05, CLASSICAL_JAZZ: 0.10, COMEDY: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.10, ITALIAN_GLAM_ROCK: 0.10, ITALIAN_SATIRE: 0.05, ITALIAN_RAP_TRAP: 0.25, ITALIAN_POP: 0.25, HOLIDAY: 0.0 },
  ROCK_METAL:     { ROCK_METAL: 1.0, ITALIAN_GLAM_ROCK: 0.80, INDIE_FOLK: 0.65, ALT_DARK_POP: 0.30, POP: 0.20, KPOP: 0.15, ELECTRONIC: 0.10, HYPERPOP_BRAT: 0.05, CLASSICAL_JAZZ: 0.15, HIPHOP_RNB: 0.05, LATIN: 0.05, COMEDY: 0.05, MEDITERRANEAN_FUNK_CANTAUTORI: 0.0, ITALIAN_SATIRE: 0.05, ITALIAN_RAP_TRAP: 0.05, ITALIAN_POP: 0.10, HOLIDAY: 0.0 },
  POP:            { POP: 1.0, ALT_DARK_POP: 0.50, ITALIAN_POP: 0.80, KPOP: 0.50, INDIE_FOLK: 0.45, ELECTRONIC: 0.40, HYPERPOP_BRAT: 0.45, LATIN: 0.35, HIPHOP_RNB: 0.35, COMEDY: 0.05, ROCK_METAL: 0.15, CLASSICAL_JAZZ: 0.15, MEDITERRANEAN_FUNK_CANTAUTORI: 0.20, ITALIAN_GLAM_ROCK: 0.30, ITALIAN_SATIRE: 0.05, ITALIAN_RAP_TRAP: 0.25, HOLIDAY: 0.0 },
  ALT_DARK_POP:   { ALT_DARK_POP: 1.0, INDIE_FOLK: 0.78, ELECTRONIC: 0.50, POP: 0.36, HYPERPOP_BRAT: 0.45, HIPHOP_RNB: 0.30, ROCK_METAL: 0.30, CLASSICAL_JAZZ: 0.25, KPOP: 0.20, LATIN: 0.10, COMEDY: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.15, ITALIAN_GLAM_ROCK: 0.20, ITALIAN_SATIRE: 0.0, ITALIAN_RAP_TRAP: 0.15, ITALIAN_POP: 0.35, HOLIDAY: 0.0 },
  KPOP:           { KPOP: 1.0, HYPERPOP_BRAT: 0.72, ELECTRONIC: 0.52, POP: 0.55, ALT_DARK_POP: 0.35, HIPHOP_RNB: 0.45, LATIN: 0.25, ROCK_METAL: 0.10, INDIE_FOLK: 0.15, CLASSICAL_JAZZ: 0.05, COMEDY: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.0, ITALIAN_GLAM_ROCK: 0.05, ITALIAN_SATIRE: 0.0, ITALIAN_RAP_TRAP: 0.05, ITALIAN_POP: 0.05, HOLIDAY: 0.0 },
  INDIE_FOLK:     { INDIE_FOLK: 1.0, ALT_DARK_POP: 0.78, MEDITERRANEAN_FUNK_CANTAUTORI: 0.50, POP: 0.45, ITALIAN_POP: 0.40, CLASSICAL_JAZZ: 0.35, ELECTRONIC: 0.15, HYPERPOP_BRAT: 0.05, KPOP: 0.10, ROCK_METAL: 0.25, HIPHOP_RNB: 0.10, LATIN: 0.10, COMEDY: 0.05, ITALIAN_GLAM_ROCK: 0.30, ITALIAN_SATIRE: 0.05, ITALIAN_RAP_TRAP: 0.10, HOLIDAY: 0.0 },
  LATIN:          { LATIN: 1.0, POP: 0.40, HIPHOP_RNB: 0.40, ELECTRONIC: 0.25, ALT_DARK_POP: 0.15, HYPERPOP_BRAT: 0.20, KPOP: 0.20, INDIE_FOLK: 0.10, ROCK_METAL: 0.05, CLASSICAL_JAZZ: 0.10, SOUNDTRACK_GAMING: 0.05, COMEDY: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.25, ITALIAN_GLAM_ROCK: 0.05, ITALIAN_SATIRE: 0.05, ITALIAN_RAP_TRAP: 0.30, ITALIAN_POP: 0.30, HOLIDAY: 0.0 },
  CLASSICAL_JAZZ: { CLASSICAL_JAZZ: 1.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.55, SOUNDTRACK_GAMING: 0.35, INDIE_FOLK: 0.15, ALT_DARK_POP: 0.15, POP: 0.10, ROCK_METAL: 0.0, ELECTRONIC: 0.05, HYPERPOP_BRAT: 0.0, KPOP: 0.0, HIPHOP_RNB: 0.05, LATIN: 0.05, COMEDY: 0.0, ITALIAN_GLAM_ROCK: 0.0, ITALIAN_SATIRE: 0.0, ITALIAN_RAP_TRAP: 0.0, ITALIAN_POP: 0.15, HOLIDAY: 0.0 },
  SOUNDTRACK_GAMING: { SOUNDTRACK_GAMING: 1.0, CLASSICAL_JAZZ: 0.45, ROCK_METAL: 0.35, ELECTRONIC: 0.35, INDIE_FOLK: 0.25, ALT_DARK_POP: 0.20, POP: 0.15, KPOP: 0.20, HIPHOP_RNB: 0.10, LATIN: 0.05, COMEDY: 0.10, MEDITERRANEAN_FUNK_CANTAUTORI: 0.10, ITALIAN_GLAM_ROCK: 0.10, ITALIAN_SATIRE: 0.0, ITALIAN_RAP_TRAP: 0.05, ITALIAN_POP: 0.10, HYPERPOP_BRAT: 0.10, HOLIDAY: 0.0 },
  HOLIDAY:        { HOLIDAY: 1.0, POP: 0.20, ALT_DARK_POP: 0.10, CLASSICAL_JAZZ: 0.15, SOUNDTRACK_GAMING: 0.10, HIPHOP_RNB: 0.0, ROCK_METAL: 0.0, ELECTRONIC: 0.0, HYPERPOP_BRAT: 0.0, KPOP: 0.0, LATIN: 0.0, INDIE_FOLK: 0.0, COMEDY: 0.0, MEDITERRANEAN_FUNK_CANTAUTORI: 0.0, ITALIAN_GLAM_ROCK: 0.0, ITALIAN_SATIRE: 0.0, ITALIAN_RAP_TRAP: 0.0, ITALIAN_POP: 0.0 },
};

// -------------------------------------------------------------
// TEXT & GENRE HELPERS
// -------------------------------------------------------------
function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

const MULTI_PART_BAND_EXCEPTIONS = [
  'ac/dc',
  'k/da',
  'tyler, the creator',
  'portugal. the man',
  'crosby, stills & nash',
  'earth, wind & fire',
  'earth, wind and fire',
  'simon & garfunkel',
  'florence + the machine',
  'siouxsie and the banshees',
  'echo & the bunnymen',
  'huey lewis & the news',
  'the mamas & the papas',
  'mumford & sons',
  'of monsters and men',
  'pete & bas',
  'joey valence & brae',
  'felix hagan & the family',
  'tank and the bangas',
  'bob marley & the wailers',
];

function extractRawPrimaryArtist(artistStr) {
  if (!artistStr) return '';
  const trimmed = String(artistStr).replace(/，/g, ',').trim();
  const lower = trimmed.toLowerCase();
  for (const band of MULTI_PART_BAND_EXCEPTIONS) {
    if (lower === band || lower.startsWith(`${band} `) || lower.startsWith(`${band},`) || lower.startsWith(`${band};`)) {
      return trimmed.slice(0, band.length);
    }
  }
  let primary = trimmed.split(/(?:\s+feat\.|\s+ft\.|\s+with\s+|;|\s+•\s+|\s+\|\s+|\s+[–—]\s+|\s*\/\s*|\s+&\s+|,\s+)/i)[0] || '';
  primary = primary.replace(/\s+(?:official|vevo|-\s*topic|topic)$/i, '').trim();
  return primary;
}

function getSearchArtistName(artistStr) {
  return extractRawPrimaryArtist(artistStr);
}

function normalizeArtistKey(str) {
  const primary = getPrimaryArtist(str || '');
  return primary.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeText(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
}

function getPrimaryArtist(artistStr) {
  if (!artistStr) return '';
  const raw = extractRawPrimaryArtist(artistStr);
  return normalizeText(raw);
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getGenreClusters(genreOrTags) {
  if (!genreOrTags) return [];
  const list = Array.isArray(genreOrTags) ? genreOrTags : [genreOrTags];
  const matched = [];

  for (const item of list) {
    const norm = (item || '').toLowerCase();
    for (const [clusterKey, keywords] of Object.entries(GENRE_CLUSTERS)) {
      for (const kw of keywords) {
        if (norm === kw || norm.includes(kw)) {
          if (!matched.includes(clusterKey)) {
            matched.push(clusterKey);
          }
          break;
        }
      }
    }
  }
  return matched;
}

function calculateGenreCompatibility(seedClusters, candClusters) {
  if (!seedClusters || seedClusters.length === 0) return 0.50;
  if (!candClusters || candClusters.length === 0) return 0.05;

  const primarySeedCluster = seedClusters[0];
  const primaryCandCluster = candClusters[0];

  if (primarySeedCluster === primaryCandCluster) {
    return 1.0;
  }

  let compat = COMPATIBILITY[primarySeedCluster]?.[primaryCandCluster] !== undefined
    ? COMPATIBILITY[primarySeedCluster][primaryCandCluster]
    : 0.15;

  // Sub-genre network bridge: check secondary sub-clusters of both seed and candidate
  for (let i = 0; i < seedClusters.length; i++) {
    const sC = seedClusters[i];
    const seedWeight = i === 0 ? 1.0 : 0.85;
    for (let j = 0; j < candClusters.length; j++) {
      const cC = candClusters[j];
      const candWeight = j === 0 ? 1.0 : 0.85;
      const pair = sC === cC
        ? 1.0
        : (COMPATIBILITY[sC]?.[cC] !== undefined ? COMPATIBILITY[sC][cC] : 0.15);
      const weighted = pair * seedWeight * candWeight;
      if (weighted > compat) {
        compat = weighted;
      }
    }
  }

  if (candClusters.includes(primarySeedCluster)) {
    if (primarySeedCluster === 'ELECTRONIC') {
      compat = Math.max(compat, 0.80);
    } else if (primarySeedCluster === 'HIPHOP_RNB' && primaryCandCluster === 'POP') {
      compat = Math.max(compat, 0.45);
    } else {
      compat = Math.max(compat, 0.72);
    }
  }

  return Math.min(1.0, compat);
}

// -------------------------------------------------------------
// USER TASTE PROFILE (Spotify Personal Affinity & Scrobble Ingestion)
// -------------------------------------------------------------
function loadUserTasteProfile() {
  try {
    if (fs.existsSync(USER_PROFILE_FILE)) {
      const data = JSON.parse(fs.readFileSync(USER_PROFILE_FILE, 'utf8'));
      if (typeof data === 'object' && data !== null) {
        userTasteProfile = data;
        const artCount = Object.keys(data.artistAffinities || {}).length;
        const trkCount = Object.keys(data.trackAffinities || {}).length;
        console.log(`[Taktis Engine] Loaded user taste profile for ${data.username || 'user'}: ${artCount} artists, ${trkCount} tracks.`);
      }
    }
  } catch (err) {
    console.warn('[Taktis Engine] Could not load user taste profile:', err.message);
  }
}

let lastFmUserSyncBlocked = true;
let lastFmApiBlockedUntil = 0;

function isLastFmBlocked() {
  return !LASTFM_API_KEY || Date.now() < lastFmApiBlockedUntil;
}

const MB_USER_AGENT = 'TaktisEngine/3.0 (https://github.com/taktis-music/taktis)';
const DEEZER_HEADERS = Object.freeze({
  'User-Agent': 'Mozilla/5.0 TaktisEngine/3.0',
  'Accept-Language': process.env.TAKTIS_DEEZER_LANG || 'en-US,en;q=0.9',
});
const DEEZER_JUNK_FALLBACK_RE = /\b(biper|y\s+sus\s+amigos|reggaetones|regueton\s+viejo|rap\s+sin\s+coro|exitos?\s+de|hits?\s+del|karaoke|instrumental|acapella|acappella|backing\s+track|pistas|tribute|lullaby|kids?|children|infantil|nursery|workout|fitness|zumba|gym\s+mix|party\s+hits|top\s+\d+|lo\s+mejor\s+de|compilation|various\s+artists|dj\s+mix|megamix|nonstop|sped\s+up|slowed|8d\s+audio)\b/i;
let mbEnrichmentCache = new Map();
let mbCacheLoaded = false;
let mbRateChain = Promise.resolve();
let lastMbCallAt = 0;

function loadMbEnrichmentCache() {
  if (mbCacheLoaded) return;
  mbCacheLoaded = true;
  try {
    if (fs.existsSync(MB_ENRICHMENT_CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(MB_ENRICHMENT_CACHE_FILE, 'utf8'));
      for (const [k, v] of Object.entries(raw || {})) {
        if (v && typeof v === 'object') mbEnrichmentCache.set(k, v);
      }
    }
  } catch {}
}

function saveMbEnrichmentCache() {
  try {
    const obj = {};
    for (const [k, v] of mbEnrichmentCache.entries()) obj[k] = v;
    scheduleQueuedJsonWrite(MB_ENRICHMENT_CACHE_FILE, obj);
  } catch {}
}

function enqueueServerMusicBrainz(fn) {
  const run = async () => {
    const waitMs = Math.max(0, 1050 - (Date.now() - lastMbCallAt));
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    lastMbCallAt = Date.now();
    return fn();
  };
  const next = mbRateChain.then(run, run);
  mbRateChain = next.catch(() => {});
  return next;
}

async function fetchMusicBrainzArtistTags(artist) {
  const cleanArt = getSearchArtistName(artist) || getPrimaryArtist(artist);
  if (!cleanArt) return [];
  try {
    return await enqueueServerMusicBrainz(async () => {
      const url = `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${cleanArt}"`)}&limit=1&fmt=json`;
      const res = await fetch(url, {
        headers: { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(2500),
      }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const first = Array.isArray(res?.artists) ? res.artists[0] : null;
      const tags = Array.isArray(first?.tags) ? first.tags : [];
      return tags
        .filter((t) => t?.name && (Number(t.count) || 0) >= 1)
        .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
        .slice(0, 8)
        .map((t) => String(t.name).toLowerCase().trim())
        .filter(Boolean);
    });
  } catch {
    return [];
  }
}

async function fetchMusicBrainzRecordingWithCover(artist, title) {
  loadMbEnrichmentCache();
  const normKey = metadataNormalizer.buildCanonicalTrackKey(artist, title).canonicalKey
    || `${normalizeText(artist)}::${normalizeText(title)}`;
  if (!normKey) return null;
  if (mbEnrichmentCache.has(normKey)) {
    return mbEnrichmentCache.get(normKey);
  }

  const cleanArt = getSearchArtistName(artist) || getPrimaryArtist(artist) || artist;
  const cleanTit = metadataNormalizer.stripTitleVariantSuffixes(title || '', cleanArt) || title;
  if (!cleanArt || !cleanTit) return null;

  try {
    const recData = await enqueueServerMusicBrainz(async () => {
      const q = `recording:"${cleanTit}" AND artist:"${cleanArt}"`;
      const url = `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(q)}&limit=3&fmt=json`;
      const res = await fetch(url, {
        headers: { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(3000),
      }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const list = Array.isArray(res?.recordings) ? res.recordings : [];
      return list[0] || null;
    });
    if (!recData || !recData.id) return null;

    const firstRelease = Array.isArray(recData.releases) ? recData.releases[0] : null;
    const rgId = firstRelease?.['release-group']?.id || '';
    const relId = firstRelease?.id || '';
    let coverUrl = '';
    if (rgId || relId) {
      const caaUrl = rgId
        ? `https://coverartarchive.org/release-group/${encodeURIComponent(rgId)}/front-500`
        : `https://coverartarchive.org/release/${encodeURIComponent(relId)}/front-500`;
      try {
        const caaRes = await fetch(caaUrl, {
          method: 'HEAD',
          headers: { 'User-Agent': MB_USER_AGENT },
          redirect: 'follow',
          signal: AbortSignal.timeout(2000),
        });
        if (caaRes.ok) coverUrl = caaUrl;
      } catch {}
    }

    const artistCreditName = Array.isArray(recData['artist-credit'])
      ? recData['artist-credit'].map((c) => c?.name || c?.artist?.name || '').filter(Boolean).join(', ')
      : '';
    const relDate = firstRelease?.date || recData['first-release-date'] || '';
    const year = /^\d{4}/.test(relDate) ? parseInt(relDate.slice(0, 4), 10) : undefined;
    const tags = Array.isArray(recData.tags)
      ? recData.tags.map((t) => String(t?.name || '').toLowerCase().trim()).filter(Boolean)
      : [];

    const enriched = {
      mbid: String(recData.id),
      title: String(recData.title || cleanTit),
      artist: String(artistCreditName || cleanArt),
      album: String(firstRelease?.title || 'Discovery Mix'),
      duration: Math.round((Number(recData.length) || 210000) / 1000),
      coverUrl,
      year,
      tags,
    };
    mbEnrichmentCache.set(normKey, enriched);
    saveMbEnrichmentCache();
    return enriched;
  } catch {
    return null;
  }
}

function handleLastFmApiError(res) {
  if (!res || !res.error) return false;
  const errCode = Number(res.error);
  if (errCode === 33) {
    lastFmUserSyncBlocked = true;
    return true;
  }
  if (errCode === 10 || errCode === 26) {
    if (!isLastFmBlocked()) {
      console.warn(`[Taktis Engine] Last.fm API error ${errCode} (${res.message || 'blocked'}); bypassing live Last.fm calls for 6h.`);
    }
    lastFmApiBlockedUntil = Date.now() + 6 * 60 * 60 * 1000;
    return true;
  }
  return false;
}

async function fetchDeezerArtistGenres(artist) {
  const cleanArt = getSearchArtistName(artist) || getPrimaryArtist(artist);
  if (!cleanArt) return [];
  try {
    const sRes = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(`artist:"${cleanArt}"`)}&limit=3`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(1800),
    }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const firstAlbumId = sRes?.data?.[0]?.album?.id;
    if (!firstAlbumId) return [];
    const albRes = await fetch(`https://api.deezer.com/album/${firstAlbumId}`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(1800),
    }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const genres = Array.isArray(albRes?.genres?.data)
      ? albRes.genres.data.map((g) => String(g?.name || '').toLowerCase().trim()).filter(Boolean)
      : [];
    return genres;
  } catch {
    return [];
  }
}

async function syncUserTasteProfile(username = LASTFM_USER) {
  if (lastFmUserSyncBlocked || isLastFmBlocked()) return userTasteProfile;
  try {
    console.log(`[Taktis Engine] Syncing complete Last.fm taste profile for ${username}...`);
    // 0. User Info (Total stats)
    let totalScrobbles = 13947;
    try {
      const infoRes = await fetch(
        `https://ws.audioscrobbler.com/2.0/?method=user.getinfo&user=${encodeURIComponent(username)}&api_key=${LASTFM_API_KEY}&format=json`,
        { signal: AbortSignal.timeout(6000) }
      ).then((r) => r.json());
      if (infoRes?.user?.playcount) {
        totalScrobbles = parseInt(infoRes.user.playcount, 10);
      }
    } catch {}

    // 1. All Top Artists (up to 1000)
    const topArtRes = await fetch(
      `https://ws.audioscrobbler.com/2.0/?method=user.gettopartists&user=${encodeURIComponent(username)}&api_key=${LASTFM_API_KEY}&format=json&limit=1000`,
      { signal: AbortSignal.timeout(8000) }
    ).then((r) => r.json());

    if (topArtRes?.error) {
      handleLastFmApiError(topArtRes);
      console.warn(`[Taktis Engine] Last.fm user.gettopartists error ${topArtRes.error}: ${topArtRes.message || 'unknown'}; preserving existing taste profile.`);
      return userTasteProfile;
    }

    const artists = Array.isArray(topArtRes?.topartists?.artist) ? topArtRes.topartists.artist : [];
    const existingArtists = Object.keys(userTasteProfile?.artistAffinities || {}).length;
    if (artists.length === 0 && existingArtists > 0) {
      console.warn(`[Taktis Engine] Last.fm returned 0 artists; aborting overwrite to preserve ${existingArtists} existing artists.`);
      return userTasteProfile;
    }

    const maxArtistPlays = parseInt(artists[0]?.playcount || '1', 10) || 1;
    const artistAffinities = {};

    for (const a of artists) {
      const primary = getPrimaryArtist(a.name);
      const fullNorm = normalizeText(a.name);
      const count = parseInt(a.playcount || '0', 10);
      const affinity = Math.min(1.0, 0.15 + (Math.log(1 + count) / Math.log(1 + maxArtistPlays)) * 0.85);
      artistAffinities[primary] = { count, affinity, name: a.name };
      if (fullNorm && fullNorm !== primary) {
        artistAffinities[fullNorm] = { count, affinity, name: a.name };
      }
    }

    // 2. All Top Tracks (pages 1 to 3, up to 3000 tracks)
    const allTracks = [];
    for (let page = 1; page <= 3; page++) {
      try {
        const topTrRes = await fetch(
          `https://ws.audioscrobbler.com/2.0/?method=user.gettoptracks&user=${encodeURIComponent(username)}&api_key=${LASTFM_API_KEY}&format=json&limit=1000&page=${page}`,
          { signal: AbortSignal.timeout(8000) }
        ).then((r) => r.json());
        const pageTracks = topTrRes?.toptracks?.track || [];
        if (pageTracks.length === 0) break;
        allTracks.push(...pageTracks);
      } catch {}
    }

    const maxTrackPlays = parseInt(allTracks[0]?.playcount || '1', 10) || 1;
    const trackAffinities = {};

    for (const t of allTracks) {
      const art = getPrimaryArtist(t.artist?.name || '');
      const artFull = normalizeText(t.artist?.name || '');
      const tit = normalizeText(t.name || '');
      const sig = `${art}:${tit}`;
      const count = parseInt(t.playcount || '0', 10);
      const affinity = Math.min(1.0, 0.20 + (Math.log(1 + count) / Math.log(1 + maxTrackPlays)) * 0.80);
      trackAffinities[sig] = { count, affinity, title: t.name, artist: t.artist?.name };
      if (artFull && artFull !== art) {
        trackAffinities[`${artFull}:${tit}`] = { count, affinity, title: t.name, artist: t.artist?.name };
      }
    }

    // 3. Recent Tracks (latest 100 scrobbles for current vibe)
    const recRes = await fetch(
      `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(username)}&api_key=${LASTFM_API_KEY}&format=json&limit=100`,
      { signal: AbortSignal.timeout(6000) }
    ).then((r) => r.json());

    const recentList = recRes?.recenttracks?.track || [];
    const recentArtists = [];
    for (const r of recentList) {
      const art = getPrimaryArtist(r.artist?.['#text'] || r.artist?.name || '');
      if (art && !recentArtists.includes(art)) {
        recentArtists.push(art);
      }
    }

    userTasteProfile = {
      username,
      fetchedAt: new Date().toISOString(),
      totalScrobbles,
      totalArtistsCount: artists.length,
      totalTracksCount: allTracks.length,
      artistAffinities,
      trackAffinities,
      recentArtists: recentArtists.slice(0, 30),
    };

    await scheduleQueuedJsonWrite(USER_PROFILE_FILE, userTasteProfile);
    const adminUser = sanitizeUsername(SUBSONIC_USER);
    if (adminUser && fs.existsSync(USER_PROFILES_DIR)) {
      await scheduleQueuedJsonWrite(resolveSafeUserProfilePath(adminUser), userTasteProfile);
    }
    console.log(`[Taktis Engine] Taste profile updated: ${Object.keys(artistAffinities).length} artists, ${Object.keys(trackAffinities).length} tracks (${totalScrobbles} scrobbles).`);
    return true;
  } catch (err) {
    console.warn('[Taktis Engine] Failed to sync taste profile from Last.fm:', err.message);
    return false;
  }
}

const emptyTagMissUntil = new Map();

async function fetchArtistTopTags(artist) {
  const primary = getPrimaryArtist(artist);
  if (!primary) return [];

  if (artistTagCache.has(primary)) {
    const cached = artistTagCache.get(primary);
    if (Array.isArray(cached) && cached.length > 0) {
      return cached;
    }
    artistTagCache.delete(primary);
  }

  const missUntil = emptyTagMissUntil.get(primary) || 0;
  if (missUntil > Date.now()) {
    return [];
  }

  if (isLastFmBlocked()) {
    const mbTags = await fetchMusicBrainzArtistTags(artist);
    if (mbTags.length > 0) {
      artistTagCache.set(primary, mbTags);
      scheduleSaveArtistTagCache();
      return mbTags;
    }
    const dzGenres = await fetchDeezerArtistGenres(artist);
    if (dzGenres.length > 0) {
      artistTagCache.set(primary, dzGenres);
      scheduleSaveArtistTagCache();
      return dzGenres;
    }
    emptyTagMissUntil.set(primary, Date.now() + 15 * 60 * 1000);
    return [];
  }

  try {
    const searchArt = getSearchArtistName(artist) || primary;
    const qArt = encodeURIComponent(searchArt);
    const httpRes = await fetch(
      `https://ws.audioscrobbler.com/2.0/?method=artist.gettoptags&artist=${qArt}&api_key=${LASTFM_API_KEY}&format=json`,
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) }
    );
    if (!httpRes.ok) {
      return [];
    }
    const res = await httpRes.json();
    if (res?.error) {
      if (handleLastFmApiError(res)) {
        const dzGenres = await fetchDeezerArtistGenres(artist);
        if (dzGenres.length > 0) {
          artistTagCache.set(primary, dzGenres);
          scheduleSaveArtistTagCache();
          return dzGenres;
        }
      }
      // Never poison cache on rate limit (29) or transient API error
      if (Number(res.error) === 6) {
        emptyTagMissUntil.set(primary, Date.now() + 30 * 60 * 1000);
      }
      return [];
    }

    const tags = Array.isArray(res?.toptags?.tag) ? res.toptags.tag : [];
    const tagNames = tags
      .filter((t) => (parseInt(t.count, 10) || 0) >= 5 || tags.indexOf(t) < 5)
      .map((t) => (t.name || '').toLowerCase().trim())
      .filter(Boolean);

    if (tagNames.length > 0) {
      artistTagCache.set(primary, tagNames);
      scheduleSaveArtistTagCache();
    } else {
      emptyTagMissUntil.set(primary, Date.now() + 30 * 60 * 1000);
    }
    return tagNames;
  } catch (err) {
    return [];
  }
}

const TRACK_TAG_CACHE_FILE = path.join(USER_PROFILES_DIR, '_track_tags_cache.json');
const trackTagCache = new Map();

function loadTrackTagCache() {
  try {
    if (fs.existsSync(TRACK_TAG_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(TRACK_TAG_CACHE_FILE, 'utf8'));
      if (data && typeof data === 'object') {
        for (const [k, v] of Object.entries(data)) {
          if (Array.isArray(v)) trackTagCache.set(k, v);
        }
        console.log(`[Taktis Engine] Loaded ${trackTagCache.size} per-track tag records from disk cache.`);
      }
    }
  } catch (err) {
    console.warn('[Taktis Engine] Could not load track tag cache:', err.message);
  }
}

let saveTrackCacheTimer = null;
function scheduleSaveTrackTagCache() {
  if (saveTrackCacheTimer) return;
  saveTrackCacheTimer = setTimeout(() => {
    saveTrackCacheTimer = null;
    try {
      const obj = {};
      for (const [k, v] of trackTagCache.entries()) {
        obj[k] = v;
      }
      scheduleQueuedJsonWrite(TRACK_TAG_CACHE_FILE, obj);
    } catch (e) {
      console.warn('[Taktis Engine] Failed to save track tag cache:', e.message);
    }
  }, 4000);
}

function extractFeaturedArtists(artistStr = '', titleStr = '') {
  return metadataNormalizer.parseArtistCredits(artistStr, titleStr).featuredArtistsNormalized;
}

async function fetchTrackTopTags(artist, title) {
  const art = getSearchArtistName(artist) || getPrimaryArtist(artist);
  const tit = String(title || '').replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
  if (!art || !tit) return [];
  const key = `${normalizeText(art)}:${normalizeText(tit)}`;
  if (trackTagCache.has(key)) return trackTagCache.get(key);

  const combined = [];
  if (!isLastFmBlocked()) {
    try {
      const url = `https://ws.audioscrobbler.com/2.0/?method=track.gettoptags&artist=${encodeURIComponent(art)}&track=${encodeURIComponent(tit)}&api_key=${LASTFM_API_KEY}&format=json`;
      const httpRes = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2200) });
      if (httpRes.ok) {
        const res = await httpRes.json();
        if (!handleLastFmApiError(res)) {
          const tags = Array.isArray(res?.toptags?.tag) ? res.toptags.tag : [];
          for (let i = 0; i < tags.length; i++) {
            const t = tags[i];
            if ((parseInt(t.count, 10) || 0) >= 5 || i < 5) {
              const name = (t.name || '').toLowerCase().trim();
              if (name && !combined.includes(name)) combined.push(name);
            }
          }
        }
      }
    } catch {}
  }

  // Enrich with featured artists' genre tags (e.g. "ft. Cobrah" on a Demi Lovato track)
  const feats = extractFeaturedArtists(artist, title);
  for (const featArt of feats) {
    let fTags = artistTagCache.get(featArt);
    if (!fTags) {
      fTags = await fetchArtistTopTags(featArt);
    }
    if (Array.isArray(fTags)) {
      for (const ft of fTags) {
        if (ft && !combined.includes(ft)) combined.push(ft);
      }
    }
  }

  if (trackTagCache.size > 10000) {
    const firstKey = trackTagCache.keys().next().value;
    if (firstKey) trackTagCache.delete(firstKey);
  }
  trackTagCache.set(key, combined);
  scheduleSaveTrackTagCache();
  return combined;
}

async function getArtistGenreClusters(artist, fallbackGenre = '') {
  const normArt = getPrimaryArtist(artist);
  if (!normArt) return [];

  // 1. Lookup immediato (Curated + Dynamic Cache)
  if (dynamicArtistClusters.has(normArt)) {
    const cached = dynamicArtistClusters.get(normArt);
    return Array.isArray(cached) ? cached : [cached];
  }

  // 2. Lookup da cache tag Last.fm
  if (artistTagCache.has(normArt)) {
    const cachedClusters = getGenreClusters(artistTagCache.get(normArt));
    if (cachedClusters.length > 0) return cachedClusters;
  }

  // 3. Analisi dei Tag Last.fm dell'artista
  const tags = await fetchArtistTopTags(normArt);
  const tagClusters = getGenreClusters(tags);

  // 4. Label Propagation sui "Related Artists" (Last.fm se attivo, altrimenti salta subito)
  const clusterVotes = new Map();
  for (const tc of tagClusters) {
    clusterVotes.set(tc, (clusterVotes.get(tc) || 0) + 1.5);
  }

  if (!isLastFmBlocked()) {
    try {
      const qArt = encodeURIComponent(normArt);
      const res = await fetch(
        `https://ws.audioscrobbler.com/2.0/?method=artist.getsimilar&artist=${qArt}&api_key=${LASTFM_API_KEY}&format=json&limit=12`,
        { signal: AbortSignal.timeout(2000) }
      ).then((r) => r.json());

      if (!handleLastFmApiError(res)) {
        const simArtists = Array.isArray(res?.similarartists?.artist) ? res.similarartists.artist : [];
        for (const sim of simArtists) {
          const simNorm = getPrimaryArtist(sim.name);
          const matchWeight = parseFloat(sim.match) || 0.5;
          if (dynamicArtistClusters.has(simNorm)) {
            const neighborCluster = dynamicArtistClusters.get(simNorm);
            const primaryNeighbor = Array.isArray(neighborCluster) ? neighborCluster[0] : neighborCluster;
            clusterVotes.set(primaryNeighbor, (clusterVotes.get(primaryNeighbor) || 0) + matchWeight * 2.0);
          }
        }
      }
    } catch {}
  }

  if (clusterVotes.size > 0) {
    const sorted = [...clusterVotes.entries()].sort((a, b) => b[1] - a[1]);
    const winnerClusters = sorted.slice(0, 2).map(([k]) => k);
    if (sorted[0][1] >= 1.5) {
      dynamicArtistClusters.set(normArt, winnerClusters[0]);
      saveDynamicArtistClusters();
    }
    return winnerClusters;
  }

  // 5. Fallback sul tag ID3 del file
  const isGeneric = ['music', 'people & blogs', 'entertainment', 'gaming', 'unknown', 'various', 'pop', ''].includes(
    normalizeText(fallbackGenre)
  );

  if (!isGeneric) {
    const localClusters = getGenreClusters(fallbackGenre);
    if (localClusters.length > 0) return localClusters;
  }

  return [];
}

const CYRILLIC_SCRIPT_REGEX = /[\u0400-\u04FF]/;
const HOLIDAY_SPAM_REGEX = /\b(christmas|xmas|jingle bells?|jingle bell rock|santa claus|merry christmas|silent night|holiday season|carol of the bells|noel|natalizio|a natale puoi|feliz navidad|white christmas|last christmas|all i want for christmas|winter wonderland|let it snow|sleigh ride|deck the halls|frosty the snowman|rudolph the red|happy xmas|bianco natale|tu scendi dalle stelle|astro del ciel)\b/i;
const TRIBUTE_SPAM_REGEX = /\b(tribute\s+to|in\s+the\s+style\s+of|karaoke\s+version|made\s+famous\s+by|originally\s+performed\s+by|lullaby\s+rendition|tribute|deep\s+baby\s+sleep|baby\s+sleep|sleep\s+music|white\s+noise)\b/i;

function isSeasonalOrJunkTrack(t, options = {}) {
  if (!t || !t.id || !t.title || !t.artist) return true;
  const { allowHoliday = false, allowTribute = false, allowCyrillic = false } = options;

  const rawTitle = String(t.title || '');
  const rawArtist = String(t.artist || '');
  const rawAlbum = String(t.album || '');

  const art = normalizeText(rawArtist);
  if (!art || art === 'unknown' || art === 'artista sconosciuto' || art === 'unknown artist') {
    return true;
  }

  if (t.bitRate && Number(t.bitRate) > 0 && Number(t.bitRate) < 96) {
    return true;
  }

  const normTitle = normalizeText(rawTitle);
  const normAlbum = normalizeText(rawAlbum);
  const normGenre = (t.genre || '').toLowerCase();
  if (
    art.includes('dickens') ||
    art.includes('audiobook') ||
    normGenre.includes('audiobook') ||
    normGenre.includes('spoken') ||
    normTitle.match(/\b(capitulo|capitolo|chapter)\s*\d+/i) ||
    normTitle.match(/\b(skit|intro|outro|commentary|interview|monologue|poem|poetry|rant|dialogue|conversation|announcement|voice\s*memo)\b/i) ||
    normAlbum.match(/\b(audiobook|audiolibro)\b/i)
  ) {
    return true;
  }

  const dur = t.duration || 0;
  if (dur > 0 && (dur < 50 || dur > 900)) {
    return true;
  }

  // Year-round Holiday / Christmas filter (never leak Xmas into non-holiday radio, even in December)
  if (!allowHoliday) {
    if (HOLIDAY_SPAM_REGEX.test(normTitle) || HOLIDAY_SPAM_REGEX.test(normAlbum) || HOLIDAY_SPAM_REGEX.test(normGenre)) {
      return true;
    }
    if (/\b(christmas|xmas|santa)\b/i.test(art)) {
      return true;
    }
  }

  // Tribute / karaoke cover spam filter
  if (!allowTribute) {
    if (TRIBUTE_SPAM_REGEX.test(rawTitle) || TRIBUTE_SPAM_REGEX.test(rawAlbum) || /\btribute\b/i.test(rawArtist)) {
      return true;
    }
  }

  // Isolate Cyrillic / Russian hardbass novelty spam from unrelated Western/Italian queues
  if (!allowCyrillic) {
    if (CYRILLIC_SCRIPT_REGEX.test(rawTitle) || CYRILLIC_SCRIPT_REGEX.test(rawArtist)) {
      return true;
    }
  }

  return false;
}

// -------------------------------------------------------------
// SUBSONIC CLIENT & IN-MEMORY CACHE
// -------------------------------------------------------------
function generateSubsonicAuth() {
  const salt = Math.random().toString(36).substring(2, 10);
  const token = md5(SUBSONIC_PASS + salt);
  return {
    u: SUBSONIC_USER,
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'TaktisEngine',
    f: 'json',
  };
}

async function querySubsonic(endpoint, params = {}, baseUrl = NAVIDROME_URL) {
  const auth = generateSubsonicAuth();
  const q = new URLSearchParams({ ...auth, ...params });
  const url = `${baseUrl}/rest/${endpoint}?${q.toString()}`;

  // Dedicated client identity: Navidrome enables real file paths per player.
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'TaktisEngine/3.0' } });
  if (!res.ok) throw new Error(`Subsonic ${endpoint} HTTP ${res.status}`);
  const data = await res.json();
  const subRes = data['subsonic-response'];
  if (!subRes || subRes.status !== 'ok') {
    throw new Error(`Subsonic ${endpoint} failed: ${JSON.stringify(subRes?.error || 'unknown')}`);
  }
  return subRes;
}

let activeSyncPromise = null;

async function syncNasTracks(force = false) {
  if (isSyncing && activeSyncPromise) return activeSyncPromise;
  if (!force && lastSyncTime > 0 && Date.now() - lastSyncTime < 5 * 60 * 1000 && nasTracks.length > 0) {
    return nasTracks.length;
  }
  isSyncing = true;
  activeSyncPromise = (async () => {
    try {
      console.log('[Taktis Engine] Syncing library from Navidrome...');
      const allAlbums = [];
      let offset = 0;
      const pageSize = 500;

      // Page through all albums to guarantee 100% indexing
      while (true) {
        const albRes = await querySubsonic('getAlbumList2.view', { type: 'alphabeticalByName', size: pageSize, offset });
        const list = albRes.albumList2?.album || [];
        if (list.length === 0) break;
        allAlbums.push(...list);
        if (list.length < pageSize) break;
        offset += list.length;
      }

      const prevTrackIds = new Set(nasTracks.map((s) => s.id));
      const allSongs = [];
      const sigSet = new Set();
      const trackMap = new Map();
      const artSet = new Set();

      const CHUNK_SIZE = 25;
      for (let i = 0; i < allAlbums.length; i += CHUNK_SIZE) {
        const chunk = allAlbums.slice(i, i + CHUNK_SIZE);
        const chunkResults = await Promise.all(
          chunk.map((a) =>
            querySubsonic('getAlbum.view', { id: a.id })
              .then((r) => r.album?.song || [])
              .catch(() => [])
          )
        );
        for (const songs of chunkResults) {
          for (const s of songs) {
            if (s && s.id) {
              // Normalize real absolute library paths to paths relative to MUSIC_LIBRARY_PATH.
              const rawPath = String(s.path || '');
              if (rawPath && path.isAbsolute(rawPath)) {
                const libraryRoot = path.resolve(process.env.MUSIC_LIBRARY_PATH || '/music');
                const rel = path.relative(libraryRoot, path.resolve(rawPath));
                if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) s.path = rel;
              }
              allSongs.push(s);
              const artPrimary = getPrimaryArtist(s.artist || '');
              if (artPrimary) artSet.add(artPrimary);
              const sig = `${artPrimary}:${normalizeText(s.title || '')}`;
              sigSet.add(sig);
              if (!trackMap.has(sig)) {
                trackMap.set(sig, s);
              }
            }
          }
        }
      }

      const newlyAddedSongs = prevTrackIds.size > 0 ? allSongs.filter((s) => !prevTrackIds.has(s.id)) : [];
      nasTracks = allSongs;
      nasSignatures = sigSet;
      nasTrackMap = trackMap;
      nasArtists = artSet;
      lastSyncTime = Date.now();
      console.log(`[Taktis Engine] Library synced: ${nasTracks.length} tracks across ${nasArtists.size} artists indexed!`);
      if (trackCataloger && allSongs.length > 0 && typeof trackCataloger.pruneOrphanPassports === 'function') {
        trackCataloger.pruneOrphanPassports(new Set(allSongs.map((s) => String(s.id))));
      }
      buildTagCooccurrenceNetwork();
      if (newlyAddedSongs.length > 0) {
        console.log(`[Taktis Engine] Detected ${newlyAddedSongs.length} new track(s); auto-cataloging tags...`);
      }
      catalogUncachedTracksBackground(newlyAddedSongs.length > 0 ? newlyAddedSongs : allSongs);
      return nasTracks.length;
    } catch (err) {
      console.error('[Taktis Engine] Sync failed:', err.message);
      return nasTracks.length;
    } finally {
      isSyncing = false;
      activeSyncPromise = null;
    }
  })();
  return activeSyncPromise;
}

let isCatalogingTracks = false;
async function catalogUncachedTracksBackground(prioritySongs = []) {
  if (isCatalogingTracks) return;
  isCatalogingTracks = true;
  try {
    const queue = [];
    const seenKeys = new Set();
    const enqueue = (list) => {
      for (const s of list) {
        if (!s || !s.artist || !s.title) continue;
        const art = getSearchArtistName(s.artist) || getPrimaryArtist(s.artist);
        const tit = String(s.title || '').replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
        if (!art || !tit) continue;
        const key = `${normalizeText(art)}:${normalizeText(tit)}`;
        if (seenKeys.has(key) || trackTagCache.has(key)) continue;
        seenKeys.add(key);
        queue.push(s);
      }
    };
    enqueue(prioritySongs);
    enqueue(nasTracks);
    if (queue.length === 0) return;
    console.log(`[Taktis Engine] Background track cataloger: ${queue.length} uncataloged tracks queued...`);
    let done = 0;
    for (const s of queue) {
      await fetchTrackTopTags(s.artist, s.title);
      done++;
      if (done % 25 === 0) {
        scheduleSaveTrackTagCache();
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    scheduleSaveTrackTagCache();
    buildTagCooccurrenceNetwork();
    console.log(`[Taktis Engine] Background track cataloger finished: ${done} tracks cataloged.`);
  } catch (err) {
    console.warn('[Taktis Engine] Track cataloger error:', err.message);
  } finally {
    isCatalogingTracks = false;
  }
}

async function warmupTrackVectors() {
  console.log('[Taktis Engine] Starting multi-coordinate vector warmup for library...');
  let warmedCount = 0;
  for (const art of nasArtists) {
    if (!art) continue;
    if (!artistTagCache.has(art)) {
      try {
        const clusters = await getArtistGenreClusters(art);
        if (clusters.length > 0) warmedCount++;
        await new Promise((r) => setTimeout(r, isLastFmBlocked() ? 150 : 60)); // polite throttle
      } catch (err) {}
    }
  }
  scheduleSaveArtistTagCache();
  console.log(`[Taktis Engine] Vector warmup complete: ${warmedCount} new artists enriched with genre clusters.`);
  return warmedCount;
}

setInterval(syncNasTracks, 15 * 60 * 1000);

// -------------------------------------------------------------
// LAST.FM 2-HOP & RELATED ARTIST TOP TRACKS ENGINE
// -------------------------------------------------------------
const lastFmSimilarCache = new Map();
const LASTFM_CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_LASTFM_CACHE = 250;

async function fetchLastFmSimilar(artist, track, seedClusters = []) {
  const cleanArtist = getPrimaryArtist(artist);
  const searchArtist = getSearchArtistName(artist) || cleanArtist || artist;
  const cleanTrack = (track || '').replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
  const cacheKey = `${cleanArtist}:${normalizeText(cleanTrack)}:${(seedClusters || []).join(',')}`;
  const cachedEntry = lastFmSimilarCache.get(cacheKey);
  if (cachedEntry && Date.now() - cachedEntry.cachedAt < LASTFM_CACHE_TTL_MS) {
    return cachedEntry.data;
  }

  const result = {
    tracks: new Map(), // "primaryArt:normTit" -> { match: number, hop: number }
    artists: new Map(), // "normArt" -> match
    topSimTracks: [],
    discoveryCandidates: [],
  };

  if (isLastFmBlocked()) {
    return result;
  }

  // 1. Hop 1: Track-level collaborative filtering
  try {
    const qTrack = encodeURIComponent(cleanTrack || track);
    const qArt = encodeURIComponent(searchArtist);
    const httpRes = await fetch(
      `https://ws.audioscrobbler.com/2.0/?method=track.getsimilar&artist=${qArt}&track=${qTrack}&api_key=${LASTFM_API_KEY}&format=json&limit=80`,
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) }
    );
    const res = httpRes.ok ? await httpRes.json() : null;
    if (handleLastFmApiError(res)) {
      return result;
    }

    const simTracks = Array.isArray(res?.similartracks?.track) ? res.similartracks.track : [];
    for (const t of simTracks) {
      if (!t || !t.name || !t.artist?.name) continue;
      const artPrimary = getPrimaryArtist(t.artist.name);
      const titNorm = normalizeText(t.name);
      const match = parseFloat(t.match) || 0;
      const sig = `${artPrimary}:${titNorm}`;

      result.tracks.set(sig, { match, hop: 1 });
      if (!result.artists.has(artPrimary) || result.artists.get(artPrimary) < match) {
        result.artists.set(artPrimary, match);
      }
      result.topSimTracks.push({
        artist: t.artist.name,
        track: t.name,
        match,
        sig,
      });

      if (!nasSignatures.has(sig)) {
        result.discoveryCandidates.push({
          title: t.name,
          artist: t.artist.name,
          match,
        });
      }
    }
  } catch (err) {
    console.warn('[Taktis Engine] Last.fm Hop 1 fetch error:', err.message);
  }

  let localHop1Count = 0;
  for (const item of result.topSimTracks) {
    if (nasSignatures.has(item.sig)) {
      localHop1Count++;
    }
  }

  // 2. Hop 2 Expansion (Track bridge expansion with compound multiplier)
  if (!isLastFmBlocked() && localHop1Count < 15 && result.topSimTracks.length > 0) {
    const topSeeds = result.topSimTracks.slice(0, 3);
    const hop2Promises = topSeeds.map(async (seed2) => {
      try {
        const qT = encodeURIComponent(seed2.track);
        const qA = encodeURIComponent(getSearchArtistName(seed2.artist) || getPrimaryArtist(seed2.artist));
        const res2 = await fetch(
          `https://ws.audioscrobbler.com/2.0/?method=track.getsimilar&artist=${qA}&track=${qT}&api_key=${LASTFM_API_KEY}&format=json&limit=35`,
          { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(3000) }
        ).then((r) => r.json());

        const simList2 = Array.isArray(res2?.similartracks?.track) ? res2.similartracks.track : [];
        for (const t2 of simList2) {
          if (!t2 || !t2.name || !t2.artist?.name) continue;
          const artPrimary = getPrimaryArtist(t2.artist.name);
          const titNorm = normalizeText(t2.name);
          const sig = `${artPrimary}:${titNorm}`;
          const rawMatch = parseFloat(t2.match) || 0;

          const match2Hop = seed2.match * rawMatch * 0.7;
          if (match2Hop < 0.15) continue;

          const isLocalArtist = nasArtists.has(artPrimary);
          let h2Clusters = [];
          if (artistTagCache.has(artPrimary)) {
            h2Clusters = getGenreClusters(artistTagCache.get(artPrimary));
          } else if (isLocalArtist) {
            h2Clusters = await getArtistGenreClusters(t2.artist.name);
          }

          if (h2Clusters.length > 0 && seedClusters && seedClusters.length > 0) {
            const compat = calculateGenreCompatibility(seedClusters, h2Clusters);
            if (compat < 0.25) continue;
          }

          if (!result.tracks.has(sig) || result.tracks.get(sig).match < match2Hop) {
            result.tracks.set(sig, { match: match2Hop, hop: 2 });
          }
          if (!result.artists.has(artPrimary) || result.artists.get(artPrimary) < match2Hop) {
            result.artists.set(artPrimary, match2Hop);
          }

          if (!nasSignatures.has(sig)) {
            result.discoveryCandidates.push({
              title: t2.name,
              artist: t2.artist.name,
              match: match2Hop,
            });
          }
        }
      } catch {}
    });

    await Promise.allSettled(hop2Promises);
  }

  // 3. Related Artist Similarity & Top Tracks Expansion
  // Triggers whenever track-level similar is sparse (like for COBRAH - BANG)
  if (!isLastFmBlocked() && (result.topSimTracks.length < 10 || result.discoveryCandidates.length < 5)) {
    try {
      const qArt = encodeURIComponent(searchArtist || cleanArtist || artist);
      const res = await fetch(
        `https://ws.audioscrobbler.com/2.0/?method=artist.getsimilar&artist=${qArt}&api_key=${LASTFM_API_KEY}&format=json&limit=30`,
        { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) }
      ).then((r) => r.json());
      if (handleLastFmApiError(res)) {
        return result;
      }

      const simArtists = Array.isArray(res?.similarartists?.artist) ? res.similarartists.artist : [];
      // Pool: seed artist itself + top 15 similar artists (Ashnikko, Amara ctk100, Slayyyter, Reysha Rami, Azealia Banks...)
      const targetArtists = [{ name: artist, match: '1.0' }, ...simArtists.slice(0, 15)];

      // Fetch top tracks for affiliated artists in parallel
      await Promise.allSettled(
        targetArtists.map(async (a) => {
          if (!a || !a.name) return;
          const artPrimary = getPrimaryArtist(a.name);
          const match = parseFloat(a.match) || 0.6;
          if (!result.artists.has(artPrimary)) {
            result.artists.set(artPrimary, match);
          }

          try {
            const topRes = await fetch(
              `https://ws.audioscrobbler.com/2.0/?method=artist.gettoptracks&artist=${encodeURIComponent(a.name)}&api_key=${LASTFM_API_KEY}&format=json&limit=10`,
              { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) }
            ).then((r) => r.json());

            const topTracks = Array.isArray(topRes?.toptracks?.track) ? topRes.toptracks.track : [];
            for (const tt of topTracks) {
              if (!tt || !tt.name) continue;
              const titNorm = normalizeText(tt.name);
              const sig = `${artPrimary}:${titNorm}`;
              const trackMatch = match * 0.90;

              if (!result.tracks.has(sig)) {
                result.tracks.set(sig, { match: trackMatch, hop: 1 });
              }
              if (!nasSignatures.has(sig) && a.name.toLowerCase() !== artist.toLowerCase()) {
                result.discoveryCandidates.push({
                  title: tt.name,
                  artist: a.name,
                  match: trackMatch,
                });
              }
            }
            } catch {}
          })
        );
      } catch {}
    }

  if (lastFmSimilarCache.size >= MAX_LASTFM_CACHE) {
    const oldestKey = lastFmSimilarCache.keys().next().value;
    if (oldestKey) lastFmSimilarCache.delete(oldestKey);
  }
  lastFmSimilarCache.set(cacheKey, { cachedAt: Date.now(), data: result });
  return result;
}

// -------------------------------------------------------------
// SPOTIFY VECTOR ENGINE (Song2Vec & Acoustic Embeddings - 24 Dimensions)
// -------------------------------------------------------------
const ALL_CLUSTER_KEYS = [
  'MEDITERRANEAN_FUNK_CANTAUTORI',
  'ITALIAN_GLAM_ROCK',
  'ITALIAN_SATIRE',
  'ITALIAN_RAP_TRAP',
  'ITALIAN_POP',
  'COMEDY',
  'HYPERPOP_BRAT',
  'HIPHOP_RNB',
  'ELECTRONIC',
  'ROCK_METAL',
  'POP',
  'ALT_DARK_POP',
  'KPOP',
  'INDIE_FOLK',
  'LATIN',
  'CLASSICAL_JAZZ',
  'SOUNDTRACK_GAMING',
  'HOLIDAY',
];

const CLUSTER_KEYS = ALL_CLUSTER_KEYS;

function normalizeVector(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq) || 1e-9;
  const res = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    res[i] = vec[i] / norm;
  }
  return res;
}

function vectorDotProduct(u, v) {
  let dot = 0;
  const len = Math.min(u.length, v.length);
  for (let i = 0; i < len; i++) {
    dot += u[i] * v[i];
  }
  return dot;
}

function interpolateVectors(u, v, weightU = 0.50) {
  const weightV = 1.0 - weightU;
  const len = Math.min(u.length, v.length);
  const res = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    res[i] = u[i] * weightU + v[i] * weightV;
  }
  return normalizeVector(res);
}

function estimateTrackAcoustics(song, clusters = [], externalTrackMeta = null) {
  const rawBpm = song.bpm || externalTrackMeta?.bpm || null;
  let bpm = rawBpm && rawBpm > 45 && rawBpm < 220 ? Number(rawBpm) : null;

  if (!bpm) {
    if (clusters.includes('HYPERPOP_BRAT')) bpm = 132;
    else if (clusters.includes('KPOP')) bpm = 122;
    else if (clusters.includes('ELECTRONIC')) bpm = 125;
    else if (clusters.includes('MEDITERRANEAN_FUNK_CANTAUTORI')) bpm = 108;
    else if (clusters.includes('ITALIAN_RAP_TRAP') || clusters.includes('HIPHOP_RNB')) bpm = 96;
    else if (clusters.includes('ROCK_METAL') || clusters.includes('ITALIAN_GLAM_ROCK')) bpm = 130;
    else if (clusters.includes('INDIE_FOLK')) bpm = 90;
    else bpm = 116;
  }

  // Octave-aware BPM normalization (70 BPM & 140 BPM are harmonically compatible)
  const foldedBpm = bpm < 85 ? bpm * 2 : bpm > 165 ? bpm / 2 : bpm;
  const bpmNorm = Math.min(1.0, foldedBpm / 170);

  let energy = 0.52;
  if (clusters.includes('ROCK_METAL') || clusters.includes('ITALIAN_GLAM_ROCK')) energy += 0.32;
  if (clusters.includes('HYPERPOP_BRAT') || clusters.includes('ELECTRONIC')) energy += 0.28;
  if (clusters.includes('KPOP')) energy += 0.22;
  if (clusters.includes('MEDITERRANEAN_FUNK_CANTAUTORI')) energy += 0.08;
  if (clusters.includes('INDIE_FOLK') || clusters.includes('CLASSICAL_JAZZ')) energy -= 0.25;
  if (bpm > 122) energy += 0.10;
  else if (bpm < 92) energy -= 0.10;
  energy = Math.max(0.1, Math.min(1.0, energy));

  // Groove & Danceability (picco pocket funk/disco/house 104-128 BPM)
  let danceability = 0.50;
  if (bpm >= 100 && bpm <= 132) {
    danceability = 1.0 - Math.abs(bpm - 116) / 36;
  } else {
    danceability = Math.max(0.2, 1.0 - Math.abs(bpm - 116) / 75);
  }
  if (clusters.includes('MEDITERRANEAN_FUNK_CANTAUTORI') || clusters.includes('HYPERPOP_BRAT')) {
    danceability = Math.min(1.0, danceability + 0.15);
  }

  // Valence (positività / calore emotivo)
  let valence = 0.55;
  if (clusters.includes('MEDITERRANEAN_FUNK_CANTAUTORI') || clusters.includes('LATIN') || clusters.includes('ITALIAN_SATIRE')) {
    valence += 0.22;
  }
  if (/notte|pioggia|solo|addio|sad|alone|cry|dark|hurt|blood/i.test(song.title || '')) {
    valence -= 0.22;
  }
  valence = Math.max(0.1, Math.min(1.0, valence));

  const durNorm = Math.min(1.0, (song.duration || 210) / 420);
  const eraNorm = song.year && song.year > 1955 ? Math.min(1.0, (song.year - 1955) / 72) : 0.75;

  return { bpm, foldedBpm, bpmNorm, energy, danceability, valence, durNorm, eraNorm };
}

const estimateTrackAcousticsV2 = estimateTrackAcoustics;

function computeTrackEmbedding(song, clusters = [], lastFmData = null, seedSong = null, activeProfile = undefined) {
  const cArt = getPrimaryArtist(song.artist || '');
  const cTit = normalizeText(song.title || '');
  const sig = `${cArt}:${cTit}`;
  const extMeta = lastFmData?.tracks?.get(sig) || null;

  const ac = estimateTrackAcoustics(song, clusters, extMeta);
  const clusterCount = ALL_CLUSTER_KEYS.length;
  const vec = new Float32Array(6 + clusterCount + 3);

  // [0..5] Coordinate Acustiche
  vec[0] = ac.bpmNorm * 1.9;
  vec[1] = ac.energy * 2.1;
  vec[2] = ac.danceability * 1.7;
  vec[3] = ac.valence * 1.6;
  vec[4] = ac.durNorm * 0.6;
  vec[5] = ac.eraNorm * 0.9;

  // [6..6+clusterCount-1] Coordinate Semantiche (Tutti i Cluster Semantici)
  for (let i = 0; i < clusterCount; i++) {
    const key = ALL_CLUSTER_KEYS[i];
    const pos = clusters.indexOf(key);
    if (pos >= 0) {
      vec[6 + i] = pos === 0 ? 1.35 : 0.95;
    } else {
      let maxCompat = 0.0;
      for (const c of clusters) {
        const comp = COMPATIBILITY[c]?.[key] ?? 0.05;
        if (comp > maxCompat) maxCompat = comp;
      }
      vec[6 + i] = maxCompat * 0.35;
    }
  }

  const cfIdx = 6 + clusterCount;
  // [cfIdx] Collaborative Filtering Graph (Last.fm + Deezer Radio)
  if (extMeta) {
    vec[cfIdx] = extMeta.hop === 1 ? (0.95 + (extMeta.match || 0.5) * 0.55) : (0.60 + (extMeta.match || 0.3) * 0.35);
  } else if (lastFmData?.artists?.has(cArt)) {
    vec[cfIdx] = 0.55 + (lastFmData.artists.get(cArt) || 0.4) * 0.45;
  }

  // [cfIdx + 1] User Taste Affinity (Scrobble Graph)
  const effProfile = activeProfile !== undefined ? activeProfile : userTasteProfile;
  if (effProfile) {
    const userArtAff = effProfile?.artistAffinities?.[cArt]?.affinity || 0;
    const userTrkAff = effProfile?.trackAffinities?.[sig]?.affinity || 0;
    vec[cfIdx + 1] = (userArtAff * 0.6 + userTrkAff * 0.4) * 0.8;
  }

  // [cfIdx + 2] Seed / Direct Collaboration Affinity
  if (seedSong) {
    const sArt = getPrimaryArtist(seedSong.artist || '');
    const fullCandArt = normalizeText(song.artist || '');
    const fullCandTit = normalizeText(song.title || '');
    if (sArt && cArt === sArt) {
      vec[cfIdx + 2] = 0.90;
    } else if (sArt && (fullCandArt.includes(sArt) || fullCandTit.includes(sArt))) {
      vec[cfIdx + 2] = 1.15; // Highest boost for direct featured appearances
    }
  }

  return normalizeVector(vec);
}

const computeTrackEmbeddingV2 = computeTrackEmbedding;
// -------------------------------------------------------------
// MULTI-FACTOR SCORING FORMULA
// -------------------------------------------------------------
function computeSimilarityScore(seed, candidate, lastFmData = null, seedClusters = [], candClusters = [], cleanUser = '') {
  if (seed.id === candidate.id) return -9999;
  const effUserKey = sanitizeUsername(cleanUser);

  const sArtist = getPrimaryArtist(seed.artist || '');
  const cArtist = getPrimaryArtist(candidate.artist || '');
  const cTitle = normalizeText(candidate.title || '');
  const candSig = `${cArtist}:${cTitle}`;

  // 1. Genre Cluster Gatekeeper
  const genreCompat = calculateGenreCompatibility(seedClusters, candClusters);
  if (genreCompat < 0.20) {
    return -9999;
  }

  // 2. Collaborative Filtering Score (Weight: 50% -> 0 to 50 points)
  let cfScore = 0;
  if (lastFmData) {
    if (lastFmData.tracks.has(candSig)) {
      const { match, hop } = lastFmData.tracks.get(candSig);
      cfScore = hop === 1 ? (32 + match * 22) : (22 + match * 18);
    } else if (lastFmData.artists.has(cArtist)) {
      const match = lastFmData.artists.get(cArtist);
      cfScore = 15 + match * 20; // Affiliated artist boost
    }
  }

  // 3. Genre Affinity Score (Weight: 30% -> 0 to 30 points)
  let genreScore = genreCompat * 25;
  if (seed.genre && candidate.genre && normalizeText(seed.genre) === normalizeText(candidate.genre)) {
    genreScore += 5;
  }

  // 4. Era / Temporal Affinity (Weight: 20% -> 0 to 20 points)
  let eraScore = 10;
  if (seed.year && candidate.year && seed.year > 1920 && candidate.year > 1920) {
    const deltaYear = Math.abs(seed.year - candidate.year);
    eraScore = 20 * Math.exp(-deltaYear / 7.5);
  }

  // 5. Secondary factors: Duration proximity & moderate artist affinity
  let durationBonus = 0;
  if (seed.duration && candidate.duration) {
    const durDiff = Math.abs(seed.duration - candidate.duration);
    if (durDiff < 45) durationBonus = 5;
    else if (durDiff < 90) durationBonus = 2.5;
  }

  let artistBonus = 0;
  if (sArtist && cArtist && sArtist === cArtist) {
    artistBonus = 6;
  }

  let totalScore = cfScore + genreScore + eraScore + durationBonus + artistBonus;

  // 6. Negative Feedback Penalty
  const dislikePairKey = `${sArtist}:${cArtist}`;
  const pairPenalty = getNegativePenalty(dislikePairKey, effUserKey);
  const artistPenalty = getNegativePenalty(cArtist, effUserKey);
  if (pairPenalty > 0) {
    totalScore -= Math.min(65, pairPenalty * 30);
  } else if (artistPenalty > 0) {
    totalScore -= Math.min(45, artistPenalty * 18);
  }

  const hasExactTrackMatch = lastFmData && lastFmData.tracks.has(candSig);
  const isAffiliatedArtist = lastFmData && lastFmData.artists.has(cArtist);
  
  // Non-affiliated candidate gatekeeper:
  // If not connected via Last.fm collaborative filtering, MUST have high genre compatibility and high score!
  if (!hasExactTrackMatch && !isAffiliatedArtist) {
    if (candClusters.length === 0 || genreCompat < 0.60 || totalScore < 48) {
      return -9999;
    }
  }

  if (totalScore < 32 && !hasExactTrackMatch && !isAffiliatedArtist) {
    return -9999;
  }

  return totalScore;
}

// -------------------------------------------------------------
// COMEDY / PARODY / NOVELTY GATEKEEPER
// -------------------------------------------------------------
const COMEDY_ARTISTS = new Set([
  'tom cardy',
  'bo burnham',
  'the lonely island',
  'weird al yankovic',
  'ninja sex party',
  'jazz emu',
  'starbomb',
  'tom lehrer',
  'flight of the conchords',
  'jon lajoie',
  'smosh',
  'il pagante',
  'nanowar of steel',
  'bart baker',
  'fuckyourclique',
  'lemon demon',
  'stephen lynch',
  'montaigne',
  'da vincis notebook',
  'the northern boys',
  'pete & bas',
  'brian david gilbert',
  'lil dicky',
  'steve kardynal',
  'checco zalone',
  'tonypitony',
  'tony pitony',
  'elio e le storie tese',
  'ruggero de i timidi',
  'squallor',
  'gem boy',
  'bello figo',
  'fuckyourclique',
  'leonardo de andreis',
  'nanowar of steel',
  'gli atroci',
  'pop x',
]);
const COMEDY_TAGS_REGEX = /\b(comedy|parody|humour|humor|satire|novelty|meme|funny|musical comedy|comedy rock|demenziale)\b/i;
const CHILDREN_CARTOON_ARTISTS = new Set([
  'spongebob squarepants', 'spongebob', 'peppa pig', 'disney', 'the muppets', 'cocomelon', 'crazy frog'
]);
const CHILDREN_TAGS_REGEX = /\b(cartoon|children|kids|nursery|animazione)\b/i;
const HEAVY_EXTREME_METAL_REGEX = /\b(death metal|black metal|grindcore|brutal death|thrash metal|deathcore)\b/i;
const ITALIAN_TAGS_REGEX = /\b(italian|musica italiana|cantautori|rap italiano|pop italiano|italiano|demenziale|italia)\b/i;

const HYPERPOP_BRAT_ARTISTS = new Set([
  'cobrah',
  'charli xcx',
  'charlie xcx',
  'ashnikko',
  'shygirl',
  'slayyyter',
  'lsdxoxo',
  'coucou chloe',
  'amara ctk100',
  'hunnygloss',
  'sophie',
  'ag cook',
  'a g cook',
  '100 gecs',
  'frost children',
  'dorian electra',
  'reysha rami',
  'arca',
  'namasenda',
  'hannah diamond',
  'gfoty',
  'xkylar',
  'hhunter',
  'fcukers',
  'rebecca black',
  'parris goebel',
  'baldgirl',
  'von di',
  'rico nasty',
  'boys noize',
  'tinashe',
  'sunday scaries',
  'lee foss',
  'shanguy',
]);

// -------------------------------------------------------------
// ONLINE DISCOVERY TRACK FETCHER (3:1 Ratio)
// -------------------------------------------------------------

// -------------------------------------------------------------

// ============================================================================
// MODULO 1: COMPILATORE GRAFO SPOTIFY (1-HOP + 2-HOP) DA GROUND TRUTH (73 DUMP)
// ============================================================================
const GROUND_TRUTH_FILE = path.join(DATA_DIR, 'spotify_ground_truth.json');
const COOCCURRENCE_GRAPH_FILE = path.join(DATA_DIR, 'spotify_cooccurrence_graph.json');
const DEEZER_PLAYLIST_CACHE_FILE = path.join(DATA_DIR, 'deezer_playlist_cooccurrence.json');

let spotifyGraph = {}; // { normSeedArtist: { normPeerArtist: weight_0_to_1 } }
let deezerPlaylistGraph = {};

// Blacklist globale anglofona/internazionale che NON può mai entrare in una coda in Quarantena Italiana
const FOREIGN_GLOBAL_POP_BLACKLIST = new Set([
  'the weeknd', 'weeknd', 'the black eyed peas', 'black eyed peas', 'dua lipa',
  'ed sheeran', 'taylor swift', 'drake', 'eminem', 'rihanna', 'beyonce',
  'coldplay', 'maroon 5', 'imagine dragons', 'david guetta', 'calvin harris',
  'lady gaga', 'katy perry', 'justin bieber', 'ariana grande', 'post malone',
  'travis scott', 'kanye west', 'jay z', '50 cent', 'snoop dogg', 'kendrick lamar',
  'doja cat', 'billie eilish', 'sia', 'bruno mars', 'michael jackson', 'madonna',
  'britney spears', 'shakira', 'pitbull', 'sean paul', 'usher', 'chris brown'
]);

const FOREIGN_COUNTRY_TAGS_REGEX = /\b(american|usa|united states|canadian|british|uk|english|australian|french|german|spanish|k-pop|j-pop|swedish)\b/i;

function buildSpotifyCooccurrenceGraph() {
  try {
    if (!fs.existsSync(GROUND_TRUTH_FILE)) {
      if (fs.existsSync(COOCCURRENCE_GRAPH_FILE)) {
        spotifyGraph = JSON.parse(fs.readFileSync(COOCCURRENCE_GRAPH_FILE, 'utf8'));
      }
      return;
    }

    const rawDumps = JSON.parse(fs.readFileSync(GROUND_TRUTH_FILE, 'utf8'));
    const dumps = Array.isArray(rawDumps) ? rawDumps : (rawDumps.queues || Object.values(rawDumps));
    const rawMatrix = {}; // seedArt -> Map(peerArt -> rawScore)

    for (const dump of dumps) {
      const seedArt = getPrimaryArtist(dump?.seed?.artist || dump?.seedArtist || '');
      const queue = Array.isArray(dump?.queue) ? dump.queue : (Array.isArray(dump?.tracks) ? dump.tracks : []);
      if (!seedArt || seedArt === 'test artist' || queue.length < 5) continue;

      if (!rawMatrix[seedArt]) rawMatrix[seedArt] = new Map();
      const peerMap = rawMatrix[seedArt];

      queue.forEach((item, idx) => {
        const peerArt = getPrimaryArtist(item?.artist || '');
        if (!peerArt || peerArt === seedArt) return;
        const pos = item?.position || (idx + 1);
        // Decadimento esponenziale per posizione: i primi brani in coda pesano di più
        const posWeight = Math.exp(-(pos - 1) / 22);
        peerMap.set(peerArt, (peerMap.get(peerArt) || 0) + posWeight);
      });
    }

    // 1. Normalizzazione 1-Hop in [0.15, 1.0]
    const hop1Graph = {};
    for (const [seedArt, peerMap] of Object.entries(rawMatrix)) {
      const maxVal = Math.max(...peerMap.values(), 1e-6);
      hop1Graph[seedArt] = {};
      for (const [peerArt, val] of peerMap.entries()) {
        const normWeight = Math.min(1.0, 0.25 + 0.75 * (Math.log(1 + val) / Math.log(1 + maxVal)));
        hop1Graph[seedArt][peerArt] = Number(normWeight.toFixed(4));
      }
    }

    // 2. Propagazione 2-Hop: se A -> B e B -> C, allora A -> C con fattore 0.62
    const fullGraph = JSON.parse(JSON.stringify(hop1Graph));
    for (const seedA of Object.keys(hop1Graph)) {
      for (const [peerB, weightAB] of Object.entries(hop1Graph[seedA])) {
        if (weightAB < 0.40 || !hop1Graph[peerB]) continue;
        for (const [peerC, weightBC] of Object.entries(hop1Graph[peerB])) {
          if (peerC === seedA) continue;
          const hop2Weight = Number((weightAB * weightBC * 0.62).toFixed(4));
          if (hop2Weight >= 0.22 && (!fullGraph[seedA][peerC] || fullGraph[seedA][peerC] < hop2Weight)) {
            fullGraph[seedA][peerC] = hop2Weight;
          }
        }
      }
    }

    spotifyGraph = fullGraph;
    atomicWriteJsonSync(COOCCURRENCE_GRAPH_FILE, spotifyGraph);
    console.log(`[Taktis Engine] Grafo Spotify compilato da ${dumps.length} code: ${Object.keys(spotifyGraph).length} artisti seed mappati (1-Hop & 2-Hop).`);
  } catch (err) {
    console.warn('[Taktis Engine] Errore compilazione grafo Spotify:', err.message);
  }
}

// ============================================================================
// MODULO 2: COLD-START DEEZER PUBLIC PLAYLIST CO-OCCURRENCE MINER
// ============================================================================
async function getDeezerPlaylistCooccurrence(seedArtist, isItalianSeed = false) {
  const normSeed = getPrimaryArtist(seedArtist);
  if (!normSeed) return {};

  if (spotifyGraph[normSeed] && Object.keys(spotifyGraph[normSeed]).length >= 8) {
    return spotifyGraph[normSeed];
  }
  if (deezerPlaylistGraph[normSeed]) {
    return deezerPlaylistGraph[normSeed];
  }

  try {
    const q = encodeURIComponent(seedArtist);
    const searchRes = await fetch(`https://api.deezer.com/search/playlist?q=${q}&limit=6`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(1800),
    }).then((r) => r.json());

    const playlists = (searchRes?.data || []).filter(
      (p) => p && p.id && (p.nb_tracks || 50) >= 15 && (p.nb_tracks || 50) <= 180
    ).slice(0, 4);

    const peerScores = new Map();
    await Promise.allSettled(
      playlists.map(async (pl) => {
        const trRes = await fetch(`https://api.deezer.com/playlist/${pl.id}/tracks?limit=80`, {
          headers: DEEZER_HEADERS,
          signal: AbortSignal.timeout(1800),
        }).then((r) => r.json());
        const tracks = trRes?.data || [];
        if (tracks.length < 10) return;

        const plWeight = 1.0 / Math.log(10 + tracks.length);
        for (const t of tracks) {
          const art = getPrimaryArtist(t?.artist?.name || '');
          if (!art || art === normSeed) continue;
          if (isItalianSeed && FOREIGN_GLOBAL_POP_BLACKLIST.has(art)) continue;
          peerScores.set(art, (peerScores.get(art) || 0) + plWeight);
        }
      })
    );

    if (peerScores.size > 0) {
      const maxScore = Math.max(...peerScores.values(), 1e-6);
      const result = {};
      for (const [art, sc] of peerScores.entries()) {
        const norm = Number(Math.min(0.90, 0.20 + 0.70 * (sc / maxScore)).toFixed(3));
        if (norm >= 0.25) result[art] = norm;
      }
      deezerPlaylistGraph[normSeed] = result;
      try {
        atomicWriteJsonSync(DEEZER_PLAYLIST_CACHE_FILE, deezerPlaylistGraph);
      } catch {}
      return result;
    }
  } catch {}
  return {};
}

// ============================================================================
// MODULO 3: QUARANTENA LINGUISTICA ITALIANA ERMETICA (Fix Leak Caparezza)
// ============================================================================
function isStrictlyAllowedInItalianQuarantine(artistName, seedArtistNorm = '') {
  const normArt = getPrimaryArtist(artistName);
  if (!normArt) return false;

  // 1. Veto assoluto per popstar/rapper anglofoni globali (The Weeknd, Black Eyed Peas, ecc.)
  if (FOREIGN_GLOBAL_POP_BLACKLIST.has(normArt)) return false;

  // 2. Se è presente nel grafo di co-occorrenza italiano di quel seed, è promosso
  if (seedArtistNorm && spotifyGraph[seedArtistNorm]?.[normArt] >= 0.25) {
    return true;
  }

  // 3. Se ha tag esplicitamente stranieri su Last.fm, blocca!
  if (artistTagCache.has(normArt)) {
    const tags = artistTagCache.get(normArt) || [];
    if (tags.some((t) => FOREIGN_COUNTRY_TAGS_REGEX.test(t)) && !tags.some((t) => ITALIAN_TAGS_REGEX.test(t))) {
      return false;
    }
  }

  // 4. Roster italiano verificato + nuovi artisti emersi dai 73 dump di Spotify
  if (
    /patagarri|marco castello|frankie hi|turi\b|d!ps|la rappresentante di lista|coma_cose|coma cose|willy peyote|willie peyote|gazzelle|fulminacci|psicologi|frah quintale|carl brave|sick luke|nayt|ernia|bresh|kid yugi|artie 5ive|tony boy|simba la rue|baby gang|anna\b|rose villain|gaia\b|angelina mango|alfa\b|olyy|olly|lucio corsi|brunori sas/i.test(
      normArt
    )
  ) {
    return true;
  }

  return isItalianArtistName(artistName);
}

// ============================================================================
// MODULO 4: SCHEDULER DETERMINISTICO A 3 SECCHI (T = 7 Seed, Delta >= 11 Peer)
// ============================================================================
function canArtistPlayAtSlot(artistName, currentSlot, minPeerDelta = 11, lastPlayedAtSlot = null, seedPrimary = '') {
  const artKey = normalizeArtistKey(artistName);
  const seedKey = normalizeArtistKey(seedPrimary);

  // 1. Se è l'artista Seed: può suonare SOLO negli slot T=7 (1, 8, 15, 22, 29, 36...)
  if (artKey === seedKey) {
    return (currentSlot - 1) % 7 === 0;
  }

  // 2. Se è un artista Peer: se non ha mai suonato nella coda corrente, è libero
  if (!lastPlayedAtSlot || !lastPlayedAtSlot.has(artKey)) return true;

  // 3. Altrimenti DEVE rispettare rigorosamente Delta >= minPeerDelta (Legge 1)
  const lastSlot = lastPlayedAtSlot.get(artKey);
  return (currentSlot - lastSlot) >= minPeerDelta;
}

function selectNextTrackWithSpotifyScheduler({
  slotIndex,           // 1-based: 1, 2, 3 ... 30
  seedPrimary,
  viableNasCandidates, // Array ordinato di candidati NAS con .score, .artist, .isCulturalBridge
  lastPlayedAtSlot,    // Map(artistKey -> ultimo slotIndex in cui ha suonato)
  artistPlayCounts,    // Map(artistKey -> conteggio totale in coda)
  totalUniqueArtists,  // Numero di artisti unici nel pool
  minPeerDelta = 11,
  maxPeerPlays = 3,
}) {
  const seedKey = normalizeArtistKey(seedPrimary);

  // LEGGE 1A: Slot fisso del Seed a T = 7 -> posizioni {1, 8, 15, 22, 29, 36, 43, 50}
  const isSeedTargetSlot = (slotIndex - 1) % 7 === 0;

  if (isSeedTargetSlot) {
    const seedCandidates = viableNasCandidates
      .filter((c) => normalizeArtistKey(c.song.artist || c.artist) === seedKey)
      .sort((a, b) => (b.score || 0) - (a.score || 0));
    if (seedCandidates.length > 0) {
      const topPick = seedCandidates[Math.floor(Math.random() * Math.min(2, seedCandidates.length))];
      return { chosen: topPick, bucket: 'SEED_T7' };
    }
  }

  // LEGGE 4: Assegnazione del Bucket per lo slot corrente (55% Core, 25% Bridge)
  const wantCulturalBridge = [3, 7, 12, 16, 21, 25, 27].includes(slotIndex % 30);

  const eligible = viableNasCandidates.filter((c) => {
    const aKey = normalizeArtistKey(c.song.artist || c.artist);
    if (aKey === seedKey) return isSeedTargetSlot;

    const maxAllowed = Math.max(1, maxPeerPlays);
    if ((artistPlayCounts.get(aKey) || 0) >= maxAllowed) return false;

    if (!lastPlayedAtSlot.has(aKey)) return true;
    const delta = slotIndex - lastPlayedAtSlot.get(aKey);
    return delta >= minPeerDelta;
  });

  if (eligible.length === 0) return null;

  // Bonus di scadenza refrattaria (picco a Delta = 11 come nei 73 dump!)
  const rescored = eligible.map((c) => {
    const aKey = normalizeArtistKey(c.song.artist || c.artist);
    let slotScore = c.score;
    if (lastPlayedAtSlot.has(aKey)) {
      const delta = slotIndex - lastPlayedAtSlot.get(aKey);
      if (delta >= 11 && delta <= 13) {
        slotScore += 0.15 * Math.exp(-(delta - 11) / 2.5);
      }
    }
    if (wantCulturalBridge && c.isCulturalBridge) slotScore += 0.18;
    if (!wantCulturalBridge && !c.isCulturalBridge) slotScore += 0.10;
    return { ...c, slotScore };
  });

  rescored.sort((a, b) => b.slotScore - a.slotScore);
  const topPick = rescored[Math.floor(Math.random() * Math.min(2, rescored.length))];
  return {
    chosen: topPick,
    bucket: wantCulturalBridge ? 'CULTURAL_BRIDGE' : 'CORE_CLUSTER',
  };
}


const ITALIAN_MULTI_STOPWORDS_REGEX = /\b(della|dello|degli|delle|nella|nello|negli|nelle|siamo|sono|tutto|tutti|questa|questo|quando|cuore|senza|contro|vengo|dalla|fanno|perche|perché|anche|ancora|sempre|niente|lascia|fuori|dentro|stare|strada|giorno|amico|amica|vieni|ballare|capito|fatto|detto|città|verità|libertà)\b/gi;
const ITALIAN_UNIQUE_MARKERS_REGEX = /\b(perche|perché|cosi|così|piu|più|città|verità|libertà|dell'|nell'|all'|sull'|canzone|canzoni|anch'io)\b/i;
const SPANISH_UNIQUE_CHARS_REGEX = /[ñ¿¡]/i;
const SPANISH_MULTI_STOPWORDS_REGEX = /\b(qué|como|cómo|para|contigo|corazón|corazon|noche|baila|quiero|vida|todo|nada|siempre|fuego|playa|verano|despech[aá]|motomami|beso|perreo|dembow|soltera|soltero|muñeca|calle|cielo|tuyo|tuya|mío|mía|contando|mentira)\b/gi;

function detectSceneLanguage(track, clusters = []) {
  const title = track?.title || '';
  const album = track?.album || '';
  const artist = track?.artist || '';
  const primaryArt = getPrimaryArtist(artist);

  if (isItalianArtistName(artist) || isItalianArtistName(primaryArt)) {
    return 'LANG_IT';
  }
  if (artistTagCache.has(primaryArt)) {
    const tags = artistTagCache.get(primaryArt) || [];
    if (tags.some((t) => ITALIAN_TAGS_REGEX.test(t))) return 'LANG_IT';
    if (tags.some((t) => /\b(french|francais|francaise)\b/i.test(t))) return 'LANG_FR';
    if (tags.some((t) => /\b(spanish|espanol|latino|reggaeton|latin pop|urbano)\b/i.test(t))) return 'LANG_ES';
    if (tags.some((t) => /\b(deutsch|german)\b/i.test(t))) return 'LANG_DE';
    if (tags.some((t) => /\b(j-pop|japanese|anime)\b/i.test(t))) return 'LANG_JA';
    if (tags.some((t) => /\b(k-pop|korean)\b/i.test(t))) return 'LANG_KO';
  }
  const langText = `${title} ${album}`;
  const multiHits = langText.match(ITALIAN_MULTI_STOPWORDS_REGEX) || [];
  if (ITALIAN_UNIQUE_MARKERS_REGEX.test(langText) || new Set(multiHits.map((w) => w.toLowerCase())).size >= 2) {
    return 'LANG_IT';
  }
  const esHits = langText.match(SPANISH_MULTI_STOPWORDS_REGEX) || [];
  if (SPANISH_UNIQUE_CHARS_REGEX.test(title) || new Set(esHits.map((w) => w.toLowerCase())).size >= 2) {
    return 'LANG_ES';
  }
  if (clusters.some((c) => /ITALIAN/i.test(c))) {
    return 'LANG_IT';
  }
  if (clusters.includes('LATIN')) {
    return 'LANG_ES';
  }
  return 'LANG_GLOBAL';
}

function isItalianArtistName(name) {
  if (!name) return false;
  const parts = String(name).split(/(?:\s*\/\s*|\s+&\s+|,\s+|\s+feat\.|\s+ft\.)/i).map((p) => p.trim()).filter(Boolean);
  for (const part of [name, ...parts]) {
    const n = normalizeText(part);
    if (!n) continue;
    if (/\b(checco zalone|caparezza|fabio rovazzi|rovazzi|elio e le storie tese|99 posse|posse|tonypitony|tony pitony|fuckyourclique|fabri fibra|fibra|salmo|fedez|883|jesto|artie 5ive|gazzelle|calcutta|rkomi|marracash|gu[eè]|tedua|bresh|blanco|tananai|sangiovanni|dargen d amico|diodato|marco mengoni|mengoni|mahmood|ditonellapiaga|piotta|lunapop|loredana berte|vasco rossi|ligabue|cesare cremonini|cremonini|max pezzali|pezzali|zero assoluto|coez|ariete|thasup|sfera ebbasta|sfera|shiva|rondo da sosa|geolier|lazza|francesco de gregori|de gregori|lucio battisti|battisti|fabrizio de andre|de andre|lucio dalla|dalla|franco battiato|battiato|guccini|pino daniele|claudio baglioni|baglioni|gianni morandi|morandi|adriano celentano|celentano|mina|subsonica|baustelle|tiromancino|negramaro|mod[aà]|thegiornalisti|pinguini tattici nucleari|articolo 31|jovanotti|tiziano ferro|giorgia|irene grandi|gemelli diversi|maneskin|måneskin|pooh|stadio|edoardo bennato|bennato|daniele silvestri|silvestri|niccolo fabi|renato zero|brusco|anastasio|rancore|mezzosangue|nitro|noyz narcos|noyz|gemitaiz|madman|inoki|bassi maestro|mondo marcio|willie peyote|willy peyote|fast animals|zen circus|ministri|tre allegri|linea 77|afterhours|marlene kuntz|verdena|pino mango|angelina mango|neffa|biagio antonacci|antonacci|elisa|francesco gabbani|gabbani|arisa|noemi|alessandra amoroso|amoroso|tommaso paradiso|malika ayane|fabrizio moro|gigi d alessio|paola & chiara|ermal meta|al bano|toto cutugno|umberto tozzi|eros ramazzotti|ramazzotti|gianna nannini|alexia|nek|laura pausini|pausini|andrea bocelli|bocelli|annalisa|elodie|irama|ultimo|lucio corsi|brunori sas|samurai jay|takagi|ketra|tony effe|rose villain|emiskilla|emis killa|baby gang|simba la rue|kid yugi|chiello|tredici pietro|frah quintale|carl brave|psicologi|fulminacci)\b/i.test(n)) {
      return true;
    }
    const norm = getPrimaryArtist(part);
    if (artistTagCache.has(norm)) {
      const tags = artistTagCache.get(norm) || [];
      if (tags.some((t) => ITALIAN_TAGS_REGEX.test(t))) return true;
    }
  }
  return false;
}

// DEEZER TRACK/ARTIST RADIO & RELATED GRAPH ENGINE
// Algorithmic radio and co-listening graph directly via Deezer Public Open API
// -------------------------------------------------------------
const deezerRadioCache = new Map();
const DEEZER_RADIO_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_DEEZER_RADIO_CACHE = 250;

async function fetchDeezerRadio(seedArtist, seedTitle, isItalian = false, seedClusters = [], seedFlags = {}, opts = {}) {
  const cleanArtist = getPrimaryArtist(seedArtist);
  const searchArtist = getSearchArtistName(seedArtist) || cleanArtist;
  const cleanTrack = (seedTitle || '').replace(/\s*[\(\[].*?[\)\]]/g, '').trim();

  const cacheKey = `${cleanArtist}:${normalizeText(cleanTrack)}:${isItalian ? '1' : '0'}:${(seedClusters || []).join(',')}`;
  // A widened small-scene retry must bypass any partial cached response so the
  // single widened query can actually run once.
  const cachedEntry = opts.widenFallback ? null : deezerRadioCache.get(cacheKey);
  if (cachedEntry && Date.now() - cachedEntry.cachedAt < DEEZER_RADIO_CACHE_TTL_MS) {
    return {
      tracks: cachedEntry.data.tracks,
      artists: cachedEntry.data.artists,
      discoveryCandidates: [...cachedEntry.data.discoveryCandidates],
      seedGenres: [...(cachedEntry.data.seedGenres || [])],
      seedBpm: cachedEntry.data.seedBpm,
      seedYear: cachedEntry.data.seedYear,
    };
  }

  const result = {
    tracks: new Map(), // sig -> { match, bpm, rank, deezerId }
    artists: new Map(), // normArt -> match
    discoveryCandidates: [],
    seedGenres: [],
    seedBpm: undefined,
    seedYear: undefined,
  };

  if (!seedArtist) return result;

  // Small-scene widened retry: a single same-scene Deezer query, then strict scene/tag validation.
  if (opts.widenFallback) {
    const sceneOverride = String(opts.sceneCluster || '').toUpperCase();
    const widenScene = sceneOverride
      || (Array.isArray(seedClusters) && seedClusters.includes('KPOP') ? 'KPOP' : '')
      || (Array.isArray(seedClusters) && seedClusters.includes('LATIN') ? 'LATIN' : '');
    const sceneTerm = widenScene === 'KPOP' ? 'kpop' : (widenScene === 'LATIN' ? 'reggaeton' : '');
    const widenGenres = widenScene === 'KPOP' ? ['k-pop'] : (widenScene === 'LATIN' ? ['reggaeton'] : []);
    const widenAllowClassical = Array.isArray(seedClusters) && seedClusters.includes('CLASSICAL_JAZZ');
    const hopSceneTags = /\b(k-?pop|kpop|korean|korea|reggaeton|latin|latino|latina|bachata|salsa|merengue|trap latino|musica latina|cumbia|bolero)\b/i;
    const isCandidateInSmallScene = (artistName, title, rank = 0) => {
      const raw = String(artistName || '');
      const text = `${raw} ${title || ''}`;
      if (DEEZER_JUNK_FALLBACK_RE.test(text)) return false;
      if (widenScene === 'KPOP' && /[\uac00-\ud7af]/.test(text)) return true;
      const keys = [...new Set([
        getPrimaryArtist(raw),
        normalizeText(raw),
        normalizeText(raw).replace(/\s+/g, ''),
        raw.toLowerCase().trim(),
      ].filter(Boolean))];
      for (const key of keys) {
        const dyn = dynamicArtistClusters.get(key);
        const clusters = Array.isArray(dyn) ? dyn : (dyn ? [dyn] : []);
        if (clusters.some((c) => widenScene === 'KPOP' ? c === 'KPOP' : c === 'LATIN')) return true;
        const tags = artistTagCache.get(key) || [];
        if (tags.some((tag) => hopSceneTags.test(String(tag || '')))) {
          if (widenScene === 'KPOP' && /\b(k-?pop|kpop|korean|korea)\b/i.test(tags.join(' '))) return true;
          if (widenScene === 'LATIN' && /\b(reggaeton|latin|latino|latina|bachata|salsa|merengue|trap latino|musica latina|cumbia|bolero)\b/i.test(tags.join(' '))) return true;
        }
      }
      // For uncached LATIN artists returned by Deezer search, require high popularity + genuine Spanish title markers (never bare accented vowels).
      if (widenScene === 'LATIN' && Number(rank || 0) >= 350000) {
        const esHits = String(title || '').match(SPANISH_MULTI_STOPWORDS_REGEX) || [];
        if (SPANISH_UNIQUE_CHARS_REGEX.test(String(title || '')) || new Set(esHits.map((w) => w.toLowerCase())).size >= 1) {
          return true;
        }
      }
      return false;
    };
    if (sceneTerm) {
      try {
        const sRes = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(sceneTerm)}&limit=100`, {
          headers: DEEZER_HEADERS,
          signal: AbortSignal.timeout(3800),
        }).then((r) => r.json());
        const sTracks = Array.isArray(sRes?.data) ? sRes.data : [];
        const seenIds = new Set();
        const perArtistCount = new Map();
        for (const st of sTracks) {
          if (!st || !st.id || !st.title || !st.artist?.name) continue;
          if (seenIds.has(String(st.id))) continue;
          if (DEEZER_JUNK_FALLBACK_RE.test(`${st.artist.name} ${st.title} ${st.album?.title || ''}`)) continue;
          if ((Number(st.rank) || 0) < 250000) continue;
          if (!isCandidateInSmallScene(st.artist.name, st.title, st.rank)) continue;
          const sArtP = getPrimaryArtist(st.artist.name);
          if ((perArtistCount.get(sArtP) || 0) >= 2) continue;
          const sTitN = normalizeText(st.title);
          const sSig = `${sArtP}:${sTitN}`;
          if (nasSignatures.has(sSig)) continue;
          if (isSeasonalOrJunkTrack({ id: st.id, title: st.title, artist: st.artist.name, duration: st.duration || 210 }, seedFlags)) continue;
          if (isItalian && !isStrictlyAllowedInItalianQuarantine(st.artist.name, cleanArtist)) continue;
          if (!isItalian && !widenAllowClassical && isItalianArtistName(st.artist.name)) continue;
          seenIds.add(String(st.id));
          perArtistCount.set(sArtP, (perArtistCount.get(sArtP) || 0) + 1);
          const cUrl = st.album?.cover_xl || st.album?.cover_big || st.album?.cover_medium;
          result.discoveryCandidates.push({
            id: `ext-deezer-song-${st.id}`,
            title: st.title,
            artist: st.artist.name,
            album: st.album?.title || 'Deezer Discovery',
            duration: st.duration || 210,
            coverArt: cUrl || `ext-deezer-song-${st.id}`,
            contentType: 'audio/mpeg',
            suffix: 'mp3',
            bpm: st.bpm,
            rank: st.rank,
            match: 0.82,
            genres: widenGenres,
            source: 'deezer-search-fallback',
            year: st.album?.release_date ? parseInt(String(st.album.release_date).substring(0, 4), 10) : undefined,
            isDiscovery: true,
          });
        }
      } catch {}
    }
    return result;
  }

  let artistId = null;
  let trackId = null;
  let albumId = null;

  try {
    const q = encodeURIComponent(`${searchArtist} ${cleanTrack}`.trim());
    const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=3`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(3800),
    }).then((r) => r.json());

    if (Array.isArray(res?.data) && res.data.length > 0) {
      const matchedItem = res.data.find((d) => {
        const dArt = getPrimaryArtist(d?.artist?.name || '');
        return dArt === cleanArtist || dArt.includes(cleanArtist) || cleanArtist.includes(dArt);
      }) || res.data[0];
      trackId = matchedItem.id;
      artistId = matchedItem.artist?.id;
      albumId = matchedItem.album?.id;
    }
  } catch {}

  if (!artistId) {
    try {
      const qArt = encodeURIComponent(searchArtist || cleanArtist);
      const resArt = await fetch(`https://api.deezer.com/search/artist?q=${qArt}&limit=1`, {
        headers: DEEZER_HEADERS,
        signal: AbortSignal.timeout(3500),
      }).then((r) => r.json());
      if (Array.isArray(resArt?.data) && resArt.data.length > 0) {
        artistId = resArt.data[0].id;
      }
    } catch {}
  }

  if (!artistId && !opts.widenFallback) return result;

  const candidateMap = new Map();
  const tasks = [];

  // 0a. Fetch Seed Track details (BPM, release_date) for cold-start tracks lacking ID3 acoustics
  if (trackId) {
    tasks.push(
      fetch(`https://api.deezer.com/track/${trackId}`, {
        headers: DEEZER_HEADERS,
        signal: AbortSignal.timeout(1800),
      })
        .then((r) => r.json())
        .then((tr) => {
          if (tr?.bpm && Number(tr.bpm) > 40) result.seedBpm = Number(tr.bpm);
          if (tr?.release_date) {
            const yr = parseInt(String(tr.release_date).substring(0, 4), 10);
            if (yr > 1950) result.seedYear = yr;
          }
          if (!albumId && tr?.album?.id) albumId = tr.album.id;
        })
        .catch(() => {})
    );
  }

  // 0b. Fetch Seed Album genres (free universal Deezer sub-genre taxonomy!)
  if (albumId) {
    tasks.push(
      fetch(`https://api.deezer.com/album/${albumId}`, {
        headers: DEEZER_HEADERS,
        signal: AbortSignal.timeout(1800),
      })
        .then((r) => r.json())
        .then((alb) => {
          const gList = Array.isArray(alb?.genres?.data)
            ? alb.genres.data.map((g) => String(g?.name || '').toLowerCase().trim()).filter(Boolean)
            : [];
          if (gList.length > 0) {
            result.seedGenres = gList;
            if (!artistTagCache.has(cleanArtist)) {
              artistTagCache.set(cleanArtist, gList);
              scheduleSaveArtistTagCache();
            }
          }
          if (!result.seedYear && alb?.release_date) {
            const yr = parseInt(String(alb.release_date).substring(0, 4), 10);
            if (yr > 1950) result.seedYear = yr;
          }
        })
        .catch(() => {})
    );
  }

  // 1. Fetch Top Tracks of the Seed Artist (Spotify Radio always includes 2-3 top hits of the seed artist!)
  if (artistId) tasks.push(
    fetch(`https://api.deezer.com/artist/${artistId}/top?limit=10`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(2000),
    })
      .then((r) => r.json())
      .then((data) => {
        const topTracks = Array.isArray(data?.data) ? data.data : [];
        for (const t of topTracks) {
          if (!t || !t.id || !t.title || !t.artist?.name) continue;
          if (normalizeText(t.title) === normalizeText(cleanTrack)) continue;
          candidateMap.set(String(t.id), { track: t, match: 0.95, source: 'deezer-seed-top' });
        }
      })
      .catch(() => {})
  );

  // 2. Fetch Artist Radio (algorithmic tracks)
  if (artistId) tasks.push(
    fetch(`https://api.deezer.com/artist/${artistId}/radio?limit=40`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(2200),
    })
      .then((r) => r.json())
      .then((data) => {
        const tracks = Array.isArray(data?.data) ? data.data : [];
        for (const t of tracks) {
          if (!t || !t.id || !t.title || !t.artist?.name) continue;
          if (!candidateMap.has(String(t.id))) {
            candidateMap.set(String(t.id), { track: t, match: 0.90, source: 'deezer-radio' });
          }
        }
      })
      .catch(() => {})
  );

  // 3. Fetch Related Artists ("Fans Also Like" Graph + Hop-2 expansion for cold-start)
  if (artistId) tasks.push(
    fetch(`https://api.deezer.com/artist/${artistId}/related?limit=16`, {
      headers: DEEZER_HEADERS,
      signal: AbortSignal.timeout(2000),
    })
      .then((r) => r.json())
      .then(async (data) => {
        const related = Array.isArray(data?.data) ? data.data.slice(0, 14) : [];
        related.forEach((rel, idx) => {
          if (!rel || !rel.name) return;
          const relPrimary = getPrimaryArtist(rel.name);
          const relScore = Math.max(0.55, 0.88 - idx * 0.02);
          result.artists.set(relPrimary, relScore);
        });

        await Promise.allSettled([
          ...related.slice(0, 10).map(async (rel) => {
            try {
              const topRes = await fetch(`https://api.deezer.com/artist/${rel.id}/top?limit=3`, {
                headers: DEEZER_HEADERS,
                signal: AbortSignal.timeout(1800),
              }).then((r) => r.json());
              const topTracks = Array.isArray(topRes?.data) ? topRes.data : [];
              for (const tt of topTracks) {
                if (!tt || !tt.id || !tt.title || !tt.artist?.name) continue;
                if (!candidateMap.has(String(tt.id))) {
                  candidateMap.set(String(tt.id), { track: tt, match: 0.80, source: 'deezer-related' });
                }
              }
            } catch {}
          }),
          ...related.slice(0, 2).map(async (rel) => {
            try {
              const h2Res = await fetch(`https://api.deezer.com/artist/${rel.id}/related?limit=8`, {
                headers: DEEZER_HEADERS,
                signal: AbortSignal.timeout(1500),
              }).then((r) => r.json());
              const h2List = Array.isArray(h2Res?.data) ? h2Res.data : [];
              for (const r2 of h2List) {
                if (!r2 || !r2.name) continue;
                const r2Primary = getPrimaryArtist(r2.name);
                if (!result.artists.has(r2Primary)) {
                  result.artists.set(r2Primary, 0.58);
                }
              }
            } catch {}
          }),
        ]);
      })
      .catch(() => {})
  );

  await Promise.allSettled(tasks);

  const seedAllowClassical = Array.isArray(seedClusters) && seedClusters.includes('CLASSICAL_JAZZ');
  for (const [idStr, { track: t, match, source }] of candidateMap) {
    const artPrimary = getPrimaryArtist(t.artist.name);
    const titNorm = normalizeText(t.title);
    const sig = `${artPrimary}:${titNorm}`;

    result.tracks.set(sig, {
      match,
      bpm: t.bpm || undefined,
      rank: t.rank || undefined,
      deezerId: t.id,
    });

    if (!result.artists.has(artPrimary) || result.artists.get(artPrimary) < match) {
      result.artists.set(artPrimary, match);
    }

    if (!nasSignatures.has(sig)) {
      if (isSeasonalOrJunkTrack({ id: t.id, title: t.title, artist: t.artist.name, duration: t.duration || 210 }, seedFlags)) {
        continue;
      }
      if (isItalian) {
        if (!isStrictlyAllowedInItalianQuarantine(t.artist.name, cleanArtist)) continue;
      } else if (!seedAllowClassical && (isItalianArtistName(t.artist.name) || FOREIGN_GLOBAL_POP_BLACKLIST.has(artPrimary) === false && (() => {
        const dc = dynamicArtistClusters.get(artPrimary);
        const dcLead = Array.isArray(dc) ? dc[0] : dc;
        return Boolean(dcLead && /^(ITALIAN_|MEDITERRANEAN_FUNK_CANTAUTORI)/.test(dcLead));
      })())) {
        continue;
      }

      let candClusters = [];
      if (dynamicArtistClusters.has(artPrimary)) {
        const dc = dynamicArtistClusters.get(artPrimary);
        candClusters = Array.isArray(dc) ? dc : [dc];
      } else if (artistTagCache.has(artPrimary)) {
        candClusters = getGenreClusters(artistTagCache.get(artPrimary));
      }
      if (seedClusters && seedClusters.length > 0 && candClusters && candClusters.length > 0) {
        const compat = calculateGenreCompatibility(seedClusters, candClusters);
        if (compat < 0.45) continue;
      }
      const coverUrl = t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium;
      result.discoveryCandidates.push({
        id: `ext-deezer-song-${t.id}`,
        title: t.title,
        artist: t.artist.name,
        album: t.album?.title || 'Deezer Radio',
        duration: t.duration || 210,
        coverArt: coverUrl || `ext-deezer-song-${t.id}`,
        contentType: 'audio/mpeg',
        suffix: 'mp3',
        bpm: t.bpm,
        rank: t.rank,
        match,
        source,
        year: t.album?.release_date ? parseInt(String(t.album.release_date).substring(0, 4), 10) : undefined,
        isDiscovery: true,
      });
    }
  }

  // Fallback / Enrichment for niche or sparse discovery results:
  if (result.discoveryCandidates.length < (opts.widenFallback ? 40 : 18)) {
    try {
      const CLUSTER_SEARCH_TERMS = {
        MEDITERRANEAN_FUNK_CANTAUTORI: 'italian funk soul cantautori',
        ITALIAN_GLAM_ROCK: 'italian rock pop',
        ITALIAN_SATIRE: 'italian comedy pop',
        ITALIAN_RAP_TRAP: 'italian hip hop rap',
        ITALIAN_POP: 'italian pop',
        HYPERPOP_BRAT: 'hyperpop electropop',
        ALT_DARK_POP: 'alternative pop dark pop indie pop',
        KPOP: 'k-pop korean pop idol',
        HIPHOP_RNB: 'hip hop rnb',
        ELECTRONIC: 'house electronic dance club',
        ROCK_METAL: 'rock alternative metal',
        POP: 'pop hits',
        INDIE_FOLK: 'indie alternative folk',
        LATIN: 'reggaeton latin urban bad bunny',
        CLASSICAL_JAZZ: 'jazz piano classical',
        SOUNDTRACK_GAMING: 'epic soundtrack game ost',
        COMEDY: 'comedy parody novelty',
      };
      const effectiveLeadCluster = (Array.isArray(seedClusters) && seedClusters[0]) || getGenreClusters(result.seedGenres)[0];
      const fallbackQueries = [];
      if (opts.widenFallback) {
        // Single widened scene query used only for the small-scene (kpop/latin) retry.
        const sceneOverride = String(opts.sceneCluster || '').toUpperCase();
        const widenScene = sceneOverride
          || (Array.isArray(seedClusters) && seedClusters.includes('KPOP') ? 'KPOP' : '')
          || (Array.isArray(seedClusters) && seedClusters.includes('LATIN') ? 'LATIN' : '')
          || effectiveLeadCluster || '';
        // Use concise scene search terms: they return a broad, same-scene pool on Deezer.
        const sceneTerm = widenScene === 'KPOP'
          ? 'kpop'
          : (widenScene === 'LATIN' ? 'reggaeton' : (CLUSTER_SEARCH_TERMS[widenScene] || ''));
        if (sceneTerm) fallbackQueries.push(sceneTerm);
      } else {
        if (result.discoveryCandidates.length === 0) {
          fallbackQueries.push(`artist:"${searchArtist}"`, `${searchArtist} ${cleanTrack}`.trim());
        }
        if (effectiveLeadCluster && CLUSTER_SEARCH_TERMS[effectiveLeadCluster]) {
          fallbackQueries.push(CLUSTER_SEARCH_TERMS[effectiveLeadCluster]);
        }
      }
      for (const fq of fallbackQueries) {
        if (result.discoveryCandidates.length >= (opts.widenFallback ? 45 : 25)) break;
        const sLimit = opts.widenFallback ? 50 : 15;
        const sRes = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(fq)}&limit=${sLimit}`, {
          headers: DEEZER_HEADERS,
          signal: AbortSignal.timeout(2000),
        }).then((r) => r.json()).catch(() => null);
        const sTracks = Array.isArray(sRes?.data) ? sRes.data : [];
        const fallbackPerArtist = new Map();
        for (const st of sTracks) {
          if (!st || !st.id || !st.title || !st.artist?.name) continue;
          if (DEEZER_JUNK_FALLBACK_RE.test(`${st.artist.name} ${st.title} ${st.album?.title || ''}`)) continue;
          if ((Number(st.rank) || 0) < 200000) continue;
          const sArtP = getPrimaryArtist(st.artist.name);
          if ((fallbackPerArtist.get(sArtP) || 0) >= 2) continue;
          const sTitN = normalizeText(st.title);
          const sSig = `${sArtP}:${sTitN}`;
          if (nasSignatures.has(sSig) || candidateMap.has(String(st.id))) continue;
          fallbackPerArtist.set(sArtP, (fallbackPerArtist.get(sArtP) || 0) + 1);
          if (isSeasonalOrJunkTrack({ id: st.id, title: st.title, artist: st.artist.name, duration: st.duration || 210 }, seedFlags)) continue;
          if (isItalian && !isStrictlyAllowedInItalianQuarantine(st.artist.name, cleanArtist)) continue;
          if (!isItalian && !seedAllowClassical && isItalianArtistName(st.artist.name)) continue;
          candidateMap.set(String(st.id), { track: st, match: 0.82, source: 'deezer-search-fallback' });
          const cUrl = st.album?.cover_xl || st.album?.cover_big || st.album?.cover_medium;
          result.discoveryCandidates.push({
            id: `ext-deezer-song-${st.id}`,
            title: st.title,
            artist: st.artist.name,
            album: st.album?.title || 'Deezer Discovery',
            duration: st.duration || 210,
            coverArt: cUrl || `ext-deezer-song-${st.id}`,
            contentType: 'audio/mpeg',
            suffix: 'mp3',
            bpm: st.bpm,
            rank: st.rank,
            match: 0.82,
            source: 'deezer-search-fallback',
            year: st.album?.release_date ? parseInt(String(st.album.release_date).substring(0, 4), 10) : undefined,
            isDiscovery: true,
          });
        }
      }
    } catch {}
  }

  if (result.discoveryCandidates.length > 0 || result.artists.size > 0) {
    if (deezerRadioCache.size >= MAX_DEEZER_RADIO_CACHE) {
      const oldestKey = deezerRadioCache.keys().next().value;
      if (oldestKey) deezerRadioCache.delete(oldestKey);
    }
    deezerRadioCache.set(cacheKey, {
      cachedAt: Date.now(),
      data: {
        tracks: result.tracks,
        artists: result.artists,
        discoveryCandidates: [...result.discoveryCandidates],
        seedGenres: [...result.seedGenres],
        seedBpm: result.seedBpm,
        seedYear: result.seedYear,
      },
    });
  }

  return result;
}


const discoveryNotFoundCache = new Map(); // normalized "artist::title" -> expiresAt (10 min negative cache)

async function resolveDeezerDiscoveryTrack(artist, title, opts = {}) {
  if (!artist || !title) return null;

  const negKey = `${normalizeText(artist)}::${normalizeText(title)}`;
  const negExp = discoveryNotFoundCache.get(negKey);
  if (negExp && negExp > Date.now()) return null;

  // 1. Cache-First: check /cache/discoveries before any external API call
  const cached = discoveryCache.get(artist, title);
  if (cached) {
    return cached;
  }

  if (!REMOTE_PROXY_URL) return null;

  // 2. Human-Profile Rate-Limit Guard
  const verdict = discoveryGuard.evaluatePermission(opts.clientUser || '', {
    enableDiscovery: true,
    connectorConfigured: Boolean(REMOTE_PROXY_URL),
    isSkip: Boolean(opts.discoveryContext?.isSkip),
    isPrefetch: Boolean(opts.discoveryContext?.isPrefetch),
    isReplenish: Boolean(opts.discoveryContext?.isReplenish),
    isInitialAutoplay: Boolean(opts.discoveryContext?.isInitialAutoplay),
    cacheSparse: Boolean(opts.discoveryContext?.cacheSparse),
    playbackProgress: typeof opts.discoveryContext?.playbackProgress === 'number'
      ? opts.discoveryContext.playbackProgress
      : null,
  });
  if (!verdict.allowed && !(opts.allowOverflow && (verdict.reason === 'soft_cap_hourly' || verdict.reason === 'soft_cap_daily'))) {
    return null;
  }

  try {
    const q = `${artist} ${title}`.trim();
    const res = await querySubsonic('search3.view', { query: q, songCount: 6, albumCount: 0, artistCount: 0 }, REMOTE_PROXY_URL);
    const songs = res?.searchResult3?.song || [];
    const normPickedArt = normalizeText(artist);
    const normPickedTit = normalizeText(title);

    const match = songs.find((s) => {
      if (!s || !s.id || !String(s.id).startsWith('ext-deezer-')) return false;
      const sArt = normalizeText(s.artist || '');
      const sTit = normalizeText(s.title || '');
      const artMatches = sArt === normPickedArt || sArt.includes(normPickedArt) || normPickedArt.includes(sArt);
      const titMatches = sTit === normPickedTit || sTit.includes(normPickedTit) || normPickedTit.includes(sTit);
      return artMatches && titMatches;
    }) || songs.find((s) => s && s.id && String(s.id).startsWith('ext-deezer-'));

    if (match) {
      discoveryGuard.recordExternalFetch(opts.clientUser || '', 1);
      let resolvedGenres = Array.isArray(opts.genres) && opts.genres.length > 0 ? opts.genres : undefined;
      if (!resolvedGenres) {
        const cat = ensureTrackCataloger();
        const catP = cat ? cat.getPassport({ artist: match.artist || artist, title: match.title || title, genre: match.genre || '' }) : null;
        const isDefaultIndieFallback =
          catP?.genres?.length === 4 &&
          catP.genres[0] === 'indie-pop' &&
          catP.genres[1] === 'bedroom-pop' &&
          catP.genres[2] === 'dream-pop';
        const hasRealCatGenres =
          catP &&
          Array.isArray(catP.genres) &&
          catP.genres.length > 0 &&
          !isDefaultIndieFallback &&
          !(catP.genres[0] === 'pop-rock' && (!Array.isArray(catP.sources) || catP.sources.length === 0)) &&
          (Array.isArray(catP.sources) && catP.sources.length > 0);
        if (hasRealCatGenres) {
          resolvedGenres = catP.genres;
        }
      }
      // Track-First Discovery: NEVER inherit seedGenres or fake seedYear!
      const rawTrack = {
        id: match.id,
        title: match.title || title,
        artist: match.artist || artist,
        album: match.album || 'Discovery Mix',
        duration: match.duration || 210,
        coverArt: match.coverArt || match.id,
        contentType: 'audio/mpeg',
        suffix: 'mp3',
        year: match.year || opts.year || undefined,
        bpm: opts.bpm || undefined,
        genres: resolvedGenres,
        scene: opts.scene || 'global',
        source: opts.source || 'deezer',
        genre: match.genre || '',
        isDiscovery: true,
      };
      const cachedTrack = discoveryCache.put(rawTrack);
      return cachedTrack || rawTrack;
    } else {
      if (discoveryNotFoundCache.size > 400) discoveryNotFoundCache.clear();
      discoveryNotFoundCache.set(negKey, Date.now() + 10 * 60 * 1000);
    }
  } catch (err) {
    discoveryGuard.recordExternalError(opts.clientUser || '', err.message);
    console.warn('[Taktis Engine] Remote discovery resolution error:', err.message);
  }
  return null;
}

async function fetchDiscoveryTrack(
  seed,
  lastFmData = null,
  deezerData = null,
  seedClusters = [],
  discoveryArtistUsage = new Map(),
  seedIsItalian = null,
  usedIds = new Set(),
  lastPlayedAtSlot = new Map(),
  currentSlot = 1,
  minPeerDelta = 11,
  clientUser = '',
  activeUserProfile = null,
  seedFlags = {},
  httpBudget = { remaining: 4 }
) {
  const cleanClientUser = sanitizeUsername(clientUser);
  const effProfile = activeUserProfile || (isAdminUsername(cleanClientUser) ? userTasteProfile : null);
  const seedArtist = seed.artist?.trim();
  const seedPrimary = getPrimaryArtist(seedArtist);
  const seedTitle = seed.title?.trim();
  const seedIsInstrumental = /\binstrumental\b/i.test(seedTitle || '');
  const VARIANT_JUNK_REGEX = /\b(instrumental|acappella|acapella|karaoke|rehearsal|demo version|commentary)\b/i;
  const SPOKEN_OUTRO_REGEX = /\b(spoken\s*word|monologue|poem|poetry|outro|speech|interlude|prelude|prologue|epilogue|phantom regret)\b/i;
  const seedAcoustics = estimateTrackAcoustics(seed, seedClusters);
  const seedEnergy = seedAcoustics.energy;
  const isItalian = (typeof seedIsItalian === 'boolean') ? seedIsItalian : isItalianArtistName(seedArtist);
  const seedAllowClassical = Array.isArray(seedClusters) && seedClusters.includes('CLASSICAL_JAZZ');
  const seedIsComedy = COMEDY_ARTISTS.has(seedPrimary)
    || seedClusters.includes('COMEDY')
    || COMEDY_TAGS_REGEX.test(seedTitle || '')
    || COMEDY_TAGS_REGEX.test(seed.genre || '')
    || (artistTagCache.has(seedPrimary) && (artistTagCache.get(seedPrimary) || []).some((tag) => COMEDY_TAGS_REGEX.test(tag)));
  const seedIsItalianSatire = seedClusters.includes('ITALIAN_SATIRE') || (isItalian && seedIsComedy);

  const seedIsBrat = HYPERPOP_BRAT_ARTISTS.has(seedPrimary) || seedClusters.includes('HYPERPOP_BRAT');
  const seedIsChildren = CHILDREN_CARTOON_ARTISTS.has(seedPrimary) || CHILDREN_TAGS_REGEX.test(seedTitle || '');

  const getDiscCandClusters = (artPrim) => {
    if (dynamicArtistClusters.has(artPrim)) {
      const dc = dynamicArtistClusters.get(artPrim);
      return Array.isArray(dc) ? dc : [dc];
    }
    if (ARTIST_STYLE_CLUSTERS[artPrim]) return [ARTIST_STYLE_CLUSTERS[artPrim]];
    if (artistTagCache.has(artPrim)) return getGenreClusters(artistTagCache.get(artPrim));
    return [];
  };

  // Method 0: Direct Deezer Track/Artist Radio candidates (authentic 320k streaming IDs + high-res covers)
  if (deezerData && Array.isArray(deezerData.discoveryCandidates) && deezerData.discoveryCandidates.length > 0) {
    const validDeezer = deezerData.discoveryCandidates.filter((c) => {
      if (usedIds && usedIds.has(c.id)) return false;
      const cPrimary = getPrimaryArtist(c.artist);
      if (!cPrimary) return false;
      if (!canArtistPlayAtSlot(c.artist, currentSlot, minPeerDelta, lastPlayedAtSlot, seedPrimary)) return false;
      if (cPrimary === seedPrimary) {
        if ((discoveryArtistUsage.get(seedPrimary) || 0) >= 2) return false;
      } else {
        if ((discoveryArtistUsage.get(cPrimary) || 0) >= 1) return false;
      }
      const sig = `${cPrimary}:${normalizeText(c.title)}`;
      if (nasSignatures.has(sig)) return false;
      if (
        getNegativePenalty(sig, cleanClientUser) > 0 ||
        getNegativePenalty(String(c.id), cleanClientUser) > 0 ||
        (cPrimary !== seedPrimary && getNegativePenalty(cPrimary, cleanClientUser) > 0)
      ) {
        return false;
      }
      if (isSeasonalOrJunkTrack({ id: c.id, title: c.title, artist: c.artist, duration: c.duration || 210 }, seedFlags)) return false;

      const cClusters = getDiscCandClusters(cPrimary);
      // Symmetric Language & Cultural Continuity
      if (isItalian) {
        const isKnownForeign = /weird al|spongebob|brendon small|lonely island|yung gravy|slipknot|cannibal corpse/i.test(c.artist || '');
        if (isKnownForeign) return false;
        if (!isStrictlyAllowedInItalianQuarantine(c.artist, seedPrimary)) return false;
      } else if (!seedAllowClassical) {
        const isCandItalian = isItalianArtistName(c.artist) || cClusters.some((cl) => /^(ITALIAN_|MEDITERRANEAN_FUNK_CANTAUTORI)/.test(cl));
        if (isCandItalian) return false;
      }

      // Spotify Micro-Cluster Gatekeeper
      if (seedClusters && seedClusters.length > 0 && cClusters && cClusters.length > 0) {
        const compat = calculateGenreCompatibility(seedClusters, cClusters);
        if (compat < 0.45) return false;
      }

      // Asymmetric Comedy Quarantine: Serious playlists never get comedy; comedy playlists can flow into pop/rap
      const isCandComedy = COMEDY_ARTISTS.has(cPrimary) || COMEDY_TAGS_REGEX.test(c.title || '');
      if (!seedIsComedy && isCandComedy) return false;

      // Italian Satire Guard (separate from Global English Comedy!)
      if (seedIsItalianSatire) {
        if (/ballata|lento|triste|malinconia|pioggia|addio/i.test(c.title || '')) return false;
        if (c.bpm && c.bpm < 95) return false;
        if (/\b(tarentelle|tarantella|pizzica|caddhipulina|calabrisella|mazurka|polka|live\s+\d{4})\b/i.test(c.title || '') ||
            /\b(mimmo cavallaro|antonio castrignano|antonio castrignanò|gianni)\b/i.test(cPrimary)) {
          return false;
        }
        const isAllowedForSatire =
          COMEDY_ARTISTS.has(cPrimary) ||
          ARTIST_STYLE_CLUSTERS[cPrimary] === 'ITALIAN_SATIRE' ||
          ARTIST_STYLE_CLUSTERS[cPrimary] === 'ITALIAN_RAP_TRAP' ||
          /tonypitony|zalone|fuckyourclique|squallor|de andreis|fibra|caparezza|articolo 31|jovanotti|883|negramaro|ranieri|rovazzi|elio|carra/i.test(cPrimary) ||
          Boolean(effProfile?.artistAffinities?.[cPrimary]);
        if (!isAllowedForSatire) return false;
      } else if (seedIsComedy) {
        // Global English comedy guard: avoid bleak slow dirges
        if (c.bpm && c.bpm < 80) return false;
      }

      // Children & Extreme Metal Protection
      const isCandChildren = CHILDREN_CARTOON_ARTISTS.has(normalizeText(c.artist)) || CHILDREN_TAGS_REGEX.test(c.title || '');
      if (!seedIsChildren && isCandChildren) return false;
      if (seedEnergy < 0.65 && (HEAVY_EXTREME_METAL_REGEX.test(c.title || '') || (c.bpm && c.bpm > 185))) return false;

      // Strict Brat Quarantine
      const isCandBrat = HYPERPOP_BRAT_ARTISTS.has(cPrimary);
      if (seedIsBrat && !isCandBrat && !seedClusters.includes('ELECTRONIC') && !seedClusters.includes('POP')) return false;
      if (!seedIsBrat && isCandBrat) {
        if (seedIsComedy || !seedClusters.includes('ELECTRONIC')) return false;
      }

      // Blocco varianti (Instrumental) e (Acappella)
      if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(c.title || '')) return false;

      // Filtro Spoken Word / Album Outro quando seed Energy > 0.60
      if (seedEnergy > 0.60 && SPOKEN_OUTRO_REGEX.test(c.title || '')) return false;

      return true;
    });

    if (validDeezer.length > 0) {
      const freshDeezer = validDeezer.filter((c) => {
        const cPrimary = getPrimaryArtist(c.artist);
        return (discoveryArtistUsage.get(cPrimary) || 0) < (cPrimary === seedPrimary ? 2 : 1);
      });
      const pool = freshDeezer.length > 0 ? freshDeezer : validDeezer;
      // Sort pool prioritizing match score and rank + slight random jitter
      const sortedPool = [...pool].sort((a, b) => {
        const scoreA = (a.match || 0.8) + (a.rank ? (a.rank / 1000000) * 0.1 : 0) + (Math.random() * 0.15);
        const scoreB = (b.match || 0.8) + (b.rank ? (b.rank / 1000000) * 0.1 : 0) + (Math.random() * 0.15);
        return scoreB - scoreA;
      });
      const picked = sortedPool[0];
      if (picked) {
        return picked;
      }
    }
  }

  // Method 1: Pick from Last.fm's discovery candidates (budget-capped to avoid mobile timeouts)
  if (httpBudget.remaining > 0 && lastFmData && Array.isArray(lastFmData.discoveryCandidates) && lastFmData.discoveryCandidates.length > 0) {
    const validCandidates = lastFmData.discoveryCandidates.filter((c) => {
      const cPrimary = getPrimaryArtist(c.artist);
      if (!cPrimary) return false;
      if (!canArtistPlayAtSlot(c.artist, currentSlot, minPeerDelta, lastPlayedAtSlot, seedPrimary)) return false;
      if (cPrimary === seedPrimary) {
        if ((discoveryArtistUsage.get(seedPrimary) || 0) >= 2) return false;
      } else {
        if ((discoveryArtistUsage.get(cPrimary) || 0) >= 1) return false;
      }
      const cClusters = getDiscCandClusters(cPrimary);
      if (isItalian) {
        if (!isStrictlyAllowedInItalianQuarantine(c.artist, seedPrimary)) return false;
      } else if (!seedAllowClassical) {
        const isCandItalian = isItalianArtistName(c.artist) || cClusters.some((cl) => /^(ITALIAN_|MEDITERRANEAN_FUNK_CANTAUTORI)/.test(cl));
        if (isCandItalian) return false;
      }
      const sig = `${cPrimary}:${normalizeText(c.title)}`;
      if (nasSignatures.has(sig)) return false;
      if (getNegativePenalty(sig, cleanClientUser) > 0 || (cPrimary !== seedPrimary && getNegativePenalty(cPrimary, cleanClientUser) > 0)) return false;
      if (isSeasonalOrJunkTrack({ id: 'cand', title: c.title, artist: c.artist, duration: 210 }, seedFlags)) return false;

      // Spotify Micro-Cluster Gatekeeper
      if (seedClusters && seedClusters.length > 0 && cClusters && cClusters.length > 0) {
        const compat = calculateGenreCompatibility(seedClusters, cClusters);
        if (compat < 0.50) return false;
      }

      // Asymmetric Comedy Quarantine: Serious playlists never get comedy; comedy playlists can flow into pop/rap
      const isCandComedy = COMEDY_ARTISTS.has(cPrimary) || COMEDY_TAGS_REGEX.test(c.title || '');
      if (!seedIsComedy && isCandComedy) return false;

      // Italian Satire Guard (separate from Global English Comedy)
      if (seedIsItalianSatire) {
        if (/ballata|lento|triste|malinconia|pioggia|addio/i.test(c.title || '')) return false;
        if (c.bpm && c.bpm < 95) return false;
        if (/\b(tarentelle|tarantella|pizzica|caddhipulina|calabrisella|mazurka|polka|live\s+\d{4})\b/i.test(c.title || '') ||
            /\b(mimmo cavallaro|antonio castrignano|antonio castrignanò|gianni)\b/i.test(cPrimary)) {
          return false;
        }
        const isAllowedForSatire =
          COMEDY_ARTISTS.has(cPrimary) ||
          ARTIST_STYLE_CLUSTERS[cPrimary] === 'ITALIAN_SATIRE' ||
          ARTIST_STYLE_CLUSTERS[cPrimary] === 'ITALIAN_RAP_TRAP' ||
          /tonypitony|zalone|fuckyourclique|squallor|de andreis|fibra|caparezza|articolo 31|jovanotti|883|negramaro|ranieri|rovazzi|elio|carra/i.test(cPrimary) ||
          Boolean(effProfile?.artistAffinities?.[cPrimary]);
        if (!isAllowedForSatire) return false;
      } else if (seedIsComedy) {
        if (c.bpm && c.bpm < 80) return false;
      }

      // Children & Extreme Metal Protection
      const isCandChildren = CHILDREN_CARTOON_ARTISTS.has(normalizeText(c.artist)) || CHILDREN_TAGS_REGEX.test(c.title || '');
      if (!seedIsChildren && isCandChildren) return false;
      if (seedEnergy < 0.65 && (HEAVY_EXTREME_METAL_REGEX.test(c.title || '') || (c.bpm && c.bpm > 185))) return false;

      // Strict Brat Quarantine
      const isCandBrat = HYPERPOP_BRAT_ARTISTS.has(cPrimary);
      if (seedIsBrat && !isCandBrat && !seedClusters.includes('ELECTRONIC') && !seedClusters.includes('POP')) return false;
      if (!seedIsBrat && isCandBrat && !seedClusters.includes('HYPERPOP_BRAT') && !seedClusters.includes('ELECTRONIC') && !seedClusters.includes('POP')) return false;

      // Blocco varianti (Instrumental) e (Acappella)
      if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(c.title || '')) return false;

      // Filtro Spoken Word / Album Outro quando seed Energy > 0.60
      if (seedEnergy > 0.60 && SPOKEN_OUTRO_REGEX.test(c.title || '')) return false;

      return true;
    });

    if (validCandidates.length > 0) {
      const freshPool = validCandidates.filter((c) => {
        const cPrimary = getPrimaryArtist(c.artist);
        return (discoveryArtistUsage.get(cPrimary) || 0) < 1;
      });
      const pool = freshPool.length > 0 ? freshPool : validCandidates;

      const shuffledCandidates = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(2, httpBudget.remaining));
      for (const picked of shuffledCandidates) {
        if (httpBudget.remaining <= 0) break;
        httpBudget.remaining--;
        try {
          const deezerTrack = await resolveDeezerDiscoveryTrack(picked.artist, picked.title);
          if (deezerTrack) {
            return deezerTrack;
          }
          const mbTrack = await fetchMusicBrainzRecordingWithCover(picked.artist, picked.title);
          if (mbTrack && mbTrack.mbid) {
            if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(mbTrack.title || '')) continue;
            if (seedEnergy > 0.60 && SPOKEN_OUTRO_REGEX.test(mbTrack.title || '')) continue;
            return {
              id: `mb-${mbTrack.mbid}`,
              title: mbTrack.title,
              artist: mbTrack.artist,
              album: mbTrack.album || 'Discovery Mix',
              duration: mbTrack.duration || 210,
              coverArt: mbTrack.coverUrl ? `external-${encodeURIComponent(mbTrack.coverUrl)}` : undefined,
              contentType: 'audio/mpeg',
              suffix: 'mp3',
              year: mbTrack.year,
              isDiscovery: true,
            };
          }
        } catch {}
      }
    }
  }

  // Method 2: Open MusicBrainz + Cover Art Archive search fallback (zero iTunes/Apple, budget-capped)
  if (httpBudget.remaining <= 0) return null;
  httpBudget.remaining--;
  try {
    const rawGenre = (seed.genre || '').split(/[\/,;&]/)[0].trim();
    const isGeneric = ['music', 'people & blogs', 'entertainment', 'gaming', 'pop', 'rock'].includes(normalizeText(rawGenre));
    const searchSeedArt = getSearchArtistName(seedArtist) || seedPrimary;
    const leadC = seedClusters[0] || '';
    const DISCOVERY_CLUSTER_HINTS = {
      KPOP: 'k-pop',
      ALT_DARK_POP: 'alternative pop',
      HYPERPOP_BRAT: 'hyperpop',
      ROCK_METAL: 'alternative metal',
      MEDITERRANEAN_FUNK_CANTAUTORI: 'cantautori',
    };
    let mbQuery;
    if (seedIsItalianSatire) {
      mbQuery = `tag:"satire" OR tag:"italian"`;
    } else if (seedIsComedy) {
      mbQuery = `tag:"comedy"`;
    } else if (seedIsBrat) {
      mbQuery = `tag:"hyperpop"`;
    } else if (DISCOVERY_CLUSTER_HINTS[leadC]) {
      mbQuery = `tag:"${DISCOVERY_CLUSTER_HINTS[leadC]}"`;
    } else if (!isGeneric && rawGenre.length > 2) {
      mbQuery = `tag:"${rawGenre}"`;
    } else if (searchSeedArt) {
      mbQuery = `artist:"${searchSeedArt}"`;
    } else {
      mbQuery = 'tag:"pop"';
    }

    const mbRes = await enqueueServerMusicBrainz(async () => {
      const url = `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(mbQuery)}&limit=20&fmt=json`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': MB_USER_AGENT },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return null;
      return res.json();
    });

    const recordings = Array.isArray(mbRes?.recordings) ? mbRes.recordings : [];
    const normSeedTitle = normalizeText(seedTitle);
    const normSeedArtist = normalizeText(seedArtist);

    const candidates = recordings.filter((r) => {
      if (!r || !r.id || !r.title) return false;
      const creditArt = Array.isArray(r['artist-credit'])
        ? r['artist-credit'].map((c) => c?.name || c?.artist?.name || '').filter(Boolean).join(', ')
        : '';
      if (!creditArt) return false;
      const rTit = normalizeText(r.title || '');
      const rArt = normalizeText(creditArt);
      const rPrimary = getPrimaryArtist(creditArt);
      if (!rTit || !rArt || !rPrimary) return false;
      if (rTit === normSeedTitle) return false;
      if (rArt === normSeedArtist || rPrimary === seedPrimary) return false;
      if (rArt.includes(seedPrimary) || rTit.includes(seedPrimary)) return false;
      if (rTit.includes('interview') || rTit.includes('commentary') || rTit.includes('podcast')) return false;

      const recTagStr = Array.isArray(r.tags) ? r.tags.map((t) => t?.name || '').join(' ') : '';
      const isCandComedy = COMEDY_ARTISTS.has(rPrimary) || COMEDY_TAGS_REGEX.test(rTit) || COMEDY_TAGS_REGEX.test(recTagStr);
      if (!seedIsComedy && isCandComedy) return false;
      if (isItalian) {
        if (!isStrictlyAllowedInItalianQuarantine(creditArt, seedPrimary)) return false;
      } else if (!seedAllowClassical) {
        const rClusters = getDiscCandClusters(rPrimary);
        if (isItalianArtistName(creditArt) || rClusters.some((cl) => /^(ITALIAN_|MEDITERRANEAN_FUNK_CANTAUTORI)/.test(cl))) return false;
      }

      const isCandChildren = CHILDREN_CARTOON_ARTISTS.has(rArt) || CHILDREN_TAGS_REGEX.test(rTit);
      if (!seedIsChildren && isCandChildren) return false;

      const isCandBrat = HYPERPOP_BRAT_ARTISTS.has(rPrimary);
      if (seedIsBrat && !isCandBrat && !seedClusters.includes('ELECTRONIC') && !seedClusters.includes('POP')) return false;
      if (!seedIsBrat && isCandBrat && !seedClusters.includes('HYPERPOP_BRAT') && !seedClusters.includes('ELECTRONIC') && !seedClusters.includes('POP')) return false;

      if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(r.title || '')) return false;
      if (seedEnergy > 0.60 && SPOKEN_OUTRO_REGEX.test(r.title || '')) return false;

      const candClusters = getGenreClusters(recTagStr);
      if (seedClusters.length > 0 && candClusters.length > 0) {
        if (calculateGenreCompatibility(seedClusters, candClusters) < 0.25) return false;
      }

      if (isSeasonalOrJunkTrack({ id: 'cand', title: r.title, artist: creditArt, duration: (r.length || 0) / 1000 }, seedFlags)) {
        return false;
      }

      const sig = `${rPrimary}:${rTit}`;
      if (nasSignatures.has(sig)) return false;
      if (
        getNegativePenalty(sig, cleanClientUser) > 0 ||
        getNegativePenalty(`mb-${r.id}`, cleanClientUser) > 0 ||
        getNegativePenalty(rPrimary, cleanClientUser) > 0
      ) {
        return false;
      }

      return true;
    });

    if (candidates.length === 0) return null;

    const picked = candidates[Math.floor(Math.random() * Math.min(candidates.length, 12))];
    const pickedArtist = Array.isArray(picked['artist-credit'])
      ? picked['artist-credit'].map((c) => c?.name || c?.artist?.name || '').filter(Boolean).join(', ')
      : 'Artista scoperto';
    const pickedTitle = String(picked.title || 'Senza titolo');

    // Resolve streamable track first if proxy is configured, otherwise enrich with Cover Art Archive + local cache
    const deezerTrack = await resolveDeezerDiscoveryTrack(pickedArtist, pickedTitle);
    if (deezerTrack) {
      return deezerTrack;
    }

    const mbEnriched = await fetchMusicBrainzRecordingWithCover(pickedArtist, pickedTitle);
    const firstRel = Array.isArray(picked.releases) ? picked.releases[0] : null;
    const rgId = firstRel?.['release-group']?.id || '';
    const relDate = firstRel?.date || picked['first-release-date'] || '';
    const fallbackCover = mbEnriched?.coverUrl
      || (rgId ? `https://coverartarchive.org/release-group/${encodeURIComponent(rgId)}/front-500` : '');

    return {
      id: `mb-${mbEnriched?.mbid || picked.id}`,
      title: mbEnriched?.title || pickedTitle,
      artist: mbEnriched?.artist || pickedArtist,
      album: mbEnriched?.album || firstRel?.title || 'Discovery Mix',
      duration: mbEnriched?.duration || Math.round((Number(picked.length) || 210000) / 1000),
      coverArt: fallbackCover ? `external-${encodeURIComponent(fallbackCover)}` : undefined,
      contentType: 'audio/mpeg',
      suffix: 'mp3',
      year: mbEnriched?.year || (/^\d{4}/.test(relDate) ? parseInt(relDate.slice(0, 4), 10) : undefined),
      isDiscovery: true,
    };
  } catch (err) {
    console.warn('[Taktis Engine] Discovery track fetch error:', err.message);
    return null;
  }
}

// -------------------------------------------------------------
// AUTOPLAY QUEUE GENERATOR (Spotify 2.0 Markov Trajectory Engine)
// -------------------------------------------------------------
function warmDiscoveryCacheInBackground(seedSong) {
  if (!seedSong || !seedSong.artist || !seedSong.title || !discoveryCache) return;
  setImmediate(async () => {
    try {
      const seedPrimary = getPrimaryArtist(seedSong.artist || '');
      const cachedTags = artistTagCache.get(seedPrimary) || [];
      const seedClusters = getGenreClusters(cachedTags);
      const seedIsItalian = detectSceneLanguage(seedSong, seedClusters) === 'LANG_IT';
      const seedIsHoliday = HOLIDAY_SPAM_REGEX.test(seedSong.title || '') || HOLIDAY_SPAM_REGEX.test(seedSong.album || '') || HOLIDAY_SPAM_REGEX.test(seedSong.genre || '') || seedClusters.includes('HOLIDAY');
      const deezerData = await fetchDeezerRadio(seedSong.artist, seedSong.title, seedIsItalian, seedClusters, { allowHoliday: seedIsHoliday });
      const candidates = (Array.isArray(deezerData?.discoveryCandidates) ? deezerData.discoveryCandidates : [])
        .filter((c) => c && c.source !== 'deezer-search-fallback' && !DEEZER_JUNK_FALLBACK_RE.test(`${c.artist || ''} ${c.title || ''} ${c.album || ''}`))
        .slice(0, 4);
      if (candidates.length === 0) return;
      const cat = ensureTrackCataloger();
      for (const c of candidates) {
        if (!c || !c.artist || !c.title) continue;
        const p = cat ? cat.getPassport({ artist: c.artist, title: c.title, genre: (c.genres || [])[0] || '' }) : null;
        const rawId = Buffer.from(`${c.artist}::${c.title}`).toString('base64url').slice(0, 24);
        discoveryCache.put({
          id: `ext-deezer-bg-${rawId}`,
          title: c.title,
          artist: c.artist,
          album: c.album || 'Discovery Mix',
          duration: c.duration || 210,
          year: c.year || undefined,
          bpm: c.bpm || undefined,
          genres: p?.genres,
          scene: p?.scene || 'global',
          source: c.source || 'deezer-radio',
          genre: (c.genres || []).join(', '),
          isDiscovery: true,
        });
      }
    } catch {}
  });
}

async function generateAutoplayQueue(seedSong, count = 10, excludeIds = new Set(), enableDiscovery = true, recentHistory = [], trajectoryMode = 'balanced', clientUser = '', discoveryContext = {}, anchorSeedSong = null, options = {}) {
  if (nasTracks.length === 0) {
    await syncNasTracks();
  }

  const isDeepVault = trajectoryMode === 'deep_vault';
  const isExplorer = trajectoryMode === 'explorer';

  // Multi-User Profile Isolation:
  // If client provides a username that is NOT the admin/Last.fm owner, keep profile pristine & neutral!
  const cleanClientUser = sanitizeUsername(clientUser);
  const activeUserProfile = getUserTasteProfile(clientUser);
  const anchorWeight = isExplorer ? 0.25 : (isDeepVault ? 0.75 : 0.50);
  const discoveryRatio = isExplorer ? 2 : 3;
  if (isDeepVault) {
    enableDiscovery = false;
  }


  const seedPrimary = getPrimaryArtist(seedSong.artist || '');
  const seedTitle = seedSong.title || '';
  const normalizeTrackSignatureTitle = (titleStr, artistStr) => {
    let t = String(titleStr || '').trim();
    const pArt = getPrimaryArtist(artistStr || '');
    if (pArt && t.toLowerCase().startsWith(`${pArt} - `)) {
      t = t.slice(pArt.length + 3).trim();
    }
    t = t
      .replace(/\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio)|audio|lyric(?:s|\s*video)?|hd|4k|visualizer|hq)\s*[\)\]]/gi, '')
      .trim();
    return normalizeText(t);
  };
  const seedIsInstrumental = /\binstrumental\b/i.test(seedTitle);
  const VARIANT_JUNK_REGEX = /\b(instrumental|acappella|acapella|karaoke|rehearsal|demo version|commentary)\b/i;
  const SPOKEN_OUTRO_REGEX = /\b(spoken\s*word|monologue|poem|poetry|outro|speech|interlude|prelude|prologue|epilogue|phantom regret)\b/i;

  const BROAD_MACRO_CLUSTERS = new Set(['POP', 'ELECTRONIC', 'ROCK', 'ROCK_METAL', 'HIP_HOP', 'HIPHOP_RNB', 'RAP', 'INDIE', 'INDIE_FOLK']);
  const GENERIC_ID3_GENRES = new Set(['music', 'people & blogs', 'entertainment', 'gaming', 'unknown', 'various', 'pop', '']);

  const withCap = (p, ms, fallback) =>
    Promise.race([
      Promise.resolve(p).catch(() => fallback),
      new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
    ]);

  // 1. Authoritative seed genre clusters (instant cache hit or bounded <= 300ms)
  const cachedSeedTags = artistTagCache.get(seedPrimary);
  let seedClusters = Array.isArray(cachedSeedTags) && cachedSeedTags.length > 0
    ? getGenreClusters(cachedSeedTags)
    : await withCap(getArtistGenreClusters(seedSong.artist, seedSong.genre), 300, []);
  const seedTrackTagsPromise = fetchTrackTopTags(seedSong.artist, seedSong.title);
  const rawSeedGenreNorm = normalizeText(seedSong.genre || '');
  const seedGenreClusters = GENERIC_ID3_GENRES.has(rawSeedGenreNorm) ? [] : getGenreClusters(seedSong.genre || '');
  for (const gc of seedGenreClusters) {
    if (seedClusters.length === 0 || (COMPATIBILITY[seedClusters[0]]?.[gc] ?? 0.15) >= 0.45) {
      if (!seedClusters.includes(gc)) seedClusters.push(gc);
    }
  }
  const seedIsComedy = COMEDY_ARTISTS.has(seedPrimary)
    || seedClusters.includes('COMEDY')
    || COMEDY_TAGS_REGEX.test(seedTitle)
    || COMEDY_TAGS_REGEX.test(seedSong.genre || '')
    || (artistTagCache.has(seedPrimary) && (artistTagCache.get(seedPrimary) || []).some((tag) => COMEDY_TAGS_REGEX.test(tag)));

  const seedIsBrat = HYPERPOP_BRAT_ARTISTS.has(seedPrimary) || seedClusters.includes('HYPERPOP_BRAT');
  const seedIsChildren = CHILDREN_CARTOON_ARTISTS.has(seedPrimary) || CHILDREN_TAGS_REGEX.test(seedTitle);
  const seedSceneLang = detectSceneLanguage(seedSong, seedClusters);
  const seedIsItalian = seedSceneLang === 'LANG_IT';
  const seedIsItalianSatire = seedClusters.includes('ITALIAN_SATIRE') || (seedIsItalian && seedIsComedy);
  const seedIsHoliday = HOLIDAY_SPAM_REGEX.test(seedTitle) || HOLIDAY_SPAM_REGEX.test(seedSong.album || '') || HOLIDAY_SPAM_REGEX.test(seedSong.genre || '') || seedClusters.includes('HOLIDAY');
  const seedIsTribute = TRIBUTE_SPAM_REGEX.test(seedTitle) || TRIBUTE_SPAM_REGEX.test(seedSong.album || '') || /\btribute\b/i.test(seedSong.artist || '');
  const seedIsCyrillic = CYRILLIC_SCRIPT_REGEX.test(seedTitle) || CYRILLIC_SCRIPT_REGEX.test(seedSong.artist || '');
  const seedFlags = { allowHoliday: seedIsHoliday, allowTribute: seedIsTribute, allowCyrillic: seedIsCyrillic };

  // 2. Collaborative filtering graph + Seed Passport IN PARALLEL (even tighter caps when Discovery is OFF)
  const cat = ensureTrackCataloger();
  const netCap = enableDiscovery ? 1900 : 350;
  const [lastFmData, deezerDataInitial, seedTrackTags, activeDeezerCooc, seedPassportPrefetched] = await Promise.all([
    withCap(fetchLastFmSimilar(seedSong.artist, seedSong.title, seedClusters), enableDiscovery ? 900 : 260, { artists: new Map(), tracks: new Map() }),
    withCap(fetchDeezerRadio(seedSong.artist, seedSong.title, seedIsItalian, seedClusters, seedFlags), netCap, null),
    withCap(seedTrackTagsPromise, enableDiscovery ? 650 : 250, []),
    withCap(getDeezerPlaylistCooccurrence(seedSong.artist, seedIsItalian), enableDiscovery ? 700 : 250, {}),
    cat ? withCap(cat.ensureSeedPassport(seedSong), 750, null) : Promise.resolve(null),
  ]);
  let deezerData = deezerDataInitial;

  const mergeSeedSubClusters = (candidateClusters) => {
    if (!Array.isArray(candidateClusters) || candidateClusters.length === 0) return;
    if (seedClusters.length === 0 || (BROAD_MACRO_CLUSTERS.has(seedClusters[0]) && !BROAD_MACRO_CLUSTERS.has(candidateClusters[0]))) {
      seedClusters = [...new Set([...candidateClusters, ...seedClusters])];
    } else {
      const lead = seedClusters[0];
      const compatibleAdditions = candidateClusters.filter((c) => {
        if (seedClusters.includes(c)) return false;
        if (!BROAD_MACRO_CLUSTERS.has(lead) && BROAD_MACRO_CLUSTERS.has(c)) return false;
        return (COMPATIBILITY[lead]?.[c] ?? 0.15) >= 0.55;
      });
      seedClusters = [...seedClusters, ...compatibleAdditions];
    }
  };

  if (Array.isArray(seedTrackTags) && seedTrackTags.length > 0) {
    mergeSeedSubClusters(getGenreClusters(seedTrackTags));
  }
  const seedPassportScene = String(seedPassportPrefetched?.scene || '').toLowerCase();
  if (seedPassportScene === 'kpop' && !seedClusters.includes('KPOP')) seedClusters.unshift('KPOP');
  if (seedPassportScene === 'latin' && !seedClusters.includes('LATIN')) seedClusters.unshift('LATIN');
  // Small-scene Discovery resilience: when k-pop/latin external fetch is empty, timed out
  // or too thin to backfill the queue, perform exactly one retry with a widened same-scene query.
  const isEnglishBridgeLatinSeed =
    seedPassportScene === 'latin' &&
    String(seedPassportPrefetched?.vocalLanguage || '').toLowerCase() === 'en' &&
    (seedPassportPrefetched?.genres || []).some((g) => ['dance-pop', 'mainstream-pop', 'electropop', 'synth-pop', 'disco-pop', 'pop-rock', 'club-pop'].includes(g));
  const smallSceneCluster = seedClusters.includes('KPOP') || seedPassportScene === 'kpop'
    ? 'KPOP'
    : (!isEnglishBridgeLatinSeed && (seedClusters.includes('LATIN') || seedSceneLang === 'LANG_ES' || seedPassportScene === 'latin') ? 'LATIN' : null);
  const initialDiscCount = Array.isArray(deezerData?.discoveryCandidates) ? deezerData.discoveryCandidates.length : 0;
  const smallSceneDiscoveryRetry = enableDiscovery && Boolean(smallSceneCluster) && initialDiscCount < 12;
  if (smallSceneDiscoveryRetry) {
    const retryData = await withCap(
      fetchDeezerRadio(seedSong.artist, seedSong.title, seedIsItalian, seedClusters, seedFlags, { widenFallback: true, sceneCluster: smallSceneCluster }),
      2200,
      null
    );
    if (retryData && Array.isArray(retryData.discoveryCandidates) && retryData.discoveryCandidates.length > 0) {
      const existingCandidates = Array.isArray(deezerData?.discoveryCandidates) ? deezerData.discoveryCandidates : [];
      const seenCandidateIds = new Set(existingCandidates.map((c) => String(c.id)));
      const mergedCandidates = [
        ...existingCandidates,
        ...retryData.discoveryCandidates.filter((c) => !seenCandidateIds.has(String(c.id))),
      ];
      deezerData = {
        ...(deezerData || {}),
        ...retryData,
        discoveryCandidates: mergedCandidates,
        seedGenres: (retryData.seedGenres && retryData.seedGenres.length > 0) ? retryData.seedGenres : (deezerData?.seedGenres || []),
      };
    }
  }
  if (Array.isArray(deezerData?.seedGenres) && deezerData.seedGenres.length > 0) {
    const dzClusters = getGenreClusters(deezerData.seedGenres);
    const nonGenericDz = dzClusters.filter((c) => c !== 'POP');
    mergeSeedSubClusters(nonGenericDz.length > 0 ? nonGenericDz : dzClusters);
  }
  if (seedClusters.length === 0 && seedSong.genre) {
    mergeSeedSubClusters(getGenreClusters(seedSong.genre));
  }

  // Deezer Related-Artist Label Propagation + Spanish/Latin auto-promotion when seed only has generic Pop/empty cluster
  if (seedClusters.length === 0 || seedClusters[0] === 'POP' || seedClusters[0] === 'INDIE_FOLK') {
    if (seedSceneLang === 'LANG_ES') {
      seedClusters = ['LATIN', ...seedClusters.filter((c) => c !== 'LATIN')];
    } else if (deezerData?.artists && deezerData.artists.size > 0) {
      const relVotes = new Map();
      let totalWeight = 0;
      for (const [rArt, rWeight] of deezerData.artists.entries()) {
        if (rArt === seedPrimary) continue;
        let rClusters = [];
        if (dynamicArtistClusters.has(rArt)) {
          const dc = dynamicArtistClusters.get(rArt);
          rClusters = Array.isArray(dc) ? dc : [dc];
        } else if (artistTagCache.has(rArt)) {
          rClusters = getGenreClusters(artistTagCache.get(rArt));
        }
        const leadR = rClusters[0];
        if (!leadR || leadR === 'POP') continue;
        relVotes.set(leadR, (relVotes.get(leadR) || 0) + rWeight);
        totalWeight += rWeight;
      }
      if (relVotes.size > 0) {
        const sortedVotes = [...relVotes.entries()].sort((a, b) => b[1] - a[1]);
        const [winnerCluster, winnerScore] = sortedVotes[0];
        if (winnerScore >= 1.2 && winnerScore / Math.max(totalWeight, 1e-6) >= 0.42) {
          seedClusters = [winnerCluster, ...seedClusters.filter((c) => c !== winnerCluster)];
        }
      }
    }
  }

  const enrichedSeedSong = {
    ...seedSong,
    bpm: seedSong.bpm || deezerData?.seedBpm,
    year: seedSong.year || deezerData?.seedYear,
  };
  const seedAcoustics = estimateTrackAcoustics(enrichedSeedSong, seedClusters);
  const seedEnergy = seedAcoustics.energy;

  const seedCombinedTags = [
    ...(Array.isArray(seedTrackTags) ? seedTrackTags : []),
    ...(Array.isArray(deezerData?.seedGenres) ? deezerData.seedGenres : []),
    ...(artistTagCache.get(seedPrimary) || []),
    ...(seedSong.genre ? [seedSong.genre] : []),
  ];

  // Merge Deezer affiliated artists and tracks into collaborative filtering pools
  if (deezerData && deezerData.artists) {
    for (const [dArt, dMatch] of deezerData.artists) {
      if (!lastFmData.artists.has(dArt) || lastFmData.artists.get(dArt) < dMatch) {
        lastFmData.artists.set(dArt, dMatch);
      }
    }
  }
  if (deezerData && deezerData.tracks) {
    for (const [dSig, dInfo] of deezerData.tracks) {
      if (!lastFmData.tracks.has(dSig)) {
        lastFmData.tracks.set(dSig, { match: dInfo.match, hop: 1, bpm: dInfo.bpm, rank: dInfo.rank });
      }
    }
  }

  // 2.5 Taktis Engine 3.0 — 3D Micro-Genre Matrix Walk Engine (Per-Track 4-Genre Passports)
  if (cat && nasTracks.length > 0) {
    try {
      const effCfg = engineConfig.getEffectiveConfig();
      const audioMuseSimMap = effCfg.audioMuseUrl
        ? await fetchAudioMuseSimilar({
            baseUrl: effCfg.audioMuseUrl,
            artist: seedSong.artist,
            title: seedSong.title,
            limit: 50,
            timeoutMs: 600,
          })
        : null;
      const matrixQueue = await generateMatrixQueue({
        seedSong,
        anchorSeedSong: anchorSeedSong || seedSong,
        anchorSeedId: options.anchorSeedId || null,
        isReplenish: Boolean(options.isReplenish || discoveryContext?.isReplenish),
        slotOffset: Number(options.slotOffset || discoveryContext?.slotOffset || 0) || 0,
        seedPassportPrefetched,
        count,
        excludeIds,
        enableDiscovery: enableDiscovery && Boolean(REMOTE_PROXY_URL || discoveryCache.getStats().entries > 0),
        recentHistory,
        trajectoryMode,
        clientUser: cleanClientUser,
        audioMuseSimMap,
        audioMuseWeight: effCfg.audioMuseWeight,
        nasTracks,
        cataloger: cat,
        lastFmData,
        deezerData,
        activeDeezerCooc,
        spotifyGraph,
        activeUserProfile,
        discoveryCache,
        discoveryGuard,
        discoveryContext: {
          ...discoveryContext,
          connectorConfigured: Boolean(REMOTE_PROXY_URL),
        },
        getNegativePenalty,
        fetchDiscoveryTrack,
        resolveDeezerDiscoveryTrack,
        isSeasonalOrJunkTrack,
        extractFeaturedArtists,
        normalizeText,
        getPrimaryArtist,
        normalizeArtistKey,
        seedClustersLegacy: seedClusters,
        seedFlags,
        includeDiagnostics: Boolean(options.includeDiagnostics),
        debugSeed: options.debugSeed ?? null,
        queueMode: options.queueMode || null,
        allowInfiniteDrift: options.allowInfiniteDrift === true,
        transitionScorer: typeof options.transitionScorer === 'function' ? options.transitionScorer : null,
      });
      if (Array.isArray(matrixQueue) && matrixQueue.length > 0) {
        return matrixQueue;
      }
    } catch (mErr) {
      console.warn('[Taktis Engine 3.0] Matrix engine fallback to v2:', mErr.message);
    }
  }

  // 3. Vectorize seed song (Song2Vec) — Legacy v2 fallback
  const seedVector = computeTrackEmbedding(enrichedSeedSong, seedClusters, lastFmData, enrichedSeedSong, activeUserProfile);

  // 4. Score & Vectorize compatible NAS candidates
  const candidatePool = [];
  const artistClustersMap = new Map();

  for (const t of nasTracks) {
    if (!t || !t.id || excludeIds.has(t.id)) continue;
    if (isSeasonalOrJunkTrack(t, seedFlags)) continue;

    const rawArtCheck = String(t.artist || '').trim().toLowerCase();
    if (!rawArtCheck || rawArtCheck === 'unknown' || rawArtCheck === '[unknown artist]' || rawArtCheck === 'unknown artist') {
      continue;
    }
    const rawPathCheck = String(t.path || '').toLowerCase();
    if (rawPathCheck.endsWith('.tmp') || rawPathCheck.includes('.flac.tmp')) continue;
    if (typeof t.duration === 'number' && t.duration > 0 && t.duration <= 15) continue;

    const rawTit = String(t.title || '');
    const candArt = getPrimaryArtist(t.artist || '');
    const candArtNorm = normalizeText(t.artist || '');
    const candTit = normalizeTrackSignatureTitle(t.title || '', t.artist || '');
    const candSig = `${candArt}:${candTit}`;

    if (
      getNegativePenalty(candSig, cleanClientUser) > 0 ||
      getNegativePenalty(String(t.id), cleanClientUser) > 0 ||
      (candArt !== seedPrimary && getNegativePenalty(candArt, cleanClientUser) > 0)
    ) {
      continue; // Strictly exclude disliked tracks (never ban seed artist itself when user explicitly plays it)
    }

    const hasExactTrackMatch = lastFmData && lastFmData.tracks.has(candSig);
    const isAffiliatedArtist = lastFmData && lastFmData.artists.has(candArt);

    const candTrackKey = `${normalizeText(getSearchArtistName(t.artist || '') || candArt)}:${normalizeText(String(t.title || '').replace(/\s*[\(\[].*?[\)\]]/g, '').trim())}`;
    const candTrackTags = trackTagCache.get(candTrackKey) || trackTagCache.get(candSig) || [];
    const candFeatTags = [];
    for (const fArt of extractFeaturedArtists(t.artist || '', rawTit)) {
      const ft = artistTagCache.get(fArt);
      if (Array.isArray(ft)) candFeatTags.push(...ft);
    }

    let candClusters = artistClustersMap.get(candArt) || [];
    if (candClusters.length === 0) {
      if (dynamicArtistClusters.has(candArt)) {
        const c = dynamicArtistClusters.get(candArt);
        candClusters = Array.isArray(c) ? c : [c];
      } else if (artistTagCache.has(candArt)) {
        candClusters = getGenreClusters(artistTagCache.get(candArt));
      } else {
        candClusters = getGenreClusters(t.genre || '');
      }
      artistClustersMap.set(candArt, candClusters);
    }
    const trackOwnClusters = getGenreClusters([...candTrackTags, ...candFeatTags, ...(t.genre ? [t.genre] : [])]);
    if (trackOwnClusters.length > 0) {
      const hasCuratedNonMacro = candClusters.length > 0 && !BROAD_MACRO_CLUSTERS.has(candClusters[0]);
      const merged = [...candClusters];
      for (const tc of trackOwnClusters) {
        if (hasCuratedNonMacro && BROAD_MACRO_CLUSTERS.has(tc)) continue;
        if (!merged.includes(tc)) merged.push(tc);
      }
      candClusters = merged;
    }

    const isCandComedy = COMEDY_ARTISTS.has(candArt)
      || COMEDY_ARTISTS.has(candArtNorm)
      || COMEDY_TAGS_REGEX.test(rawTit)
      || COMEDY_TAGS_REGEX.test(String(t.genre || ''))
      || (artistTagCache.has(candArt) && (artistTagCache.get(candArt) || []).some((tag) => COMEDY_TAGS_REGEX.test(tag)))
      || (artistTagCache.has(candArtNorm) && (artistTagCache.get(candArtNorm) || []).some((tag) => COMEDY_TAGS_REGEX.test(tag)))
      || candClusters.includes('COMEDY');

    const isCandBrat = HYPERPOP_BRAT_ARTISTS.has(candArtNorm) || candClusters.includes('HYPERPOP_BRAT');

    // Strict Children / Cartoon Protection: SpongeBob, etc. NEVER play unless seed is cartoon
    const isCandChildren = CHILDREN_CARTOON_ARTISTS.has(candArtNorm)
      || CHILDREN_TAGS_REGEX.test(rawTit)
      || (artistTagCache.has(candArtNorm) && (artistTagCache.get(candArtNorm) || []).some((t) => CHILDREN_TAGS_REGEX.test(t)));
    if (!seedIsChildren && isCandChildren) {
      continue;
    }

    // Strict Brat Anti-Drift: 100% Club / Electroclash / Brat Hyperpop
    if (seedIsBrat) {
      const isDirectBrat = isCandBrat || candClusters.includes('HYPERPOP_BRAT');
      if (!isDirectBrat) {
        // Only allow ELECTRONIC if BPM is club-ready (120-145) and energy >= 0.70
        if (!candClusters.includes('ELECTRONIC')) continue;
        const candAcoustics = estimateTrackAcoustics(t, candClusters);
        if (candAcoustics.energy < 0.70) continue;
        // Strictly ban commercial radio-pop, indie-rock and chill artists from Brat
        if (/empire of the sun|capital cities|vansire|boywithuke|oliver tree|clean bandit|lady gaga|zara larsson|tove lo|deee-lite/i.test(candArtNorm)) {
          continue;
        }
      }
      const rawGenre = String(t.genre || '').toLowerCase();
      if (/ukulele|acoustic|folk|indie folk|singer-songwriter|country|ballad/i.test(rawGenre) || /boywithuke/i.test(candArtNorm)) {
        continue;
      }
    }

    // Strict Italian Satire Guard (kept separate from Global English Comedy!)
    if (seedIsItalianSatire) {
      const candAcoustics = estimateTrackAcoustics(t, candClusters);
      if (candAcoustics.energy < 0.58) {
        continue;
      }
      if (/lento|triste|amore|ballata|pioggia/i.test(rawTit) && !/zalone|tonypitony/i.test(candArtNorm)) {
        continue;
      }
    } else if (seedIsComedy) {
      const candAcoustics = estimateTrackAcoustics(t, candClusters);
      if (candAcoustics.energy < 0.30) {
        continue;
      }
    }

    // Extreme Metal Protection from Pop / Ballads
    const isCandExtremeMetal = HEAVY_EXTREME_METAL_REGEX.test(rawTit)
      || HEAVY_EXTREME_METAL_REGEX.test(String(t.genre || ''))
      || (artistTagCache.has(candArtNorm) && (artistTagCache.get(candArtNorm) || []).some((t) => HEAVY_EXTREME_METAL_REGEX.test(t)));
    if (seedEnergy < 0.65 && isCandExtremeMetal) {
      continue; // Strictly reject Death Metal like Brendon Small on Pop/Acoustic seeds
    }

    // Symmetric Language & Cultural Quarantine (Italian <-> Global isolation)
    if (seedIsItalian) {
      if (!isStrictlyAllowedInItalianQuarantine(t.artist || candArt, seedPrimary)) {
        continue; // Strictly exclude non-Italian NAS tracks when seed is Italian!
      }
    } else if (!seedClusters.includes('CLASSICAL_JAZZ')) {
      const isCandItalianCluster = candClusters.some((c) => /^(ITALIAN_|MEDITERRANEAN_FUNK_CANTAUTORI)/.test(c));
      if (isCandItalianCluster || isItalianArtistName(t.artist || candArt)) {
        if (!(hasExactTrackMatch && calculateGenreCompatibility(seedClusters, candClusters) >= 0.70)) {
          continue; // Strictly isolate Italian catalog from non-Italian seeds (fixes Geolier/Zalone/Rovazzi/Sal Da Vinci leaks)
        }
      }
    }

    // Asymmetric Comedy Quarantine: Serious playlists NEVER get comedy; comedy/satire can transition to Pop/Rap/Rock
    if (!seedIsComedy && isCandComedy) {
      continue;
    }

    // Strict Brat Quarantine: Brat / Hyperpop NEVER mixes with comedy, acoustic folk, or metal
    if (seedIsBrat && !isCandBrat && !candClusters.includes('ELECTRONIC') && !candClusters.includes('POP')) {
      continue;
    }
    if (!seedIsBrat && isCandBrat && !seedClusters.includes('HYPERPOP_BRAT') && !seedClusters.includes('ELECTRONIC') && !seedClusters.includes('POP')) {
      continue;
    }

    // Blocco varianti (Instrumental) e (Acappella)
    if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(rawTit)) continue;

    // Filtro Spoken Word / Album Outro quando seed Energy > 0.60
    if (seedEnergy > 0.60 && (SPOKEN_OUTRO_REGEX.test(rawTit) || SPOKEN_OUTRO_REGEX.test(String(t.genre || '')))) {
      continue;
    }

    // UNIVERSAL GATEKEEPER (Spotify Reverse Engineering):
    // A candidate CANNOT enter purely on generic macro-compatibility (e.g. general Pop/Rap).
    // It MUST have a direct Graph Connection OR share the exact Micro-Cluster with the seed!
    const coocWeight = (spotifyGraph[seedPrimary] && spotifyGraph[seedPrimary][candArt]) || activeDeezerCooc[candArt] || 0;
    const isHop1DirectPeer = hasExactTrackMatch && (lastFmData.tracks.get(candSig)?.hop === 1) && ((lastFmData.tracks.get(candSig)?.match || 0) >= 0.70);
    const affMatch = (lastFmData && lastFmData.artists.get(candArt)) || 0;
    const genreCompat = (seedClusters.length > 0 && candClusters.length > 0) ? calculateGenreCompatibility(seedClusters, candClusters) : 0.5;
    const hasRichGraphSignals = (lastFmData && lastFmData.artists && lastFmData.artists.size >= 3);
    const hasStrongCooc = coocWeight >= 0.25 && genreCompat >= (hasRichGraphSignals ? 0.75 : 0.55);
    const hasStrongGraphLink = (hasStrongCooc || isHop1DirectPeer || affMatch >= 0.25 || hasExactTrackMatch) && genreCompat >= 0.25;
    const seedLeadCluster = seedClusters[0] || '';
    const sharesExactMicroCluster =
      seedClusters.length > 0 &&
      candClusters.includes(seedLeadCluster) &&
      !(hasRichGraphSignals && BROAD_MACRO_CLUSTERS.has(seedLeadCluster));
    const candTags = [
      ...candTrackTags,
      ...candFeatTags,
      ...(artistTagCache.get(candArt) || []),
      ...(t.genre ? [t.genre] : []),
    ];
    const tagNetSim = computeTagNetworkSimilarity(seedCombinedTags, candTags);

    const hasNetworkNeighbor =
      seedClusters.length > 0 &&
      !BROAD_MACRO_CLUSTERS.has(seedLeadCluster) &&
      genreCompat >= 0.65;
    const hasStrongTagNetMatch = tagNetSim >= 0.42 && genreCompat >= 0.35;

    if (!hasStrongGraphLink && !sharesExactMicroCluster && !hasNetworkNeighbor && !hasStrongTagNetMatch && candArt !== seedPrimary) {
      // Not strongly connected in graph nor in same micro-cluster/3D tag network: reject generic intruder!
      continue;
    }

    // Era consistency con Micro-Cluster Bridge: esenta brani dello stesso micro-cluster o ponte satira/comedy italiana
    const sharesMicroCluster = seedClusters.length > 0 && candClusters.includes(seedClusters[0]);
    const isComedyBridge = (seedIsComedy || seedClusters.includes('ITALIAN_SATIRE')) &&
      (candClusters.includes('ITALIAN_SATIRE') || candClusters.includes('COMEDY') || candClusters.includes('ITALIAN_RAP_TRAP') || candClusters.includes('ITALIAN_POP'));

    if (!sharesMicroCluster && !isComedyBridge && !isHop1DirectPeer && candArt !== seedPrimary && seedSong.year && seedSong.year > 1950) {
      const candYear = t.year && t.year > 1950 ? t.year : (t.original_year || 0);
      if (candYear > 1950 && Math.abs(seedSong.year - candYear) > 16) {
        continue;
      }
      if (candYear === 0) {
        const legacyArtists = ['britney spears', 'justin timberlake', 'backstreet boys', 'nsync', 'madonna', 'michael jackson'];
        if (legacyArtists.includes(candArt)) continue;
      }
    }

    const tVector = computeTrackEmbedding(t, candClusters, lastFmData, seedSong, activeUserProfile);
    const seedCosSim = vectorDotProduct(seedVector, tVector);

    // Quality floor: reject tracks with low vector affinity to seed
    if (seedCosSim < 0.30 && !hasExactTrackMatch && !isAffiliatedArtist) {
      continue;
    }

    candidatePool.push({
      song: t,
      vector: tVector,
      artist: candArt,
      titleNorm: candTit,
      seedCosSim,
      clusters: candClusters,
      tagNetSim,
    });
  }

  // 5. Markov Chain Trajectory Assembly (50% Anchor Seed + 50% Previous Track)
  const finalQueue = [];
  const usedIds = new Set(excludeIds);
  const usedSongSignatures = new Set();
  const seedTitNorm = normalizeTrackSignatureTitle(seedSong.title || '', seedSong.artist || '');

  if (seedPrimary && seedTitNorm) {
    usedSongSignatures.add(`${seedPrimary}:${seedTitNorm}`);
  }

  // Mappa unica per NAS + Discovery: artistKey -> ultimo slot (1-based) in cui ha suonato
  const lastPlayedAtSlot = new Map();
  lastPlayedAtSlot.set(normalizeArtistKey(seedPrimary), 0); // Il brano in riproduzione è allo slot 0

  const artistUsage = new Map();
  const discoveryArtistUsage = new Map();
  const maxPerArtist = (art) => {
    if (art === seedPrimary) return Math.min(8, Math.max(3, Math.floor(count / 6)));
    if (lastFmData && lastFmData.artists.has(art)) {
      const match = lastFmData.artists.get(art);
      if (match >= 0.50) return Math.min(6, Math.max(3, Math.floor(count / 6)));
      if (match >= 0.30) return Math.min(4, Math.max(2, Math.floor(count / 9)));
      return 2;
    }
    return Math.min(2, Math.max(1, Math.floor(count / 15)));
  };

  let previousVector = seedVector;
  if (Array.isArray(recentHistory) && recentHistory.length > 0) {
    for (let i = recentHistory.length - 1; i >= 0; i--) {
      const hTrack = nasTracks.find((t) => t.id === recentHistory[i]);
      if (hTrack) {
        const hArt = getPrimaryArtist(hTrack.artist || '');
        const hClusters = artistClustersMap.get(hArt) || [];
        previousVector = computeTrackEmbedding(hTrack, hClusters, lastFmData, seedSong, activeUserProfile);
        console.log(`[Taktis Engine] Initialized Markov trajectory from recent history track: ${hTrack.artist} - ${hTrack.title}`);
        break;
      }
    }
  }
  let nasTrackCounter = 0;
  let loopIterations = 0;
  const discoveryHttpBudget = { remaining: 4 };
  const uniqueNasArtists = new Set(candidatePool.map((c) => normalizeArtistKey(c.song.artist || c.artist))).size;
  const effectiveDiscoveryRatio = (uniqueNasArtists <= 8 && enableDiscovery) ? 1 : discoveryRatio;

  const getViableCandidatesForDelta = (testDelta, targetVector, currentSlot) => {
    const candidates = [];
    for (const item of candidatePool) {
      if (usedIds.has(item.song.id)) continue;
      const sig = `${item.artist}:${item.titleNorm}`;
      if (usedSongSignatures.has(sig)) continue;

      const artKey = normalizeArtistKey(item.song.artist || item.artist);
      if ((artistUsage.get(artKey) || 0) >= maxPerArtist(item.artist)) continue;

      // UNIVERSAL DELTA RULE (T=7 for Seed, Delta >= testDelta for Peers)
      if (!canArtistPlayAtSlot(item.song.artist || item.artist, currentSlot, testDelta, lastPlayedAtSlot, seedPrimary)) {
        continue;
      }

      const candFullArt = normalizeText(item.song.artist || '');
      const candFullTit = normalizeText(item.song.title || '');

      const sim = vectorDotProduct(targetVector, item.vector);
      const simClamped = Math.max(0, sim);
      const sim4 = Math.pow(simClamped, 4);

      // Acoustic energy delta guard
      const itemClusters = item.clusters || artistClustersMap.get(item.artist) || [];
      const candAcoustics = estimateTrackAcoustics(item.song, itemClusters);
      const energyDelta = Math.abs(seedEnergy - candAcoustics.energy);
      const isCandComedy = COMEDY_ARTISTS.has(candFullArt) || itemClusters.includes('COMEDY');

      let personalAffinity = 0;
      if (activeUserProfile) {
        const artAff = activeUserProfile.artistAffinities?.[item.artist]?.affinity
          || activeUserProfile.artistAffinities?.[candFullArt]?.affinity
          || 0;
        const trkAff = activeUserProfile.trackAffinities?.[sig]?.affinity || 0;
        const isRecent = Array.isArray(activeUserProfile.recentArtists) && activeUserProfile.recentArtists.includes(item.artist);
        personalAffinity = Math.min(1.0, (artAff * 0.50) + (trkAff * 0.35) + (isRecent ? 0.15 : 0));
      } else if (item.song.playCount && item.song.playCount > 0) {
        personalAffinity = Math.min(1.0, item.song.playCount / 20);
      }

      const coocWeight = (spotifyGraph[seedPrimary] && spotifyGraph[seedPrimary][item.artist]) || activeDeezerCooc[item.artist] || 0;
      const isCulturalBridge = coocWeight >= 0.30 && (seedClusters.length > 0 && !itemClusters.includes(seedClusters[0]));

      const itemHasExact = lastFmData && lastFmData.tracks.has(sig);
      const itemIsAffiliated = lastFmData && lastFmData.artists.has(item.artist);
      const itemGenreCompat = (seedClusters.length > 0 && itemClusters.length > 0)
        ? calculateGenreCompatibility(seedClusters, itemClusters)
        : 0.50;
      const itemTagSim = item.tagNetSim || 0;
      const axis1Subgenre = itemTagSim > 0 ? (0.50 * itemGenreCompat + 0.50 * itemTagSim) : itemGenreCompat;
      const effectiveCompat = Math.max(itemGenreCompat, itemTagSim);

      if (itemGenreCompat < 0.25 && item.artist !== seedPrimary) {
        continue;
      }
      if (!seedIsInstrumental && seedEnergy >= 0.50 && candAcoustics.energy < 0.30 && itemClusters.includes('CLASSICAL_JAZZ') && !seedClusters.includes('CLASSICAL_JAZZ')) {
        continue;
      }
      const minCompatForSlot = currentSlot <= 8 ? 0.52 : (currentSlot <= 20 ? 0.46 : 0.38);
      if (!itemHasExact && !itemIsAffiliated && effectiveCompat < minCompatForSlot && item.artist !== seedPrimary) {
        continue;
      }

      const itemSharesMicro = seedClusters.length > 0 && itemClusters.includes(seedClusters[0]);
      const graphLink = Math.max(coocWeight, itemHasExact ? 0.92 : (itemIsAffiliated ? 0.72 : (itemSharesMicro ? 0.55 : axis1Subgenre * 0.60)));
      const acousticSimClamped = Math.max(0, sim);
      let score = (0.30 * axis1Subgenre) + (0.32 * acousticSimClamped) + (0.28 * graphLink) + (0.10 * personalAffinity * Math.pow(graphLink, 2));
      if (isDeepVault && (item.song.playCount || 0) < 2 && item.seedCosSim > 0.65) {
        score += 0.35;
      }

      if (energyDelta > 0.40) {
        score -= (energyDelta - 0.40) * 1.5;
      }

      if (seedIsItalian) {
        const isCandItalian = isItalianArtistName(item.song.artist);
        if (isCandItalian) {
          score += 0.60;
          if (seedIsComedy || seedClusters.includes('ITALIAN_SATIRE')) {
            if (/tonypitony|zalone|fuckyourclique|squallor|de andreis/i.test(candFullArt)) {
              score += 0.50;
            } else if (/fibra|caparezza|articolo 31|jovanotti|883|negramaro|ranieri/i.test(candFullArt)) {
              score += 0.35;
            }
          }
        } else {
          score -= 0.45;
        }
      }

      if (seedPrimary && (candFullArt.includes(seedPrimary) || candFullTit.includes(seedPrimary))) {
        score += 0.35;
      }

      if (lastFmData && lastFmData.tracks.has(sig)) {
        score += 0.12;
      }

      const dislikePairKey = `${seedPrimary}:${item.artist}`;
      const pairPen = getNegativePenalty(dislikePairKey, cleanClientUser);
      const artPen = item.artist !== seedPrimary ? getNegativePenalty(item.artist, cleanClientUser) : 0;
      if (pairPen > 0) {
        score -= Math.min(0.50, pairPen * 0.20);
      } else if (artPen > 0) {
        score -= Math.min(0.35, artPen * 0.15);
      }

      if (score > 0.40) {
        candidates.push({ ...item, score, isCulturalBridge });
      }
    }
    return candidates;
  };

  while (finalQueue.length < count && loopIterations < 200) {
    loopIterations++;
    const currentSlot = finalQueue.length + 1;
    const trajectoryVector = interpolateVectors(seedVector, previousVector, anchorWeight);

    let chosenTrack = null;
    let chosenIsDiscovery = false;

    // Priority 0: T=7 Seed Artist Check BEFORE Discovery ratio (guarantees slot 1, 8, 15, 22...)
    const isSeedDueAtSlot =
      (currentSlot - 1) % 7 === 0 &&
      (artistUsage.get(normalizeArtistKey(seedPrimary)) || 0) < maxPerArtist(seedPrimary) &&
      candidatePool.some(
        (c) => !usedIds.has(c.song.id) && normalizeArtistKey(c.song.artist || c.artist) === normalizeArtistKey(seedPrimary)
      );

    // Strict NAS : Discovery Ratio Enforcement (3:1 normally, 1:1 when NAS has few matches for this genre)
    const isRatioDiscoverySlot = !isSeedDueAtSlot && enableDiscovery && nasTrackCounter >= effectiveDiscoveryRatio;

    if (isRatioDiscoverySlot) {
      try {
        const disc = await fetchDiscoveryTrack(seedSong, lastFmData, deezerData, seedClusters, discoveryArtistUsage, seedIsItalian, usedIds, lastPlayedAtSlot, currentSlot, 11, clientUser, activeUserProfile, seedFlags, discoveryHttpBudget);
        if (disc && !usedIds.has(disc.id)) {
          const discArt = getPrimaryArtist(disc.artist || '');
          const discTit = normalizeText(disc.title || '');
          const discSig = `${discArt}:${discTit}`;
          if (!usedSongSignatures.has(discSig)) {
            chosenTrack = disc;
            chosenIsDiscovery = true;
          }
        }
      } catch {}
    }

    // Priority 1: Check NAS candidates strictly with Delta >= 11
    if (!chosenTrack) {
      const viable11 = getViableCandidatesForDelta(11, trajectoryVector, currentSlot);
      if (viable11.length > 0) {
        const schedResult = selectNextTrackWithSpotifyScheduler({
          slotIndex: currentSlot,
          seedPrimary,
          viableNasCandidates: viable11,
          lastPlayedAtSlot,
          artistPlayCounts: artistUsage,
          totalUniqueArtists: candidatePool.length,
          minPeerDelta: 11,
          maxPeerPlays: maxPerArtist('__peer__'),
        });
        if (schedResult && schedResult.chosen) {
          chosenTrack = schedResult.chosen.song;
        } else {
          viable11.sort((a, b) => b.score - a.score);
          chosenTrack = viable11[0].song;
        }
      }
    }

    // Priority 2: If NAS has NO candidate with Delta >= 11, fill from Discovery with Delta >= 11!
    if (!chosenTrack && enableDiscovery) {
      try {
        const disc = await fetchDiscoveryTrack(seedSong, lastFmData, deezerData, seedClusters, discoveryArtistUsage, seedIsItalian, usedIds, lastPlayedAtSlot, currentSlot, 11, clientUser, activeUserProfile, seedFlags, discoveryHttpBudget);
        if (disc && !usedIds.has(disc.id)) {
          const discArt = getPrimaryArtist(disc.artist || '');
          const discTit = normalizeText(disc.title || '');
          const discSig = `${discArt}:${discTit}`;
          if (!usedSongSignatures.has(discSig)) {
            chosenTrack = disc;
            chosenIsDiscovery = true;
          }
        }
      } catch {}
    }

    // Priority 3: Only if BOTH NAS and Discovery have NO artist with Delta >= 11, soft retry with Delta >= 6
    if (!chosenTrack) {
      const viable6 = getViableCandidatesForDelta(6, trajectoryVector, currentSlot);
      if (viable6.length > 0) {
        const schedResult = selectNextTrackWithSpotifyScheduler({
          slotIndex: currentSlot,
          seedPrimary,
          viableNasCandidates: viable6,
          lastPlayedAtSlot,
          artistPlayCounts: artistUsage,
          totalUniqueArtists: candidatePool.length,
          minPeerDelta: 6,
          maxPeerPlays: maxPerArtist('__peer__'),
        });
        if (schedResult && schedResult.chosen) {
          chosenTrack = schedResult.chosen.song;
        } else {
          viable6.sort((a, b) => b.score - a.score);
          chosenTrack = viable6[0].song;
        }
      } else if (enableDiscovery) {
        try {
          const disc = await fetchDiscoveryTrack(seedSong, lastFmData, deezerData, seedClusters, discoveryArtistUsage, seedIsItalian, usedIds, lastPlayedAtSlot, currentSlot, 6, clientUser, activeUserProfile, seedFlags, discoveryHttpBudget);
          if (disc && !usedIds.has(disc.id)) {
            const discArt = getPrimaryArtist(disc.artist || '');
            const discTit = normalizeText(disc.title || '');
            const discSig = `${discArt}:${discTit}`;
            if (!usedSongSignatures.has(discSig)) {
              chosenTrack = disc;
              chosenIsDiscovery = true;
            }
          }
        } catch {}
      }
    }

    // Priority 4: If still no chosenTrack and queue is not full, soft fallback across relaxed delta or NAS cluster
    if (!chosenTrack && finalQueue.length < count) {
      if (enableDiscovery) {
        for (const tryDelta of [6, 2]) {
          try {
            const disc = await fetchDiscoveryTrack(seedSong, lastFmData, deezerData, seedClusters, discoveryArtistUsage, seedIsItalian, usedIds, lastPlayedAtSlot, currentSlot, tryDelta, clientUser, activeUserProfile, seedFlags, discoveryHttpBudget);
            if (disc && !usedIds.has(disc.id)) {
              const discArt = getPrimaryArtist(disc.artist || '');
              const discTit = normalizeText(disc.title || '');
              const discSig = `${discArt}:${discTit}`;
              if (!usedSongSignatures.has(discSig)) {
                chosenTrack = disc;
                chosenIsDiscovery = true;
                break;
              }
            }
          } catch {}
        }
      }
      if (!chosenTrack && candidatePool.length > 0) {
        const poolAvailable = candidatePool.filter((c) => {
          if (usedIds.has(c.song.id)) return false;
          if (c.seedCosSim < 0.45) return false;
          const sig = `${c.artist}:${c.titleNorm}`;
          if (usedSongSignatures.has(sig)) return false;
          if (getNegativePenalty(sig, cleanClientUser) > 0 || getNegativePenalty(c.artist, cleanClientUser) > 0) return false;
          return true;
        });
        if (poolAvailable.length > 0) {
          poolAvailable.sort((a, b) => b.seedCosSim - a.seedCosSim);
          chosenTrack = poolAvailable[0].song;
        }
      }
      if (!chosenTrack && !enableDiscovery && nasTracks.length > 0) {
        const isSafeFallback = (t) => {
          if (!t || !t.id || usedIds.has(t.id) || isSeasonalOrJunkTrack(t, seedFlags)) return false;
          const tArt = getPrimaryArtist(t.artist || '');
          const tTit = normalizeText(t.title || '');
          const tSig = `${tArt}:${tTit}`;
          if (usedSongSignatures.has(tSig)) return false;
          if (getNegativePenalty(tSig, cleanClientUser) > 0 || getNegativePenalty(tArt, cleanClientUser) > 0 || getNegativePenalty(String(t.id), cleanClientUser) > 0) return false;
          if (seedIsItalian && !isStrictlyAllowedInItalianQuarantine(t.artist, seedPrimary)) return false;
          return true;
        };
        const clusterMatches = nasTracks.filter((t) => {
          if (!isSafeFallback(t)) return false;
          const tClusters = artistClustersMap.get(getPrimaryArtist(t.artist || '')) || [];
          return seedClusters.length === 0 || tClusters.some((c) => seedClusters.includes(c));
        });
        const fallbackList = clusterMatches.length > 0 ? clusterMatches : nasTracks.filter(isSafeFallback);
        if (fallbackList.length > 0) {
          chosenTrack = fallbackList[Math.floor(Math.random() * Math.min(fallbackList.length, 10))];
        }
      }
    }

    if (!chosenTrack) {
      break;
    }

    finalQueue.push(chosenTrack);
    usedIds.add(chosenTrack.id);
    const chosenArt = getPrimaryArtist(chosenTrack.artist || '');
    const chosenTit = normalizeTrackSignatureTitle(chosenTrack.title || '', chosenTrack.artist || '');
    usedSongSignatures.add(`${chosenArt}:${chosenTit}`);

    const chosenArtKey = normalizeArtistKey(chosenTrack.artist || '');
    artistUsage.set(chosenArtKey, (artistUsage.get(chosenArtKey) || 0) + 1);
    if (chosenIsDiscovery) {
      discoveryArtistUsage.set(chosenArt, (discoveryArtistUsage.get(chosenArt) || 0) + 1);
      nasTrackCounter = 0;
    } else {
      nasTrackCounter++;
    }
    lastPlayedAtSlot.set(chosenArtKey, finalQueue.length);

    const chosenArtClusters =
      artistClustersMap.get(chosenArtKey) ||
      artistClustersMap.get(chosenArt) ||
      getGenreClusters(chosenTrack.genre || '');
    const candVector = computeTrackEmbedding(chosenTrack, chosenArtClusters, lastFmData, seedSong, activeUserProfile);
    previousVector = candVector;
  }

  return finalQueue.slice(0, count);
}

// -------------------------------------------------------------
// SMART MIX GENERATOR (Track Mix, Decade Mix, Album Mix)
// -------------------------------------------------------------
async function generateSmartMix(mode = 'tracks', count = 25) {
  if (nasTracks.length === 0) {
    await syncNasTracks();
  }

  const playable = nasTracks.filter((t) => !isSeasonalOrJunkTrack(t));
  if (playable.length === 0) return [];

  if (mode === 'decade') {
    const decades = [
      { name: '80s', min: 1980, max: 1989 },
      { name: '90s', min: 1990, max: 1999 },
      { name: '2000s', min: 2000, max: 2009 },
      { name: '2010s', min: 2010, max: 2019 },
      { name: '2020s', min: 2020, max: 2029 },
    ];
    const viableDecades = decades
      .map((d) => ({
        ...d,
        tracks: playable.filter((t) => t.year && t.year >= d.min && t.year <= d.max),
      }))
      .filter((d) => d.tracks.length >= 10);

    const chosenDecade = viableDecades.length > 0
      ? viableDecades[Math.floor(Math.random() * viableDecades.length)]
      : { tracks: playable };

    const byArtist = new Map();
    for (const t of chosenDecade.tracks) {
      const art = getPrimaryArtist(t.artist);
      if (!byArtist.has(art)) byArtist.set(art, []);
      byArtist.get(art).push(t);
    }

    const artists = shuffleArray(Array.from(byArtist.keys()));
    const result = [];
    for (const art of artists) {
      if (result.length >= count) break;
      const songs = byArtist.get(art);
      result.push(songs[Math.floor(Math.random() * songs.length)]);
    }
    return shuffleArray(result);
  }

  if (mode === 'albums') {
    const byAlbum = new Map();
    for (const t of playable) {
      const key = t.albumId || t.album || 'Unknown';
      if (!byAlbum.has(key)) byAlbum.set(key, []);
      byAlbum.get(key).push(t);
    }

    // Score albums: blend real listening affinity (plays/starred) + random discovery jitter
    const scoredAlbums = [];
    for (const [key, songs] of byAlbum.entries()) {
      if (songs.length < 2) continue;
      let plays = 0;
      let starred = 0;
      for (const s of songs) {
        plays += Number(s.playCount || 0);
        if (s.starred) starred += 1;
      }
      const affinity = Math.min(12, Math.log1p(plays) * 1.8 + starred * 2.2);
      // 65% taste-weighted, 35% catalog exploration jitter
      const score = affinity * (0.65 + Math.random() * 0.55) + Math.random() * 6.5;
      scoredAlbums.push({ key, songs, score });
    }
    scoredAlbums.sort((a, b) => b.score - a.score);

    const result = [];
    const usedArtists = new Set();
    for (const entry of scoredAlbums) {
      if (result.length >= count) break;
      const art = getPrimaryArtist(entry.songs[0].artist);
      if (usedArtists.has(art)) continue;
      usedArtists.add(art);

      // Sort tracks in true album order and pick 2-3 consecutive tracks from a fresh slice
      const ordered = [...entry.songs].sort(
        (a, b) => (Number(a.discNumber || 1) - Number(b.discNumber || 1)) || (Number(a.track || 0) - Number(b.track || 0))
      );
      const sliceLen = ordered.length >= 4 && Math.random() < 0.45 ? 3 : 2;
      const maxStart = Math.max(0, ordered.length - sliceLen);
      const start = Math.floor(Math.random() * (maxStart + 1));
      result.push(...ordered.slice(start, start + sliceLen));
    }

    return result.slice(0, count);
  }

  // DEFAULT: 'tracks' (Fast, taste-coherent Track Mix with parallel Discovery)
  const byArtist = new Map();
  for (const t of playable) {
    const art = getPrimaryArtist(t.artist);
    if (!art) continue;
    if (!byArtist.has(art)) byArtist.set(art, []);
    byArtist.get(art).push(t);
  }

  // Score artists by listening taste + fresh randomness so every mix feels personal yet varied
  const scoredArtists = [];
  for (const [art, songs] of byArtist.entries()) {
    let plays = 0;
    let starred = 0;
    for (const s of songs) {
      plays += Number(s.playCount || 0);
      if (s.starred) starred += 1;
    }
    const taste = Math.min(10, Math.log1p(plays) * 1.5 + starred * 2.0);
    const score = taste * (0.55 + Math.random() * 0.65) + Math.random() * 7.0;
    scoredArtists.push({ art, songs, score });
  }
  scoredArtists.sort((a, b) => b.score - a.score);

  const nasPool = [];
  const poolSongs = new Set();
  for (const entry of scoredArtists) {
    if (nasPool.length >= count + 12) break;
    const withGenre = entry.songs.filter((s) => s.genre && s.genre.length > 2);
    const candidatePool = withGenre.length > 0 ? withGenre : entry.songs;
    // Prefer starred/played tracks slightly while keeping strong variety
    const picked = candidatePool[Math.floor(Math.random() * candidatePool.length)];
    if (picked && !poolSongs.has(picked.id)) {
      nasPool.push(picked);
      poolSongs.add(picked.id);
    }
  }

  // Order NAS picks with lightweight genre-cluster chaining so transitions feel smooth
  const orderedNas = [];
  const remaining = [...nasPool];
  if (remaining.length > 0) {
    orderedNas.push(remaining.shift());
    while (remaining.length > 0 && orderedNas.length < count) {
      const prevClusters = new Set(getGenreClusters(orderedNas[orderedNas.length - 1].genre));
      let bestIdx = 0;
      let bestScore = -1;
      const scanLimit = Math.min(remaining.length, 14);
      for (let i = 0; i < scanLimit; i++) {
        const c = getGenreClusters(remaining[i].genre);
        let overlap = 0;
        for (const cl of c) if (prevClusters.has(cl)) overlap++;
        const s = overlap * 2 + Math.random() * 0.8;
        if (s > bestScore) {
          bestScore = s;
          bestIdx = i;
        }
      }
      orderedNas.push(remaining.splice(bestIdx, 1)[0]);
    }
  }

  // Launch Discovery fetches IN PARALLEL with a strict 1.8s budget (replaces 9s sequential loop!)
  const discSlots = Math.min(6, Math.floor(count / 4));
  const discSeeds = [];
  for (let i = 0; i < discSlots; i++) {
    const seedIdx = Math.min(orderedNas.length - 1, i * 3);
    if (orderedNas[seedIdx]) discSeeds.push(orderedNas[seedIdx]);
  }

  const withTimeout = (promise, ms) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

  const discResults = await Promise.all(
    discSeeds.map((seed) =>
      withTimeout(
        (async () => {
          try {
            const seedClusters = getGenreClusters(seed.genre);
            return await fetchDiscoveryTrack(seed, null, null, seedClusters);
          } catch {
            return null;
          }
        })(),
        1800
      )
    )
  );
  const validDisc = discResults.filter(Boolean);

  // Interleave 3 NAS : 1 Discovery with 100% distinct artists
  const finalMix = [];
  const mixArtists = new Set();
  const mixSongIds = new Set();
  let nasIdx = 0;
  let discIdx = 0;

  while (finalMix.length < count && nasIdx < orderedNas.length) {
    for (let i = 0; i < 3 && nasIdx < orderedNas.length && finalMix.length < count; i++) {
      const nasTrack = orderedNas[nasIdx++];
      const art = getPrimaryArtist(nasTrack.artist);
      if (!mixArtists.has(art) && !mixSongIds.has(nasTrack.id)) {
        finalMix.push(nasTrack);
        mixArtists.add(art);
        mixSongIds.add(nasTrack.id);
      }
    }

    if (finalMix.length < count && discIdx < validDisc.length) {
      const d = validDisc[discIdx++];
      const discArt = getPrimaryArtist(d.artist);
      if (!mixSongIds.has(d.id) && !mixArtists.has(discArt)) {
        finalMix.push(d);
        mixSongIds.add(d.id);
        mixArtists.add(discArt);
      }
    }
  }

  while (finalMix.length < count && nasIdx < orderedNas.length) {
    const nasTrack = orderedNas[nasIdx++];
    const art = getPrimaryArtist(nasTrack.artist);
    if (!mixArtists.has(art) && !mixSongIds.has(nasTrack.id)) {
      finalMix.push(nasTrack);
      mixArtists.add(art);
      mixSongIds.add(nasTrack.id);
    }
  }

  return finalMix.slice(0, count);
}

// -------------------------------------------------------------
// HTTP SERVER & ROUTING
// -------------------------------------------------------------
const recentImpressionTimestamps = new Map();

// ============================================================================
// TAKTIS CONNECT (Multi-Device Remote Control) & TAKTIS JAM (Guest Sessions)
// ============================================================================
const connectDevices = new Map(); // deviceId -> { deviceId, deviceName, deviceType, username, isPlaying, currentSong, position, duration, userQueue, autoplayQueue, lastSeen, rev }
const connectCommands = new Map(); // targetDeviceId -> Array<{ id, fromDeviceId, fromName, action, payload, ts }>
const jamRooms = new Map(); // code -> { code, guestToken, hostDeviceId, hostName, username, allowFullControl, createdAt, guests: Map<guestDeviceId, { id, name, lastSeen }> }
const connectCommandWaiters = new Map(); // deviceId -> Set<() => void>
const connectStateWaiters = new Map(); // deviceId -> Set<(dev) => void>
let connectRevCounter = 1;

function notifyCommandWaiters(deviceId) {
  const waiters = connectCommandWaiters.get(deviceId);
  if (!waiters || waiters.size === 0) return;
  connectCommandWaiters.delete(deviceId);
  for (const wake of waiters) {
    try { wake(); } catch {}
  }
}

function notifyStateWaiters(deviceId, dev) {
  const waiters = connectStateWaiters.get(deviceId);
  if (!waiters || waiters.size === 0) return;
  connectStateWaiters.delete(deviceId);
  for (const wake of waiters) {
    try { wake(dev); } catch {}
  }
}

function pruneStaleConnectState(maxTtlMs = 300000) {
  const now = Date.now();
  for (const [id, dev] of connectDevices.entries()) {
    if (now - dev.lastSeen > maxTtlMs) {
      connectDevices.delete(id);
      connectCommands.delete(id);
    }
  }
  for (const [code, room] of jamRooms.entries()) {
    const hostDev = connectDevices.get(room.hostDeviceId);
    // Prune guests inactive > 45s
    for (const [gid, g] of room.guests.entries()) {
      if (now - g.lastSeen > 45000) room.guests.delete(gid);
    }
    if (room.guests.size > 0) {
      room.lastGuestSeenAt = now;
    }
    // Auto-close empty Jam rooms after 2 minutes with zero participants
    const emptyBase = room.lastGuestSeenAt || room.createdAt || now;
    if (room.guests.size === 0 && now - emptyBase >= 120000) {
      jamRooms.delete(code);
      continue;
    }
    // Expire abandoned Jam rooms if host is gone > 2 min
    if (!hostDev && now - room.createdAt > 120000) {
      jamRooms.delete(code);
    }
  }
}

function generateJamCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function generateGuestToken() {
  return crypto.randomBytes(16).toString('hex');
}

function findTrackOnHostNas(artist, title) {
  const normT = normalizeText(title || '').replace(/\b(stripped|acoustic|live|remastered|radio edit|version|remix|feat\.?.*)\b/gi, '').trim();
  const normA = getPrimaryArtist(artist || '');
  if (!normT) return null;
  for (const t of nasTracks) {
    const nt = normalizeText(t.title || '').replace(/\b(stripped|acoustic|live|remastered|radio edit|version|remix|feat\.?.*)\b/gi, '').trim();
    if (nt === normT) {
      if (!normA || getPrimaryArtist(t.artist || '') === normA) {
        return t;
      }
    }
  }
  // Secondary loose contains check with matching artist
  if (normA) {
    for (const t of nasTracks) {
      if (getPrimaryArtist(t.artist || '') !== normA) continue;
      const nt = normalizeText(t.title || '');
      if (nt.includes(normT) || normT.includes(nt)) return t;
    }
  }
  return null;
}

function readRequestBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.destroy();
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(Object.assign(err || new Error('Request read error'), { statusCode: 400 }));
    });
  });
}

function isAuthorizedAdminRequest(req) {
  return engineConfig.isAuthorizedRequest(req);
}

/**
 * Optional admin guard for maintenance/diagnostic endpoints:
 * allows zero-config local usage when no admin secret is configured,
 * and enforces the admin secret (env or Dashboard password) when configured.
 */
function isAuthorizedOptionalAdmin(req) {
  if (!engineConfig.hasAdminSecret()) return true;
  return isAuthorizedAdminRequest(req);
}

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveDashboardStatic(res, relFilePath) {
  try {
    const baseDir = path.resolve(PUBLIC_DIR);
    const cleaned = String(relFilePath || '').replace(/^[/\\]+/, '');
    const fullPath = path.resolve(baseDir, cleaned);
    if (!fullPath.startsWith(baseDir + path.sep) && fullPath !== baseDir) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return true;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return false;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const mime = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

function sanitizeExternalHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) return '';
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (!parsed.hostname) return '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function sanitizeCoverOrUrlField(val) {
  if (val === null || val === undefined) return undefined;
  const str = String(val).trim();
  if (!str) return undefined;
  if (str.includes('://') || /^(?:javascript|data|file|vbscript|intent|content):/i.test(str)) {
    const safe = sanitizeExternalHttpUrl(str);
    return safe || undefined;
  }
  return str.slice(0, 256);
}

function sanitizeClientSongPayload(song) {
  if (!song || typeof song !== 'object') return null;
  const copy = { ...song };
  if ('coverArt' in copy) copy.coverArt = sanitizeCoverOrUrlField(copy.coverArt);
  if ('coverUrl' in copy) copy.coverUrl = sanitizeCoverOrUrlField(copy.coverUrl);
  if ('streamUrl' in copy) copy.streamUrl = sanitizeCoverOrUrlField(copy.streamUrl);
  return copy;
}

const requestRateMap = new Map();
const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = reqUrl.pathname;
  const isSensitiveRoute =
    pathname === '/api/tracks/delete' ||
    pathname === '/api/spotify/dump' ||
    pathname === '/api/discovery/cache/prune' ||
    pathname.startsWith('/api/dashboard/');
  if (req.method === 'POST' && !pathname.startsWith('/api/connect/') && !pathname.startsWith('/api/jam/')) {
    const ip = String(req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    if (requestRateMap.size > 2000) {
      for (const [k, b] of requestRateMap.entries()) {
        if (now >= b.resetAt) requestRateMap.delete(k);
      }
      if (requestRateMap.size > 2000) requestRateMap.clear();
    }
    const bucket = requestRateMap.get(ip) || { count: 0, resetAt: now + 60_000 };
    if (now >= bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + 60_000;
    }
    bucket.count++;
    requestRateMap.set(ip, bucket);
    if (bucket.count > 120) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' });
      res.end(JSON.stringify({ error: 'Too many requests' }));
      return;
    }
  }
  if (!isSensitiveRoute) {
    const allowedOrigin = process.env.CORS_ORIGIN || '';
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    } else {
      const reqOrigin = String(req.headers['origin'] || '').trim();
      if (
        reqOrigin &&
        /^((https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(:\d+)?)|(tauri:\/\/localhost))$/i.test(reqOrigin)
      ) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
      }
    }
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Taktis-Token, X-Sym-Token');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  try {
    // 0. Taktis Engine Integrated Web Dashboard (root / and static assets)
    if (req.method === 'GET' && (pathname === '/logo.png' || pathname === '/favicon.png')) {
      if (serveDashboardStatic(res, 'logo.png')) return;
    }
    if (req.method === 'GET' && (pathname === '/' || pathname === '/dashboard' || pathname === '/dashboard/')) {
      if (serveDashboardStatic(res, 'index.html')) return;
    }
    if (req.method === 'GET' && pathname.startsWith('/dashboard/')) {
      const rel = pathname.slice('/dashboard/'.length);
      if (rel && serveDashboardStatic(res, rel)) return;
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    // 0b. External Weekly Discovery API (ListenBrainz + Last.fm managed by Engine)
    if (pathname === '/api/discovery/weekly' && req.method === 'GET') {
      const force = reqUrl.searchParams.get('force') === '1';
      const reqUsername = reqUrl.searchParams.get('username') || '';
      const result = await weeklyDiscovery.getWeeklyPlaylists(force, reqUsername);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/dashboard/discovery/users' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const body = await readRequestBody(req);
      const action = String(body?.action || 'upsert');
      const uName = String(body?.username || '').trim();
      if (action === 'delete') {
        const rm = engineConfig.removeDiscoveryUser(uName);
        if (!rm.ok) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rm));
          return;
        }
        weeklyDiscovery.clearCache(uName);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rm));
        return;
      }
      const up = engineConfig.upsertDiscoveryUser(uName, body || {});
      if (!up.ok) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(up));
        return;
      }
      weeklyDiscovery.clearCache(uName);
      await weeklyDiscovery.getWeeklyPlaylists(true, uName).catch(() => {});
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(up));
      return;
    }

    // 0c. Dashboard & Admin Auth Endpoints
    if ((pathname === '/api/dashboard/auth/status' || pathname === '/api/admin/auth/status') && req.method === 'GET') {
      const needsSetup = engineConfig.needsSetup();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        needsSetup,
        hasAdminSecret: !needsSetup,
        envManaged: engineConfig.isEnvManagedAdmin(),
        authenticated: !needsSetup ? isAuthorizedAdminRequest(req) : false,
      }));
      return;
    }

    if ((pathname === '/api/dashboard/auth/setup' || pathname === '/api/admin/auth/setup') && req.method === 'POST') {
      const body = await readRequestBody(req);
      const setupRes = engineConfig.setupInitialAdminPassword(body?.password || '');
      if (!setupRes.ok) {
        res.writeHead(setupRes.statusCode || 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: setupRes.error }));
        return;
      }
      applyRuntimeConfig();
      console.log('[Taktis Engine] Initial dashboard admin password configured');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, token: setupRes.token }));
      return;
    }

    if ((pathname === '/api/dashboard/auth/login' || pathname === '/api/admin/auth/login') && req.method === 'POST') {
      const body = await readRequestBody(req);
      if (!engineConfig.hasAdminSecret()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Admin password not initialized' }));
        return;
      }
      const valid = engineConfig.verifyAdminPassword(body?.password || '');
      if (!valid) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid admin password' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, token: engineConfig.issueSessionToken() }));
      return;
    }

    if ((pathname === '/api/dashboard/auth/change-password' || pathname === '/api/admin/auth/change-password') && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const body = await readRequestBody(req);
      const changeRes = engineConfig.changeAdminPassword(body?.currentPassword || '', body?.newPassword || '');
      if (!changeRes.ok) {
        res.writeHead(changeRes.statusCode || 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: changeRes.error }));
        return;
      }
      console.log('[Taktis Engine] Dashboard admin password updated');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, token: changeRes.token }));
      return;
    }

    if (pathname === '/api/dashboard/overview' && req.method === 'GET') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      pruneStaleConnectState();
      const cat = ensureTrackCataloger();
      const catalogStats = cat ? cat.getProgressStats(nasTracks.length) : null;
      const devices = [...connectDevices.values()].map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName || 'Device',
        deviceType: d.deviceType || 'mobile',
        username: d.username || '',
        isPlaying: Boolean(d.isPlaying),
        currentTrack: d.currentSong ? `${d.currentSong.artist || ''} — ${d.currentSong.title || ''}`.trim() : null,
        lastSeen: d.lastSeen,
      }));
      const rooms = [...jamRooms.values()].map((r) => ({
        code: r.code,
        hostName: r.hostName || 'Host',
        username: r.username || '',
        guestsCount: r.guests ? r.guests.size : 0,
        allowFullControl: Boolean(r.allowFullControl),
        createdAt: r.createdAt,
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        system: {
          version: '4.1.0',
          port: PORT,
          uptime: Math.round(process.uptime()),
          dataDir: DATA_DIR,
        },
        config: engineConfig.getPublicConfig(),
        indexing: {
          nasTracksIndexed: nasTracks.length,
          nasArtistsIndexed: nasArtists.size,
          passportsIndexed: cat ? cat.passports.size : 0,
          passportsDeepEnriched: catalogStats?.deepEnriched || 0,
          percentComplete: catalogStats?.percentComplete || 0,
          isSyncing,
          lastSync: lastSyncTime ? new Date(lastSyncTime).toISOString() : null,
        },
        weeklyDiscovery: weeklyDiscovery.getStatusSummary(),
        cache: discoveryCache.getStats(),
        connect: {
          devices,
          jamRooms: rooms,
        },
        logs: engineLogs.slice(-60),
      }));
      return;
    }

    if (pathname === '/api/dashboard/config' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const body = await readRequestBody(req);
      const prevEff = engineConfig.getEffectiveConfig();
      const result = engineConfig.updateConfig(body || {});
      if (!result.ok) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }
      applyRuntimeConfig();
      const nextEff = engineConfig.getEffectiveConfig();
      if (
        prevEff.lastfmUser !== nextEff.lastfmUser ||
        prevEff.lastfmApiKey !== nextEff.lastfmApiKey ||
        prevEff.listenbrainzUser !== nextEff.listenbrainzUser ||
        prevEff.listenbrainzToken !== nextEff.listenbrainzToken ||
        prevEff.listenbrainzBaseUrl !== nextEff.listenbrainzBaseUrl
      ) {
        weeklyDiscovery.clearCache();
        lastFmApiBlockedUntil = 0;
      }
      console.log('[Taktis Engine] Configuration updated via Web Dashboard');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/dashboard/test-audiomuse' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const body = await readRequestBody(req);
      const eff = engineConfig.getEffectiveConfig();
      const rawUrl = String(body?.audioMuseUrl || eff.audioMuseUrl || '').trim();
      const result = await testAudioMuseConnection(rawUrl);
      res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/dashboard/test-subsonic' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const body = await readRequestBody(req);
      const eff = engineConfig.getEffectiveConfig();
      const testUrl = sanitizeExternalHttpUrl(body?.navidromeUrl || eff.navidromeUrl);
      const testUser = String(body?.subsonicUser !== undefined ? body.subsonicUser : eff.subsonicUser || '').trim();
      const testPass =
        typeof body?.subsonicPass === 'string' && body.subsonicPass.length > 0
          ? body.subsonicPass
          : eff.subsonicPass;

      if (!testUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid Navidrome/Subsonic URL' }));
        return;
      }
      const t0 = Date.now();
      try {
        const salt = Math.random().toString(36).substring(2, 10);
        const token = md5(String(testPass || '') + salt);
        const q = new URLSearchParams({
          u: testUser,
          t: token,
          s: salt,
          v: '1.16.1',
          c: 'TaktisEngine',
          f: 'json',
        });
        const pingRes = await fetch(`${testUrl}/rest/ping.view?${q.toString()}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        if (!pingRes.ok) {
          throw new Error(`HTTP ${pingRes.status}`);
        }
        const data = await pingRes.json();
        const sub = data?.['subsonic-response'];
        if (!sub || sub.status !== 'ok') {
          throw new Error(sub?.error?.message || 'Subsonic authentication failed');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          latencyMs: Date.now() - t0,
          serverVersion: sub.serverVersion || sub.version || 'Subsonic',
          type: sub.type || 'Navidrome',
        }));
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          latencyMs: Date.now() - t0,
          error: err?.message || 'Connection failed',
        }));
      }
      return;
    }

    if (pathname === '/api/dashboard/scan' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      await syncNasTracks(true);
      const cat = ensureTrackCataloger();
      if (cat && nasTracks.length > 0) {
        cat.fastCatalogAll(nasTracks);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        nasTracksIndexed: nasTracks.length,
        nasArtistsIndexed: nasArtists.size,
        passportsIndexed: cat ? cat.passports.size : 0,
        lastSync: lastSyncTime ? new Date(lastSyncTime).toISOString() : null,
      }));
      return;
    }

    if (pathname === '/api/dashboard/discovery/refresh' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const result = await weeklyDiscovery.getWeeklyPlaylists(true);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        playlistCount: result.playlists.length,
        updatedAt: result.updatedAt,
        providers: result.providers,
      }));
      return;
    }

    if (pathname === '/api/dashboard/cache/clear' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      let removedEntries = 0;
      let freedBytes = 0;
      for (const key of [...discoveryCache.entries.keys()]) {
        const resRm = discoveryCache.removeEntry(key, 'dashboard_clear');
        if (resRm?.removed) {
          removedEntries++;
          freedBytes += Number(resRm.freedBytes) || 0;
        }
      }
      const pruneSummary = discoveryCache.pruneExpiredAndEnforceLru();
      weeklyDiscovery.clearCache();
      console.log(`[Taktis Engine] Cache cleared via Dashboard (entries=${removedEntries}, freedBytes=${freedBytes})`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        removedEntries,
        freedBytes,
        pruneSummary,
        cache: discoveryCache.getStats(),
      }));
      return;
    }

    // Dashboard: Metadata Health Report (read-only NAS tag audit + anomaly filters)
    if (pathname === '/api/dashboard/metadata-health' && req.method === 'GET') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const cat = ensureTrackCataloger();
      const filter = reqUrl.searchParams.get('filter') || 'all';
      const search = reqUrl.searchParams.get('search') || '';
      const limit = Number(reqUrl.searchParams.get('limit') || 60);
      const offset = Number(reqUrl.searchParams.get('offset') || 0);
      const report = cat
        ? cat.getMetadataHealthReport(nasTracks, { filter, search, limit, offset })
        : { totalTracks: 0, kpi: { complete: { count: 0, percent: 0 }, partial: { count: 0, percent: 0 }, needsImprovement: { count: 0, percent: 0 } }, warningCounts: {}, filteredTotal: 0, items: [] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        ...report,
        audioDsp: ensureAudioDspService().getStatus(),
        availableGenres: genreMatrix3D.ALL_GENRE_IDS,
      }));
      return;
    }

    // Dashboard: local DSP progress and cooperative start/pause control.
    if (pathname === '/api/dashboard/metadata-health/dsp' && (req.method === 'GET' || req.method === 'POST')) {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const dsp = ensureAudioDspService();
      if (req.method === 'POST') {
        const body = await readRequestBody(req);
        const action = String(body.action || 'start').toLowerCase();
        if (action === 'pause' || action === 'stop') dsp.pause();
        else dsp.start();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, audioDsp: dsp.getStatus() }));
      return;
    }

    // Dashboard: 1-click Re-enrich single track passport
    if (pathname === '/api/dashboard/metadata-health/reenrich' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        const body = await readRequestBody(req);
        const trackId = String(body.trackId || '').trim();
        const cat = ensureTrackCataloger();
        const song = nasTracks.find((t) => String(t.id) === trackId) || (cat?.passports?.get(trackId) ? {
          id: trackId,
          artist: cat.passports.get(trackId).artist,
          title: cat.passports.get(trackId).title,
          year: cat.passports.get(trackId).year,
          bpm: cat.passports.get(trackId).bpm,
        } : null);
        if (!cat || !song) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Track not found' }));
          return;
        }
        const passport = await cat.reEnrichTrack(song);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, passport }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Re-enrich failed' }));
      }
      return;
    }

    // Dashboard: Quick action "Apply language/genre to the whole artist" (all passports of the same artist)
    if (pathname === '/api/dashboard/metadata-health/artist-apply' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        const body = await readRequestBody(req);
        const cat = ensureTrackCataloger();
        if (!cat) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Cataloger unavailable' }));
          return;
        }
        let artist = String(body.artist || '').trim();
        let vocalLanguage = body.vocalLanguage;
        let primaryGenre = body.primaryGenre;
        const trackId = String(body.trackId || '').trim();
        if (trackId) {
          const tp = cat.passports.get(trackId);
          if (tp) {
            if (!artist) artist = tp.primaryArtist || tp.artist || '';
            if (vocalLanguage === undefined) vocalLanguage = tp.vocalLanguage || undefined;
            if (primaryGenre === undefined) {
              const g1 = (tp.genres || []).find((g) => !/^(mainstream-pop|pop-rock|alt-rock|indie-pop|indietronica)$/.test(g));
              if (g1) primaryGenre = g1;
            }
          }
        }
        if (!artist) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Missing artist' }));
          return;
        }
        const result = cat.applyArtistOverride(artist, { vocalLanguage, primaryGenre, genres: body.genres });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...result }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Artist apply failed' }));
      }
      return;
    }

    // Dashboard: Local Engine Manual Override (primaryGenre, year, scene — never modifies NAS audio files)
    if (pathname === '/api/dashboard/metadata-health/override' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        const body = await readRequestBody(req);
        const trackId = String(body.trackId || '').trim();
        const cat = ensureTrackCataloger();
        if (!cat || !trackId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Missing trackId' }));
          return;
        }
        const song = nasTracks.find((t) => String(t.id) === trackId) || null;
        const passport = cat.setManualOverride(trackId, {
          primaryGenre: body.primaryGenre,
          year: body.year,
          scene: body.scene,
        }, song);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, passport }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Override failed' }));
      }
      return;
    }

    // Dashboard: "Controlla & Ripara Metadati NAS" — verifies atomic disk write and repairs passports in background
    if (pathname === '/api/dashboard/metadata-health/audit-repair' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        let body = {};
        try { body = await readRequestBody(req); } catch {}
        const cat = ensureTrackCataloger();
        if (!cat) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Cataloger unavailable' }));
          return;
        }
        if (metadataAuditState.running) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, alreadyRunning: true, ...metadataAuditState }));
          return;
        }
        // Verify atomic persistence (tmp + renameSync) of track_passports.json before starting repair.
        const diskWrite = cat.savePassports();
        if (!diskWrite.ok) {
          metadataAuditState = { ...metadataAuditState, running: false, phase: 'error', diskWrite, error: diskWrite.error || 'Atomic disk write failed' };
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Atomic disk write failed', diskWrite }));
          return;
        }
        const limit = Number(body.limit);
        const forceRebuild = Boolean(body.forceRebuild);
        const targetTracks = Number.isFinite(limit) && limit > 0 ? nasTracks.slice(0, Math.round(limit)) : nasTracks;
        const targetSchemaVersion = Number(body.schemaVersion) === 12 ? 12 : (Number(body.schemaVersion) === 14 ? 14 : engineConfig.getEffectiveConfig().passportSchemaVersion);
        const initialTotal = forceRebuild
          ? targetTracks.filter((t) => t && t.id && !/^(ext-|external-|yt-|disc-|mb-)/.test(String(t.id))).length
          : cat.getMetadataRepairCandidates(targetTracks).length;
        metadataAuditState = {
          running: true,
          phase: forceRebuild ? 'rebuilding' : 'repairing',
          forceRebuild,
          schemaVersion: targetSchemaVersion,
          total: initialTotal,
          processed: 0,
          repaired: 0,
          percent: 0,
          current: null,
          remaining: 0,
          remainingManual: [],
          diskWrite,
          sourceStats: { wikidata: 0, acousticbrainz: 0, musicbrainz: 0, deezer: 0, discogs: 0, itunes: 0, lrclib: 0, listenbrainz: 0, local_dsp: 0 },
          startedAt: Date.now(),
          finishedAt: null,
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...metadataAuditState }));
        setImmediate(() => {
          cat.runMetadataAuditRepair(targetTracks, {
            forceRebuild,
            targetSchemaVersion,
            onProgress: (st) => {
              metadataAuditState = { ...st, forceRebuild, schemaVersion: targetSchemaVersion, diskWrite: st.diskWrite || diskWrite };
            },
          })
            .then((finalState) => {
              metadataAuditState = { ...finalState, diskWrite: finalState.diskWrite || diskWrite };
            })
            .catch((err) => {
              metadataAuditState = { ...metadataAuditState, running: false, phase: 'error', error: err?.message || 'Repair failed', finishedAt: Date.now() };
            });
        });
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Audit repair failed' }));
      }
      return;
    }

    if (pathname === '/api/dashboard/metadata-health/audit-status' && req.method === 'GET') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const cat = ensureTrackCataloger();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        ...metadataAuditState,
        sourceStats: metadataAuditState.sourceStats || { wikidata: 0, acousticbrainz: 0, musicbrainz: 0, deezer: 0, discogs: 0, itunes: 0, lrclib: 0, listenbrainz: 0, local_dsp: 0 },
        passportSourceCounts: cat && typeof cat.getMetadataSourceCounts === 'function' ? cat.getMetadataSourceCounts() : {},
        lastSave: cat?.lastSaveResult || metadataAuditState.diskWrite || null,
      }));
      return;
    }

    // Dashboard: Navidrome Multi-User Dossiers summary
    if (pathname === '/api/dashboard/dossiers' && req.method === 'GET') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        dossiers: listUserDossiers(),
      }));
      return;
    }

    // 1. Health check
    if (pathname === '/health') {
      const cat = ensureTrackCataloger();
      const deepCount = cat ? [...cat.passports.values()].filter((p) => p.deepEnriched).length : 0;
      const outlierCount = cat ? [...cat.passports.values()].filter((p) => p.isAcousticOutlier).length : 0;
      res.writeHead(200);
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'Taktis Engine',
          version: '4.1.0',
          uptime: Math.round(process.uptime()),
          externalDiscoveryEnabled: Boolean(REMOTE_PROXY_URL),
          nasTracksIndexed: nasTracks.length,
          nasArtistsIndexed: nasArtists.size,
          artistTagsCached: artistTagCache.size,
          matrixGenresCount: genreMatrix3D.ALL_GENRE_IDS.length,
          passportsIndexed: cat ? cat.passports.size : 0,
          passportsDeepEnriched: deepCount,
          acousticOutliersDetected: outlierCount,
          dislikedRecords: negativeFeedbackMap.size,
          userProfile: userTasteProfile ? {
            username: userTasteProfile.username,
            scrobbles: userTasteProfile.totalScrobbles,
            topArtistsCount: Object.keys(userTasteProfile.artistAffinities || {}).length,
            topTracksCount: Object.keys(userTasteProfile.trackAffinities || {}).length,
            lastSynced: userTasteProfile.fetchedAt,
          } : null,
          lastSync: lastSyncTime ? new Date(lastSyncTime).toISOString() : null,
          discoveryCache: discoveryCache.getStats(),
          discoveryGuard: discoveryGuard.getDiagnostics().config,
          engine: 'Taktis Engine 4.1.0 — 3D Micro-Genre Matrix Walk + Per-Track 4-Genre Passports',
        })
      );
      return;
    }

    // 1b. Inspect any track's 4-Genre Passport & 3D Coordinates
    if (pathname === '/api/passport') {
      const cat = ensureTrackCataloger();
      const qId = reqUrl.searchParams.get('id') || '';
      const qArtist = reqUrl.searchParams.get('artist') || '';
      const qTitle = reqUrl.searchParams.get('title') || '';
      let target = qId ? nasTracks.find((t) => String(t.id) === qId) : null;
      if (!target && (qArtist || qTitle)) {
        const na = normalizeText(qArtist);
        const nt = normalizeText(qTitle);
        target = nasTracks.find((t) => (!na || normalizeText(t.artist || '').includes(na)) && (!nt || normalizeText(t.title || '').includes(nt)));
      }
      if (!target) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Track not found' }));
        return;
      }
      const passport = await cat.ensureSeedPassport(target);
      res.writeHead(200);
      res.end(JSON.stringify(passport));
      return;
    }

    // 1c. Inspect 3D Genre Matrix neighbors & transition chains
    if (pathname === '/api/matrix/neighbors') {
      const g = (reqUrl.searchParams.get('genre') || '').trim().toLowerCase();
      const canonical = genreMatrix3D.GENRE_NODES[g] ? g : genreMatrix3D.normalizeRawTagToGenre(g);
      if (!canonical || !genreMatrix3D.GENRE_NODES[canonical]) {
        res.writeHead(200);
        res.end(JSON.stringify({ totalGenres: genreMatrix3D.ALL_GENRE_IDS.length, genres: genreMatrix3D.ALL_GENRE_IDS }));
        return;
      }
      const node = genreMatrix3D.GENRE_NODES[canonical];
      res.writeHead(200);
      res.end(JSON.stringify({
        genre: canonical,
        family: node.family,
        coords: node.coords,
        neighbors: genreMatrix3D.getDirectNeighbors(canonical, 10),
      }));
      return;
    }

    // 1d. Live Cataloging Progress JSON (/api/catalog/status)
    if (pathname === '/api/catalog/status') {
      if (!isAuthorizedOptionalAdmin(req)) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const cat = ensureTrackCataloger();
      res.writeHead(200);
      res.end(JSON.stringify(cat.getProgressStats(nasTracks.length)));
      return;
    }

    // 1e. Live Dark-Mode Monitor Page (/catalog) — auto-refreshes every 5s in browser!
    if (pathname === '/catalog') {
      const cat = ensureTrackCataloger();
      const s = cat.getProgressStats(nasTracks.length);
      const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const recentHtml = (s.recentEnriched || []).map((r) => `
        <div class="row">
          <div class="title">${esc(r.artist)} — <span>${esc(r.title)}</span>${r.outlier ? ' <em class="out">OUTLIER</em>' : ''}</div>
          <div class="tags">${(r.genres || []).map((g, i) => `<span class="chip c${i}">${esc(g)}</span>`).join('')}
            <span class="meta"><span class="lbl-scene">scene</span>: ${esc(r.scene)}${r.bpm ? ` • ${r.bpm} BPM` : ''}${r.energy !== null ? ` • E=${r.energy}` : ''}</span>
          </div>
        </div>`).join('');
      const statusText = s.status.toUpperCase();
      const isDone = s.remaining === 0;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.writeHead(200);
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="refresh" content="5"><title>Taktis Engine 4.1.0 — 4-Genre Cataloger</title>
        <style>
          body{background:#0E1015;color:#E5E7EB;font-family:system-ui,-apple-system,sans-serif;max-width:860px;margin:24px auto;padding:0 16px}
          .head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
          h1{font-size:22px;margin:0 0 6px;color:#F59E0B} .sub{color:#9CA3AF;font-size:13px;margin-bottom:20px}
          .lang{background:#181B22;color:#E5E7EB;border:1px solid #2A2F3D;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer}
          .card{background:#181B22;border:1px solid #2A2F3D;border-radius:14px;padding:18px;margin-bottom:16px}
          .bar-bg{height:14px;background:#222631;border-radius:999px;overflow:hidden;margin:10px 0}
          .bar{height:100%;background:linear-gradient(90deg,#F59E0B,#34D399);width:${Math.min(100, s.percentComplete)}%;transition:width .4s}
          .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin-top:12px}
          .stat{background:#12151C;border-radius:10px;padding:10px 12px}.stat b{font-size:18px;display:block;color:#FFF}.stat span{font-size:11px;color:#9CA3AF}
          .row{border-top:1px solid #232836;padding:10px 0}.row:first-child{border-top:0}
          .title{font-weight:600;font-size:14px}.title span{font-weight:400;color:#CBD5E1}
          .tags{margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
          .chip{font-size:11px;padding:3px 8px;border-radius:999px;background:#262C3A;color:#E2E8F0}
          .c0{background:rgba(245,158,11,.2);color:#FBBF24;border:1px solid rgba(245,158,11,.4)}
          .c1{background:rgba(52,211,153,.16);color:#34D399} .c2{background:rgba(96,165,250,.16);color:#60A5FA} .c3{background:rgba(192,132,252,.16);color:#C084FC}
          .out{font-style:normal;font-size:10px;padding:2px 6px;border-radius:6px;background:rgba(239,68,68,.2);color:#FCA5A5;margin-left:6px}
          .meta{font-size:11px;color:#94A3B8;margin-left:4px}
        </style></head><body>
        <div class="head">
          <div>
            <h1 id="catTitle">Taktis Engine 4.1.0 — 4-Genre Cataloging Progress</h1>
            <div class="sub" id="catSub">Auto-refresh every 5 seconds • Status: <b>${statusText}</b> ${isDone ? '✅ COMPLETED!' : `• Estimated time left: ~${s.estimatedMinutesLeft} min`}</div>
          </div>
          <select id="catLang" class="lang" aria-label="Language"><option value="en">EN</option><option value="it">IT</option></select>
        </div>
        <div class="card">
          <div style="display:flex;justify-content:space-between;font-size:14px">
            <span id="catDeep">Deep enrichment (Last.fm + Deezer + MusicBrainz)</span>
            <b>${s.deepEnriched} / ${s.totalTracks} (${s.percentComplete}%)</b>
          </div>
          <div class="bar-bg"><div class="bar"></div></div>
          <div class="grid">
            <div class="stat"><b>${s.passportsBuilt}</b><span id="stPassports">Active 4-Genre Passports</span></div>
            <div class="stat"><b>${s.remaining}</b><span id="stRemaining">Tracks remaining</span></div>
            <div class="stat"><b>${s.sourcesBreakdown.withLastFmTrack}</b><span id="stLastfm">With Last.fm Track Tags</span></div>
            <div class="stat"><b>${s.sourcesBreakdown.withMusicBrainz}</b><span id="stMb">With MusicBrainz</span></div>
            <div class="stat"><b>${s.sourcesBreakdown.acousticOutliers}</b><span id="stOutliers">Acoustic Outliers Detected</span></div>
          </div>
        </div>
        <div class="card"><div id="catRecent" style="font-weight:600;margin-bottom:8px">Latest tracks enriched in real time</div>
          ${recentHtml || '<div class="sub" id="catEmpty" style="margin:0">Waiting for the next batch (runs every 3 minutes)...</div>'}
        </div>
        <script>
          (function(){
            var k='taktis_dash_lang', sel=document.getElementById('catLang');
            var lang=localStorage.getItem(k)==='it'?'it':'en';
            sel.value=lang;
            function apply(l){
              if(l!=='it')return;
              document.title='Taktis Engine 4.1.0 — Catalogatore 4-Generi';
              document.getElementById('catTitle').textContent='Taktis Engine 4.1.0 — Avanzamento Catalogazione 4-Generi';
              document.getElementById('catSub').innerHTML='Aggiornamento automatico ogni 5 secondi • Stato: <b>${statusText}</b> ${isDone ? '✅ COMPLETATO!' : `• Tempo stimato residuo: ~${s.estimatedMinutesLeft} min`}';
              document.getElementById('catDeep').textContent='Arricchimento profondo (Last.fm + Deezer + MusicBrainz)';
              document.getElementById('stPassports').textContent='Passaporti 4-Generi attivi';
              document.getElementById('stRemaining').textContent='Brani rimanenti';
              document.getElementById('stLastfm').textContent='Con Tag Traccia Last.fm';
              document.getElementById('stMb').textContent='Con MusicBrainz';
              document.getElementById('stOutliers').textContent='Outlier Acustici Rilevati';
              document.getElementById('catRecent').textContent='Ultimi brani arricchiti in tempo reale';
              var em=document.getElementById('catEmpty');if(em)em.textContent='In attesa del prossimo batch (parte ogni 3 minuti)...';
              document.querySelectorAll('.lbl-scene').forEach(function(el){el.textContent='scena';});
            }
            apply(lang);
            sel.addEventListener('change',function(){localStorage.setItem(k,sel.value);location.reload();});
          })();
        </script></body></html>`);
      return;
    }

    // 2. Negative Feedback Event (Supports both seedArtist/rejectedArtist and DislikeRequest)
    if (pathname === '/api/feedback/dislike' && req.method === 'POST') {
      try {
        const data = await readRequestBody(req);
        const cleanUser = sanitizeUsername(data.username || '');
        const sArt = getPrimaryArtist(data.seedArtist || '');
        const rArt = getPrimaryArtist(data.rejectedArtist || '');
        if (rArt) {
          if (sArt) {
            recordNegativePenalty(`${sArt}:${rArt}`, 1, cleanUser);
          }
          recordNegativePenalty(rArt, 1, cleanUser);
          if (data.trackTitle) {
            recordNegativePenalty(`${rArt}:${normalizeText(data.trackTitle)}`, 2, cleanUser);
          }
          if (data.trackId) {
            recordNegativePenalty(String(data.trackId), 2, cleanUser);
          }
          if (cleanUser) {
            const uProf = ensureDossierFields(getUserTasteProfile(cleanUser), cleanUser);
            if (uProf) {
              const tSig = data.trackTitle ? `${rArt}:${normalizeText(data.trackTitle)}` : '';
              if (data.isSkip) {
                if (tSig) uProf.rapidSkips[tSig] = (Number(uProf.rapidSkips[tSig]) || 0) + 1;
                if (data.trackId) uProf.rapidSkips[String(data.trackId)] = (Number(uProf.rapidSkips[String(data.trackId)]) || 0) + 1;
              } else {
                const nowIso = new Date().toISOString();
                if (tSig) uProf.dislikes[tSig] = nowIso;
                if (data.trackId) uProf.dislikes[String(data.trackId)] = nowIso;
                if (rArt && !data.trackTitle && !data.trackId) uProf.dislikes[rArt] = nowIso;
              }
              if (uProf.artistAffinities[rArt]) {
                uProf.artistAffinities[rArt].affinity = Math.max(0, uProf.artistAffinities[rArt].affinity - 0.20);
              }
              try {
                const cat = ensureTrackCataloger();
                const p = cat && data.trackId ? cat.passports.get(String(data.trackId)) : null;
                if (p?.genres?.[0]) {
                  const g1 = p.genres[0];
                  uProf.genreAffinities[g1] = Math.max(-1.0, (Number(uProf.genreAffinities[g1]) || 0) - (data.isSkip ? 0.08 : 0.16));
                }
              } catch {}
              uProf.lastActive = new Date().toISOString();
              saveUserProfile(cleanUser, uProf);
            }
          }
          if (cleanUser) {
            try {
              const rejectedTrack = {
                id: data.trackId || null,
                artist: data.rejectedArtist || '',
                title: data.trackTitle || '',
                genre: data.genre || '',
              };
              const prevId = data.previousTrackId || data.prevTrackId || null;
              const prevTrack = data.previousTrack || data.prevTrack || (prevId ? nasTracks.find((t) => String(t.id) === String(prevId)) : null) || null;
              const cat = ensureTrackCataloger();
              const prevPassport = prevTrack && cat ? cat.getPassport(prevTrack) : null;
              const rejectedPassport = cat && data.trackId ? cat.getPassport(rejectedTrack) : null;
              const event = data.isSkip ? 'skip' : 'dislike';
              userTransitions.recordEvent(cleanUser, rejectedTrack, event, {
                playedSeconds: data.playedSeconds,
                isManual: data.isManual,
                passport: rejectedPassport,
                prevTrack,
                prevPassport,
                nextPassport: rejectedPassport,
              });
            } catch {}
          }
          scheduleSaveNegativeFeedback();
          discoveryCache.removeByTrack(
            { id: data.trackId, artist: data.rejectedArtist, title: data.trackTitle },
            'user_dislike'
          );
          if (data.isSkip) {
            discoveryGuard.recordSkip(cleanUser);
          }
          console.log(`[Taktis Engine] Dislike feedback recorded (user=${cleanUser || 'global'}): seed=${sArt} rejected=${rArt} track=${data.trackId || data.trackTitle || ''}`);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, status: 'recorded' }));
      } catch (err) {
        const status = err?.statusCode || 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err?.message || 'Invalid JSON' }));
      }
      return;
    }

    // 2b. Delete Track from NAS Hard Disk & Rescan Library (Auth + Safe Async + Path Traversal Guard)
    if (pathname === '/api/tracks/delete' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        const data = await readRequestBody(req);
        const trackId = data.trackId;
        let relPath = data.path;

        if (!relPath && trackId) {
          const found = nasTracks.find((t) => t.id === trackId);
          if (found && found.path) {
            relPath = found.path;
          } else {
            try {
              const subRes = await querySubsonic('getSong.view', { id: trackId });
              relPath = subRes.song?.path;
            } catch {}
          }
        }

        if (!relPath) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: 'Could not resolve track path' }));
          return;
        }

        const musicRoot = path.resolve('/music');
        const fullPath = resolveLibraryTrackPath({ path: relPath }, musicRoot);

        if (!fullPath) {
          res.writeHead(403);
          res.end(JSON.stringify({ ok: false, error: 'Forbidden path: outside music directory' }));
          return;
        }

        let targetPath = fullPath;
        let songMeta = null;
        if (!fs.existsSync(targetPath) && trackId) {
          try {
            const subRes = await querySubsonic('getSong.view', { id: trackId });
            songMeta = subRes?.song || null;
            const freshRel = songMeta?.path;
            if (freshRel) {
              const candidate = resolveLibraryTrackPath({ path: freshRel }, musicRoot);
              if (candidate && fs.existsSync(candidate)) {
                targetPath = candidate;
              }
            }
          } catch {}
          if (!fs.existsSync(targetPath)) {
            const found = nasTracks.find((t) => t.id === trackId);
            if (found) songMeta = songMeta || found;
            if (found?.path) {
              const candidate = resolveLibraryTrackPath({ path: found.path }, musicRoot);
              if (candidate && fs.existsSync(candidate)) {
                targetPath = candidate;
              }
            }
          }
          // Fallback: Navidrome getSong.view returns virtual path (Artist/Album/Disc-Track - Title.ext),
          // so scan /music for the actual matching audio file on disk.
          if (!fs.existsSync(targetPath)) {
            const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const wantedTitle = norm(songMeta?.title || path.basename(targetPath, path.extname(targetPath)).replace(/^\d+(-\d+)?\s*-\s*/, ''));
            const wantedAlbum = norm(songMeta?.album || '');
            const audioExts = new Set(['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.wav', '.aac']);
            let bestMatch = null;
            let bestScore = 0;
            const walk = async (dir) => {
              let entries = [];
              try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
              for (const ent of entries) {
                const p = path.join(dir, ent.name);
                if (ent.isDirectory()) {
                  await walk(p);
                } else if (ent.isFile()) {
                  const ext = path.extname(ent.name).toLowerCase();
                  if (!audioExts.has(ext)) continue;
                  const stemNorm = norm(path.basename(ent.name, ext).replace(/^\d+[\s._-]*/, ''));
                  if (!wantedTitle || (!stemNorm.includes(wantedTitle) && !wantedTitle.includes(stemNorm))) continue;
                  let score = stemNorm === wantedTitle ? 10 : 5;
                  if (wantedAlbum && norm(p).includes(wantedAlbum)) score += 10;
                  if (score > bestScore) {
                    bestScore = score;
                    bestMatch = p;
                  }
                }
              }
            };
            if (wantedTitle && wantedTitle.length >= 3) {
              await walk(musicRoot);
              if (bestMatch && bestMatch.startsWith(musicRoot + path.sep)) {
                targetPath = bestMatch;
              }
            }
          }
        }

        let realMusicRoot;
        let realTarget;
        try {
          realMusicRoot = await fs.promises.realpath(musicRoot);
          realTarget = await fs.promises.realpath(targetPath);
        } catch {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'File not found on disk' }));
          return;
        }
        if (realTarget !== realMusicRoot && !realTarget.startsWith(realMusicRoot + path.sep)) {
          res.writeHead(403);
          res.end(JSON.stringify({ ok: false, error: 'Forbidden path' }));
          return;
        }

        if (fs.existsSync(realTarget)) {
          targetPath = realTarget;
          await fs.promises.unlink(targetPath);
          const lrcPath = targetPath.replace(/\.[^/.]+$/, '.lrc');
          if (lrcPath !== targetPath && fs.existsSync(lrcPath)) {
            await fs.promises.unlink(lrcPath).catch(() => {});
          }
          console.log(`[Taktis Engine] Successfully deleted: ${targetPath}`);
        } else {
          console.warn(`[Taktis Engine] File not found on disk: ${targetPath}`);
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'File not found on disk' }));
          return;
        }

        // In-memory filter & passport cleanup
        nasTracks = nasTracks.filter((t) => t.id !== trackId);
        if (trackCataloger && trackId && typeof trackCataloger.removePassport === 'function') {
          trackCataloger.removePassport(trackId);
        }

        // Rescan library on Navidrome
        try {
          await querySubsonic('startScan.view');
          console.log('[Taktis Engine] Rescan triggered on Navidrome.');
        } catch {}

        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, deleted: true }));
      } catch (err) {
        console.error('[Taktis Engine] Delete track error:', err);
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: 'Delete failed' }));
      }
      return;
    }

    // 2c. Discovery Auto-Promote Impression & Skip Cleanup Tracker
    if (pathname === '/api/discovery/impression' && req.method === 'POST') {
      try {
        const data = await readRequestBody(req);
        const { artist, title, id, event, skipped, playedSeconds, duration, username } = data;
        const cleanUser = sanitizeUsername(username || '');
        const normArt = getPrimaryArtist(artist || '');
        const normTit = normalizeText(title || '');
        const sig = `${normArt}:${normTit}`;
        const recordImpressionUserEvent = (eventName) => {
          if (!cleanUser) return;
          try {
            const track = {
              id: id || null,
              artist: artist || '',
              title: title || '',
              genre: data.genre || '',
              duration: Number(duration) || 0,
            };
            const prevId = data.previousTrackId || data.prevTrackId || null;
            const prevTrack = data.previousTrack || data.prevTrack || (prevId ? nasTracks.find((t) => String(t.id) === String(prevId)) : null) || null;
            const cat = ensureTrackCataloger();
            const prevPassport = prevTrack && cat ? cat.getPassport(prevTrack) : null;
            const nextPassport = cat ? cat.getPassport(track) : null;
            userTransitions.recordEvent(cleanUser, track, eventName, {
              playedSeconds: Number(playedSeconds) || 0,
              isManual: data.isManual,
              passport: nextPassport,
              prevTrack,
              prevPassport,
              nextPassport,
            });
          } catch {}
        };

        if (!id && (!normArt || !normTit)) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: 'artist and title (or id) required' }));
          return;
        }

        const isSkipEvent = event === 'skip' || Boolean(skipped);
        if (isSkipEvent) {
          recordImpressionUserEvent('skip');
          discoveryGuard.recordSkip(cleanUser);
          const skipRes = discoveryCache.recordSkip({
            id,
            artist,
            title,
            playedSeconds: Number(playedSeconds) || 0,
            duration: Number(duration) || 0,
          });
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            signature: sig,
            event: 'skip',
            cacheAction: skipRes.action,
            reason: skipRes.reason || null,
            fileDeleted: Boolean(skipRes.fileDeleted),
          }));
          return;
        }

        const engagementEvent = event === 'love' || event === 'unlove' ? event : 'full_play';
        if (engagementEvent === 'love' || engagementEvent === 'full_play') {
          recordImpressionUserEvent(engagementEvent === 'love' ? 'like' : 'completion');
        }
        const cacheEngagement = discoveryCache.recordEngagement({ id, artist, title, event: engagementEvent });

        const nowTs = Date.now();
        const dedupKey = `${req.socket?.remoteAddress || 'local'}:${sig}`;
        const lastTs = recentImpressionTimestamps.get(dedupKey) || 0;
        let currentCount = discoveryImpressions.get(sig) || 0;
        if (engagementEvent === 'full_play' && nowTs - lastTs > 60 * 1000) {
          currentCount += 1;
          discoveryImpressions.set(sig, currentCount);
          recentImpressionTimestamps.set(dedupKey, nowTs);
          if (recentImpressionTimestamps.size > 1000) {
            const oldest = recentImpressionTimestamps.keys().next().value;
            if (oldest) recentImpressionTimestamps.delete(oldest);
          }
          console.log(`[Taktis Engine] Discovery impression for "${sig}": count=${currentCount}`);
        }

        // If played 2 times or loved, flag for auto-promotion to NAS
        const autoPromote = currentCount >= 2 || Boolean(cacheEngagement?.promoteToNas);
        res.writeHead(200);
        res.end(JSON.stringify({
          ok: true,
          signature: sig,
          count: currentCount,
          autoPromote,
          loved: Boolean(cacheEngagement?.loved),
        }));
      } catch (err) {
        res.writeHead(err?.statusCode || 500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 2c-bis. Discovery Guard & Cache Diagnostics
    if (pathname === '/api/discovery/diagnostics' && req.method === 'GET') {
      if (!isAuthorizedOptionalAdmin(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const qUser = sanitizeUsername(reqUrl.searchParams.get('username') || '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        cache: discoveryCache.getStats(),
        guard: discoveryGuard.getDiagnostics(qUser || null),
      }));
      return;
    }

    // 2c-ter. Manual LRU Cache Prune (Auth-protected)
    if (pathname === '/api/discovery/cache/prune' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const summary = discoveryCache.pruneExpiredAndEnforceLru();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, summary }));
      return;
    }

    // 2d. Spotify Ground Truth Dump Endpoint (Auth-protected Spicetify Bridge)
    if (pathname === '/api/spotify/dump' && req.method === 'POST') {
      if (!isAuthorizedAdminRequest(req)) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      try {
        const dump = await readRequestBody(req);
        if (!dump || typeof dump !== 'object' || (!dump.seed && !Array.isArray(dump.queue))) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: 'Invalid dump payload' }));
          return;
        }
        const dumpFile = path.join(DATA_DIR, 'spotify_ground_truth.json');
        let dumps = [];
        if (fs.existsSync(dumpFile)) {
          try { dumps = JSON.parse(fs.readFileSync(dumpFile, 'utf8')); } catch {}
        }
        if (!Array.isArray(dumps)) dumps = [];
        dumps.push(dump);
        await scheduleQueuedJsonWrite(dumpFile, dumps);
        console.log(`[Taktis Engine] 🎯 Ricevuta coda Spotify per: ${dump?.seed?.artist} - ${dump?.seed?.title} (${dump?.queue?.length || 0} tracce). Totale dump: ${dumps.length}`);
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, totalDumps: dumps.length }));
      } catch (err) {
        res.writeHead(err?.statusCode || 500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/sync' || pathname === '/api/index/refresh') {
      if (pathname === '/api/index/refresh' && !isAuthorizedOptionalAdmin(req)) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const force = pathname === '/api/index/refresh' || reqUrl.searchParams.get('force') === '1';
      await syncNasTracks(force);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, count: nasTracks.length, lastSync: lastSyncTime }));
      return;
    }

    if (pathname === '/api/nas-tracks') {
      if (nasTracks.length === 0) await syncNasTracks();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        count: nasTracks.length,
        songs: nasTracks.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          duration: t.duration,
          coverArt: t.coverArt,
          genre: t.genre,
          year: t.year,
        }))
      }));
      return;
    }

    // 3b. 16-Coordinate Vector & Tag Warmup for all newly indexed tracks
    if (pathname === '/api/vectors/warmup') {
      if (!isAuthorizedOptionalAdmin(req)) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      await syncNasTracks();
      const warmed = await warmupTrackVectors();
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, totalTracks: nasTracks.length, warmedArtists: warmed }));
      return;
    }

    // 4. Autoplay Queue: 3 NAS : 1 Discovery (Supports POST JSON & GET query params)
    if (pathname === '/api/recommendations/autoplay') {
      let bodyData = {};
      if (req.method === 'POST') {
        bodyData = await readRequestBody(req);
      }

      const seedId = bodyData.currentTrackId || bodyData.seedTrackId || reqUrl.searchParams.get('seedTrackId');
      const anchorSeedId = bodyData.anchorSeedId || reqUrl.searchParams.get('anchorSeedId') || seedId || null;
      const sessionId = String(bodyData.sessionId || reqUrl.searchParams.get('sessionId') || '').trim().slice(0, 128) || null;
      const autoplaySession = sessionId ? getAutoplaySession(sessionId) : null;
      const isReplenish = bodyData.isReplenish === true || reqUrl.searchParams.get('isReplenish') === 'true';
      const rawSlotOffset = bodyData.slotOffset ?? bodyData.queuePosition ?? reqUrl.searchParams.get('slotOffset');
      const slotOffset = Number.isFinite(Number(rawSlotOffset)) ? Math.max(0, Math.round(Number(rawSlotOffset))) : 0;
      const recentHistory = Array.isArray(bodyData.recentHistoryTrackIds) ? bodyData.recentHistoryTrackIds : [];
      const count = parseInt(bodyData.count || reqUrl.searchParams.get('count') || '30', 10);
      const enableDisc = bodyData.enableDiscovery !== undefined
        ? Boolean(bodyData.enableDiscovery)
        : reqUrl.searchParams.get('enableDiscovery') !== 'false';
      const rawDebug = reqUrl.searchParams.get('debug');
      const debugFlag = bodyData.debug === true || String(bodyData.debug) === '1'
        || rawDebug === '1' || rawDebug === 'true';
      const rawIncludeDiagnostics = reqUrl.searchParams.get('includeDiagnostics');
      const includeDiagnostics = debugFlag
        || bodyData.includeDiagnostics === true || String(bodyData.includeDiagnostics) === 'true'
        || rawIncludeDiagnostics === 'true' || rawIncludeDiagnostics === '1';
      const rawDebugSeed = bodyData.debugSeed ?? reqUrl.searchParams.get('debugSeed');
      const debugSeed = rawDebugSeed !== undefined && rawDebugSeed !== null && rawDebugSeed !== '' && Number.isFinite(Number(rawDebugSeed))
        ? Number(rawDebugSeed)
        : null;
      const rawQueueMode = String(bodyData.queueMode || reqUrl.searchParams.get('queueMode') || '').trim().toLowerCase();
      const queueMode = ['pure', 'balanced', 'affinity'].includes(rawQueueMode) ? rawQueueMode : null;
      const rawAllowInfiniteDrift = bodyData.allowInfiniteDrift ?? reqUrl.searchParams.get('allowInfiniteDrift');
      const allowInfiniteDrift = rawAllowInfiniteDrift === true
        || String(rawAllowInfiniteDrift) === 'true' || String(rawAllowInfiniteDrift) === '1';

      const excludeList = [
        ...(Array.isArray(bodyData.excludeTrackIds) ? bodyData.excludeTrackIds : []),
        ...(reqUrl.searchParams.get('excludeIds') || '').split(',').filter(Boolean)
      ];
      const excludeIds = new Set(excludeList);
      if (autoplaySession) {
        for (const sid of autoplaySession.ids) excludeIds.add(String(sid));
      }
      // Never let the current seed be excluded by the session mirror (it may be the anchor itself).
      if (seedId) excludeIds.delete(String(seedId));

      let seedSong = null;
      if (seedId) {
        seedSong = nasTracks.find((t) => t.id === seedId);
        if (!seedSong) {
          try {
            const baseUrl = String(seedId).startsWith('ext-deezer-') ? REMOTE_PROXY_URL : NAVIDROME_URL;
            const subRes = await querySubsonic('getSong.view', { id: seedId }, baseUrl);
            seedSong = subRes.song;
          } catch {}
        }
      }

      // Check if client provided complete current track metadata directly (e.g. from Deezer / external stream)
      if (!seedSong && (bodyData.currentTrack || bodyData.artist || bodyData.seedArtist)) {
        const ct = bodyData.currentTrack || {};
        const ctArtist = ct.artist || bodyData.artist || bodyData.seedArtist;
        const ctTitle = ct.title || bodyData.title || bodyData.seedTitle || 'Unknown';
        const ctGenre = ct.genre || bodyData.genre || '';
        if (ctArtist && ctArtist !== 'Unknown') {
          seedSong = {
            id: seedId || ct.id || `ext-seed-${Date.now()}`,
            title: ctTitle,
            artist: ctArtist,
            genre: ctGenre,
            album: ct.album || bodyData.album || 'Online Stream',
            duration: ct.duration || bodyData.duration || 210,
            coverArt: ct.coverArt || bodyData.coverArt,
          };
          console.log(`[Taktis Engine] Anchored directly on external/Deezer seed: ${seedSong.artist} - ${seedSong.title}`);
        }
      }

      // Se il brano corrente è uno stream esterno (es. ext-deezer-...) o non trovato sul NAS,
      // usa come ancora il brano più recente valido presente nella history recente inviata dall'app
      if (!seedSong && recentHistory.length > 0) {
        for (let i = recentHistory.length - 1; i >= 0; i--) {
          const histId = recentHistory[i];
          const found = nasTracks.find((t) => t.id === histId);
          if (found) {
            seedSong = found;
            console.log(`[Taktis Engine] Fallback anchor selected from history: ${seedSong.artist} - ${seedSong.title} (${seedSong.id})`);
            break;
          }
        }
      }

      if (!seedSong && nasTracks.length > 0) {
        seedSong = nasTracks[Math.floor(Math.random() * nasTracks.length)];
      }

      if (!seedSong) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No seed song available', queue: [] }));
        return;
      }

      const trajectoryMode = bodyData.trajectoryMode || reqUrl.searchParams.get('trajectoryMode') || 'balanced';
      const clientUser = bodyData.username || reqUrl.searchParams.get('username') || '';
      const rawProgress = bodyData.playbackProgress ?? reqUrl.searchParams.get('playbackProgress');
      const discoveryContext = {
        isSkip: Boolean(bodyData.isSkip || reqUrl.searchParams.get('isSkip') === 'true'),
        isPrefetch: Boolean(bodyData.isPrefetch || reqUrl.searchParams.get('isPrefetch') === 'true'),
        isReplenish,
        slotOffset,
        playbackProgress: rawProgress !== undefined && rawProgress !== null && rawProgress !== ''
          ? Number(rawProgress)
          : null,
      };
      // Infinite queue replenish: keep hop/veto/context locks and cadence phase anchored to original seed.
      let anchorSeedSong = null;
      if (anchorSeedId) {
        anchorSeedSong = nasTracks.find((t) => String(t.id) === String(anchorSeedId)) || null;
        if (!anchorSeedSong && String(anchorSeedId) === String(seedSong?.id)) anchorSeedSong = seedSong;
      }
      if (!anchorSeedSong) anchorSeedSong = seedSong;

      // Resolve previous track for manual transition tracking
      const prevTrackId = bodyData.previousTrackId || bodyData.prevTrackId || (recentHistory.length ? recentHistory[recentHistory.length - 1] : null);
      const prevTrackForListen = bodyData.previousTrack || bodyData.prevTrack || (prevTrackId ? nasTracks.find((t) => String(t.id) === String(prevTrackId)) : null) || null;

      // Increment organic user taste profile on manually played seed tracks
      if (clientUser && seedSong && !bodyData.isAutoplay && !bodyData.currentTrack?.isAutoplay) {
        recordUserListen(clientUser, seedSong, true, prevTrackForListen);
      }

      const cleanTransitionUser = sanitizeUsername(clientUser);
      const transitionScorer = (cleanTransitionUser && (queueMode === 'affinity' || userTransitions.hasUserData(cleanTransitionUser)))
        ? (prevT, candT, candP) => {
            const rawScore = userTransitions.scoreTransition(cleanTransitionUser, prevT, candT, candP);
            return (Math.max(-1, Math.min(1, rawScore)) + 1) / 2;
          }
        : null;

      const rawQueue = await generateAutoplayQueue(seedSong, count, excludeIds, enableDisc, recentHistory, trajectoryMode, clientUser, discoveryContext, anchorSeedSong, { anchorSeedId, isReplenish, slotOffset, includeDiagnostics, debugSeed, queueMode, allowInfiniteDrift, transitionScorer });
      // 100% session anti-repeat: filter by both ID and normalized artist::title key.
      const seenBatchIds = new Set();
      const seenBatchKeys = new Set();
      const queue = (rawQueue || []).filter((t) => {
        if (!t) return false;
        const tid = String(t.id || '');
        if (autoplaySession && autoplaySession.ids.has(tid)) return false;
        const key = sessionTrackKey(t);
        if (autoplaySession && key && autoplaySession.keys.has(key)) return false;
        if (tid && seenBatchIds.has(tid)) return false;
        if (key && seenBatchKeys.has(key)) return false;
        if (tid) seenBatchIds.add(tid);
        if (key) seenBatchKeys.add(key);
        return true;
      });
      if (autoplaySession) registerAutoplaySessionTracks(autoplaySession, queue);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ seed: seedSong, anchorSeedId: anchorSeedSong?.id || seedSong.id, sessionId, isReplenish, queue, count: queue.length }));
      // External Discovery cache refresh runs AFTER the response (never blocks queue latency).
      if (enableDisc && !isReplenish && trajectoryMode !== 'deep_vault') {
        warmDiscoveryCacheInBackground(seedSong);
      }
      return;
    }

    // 4b. Time Capsule ("Rediscover Forgotten Favorites")
    if (pathname === '/api/recommendations/time-capsule') {
      let bodyData = {};
      if (req.method === 'POST') {
        bodyData = await readRequestBody(req);
      }
      if (nasTracks.length === 0) await syncNasTracks();
      const effCfg = engineConfig.getEffectiveConfig();
      const minPlays = Number(bodyData.minPlays ?? reqUrl.searchParams.get('minPlays') ?? effCfg.timeCapsuleMinPlays);
      const minDays = Number(bodyData.minDays ?? reqUrl.searchParams.get('minDays') ?? effCfg.timeCapsuleMinDays);
      const count = parseInt(bodyData.count || reqUrl.searchParams.get('count') || '25', 10);
      const excludeList = [
        ...(Array.isArray(bodyData.excludeTrackIds) ? bodyData.excludeTrackIds : []),
        ...(reqUrl.searchParams.get('excludeIds') || '').split(',').filter(Boolean),
      ];
      const result = buildTimeCapsule({
        nasTracks,
        minPlays,
        minDays,
        count,
        excludeIds: new Set(excludeList),
        getPrimaryArtist,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    // 4c. 3D Transition Mix (Track A -> Track B)
    if (pathname === '/api/recommendations/transition' && req.method === 'POST') {
      const bodyData = await readRequestBody(req);
      if (nasTracks.length === 0) await syncNasTracks();
      const cat = getOrInitCataloger();
      const idA = bodyData.seedTrackIdA || bodyData.trackIdA || bodyData.seedA?.id;
      const idB = bodyData.seedTrackIdB || bodyData.trackIdB || bodyData.seedB?.id;
      const seedA = (idA && nasTracks.find((t) => t.id === idA)) || bodyData.seedA || null;
      const seedB = (idB && nasTracks.find((t) => t.id === idB)) || bodyData.seedB || null;
      if (!seedA || !seedB) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Both seedA and seedB tracks are required' }));
        return;
      }
      const count = parseInt(bodyData.count || '12', 10);
      const excludeIds = new Set(Array.isArray(bodyData.excludeTrackIds) ? bodyData.excludeTrackIds : []);
      const result = generateTransitionQueue({
        seedA,
        seedB,
        count,
        excludeIds,
        nasTracks,
        cataloger: cat,
        normalizeText,
        getPrimaryArtist,
      });
      res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    // 5. Smart Mix (/api/mixes/smart)
    if (pathname === '/api/mixes/smart') {
      const mode = reqUrl.searchParams.get('mode') || 'tracks';
      const count = parseInt(reqUrl.searchParams.get('count') || '25', 10);
      if (nasTracks.length === 0) await syncNasTracks();
      const songs = await generateSmartMix(mode, count);
      res.writeHead(200);
      res.end(JSON.stringify({ mode, count: songs.length, songs }));
      return;
    }

    // 6. Daily Discovery Mix
    if (pathname === '/api/mixes/daily') {
      if (nasTracks.length === 0) await syncNasTracks();
      const songs = await generateSmartMix('tracks', 25);
      res.writeHead(200);
      res.end(JSON.stringify({ name: 'Daily Discovery Mix', songs }));
      return;
    }

    // 7. Artist Radio
    if (pathname === '/api/mixes/artist') {
      const artist = reqUrl.searchParams.get('artist');
      const clientUser = reqUrl.searchParams.get('username') || '';
      if (!artist) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'artist param required' }));
        return;
      }
      if (nasTracks.length === 0) await syncNasTracks();
      const normArtist = getPrimaryArtist(artist);
      const artistTracks = nasTracks.filter((t) => getPrimaryArtist(t.artist || '') === normArtist);
      const artistSeed = artistTracks.length > 0
        ? artistTracks[Math.floor(Math.random() * artistTracks.length)]
        : { artist, title: artist };

      const artistPicks = shuffleArray(artistTracks).slice(0, 3);
      const similarPicks = await generateAutoplayQueue(
        artistSeed,
        22,
        new Set(artistPicks.map((p) => p.id)),
        true,
        [],
        'balanced',
        clientUser
      );
      const combined = [...artistPicks, ...similarPicks];
      res.writeHead(200);
      res.end(JSON.stringify({ name: `Radio ${artist}`, songs: combined }));
      return;
    }

    // 7b. Personalized Recommendations Hub (Taktis Engine 3.0 Unified Endpoint)
    // Works seamlessly in BOTH modes:
    //   - Local NAS-only (REMOTE_PROXY_URL unset): 100% playable NAS picks via 3D Matrix
    //   - Hybrid / Extended OpenSubsonic (REMOTE_PROXY_URL set): blends 3D Matrix NAS picks + ✨ Discovery
    if (pathname === '/api/recommendations/hub') {
      if (nasTracks.length === 0) await syncNasTracks();
      const tab = (reqUrl.searchParams.get('tab') || '').toLowerCase();
      const moodParam = (reqUrl.searchParams.get('mood') || 'workout').toLowerCase();
      const genreParam = (reqUrl.searchParams.get('genre') || 'all').toLowerCase();
      const queryParam = (reqUrl.searchParams.get('query') || '').trim();
      const limit = Math.min(Math.max(parseInt(reqUrl.searchParams.get('limit') || '30', 10) || 30, 5), 50);
      const clientUser = reqUrl.searchParams.get('username') || '';
      const prof = getUserTasteProfile(clientUser);
      const hasRemoteProxy = Boolean(REMOTE_PROXY_URL);
      const playable = nasTracks.filter((t) => !isSeasonalOrJunkTrack(t));
      const cat = ensureTrackCataloger();

      // Helper: interleave arrays with dedup and per-artist cap
      const mergeWithVariety = (lists, maxCount, maxPerArtist = 2) => {
        const out = [];
        const seenIds = new Set();
        const seenSigs = new Set();
        const artCounts = new Map();
        const maxLen = Math.max(0, ...lists.map((l) => l.length));
        for (let i = 0; i < maxLen && out.length < maxCount; i++) {
          for (const list of lists) {
            if (i >= list.length || out.length >= maxCount) continue;
            const s = list[i];
            if (!s || !s.id || seenIds.has(s.id)) continue;
            const sig = `${normalizeText(s.artist || '')}:${normalizeText(s.title || '')}`;
            if (seenSigs.has(sig)) continue;
            const art = getPrimaryArtist(s.artist || '');
            if (art && (artCounts.get(art) || 0) >= maxPerArtist) continue;
            seenIds.add(s.id);
            seenSigs.add(sig);
            if (art) artCounts.set(art, (artCounts.get(art) || 0) + 1);
            out.push(s);
          }
        }
        return out;
      };

      // Tabbed 3D Engine Mode (used by Taktis "Consigliati" Hub)
      if (tab === 'stats' || tab === 'deep_cuts' || tab === 'mood' || tab === 'artist') {
        let songs = [];

        if (tab === 'stats') {
          // Pick 3 diverse seed tracks from user's top-affinity artists (or top played/starred NAS)
          const topArtists = Object.entries(prof?.artistAffinities || {})
            .sort((a, b) => (b[1]?.affinity || 0) - (a[1]?.affinity || 0))
            .map(([k]) => k)
            .filter((k) => nasArtists.has(k))
            .slice(0, 10);

          const seedTracks = [];
          const usedSeedArts = new Set();
          for (const art of shuffleArray(topArtists)) {
            const artTracks = playable.filter((t) => getPrimaryArtist(t.artist || '') === art);
            if (artTracks.length > 0 && !usedSeedArts.has(art)) {
              seedTracks.push(artTracks[Math.floor(Math.random() * artTracks.length)]);
              usedSeedArts.add(art);
            }
            if (seedTracks.length >= 3) break;
          }
          if (seedTracks.length < 3) {
            const played = shuffleArray(playable.filter((t) => (t.playCount || 0) > 0 || t.starred));
            for (const t of [...played, ...shuffleArray(playable)]) {
              const art = getPrimaryArtist(t.artist || '');
              if (!usedSeedArts.has(art)) {
                seedTracks.push(t);
                usedSeedArts.add(art);
              }
              if (seedTracks.length >= 3) break;
            }
          }

          const perSeed = Math.ceil(limit / Math.max(1, seedTracks.length)) + 4;
          const queues = await Promise.all(
            seedTracks.map((seed) =>
              generateAutoplayQueue(
                seed,
                perSeed,
                new Set([seed.id]),
                hasRemoteProxy,
                [],
                hasRemoteProxy ? 'explorer' : 'balanced',
                clientUser
              ).catch(() => [])
            )
          );
          // In hybrid mode, bubble discovery picks near the top while keeping strong 3D NAS picks
          const discoveryFirst = queues.map((q) => [
            ...q.filter((s) => s.isDiscovery),
            ...q.filter((s) => !s.isDiscovery && (s.playCount || 0) === 0),
            ...q.filter((s) => !s.isDiscovery && (s.playCount || 0) > 0),
          ]);
          songs = mergeWithVariety(discoveryFirst, limit, 2);
        } else if (tab === 'deep_cuts') {
          // Unplayed / rarely played gems aligned with user's taste profile & 3D Matrix
          const topArtistSet = new Set(
            Object.entries(prof?.artistAffinities || {})
              .sort((a, b) => (b[1]?.affinity || 0) - (a[1]?.affinity || 0))
              .slice(0, 20)
              .map(([k]) => k)
          );
          const unplayed = playable.filter((t) => (t.playCount || 0) === 0 && !t.starred);
          const pool = unplayed.length >= 15 ? unplayed : playable.filter((t) => (t.playCount || 0) <= 2);

          const scored = pool.map((t) => {
            const art = getPrimaryArtist(t.artist || '');
            const pp = cat.getPassport(t);
            let score = Math.random() * 15;
            if (topArtistSet.has(art)) score += 35;
            if (pp && pp.genres4 && pp.genres4.length > 0) score += 10;
            return { song: t, score };
          });
          scored.sort((a, b) => b.score - a.score);
          const localGems = scored.slice(0, limit * 2).map((x) => x.song);

          if (hasRemoteProxy && localGems.length > 0) {
            const seed = localGems[Math.floor(Math.random() * Math.min(5, localGems.length))];
            const extQueue = await generateAutoplayQueue(seed, 16, new Set([seed.id]), true, [], 'explorer', clientUser).catch(() => []);
            const extOnly = extQueue.filter((s) => s.isDiscovery);
            songs = mergeWithVariety([extOnly, localGems], limit, 2);
          } else {
            songs = mergeWithVariety([localGems], limit, 2);
          }
        } else if (tab === 'mood') {
          const isWorkout = /workout|adrenalina|energia|gym|cardio/.test(moodParam);
          const isChill = /chill|notturno|relax|ambient|sleep|focus/.test(moodParam);
          const isPop = /pop|melodico|dance|party/.test(moodParam);
          const isRock = /rock|indie|alt|metal|punk/.test(moodParam);

          const genrePatterns = {
            pop: /pop|synth.?pop|dance.?pop|indie.?pop|k-?pop|italo/,
            rock: /rock|punk|post.?punk|grunge|britpop|shoegaze|garage|classic.?rock/,
            hiphop: /hip.?hop|rap|trap|boom.?bap|drill|r&b/,
            electronic: /electro|house|techno|edm|synthwave|dnb|drum.?and.?bass|ambient|trance|dubstep|club/,
            indie: /indie|alt|bedroom|dream.?pop|lo-?fi|folk/,
            funk_soul: /funk|soul|disco|r&b|groove|boogie|motown|mediterranean/,
            jazz: /jazz|bossa|swing|blues|fusion|lounge/,
            metal: /metal|hardcore|thrash|doom|djent|prog.?metal/,
            italian: /italian|italo|cantaut|napoli|neapolitan|trap.?it/,
            hyperpop: /hyperpop|brat|pc.?music|glitch|electroclash/,
          };
          const genreRe = genreParam && genreParam !== 'all' ? genrePatterns[genreParam] || new RegExp(genreParam.replace(/[^a-z0-9]/g, ''), 'i') : null;

          const scored = playable.map((t) => {
            const pp = cat.getPassport(t);
            const gStr = `${(pp?.genres4 || []).join(' ')} ${pp?.superFamily || ''} ${pp?.scene || ''} ${t.genre || ''}`.toLowerCase();
            const ac = pp?.acoustic || null;
            const energy = typeof ac?.energy === 'number' ? ac.energy : null;
            const tempo = typeof ac?.tempo === 'number' ? ac.tempo : null;
            const dance = typeof ac?.danceability === 'number' ? ac.danceability : null;
            const valence = typeof ac?.valence === 'number' ? ac.valence : null;
            let score = Math.random() * 8;

            if (genreRe) {
              if (genreRe.test(gStr)) {
                score += 65;
              } else {
                score -= 55;
              }
            }

            if (isWorkout) {
              if (energy !== null) score += energy >= 0.68 ? 40 : energy <= 0.4 ? -30 : 5;
              if (tempo !== null) score += tempo >= 118 ? 20 : tempo < 90 ? -15 : 0;
              if (dance !== null && dance >= 0.65) score += 15;
              if (/electro|house|techno|edm|dance|hyperpop|trap|hip.?hop|metal|punk|hard.?rock|drum.?and.?bass|phonk/.test(gStr)) score += 30;
              if (/ambient|lullaby|ballad|classical|acoustic|chill|lo-?fi/.test(gStr)) score -= 35;
            } else if (isChill) {
              if (energy !== null) score += energy <= 0.48 ? 42 : energy >= 0.72 ? -35 : 0;
              if (tempo !== null && tempo <= 105) score += 18;
              if (/chill|ambient|lo-?fi|acoustic|downtempo|trip.?hop|jazz|soul|dream.?pop|folk|ballad|indie/.test(gStr)) score += 32;
              if (/metal|hardcore|punk|techno|trap|edm|hyperpop/.test(gStr)) score -= 35;
            } else if (isPop) {
              if (/pop|synth.?pop|dance.?pop|disco|funk|r&b|indie.?pop|italo/.test(gStr)) score += 38;
              if (valence !== null && valence >= 0.5) score += 18;
              if (dance !== null && dance >= 0.6) score += 15;
              if (/metal|death|black.?metal|hardcore|noise/.test(gStr)) score -= 35;
            } else if (isRock) {
              if (/rock|indie|alt|punk|post.?punk|grunge|britpop|shoegaze|metal|garage/.test(gStr)) score += 42;
              if (/trap|reggaeton|k-?pop|edm|techno/.test(gStr)) score -= 25;
            } else {
              score += 15;
            }
            return { song: t, score };
          });

          scored.sort((a, b) => b.score - a.score);
          const topLocal = shuffleArray(scored.slice(0, Math.min(scored.length, limit * 3)).filter((x) => x.score > 10)).map((x) => x.song);

          if (hasRemoteProxy && topLocal.length > 0) {
            const seed = topLocal[0];
            const extQueue = await generateAutoplayQueue(seed, 16, new Set([seed.id]), true, [], 'explorer', clientUser).catch(() => []);
            const extOnly = extQueue.filter((s) => s.isDiscovery);
            songs = mergeWithVariety([extOnly, topLocal], limit, 2);
          } else {
            songs = mergeWithVariety([topLocal], limit, 2);
          }
        } else if (tab === 'artist' && queryParam) {
          const normArtist = getPrimaryArtist(queryParam);
          const artistTracks = playable.filter((t) => getPrimaryArtist(t.artist || '') === normArtist);
          const artistSeed = artistTracks.length > 0
            ? artistTracks[Math.floor(Math.random() * artistTracks.length)]
            : { artist: queryParam, title: queryParam };
          const queue = await generateAutoplayQueue(
            artistSeed,
            limit,
            new Set(artistTracks.map((t) => t.id)),
            hasRemoteProxy,
            [],
            hasRemoteProxy ? 'explorer' : 'balanced',
            clientUser
          ).catch(() => []);
          songs = mergeWithVariety([queue, artistTracks], limit, 2);
        }

        res.writeHead(200);
        res.end(JSON.stringify({
          ok: true,
          tab,
          mode: hasRemoteProxy ? 'hybrid' : 'local',
          externalDiscoveryEnabled: hasRemoteProxy,
          songs: songs.slice(0, limit),
        }));
        return;
      }

      // Default legacy overview response (no ?tab= param)
      const topArtists = Object.entries(prof?.artistAffinities || {})
        .sort((a, b) => (b[1]?.affinity || 0) - (a[1]?.affinity || 0))
        .map(([k]) => k)
        .filter((k) => nasArtists.has(k))
        .slice(0, 6);

      const quickMix = await generateSmartMix('tracks', 18);
      const deepGems = shuffleArray(playable.filter((t) => (t.playCount || 0) === 0)).slice(0, 15);
      let discoveryTrack = null;
      if (hasRemoteProxy && quickMix.length > 0) {
        const s0 = quickMix[0];
        const sClus = await getArtistGenreClusters(s0.artist, s0.genre);
        const lfm = await fetchLastFmSimilar(s0.artist, s0.title, sClus).catch(() => null);
        const dRes = await fetchDiscoveryTrack(s0, lfm, null, sClus, new Map(), null, new Set(), new Map(), 1, 11, clientUser, prof).catch(() => null);
        if (dRes) discoveryTrack = [dRes];
      }

      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        mode: hasRemoteProxy ? 'hybrid' : 'local',
        externalDiscoveryEnabled: hasRemoteProxy,
        topArtists,
        quickMix,
        deepGems,
        discoveryPicks: discoveryTrack || [],
        tracksIndexed: nasTracks.length,
      }));
      return;
    }

    // 7c. BPM Finder (/api/bpm?target=128&tolerance=6&limit=60)
    if (pathname === '/api/bpm') {
      if (nasTracks.length === 0) await syncNasTracks();
      const targetBpm = parseFloat(reqUrl.searchParams.get('target') || '120');
      const tolerance = Math.min(Math.max(parseFloat(reqUrl.searchParams.get('tolerance') || '6') || 6, 1), 30);
      const limit = Math.min(Math.max(parseInt(reqUrl.searchParams.get('limit') || '60', 10) || 60, 5), 200);
      const cat = ensureTrackCataloger();

      if (isNaN(targetBpm) || targetBpm < 40 || targetBpm > 240) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'target BPM must be between 40 and 240' }));
        return;
      }

      const matches = [];
      for (const t of nasTracks) {
        if (isSeasonalOrJunkTrack(t)) continue;
        const pp = cat.getPassport(t);
        const bpm = Number(pp?.acoustic?.tempo || t.bpm || 0);
        if (!bpm || bpm < 40 || bpm > 250) continue;
        // Match direct BPM or half/double-time equivalent within tolerance
        const directDiff = Math.abs(bpm - targetBpm);
        const halfDiff = Math.abs(bpm * 2 - targetBpm);
        const doubleDiff = Math.abs(bpm / 2 - targetBpm);
        const diff = Math.min(directDiff, halfDiff + 2, doubleDiff + 2);
        if (diff <= tolerance) {
          matches.push({
            song: { ...t, bpm: Math.round(bpm) },
            diff,
          });
        }
      }
      matches.sort((a, b) => a.diff - b.diff);
      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        target: targetBpm,
        tolerance,
        count: matches.length,
        songs: matches.slice(0, limit).map((m) => m.song),
      }));
      return;
    }

    // 7d. Taktis Connect — Heartbeat & Command Drain
    if (pathname === '/api/connect/heartbeat' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const deviceId = String(body.deviceId || '').trim();
      const username = String(body.username || '').trim().toLowerCase();
      if (!deviceId || !username) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'deviceId and username required' }));
        return;
      }
      pruneStaleConnectState();
      const prevRecord = connectDevices.get(deviceId);
      let controlledBy = prevRecord?.controlledBy || null;
      if (controlledBy) {
        const ctrlDev = connectDevices.get(controlledBy.deviceId);
        if (!ctrlDev || Date.now() - ctrlDev.lastSeen > 120000) {
          controlledBy = null;
        }
      }
      const updatedRecord = {
        deviceId,
        deviceName: String(body.deviceName || 'Taktis Device').slice(0, 60),
        deviceType: String(body.deviceType || 'phone'),
        username,
        isPlaying: Boolean(body.isPlaying),
        currentSong: sanitizeClientSongPayload(body.currentSong),
        position: Number(body.position || 0),
        duration: Number(body.duration || 0),
        volume: typeof body.volume === 'number' ? Math.max(0, Math.min(150, Math.round(body.volume))) : (prevRecord?.volume ?? 100),
        volumeMax: typeof body.volumeMax === 'number' ? Math.max(100, Math.min(150, Math.round(body.volumeMax))) : (prevRecord?.volumeMax ?? 150),
        volumeStep: typeof body.volumeStep === 'number' ? Math.max(1, Math.min(25, Math.round(body.volumeStep))) : (prevRecord?.volumeStep ?? 10),
        isShuffle: Boolean(body.isShuffle),
        repeatMode: body.repeatMode || 'off',
        isAutoplayEnabled: body.isAutoplayEnabled !== false,
        userQueue: Array.isArray(body.userQueue) ? body.userQueue.slice(0, 40).map(sanitizeClientSongPayload).filter(Boolean) : [],
        autoplayQueue: Array.isArray(body.autoplayQueue) ? body.autoplayQueue.slice(0, 40).map(sanitizeClientSongPayload).filter(Boolean) : [],
        eqState: body.eqState && typeof body.eqState === 'object' ? body.eqState : (prevRecord?.eqState || null),
        controlledBy,
        lastSeen: Date.now(),
        rev: ++connectRevCounter,
      };
      connectDevices.set(deviceId, updatedRecord);
      notifyStateWaiters(deviceId, updatedRecord);
      const pending = connectCommands.get(deviceId) || [];
      if (pending.length > 0) connectCommands.set(deviceId, []);

      // Also attach active Jam participant count & pending playlist offers if this device is hosting a Jam
      let hostingJam = null;
      let pendingPlaylistOffers = [];
      for (const room of jamRooms.values()) {
        if (room.hostDeviceId === deviceId) {
          hostingJam = {
            code: room.code,
            guestToken: room.guestToken,
            allowFullControl: room.allowFullControl,
            guests: Array.from(room.guests.values()).map((g) => ({ id: g.id, name: g.name })),
          };
          if (room.playlistOffers && room.playlistOffers.length > 0) {
            pendingPlaylistOffers = room.playlistOffers.filter((o) => o.targetDeviceId === deviceId);
          }
          break;
        }
      }

      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, pendingCommands: pending, hostingJam, controlledBy, pendingPlaylistOffers }));
      return;
    }

    // 7d-bis. Taktis Connect — Claim / Release / Kick remote controller
    if (pathname === '/api/connect/claim' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const targetDeviceId = String(body.targetDeviceId || '').trim();
      const fromDeviceId = String(body.fromDeviceId || '').trim();
      const fromName = String(body.fromName || 'Dispositivo').slice(0, 60);
      const username = String(body.username || '').trim().toLowerCase();
      const target = connectDevices.get(targetDeviceId);
      if (!target || !fromDeviceId || target.username !== username) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Target device not found' }));
        return;
      }
      target.controlledBy = { deviceId: fromDeviceId, deviceName: fromName, since: Date.now() };
      target.rev = ++connectRevCounter;
      notifyStateWaiters(targetDeviceId, target);
      const list = connectCommands.get(targetDeviceId) || [];
      list.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fromDeviceId,
        fromName,
        action: 'controller_connected',
        payload: { deviceId: fromDeviceId, deviceName: fromName },
        ts: Date.now(),
      });
      connectCommands.set(targetDeviceId, list.slice(-25));
      notifyCommandWaiters(targetDeviceId);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/api/connect/release' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const targetDeviceId = String(body.targetDeviceId || '').trim();
      const fromDeviceId = String(body.fromDeviceId || '').trim();
      const fromName = String(body.fromName || 'Dispositivo').slice(0, 60);
      const target = connectDevices.get(targetDeviceId);
      if (target && (!target.controlledBy || target.controlledBy.deviceId === fromDeviceId)) {
        target.controlledBy = null;
        target.rev = ++connectRevCounter;
        notifyStateWaiters(targetDeviceId, target);
        const list = connectCommands.get(targetDeviceId) || [];
        list.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          fromDeviceId,
          fromName,
          action: 'controller_disconnected',
          payload: { deviceId: fromDeviceId, deviceName: fromName },
          ts: Date.now(),
        });
        connectCommands.set(targetDeviceId, list.slice(-25));
        notifyCommandWaiters(targetDeviceId);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/api/connect/kick' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const deviceId = String(body.deviceId || '').trim();
      const deviceName = String(body.deviceName || 'Dispositivo').slice(0, 60);
      const dev = connectDevices.get(deviceId);
      if (dev && dev.controlledBy) {
        const ctrlId = dev.controlledBy.deviceId;
        dev.controlledBy = null;
        dev.rev = ++connectRevCounter;
        notifyStateWaiters(deviceId, dev);
        if (ctrlId) {
          const list = connectCommands.get(ctrlId) || [];
          list.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            fromDeviceId: deviceId,
            fromName: deviceName,
            action: 'control_revoked',
            payload: { targetDeviceId: deviceId, targetName: deviceName },
            ts: Date.now(),
          });
          connectCommands.set(ctrlId, list.slice(-25));
          notifyCommandWaiters(ctrlId);
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7d-ter. Taktis Connect — Instant Offline on App Swipe-Away (Connect + Jam cleanup)
    if (pathname === '/api/connect/offline' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const deviceId = String(body.deviceId || '').trim();
      if (deviceId) {
        const dev = connectDevices.get(deviceId);
        // If another device was controlling this one, notify it immediately
        if (dev?.controlledBy?.deviceId) {
          const ctrlId = dev.controlledBy.deviceId;
          const list = connectCommands.get(ctrlId) || [];
          list.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            fromDeviceId: deviceId,
            fromName: dev.deviceName || 'Dispositivo',
            action: 'control_revoked',
            payload: { targetDeviceId: deviceId, reason: 'offline' },
            ts: Date.now(),
          });
          connectCommands.set(ctrlId, list.slice(-25));
          notifyCommandWaiters(ctrlId);
        }
        // If this device was controlling another device, clear its controlledBy
        for (const other of connectDevices.values()) {
          if (other.controlledBy?.deviceId === deviceId) {
            other.controlledBy = null;
            other.rev = ++connectRevCounter;
            notifyStateWaiters(other.deviceId, other);
          }
        }
        connectDevices.delete(deviceId);
        connectCommands.delete(deviceId);

        // Close any Jam hosted by this device, or remove it from any Jam as guest
        for (const [code, room] of Array.from(jamRooms.entries())) {
          if (room.hostDeviceId === deviceId) {
            jamRooms.delete(code);
          } else if (room.guests?.has(deviceId)) {
            room.guests.delete(deviceId);
          }
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7e. Taktis Connect — List Active Devices for same account (customizable TTL)
    if (pathname === '/api/connect/devices') {
      const username = String(reqUrl.searchParams.get('username') || '').trim().toLowerCase();
      const ttlSec = Math.min(300, Math.max(10, parseInt(reqUrl.searchParams.get('ttlSec') || '30', 10) || 30));
      const now = Date.now();
      pruneStaleConnectState();
      const devices = [];
      for (const dev of connectDevices.values()) {
        if (username && dev.username !== username) continue;
        if (now - dev.lastSeen <= ttlSec * 1000) {
          devices.push({
            ...dev,
            ageSec: Math.round((now - dev.lastSeen) / 1000),
          });
        }
      }
      devices.sort((a, b) => (b.isPlaying ? 1 : 0) - (a.isPlaying ? 1 : 0) || b.lastSeen - a.lastSeen);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, ttlSec, devices }));
      return;
    }

    // 7f. Taktis Connect — Send Remote Command (same account only)
    if (pathname === '/api/connect/command' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const targetDeviceId = String(body.targetDeviceId || '').trim();
      const username = String(body.username || '').trim().toLowerCase();
      const action = String(body.action || '').trim();
      const target = connectDevices.get(targetDeviceId);
      if (!target || !action || target.username !== username) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Target device not found for this account' }));
        return;
      }
      const list = connectCommands.get(targetDeviceId) || [];
      list.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fromDeviceId: String(body.fromDeviceId || ''),
        fromName: String(body.fromName || 'Dispositivo'),
        action,
        payload: body.payload || null,
        ts: Date.now(),
      });
      connectCommands.set(targetDeviceId, list.slice(-25));
      notifyCommandWaiters(targetDeviceId);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7f-bis. Taktis Connect — Instant Command Long-Poll (wakes in ~15ms on incoming command!)
    if (pathname === '/api/connect/listen' && req.method === 'GET') {
      const deviceId = String(reqUrl.searchParams.get('deviceId') || '').trim();
      if (!deviceId) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'deviceId required' }));
        return;
      }
      const flushNow = () => {
        const pending = connectCommands.get(deviceId) || [];
        if (pending.length > 0) connectCommands.set(deviceId, []);
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, pendingCommands: pending }));
        }
      };
      const existing = connectCommands.get(deviceId) || [];
      if (existing.length > 0) {
        flushNow();
        return;
      }
      let finished = false;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        const set = connectCommandWaiters.get(deviceId);
        if (set) {
          set.delete(onWake);
          if (set.size === 0) connectCommandWaiters.delete(deviceId);
        }
      };
      const onWake = () => {
        cleanup();
        flushNow();
      };
      const timer = setTimeout(() => {
        cleanup();
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, pendingCommands: [] }));
        }
      }, 20000);
      let set = connectCommandWaiters.get(deviceId);
      if (!set) {
        set = new Set();
        connectCommandWaiters.set(deviceId, set);
      }
      set.add(onWake);
      req.on('close', cleanup);
      return;
    }

    // 7f-ter. Taktis Connect — Instant State Watch Long-Poll (wakes controller in ~15ms!)
    if (pathname === '/api/connect/watch' && req.method === 'GET') {
      const targetDeviceId = String(reqUrl.searchParams.get('targetDeviceId') || '').trim();
      const sinceRev = parseInt(reqUrl.searchParams.get('sinceRev') || '0', 10) || 0;
      const cur = connectDevices.get(targetDeviceId);
      if (!targetDeviceId || !cur) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Device not found' }));
        return;
      }
      if ((cur.rev || 0) > sinceRev) {
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, device: cur }));
        return;
      }
      let finished = false;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        const set = connectStateWaiters.get(targetDeviceId);
        if (set) {
          set.delete(onWake);
          if (set.size === 0) connectStateWaiters.delete(targetDeviceId);
        }
      };
      const onWake = (dev) => {
        cleanup();
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, device: dev }));
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, device: connectDevices.get(targetDeviceId) || null }));
        }
      }, 15000);
      let set = connectStateWaiters.get(targetDeviceId);
      if (!set) {
        set = new Set();
        connectStateWaiters.set(targetDeviceId, set);
      }
      set.add(onWake);
      req.on('close', cleanup);
      return;
    }

    // 7g. Taktis Jam — Start Host Session
    if (pathname === '/api/jam/start' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const hostDeviceId = String(body.hostDeviceId || '').trim();
      const hostName = String(body.hostName || 'Host').slice(0, 40);
      const username = String(body.username || '').trim().toLowerCase();
      const allowFullControl = Boolean(body.allowFullControl);
      if (!hostDeviceId) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'hostDeviceId required' }));
        return;
      }
      // Close any previous Jam hosted by this device
      for (const [c, r] of jamRooms.entries()) {
        if (r.hostDeviceId === hostDeviceId) jamRooms.delete(c);
      }
      const code = generateJamCode();
      const guestToken = generateGuestToken();
      // Ensure host device exists in connectDevices even before first heartbeat or with empty queue
      if (!connectDevices.has(hostDeviceId)) {
        connectDevices.set(hostDeviceId, {
          deviceId: hostDeviceId,
          deviceName: hostName,
          deviceType: 'phone',
          username: username || 'default',
          isPlaying: false,
          currentSong: null,
          position: 0,
          duration: 0,
          volume: 100,
          volumeMax: 150,
          volumeStep: 10,
          isShuffle: false,
          repeatMode: 'off',
          isAutoplayEnabled: true,
          userQueue: [],
          autoplayQueue: [],
          eqState: null,
          controlledBy: null,
          lastSeen: Date.now(),
          rev: ++connectRevCounter,
        });
      }
      jamRooms.set(code, {
        code,
        guestToken,
        hostDeviceId,
        hostName,
        username,
        allowFullControl,
        createdAt: Date.now(),
        lastGuestSeenAt: Date.now(),
        guests: new Map(),
      });
      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        code,
        guestToken,
        hostName,
        allowFullControl,
        externalDiscoveryEnabled: Boolean(REMOTE_PROXY_URL),
      }));
      return;
    }

    // 7h. Taktis Jam — Stop Host Session
    if (pathname === '/api/jam/stop' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const hostDeviceId = String(body.hostDeviceId || '').trim();
      const room = jamRooms.get(code);
      if (room && (!hostDeviceId || room.hostDeviceId === hostDeviceId)) {
        jamRooms.delete(code);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7i. Taktis Jam — Update Host Settings (permissions)
    if (pathname === '/api/jam/settings' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const hostDeviceId = String(body.hostDeviceId || '').trim();
      const room = jamRooms.get(code);
      if (!room || room.hostDeviceId !== hostDeviceId) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Jam not found' }));
        return;
      }
      if (typeof body.allowFullControl === 'boolean') {
        room.allowFullControl = body.allowFullControl;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, allowFullControl: room.allowFullControl }));
      return;
    }

    // 7j. Taktis Jam — Guest Join (isolated channel, zero access to Host playlists/favorites)
    if (pathname === '/api/jam/join' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const providedToken = String(body.guestToken || '').trim();
      const guestDeviceId = String(body.guestDeviceId || '').trim() || `guest-${Date.now()}`;
      const guestName = String(body.guestName || 'Ospite').slice(0, 40);
      const room = jamRooms.get(code);
      if (!room) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Codice Jam non trovato o sessione chiusa' }));
        return;
      }
      if (providedToken && providedToken !== room.guestToken) {
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'Token ospite non valido' }));
        return;
      }
      room.guests.set(guestDeviceId, { id: guestDeviceId, name: guestName, lastSeen: Date.now() });
      room.lastGuestSeenAt = Date.now();
      const hostDev = connectDevices.get(room.hostDeviceId);
      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        code: room.code,
        guestToken: room.guestToken,
        hostName: room.hostName,
        allowFullControl: room.allowFullControl,
        externalDiscoveryEnabled: Boolean(REMOTE_PROXY_URL),
        guests: Array.from(room.guests.values()).map((g) => ({ id: g.id, name: g.name })),
        state: hostDev ? {
          isPlaying: hostDev.isPlaying,
          currentSong: hostDev.currentSong,
          position: hostDev.position,
          duration: hostDev.duration,
          isShuffle: Boolean(hostDev.isShuffle),
          repeatMode: hostDev.repeatMode || 'off',
          isAutoplayEnabled: hostDev.isAutoplayEnabled !== false,
          userQueue: hostDev.userQueue || [],
          autoplayQueue: hostDev.autoplayQueue || [],
          rev: hostDev.rev || 0,
          hostUpdatedAt: hostDev.lastSeen || Date.now(),
        } : null,
        serverNow: Date.now(),
      }));
      return;
    }

    // 7j-0. Taktis Jam — Lightweight NTP-style Clock Sync endpoint
    if (pathname === '/api/time' && req.method === 'GET') {
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, serverNow: Date.now() }));
      return;
    }

    // 7k. Taktis Jam — Guest Leave
    if (pathname === '/api/jam/leave' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const guestDeviceId = String(body.guestDeviceId || '').trim();
      const room = jamRooms.get(code);
      if (room && guestDeviceId) {
        room.guests.delete(guestDeviceId);
        if (room.guests.size === 0) room.lastGuestSeenAt = Date.now();
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7l. Taktis Jam — Live State Poll / Long-Poll for Guests (token-authenticated)
    if (pathname === '/api/jam/state') {
      const code = String(reqUrl.searchParams.get('code') || '').trim().toUpperCase();
      const token = String(reqUrl.searchParams.get('token') || '').trim();
      const guestDeviceId = String(reqUrl.searchParams.get('guestDeviceId') || '').trim();
      const sinceRev = parseInt(reqUrl.searchParams.get('sinceRev') || '0', 10) || 0;
      const room = jamRooms.get(code);
      if (!room || room.guestToken !== token) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, closed: true, error: 'Jam terminata' }));
        return;
      }
      if (guestDeviceId && room.guests.has(guestDeviceId)) {
        room.guests.get(guestDeviceId).lastSeen = Date.now();
      }
      pruneStaleConnectState();

      const sendJamState = (hostDev) => {
        if (res.writableEnded) return;
        const activeRoom = jamRooms.get(code);
        if (!activeRoom) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, closed: true, error: 'Jam terminata' }));
          return;
        }
        const guestOffers = Array.isArray(activeRoom.playlistOffers) && guestDeviceId
          ? activeRoom.playlistOffers.filter((o) => o.targetDeviceId === guestDeviceId)
          : [];
        res.writeHead(200);
        res.end(JSON.stringify({
          ok: true,
          code: activeRoom.code,
          hostDeviceId: activeRoom.hostDeviceId,
          hostName: activeRoom.hostName,
          allowFullControl: activeRoom.allowFullControl,
          externalDiscoveryEnabled: Boolean(REMOTE_PROXY_URL),
          guests: Array.from(activeRoom.guests.values()).map((g) => ({ id: g.id, name: g.name })),
          hostEq: hostDev?.eqState || null,
          pendingPlaylistOffers: guestOffers,
          state: hostDev ? {
            isPlaying: hostDev.isPlaying,
            currentSong: hostDev.currentSong,
            position: hostDev.position,
            duration: hostDev.duration,
            isShuffle: Boolean(hostDev.isShuffle),
            repeatMode: hostDev.repeatMode || 'off',
            isAutoplayEnabled: hostDev.isAutoplayEnabled !== false,
            userQueue: hostDev.userQueue || [],
            autoplayQueue: hostDev.autoplayQueue || [],
            rev: hostDev.rev || 0,
            hostUpdatedAt: hostDev.lastSeen || Date.now(),
          } : null,
          serverNow: Date.now(),
        }));
      };

      const curHostDev = connectDevices.get(room.hostDeviceId);
      if (sinceRev <= 0 || !curHostDev || (curHostDev.rev || 0) > sinceRev) {
        sendJamState(curHostDev);
        return;
      }

      // Instant long-poll: hold open up to 15s and wake in ~15ms when Host state changes!
      let finished = false;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        const set = connectStateWaiters.get(room.hostDeviceId);
        if (set) {
          set.delete(onWake);
          if (set.size === 0) connectStateWaiters.delete(room.hostDeviceId);
        }
      };
      const onWake = (dev) => {
        cleanup();
        sendJamState(dev);
      };
      const timer = setTimeout(() => {
        cleanup();
        sendJamState(connectDevices.get(room.hostDeviceId));
      }, 15000);
      let set = connectStateWaiters.get(room.hostDeviceId);
      if (!set) {
        set = new Set();
        connectStateWaiters.set(room.hostDeviceId, set);
      }
      set.add(onWake);
      req.on('close', cleanup);
      return;
    }

    // 7l-bis. Taktis Jam — Consent-based Playlist Sharing between Host & Participants
    if (pathname === '/api/jam/share-playlist' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const token = String(body.token || '').trim();
      const fromDeviceId = String(body.fromDeviceId || '').trim();
      const fromName = String(body.fromName || 'Partecipante').slice(0, 60);
      const targetDeviceIds = Array.isArray(body.targetDeviceIds)
        ? body.targetDeviceIds.map((x) => String(x || '').trim()).filter(Boolean)
        : (body.targetDeviceId ? [String(body.targetDeviceId).trim()] : []);
      const playlistName = String(body.playlistName || 'Playlist condivisa').slice(0, 80);
      const tracks = Array.isArray(body.tracks)
        ? body.tracks.slice(0, 250).map(sanitizeClientSongPayload).filter(Boolean)
        : [];
      const room = jamRooms.get(code);
      if (!room || (room.guestToken !== token && room.hostDeviceId !== fromDeviceId)) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Jam non trovata' }));
        return;
      }
      if (!Array.isArray(room.playlistOffers)) room.playlistOffers = [];
      let sent = 0;
      for (const targetId of targetDeviceIds) {
        if (!targetId || targetId === fromDeviceId) continue;
        room.playlistOffers.push({
          id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          code,
          fromDeviceId,
          fromName,
          targetDeviceId: targetId,
          playlistName,
          tracks,
          createdAt: Date.now(),
        });
        sent++;
      }
      if (room.playlistOffers.length > 40) {
        room.playlistOffers = room.playlistOffers.slice(-40);
      }
      // Wake any guest waiting on /api/jam/state so they see the offer immediately
      const hostDev = connectDevices.get(room.hostDeviceId);
      if (hostDev) {
        hostDev.rev = ++connectRevCounter;
        notifyStateWaiters(room.hostDeviceId, hostDev);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, sent }));
      return;
    }

    if (pathname === '/api/jam/dismiss-playlist-offer' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const offerId = String(body.offerId || '').trim();
      const room = jamRooms.get(code);
      if (room && Array.isArray(room.playlistOffers) && offerId) {
        room.playlistOffers = room.playlistOffers.filter((o) => o.id !== offerId);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7m. Taktis Jam — Cross-NAS Track Availability Check (HOST vs Non su Host)
    if (pathname === '/api/jam/check') {
      const code = String(reqUrl.searchParams.get('code') || '').trim().toUpperCase();
      const token = String(reqUrl.searchParams.get('token') || '').trim();
      const artist = String(reqUrl.searchParams.get('artist') || '').trim();
      const title = String(reqUrl.searchParams.get('title') || '').trim();
      const room = jamRooms.get(code);
      if (!room || room.guestToken !== token) {
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized Jam token' }));
        return;
      }
      if (nasTracks.length === 0) await syncNasTracks();
      const match = findTrackOnHostNas(artist, title);
      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        onHost: Boolean(match),
        hostSong: match || null,
        canRemoteDownload: Boolean(REMOTE_PROXY_URL),
      }));
      return;
    }

    // 7n. Taktis Jam — Guest Command (permission-enforced)
    if (pathname === '/api/jam/command' && req.method === 'POST') {
      const body = (await readRequestBody(req)) || {};
      const code = String(body.code || '').trim().toUpperCase();
      const token = String(body.token || '').trim();
      const guestName = String(body.guestName || 'Ospite').slice(0, 40);
      const action = String(body.action || '').trim();
      const room = jamRooms.get(code);
      if (!room || room.guestToken !== token) {
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'Sessione Jam non valida o terminata' }));
        return;
      }
      const queueOnlyActions = new Set([
        'add_to_queue',
        'play_next',
        'resolve_and_queue',
        'remove_user_queue',
        'remove_autoplay_queue',
        'reorder_user_queue',
        'reorder_autoplay_queue',
        'clear_user_queue',
      ]);
      if (!room.allowFullControl && !queueOnlyActions.has(action)) {
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'L\'Host consente solo di aggiungere brani in coda' }));
        return;
      }
      const list = connectCommands.get(room.hostDeviceId) || [];
      list.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fromDeviceId: String(body.guestDeviceId || 'guest'),
        fromName: guestName,
        action,
        payload: body.payload || null,
        isJam: true,
        ts: Date.now(),
      });
      connectCommands.set(room.hostDeviceId, list.slice(-30));
      notifyCommandWaiters(room.hostDeviceId);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 7g. Taktis Shared & Collaborative Playlists (same NAS, persisted on disk)
    if (pathname.startsWith('/api/shared-playlists/')) {
      const SHARED_PL_FILE = path.join(DATA_DIR, 'shared_playlists.json');
      if (!global.__taktisSharedPlaylists) {
        try {
          global.__taktisSharedPlaylists = fs.existsSync(SHARED_PL_FILE)
            ? JSON.parse(fs.readFileSync(SHARED_PL_FILE, 'utf8'))
            : {};
        } catch {
          global.__taktisSharedPlaylists = {};
        }
      }
      const store = global.__taktisSharedPlaylists;
      const saveSharedPlaylists = () => {
        try {
          atomicWriteJsonSync(SHARED_PL_FILE, store);
        } catch (e) {
          console.warn('[SharedPlaylists] Save failed:', e.message);
        }
      };
      const makeCode = () => {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let out = 'PL-';
        for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
        return store[out] ? makeCode() : out;
      };
      const sanitizeTrack = (t, addedBy) => ({
        id: String(t?.id || ''),
        title: String(t?.title || 'Senza titolo'),
        artist: String(t?.artist || 'Artista sconosciuto'),
        album: String(t?.album || ''),
        duration: Number(t?.duration || 0),
        coverArt: sanitizeCoverOrUrlField(t?.coverArt),
        bitRate: t?.bitRate ? Number(t.bitRate) : undefined,
        suffix: t?.suffix ? String(t.suffix) : undefined,
        addedBy: t?.addedBy ? String(t.addedBy) : String(addedBy || ''),
        addedAt: Number(t?.addedAt || Date.now()),
      });

      if (pathname === '/api/shared-playlists/create' && req.method === 'POST') {
        const body = (await readRequestBody(req)) || {};
        const ownerUsername = String(body.ownerUsername || '').trim().toLowerCase();
        const ownerPlaylistId = String(body.ownerPlaylistId || '').trim();
        const name = String(body.name || 'Playlist condivisa').trim().slice(0, 80);
        const collaborative = Boolean(body.collaborative);
        const tracks = Array.isArray(body.tracks)
          ? body.tracks.filter((t) => t && t.id).map((t) => sanitizeTrack(t, ownerUsername))
          : [];
        if (!ownerUsername || !ownerPlaylistId) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: 'ownerUsername and ownerPlaylistId required' }));
          return;
        }
        // Reuse existing share code if this playlist is already shared by this owner
        let existing = Object.values(store).find(
          (p) => p.ownerUsername === ownerUsername && p.ownerPlaylistId === ownerPlaylistId
        );
        if (existing) {
          existing.name = name;
          existing.collaborative = collaborative;
          if (tracks.length > 0) existing.tracks = tracks;
          existing.updatedAt = Date.now();
          saveSharedPlaylists();
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, playlist: existing }));
          return;
        }
        const code = makeCode();
        const record = {
          code,
          name,
          ownerUsername,
          ownerPlaylistId,
          collaborative,
          members: [ownerUsername],
          tracks,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        store[code] = record;
        saveSharedPlaylists();
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, playlist: record }));
        return;
      }

      if (pathname === '/api/shared-playlists/join' && req.method === 'POST') {
        const body = (await readRequestBody(req)) || {};
        const code = String(body.code || '').trim().toUpperCase();
        const username = String(body.username || '').trim().toLowerCase();
        const pl = store[code];
        if (!pl) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'Codice playlist non trovato su questo NAS' }));
          return;
        }
        if (username && !pl.members.includes(username)) {
          pl.members.push(username);
          pl.updatedAt = Date.now();
          saveSharedPlaylists();
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, playlist: pl }));
        return;
      }

      if (pathname === '/api/shared-playlists/list' && req.method === 'GET') {
        const username = String(reqUrl.searchParams.get('username') || '').trim().toLowerCase();
        const list = Object.values(store)
          .filter((pl) => !username || pl.ownerUsername === username || (Array.isArray(pl.members) && pl.members.includes(username)))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, playlists: list }));
        return;
      }

      if (pathname === '/api/shared-playlists/get' && req.method === 'GET') {
        const code = String(reqUrl.searchParams.get('code') || '').trim().toUpperCase();
        const pl = store[code];
        if (!pl) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'Playlist condivisa non trovata' }));
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, playlist: pl }));
        return;
      }

      if (pathname === '/api/shared-playlists/add-tracks' && req.method === 'POST') {
        const body = (await readRequestBody(req)) || {};
        const code = String(body.code || '').trim().toUpperCase();
        const username = String(body.username || '').trim().toLowerCase();
        const incoming = Array.isArray(body.tracks) ? body.tracks : [];
        const pl = store[code];
        if (!pl) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'Playlist non trovata' }));
          return;
        }
        if (pl.ownerUsername !== username && !pl.collaborative) {
          res.writeHead(403);
          res.end(JSON.stringify({ ok: false, error: 'Playlist in sola lettura' }));
          return;
        }
        const existingIds = new Set(pl.tracks.map((t) => t.id));
        let added = 0;
        for (const raw of incoming) {
          if (!raw?.id || existingIds.has(String(raw.id))) continue;
          pl.tracks.push(sanitizeTrack(raw, username));
          existingIds.add(String(raw.id));
          added++;
        }
        pl.updatedAt = Date.now();
        saveSharedPlaylists();
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, added, playlist: pl }));
        return;
      }

      if (pathname === '/api/shared-playlists/remove-track' && req.method === 'POST') {
        const body = (await readRequestBody(req)) || {};
        const code = String(body.code || '').trim().toUpperCase();
        const username = String(body.username || '').trim().toLowerCase();
        const pl = store[code];
        if (!pl) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'Playlist non trovata' }));
          return;
        }
        if (pl.ownerUsername !== username && !pl.collaborative) {
          res.writeHead(403);
          res.end(JSON.stringify({ ok: false, error: 'Playlist in sola lettura' }));
          return;
        }
        if (typeof body.index === 'number' && body.index >= 0 && body.index < pl.tracks.length) {
          pl.tracks.splice(body.index, 1);
        } else if (body.trackId) {
          pl.tracks = pl.tracks.filter((t) => t.id !== String(body.trackId));
        }
        pl.updatedAt = Date.now();
        saveSharedPlaylists();
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, playlist: pl }));
        return;
      }

      if (pathname === '/api/shared-playlists/settings' && req.method === 'POST') {
        const body = (await readRequestBody(req)) || {};
        const code = String(body.code || '').trim().toUpperCase();
        const username = String(body.username || '').trim().toLowerCase();
        const pl = store[code];
        if (!pl) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'Playlist non trovata' }));
          return;
        }
        if (pl.ownerUsername !== username) {
          res.writeHead(403);
          res.end(JSON.stringify({ ok: false, error: 'Solo il proprietario può cambiare i permessi' }));
          return;
        }
        if (typeof body.collaborative === 'boolean') pl.collaborative = body.collaborative;
        if (typeof body.name === 'string' && body.name.trim()) pl.name = body.name.trim().slice(0, 80);
        pl.updatedAt = Date.now();
        saveSharedPlaylists();
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, playlist: pl }));
        return;
      }

      if (pathname === '/api/shared-playlists/leave' && req.method === 'POST') {
        const body = (await readRequestBody(req)) || {};
        const code = String(body.code || '').trim().toUpperCase();
        const username = String(body.username || '').trim().toLowerCase();
        const pl = store[code];
        if (pl) {
          if (pl.ownerUsername === username) {
            delete store[code];
          } else {
            pl.members = (pl.members || []).filter((m) => m !== username);
            pl.updatedAt = Date.now();
          }
          saveSharedPlaylists();
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
    }

    // 8. User Taste Profile
    if (pathname === '/api/profile') {
      const requestedUser = reqUrl.searchParams.get('username') || '';
      const prof = getUserTasteProfile(requestedUser);
      res.writeHead(200);
      res.end(JSON.stringify(prof || { status: 'none', message: 'No profile loaded' }));
      return;
    }

    // 9. Sync Taste Profile from Last.fm
    if (pathname === '/api/profile/sync') {
      if (!isAuthorizedOptionalAdmin(req)) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const u = reqUrl.searchParams.get('user') || LASTFM_USER;
      const ok = await syncUserTasteProfile(u);
      res.writeHead(ok ? 200 : 500);
      res.end(
        JSON.stringify({
          ok,
          user: u,
          profile: userTasteProfile
            ? {
                artists: Object.keys(userTasteProfile.artistAffinities || {}).length,
                tracks: Object.keys(userTasteProfile.trackAffinities || {}).length,
              }
            : null,
        })
      );
      return;
    }

    // 10. Self-Hosted Listening Stats / Wrapped
    if (pathname === '/api/stats/wrapped') {
      const requestedUser = reqUrl.searchParams.get('username') || '';
      const prof = getUserTasteProfile(requestedUser) || userTasteProfile;
      const artistEntries = Object.entries(prof?.artistAffinities || {})
        .map(([key, val]) => ({
          name: (typeof val === 'object' && val?.name) ? String(val.name) : key,
          score: typeof val === 'number' ? val : Number(val?.count || val?.plays || val?.score || 0),
        }))
        .filter((x) => x.name && x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 10);

      const trackEntries = Object.entries(prof?.trackAffinities || {})
        .map(([key, val]) => {
          const objTitle = typeof val === 'object' && val?.title ? String(val.title) : '';
          const objArtist = typeof val === 'object' && val?.artist ? String(val.artist) : '';
          const parts = key.split(':');
          return {
            artist: objArtist || (parts.length > 1 ? parts[0] : ''),
            title: objTitle || (parts.length > 1 ? parts.slice(1).join(':') : key),
            score: typeof val === 'number' ? val : Number(val?.count || val?.plays || val?.score || 0),
          };
        })
        .filter((x) => x.title && x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 10);

      const genreEntries = Object.entries(prof?.tagAffinities || {})
        .map(([genre, val]) => ({
          genre,
          score: typeof val === 'number' ? val : Number(val?.weight || val?.score || 0),
        }))
        .filter((x) => x.genre && x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);

      const totalPlays = Number(prof?.totalScrobbles || 0);
      const estimatedHours = Math.round((totalPlays * 3.3) / 60);

      res.writeHead(200);
      res.end(
        JSON.stringify({
          ok: true,
          source: 'engine',
          username: prof?.username || requestedUser || 'Utente',
          totalPlays,
          estimatedHours,
          topArtists: artistEntries,
          topTracks: trackEntries,
          topGenres: genreEntries,
          generatedAt: Date.now(),
        })
      );
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    console.error('[Taktis Engine] Request error:', err);
    res.writeHead(500);
    res.end(JSON.stringify({ error: 'Internal server error', requestId: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) }));
  }
});

function ensureTrackCataloger() {
  if (!trackCataloger) {
    trackCataloger = new TrackCataloger({
      dataDir: DATA_DIR,
      lastFmApiKey: LASTFM_API_KEY,
      artistTagCache,
      trackTagCache,
      extractFeaturedArtists,
      detectLegacyScene: detectSceneLanguage,
      isLastFmBlocked,
      handleLastFmApiError,
      activeSchemaVersion: engineConfig.getEffectiveConfig().passportSchemaVersion,
      discogsToken: engineConfig.getEffectiveConfig().discogsToken || '',
    });
  }
  if (audioDspService) audioDspService.cataloger = trackCataloger;
  return trackCataloger;
}

function ensureAudioDspService() {
  if (!audioDspService) {
    audioDspService = new LocalAudioDspService({
      musicRoot: process.env.MUSIC_LIBRARY_PATH || '/music',
      cataloger: ensureTrackCataloger(),
      getTracks: () => nasTracks,
    });
  }
  return audioDspService;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🎵 [Taktis Engine 4.1.0] Server running on port ${PORT} (${genreMatrix3D.ALL_GENRE_IDS.length} 3D micro-genres loaded)`);
  console.log(`🔗 Navidrome: ${NAVIDROME_URL}${REMOTE_PROXY_URL ? ` | Remote Proxy: ${REMOTE_PROXY_URL}` : ''}`);
  loadDynamicArtistClusters();
  loadArtistTagCache();
  loadTrackTagCache();
  loadNegativeFeedback();
  loadUserTasteProfile();
  discoveryCache.pruneExpiredAndEnforceLru();
  setInterval(() => {
    try { discoveryCache.pruneExpiredAndEnforceLru(); } catch {}
  }, 30 * 60 * 1000).unref();
  if (typeof loadDeezerPlaylistCooccurrence === 'function') {
    loadDeezerPlaylistCooccurrence();
  }
  buildSpotifyCooccurrenceGraph();
  const cat = ensureTrackCataloger();
  syncNasTracks().then(async () => {
    cat.fastCatalogAll(nasTracks);
    setTimeout(() => { warmupTrackVectors().catch(() => {}); }, 8000);
    setTimeout(() => { cat.runBackgroundDeepCatalog(nasTracks, 600).catch(() => {}); }, 5000);
    if (process.env.TAKTIS_DSP_AUTOSTART !== 'false') {
      setTimeout(() => { ensureAudioDspService().start(); }, 12000).unref();
    }
  });
  setInterval(() => {
    const c = ensureTrackCataloger();
    if (nasTracks.length > 0) {
      c.runBackgroundDeepCatalog(nasTracks, 600).catch(() => {});
    }
  }, 60 * 1000);
  setInterval(() => {
    const c = ensureTrackCataloger();
    if (nasTracks.length > 0) {
      c.fastCatalogAll(nasTracks);
    }
  }, 15 * 60 * 1000);
  if (!userTasteProfile || Date.now() - new Date(userTasteProfile.fetchedAt || 0).getTime() > 12 * 3600 * 1000) {
    syncUserTasteProfile().catch(() => {});
  }
  setInterval(() => {
    syncUserTasteProfile().catch(() => {});
  }, 12 * 3600 * 1000);
  setTimeout(() => {
    weeklyDiscovery.getWeeklyPlaylists(false).catch(() => {});
  }, 10000);
  setInterval(() => {
    weeklyDiscovery.getWeeklyPlaylists(false).catch(() => {});
  }, 60 * 60 * 1000).unref();
});
