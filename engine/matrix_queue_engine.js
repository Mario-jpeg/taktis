'use strict';

/**
 * Taktis Engine 3.0 — Universal 3D Matrix-Walk Queue & Discovery Engine
 *
 * Designed to be 100% universal out-of-the-box:
 *   - Brand-new account (0 listening history): dynamic weight redistribution shifts
 *     personal taste weight (0%) cleanly into 3D Matrix (37.5%), Acoustic Continuity
 *     (29.5%), and Collaborative Graph (23.0%) so queues stay coherent from track 1.
 *   - Returning user: smoothly scales personal taste weight from 0% -> 15% as the user's
 *     own profile matures (isolated per username).
 *   - Discovery (✨ SCOPERTA): scored through the EXACT SAME 3D Micro-Genre Matrix,
 *     real BPM smoothness, and scene continuity against the live cursor!
 */

const matrix = require('./genre_matrix_3d');
const normalizer = require('./metadata_normalizer');
const { normalizeMatchKey: normalizeAudioMuseKey } = require('./audiomuse_client');

const DEFAULT_MIN_NAS_SCORE = 0.56;
const DEFAULT_TIER_B_FLOOR = 0.44;
const NAS_QUALITY_FLOOR = 0.58;
const SMALL_AFFINE_NAS_THRESHOLD = 11;
const CLASSIC_ERA_SCENE_WEIGHT = 0.42;
const CLASSIC_ERA_WEIGHT = 0.58;
const BRIDGE_CLOSE_AFFINITY = 0.85;
const BRIDGE_SCARCITY_THRESHOLD = 2;
const DEFAULT_DRIFT_LIMIT_HOPS = 2;

// Spotify-calibrated queue rules (from spotify_queue_analysis.json)
const SEED_CADENCE_PERIOD = 7; // ~4 seed artist plays per 30 slots (interval ~7 slots)
const SEED_CADENCE_OFFSET_EUROVISION = 2; // #2, #9, #16 ... for eurovision
const ARCANE_CADENCE_PERIOD = 11; // #1, #12, #23, #34, #45
const ARCANE_TARGET_RATIO = 0.10;
const ARCANE_MAX_RATIO = 0.16;
const SEASONAL_CHRISTMAS_TARGET = 1.00;
const SEASONAL_CHRISTMAS_MIN = 0.92;
const EUROVISION_LOCK_TARGET = 1.00;
const EUROVISION_LOCK_MIN = 0.90;
const SCENE_LOCKS = Object.freeze({
  italian: Object.freeze({ key: 'it', target: 0.98, min: 0.98 }),
  jpop: Object.freeze({ key: 'ja', target: 1.00, min: 1.00 }),
  latin: Object.freeze({ key: 'es-latin', target: 0.90, min: 0.90, floor: 0.74 }),
});
const ACOUSTIC_DELTAS = Object.freeze({
  energySoft: 0.16,
  energyHard: 0.34,
  energyHardSlope: 0.55,
  valenceSoft: 0.22,
  danceabilitySoft: 0.16,
  acousticnessSoft: 0.30,
  softPenalty: 0.10,
});

// Anti-interlude/intro filter (radio/autoplay only; explicit seed is never filtered).
const INTERLUDE_TITLE_RE = /\b(intro|interlude|intermezzo|outro|skit|prelude|chromatica\s+(?:i|ii|iii)|rant|dialogue|conversation|announcement|voice\s*memo)\b/i;
const UMBRELLA_G1_CADENCE = new Set([
  'pop', 'rock', 'indie', 'indie-pop', 'alt-pop', 'mainstream-pop', 'pop-rock', 'alt-rock', 'indie-rock',
  'electronic', 'dance', 'hip-hop', 'hiphop', 'rap', 'metal', 'classic-rock', 'singer-songwriter', 'cantautorato', 'italian-pop',
]);
const CLUB_DANCE_SEED_GENRES = new Set([
  'house', 'deep-house', 'tech-house', 'techno', 'hard-techno', 'melodic-techno', 'electro-house',
  'french-house', 'edm-bigroom', 'eurodance', 'italo-dance', 'club-pop', 'trance', 'hardstyle',
  'dance-pop', 'hyperpop', 'nu-disco',
]);
const CLUB_HOUSE_CANDIDATE_GENRES = new Set([
  'house', 'deep-house', 'tech-house', 'techno', 'hard-techno', 'melodic-techno', 'electro-house',
  'french-house', 'edm-bigroom', 'eurodance', 'italo-dance', 'club-pop', 'trance', 'hardstyle',
]);
const HALF_TIME_BPM_GENRES = new Set(['trap', 'dubstep', 'drum-and-bass', 'trip-hop', 'italian-trap', 'drill']);

const HYPERPOP_BLOCKED_HIPHOP_GENRES = new Set([
  'hip-hop-modern', 'hip-hop-classic', 'boom-bap', 'gangsta-rap', 'trap', 'italian-trap',
  'latin-trap', 'drill', 'pop-rap', 'conscious-hiphop', 'west-coast-rap', 'east-coast-rap',
]);
const HYPERPOP_CLUB_ALLOWED_GENRES = new Set([
  'hyperpop', 'electroclash', 'club-pop', 'deconstructed-club', 'trap-electronic', 'bubblegum-bass',
  'electropop', 'dance-pop', 'uk-garage', 'house', 'techno', 'electro-house', 'edm-bigroom', 'eurodance',
]);

function isHyperpopClubBlockedHipHop(seedIsHyperpopClub, candPassport, candTrack) {
  if (!seedIsHyperpopClub) return false;
  const genres = Array.isArray(candPassport?.genres) ? candPassport.genres : (Array.isArray(candTrack?.genres) ? candTrack.genres : []);
  if (genres.length === 0) {
    const rawGenre = String(candTrack?.genre || '').toLowerCase();
    if (/\b(hip[\s-]?hop|boom[\s-]?bap|gangsta\s*rap|trap|drill|pop[\s-]?rap|conscious[\s-]?hiphop)\b/.test(rawGenre) && !/\b(club|electro|hyperpop|house|techno)\b/.test(rawGenre)) return true;
    return false;
  }
  // Exempt only when the candidate's own G1 is a hyperpop/club genre.
  if (HYPERPOP_CLUB_ALLOWED_GENRES.has(String(genres[0] || ''))) return false;
  return genres.some((g) => HYPERPOP_BLOCKED_HIPHOP_GENRES.has(g));
}

function isClubHouseBlockedForSeed(seedP, candP) {
  const seedGenres = Array.isArray(seedP?.genres) ? seedP.genres : [];
  if (seedGenres.some((g) => CLUB_DANCE_SEED_GENRES.has(g))) return false;
  const candGenres = Array.isArray(candP?.genres) ? candP.genres : [];
  if (candGenres.some((g) => CLUB_HOUSE_CANDIDATE_GENRES.has(g))) return true;
  const seedEnergy = typeof seedP?.energy === 'number'
    ? seedP.energy
    : (Array.isArray(seedP?.coords) ? seedP.coords[1] : 0.5);
  if (seedEnergy < 0.62) {
    const dance = Number(candP?.danceability ?? candP?.audioVector?.danceability ?? 0);
    const electronicity = Number(candP?.electronicity ?? candP?.audioVector?.electronicity ?? 0);
    if (dance > 0.78 && electronicity > 0.72) return true;
  }
  return false;
}

function allowsOctaveBpmDoubling(passport, bpm) {
  if (!(bpm > 0 && bpm < 82)) return false;
  const genres = Array.isArray(passport?.genres) ? passport.genres : [];
  if (genres.some((g) => HALF_TIME_BPM_GENRES.has(g))) return true;
  const energy = typeof passport?.energy === 'number' ? passport.energy : passport?.coords?.[1];
  return typeof energy === 'number' && energy >= 0.65;
}

function normalizedBpmForDiff(bpm, passport) {
  if (!(bpm > 0) || bpm < 40) return bpm;
  if (bpm < 82) return allowsOctaveBpmDoubling(passport, bpm) ? bpm * 2 : bpm;
  if (bpm > 165) return bpm / 2;
  return bpm;
}
function isInterludeTrack(song) {
  if (!song) return false;
  const dur = Number(song.duration || 0);
  if (dur > 0 && dur < 90) return true;
  return INTERLUDE_TITLE_RE.test(String(song.title || ''));
}
function computeCandidateAcousticSimilarity(seedP, candP) {
  if (!seedP || !candP) return 0;
  const dims = [
    ['energy', 1.0], ['valence', 1.1], ['danceability', 1.1], ['acousticness', 1.1], ['electronicity', 1.2],
  ];
  let sum = 0;
  let weight = 0;
  for (const [key, w] of dims) {
    const a = seedP[key] ?? seedP.audioVector?.[key];
    const b = candP[key] ?? candP.audioVector?.[key];
    if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) continue;
    sum += Math.max(0, 1 - Math.abs(a - b) * 1.25) * w;
    weight += w;
  }
  const bpmA = Number(seedP.bpm ?? seedP.audioVector?.bpm ?? 0);
  const bpmB = Number(candP.bpm ?? candP.audioVector?.bpm ?? 0);
  if (bpmA > 40 && bpmB > 40) {
    sum += Math.max(0, 1 - Math.abs(bpmA - bpmB) / 60);
    weight += 1;
  }
  return weight > 0 ? sum / weight : 0;
}

// Fail-closed macro/language guards for incomplete or fallback metadata.
function normalizeMacroToken(value) {
  const token = String(value || '').toLowerCase().trim();
  if (!token || token === 'other' || token === 'unknown' || token === 'undefined' || token === 'null') return '';
  return token;
}

function resolveGenreMacroToken(genre) {
  if (!genre) return '';
  return normalizeMacroToken(matrix.getGenreMacro(String(genre)));
}

function getEffectiveScene(passport) {
  const rawScene = String(passport?.scene || '').toLowerCase().trim();
  if (rawScene && rawScene !== 'global') return rawScene;
  const lang = String(passport?.vocalLanguage || '').toLowerCase().trim();
  if (lang === 'it') return 'italian';
  if (lang === 'ja') return 'jpop';
  if (lang === 'ko') return 'kpop';
  return rawScene || 'global';
}

function getPassportLanguage(passport) {
  return String(passport?.vocalLanguage || '').toLowerCase().trim();
}

const LATIN_BRIDGE_POP_GENRES = new Set([
  'dance-pop', 'mainstream-pop', 'electropop', 'synth-pop', 'disco-pop', 'pop-rock', 'club-pop',
]);

function isLatinEnglishBridgeSeed(passport) {
  if (!passport || getEffectiveScene(passport) !== 'latin') return false;
  if (getPassportLanguage(passport) !== 'en') return false;
  const genres = Array.isArray(passport.genres) ? passport.genres : [];
  return genres.some((g) => LATIN_BRIDGE_POP_GENRES.has(g));
}

function collectStrictCandidateMacros(candidatePassport, candidateTrack) {
  const macros = [];
  const add = (token) => {
    const m = normalizeMacroToken(token);
    if (m && !macros.includes(m)) macros.push(m);
  };
  if (candidatePassport) {
    add(candidatePassport.primaryMacro);
    if (Array.isArray(candidatePassport.genres)) {
      for (const g of candidatePassport.genres) {
        const m = resolveGenreMacroToken(g);
        if (m) {
          add(m);
          break;
        }
      }
    }
  }
  if (candidateTrack) {
    if (candidateTrack.genre) add(resolveGenreMacroToken(String(candidateTrack.genre).split(/[,;\/|]+/)[0]));
    if (!macros.length && Array.isArray(candidateTrack.genres)) {
      for (const g of candidateTrack.genres) {
        const name = typeof g === 'string' ? g : g?.name;
        if (!name) continue;
        const m = resolveGenreMacroToken(String(name).split(/[,;\/|]+/)[0]);
        if (m) {
          add(m);
          break;
        }
      }
    }
  }
  return macros;
}

function isMacroVetoedStrict(seedPassport, anchorPassport, candidatePassport, candidateTrack) {
  const anchor = anchorPassport || seedPassport;
  const seedMacro = normalizeMacroToken(anchor?.primaryMacro)
    || resolveGenreMacroToken(anchor?.genres?.[0])
    || normalizeMacroToken(seedPassport?.primaryMacro)
    || resolveGenreMacroToken(seedPassport?.genres?.[0]);
  if (!seedMacro) return false;
  const candidateMacros = collectStrictCandidateMacros(candidatePassport, candidateTrack);
  // Missing/fallback-only candidate macro: fail closed, never bypass the macro veto.
  if (candidateMacros.length === 0) return true;
  for (const candidateMacro of candidateMacros) {
    if (matrix.getMacroCompatibility(seedMacro, candidateMacro) <= matrix.MACRO_VETO_THRESHOLD) return true;
  }
  return false;
}

function isSceneOrLanguageVetoStrict(seedPassport, anchorPassport, candidatePassport, candidateTrack) {
  const anchor = anchorPassport || seedPassport;
  const seedScene = getEffectiveScene(anchor);
  const seedLang = getPassportLanguage(anchor) || getPassportLanguage(seedPassport);
  const candidate = candidatePassport || candidateTrack;
  const candScene = getEffectiveScene(candidate);
  const candLang = getPassportLanguage(candidate);
  const seedIsItalian = seedScene === 'italian' || seedLang === 'it';
  const candIsItalian = candScene === 'italian' || candLang === 'it';
  // Italian scene is fully closed in both directions: no IT entry into non-IT seeds, no exit from IT seeds.
  if (seedIsItalian !== candIsItalian) return true;
  // Closed regional scenes: never cross unless the seed belongs to the same scene.
  if (seedScene !== 'global' && seedScene !== 'latin' && seedScene !== 'french' && candScene !== seedScene) {
    return true;
  }
  if (!seedIsItalian && seedScene === 'global') {
    if (['jpop', 'kpop', 'nordic', 'german', 'slavic', 'turkish'].includes(candScene)) return true;
    // Explicit non-English vocal language cannot enter an English/non-IT seed.
    if ((seedLang === 'en' || !seedLang) && candLang && ['it', 'ja', 'ko', 'ru', 'tr', 'de'].includes(candLang)) return true;
    // Global seeds never accept Latin scene / Spanish vocals unless there is an explicit graph match or English-pop Latin bridge.
    if (candScene === 'latin' || candLang === 'es') {
      const seedGenres = Array.isArray(anchor?.genres) ? anchor.genres : (Array.isArray(seedPassport?.genres) ? seedPassport.genres : []);
      const candGenres = Array.isArray(candidate?.genres) ? candidate.genres : [];
      const hasGraphMatch = seedGenres.some((sg) => candGenres.some((cg) => sg && cg && (sg === cg || matrix.getGenreHopDistance(sg, cg) <= 1)));
      const hasEnglishPopBridge = isLatinEnglishBridgeSeed(anchor) || isLatinEnglishBridgeSeed(seedPassport);
      if (!hasGraphMatch && !hasEnglishPopBridge) return true;
    }
  }
  return false;
}

/**
 * Universal Multiplicative Veto Scoring Formula:
 *   Score = (GenreMesh ^ 0.45) * (AudioSonic ^ 0.35) * (EraScene ^ 0.20)
 * Any near-zero dimension (e.g. macro-family veto = 0.05..0.10) collapses the total score.
 */
function computeMultiplicativeScore(audioScore, genreScore, eraLangScore) {
  const a = Math.max(0.001, Math.min(1.0, Number.isFinite(audioScore) ? audioScore : 0.5));
  const g = Math.max(0.001, Math.min(1.0, Number.isFinite(genreScore) ? genreScore : 0.5));
  const e = Math.max(0.001, Math.min(1.0, Number.isFinite(eraLangScore) ? eraLangScore : 0.7));
  return Math.pow(g, 0.45) * Math.pow(a, 0.35) * Math.pow(e, 0.20);
}

// High-priority Contextual Theme Detectors (evaluated BEFORE generic genre matching)
const HOLIDAY_CONTEXT_RE = /\b(christmas|x-?mas|natale|natalizi[oa]?|buon\s*natale|canzoni\s*di\s*natale|weihnacht\w*|villancico|jingle\s*bells?|santa\s*claus|santa\s*baby|feliz\s*navidad|noel|silent\s*night|holy\s*night|winter\s*wonderland|sleigh\s*ride|mistletoe|rudolph|frosty\s*the\s*snowman|bianco\s*natale|astro\s*del\s*ciel|tu\s*scendi\s*dalle\s*stelle|deck\s*the\s*halls|white\s*christmas|last\s*christmas)\b/i;
const COMEDY_CONTEXT_RE = /\b(parodia|parody|comico|comedy|satira|satire|demenziale|cabaret|barzelletta|squallor|elio\s*e\s*le\s*storie\s*tese|gem\s*boy|prophilax|nanowar|checco\s*zalone|immanuel\s*casto|ruggero\s*de\s*i\s*timidi|san\s*culamo|bello\s*figo|tony\s*pitony|tonypitony|young\s*signorino|lillo\s*e\s*greg|gli\s*autogol|weird\s*al|the\s*lonely\s*island|thelonelyisland|tenacious\s*d|bo\s*burnham|flight\s*of\s*the\s*conchords|tom\s*cardy|lil\s*dicky|pink\s*guy|bloodhound\s*gang|smosh|the\s*stupendium|ninja\s*sex\s*party|psychostick|garfunkel\s*and\s*oates|trevor\s*moore|tom\s*lehrer|the\s*midnight\s*beast|yung\s*gravy|bbno\$)\b/i;
const COVER_BAND_ARTIST_RE = /\b(walk\s+off\s+the\s+earth|boyce\s+avenue|kurt\s+hugo\s+schneider|vitamin\s+string\s+quartet|postmodern\s+jukebox|kidz\s+bop|anthem\s+lights|first\s+to\s+eleven|our\s+last\s+night|frog\s+leap\s+studios|leo\s+moracchioli|madilyn\s+bailey|leroy\s+sanchez|alex\s+goot|sam\s+tsui|tanner\s+patrick|the\s+piano\s+guys|piano\s+guys|2cellos|brooklyn\s+duo)\b/i;
const CHILDREN_CONTEXT_RE = /\b(children'?s\s*(?:music|songs?)|kids\s*music|nursery\s*rhymes?|lullaby|zecchino\s*d'?oro|cristina\s*d'?avena|spongebob|bluey|blippi|numberblocks|peppa\s*pig|thomas\s*&\s*friends|cocomelon|baby\s*shark|wiggles|sesame\s*street)\b/i;
const HALLOWEEN_CONTEXT_RE = /\b(monster\s*mash|halloween|spooky\s*scary\s*skeletons|this\s*is\s*halloween|ghostbusters)\b/i;

const SOUNDTRACK_THEME_GENRES = new Set([
  'cinematic-score',
  'classical',
  'modern-classical',
  'soundtrack',
  'anime-ost',
  'video-game-ost',
]);

const REMASTER_RE = /\b(remaster(?:ed)?|reissue|revisited|collection|anthology|anniversary|deluxe|edition|best\s+of|greatest\s+hits)\b/i;

function inferQuickEnergyHint(song, passport) {
  if (passport && typeof passport.energy === 'number') return passport.energy;
  const text = `${song?.title || ''} ${song?.album || ''}`;
  if (/\b(acoustic|unplugged|piano|ballad|slow|lullaby|ambient|stripped)\b/i.test(text)) return 0.26;
  if (/\b(remix|club\s*mix|party|banger|metal|punk|hardcore|thrash)\b/i.test(text)) return 0.82;
  const bpm = Number(passport?.bpm || song?.bpm || 0);
  if (bpm > 40) {
    if (bpm < 84) return 0.35;
    if (bpm > 132) return 0.78;
  }
  return null;
}

function detectContextTags(song, passport) {
  const genres = Array.isArray(passport?.genres) ? passport.genres : [];
  const text = `${song?.artist || ''} ${song?.title || ''} ${song?.album || ''} ${song?.genre || ''}`;
  const holiday = genres.includes('holiday') || HOLIDAY_CONTEXT_RE.test(text);
  const comedy =
    genres.includes('comedy-music') ||
    genres.includes('italian-satire') ||
    COMEDY_CONTEXT_RE.test(text);
  const children = genres.includes('children-cartoon') || CHILDREN_CONTEXT_RE.test(text);
  const halloween = HALLOWEEN_CONTEXT_RE.test(text);
  const soundtrack = SOUNDTRACK_THEME_GENRES.has(genres[0]);
  const seasonalLock = passport?.seasonalLock || null;
  const contextEcosystem = passport?.contextEcosystem || null;
  const contextFranchise = passport?.contextFranchise || null;
  return {
    holiday,
    comedy,
    children,
    halloween,
    soundtrack,
    christmas: seasonalLock === 'christmas' || holiday,
    eurovision: contextEcosystem === 'eurovision',
    arcane: contextFranchise === 'arcane',
    seasonalLock,
    contextEcosystem,
    contextFranchise,
  };
}

function octaveBpmDiff(bpmA, bpmB, passportA = null, passportB = null) {
  if (!bpmA || !bpmB || bpmA < 40 || bpmB < 40) return null;
  const fA = normalizedBpmForDiff(bpmA, passportA);
  const fB = normalizedBpmForDiff(bpmB, passportB);
  return Math.abs(fA - fB);
}

function compute2DMapSim(embA, embB) {
  if (!Array.isArray(embA) || !Array.isArray(embB) || embA.length < 2 || embB.length < 2) {
    return null;
  }
  const dx = embA[0] - embB[0];
  const dy = embA[1] - embB[1];
  const dist = Math.sqrt(dx * dx + dy * dy);
  return Math.exp(-dist * 2.1);
}

function blendCoords(seedCoords, prevCoords, windowCoords, wSeed, wPrev, wWin) {
  const s = seedCoords || [0, 0, 0];
  const p = prevCoords || s;
  const w = windowCoords || p;
  return [
    s[0] * wSeed + p[0] * wPrev + w[0] * wWin,
    s[1] * wSeed + p[1] * wPrev + w[1] * wWin,
    s[2] * wSeed + p[2] * wPrev + w[2] * wWin,
  ];
}

function averageCoords(coordsList) {
  if (!coordsList || coordsList.length === 0) return null;
  let x = 0, y = 0, z = 0;
  for (const c of coordsList) {
    x += c[0] || 0;
    y += c[1] || 0;
    z += c[2] || 0;
  }
  const n = coordsList.length;
  return [x / n, y / n, z / n];
}

function mulberry32(seed) {
  let a = Number(seed) >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function softmaxPick(scoredCandidates, topK = 5, temperature = 0.065, deterministic = false, debugSeed = null) {
  if (!scoredCandidates || scoredCandidates.length === 0) return null;
  scoredCandidates.sort((a, b) => b.score - a.score);
  if (deterministic || scoredCandidates.length === 1 || temperature <= 0) {
    return scoredCandidates[0];
  }
  const slice = scoredCandidates.slice(0, Math.min(topK, scoredCandidates.length));
  const maxS = slice[0].score;
  const weights = slice.map((c) => Math.exp((c.score - maxS) / temperature));
  const total = weights.reduce((acc, w) => acc + w, 0) || 1;
  const rand = (typeof debugSeed === 'number' && Number.isFinite(debugSeed))
    ? mulberry32(debugSeed)
    : Math.random;
  let r = rand() * total;
  for (let i = 0; i < slice.length; i++) {
    r -= weights[i];
    if (r <= 0) return slice[i];
  }
  return slice[0];
}

function normalizeArtistKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let primary = raw;
  try {
    const parsed = normalizer.parseArtistCredits(raw, '');
    if (parsed && parsed.primaryArtist) primary = parsed.primaryArtist;
  } catch {}
  primary = String(primary || raw)
    .replace(/\s+(?:feat\.?|ft\.?)\s+.*$/i, '')
    .trim();
  return primary
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^the\s+/, '')
    .trim();
}

function normalizeDedupTitle(titleStr, artistStr = '') {
  const original = String(titleStr || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!original) return '';
  let t = original;
  let prev;
  do {
    prev = t;
    t = t.replace(/\s*[\(\[][^\(\)\[\]]*[\)\]]\s*$/, '').trim();
  } while (t !== prev);
  if (!t) {
    // Never collapse a fully-bracketed title (e.g. "(Untitled)") to an empty key.
    t = original.replace(/[()\[\]]/g, ' ').replace(/\s+/g, ' ').trim() || original;
  }
  return t;
}

function normalizeTitleSig(titleStr, artistStr, getPrimaryArtist, normalizeText) {
  const { primaryArtist } = normalizer.parseArtistCredits(artistStr || '', titleStr || '');
  const pArt = primaryArtist || getPrimaryArtist(artistStr || '');
  const stripped = normalizer.stripTitleVariantSuffixes(titleStr || '', pArt);
  return normalizeText(stripped);
}

/**
 * Compute user's isolated Navidrome dossier maturity in [0.0 .. 1.0]:
 *   - 0 listens (cold-start) -> 0.00 (100% universal Track-First precision)
 *   - ~30 listens/events     -> 0.50
 *   - 300+ listens/events    -> 1.00 (up to +/-18% tie-breaker, never overriding macro-family veto)
 */
function computeProfileMaturity(activeUserProfile) {
  if (!activeUserProfile || typeof activeUserProfile !== 'object') return 0;
  const scrobbles = Number(activeUserProfile.totalScrobbles || activeUserProfile.totalListens || 0);
  const completions = Number(activeUserProfile.totalCompletions || 0);
  const rapidSkips = Object.keys(activeUserProfile.rapidSkips || {}).length;
  const genreCount = Object.keys(activeUserProfile.genreAffinities || {}).length;
  const artCount = Object.keys(activeUserProfile.artistAffinities || {}).length;
  const trkCount = Object.keys(activeUserProfile.trackAffinities || {}).length;
  const effectiveListens = Math.max(
    scrobbles + completions,
    artCount * 3 + trkCount * 2 + genreCount * 2 + rapidSkips
  );
  if (effectiveListens <= 0) return 0;
  return Math.min(1.0, Math.log10(1 + effectiveListens) / 2.5);
}

/**
 * Compute per-user dossier tie-breaker signal in [-1.0 .. +1.0] for a candidate track.
 * Scales smoothly by maturity up to max +/-18% multiplier, strictly AFTER macro-family veto.
 */
function computeDossierTieBreaker(activeUserProfile, maturity, item) {
  if (!activeUserProfile || maturity <= 0 || !item) return 0;
  const candP = item.passport || {};
  const g1 = candP.genres?.[0] || '';
  const g2 = candP.genres?.[1] || '';
  const gAff = activeUserProfile.genreAffinities || {};
  const genreSignal = Math.max(
    -1,
    Math.min(1, (Number(gAff[g1] || 0) * 0.72) + (Number(gAff[g2] || 0) * 0.28))
  );

  let eraSignal = 0;
  const y = Number(item.year || candP.year || 0);
  if (y > 1920 && activeUserProfile.eraAffinities) {
    const decadeKey = `${Math.floor(y / 10) * 10}s`;
    eraSignal = Math.max(-1, Math.min(1, Number(activeUserProfile.eraAffinities[decadeKey] || 0)));
  }

  const artAff = Number(
    activeUserProfile.artistAffinities?.[item.artist]?.affinity ??
    activeUserProfile.artistAffinities?.[item.artist] ??
    0
  );
  const trkAff = Number(
    activeUserProfile.trackAffinities?.[item.sig]?.affinity ??
    activeUserProfile.trackAffinities?.[item.sig] ??
    0
  );
  const completionCount = Number(activeUserProfile.completions?.[item.sig] || activeUserProfile.completions?.[String(item.song?.id)] || 0);
  const completionBoost = completionCount > 0 ? Math.min(0.45, Math.log10(1 + completionCount) * 0.5) : 0;

  const rapidSkipCount = Number(
    activeUserProfile.rapidSkips?.[item.sig] ||
    activeUserProfile.rapidSkips?.[String(item.song?.id)] ||
    0
  );
  const skipPenalty = rapidSkipCount > 0 ? -Math.min(1.0, 0.55 + (rapidSkipCount - 1) * 0.35) : 0;

  const rawSignal =
    genreSignal * 0.45 +
    eraSignal * 0.15 +
    Math.min(1, artAff * 0.5 + trkAff * 0.5 + completionBoost) * 0.40 +
    skipPenalty;

  // Front-loaded Dossier positional multiplier (position <= 10 -> 1.56, position > 10 -> 0.89)
  // applied BEFORE renormalization; final tie-break is capped at +/-18% by maturity.
  let dossierPosition = null;
  const trackAffEntry = activeUserProfile.trackAffinities?.[item.sig];
  if (trackAffEntry && typeof trackAffEntry === 'object' && Number.isFinite(Number(trackAffEntry.position))) {
    dossierPosition = Number(trackAffEntry.position);
  }
  if (dossierPosition === null && activeUserProfile.trackPositions) {
    const tp = activeUserProfile.trackPositions[item.sig] ?? activeUserProfile.trackPositions[String(item.song?.id)];
    if (Number.isFinite(Number(tp))) dossierPosition = Number(tp);
  }
  if (dossierPosition === null && Array.isArray(activeUserProfile.topTracks)) {
    const idx = activeUserProfile.topTracks.findIndex((t) => {
      if (!t || typeof t !== 'object') return false;
      if (t.sig && t.sig === item.sig) return true;
      const tArt = normalizeTitleSig(t.artist || '', t.title || '', (s) => String(s || '').toLowerCase(), (s) => String(s || '').toLowerCase());
      return tArt === String(item.artist || '').toLowerCase() && String(t.title || '').toLowerCase().trim() === String(item.song?.title || '').toLowerCase().trim();
    });
    if (idx >= 0) dossierPosition = Number(activeUserProfile.topTracks[idx].position) || (idx + 1);
  }
  let adjustedSignal = rawSignal;
  if (Number.isFinite(dossierPosition) && dossierPosition > 0) {
    adjustedSignal *= dossierPosition <= 10 ? 1.56 : 0.89;
  }
  return Math.max(-1.0, Math.min(1.0, adjustedSignal));
}

function isUserDossierBlocked(activeUserProfile, itemSig, trackId, artistKey) {
  if (!activeUserProfile || typeof activeUserProfile !== 'object') return false;
  const dislikes = activeUserProfile.dislikes || {};
  if (dislikes[itemSig] || dislikes[String(trackId)] || (artistKey && dislikes[artistKey])) {
    return true;
  }
  const rapidSkips = activeUserProfile.rapidSkips || {};
  if ((Number(rapidSkips[itemSig]) || 0) >= 2 || (Number(rapidSkips[String(trackId)]) || 0) >= 2) {
    return true;
  }
  return false;
}

/**
 * Build universal Discovery candidate pool (tracks NOT on NAS) from Deezer Radio /
 * Related Artists + Last.fm Similar Tracks, each assigned a 4-Genre Passport.
 */
function buildDiscoveryCandidatePool({
  deezerData,
  lastFmData,
  nasSigSet,
  seedP,
  anchorP = null,
  seedPrimary,
  seedTitNorm,
  seedIsInstrumental,
  seedHasComedy,
  seedIsChildren,
  seedIsHoliday,
  seedFlags,
  seedTitleAllowsRemix = false,
  clientUser,
  cataloger,
  getNegativePenalty,
  isSeasonalOrJunkTrack,
  getPrimaryArtist,
  normalizeArtistKey: _injectedNormalizeArtistKey,
  normalizeText,
}) {
  const VARIANT_JUNK_REGEX = /\b(instrumental|acappella|acapella|karaoke|rehearsal|demo version|commentary|sped up|slowed|8d audio)\b/i;
  const COVER_OR_OST_REGEX = /(\(\s*cover\s*\)|\[\s*cover\s*\]|\bcover\s+version\b|\bfrom\s+the\s+(?:netflix|amazon|hbo|disney|apple\s*tv|tv|original)\s+(?:series|film|movie)\b|\boriginal\s+(?:motion\s+picture\s+)?soundtrack\b)/i;
  const seedIsCoverOrOst = COVER_OR_OST_REGEX.test(`${seedP?.title || seedTitNorm || ''}`);
  const seenSigs = new Set();
  const pool = [];

  const pushRawCandidate = (artist, title, meta = {}) => {
    if (!artist || !title) return;
    if (normalizer.isWorkoutCompilationTrack(artist, title, meta.album || '')) return;
    if (!seedTitleAllowsRemix && normalizer.hasClubRemixMarker(title)) return;
    if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(title)) return;
    if (!seedIsCoverOrOst && (COVER_OR_OST_REGEX.test(`${title} ${meta.album || ''}`) || COVER_BAND_ARTIST_RE.test(artist))) return;
    const pseudoSong = {
      id: meta.id || `disc-${normalizeText(artist)}-${normalizeText(title)}`,
      artist,
      title,
      album: meta.album || '',
      bpm: meta.bpm || null,
      year: meta.year || null,
      genre: meta.genre || '',
      coverArt: meta.coverArt || '',
      duration: meta.duration || 0,
    };
    if (isSeasonalOrJunkTrack(pseudoSong, { ...seedFlags, allowHoliday: seedIsHoliday })) return;

    if (isInterludeTrack(pseudoSong)) return;
    const canonical = normalizer.buildCanonicalTrackKey(artist, title);
    const cArt = canonical.primaryArtistNormalized || getPrimaryArtist(artist);
    const cArtKey = normalizeArtistKey(canonical.primaryArtist || artist || cArt);
    const cTit = canonical.canonicalTitleKey || normalizeTitleSig(title, artist, getPrimaryArtist, normalizeText);
    const cDedupTit = normalizeDedupTitle(title, artist);
    const sig = `${cArt}:${cTit}`;
    const canonicalKey = canonical.canonicalKey || `${cArt}::${cTit}`;
    const dedupSig = cArtKey && cDedupTit ? `${cArtKey}:${cDedupTit}` : '';
    if (!cArt || !cTit) return;
    const seedPrimaryKey = normalizeArtistKey(seedPrimary || '');
    const seedDedupTit = normalizeDedupTitle(seedP?.title || seedTitNorm || '');
    if (cArt === seedPrimary && cTit === seedTitNorm) return;
    if (cArtKey && seedPrimaryKey && cArtKey === seedPrimaryKey && cDedupTit === seedDedupTit) return;
    if (nasSigSet.has(sig) || nasSigSet.has(canonicalKey) || (dedupSig && nasSigSet.has(dedupSig)) || seenSigs.has(sig) || seenSigs.has(canonicalKey) || (dedupSig && seenSigs.has(dedupSig))) return;
    if (getNegativePenalty(sig, clientUser) > 0 || (cArt !== seedPrimary && getNegativePenalty(cArt, clientUser) > 0)) return;
    seenSigs.add(sig);
    seenSigs.add(canonicalKey);
    if (dedupSig) seenSigs.add(dedupSig);

    // Track-First Discovery: ZERO genre or fake year inheritance from the seed!
    const candP = cataloger.synthesizePassport(pseudoSong, {
      deezerBpm: meta.bpm || null,
      deezerYear: meta.year || null,
      deezerGenres: Array.isArray(meta.genres) ? meta.genres : [],
      lastFmTrackTags: Array.isArray(meta.trackTags) ? meta.trackTags : [],
      mbCountry: cataloger.artistCountry?.get(cArt) || '',
      deepEnriched: false,
    });
    if (!candP) return;
    if (isClubHouseBlockedForSeed(seedP, candP)) return;
    // Universal Macro-Family Veto on Discovery candidates (fail-closed on missing/fallback metadata)
    if (isMacroVetoedStrict(seedP, anchorP, candP, pseudoSong)) {
      return;
    }
    const candCtx = detectContextTags(pseudoSong, candP);
    if (!seedIsChildren && candCtx.children) return;
    const candIsChristmas = candP.seasonalLock === 'christmas' || candCtx.christmas || candCtx.holiday;
    if (Boolean(seedP?.seasonalLock === 'christmas' || seedIsHoliday) !== candIsChristmas) return;
    if (seedP?.contextEcosystem === 'eurovision' && candP.contextEcosystem !== 'eurovision' && !candCtx.eurovision) return;
    if (!seedHasComedy && candCtx.comedy) return;
    if (candCtx.halloween && !HALLOWEEN_CONTEXT_RE.test(`${seedP?.artist || ''} ${seedP?.title || ''}`)) return;
    // Enforce closed scene/language continuity in discovery pool (Italian is closed in both directions)
    if (isSceneOrLanguageVetoStrict(seedP, anchorP, candP, pseudoSong)) return;
    const latinBridgeAllowed = isLatinEnglishBridgeSeed(seedP) || isLatinEnglishBridgeSeed(anchorP);
    if (seedP?.scene === 'latin' && candP.scene !== 'latin') {
      if (!(latinBridgeAllowed && candP.scene === 'global')) return;
    }

    const seedMatch = matrix.computeFourGenreMatch(seedP.genres, candP.genres, seedP.coords, candP.coords);
    if (seedMatch.score < 0.42 && (meta.match || 0) < 0.78) return;

    pool.push({
      artist,
      title,
      album: meta.album || '',
      coverArt: meta.coverArt || '',
      duration: meta.duration || 0,
      bpm: candP.bpm || meta.bpm || null,
      year: candP.year || meta.year || 0,
      cArt,
      artKey: cArtKey,
      sig,
      canonicalKey,
      canonicalTitleKey: cTit,
      dedupTitleKey: cDedupTit,
      dedupSig,
      passport: candP,
      hasOwnGenres: Array.isArray(candP.sources) && candP.sources.length > 0,
      seedMatch,
      graphMatch: Math.min(1.0, meta.match || 0.55),
      hop: meta.hop || 1,
      rank: meta.rank || 0,
      source: meta.source || 'deezer',
    });
  };

  // 1. Track-First priority: Last.fm track.getSimilar candidates first
  if (Array.isArray(lastFmData?.discoveryCandidates)) {
    for (const lt of lastFmData.discoveryCandidates) {
      if (!lt?.artist || !lt?.title) continue;
      pushRawCandidate(lt.artist, lt.title, {
        genres: Array.isArray(lt.genres) ? lt.genres : [],
        trackTags: Array.isArray(lt.trackTags) ? lt.trackTags : [],
        bpm: lt.bpm || null,
        year: lt.year || null,
        match: lt.match || 0.76,
        hop: lt.hop || 1,
        source: 'lastfm_track_similar',
      });
    }
  }

  // 2. Fallback / complement: Deezer track radio & related discoveryCandidates
  if (Array.isArray(deezerData?.discoveryCandidates)) {
    for (const info of deezerData.discoveryCandidates) {
      if (!info || !info.artist || !info.title) continue;
      pushRawCandidate(info.artist, info.title, {
        album: info.album,
        genres: Array.isArray(info.genres) ? info.genres : [],
        bpm: info.bpm,
        year: info.year,
        coverArt: info.coverArt,
        duration: info.duration,
        match: info.match || 0.68,
        hop: info.hop || 1,
        rank: info.rank || 0,
        source: 'deezer',
      });
    }
  }

  return pool;
}

/**
 * Synchronously pick the best Discovery candidate from discoveryPool for the current Matrix cursor
 * (ZERO HTTP inside the loop — all chosen Discovery tracks are resolved in parallel at the end!).
 */
function selectMatrixDiscoveryCandidateSync({
  discoveryPool,
  cursorGenres,
  cursorCoords,
  prevPassport,
  seedP,
  anchorP = null,
  seedYear,
  currentSlot,
  minPeerDelta,
  usedSigs,
  usedCanonicalKeys,
  usedCanonicalTitleSlots,
  lastPlayedAtSlot,
  discoveryArtistUsage,
  artistUsage = null,
  getArtistLimit = null,
  deterministic,
  debugSeed = null,
  blockHyperpopHipHop = false,
  maxDiscPerArtist = 1,
  minScore = DEFAULT_MIN_NAS_SCORE,
}) {
  if (!Array.isArray(discoveryPool) || discoveryPool.length === 0) return null;

  const scored = [];
  const overLimitScored = [];
  for (const cand of discoveryPool) {
    if (usedSigs.has(cand.sig)) continue;
    if (cand.dedupSig && usedSigs.has(cand.dedupSig)) continue;
    if (usedCanonicalKeys && cand.canonicalKey && usedCanonicalKeys.has(cand.canonicalKey)) continue;
    const titleSlotKey = cand.dedupTitleKey || cand.canonicalTitleKey;
    if (usedCanonicalTitleSlots && titleSlotKey) {
      const lastTitleSlot = usedCanonicalTitleSlots.get(titleSlotKey);
      if (lastTitleSlot !== undefined && (currentSlot - lastTitleSlot) < 12) continue;
    }

    const lastSlot = lastPlayedAtSlot.get(cand.artKey);
    if (lastSlot !== undefined && (currentSlot - lastSlot) < minPeerDelta) continue;
    const artistPlays = artistUsage ? (artistUsage.get(cand.artKey) || 0) : (discoveryArtistUsage.get(cand.artKey) || 0);
    const discArtistPlays = discoveryArtistUsage.get(cand.artKey) || 0;
    const seedKeyNorm = normalizeArtistKey(seedP?.primaryArtist || seedP?.artist || '');
    const isSeedArtistCand = Boolean(seedKeyNorm && cand.artKey === seedKeyNorm);
    const artistLimit = typeof getArtistLimit === 'function'
      ? Math.max(1, Number(getArtistLimit(cand.artKey, currentSlot)) || maxDiscPerArtist)
      : maxDiscPerArtist;
    const hardDiscCap = Math.min(2, Math.max(1, maxDiscPerArtist + 1));
    const hardTotalCap = currentSlot <= 15 ? 2 : 3;
    if (discArtistPlays >= hardDiscCap || artistPlays >= hardTotalCap) continue;
    const artistOverLimit = discArtistPlays >= maxDiscPerArtist || artistPlays >= (isSeedArtistCand ? artistLimit : 1);

    const candP = cand.passport;
    if (isHyperpopClubBlockedHipHop(blockHyperpopHipHop, candP, cand)) continue;
    const cursorMatch = matrix.computeFourGenreMatch(cursorGenres, candP.genres, cursorCoords, candP.coords);
    const matrixScore = 0.60 * cursorMatch.score + 0.40 * cand.seedMatch.score;
    const discLatinBridge = isLatinEnglishBridgeSeed(seedP) || isLatinEnglishBridgeSeed(anchorP);
    const discBridgeGenre = discLatinBridge ? ((seedP?.genres || []).find((g) => LATIN_BRIDGE_POP_GENRES.has(g)) || 'dance-pop') : null;
    let discHop = seedP?.genres?.[0] && candP?.genres?.[0]
      ? matrix.getGenreHopDistance(seedP.genres[0], candP.genres[0])
      : 99;
    if (discBridgeGenre && candP?.genres?.[0]) {
      const bHop = matrix.getGenreHopDistance(discBridgeGenre, candP.genres[0]);
      if (bHop < discHop) discHop = bHop;
    }
    if (discHop > 2) continue;

    let rhythmScore = 0.85;
    const bpmDiff = octaveBpmDiff(prevPassport.bpm, cand.bpm, prevPassport, cand.passport);
    if (bpmDiff !== null) {
      rhythmScore = Math.max(0.12, Math.exp(-bpmDiff / 18));
    }

    let sceneFactor = 0.85;
    if (seedP.scene === 'italian') {
      sceneFactor = candP.scene === 'italian' ? 1.0 : 0.15;
    } else if (seedP.scene === 'global') {
      sceneFactor = candP.scene === 'global' ? 1.0 : (matrixScore >= 0.72 ? 0.65 : 0.25);
    } else if (seedP.scene === 'latin' && discLatinBridge && candP.scene === 'global') {
      sceneFactor = 0.94;
    } else {
      sceneFactor = candP.scene === seedP.scene ? 1.0 : 0.35;
    }

    const isClassicEraSeed = seedYear > 1950 && seedYear < 2000;
    let eraFactor = 0.78;
    if (seedYear > 1950 && cand.year > 1950) {
      const eraDiff = Math.abs(seedYear - cand.year);
      const rawEra = Math.exp(-eraDiff / (isClassicEraSeed ? 17 : 20));
      eraFactor = matrixScore >= 0.78 ? Math.max(0.40, rawEra) : Math.max(0.16, rawEra);
    }

    const graphScore = cand.hop === 1 ? (0.65 + cand.graphMatch * 0.35) : (0.45 + cand.graphMatch * 0.30);
    const genreDimension = Math.min(1.0, Math.max(matrixScore, cand.hop === 1 && cand.graphMatch >= 0.75 ? matrixScore * 0.85 + graphScore * 0.15 : matrixScore));
    const audioDimension = Math.min(1.0, rhythmScore * 0.65 + (cursorMatch.coordSim || matrixScore) * 0.35);
    const eraLangDimension = Math.min(
      1.0,
      isClassicEraSeed
        ? sceneFactor * CLASSIC_ERA_SCENE_WEIGHT + eraFactor * CLASSIC_ERA_WEIGHT
        : sceneFactor * 0.75 + eraFactor * 0.25
    );

    let score = computeMultiplicativeScore(audioDimension, genreDimension, eraLangDimension);
    if (seedP.scene === 'italian' && candP.scene !== 'italian') score -= 0.32;
    if (seedP.scene === 'global' && candP.scene === 'italian') score -= 0.24;
    if (seedYear > 1950 && cand.year > 1950 && Math.abs(seedYear - cand.year) > 22) {
      score -= Math.min(0.30, (Math.abs(seedYear - cand.year) - 22) * 0.015);
    }

    const seedIsUptempo =
      (typeof seedP.energy === 'number' && seedP.energy >= 0.72) ||
      (typeof seedP.bpm === 'number' && seedP.bpm >= 115) ||
      (seedP.genres || []).slice(0, 2).some((g) => ['hyperpop', 'electroclash', 'club-pop', 'uk-garage', 'pc-music', 'glitch-pop', 'industrial-pop', 'synth-punk'].includes(g));
    if (seedIsUptempo) {
      if (typeof cand.bpm === 'number' && cand.bpm > 0 && cand.bpm < 96 && (bpmDiff === null || bpmDiff > 18)) {
        score -= 0.22;
      }
      if (/\b(stripped|acoustic|unplugged|piano\s+version|ballad)\b/i.test(cand.title || '')) {
        score -= 0.22;
      }
    }

    // Hop=2 AudioSonic brake on Discovery: prevent heavy/aggressive tracks from entering chill/psychedelic queues
    if (discHop >= 2) {
      const sEnergy = typeof seedP?.energy === 'number' ? seedP.energy : (seedP?.coords?.[1] ?? 0.5);
      const cEnergy = typeof candP?.energy === 'number' ? candP.energy : (candP?.coords?.[1] ?? 0.5);
      if (Math.abs(sEnergy - cEnergy) > 0.22 || audioDimension < 0.66) continue;
    }

    const floor = Number.isFinite(Number(minScore)) ? Number(minScore) : DEFAULT_MIN_NAS_SCORE;
    if (score >= (discHop >= 2 ? Math.max(floor, 0.62) : floor)) {
      if (artistOverLimit) overLimitScored.push({ cand, score });
      else scored.push({ cand, score });
    }
  }

  if (scored.length === 0 && overLimitScored.length > 0) scored.push(...overLimitScored);
  if (scored.length === 0) return null;
  const picked = softmaxPick(scored, 5, 0.075, deterministic, debugSeed);
  return picked ? { ...picked.cand, score: Math.round(picked.score * 1000) / 1000 } : null;
}

/**
 * Generate a universal infinite queue by walking through the 3D Micro-Genre Matrix.
 */
async function generateMatrixQueue(params) {
  const {
    seedSong,
    seedPassportPrefetched = null,
    count = 15,
    excludeIds = new Set(),
    enableDiscovery = true,
    recentHistory = [],
    trajectoryMode = 'balanced',
    clientUser = '',
    deterministic = false,
    debugSeed = null,
    queueMode: queueModeInput = null,
    allowInfiniteDrift = false,
    transitionScorer = null,
    audioMuseSimMap = null,
    audioMuseWeight = 0.15,
    // Dependencies injected from server.js
    nasTracks,
    cataloger,
    lastFmData,
    deezerData,
    activeDeezerCooc = {},
    spotifyGraph = {},
    activeUserProfile = null,
    discoveryCache = null,
    discoveryGuard = null,
    discoveryContext = {},
    getNegativePenalty,
    fetchDiscoveryTrack,
    resolveDeezerDiscoveryTrack,
    isSeasonalOrJunkTrack,
    extractFeaturedArtists,
    normalizeText,
    getPrimaryArtist,
    normalizeArtistKey: _injectedNormalizeArtistKey,
    seedClustersLegacy = [],
    seedFlags = {},
    anchorSeedSong = null,
    anchorSeedPassport = null,
    anchorSeedId = null,
    isReplenish = false,
    slotOffset = 0,
  } = params;

  const normalizedDebugSeed = (debugSeed !== null && debugSeed !== undefined && debugSeed !== '' && Number.isFinite(Number(debugSeed)))
    ? (Number(debugSeed) >>> 0)
    : null;
  let debugSeedStep = 0;
  const nextDebugSeed = () => (normalizedDebugSeed === null ? null : ((normalizedDebugSeed + debugSeedStep++) >>> 0));
  const isDeepVault = trajectoryMode === 'deep_vault';
  const isExplorer = trajectoryMode === 'explorer';
  const rawQueueMode = String(queueModeInput || params.queueMode || '').trim().toLowerCase();
  const queueMode = ['pure', 'balanced', 'affinity'].includes(rawQueueMode)
    ? rawQueueMode
    : (isDeepVault ? 'pure' : 'balanced');
  const infiniteDriftEnabled = allowInfiniteDrift === true || String(params.allowInfiniteDrift) === 'true';
  const effectiveEnableDiscovery = isDeepVault ? false : enableDiscovery;
  const discoveryRatio = isExplorer ? 2 : 3;

  const rawDriftLimit = Number(params.driftLimitHops ?? process.env.TAKTIS_DRIFT_LIMIT_HOPS ?? DEFAULT_DRIFT_LIMIT_HOPS);
  const driftLimitHops = Math.max(1, Math.min(2, Number.isFinite(rawDriftLimit) ? Math.round(rawDriftLimit) : DEFAULT_DRIFT_LIMIT_HOPS));
  const rawOasisMin = Number(params.oasisMinTracks ?? process.env.TAKTIS_BRIDGE_OASIS_MIN_TRACKS);
  const adaptiveOasisMinTracks = Number.isFinite(rawOasisMin) && rawOasisMin > 0
    ? Math.round(rawOasisMin)
    : (nasTracks.length >= 150 ? 15 : Math.max(3, Math.min(15, Math.floor(nasTracks.length * 0.12))));

  function discoveryPoolCheck() {
    return Boolean(deezerData?.discoveryCandidates?.length || lastFmData?.discoveryCandidates?.length);
  }

  // Universal Cold-Start Adaptive Weights!
  // Brand-new account (maturity = 0) -> 0% personal, redistributed cleanly to Matrix/Acoustic/Graph!
  // Mature account (maturity = 1)    -> 18% personal (strictly gated, front-loaded +/-18% tie-breaker)
  const maturity = computeProfileMaturity(activeUserProfile);
  let wPersonal, wMatrix, wAcoustic, wGraph, wSceneEra;
  if (queueMode === 'pure') {
    wPersonal = 0;
    wMatrix = 0.42;
    wAcoustic = 0.28;
    wGraph = 0.12;
    wSceneEra = 0.18;
  } else if (queueMode === 'affinity') {
    wPersonal = 0.40;
    wMatrix = 0.20;
    wAcoustic = 0.26;
    wGraph = 0.06;
    wSceneEra = 0.08;
  } else {
    wPersonal = 0.18 * maturity;
    const unusedPersonal = 0.18 - wPersonal;
    wMatrix = 0.34 + unusedPersonal * 0.50;
    wAcoustic = 0.25 + unusedPersonal * 0.30;
    wGraph = 0.20 + unusedPersonal * 0.20;
    wSceneEra = 0.13;
  }

  // 1. Authoritative 4-Genre Passport for the Seed Song (use prefetched parallel passport when available)
  const seedP = seedPassportPrefetched || await cataloger.ensureSeedPassport(seedSong);
  const seedCanonical = normalizer.buildCanonicalTrackKey(seedSong.artist || '', seedSong.title || '');
  const seedPrimary = seedCanonical.primaryArtistNormalized || getPrimaryArtist(seedSong.artist || '');
  const seedArtKey = normalizeArtistKey(seedCanonical.primaryArtist || seedSong.artist || seedPrimary);
  const seedTitNorm = seedCanonical.canonicalTitleKey || normalizeTitleSig(seedSong.title || '', seedSong.artist || '', getPrimaryArtist, normalizeText);
  const seedCanonicalKey = seedCanonical.canonicalKey || `${seedPrimary}::${seedTitNorm}`;
  // Infinite queue replenish: anchor hop/veto/locks/cadence phase to the ORIGINAL seed.
  const anchorSong = anchorSeedSong || seedSong;
  const anchorP = anchorSeedPassport || (anchorSong && String(anchorSong.id || '') !== String(seedSong.id || '')
    ? await cataloger.ensureSeedPassport(anchorSong)
    : seedP);
  const anchorCanonical = normalizer.buildCanonicalTrackKey(anchorSong.artist || '', anchorSong.title || '');
  const anchorPrimary = anchorCanonical.primaryArtistNormalized || getPrimaryArtist(anchorSong.artist || '');
  const anchorArtKey = normalizeArtistKey(anchorCanonical.primaryArtist || anchorSong.artist || anchorPrimary);
  const rawSlotOffset = Math.max(0, Number.isFinite(Number(slotOffset)) ? Math.round(Number(slotOffset)) : 0);
  const minNasScore = Number.isFinite(Number(params.minScore))
    ? Number(params.minScore)
    : (Number(process.env.TAKTIS_MIN_NAS_SCORE) || DEFAULT_MIN_NAS_SCORE);
  const seedIsInstrumental = /\binstrumental\b/i.test(seedSong.title || '');
  const seedIsClubRemix =
    /\b(remix|club\s*mix|dub\s*mix|extended\s*mix|vip\s*mix|bootleg|rework|mashup)\b/i.test(`${seedSong.artist || ''} ${seedSong.title || ''}`) &&
    !/\b(acoustic|piano|orchestral|stripped|unplugged|lo-fi|lofi)\b/i.test(seedSong.title || '');
  const seedIsClassicDiscoFunk =
    (seedP.genres || []).some((g) => g === 'disco-funk' || g === 'disco' || g === 'funk') &&
    (seedP.year || seedSong.year || 0) > 1950 &&
    (seedP.year || seedSong.year || 0) <= 1992;
  const seedCtx = detectContextTags(seedSong, seedP);
  const anchorCtx = anchorP === seedP ? seedCtx : detectContextTags(anchorSong, anchorP);
  const seedHasComedy = seedCtx.comedy;
  const seedIsChildren = seedCtx.children;
  const seedIsHoliday = seedCtx.holiday || Boolean(seedFlags.allowHoliday) || seedP.seasonalLock === 'christmas' || anchorP?.seasonalLock === 'christmas';
  const seedIsChristmas = seedP.seasonalLock === 'christmas' || anchorP?.seasonalLock === 'christmas' || seedIsHoliday;
  const seedIsEurovision = seedP.contextEcosystem === 'eurovision' || anchorP?.contextEcosystem === 'eurovision';
  const seedIsArcane = seedP.contextFranchise === 'arcane' || anchorP?.contextFranchise === 'arcane';
  const sceneLock = SCENE_LOCKS[anchorP?.scene || seedP.scene] || null;
  const macroAnchorGenre = anchorP?.genres?.[0] || seedP.genres[0] || '';
  const seedYear = seedP.year || seedSong.year || deezerData?.seedYear || 0;
  const seedIsRemastered = REMASTER_RE.test(`${seedSong.title || ''} ${seedSong.album || ''}`);
  const CLASSIC_HERITAGE_GENRES = new Set([
    'blues', 'folk', 'singer-songwriter', 'cantautorato', 'classic-rock', 'hard-rock', 'pop-rock',
    'heavy-metal', 'disco-funk', 'disco', 'soul', 'funk', 'jazz', 'italian-pop', 'prog-rock',
    'synth-pop', 'new-wave', 'post-punk', 'grunge', 'hip-hop-classic', 'boom-bap', 'rnb-classic',
    'motown', 'reggae', 'latin-pop', 'eurodance',
  ]);
  const normalizeEffectiveYear = (rawY, isRemastered, genres) => {
    const y = Number(rawY || 0);
    if (!Number.isFinite(y) || y < 1920) return 0;
    const genreList = Array.isArray(genres) ? genres : [];
    const isClassicHeritage = genreList.some((g) => CLASSIC_HERITAGE_GENRES.has(g));
    // A modern remaster year on a classic-heritage track is not the original era.
    if (isRemastered && isClassicHeritage && y >= 1998) return 0;
    return y;
  };
  const seedIsRemasteredClassic =
    seedIsRemastered &&
    seedYear >= 1998 &&
    (seedP.genres || []).some((g) => CLASSIC_HERITAGE_GENRES.has(g));
  const effectiveSeedYear = normalizeEffectiveYear(seedYear, seedIsRemastered, seedP.genres);
  const seedPrimaryMacro = String(matrix.GENRE_NODES?.[seedP.genres?.[0]]?.macro || matrix.GENRE_NODES?.[seedP.genres?.[0]]?.family || '').toLowerCase();
  const eraWindowYears = (['pop', 'hiphop', 'electronic', 'rnb', 'latin'].includes(seedPrimaryMacro) || seedP.scene === 'italian')
    ? 14
    : (['jazz', 'blues', 'classical', 'acoustic', 'soundtrack'].includes(seedPrimaryMacro) ? 28 : 18);
  const isClassicPre2000Seed = effectiveSeedYear > 1950 && effectiveSeedYear < 2000;
  const HYPERPOP_CLUB_SEED_GENRES = new Set([
    'hyperpop', 'electroclash', 'club-pop', 'uk-garage', 'pc-music', 'glitch-pop', 'industrial-pop', 'synth-punk',
    'deconstructed-club', 'hip-house', 'electropop', 'dance-pop', 'k-pop', 'eurodance',
  ]);
  const seedIsHyperpopClubGenre = (seedP.genres || []).slice(0, 2).some((g) => HYPERPOP_CLUB_SEED_GENRES.has(g));
  const seedIsClubRap = ((seedP.genres || [])[0] === 'hip-hop-classic' || (seedP.genres || [])[0] === 'hip-hop-modern' || (seedP.genres || [])[0] === 'hip-house')
    && (seedP.genres || []).slice(1).some((g) => ['jazz-rap', 'alt-hiphop', 'lo-fi-hiphop', 'hip-house'].includes(g))
    && Number(seedP.bpm) >= 120 && Number(seedP.bpm) <= 135
    && Number(seedP.danceability) >= 0.60;
  const seedIsHyperpopClub = seedIsHyperpopClubGenre || seedIsClubRap;
  const seedFeatSet = new Set(extractFeaturedArtists(seedSong.artist || '', seedSong.title || '').map((a) => normalizeText(a)));
  const seedFeatTitleRegex = seedPrimary
    ? new RegExp(`(?:feat\\.?|ft\\.?|with|remix|edit|x)\\s+[^)\\]]*${seedPrimary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
    : null;

  const VARIANT_JUNK_REGEX = /\b(instrumental|acappella|acapella|karaoke|rehearsal|demo version|commentary)\b/i;
  const SPOKEN_OUTRO_REGEX = /\b(spoken\s*word|monologue|poem|poetry|outro|speech|interlude|prelude|prologue|epilogue|phantom regret)\b/i;

  // 2. Build Scored Candidate Pool from NAS library (+ signature set for deduplicating discovery)
  const candidatePool = [];
  const candidatePoolById = new Map();
  const nasByGenre = new Map(); // genreSlug -> array of in-area candidate items (within driftLimitHops)
  const recyclableNasAreaPool = []; // tracks excluded by history/excludeIds within driftLimitHops, ordered oldest-played first
  const isUserBlocked = (sig, id, art) =>
    getNegativePenalty(sig, clientUser) > 0 ||
    getNegativePenalty(String(id), clientUser) > 0 ||
    (art !== seedPrimary && getNegativePenalty(art, clientUser) > 0) ||
    isUserDossierBlocked(activeUserProfile, sig, id, art !== seedPrimary ? art : null);

  // Merge user-isolated recent history into anti-repeat historyOrderMap
  const userRecentIds = Array.isArray(activeUserProfile?.recentTrackIds) ? activeUserProfile.recentTrackIds : [];
  const mergedRecentHistory = [...new Set([...(Array.isArray(recentHistory) ? recentHistory : []), ...userRecentIds])];
  const historyOrderMap = new Map();
  for (let i = 0; i < mergedRecentHistory.length; i++) {
    historyOrderMap.set(String(mergedRecentHistory[i]), i);
  }
  const anchorGenre = macroAnchorGenre;
  const seedIsLatinBridge = isLatinEnglishBridgeSeed(seedP) || isLatinEnglishBridgeSeed(anchorP);
  const latinBridgePopGenre = seedIsLatinBridge
    ? ((seedP.genres || []).find((g) => LATIN_BRIDGE_POP_GENRES.has(g)) || 'dance-pop')
    : null;
  const nasSigSet = new Set();
  const seedCadencePool = [];
  const nasTitleArtists = new Map(); // canonicalTitleKey -> Set(primaryArtistNorm) for cover-band dedup

  for (const t of nasTracks) {
    if (!t || !t.id) continue;
    const candCanonical = normalizer.buildCanonicalTrackKey(t.artist || '', t.title || '');
    const candArt = candCanonical.primaryArtistNormalized || getPrimaryArtist(t.artist || '');
    const candTitNorm = candCanonical.canonicalTitleKey || normalizeTitleSig(String(t.title || ''), t.artist || '', getPrimaryArtist, normalizeText);
    const candSig = `${candArt}:${candTitNorm}`;
    const candCanonicalKey = candCanonical.canonicalKey || `${candArt}::${candTitNorm}`;
    const candDedupTit = normalizeDedupTitle(String(t.title || ''), t.artist || '');
    const candArtKeyForDedup = normalizeArtistKey(candCanonical.primaryArtist || t.artist || candArt);
    const candDedupSig = candArt && candDedupTit ? `${candArtKeyForDedup}:${candDedupTit}` : '';
    if (candArt && candTitNorm) {
      nasSigSet.add(candSig);
      nasSigSet.add(candCanonicalKey);
      if (candDedupSig) nasSigSet.add(candDedupSig);
      if (!nasTitleArtists.has(candTitNorm)) nasTitleArtists.set(candTitNorm, new Set());
      nasTitleArtists.get(candTitNorm).add(candArt);
      if (candDedupTit) {
        if (!nasTitleArtists.has(candDedupTit)) nasTitleArtists.set(candDedupTit, new Set());
        nasTitleArtists.get(candDedupTit).add(candArtKeyForDedup);
      }
    }

    const isInitiallyExcluded = excludeIds.has(t.id);
    if (isSeasonalOrJunkTrack(t, { ...seedFlags, allowHoliday: seedIsHoliday })) continue;

    const rawArtCheck = String(t.artist || '').trim().toLowerCase();
    if (!rawArtCheck || rawArtCheck === 'unknown' || rawArtCheck === '[unknown artist]' || rawArtCheck === 'unknown artist') continue;
    const rawPathCheck = String(t.path || '').toLowerCase();
    if (rawPathCheck.endsWith('.tmp') || rawPathCheck.includes('.flac.tmp')) continue;
    if (typeof t.duration === 'number' && t.duration > 0 && t.duration <= 15) continue;

    const rawTit = String(t.title || '');
    if (!seedIsInstrumental && VARIANT_JUNK_REGEX.test(rawTit)) continue;
    // Anti-interlude/intro/skit filter (duration < 90s or interlude-like title, e.g. Chromatica I)
    if (isInterludeTrack(t) && String(t.id) !== String(seedSong.id)) continue;
    // Filter out workout/cover compilations, remix labels and YouTube re-uploader channels
    const rawGenreCheck = String(t.genre || '') + ' ' + (Array.isArray(t.genres) ? t.genres.map((g) => g?.name || '').join(' ') : '');
    if (normalizer.isWorkoutCompilationTrack(t.artist || '', rawTit, t.album || '')
      || /\b(power\s+music\s+workout|workout\s+remix\s+factory|hits\s+of\s+the\s+music|workout\s+mix|fitness\s*&\s*workout)\b/i.test(`${t.artist || ''} ${rawTit} ${rawGenreCheck}`)) continue;
    if (/\b(7clouds|lyrics?\s+channel|grunge87)\b/i.test(String(t.artist || ''))) continue;
    if (/\s-\s.+\((?:official\s*(?:music\s*|lyric\s*)?(?:video|audio)|lyrics?(?:\s*video)?|audio)\)\s*$/i.test(rawTit)) continue;

    const candArtKey = normalizeArtistKey(candCanonical.primaryArtist || t.artist || candArt);
    const isSameSeedTrack =
      String(t.id) === String(seedSong.id) ||
      (candCanonicalKey && seedCanonicalKey && candCanonicalKey === seedCanonicalKey) ||
      (candArt === seedPrimary && candTitNorm && candTitNorm === seedTitNorm);
    if (isSameSeedTrack) continue;

    if (isUserBlocked(candSig, t.id, candArt)) {
      continue;
    }

    const candP = cataloger.getPassport(t);
    if (!candP) continue;
    if (isClubHouseBlockedForSeed(seedP, candP)) continue;
    if (isHyperpopClubBlockedHipHop(seedIsHyperpopClub, candP, t)) continue;

    const candCtx = detectContextTags(t, candP);
    if (!seedIsChildren && candCtx.children) continue;
    if (seedIsChildren && !candCtx.children) continue;
    // Absolute bidirectional seasonalLock veto: christmas tracks cannot leave or enter another context.
    const candIsChristmas = candP.seasonalLock === 'christmas' || candCtx.christmas || candCtx.holiday;
    if (seedIsChristmas !== candIsChristmas) continue;
    if (!seedHasComedy && candCtx.comedy) continue;
    if (!seedCtx.halloween && candCtx.halloween) continue;
    if (seedCtx.soundtrack && !candCtx.soundtrack && !candP.genres.some((g) => ['ambient', 'post-rock', 'symphonic-metal'].includes(g))) continue;
    if (seedP.energy !== null && seedP.energy > 0.62 && SPOKEN_OUTRO_REGEX.test(rawTit)) continue;

    // Universal Macro-Family Veto: NO track (not even same artist!) may cross an incompatible macro-family boundary.
    // Fail-closed when candidate primaryMacro is missing/fallback or raw metadata disagrees.
    const sameContextualTheme = (seedIsHoliday && candCtx.holiday) || (seedIsChildren && candCtx.children) || (seedHasComedy && candCtx.comedy);
    const macroVetoed = !sameContextualTheme && isMacroVetoedStrict(seedP, anchorP, candP, t);
    if (macroVetoed) {
      continue;
    }
    // Scene/language locks: Italian is closed in both directions; other closed scenes never cross.
    const candScene = candP.scene || 'global';
    const seedScene = anchorP?.scene || seedP.scene;
    const isSceneMismatch = Boolean(seedScene && seedScene !== 'global' && candScene !== seedScene);
    if (!sameContextualTheme && isSceneOrLanguageVetoStrict(seedP, anchorP, candP, t)) {
      continue;
    }
    if (!sameContextualTheme && isSceneMismatch && !(sceneLock && sceneLock.key === 'es-latin') && seedScene !== 'french') {
      continue;
    }

    const seedMatch = matrix.computeFourGenreMatch(seedP.genres, candP.genres, seedP.coords, candP.coords);

    const am2d = compute2DMapSim(seedP.embedding2d, candP.embedding2d);
    const realAcousticSeed = am2d !== null ? am2d * 0.78 : seedMatch.coordSim * 0.70;

    const hasExactTrack = Boolean(lastFmData?.tracks?.has(candSig));
    const exactTrackMeta = hasExactTrack ? lastFmData.tracks.get(candSig) : null;
    const affMatch = (lastFmData?.artists?.get(candArt)) || 0;
    const coocWeight = activeDeezerCooc[candArt] || (maturity > 0.2 ? (spotifyGraph[seedPrimary]?.[candArt] || 0) * 0.65 : 0);

    const fullCandArt = normalizeText(t.artist || '');
    const candFeats = extractFeaturedArtists(t.artist || '', rawTit).map((a) => normalizeText(a));
    const hasSeedRemixOrFeatInTitle = Boolean(
      seedFeatTitleRegex && seedFeatTitleRegex.test(rawTit)
    );
    const isDirectFeat =
      (seedPrimary && candArt !== seedPrimary && (fullCandArt.includes(seedPrimary) || candFeats.includes(seedPrimary) || hasSeedRemixOrFeatInTitle)) ||
      (seedFeatSet.size > 0 && seedFeatSet.has(candArt));

    const isSameArtist = candArtKey === seedArtKey;
    const candWarns = Array.isArray(candP.metadataWarnings) ? candP.metadataWarnings : [];
    const candRemasterSuspected = REMASTER_RE.test(`${t.title || ''} ${t.album || ''}`) || candWarns.includes('remaster_year_suspected');
    const candYearEff = normalizeEffectiveYear(
      candP.year || t.year || 0,
      candRemasterSuspected,
      candP.genres
    );

    const item = {
      song: t,
      passport: candP,
      ctx: candCtx,
      artist: candArt,
      artKey: candArtKey,
      titleNorm: candTitNorm,
      sig: candSig,
      canonicalKey: candCanonicalKey,
      canonicalTitleKey: candTitNorm,
      dedupTitleKey: candDedupTit,
      dedupSig: candDedupSig,
      isSameArtist,
      isDirectFeat,
      hasExactTrack,
      exactTrackMeta,
      affMatch,
      coocWeight,
      amCosine: 0,
      realAcousticSeed,
      seedMatch,
      personalAff: 0,
      dossierSignal: 0,
      year: candYearEff,
      rawYear: candP.year || t.year || 0,
      sceneMismatch: isSceneMismatch,
      isOutsideEurovision: Boolean(seedIsEurovision && candP.contextEcosystem !== 'eurovision' && !candCtx.eurovision),
      isArcaneFranchise: Boolean(candP.contextFranchise === 'arcane' || candCtx.arcane),
    };
    item.dossierSignal = computeDossierTieBreaker(activeUserProfile, maturity, item);

    const candG1 = candP.genres[0] || '';
    let hopFromAnchor = anchorGenre && candG1 ? matrix.getGenreHopDistance(anchorGenre, candG1) : 99;
    if (latinBridgePopGenre && candG1) {
      const bridgeHop = matrix.getGenreHopDistance(latinBridgePopGenre, candG1);
      if (bridgeHop < hopFromAnchor) hopFromAnchor = bridgeHop;
    }
    item.hopFromAnchor = hopFromAnchor;
    // Strict 2-hop drift anchor relative to the original seed's primary genre (NO Hop=3 bleed!)
    const withinAreaDrift = hopFromAnchor <= driftLimitHops;
    if (withinAreaDrift && (candArtKey === anchorArtKey || candArt === anchorPrimary)) {
      seedCadencePool.push(item);
    }

    if (isInitiallyExcluded) {
      const recycleSceneOk =
        (seedP.scene === 'global' && candP.scene === 'global') ||
        (seedP.scene !== 'global' && candP.scene === seedP.scene);
      if (withinAreaDrift && recycleSceneOk && seedMatch.score >= 0.56) {
        const hIdx = historyOrderMap.has(String(t.id)) ? historyOrderMap.get(String(t.id)) : -1;
        recyclableNasAreaPool.push({ ...item, historyOrder: hIdx });
      }
      continue;
    }

    if (!withinAreaDrift && !sameContextualTheme) continue;

    for (const g of candP.genres.slice(0, 2)) {
      if (!g) continue;
      if (!nasByGenre.has(g)) nasByGenre.set(g, []);
      nasByGenre.get(g).push(item);
    }

    // Track-First Gate: NO same-artist or direct-feat bypass! Every track is evaluated strictly as an individual song within <= 2 hops.
    const passesGate =
      sameContextualTheme ||
      (seedMatch.score >= 0.44) ||
      (hasExactTrack && seedMatch.score >= 0.38);

    if (!passesGate) continue;

    // NAS quality floor: block low-affinity/foreign-genre filler before it can enter the candidate pool.
    const candSceneQuality = String(candP.scene || 'global').toLowerCase();
    if (seedP.scene === 'latin' && candSceneQuality !== 'latin' && !sameContextualTheme) {
      if (!(seedIsLatinBridge && candSceneQuality === 'global')) continue;
    }
    if (
      isClassicPre2000Seed &&
      !item.isSameArtist &&
      !sameContextualTheme &&
      item.year > 1950 &&
      Math.abs(item.year - effectiveSeedYear) > eraWindowYears + 8
    ) {
      continue;
    }
    if (
      effectiveSeedYear >= 2008 &&
      !seedIsRemasteredClassic &&
      !item.isSameArtist &&
      !sameContextualTheme &&
      !hasExactTrack &&
      item.affMatch < 0.35 &&
      item.coocWeight < 0.35
    ) {
      const candClassicHeritage = (candP.genres || []).some((g) => CLASSIC_HERITAGE_GENRES.has(g));
      const isOldTrack = item.year > 1950 && item.year < effectiveSeedYear - (eraWindowYears + 12);
      const isUnknownOrRemasterClassic = item.year <= 1950 && (candClassicHeritage || candRemasterSuspected || candWarns.includes('remaster_year_suspected'));
      const isRemasteredClassicYear = candRemasterSuspected && candClassicHeritage && item.year >= 1998;
      if (isOldTrack || isUnknownOrRemasterClassic || isRemasteredClassicYear) continue;
    }
    if (item.hopFromAnchor >= 2 && seedMatch.score < 0.62 && !sameContextualTheme && !hasExactTrack) continue;

    candidatePool.push(item);
    candidatePoolById.set(String(t.id), item);
  }
  recyclableNasAreaPool.sort((a, b) => a.historyOrder - b.historyOrder);

  // 2b. Build Universal 3D Matrix Discovery Pool (if discovery enabled)
  const discoveryPool = effectiveEnableDiscovery
    ? buildDiscoveryCandidatePool({
        deezerData,
        lastFmData,
        nasSigSet,
        seedP,
        anchorP,
        seedPrimary,
        seedTitNorm,
        seedIsInstrumental,
        seedHasComedy,
        seedIsChildren,
        seedIsHoliday,
        seedFlags,
        seedTitleAllowsRemix: normalizer.seedTitleIsRemix(seedSong.title || ''),
        clientUser,
        cataloger,
        getNegativePenalty,
        isSeasonalOrJunkTrack,
        getPrimaryArtist,
        normalizeArtistKey,
        normalizeText,
      })
    : [];

  // A brand-new autoplay queue may fetch through the early-prefetch guard when the
  // genre/scene-compatible cache is sparse. Hourly/daily caps remain authoritative.
  const isInitialAutoplay = !isReplenish && !discoveryContext?.isReplenish && rawSlotOffset === 0;
  const initialCacheMatches = isInitialAutoplay && discoveryCache && typeof discoveryCache.findByGenres === 'function'
    ? discoveryCache.findByGenres(seedP.genres || [], excludeIds, 3, {
        scene: seedP.scene || 'global',
        minScore: 0.60,
        seedFamily: matrix.getGenreMacro(seedP.genres?.[0] || ''),
        seedEnergy: typeof seedP.energy === 'number' ? seedP.energy : seedP.coords?.[1],
        seedYear,
      }).length
    : 0;
  const cacheSparse = isInitialAutoplay && initialCacheMatches < 3;
  // The resolver performs a second guard check; share the initial-queue exemption with it.
  discoveryContext.isInitialAutoplay = isInitialAutoplay;
  discoveryContext.cacheSparse = cacheSparse;
  const guardVerdict = discoveryGuard
    ? discoveryGuard.evaluatePermission(clientUser, {
        enableDiscovery: effectiveEnableDiscovery,
        connectorConfigured: discoveryContext?.connectorConfigured !== undefined
          ? Boolean(discoveryContext.connectorConfigured)
          : Boolean(typeof resolveDeezerDiscoveryTrack === 'function' || discoveryPoolCheck()),
        isSkip: Boolean(discoveryContext?.isSkip),
        isPrefetch: Boolean(discoveryContext?.isPrefetch),
        isReplenish: Boolean(isReplenish || discoveryContext?.isReplenish),
        isInitialAutoplay,
        cacheSparse,
        playbackProgress: typeof discoveryContext?.playbackProgress === 'number' ? discoveryContext.playbackProgress : null,
      })
    : null;
  const externalDiscoveryAllowed = effectiveEnableDiscovery && (!guardVerdict || guardVerdict.allowed);
  if (guardVerdict && !guardVerdict.allowed && effectiveEnableDiscovery) {
    console.log(
      `[Matrix3D] Discovery blocked seed="${seedSong.artist} - ${seedSong.title}" guardReason=${guardVerdict.reason || 'unknown'}`
    );
  }

  // 3. Elastic Matrix-Walk Assembly (Universal & Spotify-Calibrated)
  const finalQueue = [];
  const usedIds = new Set(excludeIds);
  const usedSigs = new Set();
  const usedCanonicalKeys = new Set();
  const usedCanonicalTitleSlots = new Map();
  const seedDedupTit = normalizeDedupTitle(seedSong.title || '', seedSong.artist || '');
  if (seedPrimary && seedTitNorm) usedSigs.add(`${seedPrimary}:${seedTitNorm}`);
  if (seedArtKey && seedDedupTit) usedSigs.add(`${seedArtKey}:${seedDedupTit}`);
  if (seedCanonicalKey) usedCanonicalKeys.add(seedCanonicalKey);
  if (seedTitNorm) usedCanonicalTitleSlots.set(seedTitNorm, 0);
  if (seedDedupTit) usedCanonicalTitleSlots.set(seedDedupTit, 0);

  const lastPlayedAtSlot = new Map([[seedArtKey, 0]]);
  const artistUsage = new Map();
  const discoveryArtistUsage = new Map();

  const MIN_ARTIST_COOLDOWN_SLOTS = 4;
  const maxPerArtist = (item, currentSlot = 1) => {
    // Hard cap: max 2 tracks per artist in slots 1-15 (seed slot excluded), max 3 after slot 15.
    if (currentSlot <= 15) return 2;
    return 3;
  };
  const getDiscoveryArtistLimit = (artKey, currentSlot) =>
    maxPerArtist({ isSameArtist: artKey === seedArtKey, affMatch: 0, coocWeight: 0 }, currentSlot);
  const isSeedCadenceSlotAt = (slot) => {
    const abs = slot + rawSlotOffset;
    const offset = seedIsEurovision ? SEED_CADENCE_OFFSET_EUROVISION : 1;
    return abs >= offset && ((abs - offset) % SEED_CADENCE_PERIOD === 0);
  };

  let prevPassport = seedP;
  const recentWindowPassports = [seedP];
  if (Array.isArray(recentHistory) && recentHistory.length > 0) {
    for (let i = recentHistory.length - 1; i >= 0; i--) {
      const hTrack = nasTracks.find((t) => t.id === recentHistory[i]);
      if (hTrack) {
        const hp = cataloger.getPassport(hTrack);
        if (hp) {
          prevPassport = hp;
          recentWindowPassports.push(hp);
          break;
        }
      }
    }
  }

  let nasTrackCounter = 0;
  let consecutiveDiscoveryCounter = 0;
  let deferredDiscoverySlots = 0;
  let loopIterations = 0;

  // Adaptive NAS : Discovery Ratio & Budget based on UNIQUE STRONG NAS ARTISTS for THIS seed's primary genre / graph (scene & era aware!)
  const isSceneAndEraCompatible = (candP) => {
    if (!candP) return false;
    const cScene = String(candP.scene || 'global').toLowerCase();
    if (seedP.scene === 'italian' && cScene !== 'italian') return false;
    if (seedP.scene === 'latin' && cScene !== 'latin') {
      if (!((isLatinEnglishBridgeSeed(seedP) || isLatinEnglishBridgeSeed(anchorP)) && cScene === 'global')) return false;
    }
    if (seedP.scene === 'french' && cScene !== 'french') return false;
    if (seedP.scene === 'global') {
      if (['italian', 'kpop', 'jpop', 'french', 'nordic', 'german', 'slavic', 'turkish'].includes(cScene)) return false;
      const seedWantsLatin = seedP.genres.some((g) => /^(latin-|reggaeton|salsa|bachata|samba|bossa)/.test(g));
      if (cScene === 'latin' && !seedWantsLatin) return false;
    }
    const cYear = Number(candP.year || 0);
    if (seedYear > 1950 && cYear > 1950 && Math.abs(seedYear - cYear) > 25) return false;
    return true;
  };
  // Deterministic NAS : Discovery Cadence based ONLY on strong NAS matches not yet played in this session:
  //   same seed artist OR exact specific G1 match (hop === 0, non-umbrella) OR 4-genre + acoustic >= 0.65
  //   >= 12 strong NAS matches -> 2:1 (Discovery at #3,#6,#9,#12,#15...)
  //   4..11 strong NAS matches -> 1:1
  //   2..3 strong NAS matches  -> 1:2
  //   0..1 strong NAS matches  -> 1:3
  const anchorG1 = anchorP?.genres?.[0] || seedP.genres?.[0] || '';
  const strongNasMatches = candidatePool.filter((c) => {
    if (!c || !c.passport) return false;
    if (c.song && excludeIds.has(c.song.id)) return false;
    if (!isSceneAndEraCompatible(c.passport)) return false;
    // Candidate pool already passed fail-closed macro/scene/language vetoes at build time.
    if (c.isSameArtist || c.artKey === seedArtKey || c.artist === seedPrimary) return true;
    const candG1 = c.passport.genres?.[0] || '';
    if (c.hopFromAnchor === 0 && candG1 && candG1 === anchorG1 && !UMBRELLA_G1_CADENCE.has(candG1)) return true;
    if (c.seedMatch?.score >= 0.65 && computeCandidateAcousticSimilarity(seedP, c.passport) >= 0.65) return true;
    return false;
  });
  const strongNasCount = strongNasMatches.length;
  const strongNasArtists = new Set(strongNasMatches.map((c) => c.artKey));
  const isProtectedTheme = seedIsHoliday || seedIsChildren || seedHasComedy || seedCtx.soundtrack || seedCtx.halloween;
  const isUltraNicheOnNas = strongNasCount <= 1;
  const isNicheOnNas = strongNasCount >= 2 && strongNasCount <= 11;
  const isSmallAffineNasPool = strongNasCount <= SMALL_AFFINE_NAS_THRESHOLD;
  const effectiveNasFloor = isSmallAffineNasPool
    ? Math.max(minNasScore, NAS_QUALITY_FLOOR)
    : minNasScore;
  const dynamicTierBFloor = isSmallAffineNasPool
    ? effectiveNasFloor
    : Math.min(effectiveNasFloor, DEFAULT_TIER_B_FLOOR);
  let cadenceNasPerDisc = 999;
  let cadenceMaxConsecutive = 0;
  let discoveryOnly = false;
  if (effectiveEnableDiscovery) {
    if (strongNasCount >= 12) {
      cadenceNasPerDisc = 2; cadenceMaxConsecutive = 1;
    } else if (strongNasCount >= 4) {
      cadenceNasPerDisc = 1; cadenceMaxConsecutive = 1;
    } else if (strongNasCount >= 2) {
      cadenceNasPerDisc = 1; cadenceMaxConsecutive = 2;
    } else {
      cadenceNasPerDisc = 1; cadenceMaxConsecutive = 3;
      discoveryOnly = false;
    }
  }
  const cadenceCycleLen = cadenceNasPerDisc + cadenceMaxConsecutive;
  const effectiveDiscoveryRatio = !effectiveEnableDiscovery
    ? 999
    : Math.round((cadenceNasPerDisc / Math.max(1, cadenceMaxConsecutive)) * 100) / 100;
  console.log(
    `[Matrix3D] Seed="${seedSong.artist} - ${seedSong.title}" genres=[${seedP.genres.join(',')}] strongNas=${strongNasCount} (artists=${strongNasArtists.size}) -> cadence=${effectiveEnableDiscovery ? `${cadenceNasPerDisc}:${cadenceMaxConsecutive}${discoveryOnly ? ' (Discovery-only)' : ''}` : 'NAS-ONLY'} discPool=${discoveryPool.length} maturity=${maturity.toFixed(2)}`
  );

  const targetConsecutiveDiscoveries = cadenceMaxConsecutive;
  const maxDiscPerArtist = 1;
  const maxExternalCaps = guardVerdict
    ? (guardVerdict.allowed ? guardVerdict.maxNewDiscoveries : 0)
    : count;
  const discoveryShare = discoveryOnly ? 1 : (cadenceCycleLen > 0 ? cadenceMaxConsecutive / cadenceCycleLen : 0);
  const maxDiscoverySlots = !effectiveEnableDiscovery
    ? 0
    : (queueMode === 'affinity'
      ? Math.max(1, Math.round(count * 0.12))
      : (isSmallAffineNasPool
        ? count
        : Math.min(count, Math.max(1, Math.ceil(count * discoveryShare) + 1))));
  let arcanePicked = 0;
  const maxArcanePicks = Math.max(1, Math.ceil(count * ARCANE_MAX_RATIO));
  let discoverySlotsPicked = 0;
  let externalDiscoveriesPlanned = 0;
  const discoveryHttpBudget = { remaining: externalDiscoveryAllowed ? Math.min(4, maxExternalCaps) : 0 }; // used only for legacy fallback if discPool is empty

  // Bridge & Drift State
  let currentGenreNode = anchorGenre;
  const visitedOases = new Set(anchorGenre ? [anchorGenre] : []);
  let activeBridgeSteps = [];
  let bridgeCushionUsed = 0;
  let bridgeLocalStepsUsed = 0;

  const isUnusedItem = (item) => {
    if (!item || usedIds.has(item.song.id) || usedSigs.has(item.sig)) return false;
    if (item.canonicalKey && usedCanonicalKeys.has(item.canonicalKey)) return false;
    return true;
  };

  const isQueuedInFinal = (trackId) => finalQueue.some((q) => q && String(q.id) === String(trackId));

  const pickNasRediscovery = (currentSlot, floor = 0.50, opts = {}) => {
    const relaxScene = opts.relaxScene === true;
    const nowMs = Date.now();
    const found = [];
    for (const t of nasTracks) {
      if (!t || !t.id) continue;
      if (String(t.id) === String(seedSong.id) || isQueuedInFinal(t.id)) continue;
      if (isSeasonalOrJunkTrack(t, { ...seedFlags, allowHoliday: seedIsHoliday })) continue;
      const cp = cataloger.getPassport(t);
      if (!cp || !Array.isArray(cp.genres) || cp.genres.length === 0) continue;
      if (isMacroVetoedStrict(seedP, anchorP, cp, t)) continue;
      if (!relaxScene && isSceneOrLanguageVetoStrict(seedP, anchorP, cp, t)) continue;
      if (!relaxScene && seedP.scene && seedP.scene !== 'global' && seedP.scene !== 'latin' && seedP.scene !== 'french') {
        if (String(cp.scene || 'global').toLowerCase() !== String(seedP.scene).toLowerCase()) continue;
      }
      const match = matrix.computeFourGenreMatch(seedP.genres, cp.genres, seedP.coords, cp.coords);
      if (match.score < floor) continue;
      const plays = Number(t.playCount || cp.playCount || 0);
      const playedTs = Date.parse(t.played || cp.lastPlayedAt || '') || 0;
      const daysSince = playedTs > 0 ? (nowMs - playedTs) / 86400000 : 999;
      if (plays >= 3 && daysSince <= 60) continue;
      const lowPlayBonus = plays <= 1 ? 0.14 : (plays <= 2 ? 0.07 : 0);
      const ageBonus = Math.min(0.18, (daysSince / 180) * 0.18);
      const score = Math.min(1, match.score * 0.68 + lowPlayBonus + ageBonus);
      found.push({ song: t, passport: cp, score, matchScore: match.score, hops: match.minHop, plays, daysSince });
    }
    if (found.length === 0) return null;
    found.sort((a, b) => (b.score - a.score) || (b.daysSince - a.daysSince));
    return found[0];
  };

  // 4-step progressive drift for allowInfiniteDrift: moving anchor on last ~5 tracks.
  const pickInfiniteDriftCandidate = (step, currentSlot) => {
    const windowPassports = recentWindowPassports.slice(-5).filter(Boolean);
    const anchorList = windowPassports.length > 0 ? [...windowPassports] : [seedP];
    if (prevPassport && !anchorList.includes(prevPassport)) anchorList.push(prevPassport);
    const anchorGenres = [...new Set(anchorList.flatMap((p) => (Array.isArray(p?.genres) ? p.genres.slice(0, 2) : [])))].filter((g) => matrix.GENRE_NODES[g]);
    const anchorCoords = averageCoords(anchorList.map((p) => p.coords).filter(Boolean)) || seedP.coords || [0.5, 0.5, 0.5];
    const meanField = (key, fallback) => {
      let sum = 0, n = 0;
      for (const p of anchorList) {
        const v = (p?.audioVector && Number.isFinite(Number(p.audioVector[key]))) ? Number(p.audioVector[key]) : Number(p?.[key]);
        if (Number.isFinite(v)) { sum += v; n++; }
      }
      return n > 0 ? sum / n : fallback;
    };
    const aEnergy = meanField('energy', 0.5);
    const aValence = meanField('valence', 0.5);
    const aDance = meanField('danceability', 0.5);
    const aAcoustic = meanField('acousticness', 0.5);
    const aElectronic = meanField('electronicity', 0.5);
    const aBpm = meanField('bpm', seedP.bpm || 110);
    const nowMs = Date.now();
    const scored = [];
    for (const t of nasTracks) {
      if (!t || !t.id) continue;
      if (String(t.id) === String(seedSong.id) || isQueuedInFinal(t.id)) continue;
      const excluded = usedIds.has(t.id) || usedSigs.has(`${t.artist}:${t.title}`);
      if (step !== 4 && excluded) continue;
      if (isSeasonalOrJunkTrack(t, { ...seedFlags, allowHoliday: seedIsHoliday })) continue;
      const cp = cataloger.getPassport(t);
      if (!cp || !Array.isArray(cp.genres) || cp.genres.length === 0) continue;
      const driftArtKey = normalizeArtistKey(cp.primaryArtist || cp.artist || t.artist || '');
      if (driftArtKey && driftArtKey === seedArtKey && String(t.id) !== String(seedSong.id)) continue;
      if ((artistUsage.get(driftArtKey) || 0) >= maxPerArtist({ isSameArtist: driftArtKey === seedArtKey }, currentSlot)) continue;
      const driftLastSlot = lastPlayedAtSlot.get(driftArtKey);
      const driftMinGap = currentSlot <= 15 ? MIN_ARTIST_COOLDOWN_SLOTS : 3;
      if (driftLastSlot !== undefined && (currentSlot - driftLastSlot) < driftMinGap) continue;
      if (isHyperpopClubBlockedHipHop(seedIsHyperpopClub, cp, t)) continue;
      if (isMacroVetoedStrict(seedP, anchorP, cp, t)) continue;
      if (step < 3 && isSceneOrLanguageVetoStrict(seedP, anchorP, cp, t)) continue;
      if (step === 4 && isSceneOrLanguageVetoStrict(seedP, anchorP, cp, t)) continue;
      const candVec = cp.audioVector || cp;
      const cEnergy = Number.isFinite(Number(candVec.energy)) ? Number(candVec.energy) : 0.5;
      const cValence = Number.isFinite(Number(candVec.valence)) ? Number(candVec.valence) : 0.5;
      const cDance = Number.isFinite(Number(candVec.danceability)) ? Number(candVec.danceability) : 0.5;
      const cAcoustic = Number.isFinite(Number(candVec.acousticness)) ? Number(candVec.acousticness) : 0.5;
      const cElectronic = Number.isFinite(Number(candVec.electronicity)) ? Number(candVec.electronicity) : 0.5;
      const cBpm = Number(cp.bpm || t.bpm || 110);
      const bpmD = octaveBpmDiff(aBpm, cBpm, prevPassport, cp);
      const bpms = bpmD !== null ? Math.max(0.10, Math.exp(-bpmD / 22)) : 0.78;
      const dspSim = Math.max(0.05, 1 - Math.abs(aEnergy - cEnergy) * 1.35) * 0.24
        + Math.max(0.08, 1 - Math.abs(aValence - cValence) * 1.15) * 0.14
        + Math.max(0.08, 1 - Math.abs(aElectronic - cElectronic) * 1.25) * 0.18
        + bpms * 0.18
        + Math.max(0.08, 1 - Math.abs(aDance - cDance) * 1.25) * 0.14
        + Math.max(0.08, 1 - Math.abs(aAcoustic - cAcoustic) * 1.10) * 0.12;
      let genreSim = 0;
      for (const ag of anchorGenres) {
        for (const cg of cp.genres.slice(0, 4)) {
          const p = matrix.getGenreProximity(ag, cg);
          if (p > genreSim) genreSim = p;
        }
      }
      if (genreSim === 0) genreSim = matrix.computeFourGenreMatch(anchorGenres, cp.genres, anchorCoords, cp.coords).score;
      const playedTs = Date.parse(t.played || cp.lastPlayedAt || '') || 0;
      const daysSince = playedTs > 0 ? (nowMs - playedTs) / 86400000 : 999;
      let score = 0;
      if (step === 1) {
        if (genreSim < 0.50 || dspSim < 0.55) continue;
        score = genreSim * 0.50 + dspSim * 0.50;
      } else if (step === 2) {
        if (genreSim < 0.25 || dspSim < 0.78) continue;
        score = dspSim * 0.65 + genreSim * 0.35;
      } else if (step === 3) {
        if (genreSim < 0.30 || dspSim < 0.78) continue;
        score = dspSim * 0.70 + genreSim * 0.30;
      } else {
        if (genreSim < 0.30 || dspSim < 0.45) continue;
        if ((Number(t.playCount || 0) >= 3 && daysSince <= 60) || excluded === false && daysSince < 60 && Number(t.playCount || 0) > 2) continue;
        const recencyBonus = Math.min(0.20, (daysSince / 365) * 0.20);
        score = genreSim * 0.40 + dspSim * 0.40 + recencyBonus;
      }
      scored.push({ song: t, passport: cp, score, genreSim, dspSim, daysSince });
    }
    if (scored.length === 0) return null;
    if (step === 4) scored.sort((a, b) => (b.daysSince - a.daysSince) || (b.score - a.score));
    else scored.sort((a, b) => b.score - a.score);
    return { ...scored[0], step };
  };

  const countFreshInCloseArea = (nodeId, relaxEra = false) => {
    const closeNodes = matrix.getCloseNeighbors(nodeId, BRIDGE_CLOSE_AFFINITY);
    const seenIds = new Set();
    const items = [];
    const artists = new Set();
    for (const nId of closeNodes) {
      const list = nasByGenre.get(nId) || [];
      for (const item of list) {
        if (seenIds.has(item.song.id) || !isUnusedItem(item)) continue;
        if (isMacroVetoedStrict(seedP, anchorP, item.passport, item.song)) continue;
        if (isSceneOrLanguageVetoStrict(seedP, anchorP, item.passport, item.song)) continue;
        if (relaxEra) {
          const cScene = String(item.passport?.scene || 'global').toLowerCase();
          if (seedP.scene === 'latin' && cScene !== 'latin') continue;
          if (seedP.scene === 'french' && cScene !== 'french') continue;
        } else if (!isSceneAndEraCompatible(item.passport)) {
          continue;
        }
        seenIds.add(item.song.id);
        items.push(item);
        artists.add(item.artKey);
      }
    }
    return { count: items.length, uniqueArtists: artists.size, items };
  };

  const getCursorForSlot = (currentSlot) => {
    let wSeed, wPrev, wWin;
    if (currentSlot <= 4 && currentGenreNode === anchorGenre) {
      wSeed = 0.74; wPrev = 0.18; wWin = 0.08;
    } else if (isDeepVault) {
      wSeed = 0.75; wPrev = 0.15; wWin = 0.10;
    } else if (isExplorer) {
      wSeed = 0.25; wPrev = 0.50; wWin = 0.25;
    } else {
      wSeed = 0.55; wPrev = 0.30; wWin = 0.15;
    }
    const anchorCoords = (currentGenreNode && currentGenreNode !== anchorGenre && matrix.GENRE_NODES[currentGenreNode]?.coords)
      ? matrix.GENRE_NODES[currentGenreNode].coords
      : seedP.coords;
    const anchorGenres = (currentGenreNode && currentGenreNode !== anchorGenre)
      ? [currentGenreNode, ...matrix.getDirectNeighbors(currentGenreNode, 3).map((n) => n.id)].slice(0, 4)
      : seedP.genres;
    const winCoords = averageCoords(recentWindowPassports.slice(-3).map((p) => p.coords));
    const cursorCoords = blendCoords(anchorCoords, prevPassport.coords, winCoords, wSeed, wPrev, wWin);
    const cursorGenres = matrix.pickTransitionGenrePool(prevPassport.genres, anchorGenres, wSeed);
    return { cursorCoords, cursorGenres };
  };

  const eurovisionCandidateCount = candidatePool.filter((c) => c.passport?.contextEcosystem === 'eurovision' || c.ctx?.eurovision).length;
  const allowEurovisionRelax = seedIsEurovision && eurovisionCandidateCount < Math.max(1, Math.ceil(count * EUROVISION_LOCK_MIN));
  const anchorScene = anchorP?.scene || seedP.scene;
  const sceneMatchedCount = candidatePool.filter((c) => (c.passport?.scene || 'global') === anchorScene).length;
  const allowSceneRelax = Boolean(sceneLock && sceneLock.min < 1 && sceneMatchedCount < Math.max(1, Math.ceil(count * sceneLock.min)));

  const scoreCandidatesForSlot = (currentSlot, minPeerDelta, qualityFloor = minNasScore, targetPoolOverride = null, targetNodeGenres = null) => {
    const effectiveFloor = Number.isFinite(Number(qualityFloor)) ? Number(qualityFloor) : minNasScore;
    const { cursorCoords, cursorGenres } = getCursorForSlot(currentSlot);
    const activeGenres = Array.isArray(targetNodeGenres) && targetNodeGenres.length > 0 ? targetNodeGenres : cursorGenres;
    const activeCoords = (Array.isArray(targetNodeGenres) && targetNodeGenres.length > 0 && matrix.GENRE_NODES[targetNodeGenres[0]]?.coords)
      ? matrix.GENRE_NODES[targetNodeGenres[0]].coords
      : cursorCoords;
    // Fast cursor match: identical math to matrix.computeFourGenreMatch, with the
    // seed-side genre list resolved once per slot (hot loop optimization).
    const FAST_W = matrix.SLOT_WEIGHTS || [0.55, 0.20, 0.15, 0.10];
    const sListFast = [];
    if (Array.isArray(activeGenres)) {
      for (const g of activeGenres) {
        if (matrix.GENRE_NODES[g]) {
          sListFast.push(g);
          if (sListFast.length >= 4) break;
        }
      }
    }
    const sG1MacroFast = sListFast[0] ? matrix.getGenreMacro(sListFast[0]) : null;
    const genreTupleCache = new Map();
    const fastCursorMatch = (candGenres, candCoords) => {
      const cList = [];
      if (Array.isArray(candGenres)) {
        for (const g of candGenres) {
          if (matrix.GENRE_NODES[g]) {
            cList.push(g);
            if (cList.length >= 4) break;
          }
        }
      }
      if (sListFast.length === 0 || cList.length === 0) {
        return matrix.computeFourGenreMatch(activeGenres, candGenres, activeCoords, candCoords);
      }
      // Cache graph-only part per candidate genre tuple (many tracks share the same 4 genres).
      const tupleKey = cList.join('|');
      let base = genreTupleCache.get(tupleKey);
      if (base === undefined) {
        let fwdSum = 0;
        let fwdW = 0;
        for (let i = 0; i < sListFast.length; i++) {
          const sg = sListFast[i];
          let bestP = 0;
          for (let j = 0; j < cList.length; j++) {
            const p = matrix.getGenreProximity(sg, cList[j]);
            const slotFactor = (i === 0 && j === 0) ? 1.0 : (j <= 1 ? 0.97 : 0.92);
            const pv = p * slotFactor;
            if (pv > bestP) bestP = pv;
          }
          const w = FAST_W[i] || 0.10;
          fwdSum += bestP * w;
          fwdW += w;
        }
        let bwdSum = 0;
        let bwdW = 0;
        for (let j = 0; j < cList.length; j++) {
          const cg = cList[j];
          let bestP = 0;
          for (let i = 0; i < sListFast.length; i++) {
            const p = matrix.getGenreProximity(cg, sListFast[i]);
            if (p > bestP) bestP = p;
          }
          const w = FAST_W[j] || 0.10;
          bwdSum += bestP * w;
          bwdW += w;
        }
        const graphSim = 0.62 * (fwdSum / Math.max(fwdW, 1e-6)) + 0.38 * (bwdSum / Math.max(bwdW, 1e-6));
        const g1MacroCompat = sG1MacroFast && cList[0]
          ? matrix.getMacroCompatibility(sG1MacroFast, matrix.getGenreMacro(cList[0]))
          : 1.0;
        base = { graphSim, g1MacroCompat };
        genreTupleCache.set(tupleKey, base);
      }
      const coordSim = (activeCoords && candCoords) ? matrix.compute3DCoordSimilarity(activeCoords, candCoords) : base.graphSim;
      let score = Math.min(1.0, base.graphSim * 0.76 + coordSim * 0.24);
      if (base.g1MacroCompat <= matrix.MACRO_VETO_THRESHOLD) score = Math.min(score, base.g1MacroCompat);
      return { score, coordSim };
    };
    const seedPlaysSoFar = artistUsage.get(seedArtKey) || 0;
    const viable = [];

    let poolToScore = targetPoolOverride;
    if (!poolToScore) {
      if (currentGenreNode && currentGenreNode !== anchorGenre) {
        const area = countFreshInCloseArea(currentGenreNode);
        const merged = [...candidatePool];
        for (const it of area.items) {
          if (!candidatePoolById.has(String(it.song.id))) merged.push(it);
        }
        poolToScore = merged;
      } else {
        poolToScore = candidatePool;
      }
    }

    // Slot-level invariants (hoisted out of the candidate loop)
    const prevVec = prevPassport.audioVector || {
      energy: typeof prevPassport.energy === 'number' ? prevPassport.energy : 0.5,
      valence: typeof prevPassport.valence === 'number' ? prevPassport.valence : 0.5,
      danceability: typeof prevPassport.danceability === 'number' ? prevPassport.danceability : 0.5,
      acousticness: typeof prevPassport.acousticness === 'number' ? prevPassport.acousticness : 0.5,
      electronicity: typeof prevPassport.electronicity === 'number' ? prevPassport.electronicity : 0.5,
      bpm: prevPassport.bpm || 110,
    };
    const prevEnergyEff = prevVec.energy;
    const prevValenceEff = Number.isFinite(prevVec.valence) ? prevVec.valence : (prevPassport.valence ?? 0.5);
    const prevDanceEff = Number.isFinite(prevVec.danceability) ? prevVec.danceability : (prevPassport.danceability ?? (1 - (prevVec.electronicity ?? 0.5)));
    const prevAcousticEff = Number.isFinite(prevVec.acousticness) ? prevVec.acousticness : (prevPassport.acousticness ?? (1 - (prevVec.electronicity ?? 0.5)));
    const prevEmbedding2d = prevPassport.embedding2d;
    const isDriftedOrBridge = Boolean(targetNodeGenres) || (currentGenreNode && currentGenreNode !== anchorGenre);
    const cursorWeight = isDriftedOrBridge ? 0.72 : isExplorer ? 0.70 : (currentSlot <= 3 ? 0.45 : 0.58);
    const seedWeight = 1 - cursorWeight;
    const seedEnergy = typeof seedP.energy === 'number' ? seedP.energy : (Array.isArray(seedP.coords) ? seedP.coords[1] : 0.5);
    const seedIsUptempo =
      (typeof seedP.energy === 'number' && seedP.energy >= 0.72) ||
      (typeof seedP.bpm === 'number' && seedP.bpm >= 115) ||
      (seedP.genres || []).slice(0, 2).some((g) => ['hyperpop', 'electroclash', 'club-pop', 'uk-garage', 'pc-music', 'glitch-pop', 'industrial-pop', 'synth-punk'].includes(g));
    const seedAllowsSoftTitle = /\b(stripped|acoustic|unplugged|ballad|piano)\b/i.test(seedSong.title || '');
    const seedTitleText = `${seedSong.title || ''} ${seedSong.album || ''}`;
    const coverOstRe = /(\(\s*cover\s*\)|\[\s*cover\s*\]|\bfrom\s+the\s+(?:netflix|amazon|hbo|disney|tv|original)\s+(?:series|film|movie)\b)/i;

    for (const item of poolToScore) {
      if (usedIds.has(item.song.id)) continue;
      if (usedSigs.has(item.sig)) continue;
      if (item.dedupSig && usedSigs.has(item.dedupSig)) continue;
      if (item.canonicalKey && usedCanonicalKeys.has(item.canonicalKey)) continue;
      if (item.canonicalTitleKey) {
        const lastTitleSlot = usedCanonicalTitleSlots.get(item.canonicalTitleKey);
        if (lastTitleSlot !== undefined && (currentSlot - lastTitleSlot) < 12) continue;
      }
      if (item.dedupTitleKey && item.dedupTitleKey !== item.canonicalTitleKey) {
        const lastDedupSlot = usedCanonicalTitleSlots.get(item.dedupTitleKey);
        if (lastDedupSlot !== undefined && (currentSlot - lastDedupSlot) < 12) continue;
      }
      if ((item.artKey === seedArtKey || item.isSameArtist) && !isSeedCadenceSlotAt(currentSlot)) continue;
      if ((artistUsage.get(item.artKey) || 0) >= maxPerArtist(item, currentSlot)) continue;

      const lastSlot = lastPlayedAtSlot.get(item.artKey);
      const artistGap = lastSlot !== undefined ? (currentSlot - lastSlot) : 999;
      const effectiveMinGap = Math.max(minPeerDelta, currentSlot <= 15 ? MIN_ARTIST_COOLDOWN_SLOTS : 3);
      if (lastSlot !== undefined && artistGap < effectiveMinGap) continue;

      const candP = item.passport;
      if (queueMode === 'pure' && item.sceneMismatch) {
        const pureBridgeGenre = candP.genres?.[0] || '';
        const pureBridgeOkay = (seedIsLatinBridge || isLatinEnglishBridgeSeed(seedP) || isLatinEnglishBridgeSeed(anchorP))
          && ['dance-pop', 'mainstream-pop', 'electropop', 'synth-pop', 'disco-pop', 'pop-rock', 'club-pop'].includes(pureBridgeGenre);
        if (!pureBridgeOkay) continue;
      }

      // Contextual locks: eurovision ecosystem + seasonalLock never violated; scene locks use calibrated floors.
      if (seedIsEurovision && item.isOutsideEurovision && !allowEurovisionRelax) continue;
      if (sceneLock && item.sceneMismatch && !allowSceneRelax) continue;
      const candIsChristmasScore = candP.seasonalLock === 'christmas' || item.ctx?.christmas || item.ctx?.holiday;
      if (seedIsChristmas !== candIsChristmasScore) continue;

      // Macro-family and language-scene checks were already enforced fail-closed when building the candidate/recycle pools.

      // 1. 3D Matrix 4-Genre Similarity (Track N smooth vs Track N-1, anchored <= 2 hops to original seed)
      const cursorMatch = fastCursorMatch(candP.genres, candP.coords);
      const matrixScore = cursorWeight * cursorMatch.score + seedWeight * item.seedMatch.score;

      // 2. Continuous Audio/Mood Sonic Vector (Energy + Valence + Electronicity + BPM, never null)
      const candVec = candP.audioVector || {
        energy: typeof candP.energy === 'number' ? candP.energy : 0.5,
        valence: typeof candP.valence === 'number' ? candP.valence : 0.5,
        danceability: typeof candP.danceability === 'number' ? candP.danceability : 0.5,
        acousticness: typeof candP.acousticness === 'number' ? candP.acousticness : 0.5,
        electronicity: typeof candP.electronicity === 'number' ? candP.electronicity : 0.5,
        bpm: candP.bpm || 110,
      };
      const candEnergyEff = candVec.energy;
      const candValenceEff = Number.isFinite(candVec.valence) ? candVec.valence : (candP.valence ?? 0.5);
      const candDanceEff = Number.isFinite(candVec.danceability) ? candVec.danceability : (candP.danceability ?? (1 - (candVec.electronicity ?? 0.5)));
      const candAcousticEff = Number.isFinite(candVec.acousticness) ? candVec.acousticness : (candP.acousticness ?? (1 - (candVec.electronicity ?? 0.5)));
      const eSmooth = Math.max(0.05, 1.0 - Math.abs(prevVec.energy - candVec.energy) * 1.35);
      const vSmooth = Math.max(0.10, 1.0 - Math.abs(prevVec.valence - candVec.valence) * 1.15);
      const xSmooth = Math.max(0.05, 1.0 - Math.abs(prevVec.electronicity - candVec.electronicity) * 1.25);
      const bpmDiff = octaveBpmDiff(prevVec.bpm, candVec.bpm, prevPassport, candP);
      const bpmSmooth = bpmDiff !== null ? Math.max(0.10, Math.exp(-bpmDiff / 22)) : 0.78;
      const dSmooth = Math.max(0.08, 1.0 - Math.abs(prevDanceEff - candDanceEff) * 1.25);
      const aSmooth = Math.max(0.08, 1.0 - Math.abs(prevAcousticEff - candAcousticEff) * 1.10);
      const transitionSmooth = eSmooth * 0.24 + vSmooth * 0.14 + xSmooth * 0.18 + bpmSmooth * 0.18 + dSmooth * 0.14 + aSmooth * 0.12;

      const step2dSim = compute2DMapSim(prevEmbedding2d, candP.embedding2d);
      const effectiveAcousticSeed = isDriftedOrBridge
        ? Math.max(item.realAcousticSeed, cursorMatch.coordSim * 0.85)
        : item.realAcousticSeed;
      const transitionW = queueMode === 'affinity' ? 0.55 : 0.50;
      const seedAnchorW = 1 - transitionW - 0.15;
      let acousticScore = Math.min(
        1.0,
        (effectiveAcousticSeed * seedAnchorW) +
        (transitionSmooth * transitionW) +
        ((step2dSim !== null ? step2dSim : cursorMatch.coordSim) * 0.15)
      );

      // Optional 100% opt-in AudioMuse-AI hook: directly boosts AudioSonic when configured (zero overhead when off)
      if (audioMuseSimMap && audioMuseSimMap.size > 0) {
        const amKey = normalizeAudioMuseKey(item.song.artist, item.song.title);
        const amSim = amKey ? (audioMuseSimMap.get(amKey) || 0) : 0;
        if (amSim > 0) {
          const amBlend = Math.max(0.15, Math.min(0.45, Number(audioMuseWeight) || 0.25));
          acousticScore = Math.min(1.0, acousticScore * (1 - amBlend) + amSim * amBlend);
        }
      }

      // 3. Collaborative Filtering & Direct Track Graph (NO direct-feat bypass)
      let graphScore = 0;
      if (item.hasExactTrack) {
        const hop = item.exactTrackMeta?.hop || 1;
        const m = item.exactTrackMeta?.match || 0.6;
        graphScore = hop === 1 ? (0.78 + m * 0.22) : (0.55 + m * 0.25);
      } else if (item.coocWeight > 0 || item.affMatch > 0) {
        graphScore = Math.min(1.0, Math.max(item.coocWeight, 0.45 + item.affMatch * 0.45));
      } else if (item.seedMatch.relation === 'core') {
        graphScore = 0.42;
      } else if (item.seedMatch.relation === 'parent_bridge') {
        graphScore = 0.32;
      }

      // 4. Scene & Era Continuity (20% exponent in universal formula)
      let sceneFactor = 0.85;
      if (seedP.scene === 'italian') {
        if (candP.scene === 'italian') sceneFactor = 1.0;
        else if (item.hasExactTrack || item.coocWeight >= 0.35) sceneFactor = 0.72;
        else sceneFactor = 0.18;
      } else if (seedP.scene === 'latin' || anchorScene === 'latin') {
        if (candP.scene === 'latin') sceneFactor = 1.0;
        else if (seedIsLatinBridge && candP.scene === 'global') sceneFactor = 0.94;
        else sceneFactor = sceneLock?.floor || 0.74;
      } else if (seedP.scene === 'global') {
        if (candP.scene === 'global') sceneFactor = 1.0;
        else if (item.hasExactTrack || item.coocWeight >= 0.35 || (matrixScore >= 0.72 && acousticScore >= 0.72)) sceneFactor = 0.70;
        else sceneFactor = 0.28;
      } else {
        sceneFactor = candP.scene === seedP.scene ? 1.0 : (matrixScore >= 0.65 ? 0.65 : 0.30);
      }

      let eraFactor = 0.78;
      if (effectiveSeedYear > 1950 && item.year > 1950) {
        eraFactor = Math.exp(-Math.abs(effectiveSeedYear - item.year) / Math.max(12, eraWindowYears));
      }
      const sceneEraScore = isClassicPre2000Seed
        ? sceneFactor * CLASSIC_ERA_SCENE_WEIGHT + eraFactor * CLASSIC_ERA_WEIGHT
        : sceneFactor * 0.55 + eraFactor * 0.45;

      // Weighted multiplicative blend driven by queueMode weights (wMatrix/wAcoustic/wGraph/wSceneEra/wPersonal).
      const audioDimension = Math.max(0.001, Math.min(1.0, acousticScore));
      const graphBoost = item.hasExactTrack
        ? Math.min(0.12, graphScore * 0.12)
        : (item.coocWeight > 0 || item.affMatch > 0 ? Math.min(0.08, graphScore * 0.08) : 0);
      const genreDimension = Math.max(0.001, Math.min(1.0, matrixScore + graphBoost));
      const eraLangDimension = Math.max(0.001, Math.min(1.0, sceneEraScore));
      let transitionPersonal = 0;
      if (typeof transitionScorer === 'function') {
        try {
          const tsRaw = transitionScorer(seedSong, item.song, candP, { queueMode, prevPassport, seedPassport: seedP });
          if (tsRaw !== null && tsRaw !== undefined && Number.isFinite(Number(tsRaw))) {
            transitionPersonal = Math.max(-1, Math.min(1, (Number(tsRaw) - 0.5) * 2));
          }
        } catch {}
      }
      const personalNorm = Math.max(-1, Math.min(1, (item.dossierSignal || 0) + transitionPersonal));
      const personalDimension = Math.max(0.05, Math.min(1.0, 0.85 + 0.15 * personalNorm));
      const graphDimension = Math.max(0.001, Math.min(1.0, graphScore > 0 ? (0.45 + 0.55 * graphScore) : 0.45));
      const wTotal = Math.max(1e-6, wMatrix + wAcoustic + wGraph + wSceneEra + wPersonal);
      const baseScore = Math.max(0.0005, Math.min(1.0,
        Math.pow(genreDimension, wMatrix / wTotal)
        * Math.pow(audioDimension, wAcoustic / wTotal)
        * Math.pow(graphDimension, wGraph / wTotal)
        * Math.pow(eraLangDimension, wSceneEra / wTotal)
        * Math.pow(personalDimension, wPersonal / wTotal)
      ));
      let score = baseScore;
      if (baseScore >= DEFAULT_TIER_B_FLOOR && item.hasExactTrack) {
        score = Math.min(1.0, score + Math.min(0.12, graphScore * 0.12));
      }

      // Per-song energy & rhythm continuity (applied equally to ALL tracks — NO same-artist free pass!)
      const energyGap = Math.abs(seedEnergy - candEnergyEff);
      // Stricter Hop=2 AudioSonic brake for heavy/rock edges entering chill/psychedelic/acoustic seeds
      if (item.hopFromAnchor >= 2) {
        const isRockHeavyEdge = /^(alt-rock|indie-rock|hard-rock|pop-rock|post-punk-revival|punk-rock|nu-metal|heavy-metal|stoner-rock)$/.test(candP.genres?.[0] || '');
        if (isRockHeavyEdge && (energyGap > 0.22 || acousticScore < 0.66)) {
          continue;
        }
      }
      if (
        seedEnergy <= 0.48 &&
        candEnergyEff >= 0.72 &&
        energyGap >= 0.30 &&
        !item.hasExactTrack &&
        !(seedIsHoliday || seedIsChildren || seedHasComedy)
      ) {
        continue;
      }
      if (energyGap > 0.36 && !item.hasExactTrack) {
        score -= 0.26;
      }
      if (
        !seedAllowsSoftTitle &&
        seedEnergy >= 0.72 &&
        /\b(stripped|acoustic|unplugged|piano\s+version|ballad)\b/i.test(item.song.title || '')
      ) {
        continue;
      }

      // Penalize unsolicited (Cover) / OST tracks when seed is a normal studio track
      const candTitleText = `${item.song.title || ''} ${item.song.album || ''}`;
      if (!coverOstRe.test(seedTitleText) && coverOstRe.test(candTitleText)) {
        score -= 0.28;
      }

      // Era gap penalty (applied symmetrically to all tracks, NO same-artist free pass)
      const candIsRemastered = REMASTER_RE.test(`${item.song.title || ''} ${item.song.album || ''}`);
      if (!item.isDirectFeat && !item.hasExactTrack) {
        if (seedIsRemasteredClassic && item.year >= 2012 && !candIsRemastered && item.affMatch < 0.35) {
          score -= 0.45;
        } else if (effectiveSeedYear > 1950 && item.year > 1950 && !(seedIsRemasteredClassic && candIsRemastered)) {
          const yearGap = Math.abs(effectiveSeedYear - item.year);
          if (yearGap > eraWindowYears && item.affMatch < 0.35) {
            score -= Math.min(0.38, 0.12 + (yearGap - eraWindowYears) * 0.014);
          }
        }
      }

      // High-Priority Contextual Theme Layer (Holiday -> Comedy -> Children -> Soundtrack)
      if (seedIsHoliday) {
        score += item.ctx?.holiday ? 0.55 : -0.45;
      }
      if (seedHasComedy) {
        score += item.ctx?.comedy ? 0.35 : -0.15;
      }
      if (seedIsChildren) {
        score += item.ctx?.children ? 0.45 : -0.35;
      }
      if (seedCtx.soundtrack && item.ctx?.soundtrack) {
        score += 0.16;
      }
      if (seedIsEurovision && !item.isOutsideEurovision) {
        score += 0.20;
      }

      if (isDeepVault && (item.song.playCount || 0) < 2 && item.seedMatch.score >= 0.62) {
        score += 0.14;
      }
      if (queueMode === 'balanced' && (item.song.playCount || 0) < 2 && item.seedMatch.score >= 0.62) {
        score += 0.03;
      }

      // Universal step-by-step acoustic continuity (Spotify-calibrated soft/hard deltas)
      if (prevEnergyEff !== null && candEnergyEff !== null) {
        const eJump = Math.abs(prevEnergyEff - candEnergyEff);
        if (eJump > ACOUSTIC_DELTAS.energySoft) {
          score -= ACOUSTIC_DELTAS.softPenalty * (eJump - ACOUSTIC_DELTAS.energySoft);
        }
        if (eJump > ACOUSTIC_DELTAS.energyHard) {
          score -= (eJump - ACOUSTIC_DELTAS.energyHard) * ACOUSTIC_DELTAS.energyHardSlope;
        }
        const vJump = Math.abs(prevValenceEff - candValenceEff);
        if (vJump > ACOUSTIC_DELTAS.valenceSoft) {
          score -= ACOUSTIC_DELTAS.softPenalty * (vJump - ACOUSTIC_DELTAS.valenceSoft);
        }
        const dJump = Math.abs(prevDanceEff - candDanceEff);
        if (dJump > ACOUSTIC_DELTAS.danceabilitySoft) {
          score -= ACOUSTIC_DELTAS.softPenalty * (dJump - ACOUSTIC_DELTAS.danceabilitySoft);
        }
        const aJump = Math.abs(prevAcousticEff - candAcousticEff);
        if (aJump > ACOUSTIC_DELTAS.acousticnessSoft) {
          score -= ACOUSTIC_DELTAS.softPenalty * (aJump - ACOUSTIC_DELTAS.acousticnessSoft);
        }
      }

      const pairPen = getNegativePenalty(`${seedPrimary}:${item.artist}`, clientUser);
      if (pairPen > 0) score -= Math.min(0.45, pairPen * 0.20);

      // Gentle confidence damping so unparsed/missing-genre files never outrank well-tagged tracks
      if (candP.confidence === 'low' || (Array.isArray(candP.metadataWarnings) && (candP.metadataWarnings.includes('unparsed_title') || candP.metadataWarnings.includes('missing_genre')))) {
        score *= 0.78;
      }

      // Isolated Per-User Dossier Adaptive Tie-Breaker:
      // 0% at cold-start -> scales smoothly up to +/-18% when mature, NEVER violating macro-family veto!
      if (maturity > 0 && item.dossierSignal !== 0 && score >= DEFAULT_TIER_B_FLOOR * 0.85) {
        const dossierFactor = 1.0 + item.dossierSignal * 0.18 * maturity;
        score = Math.max(0.01, Math.min(1.0, score * dossierFactor));
      }

      const tier = score >= minNasScore ? 'A' : (score >= DEFAULT_TIER_B_FLOOR ? 'B' : 'below');
      if (score >= effectiveFloor) {
        viable.push({ ...item, score, artistGap, tier });
      }
    }

    return viable;
  };

  const CACHE_COVER_OST_RE = /(\(\s*cover\s*\)|\[\s*cover\s*\]|\bcover\s+version\b|\bfrom\s+the\s+(?:netflix|amazon|hbo|disney|apple\s*tv|tv|original)\s+(?:series|film|movie)\b|\boriginal\s+(?:motion\s+picture\s+)?soundtrack\b)/i;
  const seedAllowsCoverOrOst = CACHE_COVER_OST_RE.test(`${seedSong.title || ''} ${seedSong.album || ''}`);

  const pickCachedDiscovery = (targetGenres, minDelta, currentSlot, minCacheScore = 0.72, hasFreshExternalPool = false) => {
    if (!discoveryCache || !effectiveEnableDiscovery) return null;
    const excludeSet = new Set([...usedIds, ...usedCanonicalKeys]);
    const seedG1Family = String(matrix.GENRE_NODES?.[seedP.genres?.[0]]?.family || '').toLowerCase();
    const seedEnergyVal = typeof seedP.energy === 'number'
      ? seedP.energy
      : (Array.isArray(seedP.coords) ? seedP.coords[1] : null);
    const hits = discoveryCache.findByGenres(targetGenres, excludeSet, 8, {
      scene: seedP.scene || 'global',
      minScore: minCacheScore,
      seedFamily: seedG1Family,
      seedEnergy: seedEnergyVal,
      seedYear,
    });
    const HARD_ROCK_METAL_SET = new Set(['metal', 'punk']);
    const POP_SOFT_SET = new Set(['pop', 'electronic', 'hiphop', 'rnb', 'latin', 'jazz', 'classical']);
    for (const h of hits) {
      if (normalizer.isWorkoutCompilationTrack(h.artist || '', h.title || '', h.album || '')) continue;
      if (!normalizer.seedTitleIsRemix(seedSong.title || '') && normalizer.hasClubRemixMarker(h.title || '')) continue;
      if (!seedAllowsCoverOrOst && (CACHE_COVER_OST_RE.test(`${h.title || ''} ${h.album || ''}`) || COVER_BAND_ARTIST_RE.test(h.artist || ''))) continue;
      if (isSeasonalOrJunkTrack(h, { ...seedFlags, allowHoliday: seedIsHoliday })) continue;
      if (seedP.genres[0] === 'cantautorato' || (seedP.genres[0] === 'singer-songwriter' && effectiveSeedYear <= 1995)) {
        const hG = Array.isArray(h.genres) ? h.genres : [];
        if (
          /^(hip-hop|rap|trap|alt-rock|indie-rock|post-punk-revival|electropop|synth-pop|italo-disco|metal|punk|hard-rock|nu-metal)/.test(String(hG[0] || '')) ||
          hG.slice(0, 2).some((g) => /hip-hop|rap|trap|nu-metal|hardcore|metal/.test(g))
        ) {
          continue;
        }
      }
      const canonical = normalizer.buildCanonicalTrackKey(h.artist || '', h.title || '');
      const hArt = canonical.primaryArtistNormalized || getPrimaryArtist(h.artist || '');
      const hArtKey = normalizeArtistKey(canonical.primaryArtist || h.artist || hArt);
      const hTit = canonical.canonicalTitleKey || normalizeTitleSig(h.title || '', h.artist || '', getPrimaryArtist, normalizeText);
      const hSig = `${hArt}:${hTit}`;
      if (usedSigs.has(hSig) || nasSigSet.has(hSig)) continue;
      if (canonical.canonicalKey && (usedCanonicalKeys.has(canonical.canonicalKey) || nasSigSet.has(canonical.canonicalKey))) continue;
      const hDedupTit = normalizeDedupTitle(h.title || '', h.artist || '');
      const hDedupSig = hDedupTit ? `${hArtKey}:${hDedupTit}` : '';
      if (hDedupSig && (usedSigs.has(hDedupSig) || nasSigSet.has(hDedupSig))) continue;
      if (hDedupTit) {
        const lastTitleSlot = usedCanonicalTitleSlots.get(hDedupTit);
        if (lastTitleSlot !== undefined && (currentSlot - lastTitleSlot) < 12) continue;
      }
      // Cover-band auto-dedup: reject covers of songs already owned on NAS by another artist (e.g. Walk Off the Earth - Hey Ya! when OutKast - Hey Ya! is on NAS)
      if (!seedAllowsCoverOrOst && hTit && hTit.length >= 4 && nasTitleArtists.has(hTit) && !nasTitleArtists.get(hTit).has(hArt)) continue;
      if (!seedAllowsCoverOrOst && hDedupTit && hDedupTit.length >= 4 && nasTitleArtists.has(hDedupTit) && !nasTitleArtists.get(hDedupTit).has(hArtKey)) continue;
      if ((discoveryArtistUsage.get(hArtKey) || 0) >= maxDiscPerArtist) continue;
      if (hArtKey !== seedArtKey && (artistUsage.get(hArtKey) || 0) >= 1) continue;
      if ((artistUsage.get(hArtKey) || 0) >= getDiscoveryArtistLimit(hArtKey, currentSlot)) continue;
      const lastSlot = lastPlayedAtSlot.get(hArtKey);
      if (lastSlot !== undefined && (currentSlot - lastSlot) < minDelta) continue;
      const hp = cataloger.getPassport(h);
      if (isClubHouseBlockedForSeed(seedP, hp || h)) continue;
      if (isHyperpopClubBlockedHipHop(seedIsHyperpopClub, hp || h, h)) continue;
      const hCtx = detectContextTags(h, hp);
      // Bidirectional thematic isolation in DiscoveryCache (Holiday, Children, Comedy, Halloween, Classical/OST)
      if (seedIsHoliday !== hCtx.holiday) continue;
      if (seedIsChildren !== hCtx.children) continue;
      if (seedHasComedy !== hCtx.comedy) continue;
      if (seedCtx.halloween !== hCtx.halloween) continue;
      if (seedCtx.soundtrack && !hCtx.soundtrack) continue;
      const hScene = String(h.scene || hp?.scene || 'global').toLowerCase();
      const hSceneObj = { scene: hScene, vocalLanguage: hp?.vocalLanguage || h.vocalLanguage || '' };
      if (isSceneOrLanguageVetoStrict(seedP, anchorP, hSceneObj, h)) continue;
      if (seedP.scene === 'italian' && hScene !== 'italian') continue;
      if (seedP.scene === 'latin' && hScene !== 'latin') {
        if (!((isLatinEnglishBridgeSeed(seedP) || isLatinEnglishBridgeSeed(anchorP)) && hScene === 'global')) continue;
      }
      if (seedP.scene === 'french' && hScene !== 'french') continue;
      if (seedP.scene === 'global') {
        if (['italian', 'kpop', 'jpop', 'french', 'nordic', 'german', 'slavic', 'turkish'].includes(hScene)) continue;
        const seedWantsLatin = seedP.genres.some((g) => /^(latin-|reggaeton|salsa|bachata|samba|bossa)/.test(g));
        if (hScene === 'latin' && !seedWantsLatin) continue;
      }
      const hGenres = Array.isArray(h.genres) && h.genres.length > 0 ? h.genres : (hp?.genres || []);
      const hArtGenres = hp?.genres || [];
      const hEffectiveGenres = hArtGenres.length > 0 ? hArtGenres : hGenres;
      if (isMacroVetoedStrict(seedP, anchorP, hp || h, h)) continue;
      // Energy & Era check in cache (with stricter Hop=2 AudioSonic brake)
      const hEnergy = Array.isArray(h.coords) && typeof h.coords[1] === 'number' ? h.coords[1] : (hp?.energy ?? null);
      const hHop = seedP.genres[0] && hEffectiveGenres[0] ? matrix.getGenreHopDistance(seedP.genres[0], hEffectiveGenres[0]) : 99;
      if (hHop > 2) continue;
      const maxCacheEnergyGap = hHop >= 2 ? 0.22 : 0.34;
      if (seedEnergyVal !== null && hEnergy !== null && Math.abs(seedEnergyVal - hEnergy) > maxCacheEnergyGap) continue;
      const hYear = Number(h.year || hp?.year || 0);
      const maxCacheYearGap = Math.min(26, eraWindowYears + 8);
      if (effectiveSeedYear > 1950 && hYear > 1950 && Math.abs(effectiveSeedYear - hYear) > maxCacheYearGap) continue;
      if (seedIsRemasteredClassic && hYear >= 2015) continue;
      if (hasFreshExternalPool && !hYear && effectiveSeedYear > 1950) continue;
      const seedAlign = matrix.computeFourGenreMatch(seedP.genres, hGenres, seedP.coords, h.coords || hp?.coords);
      if (hasFreshExternalPool && hGenres[0] && seedP.genres[0] && hGenres[0] !== seedP.genres[0] && seedAlign.score < 0.88) continue;
      if (seedAlign.score < Math.max(minNasScore, hasFreshExternalPool ? 0.84 : 0.60)) continue;
      if (h.canonicalKey && typeof discoveryCache.touch === 'function') discoveryCache.touch(h.canonicalKey);
      return {
        track: { ...h, isDiscovery: true, fromDiscoveryCache: true },
        passport: hp,
        fromCache: true,
        score: Math.round(seedAlign.score * 1000) / 1000,
      };
    }
    return null;
  };

  const tryPickDiscovery = async (currentSlot, minDelta, targetGenresOverride = null, allowOverflow = false) => {
    if (!allowOverflow && discoverySlotsPicked >= maxDiscoverySlots) return null;
    const { cursorCoords, cursorGenres } = getCursorForSlot(currentSlot);
    const activeGenres = Array.isArray(targetGenresOverride) && targetGenresOverride.length > 0 ? targetGenresOverride : cursorGenres;

    // 1. Cache-First (strict match when fresh external discovery pool is available so generic pop cache never hijacks unrelated seeds)
    const hasFreshExternalPool = (externalDiscoveryAllowed || allowOverflow) && (allowOverflow || externalDiscoveriesPlanned < maxExternalCaps) && discoveryPool.length > 0;
    const cacheThreshold = allowOverflow ? 0.62 : (hasFreshExternalPool ? 0.80 : 0.66);
    const cachedHit = pickCachedDiscovery(activeGenres, minDelta, currentSlot, cacheThreshold, hasFreshExternalPool && !allowOverflow);
    if (cachedHit) {
      return cachedHit;
    }

    // 2. External Discovery (guarded by DiscoveryGuard caps/debounce/progress unless NAS exhausted in overflow mode)
    if (!allowOverflow && (!externalDiscoveryAllowed || externalDiscoveriesPlanned >= maxExternalCaps)) {
      return null;
    }
    if (!effectiveEnableDiscovery) {
      return null;
    }

    let cand = selectMatrixDiscoveryCandidateSync({
      discoveryPool,
      cursorGenres: activeGenres,
      cursorCoords,
      prevPassport,
      seedP,
      anchorP,
      seedYear,
      currentSlot,
      minPeerDelta: minDelta,
      usedSigs,
      usedCanonicalKeys,
      usedCanonicalTitleSlots,
      lastPlayedAtSlot,
      discoveryArtistUsage,
      artistUsage,
      getArtistLimit: getDiscoveryArtistLimit,
      deterministic,
      debugSeed: nextDebugSeed(),
      blockHyperpopHipHop: seedIsHyperpopClub,
      maxDiscPerArtist,
      minScore: minNasScore,
    });
    if (!cand && allowOverflow && discoveryPool.length > 0) {
      cand = selectMatrixDiscoveryCandidateSync({
        discoveryPool,
        cursorGenres: activeGenres,
        cursorCoords,
        prevPassport,
        seedP,
        anchorP,
        seedYear: effectiveSeedYear,
        currentSlot,
        minPeerDelta: Math.min(minDelta, 2),
        usedSigs,
        usedCanonicalKeys,
        usedCanonicalTitleSlots,
        lastPlayedAtSlot,
        discoveryArtistUsage,
        artistUsage,
        getArtistLimit: getDiscoveryArtistLimit,
        deterministic,
        debugSeed: nextDebugSeed(),
        blockHyperpopHipHop: seedIsHyperpopClub,
        maxDiscPerArtist: Math.max(2, maxDiscPerArtist + 1),
        minScore: minNasScore,
      });
    }
    if (cand) {
      externalDiscoveriesPlanned++;
      const discScore = typeof cand.score === 'number' ? Math.round(cand.score * 1000) / 1000 : null;
      return {
        track: {
          id: `pending-disc-${currentSlot}-${cand.sig}`,
          artist: cand.artist,
          title: cand.title,
          isDiscovery: true,
          __pendingDiscovery: true,
          __cand: allowOverflow ? { ...cand, __allowOverflow: true } : cand,
        },
        passport: cand.passport,
        score: discScore,
      };
    }
    // Safe fallback to legacy discovery only if Matrix discPool had zero candidates
    if (typeof fetchDiscoveryTrack === 'function' && discoveryHttpBudget.remaining > 0) {
      try {
        const disc = await fetchDiscoveryTrack(
          seedSong,
          lastFmData,
          deezerData,
          seedClustersLegacy,
          discoveryArtistUsage,
          seedP.scene === 'italian',
          usedIds,
          lastPlayedAtSlot,
          currentSlot,
          minDelta,
          clientUser,
          activeUserProfile,
          seedFlags,
          discoveryHttpBudget
        );
        if (disc && !usedIds.has(disc.id)
          && !normalizer.isWorkoutCompilationTrack(disc.artist || '', disc.title || '', disc.album || '')
          && (normalizer.seedTitleIsRemix(seedSong.title || '') || !normalizer.hasClubRemixMarker(disc.title || ''))) {
          const dArt = getPrimaryArtist(disc.artist || '');
          const dTit = normalizeTitleSig(disc.title || '', disc.artist || '', getPrimaryArtist, normalizeText);
          if (!usedSigs.has(`${dArt}:${dTit}`) && !nasSigSet.has(`${dArt}:${dTit}`)) {
            externalDiscoveriesPlanned++;
            return { track: disc, passport: cataloger.getPassport(disc) };
          }
        }
      } catch {}
    }
    return null;
  };

  const planBridgeIfScarce = () => {
    if (activeBridgeSteps.length > 0) return;
    if (!currentGenreNode || !matrix.GENRE_NODES[currentGenreNode]) return;
    // Never bridge out of protected thematic walls (Holiday, Children, Comedy, Classical/OST) or while fresh Discovery can serve an ultra-niche/missing genre!
    if (isProtectedTheme) return;
    const unusedDiscCount = discoveryPool.filter((d) => !usedIds.has(d.id) && !usedSigs.has(d.sig)).length;
    if (isNicheOnNas && externalDiscoveryAllowed && unusedDiscCount >= 4 && discoverySlotsPicked < maxDiscoverySlots) return;
    const freshArea = countFreshInCloseArea(currentGenreNode);
    const isScarce = freshArea.count <= BRIDGE_SCARCITY_THRESHOLD || (freshArea.count > 0 && freshArea.uniqueArtists <= 1);
    if (!isScarce) return;

    const reachable = matrix.getReachableGenreNodes(currentGenreNode, driftLimitHops);
    const collectOases = (minTracksTarget, relaxEra = false) => {
      const found = [];
      const minAlign = relaxEra ? 0.46 : 0.52;
      const minTracks = Math.max(2, minTracksTarget);
      for (const node of reachable) {
        if (visitedOases.has(node.id)) continue;
        if (matrix.GENRE_NODES[node.id]?.macro === 'specialty') continue;
        if (anchorGenre && matrix.getGenreHopDistance(anchorGenre, node.id) > driftLimitHops) continue;
        const oasisAlign = matrix.computeFourGenreMatch(seedP.genres, [node.id], seedP.coords, matrix.GENRE_NODES[node.id]?.coords);
        if (oasisAlign.score < minAlign) continue;
        // Universal Macro-Family Veto on Bridge Oases
        if (anchorGenre && matrix.isMacroVetoed(anchorGenre, node.id)) continue;

        const oasisFresh = countFreshInCloseArea(node.id, relaxEra);
        const minUnique = Math.min(2, minTracks);
        if (oasisFresh.count >= minTracks && oasisFresh.uniqueArtists >= minUnique) {
          const directCount = (nasByGenre.get(node.id) || []).filter((it) => isUnusedItem(it)).length;
          found.push({ node, oasisFresh, directCount });
        }
      }
      return found;
    };
    const thresholds = [...new Set([adaptiveOasisMinTracks, Math.min(adaptiveOasisMinTracks, 6), 3])];
    let oasisCandidates = [];
    for (const th of thresholds) {
      oasisCandidates = collectOases(th, false);
      if (oasisCandidates.length > 0) break;
    }
    if (oasisCandidates.length === 0) {
      oasisCandidates = collectOases(3, true);
    }
    oasisCandidates.sort((a, b) => {
      if (a.node.hops !== b.node.hops) return a.node.hops - b.node.hops;
      const aHasDirect = a.directCount > 0 ? 1 : 0;
      const bHasDirect = b.directCount > 0 ? 1 : 0;
      if (aHasDirect !== bHasDirect) return bHasDirect - aHasDirect;
      if (a.directCount !== b.directCount) return b.directCount - a.directCount;
      return b.node.affinity - a.node.affinity;
    });
    for (const { node, oasisFresh } of oasisCandidates) {
      const shortest = matrix.findShortestGenrePath(currentGenreNode, node.id, driftLimitHops);
      if (shortest && shortest.path.length >= 2) {
        activeBridgeSteps = shortest.path.slice(1);
        visitedOases.add(node.id);
        console.log(
          `[Bridge&Drift] Scarcity at "${currentGenreNode}" (fresh=${freshArea.count}, artists=${freshArea.uniqueArtists}) -> Oasis "${node.id}" (fresh=${oasisFresh.count}, threshold=${adaptiveOasisMinTracks}) path=[${shortest.path.join(' -> ')}] driftLimit=${driftLimitHops}`
        );
        return;
      }
    }
  };

  const tryStepBridge = async (currentSlot) => {
    while (activeBridgeSteps.length > 0) {
      const stepGenre = activeBridgeSteps[0];
      const isIntermediate = activeBridgeSteps.length > 1;
      const stepPool = nasByGenre.get(stepGenre) || [];

      if (isIntermediate) {
        // 1. Prefer intermediate local NAS track (API cost = 0)
        for (const gap of [4, 2, 1]) {
          const localBridgeViable = scoreCandidatesForSlot(currentSlot, gap, minNasScore, stepPool, [stepGenre]);
          const pickedLocal = softmaxPick(localBridgeViable, 3, 0.05, deterministic, nextDebugSeed());
          if (pickedLocal) {
            activeBridgeSteps.shift();
            currentGenreNode = stepGenre;
            bridgeLocalStepsUsed++;
            const sc = Math.round(pickedLocal.score * 1000) / 1000;
            console.log(
              `[Bridge&Drift] Local bridge step -> "${stepGenre}": "${pickedLocal.song.artist} - ${pickedLocal.song.title}" (score=${sc}, API cost=0)`
            );
            return { track: pickedLocal.song, passport: pickedLocal.passport, isDiscovery: false, score: sc };
          }
        }

        // 2. Only if no local NAS track exists for this intermediate node, insert 1-2 cushion tracks from Cache or Discovery
        if (effectiveEnableDiscovery && bridgeCushionUsed < 2) {
          const pickedCushion = await tryPickDiscovery(currentSlot, 2, [stepGenre]);
          if (pickedCushion) {
            activeBridgeSteps.shift();
            currentGenreNode = stepGenre;
            bridgeCushionUsed++;
            console.log(
              `[Bridge&Drift] Cushion bridge step -> "${stepGenre}" (${pickedCushion.fromCache ? 'DiscoveryCache' : 'Discovery'}): "${pickedCushion.track.artist} - ${pickedCushion.track.title}" (score=${pickedCushion.score ?? '-'})`
            );
            return { track: pickedCushion.track, passport: pickedCushion.passport, isDiscovery: true, score: pickedCushion.score ?? null };
          }
        }

        // Advance past empty intermediate step toward the oasis
        activeBridgeSteps.shift();
        currentGenreNode = stepGenre;
        continue;
      }

      // Final oasis landing
      activeBridgeSteps.shift();
      currentGenreNode = stepGenre;
      console.log(`[Bridge&Drift] Landed on Oasis "${currentGenreNode}" (slot=${currentSlot})`);
      const oasisArea = countFreshInCloseArea(currentGenreNode);
      for (const gap of [7, 4, 2]) {
        const viableOasis = scoreCandidatesForSlot(currentSlot, gap, minNasScore, oasisArea.items, [currentGenreNode]);
        const pickedOasis = softmaxPick(viableOasis, 5, 0.065, deterministic, nextDebugSeed());
        if (pickedOasis) {
          const sc = Math.round(pickedOasis.score * 1000) / 1000;
          return { track: pickedOasis.song, passport: pickedOasis.passport, isDiscovery: false, score: sc };
        }
      }
      return null;
    }
    return null;
  };

  const includeDiagnostics = Boolean(params.includeDiagnostics);
  const attachDiag = (trackObj, meta) => {
    if (!includeDiagnostics || !trackObj) return trackObj;
    return { ...trackObj, _diag: meta };
  };

  while (finalQueue.length < count && loopIterations < Math.max(200, count * 6)) {
    loopIterations++;
    const currentSlot = finalQueue.length + 1;

    planBridgeIfScarce();

    let chosenTrack = null;
    let chosenPassport = null;
    let chosenIsDiscovery = false;
    let chosenDiag = null;
    let allowCrossLanguageDrift = false;

    const absoluteSlot = currentSlot + rawSlotOffset;
    const seedCadenceOffsetSlot = seedIsEurovision ? SEED_CADENCE_OFFSET_EUROVISION : 1;
    const isSeedCadenceSlot = absoluteSlot >= seedCadenceOffsetSlot && ((absoluteSlot - seedCadenceOffsetSlot) % SEED_CADENCE_PERIOD === 0);
    const isArcaneCadenceSlot = seedIsArcane && ((absoluteSlot - 1) % ARCANE_CADENCE_PERIOD === 0);
    const strictNasFloor = effectiveNasFloor;
    const tierBFloor = dynamicTierBFloor;

    // 0. Seed artist cadence (~16%, every 7 slots; Offset #2 for eurovision) — never duplicates tracks.
    if (!chosenTrack && activeBridgeSteps.length === 0 && isSeedCadenceSlot) {
      const cadenceScored = scoreCandidatesForSlot(currentSlot, 1, tierBFloor);
      const cadenceViable = cadenceScored.filter((c) => c.artKey === anchorArtKey && c.score >= tierBFloor);
      let pickedSeed = softmaxPick(cadenceViable, 3, 0.05, deterministic, nextDebugSeed());
      if (!pickedSeed) {
        const fallbackSeed = seedCadencePool
          .filter((it) => isUnusedItem(it)
            && !(it.dedupSig && usedSigs.has(it.dedupSig))
            && (artistUsage.get(it.artKey) || 0) < maxPerArtist(it, currentSlot)
            && !(it.canonicalKey && usedCanonicalKeys.has(it.canonicalKey))
            && (!it.sceneMismatch || (sceneLock && !allowSceneRelax ? false : true))
            && !(seedIsEurovision && it.isOutsideEurovision && !allowEurovisionRelax)
            && (seedIsChristmas === (it.passport?.seasonalLock === 'christmas' || Boolean(it.ctx?.christmas) || Boolean(it.ctx?.holiday)))
            && !isMacroVetoedStrict(seedP, anchorP, it.passport, it.song)
            && !isSceneOrLanguageVetoStrict(seedP, anchorP, it.passport, it.song)
            && (it.hopFromAnchor ?? 0) <= driftLimitHops)
          .sort((a, b) => (b.seedMatch?.score || 0) - (a.seedMatch?.score || 0));
        if (fallbackSeed.length > 0) {
          pickedSeed = { ...fallbackSeed[0], score: fallbackSeed[0].seedMatch?.score || 0 };
        }
      }
      if (pickedSeed) {
        chosenTrack = pickedSeed.song;
        chosenPassport = pickedSeed.passport;
        chosenDiag = {
          source: 'NAS',
          score: Math.round((pickedSeed.score || 0) * 1000) / 1000,
          tier: 'SeedCadence',
          hop: pickedSeed.hopFromAnchor,
          g1: pickedSeed.passport?.genres?.[0] || '',
          year: pickedSeed.year || null,
        };
      }
    }

    // 0b. Arcane franchise periodic cadence (#1, #12, #23, #34, #45; target 0.10, max 0.16)
    if (!chosenTrack && activeBridgeSteps.length === 0 && isArcaneCadenceSlot && arcanePicked < maxArcanePicks) {
      const arcaneScored = scoreCandidatesForSlot(currentSlot, 1, tierBFloor)
        .filter((c) => (c.passport?.contextFranchise === 'arcane' || c.ctx?.arcane) && !usedIds.has(c.song.id));
      let pickedArcane = softmaxPick(arcaneScored, 3, 0.05, deterministic, nextDebugSeed());
      if (!pickedArcane) {
        const fallbackArcane = candidatePool
          .filter((it) => (it.passport?.contextFranchise === 'arcane' || it.ctx?.arcane) && isUnusedItem(it) && !it.sceneMismatch && (it.hopFromAnchor ?? 0) <= driftLimitHops)
          .sort((a, b) => (b.seedMatch?.score || 0) - (a.seedMatch?.score || 0));
        if (fallbackArcane.length > 0) pickedArcane = { ...fallbackArcane[0], score: fallbackArcane[0].seedMatch?.score || 0 };
      }
      if (pickedArcane) {
        chosenTrack = pickedArcane.song;
        chosenPassport = pickedArcane.passport;
        arcanePicked++;
        chosenDiag = {
          source: 'NAS',
          score: Math.round((pickedArcane.score || 0) * 1000) / 1000,
          tier: 'ArcaneFranchise',
          hop: pickedArcane.hopFromAnchor,
          g1: pickedArcane.passport?.genres?.[0] || '',
          year: pickedArcane.year || null,
        };
      }
    }

    // Tier A (strictNasFloor) and Tier B (DEFAULT_TIER_B_FLOOR) — strictly respecting macro-family veto & <=2-hop anchor
    const slotScored = scoreCandidatesForSlot(currentSlot, 1, tierBFloor);
    const wallThreshold = isSmallAffineNasPool ? strictNasFloor : tierBFloor;
    const hasViableNasForWall = slotScored.some((c) => c.artistGap >= 1 && c.score >= wallThreshold);
    const maxConsecutiveDiscoveryWall = cadenceMaxConsecutive <= 1 ? 1 : 2;
    // Anti-wall is relaxed only when no NAS candidate above the quality floor remains.
    const discoveryWallBlocked = hasViableNasForWall && consecutiveDiscoveryCounter >= maxConsecutiveDiscoveryWall;
    const canUseCacheForDiscovery = Boolean(discoveryCache) && effectiveEnableDiscovery;
    const canUseExternalDiscovery = externalDiscoveryAllowed && externalDiscoveriesPlanned < maxExternalCaps && (discoveryPool.length > 0 || discoveryHttpBudget.remaining > 0);
    const hasDiscoveryAvailable = effectiveEnableDiscovery && discoverySlotsPicked < maxDiscoverySlots && (canUseExternalDiscovery || canUseCacheForDiscovery);
    const cyclePos = cadenceCycleLen > 0 ? ((absoluteSlot - 1) % cadenceCycleLen) : 0;
    const isScheduledDiscoverySlot = discoveryOnly || (cadenceMaxConsecutive > 0 && cyclePos >= cadenceNasPerDisc);
    // Each scheduled slot creates one Discovery obligation. Seed/Arcane cadence may
    // take the slot, but the obligation rolls to the next slot (and cascades if needed).
    if (isScheduledDiscoverySlot) deferredDiscoverySlots++;
    const isRatioDiscoverySlot =
      !chosenTrack &&
      activeBridgeSteps.length === 0 &&
      hasDiscoveryAvailable &&
      deferredDiscoverySlots > 0 &&
      !discoveryWallBlocked;
    if (!isRatioDiscoverySlot && isScheduledDiscoverySlot && discoveryWallBlocked && deferredDiscoverySlots > 0) {
      deferredDiscoverySlots--;
    }

    if (isRatioDiscoverySlot) {
      const pickedDisc = await tryPickDiscovery(currentSlot, 7);
      if (pickedDisc) {
        chosenTrack = pickedDisc.track;
        chosenPassport = pickedDisc.passport;
        chosenIsDiscovery = true;
        chosenDiag = {
          source: pickedDisc.fromCache ? 'DiscoveryCache' : 'Discovery',
          score: pickedDisc.score ?? null,
          tier: 'Discovery',
          hop: anchorGenre && pickedDisc.passport?.genres?.[0] ? matrix.getGenreHopDistance(anchorGenre, pickedDisc.passport.genres[0]) : 1,
          g1: pickedDisc.passport?.genres?.[0] || '',
          year: pickedDisc.passport?.year || pickedDisc.track?.year || null,
        };
      }
    }
    const filterSlot = (minDelta, floor) =>
      slotScored.filter((c) => c.score >= floor && c.artistGap >= minDelta);

    // Tier A (gap >= 7): Strong coherent NAS candidates
    if (!chosenTrack) {
      const viable7 = filterSlot(7, strictNasFloor);
      const picked = softmaxPick(viable7, 5, 0.065, deterministic, nextDebugSeed());
      if (picked) {
        chosenTrack = picked.song;
        chosenPassport = picked.passport;
        chosenDiag = { source: 'NAS', score: Math.round(picked.score * 1000) / 1000, tier: 'A', hop: picked.hopFromAnchor, g1: picked.passport?.genres?.[0] || '', year: picked.year || null };
      }
    }

    // Priority 1b: Bridge & Drift step when current node is scarce and an oasis path (<= 2 hops) is active
    if (!chosenTrack && activeBridgeSteps.length > 0) {
      const bridged = await tryStepBridge(currentSlot);
      if (bridged) {
        chosenTrack = bridged.track;
        chosenPassport = bridged.passport;
        chosenIsDiscovery = bridged.isDiscovery;
        chosenDiag = {
          source: bridged.isDiscovery ? 'Discovery' : 'NAS',
          score: bridged.score ?? null,
          tier: 'Bridge',
          hop: anchorGenre && bridged.passport?.genres?.[0] ? matrix.getGenreHopDistance(anchorGenre, bridged.passport.genres[0]) : 1,
          g1: bridged.passport?.genres?.[0] || '',
          year: bridged.passport?.year || bridged.track?.year || null,
        };
      }
    }

    // Tier A relaxed spacing (gap >= 4, >= 2, >= 1) while preserving strictNasFloor
    if (!chosenTrack) {
      for (const relaxedGap of [4, 2, 1]) {
        const viableRelaxed = filterSlot(relaxedGap, strictNasFloor);
        const picked = softmaxPick(viableRelaxed, 5, 0.065, deterministic, nextDebugSeed());
        if (picked) {
          chosenTrack = picked.song;
          chosenPassport = picked.passport;
          chosenDiag = { source: 'NAS', score: Math.round(picked.score * 1000) / 1000, tier: 'A', hop: picked.hopFromAnchor, g1: picked.passport?.genres?.[0] || '', year: picked.year || null };
          break;
        }
      }
    }

    // Discovery fill when Tier A NAS is exhausted (respects cadence consecutive budget + anti-wall while NAS valid)
    if (
      !chosenTrack &&
      hasDiscoveryAvailable &&
      !discoveryWallBlocked &&
      (cadenceMaxConsecutive > 1 || consecutiveDiscoveryCounter === 0 || !hasViableNasForWall)
    ) {
      const pickedDisc = await tryPickDiscovery(currentSlot, 5);
      if (pickedDisc) {
        chosenTrack = pickedDisc.track;
        chosenPassport = pickedDisc.passport;
        chosenIsDiscovery = true;
        chosenDiag = {
          source: pickedDisc.fromCache ? 'DiscoveryCache' : 'Discovery',
          score: pickedDisc.score ?? null,
          tier: 'Discovery',
          hop: anchorGenre && pickedDisc.passport?.genres?.[0] ? matrix.getGenreHopDistance(anchorGenre, pickedDisc.passport.genres[0]) : 1,
          g1: pickedDisc.passport?.genres?.[0] || '',
          year: pickedDisc.passport?.year || pickedDisc.track?.year || null,
        };
      }
    }

    // Tier B (strictly gated >= DEFAULT_TIER_B_FLOOR, macro-vetoed, <= 2 hops from original seed)
    if (!chosenTrack) {
      for (const relaxedGap of [4, 2, 1]) {
        const viableTierB = filterSlot(relaxedGap, tierBFloor);
        const picked = softmaxPick(viableTierB, 5, 0.075, deterministic);
        if (picked) {
          chosenTrack = picked.song;
          chosenPassport = picked.passport;
          chosenDiag = { source: 'NAS', score: Math.round(picked.score * 1000) / 1000, tier: 'B', hop: picked.hopFromAnchor, g1: picked.passport?.genres?.[0] || '', year: picked.year || null };
          break;
        }
      }
    }

    // Guard-blocked Discovery with an empty Discovery pool: replace with affine NAS rediscovery
    // (low playCount or not heard for >60 days) instead of leaving a hole or macro-generic filler.
    if (!chosenTrack && guardVerdict && !guardVerdict.allowed && discoveryPool.length === 0) {
      const rd = pickNasRediscovery(currentSlot, Math.max(0.42, tierBFloor * 0.82));
      if (rd) {
        chosenTrack = rd.song;
        chosenPassport = rd.passport;
        chosenDiag = {
          source: 'NAS(Rediscovery)',
          score: Math.round((rd.score || 0) * 1000) / 1000,
          tier: 'Rediscovery',
          hop: rd.hops,
          g1: rd.passport?.genres?.[0] || '',
          year: rd.passport?.year || rd.song?.year || null,
          guardReason: guardVerdict.reason || null,
        };
      }
    }

    // Affinity mode anti-bubble quota: fixed ~12% of slots from Discovery or NAS rediscovery.
    if (!chosenTrack && queueMode === 'affinity' && ((absoluteSlot % Math.max(2, Math.round(1 / 0.12))) === 0)) {
      let pickedBubble = null;
      if (hasDiscoveryAvailable && !discoveryWallBlocked) {
        const disc = await tryPickDiscovery(currentSlot, 5);
        if (disc) pickedBubble = { track: disc.track, passport: disc.passport, isDiscovery: true, source: disc.fromCache ? 'DiscoveryCache' : 'Discovery', score: disc.score ?? null };
      }
      if (!pickedBubble) {
        const rd = pickNasRediscovery(currentSlot, Math.max(0.40, tierBFloor * 0.80));
        if (rd) pickedBubble = { track: rd.song, passport: rd.passport, isDiscovery: false, source: 'NAS(Rediscovery)', score: rd.score, hops: rd.hops };
      }
      if (pickedBubble) {
        chosenTrack = pickedBubble.track;
        chosenPassport = pickedBubble.passport;
        chosenIsDiscovery = Boolean(pickedBubble.isDiscovery);
        chosenDiag = {
          source: pickedBubble.source,
          score: pickedBubble.score ?? null,
          tier: 'AffinityAntiBubble',
          hop: pickedBubble.hops ?? 1,
          g1: pickedBubble.passport?.genres?.[0] || '',
          year: pickedBubble.passport?.year || pickedBubble.track?.year || null,
        };
      }
    }

    // allowInfiniteDrift: progressive 4-step widening with a moving anchor on the last ~5 tracks.
    if (!chosenTrack && infiniteDriftEnabled) {
      for (let step = 1; step <= 4 && !chosenTrack; step++) {
        const drift = pickInfiniteDriftCandidate(step, currentSlot);
        if (!drift) continue;
        chosenTrack = drift.song;
        chosenPassport = drift.passport;
        allowCrossLanguageDrift = step === 3;
        chosenDiag = {
          source: 'NAS(InfiniteDrift)',
          score: Math.round((drift.score || 0) * 1000) / 1000,
          tier: `Drift${step}`,
          hop: drift.genreSim,
          g1: drift.passport?.genres?.[0] || '',
          year: drift.passport?.year || drift.song?.year || null,
        };
      }
    }

    // NOTE: Priority 3d ("salad fallback") is permanently abolished.
    // If Tier A + Tier B + Discovery are exhausted, only recycle already-verified in-area NAS tracks (<=2 hops) or return a shorter, clean queue!
    if (!chosenTrack && recyclableNasAreaPool.length > 0) {
      const alreadyQueuedIds = new Set(finalQueue.map((t) => String(t.id)));
      const recycleCapOk = (item) => (artistUsage.get(item.artKey) || 0) < maxPerArtist(item, currentSlot);
      const recycleCandidate =
        recyclableNasAreaPool.find((item) => {
          if (alreadyQueuedIds.has(String(item.song.id)) || usedSigs.has(item.sig)) return false;
          if (!recycleCapOk(item)) return false;
          const lastSlot = lastPlayedAtSlot.get(item.artKey);
          return lastSlot === undefined || (currentSlot - lastSlot) >= 2;
        }) ||
        recyclableNasAreaPool.find((item) => !alreadyQueuedIds.has(String(item.song.id)) && !usedSigs.has(item.sig) && recycleCapOk(item));

      if (recycleCandidate) {
        chosenTrack = recycleCandidate.song;
        chosenPassport = recycleCandidate.passport;
        chosenDiag = { source: 'NAS(Recycle)', score: Math.round((recycleCandidate.seedMatch?.score || 0) * 1000) / 1000, tier: 'B-Recycle', hop: recycleCandidate.hopFromAnchor, g1: recycleCandidate.passport?.genres?.[0] || '', year: recycleCandidate.year || null };
        console.log(
          `[Bridge&Drift] Drift limit (${driftLimitHops} hops from "${anchorGenre}") reached — recycling least-recently-played in-area track: "${chosenTrack.artist} - ${chosenTrack.title}"`
        );
      }
    }

    if (!chosenTrack) break;

    // Final fail-closed invariant: no candidate can bypass macro-family or language-scene locks.
    // Shared Christmas/holiday context can cross scene locks (seasonalLock remains strictly isolated by title).
    const chosenIsChristmas = chosenPassport?.seasonalLock === 'christmas'
      || (Array.isArray(chosenPassport?.genres) && chosenPassport.genres.includes('holiday'));
    const sameSeasonalTheme = Boolean(seedIsChristmas && chosenIsChristmas);
    if (isMacroVetoedStrict(seedP, anchorP, chosenPassport, chosenTrack)
      || (!sameSeasonalTheme && !allowCrossLanguageDrift && isSceneOrLanguageVetoStrict(seedP, anchorP, chosenPassport, chosenTrack))) {
      chosenTrack = null;
      chosenPassport = null;
      chosenIsDiscovery = false;
      chosenDiag = null;
      continue;
    }

    finalQueue.push(chosenDiag ? attachDiag(chosenTrack, chosenDiag) : chosenTrack);
    usedIds.add(chosenTrack.id);
    const chosenCanonical = normalizer.buildCanonicalTrackKey(chosenTrack.artist || '', chosenTrack.title || '');
    const chosenArt = chosenCanonical.primaryArtistNormalized || getPrimaryArtist(chosenTrack.artist || '');
    const chosenTit = chosenCanonical.canonicalTitleKey || normalizeTitleSig(chosenTrack.title || '', chosenTrack.artist || '', getPrimaryArtist, normalizeText);
    const chosenArtKey = normalizeArtistKey(chosenCanonical.primaryArtist || chosenTrack.artist || chosenArt);
    usedSigs.add(`${chosenArt}:${chosenTit}`);
    const chosenDedupTit = normalizeDedupTitle(chosenTrack.title || '', chosenTrack.artist || '');
    if (chosenArtKey && chosenTit) usedSigs.add(`${chosenArtKey}:${chosenTit}`);
    if (chosenArtKey && chosenDedupTit) usedSigs.add(`${chosenArtKey}:${chosenDedupTit}`);
    if (chosenCanonical.canonicalKey) usedCanonicalKeys.add(chosenCanonical.canonicalKey);
    if (chosenTit) usedCanonicalTitleSlots.set(chosenTit, finalQueue.length);
    if (chosenDedupTit) usedCanonicalTitleSlots.set(chosenDedupTit, finalQueue.length);
    artistUsage.set(chosenArtKey, (artistUsage.get(chosenArtKey) || 0) + 1);
    lastPlayedAtSlot.set(chosenArtKey, finalQueue.length);

    if (chosenIsDiscovery) {
      if (deferredDiscoverySlots > 0) deferredDiscoverySlots--;
      discoveryArtistUsage.set(chosenArtKey, (discoveryArtistUsage.get(chosenArtKey) || 0) + 1);
      discoverySlotsPicked++;
      nasTrackCounter = 0;
      consecutiveDiscoveryCounter++;
    } else {
      nasTrackCounter++;
      consecutiveDiscoveryCounter = 0;
    }

    if (chosenPassport) {
      prevPassport = chosenPassport;
      recentWindowPassports.push(chosenPassport);
      if (recentWindowPassports.length > 5) recentWindowPassports.shift();
    }
  }

  // Resolve ALL pending Discovery tracks IN PARALLEL (~1s total instead of 15s sequentially!)
  const pendingIndices = [];
  for (let i = 0; i < finalQueue.length; i++) {
    if (finalQueue[i]?.__pendingDiscovery) pendingIndices.push(i);
  }
  if (pendingIndices.length > 0) {
    const resolvedResults = await Promise.all(
      pendingIndices.map(async (idx) => {
        const item = finalQueue[idx];
        const cand = item.__cand;
        try {
          if (discoveryCache) {
            const cached = discoveryCache.get(cand.artist, cand.title);
            if (cached && !usedIds.has(cached.id)) {
              usedIds.add(cached.id);
              return { idx, track: { ...cached, isDiscovery: true, fromDiscoveryCache: true } };
            }
          }
          if (typeof resolveDeezerDiscoveryTrack === 'function' && (externalDiscoveryAllowed || cand.__allowOverflow)) {
            // Zero seed genre or fake seed year inheritance!
            const resolved = await Promise.race([
              resolveDeezerDiscoveryTrack(cand.artist, cand.title, {
                clientUser,
                discoveryContext,
                allowOverflow: Boolean(cand.__allowOverflow),
                genres: cand.hasOwnGenres ? cand.passport?.genres : undefined,
                scene: cand.passport?.scene || undefined,
                bpm: cand.bpm || undefined,
                year: cand.year || undefined,
                source: cand.source || 'deezer',
              }),
              new Promise((resolve) => setTimeout(() => resolve(null), 2200)),
            ]);
            if (resolved && !usedIds.has(resolved.id)) {
              usedIds.add(resolved.id);
              return {
                idx,
                track: attachDiag({ ...resolved, isDiscovery: true }, item._diag || {
                  source: 'Discovery',
                  score: cand.score ?? null,
                  tier: 'Discovery',
                  hop: anchorGenre && cand.passport?.genres?.[0] ? matrix.getGenreHopDistance(anchorGenre, cand.passport.genres[0]) : 1,
                  g1: cand.passport?.genres?.[0] || '',
                  year: resolved.year || cand.year || null,
                }),
              };
            }
          }
        } catch {}
        return { idx, track: null };
      })
    );
    const dropIndices = new Set();
    for (const r of resolvedResults) {
      if (r.track) finalQueue[r.idx] = r.track;
      else dropIndices.add(r.idx);
    }
    if (dropIndices.size > 0) {
      const kept = finalQueue.filter((_, i) => !dropIndices.has(i));
      finalQueue.length = 0;
      finalQueue.push(...kept);
    }
  }

  // Clean top-up ONLY with strictly verified Discovery (respecting DiscoveryGuard) or in-area recyclable NAS — NEVER salad fallback!
  if (finalQueue.length < count && effectiveEnableDiscovery && externalDiscoveryAllowed && typeof resolveDeezerDiscoveryTrack === 'function' && discoveryPool.length > 0) {
    const missingCount = count - finalQueue.length;
    const reserveBudget = Math.max(0, Math.min(missingCount, maxExternalCaps - externalDiscoveriesPlanned));
    const reserveCands = [];
    for (let k = 0; k < Math.min(6, reserveBudget); k++) {
      const rc = selectMatrixDiscoveryCandidateSync({
        discoveryPool,
        cursorGenres: seedP.genres,
        cursorCoords: seedP.coords,
        prevPassport,
        seedP,
        anchorP,
        seedYear: effectiveSeedYear,
        currentSlot: finalQueue.length + reserveCands.length + 1,
        minPeerDelta: 1,
        usedSigs,
        usedCanonicalKeys,
        usedCanonicalTitleSlots,
        lastPlayedAtSlot,
        discoveryArtistUsage,
        artistUsage,
        getArtistLimit: getDiscoveryArtistLimit,
        deterministic,
        minScore: minNasScore,
      });
      if (!rc) break;
      reserveCands.push(rc);
      usedSigs.add(rc.sig);
      if (rc.canonicalKey) usedCanonicalKeys.add(rc.canonicalKey);
      discoveryArtistUsage.set(rc.artKey, (discoveryArtistUsage.get(rc.artKey) || 0) + 1);
    }
    if (reserveCands.length > 0) {
      const reserveResolved = await Promise.all(
        reserveCands.map(async (cand) => {
          try {
            const resolved = await Promise.race([
              resolveDeezerDiscoveryTrack(cand.artist, cand.title, {
                clientUser,
                discoveryContext,
                genres: cand.hasOwnGenres ? cand.passport?.genres : undefined,
                scene: cand.passport?.scene || undefined,
                bpm: cand.bpm || undefined,
                year: cand.year || undefined,
                source: cand.source || 'deezer',
              }),
              new Promise((resolve) => setTimeout(() => resolve(null), 1600)),
            ]);
            if (resolved && !usedIds.has(resolved.id)) {
              return attachDiag({ ...resolved, isDiscovery: true }, {
                source: 'Discovery',
                score: cand.score ?? null,
                tier: 'Discovery',
                hop: anchorGenre && cand.passport?.genres?.[0] ? matrix.getGenreHopDistance(anchorGenre, cand.passport.genres[0]) : 1,
                g1: cand.passport?.genres?.[0] || '',
                year: resolved.year || cand.year || null,
              });
            }
          } catch {}
          return null;
        })
      );
      for (const rt of reserveResolved) {
        if (finalQueue.length >= count) break;
        if (!rt || usedIds.has(rt.id)) continue;
        finalQueue.push(rt);
        usedIds.add(rt.id);
      }
    }
  }

  // Clean NAS refill if pending Discovery drops shortened the queue below target count (strictly macro/scene/floor gated).
  if (finalQueue.length < count) {
    let refillGuard = 0;
    while (finalQueue.length < count && refillGuard < count) {
      refillGuard++;
      const slotNum = finalQueue.length + 1;
      const scoredRefill = scoreCandidatesForSlot(slotNum, 1, dynamicTierBFloor);
      let pickedRefill = null;
      for (const gap of [4, 2, 1]) {
        const tierA = scoredRefill.filter((c) => c.score >= effectiveNasFloor && c.artistGap >= gap);
        pickedRefill = softmaxPick(tierA, 5, 0.065, deterministic, nextDebugSeed());
        if (pickedRefill) break;
      }
      if (!pickedRefill) {
        for (const gap of [4, 2, 1]) {
          const tierB = scoredRefill.filter((c) => c.score >= dynamicTierBFloor && c.artistGap >= gap);
          pickedRefill = softmaxPick(tierB, 5, 0.075, deterministic, nextDebugSeed());
          if (pickedRefill) break;
        }
      }
      if (!pickedRefill) break;
      const rt = pickedRefill.song;
      const rp = pickedRefill.passport;
      if (isMacroVetoedStrict(seedP, anchorP, rp, rt) || isSceneOrLanguageVetoStrict(seedP, anchorP, rp, rt)) {
        usedIds.add(rt.id);
        continue;
      }
      finalQueue.push(attachDiag(rt, {
        source: 'NAS(Refill)',
        score: Math.round((pickedRefill.score || 0) * 1000) / 1000,
        tier: pickedRefill.score >= effectiveNasFloor ? 'A' : 'B',
        hop: pickedRefill.hopFromAnchor,
        g1: rp?.genres?.[0] || '',
        year: pickedRefill.year || null,
      }));
      usedIds.add(rt.id);
      usedSigs.add(pickedRefill.sig);
      if (pickedRefill.dedupSig) usedSigs.add(pickedRefill.dedupSig);
      if (pickedRefill.canonicalKey) usedCanonicalKeys.add(pickedRefill.canonicalKey);
      if (pickedRefill.canonicalTitleKey) usedCanonicalTitleSlots.set(pickedRefill.canonicalTitleKey, finalQueue.length);
      if (pickedRefill.dedupTitleKey) usedCanonicalTitleSlots.set(pickedRefill.dedupTitleKey, finalQueue.length);
      artistUsage.set(pickedRefill.artKey, (artistUsage.get(pickedRefill.artKey) || 0) + 1);
      lastPlayedAtSlot.set(pickedRefill.artKey, finalQueue.length);
      if (rp) {
        prevPassport = rp;
        recentWindowPassports.push(rp);
        if (recentWindowPassports.length > 5) recentWindowPassports.shift();
      }
    }
  }

  return finalQueue.slice(0, count);
}

/**
 * 3D Transition Mix (Track A -> Track B):
 * Builds a smooth N-step playlist bridging two tracks across the 175-micro-genre 3D Atlas.
 */
function generateTransitionQueue({
  seedA,
  seedB,
  count = 12,
  excludeIds = new Set(),
  nasTracks = [],
  cataloger,
  normalizeText,
  getPrimaryArtist,
}) {
  if (!seedA || !seedB || !Array.isArray(nasTracks) || nasTracks.length === 0 || !cataloger) {
    return { ok: false, path: [], tracks: [] };
  }

  const targetCount = Math.max(3, Math.min(25, Number(count) || 12));
  const pA = cataloger.getPassport(seedA);
  const pB = cataloger.getPassport(seedB);
  const coordsA = Array.isArray(pA?.coords) ? pA.coords : [0.5, 0.5, 0.5];
  const coordsB = Array.isArray(pB?.coords) ? pB.coords : [0.5, 0.5, 0.5];
  const gA = pA?.genres?.[0] || 'indie-pop';
  const gB = pB?.genres?.[0] || 'indie-pop';

  const bridgePath = matrix.findBridgePath ? matrix.findBridgePath(gA, gB, 5) : [gA, gB];
  const path = Array.isArray(bridgePath) && bridgePath.length > 0 ? bridgePath : [gA, gB];

  const yearA = parseInt(seedA.year, 10) || 0;
  const yearB = parseInt(seedB.year, 10) || 0;

  const usedIds = new Set([...(excludeIds || []), seedA.id, seedB.id]);
  const usedKeys = new Set();
  for (const s of [seedA, seedB]) {
    const k = normalizeAudioMuseKey(s.artist, s.title);
    if (k) usedKeys.add(k);
  }
  const artistLastSlot = new Map();
  const result = [];
  let prevCoords = coordsA;

  for (let slot = 1; slot <= targetCount; slot++) {
    const t = slot / (targetCount + 1);
    const targetCoords = [
      coordsA[0] + (coordsB[0] - coordsA[0]) * t,
      coordsA[1] + (coordsB[1] - coordsA[1]) * t,
      coordsA[2] + (coordsB[2] - coordsA[2]) * t,
    ];
    const pathIdx = Math.min(path.length - 1, Math.floor(t * path.length));
    const targetGenre = path[pathIdx] || gA;
    const targetYear = yearA > 1950 && yearB > 1950 ? Math.round(yearA + (yearB - yearA) * t) : 0;

    let bestItem = null;
    let bestScore = -Infinity;

    for (let i = 0; i < nasTracks.length; i++) {
      const song = nasTracks[i];
      if (!song || !song.id || usedIds.has(song.id)) continue;
      const key = normalizeAudioMuseKey(song.artist, song.title);
      if (key && usedKeys.has(key)) continue;

      const artist = getPrimaryArtist ? getPrimaryArtist(song.artist || '') : String(song.artist || '').toLowerCase();
      const lastSlot = artistLastSlot.get(artist);
      if (lastSlot !== undefined && slot - lastSlot < 3) continue;

      const candP = cataloger.getPassport(song);
      if (!candP) continue;
      const cCoords = Array.isArray(candP.coords) ? candP.coords : [0.5, 0.5, 0.5];

      const distTarget = Math.hypot(
        cCoords[0] - targetCoords[0],
        cCoords[1] - targetCoords[1],
        cCoords[2] - targetCoords[2]
      );
      const distPrev = Math.hypot(
        cCoords[0] - prevCoords[0],
        cCoords[1] - prevCoords[1],
        cCoords[2] - prevCoords[2]
      );

      const coordScore = Math.max(0, 1 - distTarget / 1.732);
      const smoothScore = Math.max(0, 1 - distPrev / 1.732);
      const candGenres = Array.isArray(candP.genres) ? candP.genres : [];
      const genreSim = matrix.computeFourGenreMatch([targetGenre], candGenres.slice(0, 3)).score || 0;

      let eraScore = 0.75;
      const candYear = parseInt(song.year, 10) || 0;
      if (targetYear > 1950 && candYear > 1950) {
        const yGap = Math.abs(targetYear - candYear);
        eraScore = Math.max(0.2, 1 - yGap / 45);
      }

      const total = coordScore * 0.35 + genreSim * 0.40 + smoothScore * 0.15 + eraScore * 0.10;
      if (total > bestScore) {
        bestScore = total;
        bestItem = { song, coords: cCoords, artist };
      }
    }

    if (!bestItem) break;
    usedIds.add(bestItem.song.id);
    const key = normalizeAudioMuseKey(bestItem.song.artist, bestItem.song.title);
    if (key) usedKeys.add(key);
    if (bestItem.artist) artistLastSlot.set(bestItem.artist, slot);
    prevCoords = bestItem.coords;

    result.push({
      ...bestItem.song,
      transitionStep: slot,
      transitionProgress: Number(t.toFixed(2)),
    });
  }

  return {
    ok: true,
    path,
    seedA: { id: seedA.id, artist: seedA.artist, title: seedA.title, genre: gA },
    seedB: { id: seedB.id, artist: seedB.artist, title: seedB.title, genre: gB },
    tracks: result,
  };
}

/**
 * Time Capsule ("Rediscover Forgotten Favorites"):
 * Finds tracks with high historical playCount that haven't been played recently.
 */
function buildTimeCapsule({
  nasTracks = [],
  minPlays = 5,
  minDays = 90,
  count = 25,
  excludeIds = new Set(),
  getPrimaryArtist,
}) {
  const nowMs = Date.now();
  const safeMinPlays = Math.max(1, Number(minPlays) || 5);
  const safeMinDays = Math.max(7, Number(minDays) || 90);
  const targetCount = Math.max(5, Math.min(60, Number(count) || 25));

  const candidates = [];
  for (let i = 0; i < nasTracks.length; i++) {
    const t = nasTracks[i];
    if (!t || !t.id || excludeIds.has(t.id)) continue;
    const plays = Number(t.playCount || 0);
    if (plays < safeMinPlays) continue;
    if (!t.played) continue;

    const playedMs = Date.parse(t.played);
    if (!Number.isFinite(playedMs)) continue;
    const daysSince = (nowMs - playedMs) / 86400000;
    if (daysSince < safeMinDays) continue;

    const nostalgiaScore = Math.log2(plays + 1) * (Math.min(365, daysSince) / 30);
    candidates.push({
      track: t,
      daysSince: Math.floor(daysSince),
      nostalgiaScore,
    });
  }

  candidates.sort((a, b) => b.nostalgiaScore - a.nostalgiaScore);

  const artistCounts = new Map();
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= targetCount) break;
    const artist = getPrimaryArtist
      ? getPrimaryArtist(c.track.artist || '')
      : String(c.track.artist || '').toLowerCase();
    const used = artistCounts.get(artist) || 0;
    if (artist && used >= 2) continue;
    if (artist) artistCounts.set(artist, used + 1);
    picked.push({
      ...c.track,
      daysSincePlayed: c.daysSince,
    });
  }

  return {
    ok: true,
    minPlays: safeMinPlays,
    minDays: safeMinDays,
    totalEligible: candidates.length,
    tracks: picked,
  };
}

module.exports = {
  generateMatrixQueue,
  generateTransitionQueue,
  buildTimeCapsule,
  buildDiscoveryCandidatePool,
  octaveBpmDiff,
  isClubHouseBlockedForSeed,
  computeProfileMaturity,
  computeDossierTieBreaker,
  computeMultiplicativeScore,
  SEED_CADENCE_PERIOD,
  SEED_CADENCE_OFFSET_EUROVISION,
  ARCANE_CADENCE_PERIOD,
  ARCANE_TARGET_RATIO,
  ARCANE_MAX_RATIO,
  SCENE_LOCKS,
  ACOUSTIC_DELTAS,
  DEFAULT_MIN_NAS_SCORE,
  BRIDGE_CLOSE_AFFINITY,
  BRIDGE_SCARCITY_THRESHOLD,
  DEFAULT_DRIFT_LIMIT_HOPS,
  isInterludeTrack,
  computeCandidateAcousticSimilarity,
  normalizeArtistKey,
  normalizeDedupTitle,
};
