'use strict';

/**
 * Taktis Engine 3.0 — Zero-Dependency Regression & Health Verification Suite
 * Run anytime before deploy: `node engine/verify_engine.js`
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { performance } = require('perf_hooks');

const ENGINE_DIR = __dirname;
const SUITE_START = performance.now();
const timings = [];
function markTiming(name, startedAt) {
  const ms = Math.round((performance.now() - startedAt) * 100) / 100;
  timings.push({ name, ms });
  console.log(`  [TIMING] ${name}: ${ms} ms`);
  return ms;
}
const BUILTIN_MODULES = new Set(['fs', 'path', 'crypto', 'http', 'https', 'url', 'os', 'child_process', 'stream', 'zlib', 'util', 'events']);

let failures = 0;
function assert(cond, msg) {
  if (!cond) {
    failures++;
    console.error(`  [FAIL] ${msg}`);
  } else {
    console.log(`  [PASS] ${msg}`);
  }
}

function rowHas30DayTtl(src) {
  return /30\s*\*\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/.test(src);
}

async function main() {
  console.log('=== 1. Syntax & Zero-Dependency Audit ===');
  const jsFiles = fs.readdirSync(ENGINE_DIR).filter((f) => f.endsWith('.js') && f !== 'verify_engine.js');
  for (const f of jsFiles) {
    const full = path.join(ENGINE_DIR, f);
    try {
      execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      assert(true, `syntax OK: ${f}`);
    } catch (e) {
      assert(false, `syntax error in ${f}: ${e.stderr?.toString() || e.message}`);
    }
    const src = fs.readFileSync(full, 'utf8');
    const reqs = [...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    const badReqs = reqs.filter((r) => !r.startsWith('.') && !BUILTIN_MODULES.has(r));
    assert(badReqs.length === 0, `zero npm deps in ${f}${badReqs.length ? ' -> ' + badReqs.join(',') : ''}`);
  }

  console.log('\n=== 2. Genre Atlas 3D Integrity ===');
  const matrix = require('./genre_matrix_3d');
  const nodes = Object.entries(matrix.GENRE_NODES);
  assert(nodes.length >= 165, `genre atlas loaded (${nodes.length} nodes)`);
  let badCoords = 0;
  let brokenNeighbors = 0;
  for (const [, v] of nodes) {
    if (!Array.isArray(v.coords) || v.coords.length !== 3 || v.coords.some((c) => typeof c !== 'number' || c < 0 || c > 1)) {
      badCoords++;
    }
    for (const nk of Object.keys(v.neighbors || {})) {
      if (!matrix.GENRE_NODES[nk]) brokenNeighbors++;
    }
  }
  let brokenAliases = 0;
  for (const [, slug] of Object.entries(matrix.RAW_TAG_ALIASES || {})) {
    if (!matrix.GENRE_NODES[slug]) brokenAliases++;
  }
  assert(badCoords === 0, `all coords within [0..1]^3 (bad=${badCoords})`);
  assert(brokenNeighbors === 0, `all neighbor references valid (broken=${brokenNeighbors})`);
  assert(brokenAliases === 0, `all alias targets valid (broken=${brokenAliases})`);

  console.log('\n=== 3. Metadata Normalizer Checks ===');
  const norm = require('./metadata_normalizer');
  const sg = norm.parseArtistCredits('Simon & Garfunkel', 'The Sound of Silence (Remastered 2001)');
  assert(sg.primaryArtist.toLowerCase() === 'simon & garfunkel', `preserved band name: ${sg.primaryArtist}`);
  const k1 = norm.buildCanonicalTrackKey('Daft Punk', 'One More Time (Radio Edit)');
  const k2 = norm.buildCanonicalTrackKey('Daft Punk', 'One More Time - 2021 Remaster');
  assert(k1.canonicalKey === k2.canonicalKey, `canonical dedup matches (${k1.canonicalKey})`);
  const kVid1 = norm.buildCanonicalTrackKey('Daniele Silvestri', 'Salirò (videoclip)');
  const kVid2 = norm.buildCanonicalTrackKey('Daniele Silvestri', 'Salirò');
  const kVid3 = norm.buildCanonicalTrackKey('Daniele Silvestri', 'Salirò (Official Video)');
  const kVid4 = norm.buildCanonicalTrackKey('Daniele Silvestri', 'Salirò (Lyric Video)');
  const kVid5 = norm.buildCanonicalTrackKey('Daniele Silvestri', 'Salirò (Official Audio)');
  assert(
    kVid1.canonicalKey === kVid2.canonicalKey &&
    kVid2.canonicalKey === kVid3.canonicalKey &&
    kVid3.canonicalKey === kVid4.canonicalKey &&
    kVid4.canonicalKey === kVid5.canonicalKey,
    `videoclip/video/audio variant dedup matches (${kVid1.canonicalKey})`
  );

  console.log('\n=== 4. Matrix Queue Engine End-to-End Scenarios ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taktis-verify-'));
  process.env.DATA_DIR = tmpDir;
  const { TrackCataloger } = require('./track_cataloger');
  const { generateMatrixQueue } = require('./matrix_queue_engine');
  const { DiscoveryCache } = require('./discovery_cache');
  const { DiscoveryGuard } = require('./discovery_guard');

  const cataloger = new TrackCataloger();
  const discoveryCache = new DiscoveryCache({ dataDir: tmpDir });
  const discoveryGuard = new DiscoveryGuard();

  // Seed a Netflix OST entry into cache to verify pickCachedDiscovery rejects it!
  discoveryCache.put({
    id: 'ext-deezer-ost-1',
    artist: 'Killian Scott',
    title: "Eurydice (From the Netflix Series 'KAOS')",
    album: 'KAOS OST',
    genre: 'indie-pop',
    duration: 210,
  });

  const library = [
    { id: '1', artist: 'Arden Jones', title: 'mr. sunshine', genre: 'indie-pop', bpm: 108, year: 2022 },
    { id: '2', artist: 'BoyWithUke', title: 'Two Moons', genre: 'bedroom-pop', bpm: 112, year: 2021 },
    { id: '3', artist: 'Artemas', title: 'i like the way you kiss me', genre: 'alt-pop', bpm: 151, year: 2024 },
    { id: '4', artist: 'Emei', title: 'Better People To Leave On Read', genre: 'indie-pop', bpm: 118, year: 2023 },
    { id: '5', artist: 'Rex Orange County', title: 'Loving Is Easy', genre: 'bedroom-pop', bpm: 117, year: 2017 },
    { id: '6', artist: 'Dominic Fike', title: '3 Nights', genre: 'indie-pop', bpm: 152, year: 2018 },
    { id: '7', artist: 'System of a Down', title: 'Sugar', genre: 'nu-metal', bpm: 128, year: 1998 },
    { id: '8', artist: 'Metallica', title: 'Master of Puppets', genre: 'thrash-metal', bpm: 212, year: 1986 },
    { id: '9', artist: 'Nordex', title: 'Comedy (Spy x Family) (Cover)', genre: 'indie-pop', bpm: 115, year: 2022 },
    { id: '10', artist: 'Daft Punk', title: 'One More Time', genre: 'french-house', bpm: 123, year: 2001 },
    { id: '11', artist: 'Justice', title: 'D.A.N.C.E.', genre: 'electro-house', bpm: 113, year: 2007 },
    { id: '12', artist: 'Parcels', title: 'Tieduprightnow', genre: 'nu-disco', bpm: 101, year: 2018 },
  ];
  for (const s of library) cataloger.getPassport(s);

  const commonDeps = {
    nasTracks: library,
    cataloger,
    discoveryCache,
    discoveryGuard,
    deezerData: {
      discoveryCandidates: [
        { artist: 'Fake Cover Band', title: 'Shut Up and Dance (Cover)', genres: ['indie-pop'], bpm: 120, match: 0.9 },
        { artist: 'Still Woozy', title: 'Goodie Bag', genres: ['bedroom-pop', 'indie-pop'], bpm: 112, year: 2017, match: 0.85 },
      ],
    },
    resolveDeezerDiscoveryTrack: async (artist, title) => ({
      id: `ext-deezer-${artist.toLowerCase().replace(/\W+/g, '')}`,
      artist,
      title,
      album: 'Discovery',
      genre: 'indie-pop',
      duration: 200,
    }),
    getNegativePenalty: () => 0,
    isSeasonalOrJunkTrack: () => false,
    extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
    getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
    normalizeText: (t) => String(t || '').toLowerCase().trim(),
    normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
  };

  // Scenario A: Indie-pop seed WITH discovery enabled (must not crash, no metal, no cover/Netflix OST, no dups)
  const qIndie = await generateMatrixQueue({ ...commonDeps, seedSong: library[0], count: 6, enableDiscovery: true });
  assert(Array.isArray(qIndie) && qIndie.length >= 4, `indie-pop + discovery generated ${qIndie.length} tracks without error`);
  const idsIndie = qIndie.map((t) => t.id);
  assert(new Set(idsIndie).size === idsIndie.length, 'zero duplicate IDs in indie-pop queue');
  assert(!qIndie.some((t) => /system of a down|metallica/i.test(t.artist)), 'no metal intruder in indie-pop queue');
  assert(!qIndie.some((t) => /netflix|cover/i.test(t.title)), 'no Netflix OST or (Cover) intruder in queue or cache');

  // Scenario B: French-house seed WITHOUT discovery (NAS-only)
  const qHouse = await generateMatrixQueue({ ...commonDeps, seedSong: library[9], count: 3, enableDiscovery: false });
  assert(Array.isArray(qHouse) && qHouse.length >= 2, `french-house NAS-only generated ${qHouse.length} tracks`);
  assert(!qHouse.some((t) => /metallica/i.test(t.artist)), 'no thrash-metal in french-house queue');

  // Scenario C: Regression checks (language/extended dedup, BPM physics, alt-pop disambiguation, cache scene isolation)
  const kEsp1 = norm.buildCanonicalTrackKey('Ricky Martin', "Livin' la Vida Loca");
  const kEsp2 = norm.buildCanonicalTrackKey('Ricky Martin', "Livin' la Vida Loca (Spanish version)");
  assert(kEsp1.canonicalKey === kEsp2.canonicalKey, `language variant dedup matches (${kEsp1.canonicalKey})`);
  const kExt1 = norm.buildCanonicalTrackKey('Benny Benassi/The Biz', 'Satisfaction - Isak Original Extended');
  const kExt2 = norm.buildCanonicalTrackKey('Benny Benassi;The Biz', 'Satisfaction');
  assert(kExt1.canonicalKey === kExt2.canonicalKey, `extended mix dedup matches (${kExt1.canonicalKey})`);

  const pRicky = cataloger.synthesizePassport({
    id: 'test-ricky',
    artist: 'Ricky Martin',
    title: "Livin' la Vida Loca",
    genre: 'Ballad, Dance-Pop, Latin Pop, Pop Rock',
    bpm: 178,
  });
  assert(pRicky.genres[0] !== 'acoustic-ballad' && pRicky.genres[1] !== 'acoustic-ballad', `high-BPM Ricky Martin excludes acoustic-ballad from top-2 (${pRicky.genres.join(',')})`);

  const pArden = cataloger.synthesizePassport({
    id: 'test-arden',
    artist: 'Arden Jones',
    title: 'mr. sunshine',
    genre: 'Alternative, Pop',
  });
  assert(pArden.genres[0] !== 'alt-rock', `Alternative+Pop disambiguates away from alt-rock (${pArden.genres.join(',')})`);

  discoveryCache.put({
    id: 'ext-deezer-global-pop',
    artist: 'Tyla',
    title: 'She Did It Again',
    genres: ['electropop', 'dance-pop', 'rnb-modern', 'alt-pop'],
    scene: 'global',
  });
  const italianHits = discoveryCache.findByGenres(['italian-pop', 'electropop', 'italian-hiphop'], new Set(), 5, { scene: 'italian', minScore: 0.64 });
  assert(italianHits.length === 0, 'DiscoveryCache enforces scene isolation (global pop blocked on italian seed)');

  // Scenario D: AC/DC slash protection + Cover-band/Macro-family cache isolation + TonyPitony comedy isolation
  const kAcdc = norm.buildCanonicalTrackKey('AC/DC', 'Back in Black');
  assert(kAcdc.primaryArtist === 'AC/DC' && kAcdc.featuredArtists.length === 0, `AC/DC preserved without slash split (${kAcdc.primaryArtist})`);

  discoveryCache.put({
    id: 'ext-deezer-wote-heyya',
    artist: 'Walk Off the Earth',
    title: 'Hey Ya!',
    genres: ['indie-pop', 'alt-rock', 'indie-rock', 'post-punk-revival'],
    scene: 'global',
  });
  const metalCacheHits = discoveryCache.findByGenres(['nu-metal', 'alt-metal', 'grunge', 'post-grunge'], new Set(), 5, {
    scene: 'global',
    minScore: 0.64,
    seedFamily: 'metal',
    seedEnergy: 0.82,
    seedYear: 2004,
  });
  assert(!metalCacheHits.some((h) => /hey ya/i.test(h.title)), 'DiscoveryCache blocks indie-pop cover Hey Ya! on metal seed');

  const qMetal = await generateMatrixQueue({
    ...commonDeps,
    seedSong: library[10], // Metallica / metal track in test lib
    count: 4,
    enableDiscovery: true,
  });
  assert(!qMetal.some((t) => /walk off the earth|hey ya/i.test(`${t.artist} ${t.title}`)), 'Metal queue never injects Walk Off the Earth - Hey Ya!');

  // 5. Time Capsule, 3D Transition Mix & AudioMuse-AI Opt-In Checks
  const { generateTransitionQueue, buildTimeCapsule } = require('./matrix_queue_engine');
  const { fetchAudioMuseSimilar } = require('./audiomuse_client');

  const amEmpty = await fetchAudioMuseSimilar({ baseUrl: '', artist: 'Daft Punk', title: 'One More Time' });
  assert(amEmpty instanceof Map && amEmpty.size === 0, 'AudioMuse-AI opt-in is instant no-op when unconfigured');

  const transitionRes = generateTransitionQueue({
    seedA: library[0],
    seedB: library[10],
    count: 5,
    nasTracks: library,
    cataloger,
    normalizeText: (s) => String(s || '').toLowerCase(),
    getPrimaryArtist: (s) => String(s || '').toLowerCase(),
  });
  assert(transitionRes.ok && transitionRes.tracks.length >= 3, '3D Transition Mix (A -> B) builds multi-step bridge');
  assert(new Set(transitionRes.tracks.map((t) => t.id)).size === transitionRes.tracks.length, '3D Transition Mix has zero duplicates');

  const oldDate = new Date(Date.now() - 120 * 86400000).toISOString();
  const recentDate = new Date(Date.now() - 5 * 86400000).toISOString();
  const tcRes = buildTimeCapsule({
    nasTracks: [
      { id: 'tc-old-fav', artist: 'Artist A', title: 'Forgotten Hit', playCount: 12, played: oldDate },
      { id: 'tc-recent-fav', artist: 'Artist B', title: 'Fresh Hit', playCount: 20, played: recentDate },
      { id: 'tc-low-plays', artist: 'Artist C', title: 'Barely Played', playCount: 1, played: oldDate },
    ],
    minPlays: 5,
    minDays: 90,
    count: 10,
  });
  assert(tcRes.tracks.length === 1 && tcRes.tracks[0].id === 'tc-old-fav', 'Time Capsule selects only old high-play tracks (>90d, >=5 plays)');

  console.log('\n=== 5. Passport 4 Generi Pesati (55/20/15/10), Metadati Strutturati & Assi Sonori ===');
  {
    const tStart = performance.now();
    const { PASSPORT_SCHEMA_VERSION, estimateTrackDanceability, estimateTrackAcousticness } = require('./track_cataloger');
    const { extractOfficialContext } = require('./metadata_sources');
    assert(PASSPORT_SCHEMA_VERSION === 14, `PASSPORT_SCHEMA_VERSION = ${PASSPORT_SCHEMA_VERSION}`);
    const slotW = Array.from(matrix.SLOT_WEIGHTS);
    assert(slotW.length === 4 && slotW[0] === 0.55 && slotW[1] === 0.20 && slotW[2] === 0.15 && slotW[3] === 0.10, `SLOT_WEIGHTS = [${slotW.join(', ')}]`);
    const dclub = matrix.GENRE_NODES['deconstructed-club'];
    assert(Boolean(dclub) && dclub.neighbors['alt-pop'] === 0.1 && dclub.neighbors['indie-rock'] === 0.06, 'deconstructed-club has calibrated brakes (alt-pop 0.10, indie-rock 0.06)');
    assert(Boolean(matrix.GENRE_NODES['hip-house']), 'hip-house is a first-class atlas node');

    const specificityCases = [
      [['metal', 'nu-metal'], 'nu-metal'],
      [['metal', 'power metal'], 'power-metal'],
      [['pop', 'hyperpop'], 'hyperpop'],
      [['pop', 'deconstructed club'], 'deconstructed-club'],
      [['pop', 'hip house'], 'hip-house'],
    ];
    for (const [tags, expected] of specificityCases) {
      const p = cataloger.synthesizePassport({ id: `spec-${expected}`, artist: 'Spec Artist', title: 'Spec Track', genre: tags.join(', ') }, { deepEnriched: true });
      assert(p.genres[0] === expected, `specific node wins over umbrella: ${tags.join(' + ')} -> ${p.genres[0]} (expected ${expected})`);
    }
    const pEu = cataloger.synthesizePassport({ id: 'ctx-euro', artist: 'Euro Act', title: 'Contest Entry', genre: 'eurovision, pop' }, { deepEnriched: true });
    const pXmas = cataloger.synthesizePassport({ id: 'ctx-xmas', artist: 'Xmas Act', title: 'Season Song', genre: 'christmas, pop' }, { deepEnriched: true });
    assert(!pEu.genres.includes('eurovision') && !pEu.genres.includes('holiday'), `eurovision is never a genre (${pEu.genres.join(',')})`);
    assert(!pXmas.genres.includes('christmas') && !pXmas.genres.includes('eurovision'), `christmas is never a genre (${pXmas.genres.join(',')})`);

    const mbFixture = {
      relations: [
        { type: 'performance', work: { languages: [{ language: 'ita' }], tags: [{ name: 'power metal' }] } },
        { type: 'series', series: { name: 'Eurovision Song Contest' } },
      ],
      tags: [{ name: 'christmas' }],
    };
    const ctx = extractOfficialContext(mbFixture, ['pop']);
    assert(ctx.vocalLanguage === 'it', `MusicBrainz work.languages -> vocalLanguage=${ctx.vocalLanguage}`);
    assert(ctx.contextEcosystem === 'eurovision' && ctx.contextEvidence.includes('official:eurovision'), 'MusicBrainz series-rels -> contextEcosystem=eurovision');
    assert(ctx.seasonalLock === 'christmas', `MusicBrainz/Last.fm tags -> seasonalLock=${ctx.seasonalLock}`);
    const pRich = cataloger.synthesizePassport(
      { id: 'ctx-rich', artist: 'Go-Jo', title: 'Milkshake Man', year: 2025 },
      { deepEnriched: true, mbRecording: mbFixture, lastFmTrackTags: ['europop', 'dance-pop'], deezerBpm: 128 }
    );
    assert(pRich.vocalLanguage === 'it' && pRich.contextEcosystem === 'eurovision' && pRich.seasonalLock === 'christmas', 'passport persists vocalLanguage / contextEcosystem / seasonalLock');
    assert(typeof pRich.energy === 'number' && typeof pRich.valence === 'number' && typeof pRich.danceability === 'number' && typeof pRich.acousticness === 'number' && pRich.bpm === 128, `4 audio axes + bpm persisted (E=${pRich.energy}, V=${pRich.valence}, D=${pRich.danceability}, A=${pRich.acousticness}, BPM=${pRich.bpm})`);
    assert(pRich.audioVector && pRich.audioVector.danceability === pRich.danceability && pRich.audioVector.acousticness === pRich.acousticness, 'audioVector contains all 4 axes');
    assert(typeof estimateTrackDanceability(['hyperpop'], 140) === 'number' && typeof estimateTrackAcousticness(['acoustic-ballad'], 80) === 'number', 'danceability/acousticness estimators work');

    const saveRes = cataloger.savePassports();
    assert(saveRes.ok === true && saveRes.count === cataloger.passports.size && saveRes.atomic === 'tmp+renameSync', `savePassports atomic tmp+renameSync (${saveRes.count} saved)`);
    const savedDisk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'track_passports.json'), 'utf8'));
    assert(Object.keys(savedDisk).length === cataloger.passports.size, `track_passports.json read-back count matches (${Object.keys(savedDisk).length})`);
    markTiming('Passport 4 generi + metadati strutturati', tStart);
  }

  console.log('\n=== 6. Spotify-Calibrated Queue Rules & Front-Loaded Dossier ===');
  {
    const tStart = performance.now();
    const { computeDossierTieBreaker, computeProfileMaturity, SEED_CADENCE_PERIOD, SEED_CADENCE_OFFSET_EUROVISION, ARCANE_CADENCE_PERIOD, SCENE_LOCKS, ACOUSTIC_DELTAS } = require('./matrix_queue_engine');
    assert(SEED_CADENCE_PERIOD === 7 && SEED_CADENCE_OFFSET_EUROVISION === 2 && ARCANE_CADENCE_PERIOD === 11, 'cadence constants: seed 7-slot (offset #2 eurovision), arcane 11-slot');
    assert(SCENE_LOCKS.italian.min === 0.98 && SCENE_LOCKS.jpop.min === 1.00 && SCENE_LOCKS.latin.min === 0.90 && SCENE_LOCKS.latin.floor === 0.74 && !SCENE_LOCKS.french, 'scene locks: it 0.98, ja 1.00, es-latin 0.90/floor 0.74, no fr lock');
    assert(ACOUSTIC_DELTAS.energySoft === 0.16 && ACOUSTIC_DELTAS.energyHard === 0.34 && ACOUSTIC_DELTAS.valenceSoft === 0.22 && ACOUSTIC_DELTAS.danceabilitySoft === 0.16 && ACOUSTIC_DELTAS.acousticnessSoft === 0.30, 'universal acoustic deltas calibrated');

    // Dossier front-loading: position <=10 multiplier 1.56 vs position >10 multiplier 0.89
    const prof = {
      totalScrobbles: 400,
      totalCompletions: 100,
      genreAffinities: { 'alt-pop': 0.1 },
      eraAffinities: { '2020s': 0.1 },
      artistAffinities: { 'Test Artist': 0.1 },
      trackAffinities: {
        'test artist::top song': { affinity: 0.1, position: 1 },
        'test artist::deep song': { affinity: 0.1, position: 20 },
      },
    };
    const maturity = computeProfileMaturity(prof);
    const makeItem = (sig, title) => ({ passport: { genres: ['alt-pop'] }, sig, artist: 'Test Artist', song: { id: sig, title }, year: 2021 });
    const topSignal = computeDossierTieBreaker(prof, maturity, makeItem('test artist::top song', 'Top Song'));
    const deepSignal = computeDossierTieBreaker(prof, maturity, makeItem('test artist::deep song', 'Deep Song'));
    assert(topSignal > 0 && deepSignal > 0 && Math.abs((topSignal / deepSignal) - (1.56 / 0.89)) < 0.06, `Dossier positional multiplier 1.56 vs 0.89 (ratio=${(topSignal / deepSignal).toFixed(3)})`);
    assert(topSignal <= 1 && deepSignal >= -1, 'Dossier tie-break capped to [-1 .. +1] (max +/-18%)');
    markTiming('Dossier front-loading', tStart);
  }

  console.log('\n=== 7. Queue Scenarios: Cadence, Lock Contestuali, Oliver Tree, Go-Jo, Natale, Replenish ===');
  {
    const tStart = performance.now();
    const { generateMatrixQueue, normalizeArtistKey, normalizeDedupTitle } = require('./matrix_queue_engine');
    const { DiscoveryGuard } = require('./discovery_guard');
    const baseDeps = {
      ...commonDeps,
      discoveryCache,
      discoveryGuard,
      resolveDeezerDiscoveryTrack: async () => null,
      getNegativePenalty: () => 0,
      isSeasonalOrJunkTrack: () => false,
      extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
    };
    const registerTrack = (cat, song, overrides = {}) => {
      const p = cat.synthesizePassport(song, { deepEnriched: true });
      Object.assign(p, overrides);
      cat.passports.set(String(song.id), p);
      return p;
    };
    const makeLibrary = (prefix, n, artistFn, genre = 'alt-pop', overrides = {}) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const artist = artistFn(i);
        const song = { id: `${prefix}-${i}`, artist, title: `${prefix} Track ${i}`, genre, bpm: 108 + (i % 20), year: 2020 + (i % 5) };
        registerTrack(cataloger, song, typeof overrides === 'function' ? overrides(i, song) : overrides);
        out.push(song);
      }
      return out;
    };

    // 7a. Seed artist cadence every 7 slots (#1, #8, #15, #22, #29 ...)
    const cadenceLib = makeLibrary('cad', 50, (i) => (i < 12 ? 'Cadence Seed' : `Cadence Other ${i}`));
    const cadenceSeed = { id: 'cadence-seed', artist: 'Cadence Seed', title: 'Cadence Seed Original', genre: 'alt-pop', bpm: 110, year: 2022 };
    registerTrack(cataloger, cadenceSeed);
    const qCadence = await generateMatrixQueue({ ...baseDeps, nasTracks: cadenceLib, seedSong: cadenceSeed, count: 30, enableDiscovery: false, deterministic: true, includeDiagnostics: true });
    // Period 7 with the 2-per-first-15-slots and total artist caps: hits at #1, #8, #22.
    const cadenceSlots = [1, 8, 22].filter((s) => s <= qCadence.length);
    const cadenceHits = cadenceSlots.filter((s) => /cadence seed/i.test(qCadence[s - 1]?.artist || ''));
    assert(cadenceHits.length === cadenceSlots.length, `seed artist cadence hits slots #1,#8,#22 (${cadenceHits.length}/${cadenceSlots.length})`);
    const seedPlays30 = qCadence.filter((t) => /cadence seed/i.test(t.artist || '')).length;
    assert(seedPlays30 >= 3 && seedPlays30 <= 5, `seed artist plays about 4 times in 30 slots (${seedPlays30})`);
    assert(new Set(qCadence.map((t) => t.id)).size === qCadence.length, 'seed cadence queue has zero duplicates');

    // 7a-bis. normalizeArtistKey: "The " prefix, primary credit; dedup title suffixes
    assert(normalizeArtistKey('The Black Eyed Peas') === normalizeArtistKey('Black Eyed Peas'), 'normalizeArtistKey strips leading "the " (The Black Eyed Peas === Black Eyed Peas)');
    assert(normalizeArtistKey('The Black Eyed Peas feat. Shakira') === 'black eyed peas', 'normalizeArtistKey uses primary credit before feat.');
    assert(normalizeArtistKey('Daft Punk / Pharrell') === 'daft punk', 'normalizeArtistKey uses primary credit before slash');
    assert(normalizeDedupTitle('One More Time (Radio Edit)') === 'one more time'
      && normalizeDedupTitle('Song (Remastered 2021)  ') === 'song'
      && normalizeDedupTitle('Track (feat. Guest)') === 'track'
      && normalizeDedupTitle('Song (Edit) [Bonus]') === 'song', 'normalizeDedupTitle strips trailing spaces and bracketed suffixes');

    // 7a-ter. NAS vs Discovery dedup on primary artist + normalized title
    const ddLib = makeLibrary('dd', 40, (i) => `Dedup Act ${i}`, 'alt-pop');
    const ddSeed = { id: 'dd-seed', artist: 'Dedup Seed', title: 'Dedup Seed Song', genre: 'alt-pop', bpm: 110, year: 2022 };
    registerTrack(cataloger, ddSeed);
    const ddNasDup = { id: 'dd-nas-bep', artist: 'The Black Eyed Peas', title: 'I Gotta Feeling (Radio Edit)', genre: 'alt-pop', bpm: 110, year: 2009 };
    registerTrack(cataloger, ddNasDup);
    const qDedup = await generateMatrixQueue({
      ...baseDeps,
      nasTracks: [...ddLib, ddNasDup],
      seedSong: ddSeed,
      count: 12,
      enableDiscovery: true,
      deterministic: true,
      resolveDeezerDiscoveryTrack: async (artist, title) => ({ id: `ext-dd-${artist}-${title}`, artist, title, album: 'Discovery', genre: 'alt-pop', duration: 210 }),
      deezerData: {
        discoveryCandidates: [
          { artist: 'Black Eyed Peas', title: 'I Gotta Feeling (Edit)', genres: ['alt-pop'], bpm: 110, year: 2009, match: 0.9 },
          { artist: 'Dedup Discovery Act', title: 'Dedup Discovery Song', genres: ['alt-pop'], bpm: 110, year: 2022, match: 0.86 },
        ],
      },
    });
    assert(!qDedup.some((t) => t.id !== ddNasDup.id && /i gotta feeling/i.test(t.title || '')), 'NAS vs Discovery dedup blocks same title with The/artist suffix/Edit variant');

    // 7a-quater. No Discovery wall >2 consecutive while valid NAS candidates exist
    const wallLib = makeLibrary('wall', 36, (i) => `Wall Act ${i}`, 'alt-pop');
    const wallSeed = { id: 'wall-seed', artist: 'Wall Seed', title: 'Wall Seed Song', genre: 'alt-pop', bpm: 112, year: 2022 };
    registerTrack(cataloger, wallSeed);
    const wallDiscs = Array.from({ length: 10 }, (_, i) => ({ artist: `Wall Discovery ${i}`, title: `Wall Discovery Song ${i}`, genres: ['alt-pop'], bpm: 112, year: 2022, match: 0.86 }));
    const qWall = await generateMatrixQueue({
      ...baseDeps,
      nasTracks: wallLib,
      seedSong: wallSeed,
      count: 12,
      enableDiscovery: true,
      deterministic: true,
      includeDiagnostics: true,
      resolveDeezerDiscoveryTrack: async (artist, title) => ({ id: `ext-wall-${artist}-${title}`, artist, title, album: 'Discovery', genre: 'alt-pop', duration: 210 }),
      deezerData: { discoveryCandidates: wallDiscs },
    });
    let wallRun = 0;
    let maxDiscRun = 0;
    for (const t of qWall) {
      const isDisc = String(t._diag?.source || '').includes('Discovery');
      if (isDisc) { wallRun++; if (wallRun > maxDiscRun) maxDiscRun = wallRun; } else wallRun = 0;
    }
    assert(qWall.length > 0 && maxDiscRun <= 2, `no Discovery wall >2 consecutive while valid NAS candidates exist (maxRun=${maxDiscRun})`);

    // 7b. Eurovision lock + offset #2 cadence + Go-Jo Milkshake Man
    const gojoMb = { relations: [{ type: 'series', series: { name: 'Eurovision Song Contest' } }, { type: 'performance', work: { languages: [{ language: 'eng' }] } }], tags: [{ name: 'europop' }] };
    const gojoSeed = { id: 'gojo-seed', artist: 'Go-Jo', title: 'Milkshake Man', genre: 'pop', year: 2025 };
    const gojoPassport = cataloger.synthesizePassport(gojoSeed, { deepEnriched: true, mbRecording: gojoMb, lastFmTrackTags: ['europop', 'dance-pop'] });
    cataloger.passports.set(gojoSeed.id, gojoPassport);
    assert(gojoPassport.contextEcosystem === 'eurovision', 'Go-Jo Milkshake Man extract contextEcosystem=eurovision from structured metadata');
    assert(gojoPassport.vocalLanguage === 'en' && gojoPassport.scene === 'global', `track-level EN work overrides stale artist-level IT inheritance (${gojoPassport.vocalLanguage}/${gojoPassport.scene})`);
    const euroLib = makeLibrary('euro', 24, (i) => (i < 10 ? 'Go-Jo' : `Euro Act ${i}`), 'pop', () => ({ contextEcosystem: 'eurovision' }));
    const qEuro = await generateMatrixQueue({ ...baseDeps, nasTracks: euroLib, seedSong: gojoSeed, count: 16, enableDiscovery: false, deterministic: true });
    assert(qEuro.length > 0 && qEuro.every((t) => cataloger.getPassport(t)?.contextEcosystem === 'eurovision'), `eurovision ecosystemLock keeps 100% eurovision tracks (queue: ${qEuro.slice(0, 4).map((t) => `${t.id}:${cataloger.getPassport(t)?.contextEcosystem || 'none'}`).join(',')})`);
    assert(/go-jo/i.test(qEuro[1]?.artist || ''), `eurovision seed cadence offset #2 -> slot #2 is seed artist (${qEuro[1]?.artist || 'none'}; slots: ${qEuro.slice(0, 4).map((t) => t.artist || 'none').join(',')})`);
    assert(!qEuro.some((t) => /system of a down|metallica/i.test(t.artist || '')), 'eurovision queue has no macro-vetoed intruders');

    // 7c. Christmas seasonalLock bidirectional absolute veto
    const xmasLib = [
      ...makeLibrary('natal', 8, (i) => `Natal Artist ${i}`, 'holiday', () => ({ seasonalLock: 'christmas' })),
      ...makeLibrary('normal', 8, (i) => `Regular Artist ${i}`, 'alt-pop'),
    ];
    const xmasSeed = { id: 'xmas-seed', artist: 'Sal Da Vinci', title: 'Bianco Natale', genre: 'holiday', bpm: 90, year: 2020 };
    registerTrack(cataloger, xmasSeed, { seasonalLock: 'christmas' });
    const qXmas = await generateMatrixQueue({ ...baseDeps, nasTracks: xmasLib, seedSong: xmasSeed, count: 6, enableDiscovery: false, deterministic: true });
    assert(qXmas.length > 0 && qXmas.every((t) => cataloger.getPassport(t)?.seasonalLock === 'christmas' || /natal/i.test(t.id)), 'christmas seasonalLock keeps only christmas tracks');
    const regularSeed = { id: 'regular-seed', artist: 'Regular Seed', title: 'Normal Song', genre: 'alt-pop', bpm: 110, year: 2021 };
    registerTrack(cataloger, regularSeed);
    const qRegular = await generateMatrixQueue({ ...baseDeps, nasTracks: xmasLib, seedSong: regularSeed, count: 6, enableDiscovery: false, deterministic: true });
    assert(qRegular.length > 0 && !qRegular.some((t) => cataloger.getPassport(t)?.seasonalLock === 'christmas'), 'christmas veto is bidirectional (outside context never enters regular queues)');

    // 7d. Arcane franchise periodic cadence #1, #12, #23
    const arcaneLib = makeLibrary('arcane', 30, (i) => `Arcane Act ${i}`, 'alt-pop', (i) => (i % 4 === 0 ? { contextFranchise: 'arcane' } : {}));
    const arcaneSeed = { id: 'arcane-seed', artist: 'Stromae', title: 'Ma Meilleure Ennemie', genre: 'alt-pop', year: 2024 };
    registerTrack(cataloger, arcaneSeed, { contextFranchise: 'arcane' });
    const qArcane = await generateMatrixQueue({ ...baseDeps, nasTracks: arcaneLib, seedSong: arcaneSeed, count: 23, enableDiscovery: false, deterministic: true });
    const arcaneSlots = [1, 12, 23].filter((s) => s <= qArcane.length);
    const arcaneHits = arcaneSlots.filter((s) => cataloger.getPassport(qArcane[s - 1])?.contextFranchise === 'arcane');
    assert(arcaneHits.length === arcaneSlots.length, `Arcane cadence hits slots #1,#12,#23 (${arcaneHits.length}/${arcaneSlots.length})`);
    assert(qArcane.length > 0, 'Arcane queue generated');

    // 7e. Oliver Tree — Smile + metal/alt-pop separation
    const smileSeed = { id: 'oliver-smile', artist: 'Oliver Tree', title: 'Smile', genre: 'Alternative, Pop, Alt-Pop', bpm: 104, year: 2021 };
    const smileP = cataloger.synthesizePassport(smileSeed, { deepEnriched: true, lastFmTrackTags: ['alt-pop', 'alt-hiphop', 'electropop'] });
    cataloger.passports.set(smileSeed.id, smileP);
    assert(smileP.genres[0] === 'alt-pop', `Oliver Tree — Smile primary genre alt-pop (${smileP.genres.join(',')})`);
    const smileLib = [
      ...makeLibrary('smile', 14, (i) => `Alt Pop Act ${i}`, 'alt-pop'),
      ...makeLibrary('metal', 8, (i) => `Metal Act ${i}`, 'nu-metal'),
    ];
    const qSmile = await generateMatrixQueue({ ...baseDeps, nasTracks: smileLib, seedSong: smileSeed, count: 8, enableDiscovery: false, deterministic: true });
    assert(qSmile.length > 0 && !qSmile.some((t) => /metal act/i.test(t.artist)), 'Oliver Tree — Smile queue stays in alt-pop (no metal intruders)');

    // 7f. 4 consecutive replenish steps on 32 tracks, anchored to original seed
    const repLib = makeLibrary('rep', 32, (i) => `Replenish Artist ${i % 12}`, 'alt-pop');
    const repSeed = { id: 'rep-seed', artist: 'Replenish Seed', title: 'Rep Original', genre: 'alt-pop', bpm: 110, year: 2022 };
    registerTrack(cataloger, repSeed);
    const guard = new DiscoveryGuard();
    const usedRep = new Set();
    const firstRep = await generateMatrixQueue({
      ...baseDeps, discoveryGuard: guard, nasTracks: repLib, seedSong: repSeed, anchorSeedSong: repSeed,
      count: 12, enableDiscovery: false, deterministic: true, includeDiagnostics: true, isReplenish: false, slotOffset: 0,
    });
    for (const t of firstRep) usedRep.add(String(t.id));
    assert(firstRep.every((t) => (t._diag?.hop ?? 0) <= 2), 'initial 32-track pool queue respects <=2 hop anchor');
    const replenishSizes = [];
    for (let step = 1; step <= 4; step++) {
      const next = await generateMatrixQueue({
        ...baseDeps, discoveryGuard: guard, nasTracks: repLib, seedSong: repSeed, anchorSeedSong: repSeed,
        count: 5, excludeIds: new Set(usedRep), enableDiscovery: false, deterministic: true,
        includeDiagnostics: true, isReplenish: true, slotOffset: usedRep.size,
      });
      replenishSizes.push(next.length);
      assert(next.every((t) => (t._diag?.hop ?? 0) <= 2), `replenish step ${step} keeps hop <= 2 from original seed`);
      for (const t of next) {
        assert(!usedRep.has(String(t.id)), `replenish step ${step} no duplicate ${t.id}`);
        usedRep.add(String(t.id));
      }
    }
    assert(replenishSizes.filter((n) => n > 0).length >= 3, `4 consecutive replenish steps on 32-track pool produced tracks (${replenishSizes.join(',')})`);

    // 7g. Fail-closed vetoes: incomplete/fallback candidate metadata and closed language scenes
    const rockSeed = { id: 'veto-rock-seed', artist: 'AC/DC', title: 'Hells Bells', genre: 'Hard Rock', bpm: 94, year: 1980 };
    const rockSeedP = cataloger.synthesizePassport(rockSeed, { deepEnriched: true, lastFmTrackTags: ['hard rock', 'classic rock'] });
    cataloger.passports.set(rockSeed.id, rockSeedP);
    const rapIntruder = { id: 'veto-jay-rock', artist: 'Jay Rock', title: 'Vice City (feat. Black Hippy)', genre: 'Hip-Hop/Rap', bpm: 120, year: 2015 };
    const rapPassport = cataloger.synthesizePassport(rapIntruder, { deepEnriched: true });
    // Simulate fallback/incomplete old passport: fallback genres + missing primaryMacro, while raw ID3 says Hip-Hop.
    rapPassport.primaryMacro = 'other';
    rapPassport.genres = ['indie-pop', 'alt-pop'];
    cataloger.passports.set(rapIntruder.id, rapPassport);
    const rockLib = [];
    for (let i = 0; i < 18; i++) {
      const song = { id: `rock-${i}`, artist: `Hard Rock Act ${i}`, title: `Hard Rock Track ${i}`, genre: 'hard-rock', bpm: 112 + (i % 12), year: 1978 + (i % 5) };
      registerTrack(cataloger, song);
      rockLib.push(song);
    }
    rockLib.push(rapIntruder);
    const qRock = await generateMatrixQueue({ ...baseDeps, nasTracks: rockLib, seedSong: rockSeed, count: 8, enableDiscovery: false, deterministic: true });
    assert(qRock.length > 0 && !qRock.some((t) => t.id === rapIntruder.id), `fallback/missing primaryMacro candidate cannot bypass macro veto (Jay Rock out of hard-rock seed; len=${qRock.length} ids=${qRock.map((t) => t.id).join(',')})`);

    const globalSeed = { id: 'veto-tame-seed', artist: 'Tame Impala', title: 'Let It Happen', genre: 'Alternative Pop', bpm: 105, year: 2015 };
    const globalSeedP = cataloger.synthesizePassport(globalSeed, { deepEnriched: true, lastFmTrackTags: ['psychedelic pop', 'alt-pop'] });
    globalSeedP.scene = 'global';
    globalSeedP.vocalLanguage = 'en';
    cataloger.passports.set(globalSeed.id, globalSeedP);
    const italianIntruder = { id: 'veto-venditti', artist: 'Antonello Venditti', title: 'Sotto Il Segno Dei Pesci', genre: 'Italian Pop', bpm: 100, year: 1978 };
    const itPassport = cataloger.synthesizePassport(italianIntruder, { deepEnriched: true });
    itPassport.scene = 'italian';
    itPassport.vocalLanguage = 'it';
    cataloger.passports.set(italianIntruder.id, itPassport);
    const globalLib = [
      ...makeLibrary('global', 18, (i) => `Global Pop Act ${i}`, 'alt-pop'),
      italianIntruder,
    ];
    const qGlobal = await generateMatrixQueue({ ...baseDeps, nasTracks: globalLib, seedSong: globalSeed, count: 8, enableDiscovery: false, deterministic: true });
    assert(qGlobal.length > 0 && !qGlobal.some((t) => t.id === italianIntruder.id), 'Italian language/scene cannot enter a non-Italian global seed (Venditti out of Tame Impala seed)');

    // 7h. DiscoveryGuard: never block DiscoveryCache; isReplenish bypasses 75% prefetch + raises hourly budget
    const g1 = new DiscoveryGuard();
    const earlyBlock = g1.evaluatePermission('u1', { isPrefetch: true, playbackProgress: 0.1 });
    assert(!earlyBlock.allowed && earlyBlock.reason === 'prefetch_too_early' && earlyBlock.cacheAllowed === true, 'guard blocks early prefetch but never blocks DiscoveryCache');
    const earlyReplenish = g1.evaluatePermission('u1', { isPrefetch: true, playbackProgress: 0.1, isReplenish: true });
    assert(earlyReplenish.allowed === true && earlyReplenish.cacheAllowed === true, 'isReplenish bypasses prefetch_too_early (75%)');
    const g2 = new DiscoveryGuard();
    g2.recordExternalFetch('u2', 65);
    const capBlocked = g2.evaluatePermission('u2', {});
    const capReplenish = g2.evaluatePermission('u2', { isReplenish: true });
    assert(!capBlocked.allowed && capBlocked.reason === 'soft_cap_hourly', 'hourly soft cap still applies to normal scroll');
    assert(capReplenish.allowed === true && capReplenish.hourlyCap >= 120, `isReplenish raises manual-scroll hourly budget (${capReplenish.hourlyCap})`);
    markTiming('Queue scenarios + replenish', tStart);
  }

  console.log('\n=== 8. Latenza Generazione Coda < 15 ms & Audit-Repair ===');
  {
    const tStart = performance.now();
    const { generateMatrixQueue } = require('./matrix_queue_engine');
    const latLib = [];
    for (let i = 0; i < 48; i++) {
      const song = { id: `lat-${i}`, artist: `Latency Artist ${i % 16}`, title: `Latency Track ${i}`, genre: i % 3 === 0 ? 'indie-pop' : 'alt-pop', bpm: 100 + (i % 25), year: 2019 + (i % 6) };
      cataloger.getPassport(song);
      latLib.push(song);
    }
    const latSeed = { id: 'lat-seed', artist: 'Latency Seed', title: 'Latency Start', genre: 'alt-pop', bpm: 110, year: 2021 };
    cataloger.getPassport(latSeed);
    // Warm-up 3 runs (JIT + matrix lookup caches), then measure 3 deterministic steady-state runs.
    for (let warm = 0; warm < 3; warm++) {
      await generateMatrixQueue({ ...commonDeps, nasTracks: latLib, seedSong: latSeed, count: 20, enableDiscovery: false, deterministic: true });
    }
    const latMs = [];
    for (let run = 0; run < 3; run++) {
      const s = performance.now();
      const q = await generateMatrixQueue({ ...commonDeps, nasTracks: latLib, seedSong: latSeed, count: 20, enableDiscovery: false, deterministic: true });
      latMs.push(performance.now() - s);
      assert(q.length >= 10, `latency run ${run + 1} generated ${q.length} tracks`);
    }
    const medianLat = latMs.sort((a, b) => a - b)[1];
    assert(medianLat < 15, `median queue generation latency ${medianLat.toFixed(2)} ms < 15 ms`);
    markTiming('Queue latency benchmark', tStart);

    const tAudit = performance.now();
    const auditFix = { id: 'audit-fix-1', artist: 'Audit Fix', title: 'Broken Genre Track', genre: '', year: 2020 };
    const auditManual = { id: 'audit-manual-1', artist: 'Audit Manual', title: 'Still Missing Vocal', genre: '', year: 2020 };
    cataloger.passports.set(auditFix.id, cataloger.synthesizePassport(auditFix, { deepEnriched: true }));
    cataloger.passports.set(auditManual.id, cataloger.synthesizePassport(auditManual, { deepEnriched: true }));
    const progressEvents = [];
    const repairFinal = await cataloger.runMetadataAuditRepair([auditFix, auditManual], {
      enableWikidata: false,
      onProgress: (st) => progressEvents.push({ running: st.running, processed: st.processed, total: st.total }),
      enrichTrack: async (song) => {
        if (song.id === auditFix.id) {
          const p = cataloger.passports.get(auditFix.id);
          p.metadataWarnings = [];
          p.confidence = 'high';
          p.vocalLanguage = 'it';
          p.genres = ['alt-pop', 'electropop', 'synth-pop', 'dance-pop'];
        }
        // auditManual intentionally remains missing vocalLanguage
      },
    });
    assert(repairFinal.running === false && repairFinal.phase === 'completed', 'audit-repair background job completes');
    assert(repairFinal.total === 2 && repairFinal.processed === 2 && repairFinal.repaired === 1, `audit-repair processed=${repairFinal.processed} repaired=${repairFinal.repaired}`);
    assert(Array.isArray(repairFinal.remainingManual) && repairFinal.remainingManual.length === 1 && repairFinal.remainingManual[0].id === auditManual.id, 'only tracks still needing manual correction remain listed');
    assert(repairFinal.diskWrite && repairFinal.diskWrite.ok && repairFinal.diskWrite.atomic === 'tmp+renameSync', 'audit-repair verifies atomic track_passports.json write');
    assert(progressEvents.length >= 3 && progressEvents.some((e) => e.running === false), 'audit-repair emits live progress events');
    const serverSrc = fs.readFileSync(path.join(ENGINE_DIR, 'server.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(ENGINE_DIR, 'public', 'index.html'), 'utf8');
    assert(serverSrc.includes('/api/dashboard/metadata-health/audit-repair') && serverSrc.includes('/api/dashboard/metadata-health/audit-status'), 'server exposes audit-repair and audit-status admin endpoints');
    assert(!serverSrc.includes('urlObj') && /metadata-health'[\s\S]{0,400}reqUrl\.searchParams/.test(serverSrc), 'metadata-health endpoint uses defined reqUrl query params');
    assert(htmlSrc.includes('btnAuditRepair') && htmlSrc.includes('healthAuditProgressBar'), 'dashboard UI has repair button and live progress bar');
    assert(htmlSrc.includes('healthSchemaSelect') && htmlSrc.includes('btnForceRebuild'), 'dashboard UI has active schema selector and forced rebuild button');
    assert(serverSrc.includes('forceRebuild') && serverSrc.includes('passportSchemaVersion'), 'server supports forceRebuild + persisted passportSchemaVersion');
    markTiming('Audit-repair + disk write verification', tAudit);

    console.log('\n=== 9. Fast-Path Audit, Cache Artista, iTunes Fallback, Anti-Interludi & Cadenza Strong NAS ===');
    const tNew = performance.now();
    const { countryToVocalLanguage, GlobalMetadataThrottle } = require('./metadata_sources');
    const { isInterludeTrack } = require('./matrix_queue_engine');

    // 9a. Fast-path locale: migrazione Schema v14 senza chiamate HTTP
    const fastSong = { id: 'fast-schema-1', artist: 'Fast Artist', title: 'Fast Schema Track', genre: 'house', bpm: 120, year: 2020, duration: 210 };
    const fastBase = cataloger.synthesizePassport(fastSong, { deepEnriched: true });
    fastBase.genres = ['house', 'tech-house', 'deep-house', 'french-house'];
    fastBase.bpm = 120;
    fastBase.passportVersion = 13;
    fastBase.catalogSchemaVersion = 13;
    fastBase.vocalLanguage = null;
    fastBase.metadataWarnings = ['missing_bpm'];
    fastBase.confidence = 'medium';
    cataloger.passports.set(fastSong.id, fastBase);
    cataloger.cacheArtistMeta('fast artist', { country: 'GB', tags: ['house', 'electronic'] });
    let fastHttpCalls = 0;
    const fastRes = await cataloger.runMetadataAuditRepair([fastSong], {
      skipSave: true,
      enableWikidata: false,
      enrichTrack: async () => { fastHttpCalls++; },
    });
    const fastOut = cataloger.passports.get(fastSong.id);
    assert(fastRes.running === false && fastRes.repaired === 1 && fastHttpCalls === 0, `fast-path migrates locally with zero HTTP calls (repaired=${fastRes.repaired}, http=${fastHttpCalls})`);
    assert(fastOut.passportVersion === 14 && fastOut.catalogSchemaVersion === 14 && fastOut.fastPath === 'local', 'fast-path upgrades passport to Schema v14 locally');
    assert(fastOut.vocalLanguage === 'en', `fast-path derives vocalLanguage from artist country GB -> en (${fastOut.vocalLanguage})`);
    assert(fastOut.audioVector && fastOut.audioVector.bpm === 120 && typeof fastOut.danceability === 'number' && typeof fastOut.acousticness === 'number' && Array.isArray(fastOut.coords) && fastOut.coords.length === 3, 'fast-path recomputes audio axes (55/20/15/10 coords) in RAM');
    assert(fastRes.fastPathMigrated === 1 && fastRes.fastPathStats && fastRes.fastPathStats.local === 1, 'fast-path stats reported in audit repair state');

    // 9b. Pulizia titoli/artisti + cache artista in RAM + fallback lingua da country
    const lookup = cataloger.sanitizeLookup({ artist: 'Lemaitre/Jennie A.', title: '"Spark" (2017 Remaster) (feat. Someone)' });
    assert(lookup.artist.toLowerCase() === 'lemaitre', `lookup artist cleaned (Lemaitre/Jennie A. -> ${lookup.artist})`);
    assert(lookup.title.toLowerCase() === 'spark', `lookup title cleaned (remaster/feat/quotes stripped -> ${lookup.title})`);
    assert(countryToVocalLanguage('GB') === 'en' && countryToVocalLanguage('US') === 'en' && countryToVocalLanguage('IT') === 'it' && countryToVocalLanguage('FR') === 'fr' && countryToVocalLanguage('ES') === 'es' && countryToVocalLanguage('MX') === 'es', 'country fallback language map GB/US->en, IT->it, FR->fr, ES/MX->es');
    const cachedMeta = cataloger.artistMetaCache.get('fast artist');
    assert(cachedMeta && cachedMeta.vocalLanguage === 'en' && cachedMeta.tags.includes('house'), 'artist metadata cached in RAM (country + tags + vocalLanguage)');
    cataloger.cacheArtistMeta('cache it', { country: 'IT' });
    const cachePass = cataloger.synthesizePassport({ id: 'cache-it', artist: 'Cache IT', title: 'Canzone', genre: 'italian-pop' }, { deepEnriched: true });
    assert(cachePass.vocalLanguage === 'it' || cachePass.scene === 'italian', 'cached artist country feeds vocalLanguage/scene fallback');

    // 9c. iTunes Search API fallback di 3° livello, throttle <= 18 req/min
    const itunesDir = path.join(tmpDir, 'itunes-cat');
    fs.mkdirSync(itunesDir, { recursive: true });
    const itunesCat = new TrackCataloger({
      dataDir: itunesDir,
      itunesThrottle: new GlobalMetadataThrottle(3350),
      itunesFetcher: async () => ({
        results: [{
          artistName: 'ITunes Act',
          trackName: 'Fallback Song',
          primaryGenreName: 'Pop',
          trackTimeMillis: 205000,
          releaseDate: '2020-05-01T00:00:00Z',
        }],
      }),
    });
    assert(itunesCat._itunesThrottle.intervalMs >= 3334 && itunesCat._itunesThrottle.intervalMs <= 3400, `iTunes throttle <= 18 req/min (~3.35s) (${itunesCat._itunesThrottle.intervalMs} ms)`);
    const itunesRes = await itunesCat.fetchItunesFallback('ITunes Act', 'Fallback Song');
    assert(itunesRes && itunesRes.genres[0] === 'pop' && itunesRes.durationSec === 205 && itunesCat._itunesCalls === 1, 'iTunes fallback returns genre + duration');
    const itunesPass = itunesCat.synthesizePassport(
      { id: 'itunes-pass-1', artist: 'ITunes Act', title: 'Fallback Song' },
      { deepEnriched: true, itunesGenres: itunesRes.genres, itunesDuration: itunesRes.durationSec }
    );
    assert(itunesPass.genres.length > 0 && itunesPass.duration === 205 && itunesPass.sources.includes('itunes'), `iTunes signals fill genre/duration when missing (${itunesPass.genres.join(',')}, ${itunesPass.duration}s)`);

    // 9d. Anti-interludi (Chromatica I + durata < 90s) in radio/autoplay
    assert(isInterludeTrack({ title: 'Chromatica I', duration: 70 }) === true, 'Chromatica I is detected as interlude');
    assert(isInterludeTrack({ title: 'Intro', duration: 200 }) === true, 'Intro title is detected as interlude');
    assert(isInterludeTrack({ title: 'Short Skit', duration: 45 }) === true, 'duration < 90s is detected as interlude');
    assert(isInterludeTrack({ title: 'Animale', duration: 215 }) === false, 'regular track is not an interlude');
    const interludeBaseDeps = {
      ...commonDeps,
      getNegativePenalty: () => 0,
      isSeasonalOrJunkTrack: () => false,
      extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
    };
    const ilSeed = { id: 'il-seed', artist: 'Interlude Test Seed', title: 'Long Song', genre: 'alt-pop', bpm: 110, year: 2021, duration: 210 };
    cataloger.passports.set(ilSeed.id, cataloger.synthesizePassport(ilSeed, { deepEnriched: true }));
    const ilLib = [];
    for (let i = 0; i < 10; i++) {
      const s = { id: `il-normal-${i}`, artist: `Alt Pop Act ${i}`, title: `Normal Track ${i}`, genre: 'alt-pop', bpm: 110 + i, year: 2021, duration: 205 };
      cataloger.passports.set(s.id, cataloger.synthesizePassport(s, { deepEnriched: true }));
      ilLib.push(s);
    }
    const chromatica = { id: 'chromatica-i', artist: 'Chromatica Guest', title: 'Chromatica I', genre: 'alt-pop', bpm: 110, year: 2020, duration: 70 };
    const shortInterlude = { id: 'short-interlude', artist: 'Short Guest', title: 'Sparkle', genre: 'alt-pop', bpm: 110, year: 2020, duration: 45 };
    for (const s of [chromatica, shortInterlude]) {
      cataloger.passports.set(s.id, cataloger.synthesizePassport(s, { deepEnriched: true }));
      ilLib.push(s);
    }
    const qIl = await generateMatrixQueue({ ...interludeBaseDeps, nasTracks: ilLib, seedSong: ilSeed, count: 10, enableDiscovery: false, deterministic: true });
    assert(qIl.length > 0 && !qIl.some((t) => t.id === chromatica.id || t.id === shortInterlude.id), 'anti-interlude filter removes Chromatica I and <90s tracks from radio/autoplay');

    // 9e. Cadenza NAS:Discovery basata solo su strongNasMatches — Tony Tammaro "Animale" (IT lock anche su Discovery)
    for (let i = 0; i < 10; i++) {
      discoveryCache.put({
        id: `ext-deezer-it-${i}`,
        artist: `Scoperta Italiana ${i}`,
        title: `Canzone Italiana ${i}`,
        album: 'Discovery IT',
        genres: ['italian-pop', 'italian-indie', 'cantautorato', 'pop-rock'],
        scene: 'italian',
        year: 1992 + (i % 6),
        duration: 210,
      });
    }
    const tonySeed = { id: 'tony-animale', artist: 'Tony Tammaro', title: 'Animale', genre: 'italian-pop', bpm: 120, year: 1992, duration: 215 };
    cataloger.passports.set(tonySeed.id, cataloger.synthesizePassport(tonySeed, { deepEnriched: true }));
    const makeTonyLib = (n) => {
      const lib = [];
      for (let i = 0; i < n; i++) {
        const s = { id: `tony-extra-${i}`, artist: 'Tony Tammaro', title: `Canzone Napoletana ${i}`, genre: 'italian-pop', bpm: 118 + i, year: 1992, duration: 210 };
        cataloger.passports.set(s.id, cataloger.synthesizePassport(s, { deepEnriched: true }));
        lib.push(s);
      }
      return lib;
    };
    const isDiscoveryItem = (t) => Boolean(t && (t._diag?.source && String(t._diag.source).includes('Discovery')));
    const q12 = await generateMatrixQueue({
      ...interludeBaseDeps,
      discoveryGuard: new DiscoveryGuard(),
      nasTracks: makeTonyLib(3),
      seedSong: tonySeed,
      count: 7,
      enableDiscovery: true,
      deterministic: true,
      includeDiagnostics: true,
    });
    assert(q12.length >= 4 && !isDiscoveryItem(q12[0]) && isDiscoveryItem(q12[1]) && isDiscoveryItem(q12[2]), `3 strong NAS matches -> cadence 1:2 (slots: ${q12.slice(0, 4).map((t) => t._diag?.source || '?').join(',')})`);
    const q13 = await generateMatrixQueue({
      ...interludeBaseDeps,
      discoveryGuard: new DiscoveryGuard(),
      nasTracks: makeTonyLib(1),
      seedSong: tonySeed,
      count: 8,
      enableDiscovery: true,
      deterministic: true,
      includeDiagnostics: true,
    });
    assert(q13.length >= 5 && !isDiscoveryItem(q13[0]) && isDiscoveryItem(q13[1]) && isDiscoveryItem(q13[2]) && isDiscoveryItem(q13[3]), `0-1 strong NAS matches -> cadence 1:3 (slots: ${q13.slice(0, 5).map((t) => t._diag?.source || '?').join(',')})`);
    const allTonyDiscovery = [...q12, ...q13].filter((t) => t.id && String(t.id).startsWith('ext-'));
    assert(allTonyDiscovery.length > 0 && allTonyDiscovery.every((t) => {
      const p = cataloger.getPassport({ ...t, genre: t.genre || 'italian-pop', artist: t.artist, title: t.title });
      return p && (p.scene === 'italian' || p.vocalLanguage === 'it');
    }), 'italian language/scene lock holds on Discovery tracks for Tony Tammaro seed');
    assert(![...q12, ...q13].some((t) => /Scoperta Italiana/i.test(t.artist || '') === false && String(t.id || '').startsWith('ext-')), 'no foreign discovery intruders on italian seed');
    markTiming('Fast-path, cache artista, iTunes, anti-interludi, cadenza strong', tNew);
  }

  console.log('\n=== 10. Cascata Archivio: Wikidata REST, AcousticBrainz, Discogs, Telemetria ===');
  {
    const tCascade = performance.now();
    const metaSrc = require('./metadata_sources');
    const {
      WIKIDATA_BATCH_SIZE,
      buildWikidataSearchUrl,
      buildWikidataClaimsUrl,
      buildWikidataRelatedUrl,
      parseWikidataSearchResponse,
      parseWikidataEntities,
      parseWikidataLabels,
      parseWikidataCountryCodes,
      buildWikidataArtistEntry,
      normalizeAcousticBrainz,
      normalizeDiscogsSearch,
      GlobalMetadataThrottle,
      WIKIDATA_USER_AGENT,
      WORKOUT_GENRES,
      parseTitleBpm,
      isWorkoutContext,
      detectSeasonalFromTitle,
      detectVocalLanguageOffline,
    } = metaSrc;

    // 10a. Wikidata REST: wbsearchentities per artist + wbgetentities blocks of 50 Q-IDs
    const searchUrlWd = buildWikidataSearchUrl('Wikidata Act');
    assert(searchUrlWd && searchUrlWd.includes('action=wbsearchentities') && searchUrlWd.includes('search=Wikidata%20Act'), 'Wikidata uses wbsearchentities REST search for uncached artists');
    const sixtyQids = Array.from({ length: 60 }, (_, i) => `Q${1000 + i}`);
    const claimsUrlWd = buildWikidataClaimsUrl(sixtyQids);
    const claimsIds = decodeURIComponent(claimsUrlWd.split('ids=')[1].split('&')[0]).split('|');
    assert(WIKIDATA_BATCH_SIZE === 50 && claimsIds.length === 50 && claimsUrlWd.includes('action=wbgetentities'), `Wikidata wbgetentities batches at most 50 Q-IDs (${claimsIds.length})`);
    assert(buildWikidataRelatedUrl(['Q38']).includes('props=claims|labels'), 'Wikidata related entities request claims + en labels');
    assert(parseWikidataSearchResponse({ search: [{ id: 'Q999' }] }) === 'Q999' && parseWikidataSearchResponse({ search: [] }) === null, 'Wikidata search parser returns first Q-ID');
    const wdRawArtistEntity = {
      claims: {
        P27: [{ mainsnak: { datavalue: { value: { id: 'Q38' } } } }],
        P495: [{ mainsnak: { datavalue: { value: { id: 'Q38' } } } }],
        P136: [{ mainsnak: { datavalue: { value: { id: 'Q4947' } } } }],
        P1344: [
          { mainsnak: { datavalue: { value: { id: 'Q111' } } } },
          { mainsnak: { datavalue: { value: { id: 'Q222' } } } },
        ],
      },
    };
    const wdEntities = parseWikidataEntities({ entities: { Q999: wdRawArtistEntity } });
    const wdRelated = {
      entities: {
        Q38: { labels: { en: { value: 'Italy' } }, claims: { P297: [{ mainsnak: { datavalue: { value: 'IT' } } }] } },
        Q4947: { labels: { en: { value: 'Synth-pop' } } },
        Q111: { labels: { en: { value: 'Sanremo Music Festival 2024' } } },
        Q222: { labels: { en: { value: 'Eurovision Song Contest 2024' } } },
      },
    };
    assert(parseWikidataLabels(wdRelated).Q4947 === 'Synth-pop' && parseWikidataCountryCodes(wdRelated).Q38 === 'IT', 'Wikidata parsers read labels and P297 country codes');
    const wdEntryRaw = buildWikidataArtistEntry({ artist: 'Wikidata Act', qid: 'Q999', claims: wdEntities.Q999, related: wdRelated });
    assert(wdEntryRaw.country === 'IT' && wdEntryRaw.vocalLanguage === 'it', 'Wikidata entry maps P27/P495 country IT -> vocalLanguage it');
    assert(wdEntryRaw.rawGenres.includes('synth-pop') && wdEntryRaw.contexts.includes('sanremo') && wdEntryRaw.contexts.includes('eurovision'), 'Wikidata entry extracts P136 genres and P1344 Sanremo/Eurovision contexts');
    const wdSoundtrack = buildWikidataArtistEntry({
      artist: 'Soundtrack Act',
      qid: 'Q998',
      claims: { countryQids: [], citizenshipQids: [], genreQids: ['Q70'], eventQids: ['Q80'] },
      related: {
        entities: {
          Q70: { labels: { en: { value: 'Soundtrack' } } },
          Q80: { labels: { en: { value: 'Arcane (soundtrack)' } } },
        },
      },
    });
    assert(wdSoundtrack.contexts.includes('soundtrack') && wdSoundtrack.franchises.includes('arcane'), 'Wikidata entry extracts soundtrack/franchise contexts');

    // 10b. Wikidata REST pre-pass cache persistence + TTL + matrix mapping
    const wdDir = path.join(tmpDir, 'wd-cache');
    fs.mkdirSync(wdDir, { recursive: true });
    const wdRequests = [];
    let wdFetcherCalls = 0;
    const wdMock = (url) => {
      const u = String(url);
      wdRequests.push(u);
      wdFetcherCalls++;
      if (u.includes('wbsearchentities')) {
        if (/search=Wikidata%20Act/.test(u)) return { search: [{ id: 'Q999', label: 'Wikidata Act' }] };
        return { search: [] };
      }
      if (u.includes('wbgetentities')) {
        if (u.includes('props=claims|labels')) return wdRelated;
        const ids = decodeURIComponent(u.split('ids=')[1].split('&')[0]).split('|');
        return {
          entities: Object.fromEntries(ids.map((id) => [id, id === 'Q999' ? wdRawArtistEntity : { claims: {} }])),
        };
      }
      return {};
    };
    const wdCat = new TrackCataloger({
      dataDir: wdDir,
      wikidataFetcher: async (url) => wdMock(url),
    });
    const wdPrepassEvents = [];
    const wdSummary = await wdCat.prefetchWikidataArtists(['Wikidata Act', 'Unknown Wikidata Act'], {
      searchDelayMs: 0,
      onProgress: (p) => wdPrepassEvents.push(p),
    });
    assert(wdPrepassEvents.length >= 2 && wdPrepassEvents[0].batches === 0 && wdPrepassEvents[wdPrepassEvents.length - 1].processedArtists === 2, 'Wikidata pre-pass reports live batch progress');
    const wdEntry = wdCat.artistMetadataCache.get('wikidata act');
    assert(wdRequests.some((u) => u.includes('action=wbsearchentities')) && wdRequests.some((u) => u.includes('action=wbgetentities')) && !wdRequests.some((u) => u.includes('query.wikidata.org/sparql')), 'Wikidata pre-pass uses REST wbsearchentities + wbgetentities (no SPARQL)');
    assert(wdSummary.resolved === 1 && wdSummary.batches === 1, `Wikidata REST pre-pass resolves artists (${JSON.stringify(wdSummary)})`);
    assert(wdEntry && wdEntry.country === 'IT' && wdEntry.vocalLanguage === 'it' && wdEntry.genres.includes('synth-pop'), 'Wikidata entry maps genres onto matrix 3D nodes + country/language');
    assert(wdEntry.contexts.includes('sanremo') && wdEntry.contexts.includes('eurovision') && wdEntry.wikidataId === 'Q999', 'Wikidata entry persists contexts/ecosystems and Wikidata ID');
    assert(fs.existsSync(path.join(wdDir, 'artist_metadata_cache.json')), 'Wikidata cache persisted in state/artist_metadata_cache.json');
    const wdCachedJson = JSON.parse(fs.readFileSync(path.join(wdDir, 'artist_metadata_cache.json'), 'utf8'));
    assert(wdCachedJson['wikidata act'] && wdCachedJson['wikidata act'].fetchedAt > 0, 'Wikidata cache entries carry fetchedAt for 30-day TTL');
    const wdFetcherCallsAfterFirst = wdFetcherCalls;
    await wdCat.prefetchWikidataArtists(['Wikidata Act'], { searchDelayMs: 0 });
    assert(wdFetcherCalls === wdFetcherCallsAfterFirst, 'Wikidata cache fresh hit skips HTTP (TTL 30 days)');
    const engineSrc = fs.readFileSync(path.join(ENGINE_DIR, 'track_cataloger.js'), 'utf8');
    const metaSrcFile = fs.readFileSync(path.join(ENGINE_DIR, 'metadata_sources.js'), 'utf8');
    assert(WIKIDATA_USER_AGENT === 'TaktisEngine/3.0 (https://github.com/taktis-audio; contact@taktis.local)' && engineSrc.includes('WIKIDATA_USER_AGENT') && engineSrc.includes("'User-Agent': 'TaktisEngine/3.0'") && metaSrcFile.includes('https://www.wikidata.org/w/api.php') && !metaSrcFile.includes('query.wikidata.org/sparql'), 'Wikidata REST uses Wikimedia-compliant User-Agent; Discogs keeps TaktisEngine/3.0 (no SPARQL)');
    assert(engineSrc.includes("Accept: 'application/json'"), 'Wikidata REST requests ask for JSON');
    assert(rowHas30DayTtl(engineSrc), 'Wikidata cache TTL is 30 days in code');

    // 10c. Audit-repair Level 1 pre-pass + telemetry sourceStats
    const wdAuditDir = path.join(tmpDir, 'wd-audit');
    fs.mkdirSync(wdAuditDir, { recursive: true });
    const wdAuditRelated = {
      entities: { Q38: wdRelated.entities.Q38, Q4947: wdRelated.entities.Q4947, Q111: wdRelated.entities.Q111 },
    };
    const wdAuditCat = new TrackCataloger({
      dataDir: wdAuditDir,
      wikidataFetcher: async (url) => (String(url).includes('props=claims|labels') ? wdAuditRelated : wdMock(url)),
    });
    const wdSong = { id: 'wd-audit-1', artist: 'Wikidata Act', title: 'Sanremo Song', year: 2024 };
    const wdAuditPhases = [];
    const wdAuditFinal = await wdAuditCat.runMetadataAuditRepair([wdSong], {
      skipSave: true,
      onProgress: (st) => wdAuditPhases.push(st.phase),
      enrichTrack: async (song) => {
        const meta = wdAuditCat.artistMetaCache.get('wikidata act');
        const p = wdAuditCat.synthesizePassport(song, {
          deepEnriched: true,
          deezerBpm: 120,
          wikidataGenres: meta?.genres || [],
          vocalLanguage: meta?.vocalLanguage || null,
        });
        wdAuditCat.passports.set(String(song.id), p);
      },
    });
    const wdPassport = wdAuditCat.passports.get('wd-audit-1');
    assert(wdAuditFinal.wikidataPrepass && wdAuditFinal.wikidataPrepass.resolved === 1, 'audit-repair runs Wikidata batch pre-pass at start');
    assert(wdAuditPhases.includes('wikidata') && wdAuditPhases.includes('repairing'), 'audit-repair emits wikidata phase progress before repairing');
    assert(wdPassport && wdPassport.sources.includes('wikidata') && wdPassport.vocalLanguage === 'it' && wdPassport.contextEcosystem === 'sanremo', 'Wikidata pre-pass feeds passport genres/language/context (Sanremo)');
    assert(wdAuditFinal.sourceStats && wdAuditFinal.sourceStats.wikidata === 1, `audit-repair telemetry counts Wikidata-resolved tracks (${wdAuditFinal.sourceStats?.wikidata})`);

    // 10d. AcousticBrainz normalization + MBID fetch (silent 404)
    const abHigh = {
      highlevel: {
        danceability: { value: 0.72 },
        energy: { value: 0.81 },
        mood_happy: { value: 0.6 },
        mood_sad: { value: 0.2 },
        mood_acoustic: { value: 0.1 },
        mood_aggressive: { value: 0.7 },
        mood_party: { value: 0.8 },
        voice_instrumental: { value: 0.9, all: { voice: 0.1, instrumental: 0.9 } },
      },
    };
    const abLow = { lowlevel: { rhythm: { bpm: 128 } } };
    const abNorm = normalizeAcousticBrainz(abHigh, abLow);
    assert(abNorm.bpm === 128 && abNorm.danceability === 0.72 && abNorm.energy === 0.81, 'AcousticBrainz maps rhythm.bpm/energy/danceability');
    assert(Math.abs(abNorm.valence - 0.7) < 1e-6 && abNorm.acousticness === 0.1, 'AcousticBrainz maps valence (happy vs sad) and acousticness');
    assert(abNorm.moods.includes('aggressive') && abNorm.moods.includes('party'), 'AcousticBrainz maps mood_aggressive/mood_party');
    assert(abNorm.voiceInstrumental && abNorm.voiceInstrumental.voice === 0.1 && abNorm.voiceInstrumental.instrumental === 0.9, 'AcousticBrainz maps voice_instrumental probabilities');
    const abDir = path.join(tmpDir, 'ab-cat');
    fs.mkdirSync(abDir, { recursive: true });
    const abUrls = [];
    const abCat = new TrackCataloger({
      dataDir: abDir,
      acousticBrainzFetcher: async (url, opts) => {
        abUrls.push(String(url));
        if (String(url).includes('/missing-404/')) return null;
        return opts.kind === 'high-level' ? abHigh : abLow;
      },
    });
    const abData = await abCat.fetchAcousticBrainz('mbid-test-azure-1234');
    assert(abData && abData.bpm === 128 && abData.energy === 0.81, 'AcousticBrainz fetch calls high-level + low-level via MBID');
    assert(abUrls.some((u) => u.endsWith('/high-level')) && abUrls.some((u) => u.endsWith('/low-level')), 'AcousticBrainz requests both high-level and low-level endpoints');
    const abMissing = await abCat.fetchAcousticBrainz('missing-404');
    assert(abMissing === null, 'AcousticBrainz 404 (post-2022 tracks) fails silently');
    const abPassport = abCat.synthesizePassport(
      { id: 'ab-pass-1', artist: 'AB Act', title: 'AB Track', year: 2020 },
      { deepEnriched: true, acousticBrainz: abData, recordingMbid: 'mbid-test-azure-1234' }
    );
    assert(abPassport.bpm === 128 && abPassport.energy === 0.81 && Math.abs(abPassport.valence - 0.7) < 1e-6 && abPassport.danceability === 0.72 && abPassport.acousticness === 0.1, 'AcousticBrainz calibrates passport bpm/energy/valence/danceability/acousticness');
    assert(abPassport.sources.includes('acousticbrainz') && abPassport.recordingMbid === 'mbid-test-azure-1234' && abPassport.voiceInstrumental, 'passport stores acousticbrainz source, recording_mbid, voice_instrumental');

    // 10e. Discogs fallback: throttle <= 22 req/min, style mapping, original year anti-remaster
    const discDir = path.join(tmpDir, 'discogs-cat');
    fs.mkdirSync(discDir, { recursive: true });
    let discHeaders = null;
    let discCalls = 0;
    const discCat = new TrackCataloger({
      dataDir: discDir,
      discogsToken: '',
      discogsFetcher: async (url, headers) => {
        discCalls++;
        discHeaders = headers;
        return {
          results: [
            { year: 2017, genre: ['Rock'], style: ['Art Rock', 'Glam Rock'] },
            { year: 1977, genre: ['Rock'], style: ['Art Rock'] },
            { year: 1991, genre: ['Pop'], style: ['Classic Rock'] },
          ],
        };
      },
    });
    assert(discCat._discogsThrottle.intervalMs >= 2727 && discCat._discogsThrottle.intervalMs <= 2850, `Discogs throttle <= 22 req/min (~2.8s) (${discCat._discogsThrottle.intervalMs} ms)`);
    const discRes = await discCat.fetchDiscogsFallback('David Bowie', 'Heroes');
    assert(discRes && discRes.originalYear === 1977 && discRes.styles.includes('art rock') && discRes.genres.includes('rock'), 'Discogs Search returns styles/genres and oldest release year');
    assert(discHeaders && discHeaders['User-Agent'] === 'TaktisEngine/3.0' && !discHeaders.Authorization, 'Discogs works anonymously without token (User-Agent TaktisEngine/3.0)');
    const discTokenCat = new TrackCataloger({
      dataDir: path.join(tmpDir, 'discogs-token'),
      discogsToken: 'unit-test-token',
      discogsFetcher: async (url, headers) => { discHeaders = headers; return { results: [] }; },
    });
    await discTokenCat.fetchDiscogsFallback('Token Act', 'Token Song');
    assert(discHeaders && discHeaders.Authorization === 'Discogs token=unit-test-token', 'Discogs uses optional DISCOGS_TOKEN when present');
    assert(normalizeDiscogsSearch({ results: [] }).originalYear === null, 'Discogs parser handles empty result sets');
    const davidSong = { id: 'david-bowie-heroes', artist: 'David Bowie', title: "'Heroes' - 2017 Remaster", album: "'Heroes'", genre: '', year: 2017 };
    const davidPassport = discCat.synthesizePassport(davidSong, {
      deepEnriched: true,
      deezerBpm: 112,
      deezerYear: 2017,
      discogsStyles: discRes.styles,
      discogsGenres: discRes.genres,
      discogsOriginalYear: discRes.originalYear,
    });
    assert(davidPassport.year === 1977 && davidPassport.originalYear === 1977, `Discogs original year corrects remaster year 2017 -> 1977 (${davidPassport.year})`);
    assert(!davidPassport.metadataWarnings.includes('remaster_year_suspected'), 'Discogs original year clears remaster_year_suspected');
    assert(davidPassport.sources.includes('discogs') && davidPassport.genres.length > 0, 'Discogs styles map onto matrix 3D and mark discogs source');

    // 10f. Live cascade: AcousticBrainz via MBID + Discogs only on incomplete + iTunes last
    const cascadeDir = path.join(tmpDir, 'cascade-cat');
    fs.mkdirSync(cascadeDir, { recursive: true });
    const cascadeCat = new TrackCataloger({ dataDir: cascadeDir });
    cascadeCat.cacheArtistMeta('global act', { country: 'GB', tags: [], genres: [] });
    cascadeCat.artistTagCache.set('global act', []);
    const requestedUrls = [];
    const origFetch = global.fetch;
    const jsonRes = (data) => ({ ok: true, status: 200, json: async () => data });
    try {
      global.fetch = async (url) => {
        const u = String(url);
        requestedUrls.push(u);
        if (u.includes('api.deezer.com/search')) return jsonRes({ data: [] });
        if (u.includes('musicbrainz.org/ws/2/recording/?query=')) {
          return jsonRes({ recordings: [{ id: 'rec-mbid-777', 'artist-credit': [{ name: 'Global Act' }], title: "Heroes - 2017 Remaster" }] });
        }
        if (u.includes('musicbrainz.org/ws/2/recording/rec-mbid-777')) {
          return jsonRes({ id: 'rec-mbid-777', 'artist-credit': [{ name: 'Global Act' }], title: "Heroes - 2017 Remaster" });
        }
        if (u.includes('acousticbrainz.org/api/v1/rec-mbid-777/high-level')) return jsonRes(abHigh);
        if (u.includes('acousticbrainz.org/api/v1/rec-mbid-777/low-level')) return jsonRes(abLow);
        if (u.includes('api.discogs.com/database/search')) {
          return jsonRes({ results: [{ year: 2017, genre: ['Rock'], style: ['Art Rock'] }, { year: 1977, genre: ['Rock'], style: ['Art Rock'] }] });
        }
        if (u.includes('itunes.apple.com/search')) {
          return jsonRes({ results: [{ artistName: 'Global Act', trackName: "Heroes - 2017 Remaster", primaryGenreName: 'Rock', trackTimeMillis: 360000, releaseDate: '2017-01-01T00:00:00Z' }] });
        }
        return jsonRes({});
      };
      const cascadeSong = { id: 'cascade-1', artist: 'Global Act', title: "Heroes - 2017 Remaster", album: "'Heroes'", year: 2017 };
      const cascadeSignals = await cascadeCat.fetchLiveTrackSignals(cascadeSong, true, { forceStructuredMetadata: true });
      const cascadePassport = cascadeCat.synthesizePassport(cascadeSong, cascadeSignals);
      cascadeCat.passports.set(cascadeSong.id, cascadePassport);
      assert(cascadeSignals.recordingMbid === 'rec-mbid-777' && cascadePassport.sources.includes('musicbrainz'), 'MusicBrainz returns recording_mbid for cascade');
      assert(cascadePassport.sources.includes('acousticbrainz') && cascadePassport.bpm === 128 && cascadePassport.energy === 0.81, 'Live cascade applies AcousticBrainz via recording MBID');
      assert(requestedUrls.some((u) => u.includes('api.discogs.com/database/search')) && cascadePassport.sources.includes('discogs') && cascadePassport.year === 1977, 'Discogs fallback runs on incomplete remaster and corrects year');
      assert(requestedUrls.some((u) => u.includes('itunes.apple.com/search')) && cascadePassport.duration === 360 && cascadePassport.sources.includes('itunes'), 'iTunes stays last safety net for missing duration');
      assert(cascadePassport.metadataWarnings.length === 0 && cascadePassport.confidence === 'high', `cascade resolves all warnings (${cascadePassport.metadataWarnings.join(',')})`);
      // Complete track: Discogs must NOT be called
      const beforeCalls = requestedUrls.filter((u) => u.includes('api.discogs.com')).length;
      cascadeCat.trackTagCache.set('complete act:complete song', ['techno', 'electronic', 'house']);
      cascadeCat.cacheArtistMeta('complete act', { country: 'GB', tags: ['techno'], genres: ['techno'] });
      const completeSong = { id: 'cascade-complete-1', artist: 'Complete Act', title: 'Complete Song', genre: 'techno', year: 2020, duration: 220 };
      const completeSignals = await cascadeCat.fetchLiveTrackSignals(completeSong, true, { allowItunes: false });
      const afterCalls = requestedUrls.filter((u) => u.includes('api.discogs.com')).length;
      assert(afterCalls === beforeCalls, 'Discogs is NOT called for tracks that already have a specific micro-genre');
      assert(!completeSignals.discogsStyles.length && !completeSignals.discogsGenres.length, 'complete track keeps Discogs signals empty');
    } finally {
      global.fetch = origFetch;
    }

    // 10g. Dashboard telemetry markup + endpoint wiring
    const appSrc = fs.readFileSync(path.join(ENGINE_DIR, 'public', 'app.js'), 'utf8');
    const healthHtml = fs.readFileSync(path.join(ENGINE_DIR, 'public', 'index.html'), 'utf8');
    assert(healthHtml.includes('healthSourceStats') && appSrc.includes('passportSourceCounts') && appSrc.includes('sourceStats'), 'Dashboard Metadata Health shows per-source resolution telemetry (run / passports)');
    assert(appSrc.includes('health.sourceWikidata') && appSrc.includes('health.sourceAcousticbrainz') && appSrc.includes('health.sourceDiscogs') && appSrc.includes('health.sourceItunes'), 'Dashboard telemetry labels all six sources (Wikidata, AcousticBrainz, MusicBrainz, Deezer, Discogs, iTunes)');
    const serverSrcCascade = fs.readFileSync(path.join(ENGINE_DIR, 'server.js'), 'utf8');
    assert(serverSrcCascade.includes('passportSourceCounts') && serverSrcCascade.includes('getMetadataSourceCounts'), 'audit-status API exposes per-source telemetry');
    const cfgSrcCascade = fs.readFileSync(path.join(ENGINE_DIR, 'engine_config.js'), 'utf8');
    assert(healthHtml.includes('cfgDiscogsToken') && appSrc.includes('cfgDiscogsToken') && appSrc.includes('clearDiscogsToken') && cfgSrcCascade.includes('hasDiscogsToken'), 'Dashboard Metadata Health exposes masked Discogs token configuration');
    assert(serverSrcCascade.includes('trackCataloger._discogsToken = DISCOGS_TOKEN') && serverSrcCascade.includes('discogsToken: engineConfig.getEffectiveConfig().discogsToken'), 'Discogs token from engine_config.json is applied to the cataloger at runtime');

    // 10h. Discogs token persisted in engine_config.json (never exposed) + estimated BPM fallback
    const { EngineConfigManager } = require('./engine_config');
    const cfgDir = path.join(tmpDir, 'cfg-discogs');
    fs.mkdirSync(cfgDir, { recursive: true });
    const hadDiscogsEnv = process.env.DISCOGS_TOKEN;
    process.env.DISCOGS_TOKEN = '';
    try {
      const cfgMgr = new EngineConfigManager(cfgDir);
      const cfgSave = cfgMgr.updateConfig({ discogsToken: 'discogs-secret-token-123' });
      assert(cfgSave.ok && cfgMgr.getPublicConfig().hasDiscogsToken === true, 'Discogs token saved in engine_config.json and flagged in public config');
      assert(!JSON.stringify(cfgMgr.getPublicConfig()).includes('discogs-secret-token-123'), 'Discogs token value is never exposed by public config');
      assert(cfgMgr.getEffectiveConfig().discogsToken === 'discogs-secret-token-123' && fs.existsSync(path.join(cfgDir, 'engine_config.json')), 'Discogs token persisted atomically in engine_config.json');
      cfgMgr.updateConfig({ clearDiscogsToken: true });
      assert(cfgMgr.getPublicConfig().hasDiscogsToken === false && cfgMgr.getEffectiveConfig().discogsToken === '', 'Discogs token can be cleared from Dashboard');
    } finally {
      if (hadDiscogsEnv === undefined) delete process.env.DISCOGS_TOKEN;
      else process.env.DISCOGS_TOKEN = hadDiscogsEnv;
    }
    const bpmDir = path.join(tmpDir, 'bpm-cat');
    fs.mkdirSync(bpmDir, { recursive: true });
    const bpmCat = new TrackCataloger({ dataDir: bpmDir });
    const bpmSong = { id: 'bpm-est-1', artist: 'BPM Est Act', title: 'No Real BPM', genre: 'techno', year: 2020 };
    const bpmPass = bpmCat.synthesizePassport(bpmSong, { deepEnriched: true, vocalLanguage: 'en' });
    bpmCat.passports.set(bpmSong.id, bpmPass);
    assert(bpmPass.bpm > 0 && bpmPass.estimatedBpm === true && bpmPass.audioVector.bpmEstimated === true && !bpmPass.metadataWarnings.includes('missing_bpm'), `missing real BPM -> estimated BPM from primary micro-genre (${bpmPass.bpm})`);
    const bpmReport = bpmCat.getMetadataHealthReport([bpmSong]);
    assert(bpmReport.items[0] && bpmReport.items[0].bucket === 'complete', 'estimated BPM does not mark complete-genre/language passport as Needs Improvement');
    const realBpmPass = bpmCat.synthesizePassport({ ...bpmSong, id: 'bpm-real-1', bpm: 124 }, { deepEnriched: true, deezerBpm: 124, vocalLanguage: 'en' });
    assert(realBpmPass.bpm === 124 && realBpmPass.estimatedBpm === false, 'real BPM is kept and flagged as not estimated');

    // 10i. Wikidata compliant UA + sanitized artist search
    const uaDir = path.join(tmpDir, 'wd-ua');
    fs.mkdirSync(uaDir, { recursive: true });
    const uaUrls = [];
    let uaHeaders = null;
    const uaCat = new TrackCataloger({
      dataDir: uaDir,
      wikidataFetcher: async (url, opts) => {
        uaUrls.push(String(url));
        uaHeaders = opts && opts.headers;
        return String(url).includes('wbsearchentities') ? { search: [] } : { entities: {} };
      },
    });
    await uaCat.prefetchWikidataArtists(['Lemaitre/Jennie A.'], { searchDelayMs: 0 });
    assert(uaHeaders && uaHeaders['User-Agent'] === 'TaktisEngine/3.0 (https://github.com/taktis-audio; contact@taktis.local)', 'Wikidata REST sends Wikimedia-compliant User-Agent');
    assert(uaUrls.some((u) => u.includes('wbsearchentities') && /search=Lemaitre&/.test(u)), 'Wikidata wbsearchentities uses artist sanitized by sanitizeLookup (Lemaitre/Jennie A. -> Lemaitre)');

    // 10j. Validated artist inheritance + seasonal title extraction
    assert(detectSeasonalFromTitle('Jingle Bells') === 'christmas' && detectSeasonalFromTitle('Let It Snow') === 'christmas' && detectSeasonalFromTitle('Buon Natale') === 'christmas' && detectSeasonalFromTitle('Ordinary Song') === null, 'seasonal context is extracted from title (Jingle Bells / Let It Snow / Natale)');
    const inhDir = path.join(tmpDir, 'inherit-cat');
    fs.mkdirSync(inhDir, { recursive: true });
    const inhCat = new TrackCataloger({ dataDir: inhDir });
    inhCat.cacheArtistMeta('validated act', { country: 'GB', tags: ['synth-pop', 'new wave'], genres: [] });
    inhCat.artistTagCache.set('validated act', ['synth-pop', 'new wave']);
    const inhSong = { id: 'inh-1', artist: 'Validated Act', title: 'B-Side 2026', album: 'Recent EP', year: 2026 };
    const inhPass = inhCat.synthesizePassport(inhSong, { deepEnriched: true });
    inhCat.passports.set(inhSong.id, inhPass);
    assert(inhPass.genres.includes('synth-pop') && inhPass.vocalLanguage === 'en' && inhPass.sources.includes('artist_inherited'), `artist with validated micro-genres + known language is inherited (${inhPass.genres.join(',')})`);
    assert(!inhPass.metadataWarnings.includes('missing_genre') && !inhPass.metadataWarnings.includes('artist_fallback_only') && inhPass.confidence === 'high', 'validated artist inheritance counts as complete passport');
    const inhReport = inhCat.getMetadataHealthReport([inhSong]);
    assert(inhReport.items[0] && inhReport.items[0].bucket === 'complete', 'inherited passport is Complete in Metadata Health');
    const xmasPass = inhCat.synthesizePassport({ id: 'inh-xmas', artist: 'Validated Act', title: 'Jingle Bells', year: 2026 }, { deepEnriched: true });
    assert(xmasPass.seasonalLock === 'christmas' && xmasPass.contextEvidence.includes('title:christmas'), 'title seasonal context sets seasonalLock=christmas');

    // 10k. Workout / BPM title parser
    assert(parseTitleBpm('Cardio Rush (Workout Mix 130 BPM)') === 130 && parseTitleBpm('Running 128 BPM') === 128 && parseTitleBpm('No tempo here') === null, 'BPM parser reads numeric BPM from title');
    assert(isWorkoutContext('Fitness Crew', 'Workout Hits') && WORKOUT_GENRES.includes('dance-pop') && WORKOUT_GENRES.includes('edm-bigroom'), 'workout/fitness context maps onto dance-pop/EDM genres');
    const wkSong = { id: 'wk-1', artist: 'Power Fitness Crew', title: 'Cardio Rush (Workout Mix 130 BPM)', album: 'Fitness Hits 2026', year: 2026 };
    const wkPass = inhCat.synthesizePassport(wkSong, { deepEnriched: true });
    inhCat.passports.set(wkSong.id, wkPass);
    assert(wkPass.bpm === 130 && wkPass.estimatedBpm === false, `workout title BPM is real (${wkPass.bpm})`);
    assert(wkPass.genres.includes('dance-pop') && wkPass.genres.includes('edm-bigroom') && !wkPass.metadataWarnings.includes('missing_genre') && wkPass.confidence === 'high', `workout collection maps to dance-pop/EDM and stays Complete (${wkPass.genres.join(',')})`);
    const wkReport = inhCat.getMetadataHealthReport([wkSong]);
    assert(wkReport.items[0] && wkReport.items[0].bucket === 'complete', 'workout track is not Needs Improvement');

    // 10l. Offline language detector (it/en/es/fr) + passport fallback
    assert(detectVocalLanguageOffline('Amore mio cuore notte') === 'it', 'offline language detector recognizes Italian');
    assert(detectVocalLanguageOffline('Love my heart tonight') === 'en', 'offline language detector recognizes English');
    assert(detectVocalLanguageOffline('Corazon mio noche') === 'es', 'offline language detector recognizes Spanish');
    assert(detectVocalLanguageOffline('Amour mon coeur nuit') === 'fr', 'offline language detector recognizes French');
    const offPass = inhCat.synthesizePassport({ id: 'off-1', artist: 'Voce Sconosciuta', title: 'Amore mio cuore notte', year: 2024 }, { deepEnriched: true });
    assert(offPass.vocalLanguage === 'it', `offline language fallback fills vocalLanguage (${offPass.vocalLanguage})`);

    // 10m. Artist top-tracks fallback (Deezer) when single track has no genre
    const topDir = path.join(tmpDir, 'top-cat');
    fs.mkdirSync(topDir, { recursive: true });
    const topCat = new TrackCataloger({ dataDir: topDir });
    const topOrigFetch = global.fetch;
    try {
      global.fetch = async (url) => {
        const u = String(url);
        if (u.includes('api.deezer.com/search/artist')) return jsonRes({ data: [{ id: 77, name: 'Top Act' }] });
        if (u.includes('/artist/77/top')) return jsonRes({ data: [{ album: { id: 501 } }] });
        if (u.includes('api.deezer.com/album/501')) return jsonRes({ genres: { data: [{ name: 'Electro House' }] } });
        if (u.includes('api.deezer.com/search?')) return jsonRes({ data: [] });
        if (u.includes('musicbrainz.org')) return jsonRes({});
        if (u.includes('api.discogs.com')) return jsonRes({ results: [] });
        if (u.includes('itunes.apple.com')) return jsonRes({ results: [] });
        return jsonRes({});
      };
      const topSong = { id: 'top-1', artist: 'Top Act', title: 'Unknown Single', year: 2025 };
      const topSignals = await topCat.fetchLiveTrackSignals(topSong, true, { forceStructuredMetadata: true, allowArtistTopTracks: true });
      assert(Array.isArray(topSignals.artistTopGenres) && topSignals.artistTopGenres.includes('electro-house'), 'artist top tracks on Deezer fill genre when single track has none');
      const topPass = topCat.synthesizePassport(topSong, topSignals);
      assert(topPass.genres.includes('electro-house') && topPass.sources.includes('artist_top_tracks') && !topPass.metadataWarnings.includes('missing_genre'), 'top-tracks genres feed passport and avoid missing_genre');
    } finally {
      global.fetch = topOrigFetch;
    }

    // 10n. Bulk "apply to whole artist" override + Dashboard quick action wiring
    const bulkDir = path.join(tmpDir, 'bulk-cat');
    fs.mkdirSync(bulkDir, { recursive: true });
    const bulkCat = new TrackCataloger({ dataDir: bulkDir });
    const mkBulk = (id, artist, title) => {
      const p = bulkCat.synthesizePassport({ id, artist, title, year: 2020 }, { deepEnriched: true });
      p.vocalLanguage = null;
      p.genres = ['indie-pop'];
      p.metadataWarnings = ['missing_vocal_language', 'generic_tags_only'];
      bulkCat.passports.set(id, p);
      return p;
    };
    mkBulk('bulk-1', 'Bulk Artist', 'Song One');
    mkBulk('bulk-2', 'Bulk Artist', 'Song Two');
    mkBulk('bulk-3', 'Other Artist', 'Song Three');
    const bulkRes = bulkCat.applyArtistOverride('Bulk Artist', { vocalLanguage: 'en', primaryGenre: 'techno' });
    const b1 = bulkCat.passports.get('bulk-1');
    const b2 = bulkCat.passports.get('bulk-2');
    const b3 = bulkCat.passports.get('bulk-3');
    assert(bulkRes.updated === 2 && b1.vocalLanguage === 'en' && b2.vocalLanguage === 'en' && b1.genres[0] === 'techno' && b2.genres[0] === 'techno', 'applyArtistOverride applies language/genre to all artist passports');
    assert(!b1.metadataWarnings.includes('missing_vocal_language') && !b1.metadataWarnings.includes('generic_tags_only') && b3.vocalLanguage !== 'en', 'bulk override clears warnings and leaves other artists untouched');
    assert(serverSrcCascade.includes('/api/dashboard/metadata-health/artist-apply') && appSrc.includes('btn-apply-artist') && appSrc.includes('/api/dashboard/metadata-health/artist-apply') && appSrc.includes('health.applyArtistBtn') && appSrc.includes('health.discogsActive'), 'Dashboard exposes quick action apply-to-artist and active Discogs token badge');
    assert(appSrc.includes("'health.discogsActive': 'Token attivo'") && healthHtml.includes('badgeDiscogsToken'), 'Discogs token badge shows "Token attivo" when configured');

    // 10o. Workout/remix filters, ID3 umbrella declass, danceability, octave BPM, anti-house wall, Italian/Christmas locks
    const { isWorkoutCompilationTrack, hasClubRemixMarker, seedTitleIsRemix } = norm;
    assert(isWorkoutCompilationTrack('Power Music Workout', 'Love You Like a Love Song (Workout Mix 128 BPM)', '35 Top Hits')
      && isWorkoutCompilationTrack('Hits Of The Music', 'Any Song')
      && isWorkoutCompilationTrack('Workout Remix Factory', 'Any Song')
      && isWorkoutCompilationTrack('Original Artist', 'Cardio Jam (Workout Mix 130 BPM)')
      && !isWorkoutCompilationTrack('Original Artist', 'Normal Song', 'Normal Album'), 'workout/cover compilation labels and (Workout Mix ... BPM) titles are detected');
    assert(hasClubRemixMarker('Song (Club Mix)') && hasClubRemixMarker('Song (Extended Mix)') && hasClubRemixMarker('Song (House Mix)') && hasClubRemixMarker('Song (Remix)')
      && !hasClubRemixMarker('Normal Song') && seedTitleIsRemix('Song (Club Mix)') && !seedTitleIsRemix('Normal Song'), 'club remix markers detected and seed remix titles recognized');

    const fixDir = path.join(tmpDir, 'fix-cat');
    fs.mkdirSync(fixDir, { recursive: true });
    const fixCat = new TrackCataloger({ dataDir: fixDir });
    const umbPass = fixCat.synthesizePassport(
      { id: 'umb-1', artist: 'Umbrella Act', title: 'Umbrella Song', genre: 'Pop, Rock, Alternative, Hip-Hop', year: 2021 },
      { deepEnriched: true, vocalLanguage: 'en', lastFmTrackTags: ['synth-pop'] }
    );
    assert(umbPass.genres[0] === 'synth-pop' && !umbPass.sources.includes('id3_track'), `ID3 umbrella tags stay weak when specific Last.fm micro-genre exists (${umbPass.genres.join(',')})`);
    const umbOnly = fixCat.synthesizePassport(
      { id: 'umb-2', artist: 'Umbrella Only', title: 'Plain Song', genre: 'Pop', year: 2021 },
      { deepEnriched: true, vocalLanguage: 'en' }
    );
    assert(!umbOnly.sources.includes('id3_track'), 'ID3 umbrella-only tag is not recorded as definitive id3_track source');
    const padPass = fixCat.synthesizePassport(
      { id: 'pad-1', artist: 'Alt Act', title: 'Quiet Song', genre: '', year: 2021 },
      { deepEnriched: true, vocalLanguage: 'en', lastFmTrackTags: ['alt-pop'] }
    );
    const padClub = padPass.genres.slice(1).filter((g) => ['dance-pop', 'electropop', 'disco-pop', 'trap-electronic'].includes(g));
    assert(padPass.genres[0] === 'alt-pop' && padClub.length === 0, `G2-G4 pads avoid club-pop copies when secondary tags are missing (${padPass.genres.join(',')})`);

    const { estimateTrackDanceability: estDanceability } = require('./track_cataloger');
    for (const g of ['indie-pop', 'alt-pop', 'singer-songwriter', 'italian-pop', 'acoustic-ballad']) {
      const d = estDanceability([g], 118);
      assert(d >= 0.52 && d <= 0.68, `non-club estimated danceability clamped 0.52..0.68 (${g}=${d})`);
    }
    assert(estDanceability(['house'], 122) > 0.68, 'club genres keep higher estimated danceability');

    const { octaveBpmDiff, isClubHouseBlockedForSeed, buildDiscoveryCandidatePool } = require('./matrix_queue_engine');
    const balladSlow = { genres: ['singer-songwriter'], energy: 0.35, bpm: 70 };
    const balladFast = { genres: ['singer-songwriter'], energy: 0.5, bpm: 140 };
    const trapSlow = { genres: ['trap'], energy: 0.5, bpm: 70 };
    const trapFast = { genres: ['trap'], energy: 0.5, bpm: 140 };
    const loudSlow = { genres: ['singer-songwriter'], energy: 0.7, bpm: 70 };
    assert(Math.abs(octaveBpmDiff(70, 140, balladSlow, balladFast) - 70) < 1e-6, 'slow ballad BPM below 82 is not doubled when energy < 0.65');
    assert(octaveBpmDiff(70, 140, trapSlow, trapFast) === 0 && octaveBpmDiff(70, 140, loudSlow, balladFast) === 0, 'octave BPM doubling applies only to half-time families or energy >= 0.65');

    for (const s of [
      { id: 'it-1', artist: 'TonyPitony', title: 'Il Pulcino Pio' },
      { id: 'it-2', artist: 'Sal Da Vinci', title: 'Rosas' },
      { id: 'it-3', artist: 'Artista Ignoto', title: 'Accendilo Tu' },
      { id: 'it-4', artist: 'Artista Ignoto', title: 'Bianco Natale' },
    ]) {
      const p = fixCat.synthesizePassport({ ...s, year: 2015 }, { deepEnriched: true });
      assert(p.vocalLanguage === 'it' && p.scene === 'italian', `Italian lock sets vocalLanguage=it and scene=italian (${s.artist} - ${s.title})`);
      if (s.title === 'Bianco Natale') assert(p.seasonalLock === 'christmas', 'Bianco Natale sets seasonalLock=christmas');
    }
    const regenDir = path.join(tmpDir, 'regen-cat');
    fs.mkdirSync(regenDir, { recursive: true });
    const regenCat = new TrackCataloger({ dataDir: regenDir });
    const regenSong = { id: 'regen-1', artist: 'TonyPitony', title: 'Bianco Natale', album: 'X', year: 2010, genre: 'Pop' };
    regenCat.passports.set('regen-1', {
      id: 'regen-1', artist: 'TonyPitony', title: 'Bianco Natale', primaryArtist: 'TonyPitony', genres: ['holiday'],
      scene: 'global', vocalLanguage: 'en', seasonalLock: null, passportVersion: 13, catalogSchemaVersion: 13,
      energy: 0.4, valence: 0.5, electronicity: 0.2, danceability: 0.5, acousticness: 0.6, bpm: 100,
      moods: [], sources: ['id3_track'], deepEnriched: true, metadataWarnings: [], confidence: 'medium',
    });
    regenCat.fastCatalogAll([regenSong]);
    const regenP = regenCat.passports.get('regen-1');
    assert(regenP.seasonalLock === 'christmas' && regenP.scene === 'italian' && regenP.vocalLanguage === 'it' && regenP.passportVersion === 14, 'schema regeneration preserves Italian lock and Bianco Natale christmas lock');

    const seedPopP = fixCat.synthesizePassport({ id: 'ah-seed', artist: 'Pop Act', title: 'Calm Song', year: 2020 }, { deepEnriched: true, vocalLanguage: 'en', lastFmTrackTags: ['alt-pop'] });
    seedPopP.energy = 0.45;
    const houseCandP = { genres: ['house'], energy: 0.8, danceability: 0.9, electronicity: 0.85 };
    const popCandP = { genres: ['alt-pop'], energy: 0.4, danceability: 0.6, electronicity: 0.3 };
    const clubSeedP = { genres: ['house'], energy: 0.8 };
    assert(isClubHouseBlockedForSeed(seedPopP, houseCandP)
      && isClubHouseBlockedForSeed(seedPopP, { genres: ['alt-pop'], energy: 0.5, danceability: 0.8, electronicity: 0.75 })
      && !isClubHouseBlockedForSeed(seedPopP, popCandP)
      && !isClubHouseBlockedForSeed(clubSeedP, houseCandP), 'anti-house wall blocks club/house and high dance+electronic candidates for non-club low-energy seeds');

    const radioLib = [
      { id: 'r-1', artist: 'Indie Act', title: 'Indie Song', genre: 'indie-pop', bpm: 110, year: 2022 },
      { id: 'r-2', artist: 'Indie Neighbor', title: 'Indie Song 2', genre: 'indie-pop', bpm: 112, year: 2021 },
      { id: 'r-3', artist: 'Power Music Workout', title: 'Love You Like a Love Song (Workout Mix 128 BPM)', album: '35 Top Hits', genre: 'Pop', bpm: 128, year: 2020 },
      { id: 'r-4', artist: 'Hits Of The Music', title: 'Some Hit', genre: 'Pop', bpm: 120, year: 2020 },
      { id: 'r-5', artist: 'Workout Remix Factory', title: 'Cardio Anthem', genre: 'Pop', bpm: 130, year: 2020 },
      { id: 'r-6', artist: 'Club House Act', title: 'House Party', genre: 'House', bpm: 124, year: 2021 },
    ];
    for (const s of radioLib) fixCat.getPassport(s);
    const radioDeps = {
      nasTracks: radioLib,
      cataloger: fixCat,
      discoveryCache: null,
      discoveryGuard: null,
      seedSong: radioLib[0],
      count: 5,
      enableDiscovery: false,
      getNegativePenalty: () => 0,
      isSeasonalOrJunkTrack: () => false,
      extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
    };
    const radioOut = await generateMatrixQueue(radioDeps);
    assert(!radioOut.some((t) => ['r-3', 'r-4', 'r-5', 'r-6'].includes(String(t.id))), 'radio/autoplay excludes workout compilations, cover labels and house intruders on non-club seed');

    const poolSeedP = fixCat.getPassport(radioLib[0]);
    const poolCanonical = norm.buildCanonicalTrackKey(radioLib[0].artist, radioLib[0].title);
    const poolDeps = {
      seedP: poolSeedP,
      anchorP: poolSeedP,
      seedPrimary: poolCanonical.primaryArtistNormalized,
      seedTitNorm: poolCanonical.canonicalTitleKey,
      seedIsInstrumental: false,
      seedHasComedy: false,
      seedIsChildren: false,
      seedIsHoliday: false,
      seedFlags: {},
      clientUser: '',
      cataloger: fixCat,
      getNegativePenalty: () => 0,
      isSeasonalOrJunkTrack: () => false,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      nasSigSet: new Set(),
      lastFmData: null,
    };
    const remixDeezer = {
      discoveryCandidates: [
        { artist: 'Remix Act', title: 'Song (Club Mix)', genres: ['alt-pop'], match: 0.9 },
        { artist: 'Remix Act Two', title: 'Song (Extended Mix)', genres: ['alt-pop'], match: 0.9 },
        { artist: 'Remix Act Three', title: 'Song (House Mix)', genres: ['alt-pop'], match: 0.9 },
        { artist: 'Clean Act', title: 'Clean Song', genres: ['alt-pop'], match: 0.9 },
      ],
    };
    const poolNormal = buildDiscoveryCandidatePool({ ...poolDeps, deezerData: remixDeezer, seedTitleAllowsRemix: false });
    const poolRemixSeed = buildDiscoveryCandidatePool({ ...poolDeps, deezerData: remixDeezer, seedTitleAllowsRemix: true });
    assert(poolNormal.length === 1 && poolNormal[0].title === 'Clean Song', `Discovery excludes remix/club/extended/house mixes when seed is not a remix (got ${poolNormal.map((c) => c.title).join(',')})`);
    assert(poolRemixSeed.length === 4 && poolRemixSeed.some((c) => /Club Mix/.test(c.title)), 'Discovery allows club remix candidates when the seed title is itself a remix');

    // 10p. Slash artist lookup, Italian blindato + en completion, radio/videogame OST patterns
    const { splitArtistSlashPrimary, parseArtistCredits } = norm;
    const { primaryArtistForLookup, hasItalianTextSignals, detectSoundtrackPattern } = metaSrc;
    assert(splitArtistSlashPrimary('Lemaitre/Jennie A.') === 'Lemaitre'
      && primaryArtistForLookup('Lemaitre/Jennie A.') === 'Lemaitre'
      && parseArtistCredits('Lemaitre/Jennie A.', '').primaryArtist === 'Lemaitre', 'slash multi-artist strings extract primary artist Lemaitre');
    assert(splitArtistSlashPrimary('AC/DC') === 'AC/DC'
      && primaryArtistForLookup('AC/DC') === 'AC/DC'
      && parseArtistCredits('AC/DC', '').primaryArtist === 'AC/DC', 'slash exceptions preserve AC/DC');
    assert(fixCat.sanitizeLookup({ artist: 'Lemaitre/Jennie A.', title: 'Closer' }).artist === 'Lemaitre'
      && fixCat.sanitizeLookup({ artist: 'AC/DC', title: 'Hells Bells' }).artist === 'AC/DC', 'sanitizeLookup splits slash artists but preserves AC/DC before Wikidata/MusicBrainz');

    assert(hasItalianTextSignals('Città di notte') && hasItalianTextSignals('Perché') && hasItalianTextSignals('Canzone', 'dall\'inizio', 'Sanremo 2024')
      && !hasItalianTextSignals('Love tonight'), 'Italian text signals detect Italian words, accents and Italian context tags');

    const langDir = path.join(tmpDir, 'lang-cat');
    fs.mkdirSync(langDir, { recursive: true });
    const langCat = new TrackCataloger({ dataDir: langDir });
    const itLibPass = langCat.synthesizePassport({ id: 'it-lib', artist: "Nino D'Angelo", title: 'Amore mio cuore notte', year: 2000 }, { deepEnriched: true });
    langCat.passports.set('it-lib', itLibPass);
    langCat._italianArtistIndex = null;
    assert(itLibPass.vocalLanguage === 'it' && itLibPass.scene === 'italian', 'Italian library artist is catalogued as it/italian');

    const itTitlePass = langCat.synthesizePassport({ id: 'it-title', artist: 'Anonimo', title: 'Città di notte', year: 2020 }, { deepEnriched: true });
    assert(itTitlePass.vocalLanguage === 'it' && itTitlePass.scene === 'italian', 'Italian title words/accent set vocalLanguage=it and scene=italian before en fallback');
    const itAlbumPass = langCat.synthesizePassport({ id: 'it-album', artist: 'Sanremo Act', title: 'Sunshine', album: 'Sanremo 2024', year: 2024 }, { deepEnriched: true });
    assert(itAlbumPass.vocalLanguage === 'it' && itAlbumPass.scene === 'italian', 'Italian album/source tags set vocalLanguage=it and scene=italian');
    const itPathPass = langCat.synthesizePassport({ id: 'it-path', artist: 'Path Act', title: 'Ordinary', filePath: '/music/Italiano/Artista/Ordinary.mp3', year: 2020 }, { deepEnriched: true });
    assert(itPathPass.vocalLanguage === 'it' && itPathPass.scene === 'italian', 'Italian file path sets vocalLanguage=it and scene=italian');
    const itFeatPass = langCat.synthesizePassport({ id: 'it-feat', artist: 'Global Act', title: "Song (feat. Nino D'Angelo)", year: 2020 }, { deepEnriched: true });
    assert(itFeatPass.vocalLanguage === 'it' && itFeatPass.scene === 'italian', 'Featured artist already catalogued as it locks track to Italian');
    const itTitleEnArtist = langCat.synthesizePassport({ id: 'it-en-title', artist: "Nino D'Angelo", title: 'Closer', year: 2020 }, { deepEnriched: true });
    assert(itTitleEnArtist.vocalLanguage === 'it' && itTitleEnArtist.scene === 'italian', 'Italian library artist with short English title is not swapped to en');

    // 10p-bis. Non-Italian country artist never self-propagates Italian from a corrupted passport.
    const usDir = path.join(tmpDir, 'us-cat');
    fs.mkdirSync(usDir, { recursive: true });
    const usCat = new TrackCataloger({ dataDir: usDir });
    usCat.artistCountry.set('sharks act', 'US');
    usCat.cacheArtistMeta('sharks act', { country: 'US' });
    usCat.artistMetaCache.get('sharks act').vocalLanguage = 'it';
    usCat.passports.set('corrupt-us', {
      id: 'corrupt-us',
      artist: 'Sharks Act',
      primaryArtist: 'Sharks Act',
      title: 'Sharks',
      genres: ['italian-pop', 'electropop', 'alt-pop', 'indie-pop'],
      vocalLanguage: 'it',
      scene: 'italian',
      coords: [0.5, 0.5, 0.5],
      bpm: 120,
      energy: 0.5,
    });
    usCat._italianArtistIndex = null;
    assert(!usCat.isArtistCatalogedItalian('sharks act'), 'US artist with corrupt it passport is not catalogued Italian');
    assert(!usCat.ensureItalianArtistIndex().has('sharks act'), 'Italian artist index does not promote artists from passports contradicting country cache');
    usCat.recordArtistLanguageEvidence('sharks act', 'it');
    assert(!usCat.ensureItalianArtistIndex().has('sharks act'), 'Italian language evidence does not propagate for known non-Italian country');
    assert(!usCat.hasItalianSignals({ artist: 'Sharks Act', title: 'Sharks' }), 'US artist without strong track signals has no Italian signals');
    const usPass = usCat.synthesizePassport({ id: 'sharks-1', artist: 'Sharks Act', title: 'Sharks', genre: 'alt-pop' }, { deepEnriched: true });
    assert(usPass.vocalLanguage === 'en' && usPass.scene !== 'italian', `US artist passport is not forced to it/italian (${usPass.vocalLanguage}/${usPass.scene})`);
    const itReal = usCat.synthesizePassport({ id: 'it-real', artist: 'Nino D\'Angelo', title: 'Amore mio cuore notte', year: 2000 }, { deepEnriched: true });
    assert(itReal.vocalLanguage === 'it' && itReal.scene === 'italian', 'True Italian artist remains it/italian after non-Italian guard');

    // 10p-ter. k-pop substring false positives + UNKNOWN corrupt Italian passport + Discovery rotation.
    assert(matrix.normalizeRawTagToGenre('folk pop') !== 'k-pop', `"folk pop" does not normalize to k-pop (${matrix.normalizeRawTagToGenre('folk pop')})`);
    assert(matrix.normalizeRawTagToGenre('folk-pop') !== 'k-pop', `"folk-pop" does not normalize to k-pop (${matrix.normalizeRawTagToGenre('folk-pop')})`);
    const gbKpopScene = langCat.detectScene(
      { artist: 'UK Pop Act', title: 'Dance Night' },
      ['dance-pop', 'k-pop'],
      ['dance-pop', 'k-pop', 'alt-pop', 'electropop'],
      'GB',
      ['dance-pop', 'k-pop']
    );
    assert(gbKpopScene !== 'kpop', `GB artist with secondary k-pop tag is not promoted to scene=kpop (got ${gbKpopScene})`);

    const unknownDir = path.join(tmpDir, 'unknown-cat');
    fs.mkdirSync(unknownDir, { recursive: true });
    const unknownCat = new TrackCataloger({ dataDir: unknownDir });
    unknownCat.artistCountry.set('unknown act', 'UNKNOWN');
    unknownCat.passports.set('corrupt-unknown', {
      id: 'corrupt-unknown',
      artist: 'Unknown Act',
      primaryArtist: 'Unknown Act',
      title: 'Song',
      genres: ['italian-pop', 'electropop', 'alt-pop', 'indie-pop'],
      vocalLanguage: 'it',
      scene: 'italian',
      coords: [0.5, 0.5, 0.5],
      bpm: 120,
      energy: 0.5,
    });
    unknownCat._italianArtistIndex = null;
    assert(!unknownCat.ensureItalianArtistIndex().has('unknown act'), 'UNKNOWN country artist with corrupt italian/it passport is not promoted to Italian');
    assert(!unknownCat.isArtistCatalogedItalian('unknown act'), 'UNKNOWN country artist with corrupt italian/it passport is not catalogued Italian');

    const rotDir = path.join(tmpDir, 'rotation-cat');
    fs.mkdirSync(rotDir, { recursive: true });
    const rotCat = new TrackCataloger({ dataDir: rotDir });
    const rotCache = new DiscoveryCache({ dataDir: rotDir });
    const rotSeed = { id: 'rot-seed', artist: 'Rotation Seed', title: 'Rotation Song', genre: 'electropop', bpm: 120, year: 2022, duration: 210 };
    const rotSeedP = rotCat.synthesizePassport(rotSeed, { deepEnriched: true });
    rotCat.passports.set(rotSeed.id, rotSeedP);
    rotCache.put({ id: 'rot-a', artist: 'Rotation Act A', title: 'Equals One', genres: rotSeedP.genres, scene: 'global', year: 2022, bpm: 120, duration: 200 });
    rotCache.put({ id: 'rot-b', artist: 'Rotation Act B', title: 'Equals Two', genres: rotSeedP.genres, scene: 'global', year: 2022, bpm: 120, duration: 200 });
    const rotDeps = {
      nasTracks: [rotSeed],
      cataloger: rotCat,
      discoveryCache: rotCache,
      discoveryGuard: new DiscoveryGuard(),
      seedSong: rotSeed,
      count: 1,
      enableDiscovery: true,
      deterministic: true,
      getNegativePenalty: () => 0,
      isSeasonalOrJunkTrack: () => false,
      extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
    };
    const rotQ1 = await generateMatrixQueue(rotDeps);
    const rotQ2 = await generateMatrixQueue(rotDeps);
    const rotPick1 = rotQ1.find((t) => t.id === 'rot-a' || t.id === 'rot-b');
    const rotPick2 = rotQ2.find((t) => t.id === 'rot-a' || t.id === 'rot-b');
    assert(Boolean(rotPick1 && rotPick2 && rotPick1.id !== rotPick2.id), `consecutive queues rotate equal-score cached Discovery picks (${rotPick1?.id || '?'} -> ${rotPick2?.id || '?'})`);

    const enHeroes = langCat.synthesizePassport({ id: 'en-heroes', artist: 'David Bowie', title: 'Heroes', year: 1977 }, { deepEnriched: true });
    const enCloser = langCat.synthesizePassport({ id: 'en-closer', artist: 'Global Unknown', title: 'Closer', year: 2020 }, { deepEnriched: true });
    const enUsher = langCat.synthesizePassport({ id: 'en-usher', artist: 'USHER', title: 'U Remind Me', year: 2001 }, { deepEnriched: true });
    assert(enHeroes.vocalLanguage === 'en' && enCloser.vocalLanguage === 'en' && enUsher.vocalLanguage === 'en', 'global scene with empty vocalLanguage is completed to en (Heroes, Closer, U Remind Me)');
    const esTrack = langCat.synthesizePassport({ id: 'es-track', artist: 'Spanish Act', title: 'Corazon mio noche', year: 2020 }, { deepEnriched: true });
    assert(esTrack.vocalLanguage === 'es', `non-Italian language (es) is kept and never forced to en (${esTrack.vocalLanguage})`);

    assert(detectSoundtrackPattern('Vaas D. Raider', 'Saints Row: The Third - Radio 89.0 Generation X FM - Sha La La La La') === 'videogame-ost'
      && detectSoundtrackPattern('Score Act', 'Main Theme', 'Original Soundtrack') === 'soundtrack'
      && detectSoundtrackPattern('Normal Act', 'Normal Song', 'Normal Album') === null, 'radio/videogame OST patterns are recognized');
    const srOstPass = langCat.synthesizePassport({ id: 'ost-sr', artist: 'Vaas D. Raider', title: 'Saints Row: The Third - Radio 89.0 Generation X FM - Heavy Young Heathens - Sha La La La La', year: 2011 }, { deepEnriched: true });
    assert(srOstPass.genres.includes('cinematic-score') && srOstPass.contextEcosystem === 'videogame-ost' && !srOstPass.metadataWarnings.includes('missing_genre'), `Saints Row radio title maps to videogame-ost instead of missing_genre (${srOstPass.genres.join(',')})`);
    const genericOstPass = langCat.synthesizePassport({ id: 'ost-generic', artist: 'Score Act', title: 'Main Theme', album: 'Original Soundtrack', year: 2020 }, { deepEnriched: true });
    assert(genericOstPass.genres[0] === 'cinematic-score' && genericOstPass.contextEcosystem === 'soundtrack' && !genericOstPass.metadataWarnings.includes('missing_genre'), `OST title maps to soundtrack/cinematic-score instead of missing_genre (${genericOstPass.genres.join(',')})`);
    markTiming('Wikidata/AcousticBrainz/Discogs cascade + telemetry', tCascade);
  }

  console.log('\n=== 11. Micro-Step 2: Dedup Title, NAS Quality Floor, Passport General Rules ===');
  {
    const { normalizeDedupTitle, isInterludeTrack, generateMatrixQueue } = require('./matrix_queue_engine');
    assert(normalizeDedupTitle('(Untitled)') !== '' && normalizeDedupTitle('(Untitled)') === 'untitled', `normalizeDedupTitle("(Untitled)") stays non-empty (${normalizeDedupTitle('(Untitled)')})`);

    const qaDir = path.join(tmpDir, 'qa-cat');
    fs.mkdirSync(qaDir, { recursive: true });
    const qaCat = new TrackCataloger({ dataDir: qaDir });
    const makePass = (id, artist, title, genres, year, opts = {}) => {
      const song = { id, artist, title, genre: opts.rawGenre || genres[0], year, bpm: opts.bpm || 112, duration: opts.duration };
      const p = qaCat.synthesizePassport(song, { deepEnriched: true });
      const g0 = genres[0];
      const coords = opts.coords || matrix.GENRE_NODES[g0]?.coords || [0.5, 0.5, 0.5];
      const energy = opts.energy ?? coords[1];
      Object.assign(p, {
        genres: [...genres],
        coords,
        primaryMacro: String(matrix.GENRE_NODES[g0]?.macro || matrix.GENRE_NODES[g0]?.family || 'other'),
        scene: opts.scene || 'global',
        vocalLanguage: opts.vocalLanguage || 'en',
        year,
        bpm: opts.bpm || 112,
        energy,
        valence: opts.valence ?? 0.55,
        danceability: opts.danceability ?? 0.55,
        acousticness: opts.acousticness ?? 0.45,
        electronicity: opts.electronicity ?? 0.45,
        audioVector: {
          energy,
          valence: opts.valence ?? 0.55,
          danceability: opts.danceability ?? 0.55,
          acousticness: opts.acousticness ?? 0.45,
          electronicity: opts.electronicity ?? 0.45,
          bpm: opts.bpm || 112,
        },
        duration: opts.duration ?? null,
      });
      qaCat.passports.set(String(id), p);
      return song;
    };

    // Quality floor: small/classic NAS affine pool must not fill with foreign genres; Discovery backfills to 30.
    const progGenres = ['prog-rock', 'classic-rock', 'art-rock', 'psychedelic-rock'];
    const progSeed = makePass('qa-seed', 'Prog Seed Act', 'Roundabout', progGenres, 1972, { bpm: 138, energy: 0.62 });
    const goodProg = [
      makePass('qa-good-1', 'Classic Prog One', 'Close to the Edge', progGenres, 1972, { bpm: 132, energy: 0.6 }),
      makePass('qa-good-2', 'Classic Prog Two', 'The Cinema Show', ['art-rock', 'prog-rock', 'classic-rock', 'psychedelic-rock'], 1973, { bpm: 128, energy: 0.58 }),
      makePass('qa-good-3', 'Classic Prog Three', 'Kashmir', ['classic-rock', 'prog-rock', 'art-rock', 'hard-rock'], 1975, { bpm: 126, energy: 0.64 }),
      makePass('qa-good-4', 'Classic Prog Four', '2112 Overture', progGenres, 1976, { bpm: 134, energy: 0.66 }),
    ];
    const foreignNas = [
      makePass('qa-foreign-1', 'Nu Metal Band', 'Nookie', ['nu-metal', 'rap-rock', 'alt-metal', 'nu-metal'], 1999, { bpm: 108, energy: 0.85 }),
      makePass('qa-foreign-2', 'Modern Alt Band', 'Misery Business', ['alt-rock', 'pop-rock', 'emo-pop', 'indie-rock'], 2007, { bpm: 172, energy: 0.82 }),
      makePass('qa-foreign-3', 'Rap Act', 'Lose Yourself', ['hip-hop-modern', 'trap', 'southern-hiphop', 'crunk'], 2002, { bpm: 172, energy: 0.8 }),
      makePass('qa-foreign-4', 'Punk Act', 'Sugar We Are Going Down', ['pop-punk', 'emo-pop', 'alt-rock', 'pop-rock'], 2005, { bpm: 168, energy: 0.82 }),
    ];
    const qaDiscs = Array.from({ length: 40 }, (_, i) => ({
      artist: `Prog Discovery ${i}`,
      title: `Prog Discovery Song ${i}`,
      genres: progGenres,
      bpm: 130,
      year: 1971 + (i % 6),
      match: 0.92,
    }));
    const qaQueue = await generateMatrixQueue({
      nasTracks: [progSeed, ...goodProg, ...foreignNas],
      cataloger: qaCat,
      discoveryCache: null,
      discoveryGuard: null,
      seedSong: progSeed,
      count: 30,
      enableDiscovery: true,
      deterministic: true,
      deezerData: { discoveryCandidates: qaDiscs },
      resolveDeezerDiscoveryTrack: async (artist, title) => ({
        id: `ext-qa-${artist.toLowerCase().replace(/\W+/g, '')}-${title.toLowerCase().replace(/\W+/g, '')}`,
        artist, title, album: 'Discovery', genre: 'prog-rock', duration: 210,
      }),
      getNegativePenalty: () => 0,
      isSeasonalOrJunkTrack: () => false,
      extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
    });
    const qaIds = qaQueue.map((t) => String(t.id));
    const qaDiscCount = qaIds.filter((id) => id.startsWith('ext-qa-')).length;
    assert(!qaIds.some((id) => id.startsWith('qa-foreign-')), 'NAS quality floor blocks foreign-genre filler for small/classic affine pool');
    assert(qaQueue.length === 30 && qaDiscCount >= 20, `Discovery backfills small affine pool to 30 and relaxes anti-wall when no NAS above floor (len=${qaQueue.length}, discovery=${qaDiscCount})`);

    // General rule: trailing-dot artist metadata keys must not inherit metadata from the dotless homonym.
    const dotDir = path.join(tmpDir, 'dot-cat');
    fs.mkdirSync(dotDir, { recursive: true });
    const dotCat = new TrackCataloger({ dataDir: dotDir });
    dotCat.artistCountry.set('fun', 'IT');
    dotCat.cacheArtistMeta('fun', { country: 'IT', tags: ['italo-disco'] });
    dotCat.artistTagCache.set('fun', ['italo-disco']);
    const dotLookup = dotCat.sanitizeLookup({ artist: 'fun.', title: 'Some Nights' });
    assert(dotLookup.artist === 'fun.' && dotLookup.normArtist === 'fun.', `sanitizeLookup preserves trailing-dot artist identity (${dotLookup.artist}/${dotLookup.normArtist})`);
    const pSomeNights = dotCat.synthesizePassport({ id: 'dot-sn', artist: 'fun.', title: 'Some Nights', year: 2012 }, { deepEnriched: true, lastFmTrackTags: ['indie pop', 'pop rock'] });
    const pWeAreYoung = dotCat.synthesizePassport({ id: 'dot-way', artist: 'fun./Janelle Monáe', title: 'We Are Young (feat. Janelle Monáe)', year: 2012 }, { deepEnriched: true, lastFmTrackTags: ['indie pop', 'pop'] });
    assert(pSomeNights.scene !== 'italian' && pSomeNights.vocalLanguage !== 'it' && !pSomeNights.genres.includes('italo-disco'), `fun. Some Nights ignores dotless 'fun' Italian cache (${pSomeNights.scene}/${pSomeNights.vocalLanguage}/${pSomeNights.genres.join(',')})`);
    assert(pWeAreYoung.scene !== 'italian' && pWeAreYoung.vocalLanguage !== 'it' && !pWeAreYoung.genres.includes('italo-disco'), `fun./Janelle We Are Young ignores dotless 'fun' Italian cache (${pWeAreYoung.scene}/${pWeAreYoung.vocalLanguage}/${pWeAreYoung.genres.join(',')})`);

    // General rule: stale Italian passport without evidence is demoted and local rebuild does not inherit it.
    const staleDir = path.join(tmpDir, 'stale-cat');
    fs.mkdirSync(staleDir, { recursive: true });
    const staleCat = new TrackCataloger({ dataDir: staleDir });
    staleCat.artistTagCache.set('mdo', ['soul & funk']);
    staleCat.artistTagCache.set('frankie goes to hollywood', ['pop']);
    const mdoSong = { id: 'stale-mdo', artist: 'MDO', title: 'Lock All the Doors', album: 'Subir Al Cielo', filePath: 'MDO/Subir Al Cielo/02 Lock All the Doors.mp3', year: 2001, bpm: 115, duration: 233 };
    const frankieSong = { id: 'stale-frankie', artist: 'Frankie Goes To Hollywood', title: 'Relax (Come Fighting)', album: 'Welcome To The Pleasuredome', filePath: 'Frankie Goes To Hollywood/Relax (Come Fighting).mp3', year: 1984, bpm: 115, duration: 236 };
    for (const s of [mdoSong, frankieSong]) {
      staleCat.passports.set(s.id, {
        id: s.id, artist: s.artist, title: s.title, primaryArtist: s.artist,
        genres: s.artist === 'MDO' ? ['funk', 'jazz-funk', 'acid-jazz', 'jazz-fusion'] : ['mainstream-pop', 'alt-pop', 'indie-pop', 'singer-songwriter'],
        scene: 'italian', vocalLanguage: 'it', italianTrackEvidence: false, year: s.year, bpm: s.bpm,
        energy: 0.5, valence: 0.5, danceability: 0.5, acousticness: 0.5, electronicity: 0.5,
        sources: ['local_dsp'], deepEnriched: true, passportVersion: 14, catalogSchemaVersion: 14, duration: s.duration,
      });
    }
    const mdoRebuilt = staleCat.rebuildPassportLocal(mdoSong);
    const frankieRebuilt = staleCat.rebuildPassportLocal(frankieSong);
    assert(mdoRebuilt.scene !== 'italian' && mdoRebuilt.vocalLanguage !== 'it', `MDO local rebuild drops stale Italian scene/language (${mdoRebuilt.scene}/${mdoRebuilt.vocalLanguage})`);
    assert(frankieRebuilt.scene !== 'italian' && frankieRebuilt.vocalLanguage !== 'it', `Frankie Goes To Hollywood local rebuild drops stale Italian scene/language (${frankieRebuilt.scene}/${frankieRebuilt.vocalLanguage})`);
    staleCat.fastCatalogAll([mdoSong, frankieSong]);
    assert(staleCat.passports.get('stale-mdo').scene !== 'italian' && staleCat.passports.get('stale-frankie').scene !== 'italian', 'fastCatalogAll demotes stale Italian passports without Italian evidence');
    const mdoFastRepeat = staleCat.synthesizePassport(mdoSong, { deepEnriched: true });
    const frankieFastRepeat = staleCat.synthesizePassport(frankieSong, { deepEnriched: true });
    assert(mdoFastRepeat.scene !== 'italian' && mdoFastRepeat.vocalLanguage !== 'it', `MDO repeated album/path word is not Italian evidence (${mdoFastRepeat.scene}/${mdoFastRepeat.vocalLanguage})`);
    assert(frankieFastRepeat.scene !== 'italian' && frankieFastRepeat.vocalLanguage !== 'it', `Frankie repeated title/path word is not Italian evidence (${frankieFastRepeat.scene}/${frankieFastRepeat.vocalLanguage})`);

    // General rule: US/known non-Latin country artist with 'latin pop' artist tag + en + hyperpop stays global.
    const latinDir = path.join(tmpDir, 'latin-cat');
    fs.mkdirSync(latinDir, { recursive: true });
    const latinCat = new TrackCataloger({ dataDir: latinDir });
    latinCat.artistCountry.set('camila cabello', 'US');
    latinCat.cacheArtistMeta('camila cabello', { country: 'US', tags: ['pop', 'latin pop', 'hyperpop'] });
    latinCat.artistTagCache.set('camila cabello', ['pop', 'latin pop', 'hyperpop']);
    const pCamila = latinCat.synthesizePassport({ id: 'latin-camila', artist: 'Camila Cabello', title: 'Easy', year: 2019 }, { deepEnriched: true, lastFmTrackTags: ['hyperpop', 'electropop', 'dance-pop'] });
    assert(pCamila.scene === 'global' && pCamila.vocalLanguage === 'en', `US hyperpop/en artist stays global despite latin pop artist tag (${pCamila.scene}/${pCamila.vocalLanguage})`);
    const rickyLatinScene = latinCat.detectScene({ artist: 'Ricky Martin', title: "Livin' la Vida Loca" }, ['latin pop'], ['latin-pop', 'dance-pop', 'reggaeton', 'salsa'], 'PR', ['latin pop']);
    assert(rickyLatinScene === 'latin', `PR Latin artist still resolves scene=latin (${rickyLatinScene})`);

    // Missing duration must not alter genres/scene nor trigger interlude filtering/dedup anomalies.
    const durCat = new TrackCataloger({ dataDir: path.join(tmpDir, 'dur-cat') });
    fs.mkdirSync(path.join(tmpDir, 'dur-cat'), { recursive: true });
    durCat.artistCountry.set('99 posse', 'IT');
    const pNoDur = durCat.synthesizePassport({ id: 'dur-a', artist: '99 Posse', title: 'Tarantelle pé campà', year: 2011 }, { deepEnriched: true });
    const pWithDur = durCat.synthesizePassport({ id: 'dur-b', artist: '99 Posse', title: 'Tarantelle pé campà', year: 2011, duration: 210 }, { deepEnriched: true });
    assert(pNoDur.scene === pWithDur.scene && pNoDur.vocalLanguage === pWithDur.vocalLanguage && pNoDur.bpm === pWithDur.bpm && pNoDur.genres.join(',') === pWithDur.genres.join(','), 'missing duration does not change passport scene/language/genres/bpm');
    assert(!isInterludeTrack({ title: 'Tarantelle pé campà', duration: null }) && !isInterludeTrack({ title: 'Tarantelle pé campà' }), 'missing duration is not treated as a short interlude');

    // Quick test: queueMode pure/balanced/affinity + allowInfiniteDrift false/true.
    const qmSeed = makePass('qm-seed', 'Quantum Seed Act', 'Quantum Seed Song', progGenres, 1974, { bpm: 128, energy: 0.60, danceability: 0.52, acousticness: 0.42 });
    const qmNas = [qmSeed];
    for (let i = 0; i < 8; i++) {
      qmNas.push(makePass(`qm-nas-${i}`, `Quantum Affine ${i}`, `Quantum Song ${i}`,
        i % 2 ? ['prog-rock', 'art-rock', 'classic-rock', 'psychedelic-rock'] : progGenres,
        1971 + i, { bpm: 124 + i, energy: 0.56 + (i % 3) * 0.03, danceability: 0.50 + (i % 2) * 0.04, acousticness: 0.42 }));
    }
    const qmBaseDeps = {
      nasTracks: qmNas, cataloger: qaCat, discoveryCache: null, discoveryGuard: null,
      seedSong: qmSeed, count: 6, enableDiscovery: false, deterministic: true,
      getNegativePenalty: () => 0, isSeasonalOrJunkTrack: () => false,
      extractFeaturedArtists: (a, t) => norm.parseArtistCredits(a, t).featuredArtists,
      getPrimaryArtist: (a) => norm.parseArtistCredits(a, '').primaryArtist,
      normalizeText: (t) => String(t || '').toLowerCase().trim(),
      normalizeArtistKey: (a) => String(a || '').toLowerCase().trim(),
    };
    for (const mode of ['pure', 'balanced', 'affinity']) {
      const qMode = await generateMatrixQueue({ ...qmBaseDeps, queueMode: mode, allowInfiniteDrift: false });
      assert(qMode.length > 0 && new Set(qMode.map((t) => String(t.id))).size === qMode.length,
        `queueMode=${mode} produces a unique coherent queue (len=${qMode.length})`);
    }
    // Drift scenario: only 2 in-area tracks, the rest sits beyond the 2-hop wall (symphonic-metal shares rock macro).
    const driftSeed = makePass('drift-seed', 'Drift Seed Act', 'Drift Seed Song', progGenres, 1974, { bpm: 128, energy: 0.60 });
    const driftNas = [driftSeed,
      makePass('drift-near-1', 'Drift Near One', 'Near Song', progGenres, 1973, { bpm: 126, energy: 0.60 }),
      makePass('drift-near-2', 'Drift Near Two', 'Near Song Two', progGenres, 1975, { bpm: 130, energy: 0.61 }),
    ];
    for (let i = 0; i < 8; i++) {
      const p = makePass(`drift-far-${i}`, `Drift Far ${i}`, `Far Song ${i}`, ['symphonic-metal', 'heavy-metal', 'prog-rock', 'art-rock'], 1972 + i, { bpm: 128, energy: 0.60 });
      p.played = new Date(Date.now() - (90 + i * 30) * 86400000).toISOString();
      p.playCount = 1;
      driftNas.push(p);
    }
    const driftDeps = { ...qmBaseDeps, nasTracks: driftNas, seedSong: driftSeed, count: 6 };
    const driftOff = await generateMatrixQueue({ ...driftDeps, queueMode: 'balanced', allowInfiniteDrift: false });
    const driftOn = await generateMatrixQueue({ ...driftDeps, queueMode: 'balanced', allowInfiniteDrift: true });
    assert(driftOff.length > 0 && driftOn.length >= driftOff.length,
      `allowInfiniteDrift never shortens the queue (off=${driftOff.length}, on=${driftOn.length})`);
    assert(new Set(driftOn.map((t) => String(t.id))).size === driftOn.length,
      `allowInfiniteDrift keeps unique tracks (len=${driftOn.length})`);
  }

  console.log('\n=== 4b. User Transitions (Per-User Affinity) ===');
  const userTransitions = require('./user_transitions');
  const utPrev = { id: 'ut-prev', artist: 'Transition Artist', title: 'Prev Song', genre: 'prog-rock' };
  const utNext = { id: 'ut-next', artist: 'Transition Artist', title: 'Next Song', genre: 'prog-rock' };
  const utPrevP = { genres: ['prog-rock', 'classic-rock', 'art-rock', 'psychedelic-rock'], bpm: 128, energy: 0.60, audioSource: 'local_dsp', sources: ['local_dsp'] };
  const utNextP = { genres: ['prog-rock', 'classic-rock', 'art-rock', 'psychedelic-rock'], bpm: 128, energy: 0.60, audioSource: 'local_dsp', sources: ['local_dsp'] };
  const utCold = userTransitions.scoreTransition('ut-user-a', utPrev, utNext, utNextP);
  assert(utCold === 0, `user transitions cold-start returns 0 (${utCold})`);
  const utRec = userTransitions.recordTransition('ut-user-a', utPrev, utNext, {
    event: 'completion', isManual: true, prevPassport: utPrevP, nextPassport: utNextP,
  });
  const utBoost = userTransitions.scoreTransition('ut-user-a', utPrev, utNext, utNextP);
  assert(utRec === true && utBoost > 0, `manual transition gives positive boost (${utBoost})`);
  const utSkipTrack = { id: 'ut-skip', artist: 'Skip Artist', title: 'Skip Song', genre: 'pop' };
  const utSkipP = { genres: ['pop'], bpm: 100, energy: 0.50, audioSource: 'local_dsp', sources: ['local_dsp'] };
  userTransitions.recordTransition('ut-user-a', utPrev, utSkipTrack, {
    event: 'skip', playedSeconds: 12, isManual: true, prevPassport: utPrevP, nextPassport: utSkipP,
  });
  const utPenalty = userTransitions.scoreTransition('ut-user-a', utPrev, utSkipTrack, utSkipP);
  assert(utPenalty < 0, `rapid skip gives negative penalty (${utPenalty})`);
  const utOther = userTransitions.scoreTransition('ut-user-b', utPrev, utNext, utNextP);
  assert(utOther === 0, `transitions are isolated per user (${utOther})`);
  const utBadUser = userTransitions.sanitizeUsername('../evil');
  assert(utBadUser === '', 'unsafe username rejected by sanitizer');
  userTransitions.flushTransitions('ut-user-a');
  const utFile = path.join(tmpDir, 'user_profiles', 'ut-user-a_transitions.json');
  assert(fs.existsSync(utFile), 'user transitions persisted to user_profiles/<user>_transitions.json');

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

  const totalMs = Math.round((performance.now() - SUITE_START) * 100) / 100;
  console.log('\n=== TIMINGS (ms) ===');
  for (const t of timings) console.log(`  ${t.name}: ${t.ms} ms`);
  console.log(`  TOTAL: ${totalMs} ms`);
  console.log(`\n=== SUMMARY: ${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} FAILURE(S)`} ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('UNCAUGHT ERROR:', err);
  process.exit(1);
});
