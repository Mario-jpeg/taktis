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

const DEFAULT_MIN_NAS_SCORE = 0.56;
const BRIDGE_CLOSE_AFFINITY = 0.85;
const BRIDGE_SCARCITY_THRESHOLD = 2;
const DEFAULT_DRIFT_LIMIT_HOPS = 3;

/**
 * Multiplicative Veto Scoring Formula:
 *   Score = (Audio ^ 0.45) * (Genre ^ 0.45) * (EraLang ^ 0.10)
 * Any near-zero dimension (e.g. off-genre = 0.15) collapses the total score even if Audio = 0.95.
 */
function computeMultiplicativeScore(audioScore, genreScore, eraLangScore) {
  const a = Math.max(0.001, Math.min(1.0, Number.isFinite(audioScore) ? audioScore : 0.5));
  const g = Math.max(0.001, Math.min(1.0, Number.isFinite(genreScore) ? genreScore : 0.5));
  const e = Math.max(0.001, Math.min(1.0, Number.isFinite(eraLangScore) ? eraLangScore : 0.7));
  return Math.pow(a, 0.45) * Math.pow(g, 0.45) * Math.pow(e, 0.10);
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
  return { holiday, comedy, children, halloween, soundtrack };
}

function octaveBpmDiff(bpmA, bpmB) {
  if (!bpmA || !bpmB || bpmA < 40 || bpmB < 40) return null;
  const fA = bpmA < 82 ? bpmA * 2 : bpmA > 165 ? bpmA / 2 : bpmA;
  const fB = bpmB < 82 ? bpmB * 2 : bpmB > 165 ? bpmB / 2 : bpmB;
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

function softmaxPick(scoredCandidates, topK = 5, temperature = 0.065, deterministic = false) {
  if (!scoredCandidates || scoredCandidates.length === 0) return null;
  scoredCandidates.sort((a, b) => b.score - a.score);
  if (deterministic || scoredCandidates.length === 1 || temperature <= 0) {
    return scoredCandidates[0];
  }
  const slice = scoredCandidates.slice(0, Math.min(topK, scoredCandidates.length));
  const maxS = slice[0].score;
  const weights = slice.map((c) => Math.exp((c.score - maxS) / temperature));
  const total = weights.reduce((acc, w) => acc + w, 0) || 1;
  let r = Math.random() * total;
  for (let i = 0; i < slice.length; i++) {
    r -= weights[i];
    if (r <= 0) return slice[i];
  }
  return slice[0];
}

function normalizeTitleSig(titleStr, artistStr, getPrimaryArtist, normalizeText) {
  const { primaryArtist } = normalizer.parseArtistCredits(artistStr || '', titleStr || '');
  const pArt = primaryArtist || getPrimaryArtist(artistStr || '');
  const stripped = normalizer.stripTitleVariantSuffixes(titleStr || '', pArt);
  return normalizeText(stripped);
}

/**
 * Compute user's taste profile maturity in [0.0 .. 1.0]:
 *   - 0 listens (brand-new user) -> 0.00 (100% universal objective weights!)
 *   - ~30 listens                -> 0.50
 *   - 1000+ listens              -> 1.00 (full 15% personalization)
 */
function computeProfileMaturity(activeUserProfile) {
  if (!activeUserProfile || typeof activeUserProfile !== 'object') return 0;
  const scrobbles = Number(activeUserProfile.totalScrobbles) || 0;
  const artCount = Object.keys(activeUserProfile.artistAffinities || {}).length;
  const trkCount = Object.keys(activeUserProfile.trackAffinities || {}).length;
  const effectiveListens = Math.max(scrobbles, artCount * 4 + trkCount * 2);
  if (effectiveListens <= 0) return 0;
  return Math.min(1.0, Math.log10(1 + effectiveListens) / 3.0);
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
  seedPrimary,
  seedTitNorm,
  seedIsInstrumental,
  seedHasComedy,
  seedIsChildren,
  seedIsHoliday,
  seedFlags,
  clientUser,
  cataloger,
  getNegativePenalty,
  isSeasonalOrJunkTrack,
  getPrimaryArtist,
  normalizeArtistKey,
  normalizeText,
}) {
  const VARIANT_JUNK_REGEX = /\b(instrumental|acappella|acapella|karaoke|rehearsal|demo version|commentary|sped up|slowed|8d audio)\b/i;
  const COVER_OR_OST_REGEX = /(\(\s*cover\s*\)|\[\s*cover\s*\]|\bcover\s+version\b|\bfrom\s+the\s+(?:netflix|amazon|hbo|disney|apple\s*tv|tv|original)\s+(?:series|film|movie)\b|\boriginal\s+(?:motion\s+picture\s+)?soundtrack\b)/i;
  const seedIsCoverOrOst = COVER_OR_OST_REGEX.test(`${seedP?.title || seedTitNorm || ''}`);
  const seenSigs = new Set();
  const pool = [];

  const pushRawCandidate = (artist, title, meta = {}) => {
    if (!artist || !title) return;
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

    const canonical = normalizer.buildCanonicalTrackKey(artist, title);
    const cArt = canonical.primaryArtistNormalized || getPrimaryArtist(artist);
    const cArtKey = normalizeArtistKey(canonical.primaryArtist || artist || cArt);
    const cTit = canonical.canonicalTitleKey || normalizeTitleSig(title, artist, getPrimaryArtist, normalizeText);
    const sig = `${cArt}:${cTit}`;
    const canonicalKey = canonical.canonicalKey || `${cArt}::${cTit}`;
    if (!cArt || !cTit) return;
    if (cArt === seedPrimary && cTit === seedTitNorm) return;
    if (nasSigSet.has(sig) || nasSigSet.has(canonicalKey) || seenSigs.has(sig) || seenSigs.has(canonicalKey)) return;
    if (getNegativePenalty(sig, clientUser) > 0 || (cArt !== seedPrimary && getNegativePenalty(cArt, clientUser) > 0)) return;
    seenSigs.add(sig);
    seenSigs.add(canonicalKey);

    const candP = cataloger.synthesizePassport(pseudoSong, {
      deezerBpm: meta.bpm || null,
      deezerYear: meta.year || null,
      deezerGenres: Array.isArray(meta.genres) ? meta.genres : [],
      fallbackGenres: Array.isArray(seedP?.genres) ? seedP.genres : [],
      fallbackScene: seedP?.scene || 'global',
      deepEnriched: false,
    });
    if (!candP) return;
    const candCtx = detectContextTags(pseudoSong, candP);
    if (!seedIsChildren && candCtx.children) return;
    if (!seedIsHoliday && candCtx.holiday) return;
    if (!seedHasComedy && candCtx.comedy) return;
    if (candCtx.halloween && !HALLOWEEN_CONTEXT_RE.test(`${seedP?.artist || ''} ${seedP?.title || ''}`)) return;
    // Enforce scene continuity in discovery pool so non-matching languages don't pollute regional or global seeds
    if (seedP?.scene === 'italian' && candP.scene !== 'italian') return;
    if (seedP?.scene === 'latin' && candP.scene !== 'latin') return;
    if (seedP?.scene === 'french' && candP.scene !== 'french') return;
    if (seedP?.scene === 'global' && ['nordic', 'german', 'slavic', 'turkish'].includes(candP.scene)) return;

    const seedMatch = matrix.computeFourGenreMatch(seedP.genres, candP.genres, seedP.coords, candP.coords);
    // Reject obvious genre/scene intruders before they can ever reach a discovery slot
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
      passport: candP,
      hasOwnGenres: Array.isArray(candP.sources) && candP.sources.length > 0,
      seedMatch,
      graphMatch: Math.min(1.0, meta.match || 0.55),
      hop: meta.hop || 1,
      rank: meta.rank || 0,
      source: meta.source || 'deezer',
    });
  };

  // 1. Deezer radio & related-artist discoveryCandidates (already fetched in parallel, with real BPM & rank!)
  if (Array.isArray(deezerData?.discoveryCandidates)) {
    for (const info of deezerData.discoveryCandidates) {
      if (!info || !info.artist || !info.title) continue;
      pushRawCandidate(info.artist, info.title, {
        album: info.album,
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

  // 2. Last.fm track-level similar discoveryCandidates (if available)
  if (Array.isArray(lastFmData?.discoveryCandidates)) {
    for (const lt of lastFmData.discoveryCandidates) {
      if (!lt?.artist || !lt?.title) continue;
      pushRawCandidate(lt.artist, lt.title, {
        match: lt.match || 0.72,
        hop: lt.hop || 1,
        source: 'lastfm',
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
  seedYear,
  currentSlot,
  minPeerDelta,
  usedSigs,
  usedCanonicalKeys,
  usedCanonicalTitleSlots,
  lastPlayedAtSlot,
  discoveryArtistUsage,
  deterministic,
  maxDiscPerArtist = 1,
}) {
  if (!Array.isArray(discoveryPool) || discoveryPool.length === 0) return null;

  const scored = [];
  for (const cand of discoveryPool) {
    if (usedSigs.has(cand.sig)) continue;
    if (usedCanonicalKeys && cand.canonicalKey && usedCanonicalKeys.has(cand.canonicalKey)) continue;
    if (usedCanonicalTitleSlots && cand.canonicalTitleKey) {
      const lastTitleSlot = usedCanonicalTitleSlots.get(cand.canonicalTitleKey);
      if (lastTitleSlot !== undefined && (currentSlot - lastTitleSlot) < 12) continue;
    }
    if ((discoveryArtistUsage.get(cand.cArt) || 0) >= maxDiscPerArtist) continue;

    const lastSlot = lastPlayedAtSlot.get(cand.artKey);
    if (lastSlot !== undefined && (currentSlot - lastSlot) < minPeerDelta) continue;

    const candP = cand.passport;
    const cursorMatch = matrix.computeFourGenreMatch(cursorGenres, candP.genres, cursorCoords, candP.coords);
    const matrixScore = 0.60 * cursorMatch.score + 0.40 * cand.seedMatch.score;

    let rhythmScore = 0.85;
    const bpmDiff = octaveBpmDiff(prevPassport.bpm, cand.bpm);
    if (bpmDiff !== null) {
      rhythmScore = Math.max(0.12, Math.exp(-bpmDiff / 18));
    }

    let sceneFactor = 0.85;
    if (seedP.scene === 'italian') {
      sceneFactor = candP.scene === 'italian' ? 1.0 : 0.15;
    } else if (seedP.scene === 'global') {
      sceneFactor = candP.scene === 'global' ? 1.0 : (matrixScore >= 0.72 ? 0.65 : 0.25);
    } else {
      sceneFactor = candP.scene === seedP.scene ? 1.0 : 0.35;
    }

    let eraFactor = 0.78;
    if (seedYear > 1950 && cand.year > 1950) {
      const eraDiff = Math.abs(seedYear - cand.year);
      const rawEra = Math.exp(-eraDiff / 20);
      eraFactor = matrixScore >= 0.78 ? Math.max(0.45, rawEra) : Math.max(0.20, rawEra);
    }

    const graphScore = cand.hop === 1 ? (0.65 + cand.graphMatch * 0.35) : (0.45 + cand.graphMatch * 0.30);
    const genreDimension = Math.min(1.0, Math.max(matrixScore, cand.hop === 1 && cand.graphMatch >= 0.75 ? matrixScore * 0.85 + graphScore * 0.15 : matrixScore));
    const audioDimension = Math.min(1.0, rhythmScore * 0.65 + (cursorMatch.coordSim || matrixScore) * 0.35);
    const eraLangDimension = Math.min(1.0, sceneFactor * 0.75 + eraFactor * 0.25);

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

    if (score >= 0.53) {
      scored.push({ cand, score });
    }
  }

  if (scored.length === 0) return null;
  const picked = softmaxPick(scored, 5, 0.075, deterministic);
  return picked ? picked.cand : null;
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
    normalizeArtistKey,
    seedClustersLegacy = [],
    seedFlags = {},
  } = params;

  const isDeepVault = trajectoryMode === 'deep_vault';
  const isExplorer = trajectoryMode === 'explorer';
  const effectiveEnableDiscovery = isDeepVault ? false : enableDiscovery;
  const discoveryRatio = isExplorer ? 2 : 3;

  const rawDriftLimit = Number(params.driftLimitHops ?? process.env.TAKTIS_DRIFT_LIMIT_HOPS ?? DEFAULT_DRIFT_LIMIT_HOPS);
  const driftLimitHops = Math.max(2, Math.min(3, Number.isFinite(rawDriftLimit) ? Math.round(rawDriftLimit) : DEFAULT_DRIFT_LIMIT_HOPS));
  const rawOasisMin = Number(params.oasisMinTracks ?? process.env.TAKTIS_BRIDGE_OASIS_MIN_TRACKS);
  const adaptiveOasisMinTracks = Number.isFinite(rawOasisMin) && rawOasisMin > 0
    ? Math.round(rawOasisMin)
    : (nasTracks.length >= 150 ? 15 : Math.max(3, Math.min(15, Math.floor(nasTracks.length * 0.12))));

  const guardVerdict = discoveryGuard
    ? discoveryGuard.evaluatePermission(clientUser, {
        enableDiscovery: effectiveEnableDiscovery,
        connectorConfigured: discoveryContext?.connectorConfigured !== undefined
          ? Boolean(discoveryContext.connectorConfigured)
          : Boolean(typeof resolveDeezerDiscoveryTrack === 'function' || discoveryPoolCheck()),
        isSkip: Boolean(discoveryContext?.isSkip),
        isPrefetch: Boolean(discoveryContext?.isPrefetch),
        playbackProgress: typeof discoveryContext?.playbackProgress === 'number' ? discoveryContext.playbackProgress : null,
      })
    : null;
  function discoveryPoolCheck() {
    return Boolean(deezerData?.discoveryCandidates?.length || lastFmData?.discoveryCandidates?.length);
  }
  const externalDiscoveryAllowed = effectiveEnableDiscovery && (!guardVerdict || guardVerdict.allowed);
  const maxExternalDiscoveries = guardVerdict
    ? (guardVerdict.allowed ? guardVerdict.maxNewDiscoveries : 0)
    : count;

  // Universal Cold-Start Adaptive Weights!
  // Brand-new account (maturity = 0) -> 0% personal, redistributed cleanly to Matrix/Acoustic/Graph!
  // Mature account (maturity = 1)    -> 8% personal (strictly gated), 34% Matrix, 25% Acoustic, 20% Graph, 13% Scene/Era!
  const maturity = computeProfileMaturity(activeUserProfile);
  const wPersonal = 0.08 * maturity;
  const unusedPersonal = 0.08 - wPersonal;
  const wMatrix = 0.34 + unusedPersonal * 0.50;
  const wAcoustic = 0.25 + unusedPersonal * 0.30;
  const wGraph = 0.20 + unusedPersonal * 0.20;
  const wSceneEra = 0.13;

  // 1. Authoritative 4-Genre Passport for the Seed Song (use prefetched parallel passport when available)
  const seedP = seedPassportPrefetched || await cataloger.ensureSeedPassport(seedSong);
  const seedCanonical = normalizer.buildCanonicalTrackKey(seedSong.artist || '', seedSong.title || '');
  const seedPrimary = seedCanonical.primaryArtistNormalized || getPrimaryArtist(seedSong.artist || '');
  const seedArtKey = normalizeArtistKey(seedCanonical.primaryArtist || seedSong.artist || seedPrimary);
  const seedTitNorm = seedCanonical.canonicalTitleKey || normalizeTitleSig(seedSong.title || '', seedSong.artist || '', getPrimaryArtist, normalizeText);
  const seedCanonicalKey = seedCanonical.canonicalKey || `${seedPrimary}::${seedTitNorm}`;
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
  const seedHasComedy = seedCtx.comedy;
  const seedIsChildren = seedCtx.children;
  const seedIsHoliday = seedCtx.holiday || Boolean(seedFlags.allowHoliday);
  const seedYear = seedP.year || seedSong.year || deezerData?.seedYear || 0;
  const seedIsRemastered = REMASTER_RE.test(`${seedSong.title || ''} ${seedSong.album || ''}`);
  const CLASSIC_HERITAGE_GENRES = new Set([
    'blues', 'folk', 'singer-songwriter', 'cantautorato', 'classic-rock', 'hard-rock', 'pop-rock',
    'heavy-metal', 'disco-funk', 'disco', 'soul', 'funk', 'jazz', 'italian-pop', 'prog-rock',
    'synth-pop', 'new-wave', 'post-punk', 'grunge', 'hip-hop-classic', 'boom-bap', 'rnb-classic',
    'motown', 'reggae', 'latin-pop', 'eurodance',
  ]);
  const normalizeEffectiveYear = (rawY, isRemast, genres) => {
    const y = Number(rawY || 0);
    if (isRemast && y >= 1998 && (genres || []).some((g) => CLASSIC_HERITAGE_GENRES.has(g))) {
      return Math.min(y, 1986);
    }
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
  const HYPERPOP_CLUB_SEED_GENRES = new Set([
    'hyperpop', 'electroclash', 'club-pop', 'uk-garage', 'pc-music', 'glitch-pop', 'industrial-pop', 'synth-punk',
  ]);
  const seedIsHyperpopClub = (seedP.genres || []).slice(0, 2).some((g) => HYPERPOP_CLUB_SEED_GENRES.has(g));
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
  const historyOrderMap = new Map();
  if (Array.isArray(recentHistory)) {
    for (let i = 0; i < recentHistory.length; i++) {
      historyOrderMap.set(String(recentHistory[i]), i);
    }
  }
  const anchorGenre = seedP.genres[0] || '';
  const nasSigSet = new Set();
  const nasTitleArtists = new Map(); // canonicalTitleKey -> Set(primaryArtistNorm) for cover-band dedup

  for (const t of nasTracks) {
    if (!t || !t.id) continue;
    const candCanonical = normalizer.buildCanonicalTrackKey(t.artist || '', t.title || '');
    const candArt = candCanonical.primaryArtistNormalized || getPrimaryArtist(t.artist || '');
    const candTitNorm = candCanonical.canonicalTitleKey || normalizeTitleSig(String(t.title || ''), t.artist || '', getPrimaryArtist, normalizeText);
    const candSig = `${candArt}:${candTitNorm}`;
    const candCanonicalKey = candCanonical.canonicalKey || `${candArt}::${candTitNorm}`;
    if (candArt && candTitNorm) {
      nasSigSet.add(candSig);
      nasSigSet.add(candCanonicalKey);
      if (!nasTitleArtists.has(candTitNorm)) nasTitleArtists.set(candTitNorm, new Set());
      nasTitleArtists.get(candTitNorm).add(candArt);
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
    // Filter out fitness/workout cover compilations and YouTube re-uploader channels
    const rawGenreCheck = String(t.genre || '') + ' ' + (Array.isArray(t.genres) ? t.genres.map((g) => g?.name || '').join(' ') : '');
    if (/\b(power\s+music\s+workout|workout\s+mix|fitness\s*&\s*workout)\b/i.test(`${t.artist || ''} ${rawTit} ${rawGenreCheck}`)) continue;
    if (/\b(7clouds|lyrics?\s+channel|grunge87)\b/i.test(String(t.artist || ''))) continue;
    if (/\s-\s.+\((?:official\s*(?:music\s*|lyric\s*)?(?:video|audio)|lyrics?(?:\s*video)?|audio)\)\s*$/i.test(rawTit)) continue;

    const candArtKey = normalizeArtistKey(candCanonical.primaryArtist || t.artist || candArt);
    const isSameSeedTrack =
      String(t.id) === String(seedSong.id) ||
      (candCanonicalKey && seedCanonicalKey && candCanonicalKey === seedCanonicalKey) ||
      (candArt === seedPrimary && candTitNorm && candTitNorm === seedTitNorm);
    if (isSameSeedTrack) continue;

    if (
      getNegativePenalty(candSig, clientUser) > 0 ||
      getNegativePenalty(String(t.id), clientUser) > 0 ||
      (candArt !== seedPrimary && getNegativePenalty(candArt, clientUser) > 0)
    ) {
      continue;
    }

    const candP = cataloger.getPassport(t);
    if (!candP) continue;

    const candCtx = detectContextTags(t, candP);
    if (!seedIsChildren && candCtx.children) continue;
    if (seedIsChildren && !candCtx.children) continue;
    if (!seedIsHoliday && candCtx.holiday) continue;
    if (seedIsHoliday && !candCtx.holiday) continue;
    if (!seedHasComedy && candCtx.comedy) continue;
    if (!seedCtx.halloween && candCtx.halloween) continue;
    if (seedCtx.soundtrack && !candCtx.soundtrack && !candP.genres.some((g) => ['ambient', 'post-rock', 'symphonic-metal'].includes(g))) continue;
    if (seedP.energy !== null && seedP.energy > 0.62 && SPOKEN_OUTRO_REGEX.test(rawTit)) continue;

    const seedMatch = matrix.computeFourGenreMatch(seedP.genres, candP.genres, seedP.coords, candP.coords);

    const am2d = compute2DMapSim(seedP.embedding2d, candP.embedding2d);
    const realAcousticSeed = am2d !== null ? am2d * 0.78 : seedMatch.coordSim * 0.70;

    const hasExactTrack = Boolean(lastFmData?.tracks?.has(candSig));
    const exactTrackMeta = hasExactTrack ? lastFmData.tracks.get(candSig) : null;
    const affMatch = (lastFmData?.artists?.get(candArt)) || 0;
    // Universal Deezer playlist co-occurrence first; optional spotifyGraph only if loaded and user is mature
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
    let personalAff = 0;
    if (maturity > 0 && activeUserProfile) {
      const artAff =
        activeUserProfile.artistAffinities?.[candArt]?.affinity ||
        activeUserProfile.artistAffinities?.[fullCandArt]?.affinity ||
        0;
      const trkAff = activeUserProfile.trackAffinities?.[candSig]?.affinity || 0;
      const isRecent = Array.isArray(activeUserProfile.recentArtists) && activeUserProfile.recentArtists.includes(candArt);
      personalAff = Math.min(1.0, artAff * 0.50 + trkAff * 0.35 + (isRecent ? 0.15 : 0));
    }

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
      isSameArtist,
      isDirectFeat,
      hasExactTrack,
      exactTrackMeta,
      affMatch,
      coocWeight,
      amCosine: 0,
      realAcousticSeed,
      seedMatch,
      personalAff,
      year: normalizeEffectiveYear(
        candP.year || t.year || 0,
        REMASTER_RE.test(`${t.title || ''} ${t.album || ''}`),
        candP.genres
      ),
      rawYear: candP.year || t.year || 0,
    };

    const candG1 = candP.genres[0] || '';
    const hopFromAnchor = anchorGenre && candG1 ? matrix.getGenreHopDistance(anchorGenre, candG1) : 99;
    const withinAreaDrift = hopFromAnchor <= driftLimitHops || seedMatch.score >= 0.52;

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

    if (withinAreaDrift) {
      for (const g of candP.genres.slice(0, 2)) {
        if (!g) continue;
        if (!nasByGenre.has(g)) nasByGenre.set(g, []);
        nasByGenre.get(g).push(item);
      }
    }

    const amCosine = 0;
    const hasStrongGraph = hasExactTrack || isDirectFeat || affMatch >= 0.25 || coocWeight >= 0.22;
    const contextualMatchGate =
      (seedIsHoliday && candCtx.holiday) ||
      (seedIsChildren && candCtx.children) ||
      (seedHasComedy && candCtx.comedy && (seedMatch.score >= 0.15 || amCosine >= 0.45 || candP.scene === seedP.scene));
    const passesGate =
      contextualMatchGate ||
      (seedMatch.score >= 0.48) ||
      (amCosine >= 0.74 && seedMatch.score >= 0.34) ||
      (hasStrongGraph && seedMatch.score >= 0.28) ||
      (isSameArtist && (seedMatch.score >= 0.38 || amCosine >= 0.62));

    if (!passesGate) continue;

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
        seedPrimary,
        seedTitNorm,
        seedIsInstrumental,
        seedHasComedy,
        seedIsChildren,
        seedIsHoliday,
        seedFlags,
        clientUser,
        cataloger,
        getNegativePenalty,
        isSeasonalOrJunkTrack,
        getPrimaryArtist,
        normalizeArtistKey,
        normalizeText,
      })
    : [];

  // 3. Elastic Matrix-Walk Assembly (Universal & Spotify-Calibrated)
  const finalQueue = [];
  const usedIds = new Set(excludeIds);
  const usedSigs = new Set();
  const usedCanonicalKeys = new Set();
  const usedCanonicalTitleSlots = new Map();
  if (seedPrimary && seedTitNorm) usedSigs.add(`${seedPrimary}:${seedTitNorm}`);
  if (seedCanonicalKey) usedCanonicalKeys.add(seedCanonicalKey);
  if (seedTitNorm) usedCanonicalTitleSlots.set(seedTitNorm, 0);

  const lastPlayedAtSlot = new Map([[seedArtKey, 0]]);
  const artistUsage = new Map();
  const discoveryArtistUsage = new Map();

  const maxPerArtist = (item) => {
    if (item.isSameArtist) return Math.min(7, Math.max(3, Math.floor(count / 7)));
    if (item.affMatch >= 0.45 || item.coocWeight >= 0.35) return Math.min(4, Math.max(2, Math.floor(count / 10)));
    return Math.min(2, Math.max(1, Math.floor(count / 15)));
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
  let loopIterations = 0;

  // Adaptive NAS : Discovery Ratio & Budget based on UNIQUE STRONG NAS ARTISTS for THIS seed's primary genre / graph (scene & era aware!)
  const isSceneAndEraCompatible = (candP) => {
    if (!candP) return false;
    const cScene = String(candP.scene || 'global').toLowerCase();
    if (seedP.scene === 'italian' && cScene !== 'italian') return false;
    if (seedP.scene === 'latin' && cScene !== 'latin') return false;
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
  const seedG1 = seedP.genres[0] || '';
  const strongNasArtists = new Set(
    candidatePool
      .filter(
        (c) =>
          (isSceneAndEraCompatible(c.passport) && seedG1 && c.passport.genres.slice(0, 2).includes(seedG1) && c.seedMatch.score >= 0.65) ||
          c.isDirectFeat ||
          c.hasExactTrack ||
          (isSceneAndEraCompatible(c.passport) && c.affMatch >= 0.30)
      )
      .map((c) => c.artKey)
  );
  const strongNasCount = strongNasArtists.size;
  const isProtectedTheme = seedIsHoliday || seedIsChildren || seedHasComedy || seedCtx.soundtrack || seedCtx.halloween;
  const isUltraNicheOnNas = strongNasCount <= 3 || (isProtectedTheme && strongNasCount < 5);
  const isNicheOnNas = strongNasCount < 5;
  const isModerateOnNas = strongNasCount >= 5 && strongNasCount < 14;
  console.log(
    `[Matrix3D] Seed="${seedSong.artist} - ${seedSong.title}" genres=[${seedP.genres.join(',')}] strongNasArtists=${strongNasCount} -> mode=${isUltraNicheOnNas ? 'ULTRA-NICHE(1:1)' : isNicheOnNas ? 'NICHE(2:1)' : isModerateOnNas ? 'MOD(2:1)' : 'RICH(3:1)'} discPool=${discoveryPool.length}`
  );

  // Adaptive NAS : Discovery Ratio (NAS-first for rich libraries; Discovery-expanded for niche/missing genres & cold-start):
  //   ULTRA-NICHE (<= 2 strong NAS artists) -> 1 NAS : 1 Discovery (expands up to count so missing genres stay 100% pure!)
  //   NICHE (3..4 strong NAS artists)       -> 2 NAS : 1 Discovery (max 1 in a row, ~35% cap)
  //   MODERATE (5..13 strong artists)       -> 2 NAS : 1 Discovery (max 1 in a row, ~33% cap)
  //   RICH (>= 14 strong artists)           -> 3 NAS : 1 Discovery (or 2:1 in Explorer, ~25% cap)
  const effectiveDiscoveryRatio = !effectiveEnableDiscovery
    ? 999
    : isUltraNicheOnNas
      ? 1
      : isNicheOnNas
        ? 2
        : isModerateOnNas
          ? 2
          : discoveryRatio;

  const targetConsecutiveDiscoveries = isUltraNicheOnNas ? 2 : 1;
  const maxDiscPerArtist = 1;
  const maxExternalCaps = guardVerdict
    ? (guardVerdict.allowed ? guardVerdict.maxNewDiscoveries : 0)
    : count;
  const maxDiscoverySlots = !effectiveEnableDiscovery
    ? 0
    : isUltraNicheOnNas
      ? Math.min(count, Math.max(6, maxExternalCaps))
      : isNicheOnNas
        ? Math.min(11, Math.ceil(count * 0.35))
        : isModerateOnNas
          ? Math.min(10, Math.ceil(count / 3))
          : Math.min(8, Math.ceil(count / 4));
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

  const countFreshInCloseArea = (nodeId, relaxEra = false) => {
    const closeNodes = matrix.getCloseNeighbors(nodeId, BRIDGE_CLOSE_AFFINITY);
    const seenIds = new Set();
    const items = [];
    const artists = new Set();
    for (const nId of closeNodes) {
      const list = nasByGenre.get(nId) || [];
      for (const item of list) {
        if (seenIds.has(item.song.id) || !isUnusedItem(item)) continue;
        if (relaxEra) {
          const cScene = String(item.passport?.scene || 'global').toLowerCase();
          if (seedP.scene === 'italian' && cScene !== 'italian') continue;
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

  const scoreCandidatesForSlot = (currentSlot, minPeerDelta, qualityFloor = minNasScore, targetPoolOverride = null, targetNodeGenres = null) => {
    const effectiveFloor = Number.isFinite(Number(qualityFloor)) ? Number(qualityFloor) : minNasScore;
    const { cursorCoords, cursorGenres } = getCursorForSlot(currentSlot);
    const activeGenres = Array.isArray(targetNodeGenres) && targetNodeGenres.length > 0 ? targetNodeGenres : cursorGenres;
    const activeCoords = (Array.isArray(targetNodeGenres) && targetNodeGenres.length > 0 && matrix.GENRE_NODES[targetNodeGenres[0]]?.coords)
      ? matrix.GENRE_NODES[targetNodeGenres[0]].coords
      : cursorCoords;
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

    for (const item of poolToScore) {
      if (usedIds.has(item.song.id)) continue;
      if (usedSigs.has(item.sig)) continue;
      if (item.canonicalKey && usedCanonicalKeys.has(item.canonicalKey)) continue;
      if (item.canonicalTitleKey) {
        const lastTitleSlot = usedCanonicalTitleSlots.get(item.canonicalTitleKey);
        if (lastTitleSlot !== undefined && (currentSlot - lastTitleSlot) < 12) continue;
      }
      if ((artistUsage.get(item.artKey) || 0) >= maxPerArtist(item)) continue;

      const lastSlot = lastPlayedAtSlot.get(item.artKey);
      const artistGap = lastSlot !== undefined ? (currentSlot - lastSlot) : 999;
      if (lastSlot !== undefined) {
        const requiredGap = item.isSameArtist
          ? (currentSlot <= 4 && seedPlaysSoFar === 0 ? 1 : Math.min(6, minPeerDelta))
          : minPeerDelta;
        if (artistGap < requiredGap) continue;
      }

      const candP = item.passport;

      // 1. 3D Matrix 4-Genre Similarity
      const cursorMatch = matrix.computeFourGenreMatch(activeGenres, candP.genres, activeCoords, candP.coords);
      const isDriftedOrBridge = Boolean(targetNodeGenres) || (currentGenreNode && currentGenreNode !== anchorGenre);
      const matrixScore = isDriftedOrBridge
        ? (0.78 * cursorMatch.score + 0.22 * item.seedMatch.score)
        : isExplorer
          ? (0.76 * cursorMatch.score + 0.24 * item.seedMatch.score)
          : (currentSlot <= 5 ? (0.40 * cursorMatch.score + 0.60 * item.seedMatch.score) : (0.58 * cursorMatch.score + 0.42 * item.seedMatch.score));

      // 2. Real Acoustic Continuity (with title/BPM fallback when energy metadata is missing)
      let transitionSmooth = 0.72;
      const prevEnergyEff = inferQuickEnergyHint(null, prevPassport);
      const candEnergyEff = inferQuickEnergyHint(item.song, candP);
      if (prevEnergyEff !== null && candEnergyEff !== null) {
        const eDiff = Math.abs(prevEnergyEff - candEnergyEff);
        transitionSmooth = Math.max(0, 1.0 - eDiff * 1.45);
      }
      const bpmDiff = octaveBpmDiff(prevPassport.bpm, candP.bpm);
      if (bpmDiff !== null) {
        const bpmSmooth = Math.max(0.10, Math.exp(-bpmDiff / 18));
        transitionSmooth = transitionSmooth * 0.50 + bpmSmooth * 0.50;
      }
      const step2dSim = compute2DMapSim(prevPassport.embedding2d, candP.embedding2d);
      const effectiveAcousticSeed = isDriftedOrBridge
        ? Math.max(item.realAcousticSeed, cursorMatch.coordSim * 0.85)
        : item.realAcousticSeed;
      const acousticScore = Math.min(
        1.0,
        (effectiveAcousticSeed * 0.45) +
        (transitionSmooth * 0.40) +
        ((step2dSim !== null ? step2dSim : cursorMatch.coordSim) * 0.15)
      );

      // 3. Collaborative Filtering & Direct Collaboration Graph
      let graphScore = 0;
      if (item.hasExactTrack) {
        const hop = item.exactTrackMeta?.hop || 1;
        const m = item.exactTrackMeta?.match || 0.6;
        graphScore = hop === 1 ? (0.78 + m * 0.22) : (0.55 + m * 0.25);
      } else if (item.isDirectFeat) {
        graphScore = 0.92;
      } else if (item.coocWeight > 0 || item.affMatch > 0) {
        graphScore = Math.min(1.0, Math.max(item.coocWeight, 0.45 + item.affMatch * 0.45));
      } else if (item.seedMatch.relation === 'core') {
        graphScore = 0.42;
      } else if (item.seedMatch.relation === 'parent_bridge') {
        graphScore = 0.32;
      }

      // 4. Adaptive Personal Taste Affinity (0% on cold start -> scales smoothly up to 8%, strictly genre/graph-gated)
      const tasteUnlocked = (matrixScore >= 0.60 || graphScore >= 0.55);
      const personalScore = tasteUnlocked ? item.personalAff : 0;

      // 5. Soft Scene & Era Continuity
      let sceneFactor = 0.85;
      if (seedP.scene === 'italian') {
        if (candP.scene === 'italian') sceneFactor = 1.0;
        else if (item.isDirectFeat || item.hasExactTrack || item.coocWeight >= 0.35) sceneFactor = 0.72;
        else sceneFactor = 0.18;
      } else if (seedP.scene === 'latin') {
        if (candP.scene === 'latin') sceneFactor = 1.0;
        else if (item.isDirectFeat || item.hasExactTrack || item.coocWeight >= 0.35) sceneFactor = 0.70;
        else sceneFactor = 0.18;
      } else if (seedP.scene === 'global') {
        if (candP.scene === 'global') sceneFactor = 1.0;
        else if (item.isDirectFeat || item.hasExactTrack || item.coocWeight >= 0.35 || (matrixScore >= 0.72 && acousticScore >= 0.72)) sceneFactor = 0.70;
        else sceneFactor = 0.28;
      } else {
        sceneFactor = candP.scene === seedP.scene ? 1.0 : (matrixScore >= 0.65 ? 0.65 : 0.30);
      }

      let eraFactor = 0.78;
      if (effectiveSeedYear > 1950 && item.year > 1950) {
        eraFactor = Math.exp(-Math.abs(effectiveSeedYear - item.year) / Math.max(12, eraWindowYears));
      }
      const sceneEraScore = sceneFactor * 0.55 + eraFactor * 0.45;

      // Multiplicative Veto Formula: Score = (Audio^0.45) * (Genre^0.45) * (EraLang^0.10)
      const audioDimension = Math.max(
        0.001,
        Math.min(1.0, item.amCosine > 0 ? (0.65 * acousticScore + 0.35 * item.amCosine) : acousticScore)
      );
      const graphBoost = (item.isDirectFeat || item.hasExactTrack)
        ? Math.min(0.14, graphScore * 0.14)
        : (item.coocWeight > 0 || item.affMatch > 0 ? Math.min(0.10, graphScore * 0.10) : 0);
      const genreDimension = Math.max(0.001, Math.min(1.0, matrixScore + graphBoost));
      const eraLangDimension = Math.max(0.001, Math.min(1.0, sceneEraScore));

      const baseScore = computeMultiplicativeScore(audioDimension, genreDimension, eraLangDimension);
      let score = baseScore;
      // Restore Spotify-style collaborative graph lift (coocWeight / affMatch / Spotify ground-truth)
      // ONLY once multiplicative baseScore passes the genre/acoustic veto floor
      if (baseScore >= minNasScore) {
        if (item.hasExactTrack || item.isDirectFeat) {
          score = Math.min(1.0, score + Math.min(0.16, graphScore * 0.16));
        } else if (item.coocWeight > 0 || item.affMatch > 0) {
          score = Math.min(1.0, score + Math.min(0.14, graphScore * 0.14));
        }
        if (personalScore > 0) {
          score = Math.min(1.0, score + personalScore * 0.04);
        }
      }

      // Per-song energy & rhythm continuity veto (prevents slow ballads/stripped tracks breaking an energetic/club seed)
      const seedEnergy = typeof seedP.energy === 'number' ? seedP.energy : (Array.isArray(seedP.coords) ? seedP.coords[1] : null);
      const candEnergy = typeof candP.energy === 'number' ? candP.energy : (Array.isArray(candP.coords) ? candP.coords[1] : null);
      if (seedEnergy !== null && candEnergy !== null) {
        const energyGap = Math.abs(seedEnergy - candEnergy);
        if (energyGap > 0.38 && !item.hasExactTrack) {
          score -= 0.22;
        }
      }
      const seedIsHighTempoOrClub =
        seedIsHyperpopClub ||
        (seedEnergy !== null && seedEnergy >= 0.72) ||
        (typeof seedP.bpm === 'number' && seedP.bpm >= 115);
      if (seedIsHighTempoOrClub && !item.isSameArtist) {
        const candBpm = Number(candP.bpm || 0);
        const seedBpmDiff = candBpm > 0 && seedP.bpm ? octaveBpmDiff(seedP.bpm, candBpm) : null;
        if (candBpm > 0 && candBpm < 96 && (seedBpmDiff === null || seedBpmDiff > 18)) {
          score -= 0.34;
        }
        if (candEnergy !== null && candEnergy < 0.52) {
          score -= 0.32;
        }
        if (
          !/\b(stripped|acoustic|unplugged|ballad|piano)\b/i.test(seedSong.title || '') &&
          /\b(stripped|acoustic|unplugged|piano\s+version|ballad)\b/i.test(item.song.title || '')
        ) {
          continue;
        }
      }

      // Penalize unsolicited (Cover) / OST tracks when seed is a normal studio track
      const seedTitleText = `${seedSong.title || ''} ${seedSong.album || ''}`;
      const candTitleText = `${item.song.title || ''} ${item.song.album || ''}`;
      const coverOstRe = /(\(\s*cover\s*\)|\[\s*cover\s*\]|\bfrom\s+the\s+(?:netflix|amazon|hbo|disney|tv|original)\s+(?:series|film|movie)\b)/i;
      if (!coverOstRe.test(seedTitleText) && coverOstRe.test(candTitleText)) {
        score -= 0.28;
      }

      if (seedP.scene === 'italian' && candP.scene !== 'italian' && !item.isDirectFeat && !item.hasExactTrack && item.coocWeight < 0.35) {
        score -= 0.32;
      }
      if (seedP.scene === 'latin' && candP.scene !== 'latin' && !item.isDirectFeat && !item.hasExactTrack && item.coocWeight < 0.35) {
        score -= 0.38;
      }
      if (seedP.scene === 'global' && candP.scene === 'italian' && !item.isDirectFeat && !item.hasExactTrack && item.coocWeight < 0.35) {
        score -= 0.24;
      }
      if (
        seedP.scene === 'global' &&
        candP.scene === 'latin' &&
        !(seedP.genres || []).some((g) => g.startsWith('latin') || g === 'reggaeton' || g === 'salsa' || g === 'bachata') &&
        !item.isDirectFeat &&
        !item.hasExactTrack &&
        item.coocWeight < 0.35
      ) {
        score -= 0.18;
      }

      // Macro-family guard: folk / singer-songwriter / acoustic / classic heritage seeds must not pull hiphop/rap/trap
      const seedTopFams = (seedP.genres || []).slice(0, 2).map((g) => String(matrix.GENRE_NODES?.[g]?.family || '').toLowerCase());
      const candG1Fam = String(matrix.GENRE_NODES?.[candP.genres[0]]?.family || '').toLowerCase();
      const FOLK_HERITAGE_FAM = new Set(['folk', 'acoustic', 'jazz', 'classical', 'blues', 'country']);
      const HIPHOP_FAM = new Set(['hiphop', 'rap', 'trap']);
      const seedHasFolkHeritage = seedTopFams.some((f) => FOLK_HERITAGE_FAM.has(f)) || (seedP.genres || []).slice(0, 2).some((g) => g === 'folk' || g === 'singer-songwriter' || g === 'cantautorato');
      const seedHasHipHop = (seedP.genres || []).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g));
      const candHasHipHop = (candP.genres || []).slice(0, 2).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g));
      const candTopFams = (candP.genres || []).slice(0, 2).map((g) => String(matrix.GENRE_NODES?.[g]?.family || '').toLowerCase());
      const candHasFolkHeritage = candTopFams.some((f) => FOLK_HERITAGE_FAM.has(f)) || (candP.genres || []).slice(0, 2).some((g) => g === 'folk' || g === 'singer-songwriter' || g === 'cantautorato');
      if (!seedHasHipHop && !item.isDirectFeat && !item.hasExactTrack) {
        if (seedHasFolkHeritage && (HIPHOP_FAM.has(candG1Fam) || candHasHipHop)) {
          continue;
        }
        if (seedIsRemasteredClassic && (HIPHOP_FAM.has(candG1Fam) || candHasHipHop)) {
          continue;
        }
      }
      if (seedHasHipHop && !seedHasFolkHeritage && candHasFolkHeritage && !candHasHipHop && !item.isDirectFeat && !item.hasExactTrack) {
        continue;
      }
      const candIsExtremeClub =
        (candP.genres || []).slice(0, 2).some((g) => HYPERPOP_CLUB_SEED_GENRES.has(g)) ||
        /\b(cobrah|sophie|100 gecs|slayyyter|arca)\b/i.test(`${item.song.artist || ''} ${item.song.title || ''}`);
      if (!seedIsHyperpopClub && !item.isDirectFeat && !item.hasExactTrack && candIsExtremeClub) {
        score -= 0.36;
      }

      // Unified Period / Era & Remaster protection (symmetric effective year, single penalty without double-counting)
      const candIsRemastered = REMASTER_RE.test(`${item.song.title || ''} ${item.song.album || ''}`);
      if (!item.isSameArtist && !item.isDirectFeat && !item.hasExactTrack) {
        if (seedIsRemasteredClassic && item.year >= 2015 && !candIsRemastered && item.affMatch < 0.35) {
          score -= 0.36;
        } else if (effectiveSeedYear > 1950 && item.year > 1950 && !(seedIsRemasteredClassic && candIsRemastered)) {
          const yearGap = Math.abs(effectiveSeedYear - item.year);
          if (yearGap > eraWindowYears && item.affMatch < 0.35) {
            score -= Math.min(0.42, 0.14 + (yearGap - eraWindowYears) * 0.015);
          }
        }
      }

      // Hyperpop / Electro-Club Coherence Guard: keep brat/hyperpop/electro-club seeds distinct from soft radio pop
      if (
        seedIsHyperpopClub &&
        !item.isSameArtist &&
        !item.isDirectFeat &&
        !item.hasExactTrack &&
        item.coocWeight < 0.35
      ) {
        const SOFT_RADIO_POP_G1 = new Set(['mainstream-pop', 'teen-pop', 'adult-contemporary', 'bedroom-pop', 'acoustic-ballad']);
        const candHasClubElectro = (candP.genres || []).some((g) =>
          /hyperpop|electro|club|house|techno|uk-garage|synth|edm|pc-music|glitch|industrial|dance-punk|darkwave/.test(g)
        );
        if (SOFT_RADIO_POP_G1.has(candP.genres[0]) && !candHasClubElectro) {
          score -= 0.22;
        } else if (candP.genres[0] === 'mainstream-pop' && !candP.genres.some((g) => HYPERPOP_CLUB_SEED_GENRES.has(g))) {
          score -= 0.14;
        }
      }

      // Classic Disco/Funk Guard: prevent 2010+ modern R&B/pop ballads from hijacking 70s/80s Disco-Funk
      if (
        seedIsClassicDiscoFunk &&
        item.year >= 2010 &&
        !item.isSameArtist &&
        !item.isDirectFeat &&
        !item.hasExactTrack &&
        item.affMatch < 0.30
      ) {
        const modernBalladG1 = new Set(['rnb-modern', 'mainstream-pop', 'bedroom-pop', 'alt-rnb', 'adult-contemporary']);
        if (modernBalladG1.has(candP.genres[0])) {
          score -= 0.18;
        }
      }

      // Club / Electro Remix Guard: keep energetic DJ remixes (e.g. A-Trak Remix) in dance/electronic territory
      if (seedIsClubRemix && !item.isSameArtist && !item.isDirectFeat && !item.hasExactTrack) {
        const candFams = new Set((candP.genres || []).map((g) => matrix.GENRE_NODES?.[g]?.family).filter(Boolean));
        const hasElectronic =
          candFams.has('electronic') ||
          (candP.genres || []).some((g) => /house|edm|electro|dance|techno|club|synth|disco/i.test(g));
        if (hasElectronic) {
          score += 0.12;
        } else {
          score -= 0.12;
        }
      }

      // Universal Pop-Bleed Damping: when Seed's primary genre is non-pop (e.g. hip-hop, nu-metal, hyperpop),
      // gently damp pure commercial-pop candidates (mainstream-pop / italian-pop as G1) unless strongly linked in graph!
      const BROAD_POP_G1 = new Set(['mainstream-pop', 'italian-pop', 'dance-pop', 'adult-contemporary']);
      if (
        !BROAD_POP_G1.has(seedP.genres[0]) &&
        BROAD_POP_G1.has(candP.genres[0]) &&
        !item.isSameArtist &&
        !item.isDirectFeat &&
        !item.hasExactTrack &&
        item.affMatch < 0.30
      ) {
        score -= 0.14;
      }

      // Anti-Chameleon Guard: tracks whose 4-genre passport spans 3+ unrelated families (e.g. rock + pop + indie + house)
      // act as false "universal magnets" across unrelated queues. Damp them unless G1 aligns or strongly graph-linked.
      if (
        !item.isSameArtist &&
        !item.isDirectFeat &&
        !item.hasExactTrack &&
        item.affMatch < 0.25 &&
        item.coocWeight < 0.22
      ) {
        const candFamilies = new Set(
          (candP.genres || []).map((g) => matrix.GENRE_NODES?.[g]?.family).filter(Boolean)
        );
        const seedG1Fam = matrix.GENRE_NODES?.[seedP.genres[0]]?.family;
        const candG1Fam = matrix.GENRE_NODES?.[candP.genres[0]]?.family;
        if (candFamilies.size >= 3 && seedG1Fam && candG1Fam && seedG1Fam !== candG1Fam) {
          score -= 0.14;
        }
      }

      if (currentSlot <= 4 && seedPlaysSoFar === 0 && (item.isSameArtist || item.isDirectFeat) && matrixScore >= 0.45) {
        score += 0.20;
      } else if (item.isDirectFeat) {
        score += 0.10;
      }

      // 6. High-Priority Contextual Theme Layer (Holiday -> Comedy -> Children -> Soundtrack)
      // Context takes priority first; genre/acoustics/scene then rank within that context.
      if (seedIsHoliday) {
        if (item.ctx?.holiday) {
          score += 0.65;
        } else {
          score -= 0.45;
        }
      }
      if (seedHasComedy) {
        if (item.ctx?.comedy) {
          score += 0.38;
        } else {
          score -= 0.12;
        }
      }
      if (seedIsChildren) {
        if (item.ctx?.children) {
          score += 0.50;
        } else {
          score -= 0.35;
        }
      }
      if (seedCtx.soundtrack && item.ctx?.soundtrack) {
        score += 0.18;
      }

      if (isDeepVault && (item.song.playCount || 0) < 2 && item.seedMatch.score >= 0.62) {
        score += 0.16;
      }

      if (prevEnergyEff !== null && candEnergyEff !== null) {
        const jump = Math.abs(prevEnergyEff - candEnergyEff);
        if (jump > 0.34) score -= (jump - 0.34) * 0.65;
      }

      const pairPen = getNegativePenalty(`${seedPrimary}:${item.artist}`, clientUser);
      if (pairPen > 0) score -= Math.min(0.45, pairPen * 0.20);

      if (score >= effectiveFloor) {
        viable.push({ ...item, score, artistGap });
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
      if (!seedAllowsCoverOrOst && (CACHE_COVER_OST_RE.test(`${h.title || ''} ${h.album || ''}`) || COVER_BAND_ARTIST_RE.test(h.artist || ''))) continue;
      if (isSeasonalOrJunkTrack(h, { ...seedFlags, allowHoliday: seedIsHoliday })) continue;
      const canonical = normalizer.buildCanonicalTrackKey(h.artist || '', h.title || '');
      const hArt = canonical.primaryArtistNormalized || getPrimaryArtist(h.artist || '');
      const hArtKey = normalizeArtistKey(canonical.primaryArtist || h.artist || hArt);
      const hTit = canonical.canonicalTitleKey || normalizeTitleSig(h.title || '', h.artist || '', getPrimaryArtist, normalizeText);
      const hSig = `${hArt}:${hTit}`;
      if (usedSigs.has(hSig) || nasSigSet.has(hSig)) continue;
      if (canonical.canonicalKey && (usedCanonicalKeys.has(canonical.canonicalKey) || nasSigSet.has(canonical.canonicalKey))) continue;
      // Cover-band auto-dedup: reject covers of songs already owned on NAS by another artist (e.g. Walk Off the Earth - Hey Ya! when OutKast - Hey Ya! is on NAS)
      if (!seedAllowsCoverOrOst && hTit && hTit.length >= 4 && nasTitleArtists.has(hTit) && !nasTitleArtists.get(hTit).has(hArt)) continue;
      if ((discoveryArtistUsage.get(hArt) || 0) >= maxDiscPerArtist) continue;
      const lastSlot = lastPlayedAtSlot.get(hArtKey);
      if (lastSlot !== undefined && (currentSlot - lastSlot) < minDelta) continue;
      const hp = cataloger.getPassport(h);
      const hCtx = detectContextTags(h, hp);
      // Bidirectional thematic isolation in DiscoveryCache (Holiday, Children, Comedy, Halloween, Classical/OST)
      if (seedIsHoliday !== hCtx.holiday) continue;
      if (seedIsChildren !== hCtx.children) continue;
      if (seedHasComedy !== hCtx.comedy) continue;
      if (seedCtx.halloween !== hCtx.halloween) continue;
      if (seedCtx.soundtrack && !hCtx.soundtrack) continue;
      const hScene = String(h.scene || hp?.scene || 'global').toLowerCase();
      if (seedP.scene === 'italian' && hScene !== 'italian') continue;
      if (seedP.scene === 'latin' && hScene !== 'latin') continue;
      if (seedP.scene === 'french' && hScene !== 'french') continue;
      if (seedP.scene === 'global') {
        if (['italian', 'kpop', 'jpop', 'french', 'nordic', 'german', 'slavic', 'turkish'].includes(hScene)) continue;
        const seedWantsLatin = seedP.genres.some((g) => /^(latin-|reggaeton|salsa|bachata|samba|bossa)/.test(g));
        if (hScene === 'latin' && !seedWantsLatin) continue;
      }
      const hGenres = Array.isArray(h.genres) && h.genres.length > 0 ? h.genres : (hp?.genres || []);
      const hArtGenres = hp?.genres || [];
      const hEffectiveGenres = hArtGenres.length > 0 ? hArtGenres : hGenres;
      const hG1Family = String(matrix.GENRE_NODES?.[hEffectiveGenres[0]]?.family || '').toLowerCase();
      if (HARD_ROCK_METAL_SET.has(seedG1Family) && (POP_SOFT_SET.has(hG1Family) || hEffectiveGenres[0] === 'pop-rock')) continue;
      if (seedG1Family === 'rock' && (seedP.genres[0] === 'hard-rock' || seedP.genres[0] === 'classic-rock') && (POP_SOFT_SET.has(hG1Family) || hEffectiveGenres[0] === 'pop-rock')) continue;
      if (POP_SOFT_SET.has(seedG1Family) && (HARD_ROCK_METAL_SET.has(hG1Family) || hEffectiveGenres[0] === 'hard-rock' || hGenres[0] === 'hard-rock')) continue;
      // Energy & Era check in cache
      const hEnergy = Array.isArray(h.coords) && typeof h.coords[1] === 'number' ? h.coords[1] : (hp?.energy ?? null);
      if (seedEnergyVal !== null && hEnergy !== null && Math.abs(seedEnergyVal - hEnergy) > 0.34) continue;
      const seedNeedsHipHop = (seedP.genres || []).slice(0, 2).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g));
      const hHasHipHop = hEffectiveGenres.slice(0, 2).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g));
      if (seedNeedsHipHop && !hHasHipHop && hasFreshExternalPool) continue;
      if (!seedNeedsHipHop && hHasHipHop && seedP.genres.slice(0, 2).some((g) => g === 'folk' || g === 'singer-songwriter' || g === 'cantautorato')) continue;
      const hYear = Number(h.year || hp?.year || 0);
      const maxCacheYearGap = Math.min(26, eraWindowYears + 8);
      if (effectiveSeedYear > 1950 && hYear > 1950 && Math.abs(effectiveSeedYear - hYear) > maxCacheYearGap) continue;
      if (seedIsRemasteredClassic && hYear >= 2015) continue;
      if (hasFreshExternalPool && !hYear && effectiveSeedYear > 1950) continue;
      const seedAlign = matrix.computeFourGenreMatch(seedP.genres, hGenres, seedP.coords, h.coords || hp?.coords);
      if (hasFreshExternalPool && hGenres[0] && seedP.genres[0] && hGenres[0] !== seedP.genres[0] && seedAlign.score < 0.88) continue;
      if (seedAlign.score < (hasFreshExternalPool ? 0.84 : 0.60)) continue;
      return { track: { ...h, isDiscovery: true, fromDiscoveryCache: true }, passport: hp, fromCache: true };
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
      seedYear,
      currentSlot,
      minPeerDelta: minDelta,
      usedSigs,
      usedCanonicalKeys,
      usedCanonicalTitleSlots,
      lastPlayedAtSlot,
      discoveryArtistUsage,
      deterministic,
      maxDiscPerArtist,
    });
    if (!cand && allowOverflow && discoveryPool.length > 0) {
      cand = selectMatrixDiscoveryCandidateSync({
        discoveryPool,
        cursorGenres: activeGenres,
        cursorCoords,
        prevPassport,
        seedP,
        seedYear: effectiveSeedYear,
        currentSlot,
        minPeerDelta: Math.min(minDelta, 2),
        usedSigs,
        usedCanonicalKeys,
        usedCanonicalTitleSlots,
        lastPlayedAtSlot,
        discoveryArtistUsage,
        deterministic,
        maxDiscPerArtist: Math.max(3, maxDiscPerArtist + 2),
      });
    }
    if (cand) {
      externalDiscoveriesPlanned++;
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
        if (disc && !usedIds.has(disc.id)) {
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
        const seedMacro = String(matrix.GENRE_NODES[anchorGenre]?.macro || '').toLowerCase();
        const oasisMacro = String(matrix.GENRE_NODES[node.id]?.macro || '').toLowerCase();
        if (['folk', 'acoustic', 'pop', 'indie'].includes(seedMacro) && ['hiphop', 'rap', 'metal', 'hardcore'].includes(oasisMacro)) continue;
        if ((seedP.genres || []).slice(0, 2).some((g) => g === 'folk' || g === 'singer-songwriter') && ['hiphop', 'rap', 'metal', 'hardcore'].includes(oasisMacro)) continue;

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
          const localBridgeViable = scoreCandidatesForSlot(currentSlot, gap, Math.min(minNasScore, 0.62), stepPool, [stepGenre]);
          const pickedLocal = softmaxPick(localBridgeViable, 3, 0.05, deterministic);
          if (pickedLocal) {
            activeBridgeSteps.shift();
            currentGenreNode = stepGenre;
            bridgeLocalStepsUsed++;
            console.log(
              `[Bridge&Drift] Local bridge step -> "${stepGenre}": "${pickedLocal.song.artist} - ${pickedLocal.song.title}" (API cost=0)`
            );
            return { track: pickedLocal.song, passport: pickedLocal.passport, isDiscovery: false };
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
              `[Bridge&Drift] Cushion bridge step -> "${stepGenre}" (${pickedCushion.fromCache ? 'DiscoveryCache' : 'Discovery'}): "${pickedCushion.track.artist} - ${pickedCushion.track.title}"`
            );
            return { track: pickedCushion.track, passport: pickedCushion.passport, isDiscovery: true };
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
        const pickedOasis = softmaxPick(viableOasis, 5, 0.065, deterministic);
        if (pickedOasis) {
          return { track: pickedOasis.song, passport: pickedOasis.passport, isDiscovery: false };
        }
      }
      return null;
    }
    return null;
  };

  while (finalQueue.length < count && loopIterations < Math.max(200, count * 6)) {
    loopIterations++;
    const currentSlot = finalQueue.length + 1;

    planBridgeIfScarce();

    let chosenTrack = null;
    let chosenPassport = null;
    let chosenIsDiscovery = false;

    const isSeedHookSlot =
      currentSlot === 1 &&
      candidatePool.some((c) => !usedIds.has(c.song.id) && (c.isSameArtist || c.isDirectFeat) && (c.seedMatch.score >= 0.42 || c.amCosine >= 0.65));

    // Priority 0 (Spotify Slot-1 Seed Hook): in 85% of real Spotify queues, slot 1 is a same-artist or direct-featuring track!
    if (isSeedHookSlot) {
      const hookViable = scoreCandidatesForSlot(currentSlot, 1, minNasScore).filter((c) => c.isSameArtist || c.isDirectFeat);
      const pickedHook = softmaxPick(hookViable, 3, 0.05, deterministic);
      if (pickedHook) {
        chosenTrack = pickedHook.song;
        chosenPassport = pickedHook.passport;
      }
    }

    const canUseCacheForDiscovery = Boolean(discoveryCache) && effectiveEnableDiscovery;
    const canUseExternalDiscovery = externalDiscoveryAllowed && externalDiscoveriesPlanned < maxExternalCaps && (discoveryPool.length > 0 || discoveryHttpBudget.remaining > 0);
    const hasDiscoveryAvailable = effectiveEnableDiscovery && discoverySlotsPicked < maxDiscoverySlots && (canUseExternalDiscovery || canUseCacheForDiscovery);
    const isRatioDiscoverySlot =
      !chosenTrack &&
      !isSeedHookSlot &&
      activeBridgeSteps.length === 0 &&
      hasDiscoveryAvailable &&
      (nasTrackCounter >= effectiveDiscoveryRatio || (consecutiveDiscoveryCounter > 0 && consecutiveDiscoveryCounter < targetConsecutiveDiscoveries));

    if (isRatioDiscoverySlot) {
      const pickedDisc = await tryPickDiscovery(currentSlot, 7);
      if (pickedDisc) {
        chosenTrack = pickedDisc.track;
        chosenPassport = pickedDisc.passport;
        chosenIsDiscovery = true;
      }
    }

    // Rigid Quality Floor (minScore, default 0.68): compute once per slot and filter by gap/score
    const strictNasFloor = minNasScore;
    const seedPlaysNow = artistUsage.get(seedArtKey) || 0;
    const slotScored = scoreCandidatesForSlot(currentSlot, 1, 0.30);
    const filterSlot = (minDelta, floor) =>
      slotScored.filter((c) => {
        if (c.score < floor) return false;
        const reqGap = c.isSameArtist
          ? (currentSlot <= 4 && seedPlaysNow === 0 ? 1 : Math.min(6, minDelta))
          : minDelta;
        return c.artistGap >= reqGap;
      });

    // Priority 1: Strong NAS candidates with Spotify-calibrated gap >= 7
    if (!chosenTrack) {
      const viable7 = filterSlot(7, strictNasFloor);
      const picked = softmaxPick(viable7, 5, 0.065, deterministic);
      if (picked) {
        chosenTrack = picked.song;
        chosenPassport = picked.passport;
      }
    }

    // Priority 1b: Bridge & Drift step when current node is scarce and an oasis path is active
    if (!chosenTrack && activeBridgeSteps.length > 0) {
      const bridged = await tryStepBridge(currentSlot);
      if (bridged) {
        chosenTrack = bridged.track;
        chosenPassport = bridged.passport;
        chosenIsDiscovery = bridged.isDiscovery;
      }
    }

    // Priority 2: Discovery fill when strong NAS gap >= 7 pool is exhausted
    if (!chosenTrack && hasDiscoveryAvailable) {
      const pickedDisc = await tryPickDiscovery(currentSlot, 6);
      if (pickedDisc) {
        chosenTrack = pickedDisc.track;
        chosenPassport = pickedDisc.passport;
        chosenIsDiscovery = true;
      }
    }

    // Priority 3: Relax artist spacing (gap >= 4, then >= 2) while strictly preserving minNasScore!
    if (!chosenTrack) {
      for (const relaxedGap of [4, 2]) {
        const viableRelaxed = filterSlot(relaxedGap, strictNasFloor);
        const picked = softmaxPick(viableRelaxed, 5, 0.065, deterministic);
        if (picked) {
          chosenTrack = picked.song;
          chosenPassport = picked.passport;
          break;
        }
      }
    }

    // Priority 3b: Adaptive Discovery Overflow BEFORE lowering NAS floor to 0.42 so scarce catalogs stay coherent
    if (!chosenTrack && effectiveEnableDiscovery) {
      const overflowDisc = await tryPickDiscovery(currentSlot, 3, null, true);
      if (overflowDisc) {
        chosenTrack = overflowDisc.track;
        chosenPassport = overflowDisc.passport;
        chosenIsDiscovery = true;
      }
    }

    // Priority 3c: Controlled progressive fallback within the already-gated candidatePool (only when Discovery is off/exhausted)
    if (!chosenTrack) {
      const relaxedFloor = Math.max(0.42, strictNasFloor - 0.14);
      for (const relaxedGap of [4, 2, 1]) {
        const viableFallback = filterSlot(relaxedGap, relaxedFloor);
        const picked = softmaxPick(viableFallback, 5, 0.075, deterministic);
        if (picked) {
          chosenTrack = picked.song;
          chosenPassport = picked.passport;
          break;
        }
      }
    }

    // Priority 3d: First try fresh same-scene NAS tracks down to 0.30; only when same-scene is exhausted,
    // bridge smoothly to compatible global-scene tracks in the same genre/era (never metal/hiphop jumps on folk).
    if (!chosenTrack) {
      const freshRelaxed = slotScored;
      const sameSceneRelaxed = seedP.scene !== 'global'
        ? freshRelaxed.filter((it) => (it.passport?.scene || 'global') === seedP.scene)
        : freshRelaxed;
      const pickedFresh = softmaxPick(sameSceneRelaxed.length > 0 ? sameSceneRelaxed : freshRelaxed, 5, 0.08, deterministic);
      if (pickedFresh) {
        chosenTrack = pickedFresh.song;
        chosenPassport = pickedFresh.passport;
      }
      if (!chosenTrack && !effectiveEnableDiscovery && seedP.scene !== 'global') {
        const seedIsSoftHeritage = (seedP.genres || []).slice(0, 3).some((g) => /^(folk|singer-songwriter|cantautorato|blues|italian-pop)$/.test(g));
        const globalBridgePool = candidatePool.filter((it) => {
          if (usedIds.has(it.song.id) || usedSigs.has(it.sig)) return false;
          if ((it.passport?.scene || 'global') !== 'global') return false;
          if (it.seedMatch.score < 0.56) return false;
          if (seedIsSoftHeritage && (it.passport?.genres || []).slice(0, 2).some((g) => /^(heavy-metal|nu-metal|thrash-metal|hard-rock|glam-metal|rap-rock|hip-hop|trap|grunge|hardcore|punk|mainstream-pop|dance-pop)/.test(g))) {
            return false;
          }
          if (effectiveSeedYear > 1950 && it.year > 1950 && Math.abs(effectiveSeedYear - it.year) > eraWindowYears + 8) return false;
          return true;
        });
        if (globalBridgePool.length > 0) {
          const pickedGlobal = softmaxPick(
            globalBridgePool.map((it) => ({ ...it, score: it.seedMatch.score })),
            5,
            0.07,
            deterministic
          );
          if (pickedGlobal) {
            chosenTrack = pickedGlobal.song;
            chosenPassport = pickedGlobal.passport;
          }
        }
      }
    }

    // Priority 4 (Drift Limit Recycle): reachable oases within driftLimitHops exhausted ->
    // recycle least-recently-played in-area NAS tracks instead of jumping to incoherent genres.
    if (!chosenTrack && recyclableNasAreaPool.length > 0) {
      const alreadyQueuedIds = new Set(finalQueue.map((t) => String(t.id)));
      const recycleCandidate =
        recyclableNasAreaPool.find((item) => {
          if (alreadyQueuedIds.has(String(item.song.id)) || usedSigs.has(item.sig)) return false;
          const lastSlot = lastPlayedAtSlot.get(item.artKey);
          return lastSlot === undefined || (currentSlot - lastSlot) >= 2;
        }) ||
        recyclableNasAreaPool.find((item) => !alreadyQueuedIds.has(String(item.song.id)) && !usedSigs.has(item.sig));

      if (recycleCandidate) {
        chosenTrack = recycleCandidate.song;
        chosenPassport = recycleCandidate.passport;
        console.log(
          `[Bridge&Drift] Drift limit (${driftLimitHops} hops from "${anchorGenre}") reached — recycling least-recently-played in-area track: "${chosenTrack.artist} - ${chosenTrack.title}"`
        );
      }
    }

    if (!chosenTrack) break;

    finalQueue.push(chosenTrack);
    usedIds.add(chosenTrack.id);
    const chosenCanonical = normalizer.buildCanonicalTrackKey(chosenTrack.artist || '', chosenTrack.title || '');
    const chosenArt = chosenCanonical.primaryArtistNormalized || getPrimaryArtist(chosenTrack.artist || '');
    const chosenTit = chosenCanonical.canonicalTitleKey || normalizeTitleSig(chosenTrack.title || '', chosenTrack.artist || '', getPrimaryArtist, normalizeText);
    const chosenArtKey = normalizeArtistKey(chosenCanonical.primaryArtist || chosenTrack.artist || chosenArt);
    usedSigs.add(`${chosenArt}:${chosenTit}`);
    if (chosenCanonical.canonicalKey) usedCanonicalKeys.add(chosenCanonical.canonicalKey);
    if (chosenTit) usedCanonicalTitleSlots.set(chosenTit, finalQueue.length);
    artistUsage.set(chosenArtKey, (artistUsage.get(chosenArtKey) || 0) + 1);
    lastPlayedAtSlot.set(chosenArtKey, finalQueue.length);

    if (chosenIsDiscovery) {
      discoveryArtistUsage.set(chosenArt, (discoveryArtistUsage.get(chosenArt) || 0) + 1);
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
            const resolved = await Promise.race([
              resolveDeezerDiscoveryTrack(cand.artist, cand.title, {
                clientUser,
                discoveryContext,
                allowOverflow: Boolean(cand.__allowOverflow),
                genres: cand.hasOwnGenres ? cand.passport?.genres : undefined,
                seedGenres: seedP.genres,
                seedYear: effectiveSeedYear > 1950 ? effectiveSeedYear : undefined,
                scene: cand.passport?.scene || seedP.scene || 'global',
                bpm: cand.bpm,
                year: cand.year,
              }),
              new Promise((resolve) => setTimeout(() => resolve(null), 700)),
            ]);
            if (resolved && !usedIds.has(resolved.id)) {
              usedIds.add(resolved.id);
              return { idx, track: { ...resolved, isDiscovery: true } };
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

  // Guaranteed count top-up (e.g. 30/30): reserve discovery batch -> DiscoveryCache -> smooth NAS transition -> recyclable in-area pool
  if (finalQueue.length < count) {
    const missingCount = count - finalQueue.length;
    if (effectiveEnableDiscovery && typeof resolveDeezerDiscoveryTrack === 'function' && discoveryPool.length > 0) {
      const reserveCands = [];
      for (let k = 0; k < Math.min(8, missingCount + 2); k++) {
        const rc = selectMatrixDiscoveryCandidateSync({
          discoveryPool,
          cursorGenres: seedP.genres,
          cursorCoords: seedP.coords,
          prevPassport,
          seedP,
          seedYear: effectiveSeedYear,
          currentSlot: finalQueue.length + reserveCands.length + 1,
          minPeerDelta: 1,
          usedSigs,
          usedCanonicalKeys,
          usedCanonicalTitleSlots,
          lastPlayedAtSlot,
          discoveryArtistUsage,
          deterministic,
          maxDiscPerArtist: 4,
        });
        if (!rc) break;
        reserveCands.push(rc);
        usedSigs.add(rc.sig);
        if (rc.canonicalKey) usedCanonicalKeys.add(rc.canonicalKey);
        discoveryArtistUsage.set(rc.cArt, (discoveryArtistUsage.get(rc.cArt) || 0) + 1);
      }
      if (reserveCands.length > 0) {
        const reserveResolved = await Promise.all(
          reserveCands.map(async (cand) => {
            try {
              const resolved = await Promise.race([
                resolveDeezerDiscoveryTrack(cand.artist, cand.title, {
                  clientUser,
                  discoveryContext,
                  allowOverflow: true,
                  genres: cand.hasOwnGenres ? cand.passport?.genres : undefined,
                  seedGenres: seedP.genres,
                  seedYear: effectiveSeedYear > 1950 ? effectiveSeedYear : undefined,
                  scene: cand.passport?.scene || seedP.scene || 'global',
                  bpm: cand.bpm,
                  year: cand.year,
                }),
                new Promise((resolve) => setTimeout(() => resolve(null), 450)),
              ]);
              if (resolved && !usedIds.has(resolved.id)) return resolved;
            } catch {}
            return null;
          })
        );
        for (const rt of reserveResolved) {
          if (finalQueue.length >= count) break;
          if (!rt || usedIds.has(rt.id)) continue;
          finalQueue.push({ ...rt, isDiscovery: true });
          usedIds.add(rt.id);
        }
      }
    }

    // Smooth NAS / Cache fallback if still short of count (e.g. local-only or scarce catalog):
    // Prioritize same scene -> compatible macro-family -> closest era -> closest 3D genre affinity
    const seedNeedsNoHipHop = !(seedP.genres || []).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g)) &&
      ((seedP.genres || []).slice(0, 2).some((g) => g === 'folk' || g === 'singer-songwriter') || seedIsRemasteredClassic);
    const softNasPool = candidatePool
      .filter((it) => !usedIds.has(it.song.id) && !usedSigs.has(it.sig))
      .sort((a, b) => {
        const aSceneOk = (seedP.scene === 'global' || a.passport?.scene === seedP.scene) ? 1 : 0;
        const bSceneOk = (seedP.scene === 'global' || b.passport?.scene === seedP.scene) ? 1 : 0;
        if (aSceneOk !== bSceneOk) return bSceneOk - aSceneOk;
        if (seedNeedsNoHipHop) {
          const aHip = (a.passport?.genres || []).slice(0, 2).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g)) ? 1 : 0;
          const bHip = (b.passport?.genres || []).slice(0, 2).some((g) => /^(hip-hop|rap|trap|grime|drill)/.test(g)) ? 1 : 0;
          if (aHip !== bHip) return aHip - bHip;
        }
        const aYearDist = (effectiveSeedYear > 1950 && a.year > 1950) ? Math.abs(effectiveSeedYear - a.year) : 15;
        const bYearDist = (effectiveSeedYear > 1950 && b.year > 1950) ? Math.abs(effectiveSeedYear - b.year) : 15;
        const aEraBucket = Math.floor(aYearDist / 10);
        const bEraBucket = Math.floor(bYearDist / 10);
        if (aEraBucket !== bEraBucket) return aEraBucket - bEraBucket;
        return (b.seedMatch?.score || 0) - (a.seedMatch?.score || 0);
      });

    while (finalQueue.length < count) {
      let added = null;
      if (effectiveEnableDiscovery && discoveryCache) {
        const cachedTopUp = pickCachedDiscovery(seedP.genres, 1, finalQueue.length + 1, 0.45, false);
        if (cachedTopUp && !usedIds.has(cachedTopUp.track.id)) {
          added = cachedTopUp.track;
        }
      }
      if (!added) {
        const fallbackNas = scoreCandidatesForSlot(finalQueue.length + 1, 1, 0.34);
        const pickedNas = softmaxPick(fallbackNas, 3, 0.08, deterministic);
        if (pickedNas && !usedIds.has(pickedNas.song.id)) {
          added = pickedNas.song;
        }
      }
      if (!added && softNasPool.length > 0) {
        const nextSoft = softNasPool.find((it) => !usedIds.has(it.song.id) && !usedSigs.has(it.sig));
        if (nextSoft) added = nextSoft.song;
      }
      if (!added && recyclableNasAreaPool.length > 0) {
        const rItem = recyclableNasAreaPool.find((it) => !usedIds.has(it.song.id) && !usedSigs.has(it.sig));
        if (rItem) added = rItem.song;
      }
      if (!added) break;
      finalQueue.push(added);
      usedIds.add(added.id);
      const aNorm = getPrimaryArtist(added.artist || '');
      const tNorm = normalizeTitleSig(added.title || '', added.artist || '', getPrimaryArtist, normalizeText);
      if (aNorm && tNorm) usedSigs.add(`${aNorm}:${tNorm}`);
    }
  }

  return finalQueue.slice(0, count);
}

module.exports = {
  generateMatrixQueue,
  computeProfileMaturity,
  computeMultiplicativeScore,
  DEFAULT_MIN_NAS_SCORE,
  BRIDGE_CLOSE_AFFINITY,
  BRIDGE_SCARCITY_THRESHOLD,
  DEFAULT_DRIFT_LIMIT_HOPS,
};
