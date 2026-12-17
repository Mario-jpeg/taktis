'use strict';

/**
 * Taktis Engine 3.0 — 3D Micro-Genre Matrix & Continuous Transition Graph
 *
 * Loaded from static atlas `engine/data/genre_atlas.json` (zero runtime APIs).
 * Each canonical micro-genre is a node in a [0.0 .. 1.0]^3 sonic space:
 *   X: Acoustic / Organic (0.0)   <--->  Synthetic / Electronic (1.0)
 *   Y: Ambient / Intimate (0.0)   <--->  Extreme / Aggressive   (1.0)
 *   Z: Melodic / Sung (0.0)       <--->  Rhythmic / Experimental (1.0)
 *
 * Affinity calculation (3-tier):
 *   1. Weighted shortest/strongest path on the graph (BFS/Dijkstra, max 3 hops).
 *   2. Fallback 3D Euclidean proximity with fixed macro-mismatch penalty (DIFF_MACRO_PENALTY).
 *   3. Token-matching on unknown/compound genre names (e.g. "post-progressive blackened folk").
 */

const fs = require('fs');
const path = require('path');

const GENRE_ATLAS_PATH = path.join(__dirname, 'data', 'genre_atlas.json');
const GENRE_MATRIX_DATA_PATH = path.join(__dirname, 'genre_matrix_data.json');
const MATRIX_DATA = JSON.parse(fs.readFileSync(GENRE_MATRIX_DATA_PATH, 'utf8'));
const DIFF_MACRO_PENALTY = Number(MATRIX_DATA.diffMacroPenalty) || 0.28;
const MACRO_VETO_THRESHOLD = Number(MATRIX_DATA.macroVetoThreshold) || 0.20;
const SONIC_PAIR_OVERRIDES = MATRIX_DATA.sonicPairOverrides || {};

/**
 * Universal Macro-Family Compatibility Matrix (symmetric).
 *   - Same macro: 1.00
 *   - Soft bridges between adjacent families: 0.65 .. 0.85
 *   - Mathematical veto between incompatible families: 0.05 .. 0.10
 * Replaces per-genre `if` patches across queue & discovery engines.
 */
const MACRO_COMPATIBILITY_MATRIX = MATRIX_DATA.macroCompatibilityMatrix || {
  blues: {
    blues: 1.0, rock: 0.80, 'funk-soul': 0.82, jazz: 0.80, italian: 0.72, indie: 0.65,
    pop: 0.10, electronic: 0.07, hiphop: 0.08, metal: 0.09, latin: 0.10, classical: 0.10, comedy: 0.06, specialty: 0.05,
  },
  classical: {
    classical: 1.0, jazz: 0.65,
    blues: 0.10, indie: 0.10, rock: 0.10, pop: 0.08, electronic: 0.08, 'funk-soul': 0.08,
    hiphop: 0.06, metal: 0.07, latin: 0.08, italian: 0.10, comedy: 0.05, specialty: 0.05,
  },
  comedy: {
    comedy: 1.0,
    blues: 0.06, classical: 0.05, electronic: 0.06, 'funk-soul': 0.06, hiphop: 0.06,
    indie: 0.06, italian: 0.08, jazz: 0.05, latin: 0.06, metal: 0.06, pop: 0.08, rock: 0.06, specialty: 0.05,
  },
  electronic: {
    electronic: 1.0, pop: 0.82, indie: 0.76, 'funk-soul': 0.72, hiphop: 0.68, latin: 0.65,
    rock: 0.10, metal: 0.08, blues: 0.07, classical: 0.08, jazz: 0.10, italian: 0.65, comedy: 0.06, specialty: 0.05,
  },
  'funk-soul': {
    'funk-soul': 1.0, blues: 0.82, jazz: 0.82, pop: 0.78, hiphop: 0.75, electronic: 0.72,
    latin: 0.70, rock: 0.68, indie: 0.68, italian: 0.72,
    metal: 0.07, classical: 0.08, comedy: 0.06, specialty: 0.05,
  },
  hiphop: {
    hiphop: 1.0, 'funk-soul': 0.75, pop: 0.70, electronic: 0.68, latin: 0.70,
    italian: 0.09, rock: 0.09, indie: 0.10, metal: 0.09, blues: 0.08, jazz: 0.65, classical: 0.06, comedy: 0.06, specialty: 0.05,
  },
  indie: {
    indie: 1.0, rock: 0.85, pop: 0.84, electronic: 0.76, italian: 0.74, 'funk-soul': 0.68, blues: 0.65,
    metal: 0.10, hiphop: 0.10, latin: 0.10, jazz: 0.65, classical: 0.10, comedy: 0.06, specialty: 0.05,
  },
  italian: {
    italian: 1.0, pop: 0.78, indie: 0.74, blues: 0.72, 'funk-soul': 0.72, rock: 0.70,
    electronic: 0.65, latin: 0.65, jazz: 0.65,
    hiphop: 0.09, metal: 0.07, classical: 0.10, comedy: 0.08, specialty: 0.05,
  },
  jazz: {
    jazz: 1.0, 'funk-soul': 0.82, blues: 0.80, latin: 0.72, classical: 0.65, hiphop: 0.65, indie: 0.65, italian: 0.65,
    rock: 0.10, pop: 0.10, electronic: 0.10, metal: 0.06, comedy: 0.05, specialty: 0.05,
  },
  latin: {
    latin: 1.0, pop: 0.78, 'funk-soul': 0.70, jazz: 0.72, hiphop: 0.70, electronic: 0.65, italian: 0.65,
    rock: 0.09, indie: 0.10, metal: 0.05, blues: 0.10, classical: 0.08, comedy: 0.06, specialty: 0.05,
  },
  metal: {
    metal: 1.0, rock: 0.80,
    pop: 0.07, electronic: 0.08, hiphop: 0.09, 'funk-soul': 0.07, jazz: 0.06, blues: 0.09,
    latin: 0.05, italian: 0.07, indie: 0.10, classical: 0.07, comedy: 0.06, specialty: 0.05,
  },
  pop: {
    pop: 1.0, indie: 0.84, electronic: 0.82, 'funk-soul': 0.78, latin: 0.78, italian: 0.78,
    hiphop: 0.70, rock: 0.68,
    metal: 0.07, blues: 0.10, jazz: 0.10, classical: 0.08, comedy: 0.08, specialty: 0.05,
  },
  rock: {
    rock: 1.0, indie: 0.85, metal: 0.80, blues: 0.80, italian: 0.70, 'funk-soul': 0.68, pop: 0.68,
    electronic: 0.10, hiphop: 0.09, latin: 0.09, jazz: 0.10, classical: 0.10, comedy: 0.06, specialty: 0.05,
  },
  specialty: {
    specialty: 1.0,
    blues: 0.05, classical: 0.05, comedy: 0.05, electronic: 0.05, 'funk-soul': 0.05, hiphop: 0.05,
    indie: 0.05, italian: 0.05, jazz: 0.05, latin: 0.05, metal: 0.05, pop: 0.05, rock: 0.05,
  },
};

const SONIC_MACRO_OVERRIDES = {
  'italian-hiphop': 'hiphop',
  'italian-trap': 'hiphop',
  'italian-rock': 'rock',
  'italian-glam-rock': 'rock',
  'italian-funk': 'funk-soul',
};

function getGenreMacro(genreOrSlug) {
  if (!genreOrSlug) return 'other';
  const desc = resolveGenreDescriptor(String(genreOrSlug));
  const slug = desc?.slug || String(genreOrSlug);
  if (SONIC_MACRO_OVERRIDES[slug]) return SONIC_MACRO_OVERRIDES[slug];
  return String(desc?.macro || GENRE_NODES[genreOrSlug]?.macro || 'other').toLowerCase();
}

function getMacroCompatibility(macroA, macroB) {
  const a = String(macroA || '').toLowerCase();
  const b = String(macroB || '').toLowerCase();
  if (!a || !b) return 0.5;
  if (a === b) return 1.0;
  const rowA = MACRO_COMPATIBILITY_MATRIX[a];
  if (rowA && typeof rowA[b] === 'number') return rowA[b];
  const rowB = MACRO_COMPATIBILITY_MATRIX[b];
  if (rowB && typeof rowB[a] === 'number') return rowB[a];
  return 0.10;
}

function isMacroVetoed(gA, gB) {
  const mA = getGenreMacro(gA);
  const mB = getGenreMacro(gB);
  if (mA === 'other' || mB === 'other') return false;
  return getMacroCompatibility(mA, mB) <= MACRO_VETO_THRESHOLD;
}

function loadGenreAtlas() {
  const raw = MATRIX_DATA.nodes || JSON.parse(fs.readFileSync(GENRE_ATLAS_PATH, 'utf8'));
  const nodes = {};
  for (const [slug, entry] of Object.entries(raw || {})) {
    if (!entry || !Array.isArray(entry.coords)) continue;
    const macro = String(entry.macro || entry.family || 'other').trim();
    nodes[slug] = {
      macro,
      family: macro, // backwards-compatible alias
      aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
      coords: entry.coords.slice(0, 3).map((v) => Math.max(0, Math.min(1, Number(v) || 0))),
      neighbors: (entry.neighbors && typeof entry.neighbors === 'object') ? { ...entry.neighbors } : {},
    };
  }
  return nodes;
}

const GENRE_NODES = loadGenreAtlas();

// =============================================================================
// ALIAS DICTIONARY: Maps 400+ raw Last.fm / MusicBrainz / Deezer / ID3
// tags into canonical micro-genre slugs in GENRE_NODES.
// =============================================================================
const RAW_TAG_ALIASES = {
  // Rock
  'rock': 'alt-rock',
  'classic rock': 'classic-rock',
  '70s rock': 'classic-rock',
  '60s rock': 'classic-rock',
  'arena rock': 'classic-rock',
  'hard rock': 'hard-rock',
  'blues rock': 'blues-rock',
  'southern rock': 'southern-rock',
  'glam rock': 'glam-rock',
  'glam': 'glam-rock',
  'art rock': 'art-rock',
  'progressive rock': 'prog-rock',
  'prog rock': 'prog-rock',
  'prog': 'prog-rock',
  'psychedelic rock': 'psychedelic-rock',
  'psych rock': 'psychedelic-rock',
  'psychedelic': 'psychedelic-pop',
  'neo-psychedelia': 'psychedelic-pop',
  'neo psychedelia': 'psychedelic-pop',
  'stoner rock': 'stoner-rock',
  'desert rock': 'stoner-rock',
  'garage rock': 'garage-rock',
  'garage': 'garage-rock',
  'alternative rock': 'alt-rock',
  'alternative': 'alt-rock',
  'alt rock': 'alt-rock',
  'alt-rock': 'alt-rock',
  'grunge': 'grunge',
  'post-grunge': 'post-grunge',
  'post grunge': 'post-grunge',
  'britpop': 'britpop',
  'pop rock': 'pop-rock',
  'pop-rock': 'pop-rock',
  'soft rock': 'soft-rock',
  'yacht rock': 'yacht-rock',
  'power pop': 'power-pop',
  'funk rock': 'funk-rock',
  'rap rock': 'rap-rock',
  'rapcore': 'rap-rock',
  'experimental rock': 'experimental-rock',
  'math rock': 'math-rock',
  'post-rock': 'post-rock',
  'post rock': 'post-rock',
  'noise rock': 'noise-rock',
  'industrial rock': 'industrial-rock',
  'industrial': 'industrial-rock',

  // Punk / Post-punk / Emo
  'punk': 'punk-rock',
  'punk rock': 'punk-rock',
  'pop punk': 'pop-punk',
  'pop-punk': 'pop-punk',
  'emo': 'emo',
  'midwest emo': 'emo',
  'post-hardcore': 'post-hardcore',
  'post hardcore': 'post-hardcore',
  'hardcore': 'hardcore-punk',
  'hardcore punk': 'hardcore-punk',
  'ska': 'ska-punk',
  'ska punk': 'ska-punk',
  'post-punk': 'post-punk',
  'post punk': 'post-punk',
  'post-punk revival': 'post-punk-revival',
  'dance-punk': 'dance-punk',
  'dance punk': 'dance-punk',
  'gothic rock': 'gothic-rock',
  'goth rock': 'gothic-rock',
  'goth': 'gothic-rock',
  'new wave': 'new-wave',
  '80s': 'new-wave',

  // Metal
  'metal': 'heavy-metal',
  'heavy metal': 'heavy-metal',
  'alternative metal': 'alt-metal',
  'alt metal': 'alt-metal',
  'nu metal': 'nu-metal',
  'nu-metal': 'nu-metal',
  'industrial metal': 'industrial-metal',
  'metalcore': 'metalcore',
  'thrash metal': 'thrash-metal',
  'thrash': 'thrash-metal',
  'groove metal': 'groove-metal',
  'progressive metal': 'prog-metal',
  'prog metal': 'prog-metal',
  'power metal': 'power-metal',
  'symphonic metal': 'symphonic-metal',
  'gothic metal': 'gothic-metal',
  'doom metal': 'doom-metal',
  'sludge metal': 'sludge-metal',
  'melodic death metal': 'melodic-death',
  'death metal': 'death-metal',
  'deathcore': 'death-metal',
  'black metal': 'black-metal',

  // Indie / Dream / Folk
  'indie': 'indie-pop',
  'indie rock': 'indie-rock',
  'indie pop': 'indie-pop',
  'bedroom pop': 'bedroom-pop',
  'dream pop': 'dream-pop',
  'dreampop': 'dream-pop',
  'shoegaze': 'shoegaze',
  'psychedelic pop': 'psychedelic-pop',
  'chillwave': 'chillwave',
  'indietronica': 'indietronica',
  'ambient pop': 'ambient-pop',
  'indie folk': 'indie-folk',
  'chamber pop': 'chamber-pop',
  'baroque pop': 'baroque-pop',
  'folk': 'folk',
  'folk rock': 'indie-folk',
  'singer-songwriter': 'singer-songwriter',
  'singer songwriter': 'singer-songwriter',
  'acoustic': 'acoustic-ballad',
  'ballad': 'acoustic-ballad',
  'country': 'country',
  'country rock': 'country-rock',
  'americana': 'folk',

  // Pop / Synth / Hyperpop / Asian Pop
  'pop': 'mainstream-pop',
  'dance pop': 'dance-pop',
  'dance-pop': 'dance-pop',
  'dance': 'dance-pop',
  'disco': 'disco-funk',
  'disco pop': 'disco-pop',
  'electropop': 'electropop',
  'electro pop': 'electropop',
  'electro-pop': 'electropop',
  'synthpop': 'synth-pop',
  'synth-pop': 'synth-pop',
  'synth pop': 'synth-pop',
  'alt-pop': 'alt-pop',
  'alt pop': 'alt-pop',
  'alternative pop': 'alt-pop',
  'art pop': 'art-pop',
  'adult contemporary': 'adult-contemporary',
  'hyperpop': 'hyperpop',
  'hyper-pop': 'hyperpop',
  'deconstructed club': 'deconstructed-club',
  'deconstructed': 'deconstructed-club',
  'hip-house': 'hip-house',
  'hip house': 'hip-house',
  'hiphouse': 'hip-house',
  'hip hop house': 'hip-house',
  'pc music': 'hyperpop',
  'brat': 'hyperpop',
  'bubblegum bass': 'bubblegum-bass',
  'electroclash': 'electroclash',
  'experimental electronic': 'electroclash',
  'club': 'club-pop',
  'club pop': 'club-pop',
  'club music': 'club-pop',
  'ballroom': 'club-pop',
  'jersey club': 'club-pop',
  'k-pop': 'k-pop',
  'kpop': 'k-pop',
  'korean pop': 'k-pop',
  'j-pop': 'j-pop',
  'jpop': 'j-pop',
  'japanese pop': 'j-pop',
  'city pop': 'city-pop',
  'citypop': 'city-pop',
  'shibuya-kei': 'shibuya-kei',
  'anime': 'anime-ost',
  'j-rock': 'alt-rock',

  // Funk / Soul / R&B / Jazz
  'jazz': 'jazz',
  'smooth jazz': 'smooth-jazz',
  'acid jazz': 'acid-jazz',
  'nu jazz': 'nu-jazz',
  'nu-jazz': 'nu-jazz',
  'jazz fusion': 'jazz-fusion',
  'fusion': 'jazz-fusion',
  'jazz funk': 'jazz-funk',
  'jazz-funk': 'jazz-funk',
  'funk': 'funk',
  'p-funk': 'funk',
  'disco funk': 'disco-funk',
  'disco-funk': 'disco-funk',
  'boogie': 'boogie',
  'post-disco': 'boogie',
  'synth funk': 'synth-funk',
  'synth-funk': 'synth-funk',
  'nu disco': 'nu-disco',
  'nu-disco': 'nu-disco',
  'soul': 'soul',
  'motown': 'soul',
  'neo soul': 'neo-soul',
  'neo-soul': 'neo-soul',
  'quiet storm': 'quiet-storm',
  'r&b': 'rnb-modern',
  'rnb': 'rnb-modern',
  'rhythm and blues': 'rnb-classic',
  'contemporary r&b': 'rnb-modern',
  'alternative r&b': 'alt-rnb',
  'alt r&b': 'alt-rnb',
  'alt-rnb': 'alt-rnb',
  'pbr&b': 'alt-rnb',
  'blues': 'blues',
  'gospel': 'gospel',
  'bossa nova': 'bossa-nova',
  'mpb': 'mpb',

  // Electronic / Club
  'electronic': 'indietronica',
  'electronica': 'indietronica',
  'electro': 'indietronica',
  'house': 'house',
  'french house': 'french-house',
  'french touch': 'french-house',
  'filter house': 'french-house',
  'deep house': 'deep-house',
  'tech house': 'tech-house',
  'electro house': 'electro-house',
  'edm': 'edm-bigroom',
  'big room': 'edm-bigroom',
  'progressive house': 'edm-bigroom',
  'eurodance': 'eurodance',
  'italo disco': 'italo-disco',
  'italo-disco': 'italo-disco',
  'synthwave': 'synthwave',
  'retrowave': 'synthwave',
  'darkwave': 'darkwave',
  'coldwave': 'darkwave',
  'ebm': 'ebm',
  'techno': 'techno',
  'hard techno': 'hard-techno',
  'melodic techno': 'melodic-techno',
  'trance': 'trance',
  'uk garage': 'uk-garage',
  '2-step': 'uk-garage',
  'garage house': 'uk-garage',
  'drum and bass': 'drum-and-bass',
  'dnb': 'drum-and-bass',
  'jungle': 'drum-and-bass',
  'dubstep': 'dubstep',
  'brostep': 'dubstep',
  'future bass': 'trap-electronic',
  'electronic trap': 'trap-electronic',
  'breakbeat': 'breakbeat',
  'big beat': 'breakbeat',
  'trip-hop': 'trip-hop',
  'trip hop': 'trip-hop',
  'downtempo': 'downtempo',
  'chillout': 'downtempo',
  'chill': 'downtempo',
  'lounge': 'downtempo',
  'ambient': 'ambient',
  'phonk': 'phonk',
  'drift phonk': 'phonk',

  // Hip-Hop / Rap
  'hip-hop': 'hip-hop-classic',
  'hip hop': 'hip-hop-classic',
  'rap': 'hip-hop-modern',
  'boom bap': 'hip-hop-classic',
  'old school hip-hop': 'hip-hop-classic',
  'west coast hip-hop': 'hip-hop-classic',
  'east coast hip-hop': 'hip-hop-classic',
  'gangsta rap': 'hip-hop-classic',
  'jazz rap': 'jazz-rap',
  'conscious hip-hop': 'jazz-rap',
  'alternative hip-hop': 'alt-hiphop',
  'abstract hip-hop': 'alt-hiphop',
  'experimental hip-hop': 'alt-hiphop',
  'cloud rap': 'alt-hiphop',
  'trap': 'trap',
  'southern hip-hop': 'trap',
  'drill': 'drill',
  'uk drill': 'drill',
  'emo rap': 'emo-rap',
  'lo-fi': 'lo-fi-hiphop',
  'lofi': 'lo-fi-hiphop',
  'lo-fi hip-hop': 'lo-fi-hiphop',

  // Italian Scene
  'italian': 'italian-pop',
  'musica italiana': 'italian-pop',
  'italian pop': 'italian-pop',
  'pop italiano': 'italian-pop',
  'cantautorato': 'cantautorato',
  'cantautori': 'cantautorato',
  'italian singer-songwriter': 'cantautorato',
  'italian indie': 'italian-indie',
  'indie italiano': 'italian-indie',
  'itpop': 'italian-indie',
  'italian funk': 'italian-funk',
  'napoli': 'italian-funk',
  'neapolitan': 'italian-funk',
  'mediterranean': 'italian-funk',
  'italian rock': 'italian-rock',
  'rock italiano': 'italian-rock',
  'italian rap': 'italian-hiphop',
  'rap italiano': 'italian-hiphop',
  'hip-hop italiano': 'italian-hiphop',
  'italian hip-hop': 'italian-hiphop',
  'italian trap': 'italian-trap',
  'trap italiana': 'italian-trap',
  'demenziale': 'italian-satire',
  'italian comedy': 'italian-satire',
  'satira': 'italian-satire',

  // Latin / Afro / Reggae
  'latin': 'latin-pop',
  'latin pop': 'latin-pop',
  'reggaeton': 'reggaeton',
  'urbano latino': 'reggaeton',
  'latin trap': 'latin-trap',
  'salsa': 'salsa-bachata',
  'bachata': 'salsa-bachata',
  'latin jazz': 'latin-jazz',
  'samba': 'samba',
  'afrobeats': 'afrobeats',
  'afrobeat': 'afrobeats',
  'afropop': 'afrobeats',
  'amapiano': 'amapiano',
  'dancehall': 'dancehall',
  'reggae': 'reggae',
  'dub': 'dub',

  // Classical / OST / Specialty
  'classical': 'classical',
  'orchestral': 'classical',
  'opera': 'classical',
  'modern classical': 'modern-classical',
  'neoclassical': 'modern-classical',
  'piano': 'modern-classical',
  'soundtrack': 'cinematic-score',
  'film score': 'cinematic-score',
  'score': 'cinematic-score',
  'video game music': 'cinematic-score',
  'comedy': 'comedy-music',
  'parody': 'comedy-music',
  'novelty': 'comedy-music',
  'funny': 'comedy-music',
  'humour': 'comedy-music',
  'humor': 'comedy-music',
  'satire': 'comedy-music',
  'children': 'children-cartoon',
  'kids': 'children-cartoon',
  'cartoon': 'children-cartoon',
  'christmas': 'holiday',
  'holiday': 'holiday',
  'xmas': 'holiday',
};

// Merge aliases from genre_atlas.json into RAW_TAG_ALIASES (supports both hyphen and underscore forms)
for (const [slug, node] of Object.entries(GENRE_NODES)) {
  const slugSpace = slug.replace(/-/g, ' ');
  const slugUnder = slug.replace(/-/g, '_');
  if (!RAW_TAG_ALIASES[slug]) RAW_TAG_ALIASES[slug] = slug;
  if (!RAW_TAG_ALIASES[slugSpace]) RAW_TAG_ALIASES[slugSpace] = slug;
  if (!RAW_TAG_ALIASES[slugUnder]) RAW_TAG_ALIASES[slugUnder] = slug;
  for (const alias of node.aliases || []) {
    const clean = String(alias || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[_\s]+/g, ' ')
      .trim();
    if (clean && !RAW_TAG_ALIASES[clean]) {
      RAW_TAG_ALIASES[clean] = slug;
    }
    const cleanSlug = clean.replace(/\s+/g, '-');
    if (cleanSlug && !RAW_TAG_ALIASES[cleanSlug]) {
      RAW_TAG_ALIASES[cleanSlug] = slug;
    }
  }
}

const TOKEN_GENRE_FALLBACKS = {
  progressive: 'prog-rock',
  prog: 'prog-rock',
  blackened: 'black-metal',
  black: 'black-metal',
  death: 'death-metal',
  symphonic: 'symphonic-metal',
  melodic: 'melodic-death',
  psychedelic: 'psychedelic-rock',
  psych: 'psychedelic-rock',
  acoustic: 'acoustic-blues',
  electronic: 'indietronica',
  electro: 'electro-house',
  synth: 'synth-pop',
  neapolitan: 'neapolitan-blues',
  napoli: 'neapolitan-blues',
  napoletano: 'neapolitan-blues',
  partenopeo: 'neapolitan-blues',
  italian: 'italian-pop',
  italiano: 'italian-pop',
  italiana: 'italian-pop',
  cantautore: 'cantautorato',
  cantautori: 'cantautorato',
  classical: 'classical',
  orchestral: 'classical',
  ambient: 'ambient',
  experimental: 'experimental-rock',
  post: 'post-rock',
  indie: 'indie-rock',
  alternative: 'alt-rock',
  alt: 'alt-rock',
  dark: 'darkwave',
  chamber: 'chamber-pop',
  baroque: 'baroque-pop',
  folk: 'folk',
  blues: 'blues',
  jazz: 'jazz',
  funk: 'funk',
  soul: 'soul',
  disco: 'disco-funk',
  rock: 'classic-rock',
  metal: 'heavy-metal',
  punk: 'punk-rock',
  pop: 'mainstream-pop',
  hiphop: 'hip-hop-classic',
  hip: 'hip-hop-classic',
  rap: 'hip-hop-modern',
  trap: 'trap',
  house: 'house',
  techno: 'techno',
  trance: 'trance',
  latin: 'latin-pop',
  reggae: 'reggae',
  dub: 'dub',
  rnb: 'rnb-modern',
};

const ALL_GENRE_IDS = Object.keys(GENRE_NODES);
const GENRE_INDEX = new Map(ALL_GENRE_IDS.map((id, idx) => [id, idx]));
const GENRE_COUNT = ALL_GENRE_IDS.length;
const hopMatrix = new Uint8Array(GENRE_COUNT * GENRE_COUNT);
const compatMatrix = new Float32Array(GENRE_COUNT * GENRE_COUNT);

const byGenre = GENRE_INDEX;
const byMacro = new Map();
for (const [slug, node] of Object.entries(GENRE_NODES)) {
  const macro = String(node.macro || node.family || 'other');
  if (!byMacro.has(macro)) byMacro.set(macro, []);
  byMacro.get(macro).push(GENRE_INDEX.get(slug));
}
const byScene = new Map();
for (const [slug, node] of Object.entries(GENRE_NODES)) {
  const scene = node.macro === 'italian' ? 'italian'
    : slug === 'j-pop' || slug === 'city-pop' || slug === 'anime-ost' ? 'jpop'
    : slug === 'k-pop' ? 'kpop'
    : node.macro === 'latin' ? 'latin'
    : slug === 'french-house' ? 'french'
    : 'global';
  if (!byScene.has(scene)) byScene.set(scene, []);
  byScene.get(scene).push(GENRE_INDEX.get(slug));
}
function buildContextIndex(source) {
  const index = new Map();
  for (const [context, slugs] of Object.entries(source || {})) {
    index.set(context, (slugs || []).map((slug) => GENRE_INDEX.get(slug)).filter((idx) => idx !== undefined));
  }
  return index;
}
const byEcosystem = buildContextIndex(MATRIX_DATA.ecosystemGenres);
const bySeasonalLock = buildContextIndex(MATRIX_DATA.seasonalGenres);

// Build symmetric adjacency map (so A->B guarantees B->A)
const ADJACENCY = new Map();
for (const id of ALL_GENRE_IDS) {
  ADJACENCY.set(id, new Map());
}
for (const [id, node] of Object.entries(GENRE_NODES)) {
  for (const [nbr, w] of Object.entries(node.neighbors || {})) {
    if (!ADJACENCY.has(nbr)) continue;
    const prevA = ADJACENCY.get(id).get(nbr) || 0;
    if (w > prevA) ADJACENCY.get(id).set(nbr, w);
    const prevB = ADJACENCY.get(nbr).get(id) || 0;
    if (w > prevB) ADJACENCY.get(nbr).set(id, w);
  }
}

// Precompute strongest path affinity matrix (multiplicative Dijkstra across all ~120 nodes, <5ms)
let PATH_AFFINITY = new Map();

function recomputeAllPairsAffinity() {
  PATH_AFFINITY = new Map();
  hopMatrix.fill(255);
  compatMatrix.fill(0);
  for (const startId of ALL_GENRE_IDS) {
    const best = new Map([[startId, 1.0]]);
    const hops = new Map([[startId, 0]]);
    const prev = new Map();
    // Simple priority queue via sorted array (~120 nodes -> instantaneous)
    const queue = [{ id: startId, score: 1.0, hop: 0 }];
    while (queue.length > 0) {
      queue.sort((a, b) => b.score - a.score);
      const cur = queue.shift();
      if (cur.score < (best.get(cur.id) || 0) - 1e-6) continue;
      if (cur.hop >= 3) continue; // Cap transitive walk at max 3 hops
      const nbrs = ADJACENCY.get(cur.id);
      if (!nbrs) continue;
      for (const [nId, edgeW] of nbrs.entries()) {
        // Pure multiplicative path weight along edges (e.g. A->B 0.88 * B->C 0.75 = 0.66)
        const nextScore = cur.score * edgeW;
        if (nextScore > (best.get(nId) || 0) + 1e-4) {
          best.set(nId, nextScore);
          hops.set(nId, cur.hop + 1);
          prev.set(nId, cur.id);
          queue.push({ id: nId, score: nextScore, hop: cur.hop + 1 });
        }
      }
    }
    PATH_AFFINITY.set(startId, { best, hops, prev });
    const startIndex = GENRE_INDEX.get(startId);
    for (const endId of ALL_GENRE_IDS) {
      const flatIndex = startIndex * GENRE_COUNT + GENRE_INDEX.get(endId);
      hopMatrix[flatIndex] = hops.has(endId) ? hops.get(endId) : 255;
    }
  }
  for (let a = 0; a < GENRE_COUNT; a++) {
    for (let b = 0; b < GENRE_COUNT; b++) {
      compatMatrix[a * GENRE_COUNT + b] = computeExactGenreProximity(ALL_GENRE_IDS[a], ALL_GENRE_IDS[b]);
    }
  }
}

recomputeAllPairsAffinity();

/**
 * Dynamically reinforce edges between micro-genres that frequently co-occur
 * on the same tracks in the user's library (data-driven topology learning).
 */
function learnCooccurrenceEdges(passportsIterable) {
  const pairCounts = new Map();
  const nodeCounts = new Map();

  for (const p of passportsIterable) {
    const gs = Array.isArray(p?.genres) ? p.genres.filter((g) => GENRE_NODES[g]) : [];
    const uniq = [...new Set(gs)];
    for (const g of uniq) {
      nodeCounts.set(g, (nodeCounts.get(g) || 0) + 1);
    }
    for (let i = 0; i < uniq.length; i++) {
      for (let j = i + 1; j < uniq.length; j++) {
        const a = uniq[i] < uniq[j] ? uniq[i] : uniq[j];
        const b = uniq[i] < uniq[j] ? uniq[j] : uniq[i];
        const k = `${a}|${b}`;
        pairCounts.set(k, (pairCounts.get(k) || 0) + 1);
      }
    }
  }

  let reinforced = 0;
  for (const [pairKey, cnt] of pairCounts.entries()) {
    if (cnt < 4) continue;
    const [a, b] = pairKey.split('|');
    // Never bridge specialty quarantines automatically
    if (GENRE_NODES[a].family === 'specialty' || GENRE_NODES[b].family === 'specialty') continue;
    const denom = Math.sqrt((nodeCounts.get(a) || 1) * (nodeCounts.get(b) || 1));
    const cosine = cnt / Math.max(denom, 1);
    if (cosine >= 0.16) {
      const learnedW = Math.min(0.86, 0.58 + cosine * 0.65);
      const curA = ADJACENCY.get(a).get(b) || 0;
      if (learnedW > curA) {
        ADJACENCY.get(a).set(b, learnedW);
        ADJACENCY.get(b).set(a, learnedW);
        reinforced++;
      }
    }
  }

  if (reinforced > 0) {
    recomputeAllPairsAffinity();
  }
  return reinforced;
}

/**
 * Map a raw tag string (from Last.fm, MusicBrainz, Deezer, ID3)
 * to one canonical micro-genre slug (or null if noise/non-genre).
 */
function normalizeRawTagToGenre(rawTag) {
  if (!rawTag || typeof rawTag !== 'string') return null;
  const cleaned = rawTag
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\s]+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2) return null;

  // Direct canonical hit
  const slugged = cleaned.replace(/\s+/g, '-');
  if (GENRE_NODES[slugged]) return slugged;

  // Direct alias hit
  if (RAW_TAG_ALIASES[cleaned]) return RAW_TAG_ALIASES[cleaned];
  if (RAW_TAG_ALIASES[slugged]) return RAW_TAG_ALIASES[slugged];

  // Substring matching (longest alias first for specificity: "melodic death metal" before "metal").
  // Short aliases (e.g. "k pop", "k-pop", "kpop") require token boundaries so "folk pop" never matches "k-pop".
  let bestKey = null;
  for (const [alias, target] of Object.entries(RAW_TAG_ALIASES)) {
    if (alias.length < 4) continue;
    let matched = false;
    if (alias.length < 8) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matched = new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(cleaned);
    } else {
      matched = cleaned.includes(alias);
    }
    if (matched && (!bestKey || alias.length > bestKey.length)) {
      bestKey = alias;
    }
  }
  if (bestKey) return RAW_TAG_ALIASES[bestKey];

  return null;
}

/**
 * 3D Euclidean proximity in [0, 1]^3 space, normalized to [0..1].
 * Max possible distance in [0, 1]^3 is sqrt(3) ~= 1.732.
 */
function compute3DCoordSimilarity(coordsA, coordsB) {
  if (!coordsA || !coordsB) return 0.5;
  const dx = (coordsA[0] || 0) - (coordsB[0] || 0);
  const dy = (coordsA[1] || 0) - (coordsB[1] || 0);
  const dz = (coordsA[2] || 0) - (coordsB[2] || 0);
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return Math.max(0, Math.exp(-dist * 1.9));
}

/**
 * Resolve a canonical slug, alias, or unknown/compound genre name (via token-matching)
 * into a 3D descriptor `{ slug, macro, macros, coords, isExactNode }`.
 */
const GENRE_DESCRIPTOR_CACHE = new Map();
function resolveGenreDescriptor(rawOrSlug) {
  if (!rawOrSlug || typeof rawOrSlug !== 'string') return null;
  const cachedDesc = GENRE_DESCRIPTOR_CACHE.get(rawOrSlug);
  if (cachedDesc !== undefined) return cachedDesc;
  const computedDesc = resolveGenreDescriptorUncached(rawOrSlug);
  if (computedDesc) GENRE_DESCRIPTOR_CACHE.set(rawOrSlug, computedDesc);
  return computedDesc;
}

function resolveGenreDescriptorUncached(rawOrSlug) {
  if (!rawOrSlug || typeof rawOrSlug !== 'string') return null;
  const normInput = rawOrSlug
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\s]+/g, ' ')
    .trim();
  const sluggedInput = normInput.replace(/\s+/g, '-');
  const exactDirect = GENRE_NODES[rawOrSlug]
    ? rawOrSlug
    : (GENRE_NODES[sluggedInput] ? sluggedInput : (RAW_TAG_ALIASES[normInput] || RAW_TAG_ALIASES[sluggedInput] || null));
  if (exactDirect && GENRE_NODES[exactDirect]) {
    const node = GENRE_NODES[exactDirect];
    return {
      slug: exactDirect,
      macro: node.macro,
      macros: new Set([node.macro]),
      coords: node.coords,
      isExactNode: true,
    };
  }

  // Token-matching for unknown / compound genre names (e.g. "post-progressive blackened folk")
  const cleaned = normInput.replace(/[^a-z0-9\s\-_]/g, ' ').replace(/[_\s-]+/g, ' ').trim();
  if (!cleaned) return null;

  const tokens = cleaned.split(' ').filter((t) => t.length >= 2);
  const matchedSlugs = [];
  const usedIndices = new Set();

  // Check bigrams first (e.g. "blackened folk", "progressive rock", "neapolitan blues")
  for (let i = 0; i < tokens.length - 1; i++) {
    const bigram = `${tokens[i]} ${tokens[i + 1]}`;
    const bigramSlug = `${tokens[i]}-${tokens[i + 1]}`;
    const hit = GENRE_NODES[bigramSlug]
      ? bigramSlug
      : (RAW_TAG_ALIASES[bigram] || RAW_TAG_ALIASES[bigramSlug] || null);
    if (hit && GENRE_NODES[hit]) {
      matchedSlugs.push(hit);
      usedIndices.add(i);
      usedIndices.add(i + 1);
    }
  }

  // Then single tokens against canonical nodes, aliases, and stem fallbacks
  for (let i = 0; i < tokens.length; i++) {
    if (usedIndices.has(i)) continue;
    const tok = tokens[i];
    const hit = GENRE_NODES[tok]
      ? tok
      : (RAW_TAG_ALIASES[tok] || TOKEN_GENRE_FALLBACKS[tok] || null);
    if (hit && GENRE_NODES[hit]) {
      matchedSlugs.push(hit);
    }
  }

  const uniq = [...new Set(matchedSlugs)];
  if (uniq.length === 1) {
    const singleNode = GENRE_NODES[uniq[0]];
    return {
      slug: uniq[0],
      macro: singleNode.macro,
      macros: new Set([singleNode.macro]),
      coords: singleNode.coords,
      isExactNode: true,
    };
  }
  if (uniq.length === 0) {
    const substrHit = normalizeRawTagToGenre(rawOrSlug);
    if (substrHit && GENRE_NODES[substrHit]) {
      const node = GENRE_NODES[substrHit];
      return {
        slug: substrHit,
        macro: node.macro,
        macros: new Set([node.macro]),
        coords: node.coords,
        isExactNode: true,
      };
    }
    return null;
  }

  let sx = 0, sy = 0, sz = 0;
  const macros = new Set();
  for (const s of uniq) {
    const n = GENRE_NODES[s];
    sx += n.coords[0];
    sy += n.coords[1];
    sz += n.coords[2];
    macros.add(n.macro);
  }
  const len = uniq.length;
  return {
    slug: null,
    macro: [...macros][0],
    macros,
    coords: [
      Math.round((sx / len) * 1000) / 1000,
      Math.round((sy / len) * 1000) / 1000,
      Math.round((sz / len) * 1000) / 1000,
    ],
    isExactNode: false,
  };
}

/**
 * 3-tier Genre Proximity between two genres (canonical slugs or unknown compound names):
 *   1. Weighted path on the genre graph (max 3 hops, multiplicative edge weights)
 *   2. Fallback 3D Euclidean proximity with fixed macro-mismatch penalty (DIFF_MACRO_PENALTY)
 *   3. Token-matching vector fallback for unknown/compound genres
 */
function getSonicPairOverride(gA, gB) {
  const direct = SONIC_PAIR_OVERRIDES[`${gA}|${gB}`];
  const reverse = SONIC_PAIR_OVERRIDES[`${gB}|${gA}`];
  return Number.isFinite(direct) ? direct : (Number.isFinite(reverse) ? reverse : null);
}

function isSonicPairVetoed(gA, gB, threshold = 0.20) {
  const override = getSonicPairOverride(gA, gB);
  return override !== null && override <= threshold;
}

function computeExactGenreProximity(gA, gB) {
  if (gA === gB) return 1.0;
  const nodeA = GENRE_NODES[gA];
  const nodeB = GENRE_NODES[gB];
  if (!nodeA || !nodeB) return 0.15;
  const sonicOverride = getSonicPairOverride(gA, gB);
  if (sonicOverride !== null) return sonicOverride;
  const macroA = nodeA.macro || nodeA.family || 'other';
  const macroB = nodeB.macro || nodeB.family || 'other';
  if (macroA === 'specialty' || macroB === 'specialty') return 0.05;

  const macroCompat = getMacroCompatibility(macroA, macroB);
  if (macroCompat <= MACRO_VETO_THRESHOLD) return macroCompat;

  const graphScore = PATH_AFFINITY.get(gA)?.best?.get(gB) || 0.0;
  const coordSim = compute3DCoordSimilarity(nodeA.coords, nodeB.coords);
  if (graphScore > 0) {
    const rawSim = Math.min(1.0, graphScore * 0.85 + coordSim * 0.15);
    return macroA === macroB ? rawSim : Math.min(rawSim, rawSim * (0.35 + 0.65 * macroCompat));
  }
  if (macroA !== macroB) return Math.max(0.05, Math.min(0.65, coordSim * macroCompat));
  return Math.max(0.15, Math.min(0.65, coordSim));
}

function getGenreProximity(gA, gB) {
  if (!gA || !gB) return 0.15;
  if (gA === gB) return 1.0;

  // Fast RAM path for canonical genre slugs (precomputed compatMatrix, zero allocations)
  const fastIndexA = GENRE_INDEX.get(gA);
  const fastIndexB = GENRE_INDEX.get(gB);
  if (fastIndexA !== undefined && fastIndexB !== undefined) {
    return compatMatrix[fastIndexA * GENRE_COUNT + fastIndexB];
  }

  const descA = resolveGenreDescriptor(gA);
  const descB = resolveGenreDescriptor(gB);
  if (!descA || !descB) return 0.15;

  if (descA.isExactNode && descB.isExactNode) {
    const indexA = GENRE_INDEX.get(descA.slug);
    const indexB = GENRE_INDEX.get(descB.slug);
    if (indexA !== undefined && indexB !== undefined) {
      return compatMatrix[indexA * GENRE_COUNT + indexB];
    }
    return computeExactGenreProximity(descA.slug, descB.slug);
  }

  // Unknown / compound genre matched via token-matching
  if (descA.macros.has('specialty') || descB.macros.has('specialty')) return 0.05;
  const coordSim = compute3DCoordSimilarity(descA.coords, descB.coords);
  let bestMacroCompat = 0.05;
  for (const mA of descA.macros) {
    for (const mB of descB.macros) {
      const mc = getMacroCompatibility(mA, mB);
      if (mc > bestMacroCompat) bestMacroCompat = mc;
    }
  }
  if (bestMacroCompat <= MACRO_VETO_THRESHOLD) return bestMacroCompat;
  return Math.max(0.05, Math.min(0.85, coordSim * (bestMacroCompat >= 1 ? 1 : (0.35 + 0.65 * bestMacroCompat))));
}

function getGenreHopDistance(gA, gB) {
  if (!gA || !gB) return 99;
  if (gA === gB) return 0;
  const indexA = GENRE_INDEX.get(gA);
  const indexB = GENRE_INDEX.get(gB);
  if (indexA !== undefined && indexB !== undefined) {
    const hop = hopMatrix[indexA * GENRE_COUNT + indexB];
    return hop === 255 ? 99 : hop;
  }
  const h = PATH_AFFINITY.get(gA)?.hops?.get(gB);
  return typeof h === 'number' ? h : 99;
}

function getDirectNeighbors(genreId, limit = 8) {
  const nbrs = ADJACENCY.get(genreId);
  if (!nbrs) return [];
  return [...nbrs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, weight]) => ({ id, weight }));
}

/**
 * Compute a track's 3D position [x, y, z] from its 4 genres (40/30/20/10 weights),
 * refined by per-track acoustic features (energy, tempo, moods).
 */
const SLOT_WEIGHTS = Object.freeze([...(MATRIX_DATA.slotWeights || [0.55, 0.20, 0.15, 0.10])]);

function computeTrack3DCoords(genres4 = [], acoustics = null) {
  let x = 0.5, y = 0.5, z = 0.5, wSum = 0;
  let sx = 0, sy = 0, sz = 0;
  for (let i = 0; i < Math.min(4, genres4.length); i++) {
    const desc = resolveGenreDescriptor(genres4[i]);
    if (!desc) continue;
    const w = SLOT_WEIGHTS[i] || 0.10;
    sx += desc.coords[0] * w;
    sy += desc.coords[1] * w;
    sz += desc.coords[2] * w;
    wSum += w;
  }
  if (wSum > 0) {
    x = sx / wSum;
    y = sy / wSum;
    z = sz / wSum;
  }

  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  // Refine Y (Intensity) & Z (Groove/Tempo) & X (Organic/Electronic) with per-track acoustics in [0, 1]^3
  if (acoustics) {
    if (typeof acoustics.energy === 'number' && Number.isFinite(acoustics.energy)) {
      const realY = clamp01(acoustics.energy);
      y = y * 0.55 + realY * 0.45;
    }
    if (typeof acoustics.tempo === 'number' && acoustics.tempo > 40 && acoustics.tempo < 220) {
      const folded = acoustics.tempo < 82 ? acoustics.tempo * 2 : acoustics.tempo > 165 ? acoustics.tempo / 2 : acoustics.tempo;
      // Groove pocket peaks around 100-132 BPM mapped to [0.2 .. 1.0]
      const groovePeak = Math.max(0.2, Math.min(1.0, 1.0 - Math.abs(folded - 116) / 48));
      z = z * 0.72 + groovePeak * 0.28;
    }
    if (Array.isArray(acoustics.moods) && acoustics.moods.length > 0) {
      let xShift = 0, yShift = 0;
      for (const m of acoustics.moods) {
        const ml = String(m || '').toLowerCase();
        if (/electronic|electro|techno|house|synth|dance|trance/.test(ml)) xShift += 0.11;
        if (/acoustic|folk|classical|piano|jazz|blues/.test(ml)) xShift -= 0.11;
        if (/metal|punk|hardcore|aggressive|thrash/.test(ml)) yShift += 0.12;
        if (/ambient|chill|relaxed|sad|ballad|calm|downtempo/.test(ml)) yShift -= 0.12;
      }
      x = clamp01(x + Math.max(-0.18, Math.min(0.18, xShift)));
      y = clamp01(y + Math.max(-0.18, Math.min(0.18, yShift)));
    }
  }

  return [
    Math.round(clamp01(x) * 1000) / 1000,
    Math.round(clamp01(y) * 1000) / 1000,
    Math.round(clamp01(z) * 1000) / 1000,
  ];
}

/**
 * Compute rich 4-Genre Match between two tracks (each having 1..4 canonical genres).
 * Returns:
 *   - score (0..1): symmetric weighted best-match across the 4 genre slots
 *   - minHop (0..99): shortest graph hop distance between any genre pair
 *   - exactMatches (0..4): how many genres match identically
 *   - relation: 'core' | 'parent_bridge' | 'groove_bridge' | 'distant'
 */
function computeFourGenreMatch(seedGenres = [], candGenres = [], seedCoords = null, candCoords = null) {
  const sList = seedGenres.filter((g) => Boolean(resolveGenreDescriptor(g))).slice(0, 4);
  const cList = candGenres.filter((g) => Boolean(resolveGenreDescriptor(g))).slice(0, 4);
  if (sList.length === 0 || cList.length === 0) {
    const coordOnly = (seedCoords && candCoords) ? compute3DCoordSimilarity(seedCoords, candCoords) : 0.45;
    return { score: coordOnly * 0.75, minHop: 2, exactMatches: 0, relation: 'unknown' };
  }

  // Forward weighted match (how well candidate covers the seed's 4 genres)
  let fwdSum = 0, fwdW = 0;
  let minHop = 99;
  let exactMatches = 0;
  const cSet = new Set(cList);
  for (const sg of sList) {
    if (cSet.has(sg)) exactMatches++;
  }

  for (let i = 0; i < sList.length; i++) {
    const w = SLOT_WEIGHTS[i] || 0.10;
    let bestP = 0;
    for (let j = 0; j < cList.length; j++) {
      const p = getGenreProximity(sList[i], cList[j]);
      // Slight preference when the primary genres align
      const slotFactor = (i === 0 && j === 0) ? 1.0 : (j <= 1 ? 0.97 : 0.92);
      if (p * slotFactor > bestP) bestP = p * slotFactor;
      const h = getGenreHopDistance(sList[i], cList[j]);
      if (h < minHop) minHop = h;
    }
    fwdSum += bestP * w;
    fwdW += w;
  }

  // Backward weighted match (prevents a candidate whose G1 is totally alien from sneaking in via G4)
  let bwdSum = 0, bwdW = 0;
  for (let j = 0; j < cList.length; j++) {
    const w = SLOT_WEIGHTS[j] || 0.10;
    let bestP = 0;
    for (let i = 0; i < sList.length; i++) {
      const p = getGenreProximity(cList[j], sList[i]);
      if (p > bestP) bestP = p;
    }
    bwdSum += bestP * w;
    bwdW += w;
  }

  const graphSim = 0.62 * (fwdSum / Math.max(fwdW, 1e-6)) + 0.38 * (bwdSum / Math.max(bwdW, 1e-6));
  const coordSim = (seedCoords && candCoords) ? compute3DCoordSimilarity(seedCoords, candCoords) : graphSim;
  // Universal primary macro-family veto check: if G1 macro-families are incompatible, cap match score to veto ceiling!
  const g1MacroCompat = (sList[0] && cList[0]) ? getMacroCompatibility(getGenreMacro(sList[0]), getGenreMacro(cList[0])) : 1.0;
  let score = Math.min(1.0, graphSim * 0.76 + coordSim * 0.24);
  if (g1MacroCompat <= MACRO_VETO_THRESHOLD) {
    score = Math.min(score, g1MacroCompat);
  }

  let relation = 'distant';
  if (exactMatches >= 2 || (exactMatches >= 1 && score >= 0.76)) {
    relation = 'core';
  } else if (minHop <= 1 && score >= 0.62) {
    relation = 'parent_bridge';
  } else if (coordSim >= 0.72 && score >= 0.48) {
    relation = 'groove_bridge';
  }

  return { score, minHop, exactMatches, coordSim, relation };
}

/**
 * Given a track's 4 genres, pick the best next target micro-genre chain
 * for smooth exploration walks (used in Explorer & Balanced transition steps).
 */
function pickTransitionGenrePool(currentGenres4 = [], seedGenres4 = [], anchorWeight = 0.55) {
  const weights = new Map();
  const add = (g, w) => {
    if (!GENRE_NODES[g]) return;
    weights.set(g, (weights.get(g) || 0) + w);
  };

  for (let i = 0; i < Math.min(4, seedGenres4.length); i++) {
    const g = seedGenres4[i];
    const sw = (SLOT_WEIGHTS[i] || 0.10) * anchorWeight;
    add(g, sw);
    for (const nbr of getDirectNeighbors(g, 3)) {
      add(nbr.id, sw * nbr.weight * 0.45);
    }
  }
  const curW = 1.0 - anchorWeight;
  for (let i = 0; i < Math.min(4, currentGenres4.length); i++) {
    const g = currentGenres4[i];
    const cw = (SLOT_WEIGHTS[i] || 0.10) * curW;
    add(g, cw);
    for (const nbr of getDirectNeighbors(g, 4)) {
      add(nbr.id, cw * nbr.weight * 0.55);
    }
  }

  return [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([id]) => id);
}

function resolveCanonicalAtlasSlug(id) {
  if (!id || typeof id !== 'string') return null;
  if (GENRE_NODES[id]) return id;
  const norm = normalizeRawTagToGenre(id);
  return norm && GENRE_NODES[norm] ? norm : null;
}

function reconstructPathFromPrev(startSlug, targetSlug, prevMap, maxHops) {
  const path = [targetSlug];
  const seen = new Set([targetSlug]);
  let cur = targetSlug;
  while (cur !== startSlug) {
    const parent = prevMap.get(cur);
    if (!parent || seen.has(parent)) return null;
    path.push(parent);
    seen.add(parent);
    cur = parent;
    if (path.length > maxHops + 2) return null;
  }
  path.reverse();
  return path;
}

/**
 * Find the strongest/shortest path on the genre graph from startId to targetId within maxHops.
 */
function findShortestGenrePath(startId, targetId, maxHops = 3) {
  const s = resolveCanonicalAtlasSlug(startId);
  const t = resolveCanonicalAtlasSlug(targetId);
  if (!s || !t) return null;
  if (s === t) return { path: [s], hops: 0, affinity: 1.0 };

  const capHops = Math.max(1, Number(maxHops) || 3);
  if (capHops <= 3) {
    const entry = PATH_AFFINITY.get(s);
    if (!entry) return null;
    const h = entry.hops.get(t);
    if (typeof h !== 'number' || h > capHops) return null;
    const path = reconstructPathFromPrev(s, t, entry.prev, capHops);
    if (!path) return null;
    return {
      path,
      hops: path.length - 1,
      affinity: entry.best.get(t) || 0,
    };
  }

  // Bounded multiplicative Dijkstra when maxHops > 3
  const best = new Map([[s, 1.0]]);
  const hops = new Map([[s, 0]]);
  const prev = new Map();
  const queue = [{ id: s, score: 1.0, hop: 0 }];
  while (queue.length > 0) {
    queue.sort((a, b) => b.score - a.score);
    const cur = queue.shift();
    if (cur.score < (best.get(cur.id) || 0) - 1e-6) continue;
    if (cur.hop >= capHops) continue;
    const nbrs = ADJACENCY.get(cur.id);
    if (!nbrs) continue;
    for (const [nId, edgeW] of nbrs.entries()) {
      const nextScore = cur.score * edgeW;
      if (nextScore > (best.get(nId) || 0) + 1e-4) {
        best.set(nId, nextScore);
        hops.set(nId, cur.hop + 1);
        prev.set(nId, cur.id);
        queue.push({ id: nId, score: nextScore, hop: cur.hop + 1 });
      }
    }
  }
  if (!best.has(t)) return null;
  const path = reconstructPathFromPrev(s, t, prev, capHops);
  if (!path) return null;
  return {
    path,
    hops: path.length - 1,
    affinity: best.get(t) || 0,
  };
}

/**
 * List all genre nodes reachable within maxHops (excluding startId),
 * sorted by hops ascending then affinity descending.
 */
function getReachableGenreNodes(startId, maxHops = 3) {
  const s = resolveCanonicalAtlasSlug(startId);
  if (!s) return [];
  const capHops = Math.max(1, Number(maxHops) || 3);
  const entry = PATH_AFFINITY.get(s);
  const results = [];

  if (capHops <= 3 && entry) {
    for (const [id, h] of entry.hops.entries()) {
      if (h >= 1 && h <= capHops && id !== s) {
        const path = reconstructPathFromPrev(s, id, entry.prev, capHops);
        if (path) {
          results.push({
            id,
            hops: path.length - 1,
            affinity: entry.best.get(id) || 0,
            path,
          });
        }
      }
    }
  } else {
    for (const id of ALL_GENRE_IDS) {
      if (id === s) continue;
      const found = findShortestGenrePath(s, id, capHops);
      if (found && found.hops >= 1 && found.hops <= capHops) {
        results.push({
          id,
          hops: found.hops,
          affinity: found.affinity,
          path: found.path,
        });
      }
    }
  }

  results.sort((a, b) => (a.hops - b.hops) || (b.affinity - a.affinity));
  return results;
}

/**
 * Return [genreId, ...closeNeighbors] whose direct or path affinity >= minAffinity (excluding specialty).
 */
function getCloseNeighbors(genreId, minAffinity = 0.85) {
  const s = resolveCanonicalAtlasSlug(genreId);
  if (!s) return [];
  const threshold = Number.isFinite(Number(minAffinity)) ? Number(minAffinity) : 0.85;
  const out = new Set([s]);

  const direct = ADJACENCY.get(s);
  if (direct) {
    for (const [nId, w] of direct.entries()) {
      if (w >= threshold && GENRE_NODES[nId]?.macro !== 'specialty') {
        out.add(nId);
      }
    }
  }
  const entry = PATH_AFFINITY.get(s);
  if (entry) {
    for (const [nId, score] of entry.best.entries()) {
      if (score >= threshold && GENRE_NODES[nId]?.macro !== 'specialty') {
        out.add(nId);
      }
    }
  }
  return [...out];
}

module.exports = {
  GENRE_NODES,
  GENRE_ATLAS_PATH,
  GENRE_MATRIX_DATA_PATH,
  hopMatrix,
  compatMatrix,
  byScene,
  byMacro,
  byGenre,
  byEcosystem,
  bySeasonalLock,
  DIFF_MACRO_PENALTY,
  MACRO_VETO_THRESHOLD,
  MACRO_COMPATIBILITY_MATRIX,
  ALL_GENRE_IDS,
  RAW_TAG_ALIASES,
  SLOT_WEIGHTS,
  getGenreMacro,
  getMacroCompatibility,
  isMacroVetoed,
  isSonicPairVetoed,
  getSonicPairOverride,
  normalizeRawTagToGenre,
  resolveGenreDescriptor,
  getGenreProximity,
  getGenreHopDistance,
  getDirectNeighbors,
  findShortestGenrePath,
  getReachableGenreNodes,
  getCloseNeighbors,
  compute3DCoordSimilarity,
  computeTrack3DCoords,
  computeFourGenreMatch,
  pickTransitionGenrePool,
  learnCooccurrenceEdges,
};
