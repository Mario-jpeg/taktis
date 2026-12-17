'use strict';

/** Pure structured-metadata helpers. No title-based inference and no dependencies. */

const LANGUAGE_MAP = Object.freeze({
  ita: 'it', it: 'it', italiano: 'it', italian: 'it',
  eng: 'en', en: 'en', english: 'en',
  spa: 'es', es: 'es', spanish: 'es', espanol: 'es', español: 'es',
  fra: 'fr', fre: 'fr', fr: 'fr', french: 'fr', francais: 'fr', français: 'fr',
  deu: 'de', ger: 'de', de: 'de', german: 'de', deutsch: 'de',
  jpn: 'ja', ja: 'ja', japanese: 'ja',
  kor: 'ko', ko: 'ko', korean: 'ko',
  zxx: 'instrumental', instrumental: 'instrumental',
});
const CONTEXT_VALUES = new Set(['eurovision', 'sanremo', 'soundtrack', 'anime-ost', 'videogame-ost']);
const SEASONAL_VALUES = new Set(['christmas', 'halloween']);
const COUNTRY_TO_LANGUAGE = Object.freeze({
  GB: 'en', UK: 'en', US: 'en', CA: 'en', AU: 'en', NZ: 'en', IE: 'en',
  IT: 'it', FR: 'fr',
  ES: 'es', MX: 'es', AR: 'es', CO: 'es', CL: 'es', PE: 'es', VE: 'es', UY: 'es', EC: 'es', GT: 'es', BO: 'es', DO: 'es', PR: 'es', CU: 'es',
  DE: 'de', AT: 'de', JP: 'ja', KR: 'ko', BR: 'pt', PT: 'pt',
});
function countryToVocalLanguage(country) {
  const cc = String(country || '').trim().toUpperCase();
  return COUNTRY_TO_LANGUAGE[cc] || null;
}
function cleanLookupText(value) {
  return String(value || '')
    .replace(/[\u2018\u2019\u201C\u201D]/g, (ch) => (ch === '\u2018' || ch === '\u2019' ? "'" : '"'))
    .replace(/^[\s"'.\-\u2013\u2014_]+/, '')
    .replace(/[\s"'._]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Artists that legitimately contain a slash: never split them for external lookups.
const SLASH_PRESERVED_ARTIST_NAMES = new Set(['ac/dc', 'ac dc', 'love/hate', 'm/a/r/r/s', 'n/a']);

function primaryArtistForLookup(artist) {
  const raw = cleanLookupText(artist);
  if (!raw) return '';
  const lower = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (SLASH_PRESERVED_ARTIST_NAMES.has(lower) || /^[a-z0-9]{1,3}\/[a-z0-9]{1,3}$/i.test(raw)) return raw;
  if (!raw.includes('/')) return raw;
  return cleanLookupText(raw.split(/\s*\/\s*/)[0]) || raw;
}

const ITALIAN_ACCENT_RE = /[àèéìòù]/i;
const ITALIAN_TAG_SIGNAL_RE = /(?:^|[\s,;/_-])italian(?:[-_ ]|$)/i;
const ITALIAN_CONTEXT_RE = /(?<![\p{L}])(?:italian[oa]?|italiano|italiana|cantautor\w*|napoli|neapolitan|sanremo|itpop)(?![\p{L}])/iu;
const ITALIAN_TEXT_WORDS_RE = /(?<![\p{L}])(?:citt[àa]|cos[ìi]|perch[ée]|pi[ùu]|amore|cuore|notte|giorno|senza|sempre|ancora|tutto|niente|vita|mondo|tempo|sogno|vento|cielo|terra|strada|occhi|canzone|figlio|stella|mare|luna|sole|pioggia|festa|parole|silenzio|anima|fuoco|sangue|donna|uomo|ragazza|ragazzo|bambino|estate|inverno|domani|ieri|adesso|insieme|lontano|vicino|dentro|fuori|sotto|sopra|quanto|quando|dove|come|cosa|chi|mio|mia|miei|tuo|tua|suo|sua|nostro|nostra|vostro|degli|delle|dello|della|nella|nello|sulla|sullo|dall['’][\p{L}]*|dell['’][\p{L}]*|nell['’][\p{L}]*|sull['’][\p{L}]*|un['’][\p{L}]*)(?![\p{L}])/giu;

function hasItalianTextSignals(...parts) {
  const text = parts.flat().map((p) => String(p || '')).join(' ').trim();
  if (!text) return false;
  if (ITALIAN_TAG_SIGNAL_RE.test(text) || ITALIAN_CONTEXT_RE.test(text)) return true;
  const hits = [...new Set((text.match(ITALIAN_TEXT_WORDS_RE) || []).map((h) => h.toLowerCase()))];
  if (hits.length >= 2) return true;
  if (ITALIAN_ACCENT_RE.test(text) && (hits.length >= 1 || /[ìòù]/i.test(text))) return true;
  return false;
}

const VIDEOGAME_SOUNDTRACK_RE = /\b(saints\s+row|grand\s+theft\s+auto|gta\b|radio\s+(?:\d+(?:[.,]\d+)?\s*)?[a-z0-9 .&'’-]{2,40}\s+fm\b|fallout\s+(?:radio|3|4|76|new\s+vegas)|cyberpunk\s+2077|watch\s+dogs|bioshock|mafia\s+(?:ii|iii|definitive\s+edition)|red\s+dead\s+redemption|mass\s+effect|skyrim|elder\s+scrolls|videogame\s+ost|video\s+game\s+ost|game\s+ost)\b/i;
const SOUNDTRACK_TITLE_RE = /\b(original\s+soundtrack|soundtrack|ost)\b/i;

function detectSoundtrackPattern(artist, title = '', album = '', filePath = '') {
  const text = [artist, title, album, filePath].map((p) => String(p || '')).join(' ');
  if (!text.trim()) return null;
  if (VIDEOGAME_SOUNDTRACK_RE.test(text)) return 'videogame-ost';
  if (SOUNDTRACK_TITLE_RE.test(text)) return 'soundtrack';
  return null;
}

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : null;
}
function normalizeTag(value) {
  return String(value || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function normalizeLanguage(code) {
  const key = String(code || '').trim().toLowerCase();
  return LANGUAGE_MAP[key] || null;
}
function extractWorkLanguages(recording) {
  const values = [];
  const collect = (work) => {
    if (!work || !Array.isArray(work.languages)) return;
    for (const entry of work.languages) {
      const raw = typeof entry === 'string' ? entry : entry?.language || entry?.id || entry?.name;
      const language = normalizeLanguage(raw);
      if (language) values.push(language);
    }
  };
  collect(recording?.work);
  for (const relation of recording?.relations || []) collect(relation?.work);
  return [...new Set(values)];
}
function vocalLanguageFromWork(recording) {
  const languages = extractWorkLanguages(recording);
  if (languages.length === 1 && languages[0] === 'instrumental') return 'instrumental';
  return languages.find((language) => language !== 'instrumental') || (languages.length ? 'instrumental' : null);
}
function officialTagNames(recording, lastFmTrackTags = []) {
  const tags = [];
  const add = (value) => {
    const tag = normalizeTag(value);
    if (tag) tags.push(tag);
  };
  for (const entry of [...(recording?.tags || []), ...(recording?.genres || [])]) add(entry?.name || entry);
  for (const relation of recording?.relations || []) {
    for (const entry of [...(relation?.work?.tags || []), ...(relation?.work?.genres || [])]) add(entry?.name || entry);
    for (const entry of [...(relation?.['release-group']?.tags || []), ...(relation?.['release-group']?.genres || [])]) add(entry?.name || entry);
  }
  for (const entry of lastFmTrackTags || []) add(entry?.name || entry);
  return [...new Set(tags)];
}
function officialRelationNames(recording) {
  const names = [];
  for (const relation of recording?.relations || []) {
    for (const key of ['series', 'event', 'release-group', 'release', 'work']) {
      const entity = relation?.[key];
      if (!entity) continue;
      const name = normalizeTag(entity.name || entity.title);
      if (name) names.push({ kind: key, name });
    }
  }
  for (const release of recording?.releases || []) {
    const group = release?.['release-group'];
    const name = normalizeTag(group?.title || group?.name);
    if (name) names.push({ kind: 'release-group', name });
    if (Array.isArray(group?.['secondary-types'])) {
      for (const type of group['secondary-types']) names.push({ kind: 'release-group-type', name: normalizeTag(type) });
    }
  }
  return names;
}
function hasTag(tags, patterns) {
  return tags.some((tag) => patterns.some((pattern) => pattern.test(tag)));
}
function extractOfficialContext(recording, lastFmTrackTags = []) {
  const tags = officialTagNames(recording, lastFmTrackTags);
  const relations = officialRelationNames(recording);
  const relationText = relations.map((entry) => entry.name);
  const evidence = [];

  let contextEcosystem = null;
  let contextFranchise = null;
  let seasonalLock = null;

  if (hasTag(tags, [/^eurovision$/, /^eurovision song contest$/, /^esc \d{4}$/]) || hasTag(relationText, [/eurovision/])) {
    contextEcosystem = 'eurovision';
    evidence.push('official:eurovision');
  } else if (hasTag(tags, [/^sanremo$/, /^festival di sanremo$/, /^festival della canzone italiana$/]) || hasTag(relationText, [/sanremo/])) {
    contextEcosystem = 'sanremo';
    evidence.push('official:sanremo');
  }

  const arcaneConfirmed = hasTag(tags, [/^arcane$/, /^arcane league of legends$/]) || hasTag(relationText, [/\barcane\b/]);
  if (arcaneConfirmed) {
    contextFranchise = 'arcane';
    evidence.push('official:arcane-franchise');
  }

  if (hasTag(tags, [/^(anime ost|anime soundtrack|anime original soundtrack)$/])) {
    contextEcosystem = 'anime-ost';
    evidence.push('official:anime-ost');
  } else if (hasTag(tags, [/^(videogame ost|video game ost|videogame soundtrack|video game soundtrack|game soundtrack|video game music)$/])) {
    contextEcosystem = 'videogame-ost';
    evidence.push('official:videogame-ost');
  } else if (!contextEcosystem || arcaneConfirmed) {
    const soundtrackConfirmed = hasTag(tags, [/^(soundtrack|ost|film score|movie soundtrack|original motion picture soundtrack)$/])
      || relations.some((entry) => entry.kind === 'release-group-type' && entry.name === 'soundtrack');
    if (soundtrackConfirmed || arcaneConfirmed) {
      contextEcosystem = 'soundtrack';
      evidence.push('official:soundtrack');
    }
  }

  if (hasTag(tags, [/^(christmas|xmas|christmas music)$/])) {
    seasonalLock = 'christmas';
    evidence.push('official:christmas');
  } else if (hasTag(tags, [/^halloween$/])) {
    seasonalLock = 'halloween';
    evidence.push('official:halloween');
  }

  return {
    vocalLanguage: vocalLanguageFromWork(recording),
    vocalLanguages: extractWorkLanguages(recording),
    contextEcosystem: CONTEXT_VALUES.has(contextEcosystem) ? contextEcosystem : null,
    contextFranchise,
    seasonalLock: SEASONAL_VALUES.has(seasonalLock) ? seasonalLock : null,
    contextEvidence: [...new Set(evidence)],
  };
}

function buildStructuredAudioVector(signals = {}, fallbackBpm = null) {
  const audioMuse = signals.audioMuse && typeof signals.audioMuse === 'object' ? signals.audioMuse : {};
  const value = (key) => clamp01(audioMuse[key] ?? signals[key]);
  const rawBpm = Number(signals.deezerBpm ?? signals.bpm ?? fallbackBpm);
  const bpm = Number.isFinite(rawBpm) && rawBpm >= 40 && rawBpm <= 260 ? Math.round(rawBpm) : null;
  const gain = Number.isFinite(Number(signals.deezerGain)) ? Number(signals.deezerGain) : null;
  const sources = [];
  let energy = value('energy');
  let energySource = energy !== null ? (audioMuse.energy !== undefined ? 'audiomuse' : 'structured') : null;

  // Deezer gain/BPM are real structured signals. Mark the derived value explicitly.
  if (energy === null && gain !== null) {
    const gainEnergy = clamp01(0.5 + gain / 20);
    const bpmEnergy = bpm !== null ? clamp01((bpm - 60) / 120) : null;
    energy = bpmEnergy !== null ? clamp01(gainEnergy * 0.65 + bpmEnergy * 0.35) : gainEnergy;
    energySource = 'deezer-derived';
  }

  if (energySource) sources.push(energySource);
  const vector = {
    energy,
    valence: value('valence'),
    danceability: value('danceability'),
    acousticness: value('acousticness'),
    electronicity: value('electronicity'),
    bpm,
    gain,
    bpmEstimated: false,
    energyEstimated: energySource === 'deezer-derived',
    sources,
  };
  return {
    ...vector,
    energySource,
    hasRealAcoustics: ['energy', 'valence', 'danceability', 'acousticness', 'bpm']
      .some((key) => typeof vector[key] === 'number'),
  };
}

class GlobalMetadataThrottle {
  constructor(intervalMs = 1050) {
    this.intervalMs = Math.max(1000, Number(intervalMs) || 1050);
    this.lastAt = 0;
    this.chain = Promise.resolve();
  }
  enqueue(fn) {
    const run = async () => {
      const wait = Math.max(0, this.intervalMs - (Date.now() - this.lastAt));
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastAt = Date.now();
      return fn();
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => {});
    return result;
  }
}

// === Wikidata REST pre-pass helpers (wbsearchentities + wbgetentities) ===
const WIKIDATA_API_ENDPOINT = 'https://www.wikidata.org/w/api.php';
const WIKIDATA_BATCH_SIZE = 50;
const WIKIDATA_USER_AGENT = 'TaktisEngine/3.0 (https://github.com/taktis-audio; contact@taktis.local)';

// === Title heuristics (BPM in title, workout collections, seasonal contexts) ===
const WORKOUT_CONTEXT_RE = /\b(workout|fitness)\b/i;
const WORKOUT_GENRES = Object.freeze(['dance-pop', 'edm-bigroom', 'electro-house']);
const SEASONAL_TITLE_RE = /\b(jingle\s*bells?|let\s+it\s+snow|silent\s+night|white\s+christmas|feliz\s+navidad|last\s+christmas|all\s+i\s+want\s+for\s+christmas|santa\s+claus|winter\s+wonderland|sleigh\s+ride|deck\s+the\s+halls|little\s+drummer\s+boy|o\s+holy\s+night|baby\s+it'?s\s+cold\s+outside|natale|xmas|christmas|weihnachten|buon\s+natale)\b/i;

function parseTitleBpm(title) {
  const text = String(title || '');
  if (!text) return null;
  const matches = [...text.matchAll(/(?:^|[^a-z0-9])(\d{2,3})\s*bpm\b/gi)];
  for (const m of matches) {
    const bpm = parseInt(m[1], 10);
    if (Number.isFinite(bpm) && bpm >= 40 && bpm <= 230) return bpm;
  }
  return null;
}

function isWorkoutContext(...parts) {
  return WORKOUT_CONTEXT_RE.test(parts.map((p) => String(p || '')).join(' '));
}

function detectSeasonalFromTitle(title) {
  const text = String(title || '');
  if (!text) return null;
  return SEASONAL_TITLE_RE.test(text) ? 'christmas' : null;
}

const ITALIAN_LOCK_ARTIST_RE = /\b(tony\s*pitony|tonypitony|sal\s+da\s+vinci)\b/i;
const ITALIAN_LOCK_TITLE_RE = /\b(bianco\s+natale|accendilo\s+tu)\b/i;

function isKnownItalianTrack(artist, title) {
  const a = String(artist || '');
  const t = String(title || '');
  return ITALIAN_LOCK_ARTIST_RE.test(a) || ITALIAN_LOCK_TITLE_RE.test(t) || ITALIAN_LOCK_ARTIST_RE.test(t);
}

// === Offline lightweight language detector (common words + trigrams: it/en/es/fr) ===
const OFFLINE_LANG_WORDS = Object.freeze({
  it: ['amore', 'cuore', 'notte', 'giorno', 'bella', 'bello', 'ciao', 'mondo', 'vita', 'senza', 'sempre', 'ancora', 'tutto', 'niente', 'canzone', 'sole', 'luna', 'mare', 'vento', 'fuoco', 'occhi', 'mano', 'mani', 'tempo', 'sogno', 'strada', 'casa', 'mio', 'mia', 'tuo', 'tua', 'sono', 'sei', 'siamo', 'perche', 'quando', 'dove', 'come', 'cosa', 'questa', 'questo', 'quella', 'quello', 'piu', 'non', 'di', 'la', 'il', 'che', 'un', 'una', 'del', 'della', 'delle', 'nel', 'nella', 'con', 'per', 'tra', 'fra', 'ora', 'domani', 'ieri', 'estate', 'inverno', 'primavera', 'autunno', 'bambino', 'ragazza', 'ragazzo', 'donna', 'uomo', 'anima', 'silenzio', 'parole', 'festa', 'pioggia', 'stelle', 'stelle', 'alba', 'tramonto', 'bacio', 'abbraccio', 'lontano', 'insieme'],
  en: ['love', 'heart', 'night', 'day', 'world', 'life', 'without', 'always', 'still', 'everything', 'nothing', 'song', 'sun', 'moon', 'sea', 'wind', 'fire', 'eyes', 'hand', 'hands', 'time', 'dream', 'street', 'home', 'my', 'your', 'are', 'you', 'we', 'they', 'why', 'when', 'where', 'how', 'what', 'this', 'that', 'these', 'those', 'not', 'the', 'and', 'of', 'to', 'in', 'on', 'with', 'for', 'from', 'now', 'tomorrow', 'yesterday', 'summer', 'winter', 'spring', 'autumn', 'fall', 'child', 'girl', 'boy', 'woman', 'man', 'soul', 'silence', 'words', 'party', 'rain', 'stars', 'sunrise', 'sunset', 'kiss', 'hug', 'far', 'together', 'jingle', 'bells', 'snow', 'christmas', 'baby', 'tonight', 'forever', 'goodbye', 'hello', 'feel', 'want', 'need', 'know', 'can', 'will', 'down', 'up', 'out', 'all', 'one', 'two'],
  es: ['amor', 'corazon', 'noche', 'dia', 'mundo', 'vida', 'sin', 'siempre', 'todavia', 'todo', 'nada', 'cancion', 'sol', 'luna', 'mar', 'viento', 'fuego', 'ojos', 'mano', 'manos', 'tiempo', 'sueno', 'calle', 'casa', 'mio', 'mia', 'tu', 'tuyo', 'tuya', 'soy', 'eres', 'somos', 'porque', 'cuando', 'donde', 'como', 'cosa', 'esta', 'este', 'esa', 'ese', 'mas', 'no', 'de', 'la', 'el', 'que', 'un', 'una', 'del', 'con', 'por', 'para', 'entre', 'ahora', 'manana', 'ayer', 'verano', 'invierno', 'primavera', 'otono', 'nino', 'nina', 'chico', 'chica', 'mujer', 'hombre', 'alma', 'silencio', 'palabras', 'fiesta', 'lluvia', 'estrellas', 'beso', 'abrazo', 'lejos', 'juntos', 'corazon', 'quiero', 'besar', 'bailar', 'cantar', 'loco', 'vida'],
  fr: ['amour', 'coeur', 'nuit', 'jour', 'monde', 'vie', 'sans', 'toujours', 'encore', 'tout', 'rien', 'chanson', 'soleil', 'lune', 'mer', 'vent', 'feu', 'yeux', 'main', 'mains', 'temps', 'reve', 'rue', 'maison', 'mon', 'ma', 'ton', 'ta', 'suis', 'es', 'sommes', 'pourquoi', 'quand', 'ou', 'comment', 'chose', 'cette', 'ce', 'cet', 'plus', 'non', 'de', 'le', 'la', 'les', 'que', 'un', 'une', 'du', 'des', 'dans', 'avec', 'pour', 'par', 'entre', 'maintenant', 'demain', 'hier', 'ete', 'hiver', 'printemps', 'automne', 'enfant', 'fille', 'garcon', 'femme', 'homme', 'ame', 'silence', 'mots', 'fete', 'pluie', 'etoiles', 'baiser', 'loin', 'ensemble', 'veux', 'danser', 'chanter', 'folie', 'toujours', 'bonjour', 'adieu'],
  de: ['liebe', 'herz', 'nacht', 'tag', 'welt', 'leben', 'ohne', 'immer', 'noch', 'alles', 'nichts', 'lied', 'sonne', 'mond', 'meer', 'wind', 'feuer', 'augen', 'hand', 'zeit', 'traum', 'strasse', 'haus', 'mein', 'meine', 'dein', 'deine', 'ich', 'du', 'wir', 'ihr', 'nicht', 'und', 'der', 'die', 'das', 'ein', 'eine', 'mit', 'fur', 'von', 'jetzt', 'morgen', 'gestern', 'sommer', 'winter', 'kind', 'madchen', 'junge', 'frau', 'mann', 'seele', 'stille', 'worte', 'regen', 'sterne', 'kuss', 'zusammen', 'weit', 'warum', 'wenn', 'wo', 'wie', 'was', 'ist', 'sein', 'sind', 'haben', 'kann', 'will'],
});
const OFFLINE_LANG_TRIGRAMS = (() => {
  const out = {};
  for (const [lang, words] of Object.entries(OFFLINE_LANG_WORDS)) {
    const set = new Set();
    for (const word of words) {
      const padded = ` ${word} `;
      for (let i = 0; i + 3 <= padded.length; i++) set.add(padded.slice(i, i + 3));
    }
    out[lang] = set;
  }
  return out;
})();
const OFFLINE_LANG_WORD_SETS = Object.freeze(Object.fromEntries(
  Object.entries(OFFLINE_LANG_WORDS).map(([lang, words]) => [lang, new Set(words)])
));

function classifyVocalLanguageOffline(text, opts = {}) {
  const raw = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!raw.trim()) return null;
  const tokens = raw.replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 2);
  if (tokens.length === 0) return null;
  const padded = ` ${tokens.join(' ')} `;
  const triSet = new Set();
  for (let i = 0; i + 3 <= padded.length; i++) {
    const tri = padded.slice(i, i + 3);
    if (tri.trim().length >= 2) triSet.add(tri);
  }
  const minConfidence = Number.isFinite(Number(opts.minConfidence)) ? Number(opts.minConfidence) : 0.34;
  let best = null;
  for (const lang of Object.keys(OFFLINE_LANG_WORD_SETS)) {
    const wordSet = OFFLINE_LANG_WORD_SETS[lang];
    let wordHits = 0;
    for (const tok of tokens) if (wordSet.has(tok)) wordHits++;
    const wordRatio = wordHits / tokens.length;
    const triSetLang = OFFLINE_LANG_TRIGRAMS[lang];
    let triHits = 0;
    for (const tri of triSet) if (triSetLang.has(tri)) triHits++;
    const triRatio = triSet.size > 0 ? triHits / triSet.size : 0;
    const confidence = Math.round(Math.max(0, Math.min(1, wordRatio * 0.62 + triRatio * 0.38)) * 1000) / 1000;
    if (!best || confidence > best.confidence) best = { language: lang, confidence, wordHits };
  }
  if (!best) return null;
  if (best.confidence < minConfidence && best.wordHits < 2) return null;
  return best;
}

function detectVocalLanguageOffline(text, opts = {}) {
  const res = classifyVocalLanguageOffline(text, opts);
  return res ? res.language : null;
}

// === Zero-key LRCLIB + ListenBrainz public metadata helpers ===
const LRCLIB_API_BASE = 'https://lrclib.net/api';
const LISTENBRAINZ_RECORDING_API = 'https://api.listenbrainz.org/1/metadata/recording/';
const ZERO_KEY_USER_AGENT = 'TaktisEngine/3.0';

function buildLrclibGetUrl({ artist = '', title = '', album = '', duration = null } = {}) {
  const query = new URLSearchParams();
  if (cleanLookupText(artist)) query.set('artist_name', cleanLookupText(artist));
  if (cleanLookupText(title)) query.set('track_name', cleanLookupText(title));
  if (cleanLookupText(album)) query.set('album_name', cleanLookupText(album));
  if (Number(duration) > 0) query.set('duration', String(Math.round(Number(duration))));
  return query.has('artist_name') && query.has('track_name')
    ? `${LRCLIB_API_BASE}/get?${query.toString()}`
    : null;
}

function buildLrclibSearchUrl({ artist = '', title = '' } = {}) {
  const query = new URLSearchParams();
  if (cleanLookupText(artist)) query.set('artist_name', cleanLookupText(artist));
  if (cleanLookupText(title)) query.set('track_name', cleanLookupText(title));
  return query.has('track_name') ? `${LRCLIB_API_BASE}/search?${query.toString()}` : null;
}

function sampleLyrics(text, maxWords = 150) {
  return String(text || '')
    .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, Math.max(1, Number(maxWords) || 150))
    .join(' ');
}

function detectLyricsLanguage(text) {
  const sample = sampleLyrics(text, 150);
  if (!sample) return null;
  const hangul = sample.match(/[\uac00-\ud7af]/g) || [];
  if (hangul.length >= 2) return { language: 'ko', confidence: Math.min(1, hangul.length / 12), wordHits: hangul.length };
  const japanese = sample.match(/[\u3040-\u30ff]/g) || [];
  if (japanese.length >= 2) return { language: 'ja', confidence: Math.min(1, japanese.length / 12), wordHits: japanese.length };
  const detected = classifyVocalLanguageOffline(sample, { minConfidence: 0.18 });
  if (!detected || (detected.wordHits < 2 && detected.confidence < 0.30)) return null;
  return detected;
}

function normalizeLrclibEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const lyrics = String(entry.plainLyrics || entry.syncedLyrics || '').trim();
  const instrumental = entry.instrumental === true;
  const detected = !instrumental && lyrics ? detectLyricsLanguage(lyrics) : null;
  const vocalLanguage = instrumental ? 'instrumental' : (detected?.language || null);
  const lyricsSample = lyrics ? sampleLyrics(lyrics, 150) : '';
  return {
    id: entry.id ?? null,
    duration: Number(entry.duration) > 0 ? Number(entry.duration) : null,
    isInstrumental: instrumental,
    vocalLanguage,
    languageConfidence: detected?.confidence ?? null,
    scene: vocalLanguage === 'it' ? 'italian' : null,
    seasonalLock: lyricsSample && SEASONAL_TITLE_RE.test(lyricsSample) ? 'christmas' : null,
    hasLyrics: Boolean(lyrics),
    source: 'lrclib',
  };
}

function normalizeLrclibResponse(data, opts = {}) {
  const candidates = Array.isArray(data) ? data : (data && typeof data === 'object' ? [data] : []);
  const expectedArtist = normalizeTag(opts.artist || '');
  const expectedTitle = normalizeTag(opts.title || '');
  let best = null;
  for (const raw of candidates) {
    const parsed = normalizeLrclibEntry(raw);
    if (!parsed) continue;
    const artist = normalizeTag(raw.artistName || raw.artist || '');
    const title = normalizeTag(raw.trackName || raw.name || raw.title || '');
    let score = 0;
    if (expectedTitle) {
      if (title === expectedTitle) score += 6;
      else if (title && expectedTitle && (title.includes(expectedTitle) || expectedTitle.includes(title))) score += 2;
      else continue;
    }
    if (expectedArtist) {
      if (artist === expectedArtist) score += 5;
      else if (artist && (artist.includes(expectedArtist) || expectedArtist.includes(artist))) score += 2;
      else continue;
    }
    const durationDelta = Number(opts.duration) > 0 && Number(raw.duration) > 0
      ? Math.abs(Number(opts.duration) - Number(raw.duration))
      : 0;
    score += Math.max(0, 2 - durationDelta / 15);
    if (parsed.hasLyrics) score += 1;
    if (parsed.isInstrumental) score += 1;
    if (!best || score > best.score) best = { score, parsed };
  }
  return best?.parsed || null;
}

function buildListenBrainzMetadataUrl(recordingMbid) {
  const mbid = String(recordingMbid || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mbid)) return null;
  const query = new URLSearchParams({ recording_mbids: mbid, inc: 'artist tag release' });
  return `${LISTENBRAINZ_RECORDING_API}?${query.toString()}`;
}

function parseListenBrainzTags(data, recordingMbid = null) {
  const mbid = String(recordingMbid || '').trim();
  let root = mbid && data && typeof data === 'object' ? data[mbid] : null;
  if (!root && Array.isArray(data)) root = data.find((entry) => !mbid || entry?.recording_mbid === mbid || entry?.recording?.mbid === mbid) || data[0];
  if (!root && data && typeof data === 'object') {
    if (data.tag || data.recording || data.artist) root = data;
    else if (!mbid && Object.keys(data).length === 1) root = Object.values(data)[0];
  }
  if (!root || typeof root !== 'object') return null;
  const groups = root.tag && typeof root.tag === 'object' ? root.tag : root;
  const collect = (key) => {
    const values = Array.isArray(groups?.[key]) ? groups[key] : [];
    return values
      .filter((entry) => String(entry?.tag || entry?.name || entry || '').trim())
      .sort((a, b) => (Number(b?.count) || 0) - (Number(a?.count) || 0))
      .map((entry) => String(entry?.tag || entry?.name || entry || '').toLowerCase().trim())
      .filter(Boolean);
  };
  const recordingTags = [...new Set(collect('recording'))];
  const releaseTags = [...new Set([...collect('release_group'), ...collect('release')])];
  const artistTags = [...new Set(collect('artist'))];
  const tags = [...new Set([...recordingTags, ...releaseTags, ...artistTags])].slice(0, 24);
  const year = Number(root.release?.year || root.release_group?.year || 0) || null;
  return {
    recordingMbid: root.recording_mbid || root.recording?.mbid || mbid || null,
    tags,
    recordingTags,
    releaseTags,
    artistTags,
    year,
    source: 'listenbrainz',
  };
}

function buildWikidataSearchUrl(name) {
  const query = cleanLookupText(name);
  if (!query) return null;
  return `${WIKIDATA_API_ENDPOINT}?action=wbsearchentities&search=${encodeURIComponent(query)}&language=en&uselang=en&type=item&limit=5&format=json`;
}

function normalizeWikidataQids(qids = []) {
  const out = [];
  for (const raw of Array.isArray(qids) ? qids : []) {
    const id = String(raw || '').trim();
    if (/^Q\d+$/.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= WIKIDATA_BATCH_SIZE) break;
  }
  return out;
}

function buildWikidataClaimsUrl(qids = []) {
  const ids = normalizeWikidataQids(qids);
  if (ids.length === 0) return null;
  return `${WIKIDATA_API_ENDPOINT}?action=wbgetentities&ids=${ids.join('|')}&props=claims&format=json`;
}

function buildWikidataRelatedUrl(qids = []) {
  const ids = normalizeWikidataQids(qids);
  if (ids.length === 0) return null;
  return `${WIKIDATA_API_ENDPOINT}?action=wbgetentities&ids=${ids.join('|')}&props=claims|labels&languages=en&format=json`;
}

function parseWikidataSearchResponse(json) {
  const search = Array.isArray(json?.search) ? json.search : [];
  for (const item of search) {
    const id = String(item?.id || '').trim();
    if (/^Q\d+$/.test(id)) return id;
  }
  return null;
}

function extractWikidataClaimIds(claims, prop) {
  const ids = [];
  const list = Array.isArray(claims?.[prop]) ? claims[prop] : [];
  for (const claim of list) {
    const value = claim?.mainsnak?.datavalue?.value;
    const id = value && typeof value === 'object' ? value.id : value;
    if (typeof id === 'string' && /^Q\d+$/.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function parseWikidataEntities(json) {
  const entities = json?.entities && typeof json.entities === 'object' ? json.entities : {};
  const out = {};
  for (const [qid, entity] of Object.entries(entities)) {
    if (!/^Q\d+$/.test(qid) || !entity || entity.missing !== undefined) continue;
    const claims = entity.claims || {};
    out[qid] = {
      countryQids: extractWikidataClaimIds(claims, 'P495'),
      citizenshipQids: extractWikidataClaimIds(claims, 'P27'),
      genreQids: extractWikidataClaimIds(claims, 'P136'),
      eventQids: extractWikidataClaimIds(claims, 'P1344'),
    };
  }
  return out;
}

function parseWikidataLabels(json) {
  const entities = json?.entities && typeof json.entities === 'object' ? json.entities : {};
  const labels = {};
  for (const [qid, entity] of Object.entries(entities)) {
    if (!/^Q\d+$/.test(qid) || !entity || entity.missing !== undefined) continue;
    const enLabel = entity.labels?.en?.value;
    const fallback = Object.values(entity.labels || {}).find((entry) => entry && entry.value)?.value;
    const label = enLabel || fallback;
    if (label) labels[qid] = String(label).trim();
  }
  return labels;
}

function parseWikidataCountryCodes(json) {
  const entities = json?.entities && typeof json.entities === 'object' ? json.entities : {};
  const codes = {};
  for (const [qid, entity] of Object.entries(entities)) {
    if (!/^Q\d+$/.test(qid) || !entity || entity.missing !== undefined) continue;
    for (const claim of Array.isArray(entity.claims?.P297) ? entity.claims.P297 : []) {
      const code = String(claim?.mainsnak?.datavalue?.value || '').trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(code)) {
        codes[qid] = code;
        break;
      }
    }
  }
  return codes;
}

function buildWikidataArtistEntry({ artist = '', qid = null, claims = null, related = null } = {}) {
  const labels = parseWikidataLabels(related);
  const countryCodes = parseWikidataCountryCodes(related);
  const countryQids = [...(claims?.countryQids || []), ...(claims?.citizenshipQids || [])];
  let country = '';
  for (const cq of countryQids) {
    if (countryCodes[cq]) {
      country = countryCodes[cq];
      break;
    }
  }
  const toLabels = (qids) => [...new Set((Array.isArray(qids) ? qids : [])
    .map((q) => labels[q])
    .filter(Boolean)
    .map((label) => label.toLowerCase()))];
  const rawGenres = toLabels(claims?.genreQids);
  const events = toLabels(claims?.eventQids);
  const ctx = wikidataContextsFromLabels([...rawGenres, ...events]);
  return {
    artist: artist || '',
    wikidataId: qid || null,
    country,
    vocalLanguage: country ? countryToVocalLanguage(country) : null,
    rawGenres,
    events,
    contexts: ctx.contexts,
    franchises: ctx.franchises,
  };
}

function wikidataContextsFromLabels(labels = []) {
  const contexts = new Set();
  const franchises = new Set();
  for (const raw of labels) {
    const label = normalizeTag(raw);
    if (!label) continue;
    if (/eurovision/.test(label)) contexts.add('eurovision');
    if (/sanremo|festival della canzone italiana/.test(label)) contexts.add('sanremo');
    if (/anime/.test(label) && /(soundtrack|ost)/.test(label)) contexts.add('anime-ost');
    if (/(video game|videogame|game) (soundtrack|ost)/.test(label)) contexts.add('videogame-ost');
    if (/soundtrack|film score|motion picture|original score|ost/.test(label) && !/anime|video game|videogame/.test(label)) contexts.add('soundtrack');
    if (/\barcane\b/.test(label)) franchises.add('arcane');
  }
  return { contexts: [...contexts], franchises: [...franchises] };
}

// === AcousticBrainz normalization ===
function normalizeAcousticBrainz(highLevel, lowLevel) {
  const hl = highLevel?.highlevel || highLevel || {};
  const ll = lowLevel?.lowlevel || lowLevel || {};
  const prob = (value) => clamp01(value);
  const hlv = (name) => prob(hl?.[name]?.value);
  const rawBpm = Number(ll?.rhythm?.bpm ?? hl?.rhythm?.bpm);
  const bpm = Number.isFinite(rawBpm) && rawBpm >= 40 && rawBpm <= 260 ? Math.round(rawBpm) : null;
  const voiceAll = hl?.voice_instrumental && typeof hl.voice_instrumental === 'object' ? hl.voice_instrumental.all : null;
  const instrumentalFromAll = prob(voiceAll?.instrumental);
  const voiceFromAll = prob(voiceAll?.voice);
  const voiceInstrumentalRaw = prob(hl?.voice_instrumental?.value);
  const voiceProbability = voiceFromAll ?? voiceInstrumentalRaw;
  const instrumentalProbability = instrumentalFromAll ?? (voiceInstrumentalRaw !== null ? 1 - voiceInstrumentalRaw : null);
  const moodHappy = hlv('mood_happy');
  const moodSad = hlv('mood_sad');
  const moodAcoustic = hlv('mood_acoustic');
  const moodAggressive = hlv('mood_aggressive');
  const moodParty = hlv('mood_party');
  const energyRaw = hlv('energy');
  const energy = energyRaw !== null
    ? energyRaw
    : ((moodAggressive ?? 0) + (moodParty ?? 0) > 0 ? clamp01(0.5 * (moodAggressive ?? 0) + 0.5 * (moodParty ?? 0)) : null);
  const valence = (moodHappy !== null || moodSad !== null)
    ? clamp01(0.5 + ((moodHappy ?? 0) - (moodSad ?? 0)) / 2)
    : null;
  const danceability = hlv('danceability');
  const acousticness = moodAcoustic;
  const moods = [];
  if (moodAggressive !== null && moodAggressive >= 0.65) moods.push('aggressive');
  if (moodParty !== null && moodParty >= 0.65) moods.push('party');
  if (moodHappy !== null && moodHappy >= 0.65) moods.push('happy');
  if (moodSad !== null && moodSad >= 0.65) moods.push('sad');
  if (moodAcoustic !== null && moodAcoustic >= 0.65) moods.push('acoustic');
  return {
    bpm,
    danceability,
    energy,
    valence,
    acousticness,
    moodAggressive,
    moodParty,
    moodHappy,
    moodSad,
    moodAcoustic,
    voiceProbability,
    instrumentalProbability,
    voiceInstrumental: voiceProbability !== null || instrumentalProbability !== null
      ? { voice: voiceProbability, instrumental: instrumentalProbability }
      : null,
    moods,
  };
}

// === Discogs Search normalization ===
function normalizeDiscogsSearch(data) {
  const results = Array.isArray(data?.results) ? data.results : [];
  const genres = [];
  const styles = [];
  const years = [];
  const pushUnique = (arr, value) => {
    const v = String(value || '').trim().toLowerCase();
    if (v && !arr.includes(v)) arr.push(v);
  };
  for (const item of results) {
    if (Array.isArray(item?.genre)) for (const g of item.genre) pushUnique(genres, g);
    if (Array.isArray(item?.style)) for (const s of item.style) pushUnique(styles, s);
    const y = Number(item?.year);
    if (Number.isFinite(y) && y >= 1920 && y <= new Date().getFullYear() + 1) years.push(Math.round(y));
  }
  return {
    genres,
    styles,
    tags: [...styles, ...genres],
    originalYear: years.length > 0 ? Math.min(...years) : null,
    releaseCount: results.length,
  };
}

module.exports = {
  CONTEXT_VALUES,
  SEASONAL_VALUES,
  GlobalMetadataThrottle,
  buildStructuredAudioVector,
  extractOfficialContext,
  extractWorkLanguages,
  normalizeLanguage,
  COUNTRY_TO_LANGUAGE,
  countryToVocalLanguage,
  cleanLookupText,
  primaryArtistForLookup,
  hasItalianTextSignals,
  detectSoundtrackPattern,
  officialTagNames,
  vocalLanguageFromWork,
  WIKIDATA_API_ENDPOINT,
  WIKIDATA_BATCH_SIZE,
  WIKIDATA_USER_AGENT,
  WORKOUT_GENRES,
  parseTitleBpm,
  isWorkoutContext,
  detectSeasonalFromTitle,
  isKnownItalianTrack,
  classifyVocalLanguageOffline,
  detectVocalLanguageOffline,
  buildWikidataSearchUrl,
  buildWikidataClaimsUrl,
  buildWikidataRelatedUrl,
  parseWikidataSearchResponse,
  parseWikidataEntities,
  parseWikidataLabels,
  parseWikidataCountryCodes,
  buildWikidataArtistEntry,
  wikidataContextsFromLabels,
  normalizeAcousticBrainz,
  normalizeDiscogsSearch,
  LRCLIB_API_BASE,
  LISTENBRAINZ_RECORDING_API,
  ZERO_KEY_USER_AGENT,
  buildLrclibGetUrl,
  buildLrclibSearchUrl,
  sampleLyrics,
  detectLyricsLanguage,
  normalizeLrclibEntry,
  normalizeLrclibResponse,
  buildListenBrainzMetadataUrl,
  parseListenBrainzTags,
};
