'use strict';

/**
 * Taktis Engine 3.0 — Deterministic Metadata Normalizer & Canonical Key Builder
 *
 * Pure JS (zero dependencies). Normalizes artist credits (feat., ft., featuring, with, &)
 * and generates anti-duplicate / anti-cover canonical keys ONLY inside the Engine's
 * in-memory & JSON index, never modifying audio files on the user's NAS.
 */

const PRESERVED_GROUP_NAMES = new Set([
  'simon & garfunkel',
  'earth, wind & fire',
  'earth wind & fire',
  'florence + the machine',
  'florence and the machine',
  'hall & oates',
  'daryl hall & john oates',
  'belle & sebastian',
  'mumford & sons',
  'iron & wine',
  'above & beyond',
  'crosby, stills & nash',
  'crosby, stills, nash & young',
  'kool & the gang',
  'sly & the family stone',
  'nick cave & the bad seeds',
  'bob marley & the wailers',
  'tom petty & the heartbreakers',
  'echo & the bunnymen',
  'elio e le storie tese',
  'art & soul',
  'chase & status',
  'the mamas & the papas',
  'of monsters and men',
  'tegan and sara',
  'sonny & cher',
  'ike & tina turner',
  'sam & dave',
  'brooks & dunn',
  'chaka khan & rufus',
  'rufus & chaka khan',
  'tame impala',
  'martha & the vandellas',
  'gladys knight & the pips',
  'huey lewis & the news',
  'joan jett & the blackhearts',
  'bruce springsteen & the e street band',
  'prince & the revolution',
  'me & my',
  'angus & julia stone',
  'she & him',
  'matt & kim',
  'love & rockets',
  'emerson, lake & palmer',
  'blood, sweat & tears',
  'peter, paul and mary',
  'toots & the maytals',
  'hollow & akimbo',
  'dead & company',
  '883',
  'articolo 31',
  'pooh',
  'ac/dc',
  'ac dc',
  'm/a/r/r/s',
  'love/hate',
  'n/a',
]);

function normalizeKeyText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCreditPiece(raw) {
  return String(raw || '')
    .replace(/^[\s\-–—:,;()[\]]+|[\s\-–—:,;()[\]]+$/g, '')
    .replace(/\b(?:lyrics?(?:\s*video)?|official\s*(?:music\s*)?(?:video|audio)|videoclip|video\s*clip|audio|video|remix|edit|version)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitGuestList(rawList) {
  if (!rawList) return [];
  const lower = String(rawList).toLowerCase().trim();
  if (PRESERVED_GROUP_NAMES.has(lower)) {
    return [cleanCreditPiece(rawList)].filter(Boolean);
  }
  return String(rawList)
    .split(/(?:\s*,\s*|\s*;\s*|\s*&\s*|\s+\+\s+|\s+x\s+|\s+and\s+|\s+e\s+)/i)
    .map(cleanCreditPiece)
    .filter((p) => p.length >= 2);
}

/**
 * Deterministically split primary artist and featured/guest artists from artist + title strings.
 * Handles: feat., ft., featuring, with, con, &, ;, /, x (respecting preserved group names).
 */
function parseArtistCredits(artistStr = '', titleStr = '') {
  const rawArtist = String(artistStr || '').trim();
  const rawTitle = String(titleStr || '').trim();
  const lowerArtist = rawArtist.toLowerCase().replace(/\s+/g, ' ').trim();

  let primaryArtist = rawArtist;
  const featuredArtists = [];

  // Check if entire artist string is a preserved band/duo containing '&'
  const isWholePreserved = PRESERVED_GROUP_NAMES.has(lowerArtist);

  if (rawArtist) {
    // Protect preserved group names (e.g. "AC/DC", "Simon & Garfunkel") and short slash-acronyms (e.g. "AC/DC")
    const isShortSlashAcronym = /^[a-z0-9]{1,3}\/[a-z0-9]{1,3}$/i.test(rawArtist);
    if (isWholePreserved || isShortSlashAcronym) {
      primaryArtist = rawArtist;
    } else {
      // 1. Always split explicit collaboration markers first: feat. / ft. / featuring / with / con / ; / / / x
      const explicitSplitRe = /\s+(?:feat\.?|ft\.?|featuring|with|con|vs\.?|x)\s+|\s*[;/•]\s*/i;
      const segments = rawArtist.split(explicitSplitRe);
      const head = cleanCreditPiece(segments[0] || '');

      if (head && !PRESERVED_GROUP_NAMES.has(head.toLowerCase())) {
        // Split '&' or ',' inside the head segment unless preserved
        const ampSplit = head.split(/\s*(?:&|,|\+)\s*/);
        primaryArtist = cleanCreditPiece(ampSplit[0] || head) || head;
        for (let i = 1; i < ampSplit.length; i++) {
          for (const g of splitGuestList(ampSplit[i])) {
            featuredArtists.push(g);
          }
        }
      } else {
        primaryArtist = head || rawArtist;
      }

      for (let i = 1; i < segments.length; i++) {
        for (const g of splitGuestList(segments[i])) {
          featuredArtists.push(g);
        }
      }
    }
  }

  // 2. Extract guests embedded in title: "(feat. X)", "[ft. Y & Z]", "featuring W", "(with V)"
  if (rawTitle) {
    const bracketFeatRe = /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|con)\s+([^\)\]]+)[\)\]]/gi;
    let m;
    while ((m = bracketFeatRe.exec(rawTitle)) !== null) {
      for (const g of splitGuestList(m[1])) {
        featuredArtists.push(g);
      }
    }
    const inlineFeatRe = /(?:^|[\s\-–—])(?:feat\.?|ft\.?|featuring|with)\s+([^\(\)\[\]\-–—]+)$/i;
    const inlineMatch = rawTitle.match(inlineFeatRe);
    if (inlineMatch && inlineMatch[1]) {
      for (const g of splitGuestList(inlineMatch[1])) {
        featuredArtists.push(g);
      }
    }
  }

  const primaryNorm = normalizeKeyText(primaryArtist);
  const seenNorms = new Set(primaryNorm ? [primaryNorm] : []);
  const dedupedGuests = [];
  const guestNorms = [];

  for (const g of featuredArtists) {
    const gn = normalizeKeyText(g);
    if (!gn || gn.length < 2 || seenNorms.has(gn)) continue;
    seenNorms.add(gn);
    dedupedGuests.push(g);
    guestNorms.push(gn);
  }

  return {
    primaryArtist: primaryArtist || '',
    primaryArtistNormalized: primaryNorm,
    featuredArtists: dedupedGuests,
    featuredArtistsNormalized: guestNorms,
    allArtistsNormalized: primaryNorm ? [primaryNorm, ...guestNorms] : guestNorms,
  };
}

const VARIANT_PAREN_RE = /\s*[\(\[]\s*(?:(?:\d{4}\s*)?(?:digital\s*)?remaster(?:ed)?(?:\s*(?:\d{4}|version|edition|mix))?|(?:radio|single|album|extended|club|original|clean|explicit|deluxe|bonus|instrumental|acoustic|unplugged|stripped|demo|studio|spanish|english|italian|french|portuguese|spanglish|japanese|korean|german)\s*(?:edit|version|mix|track)?|acoustic|unplugged|stripped|live(?:\s+(?:at|in|from|on|@)\b[^)\]]*|\s+\d{4})?|(?:official\s*)?videoclip|video\s*clip|official\s*(?:music\s*|lyric\s*)?(?:video|audio)|lyric(?:s|\s*video)?|visualizer|audio|hd|4k|hq|mono|stereo|(?:from\s+the\s+[^)\]]+)|(?:feat\.?|ft\.?|featuring|with|con)\s+[^)\]]+)\s*[\)\]]\s*/gi;
const VARIANT_DASH_SUFFIX_RE = /\s*[-–—]\s*(?:(?:\d{4}\s*)?remaster(?:ed)?(?:\s*\d{4})?(?:\s*version)?|(?:radio|single|album|extended|club|original|spanish|english|italian|spanglish)\s*(?:edit|version|mix)|[a-z0-9\s]{1,28}\s+(?:original\s+extended|extended\s*(?:mix|version)|radio\s*edit|remix)|acoustic(?:\s*version)?|unplugged|stripped|live(?:\s+(?:at|in|from|on|@).*)?|(?:official\s*)?videoclip|video\s*clip|official\s*(?:music\s*|lyric\s*)?(?:video|audio)|lyric\s*video|(?:feat\.?|ft\.?|featuring|with)\s+.*)$/i;
const TRAILING_FEAT_RE = /\s+(?:feat\.?|ft\.?|featuring|with)\s+[^-–—()[\]]+$/i;
const YT_REUPLOAD_TITLE_RE = /\((?:(?:official\s*)?videoclip|video\s*clip|official\s*(?:music\s*|lyric\s*)?(?:video|audio)|lyrics?(?:\s*video)?|audio|visualizer)\)/i;

/**
 * Strip variant suffixes ((Remaster), (Radio Edit), (Acoustic Version), (Live ...), (feat. ...))
 * deterministically to produce a clean canonical title.
 */
function stripTitleVariantSuffixes(titleStr = '', primaryArtist = '') {
  let t = String(titleStr || '').trim();
  if (!t) return '';

  const primaryNorm = normalizeKeyText(primaryArtist);
  const dashIdx = t.indexOf(' - ');
  if (dashIdx > 0 && dashIdx < 60) {
    const prefixNorm = normalizeKeyText(t.slice(0, dashIdx));
    const rest = t.slice(dashIdx + 3).trim();
    if (
      rest.length >= 2 &&
      (
        (primaryNorm && (prefixNorm === primaryNorm || prefixNorm.includes(primaryNorm))) ||
        YT_REUPLOAD_TITLE_RE.test(t)
      )
    ) {
      t = rest;
    }
  }

  // Iteratively strip stacked parenthetical/dash suffixes (e.g. "Title (feat. X) (2011 Remaster)")
  let prev = '';
  let passes = 0;
  while (t !== prev && passes < 5) {
    prev = t;
    passes++;
    t = t
      .replace(VARIANT_PAREN_RE, ' ')
      .replace(VARIANT_DASH_SUFFIX_RE, '')
      .replace(TRAILING_FEAT_RE, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return t || String(titleStr || '').trim();
}

/**
 * Generate canonical anti-duplicate & anti-cover keys for a track.
 * - `canonicalKey`: `primaryArtistNormalized::canonicalTitleKey` (blocks duplicates/remasters/edits/live/feat variants)
 * - `canonicalTitleKey`: `canonicalTitleKey` (blocks or spaces covers of the same composition)
 */
function buildCanonicalTrackKey(artistStr = '', titleStr = '') {
  const credits = parseArtistCredits(artistStr, titleStr);
  const cleanTitle = stripTitleVariantSuffixes(titleStr, credits.primaryArtist);
  const canonicalTitleKey = normalizeKeyText(cleanTitle);
  const canonicalKey = (credits.primaryArtistNormalized && canonicalTitleKey)
    ? `${credits.primaryArtistNormalized}::${canonicalTitleKey}`
    : canonicalTitleKey;

  return {
    canonicalKey,
    canonicalTitleKey,
    cleanTitle,
    ...credits,
  };
}

const WORKOUT_COMPILATION_LABEL_RE = /\b(power\s+music\s+workout|hits\s+of\s+the\s+music|workout\s+remix\s+factory)\b/i;
const WORKOUT_MIX_TITLE_RE = /\(\s*workout\s+mix[^)]*\bbpm\b[^)]*\)/i;
const CLUB_REMIX_TITLE_RE = /\b(remix|club\s*mix|extended\s*mix|house\s*mix)\b/i;
const SEED_REMIX_TITLE_RE = /\b(remix|club\s*mix|dub\s*mix|extended\s*mix|house\s*mix|vip\s*mix|bootleg|rework|mashup)\b/i;

function splitArtistSlashPrimary(artistStr = '') {
  const raw = String(artistStr || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (PRESERVED_GROUP_NAMES.has(lower) || /^[a-z0-9]{1,3}\/[a-z0-9]{1,3}$/i.test(raw)) return raw;
  if (!raw.includes('/')) return raw;
  const head = cleanCreditPiece(raw.split(/\s*\/\s*/)[0]);
  return head || raw;
}

function isWorkoutCompilationTrack(artist, title = '', album = '') {
  if (artist && typeof artist === 'object') {
    const s = artist;
    return WORKOUT_COMPILATION_LABEL_RE.test(`${s.artist || ''} ${s.album || ''}`)
      || WORKOUT_MIX_TITLE_RE.test(`${s.title || ''}`);
  }
  return WORKOUT_COMPILATION_LABEL_RE.test(`${artist || ''} ${album || ''}`)
    || WORKOUT_MIX_TITLE_RE.test(`${title || ''}`);
}

function hasClubRemixMarker(title) {
  return CLUB_REMIX_TITLE_RE.test(String(title || ''));
}

function seedTitleIsRemix(title) {
  return SEED_REMIX_TITLE_RE.test(String(title || ''));
}

module.exports = {
  PRESERVED_GROUP_NAMES,
  normalizeKeyText,
  parseArtistCredits,
  stripTitleVariantSuffixes,
  buildCanonicalTrackKey,
  splitArtistSlashPrimary,
  isWorkoutCompilationTrack,
  hasClubRemixMarker,
  seedTitleIsRemix,
};
