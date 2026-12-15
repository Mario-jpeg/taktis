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

const DATA_DIR = process.env.DATA_DIR || __dirname;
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
const PROTECTED_THEME_GENRES = new Set(['holiday', 'children-cartoon', 'comedy-music']);
const POST_1998_GENRES = new Set(['reggaeton', 'latin-trap', 'trap', 'drill', 'dubstep', 'hyperpop', 'edm-bigroom', 'phonk', 'afrobeats']);
const PASSPORT_SCHEMA_VERSION = 13;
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
  'hyperpop', 'phonk', 'edm-bigroom',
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
  'pop', 'rock', 'indie', 'indie pop', 'indie-pop', 'alternative', 'alternativa',
  'alternative & indie', 'alternative music', 'alt', 'electronic', 'electronica',
  'electro', 'dance', 'mainstream-pop', 'alt-rock', 'pop-rock', 'indietronica',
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

function isMatchingArtistName(expectedNorm, candidateStr) {
  const e = normStr(expectedNorm);
  const c = normStr(candidateStr);
  if (!e || !c) return false;
  if (e === c || e.includes(c) || c.includes(e)) return true;
  const eTokens = e.split(' ').filter((w) => w.length >= 3 && w !== 'the');
  const cTokens = new Set(c.split(' ').filter((w) => w.length >= 3 && w !== 'the'));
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
      if (fs.existsSync(PASSPORTS_FILE)) {
        const raw = JSON.parse(fs.readFileSync(PASSPORTS_FILE, 'utf8'));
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
      if (fs.existsSync(ARTIST_COUNTRY_FILE)) {
        const raw = JSON.parse(fs.readFileSync(ARTIST_COUNTRY_FILE, 'utf8'));
        for (const [k, v] of Object.entries(raw || {})) {
          if (v) this.artistCountry.set(k, v);
        }
      }
    } catch {}

    try {
      if (fs.existsSync(PASSPORT_OVERRIDES_FILE)) {
        const raw = JSON.parse(fs.readFileSync(PASSPORT_OVERRIDES_FILE, 'utf8'));
        for (const [k, v] of Object.entries(raw || {})) {
          if (v && typeof v === 'object') this.manualOverrides.set(String(k), v);
        }
        if (this.manualOverrides.size > 0) {
          console.log(`[Cataloger] Loaded ${this.manualOverrides.size} local manual passport overrides.`);
        }
      }
    } catch {}
  }

  saveManualOverrides() {
    try {
      const obj = {};
      for (const [k, v] of this.manualOverrides.entries()) obj[k] = v;
      atomicWriteJsonSync(PASSPORT_OVERRIDES_FILE, obj);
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
    p.energy = typeof p.energy === 'number' ? p.energy : estimateTrackEnergy(p.genres, p.bpm, p.moods);
    p.valence = estimateTrackValence(p.genres, p.bpm, p.moods, p.title);
    p.electronicity = estimateTrackElectronicity(p.genres, p.moods, p.title);
    const bpmEst = estimateTrackBpm(p.genres, p.bpm);
    p.audioVector = {
      energy: p.energy,
      valence: p.valence,
      electronicity: p.electronicity,
      bpm: bpmEst.bpm,
      bpmEstimated: bpmEst.estimated,
    };
    p.coords = matrix.computeTrack3DCoords(p.genres, {
      energy: p.energy,
      tempo: bpmEst.bpm,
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

  scheduleSavePassports(immediate = false) {
    const flush = () => {
      try {
        const obj = {};
        for (const [k, v] of this.passports.entries()) obj[k] = v;
        atomicWriteJsonSync(PASSPORTS_FILE, obj);
      } catch (e) {
        console.warn('[Cataloger] Failed saving track_passports.json:', e.message);
      }
    };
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

  scheduleSaveCountries() {
    if (this._countrySaveTimer) return;
    this._countrySaveTimer = setTimeout(() => {
      this._countrySaveTimer = null;
      try {
        const obj = {};
        for (const [k, v] of this.artistCountry.entries()) obj[k] = v;
        atomicWriteJsonSync(ARTIST_COUNTRY_FILE, obj);
      } catch {}
    }, 4000);
  }

  computeArtistEnergyBaselines() {
    this.artistMedianEnergy.clear();
  }

  /**
   * Detect scene/language cleanly from MusicBrainz country + track/artist tags (no manual blacklist).
   */
  detectScene(song, rawTags = [], genres4 = [], mbCountry = '', artistRawTags = []) {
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
      ITALIAN_MARKERS.test(artistAndId3) ||
      ITALIAN_MARKERS.test(joined) ||
      genres4.some((g) => g.startsWith('italian-') || g === 'cantautorato')
    ) {
      return 'italian';
    }
    // Verified Italian title/artist lexicon when country is unknown (prevents false 'global' on Italian Discovery tracks)
    if (!cc && ITALIAN_LEXICON_RE.test(`${song.title || ''} ${song.artist || ''}`)) {
      const itHits = (`${song.title || ''} ${song.artist || ''}`).match(new RegExp(ITALIAN_LEXICON_RE.source, 'gi')) || [];
      if (itHits.length >= 2 || /[àèéìòù]/.test(String(song.title || ''))) {
        return 'italian';
      }
    }
    if (typeof this.detectLegacyScene === 'function') {
      try {
        const legacy = this.detectLegacyScene(song, []);
        if (legacy === 'LANG_IT') return 'italian';
        if (legacy === 'LANG_ES' && !NON_LATIN_COUNTRIES.has(cc)) return 'latin';
        if (legacy === 'LANG_KR') return 'kpop';
        if (legacy === 'LANG_JP') return 'jpop';
      } catch {}
    }
    if (cc === 'KR' || KOREAN_MARKERS.test(joined) || gSet.has('k-pop')) return 'kpop';
    if (cc === 'JP' || JAPANESE_MARKERS.test(joined) || gSet.has('j-pop') || gSet.has('city-pop') || gSet.has('anime-ost')) return 'jpop';

    const latinCountry = ['ES', 'MX', 'CO', 'PR', 'AR', 'BR', 'CL', 'CU', 'DO', 'VE', 'PE', 'UY'].includes(cc);
    const strongLatinIdentity = latinCountry || SPANISH_LATIN_MARKERS.test(artistAndId3);
    const hasLatinGenre = gSet.has('reggaeton') || gSet.has('latin-pop') || gSet.has('latin-trap') || gSet.has('salsa') || gSet.has('bachata');
    // Guard: do not flip a non-Latin country artist (e.g. Norwegian electro or US pop/R&B) to 'latin' from a noisy single track tag
    if (strongLatinIdentity || (!NON_LATIN_COUNTRIES.has(cc) && (SPANISH_LATIN_MARKERS.test(joined) || (hasLatinGenre && genres4[0] && ['reggaeton', 'latin-pop', 'latin-trap', 'salsa', 'bachata'].includes(genres4[0]) && !/\b(pop|r&b|rnb|electro|electronica|indietronica|hip hop|rap|rock)\b/i.test(artistAndId3))))) {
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
    const amMoodList = Array.isArray(externalSignals.moods) ? externalSignals.moods : [];
    const realEnergy = typeof externalSignals.energy === 'number' && Number.isFinite(externalSignals.energy)
      ? Math.max(0.05, Math.min(0.98, externalSignals.energy))
      : null;
    const rawRealTempo = typeof externalSignals.deezerBpm === 'number' && externalSignals.deezerBpm > 40
      ? Math.round(externalSignals.deezerBpm)
      : (typeof song.bpm === 'number' && song.bpm > 40 ? Math.round(song.bpm) : null);
    const artistRawTags = this.artistTagCache.get(normPrimary) || externalSignals.artistTags || [];
    const isAcousticOutlier = false;

    // Anti-Remaster Original Year Resolution
    const titleAlbumStr = `${song.title || ''} ${song.album || ''}`;
    const isRemasterSuspected = REMASTER_EDITION_RE.test(titleAlbumStr);
    const mbOrigYear = Number(externalSignals.mbOriginalYear || 0);
    const dzYear = Number(externalSignals.deezerYear || 0);
    const id3Year = Number(song.year || 0);
    const currentYear = new Date().getFullYear() + 1;
    const validY = (y) => Number.isFinite(y) && y >= 1920 && y <= currentYear;
    let resolvedYear = null;
    if (validY(mbOrigYear)) {
      resolvedYear = mbOrigYear;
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
    const cachedTrackKey = `${normPrimary}:${normStr(cleanTrackTitleForSearch(song.title || '', rawPrimary))}`;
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

    const id3Raw = [];
    if (song.genre) id3Raw.push(...String(song.genre).split(/[,;\/|]+/));
    if (Array.isArray(song.genres)) {
      for (const gObj of song.genres) {
        if (gObj?.name) id3Raw.push(String(gObj.name));
      }
    }
    const id3Uniq = [...new Set(id3Raw.map((s) => s.trim()).filter((s) => s && !isJunkRawTag(s)))];
    id3Uniq.forEach((p) => {
      if (addVote(p, 2.0)) trackValidHits++;
    });

    // === STAGE 2: ALBUM-LEVEL SIGNALS (Only if track has NO valid genre or only generic tags) ===
    const dzGenres = Array.isArray(externalSignals.deezerGenres) ? externalSignals.deezerGenres : [];
    let albumValidHits = 0;
    const trackHasSpecificGenre = trackValidHits > 0 && specificTagsSeen.size > 0;
    if (!trackHasSpecificGenre) {
      const albumWeight = trackValidHits === 0 ? 1.8 : 0.9;
      dzGenres.forEach((g) => {
        if (addVote(g, albumWeight, true)) albumValidHits++;
      });
    }

    // === STAGE 3: ARTIST-LEVEL FALLBACK (ONLY if Track + Album produced ZERO valid genres!) ===
    let usedArtistFallbackOnly = false;
    let artistValidHits = 0;
    if (trackValidHits === 0 && albumValidHits === 0) {
      artistRawTags.slice(0, 10).forEach((tag, idx) => {
        const rankDecay = Math.max(0.35, 1.0 - idx * 0.09);
        if (addVote(tag, 1.15 * rankDecay, true)) artistValidHits++;
      });
      if (artistValidHits > 0) usedArtistFallbackOnly = true;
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
      : [...lfmTrackTags, ...mbTrackTags, ...id3Uniq, ...(!trackHasSpecificGenre ? dzGenres : [])];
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
    const preCheckCountry = String(externalSignals.mbCountry || this.artistCountry.get(normPrimary) || '').toUpperCase();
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

    // Sort candidate micro-genres by score
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);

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
      if (genres4.length >= 1 && !GENERIC_NUANCE_SUPPRESS.has(genres4[0]) && GENERIC_NUANCE_SUPPRESS.has(gId)) {
        // Suppress generic pop/rock/indie-pop in G2-G4 when the track already has a specific primary identity
        continue;
      }
      if (!genres4.includes(gId)) genres4.push(gId);
    }
    if (genres4.length > 1 && HEAVY_ROCK_METAL_G1.has(genres4[0])) {
      genres4 = genres4.filter((g, idx) => idx === 0 || !POP_PAD_BLACKLIST.has(g) || (votes.get(g) || 0) >= 2.0);
    }
    if (genres4.length > 1 && !SOUNDTRACK_THEME_GENRES.has(genres4[0])) {
      genres4 = genres4.filter((g, idx) => idx === 0 || !SOUNDTRACK_THEME_GENRES.has(g) || (votes.get(g) || 0) >= 2.5);
    }

    let missingGenreFallback = false;
    if (genres4.length === 0) {
      if (Array.isArray(externalSignals.fallbackGenres) && externalSignals.fallbackGenres.length > 0) {
        for (const fg of externalSignals.fallbackGenres) {
          if (fg && matrix.GENRE_NODES[fg] && !genres4.includes(fg)) {
            genres4.push(fg);
            if (genres4.length >= 4) break;
          }
        }
      }
    }
    const mbCountry = externalSignals.mbCountry || this.artistCountry.get(normPrimary) || '';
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
      genres4.push(nbrs[0].id);
    }

    const allRawTags = [...lfmTrackTags, ...mbTrackTags, ...dzGenres, ...artistRawTags, ...amMoodList];
    let scene = this.detectScene(song, allRawTags, genres4, mbCountry, artistRawTags);
    if (scene === 'global' && externalSignals.fallbackScene && votes.size === 0) {
      scene = externalSignals.fallbackScene;
    }

    // Continuous Audio/Mood Vector (NEVER null!)
    const bpmInfo = estimateTrackBpm(genres4, rawRealTempo);
    const effectiveEnergy = realEnergy !== null
      ? Math.round(realEnergy * 1000) / 1000
      : estimateTrackEnergy(genres4, bpmInfo.bpm, amMoodList);
    const effectiveValence = estimateTrackValence(genres4, bpmInfo.bpm, amMoodList, song.title || '');
    const effectiveElectronicity = estimateTrackElectronicity(genres4, amMoodList, song.title || '');
    const primaryMacro = String(matrix.GENRE_NODES[genres4[0]]?.macro || matrix.GENRE_NODES[genres4[0]]?.family || 'other');

    const acoustics = {
      energy: effectiveEnergy,
      tempo: bpmInfo.bpm,
      moods: amMoodList,
    };
    const coords = matrix.computeTrack3DCoords(genres4, acoustics);

    const sources = [];
    if (lfmTrackTags.length > 0) sources.push('lastfm_track');
    if (mbTrackTags.length > 0 || mbCountry || validY(mbOrigYear)) sources.push('musicbrainz');
    if (dzGenres.length > 0 || externalSignals.deezerBpm) sources.push('deezer');
    if (id3Uniq.length > 0) sources.push('id3_track');
    if (usedArtistFallbackOnly) sources.push('artist_fallback');

    // Confidence & Anomaly Flags
    const metadataWarnings = [];
    if (missingGenreFallback) metadataWarnings.push('missing_genre');
    if (usedArtistFallbackOnly) metadataWarnings.push('artist_fallback_only');
    if (isRemasterSuspected && !validY(mbOrigYear) && (!resolvedYear || resolvedYear >= 1998)) {
      metadataWarnings.push('remaster_year_suspected');
    }
    if (rawRealTempo === null) metadataWarnings.push('missing_bpm');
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
      bpm: rawRealTempo,
      energy: effectiveEnergy,
      valence: effectiveValence,
      electronicity: effectiveElectronicity,
      audioVector: {
        energy: effectiveEnergy,
        valence: effectiveValence,
        electronicity: effectiveElectronicity,
        bpm: bpmInfo.bpm,
        bpmEstimated: bpmInfo.estimated,
      },
      embedding2d: null,
      moods: amMoodList.slice(0, 5),
      year: resolvedYear,
      originalYear: validY(mbOrigYear) ? mbOrigYear : resolvedYear,
      isAcousticOutlier,
      confidence,
      metadataWarnings,
      cascadeLevel: missingGenreFallback ? 'fallback' : (trackValidHits > 0 ? 'track' : (albumValidHits > 0 ? 'album' : 'artist')),
      deepEnriched: Boolean(externalSignals.deepEnriched),
      passportVersion: PASSPORT_SCHEMA_VERSION,
      catalogSchemaVersion: PASSPORT_SCHEMA_VERSION,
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
    for (const song of nasTracks) {
      const id = String(song.id || '');
      if (!id) continue;
      const existing = this.passports.get(id);
      if (existing && existing.deepEnriched) {
        let dirty = false;
        // Auto-heal stale passports on schema upgrade (canonical keys, BPM physics, alt-rock catch-all, scene guard)
        if ((existing.passportVersion || 1) < PASSPORT_SCHEMA_VERSION) {
          const prevPrimaryArtist = String(existing.primaryArtist || '');
          const canonicalMeta = normalizer.buildCanonicalTrackKey(song.artist || existing.artist || '', song.title || existing.title || '');
          existing.primaryArtist = canonicalMeta.primaryArtist;
          existing.featuredArtists = canonicalMeta.featuredArtists;
          existing.canonicalKey = canonicalMeta.canonicalKey;
          existing.canonicalTitleKey = canonicalMeta.canonicalTitleKey;

          const normPrimary = canonicalMeta.primaryArtistNormalized || normStr(canonicalMeta.primaryArtist);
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
            genres[0] === 'alt-rock' &&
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
            const preserved = genres.filter((g) => g !== 'alt-rock' && g !== 'indie-rock' && g !== 'post-punk-revival' && g !== 'cantautorato' && g !== 'italian-pop');
            genres = ['cantautorato', 'italian-pop', ...preserved].slice(0, 4);
            if (genres.length < 4 && !genres.includes('singer-songwriter')) genres.push('singer-songwriter');
            if (genres.length < 4 && !genres.includes('blues')) genres.push('blues');
            dirty = true;
          }
          // 1. BPM physics heal: remove acoustic-ballad/calm tags from >= 135 BPM tracks
          if (typeof existing.bpm === 'number' && existing.bpm >= 135) {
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
          existing.energy = typeof existing.energy === 'number'
            ? existing.energy
            : estimateTrackEnergy(existing.genres, bpmEst.bpm, existing.moods);
          existing.valence = typeof existing.valence === 'number'
            ? existing.valence
            : estimateTrackValence(existing.genres, bpmEst.bpm, existing.moods, existing.title || song.title);
          existing.electronicity = typeof existing.electronicity === 'number'
            ? existing.electronicity
            : estimateTrackElectronicity(existing.genres, existing.moods, existing.title || song.title);
          existing.audioVector = {
            energy: existing.energy,
            valence: existing.valence,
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
          existing.passportVersion = PASSPORT_SCHEMA_VERSION;
          existing.catalogSchemaVersion = PASSPORT_SCHEMA_VERSION;
          dirty = true;
          upgraded++;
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
    if (created > 0 || upgraded > 0) {
      this.scheduleSavePassports(true);
    }
    console.log(`[Cataloger] Fast-pass complete: ${this.passports.size} total passports (${created} newly built, ${upgraded} schema-healed, ${learned} matrix edges learned).`);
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
  async fetchLiveTrackSignals(song, includeMusicBrainz = true) {
    const rawPrimary = extractPrimaryArtistName(song.artist || '');
    const normPrimary = normStr(rawPrimary);
    const cleanTitle = cleanTrackTitleForSearch(song.title || '', rawPrimary);
    const cachedTrackKey = `${normPrimary}:${normStr(cleanTitle)}`;
    const preCachedLfm = this.trackTagCache.get(cachedTrackKey) || [];
    const existingPassport = song?.id ? this.passports.get(String(song.id)) : null;

    const signals = {
      lastFmTrackTags: Array.isArray(preCachedLfm) ? [...preCachedLfm] : [],
      deezerGenres: [],
      deezerBpm: null,
      deezerYear: null,
      mbTrackTags: [],
      mbOriginalYear: null,
      mbCountry: this.artistCountry.get(normPrimary) || '',
      deepEnriched: true,
    };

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
        const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=1`, { signal: ctrl.signal })
          .then((r) => (r.ok ? r.json() : null))
          .finally(() => clearTimeout(t));
        const hit = Array.isArray(res?.data) ? res.data[0] : null;
        if (!hit || !isMatchingArtistName(normPrimary, hit.artist?.name || '')) return;

        if (hit.id && (!alreadyHasBpm || !alreadyHasYear)) {
          const ctrl2 = new AbortController();
          const t2 = setTimeout(() => ctrl2.abort(), 2500);
          const detail = await fetch(`https://api.deezer.com/track/${hit.id}`, { signal: ctrl2.signal })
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
            const alb = await fetch(`https://api.deezer.com/album/${albId}`, { signal: ctrl3.signal })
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

    // Run Last.fm + Deezer in parallel first
    await Promise.all([lfmPromise, dzPromise]);

    // 3. MusicBrainz API — ONLY called if artist country is unknown OR track still has < 2 genre tags!
    if (includeMusicBrainz && rawPrimary) {
      const headers = { 'User-Agent': 'TaktisEngine/3.0 (https://github.com/taktis-music/taktis)', Accept: 'application/json' };
      if (!signals.mbCountry && normPrimary && !this.artistCountry.has(normPrimary)) {
        // Reserve key immediately so concurrent workers don't duplicate lookup for same artist
        this.artistCountry.set(normPrimary, '');
        try {
          await this.enqueueMusicBrainz(async () => {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 3500);
            const aRes = await fetch(
              `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(`"${rawPrimary}"`)}&limit=1&fmt=json`,
              { headers, signal: ctrl.signal }
            ).then((r) => (r.ok ? r.json() : null)).finally(() => clearTimeout(t));
            const firstArt = Array.isArray(aRes?.artists) ? aRes.artists[0] : null;
            if (firstArt && isMatchingArtistName(normPrimary, firstArt.name || '')) {
              const country = firstArt.country || firstArt.area?.['iso-3166-1-codes']?.[0] || 'UNKNOWN';
              signals.mbCountry = country === 'UNKNOWN' ? '' : country;
              this.artistCountry.set(normPrimary, country);
              this.scheduleSaveCountries();
              if (Array.isArray(firstArt.tags)) {
                const artTags = firstArt.tags
                  .filter((x) => (x.count || 0) >= 1 && x.name)
                  .sort((a, b) => (b.count || 0) - (a.count || 0))
                  .slice(0, 5)
                  .map((x) => String(x.name).toLowerCase());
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
              }
            }
          });
        } catch {}
      } else if (signals.mbCountry === 'UNKNOWN') {
        signals.mbCountry = '';
      }

      // Recording lookup when tags are sparse OR when remaster/deluxe/edition original first-release-date is needed
      const needsOriginalYear = REMASTER_EDITION_RE.test(`${song.title || ''} ${song.album || ''}`) || !song.year;
      if ((signals.lastFmTrackTags.length < 2 && signals.deezerGenres.length === 0 || needsOriginalYear) && cleanTitle) {
        try {
          await this.enqueueMusicBrainz(async () => {
            const ctrl2 = new AbortController();
            const t2 = setTimeout(() => ctrl2.abort(), 3500);
            const mbUrl = song.musicBrainzId
              ? `https://musicbrainz.org/ws/2/recording/${encodeURIComponent(song.musicBrainzId)}?inc=tags+genres+releases&fmt=json`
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
        } catch {}
      }
    }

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
      this.fetchLiveTrackSignals(song, false),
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
  async reEnrichTrack(song) {
    if (!song || !song.id) return null;
    const rawPrimary = extractPrimaryArtistName(song.artist || '');
    const normPrimary = normStr(rawPrimary);
    const cleanTitle = cleanTrackTitleForSearch(song.title || '', rawPrimary);
    const cachedTrackKey = `${normPrimary}:${normStr(cleanTitle)}`;
    this.trackTagCache.delete(cachedTrackKey);
    const signals = await this.fetchLiveTrackSignals(song, true);
    const passport = this.synthesizePassport(song, signals);
    this.passports.set(String(song.id), passport);
    this.scheduleSavePassports(true);
    return passport;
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

      let bucket = 'complete';
      if (p.confidence === 'low' || warnings.includes('missing_genre') || warnings.includes('unparsed_title') || warnings.includes('remaster_year_suspected') || warnings.includes('generic_tags_only')) {
        bucket = 'needs_improvement';
        needsImprovementCount++;
      } else if (warnings.includes('artist_fallback_only') || p.confidence === 'medium') {
        bucket = 'partial';
        partialArtistFallbackCount++;
      } else {
        completeCount++;
      }

      if (filter !== 'all') {
        if (filter === 'complete' && bucket !== 'complete') continue;
        else if (filter === 'partial' && bucket !== 'partial') continue;
        else if (filter === 'needs_improvement' && bucket !== 'needs_improvement') continue;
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
        estimatedBpm: p.audioVector?.bpm || null,
        scene: p.scene || 'global',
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
      schemaVersion: PASSPORT_SCHEMA_VERSION,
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
};
