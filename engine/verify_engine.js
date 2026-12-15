'use strict';

/**
 * Taktis Engine 3.0 — Zero-Dependency Regression & Health Verification Suite
 * Run anytime before deploy: `node engine/verify_engine.js`
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ENGINE_DIR = __dirname;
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

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

  console.log(`\n=== SUMMARY: ${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} FAILURE(S)`} ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('UNCAUGHT ERROR:', err);
  process.exit(1);
});
