'use strict';

/**
 * Taktis Engine 3.0 — Per-User Transition Affinity Store.
 *
 * Isolated JSON file per user: user_profiles/<username>_transitions.json
 * Atomic writes (tmp + renameSync) with debounce to avoid disk churn.
 *
 * Records A -> B transitions with hierarchical backoff:
 *   track -> track, artist -> artist, genre -> genre (G1), dspBand -> dspBand
 *
 * Weights: completion +1.0, like +1.5, rapid skip (<= 30s) -0.8
 * Time decay: half-life ~50 days. Manual choices count double vs autoplay.
 */

const fs = require('fs');
const path = require('path');

const USERNAME_RE = /^[a-z0-9_-]{1,32}$/;
const HALF_LIFE_MS = 50 * 24 * 60 * 60 * 1000;
const DEBOUNCE_MS = 400;
const SCORE_SCALE = 2.5;
const LEVELS = ['track', 'artist', 'genre', 'dspBand'];
const LEVEL_WEIGHTS = { track: 1.0, artist: 0.75, genre: 0.5, dspBand: 0.35 };
const EVENT_WEIGHTS = {
  completion: 1.0,
  complete: 1.0,
  full_play: 1.0,
  play: 1.0,
  like: 1.5,
  love: 1.5,
  skip: -0.8,
  rapid_skip: -0.8,
  dislike: -0.8,
};

let configuredDataDir = null;
const cache = new Map();
const saveTimers = new Map();

function sanitizeUsername(username) {
  if (!username || typeof username !== 'string') return '';
  const cleaned = username.trim().toLowerCase();
  if (!USERNAME_RE.test(cleaned)) return '';
  return cleaned;
}

function setDataDir(dir) {
  if (dir && typeof dir === 'string') configuredDataDir = dir;
}

function getDataDir() {
  return configuredDataDir
    || process.env.TAKTIS_ENGINE_DATA_DIR
    || process.env.SYMBRAIN_DATA_DIR
    || process.env.DATA_DIR
    || __dirname;
}

function getUserProfilesDir() {
  return path.join(getDataDir(), 'user_profiles');
}

function resolveTransitionsPath(cleanUser) {
  const base = path.resolve(getUserProfilesDir());
  const target = path.resolve(base, `${cleanUser}_transitions.json`);
  if (!target.startsWith(base + path.sep)) {
    throw new Error(`Invalid transitions path for user: ${cleanUser}`);
  }
  return target;
}

function normText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function primaryArtist(artist) {
  const raw = String(artist || '').trim();
  if (!raw) return '';
  const cleaned = raw.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '').trim();
  return normText(cleaned);
}

function trackKey(track) {
  if (!track) return '';
  const a = primaryArtist(track.artist || track.artistName || '');
  const t = normText(track.title || track.name || '');
  if (!a || !t) return '';
  return `${a}::${t}`;
}

function artistKey(track) {
  return primaryArtist(track?.artist || track?.artistName || '');
}

function genreKey(track, passport) {
  const p = passport || track?.passport || null;
  const raw = (p && Array.isArray(p.genres) && p.genres[0])
    || track?.genre
    || (Array.isArray(track?.genres) ? track.genres[0] : '');
  const first = String(raw || '').split(/[,;/]/)[0];
  return normText(first);
}

function hasLocalDsp(passport) {
  if (!passport || typeof passport !== 'object') return false;
  if (passport.audioSource === 'local_dsp') return true;
  return Array.isArray(passport.sources) && passport.sources.includes('local_dsp');
}

function dspBandKey(track, passport) {
  const p = passport || track?.passport || null;
  if (!hasLocalDsp(p)) return '';
  const energy = Number(p.energy);
  const bpm = Number(p.bpm);
  if (!Number.isFinite(energy) && !Number.isFinite(bpm)) return '';
  const e = Number.isFinite(energy) ? Math.max(0, Math.min(4, Math.floor(energy * 5))) : 'x';
  const b = Number.isFinite(bpm) && bpm > 0 ? Math.max(0, Math.min(5, Math.floor(bpm / 30))) : 'x';
  return `e${e}_b${b}`;
}

function keysFor(track, passport) {
  return {
    track: trackKey(track),
    artist: artistKey(track),
    genre: genreKey(track, passport),
    dspBand: dspBandKey(track, passport),
  };
}

function freshData(cleanUser) {
  return {
    version: 1,
    username: cleanUser,
    updatedAt: null,
    transitions: { track: {}, artist: {}, genre: {}, dspBand: {} },
    events: {},
  };
}

function normalizeData(data, cleanUser) {
  if (!data || typeof data !== 'object') return freshData(cleanUser);
  if (!data.transitions || typeof data.transitions !== 'object') data.transitions = {};
  for (const level of LEVELS) {
    if (!data.transitions[level] || typeof data.transitions[level] !== 'object') {
      data.transitions[level] = {};
    }
  }
  if (!data.events || typeof data.events !== 'object') data.events = {};
  if (!data.username) data.username = cleanUser;
  return data;
}

function loadUserData(cleanUser) {
  if (cache.has(cleanUser)) return cache.get(cleanUser);
  let data = null;
  try {
    const filePath = resolveTransitionsPath(cleanUser);
    if (fs.existsSync(filePath)) {
      data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    data = null;
  }
  const normalized = normalizeData(data, cleanUser);
  cache.set(cleanUser, normalized);
  return normalized;
}

function decayFactor(lastTs, now = Date.now()) {
  if (!Number.isFinite(lastTs) || lastTs <= 0) return 1;
  const age = Math.max(0, now - lastTs);
  return Math.pow(0.5, age / HALF_LIFE_MS);
}

function decayedScore(entry, now) {
  if (!entry || typeof entry !== 'object') return 0;
  const score = Number(entry.score) || 0;
  return score * decayFactor(Number(entry.lastTs) || 0, now);
}

function addEdge(data, level, prevKey, nextKey, weight, now) {
  if (!prevKey || !nextKey) return false;
  const bucket = data.transitions[level];
  if (!bucket[prevKey] || typeof bucket[prevKey] !== 'object') bucket[prevKey] = {};
  const prevBucket = bucket[prevKey];
  const existing = prevBucket[nextKey];
  const decayed = decayedScore(existing, now);
  const count = (Number(existing?.count) || 0) + 1;
  prevBucket[nextKey] = {
    score: decayed + weight,
    count,
    lastTs: now,
  };
  return true;
}

function resolveEventWeight(event, opts = {}) {
  if (typeof opts.weight === 'number' && Number.isFinite(opts.weight)) return opts.weight;
  const ev = String(event || 'completion').toLowerCase();
  if (ev === 'skip' || ev === 'rapid_skip') {
    const played = Number(opts.playedSeconds);
    if (Number.isFinite(played) && played > 30) return 0;
    return EVENT_WEIGHTS.skip;
  }
  if (Object.prototype.hasOwnProperty.call(EVENT_WEIGHTS, ev)) return EVENT_WEIGHTS[ev];
  return EVENT_WEIGHTS.completion;
}

function manualMultiplier(opts = {}) {
  return opts.isManual === true ? 2 : 1;
}

function scheduleSave(cleanUser, data) {
  const existingTimer = saveTimers.get(cleanUser);
  if (existingTimer) clearTimeout(existingTimer);
  const timer = setTimeout(() => {
    saveTimers.delete(cleanUser);
    writeUserData(cleanUser, data);
  }, DEBOUNCE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  saveTimers.set(cleanUser, timer);
}

function writeUserData(cleanUser, data) {
  try {
    const filePath = resolveTransitionsPath(cleanUser);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
    return true;
  } catch {
    return false;
  }
}

function recordTransition(username, prevTrack, nextTrack, opts = {}) {
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser || !prevTrack || !nextTrack) return false;
  const event = opts.event || 'completion';
  let weight = resolveEventWeight(event, opts);
  if (weight === 0) return false;
  weight *= manualMultiplier(opts);
  const now = Date.now();
  const data = loadUserData(cleanUser);
  const prevKeys = keysFor(prevTrack, opts.prevPassport);
  const nextKeys = keysFor(nextTrack, opts.nextPassport);
  let added = 0;
  for (const level of LEVELS) {
    if (prevKeys[level] && nextKeys[level]) {
      if (addEdge(data, level, prevKeys[level], nextKeys[level], weight, now)) added++;
    }
  }
  if (added === 0) return false;
  data.updatedAt = new Date(now).toISOString();
  scheduleSave(cleanUser, data);
  return true;
}

function recordEvent(username, track, event, opts = {}) {
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser || !track) return false;
  const ev = String(event || '').toLowerCase();
  const weight = resolveEventWeight(ev, opts);
  const now = Date.now();
  const data = loadUserData(cleanUser);
  let changed = false;
  if (weight !== 0) {
    const effectiveWeight = weight * manualMultiplier(opts);
    const keys = keysFor(track, opts.passport || opts.nextPassport);
    const key = keys.track || keys.artist;
    if (key) {
      const existing = data.events[key];
      const decayed = decayedScore(existing, now);
      data.events[key] = {
        score: decayed + effectiveWeight,
        count: (Number(existing?.count) || 0) + 1,
        lastTs: now,
      };
      changed = true;
    }
  }
  const prevTrack = opts.prevTrack || opts.previousTrack || null;
  if (prevTrack && weight !== 0) {
    if (recordTransition(cleanUser, prevTrack, track, { ...opts, event: ev })) changed = true;
  }
  if (changed) {
    data.updatedAt = new Date(now).toISOString();
    scheduleSave(cleanUser, data);
  }
  return changed;
}

function scoreTransition(username, prevTrack, candidateTrack, candidatePassport) {
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser || !prevTrack || !candidateTrack) return 0;
  const data = loadUserData(cleanUser);
  const now = Date.now();
  const prevKeys = keysFor(prevTrack, null);
  const candKeys = keysFor(candidateTrack, candidatePassport);

  let totalObs = 0;
  for (const level of LEVELS) {
    const bucket = data.transitions[level];
    if (!bucket || typeof bucket !== 'object') continue;
    for (const nextMap of Object.values(bucket)) {
      if (!nextMap || typeof nextMap !== 'object') continue;
      for (const entry of Object.values(nextMap)) {
        totalObs += Number(entry?.count) || 0;
      }
    }
  }
  for (const entry of Object.values(data.events || {})) {
    totalObs += Number(entry?.count) || 0;
  }
  if (totalObs === 0) return 0;

  let transitionSignal = 0;
  for (const level of LEVELS) {
    const pk = prevKeys[level];
    const ck = candKeys[level];
    if (!pk || !ck) continue;
    const edge = data.transitions[level]?.[pk]?.[ck];
    if (edge && (Number(edge.count) || 0) > 0) {
      const raw = decayedScore(edge, now);
      transitionSignal = Math.tanh(raw / SCORE_SCALE) * LEVEL_WEIGHTS[level];
      break; // hierarchical backoff: use the finest level with data
    }
  }

  let eventSignal = 0;
  const eventKeys = [candKeys.track, candKeys.artist, candKeys.genre].filter(Boolean);
  for (const key of eventKeys) {
    const entry = data.events?.[key];
    if (entry && (Number(entry.count) || 0) > 0) {
      eventSignal += Math.tanh(decayedScore(entry, now) / SCORE_SCALE) * 0.25;
    }
  }
  eventSignal = Math.max(-0.5, Math.min(0.5, eventSignal));

  const confidence = Math.min(1, 0.34 + 0.66 * Math.min(1, totalObs / 4));
  const combined = Math.max(-1, Math.min(1, (transitionSignal + eventSignal) * confidence));
  return Math.round(combined * 1000) / 1000;
}

function hasUserData(username) {
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser) return false;
  const data = loadUserData(cleanUser);
  for (const level of LEVELS) {
    const bucket = data.transitions[level];
    if (bucket && Object.keys(bucket).length > 0) return true;
  }
  return Object.keys(data.events || {}).length > 0;
}

function flushTransitions(username) {
  const cleanUser = sanitizeUsername(username);
  if (!cleanUser) return false;
  const timer = saveTimers.get(cleanUser);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(cleanUser);
  }
  const data = cache.get(cleanUser);
  if (!data) return false;
  return writeUserData(cleanUser, data);
}

function flushAllTransitions() {
  let ok = true;
  for (const user of [...saveTimers.keys()]) {
    if (!flushTransitions(user)) ok = false;
  }
  return ok;
}

module.exports = {
  sanitizeUsername,
  setDataDir,
  getUserTransitionsPath: (username) => {
    const cleanUser = sanitizeUsername(username);
    if (!cleanUser) return null;
    try { return resolveTransitionsPath(cleanUser); } catch { return null; }
  },
  recordTransition,
  recordEvent,
  scoreTransition,
  hasUserData,
  flushTransitions,
  flushAllTransitions,
};
