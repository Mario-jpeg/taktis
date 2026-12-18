'use strict';

/**
 * Taktis Engine 3.0 — Per-Track 4-Genre Cataloger
 *
 * Assigns a persistent 4-genre passport [G1, G2, G3, G4] + 3D coords [x, y, z]
 * + real acoustics (energy, bpm, moods, embedding_2d) + scene to EVERY SINGLE TRACK.
 *
 * Solves the "100 calm songs + 1 metal song by the same artist" problem:
 *   1. Track-level tags (Last.fm track.getTopTags, MusicBrainz recording)
 *      outweigh artist-level tags 2.5x.
 *
 * 100% Free & Self-Hosted sources:
 *   - Last.fm (track.getTopTags + artist.getTopTags, optional free LASTFM_API_KEY)
 *   - Deezer Public API (free, no key: real BPM, release year, album genres, rank)
 *   - MusicBrainz API (free, no key: curated recording tags + artist country -> scene)
 */

const fs = require('fs');
const path = require('path');
const matrix = require('./genre_matrix_3d');
const normalizer = require('./metadata_normalizer');
const { atomicWriteJsonSync: writeJsonAtomicVerified } = require('./persistence');
const {
  GlobalMetadataThrottle,
  buildStructuredAudioVector,
  extractOfficialContext,
  cleanLookupText,
  primaryArtistForLookup,
  hasItalianTextSignals,
  detectSoundtrackPattern,
  countryToVocalLanguage,
  WIKIDATA_BATCH_SIZE,
  WIKIDATA_USER_AGENT,
  WORKOUT_GENRES,
  parseTitleBpm,
  isWorkoutContext,
  detectSeasonalFromTitle,
  isKnownItalianTrack,
  detectVocalLanguageOffline,
  buildWikidataSearchUrl,
  buildWikidataClaimsUrl,
  buildWikidataRelatedUrl,
  parseWikidataSearchResponse,
  parseWikidataEntities,
  buildWikidataArtistEntry,
  normalizeAcousticBrainz,
  normalizeDiscogsSearch,
  ZERO_KEY_USER_AGENT,
  buildLrclibGetUrl,
  buildLrclibSearchUrl,
  normalizeLrclibResponse,
  buildListenBrainzMetadataUrl,
  parseListenBrainzTags,
} = require('./metadata_sources');

const DATA_DIR = process.env.DATA_DIR || __dirname;
const DEEZER_HEADERS = Object.freeze({
  'User-Agent': 'Mozilla/5.0 TaktisEngine/3.0',
  'Accept-Language': process.env.TAKTIS_DEEZER_LANG || 'en-US,en;q=0.9',
  Accept: 'application/json',
});
const PASSPORTS_FILE = path.join(DATA_DIR, 'track_passports.json');
const ARTIST_COUNTRY_FILE = path.join(DATA_DIR, 'artist_country_cache.json');
const PASSPORT_OVERRIDES_FILE = path.join(DATA_DIR, 'passport_overrides.json');

function atomicWriteJsonSync(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(value), 'utf8');
  fs.renameSync(tempPath, filePath);
}

const ITALIAN_MARKERS = /\b(italian|italiano|italiana|cantautor|napoli|neapolitan|sanremo|itpop|musica italiana)\b/i;
const ITALIAN_LEXICON_RE = /\b(citt[àa]|cos[ìi]|perch[ée]|pi[ùu]|amore|cuore|notte|senza|sempre|ancora|tutto|niente|vita|mondo|tempo|giorno|sogno|vento|cielo|terra|strada|occhi|canzone|figlio|stella|mare|luna|sole|pioggia|festa|parole|silenzio|anima|fuoco|sangue|donna|uomo|ragazza|ragazzo|bambino|estate|inverno|domani|ieri|adesso|insieme|lontano|vicino|dentro|fuori|sotto|sopra|quanto|quando|dove|come|cosa|chi|mio|mia|miei|tuo|tua|suo|sua|nostro|nostra|vostro|degli|delle|dello|della|nella|nello|sulla|sullo|dall['’]|dell['’]|nell['’]|sull['’]|un['’])\b/i;
const SPANISH_LATIN_MARKERS = /\b(reggaeton|latin|latino|bachata|salsa|urbano|spanish|espanol|cumbia|flamenco|samba|bossa|mpb|musica latina|pop latino)\b/i;
const NON_LATIN_COUNTRIES = new Set(['US', 'GB', 'UK', 'CA', 'AU', 'NZ', 'NO', 'SE', 'DK', 'FI', 'DE', 'FR', 'NL', 'BE', 'IT', 'IE', 'AT', 'CH', 'JP', 'KR', 'RU', 'PL']);
const EXPLICIT_ROCK_METAL_RE = /\b(rock|metal|punk|grunge|hardcore|stoner|shoegaze|post-punk|britpop|emo|screamo|thrash|deathcore|metalcore|nu-metal)\b/i;
const CALM_BALLAD_GENRES = new Set(['acoustic-ballad', 'piano-ballad', 'ambient', 'ambient-pop', 'downtempo', 'chillwave', 'lo-fi-hiphop', 'bossa-nova']);
const FAST_CLUB_GENRES = new Set(['dance-pop', 'eurobeat', 'edm-bigroom', 'hardstyle', 'techno', 'drum-and-bass', 'house', 'club-pop', 'hyperpop']);
const CLUB_DANCE_GENRES = new Set([
  'house', 'deep-house', 'tech-house', 'techno', 'hard-techno', 'melodic-techno',
  'edm-bigroom', 'eurodance', 'italo-dance', 'club-pop', 'dance-pop', 'electro-house',
  'french-house', 'trance', 'hardstyle', 'hyperpop',
]);
const CLUB_DANCE_FAMILY = CLUB_DANCE_GENRES;
const CLUB_POP_PAD_GENRES = new Set(['dance-pop', 'electropop', 'disco-pop', 'trap-electronic']);
const NEUTRAL_POP_PAD_GENRES = ['alt-pop', 'indie-pop', 'singer-songwriter', 'italian-indie', 'cantautorato'];
const ID3_UMBRELLA_TAGS = new Set(['pop', 'rock', 'alternative', 'hip-hop', 'hip hop', 'hiphop', 'rap']);
const NON_CLUB_DANCE_MIN = 0.52;
const NON_CLUB_DANCE_MAX = 0.68;
const PROTECTED_THEME_GENRES = new Set(['holiday', 'children-cartoon', 'comedy-music']);
const POST_1998_GENRES = new Set(['reggaeton', 'latin-trap', 'trap', 'drill', 'dubstep', 'hyperpop', 'edm-bigroom', 'phonk', 'afrobeats']);
const PASSPORT_SCHEMA_VERSION = 14;
const ZERO_KEY_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PRIORITY_G1_ORDER = Object.freeze(['hyperpop', 'deconstructed-club', 'electroclash', 'bubblegum-bass']);
const HIGH_IDENTITY_GENRES = new Set([
  // Hip-Hop / Rap / Trap
  'italian-hiphop', 'italian-trap', 'hip-hop-classic', 'hip-hop-modern', 'trap', 'drill',
  'alt-hiphop', 'jazz-rap', 'emo-rap', 'boom-bap', 'rap-rock',
  // Metal / Hardcore / Punk
  'heavy-metal', 'thrash-metal', 'death-metal', 'black-metal', 'doom-metal', 'power-metal',
  'symphonic-metal', 'nu-metal', 'alt-metal', 'metalcore', 'prog-metal', 'groove-metal',
  'sludge-metal', 'industrial-metal', 'gothic-metal', 'melodic-death',
  'punk-rock', 'hardcore-punk', 'post-hardcore', 'pop-punk',
  // Electronic / Club
  'techno', 'hard-techno', 'melodic-techno', 'house', 'french-house', 'deep-house',
  'tech-house', 'electro-house', 'dubstep', 'drum-and-bass', 'trance', 'uk-garage',
  'hyperpop', 'deconstructed-club', 'hip-house', 'phonk', 'edm-bigroom',
  // Jazz / Classical
  'jazz', 'smooth-jazz', 'acid-jazz', 'nu-jazz', 'jazz-fusion', 'jazz-funk', 'latin-jazz',
  'classical', 'modern-classical',
]);
const UMBRELLA_G1_GENRES = new Set([
  'cantautorato', 'italian-pop', 'italian-indie', 'mainstream-pop', 'pop-rock',
  'alt-rock', 'classic-rock', 'indie-pop', 'indie-rock', 'singer-songwriter',
]);
const REMASTER_EDITION_RE = /\b(remaster(?:ed)?|deluxe|anniversary|edition|reissue|expanded|collector'?s|anthology|greatest\s+hits|best\s+of|box\s+set|bonus\s+track|revisited)\b/i;
const UNPARSED_TITLE_RE = /(?:^\s*\d{1,3}[\s._-]+\s*track\s*\d*\s*$|\.(?:mp3|flac|wav|m4a|ogg|opus|aac)\s*$|^\s*track\s*\d+\s*$|^\s*untitled\s*$|\(\s*official\s*(?:music\s*|lyric\s*)?(?:video|audio)\s*\)|\[\s*official\s*(?:video|audio)\s*\])/i;
const JUNK_RAW_TAGS = new Set([
  'seen live', 'favorites', 'favourite', 'favorite', 'favourites', 'love', 'loved', 'awesome',
  'my favorite', 'my favorites', 'beautiful', 'cool', 'best', 'great', 'good', 'amazing',
  'check out', 'albums i own', 'under 2000 listeners', 'spotify', 'music', 'other', 'unknown',
  'various', 'misc', 'people & blogs', 'entertainment', 'female vocalists', 'male vocalists',
  'female vocalist', 'male vocalist', 'vocal', 'vocals', 'singer', 'band', 'group',
  '00s', '90s', '80s', '70s', '60s', '50s', '10s', '20s', '2000s', '1990s', '1980s', '1970s',
  '2010s', '2020s', 'american', 'british', 'english', 'uk', 'usa', 'canadian', 'australian',
  'catchy', 'epic', 'masterpiece', 'classic', 'oldies', 'driving', 'workout', 'study',
  'party', 'chillout', 'memories', 'nostalgia', 'guilty pleasure', 'underrated', 'overrated',
  'beautiful voice', 'great song', 'best song', 'all time favorites', 'faves', 'fav',
]);
const GENERIC_BROAD_TAGS = new Set([
  'pop', 'rock', 'metal', 'indie', 'indie pop', 'indie-pop', 'alternative', 'alternativa',
  'alternative & indie', 'alternative music', 'alt', 'electronic', 'electronica',
  'electro', 'dance', 'mainstream-pop', 'alt-rock', 'pop-rock', 'indietronica',
  'hip-hop', 'hip hop', 'hiphop', 'rap',
]);
const GENERIC_NUANCE_SUPPRESS = new Set([
  'mainstream-pop', 'pop-rock', 'alt-rock', 'indie-pop', 'indietronica',
]);
const SOUNDTRACK_THEME_GENRES = new Set([
  'cinematic-score', 'classical', 'modern-classical', 'soundtrack', 'anime-ost', 'video-game-ost',
]);
const HEAVY_ROCK_METAL_G1 = new Set([
  'heavy-metal', 'thrash-metal', 'death-metal', 'black-metal', 'doom-metal', 'power-metal',
  'symphonic-metal', 'nu-metal', 'metalcore', 'hard-rock', 'punk-rock', 'hardcore-punk',
  'grunge', 'stoner-rock',
]);
const POP_PAD_BLACKLIST = new Set([
  'mainstream-pop', 'dance-pop', 'electropop', 'teen-pop', 'bedroom-pop', 'adult-contemporary',
]);
const JAPANESE_MARKERS = /\b(j-pop|jpop|japanese|city pop|shibuya|anime|j-rock)\b/i;
const KOREAN_MARKERS = /\b(k-pop|kpop|korean)\b/i;
const FRENCH_MARKERS = /\b(french|chanson|francais|french house|french touch|french pop)\b/i;
const NORDIC_LANG_RE = /\b(finnish|suomi|suomipop|iskelm[aä]|swedish|svenska|norsk|dansk)\b/i;
const GERMAN_LANG_RE = /\b(deutschrap|schlager|german\s*pop|volksmusik|weihnachtslieder|neue\s+deutsche\s+welle)\b/i;
const SLAVIC_SCRIPT_RE = /[\u0400-\u04FF]/;
const TURKISH_LANG_RE = /[şğıŞĞİ]|\b(turkish|t[uü]rk[cç]e|arabesk)\b/i;

function isJunkRawTag(rawTag) {
  const c = String(rawTag || '').toLowerCase().trim();
  if (!c || c.length < 2 || c.length > 48) return true;
  if (JUNK_RAW_TAGS.has(c)) return true;
  if (/^\d{4}s?$/.test(c)) return true;
  if (/^(my |i love |seen |fav|top \d|best of|songs? (i|to|for)|tracks? )/.test(c)) return true;
  return false;
}

function estimateTrackBpm(genres4 = [], realBpm = null) {
  if (typeof realBpm === 'number' && Number.isFinite(realBpm) && realBpm >= 42 && realBpm <= 230) {
    return { bpm: Math.round(realBpm), estimated: false };
  }
  const g0 = genres4[0] || '';
  const node = matrix.GENRE_NODES[g0];
  const macro = String(node?.macro || node?.family || '').toLowerCase();
  const y = node?.coords?.[1] ?? 0.5;
  const z = node?.coords?.[2] ?? 0.5;
  let est = 108;
  if (g0 === 'drum-and-bass') est = 172;
  else if (g0 === 'thrash-metal' || g0 === 'hardcore-punk') est = 165;
  else if (g0 === 'dubstep' || g0 === 'trap' || g0 === 'drill' || g0 === 'italian-trap') est = 140;
  else if (g0 === 'techno' || g0 === 'hard-techno' || g0 === 'trance' || g0 === 'eurodance' || g0 === 'hyperpop') est = 134;
  else if (g0.includes('house') || g0 === 'nu-disco' || g0 === 'disco-funk' || g0 === 'italo-disco' || g0 === 'dance-pop') est = 122;
  else if (g0 === 'reggaeton' || g0 === 'dancehall' || g0 === 'hip-hop-classic') est = 95;
  else if (g0 === 'ambient' || g0 === 'acoustic-ballad' || g0 === 'piano-ballad' || g0 === 'downtempo' || g0 === 'bossa-nova') est = 78;
  else if (macro === 'metal') est = 132 + Math.round(y * 24);
  else if (macro === 'electronic') est = 114 + Math.round(y * 20);
  else if (macro === 'rock') est = 106 + Math.round(y * 24);
  else if (macro === 'classical' || macro === 'jazz' || macro === 'blues') est = 84 + Math.round(y * 26);
  else est = Math.round(88 + y * 30 + z * 16);
  return { bpm: Math.max(60, Math.min(185, est)), estimated: true };
}

function estimateTrackValence(genres4 = [], bpm = null, moodList = [], titleStr = '') {
  const g0 = genres4[0] && matrix.GENRE_NODES[genres4[0]];
  const x = g0?.coords?.[0] ?? 0.5;
  const y = g0?.coords?.[1] ?? 0.5;
  const z = g0?.coords?.[2] ?? 0.5;
  const macro = String(g0?.macro || g0?.family || '').toLowerCase();
  let v = 0.52;
  if (macro === 'pop' || macro === 'funk-soul' || macro === 'latin') v = 0.68;
  else if (macro === 'metal') v = 0.24;
  else if (macro === 'blues' || macro === 'classical') v = 0.38;
  else if (macro === 'electronic') v = 0.56 + (z - 0.5) * 0.22;
  else if (macro === 'indie') v = 0.48 - (y - 0.5) * 0.1;
  else if (macro === 'hiphop') v = 0.46;
  else if (macro === 'italian') v = 0.54;
  else if (macro === 'rock') v = 0.46;
  else v = 0.50 + (0.5 - y) * 0.12 + (x - 0.5) * 0.08;

  if (typeof bpm === 'number' && bpm > 40) {
    if (bpm >= 115 && bpm <= 135) v += 0.08;
    else if (bpm < 80) v -= 0.10;
  }
  const cue = `${(Array.isArray(moodList) ? moodList : []).join(' ')} ${titleStr || ''}`.toLowerCase();
  if (/\b(happy|joy|sunshine|party|summer|dance|funky|disco|upbeat|euphoric|love)\b/.test(cue)) v += 0.14;
  if (/\b(sad|melanchol|dark|doom|goth|depress|lonely|cry|tears|funeral|pain|angry|rage|death)\b/.test(cue)) v -= 0.16;
  return Math.round(Math.max(0.08, Math.min(0.95, v)) * 1000) / 1000;
}

function estimateTrackElectronicity(genres4 = [], moodList = [], titleStr = '') {
  const g0 = genres4[0] && matrix.GENRE_NODES[genres4[0]];
  let x = g0 && Array.isArray(g0.coords) ? g0.coords[0] : 0.45;
  const cue = `${(Array.isArray(moodList) ? moodList : []).join(' ')} ${titleStr || ''}`.toLowerCase();
  if (/\b(acoustic|unplugged|piano|orchestral|symphonic|strings|folk|live acoustic)\b/.test(cue)) x -= 0.22;
  if (/\b(remix|club mix|dub mix|electro|synth|techno|house|edm|electronic|808)\b/.test(cue)) x += 0.20;
  return Math.round(Math.max(0.05, Math.min(0.98, x)) * 1000) / 1000;
}

function estimateTrackDanceability(genres4 = [], bpm = null, moodList = [], titleStr = '') {
  const g0 = genres4[0] && matrix.GENRE_NODES[genres4[0]];
  const z = g0 && Array.isArray(g0.coords) ? g0.coords[2] : 0.55;
  const y = g0 && Array.isArray(g0.coords) ? g0.coords[1] : 0.5;
  let d = z * 0.72 + (1 - Math.abs(y - 0.62)) * 0.28;
  if (typeof bpm === 'number' && bpm > 40) {
    if (bpm >= 90 && bpm <= 132) d += 0.08;
    else if (bpm < 70) d -= 0.12;
  }
  const cue = `${(Array.isArray(moodList) ? moodList : []).join(' ')} ${titleStr || ''}`.toLowerCase();
  if (/\b(dance|dancing|party|club|disco|groove|funk)\b/.test(cue)) d += 0.12;
  if (/\b(ballad|acoustic|funeral|ambient)\b/.test(cue)) d -= 0.14;
  if (!CLUB_DANCE_GENRES.has(genres4[0] || '')) {
    d = Math.max(NON_CLUB_DANCE_MIN, Math.min(NON_CLUB_DANCE_MAX, d));
  }
  return Math.round(Math.max(0.05, Math.min(0.98, d)) * 1000) / 1000;
}

function estimateTrackAcousticness(genres4 = [], moodList = [], titleStr = '') {
  const electronicity = estimateTrackElectronicity(genres4, moodList, titleStr);
  const g0 = genres4[0] && matrix.GENRE_NODES[genres4[0]];
  const g1 = genres4[1] && matrix.GENRE_NODES[genres4[1]];
  let a = 1 - electronicity;
  if (g0 && ['acoustic-ballad', 'piano-ballad', 'folk', 'singer-songwriter', 'cantautorato', 'classical', 'modern-classical', 'jazz', 'blues', 'acoustic-blues'].includes(genres4[0])) a += 0.16;
  if (g1 && ['acoustic-ballad', 'folk', 'singer-songwriter', 'classical'].includes(genres4[1])) a += 0.06;
  return Math.round(Math.max(0.03, Math.min(0.98, a)) * 1000) / 1000;
}

// Artist metadata keys must keep a meaningful terminal dot (e.g. "fun." != "Fun").
function artistMetadataKey(rawArtist) {
  const raw = String(rawArtist || '').trim();
  const base = normStr(raw);
  if (!base) return '';
  return /\.$/.test(raw) && !/\.\.\.$/.test(raw) ? `${base}.` : base;
}

function isMatchingArtistName(expectedNorm, candidateStr) {
  const e = artistMetadataKey(expectedNorm);
  const c = artistMetadataKey(candidateStr);
  if (!e || !c) return false;
  if (e.endsWith('.') || c.endsWith('.')) return e === c;
  if (e === c || e.includes(c) || c.includes(e)) return true;
  const eTokens = normStr(e).split(' ').filter((w) => w.length >= 3 && w !== 'the');
  const cTokens = new Set(normStr(c).split(' ').filter((w) => w.length >= 3 && w !== 'the'));
  if (eTokens.length === 0 || cTokens.size === 0) return false;
  let hits = 0;
  for (const t of eTokens) if (cTokens.has(t)) hits++;
  return hits >= Math.min(2, eTokens.length);
}

function estimateTrackEnergy(genres4 = [], bpm = null, amMoodList = []) {
  const g0 = genres4[0] && matrix.GENRE_NODES[genres4[0]];
  let e = g0 && Array.isArray(g0.coords) ? g0.coords[1] : 0.55;
  if (typeof bpm === 'number' && bpm > 40) {
    const bpmNorm = Math.max(0.15, Math.min(0.95, (bpm - 62) / 108));
    e = e * 0.55 + bpmNorm * 0.45;
  }
  const moodStr = (Array.isArray(amMoodList) ? amMoodList : []).join(' ').toLowerCase();
  if (/\b(ambient|acoustic|calm|chill|relaxed|sad|piano|ballad|downtempo|classical)\b/.test(moodStr)) {
    e -= 0.16;
  } else if (/\b(aggressive|metal|punk|hardcore|thrash|energetic|party|dance|techno|hardstyle|rock)\b/.test(moodStr)) {
    e += 0.14;
  }
  return Math.round(Math.max(0.12, Math.min(0.95, e)) * 1000) / 1000;
}

function normStr(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTrackTitleForSearch(title, artist) {
  const { primaryArtist } = normalizer.parseArtistCredits(artist || '', title || '');
  return normalizer.stripTitleVariantSuffixes(title || '', primaryArtist);
}

function extractPrimaryArtistName(artistStr) {
  return normalizer.parseArtistCredits(artistStr || '', '').primaryArtist;
}

class TrackCataloger {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || DATA_DIR;
    this.passportsFile = path.join(this.dataDir, 'track_passports.json');
    this.artistCountryFile = path.join(this.dataDir, 'artist_country_cache.json');
    this.passportOverridesFile = path.join(this.dataDir, 'passport_overrides.json');
    this.artistMetadataCacheFile = path.join(this.dataDir, 'artist_metadata_cache.json');
    this.lrclibCacheFile = path.join(this.dataDir, 'lrclib_cache.json');
    this.listenBrainzCacheFile = path.join(this.dataDir, 'listenbrainz_metadata_cache.json');
    this.metadataThrottle = opts.metadataThrottle || new GlobalMetadataThrottle(1050);
    this.audioMuseProvider = typeof opts.audioMuseProvider === 'function' ? opts.audioMuseProvider : null;
    this.lastFmApiKey = opts.lastFmApiKey || process.env.LASTFM_API_KEY || '';
    this.artistTagCache = opts.artistTagCache || new Map(); // shared with server.js
    this.trackTagCache = opts.trackTagCache || new Map();   // shared with server.js (cached per-track Last.fm tags!)
    this.extractFeaturedArtists = opts.extractFeaturedArtists || (() => []);
    this.detectLegacyScene = opts.detectLegacyScene || null;
    this.isLastFmBlocked = opts.isLastFmBlocked || (() => false);
    this.handleLastFmApiError = opts.handleLastFmApiError || (() => {});

    this.passports = new Map();       // trackId -> Passport
    this.artistCountry = new Map();   // normPrimaryArtist -> 'IT' | 'US' | ...
    this.artistMedianEnergy = new Map(); // normPrimaryArtist -> number
    this.manualOverrides = new Map(); // trackId -> { primaryGenre?, year?, scene?, updatedAt }

    this._saveTimer = null;
    this._countrySaveTimer = null;
    this._bgRunning = false;
    this._lastMbFetchAt = 0;
    this._mbChain = Promise.resolve();
    this._deezerAlbumGenreCache = new Map();
    this.artistMetaCache = new Map(); // normArtist -> { country, tags, vocalLanguage, fetchedAt } (RAM, 1 artist request per batch)
    this._artistMetaInflight = new Map();
    this._itunesThrottle = opts.itunesThrottle || new GlobalMetadataThrottle(3350); // <= 18 req/min (Apple)
    this._itunesFetcher = typeof opts.itunesFetcher === 'function' ? opts.itunesFetcher : null;
    this._itunesCalls = 0;
    this._wikidataFetcher = typeof opts.wikidataFetcher === 'function' ? opts.wikidataFetcher : null;
    this._acousticBrainzFetcher = typeof opts.acousticBrainzFetcher === 'function' ? opts.acousticBrainzFetcher : null;
    this._discogsFetcher = typeof opts.discogsFetcher === 'function' ? opts.discogsFetcher : null;
    this._discogsToken = opts.discogsToken !== undefined ? String(opts.discogsToken || '') : String(process.env.DISCOGS_TOKEN || '');
    this._discogsThrottle = opts.discogsThrottle || new GlobalMetadataThrottle(2800); // <= 22 req/min
    this._discogsCalls = 0;
    this._lrclibFetcher = typeof opts.lrclibFetcher === 'function' ? opts.lrclibFetcher : null;
    this._listenBrainzFetcher = typeof opts.listenBrainzFetcher === 'function' ? opts.listenBrainzFetcher : null;
    this._lrclibThrottle = opts.lrclibThrottle || new GlobalMetadataThrottle(1100);
    this._listenBrainzThrottle = opts.listenBrainzThrottle || new GlobalMetadataThrottle(1100);
    this._lrclibCache = new Map();
    this._listenBrainzCache = new Map();
    this._zeroKeyCacheSaveTimer = null;
    this._lrclibCalls = 0;
    this._listenBrainzCalls = 0;
    this._abCache = new Map();
    this._abInflight = new Map();
    this.artistMetadataCache = new Map(); // normArtist -> persistent artist_metadata_cache.json entry (TTL 30d)
    this._artistMetadataCacheLoaded = false;
    this._italianArtistIndex = null; // lazily built set of artists with IT-only language evidence
    this._artistLanguageEvidence = new Map();
    this._mixedLanguageArtists = new Set();
    this.activeSchemaVersion = Number(opts.activeSchemaVersion) === 12 ? 12 : PASSPORT_SCHEMA_VERSION;
    this._fastPathCount = 0;
    this._startedBatchAt = null;
    this._lastFinishedAt = null;
    this._enrichedInCurrentRun = 0;
    this._totalEnrichedThisSession = 0;
    this._sessionStartAt = Date.now();
    this.recentEnriched = []; // last 12 tracks enriched (for live monitor)

    this.loadCaches();
  }

  loadCaches() {
    try {
      if (fs.existsSync(this.passportsFile)) {
        const raw = JSON.parse(fs.readFileSync(this.passportsFile, 'utf8'));
        for (const [id, p] of Object.entries(raw || {})) {
          if (p && Array.isArray(p.genres) && p.genres.length > 0) {
            this.passports.set(String(id), p);
          }
        }
        console.log(`[Cataloger] Loaded ${this.passports.size} per-track 4-genre passports.`);
      }
    } catch (e) {
      console.warn('[Cataloger] Failed to load track_passports.json:', e.message);
    }

    try {
      if (fs.existsSync(this.artistCountryFile)) {
        const raw = JSON.parse(fs.readFileSync(this.artistCountryFile, 'utf8'));
        for (const [k, v] of Object.entries(raw || {})) {
          if (v) this.artistCountry.set(k, v);
        }
      }
    } catch {}

    try {
      if (fs.existsSync(this.passportOverridesFile)) {
        const raw = JSON.parse(fs.readFileSync(this.passportOverridesFile, 'utf8'));
        for (const [k, v] of Object.entries(raw || {})) {
          if (v && typeof v === 'object') this.manualOverrides.set(String(k), v);
        }
        if (this.manualOverrides.size > 0) {
          console.log(`[Cataloger] Loaded ${this.manualOverrides.size} local manual passport overrides.`);
        }
      }
    } catch {}
    this.loadArtistMetadataCache();
    this.loadZeroKeyMetadataCaches();
    this._italianArtistIndex = null;
    this._artistLanguageEvidence.clear();
    this._mixedLanguageArtists.clear();
  }

  loadZeroKeyMetadataCaches() {
    const load = (filePath, target) => {
      try {
        if (!fs.existsSync(filePath)) return;
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        for (const [key, entry] of Object.entries(raw || {})) {
          if (entry && Number(entry.fetchedAt) > 0) target.set(key, entry);
        }
      } catch (e) {
        console.warn(`[Cataloger] Failed loading zero-key metadata cache ${path.basename(filePath)}:`, e.message);
      }
    };
    load(this.lrclibCacheFile, this._lrclibCache);
    load(this.listenBrainzCacheFile, this._listenBrainzCache);
  }

  scheduleSaveZeroKeyMetadataCaches(immediate = false) {
    const flush = () => {
      const build = (cache) => Object.fromEntries(cache.entries());
      const lr = writeJsonAtomicVerified(this.lrclibCacheFile, build(this._lrclibCache));
      const lb = writeJsonAtomicVerified(this.listenBrainzCacheFile, build(this._listenBrainzCache));
      if (!lr.ok || !lb.ok) console.warn('[Cataloger] Failed saving zero-key metadata cache:', lr.error || lb.error || 'unknown error');
    };
    if (immediate) {
      if (this._zeroKeyCacheSaveTimer) clearTimeout(this._zeroKeyCacheSaveTimer);
      this._zeroKeyCacheSaveTimer = null;
      flush();
      return;
    }
    if (this._zeroKeyCacheSaveTimer) return;
    this._zeroKeyCacheSaveTimer = setTimeout(() => {
      this._zeroKeyCacheSaveTimer = null;
      flush();
    }, 5000);
    if (typeof this._zeroKeyCacheSaveTimer.unref === 'function') this._zeroKeyCacheSaveTimer.unref();
  }

  loadArtistMetadataCache() {
    this._artistMetadataCacheLoaded = true;
    try {
      if (!fs.existsSync(this.artistMetadataCacheFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.artistMetadataCacheFile, 'utf8'));
      for (const [key, entry] of Object.entries(raw || {})) {
        if (!entry || typeof entry !== 'object') continue;
        const clean = {
          artist: entry.artist || '',
          wikidataId: entry.wikidataId || null,
          country: String(entry.country || '').toUpperCase(),
          vocalLanguage: entry.vocalLanguage || null,
          genres: Array.isArray(entry.genres) ? entry.genres : [],
          rawGenres: Array.isArray(entry.rawGenres) ? entry.rawGenres : [],
          contexts: Array.isArray(entry.contexts) ? entry.contexts : [],
          franchises: Array.isArray(entry.franchises) ? entry.franchises : [],
          events: Array.isArray(entry.events) ? entry.events : [],
          fetchedAt: Number(entry.fetchedAt) || 0,
        };
        this.artistMetadataCache.set(key, clean);
        if (clean.country && !this.artistCountry.get(key)) this.artistCountry.set(key, clean.country);
        if (clean.genres.length > 0) this.cacheArtistMeta(key, clean);
      }
    } catch (e) {
      console.warn('[Cataloger] Failed to load artist_metadata_cache.json:', e.message);
    }
  }

  saveArtistMetadataCache() {
    try {
      const obj = {};
      for (const [k, v] of this.artistMetadataCache.entries()) obj[k] = v;
      writeJsonAtomicVerified(this.artistMetadataCacheFile, obj);
    } catch (e) {
      console.warn('[Cataloger] Failed saving artist_metadata_cache.json:', e.message);
    }
  }

  /**
   * Wikidata REST pre-pass: wbsearchentities for each uncached artist, then wbgetentities in
   * blocks of 50 Q-IDs to read country (P27/P495), genres (P136) and events/contexts (P1344).
   * 10s timeout, light retry on 429/503, persisted in state/artist_metadata_cache.json (30-day TTL).
   */
  async prefetchWikidataArtists(artists = [], opts = {}) {
    if (!this._artistMetadataCacheLoaded) this.loadArtistMetadataCache();
    const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : 30 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const requested = new Map();
    for (const raw of Array.isArray(artists) ? artists : []) {
      const lookup = this.sanitizeLookup({ artist: String(raw || ''), title: '' });
      const name = lookup.artist || cleanLookupText(raw);
      const key = artistMetadataKey(name);
      if (name && key && !requested.has(key)) requested.set(key, name);
    }
    const stale = [];
    for (const [key, name] of requested.entries()) {
      const cached = this.artistMetadataCache.get(key);
      if (cached && cached.fetchedAt && (now - cached.fetchedAt) < ttlMs) continue;
      stale.push({ key, name });
    }
    const fetcher = typeof opts.fetcher === 'function' ? opts.fetcher : this._wikidataFetcher;
    const retryDelayMs = opts.retryDelayMs !== undefined ? Math.max(0, Number(opts.retryDelayMs) || 0) : 1000;
    const searchDelayMs = opts.searchDelayMs !== undefined ? Math.max(0, Number(opts.searchDelayMs) || 0) : 100;
    const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : () => false;
    const headers = { 'User-Agent': WIKIDATA_USER_AGENT, Accept: 'application/json' };
    let batches = 0;
    let resolved = 0;
    let totalBatches = 0;
    const totalArtists = stale.length;
    const emitProgress = (processedArtists) => {
      if (typeof opts.onProgress !== 'function') return;
      try {
        opts.onProgress({
          queried: requested.size,
          fetched: stale.length,
          batches,
          totalBatches,
          resolved,
          processedArtists,
          totalArtists,
        });
      } catch {}
    };
    const fetchJson = async (url) => {
      for (let attempt = 0; attempt <= 2; attempt++) {
        let status = 200;
        let ok = true;
        let json = null;
        try {
          if (fetcher) {
            const res = await fetcher(url, { headers, timeoutMs: 10000 });
            if (res && typeof res === 'object' && (res.status !== undefined || res.json !== undefined || res.ok !== undefined)) {
              status = Number(res.status) || (res.ok === false ? 500 : 200);
              ok = res.ok === undefined ? status < 400 : Boolean(res.ok);
              json = res.json !== undefined ? res.json : ((res.search || res.entities) ? res : null);
            } else if (res && typeof res === 'object' && (res.search || res.entities)) {
              json = res;
            }
          } else {
            const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
            status = r.status;
            ok = r.ok;
            json = ok ? await r.json().catch(() => null) : null;
          }
        } catch {
          ok = false;
          status = 0;
          json = null;
        }
        if (ok && json) return json;
        if ((status === 429 || status === 503) && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
          continue;
        }
        return null;
      }
      return null;
    };
    emitProgress(0);

    // 1. Search each uncached artist -> Q-ID (wbsearchentities, one light call per artist)
    const qidByKey = new Map();
    let searched = 0;
    for (const item of stale) {
      if (shouldStop()) break;
      const searchUrl = buildWikidataSearchUrl(item.name);
      if (searchUrl) {
        const json = await fetchJson(searchUrl);
        const qid = json ? parseWikidataSearchResponse(json) : null;
        if (qid) qidByKey.set(item.key, qid);
      }
      searched++;
      emitProgress(Math.round((searched / Math.max(1, totalArtists)) * totalArtists * 0.5));
      if (searchDelayMs > 0 && searched < totalArtists) {
        await new Promise((resolve) => setTimeout(resolve, searchDelayMs));
      }
    }

    // 2. Fetch claims in blocks of 50 Q-IDs (wbgetentities)
    const keysByQid = new Map();
    for (const [key, qid] of qidByKey.entries()) {
      if (!keysByQid.has(qid)) keysByQid.set(qid, []);
      keysByQid.get(qid).push(key);
    }
    const uniqueQids = [...keysByQid.keys()];
    totalBatches = Math.ceil(uniqueQids.length / WIKIDATA_BATCH_SIZE);
    const claimsByQid = {};
    let entityArtistsDone = stale.filter((item) => !qidByKey.has(item.key)).length;
    emitProgress(Math.round(((totalArtists * 0.5) + (Math.min(totalArtists, entityArtistsDone) / Math.max(1, totalArtists)) * totalArtists * 0.5)));
    for (let start = 0; start < uniqueQids.length; start += WIKIDATA_BATCH_SIZE) {
      if (shouldStop()) break;
      const batchQids = uniqueQids.slice(start, start + WIKIDATA_BATCH_SIZE);
      const url = buildWikidataClaimsUrl(batchQids);
      if (!url) continue;
      batches++;
      const json = await fetchJson(url);
      if (json) Object.assign(claimsByQid, parseWikidataEntities(json));
      entityArtistsDone += batchQids.reduce((n, qid) => n + (keysByQid.get(qid)?.length || 1), 0);
      emitProgress(Math.round(((totalArtists * 0.5) + (Math.min(totalArtists, entityArtistsDone) / Math.max(1, totalArtists)) * totalArtists * 0.5)));
    }

    // 3. Resolve labels + ISO country codes (P297) for referenced entities, blocks of 50 Q-IDs
    const relatedQids = [];
    for (const claims of Object.values(claimsByQid)) {
      for (const qid of [...(claims.countryQids || []), ...(claims.citizenshipQids || []), ...(claims.genreQids || []), ...(claims.eventQids || [])]) {
        if (!relatedQids.includes(qid)) relatedQids.push(qid);
      }
    }
    const related = { entities: {} };
    for (let start = 0; start < relatedQids.length; start += WIKIDATA_BATCH_SIZE) {
      if (shouldStop()) break;
      const url = buildWikidataRelatedUrl(relatedQids.slice(start, start + WIKIDATA_BATCH_SIZE));
      if (!url) continue;
      const json = await fetchJson(url);
      if (json && json.entities) Object.assign(related.entities, json.entities);
    }

    // 4. Build and persist cache entries (30-day TTL, negative results included)
    for (const item of stale) {
      const qid = qidByKey.get(item.key) || null;
      const claims = qid ? claimsByQid[qid] || null : null;
      const found = qid && claims ? buildWikidataArtistEntry({ artist: item.name, qid, claims, related }) : null;
      const mappedGenres = found
        ? [...new Set((found.rawGenres || []).map((g) => matrix.normalizeRawTagToGenre(g)).filter((g) => g && matrix.GENRE_NODES[g]))].slice(0, 8)
        : [];
      const entry = {
        artist: item.name,
        wikidataId: found?.wikidataId || qid || null,
        country: found?.country || '',
        vocalLanguage: found?.vocalLanguage || countryToVocalLanguage(found?.country || '') || null,
        genres: mappedGenres,
        rawGenres: found?.rawGenres || [],
        contexts: found?.contexts || [],
        franchises: found?.franchises || [],
        events: found?.events || [],
        fetchedAt: now,
      };
      this.artistMetadataCache.set(item.key, entry);
      if (found) resolved++;
      if (entry.country) {
        if (!this.artistCountry.get(item.key)) this.scheduleSaveCountries();
        this.artistCountry.set(item.key, entry.country);
      }
      if (entry.genres.length > 0 || entry.contexts.length > 0 || entry.country) {
        this.cacheArtistMeta(item.key, entry);
      }
      if (entry.genres.length > 0) {
        const prev = this.artistTagCache.get(item.key) || [];
        this.artistTagCache.set(item.key, [...new Set([...entry.genres, ...prev])].slice(0, 10));
      }
    }
    emitProgress(totalArtists);
    this.saveArtistMetadataCache();
    return { queried: requested.size, fetched: stale.length, batches, totalBatches, resolved };
  }

  /** AcousticBrainz high-level + low-level via MusicBrainz recording MBID (5s timeout, silent 404). */
  async fetchAcousticBrainz(mbid) {
    const key = String(mbid || '').trim();
    if (!key) return null;
    if (this._abCache.has(key)) return this._abCache.get(key);
    if (this._abInflight.has(key)) return this._abInflight.get(key);
    const run = (async () => {
      const fetcher = this._acousticBrainzFetcher;
      const getJson = async (kind) => {
        const url = `https://acousticbrainz.org/api/v1/${encodeURIComponent(key)}/${kind}`;
        try {
          if (fetcher) {
            const res = await fetcher(url, { kind });
            if (res === null || res === undefined) return null;
            if (typeof res === 'object' && res.status === 404) return null;
            if (typeof res === 'object' && res.json !== undefined) return res.ok === false ? null : res.json;
            return res;
          }
          const r = await fetch(url, {
            headers: { 'User-Agent': 'TaktisEngine/3.0', Accept: 'application/json' },
            signal: AbortSignal.timeout(5000),
          });
          if (!r.ok) return null;
          return await r.json().catch(() => null);
        } catch {
          return null;
        }
      };
      const [high, low] = await Promise.all([getJson('high-level'), getJson('low-level')]);
      if (!high && !low) {
        this._abCache.set(key, null);
        return null;
      }
      const normalized = normalizeAcousticBrainz(high, low);
      const hasAny = normalized.bpm !== null || normalized.danceability !== null || normalized.energy !== null
        || normalized.valence !== null || normalized.acousticness !== null || normalized.voiceInstrumental !== null;
      const out = hasAny ? normalized : null;
      this._abCache.set(key, out);
      return out;
    })();
    this._abInflight.set(key, run);
    try {
      return await run;
    } finally {
      this._abInflight.delete(key);
    }
  }

  /** LRCLIB zero-key lyrics metadata, persisted for 30 days (negative results included). */
  async fetchLrclibMetadata(song = {}) {
    const lookup = this.sanitizeLookup(song);
    if (!lookup.artist || !lookup.title) return null;
    const cacheKey = `${lookup.normArtist}:${lookup.normTitle}`;
    const cached = this._lrclibCache.get(cacheKey);
    if (cached && Date.now() - Number(cached.fetchedAt || 0) < ZERO_KEY_CACHE_TTL_MS) return cached.value || null;
    const headers = { 'User-Agent': ZERO_KEY_USER_AGENT, Accept: 'application/json' };
    const request = async (url) => {
      if (!url) return null;
      this._lrclibCalls++;
      if (this._lrclibFetcher) return this._lrclibFetcher(url, headers);
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(4500) });
      return response.ok ? response.json().catch(() => null) : null;
    };
    try {
      return await this._lrclibThrottle.enqueue(async () => {
        const opts = { artist: lookup.artist, title: lookup.title, album: song.album || '', duration: song.duration || null };
        let parsed = normalizeLrclibResponse(await request(buildLrclibGetUrl(opts)), opts);
        if (!parsed) parsed = normalizeLrclibResponse(await request(buildLrclibSearchUrl(opts)), opts);
        this._lrclibCache.set(cacheKey, { fetchedAt: Date.now(), value: parsed || null });
        this.scheduleSaveZeroKeyMetadataCaches();
        return parsed || null;
      });
    } catch {
      this._lrclibCache.set(cacheKey, { fetchedAt: Date.now(), value: null });
      this.scheduleSaveZeroKeyMetadataCaches();
      return null;
    }
  }

  /** ListenBrainz public recording metadata, keyed by MusicBrainz recording MBID. */
  async fetchListenBrainzMetadata(recordingMbid) {
    const url = buildListenBrainzMetadataUrl(recordingMbid);
    if (!url) return null;
    const mbid = String(recordingMbid).trim();
    const cached = this._listenBrainzCache.get(mbid);
    if (cached && Date.now() - Number(cached.fetchedAt || 0) < ZERO_KEY_CACHE_TTL_MS) return cached.value || null;
    const headers = { 'User-Agent': ZERO_KEY_USER_AGENT, Accept: 'application/json' };
    try {
      return await this._listenBrainzThrottle.enqueue(async () => {
        this._listenBrainzCalls++;
        let data;
        if (this._listenBrainzFetcher) {
          data = await this._listenBrainzFetcher(url, headers);
        } else {
          const response = await fetch(url, { headers, signal: AbortSignal.timeout(4500) });
          data = response.ok ? await response.json().catch(() => null) : null;
        }
        const parsed = parseListenBrainzTags(data, mbid);
        const value = parsed && parsed.tags.length > 0 ? parsed : null;
        this._listenBrainzCache.set(mbid, { fetchedAt: Date.now(), value });
        this.scheduleSaveZeroKeyMetadataCaches();
        return value;
      });
    } catch {
      this._listenBrainzCache.set(mbid, { fetchedAt: Date.now(), value: null });
      this.scheduleSaveZeroKeyMetadataCaches();
      return null;
    }
  }

  /** Discogs Search API fallback (anonymous or DISCOGS_TOKEN, strict <= 22 req/min / ~2.8s). */
  async fetchDiscogsFallback(artist, title) {
    const cleanArtist = cleanLookupText(artist);
    const cleanTitle = cleanLookupText(title);
    if (!cleanArtist || !cleanTitle) return null;
    return this._discogsThrottle.enqueue(async () => {
      this._discogsCalls++;
      try {
        const url = `https://api.discogs.com/database/search?artist=${encodeURIComponent(cleanArtist)}&release_title=${encodeURIComponent(cleanTitle)}&type=release&per_page=5`;
        const headers = { 'User-Agent': 'TaktisEngine/3.0', Accept: 'application/json' };
        if (this._discogsToken) headers.Authorization = `Discogs token=${this._discogsToken}`;
        let data = null;
        if (this._discogsFetcher) {
          data = await this._discogsFetcher(url, headers);
        } else {
          const r = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
          data = r.ok ? await r.json().catch(() => null) : null;
        }
        if (!data) return null;
        return normalizeDiscogsSearch(data);
      } catch {
        return null;
      }
    });
  }

  getMetadataSourceCounts() {
    const keys = ['wikidata', 'acousticbrainz', 'musicbrainz', 'deezer', 'discogs', 'itunes', 'lrclib', 'listenbrainz', 'local_dsp'];
    const counts = Object.fromEntries(keys.map((k) => [k, 0]));
    for (const [id, p] of this.passports.entries()) {
      if (/^(ext-|external-|yt-|disc-|mb-)/.test(id)) continue;
      const srcs = Array.isArray(p?.sources) ? p.sources : [];
      for (const key of keys) if (srcs.includes(key)) counts[key]++;
    }
    return counts;
  }

  saveManualOverrides() {
    try {
      const obj = {};
      for (const [k, v] of this.manualOverrides.entries()) obj[k] = v;
      writeJsonAtomicVerified(this.passportOverridesFile, obj);
    } catch (e) {
      console.warn('[Cataloger] Failed saving passport_overrides.json:', e.message);
    }
  }

  setManualOverride(trackId, patch = {}, song = null) {
    const id = String(trackId || '').trim();
    if (!id) return null;
    const prev = this.manualOverrides.get(id) || {};
    const next = { ...prev };
    if (patch.primaryGenre !== undefined) {
      const rawG = String(patch.primaryGenre || '').trim();
      if (!rawG) {
        delete next.primaryGenre;
      } else {
        const slug = matrix.GENRE_NODES[rawG] ? rawG : matrix.normalizeRawTagToGenre(rawG);
        if (slug && matrix.GENRE_NODES[slug]) next.primaryGenre = slug;
      }
    }
    if (patch.year !== undefined) {
      const y = parseInt(patch.year, 10);
      if (Number.isFinite(y) && y >= 1900 && y <= new Date().getFullYear() + 1) {
        next.year = y;
      } else if (patch.year === null || patch.year === '') {
        delete next.year;
      }
    }
    if (patch.scene !== undefined) {
      const sc = String(patch.scene || '').trim().toLowerCase();
      if (!sc) delete next.scene;
      else if (['global', 'italian', 'latin', 'french', 'kpop', 'jpop', 'german', 'nordic', 'slavic', 'turkish'].includes(sc)) {
        next.scene = sc;
      }
    }
    next.updatedAt = new Date().toISOString();
    const hasFields = Boolean(next.primaryGenre || next.year || next.scene);
    if (hasFields) {
      this.manualOverrides.set(id, next);
    } else {
      this.manualOverrides.delete(id);
    }
    this.saveManualOverrides();

    const existing = this.passports.get(id);
    const baseSong = song || (existing ? { id, artist: existing.artist, title: existing.title, year: existing.year, bpm: existing.bpm } : null);
    if (baseSong) {
      const updated = this.applyManualOverride(existing || this.synthesizePassport(baseSong, { deepEnriched: false }), id);
      this.passports.set(id, updated);
      this.scheduleSavePassports(true);
      return updated;
    }
    return existing ? this.applyManualOverride(existing, id) : null;
  }

  getManualOverride(trackId) {
    return this.manualOverrides.get(String(trackId || '')) || null;
  }

  _hasRealAudioData(passport) {
    if (!passport) return false;
    const sources = Array.isArray(passport.sources) ? passport.sources : [];
    return passport.audioSource === 'local_dsp' || sources.includes('local_dsp') || sources.includes('acousticbrainz');
  }

  /**
   * Bulk override: applies vocalLanguage and/or validated genres to every passport of the same artist.
   * Never modifies audio files. Returns the number of updated passports.
   */
  applyArtistOverride(artistName, patch = {}) {
    const normTarget = normStr(extractPrimaryArtistName(artistName || '') || artistName || '');
    if (!normTarget) return { updated: 0, artist: artistName || '' };
    const langRaw = String(patch.vocalLanguage || '').trim().toLowerCase();
    const validLangs = new Set(['it', 'en', 'es', 'fr', 'de', 'ja', 'ko', 'pt', 'instrumental']);
    const vocalLanguage = validLangs.has(langRaw) ? langRaw : null;
    const genreInputs = [];
    if (patch.primaryGenre) genreInputs.push(patch.primaryGenre);
    if (Array.isArray(patch.genres)) genreInputs.push(...patch.genres);
    const validatedGenres = [];
    for (const raw of genreInputs) {
      const value = String(raw || '').trim();
      if (!value) continue;
      const slug = matrix.GENRE_NODES[value] ? value : matrix.normalizeRawTagToGenre(value);
      if (slug && matrix.GENRE_NODES[slug] && !validatedGenres.includes(slug)) validatedGenres.push(slug);
    }
    if (!vocalLanguage && validatedGenres.length === 0) return { updated: 0, artist: artistName || '' };
    let updated = 0;
    for (const [id, passport] of this.passports.entries()) {
      if (!passport) continue;
      const pArtists = [passport.primaryArtist, passport.artist].filter(Boolean).map((a) => normStr(extractPrimaryArtistName(a) || a));
      if (!pArtists.includes(normTarget)) continue;
      const p = { ...passport, genres: Array.isArray(passport.genres) ? [...passport.genres] : [] };
      if (vocalLanguage) p.vocalLanguage = vocalLanguage;
      if (validatedGenres.length > 0) {
        p.genres = [...new Set([...validatedGenres, ...p.genres.filter((g) => matrix.GENRE_NODES[g])])].slice(0, 4);
        p.primaryMacro = String(matrix.GENRE_NODES[p.genres[0]]?.macro || matrix.GENRE_NODES[p.genres[0]]?.family || p.primaryMacro || 'other');
      }
      const keepRealAudio = this._hasRealAudioData(passport);
      if (keepRealAudio) {
        if (passport.bpm !== undefined) p.bpm = passport.bpm;
        if (passport.estimatedBpm !== undefined) p.estimatedBpm = passport.estimatedBpm;
        if (typeof passport.energy === 'number') p.energy = passport.energy;
        if (typeof passport.danceability === 'number') p.danceability = passport.danceability;
        if (typeof passport.acousticness === 'number') p.acousticness = passport.acousticness;
        if (typeof passport.electronicity === 'number') p.electronicity = passport.electronicity;
        if (passport.audioAnalysis !== undefined) p.audioAnalysis = passport.audioAnalysis;
        if (passport.audioSource !== undefined) p.audioSource = passport.audioSource;
        if (passport.audioAnalysisVersion !== undefined) p.audioAnalysisVersion = passport.audioAnalysisVersion;
      } else {
        const bpmEst = estimateTrackBpm(p.genres, p.estimatedBpm === true ? null : p.bpm);
        if (!(Number(p.bpm) > 0) || p.estimatedBpm === true) {
          p.bpm = bpmEst.bpm;
          p.estimatedBpm = bpmEst.estimated;
        }
        p.energy = estimateTrackEnergy(p.genres, p.bpm, p.moods);
        p.electronicity = estimateTrackElectronicity(p.genres, p.moods, p.title);
        p.acousticness = estimateTrackAcousticness(p.genres, p.moods, p.title);
        p.danceability = estimateTrackDanceability(p.genres, p.bpm, p.moods, p.title);
      }
      p.valence = estimateTrackValence(p.genres, p.bpm, p.moods, p.title);
      p.audioVector = {
        ...(p.audioVector || {}),
        energy: p.energy,
        valence: p.valence,
        danceability: p.danceability,
        acousticness: p.acousticness,
        electronicity: p.electronicity,
        bpm: p.bpm,
        bpmEstimated: p.estimatedBpm === true,
      };
      p.coords = matrix.computeTrack3DCoords(p.genres, { energy: p.energy, tempo: p.bpm, moods: p.moods });
      const warns = new Set(Array.isArray(p.metadataWarnings) ? p.metadataWarnings : []);
      if (vocalLanguage) warns.delete('missing_vocal_language');
      if (validatedGenres.length > 0) {
        warns.delete('missing_genre');
        warns.delete('artist_fallback_only');
        warns.delete('generic_tags_only');
      }
      if (Number(p.bpm) > 0) warns.delete('missing_bpm');
      p.metadataWarnings = [...warns];
      if (p.confidence === 'low' && p.metadataWarnings.length === 0) p.confidence = 'high';
      p.updatedAt = new Date().toISOString();
      this.passports.set(id, p);
      updated++;
    }
    if (updated > 0) this.scheduleSavePassports(true);
    return { updated, artist: artistName || '' };
  }

  applyManualOverride(passport, trackId = null) {
    if (!passport) return passport;
    const id = String(trackId || passport.id || '');
    const ov = this.manualOverrides.get(id);
    if (!ov) return passport;

    const p = { ...passport, genres: Array.isArray(passport.genres) ? [...passport.genres] : [] };
    if (ov.primaryGenre && matrix.GENRE_NODES[ov.primaryGenre]) {
      p.genres = [ov.primaryGenre, ...p.genres.filter((g) => g !== ov.primaryGenre)].slice(0, 4);
      p.primaryMacro = String(matrix.GENRE_NODES[ov.primaryGenre]?.macro || matrix.GENRE_NODES[ov.primaryGenre]?.family || 'other');
    }
    if (ov.year) {
      p.year = ov.year;
      p.originalYear = ov.year;
    }
    if (ov.scene) {
      p.scene = ov.scene;
    }
    p.manualOverride = { ...ov };
    const keepRealAudio = this._hasRealAudioData(passport);
    if (keepRealAudio) {
      if (passport.bpm !== undefined) p.bpm = passport.bpm;
      if (passport.estimatedBpm !== undefined) p.estimatedBpm = passport.estimatedBpm;
      if (typeof passport.energy === 'number') p.energy = passport.energy;
      if (typeof passport.danceability === 'number') p.danceability = passport.danceability;
      if (typeof passport.acousticness === 'number') p.acousticness = passport.acousticness;
      if (typeof passport.electronicity === 'number') p.electronicity = passport.electronicity;
      if (passport.audioAnalysis !== undefined) p.audioAnalysis = passport.audioAnalysis;
      if (passport.audioSource !== undefined) p.audioSource = passport.audioSource;
      if (passport.audioAnalysisVersion !== undefined) p.audioAnalysisVersion = passport.audioAnalysisVersion;
    }
    p.energy = keepRealAudio && typeof passport.energy === 'number'
      ? passport.energy
      : (typeof p.energy === 'number' ? p.energy : estimateTrackEnergy(p.genres, p.bpm, p.moods));
    p.valence = estimateTrackValence(p.genres, p.bpm, p.moods, p.title);
    p.electronicity = keepRealAudio && typeof passport.electronicity === 'number'
      ? passport.electronicity
      : estimateTrackElectronicity(p.genres, p.moods, p.title);
    const bpmEst = estimateTrackBpm(p.genres, p.bpm);
    const vectorBpm = keepRealAudio && Number(p.bpm) > 0 ? Number(p.bpm) : bpmEst.bpm;
    const vectorBpmEstimated = keepRealAudio ? p.estimatedBpm === true : bpmEst.estimated;
    p.danceability = typeof p.danceability === 'number'
      ? p.danceability
      : estimateTrackDanceability(p.genres, vectorBpm, p.moods, p.title);
    p.acousticness = typeof p.acousticness === 'number'
      ? p.acousticness
      : estimateTrackAcousticness(p.genres, p.moods, p.title);
    p.audioVector = {
      energy: p.energy,
      valence: p.valence,
      danceability: p.danceability,
      acousticness: p.acousticness,
      electronicity: p.electronicity,
      bpm: vectorBpm,
      bpmEstimated: vectorBpmEstimated,
    };
    p.coords = matrix.computeTrack3DCoords(p.genres, {
      energy: p.energy,
      tempo: vectorBpm,
      moods: p.moods,
    });
    // Refresh warnings & confidence after manual correction
    const warns = new Set(Array.isArray(p.metadataWarnings) ? p.metadataWarnings : []);
    if (ov.primaryGenre) {
      warns.delete('missing_genre');
      warns.delete('artist_fallback_only');
      warns.delete('generic_tags_only');
    }
    if (ov.year) {
      warns.delete('remaster_year_suspected');
    }
    p.metadataWarnings = [...warns];
    p.confidence = p.metadataWarnings.length === 0 ? 'high' : (p.metadataWarnings.includes('missing_genre') ? 'low' : 'medium');
    p.updatedAt = new Date().toISOString();
    return p;
  }

  savePassports() {
    try {
      const obj = {};
      for (const [k, v] of this.passports.entries()) obj[k] = v;
      const result = writeJsonAtomicVerified(this.passportsFile, obj, { verify: true });
      const saved = result.ok ? (Number.isFinite(result.count) ? result.count : this.passports.size) : 0;
      const out = { ...result, ok: Boolean(result.ok), count: saved, saved, tempPath: null, atomic: 'tmp+renameSync' };
      this.lastSaveResult = out;
      if (!out.ok) console.warn('[Cataloger] Failed saving track_passports.json:', out.error || 'unknown error');
      return out;
    } catch (e) {
      const out = { ok: false, count: 0, saved: 0, atomic: 'tmp+renameSync', error: e.message };
      this.lastSaveResult = out;
      console.warn('[Cataloger] Failed saving track_passports.json:', e.message);
      return out;
    }
  }

  scheduleSavePassports(immediate = false) {
    const flush = () => this.savePassports();
    if (immediate) {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = null;
      flush();
      return;
    }
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      flush();
    }, 3000);
  }

  removePassport(trackId) {
    const id = String(trackId || '').trim();
    if (!id || !this.passports.has(id)) return false;
    this.passports.delete(id);
    this.manualOverrides.delete(id);
    this.scheduleSavePassports(true);
    return true;
  }

  pruneOrphanPassports(validTrackIds) {
    if (!validTrackIds || typeof validTrackIds.has !== 'function' || validTrackIds.size === 0) return 0;
    let removed = 0;
    for (const id of [...this.passports.keys()]) {
      if (/^(ext-|external-|yt-|disc-|mb-)/.test(id)) continue;
      if (!validTrackIds.has(String(id))) {
        this.passports.delete(id);
        removed++;
      }
    }
    if (removed > 0) {
      this._italianArtistIndex = null;
      this.scheduleSavePassports(true);
      console.log(`[Cataloger] Pruned ${removed} orphan passport(s) no longer present on NAS.`);
    }
    return removed;
  }

  scheduleSaveCountries() {
    if (this._countrySaveTimer) return;
    this._countrySaveTimer = setTimeout(() => {
      this._countrySaveTimer = null;
      try {
        const obj = {};
        for (const [k, v] of this.artistCountry.entries()) obj[k] = v;
        writeJsonAtomicVerified(this.artistCountryFile, obj);
      } catch {}
    }, 4000);
  }

  computeArtistEnergyBaselines() {
    this.artistMedianEnergy.clear();
  }

  getActiveSchemaVersion() {
    return Number(this.activeSchemaVersion) === 12 ? 12 : PASSPORT_SCHEMA_VERSION;
  }

  setActiveSchema(version) {
    this.activeSchemaVersion = Number(version) === 12 ? 12 : PASSPORT_SCHEMA_VERSION;
    return this.activeSchemaVersion;
  }

  /** Clean artist/title for external lookups (remaster/feat suffixes, quotes/dots, multi-artist slash). */
  sanitizeLookup(song = {}) {
    const canonical = normalizer.buildCanonicalTrackKey(song.artist || '', song.title || '');
    const rawArtist = canonical.primaryArtist || extractPrimaryArtistName(song.artist || '') || String(song.artist || '');
    const preserveTrailingDot = /\.$/.test(String(canonical.primaryArtist || rawArtist || '').trim());
    // Split multi-artist slash strings (Lemaitre/Jennie A. -> Lemaitre) but preserve AC/DC and similar names.
    let artist = primaryArtistForLookup(normalizer.splitArtistSlashPrimary(rawArtist))
      || primaryArtistForLookup(song.artist || '')
      || cleanLookupText(song.artist || '');
    if (preserveTrailingDot && artist && !artist.endsWith('.')) artist = `${artist}.`;
    const title = cleanLookupText(canonical.cleanTitle || song.title || '') || cleanLookupText(song.title || '');
    return { artist, title, normArtist: artistMetadataKey(artist), normTitle: normStr(title) };
  }

  isArtistKnownNonItalian(normArtist) {
    const key = artistMetadataKey(normArtist);
    if (!key) return false;
    const country = String(this.artistCountry.get(key) || this.artistMetaCache.get(key)?.country || '').toUpperCase().trim();
    if (!country || country === 'UNKNOWN') return false;
    return !['IT', 'SM', 'VA'].includes(country);
  }

  isArtistAuthoritativeItalian(normArtist) {
    const key = artistMetadataKey(normArtist);
    if (!key) return false;
    const country = String(this.artistCountry.get(key) || this.artistMetaCache.get(key)?.country || '').toUpperCase().trim();
    return ['IT', 'SM', 'VA'].includes(country);
  }

  ensureItalianArtistIndex() {
    if (this._italianArtistIndex) return this._italianArtistIndex;
    const langsByArtist = new Map();
    const addEvidence = (artistKey, langRaw, trustedTrackEvidence = false) => {
      if (!artistKey) return;
      const lang = String(langRaw || '').toLowerCase().trim();
      if (!lang || lang === 'instrumental') return;
      if (lang === 'it') {
        // Never promote IT from a known non-Italian country artist (breaks passport auto-propagation).
        if (this.isArtistKnownNonItalian(artistKey)) return;
        // Unknown/missing country needs authoritative country evidence (IT/SM/VA) or strong track evidence.
        if (!this.isArtistAuthoritativeItalian(artistKey) && !trustedTrackEvidence) return;
      }
      let set = langsByArtist.get(artistKey);
      if (!set) {
        set = new Set();
        langsByArtist.set(artistKey, set);
      }
      set.add(lang);
    };
    // Runtime language evidence comes from current track-level detection.
    for (const [k, set] of this._artistLanguageEvidence.entries()) {
      for (const lang of set) addEvidence(k, lang, true);
    }
    for (const p of this.passports.values()) {
      if (!p) continue;
      const k = artistMetadataKey(p.primaryArtist || extractPrimaryArtistName(p.artist || '') || p.artist || '');
      if (!k) continue;
      const lang = p.vocalLanguage || (p.scene === 'italian' ? 'it' : '');
      // Old passports alone are not enough for UNKNOWN/missing-country artists.
      addEvidence(k, lang, p.italianTrackEvidence === true);
    }
    this._italianArtistIndex = new Set();
    for (const [k, set] of langsByArtist.entries()) {
      // IT inheritance applies only when every known language evidence is Italian.
      if (set.size === 1 && set.has('it')) {
        this._italianArtistIndex.add(k);
        this._mixedLanguageArtists.delete(k);
      } else if (set.size > 1) {
        this._mixedLanguageArtists.add(k);
      }
    }
    return this._italianArtistIndex;
  }

  isArtistCatalogedItalian(normArtist) {
    const key = artistMetadataKey(normArtist);
    if (!key) return false;
    if (this.isArtistKnownNonItalian(key)) return false;
    if (this._mixedLanguageArtists.has(key)) return false;
    if (this.isArtistAuthoritativeItalian(key)) return true;
    return this.ensureItalianArtistIndex().has(key);
  }

  recordArtistLanguageEvidence(normArtist, vocalLanguage) {
    const key = artistMetadataKey(normArtist);
    const lang = String(vocalLanguage || '').toLowerCase().trim();
    if (!key || !lang || lang === 'instrumental') return;
    if (lang === 'it' && this.isArtistKnownNonItalian(key)) return;
    let set = this._artistLanguageEvidence.get(key);
    if (!set) {
      set = new Set();
      this._artistLanguageEvidence.set(key, set);
    }
    set.add(lang);
    if (set.size === 1 && set.has('it')) {
      this._mixedLanguageArtists.delete(key);
      this.ensureItalianArtistIndex().add(key);
    } else if (set.size > 1) {
      // Mixed IT+EN (or any other language) disables forced IT inheritance for this artist.
      this._mixedLanguageArtists.add(key);
      this._italianArtistIndex?.delete(key);
    }
  }

  registerItalianArtist(normArtist) {
    this.recordArtistLanguageEvidence(normArtist, 'it');
  }

  hasItalianSignals(song = {}, opts = {}) {
    const artist = String(song.artist || opts.artist || '');
    const title = String(song.title || opts.title || '');
    if (isKnownItalianTrack(artist, title)) return true;
    const primary = artistMetadataKey(opts.primaryArtist || extractPrimaryArtistName(artist) || artist);
    const knownNonItalian = Boolean(primary) && this.isArtistKnownNonItalian(primary);
    const canonical = opts.featuredArtists
      ? { featuredArtists: opts.featuredArtists }
      : normalizer.parseArtistCredits(artist, title);
    const filePath = song.filePath || song.path || song.file || song.filename || song.filepath || '';
    const tags = Array.isArray(opts.tags) ? opts.tags : [
      song.genre || '',
      ...(Array.isArray(song.genres) ? song.genres.map((g) => (typeof g === 'string' ? g : g?.name || '')) : []),
    ];
    if (knownNonItalian) {
      // Known non-Italian country artists require strong explicit track evidence:
      // lyrics/Work language 'it' or explicit Italian-language tags.
      const lyricsIt = opts.vocalLanguage === 'it' || opts.lyricsLanguage === 'it'
        || opts.officialContext?.vocalLanguage === 'it'
        || song.vocalLanguage === 'it';
      if (lyricsIt) return true;
      const explicitTagIt = tags.some((tag) => /\b(italian|italiano|italiana|itpop|musica italiana|lingua italiana|italian language)\b/i.test(String(tag || '')));
      return explicitTagIt;
    }
    if (hasItalianTextSignals(title, artist, canonical.featuredArtists || [], song.album || '', filePath, tags)) return true;
    if (!opts.ignoreCatalogedArtists) {
      if (primary && this.isArtistCatalogedItalian(primary)) return true;
      for (const feat of canonical.featuredArtists || []) {
        const fk = normStr(feat);
        if (fk && this.isArtistCatalogedItalian(fk)) return true;
      }
    }
    return false;
  }

  cacheArtistMeta(normArtist, patch = {}) {
    const key = String(normArtist || '').trim();
    if (!key) return null;
    const prev = this.artistMetaCache.get(key) || { country: '', tags: [], vocalLanguage: null, genres: [], contexts: [], franchises: [] };
    const country = String(patch.country || prev.country || '').toUpperCase();
    const tags = Array.isArray(patch.tags) && patch.tags.length > 0
      ? [...new Set([...patch.tags, ...(prev.tags || [])])].slice(0, 10)
      : (prev.tags || []);
    const genres = Array.isArray(patch.genres) && patch.genres.length > 0
      ? [...new Set([...patch.genres, ...(prev.genres || [])])].slice(0, 8)
      : (prev.genres || []);
    const contexts = Array.isArray(patch.contexts) && patch.contexts.length > 0
      ? [...new Set([...patch.contexts, ...(prev.contexts || [])])]
      : (prev.contexts || []);
    const franchises = Array.isArray(patch.franchises) && patch.franchises.length > 0
      ? [...new Set([...patch.franchises, ...(prev.franchises || [])])]
      : (prev.franchises || []);
    const next = {
      country: country === 'UNKNOWN' ? '' : country,
      tags,
      genres,
      contexts,
      franchises,
      wikidataId: patch.wikidataId || prev.wikidataId || null,
      vocalLanguage: patch.vocalLanguage || prev.vocalLanguage || countryToVocalLanguage(country),
      fetchedAt: Date.now(),
    };
    this.artistMetaCache.set(key, next);
    return next;
  }

  /** Artist top-tracks fallback: Deezer top albums + iTunes artist songs -> genre list. */
  async fetchArtistTopGenres(artist, opts = {}) {
    const cleanArtist = cleanLookupText(artist);
    if (!cleanArtist) return [];
    const genres = [];
    const normA = normStr(cleanArtist);
    const pushGenres = (list) => {
      for (const raw of Array.isArray(list) ? list : []) {
        const g = String(raw || '').trim().toLowerCase();
        const slug = g ? matrix.normalizeRawTagToGenre(g) : null;
        if (g && slug && matrix.GENRE_NODES[slug] && !genres.includes(slug)) genres.push(slug);
      }
    };
    const fetchJsonSafe = async (url, timeoutMs = 3000) => {
      try {
        const r = await fetch(url, { headers: DEEZER_HEADERS, signal: AbortSignal.timeout(timeoutMs) });
        return r.ok ? await r.json().catch(() => null) : null;
      } catch {
        return null;
      }
    };
    // Deezer: search artist -> top tracks -> genres of top albums.
    if (opts.allowDeezer !== false) {
      try {
        const search = await fetchJsonSafe(`https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanArtist)}&limit=1`);
        const hit = Array.isArray(search?.data) ? search.data[0] : null;
        if (hit && hit.id && isMatchingArtistName(normA, hit.name || '')) {
          const top = await fetchJsonSafe(`https://api.deezer.com/artist/${encodeURIComponent(String(hit.id))}/top?limit=8`);
          const tracks = Array.isArray(top?.data) ? top.data : [];
          const albumIds = [];
          for (const tr of tracks) {
            const albId = tr?.album?.id ? String(tr.album.id) : null;
            if (albId && !albumIds.includes(albId)) albumIds.push(albId);
            if (albumIds.length >= 2) break;
          }
          for (const albId of albumIds) {
            let albumGenres = this._deezerAlbumGenreCache.get(albId);
            if (!albumGenres) {
              const alb = await fetchJsonSafe(`https://api.deezer.com/album/${encodeURIComponent(albId)}`);
              albumGenres = (Array.isArray(alb?.genres?.data) ? alb.genres.data : []).map((g) => String(g.name || '').toLowerCase()).filter(Boolean);
              this._deezerAlbumGenreCache.set(albId, albumGenres);
            }
            pushGenres(albumGenres);
          }
        }
      } catch {}
    }
    // iTunes: top songs of the artist expose primaryGenreName.
    if (opts.allowItunes !== false && genres.length === 0) {
      try {
        const url = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanArtist)}&media=music&entity=song&limit=10`;
        const data = await this._itunesThrottle.enqueue(async () => {
          this._itunesCalls++;
          if (this._itunesFetcher) return this._itunesFetcher(url);
          const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
          return r.ok ? await r.json().catch(() => null) : null;
        });
        const results = Array.isArray(data?.results) ? data.results : [];
        for (const r of results) {
          if (!isMatchingArtistName(normA, r?.artistName || '')) continue;
          pushGenres([r?.primaryGenreName]);
        }
      } catch {}
    }
    return genres;
  }

  /** iTunes Search API — strictly 3rd-level fallback (rate-limited <= 18 req/min). */
  async fetchItunesFallback(artist, title) {
    const cleanArtist = cleanLookupText(artist);
    const cleanTitle = cleanLookupText(title);
    if (!cleanArtist || !cleanTitle) return null;
    return this._itunesThrottle.enqueue(async () => {
      this._itunesCalls++;
      try {
        const url = `https://itunes.apple.com/search?term=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`)}&media=music&entity=song&limit=3`;
        const data = this._itunesFetcher
          ? await this._itunesFetcher(url)
          : await fetch(url, { signal: AbortSignal.timeout(3500) }).then((r) => (r.ok ? r.json() : null));
        const results = Array.isArray(data?.results) ? data.results : [];
        const normA = normStr(cleanArtist);
        const normT = normStr(cleanTitle);
        const hit = results.find((r) => {
          const a = normStr(r?.artistName || '');
          const t = normStr(r?.trackName || '');
          return a && t && isMatchingArtistName(normA, a) && (t === normT || t.includes(normT) || normT.includes(t));
        }) || null;
        if (!hit) return null;
        const genre = String(hit.primaryGenreName || '').trim().toLowerCase();
        const durationSec = Number(hit.trackTimeMillis) > 0 ? Math.round(Number(hit.trackTimeMillis) / 1000) : null;
        const year = typeof hit.releaseDate === 'string' && /^\d{4}/.test(hit.releaseDate) ? parseInt(hit.releaseDate.slice(0, 4), 10) : null;
        return {
          genres: genre ? [genre] : [],
          durationSec,
          year,
          trackName: hit.trackName || cleanTitle,
          artistName: hit.artistName || cleanArtist,
        };
      } catch {
        return null;
      }
    });
  }

  /**
   * Fast-path locale: migra in RAM un passaporto che ha già generi specifici e bpm > 0
   * ricalcolando pesi 55/20/15/10 (coords) e assi sonori SENZA chiamate HTTP.
   */
  tryFastMigratePassport(song, existing = null, opts = {}) {
    const id = String(song?.id || existing?.id || '');
    if (!id) return null;
    const p = existing || this.passports.get(id);
    if (!p || !Array.isArray(p.genres) || p.genres.length === 0) return null;
    const genres = p.genres.filter((g) => g && matrix.GENRE_NODES[g]).slice(0, 4);
    if (genres.length === 0) return null;
    const hasSpecific = genres.some((g) => !GENERIC_NUANCE_SUPPRESS.has(g));
    if (!hasSpecific) return null;
    const warnings = Array.isArray(p.metadataWarnings) ? p.metadataWarnings : [];
    if (warnings.includes('missing_genre') || warnings.includes('unparsed_title')) return null;
    const realBpm = Number(p.bpm || song?.bpm || 0) > 0 ? Number(p.bpm || song?.bpm) : null;
    const bpmInfo = estimateTrackBpm(genres, realBpm);
    const bpm = bpmInfo.bpm;
    if (!(bpm > 0)) return null;
    const targetVersion = Number(opts.targetSchemaVersion) === 12 ? 12 : PASSPORT_SCHEMA_VERSION;
    const schemaVer = Number(p.passportVersion || p.catalogSchemaVersion || 0) || 0;
    const normArtist = normStr(p.primaryArtist || extractPrimaryArtistName(p.artist || song?.artist || ''));
    const country = String(p.appliedCountry || this.artistMetaCache.get(normArtist)?.country || this.artistCountry.get(normArtist) || '').toUpperCase();
    const fallbackLang = countryToVocalLanguage(country);
    const fastContextSong = { artist: song?.artist || p.artist || '', title: song?.title || p.title || '', album: song?.album || p.album || '', filePath: song?.filePath || song?.path || p.filePath || p.path || '', genre: song?.genre || p.genre || '', genres: p.genres || song?.genres || [] };
    const artistKnownNonItalianFast = this.isArtistKnownNonItalian(normArtist);
    const knownItalianFast = isKnownItalianTrack(fastContextSong.artist, fastContextSong.title)
      || (!artistKnownNonItalianFast && (p.vocalLanguage === 'it' || p.scene === 'italian'))
      || this.hasItalianSignals(fastContextSong, { primaryArtist: normArtist, tags: genres });
    const titleSeasonalFast = p.seasonalLock || detectSeasonalFromTitle(song?.title || p.title || '');
    const needsLockHeal = Boolean(
      (titleSeasonalFast && p.seasonalLock !== titleSeasonalFast)
      || (knownItalianFast && (p.vocalLanguage !== 'it' || p.scene !== 'italian'))
    );
    const canDefaultEnglish = !p.vocalLanguage && (p.scene || 'global') === 'global';
    const needsVocalFallback = !p.vocalLanguage && (Boolean(fallbackLang) || canDefaultEnglish);
    const needsSchemaMigration = schemaVer < targetVersion || Number(p.passportVersion || 0) < targetVersion;
    const needsBpmHeal = (Boolean(warnings.includes('missing_bpm')) || (realBpm === null && p.estimatedBpm !== true)) && bpm > 0;
    if (!needsSchemaMigration && !needsVocalFallback && !needsBpmHeal && !needsLockHeal) return null;

    const moods = Array.isArray(p.moods) ? p.moods : [];
    const keepRealAudio = this._hasRealAudioData(p);
    const finalBpm = keepRealAudio && Number(p.bpm) > 0 ? Number(p.bpm) : bpm;
    const finalEstimatedBpm = keepRealAudio && typeof p.estimatedBpm === 'boolean' ? p.estimatedBpm : bpmInfo.estimated;
    const energy = keepRealAudio && typeof p.energy === 'number' ? p.energy : estimateTrackEnergy(genres, finalBpm, moods);
    const valence = estimateTrackValence(genres, finalBpm, moods, p.title || song?.title || '');
    const electronicity = keepRealAudio && typeof p.electronicity === 'number' ? p.electronicity : estimateTrackElectronicity(genres, moods, p.title || song?.title || '');
    const danceability = keepRealAudio && typeof p.danceability === 'number' ? p.danceability : estimateTrackDanceability(genres, finalBpm, moods, p.title || song?.title || '');
    const acousticness = keepRealAudio && typeof p.acousticness === 'number' ? p.acousticness : estimateTrackAcousticness(genres, moods, p.title || song?.title || '');
    const primaryMacro = String(matrix.GENRE_NODES[genres[0]]?.macro || matrix.GENRE_NODES[genres[0]]?.family || 'other');
    const coords = matrix.computeTrack3DCoords(genres, { energy, tempo: finalBpm, moods });
    const nextWarnings = warnings.filter((w) => w !== 'missing_bpm');
    const vocalLanguage = knownItalianFast
      ? 'it'
      : (p.vocalLanguage || fallbackLang || (canDefaultEnglish ? 'en' : null));
    const confidence = nextWarnings.includes('artist_fallback_only') || nextWarnings.includes('generic_tags_only') || nextWarnings.includes('remaster_year_suspected')
      ? 'medium'
      : ((nextWarnings.length === 0 || (nextWarnings.length === 1 && nextWarnings[0] === 'missing_vocal_language')) && vocalLanguage ? 'high' : (p.confidence || 'medium'));
    const migrated = {
      ...p,
      id,
      artist: song?.artist || p.artist || '',
      title: song?.title || p.title || '',
      genres,
      primaryMacro,
      scene: knownItalianFast ? 'italian' : (p.scene || 'global'),
      seasonalLock: titleSeasonalFast || null,
      // (schiarita lingua: italiani sempre bloccati, global completato con en)
      coords,
      bpm: finalBpm,
      estimatedBpm: finalEstimatedBpm,
      energy,
      valence,
      danceability,
      acousticness,
      electronicity,
      vocalLanguage,
      audioVector: {
        energy,
        valence,
        danceability,
        acousticness,
        electronicity,
        bpm: finalBpm,
        bpmEstimated: finalEstimatedBpm,
      },
      metadataWarnings: nextWarnings,
      confidence,
      deepEnriched: Boolean(p.deepEnriched),
      passportVersion: targetVersion,
      catalogSchemaVersion: targetVersion,
      fastPath: 'local',
      updatedAt: new Date().toISOString(),
    };
    const out = this.applyManualOverride(migrated, id);
    this.passports.set(id, out);
    this._fastPathCount++;
    return out;
  }

  /** Local deterministic rebuild of a single passport on the active schema (no external HTTP). */
  rebuildPassportLocal(song, opts = {}) {
    if (!song || !song.id) return null;
    const id = String(song.id);
    const existing = this.passports.get(id) || null;
    const normArtist = normStr(existing?.primaryArtist || extractPrimaryArtistName(song.artist || ''));
    const country = String(this.artistMetaCache.get(normArtist)?.country || this.artistCountry.get(normArtist) || existing?.mbCountry || '').toUpperCase();
    const canonical = normalizer.buildCanonicalTrackKey(song.artist || existing?.artist || '', song.title || existing?.title || '');
    const cachedTrackKey = `${normArtist}:${normStr(cleanTrackTitleForSearch(song.title || existing?.title || '', existing?.primaryArtist || canonical.primaryArtist))}`;
    const cachedLfm = this.trackTagCache.get(cachedTrackKey) || [];
    const officialContext = existing ? {
      // Never promote a stale unverified passport language to "official" structured evidence.
      vocalLanguage: existing.italianTrackEvidence === true ? (existing.vocalLanguage || null) : null,
      contextEcosystem: existing.contextEcosystem || null,
      contextFranchise: existing.contextFranchise || null,
      seasonalLock: existing.seasonalLock || null,
      contextEvidence: Array.isArray(existing.contextEvidence) ? existing.contextEvidence : [],
    } : null;
    const p = this.synthesizePassport({
      ...song,
      genre: song.genre || '',
      duration: song.duration || existing?.duration,
    }, {
      deepEnriched: true,
      deezerBpm: existing?.bpm || song.bpm || null,
      deezerYear: existing?.year || song.year || null,
      mbCountry: country,
      lastFmTrackTags: cachedLfm,
      officialContext,
      useExistingGenresFallback: true,
      existingGenres: Array.isArray(existing?.genres) ? existing.genres : [],
    });
    if (!p) return null;
    const targetSchema = Number(opts.targetSchemaVersion) === 12 ? 12 : (Number(opts.targetSchemaVersion) === 14 ? 14 : this.getActiveSchemaVersion());
    if (existing && this._hasRealAudioData(existing)) {
      if (existing.bpm !== undefined) p.bpm = existing.bpm;
      if (existing.estimatedBpm !== undefined) p.estimatedBpm = existing.estimatedBpm;
      if (typeof existing.energy === 'number') p.energy = existing.energy;
      if (typeof existing.danceability === 'number') p.danceability = existing.danceability;
      if (typeof existing.acousticness === 'number') p.acousticness = existing.acousticness;
      if (typeof existing.electronicity === 'number') p.electronicity = existing.electronicity;
      if (existing.audioAnalysis !== undefined) p.audioAnalysis = existing.audioAnalysis;
      if (existing.audioSource !== undefined) p.audioSource = existing.audioSource;
      if (existing.audioAnalysisVersion !== undefined) p.audioAnalysisVersion = existing.audioAnalysisVersion;
      p.valence = estimateTrackValence(p.genres, p.bpm, p.moods, p.title || song.title || '');
      if (p.audioVector || Array.isArray(p.genres)) {
        p.audioVector = {
          ...(p.audioVector || {}),
          energy: p.energy,
          valence: p.valence,
          danceability: p.danceability,
          acousticness: p.acousticness,
          electronicity: p.electronicity,
          bpm: p.bpm,
          bpmEstimated: p.estimatedBpm === true,
        };
        p.coords = matrix.computeTrack3DCoords(p.genres || [], { energy: p.energy, tempo: p.bpm, moods: p.moods });
      }
    }
    p.passportVersion = targetSchema;
    p.catalogSchemaVersion = targetSchema;
    p.rebuiltOnSchema = targetSchema;
    p.updatedAt = new Date().toISOString();
    this.passports.set(id, this.applyManualOverride(p, id));
    return this.passports.get(id);
  }

  /**
   * Detect scene/language cleanly from MusicBrainz country + track/artist tags (no manual blacklist).
   */
  detectScene(song, rawTags = [], genres4 = [], mbCountry = '', artistRawTags = [], opts = {}) {
    const cc = String(mbCountry || '').toUpperCase();
    const id3GenreStr = [
      String(song.genre || ''),
      ...(Array.isArray(song.genres) ? song.genres.map((g) => g?.name || '') : []),
    ].join(' ');
    const artistAndId3 = `${artistRawTags.join(' ')} ${id3GenreStr}`;
    const joined = `${rawTags.join(' ')} ${id3GenreStr}`;
    const gSet = new Set(genres4);

    if (
      cc === 'IT' ||
      isKnownItalianTrack(song.artist || '', song.title || '') ||
      ITALIAN_MARKERS.test(artistAndId3) ||
      ITALIAN_MARKERS.test(joined) ||
      genres4.some((g) => g.startsWith('italian-') || g === 'cantautorato') ||
      this.hasItalianSignals(song, {
        tags: [artistRawTags, rawTags, id3GenreStr],
        featuredArtists: normalizer.parseArtistCredits(song.artist || '', song.title || '').featuredArtists,
        ignoreCatalogedArtists: Boolean(opts.ignoreCatalogedArtists),
      })
    ) {
      return 'italian';
    }
    // Verified Italian title/artist lexicon when country is unknown (prevents false 'global' on Italian Discovery tracks)
    if (!cc && ITALIAN_LEXICON_RE.test(`${song.title || ''} ${song.artist || ''} ${song.album || ''} ${song.filePath || song.path || ''}`)) {
      const italianLexText = `${song.title || ''} ${song.artist || ''} ${song.album || ''} ${song.filePath || song.path || ''}`;
      const itHits = [...new Set((italianLexText.match(new RegExp(ITALIAN_LEXICON_RE.source, 'gi')) || []).map((h) => h.toLowerCase()))];
      if (itHits.length >= 2 || /[àèéìòù]/.test(String(song.title || ''))) {
        return 'italian';
      }
    }
    const optVocalLangEarly = String(opts.vocalLanguage || song.vocalLanguage || '').toLowerCase().trim();
    const latinPrimaryEarly = ['reggaeton', 'latin-pop', 'latin-trap', 'salsa', 'bachata', 'salsa-bachata', 'cumbia', 'bossa-nova', 'latin-jazz', 'mpb', 'flamenco'].includes(genres4[0] || '');
    const explicitNonSpanishLangEarly = ['en', 'fr', 'de', 'ja', 'ko', 'it', 'ru', 'tr'].includes(optVocalLangEarly);
    if (typeof this.detectLegacyScene === 'function') {
      try {
        const legacy = this.detectLegacyScene(song, []);
        if (legacy === 'LANG_IT') return 'italian';
        if (legacy === 'LANG_ES' && !NON_LATIN_COUNTRIES.has(cc) && (!explicitNonSpanishLangEarly || latinPrimaryEarly)) return 'latin';
        if (legacy === 'LANG_KR') return 'kpop';
        if (legacy === 'LANG_JP') return 'jpop';
      } catch {}
    }
    const koreanLanguageEvidence = opts.vocalLanguage === 'ko'
      || /\bkorean\b/i.test(joined)
      || /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/.test(`${song.title || ''} ${song.artist || ''} ${joined}`);
    const hasKnownNonKoreanCountry = Boolean(cc) && cc !== 'KR';
    // Known non-Korean country: k-pop genre alone is not enough unless it is the primary identity
    // and the artist itself carries an explicit k-pop tag (e.g. K/DA); secondary k-pop tags are ignored.
    const kpopArtistEvidence = /\b(k-pop|kpop|korean)\b/i.test(artistRawTags.join(' '));
    const kpopPrimaryGenre = genres4[0] === 'k-pop';
    if (cc === 'KR' || koreanLanguageEvidence || (gSet.has('k-pop') && (!hasKnownNonKoreanCountry || (kpopPrimaryGenre && kpopArtistEvidence)))) return 'kpop';
    if (cc === 'JP' || JAPANESE_MARKERS.test(joined) || gSet.has('j-pop') || gSet.has('city-pop') || gSet.has('anime-ost')) return 'jpop';

    const latinCountry = ['ES', 'MX', 'CO', 'PR', 'AR', 'BR', 'CL', 'CU', 'DO', 'VE', 'PE', 'UY'].includes(cc);
    const knownNonLatinCountry = Boolean(cc) && !latinCountry;
    const explicitSpanish = opts.vocalLanguage === 'es' || song.vocalLanguage === 'es';
    const explicitNonSpanish = ['en', 'fr', 'de', 'ja', 'ko', 'it', 'ru', 'tr'].includes(String(opts.vocalLanguage || song.vocalLanguage || '').toLowerCase().trim());
    const hasLatinGenre = gSet.has('reggaeton') || gSet.has('latin-pop') || gSet.has('latin-trap') || gSet.has('salsa') || gSet.has('bachata') || gSet.has('salsa-bachata');
    const latinGenrePrimary = ['reggaeton', 'latin-pop', 'latin-trap', 'salsa', 'bachata', 'salsa-bachata', 'cumbia', 'bossa-nova', 'mpb', 'flamenco'].includes(genres4[0] || '');
    const conflictingPopGenre = genres4.slice(0, 2).some((g) => ['hyperpop', 'electropop', 'dance-pop', 'mainstream-pop', 'alt-pop', 'indie-pop', 'pop-rock', 'alt-rock'].includes(g));
    const nonLatinRockOrElectroPrimary = ['classic-rock', 'pop-rock', 'soft-rock', 'alt-rock', 'indie-rock', 'hard-rock', 'heavy-metal', 'synth-pop', 'electropop', 'indietronica', 'new-wave', 'mainstream-pop', 'dance-pop', 'alt-pop', 'indie-pop', 'folk', 'singer-songwriter', 'hip-hop-classic', 'hip-hop-modern', 'jazz-rap', 'hardcore-punk', 'classical', 'modern-classical'].includes(genres4[0] || '');
    const id3HasLatin = SPANISH_LATIN_MARKERS.test(id3GenreStr);
    const strongLatinIdentity =
      explicitSpanish ||
      (latinCountry && (!explicitNonSpanish || latinGenrePrimary || id3HasLatin)) ||
      (!knownNonLatinCountry && id3HasLatin && !nonLatinRockOrElectroPrimary) ||
      (!knownNonLatinCountry && !explicitNonSpanish && !nonLatinRockOrElectroPrimary && SPANISH_LATIN_MARKERS.test(artistAndId3));
    // Guard: do not flip EN/FR or classic-rock/synth-pop/mainstream-pop tracks (Toto, P!nk, Tove Lo, HUGEL, Manuel) to 'latin' from noisy tags.
    if (
      strongLatinIdentity ||
      (latinGenrePrimary && (!knownNonLatinCountry || !conflictingPopGenre)) ||
      (!knownNonLatinCountry && !explicitNonSpanish && !nonLatinRockOrElectroPrimary && (SPANISH_LATIN_MARKERS.test(joined) || (hasLatinGenre && latinGenrePrimary && !/\b(pop|r&b|rnb|electro|electronica|indietronica|hip hop|rap|rock)\b/i.test(artistAndId3))))
    ) {
      return 'latin';
    }
    if ((cc === 'FR' || FRENCH_MARKERS.test(artistAndId3)) && !gSet.has('french-house')) return 'french';
    const titleAndArtist = `${song.artist || ''} ${song.title || ''}`;
    if (SLAVIC_SCRIPT_RE.test(titleAndArtist)) return 'slavic';
    if (cc === 'TR' || TURKISH_LANG_RE.test(titleAndArtist) || TURKISH_LANG_RE.test(artistAndId3)) return 'turkish';
    if (['FI', 'SE', 'NO', 'DK', 'IS'].includes(cc) && (NORDIC_LANG_RE.test(titleAndArtist) || NORDIC_LANG_RE.test(artistAndId3))) return 'nordic';
    if (['DE', 'AT', 'CH'].includes(cc) && GERMAN_LANG_RE.test(artistAndId3)) return 'german';
    if (GERMAN_LANG_RE.test(artistAndId3) && !/\b(english|american|british)\b/i.test(artistAndId3)) return 'german';
    return 'global';
  }

  /**
   * Core Track-First 4-Genre Scoring Engine.
   * Strict Cascade: Track (Last.fm track, MB recording, ID3) -> Album (Deezer album) -> Artist (last fallback, reduced weight).
   */
  synthesizePassport(song, externalSignals = {}) {
    const id = String(song.id || '');
    const canonicalMeta = normalizer.buildCanonicalTrackKey(song.artist || '', song.title || '');
    const rawPrimary = canonicalMeta.primaryArtist || extractPrimaryArtistName(song.artist || '');
    const normPrimary = canonicalMeta.primaryArtistNormalized || normStr(rawPrimary);
    const normMeta = artistMetadataKey(rawPrimary);
    const amMoodList = Array.isArray(externalSignals.moods) ? externalSignals.moods : [];
    const acousticBrainz = externalSignals.acousticBrainz && typeof externalSignals.acousticBrainz === 'object'
      ? externalSignals.acousticBrainz
      : null;
    const realEnergyRaw = typeof externalSignals.energy === 'number' && Number.isFinite(externalSignals.energy)
      ? externalSignals.energy
      : (acousticBrainz && typeof acousticBrainz.energy === 'number' ? acousticBrainz.energy : null);
    const realEnergy = typeof realEnergyRaw === 'number' && Number.isFinite(realEnergyRaw)
      ? Math.max(0.05, Math.min(0.98, realEnergyRaw))
      : null;
    const abBpm = acousticBrainz && Number(acousticBrainz.bpm) > 40 ? Math.round(Number(acousticBrainz.bpm)) : null;
    const titleBpm = parseTitleBpm(song.title || '');
    const rawRealTempo = abBpm !== null
      ? abBpm
      : (typeof externalSignals.deezerBpm === 'number' && externalSignals.deezerBpm > 40
        ? Math.round(externalSignals.deezerBpm)
        : (typeof song.bpm === 'number' && song.bpm > 40
          ? Math.round(song.bpm)
          : (typeof externalSignals.titleBpm === 'number' && externalSignals.titleBpm > 40
            ? Math.round(externalSignals.titleBpm)
            : titleBpm)));
    const artistRawTags = this.artistTagCache.get(normMeta) || externalSignals.artistTags || [];
    const artistMetaCached = this.artistMetaCache.get(normMeta) || null;
    const wikidataTags = Array.isArray(externalSignals.wikidataGenres) && externalSignals.wikidataGenres.length > 0
      ? externalSignals.wikidataGenres
      : (Array.isArray(artistMetaCached?.genres) ? artistMetaCached.genres : []);
    const discogsStyles = Array.isArray(externalSignals.discogsStyles) ? externalSignals.discogsStyles : [];
    const discogsGenres = Array.isArray(externalSignals.discogsGenres) ? externalSignals.discogsGenres : [];
    const discogsTags = [...discogsStyles, ...discogsGenres];
    const isAcousticOutlier = false;

    // Anti-Remaster Original Year Resolution
    const titleAlbumStr = `${song.title || ''} ${song.album || ''}`;
    const isRemasterSuspected = REMASTER_EDITION_RE.test(titleAlbumStr);
    const mbOrigYear = Number(externalSignals.mbOriginalYear || 0);
    const discogsOrigYear = Number(externalSignals.discogsOriginalYear || 0);
    const dzYear = Number(externalSignals.deezerYear || 0);
    const id3Year = Number(song.year || 0);
    const currentYear = new Date().getFullYear() + 1;
    const validY = (y) => Number.isFinite(y) && y >= 1920 && y <= currentYear;
    let resolvedYear = null;
    if (validY(mbOrigYear)) {
      resolvedYear = mbOrigYear;
    } else if (validY(discogsOrigYear)) {
      resolvedYear = discogsOrigYear;
    } else if (isRemasterSuspected) {
      const candidatesY = [id3Year, dzYear].filter(validY);
      resolvedYear = candidatesY.length > 0 ? Math.min(...candidatesY) : null;
    } else {
      resolvedYear = validY(dzYear) ? dzYear : (validY(id3Year) ? id3Year : null);
    }
    const trackYear = resolvedYear || 0;

    // Helper: validate & vote raw tags against genre_atlas.json (filtering junk tags)
    const votes = new Map();
    const specificTagsSeen = new Set();
    const validRawTagsSeen = [];
    const addVote = (rawTag, weight, isBroadSource = false) => {
      const cleanedRaw = String(rawTag || '').toLowerCase().trim();
      if (!cleanedRaw || isJunkRawTag(cleanedRaw)) return false;
      // Context tags (eurovision/sanremo/christmas) are NEVER genre identities.
      if (/^(eurovision|sanremo|christmas|xmas|festival di sanremo|eurovision song contest)$/i.test(cleanedRaw)) return false;
      let g = matrix.normalizeRawTagToGenre(cleanedRaw);
      if (!g || !matrix.GENRE_NODES[g]) return false;
      if (g === 'hip-hop-classic' && trackYear >= 2014 && /^(hip[\s-]*hop|rap)$/i.test(cleanedRaw)) {
        g = 'hip-hop-modern';
      } else if (g === 'alt-rock' && trackYear > 1940 && trackYear < 1990 && cleanedRaw === 'rock') {
        g = 'classic-rock';
      }
      let adjW = weight;
      const isGeneric = GENERIC_BROAD_TAGS.has(cleanedRaw);
      if (isGeneric) {
        adjW *= isBroadSource ? 0.22 : 0.38;
      } else if (cleanedRaw === 'soundtrack' || cleanedRaw === 'ost') {
        adjW *= 0.35;
      } else {
        specificTagsSeen.add(g);
      }
      validRawTagsSeen.push(cleanedRaw);
      votes.set(g, (votes.get(g) || 0) + adjW);
      return true;
    };

    // === STAGE 1: TRACK-LEVEL SIGNALS (Highest Authority) ===
    const cachedTrackKey = `${normMeta}:${normStr(cleanTrackTitleForSearch(song.title || '', rawPrimary))}`;
    const cachedLfmTrackTags = this.trackTagCache.get(cachedTrackKey) || [];
    const lfmTrackTags = (Array.isArray(externalSignals.lastFmTrackTags) && externalSignals.lastFmTrackTags.length > 0)
      ? externalSignals.lastFmTrackTags
      : (Array.isArray(cachedLfmTrackTags) ? cachedLfmTrackTags : []);
    let trackValidHits = 0;
    lfmTrackTags.forEach((tag, idx) => {
      const rankDecay = Math.max(0.45, 1.0 - idx * 0.08);
      if (addVote(tag, 3.2 * rankDecay)) trackValidHits++;
    });

    const mbTrackTags = Array.isArray(externalSignals.mbTrackTags) ? externalSignals.mbTrackTags : [];
    mbTrackTags.forEach((tag, idx) => {
      if (addVote(tag, 3.0 * Math.max(0.5, 1.0 - idx * 0.1))) trackValidHits++;
    });
    const listenBrainzTags = Array.isArray(externalSignals.listenBrainzTags) ? externalSignals.listenBrainzTags : [];
    listenBrainzTags.forEach((tag, idx) => {
      if (addVote(tag, 3.1 * Math.max(0.5, 1.0 - idx * 0.1))) trackValidHits++;
    });

    // Wikidata REST pre-pass genres/styles (mapped on matrix nodes)
    let wikidataUsed = 0;
    wikidataTags.forEach((tag, idx) => {
      if (addVote(tag, 2.5 * Math.max(0.55, 1.0 - idx * 0.1))) {
        trackValidHits++;
        wikidataUsed++;
      }
    });
    // Discogs Search fallback (styles specific, genres broad) — used only for incomplete tracks
    let discogsValidHits = 0;
    discogsTags.forEach((tag, idx) => {
      const isStyle = idx < discogsStyles.length;
      const w = isStyle ? 2.35 : 1.35;
      if (addVote(tag, w * Math.max(0.55, 1.0 - idx * 0.08), !isStyle)) {
        trackValidHits++;
        discogsValidHits++;
      }
    });

    // Structured official context (MusicBrainz work/series/event relations + Last.fm top tags, never title heuristics)
    const officialContext = externalSignals.officialContext && typeof externalSignals.officialContext === 'object'
      ? externalSignals.officialContext
      : extractOfficialContext(externalSignals.mbRecording || null, [...lfmTrackTags, ...mbTrackTags]);
    const countryLangFallback = countryToVocalLanguage(externalSignals.mbCountry || this.artistMetaCache.get(normMeta)?.country || this.artistCountry.get(normMeta) || '');
    const offlineTitleLang = detectVocalLanguageOffline(`${song.title || ''} ${rawPrimary} ${song.album || ''} ${song.filePath || song.path || ''}`);
    const knownItalianTrack = isKnownItalianTrack(song.artist || '', song.title || '');
    const italianSurface = this.hasItalianSignals(song, {
      primaryArtist: rawPrimary,
      featuredArtists: canonicalMeta.featuredArtists,
      // Track-level structured lyrics/work language outranks artist-level IT inheritance.
      ignoreCatalogedArtists: Boolean(externalSignals.vocalLanguage || officialContext.vocalLanguage),
      tags: [
        ...lfmTrackTags, ...mbTrackTags, ...wikidataTags, ...discogsTags,
        ...artistRawTags, ...amMoodList,
        song.genre || '',
        ...(Array.isArray(song.genres) ? song.genres.map((g) => (typeof g === 'string' ? g : g?.name || '')) : []),
      ],
    });
    const artistKnownNonItalian = this.isArtistKnownNonItalian(normMeta);
    const ownItalianTrackSurface = !artistKnownNonItalian && this.hasItalianSignals(song, {
      primaryArtist: rawPrimary,
      featuredArtists: canonicalMeta.featuredArtists,
      ignoreCatalogedArtists: true,
      tags: [
        ...lfmTrackTags, ...mbTrackTags, ...wikidataTags, ...discogsTags,
        ...artistRawTags, ...amMoodList,
        song.genre || '',
        ...(Array.isArray(song.genres) ? song.genres.map((g) => (typeof g === 'string' ? g : g?.name || '')) : []),
      ],
    });
    const italianLock = knownItalianTrack || italianSurface || (!artistKnownNonItalian && offlineTitleLang === 'it');
    const italianTrackEvidence = !artistKnownNonItalian && (
      ownItalianTrackSurface
      || externalSignals.vocalLanguage === 'it'
      || officialContext.vocalLanguage === 'it'
      || song.vocalLanguage === 'it'
    );
    const isInstrumental = externalSignals.isInstrumental === true || externalSignals.lrclib?.isInstrumental === true;
    let vocalLanguage = isInstrumental
      ? 'instrumental'
      : (italianLock
        ? 'it'
        : (externalSignals.vocalLanguage ?? officialContext.vocalLanguage ?? countryLangFallback ?? offlineTitleLang ?? null));
    // Unverified Italian language (stale cache/country/offline guess) must not force scene=italian.
    if (vocalLanguage === 'it' && !italianLock && !italianTrackEvidence) {
      const safeFallback = countryLangFallback && countryLangFallback !== 'it'
        ? countryLangFallback
        : (offlineTitleLang && offlineTitleLang !== 'it' ? offlineTitleLang : null);
      vocalLanguage = safeFallback;
    }
    const cachedContexts = Array.isArray(artistMetaCached?.contexts) ? artistMetaCached.contexts : [];
    const cachedEcosystem = cachedContexts.includes('eurovision')
      ? 'eurovision'
      : (cachedContexts.includes('sanremo') ? 'sanremo' : (cachedContexts.find((c) => ['soundtrack', 'anime-ost', 'videogame-ost'].includes(c)) || null));
    let contextEcosystem = externalSignals.contextEcosystem ?? officialContext.contextEcosystem ?? cachedEcosystem ?? null;
    const contextFranchise = externalSignals.contextFranchise ?? officialContext.contextFranchise ?? (Array.isArray(artistMetaCached?.franchises) ? artistMetaCached.franchises[0] : null) ?? null;
    const titleSeasonal = detectSeasonalFromTitle(song.title || '');
    const seasonalLock = externalSignals.seasonalLock ?? officialContext.seasonalLock ?? titleSeasonal ?? null;
    const soundtrackPattern = detectSoundtrackPattern(song.artist || '', song.title || '', song.album || '', song.filePath || song.path || song.file || song.filename || '');
    if (!contextEcosystem && soundtrackPattern) contextEcosystem = soundtrackPattern;
    const baseContextEvidence = Array.isArray(externalSignals.contextEvidence)
      ? externalSignals.contextEvidence
      : (Array.isArray(officialContext.contextEvidence) ? officialContext.contextEvidence : []);
    let contextEvidence = [...new Set([
      ...(Array.isArray(baseContextEvidence) ? baseContextEvidence : []),
      ...(!externalSignals.seasonalLock && !officialContext.seasonalLock && titleSeasonal ? [`title:${titleSeasonal}`] : []),
      ...(soundtrackPattern ? [`title:${soundtrackPattern}`] : []),
    ])];

    const id3Raw = [];
    if (song.genre) id3Raw.push(...String(song.genre).split(/[,;\/|]+/));
    if (Array.isArray(song.genres)) {
      for (const gObj of song.genres) {
        if (gObj?.name) id3Raw.push(String(gObj.name));
      }
    }
    const id3Uniq = [...new Set(id3Raw.map((s) => s.trim()).filter((s) => s && !isJunkRawTag(s)))];
    id3Uniq.forEach((p) => {
      const low = String(p || '').toLowerCase().trim();
      const isUmbrella = ID3_UMBRELLA_TAGS.has(low) || GENERIC_BROAD_TAGS.has(low);
      if (addVote(p, 1.8) && !isUmbrella) trackValidHits++;
    });

    // === STAGE 2: ALBUM-LEVEL SIGNALS (Only if track has NO valid genre or only generic tags) ===
    const dzGenres = Array.isArray(externalSignals.deezerGenres) ? externalSignals.deezerGenres : [];
    const itunesGenres = Array.isArray(externalSignals.itunesGenres) ? externalSignals.itunesGenres : [];
    const artistTopGenres = Array.isArray(externalSignals.artistTopGenres) ? externalSignals.artistTopGenres : [];
    let albumValidHits = 0;
    const trackHasSpecificGenre = trackValidHits > 0 && specificTagsSeen.size > 0;
    if (!trackHasSpecificGenre) {
      const albumWeight = trackValidHits === 0 ? 1.8 : 0.9;
      dzGenres.forEach((g) => {
        if (addVote(g, albumWeight, true)) albumValidHits++;
      });
      // 3rd-level fallback: iTunes Search API genre (only when still no valid genre)
      if (albumValidHits === 0 && itunesGenres.length > 0) {
        itunesGenres.forEach((g) => {
          if (addVote(g, 1.35, true)) albumValidHits++;
        });
      }
      // 4th-level fallback: artist top tracks genre (Deezer / iTunes)
      if (albumValidHits === 0 && trackValidHits === 0 && artistTopGenres.length > 0) {
        artistTopGenres.forEach((g) => {
          if (addVote(g, 1.25, true)) albumValidHits++;
        });
      }
    }

    // === STAGE 2b: validated artist inheritance (recent releases / B-sides without track tags) ===
    let usedArtistFallbackOnly = false;
    let usedValidatedArtistInheritance = false;
    let artistValidHits = 0;
    if (trackValidHits === 0 && specificTagsSeen.size === 0) {
      const inheritedArtistGenres = [];
      for (const g of Array.isArray(artistMetaCached?.genres) ? artistMetaCached.genres : []) {
        if (matrix.GENRE_NODES[g] && !GENERIC_NUANCE_SUPPRESS.has(g) && !inheritedArtistGenres.includes(g)) inheritedArtistGenres.push(g);
      }
      for (const tag of artistRawTags) {
        const raw = String(tag || '').toLowerCase().trim();
        if (!raw || isJunkRawTag(raw)) continue;
        const slug = matrix.normalizeRawTagToGenre(raw);
        if (slug && matrix.GENRE_NODES[slug] && !GENERIC_NUANCE_SUPPRESS.has(slug) && !GENERIC_BROAD_TAGS.has(raw) && !inheritedArtistGenres.includes(slug)) {
          inheritedArtistGenres.push(slug);
        }
      }
      if (inheritedArtistGenres.length > 0 && vocalLanguage) {
        inheritedArtistGenres.slice(0, 4).forEach((g, idx) => {
          if (addVote(g, 2.2 * Math.max(0.5, 1.0 - idx * 0.1))) artistValidHits++;
        });
        if (artistValidHits > 0) usedValidatedArtistInheritance = true;
      }
    }

    // === STAGE 3: ARTIST-LEVEL FALLBACK / GENERIC-ALBUM REFINEMENT ===
    // If Track + Album produced zero valid genres, use full artist fallback.
    // If Album produced only generic macro tags (specificTagsSeen.size === 0), let specific artist micro-genres refine G1.
    if (!usedValidatedArtistInheritance && trackValidHits === 0 && albumValidHits === 0) {
      artistRawTags.slice(0, 10).forEach((tag, idx) => {
        const rankDecay = Math.max(0.35, 1.0 - idx * 0.09);
        if (addVote(tag, 1.15 * rankDecay, true)) artistValidHits++;
      });
      if (artistValidHits > 0) usedArtistFallbackOnly = true;
    } else if (!usedValidatedArtistInheritance && trackValidHits === 0 && specificTagsSeen.size === 0 && artistRawTags.length > 0) {
      artistRawTags.slice(0, 10).forEach((tag, idx) => {
        const low = String(tag || '').toLowerCase().trim();
        if (!low || isJunkRawTag(low) || GENERIC_BROAD_TAGS.has(low)) return;
        const rankDecay = Math.max(0.45, 1.0 - idx * 0.09);
        if (addVote(tag, 1.45 * rankDecay, false)) artistValidHits++;
      });
    }

    // Featured artists: subtle nuance only if track has no specific genre yet
    if (trackValidHits === 0) {
      const featArtists = this.extractFeaturedArtists(song.artist || '', song.title || '');
      for (const fArt of featArtists) {
        const fTags = this.artistTagCache.get(normStr(fArt)) || [];
        fTags.slice(0, 4).forEach((tag, idx) => {
          addVote(tag, 0.75 * Math.max(0.45, 1.0 - idx * 0.12), true);
        });
      }
    }

    const activeSignalTags = usedArtistFallbackOnly
      ? [...artistRawTags]
      : [...lfmTrackTags, ...mbTrackTags, ...listenBrainzTags, ...wikidataTags, ...discogsTags, ...id3Uniq, ...(!trackHasSpecificGenre ? dzGenres : [])];
    const allTagText = [...activeSignalTags, ...amMoodList].join(' ').toLowerCase();

    // 8. Disambiguate broad "Alternative" catch-all (prevents indie/alt-pop tracks from flooding alt-rock!)
    const hasExplicitRockOrMetal = EXPLICIT_ROCK_METAL_RE.test(allTagText);
    const hasPopOrIndieSignals =
      votes.has('mainstream-pop') ||
      votes.has('indie-pop') ||
      votes.has('alt-pop') ||
      votes.has('dance-pop') ||
      votes.has('electropop') ||
      votes.has('synth-pop') ||
      votes.has('bedroom-pop') ||
      votes.has('rnb-modern') ||
      /\b(pop|indie|synth|electro|bedroom|r&b)\b/.test(allTagText);
    if (!hasExplicitRockOrMetal && hasPopOrIndieSignals && votes.has('alt-rock')) {
      const altRockVote = votes.get('alt-rock') || 0;
      votes.set('alt-pop', (votes.get('alt-pop') || 0) + altRockVote * 0.78);
      votes.set('indie-pop', (votes.get('indie-pop') || 0) + altRockVote * 0.42);
      votes.set('alt-rock', altRockVote * 0.20);
    }

    // 8b. Italian classic singer-songwriter / blues / folk disambiguation
    const preCheckCountry = String(externalSignals.mbCountry || this.artistCountry.get(normMeta) || '').toUpperCase();
    const isItalianHeritageArtist =
      preCheckCountry === 'IT' ||
      ITALIAN_MARKERS.test(allTagText) ||
      this.detectScene(song, allTagText ? [allTagText] : [], [], preCheckCountry, artistRawTags) === 'italian';
    if (
      isItalianHeritageArtist &&
      votes.has('alt-rock') &&
      (votes.has('folk') || votes.has('singer-songwriter') || votes.has('blues') || votes.has('cantautorato')) &&
      !/\b(grunge|punk|metal|indie rock|hard rock|stoner|post-punk|shoegaze)\b/.test(allTagText)
    ) {
      const arVote = votes.get('alt-rock') || 0;
      votes.set('cantautorato', (votes.get('cantautorato') || 0) + arVote * 0.85);
      votes.set('italian-pop', (votes.get('italian-pop') || 0) + arVote * 0.45);
      votes.set('alt-rock', arVote * 0.25);
    }

    // 9. Era & BPM Physics Sanity Adjustment
    if (trackYear > 1940 && trackYear < 1998) {
      for (const modG of POST_1998_GENRES) {
        if (votes.has(modG)) votes.set(modG, votes.get(modG) * 0.05);
      }
    }
    if (typeof rawRealTempo === 'number' && rawRealTempo > 40) {
      if (rawRealTempo >= 135) {
        for (const calmG of CALM_BALLAD_GENRES) {
          if (votes.has(calmG)) votes.set(calmG, votes.get(calmG) * 0.15);
        }
      } else if (rawRealTempo >= 52 && rawRealTempo <= 84) {
        for (const fastG of FAST_CLUB_GENRES) {
          if (votes.has(fastG)) votes.set(fastG, votes.get(fastG) * 0.35);
        }
      }
    }
    if (realEnergy !== null) {
      for (const [gId, sc] of [...votes.entries()]) {
        const node = matrix.GENRE_NODES[gId];
        if (!node) continue;
        const trackY = Math.max(0, Math.min(1, realEnergy));
        const yDiff = Math.abs(node.coords[1] - trackY);
        if (yDiff > 0.36) votes.set(gId, sc * 0.25);
        else if (yDiff < 0.16) votes.set(gId, sc * 1.25);
      }
    }

    // Explicit community/curated club identities are authoritative G1 signals.
    // Never let broad alt-pop/indietronica votes bury hyperpop and its close nodes.
    const prioritySourceGenres = new Set(
      [...mbTrackTags, ...wikidataTags, ...listenBrainzTags]
        .map((tag) => matrix.normalizeRawTagToGenre(String(tag || '').toLowerCase().trim()))
        .filter((g) => PRIORITY_G1_ORDER.includes(g))
    );
    const priorityG1 = PRIORITY_G1_ORDER.find((g) => prioritySourceGenres.has(g) && votes.has(g)) || null;

    // Sort candidate micro-genres by score
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    if (priorityG1) {
      const priorityIndex = ranked.findIndex(([g]) => g === priorityG1);
      if (priorityIndex > 0) ranked.unshift(...ranked.splice(priorityIndex, 1));
    }

    // High-identity genre priority over umbrella tags (e.g. hip-hop/rap/metal/techno/jazz/classical beat cantautorato/pop/rock/indie)
    if (ranked.length > 1 && UMBRELLA_G1_GENRES.has(ranked[0][0])) {
      const topScore = ranked[0][1] || 0;
      const hiIdx = ranked.findIndex(
        ([gId, sc], idx) => idx > 0 && HIGH_IDENTITY_GENRES.has(gId) && sc >= Math.max(0.75, topScore * 0.28)
      );
      if (hiIdx > 0) {
        const [promoted] = ranked.splice(hiIdx, 1);
        ranked.unshift(promoted);
      }
    }

    // Select Primary Identity (G1) + Nuances (G2-G4), suppressing generic tags in G2-G4 when G1 is specific
    let genres4 = [];
    for (const [gId] of ranked) {
      if (genres4.length >= 4) break;
      if (genres4.length >= 1) {
        if (CLUB_POP_PAD_GENRES.has(gId) && !CLUB_DANCE_FAMILY.has(genres4[0]) && !specificTagsSeen.has(gId)) continue;
        if (!GENERIC_NUANCE_SUPPRESS.has(genres4[0]) && GENERIC_NUANCE_SUPPRESS.has(gId)) {
          // Suppress generic pop/rock/indie-pop in G2-G4 when the track already has a specific primary identity
          continue;
        }
      }
      if (!genres4.includes(gId)) genres4.push(gId);
    }
    if (priorityG1 && genres4[0] === priorityG1) {
      genres4 = genres4.filter((g, idx) => idx === 0 || (g !== 'alt-pop' && g !== 'indietronica'));
    }
    if (genres4.length > 1 && HEAVY_ROCK_METAL_G1.has(genres4[0])) {
      genres4 = genres4.filter((g, idx) => idx === 0 || !POP_PAD_BLACKLIST.has(g) || (votes.get(g) || 0) >= 2.0);
    }
    if (genres4.length > 1 && !SOUNDTRACK_THEME_GENRES.has(genres4[0])) {
      genres4 = genres4.filter((g, idx) => idx === 0 || !SOUNDTRACK_THEME_GENRES.has(g) || (votes.get(g) || 0) >= 2.5);
    }

    let missingGenreFallback = false;
    if (genres4.length === 0) {
      const fallbackPool = Array.isArray(externalSignals.fallbackGenres) && externalSignals.fallbackGenres.length > 0
        ? externalSignals.fallbackGenres
        : (externalSignals.useExistingGenresFallback && Array.isArray(externalSignals.existingGenres) ? externalSignals.existingGenres : []);
      if (fallbackPool.length > 0) {
        for (const fg of fallbackPool) {
          if (fg && matrix.GENRE_NODES[fg] && !genres4.includes(fg)) {
            genres4.push(fg);
            if (genres4.length >= 4) break;
          }
        }
      }
    }
    const mbCountry = externalSignals.mbCountry || this.artistCountry.get(normMeta) || '';
    if (genres4.length === 0 && soundtrackPattern) {
      const ostPool = ['cinematic-score', 'modern-classical', 'classical', 'ambient'].filter((g) => matrix.GENRE_NODES[g]);
      genres4.push(...ostPool.slice(0, 4));
      contextEcosystem = contextEcosystem || soundtrackPattern;
      if (!contextEvidence.includes(`title:${soundtrackPattern}`)) contextEvidence = [...contextEvidence, `title:${soundtrackPattern}`];
    }
    if (genres4.length === 0) {
      missingGenreFallback = true;
      const earlyScene = this.detectScene(song, [], [], mbCountry, artistRawTags);
      if (earlyScene === 'italian') {
        if (trackYear > 1940 && trackYear < 1995) {
          genres4.push('cantautorato', 'italian-pop', 'singer-songwriter');
        } else {
          genres4.push('italian-pop', 'italian-indie', 'cantautorato');
        }
      } else if (trackYear > 1940 && trackYear < 1988) {
        genres4.push('classic-rock', 'pop-rock', 'soft-rock');
      } else if (realEnergy !== null && realEnergy < 0.35) {
        genres4.push('acoustic-ballad');
      } else if (realEnergy !== null && realEnergy > 0.75) {
        genres4.push('alt-rock');
      } else {
        genres4.push('indie-pop');
      }
    }

    // Complete up to 4 slots via closest 3D Matrix neighbors (suppressing generic pop/rock padding when G1 is specific)
    const prePadJoined = `${artistRawTags.join(' ')} ${id3Uniq.join(' ')} ${lfmTrackTags.join(' ')} ${mbTrackTags.join(' ')}`;
    const prePadCountry = String(mbCountry).toUpperCase();
    const allowItalianPad = prePadCountry === 'IT' || ITALIAN_MARKERS.test(prePadJoined) || genres4.some((g) => g.startsWith('italian-') || g === 'cantautorato');
    const isProtectedThemePrimary = PROTECTED_THEME_GENRES.has(genres4[0]);
    const blockPopPad = HEAVY_ROCK_METAL_G1.has(genres4[0]);
    const blockSoundtrackPad = !SOUNDTRACK_THEME_GENRES.has(genres4[0]);
    const g1IsSpecific = !GENERIC_NUANCE_SUPPRESS.has(genres4[0]);
    while (genres4.length < 4 && !isProtectedThemePrimary) {
      const anchor = genres4[genres4.length === 1 ? 0 : Math.min(genres4.length - 1, 1)];
      const nbrs = matrix.getDirectNeighbors(anchor, 12).filter((n) => {
        if (genres4.includes(n.id)) return false;
        if (priorityG1 && (n.id === 'alt-pop' || n.id === 'indietronica')) return false;
        if (!CLUB_DANCE_FAMILY.has(genres4[0]) && CLUB_POP_PAD_GENRES.has(n.id)) return false;
        if (g1IsSpecific && GENERIC_NUANCE_SUPPRESS.has(n.id)) return false;
        if (!allowItalianPad && (n.id.startsWith('italian-') || n.id === 'cantautorato')) return false;
        if (blockPopPad && POP_PAD_BLACKLIST.has(n.id)) return false;
        if (blockSoundtrackPad && SOUNDTRACK_THEME_GENRES.has(n.id)) return false;
        if (typeof rawRealTempo === 'number' && rawRealTempo >= 135 && CALM_BALLAD_GENRES.has(n.id)) return false;
        return true;
      });
      if (nbrs.length === 0) break;
      if (realEnergy !== null) {
        const trackY = Math.max(0, Math.min(1, realEnergy));
        nbrs.sort((a, b) => {
          const nA = matrix.GENRE_NODES[a.id];
          const nB = matrix.GENRE_NODES[b.id];
          const scoreA = a.weight - Math.abs(nA.coords[1] - trackY) * 0.65;
          const scoreB = b.weight - Math.abs(nB.coords[1] - trackY) * 0.65;
          return scoreB - scoreA;
        });
      }
      const g1MacroPad = String(matrix.GENRE_NODES[genres4[0]]?.macro || matrix.GENRE_NODES[genres4[0]]?.family || '').toLowerCase();
      if (!CLUB_DANCE_FAMILY.has(genres4[0]) && ['pop', 'indie', 'italian'].includes(g1MacroPad)) {
        const neutralPick = NEUTRAL_POP_PAD_GENRES.find((g) => !genres4.includes(g) && nbrs.some((n) => n.id === g) && ((g === 'italian-indie' || g === 'cantautorato') ? allowItalianPad : true));
        if (neutralPick) { genres4.push(neutralPick); continue; }
      }
      genres4.push(nbrs[0].id);
    }

    // Workout / Fitness collections: map onto dance-pop / EDM workout genres instead of Needs Improvement.
    if (isWorkoutContext(song.artist || '', song.album || '', song.title || '')
      && (missingGenreFallback || genres4.length === 0 || !genres4.some((g) => !GENERIC_NUANCE_SUPPRESS.has(g)))) {
      const workoutPool = WORKOUT_GENRES.filter((g) => matrix.GENRE_NODES[g]);
      if (workoutPool.length > 0) {
        genres4 = [...new Set([...workoutPool, ...genres4.filter((g) => matrix.GENRE_NODES[g])])].slice(0, 4);
        missingGenreFallback = false;
      }
    }

    const allRawTags = [...lfmTrackTags, ...mbTrackTags, ...listenBrainzTags, ...wikidataTags, ...discogsTags, ...dzGenres, ...artistTopGenres, ...artistRawTags, ...amMoodList];
    let scene = this.detectScene(song, allRawTags, genres4, mbCountry, artistRawTags, {
      ignoreCatalogedArtists: Boolean(externalSignals.vocalLanguage || officialContext.vocalLanguage),
      vocalLanguage,
    });
    if ((italianLock || italianTrackEvidence) && !isInstrumental) scene = 'italian';
    if (scene === 'global' && externalSignals.fallbackScene && votes.size === 0) {
      scene = externalSignals.fallbackScene;
    }
    // Complete language only after Italian/Spanish/French/German/Japanese/Korean checks: global + empty -> en.
    if (!vocalLanguage && isInstrumental) vocalLanguage = 'instrumental';
    if (!vocalLanguage && scene === 'global') vocalLanguage = 'en';
    if (scene === 'italian' && !vocalLanguage) vocalLanguage = 'it';
    this.recordArtistLanguageEvidence(normMeta, vocalLanguage);

    // Continuous Audio/Mood Vector (NEVER null!)
    const bpmInfo = estimateTrackBpm(genres4, rawRealTempo);
    const numSignal = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null);
    const effectiveEnergy = realEnergy !== null
      ? Math.round(realEnergy * 1000) / 1000
      : estimateTrackEnergy(genres4, bpmInfo.bpm, amMoodList);
    const effectiveValence = numSignal(externalSignals.valence)
      ?? (acousticBrainz ? numSignal(acousticBrainz.valence) : null)
      ?? estimateTrackValence(genres4, bpmInfo.bpm, amMoodList, song.title || '');
    const effectiveElectronicity = estimateTrackElectronicity(genres4, amMoodList, song.title || '');
    const effectiveDanceability = numSignal(externalSignals.danceability)
      ?? (acousticBrainz ? numSignal(acousticBrainz.danceability) : null)
      ?? estimateTrackDanceability(genres4, bpmInfo.bpm, amMoodList, song.title || '');
    const effectiveAcousticness = numSignal(externalSignals.acousticness)
      ?? (acousticBrainz ? numSignal(acousticBrainz.acousticness) : null)
      ?? estimateTrackAcousticness(genres4, amMoodList, song.title || '');
    const primaryMacro = String(matrix.GENRE_NODES[genres4[0]]?.macro || matrix.GENRE_NODES[genres4[0]]?.family || 'other');

    const acoustics = {
      energy: effectiveEnergy,
      tempo: bpmInfo.bpm,
      moods: amMoodList,
    };
    const coords = matrix.computeTrack3DCoords(genres4, acoustics);

    const hasSpecificExternalGenre = [...lfmTrackTags, ...mbTrackTags, ...listenBrainzTags, ...wikidataTags, ...discogsTags].some((tag) => {
      const low = String(tag || '').toLowerCase().trim();
      if (!low || isJunkRawTag(low) || GENERIC_BROAD_TAGS.has(low)) return false;
      const slug = matrix.normalizeRawTagToGenre(low);
      return Boolean(slug && matrix.GENRE_NODES[slug] && !GENERIC_NUANCE_SUPPRESS.has(slug));
    }) || usedValidatedArtistInheritance;
    const id3HasSpecific = id3Uniq.some((tag) => {
      const low = String(tag || '').toLowerCase().trim();
      if (!low || ID3_UMBRELLA_TAGS.has(low) || GENERIC_BROAD_TAGS.has(low)) return false;
      const slug = matrix.normalizeRawTagToGenre(low);
      return Boolean(slug && matrix.GENRE_NODES[slug] && !GENERIC_NUANCE_SUPPRESS.has(slug));
    });
    const sources = [];
    if (lfmTrackTags.length > 0) sources.push('lastfm_track');
    if (mbTrackTags.length > 0 || mbCountry || validY(mbOrigYear)) sources.push('musicbrainz');
    if (listenBrainzTags.length > 0) sources.push('listenbrainz');
    if (externalSignals.lrclib) sources.push('lrclib');
    if (dzGenres.length > 0 || externalSignals.deezerBpm) sources.push('deezer');
    if (itunesGenres.length > 0 || externalSignals.itunesDuration) sources.push('itunes');
    if (wikidataUsed > 0 || wikidataTags.length > 0) sources.push('wikidata');
    if (acousticBrainz) sources.push('acousticbrainz');
    if (discogsValidHits > 0 || validY(discogsOrigYear)) sources.push('discogs');
    if (id3HasSpecific && !hasSpecificExternalGenre) sources.push('id3_track');
    if (usedArtistFallbackOnly) sources.push('artist_fallback');
    if (usedValidatedArtistInheritance) sources.push('artist_inherited');
    if (artistTopGenres.length > 0) sources.push('artist_top_tracks');

    // Confidence & Anomaly Flags
    const metadataWarnings = [];
    if (missingGenreFallback) metadataWarnings.push('missing_genre');
    if (usedArtistFallbackOnly) metadataWarnings.push('artist_fallback_only');
    if (isRemasterSuspected && !validY(mbOrigYear) && !validY(discogsOrigYear) && (!resolvedYear || resolvedYear >= 1998)) {
      metadataWarnings.push('remaster_year_suspected');
    }
    if (!(Number(bpmInfo.bpm) > 0)) metadataWarnings.push('missing_bpm');
    if (!missingGenreFallback && specificTagsSeen.size === 0 && validRawTagsSeen.length > 0) {
      metadataWarnings.push('generic_tags_only');
    }
    if (!song.title || !String(song.title).trim() || UNPARSED_TITLE_RE.test(String(song.title))) {
      metadataWarnings.push('unparsed_title');
    }

    let confidence = 'high';
    if (missingGenreFallback || metadataWarnings.includes('unparsed_title') || (usedArtistFallbackOnly && metadataWarnings.length >= 3)) {
      confidence = 'low';
    } else if (usedArtistFallbackOnly || metadataWarnings.includes('generic_tags_only') || metadataWarnings.includes('remaster_year_suspected') || (trackValidHits === 0 && albumValidHits > 0)) {
      confidence = 'medium';
    }

    const passport = {
      id,
      artist: song.artist || '',
      title: song.title || '',
      primaryArtist: canonicalMeta.primaryArtist,
      featuredArtists: canonicalMeta.featuredArtists,
      canonicalKey: canonicalMeta.canonicalKey,
      canonicalTitleKey: canonicalMeta.canonicalTitleKey,
      genres: genres4,
      primaryMacro,
      coords,
      scene,
      bpm: bpmInfo.bpm,
      estimatedBpm: bpmInfo.estimated,
      energy: effectiveEnergy,
      valence: effectiveValence,
      danceability: effectiveDanceability,
      acousticness: effectiveAcousticness,
      electronicity: effectiveElectronicity,
      vocalLanguage,
      italianTrackEvidence,
      isInstrumental,
      contextEcosystem,
      contextFranchise,
      seasonalLock,
      contextEvidence,
      audioVector: {
        energy: effectiveEnergy,
        valence: effectiveValence,
        danceability: effectiveDanceability,
        acousticness: effectiveAcousticness,
        electronicity: effectiveElectronicity,
        bpm: bpmInfo.bpm,
        bpmEstimated: bpmInfo.estimated,
      },
      embedding2d: null,
      moods: amMoodList.slice(0, 5),
      year: resolvedYear,
      originalYear: validY(mbOrigYear) ? mbOrigYear : (validY(discogsOrigYear) ? discogsOrigYear : resolvedYear),
      recordingMbid: externalSignals.recordingMbid || externalSignals.mbRecording?.id || null,
      acousticBrainz: acousticBrainz || null,
      voiceInstrumental: acousticBrainz?.voiceInstrumental || null,
      duration: Number(externalSignals.itunesDuration) > 0
        ? Math.round(Number(externalSignals.itunesDuration))
        : (Number(song.duration) > 0 ? Math.round(Number(song.duration)) : null),
      isAcousticOutlier,
      confidence,
      metadataWarnings,
      cascadeLevel: missingGenreFallback ? 'fallback' : (trackValidHits > 0 ? 'track' : (albumValidHits > 0 ? 'album' : 'artist')),
      deepEnriched: Boolean(externalSignals.deepEnriched),
      passportVersion: this.getActiveSchemaVersion(),
      catalogSchemaVersion: this.getActiveSchemaVersion(),
      sources,
      updatedAt: new Date().toISOString(),
    };

    return this.applyManualOverride(passport, id);
  }

  /**
   * Instant Fast-Pass: builds valid 4-genre passports for all NAS tracks in <1 second
   * using existing caches + ID3 tags (non-blocking).
   */
  fastCatalogAll(nasTracks) {
    this.computeArtistEnergyBaselines();
    let created = 0;
    let upgraded = 0;
    let lockHealed = 0;
    for (const song of nasTracks) {
      const id = String(song.id || '');
      if (!id) continue;
      const existing = this.passports.get(id);
      if (existing && existing.deepEnriched) {
        let dirty = false;
        // Auto-heal stale passports on schema upgrade (canonical keys, BPM physics, alt-rock catch-all, scene guard)
        if ((existing.passportVersion || 1) < this.getActiveSchemaVersion()) {
          const prevPrimaryArtist = String(existing.primaryArtist || '');
          const canonicalMeta = normalizer.buildCanonicalTrackKey(song.artist || existing.artist || '', song.title || existing.title || '');
          existing.primaryArtist = canonicalMeta.primaryArtist;
          existing.featuredArtists = canonicalMeta.featuredArtists;
          existing.canonicalKey = canonicalMeta.canonicalKey;
          existing.canonicalTitleKey = canonicalMeta.canonicalTitleKey;

          const normPrimary = artistMetadataKey(canonicalMeta.primaryArtist);
          const artistRawTags = this.artistTagCache.get(normPrimary) || [];
          const mbCountry = this.artistCountry.get(normPrimary) || '';
          const id3Genres = [
            String(song.genre || ''),
            ...(Array.isArray(song.genres) ? song.genres.map((g) => g?.name || '') : []),
          ];
          const combinedTagText = [...artistRawTags, ...id3Genres].join(' ').toLowerCase();

          let genres = Array.isArray(existing.genres) ? [...existing.genres] : [];
          // 0. Re-synthesize when primaryArtist changed (e.g. AC/DC no longer split into AC + DC),
          //    OR when Deezer-only generic pop passport missed rich artist_tags_cache (e.g. Charli XCX hyperpop),
          //    OR when a classic rock/metal passport was contaminated by hip-hop-classic without rap/nu-metal tags.
          const primaryChanged = prevPrimaryArtist && prevPrimaryArtist !== existing.primaryArtist;
          const isGenericDeezerPopOnly =
            Array.isArray(existing.sources) &&
            !existing.sources.includes('artist_tags') &&
            artistRawTags.length > 0 &&
            (genres[0] === 'mainstream-pop' || genres[0] === 'dance-pop' || genres[0] === 'pop-rock');
          const hasRockHipHopContam =
            (genres[0] === 'hard-rock' || genres[0] === 'heavy-metal' || genres[0] === 'classic-rock') &&
            genres.includes('hip-hop-classic') &&
            !/\b(rap|hip[\s-]?hop|nu[\s-]?metal|rap[\s-]?rock)\b/i.test(combinedTagText);
          const isEmptySourcesFallback = !Array.isArray(existing.sources) || existing.sources.length === 0;
          const hasHeavyRockPopContam =
            HEAVY_ROCK_METAL_G1.has(genres[0]) && genres.some((g) => POP_PAD_BLACKLIST.has(g));
          const hasModernHipHopClassic = Number(existing.year || song.year || 0) >= 2014 && genres.includes('hip-hop-classic');
          const hasNonOstSoundtrackBleed =
            genres.length > 1 &&
            !SOUNDTRACK_THEME_GENRES.has(genres[0]) &&
            genres.some((g) => SOUNDTRACK_THEME_GENRES.has(g));
          const isItalianCantautoratoArtist =
            existing.scene === 'italian' &&
            ['alt-rock', 'mainstream-pop', 'pop-rock', 'indie-rock', 'indie-pop'].includes(genres[0]) &&
            (/\b(pino daniele|lucio dalla|lucio battisti|francesco de gregori|fabrizio de andr|renato zero|adriano celentano|zucchero|ivano fossati|claudio baglioni|antonello venditti)\b/i.test(existing.artist || '') ||
              genres.some((g) => g === 'folk' || g === 'singer-songwriter' || g === 'blues' || g === 'cantautorato'));
          const isPre1990RockAltBleed =
            existing.scene === 'global' &&
            Number(existing.year || song.year || 0) > 1940 &&
            Number(existing.year || song.year || 0) < 1990 &&
            genres[0] === 'alt-rock' &&
            !/\b(grunge|post-punk|new wave|shoegaze|goth|indie)\b/i.test(combinedTagText);
          if (primaryChanged || isGenericDeezerPopOnly || hasRockHipHopContam || isEmptySourcesFallback || hasHeavyRockPopContam || hasModernHipHopClassic || hasNonOstSoundtrackBleed) {
            const resynth = this.synthesizePassport(song, {
              deezerBpm: existing.bpm,
              deezerYear: existing.year,
              mbCountry,
              deepEnriched: true,
            });
            if (resynth && Array.isArray(resynth.genres) && resynth.genres.length > 0) {
              genres = resynth.genres;
              existing.scene = resynth.scene;
              if (Array.isArray(resynth.sources) && resynth.sources.length > 0) {
                existing.sources = [...new Set([...(existing.sources || []), ...resynth.sources])];
              }
              dirty = true;
            }
          }
          if (isPre1990RockAltBleed) {
            genres = ['classic-rock', ...genres.filter((g) => g !== 'alt-rock' && g !== 'classic-rock')].slice(0, 4);
            dirty = true;
          }
          if (isItalianCantautoratoArtist) {
            const preserved = genres.filter((g) => g !== 'alt-rock' && g !== 'mainstream-pop' && g !== 'pop-rock' && g !== 'indie-rock' && g !== 'indie-pop' && g !== 'post-punk-revival' && g !== 'cantautorato' && g !== 'italian-pop');
            genres = ['cantautorato', 'italian-pop', ...preserved].slice(0, 4);
            if (genres.length < 4 && !genres.includes('singer-songwriter')) genres.push('singer-songwriter');
            if (genres.length < 4 && !genres.includes('blues')) genres.push('blues');
            dirty = true;
          }
          // 1. BPM physics heal: remove acoustic-ballad/calm tags from >= 135 BPM tracks
          if (!existing.estimatedBpm && typeof existing.bpm === 'number' && existing.bpm >= 135) {
            const filtered = genres.filter((g) => !CALM_BALLAD_GENRES.has(g));
            if (filtered.length > 0 && filtered.length < genres.length) {
              genres = filtered;
              dirty = true;
            }
          }
          // 2. Disambiguate alt-rock catch-all when neither artist nor ID3 tags mention rock/metal
          if (genres[0] === 'alt-rock' && !EXPLICIT_ROCK_METAL_RE.test(combinedTagText)) {
            genres = ['alt-pop', 'indie-pop', ...genres.filter((g) => g !== 'alt-rock' && g !== 'alt-pop' && g !== 'indie-pop')].slice(0, 4);
            dirty = true;
          }
          // 2b. Strip spurious italian-* padding from non-Italian tracks (e.g. The Lonely Island, Crystal Castles)
          const isGenuinelyItalian = String(mbCountry || '').toUpperCase() === 'IT' || ITALIAN_MARKERS.test(combinedTagText);
          if (!isGenuinelyItalian && genres.some((g) => g.startsWith('italian-'))) {
            const cleanedIt = genres.filter((g) => !g.startsWith('italian-'));
            if (cleanedIt.length > 0) {
              genres = cleanedIt;
              dirty = true;
            }
          }
          // 2c. Keep protected thematic primaries (holiday, children-cartoon, comedy-music) pure without generic pop padding
          if (PROTECTED_THEME_GENRES.has(genres[0])) {
            genres = [genres[0]];
            dirty = true;
          }
          // 3. Re-evaluate scene with non-Latin country/artist guard (and recover missed Italian artists like Achille Lauro)
          const healedScene = this.detectScene(song, [...artistRawTags, ...id3Genres], genres, mbCountry, artistRawTags);
          if (healedScene !== existing.scene) {
            existing.scene = healedScene;
            // If a non-Latin track had a spurious latin-pop primary from noisy track tags, re-synthesize cleanly
            if (healedScene === 'global' && (genres[0] === 'latin-pop' || genres[0] === 'reggaeton')) {
              const resynth = this.synthesizePassport(song, {
                deezerBpm: existing.bpm,
                deezerYear: existing.year,
                mbCountry,
                deepEnriched: true,
              });
              genres = resynth.genres;
            }
            dirty = true;
          }
          // Pad back to 4 genres if BPM/Italian filter removed one (except protected thematic primaries)
          while (genres.length > 0 && genres.length < 4 && !PROTECTED_THEME_GENRES.has(genres[0])) {
            const anchor = genres[Math.min(genres.length - 1, 1)];
            const nbrs = matrix.getDirectNeighbors(anchor, 10).filter((n) => {
              if (genres.includes(n.id)) return false;
              if (!isGenuinelyItalian && (n.id.startsWith('italian-') || n.id === 'cantautorato')) return false;
              if (existing.bpm >= 135 && CALM_BALLAD_GENRES.has(n.id)) return false;
              return true;
            });
            if (nbrs.length === 0) break;
            genres.push(nbrs[0].id);
          }
          // 5. Heal spurious reggaeton/latin-pop primary on explicitly Rock/Classic-Rock artists OR pre-1998 releases (e.g. 1982 Toto - Rosanna)
          const candYear = Number(existing.year || song.year || 0);
          const hasPre1998ModernPoison = candYear > 1940 && candYear < 1998 && genres.some((g) => POST_1998_GENRES.has(g));
          if (
            hasPre1998ModernPoison ||
            ((genres[0] === 'reggaeton' || genres[0] === 'latin-pop') &&
              existing.scene === 'global' &&
              EXPLICIT_ROCK_METAL_RE.test(combinedTagText) &&
              !SPANISH_LATIN_MARKERS.test(combinedTagText))
          ) {
            const cleanedEra = hasPre1998ModernPoison ? genres.filter((g) => !POST_1998_GENRES.has(g)) : genres;
            if (hasPre1998ModernPoison && cleanedEra.length > 0) {
              genres = cleanedEra;
              if (existing.scene === 'latin' && !SPANISH_LATIN_MARKERS.test(id3Genres.join(' '))) {
                existing.scene = 'global';
              }
              dirty = true;
            } else {
              const resynth = this.synthesizePassport(song, {
                deezerBpm: existing.bpm,
                deezerYear: existing.year,
                mbCountry,
                deepEnriched: true,
              });
              genres = resynth.genres;
              existing.scene = resynth.scene;
              dirty = true;
            }
          }
          // 5b. High-identity genre promotion on schema upgrade (e.g. Caparezza: italian-hiphop beats umbrella cantautorato/italian-pop)
          if (genres.length > 0 && UMBRELLA_G1_GENRES.has(genres[0])) {
            let hiSlug = genres.slice(1).find((g) => HIGH_IDENTITY_GENRES.has(g)) || null;
            if (!hiSlug) {
              const allKnownTags = [...artistRawTags, ...id3Genres];
              for (const rt of allKnownTags) {
                const slug = matrix.normalizeRawTagToGenre(String(rt || ''));
                if (slug && HIGH_IDENTITY_GENRES.has(slug)) {
                  hiSlug = slug;
                  break;
                }
              }
            }
            if (hiSlug) {
              genres = [hiSlug, ...genres.filter((g) => g !== hiSlug)].slice(0, 4);
              dirty = true;
            }
          }
          existing.genres = genres.slice(0, 4);
          existing.primaryMacro = String(matrix.GENRE_NODES[existing.genres[0]]?.macro || matrix.GENRE_NODES[existing.genres[0]]?.family || 'other');
          // 4. Always populate continuous audio/mood vector (never null!)
          const bpmEst = estimateTrackBpm(existing.genres, existing.bpm);
          if (!(Number(existing.bpm) > 0)) {
            existing.bpm = bpmEst.bpm;
            existing.estimatedBpm = bpmEst.estimated;
          }
          existing.energy = typeof existing.energy === 'number'
            ? existing.energy
            : estimateTrackEnergy(existing.genres, bpmEst.bpm, existing.moods);
          existing.valence = typeof existing.valence === 'number'
            ? existing.valence
            : estimateTrackValence(existing.genres, bpmEst.bpm, existing.moods, existing.title || song.title);
          existing.electronicity = typeof existing.electronicity === 'number'
            ? existing.electronicity
            : estimateTrackElectronicity(existing.genres, existing.moods, existing.title || song.title);
          existing.danceability = typeof existing.danceability === 'number'
            ? existing.danceability
            : estimateTrackDanceability(existing.genres, bpmEst.bpm, existing.moods, existing.title || song.title);
          existing.acousticness = typeof existing.acousticness === 'number'
            ? existing.acousticness
            : estimateTrackAcousticness(existing.genres, existing.moods, existing.title || song.title);
          existing.vocalLanguage = existing.vocalLanguage || null;
          existing.contextEcosystem = existing.contextEcosystem || null;
          existing.contextFranchise = existing.contextFranchise || null;
          existing.seasonalLock = existing.seasonalLock || null;
          if (!Array.isArray(existing.contextEvidence)) existing.contextEvidence = [];
          existing.audioVector = {
            energy: existing.energy,
            valence: existing.valence,
            danceability: existing.danceability,
            acousticness: existing.acousticness,
            electronicity: existing.electronicity,
            bpm: bpmEst.bpm,
            bpmEstimated: bpmEst.estimated,
          };
          // Refresh warnings & confidence on schema upgrade
          const warns = [];
          if (!Array.isArray(existing.sources) || existing.sources.length === 0) warns.push('missing_genre');
          if (Array.isArray(existing.sources) && existing.sources.length === 1 && (existing.sources[0] === 'artist_tags' || existing.sources[0] === 'artist_fallback')) {
            warns.push('artist_fallback_only');
          }
          if (REMASTER_EDITION_RE.test(`${song.title || existing.title || ''} ${song.album || ''}`) && (!existing.originalYear || existing.originalYear >= 1998)) {
            warns.push('remaster_year_suspected');
          }
          if (!existing.bpm) warns.push('missing_bpm');
          if (existing.genres.every((g) => GENERIC_NUANCE_SUPPRESS.has(g))) warns.push('generic_tags_only');
          if (!existing.title || UNPARSED_TITLE_RE.test(String(existing.title))) warns.push('unparsed_title');
          existing.metadataWarnings = warns;
          existing.confidence = warns.includes('missing_genre') || warns.includes('unparsed_title')
            ? 'low'
            : (warns.includes('artist_fallback_only') || warns.includes('generic_tags_only') || warns.includes('remaster_year_suspected') ? 'medium' : 'high');
          existing.passportVersion = this.getActiveSchemaVersion();
          existing.catalogSchemaVersion = this.getActiveSchemaVersion();
          dirty = true;
          upgraded++;
        }
        // Italian / language / Christmas lock heal applies to all enriched passports, even on current schema.
        const existingCtxSong = {
          artist: existing.artist || song.artist || '',
          title: existing.title || song.title || '',
          album: song.album || existing.album || '',
          filePath: song.filePath || song.path || song.file || song.filename || existing.filePath || existing.path || '',
          genre: song.genre || existing.genre || '',
          genres: song.genres || existing.genres || [],
        };
        const existingNormArtist = artistMetadataKey(existing.primaryArtist || extractPrimaryArtistName(existingCtxSong.artist) || existingCtxSong.artist);
        const artistKnownNonItalianExisting = this.isArtistKnownNonItalian(existingNormArtist);
        const authoritativeItalianExisting = !artistKnownNonItalianExisting && this.isArtistAuthoritativeItalian(existingNormArtist);
        const trustedPassportEvidence = !artistKnownNonItalianExisting && existing.italianTrackEvidence === true;
        const knownItalianExisting = authoritativeItalianExisting
          || (trustedPassportEvidence && (existing.vocalLanguage === 'it' || existing.scene === 'italian'))
          || isKnownItalianTrack(existingCtxSong.artist, existingCtxSong.title)
          || this.hasItalianSignals(existingCtxSong, { primaryArtist: existingNormArtist, ignoreCatalogedArtists: true, tags: [
            ...(Array.isArray(existing.genres) ? existing.genres : []),
            ...(this.artistTagCache.get(existingNormArtist) || []),
          ] });
        if (knownItalianExisting && (existing.vocalLanguage !== 'it' || existing.scene !== 'italian')) {
          existing.vocalLanguage = 'it';
          existing.scene = 'italian';
          this.registerItalianArtist(existingNormArtist);
          dirty = true;
          lockHealed++;
        } else if (!knownItalianExisting && existing.italianTrackEvidence !== true && (existing.scene === 'italian' || existing.vocalLanguage === 'it')) {
          // Demote false Italian passports that have no authoritative Italian evidence.
          existing.scene = 'global';
          if (existing.vocalLanguage === 'it') existing.vocalLanguage = 'en';
          dirty = true;
          lockHealed++;
        } else if (!existing.vocalLanguage && (existing.scene || 'global') === 'global') {
          existing.vocalLanguage = 'en';
          dirty = true;
        }
        // Demote false scene='latin' passports on non-Spanish, non-Latin-genre tracks (Toto, P!nk, Tove Lo, HUGEL, Rosa Linn, etc.)
        if (existing.scene === 'latin' && !this.manualOverrides.has(id)) {
          const exLang = String(existing.vocalLanguage || '').toLowerCase().trim();
          const exG1 = existing.genres?.[0] || '';
          const exLatinG1 = ['reggaeton', 'latin-pop', 'latin-trap', 'salsa', 'bachata', 'salsa-bachata', 'cumbia', 'bossa-nova', 'latin-jazz', 'mpb', 'flamenco'].includes(exG1);
          const exCountry = String(this.artistCountry.get(existingNormArtist) || this.artistMetaCache.get(existingNormArtist)?.country || '').toUpperCase();
          const exIsLatinCountry = ['ES', 'MX', 'CO', 'PR', 'AR', 'BR', 'CL', 'CU', 'DO', 'VE', 'PE', 'UY'].includes(exCountry);
          const exId3Str = `${existingCtxSong.genre || ''} ${(Array.isArray(existingCtxSong.genres) ? existingCtxSong.genres.map((g) => (typeof g === 'string' ? g : g?.name || '')).join(' ') : '')}`;
          if (exLang !== 'es' && !exLatinG1 && !exIsLatinCountry && !SPANISH_LATIN_MARKERS.test(exId3Str)) {
            const recheckedScene = this.detectScene(
              existingCtxSong,
              Array.isArray(existing.genres) ? existing.genres : [],
              Array.isArray(existing.genres) ? existing.genres : [],
              exCountry,
              this.artistTagCache.get(existingNormArtist) || [],
              { vocalLanguage: exLang || null }
            );
            if (recheckedScene !== 'latin') {
              existing.scene = recheckedScene;
              dirty = true;
              lockHealed++;
            }
          }
        }
        // Heal Italian heritage/cantautorato tracks stuck on generic alt-rock (e.g. Pino Daniele - Je So' Pazzo) even on current schema
        if (existing.scene === 'italian' && ['alt-rock', 'mainstream-pop', 'pop-rock', 'indie-rock', 'indie-pop'].includes(existing.genres?.[0] || '') && !this.manualOverrides.has(id)) {
          const exArtTags = this.artistTagCache.get(existingNormArtist) || [];
          const exId3 = `${existingCtxSong.genre || ''} ${(Array.isArray(existingCtxSong.genres) ? existingCtxSong.genres.map((g) => (typeof g === 'string' ? g : g?.name || '')).join(' ') : '')}`;
          const exTagText = `${exArtTags.join(' ')} ${exId3}`.toLowerCase();
          const exIsHeritageIt = /\b(pino daniele|lucio dalla|lucio battisti|francesco de gregori|fabrizio de andr|renato zero|adriano celentano|zucchero|ivano fossati|claudio baglioni|antonello venditti|edoardo bennato|rino gaetano|franco battiato|mango|mia martini|mina|ornella vanoni|fabio concato|sergio caputo|vinicio capossela|enzo avitabile|nu genea)\b/i.test(existingCtxSong.artist || '');
          const exHasGenericOnly = Array.isArray(existing.metadataWarnings) && existing.metadataWarnings.includes('generic_tags_only');
          const exExplicitRock = /\b(grunge|punk|metal|hardcore|stoner|shoegaze|post-punk|indie rock|hard rock)\b/i.test(exTagText);
          if ((exIsHeritageIt || (exHasGenericOnly && !exExplicitRock))) {
            const preservedIt = (Array.isArray(existing.genres) ? existing.genres : []).filter(
              (g) => !['alt-rock', 'mainstream-pop', 'pop-rock', 'indie-rock', 'post-punk-revival', 'indie-pop', 'cantautorato', 'italian-pop'].includes(g)
            );
            const healedGenres = ['cantautorato', 'italian-pop', ...preservedIt];
            if (!healedGenres.includes('singer-songwriter')) healedGenres.push('singer-songwriter');
            if (!healedGenres.includes('blues')) healedGenres.push('blues');
            existing.genres = healedGenres.slice(0, 4);
            existing.primaryMacro = String(matrix.GENRE_NODES[existing.genres[0]]?.macro || matrix.GENRE_NODES[existing.genres[0]]?.family || 'italian');
            if (Array.isArray(existing.metadataWarnings)) {
              existing.metadataWarnings = existing.metadataWarnings.filter((w) => w !== 'generic_tags_only');
            }
            if (existing.confidence === 'medium' && (!existing.metadataWarnings || existing.metadataWarnings.length === 0)) {
              existing.confidence = 'high';
            }
            dirty = true;
            lockHealed++;
          }
        }
        const seasonalTitleExisting = detectSeasonalFromTitle(existing.title || song.title || '');
        if (seasonalTitleExisting && existing.seasonalLock !== seasonalTitleExisting) {
          existing.seasonalLock = seasonalTitleExisting;
          dirty = true;
          lockHealed++;
        }
        // Heal missing_genre on radio/videogame OST titles (e.g. Saints Row, Radio ... FM, OST).
        const existingWarns = Array.isArray(existing.metadataWarnings) ? [...existing.metadataWarnings] : [];
        const ostPattern = detectSoundtrackPattern(existingCtxSong.artist, existingCtxSong.title, existingCtxSong.album, existingCtxSong.filePath);
        if (ostPattern && existingWarns.includes('missing_genre')) {
          const ostPool = ['cinematic-score', 'modern-classical', 'classical', 'ambient'].filter((g) => matrix.GENRE_NODES[g]);
          const keptGenres = (Array.isArray(existing.genres) ? existing.genres : []).filter((g) => matrix.GENRE_NODES[g] && !GENERIC_NUANCE_SUPPRESS.has(g));
          existing.genres = [...new Set([...ostPool, ...keptGenres])].slice(0, 4);
          existing.primaryMacro = String(matrix.GENRE_NODES[existing.genres[0]]?.macro || matrix.GENRE_NODES[existing.genres[0]]?.family || 'other');
          existing.contextEcosystem = existing.contextEcosystem || ostPattern;
          if (!Array.isArray(existing.contextEvidence)) existing.contextEvidence = [];
          if (!existing.contextEvidence.includes(`title:${ostPattern}`)) existing.contextEvidence.push(`title:${ostPattern}`);
          existing.metadataWarnings = existingWarns.filter((w) => !['missing_genre', 'generic_tags_only', 'artist_fallback_only'].includes(w));
          existing.confidence = existing.metadataWarnings.length === 0 ? 'high' : 'medium';
          dirty = true;
        }
        if (this.manualOverrides.has(id)) {
          this.passports.set(id, this.applyManualOverride(existing, id));
        } else if (dirty) {
          existing.coords = matrix.computeTrack3DCoords(existing.genres, {
            energy: existing.energy,
            tempo: existing.audioVector?.bpm || existing.bpm,
            moods: existing.moods,
          });
          existing.updatedAt = new Date().toISOString();
        }
        continue;
      }
      const p = this.synthesizePassport(song, { deepEnriched: false });
      this.passports.set(id, p);
      created++;
    }
    const learned = matrix.learnCooccurrenceEdges(this.passports.values());
    if (created > 0 || upgraded > 0 || lockHealed > 0) {
      this.scheduleSavePassports(true);
    }
    console.log(`[Cataloger] Fast-pass complete: ${this.passports.size} total passports (${created} newly built, ${upgraded} schema-healed, ${lockHealed} lock-healed, ${learned} matrix edges learned).`);
  }

  /**
   * Serialized polite rate-limiter exclusively for MusicBrainz HTTP calls (<= 1 req / 1.05s).
   */
  enqueueMusicBrainz(fn) {
    const run = async () => {
      const waitMs = Math.max(0, 1050 - (Date.now() - this._lastMbFetchAt));
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      this._lastMbFetchAt = Date.now();
      return fn();
    };
    const p = this._mbChain.then(run, run);
    this._mbChain = p.catch(() => {});
    return p;
  }

  /**
   * Fetch live per-track signals from Free Internet APIs (Last.fm track tags + Deezer + MusicBrainz).
   * Smart cache-first: skips redundant HTTP calls when data is already cached!
   */
  async fetchLiveTrackSignals(song, includeMusicBrainz = true, opts = {}) {
    const lookup = this.sanitizeLookup(song);
    const rawPrimary = lookup.artist;
    const normPrimary = lookup.normArtist;
    const cleanTitle = lookup.title;
    const cachedTrackKey = `${normPrimary}:${normStr(cleanTitle)}`;
    const preCachedLfm = this.trackTagCache.get(cachedTrackKey) || [];
    const existingPassport = song?.id ? this.passports.get(String(song.id)) : null;
    if (!this._artistMetadataCacheLoaded) this.loadArtistMetadataCache();
    const persistedArtistMeta = this.artistMetadataCache.get(normPrimary) || null;
    const cachedArtistMeta = this.artistMetaCache.get(normPrimary) || persistedArtistMeta || null;
    if (cachedArtistMeta && !this.artistMetaCache.has(normPrimary)) {
      this.cacheArtistMeta(normPrimary, cachedArtistMeta);
    }
    if (cachedArtistMeta?.country && !this.artistCountry.get(normPrimary)) {
      this.artistCountry.set(normPrimary, cachedArtistMeta.country);
    }
    if (cachedArtistMeta?.tags?.length) {
      const existingTags = this.artistTagCache.get(normPrimary);
      if (!Array.isArray(existingTags) || existingTags.length === 0) {
        this.artistTagCache.set(normPrimary, cachedArtistMeta.tags.slice(0, 10));
      }
    }

    const signals = {
      lastFmTrackTags: Array.isArray(preCachedLfm) ? [...preCachedLfm] : [],
      deezerGenres: [],
      deezerBpm: null,
      deezerYear: null,
      mbTrackTags: [],
      listenBrainzTags: [],
      listenBrainzGenres: [],
      mbOriginalYear: null,
      mbCountry: cachedArtistMeta?.country || this.artistCountry.get(normPrimary) || '',
      mbRecording: null,
      officialContext: null,
      vocalLanguage: cachedArtistMeta?.vocalLanguage || null,
      contextEcosystem: null,
      contextFranchise: null,
      seasonalLock: null,
      contextEvidence: [],
      wikidataGenres: Array.isArray(cachedArtistMeta?.genres) ? cachedArtistMeta.genres.slice(0, 8) : [],
      recordingMbid: existingPassport?.recordingMbid || song?.musicBrainzId || null,
      acousticBrainz: (!opts.forceStructuredMetadata && (existingPassport?.sources || []).includes('acousticbrainz') && existingPassport?.acousticBrainz)
        ? existingPassport.acousticBrainz
        : null,
      discogsStyles: [],
      discogsGenres: [],
      discogsOriginalYear: null,
      itunesGenres: [],
      itunesDuration: null,
      artistTopGenres: [],
      lrclib: null,
      lrclibSeasonalLock: null,
      isInstrumental: false,
      deepEnriched: true,
    };

    // 0. LRCLIB zero-key lyrics (instrumental, vocal language, Christmas themes).
    const lrclibPromise = (async () => {
      if (opts.allowLrclib === false || !rawPrimary || !cleanTitle) return;
      const lrclib = await this.fetchLrclibMetadata(song);
      if (!lrclib) return;
      signals.lrclib = lrclib;
      signals.isInstrumental = lrclib.isInstrumental === true;
      if (lrclib.vocalLanguage) signals.vocalLanguage = lrclib.vocalLanguage;
      if (lrclib.seasonalLock) signals.lrclibSeasonalLock = lrclib.seasonalLock;
    })();

    // 1. Last.fm track.getTopTags (ONLY if we don't already have >= 3 cached track tags!)
    const lfmPromise = (async () => {
      if (signals.lastFmTrackTags.length >= 3) return;
      if (!this.lastFmApiKey || this.isLastFmBlocked() || !rawPrimary || !cleanTitle) return;
      try {
        const url = `https://ws.audioscrobbler.com/2.0/?method=track.gettoptags&artist=${encodeURIComponent(rawPrimary)}&track=${encodeURIComponent(cleanTitle)}&api_key=${this.lastFmApiKey}&format=json&autocorrect=1`;
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch(url, { signal: ctrl.signal }).then((r) => r.json()).finally(() => clearTimeout(t));
        this.handleLastFmApiError(res);
        const tags = Array.isArray(res?.toptags?.tag) ? res.toptags.tag : [];
        const parsed = tags
          .filter((x) => x?.name && (parseInt(x.count, 10) || 0) >= 5)
          .slice(0, 10)
          .map((x) => String(x.name).toLowerCase().trim());
        if (parsed.length > 0) {
          signals.lastFmTrackTags = parsed;
          this.trackTagCache.set(cachedTrackKey, parsed);
        }
      } catch {}
    })();

    // 2. Deezer Public API (fast! skips /track detail if BPM & Navidrome year already exist)
    const dzPromise = (async () => {
      if (!rawPrimary || !cleanTitle) return;
      const alreadyHasBpm = Boolean(existingPassport?.bpm || song?.bpm);
      const alreadyHasYear = Boolean(existingPassport?.year || (song?.year && song.year > 1950));
      try {
        const q = encodeURIComponent(`artist:"${rawPrimary}" track:"${cleanTitle}"`);
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=1`, { headers: DEEZER_HEADERS, signal: ctrl.signal })
          .then((r) => (r.ok ? r.json() : null))
          .finally(() => clearTimeout(t));
        const hit = Array.isArray(res?.data) ? res.data[0] : null;
        if (!hit || !isMatchingArtistName(normPrimary, hit.artist?.name || '')) return;

        if (hit.id && (!alreadyHasBpm || !alreadyHasYear)) {
          const ctrl2 = new AbortController();
          const t2 = setTimeout(() => ctrl2.abort(), 2500);
          const detail = await fetch(`https://api.deezer.com/track/${hit.id}`, { headers: DEEZER_HEADERS, signal: ctrl2.signal })
            .then((r) => (r.ok ? r.json() : null))
            .finally(() => clearTimeout(t2));
          if (detail) {
            if (typeof detail.bpm === 'number' && detail.bpm > 40) signals.deezerBpm = detail.bpm;
            if (detail.release_date && /^\d{4}/.test(detail.release_date)) {
              signals.deezerYear = parseInt(detail.release_date.slice(0, 4), 10);
            }
          }
        }
        if (hit.album?.id) {
          const albId = String(hit.album.id);
          if (this._deezerAlbumGenreCache.has(albId)) {
            signals.deezerGenres = this._deezerAlbumGenreCache.get(albId);
          } else {
            const ctrl3 = new AbortController();
            const t3 = setTimeout(() => ctrl3.abort(), 2500);
            const alb = await fetch(`https://api.deezer.com/album/${albId}`, { headers: DEEZER_HEADERS, signal: ctrl3.signal })
              .then((r) => (r.ok ? r.json() : null))
              .finally(() => clearTimeout(t3));
            const gArr = Array.isArray(alb?.genres?.data) ? alb.genres.data : [];
            const genres = gArr.map((g) => String(g.name || '').toLowerCase()).filter(Boolean);
            this._deezerAlbumGenreCache.set(albId, genres);
            signals.deezerGenres = genres;
          }
        }
      } catch {}
    })();

    // Run zero-key lyrics + Last.fm + Deezer in parallel first.
    await Promise.all([lrclibPromise, lfmPromise, dzPromise]);

    // 3. MusicBrainz API — ONLY called if artist country is unknown OR track still has < 2 genre tags!
    if (includeMusicBrainz && rawPrimary) {
      const headers = { 'User-Agent': 'TaktisEngine/3.0 (https://github.com/taktis-music/taktis)', Accept: 'application/json' };
      if (!signals.mbCountry && normPrimary && !this.artistCountry.has(normPrimary) && !this.artistMetaCache.has(normPrimary)) {
        // One shared artist lookup per artist (in-flight dedupe + RAM cache) so 30 tracks of the same artist make 1 request.
        if (!this._artistMetaInflight.has(normPrimary)) {
          this.artistCountry.set(normPrimary, '');
          const lookupPromise = this.enqueueMusicBrainz(async () => {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 3500);
            const aRes = await fetch(
              `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(`"${rawPrimary}"`)}&limit=5&fmt=json`,
              { headers, signal: ctrl.signal }
            ).then((r) => (r.ok ? r.json() : null)).finally(() => clearTimeout(t));
            const mbArtists = (Array.isArray(aRes?.artists) ? aRes.artists : [])
              .filter((a) => a && isMatchingArtistName(normPrimary, a.name || ''));
            const knownHintText = [...signals.deezerGenres, ...signals.lastFmTrackTags, String(song.genre || '')].join(' ').toLowerCase();
            const knownHintSlugs = new Set(
              [...signals.deezerGenres, ...signals.lastFmTrackTags, ...(song.genre ? String(song.genre).split(/[,;\/|]+/) : [])]
                .map((x) => matrix.normalizeRawTagToGenre(String(x || '').toLowerCase().trim()))
                .filter(Boolean)
            );
            const scoreMbArtist = (a) => {
              let sc = Number(a.score || 0) * 0.5;
              const exactName = normStr(a.name || '') === normStr(rawPrimary);
              if (exactName) sc += 30;
              const tags = Array.isArray(a.tags) ? a.tags : [];
              sc += Math.min(20, tags.length * 4);
              let tagOverlap = 0;
              for (const tg of tags) {
                const tn = String(tg?.name || '').toLowerCase().trim();
                const slug = matrix.normalizeRawTagToGenre(tn);
                if (slug && knownHintSlugs.has(slug)) tagOverlap++;
                else if (tn && knownHintText.includes(tn)) tagOverlap++;
              }
              sc += tagOverlap * 35;
              return { sc, tagOverlap, exactName };
            };
            mbArtists.sort((a, b) => scoreMbArtist(b).sc - scoreMbArtist(a).sc);
            const firstArt = mbArtists[0] || null;
            const exactHomonyms = mbArtists.filter((a) => normStr(a.name || '') === normStr(rawPrimary));
            const distinctCountries = new Set(exactHomonyms.map((a) => String(a.country || a.area?.['iso-3166-1-codes']?.[0] || '').toUpperCase()).filter(Boolean));
            const ambiguousHomonym = distinctCountries.size > 1 && firstArt && scoreMbArtist(firstArt).tagOverlap === 0;
            if (firstArt && isMatchingArtistName(normPrimary, firstArt.name || '')) {
              const countryRaw = ambiguousHomonym ? '' : (firstArt.country || firstArt.area?.['iso-3166-1-codes']?.[0] || 'UNKNOWN');
              const country = countryRaw === 'UNKNOWN' ? '' : String(countryRaw).toUpperCase();
              const artTags = ambiguousHomonym ? [] : (Array.isArray(firstArt.tags)
                ? firstArt.tags
                    .filter((x) => (x.count || 0) >= 1 && x.name)
                    .sort((a, b) => (b.count || 0) - (a.count || 0))
                    .slice(0, 5)
                    .map((x) => String(x.name).toLowerCase())
                : []);
              if (country) {
                this.artistCountry.set(normPrimary, country);
                this.scheduleSaveCountries();
              }
              this.cacheArtistMeta(normPrimary, { country, tags: artTags });
              if (artTags.length > 0) {
                const existing = this.artistTagCache.get(normPrimary);
                if (!existing || existing.length === 0) {
                  this.artistTagCache.set(normPrimary, artTags);
                } else {
                  // Merge specific MusicBrainz tags ahead of generic Deezer/ID3 macro tags
                  const merged = [...artTags];
                  for (const t of existing) {
                    if (!merged.includes(t)) merged.push(t);
                  }
                  this.artistTagCache.set(normPrimary, merged.slice(0, 10));
                }
              }
            } else {
              this.cacheArtistMeta(normPrimary, { country: '', tags: [] });
            }
          }).catch(() => null).finally(() => this._artistMetaInflight.delete(normPrimary));
          this._artistMetaInflight.set(normPrimary, lookupPromise);
        }
        try {
          await this._artistMetaInflight.get(normPrimary);
        } catch {}
        const meta = this.artistMetaCache.get(normPrimary);
        if (meta?.country) signals.mbCountry = meta.country;
        if (!signals.vocalLanguage) signals.vocalLanguage = meta?.vocalLanguage || countryToVocalLanguage(signals.mbCountry) || null;
      } else if (signals.mbCountry === 'UNKNOWN') {
        signals.mbCountry = '';
      }

      // Recording lookup when tags are sparse OR when remaster/deluxe/edition original first-release-date is needed
      const needsOriginalYear = REMASTER_EDITION_RE.test(`${song.title || ''} ${song.album || ''}`) || !song.year;
      const forceStructured = Boolean(opts.forceStructuredMetadata);
      if ((signals.lastFmTrackTags.length < 2 && signals.deezerGenres.length === 0 || needsOriginalYear || forceStructured) && cleanTitle) {
        try {
          await this.enqueueMusicBrainz(async () => {
            const ctrl2 = new AbortController();
            const t2 = setTimeout(() => ctrl2.abort(), 3500);
            const mbUrl = song.musicBrainzId
              ? `https://musicbrainz.org/ws/2/recording/${encodeURIComponent(song.musicBrainzId)}?inc=artist-credits+tags+genres+releases+work-rels+series-rels+event-rels&fmt=json`
              : `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(`recording:"${cleanTitle}" AND artist:"${rawPrimary}"`)}&limit=3&fmt=json`;
            const rRes = await fetch(mbUrl, { headers, signal: ctrl2.signal })
              .then((r) => (r.ok ? r.json() : null))
              .finally(() => clearTimeout(t2));
            const recs = song.musicBrainzId
              ? (rRes ? [rRes] : [])
              : (Array.isArray(rRes?.recordings) ? rRes.recordings : []);
            // Strict artist-credit verification to prevent homonymous recording year/tag collisions
            const matchingRecs = song.musicBrainzId
              ? recs
              : recs.filter((r) => {
                  const credits = Array.isArray(r?.['artist-credit']) ? r['artist-credit'] : [];
                  if (credits.length === 0) return false;
                  const creditStr = credits.map((c) => c?.name || c?.artist?.name || '').join(' ');
                  return isMatchingArtistName(normPrimary, creditStr);
                });
            const rec = matchingRecs[0] || null;
            if (rec) {
              signals.mbRecording = rec;
              const combined = [...(Array.isArray(rec.genres) ? rec.genres : []), ...(Array.isArray(rec.tags) ? rec.tags : [])];
              if (combined.length > 0) {
                signals.mbTrackTags = combined
                  .filter((x) => (x.count || 0) >= 1 && x.name && !isJunkRawTag(x.name))
                  .sort((a, b) => (b.count || 0) - (a.count || 0))
                  .slice(0, 6)
                  .map((x) => String(x.name).toLowerCase());
              }
              // Anti-Remaster: collect earliest first-release-date ONLY from artist-verified recordings/releases
              const yearsFound = [];
              for (const r of matchingRecs) {
                if (typeof r?.['first-release-date'] === 'string' && /^\d{4}/.test(r['first-release-date'])) {
                  yearsFound.push(parseInt(r['first-release-date'].slice(0, 4), 10));
                }
                if (Array.isArray(r?.releases)) {
                  for (const rel of r.releases) {
                    if (typeof rel?.date === 'string' && /^\d{4}/.test(rel.date)) {
                      yearsFound.push(parseInt(rel.date.slice(0, 4), 10));
                    }
                  }
                }
              }
              const validYears = yearsFound.filter((y) => Number.isFinite(y) && y >= 1920 && y <= new Date().getFullYear());
              if (validYears.length > 0) {
                signals.mbOriginalYear = Math.min(...validYears);
              }
            }
          });
          // Second politely-throttled MusicBrainz call: recording detail with structured relations
          // (work-rels / series-rels / event-rels) for vocalLanguage + contextEcosystem + seasonalLock.
          if (signals.mbRecording?.id && (!song.musicBrainzId || forceStructured)) {
            await this.enqueueMusicBrainz(async () => {
              const ctrl3 = new AbortController();
              const t3 = setTimeout(() => ctrl3.abort(), 3500);
              const detail = await fetch(
                `https://musicbrainz.org/ws/2/recording/${encodeURIComponent(signals.mbRecording.id)}?inc=artist-credits+tags+genres+releases+work-rels+series-rels+event-rels&fmt=json`,
                { headers, signal: ctrl3.signal }
              ).then((r) => (r.ok ? r.json() : null)).finally(() => clearTimeout(t3));
              if (detail) {
                signals.mbRecording = detail;
                const mergedTags = [...(Array.isArray(detail.genres) ? detail.genres : []), ...(Array.isArray(detail.tags) ? detail.tags : [])];
                if (mergedTags.length > 0 && signals.mbTrackTags.length === 0) {
                  signals.mbTrackTags = mergedTags
                    .filter((x) => (x.count || 0) >= 1 && x.name && !isJunkRawTag(x.name))
                    .sort((a, b) => (b.count || 0) - (a.count || 0))
                    .slice(0, 6)
                    .map((x) => String(x.name).toLowerCase());
                }
              }
            });
          }
        } catch {}
      }
    }

    // 3b. AcousticBrainz via MusicBrainz recording MBID (existing or freshly resolved).
    // 5s timeout, silent failure on 404 (post-2022 tracks).
    if (signals.mbRecording?.id) signals.recordingMbid = signals.mbRecording.id;
    if (song?.musicBrainzId) signals.recordingMbid = String(song.musicBrainzId);
    const abMbid = signals.recordingMbid;
    if (opts.allowAcousticBrainz !== false && abMbid && !signals.acousticBrainz) {
      const ab = await this.fetchAcousticBrainz(abMbid);
      if (ab) {
        signals.acousticBrainz = ab;
        if (typeof ab.energy === 'number' && typeof signals.energy !== 'number') signals.energy = ab.energy;
        if (typeof ab.danceability === 'number') signals.danceability = ab.danceability;
        if (typeof ab.valence === 'number') signals.valence = ab.valence;
        if (typeof ab.acousticness === 'number') signals.acousticness = ab.acousticness;
        if (Array.isArray(ab.moods) && ab.moods.length > 0) {
          signals.moods = [...new Set([...(Array.isArray(signals.moods) ? signals.moods : []), ...ab.moods])];
        }
      }
    }

    // 3c. ListenBrainz public community tags when the recording MBID is known but
    // no specific matrix micro-genre is available (common for post-2022 recordings).
    if (opts.allowListenBrainz !== false && abMbid) {
      const knownTags = [
        ...signals.lastFmTrackTags,
        ...signals.mbTrackTags,
        ...signals.wikidataGenres,
        ...(song.genre ? String(song.genre).split(/[,;\/|]+/) : []),
      ];
      const hasSpecificMatrixTag = knownTags.some((tag) => {
        const raw = String(tag || '').toLowerCase().trim();
        const slug = matrix.normalizeRawTagToGenre(raw);
        return Boolean(slug && matrix.GENRE_NODES[slug] && !GENERIC_NUANCE_SUPPRESS.has(slug) && !GENERIC_BROAD_TAGS.has(raw));
      });
      if (!hasSpecificMatrixTag) {
        const lb = await this.fetchListenBrainzMetadata(abMbid);
        if (lb) {
          signals.listenBrainzTags = Array.isArray(lb.tags) ? lb.tags : [];
          signals.listenBrainzGenres = [...new Set(signals.listenBrainzTags
            .map((tag) => matrix.normalizeRawTagToGenre(tag))
            .filter((g) => g && matrix.GENRE_NODES[g]))];
          if (lb.year && !signals.deezerYear && !signals.mbOriginalYear) signals.deezerYear = lb.year;
        }
      }
    }

    // 3d. Discogs Search API — ONLY for tracks still incomplete after Wikidata + MusicBrainz + AcousticBrainz + Deezer
    // (generic_tags_only, remaster_year_suspected, or no specific micro-genre).
    if (opts.allowDiscogs !== false && rawPrimary && cleanTitle) {
      const id3Tags = [];
      if (song.genre) id3Tags.push(...String(song.genre).split(/[,;\/|]+/));
      if (Array.isArray(song.genres)) for (const gObj of song.genres) if (gObj?.name) id3Tags.push(String(gObj.name));
      const candidateGenreTags = [...signals.lastFmTrackTags, ...signals.mbTrackTags, ...signals.listenBrainzTags, ...signals.deezerGenres, ...signals.wikidataGenres, ...id3Tags];
      const hasSpecificGenreSignal = candidateGenreTags.some((tag) => {
        const raw = String(tag || '').toLowerCase().trim();
        if (!raw || isJunkRawTag(raw)) return false;
        const slug = matrix.normalizeRawTagToGenre(raw);
        return Boolean(slug && matrix.GENRE_NODES[slug] && !GENERIC_NUANCE_SUPPRESS.has(slug) && !GENERIC_BROAD_TAGS.has(raw));
      });
      const remasterSuspicious = REMASTER_EDITION_RE.test(`${song.title || ''} ${song.album || ''}`) && !signals.mbOriginalYear;
      const existingWarns = Array.isArray(existingPassport?.metadataWarnings) ? existingPassport.metadataWarnings : [];
      const warnNeedsDiscogs = existingWarns.includes('remaster_year_suspected') || existingWarns.includes('generic_tags_only');
      if (!hasSpecificGenreSignal || remasterSuspicious || warnNeedsDiscogs) {
        const discogs = await this.fetchDiscogsFallback(rawPrimary, cleanTitle);
        if (discogs) {
          signals.discogsStyles = Array.isArray(discogs.styles) ? discogs.styles : [];
          signals.discogsGenres = Array.isArray(discogs.genres) ? discogs.genres : [];
          if (discogs.originalYear) signals.discogsOriginalYear = discogs.originalYear;
        }
      }
    }

    // 4. iTunes Search API — strictly last safety net (only if genre or duration still missing).
    const hasGenreSignal = signals.lastFmTrackTags.length > 0 || signals.mbTrackTags.length > 0 || signals.listenBrainzTags.length > 0 || signals.deezerGenres.length > 0
      || signals.wikidataGenres.length > 0 || signals.discogsStyles.length > 0 || signals.discogsGenres.length > 0
      || Boolean(song.genre || (Array.isArray(song.genres) && song.genres.length > 0));
    const hasDurationSignal = Number(song.duration) > 0 || Number(signals.itunesDuration) > 0;
    if (opts.allowItunes !== false && cleanTitle && rawPrimary && (!hasGenreSignal || !hasDurationSignal)) {
      const itunes = await this.fetchItunesFallback(rawPrimary, cleanTitle);
      if (itunes) {
        if (Array.isArray(itunes.genres) && itunes.genres.length > 0) signals.itunesGenres = itunes.genres;
        if (Number(itunes.durationSec) > 0) signals.itunesDuration = itunes.durationSec;
        if (itunes.year && !signals.deezerYear) signals.deezerYear = itunes.year;
      }
    }

    // 4b. Artist top-tracks fallback (Deezer / iTunes) only when the single track found no genre.
    const hasGenreAfterItunes = hasGenreSignal || signals.itunesGenres.length > 0;
    if (opts.allowArtistTopTracks !== false && rawPrimary && !hasGenreAfterItunes) {
      const topGenres = await this.fetchArtistTopGenres(rawPrimary, { allowDeezer: opts.allowDeezerTop !== false, allowItunes: true });
      if (topGenres.length > 0) signals.artistTopGenres = topGenres;
    }

    // 4c. Offline lightweight language detector (title + artist) when all APIs missed vocalLanguage.
    if (!signals.vocalLanguage && (song.title || rawPrimary)) {
      const offlineLang = detectVocalLanguageOffline(`${song.title || ''} ${rawPrimary}`);
      if (offlineLang) {
        signals.vocalLanguage = offlineLang;
        signals.vocalLanguageOffline = true;
      }
    }

    // Structured official context from MusicBrainz relations + Last.fm track.getTopTags only.
    const officialContext = extractOfficialContext(signals.mbRecording || null, [...signals.lastFmTrackTags, ...signals.mbTrackTags]);
    signals.officialContext = officialContext;
    signals.vocalLanguage = officialContext.vocalLanguage || signals.vocalLanguage || countryToVocalLanguage(signals.mbCountry) || null;
    if (!signals.vocalLanguage) {
      const offlineLang = detectVocalLanguageOffline(`${song.title || ''} ${rawPrimary}`);
      if (offlineLang) {
        signals.vocalLanguage = offlineLang;
        signals.vocalLanguageOffline = true;
      }
    }
    signals.contextEcosystem = officialContext.contextEcosystem;
    signals.contextFranchise = officialContext.contextFranchise
      || (Array.isArray(cachedArtistMeta?.franchises) ? cachedArtistMeta.franchises[0] : null)
      || null;
    if (!signals.contextEcosystem && Array.isArray(cachedArtistMeta?.contexts)) {
      signals.contextEcosystem = cachedArtistMeta.contexts.find((c) => ['eurovision', 'sanremo', 'soundtrack', 'anime-ost', 'videogame-ost'].includes(c)) || null;
    }
    signals.seasonalLock = officialContext.seasonalLock || signals.lrclibSeasonalLock || detectSeasonalFromTitle(song.title || '');
    signals.contextEvidence = officialContext.contextEvidence;
    const italianLive = isKnownItalianTrack(song.artist || '', song.title || '')
      || this.hasItalianSignals(song, {
        primaryArtist: rawPrimary,
        ignoreCatalogedArtists: Boolean(signals.lrclib?.vocalLanguage || officialContext.vocalLanguage),
        tags: [
          ...signals.lastFmTrackTags, ...signals.mbTrackTags, ...signals.wikidataGenres,
          ...signals.deezerGenres, ...signals.discogsStyles, ...signals.discogsGenres,
          ...(Array.isArray(song.genres) ? song.genres : []), song.genre || '',
        ],
      });
    if (italianLive && !signals.isInstrumental) signals.vocalLanguage = 'it';

    return signals;
  }

  /**
   * Ensure a specific seed song has a rich 4-genre passport before generating a queue.
   * Fast (~0ms if cached, <1.2s live enrichment if brand new).
   */
  async ensureSeedPassport(song) {
    const id = String(song?.id || '');
    const existing = id ? this.passports.get(id) : null;
    if (existing && existing.deepEnriched) return existing;

    // Live enrich quickly without waiting on MusicBrainz rate limit if it's a live radio tap
    const signals = await Promise.race([
      this.fetchLiveTrackSignals(song, false, { allowItunes: false }),
      new Promise((resolve) => setTimeout(() => resolve({ deepEnriched: false }), 700)),
    ]);
    const passport = this.synthesizePassport(song, signals);
    if (id) {
      this.passports.set(id, passport);
      if (signals.deepEnriched) this.scheduleSavePassports();
    }
    return passport;
  }

  getPassport(songOrId) {
    const id = typeof songOrId === 'string' ? songOrId : String(songOrId?.id || '');
    if (id && this.passports.has(id)) {
      const p = this.passports.get(id);
      return this.manualOverrides.has(id) && !p.manualOverride ? this.applyManualOverride(p, id) : p;
    }
    if (songOrId && typeof songOrId === 'object') {
      const p = this.synthesizePassport(songOrId, { deepEnriched: false });
      const isRemoteTemp = /^(ext-|external-|yt-|disc-|mb-)/.test(id);
      if (id && !isRemoteTemp) this.passports.set(id, p);
      return p;
    }
    return null;
  }

  /**
   * Force a live 1-click re-enrichment for a single track (used by Dashboard "Salute Metadati").
   */
  async reEnrichTrack(song, opts = {}) {
    if (!song || !song.id) return null;
    if (opts.fastPath !== false) {
      const fast = this.tryFastMigratePassport(song, null, { targetSchemaVersion: opts.targetSchemaVersion });
      if (fast) return fast;
    }
    const lookup = this.sanitizeLookup(song);
    const rawPrimary = lookup.artist;
    const normPrimary = lookup.normArtist;
    const cleanTitle = lookup.title;
    const cachedTrackKey = `${normPrimary}:${normStr(cleanTitle)}`;
    this.trackTagCache.delete(cachedTrackKey);
    const signals = await this.fetchLiveTrackSignals(song, true, { forceStructuredMetadata: true });
    const passport = this.synthesizePassport(song, signals);
    this.passports.set(String(song.id), passport);
    if (!opts.deferSave) this.scheduleSavePassports(true);
    return passport;
  }

  /**
   * Automatic metadata repair for Dashboard "Controlla & Ripara Metadati NAS".
   * Never touches audio files: only re-enriches Engine passports (throttled <= 1 req/s on MusicBrainz).
   */
  isRepairNeededPassport(p) {
    if (!p) return true;
    const warnings = Array.isArray(p.metadataWarnings) ? p.metadataWarnings : [];
    return (
      warnings.includes('missing_genre') ||
      warnings.includes('artist_fallback_only') ||
      warnings.includes('missing_bpm') ||
      warnings.includes('remaster_year_suspected') ||
      !p.vocalLanguage
    );
  }

  getMetadataRepairCandidates(nasTracks = []) {
    const list = Array.isArray(nasTracks) && nasTracks.length > 0
      ? nasTracks
      : [...this.passports.entries()]
          .filter(([id]) => !/^(ext-|external-|yt-|disc-|mb-)/.test(id))
          .map(([id, p]) => ({ id, artist: p.artist, title: p.title, album: '', year: p.year, bpm: p.bpm }));
    return list.filter((song) => {
      if (!song || !song.id || /^(ext-|external-|yt-|disc-|mb-)/.test(String(song.id))) return false;
      const p = this.getPassport(song);
      return this.isRepairNeededPassport(p);
    });
  }

  async runMetadataAuditRepair(nasTracks = [], opts = {}) {
    const startedAt = Date.now();
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
    const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : () => false;
    const targetSchemaVersion = Number(opts.targetSchemaVersion) === 12 ? 12 : (Number(opts.targetSchemaVersion) === 14 ? 14 : this.getActiveSchemaVersion());
    const forceRebuild = Boolean(opts.forceRebuild);
    const enrich = typeof opts.enrichTrack === 'function'
      ? opts.enrichTrack
      : (song) => this.reEnrichTrack(song, { targetSchemaVersion, deferSave: opts.deferSaveDuringRun !== false });
    const validNasList = (Array.isArray(nasTracks) ? nasTracks : []).filter(
      (s) => s && s.id && !/^(ext-|external-|yt-|disc-|mb-)/.test(String(s.id))
    );
    const candidates = forceRebuild
      ? (validNasList.length > 0 ? validNasList : this.getMetadataRepairCandidates([]))
      : this.getMetadataRepairCandidates(nasTracks);
    const total = candidates.length;
    const remainingManual = [];
    let processed = 0;
    let repaired = 0;
    const fastPathStats = { local: 0, rebuilt: 0, http: 0 };
    const sourceStats = { wikidata: 0, acousticbrainz: 0, musicbrainz: 0, deezer: 0, discogs: 0, itunes: 0, lrclib: 0, listenbrainz: 0, local_dsp: 0 };
    let wikidataPrepass = { queried: 0, fetched: 0, batches: 0, resolved: 0 };
    const prevFastCount = this._fastPathCount;
    let lastCurrent = null;

    const snap = (extra = {}) => ({
      running: !extra.finishedAt ? true : false,
      phase: forceRebuild ? 'rebuilding' : 'repairing',
      forceRebuild,
      schemaVersion: targetSchemaVersion,
      total,
      processed,
      repaired,
      fastPathMigrated: Math.max(0, this._fastPathCount - prevFastCount),
      sourceStats: { ...sourceStats },
      wikidataPrepass: { ...wikidataPrepass },
      percent: total > 0 ? Math.round((processed / total) * 1000) / 10 : 100,
      current: lastCurrent,
      remaining: remainingManual.length,
      remainingManual: remainingManual.slice(0, 200),
      startedAt,
      ...extra,
    });
    onProgress(snap({ running: true }));

    // Level 1 pre-pass: Wikidata REST (wbsearchentities + wbgetentities blocks of 50 Q-IDs, persisted 30 days).
    if (opts.enableWikidata !== false && candidates.length > 0) {
      try {
        const uniqueArtists = [...new Set(candidates.map((s) => this.sanitizeLookup(s).artist).filter(Boolean))];
        wikidataPrepass = { queried: uniqueArtists.length, fetched: 0, batches: 0, totalBatches: Math.ceil(uniqueArtists.length / WIKIDATA_BATCH_SIZE), resolved: 0 };
        onProgress(snap({ running: true, phase: 'wikidata', percent: 0 }));
        wikidataPrepass = await this.prefetchWikidataArtists(uniqueArtists, {
          fetcher: opts.wikidataFetcher,
          retryDelayMs: opts.wikidataRetryDelayMs,
          ttlMs: opts.wikidataCacheTtlMs,
          shouldStop,
          onProgress: (wp) => {
            wikidataPrepass = {
              queried: wp.queried,
              fetched: wp.fetched,
              batches: wp.batches,
              totalBatches: wp.totalBatches,
              resolved: wp.resolved,
              processedArtists: wp.processedArtists,
              totalArtists: wp.totalArtists,
            };
            const pct = wp.totalArtists > 0 ? Math.round((wp.processedArtists / wp.totalArtists) * 100) : 100;
            onProgress(snap({ running: true, phase: 'wikidata', percent: pct }));
          },
        });
      } catch {
        wikidataPrepass = { ...wikidataPrepass, error: true };
      }
      onProgress(snap({ running: true }));
    }

    const CONCURRENCY = Math.max(1, Math.min(8, Number(opts.concurrency) || 6));
    let cursor = 0;
    const worker = async () => {
      while (true) {
        if (shouldStop()) break;
        const idx = cursor++;
        if (idx >= candidates.length) break;
        const song = candidates[idx];
        lastCurrent = { id: String(song.id), artist: song.artist || '', title: song.title || '' };
        onProgress(snap({ running: true }));
        try {
          if (forceRebuild) {
            const rebuilt = this.rebuildPassportLocal(song, { targetSchemaVersion });
            if (rebuilt) fastPathStats.rebuilt++;
            else await enrich(song);
          } else {
            const local = opts.disableFastPath ? null : this.tryFastMigratePassport(song, null, { targetSchemaVersion });
            if (local) {
              fastPathStats.local++;
            } else {
              await enrich(song);
              fastPathStats.http++;
            }
          }
        } catch {}
        processed++;
        this.scheduleSavePassports();
        const p = this.getPassport(song);
        const pSources = Array.isArray(p?.sources) ? p.sources : [];
        for (const key of Object.keys(sourceStats)) {
          if (pSources.includes(key)) sourceStats[key]++;
        }
        if (this.isRepairNeededPassport(p)) {
          remainingManual.push({
            id: String(song.id),
            artist: p?.artist || song.artist || '',
            title: p?.title || song.title || '',
            metadataWarnings: Array.isArray(p?.metadataWarnings) ? p.metadataWarnings : [],
            missingVocalLanguage: !p?.vocalLanguage,
            vocalLanguage: p?.vocalLanguage || null,
          });
          if (remainingManual.length > 2000) remainingManual.splice(0, remainingManual.length - 2000);
        } else {
          repaired++;
        }
        onProgress(snap({ running: true }));
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    // Final full re-scan: only tracks that still need manual correction remain in the list.
    remainingManual.length = 0;
    for (const song of candidates) {
      const p = this.getPassport(song);
      if (this.isRepairNeededPassport(p)) {
        remainingManual.push({
          id: String(song.id),
          artist: p?.artist || song.artist || '',
          title: p?.title || song.title || '',
          metadataWarnings: Array.isArray(p?.metadataWarnings) ? p.metadataWarnings : [],
          missingVocalLanguage: !p?.vocalLanguage,
          vocalLanguage: p?.vocalLanguage || null,
        });
      }
    }
    const diskWrite = opts.skipSave ? { ok: true, skipped: true, count: this.passports.size } : this.savePassports();
    lastCurrent = null;
    const finalState = snap({
      running: false,
      phase: 'completed',
      percent: 100,
      diskWrite,
      fastPathStats,
      finishedAt: Date.now(),
      durationMs: Date.now() - startedAt,
    });
    onProgress(finalState);
    return finalState;
  }

  /**
   * Metadata Health Report for Dashboard "Salute Metadati" section.
   * Never modifies audio files — provides read-only diagnostics + actionable NAS tag suggestions.
   */
  getMetadataHealthReport(nasTracks = [], opts = {}) {
    const filter = String(opts.filter || 'all').trim().toLowerCase();
    const search = String(opts.search || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(200, Number(opts.limit) || 60));
    const offset = Math.max(0, Number(opts.offset) || 0);

    let total = 0;
    let completeCount = 0;
    let partialArtistFallbackCount = 0;
    let needsImprovementCount = 0;
    const warningCounts = {
      missing_genre: 0,
      artist_fallback_only: 0,
      remaster_year_suspected: 0,
      missing_bpm: 0,
      missing_vocal_language: 0,
      generic_tags_only: 0,
      unparsed_title: 0,
    };

    const items = [];
    const nasList = Array.isArray(nasTracks) && nasTracks.length > 0
      ? nasTracks
      : [...this.passports.entries()]
          .filter(([id]) => !/^(ext-|external-|yt-|disc-|mb-)/.test(id))
          .map(([id, p]) => ({ id, artist: p.artist, title: p.title, album: '', year: p.year, bpm: p.bpm }));

    for (const song of nasList) {
      const id = String(song?.id || '');
      if (!id || /^(ext-|external-|yt-|disc-|mb-)/.test(id)) continue;
      const p = this.getPassport(song);
      if (!p) continue;
      total++;

      const warnings = Array.isArray(p.metadataWarnings) ? p.metadataWarnings : [];
      for (const w of warnings) {
        if (Object.prototype.hasOwnProperty.call(warningCounts, w)) warningCounts[w]++;
      }
      if (!p.vocalLanguage) warningCounts.missing_vocal_language++;

      const hasValidMatrixIdentity = Array.isArray(p.genres)
        && p.genres.some((g) => Boolean(g && matrix.GENRE_NODES[g]));
      const hasLanguageAndScene = Boolean(p.vocalLanguage && String(p.scene || 'global').trim());
      // generic_tags_only is informational when a valid matrix identity and
      // language/scene already exist; it is not an actionable health error.
      const genericOnlyAdvisory = hasValidMatrixIdentity && hasLanguageAndScene;
      const actionableWarnings = warnings.filter((w) => w !== 'generic_tags_only');
      const mediumOnlyForGenericTags = p.confidence === 'medium' && genericOnlyAdvisory && actionableWarnings.length === 0;

      let bucket = 'complete';
      if (p.confidence === 'low' || actionableWarnings.includes('missing_genre') || actionableWarnings.includes('unparsed_title') || actionableWarnings.includes('remaster_year_suspected')) {
        bucket = 'needs_improvement';
        needsImprovementCount++;
      } else if (actionableWarnings.includes('artist_fallback_only') || (p.confidence === 'medium' && !mediumOnlyForGenericTags)) {
        bucket = 'partial';
        partialArtistFallbackCount++;
      } else {
        completeCount++;
      }

      if (filter !== 'all') {
        if (filter === 'complete' && bucket !== 'complete') continue;
        else if (filter === 'partial' && bucket !== 'partial') continue;
        else if (filter === 'needs_improvement' && bucket !== 'needs_improvement') continue;
        else if (filter === 'missing_vocal_language' && p.vocalLanguage) continue;
        else if (Object.prototype.hasOwnProperty.call(warningCounts, filter) && !warnings.includes(filter)) continue;
      }

      if (search) {
        const hay = `${p.artist || ''} ${p.title || ''} ${song.album || ''} ${(p.genres || []).join(' ')}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }

      items.push({
        id,
        artist: p.artist || song.artist || '',
        title: p.title || song.title || '',
        album: song.album || '',
        primaryGenre: p.genres?.[0] || '',
        primaryMacro: p.primaryMacro || '',
        genres: p.genres || [],
        year: p.year || null,
        bpm: p.bpm || null,
        estimatedBpm: p.estimatedBpm === true || p.audioVector?.bpmEstimated === true,
        scene: p.scene || 'global',
        vocalLanguage: p.vocalLanguage || null,
        contextEcosystem: p.contextEcosystem || null,
        contextFranchise: p.contextFranchise || null,
        seasonalLock: p.seasonalLock || null,
        danceability: typeof p.danceability === 'number' ? p.danceability : (p.audioVector?.danceability ?? null),
        acousticness: typeof p.acousticness === 'number' ? p.acousticness : (p.audioVector?.acousticness ?? null),
        confidence: p.confidence || 'medium',
        bucket,
        metadataWarnings: warnings,
        hasManualOverride: Boolean(this.manualOverrides.has(id)),
        manualOverride: this.manualOverrides.get(id) || null,
      });
    }

    // Sort worst anomalies first so actionable tracks appear at the top
    items.sort((a, b) => {
      const rank = { low: 0, medium: 1, high: 2 };
      const rDiff = (rank[a.confidence] ?? 1) - (rank[b.confidence] ?? 1);
      if (rDiff !== 0) return rDiff;
      return (b.metadataWarnings.length - a.metadataWarnings.length) || a.artist.localeCompare(b.artist);
    });

    const pct = (n) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);
    return {
      schemaVersion: this.getActiveSchemaVersion(),
      totalTracks: total,
      kpi: {
        complete: { count: completeCount, percent: pct(completeCount) },
        partial: { count: partialArtistFallbackCount, percent: pct(partialArtistFallbackCount) },
        needsImprovement: { count: needsImprovementCount, percent: pct(needsImprovementCount) },
      },
      warningCounts,
      filteredTotal: items.length,
      offset,
      limit,
      items: items.slice(offset, offset + limit),
    };
  }

  /**
   * Live cataloging progress & statistics (for /api/catalog/status and /catalog dashboard).
   * Counts only local NAS tracks (ignores transient ext-/remote discovery IDs).
   */
  getProgressStats(totalNasTracks = 0) {
    let nasBuilt = 0;
    let deep = 0;
    let withLastFmTrack = 0;
    let withMusicBrainz = 0;
    let withDeezer = 0;
    let withBpm = 0;
    let outliers = 0;

    for (const [id, p] of this.passports.entries()) {
      if (/^(ext-|external-|yt-|disc-|mb-)/.test(id)) continue;
      nasBuilt++;
      if (p.deepEnriched) deep++;
      if (p.isAcousticOutlier) outliers++;
      if (p.bpm) withBpm++;
      const srcs = Array.isArray(p.sources) ? p.sources : [];
      if (srcs.includes('lastfm_track')) withLastFmTrack++;
      if (srcs.includes('musicbrainz')) withMusicBrainz++;
      if (srcs.includes('deezer')) withDeezer++;
    }

    const total = Math.max(totalNasTracks, nasBuilt);
    const remaining = Math.max(0, total - deep);
    const pct = total > 0 ? Math.min(100, Math.round((deep / total) * 1000) / 10) : 100;
    const elapsedMin = Math.max(0.2, (Date.now() - this._sessionStartAt) / 60000);
    const ratePerMin = this._totalEnrichedThisSession > 5
      ? Math.round((this._totalEnrichedThisSession / elapsedMin) * 10) / 10
      : 35;
    const etaMinutes = remaining === 0 ? 0 : Math.ceil(remaining / Math.max(ratePerMin, 5));

    return {
      status: remaining === 0 ? 'completed' : (this._bgRunning ? 'running' : 'scheduled'),
      totalTracks: total,
      passportsBuilt: nasBuilt,
      deepEnriched: deep,
      remaining,
      percentComplete: pct,
      rateTracksPerMin: ratePerMin,
      estimatedMinutesLeft: etaMinutes,
      isRunningNow: this._bgRunning,
      lastBatchFinishedAt: this._lastFinishedAt,
      sourcesBreakdown: {
        withLastFmTrack,
        withMusicBrainz,
        withDeezer,
        withRealBpm: withBpm,
        acousticOutliers: outliers,
      },
      recentEnriched: this.recentEnriched.slice(0, 12),
    };
  }

  /**
   * Background deep-enrichment worker: runs 4 parallel workers (with MusicBrainz strictly
   * serialized at <= 1 req/sec) continuously until all pending tracks are enriched!
   */
  async runBackgroundDeepCatalog(nasTracks, maxPerRun = 500) {
    if (this._bgRunning || !Array.isArray(nasTracks) || nasTracks.length === 0) return;
    this._bgRunning = true;
    this._startedBatchAt = Date.now();
    this._enrichedInCurrentRun = 0;
    try {
      const pending = nasTracks.filter((t) => {
        const p = this.passports.get(String(t.id));
        return !p || !p.deepEnriched;
      });
      if (pending.length === 0) return;

      // Prioritize acoustic outliers & tracks with missing BPM/genre first!
      pending.sort((a, b) => {
        const pA = this.passports.get(String(a.id));
        const pB = this.passports.get(String(b.id));
        const prioA = (pA?.isAcousticOutlier ? 3 : 0) + (!pA?.bpm ? 1 : 0);
        const prioB = (pB?.isAcousticOutlier ? 3 : 0) + (!pB?.bpm ? 1 : 0);
        return prioB - prioA;
      });

      const batch = pending.slice(0, maxPerRun);
      console.log(`[Cataloger] Background deep-enriching ${batch.length}/${pending.length} tracks (4 parallel workers)...`);
      let cursorIdx = 0;
      let done = 0;

      const worker = async () => {
        while (cursorIdx < batch.length) {
          const song = batch[cursorIdx++];
          if (!song) break;
          const signals = await this.fetchLiveTrackSignals(song, true);
          const passport = this.synthesizePassport(song, signals);
          this.passports.set(String(song.id), passport);
          done++;
          this._enrichedInCurrentRun = done;
          this._totalEnrichedThisSession++;
          this.recentEnriched.unshift({
            artist: passport.artist,
            title: passport.title,
            genres: passport.genres,
            scene: passport.scene,
            bpm: passport.bpm,
            energy: passport.energy,
            outlier: passport.isAcousticOutlier,
            sources: passport.sources,
          });
          if (this.recentEnriched.length > 12) this.recentEnriched.pop();
          if (done % 30 === 0) {
            this.scheduleSavePassports(true);
          }
        }
      };

      await Promise.all([worker(), worker(), worker(), worker()]);
      matrix.learnCooccurrenceEdges(this.passports.values());
      this.scheduleSavePassports(true);
      this._lastFinishedAt = new Date().toISOString();
      console.log(`[Cataloger] Deep-enriched ${done} tracks. Total deep-enriched: ${[...this.passports.values()].filter((p) => p.deepEnriched).length}/${this.passports.size}`);
    } catch (e) {
      console.warn('[Cataloger] Background worker error:', e.message);
    } finally {
      this._bgRunning = false;
    }
  }
}

module.exports = {
  TrackCataloger,
  PASSPORT_SCHEMA_VERSION,
  REMASTER_EDITION_RE,
  isJunkRawTag,
  estimateTrackEnergy,
  estimateTrackValence,
  estimateTrackElectronicity,
  estimateTrackBpm,
  estimateTrackDanceability,
  estimateTrackAcousticness,
};
