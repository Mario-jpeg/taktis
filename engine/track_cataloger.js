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

function atomicWriteJsonSync(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(value), 'utf8');
  fs.renameSync(tempPath, filePath);
}

const ITALIAN_MARKERS = /\b(italian|italiano|italiana|cantautor|napoli|neapolitan|sanremo|itpop|musica italiana)\b/i;
const SPANISH_LATIN_MARKERS = /\b(reggaeton|latin|latino|bachata|salsa|urbano|spanish|espanol|cumbia|flamenco|samba|bossa|mpb|musica latina|pop latino)\b/i;
const NON_LATIN_COUNTRIES = new Set(['US', 'GB', 'UK', 'CA', 'AU', 'NZ', 'NO', 'SE', 'DK', 'FI', 'DE', 'FR', 'NL', 'BE', 'IT', 'IE', 'AT', 'CH', 'JP', 'KR', 'RU', 'PL']);
const EXPLICIT_ROCK_METAL_RE = /\b(rock|metal|punk|grunge|hardcore|stoner|shoegaze|post-punk|britpop|emo|screamo|thrash|deathcore|metalcore|nu-metal)\b/i;
const CALM_BALLAD_GENRES = new Set(['acoustic-ballad', 'piano-ballad', 'ambient', 'ambient-pop', 'downtempo', 'chillwave', 'lo-fi-hiphop', 'bossa-nova']);
const FAST_CLUB_GENRES = new Set(['dance-pop', 'eurobeat', 'edm-bigroom', 'hardstyle', 'techno', 'drum-and-bass', 'house', 'club-pop', 'hyperpop']);
const PROTECTED_THEME_GENRES = new Set(['holiday', 'children-cartoon', 'comedy-music']);
const POST_1998_GENRES = new Set(['reggaeton', 'latin-trap', 'trap', 'drill', 'dubstep', 'hyperpop', 'edm-bigroom', 'phonk', 'afrobeats']);
const PASSPORT_SCHEMA_VERSION = 11;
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
const NORDIC_LANG_RE = /\b(finnish|suomi|suomipop|iskelm[aä]|swedish|svenska|norsk|dansk|muille|mit[aä][aä]n|herkkukauppa|naparengas|silkkii|rakastan|kaikki|y[oö]ss[aä]|el[aä]m[aä])\b/i;
const GERMAN_LANG_RE = /\b(deutschrap|schlager|german\s*pop|volksmusik|weihnachtslieder|liebe|nicht|immer|wieder|sch[oö]n)\b/i;
const SLAVIC_SCRIPT_RE = /[\u0400-\u04FF]/;
const TURKISH_LANG_RE = /[şğıŞĞİ]|\b(turkish|t[uü]rk[cç]e|arabesk)\b/i;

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
    if (TURKISH_LANG_RE.test(titleAndArtist) || TURKISH_LANG_RE.test(artistAndId3)) return 'turkish';
    if (NORDIC_LANG_RE.test(titleAndArtist) || NORDIC_LANG_RE.test(artistAndId3)) return 'nordic';
    if (GERMAN_LANG_RE.test(titleAndArtist) && !/\b(english|american|british)\b/i.test(artistAndId3)) return 'german';
    return 'global';
  }

  /**
   * Core Per-Track 4-Genre Scoring Engine.
   * Combines Track Tags (highest), Deezer album/track genre,
   * MusicBrainz recording tags, Featuring artists, and Artist tags.
   */
  synthesizePassport(song, externalSignals = {}) {
    const id = String(song.id || '');
    const canonicalMeta = normalizer.buildCanonicalTrackKey(song.artist || '', song.title || '');
    const rawPrimary = canonicalMeta.primaryArtist || extractPrimaryArtistName(song.artist || '');
    const normPrimary = canonicalMeta.primaryArtistNormalized || normStr(rawPrimary);
    const amMoodList = [];
    const realEnergy = null;
    const realTempo = typeof externalSignals.deezerBpm === 'number' && externalSignals.deezerBpm > 40
      ? Math.round(externalSignals.deezerBpm)
      : (song.bpm || null);
    const artistRawTags = this.artistTagCache.get(normPrimary) || externalSignals.artistTags || [];
    const isAcousticOutlier = false;

    // Weighted vote accumulator over canonical micro-genre IDs
    const BROAD_RAW_TAGS = new Set([
      'rock', 'alternative', 'alternativa', 'alternative & indie', 'alternative music', 'alt',
      'pop', 'electronic', 'electronica', 'electro', 'indie', 'music',
      'dance', 'female vocalists', 'male vocalists', 'seen live',
      'favorites', 'favourite', '00s', '90s', '10s', '20s',
    ]);
    const trackYear = Number(externalSignals.deezerYear || song.year || 0);
    const votes = new Map();
    const addVote = (rawTag, weight, isBroadSource = false) => {
      const cleanedRaw = String(rawTag || '').toLowerCase().trim();
      if (!cleanedRaw) return;
      let g = matrix.normalizeRawTagToGenre(cleanedRaw);
      if (!g) return;
      if (g === 'hip-hop-classic' && trackYear >= 2014 && /^(hip[\s-]*hop|rap)$/i.test(cleanedRaw)) {
        g = 'hip-hop-modern';
      } else if (g === 'alt-rock' && trackYear > 1940 && trackYear < 1990 && cleanedRaw === 'rock') {
        g = 'classic-rock';
      }
      let adjW = weight;
      if (BROAD_RAW_TAGS.has(cleanedRaw)) {
        adjW *= isBroadSource ? 0.22 : 0.35;
      } else if (cleanedRaw === 'soundtrack' || cleanedRaw === 'ost') {
        adjW *= 0.35; // Movie soundtracks (e.g. Eminem Lose Yourself) shouldn't override Hip-Hop/Rock!
      }
      votes.set(g, (votes.get(g) || 0) + adjW);
    };

    // 1. Track-level Last.fm tags (HIGHEST authority for THIS specific song!)
    const cachedTrackKey = `${normPrimary}:${normStr(cleanTrackTitleForSearch(song.title || '', rawPrimary))}`;
    const cachedLfmTrackTags = this.trackTagCache.get(cachedTrackKey) || [];
    const lfmTrackTags = (Array.isArray(externalSignals.lastFmTrackTags) && externalSignals.lastFmTrackTags.length > 0)
      ? externalSignals.lastFmTrackTags
      : (Array.isArray(cachedLfmTrackTags) ? cachedLfmTrackTags : []);
    lfmTrackTags.forEach((tag, idx) => {
      const rankDecay = Math.max(0.45, 1.0 - idx * 0.08);
      addVote(tag, 3.0 * rankDecay);
    });

    // 2. MusicBrainz recording-level tags (curated community per-song genres)
    const mbTrackTags = Array.isArray(externalSignals.mbTrackTags) ? externalSignals.mbTrackTags : [];
    mbTrackTags.forEach((tag, idx) => {
      addVote(tag, 2.8 * Math.max(0.5, 1.0 - idx * 0.1));
    });

    // 3. Deezer album genres for this specific release
    const dzGenres = Array.isArray(externalSignals.deezerGenres) ? externalSignals.deezerGenres : [];
    dzGenres.forEach((g) => addVote(g, 1.6));

    // 5. ID3 / Navidrome genre tags on this track (both song.genre and song.genres array)
    const id3Raw = [];
    if (song.genre) id3Raw.push(...String(song.genre).split(/[,;\/|]+/));
    if (Array.isArray(song.genres)) {
      for (const gObj of song.genres) {
        if (gObj?.name) id3Raw.push(String(gObj.name));
      }
    }
    const id3Uniq = [...new Set(id3Raw.map((s) => s.trim()).filter((s) => s && !/^(unknown|music|other|various|misc|people & blogs|entertainment)$/i.test(s)))];
    id3Uniq.forEach((p) => addVote(p, 1.8));

    // 6. Featured artists' tags (captures genuine crossovers like "Gorillaz feat. Tame Impala"!)
    const featArtists = this.extractFeaturedArtists(song.artist || '', song.title || '');
    for (const fArt of featArtists) {
      const fTags = this.artistTagCache.get(normStr(fArt)) || [];
      fTags.slice(0, 5).forEach((tag, idx) => {
        addVote(tag, 1.1 * Math.max(0.5, 1.0 - idx * 0.12));
      });
    }

    // 7. Artist-level tags (subordinate to per-track signals so a rock track by a ballad artist isn't buried!)
    const hasTrackLevelSignals = lfmTrackTags.length >= 2 || mbTrackTags.length >= 1 || amMoodList.length > 0;
    const artistTagWeight = isAcousticOutlier ? 0.45 : (hasTrackLevelSignals ? 0.95 : 1.55);
    artistRawTags.slice(0, 10).forEach((tag, idx) => {
      const rankDecay = Math.max(0.4, 1.0 - idx * 0.08);
      addVote(tag, artistTagWeight * rankDecay);
    });

    // 8. Disambiguate broad "Alternative" catch-all (prevents indie/alt-pop tracks from flooding alt-rock!)
    const allTagText = [...lfmTrackTags, ...mbTrackTags, ...dzGenres, ...id3Uniq, ...artistRawTags, ...amMoodList].join(' ').toLowerCase();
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

    // 8b. Italian classic singer-songwriter / blues / folk disambiguation:
    // prevent a broad 'rock' artist tag (e.g. Pino Daniele) from turning cantautorato/blues into G1=alt-rock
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
      // Modern genres (reggaeton, trap, dubstep, hyperpop, drill) cannot exist on pre-1998 releases (prevents homonym artist tag collisions like 1982 Toto!)
      for (const modG of POST_1998_GENRES) {
        if (votes.has(modG)) votes.set(modG, votes.get(modG) * 0.05);
      }
    }
    if (typeof realTempo === 'number' && realTempo > 40) {
      if (realTempo >= 135) {
        // High-BPM tracks (e.g. Ricky Martin 178 BPM) cannot be tagged acoustic-ballad/ambient
        for (const calmG of CALM_BALLAD_GENRES) {
          if (votes.has(calmG)) votes.set(calmG, votes.get(calmG) * 0.15);
        }
      } else if (realTempo >= 52 && realTempo <= 84) {
        // Slow ballads/downtempo tracks (e.g. 79 BPM) shouldn't be pulled into high-energy club genres
        for (const fastG of FAST_CLUB_GENRES) {
          if (votes.has(fastG)) votes.set(fastG, votes.get(fastG) * 0.35);
        }
      }
    }
    if (realEnergy !== null) {
      for (const [gId, sc] of [...votes.entries()]) {
        const node = matrix.GENRE_NODES[gId];
        if (!node) continue;
        // Real energy in [0..1] matches Y-axis [0..1]
        const trackY = Math.max(0, Math.min(1, realEnergy));
        const yDiff = Math.abs(node.coords[1] - trackY);
        if (yDiff > 0.36) {
          // Strong contradiction between tag intensity and real audio energy (e.g. ballad tagged heavy-metal or vice versa)
          votes.set(gId, sc * 0.25);
        } else if (yDiff < 0.16) {
          votes.set(gId, sc * 1.25);
        }
      }
      // If acoustic outlier and very low energy, boost acoustic-ballad / downtempo / ambient-pop
      if (isAcousticOutlier && realEnergy < 0.34) {
        votes.set('acoustic-ballad', (votes.get('acoustic-ballad') || 0) + 1.4);
      }
    }

    // Sort candidate micro-genres by score
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);

    // Select 4 diversified, complementary micro-genres [G1, G2, G3, G4]
    let genres4 = [];
    for (const [gId] of ranked) {
      if (genres4.length >= 4) break;
      if (!genres4.includes(gId)) genres4.push(gId);
    }
    if (genres4.length > 1 && HEAVY_ROCK_METAL_G1.has(genres4[0])) {
      genres4 = genres4.filter((g, idx) => idx === 0 || !POP_PAD_BLACKLIST.has(g) || (votes.get(g) || 0) >= 2.0);
    }
    if (genres4.length > 1 && !SOUNDTRACK_THEME_GENRES.has(genres4[0])) {
      genres4 = genres4.filter((g, idx) => idx === 0 || !SOUNDTRACK_THEME_GENRES.has(g) || (votes.get(g) || 0) >= 2.5);
    }

    // Guarantee at least 1 genre from fallback hints or acoustics if completely untagged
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

    // Complete up to 4 slots cleanly via closest 3D Matrix neighbors (consistent with real energy & regional/theme boundaries!)
    const prePadJoined = `${artistRawTags.join(' ')} ${id3Uniq.join(' ')} ${lfmTrackTags.join(' ')} ${mbTrackTags.join(' ')}`;
    const prePadCountry = String(mbCountry).toUpperCase();
    const allowItalianPad = prePadCountry === 'IT' || ITALIAN_MARKERS.test(prePadJoined) || genres4.some((g) => g.startsWith('italian-') || g === 'cantautorato');
    const isProtectedThemePrimary = PROTECTED_THEME_GENRES.has(genres4[0]);
    const blockPopPad = HEAVY_ROCK_METAL_G1.has(genres4[0]);
    const blockSoundtrackPad = !SOUNDTRACK_THEME_GENRES.has(genres4[0]);
    while (genres4.length < 4 && !isProtectedThemePrimary) {
      const anchor = genres4[genres4.length === 1 ? 0 : Math.min(genres4.length - 1, 1)];
      const nbrs = matrix.getDirectNeighbors(anchor, 10).filter((n) => {
        if (genres4.includes(n.id)) return false;
        if (!allowItalianPad && (n.id.startsWith('italian-') || n.id === 'cantautorato')) return false;
        if (blockPopPad && POP_PAD_BLACKLIST.has(n.id)) return false;
        if (blockSoundtrackPad && SOUNDTRACK_THEME_GENRES.has(n.id)) return false;
        if (typeof realTempo === 'number' && realTempo >= 135 && CALM_BALLAD_GENRES.has(n.id)) return false;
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

    const effectiveEnergy = realEnergy !== null
      ? Math.round(realEnergy * 1000) / 1000
      : ((realTempo !== null || amMoodList.length > 0) ? estimateTrackEnergy(genres4, realTempo, amMoodList) : null);

    const acoustics = {
      energy: effectiveEnergy,
      tempo: realTempo,
      moods: amMoodList,
    };
    const coords = matrix.computeTrack3DCoords(genres4, acoustics);

    const sources = [];
    if (lfmTrackTags.length > 0) sources.push('lastfm_track');
    if (mbTrackTags.length > 0 || mbCountry) sources.push('musicbrainz');
    if (dzGenres.length > 0 || externalSignals.deezerBpm) sources.push('deezer');
    if (artistRawTags.length > 0) sources.push('artist_tags');

    return {
      id,
      artist: song.artist || '',
      title: song.title || '',
      primaryArtist: canonicalMeta.primaryArtist,
      featuredArtists: canonicalMeta.featuredArtists,
      canonicalKey: canonicalMeta.canonicalKey,
      canonicalTitleKey: canonicalMeta.canonicalTitleKey,
      genres: genres4,
      coords,
      scene,
      bpm: realTempo,
      energy: effectiveEnergy,
      embedding2d: null,
      moods: amMoodList.slice(0, 5),
      year: externalSignals.deezerYear || song.year || null,
      isAcousticOutlier,
      deepEnriched: Boolean(externalSignals.deepEnriched),
      passportVersion: PASSPORT_SCHEMA_VERSION,
      sources,
      updatedAt: new Date().toISOString(),
    };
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
          existing.genres = genres.slice(0, 4);
          // 4. Populate deterministic energy proxy when energy is null (enables smooth energy transitions!)
          if (existing.energy === null && (existing.bpm || (Array.isArray(existing.moods) && existing.moods.length > 0))) {
            existing.energy = estimateTrackEnergy(existing.genres, existing.bpm, existing.moods);
          }
          existing.passportVersion = PASSPORT_SCHEMA_VERSION;
          dirty = true;
          upgraded++;
        }
        if (dirty) {
          existing.coords = matrix.computeTrack3DCoords(existing.genres, {
            energy: existing.energy,
            tempo: existing.bpm,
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

      // Recording lookup ONLY when BOTH Last.fm track tags AND Deezer genres are sparse
      if (signals.lastFmTrackTags.length < 2 && signals.deezerGenres.length === 0 && cleanTitle) {
        try {
          await this.enqueueMusicBrainz(async () => {
            const ctrl2 = new AbortController();
            const t2 = setTimeout(() => ctrl2.abort(), 3500);
            const mbUrl = song.musicBrainzId
              ? `https://musicbrainz.org/ws/2/recording/${encodeURIComponent(song.musicBrainzId)}?inc=tags+genres&fmt=json`
              : `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(`recording:"${cleanTitle}" AND artist:"${rawPrimary}"`)}&limit=1&fmt=json`;
            const rRes = await fetch(mbUrl, { headers, signal: ctrl2.signal })
              .then((r) => (r.ok ? r.json() : null))
              .finally(() => clearTimeout(t2));
            const rec = song.musicBrainzId ? rRes : (Array.isArray(rRes?.recordings) ? rRes.recordings[0] : null);
            const combined = [...(Array.isArray(rec?.genres) ? rec.genres : []), ...(Array.isArray(rec?.tags) ? rec.tags : [])];
            if (combined.length > 0) {
              signals.mbTrackTags = combined
                .filter((x) => (x.count || 0) >= 1 && x.name)
                .sort((a, b) => (b.count || 0) - (a.count || 0))
                .slice(0, 6)
                .map((x) => String(x.name).toLowerCase());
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
    if (id && this.passports.has(id)) return this.passports.get(id);
    if (songOrId && typeof songOrId === 'object') {
      const p = this.synthesizePassport(songOrId, { deepEnriched: false });
      const isRemoteTemp = /^(ext-|external-|yt-|disc-|mb-)/.test(id);
      if (id && !isRemoteTemp) this.passports.set(id, p);
      return p;
    }
    return null;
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

module.exports = { TrackCataloger };
