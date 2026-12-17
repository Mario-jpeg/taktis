/**
 * Persistent configuration & admin auth manager for Taktis Engine 3.0.
 * Zero external dependencies — Node.js 20 built-ins only.
 *
 * Persists user-managed settings to <DATA_DIR>/engine_config.json with atomic
 * writes and restrictive file permissions (0600 on POSIX).
 * Environment variables act as initial defaults and Docker/CasaOS/ZimaOS
 * compatible configuration, while Dashboard updates persist immediately.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_FILENAME = 'engine_config.json';
const ADMIN_AUTH_FILENAME = 'admin_auth.json';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h dashboard session token

function sanitizeHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) return '';
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (!parsed.hostname) return '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function timingSafeCompareStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPasswordHash(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derivedHex = crypto.scryptSync(String(password), salt, 32).toString('hex');
    return timingSafeCompareStr(derivedHex, expectedHex);
  } catch {
    return false;
  }
}

class EngineConfigManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, CONFIG_FILENAME);
    this.adminAuthPath = path.join(dataDir, ADMIN_AUTH_FILENAME);
    this.persisted = {};
    this.adminAuth = null;
    this.sessionKey = crypto.randomBytes(32);
    this.load();
  }

  getEnvDefaults() {
    const navUrlRaw = process.env.SUBSONIC_URL || process.env.NAVIDROME_URL || 'http://localhost:4533';
    return {
      navidromeUrl: navUrlRaw.replace(/\/+$/, ''),
      remoteProxyUrl: (process.env.REMOTE_PROXY_URL || '').replace(/\/+$/, ''),
      subsonicUser: process.env.SUBSONIC_USER || process.env.NAVIDROME_USER || 'admin',
      subsonicPass: process.env.SUBSONIC_PASS || process.env.NAVIDROME_PASS || '',
      lastfmUser: process.env.LASTFM_USER || '',
      lastfmApiKey: process.env.LASTFM_API_KEY || '',
      listenbrainzUser: process.env.LISTENBRAINZ_USER || '',
      listenbrainzToken: process.env.LISTENBRAINZ_TOKEN || '',
      listenbrainzBaseUrl: (process.env.LISTENBRAINZ_BASE_URL || 'https://api.listenbrainz.org').replace(/\/+$/, ''),
      audioMuseUrl: sanitizeHttpUrl(process.env.AUDIOMUSE_URL || ''),
      audioMuseWeight: Math.max(0.05, Math.min(0.35, Number(process.env.AUDIOMUSE_WEIGHT || 0.15) || 0.15)),
      timeCapsuleMinPlays: Math.max(1, Math.min(50, parseInt(process.env.TIME_CAPSULE_MIN_PLAYS || '5', 10) || 5)),
      timeCapsuleMinDays: Math.max(7, Math.min(730, parseInt(process.env.TIME_CAPSULE_MIN_DAYS || '90', 10) || 90)),
      passportSchemaVersion: Number(process.env.PASSPORT_SCHEMA_VERSION) === 12 ? 12 : 14,
      discogsToken: process.env.DISCOGS_TOKEN || '',
      envAdminSecret: process.env.TAKTIS_ENGINE_ADMIN_SECRET || process.env.SYMBRAIN_ADMIN_SECRET || '',
    };
  }

  load() {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.persisted = parsed;
        }
      }
    } catch (err) {
      console.warn(`[Taktis Engine] Failed to load ${CONFIG_FILENAME}: ${err.message}`);
      this.persisted = {};
    }
    this.loadAdminAuth();
    return this.getEffectiveConfig();
  }

  loadAdminAuth() {
    this.adminAuth = null;
    const resetRequested = /^(1|true|yes)$/i.test(
      String(process.env.RESET_ADMIN_PASSWORD || process.env.TAKTIS_RESET_ADMIN_PASSWORD || '').trim()
    );
    if (resetRequested) {
      try {
        if (fs.existsSync(this.adminAuthPath)) {
          fs.unlinkSync(this.adminAuthPath);
          console.log('[Taktis Engine] RESET_ADMIN_PASSWORD=true: cleared persisted Dashboard admin password.');
        }
      } catch (err) {
        console.warn(`[Taktis Engine] Failed to reset ${ADMIN_AUTH_FILENAME}: ${err.message}`);
      }
      return null;
    }
    try {
      if (fs.existsSync(this.adminAuthPath)) {
        const raw = fs.readFileSync(this.adminAuthPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.salt === 'string' && parsed.salt && typeof parsed.hash === 'string' && parsed.hash) {
          this.adminAuth = {
            algorithm: parsed.algorithm === 'scrypt' ? 'scrypt' : 'scrypt',
            salt: parsed.salt,
            hash: parsed.hash,
            createdAt: parsed.createdAt || null,
          };
        }
      }
    } catch (err) {
      console.warn(`[Taktis Engine] Failed to load ${ADMIN_AUTH_FILENAME}: ${err.message}`);
      this.adminAuth = null;
    }
    return this.adminAuth;
  }

  saveAdminAuthAtomic(record) {
    fs.mkdirSync(path.dirname(this.adminAuthPath), { recursive: true });
    const tempPath = `${this.adminAuthPath}.${process.pid}.${Date.now()}.tmp`;
    const payload = JSON.stringify(record, null, 2);
    fs.writeFileSync(tempPath, payload, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(tempPath, 0o600);
    } catch {}
    fs.renameSync(tempPath, this.adminAuthPath);
    try {
      fs.chmodSync(this.adminAuthPath, 0o600);
    } catch {}
  }

  saveAtomic() {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    const tempPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
    const payload = JSON.stringify(
      {
        ...this.persisted,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    );
    fs.writeFileSync(tempPath, payload, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(tempPath, 0o600);
    } catch {}
    fs.renameSync(tempPath, this.configPath);
    try {
      fs.chmodSync(this.configPath, 0o600);
    } catch {}
  }

  getEffectiveConfig() {
    const env = this.getEnvDefaults();
    const p = this.persisted || {};

    const pick = (key, envVal) => {
      if (Object.prototype.hasOwnProperty.call(p, key) && typeof p[key] === 'string') {
        return p[key];
      }
      return envVal;
    };

    return {
      navidromeUrl: (pick('navidromeUrl', env.navidromeUrl) || 'http://localhost:4533').replace(/\/+$/, ''),
      remoteProxyUrl: (pick('remoteProxyUrl', env.remoteProxyUrl) || '').replace(/\/+$/, ''),
      subsonicUser: pick('subsonicUser', env.subsonicUser),
      subsonicPass: pick('subsonicPass', env.subsonicPass),
      lastfmUser: pick('lastfmUser', env.lastfmUser),
      lastfmApiKey: pick('lastfmApiKey', env.lastfmApiKey),
      listenbrainzUser: pick('listenbrainzUser', env.listenbrainzUser),
      listenbrainzToken: pick('listenbrainzToken', env.listenbrainzToken),
      listenbrainzBaseUrl: (pick('listenbrainzBaseUrl', env.listenbrainzBaseUrl) || 'https://api.listenbrainz.org').replace(/\/+$/, ''),
      audioMuseUrl: sanitizeHttpUrl(pick('audioMuseUrl', env.audioMuseUrl) || ''),
      audioMuseWeight: Number.isFinite(Number(p.audioMuseWeight))
        ? Math.max(0.05, Math.min(0.35, Number(p.audioMuseWeight)))
        : env.audioMuseWeight,
      timeCapsuleMinPlays: Number.isFinite(Number(p.timeCapsuleMinPlays))
        ? Math.max(1, Math.min(50, parseInt(p.timeCapsuleMinPlays, 10)))
        : env.timeCapsuleMinPlays,
      timeCapsuleMinDays: Number.isFinite(Number(p.timeCapsuleMinDays))
        ? Math.max(7, Math.min(730, parseInt(p.timeCapsuleMinDays, 10)))
        : env.timeCapsuleMinDays,
      passportSchemaVersion: ([12, 14].includes(Number(p.passportSchemaVersion))
        ? Number(p.passportSchemaVersion)
        : env.passportSchemaVersion) || 14,
      discogsToken: pick('discogsToken', env.discogsToken),
      envAdminSecret: env.envAdminSecret,
      adminSecretHash: typeof p.adminSecretHash === 'string' ? p.adminSecretHash : '',
      updatedAt: p.updatedAt || null,
    };
  }

  hasAdminSecret() {
    const eff = this.getEffectiveConfig();
    return Boolean(
      (eff.envAdminSecret && eff.envAdminSecret.trim()) ||
      (this.adminAuth && this.adminAuth.salt && this.adminAuth.hash) ||
      eff.adminSecretHash
    );
  }

  needsSetup() {
    return !this.hasAdminSecret();
  }

  isEnvManagedAdmin() {
    const eff = this.getEffectiveConfig();
    return Boolean(eff.envAdminSecret && eff.envAdminSecret.trim());
  }

  setupInitialAdminPassword(password) {
    if (!this.needsSetup()) {
      return { ok: false, statusCode: 403, error: 'Admin password already configured' };
    }
    const clean = String(password || '').trim();
    if (clean.length < 8 || clean.length > 128) {
      return { ok: false, statusCode: 400, error: 'Password must be between 8 and 128 characters' };
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(clean, salt, 32).toString('hex');
    const record = {
      algorithm: 'scrypt',
      salt,
      hash,
      createdAt: new Date().toISOString(),
    };
    this.saveAdminAuthAtomic(record);
    this.adminAuth = record;
    return { ok: true, token: this.issueSessionToken() };
  }

  changeAdminPassword(currentPassword, newPassword) {
    if (this.isEnvManagedAdmin()) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Admin password is managed by TAKTIS_ENGINE_ADMIN_SECRET environment variable',
      };
    }
    if (!this.verifyAdminPassword(currentPassword)) {
      return { ok: false, statusCode: 401, error: 'Current password is incorrect' };
    }
    const clean = String(newPassword || '').trim();
    if (clean.length < 8 || clean.length > 128) {
      return { ok: false, statusCode: 400, error: 'Password must be between 8 and 128 characters' };
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(clean, salt, 32).toString('hex');
    const record = {
      algorithm: 'scrypt',
      salt,
      hash,
      createdAt: this.adminAuth?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.saveAdminAuthAtomic(record);
    this.adminAuth = record;
    if (this.persisted && this.persisted.adminSecretHash) {
      delete this.persisted.adminSecretHash;
      this.saveAtomic();
    }
    return { ok: true, token: this.issueSessionToken() };
  }

  verifyAdminPassword(candidate) {
    const clean = String(candidate || '');
    if (!clean) return false;
    const eff = this.getEffectiveConfig();
    if (eff.envAdminSecret && eff.envAdminSecret.trim() && timingSafeCompareStr(clean, eff.envAdminSecret.trim())) {
      return true;
    }
    if (this.adminAuth && this.adminAuth.salt && this.adminAuth.hash) {
      try {
        const derivedHex = crypto.scryptSync(clean, this.adminAuth.salt, 32).toString('hex');
        return timingSafeCompareStr(derivedHex, this.adminAuth.hash);
      } catch {
        return false;
      }
    }
    if (eff.adminSecretHash && verifyPasswordHash(clean, eff.adminSecretHash)) {
      return true;
    }
    return false;
  }

  issueSessionToken() {
    const exp = Date.now() + SESSION_TTL_MS;
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${exp}.${nonce}`;
    const sig = crypto.createHmac('sha256', this.sessionKey).update(payload).digest('hex');
    return `tkdash.${payload}.${sig}`;
  }

  verifySessionToken(token) {
    const raw = String(token || '').trim();
    if (!raw.startsWith('tkdash.')) return false;
    const parts = raw.split('.');
    if (parts.length !== 4) return false;
    const [, expStr, nonce, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || Date.now() > exp) return false;
    const expectedSig = crypto
      .createHmac('sha256', this.sessionKey)
      .update(`${expStr}.${nonce}`)
      .digest('hex');
    return timingSafeCompareStr(sig, expectedSig);
  }

  isAuthorizedRequest(req) {
    if (!this.hasAdminSecret()) return false;
    const authHeader = String(req.headers['authorization'] || '');
    const taktisHeader = String(req.headers['x-taktis-token'] || req.headers['x-sym-token'] || '').trim();
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const supplied = taktisHeader || bearer;
    if (!supplied) return false;
    if (this.verifySessionToken(supplied)) return true;
    return this.verifyAdminPassword(supplied);
  }

  updateConfig(patch = {}) {
    const next = { ...this.persisted };
    const warnings = [];

    if (typeof patch.navidromeUrl === 'string') {
      const trimmed = patch.navidromeUrl.trim();
      if (!trimmed) {
        delete next.navidromeUrl;
      } else {
        const safe = sanitizeHttpUrl(trimmed);
        if (!safe) return { ok: false, error: 'Invalid Navidrome/Subsonic URL (must start with http:// or https://)' };
        next.navidromeUrl = safe;
      }
    }

    if (typeof patch.subsonicUser === 'string') {
      next.subsonicUser = patch.subsonicUser.trim().slice(0, 128);
    }

    if (patch.clearSubsonicPass === true) {
      next.subsonicPass = '';
    } else if (typeof patch.subsonicPass === 'string' && patch.subsonicPass.length > 0) {
      next.subsonicPass = patch.subsonicPass.slice(0, 256);
    }

    if (typeof patch.lastfmUser === 'string') {
      next.lastfmUser = patch.lastfmUser.trim().slice(0, 128);
    }

    if (patch.clearLastfmApiKey === true) {
      next.lastfmApiKey = '';
    } else if (typeof patch.lastfmApiKey === 'string' && patch.lastfmApiKey.length > 0) {
      next.lastfmApiKey = patch.lastfmApiKey.trim().slice(0, 256);
    }

    if (typeof patch.listenbrainzUser === 'string') {
      next.listenbrainzUser = patch.listenbrainzUser.trim().slice(0, 128);
    }

    if (patch.clearListenbrainzToken === true) {
      next.listenbrainzToken = '';
    } else if (typeof patch.listenbrainzToken === 'string' && patch.listenbrainzToken.length > 0) {
      next.listenbrainzToken = patch.listenbrainzToken.trim().slice(0, 256);
    }

    if (typeof patch.listenbrainzBaseUrl === 'string') {
      const trimmed = patch.listenbrainzBaseUrl.trim();
      if (!trimmed) {
        delete next.listenbrainzBaseUrl;
      } else {
        const safe = sanitizeHttpUrl(trimmed);
        if (!safe) return { ok: false, error: 'Invalid ListenBrainz base URL' };
        next.listenbrainzBaseUrl = safe;
      }
    }

    if (typeof patch.audioMuseUrl === 'string') {
      const trimmed = patch.audioMuseUrl.trim();
      if (!trimmed) {
        next.audioMuseUrl = '';
      } else {
        const safe = sanitizeHttpUrl(trimmed);
        if (!safe) return { ok: false, error: 'Invalid AudioMuse-AI URL (must start with http:// or https://)' };
        next.audioMuseUrl = safe;
      }
    }

    if (patch.audioMuseWeight !== undefined && Number.isFinite(Number(patch.audioMuseWeight))) {
      next.audioMuseWeight = Math.max(0.05, Math.min(0.35, Number(patch.audioMuseWeight)));
    }

    if (patch.timeCapsuleMinPlays !== undefined && Number.isFinite(Number(patch.timeCapsuleMinPlays))) {
      next.timeCapsuleMinPlays = Math.max(1, Math.min(50, parseInt(patch.timeCapsuleMinPlays, 10)));
    }

    if (patch.timeCapsuleMinDays !== undefined && Number.isFinite(Number(patch.timeCapsuleMinDays))) {
      next.timeCapsuleMinDays = Math.max(7, Math.min(730, parseInt(patch.timeCapsuleMinDays, 10)));
    }

    if (patch.passportSchemaVersion !== undefined) {
      const v = Number(patch.passportSchemaVersion);
      if (v !== 12 && v !== 14) return { ok: false, error: 'passportSchemaVersion must be 12 or 14' };
      next.passportSchemaVersion = v;
    }

    if (patch.clearDiscogsToken === true) {
      next.discogsToken = '';
    } else if (typeof patch.discogsToken === 'string' && patch.discogsToken.length > 0) {
      next.discogsToken = patch.discogsToken.trim().slice(0, 256);
    }

    if (typeof patch.newAdminPassword === 'string' && patch.newAdminPassword.trim().length > 0) {
      if (this.isEnvManagedAdmin()) {
        warnings.push('Admin secret is managed by TAKTIS_ENGINE_ADMIN_SECRET environment variable');
      } else {
        const cleanPass = patch.newAdminPassword.trim();
        if (cleanPass.length < 6 || cleanPass.length > 128) {
          return { ok: false, error: 'Admin password must be between 6 and 128 characters' };
        }
        next.adminSecretHash = hashPassword(cleanPass);
      }
    }

    this.persisted = next;
    this.saveAtomic();
    return { ok: true, config: this.getPublicConfig(), warnings };
  }

  getPublicConfig() {
    const eff = this.getEffectiveConfig();
    return {
      navidromeUrl: eff.navidromeUrl,
      subsonicUser: eff.subsonicUser,
      hasSubsonicPass: Boolean(eff.subsonicPass),
      lastfmUser: eff.lastfmUser,
      hasLastfmApiKey: Boolean(eff.lastfmApiKey),
      listenbrainzUser: eff.listenbrainzUser,
      hasListenbrainzToken: Boolean(eff.listenbrainzToken),
      listenbrainzBaseUrl: eff.listenbrainzBaseUrl,
      audioMuseUrl: eff.audioMuseUrl,
      audioMuseEnabled: Boolean(eff.audioMuseUrl),
      audioMuseWeight: eff.audioMuseWeight,
      timeCapsuleMinPlays: eff.timeCapsuleMinPlays,
      timeCapsuleMinDays: eff.timeCapsuleMinDays,
      passportSchemaVersion: eff.passportSchemaVersion,
      hasDiscogsToken: Boolean(eff.discogsToken),
      discoveryUsers: Object.entries(this.persisted?.discoveryUsers || {}).map(([username, v]) => ({
        username,
        listenbrainzUser: v?.listenbrainzUser || '',
        hasListenbrainzToken: Boolean(v?.listenbrainzToken),
        lastfmUser: v?.lastfmUser || '',
        hasLastfmApiKey: Boolean(v?.lastfmApiKey),
      })),
      envAdminManaged: Boolean(eff.envAdminSecret),
      updatedAt: eff.updatedAt,
    };
  }

  hasDiscoveryUserOverride(username) {
    const clean = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    return Boolean(clean && this.persisted?.discoveryUsers && this.persisted.discoveryUsers[clean]);
  }

  getEffectiveDiscoveryConfig(username) {
    const base = this.getEffectiveConfig();
    const clean = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    const ov = clean && this.persisted?.discoveryUsers ? this.persisted.discoveryUsers[clean] : null;
    if (!ov) return base;
    return {
      ...base,
      listenbrainzUser: typeof ov.listenbrainzUser === 'string' ? ov.listenbrainzUser : base.listenbrainzUser,
      listenbrainzToken: typeof ov.listenbrainzToken === 'string' && ov.listenbrainzToken ? ov.listenbrainzToken : base.listenbrainzToken,
      lastfmUser: typeof ov.lastfmUser === 'string' ? ov.lastfmUser : base.lastfmUser,
      lastfmApiKey: typeof ov.lastfmApiKey === 'string' && ov.lastfmApiKey ? ov.lastfmApiKey : base.lastfmApiKey,
    };
  }

  upsertDiscoveryUser(username, patch = {}) {
    const clean = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (!clean) return { ok: false, error: 'Valid Navidrome username required' };
    const next = { ...this.persisted };
    const map = { ...(next.discoveryUsers || {}) };
    const prev = map[clean] || {};
    const entry = { ...prev };
    if (typeof patch.listenbrainzUser === 'string') entry.listenbrainzUser = patch.listenbrainzUser.trim();
    if (typeof patch.listenbrainzToken === 'string' && patch.listenbrainzToken.trim()) {
      entry.listenbrainzToken = patch.listenbrainzToken.trim();
    }
    if (typeof patch.lastfmUser === 'string') entry.lastfmUser = patch.lastfmUser.trim();
    if (typeof patch.lastfmApiKey === 'string' && patch.lastfmApiKey.trim()) {
      entry.lastfmApiKey = patch.lastfmApiKey.trim();
    }
    entry.updatedAt = new Date().toISOString();
    map[clean] = entry;
    next.discoveryUsers = map;
    this.persisted = next;
    this.saveAtomic();
    return { ok: true, username: clean, discoveryUsers: this.getPublicConfig().discoveryUsers };
  }

  removeDiscoveryUser(username) {
    const clean = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (!clean) return { ok: false, error: 'Valid Navidrome username required' };
    const next = { ...this.persisted };
    if (next.discoveryUsers && next.discoveryUsers[clean]) {
      const map = { ...next.discoveryUsers };
      delete map[clean];
      next.discoveryUsers = map;
      this.persisted = next;
      this.saveAtomic();
    }
    return { ok: true, username: clean, discoveryUsers: this.getPublicConfig().discoveryUsers };
  }
}

module.exports = { EngineConfigManager, sanitizeHttpUrl };
