'use strict';

/**
 * Taktis Engine 3.0 — Discovery Human-Profile Rate-Limit & Diagnostics Guard
 *
 * Pure Node.js 20 (zero npm dependencies).
 * Protections:
 *   - Skip Debounce (default 2.5s, range 2-3s): ignores Discovery fetches on rapid consecutive skips
 *   - Single Late Pre-Fetch (threshold default 0.75 = 75%): at most 1 pre-fetch when playbackProgress >= 0.75
 *   - Configurable Hourly & Daily Soft Caps (defaults: 15/hour, 40/day):
 *     silently falls back to 100% NAS + Cache while logging the explicit stop reason
 *     (`soft_cap_hourly`, `soft_cap_daily`, `skip_debounce`, `prefetch_too_early`,
 *      `discovery_disabled`, `connector_unconfigured`, `external_error`).
 */

const DEFAULT_SKIP_DEBOUNCE_MS = 2500;
const DEFAULT_PREFETCH_THRESHOLD = 0.75;
const DEFAULT_HOURLY_CAP = 60;
const DEFAULT_DAILY_CAP = 200;
const MANUAL_REPLENISH_HOURLY_CAP = 120;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DIAGNOSTIC_EVENTS = 60;

class DiscoveryGuard {
  constructor(opts = {}) {
    const envDebounce = Number(process.env.TAKTIS_DISCOVERY_SKIP_DEBOUNCE_MS);
    this.skipDebounceMs = Number.isFinite(Number(opts.skipDebounceMs))
      ? Math.max(0, Number(opts.skipDebounceMs))
      : (Number.isFinite(envDebounce) && envDebounce >= 0 ? envDebounce : DEFAULT_SKIP_DEBOUNCE_MS);

    const envThreshold = Number(process.env.TAKTIS_DISCOVERY_PREFETCH_THRESHOLD);
    this.prefetchThreshold = Number.isFinite(Number(opts.prefetchThreshold))
      ? Math.max(0.5, Math.min(0.95, Number(opts.prefetchThreshold)))
      : (Number.isFinite(envThreshold) && envThreshold > 0 ? Math.max(0.5, Math.min(0.95, envThreshold)) : DEFAULT_PREFETCH_THRESHOLD);

    const envHourly = Number(process.env.TAKTIS_DISCOVERY_HOURLY_CAP);
    this.hourlyCap = Number.isFinite(Number(opts.hourlyCap))
      ? Math.max(0, Number(opts.hourlyCap))
      : (Number.isFinite(envHourly) && envHourly >= 0 ? envHourly : DEFAULT_HOURLY_CAP);

    const envDaily = Number(process.env.TAKTIS_DISCOVERY_DAILY_CAP);
    this.dailyCap = Number.isFinite(Number(opts.dailyCap))
      ? Math.max(0, Number(opts.dailyCap))
      : (Number.isFinite(envDaily) && envDaily >= 0 ? envDaily : DEFAULT_DAILY_CAP);

    this.logger = opts.logger || console;
    this.userStates = new Map(); // userKey -> { lastSkipAt, lastFetchTimestamps, lastStopReason }
    this.recentEvents = [];
  }

  _normalizeUser(user) {
    const u = String(user || '').trim().toLowerCase();
    return u || 'global';
  }

  _getState(user) {
    const key = this._normalizeUser(user);
    let st = this.userStates.get(key);
    if (!st) {
      st = {
        lastSkipAt: 0,
        lastFetchTimestamps: [],
        lastStopReason: null,
      };
      this.userStates.set(key, st);
    }
    return { key, st };
  }

  _pruneWindow(st, nowMs) {
    const dayCutoff = nowMs - ONE_DAY_MS;
    st.lastFetchTimestamps = st.lastFetchTimestamps.filter((ts) => ts > dayCutoff && ts <= nowMs + 60000);
    const hourCutoff = nowMs - ONE_HOUR_MS;
    let hourlyUsed = 0;
    for (const ts of st.lastFetchTimestamps) {
      if (ts > hourCutoff) hourlyUsed++;
    }
    return { hourlyUsed, dailyUsed: st.lastFetchTimestamps.length };
  }

  _recordEvent(userKey, action, reason, detail = '', nowMs = Date.now()) {
    this.recentEvents.push({
      ts: nowMs,
      iso: new Date(nowMs).toISOString(),
      user: userKey,
      action,
      reason,
      detail,
    });
    if (this.recentEvents.length > MAX_DIAGNOSTIC_EVENTS) {
      this.recentEvents.shift();
    }
  }

  _block(userKey, st, reason, extra = {}, nowMs = Date.now()) {
    const detail = extra.detail || '';
    st.lastStopReason = { reason, ts: nowMs, iso: new Date(nowMs).toISOString(), detail };
    this._recordEvent(userKey, 'blocked', reason, detail, nowMs);
    this.logger.log(
      `[DiscoveryGuard] BLOCKED user="${userKey}" reason="${reason}" ${detail ? `detail="${detail}" ` : ''}-> fallback=NAS+Cache`
    );
    return {
      allowed: false,
      reason,
      maxNewDiscoveries: 0,
      cacheAllowed: true,
      ...extra,
    };
  }

  /**
   * Record a user skip timestamp (triggers skip debounce window for subsequent discovery checks).
   */
  recordSkip(user, nowMs = Date.now()) {
    const { key, st } = this._getState(user);
    st.lastSkipAt = nowMs;
    this._recordEvent(key, 'skip_recorded', 'skip_debounce_arm', `debounceMs=${this.skipDebounceMs}`, nowMs);
    this.logger.log(`[DiscoveryGuard] SKIP_RECORDED user="${key}" debounceMs=${this.skipDebounceMs}`);
  }

  /**
   * Evaluate whether new external Discovery fetches are permitted right now.
   * Note: Cache hits & local NAS playback remain available regardless of external caps.
   */
  evaluatePermission(user, opts = {}) {
    const {
      enableDiscovery = true,
      connectorConfigured = true,
      isSkip = false,
      isPrefetch = false,
      isReplenish = false,
      isInitialAutoplay = false,
      cacheSparse = false,
      playbackProgress = null,
      nowMs = Date.now(),
    } = opts;

    const { key, st } = this._getState(user);

    if (!enableDiscovery) {
      return this._block(key, st, 'discovery_disabled', { detail: 'enableDiscovery=false' }, nowMs);
    }

    if (!connectorConfigured) {
      return this._block(key, st, 'connector_unconfigured', { detail: 'no_external_connector' }, nowMs);
    }

    if (isSkip) {
      const prevSkipAt = st.lastSkipAt;
      st.lastSkipAt = nowMs;
      if (prevSkipAt > 0 && nowMs - prevSkipAt < this.skipDebounceMs) {
        const retryAfterMs = Math.max(0, this.skipDebounceMs - (nowMs - prevSkipAt));
        return this._block(
          key,
          st,
          'skip_debounce',
          { retryAfterMs, detail: `rapid_skip elapsedMs=${nowMs - prevSkipAt} < ${this.skipDebounceMs}` },
          nowMs
        );
      }
    }

    // Manual replenish and a sparse-cache initial autoplay queue bypass only the
    // 75% prefetch guard. Skip debounce and hourly/daily caps still apply.
    const initialAutoplayBootstrap = Boolean(isInitialAutoplay && cacheSparse);
    if (!isReplenish && !initialAutoplayBootstrap && (isPrefetch || playbackProgress !== null) && typeof playbackProgress === 'number' && Number.isFinite(playbackProgress)) {
      if (playbackProgress >= 0 && playbackProgress < this.prefetchThreshold) {
        return this._block(
          key,
          st,
          'prefetch_too_early',
          {
            progress: playbackProgress,
            threshold: this.prefetchThreshold,
            detail: `progress=${playbackProgress.toFixed(2)} < ${this.prefetchThreshold}`,
          },
          nowMs
        );
      }
    }

    const { hourlyUsed, dailyUsed } = this._pruneWindow(st, nowMs);
    const effectiveHourlyCap = isReplenish ? Math.max(this.hourlyCap, MANUAL_REPLENISH_HOURLY_CAP) : this.hourlyCap;

    if (hourlyUsed >= effectiveHourlyCap) {
      return this._block(
        key,
        st,
        'soft_cap_hourly',
        {
          hourlyUsed,
          hourlyCap: effectiveHourlyCap,
          dailyUsed,
          dailyCap: this.dailyCap,
          detail: `hourly=${hourlyUsed}/${effectiveHourlyCap}`,
        },
        nowMs
      );
    }

    if (dailyUsed >= this.dailyCap) {
      return this._block(
        key,
        st,
        'soft_cap_daily',
        {
          hourlyUsed,
          hourlyCap: this.hourlyCap,
          dailyUsed,
          dailyCap: this.dailyCap,
          detail: `daily=${dailyUsed}/${this.dailyCap}`,
        },
        nowMs
      );
    }

    const remaining = Math.max(0, Math.min(effectiveHourlyCap - hourlyUsed, this.dailyCap - dailyUsed));
    const maxNewDiscoveries = isPrefetch && !isReplenish && !initialAutoplayBootstrap ? Math.min(1, remaining) : remaining;

    return {
      allowed: true,
      reason: 'ok',
      maxNewDiscoveries,
      isPrefetch: Boolean(isPrefetch),
      isReplenish: Boolean(isReplenish),
      isInitialAutoplay: Boolean(isInitialAutoplay),
      cacheSparse: Boolean(cacheSparse),
      cacheAllowed: true,
      hourlyUsed,
      hourlyCap: effectiveHourlyCap,
      dailyUsed,
      dailyCap: this.dailyCap,
    };
  }

  /**
   * Record `count` newly completed external Discovery fetches against hourly/daily soft caps.
   */
  recordExternalFetch(user, count = 1, nowMs = Date.now()) {
    const n = Math.max(0, Number(count) || 0);
    if (n === 0) return;
    const { key, st } = this._getState(user);
    for (let i = 0; i < n; i++) {
      st.lastFetchTimestamps.push(nowMs);
    }
    const { hourlyUsed, dailyUsed } = this._pruneWindow(st, nowMs);
    this._recordEvent(key, 'external_fetch', 'ok', `count=${n} hourly=${hourlyUsed}/${this.hourlyCap} daily=${dailyUsed}/${this.dailyCap}`, nowMs);
    this.logger.log(
      `[DiscoveryGuard] FETCH user="${key}" count=${n} hourly=${hourlyUsed}/${this.hourlyCap} daily=${dailyUsed}/${this.dailyCap}`
    );
  }

  /**
   * Record an external connector error and log explicit fallback to NAS + Cache.
   */
  recordExternalError(user, errMsg = 'unknown_error', nowMs = Date.now()) {
    const { key, st } = this._getState(user);
    const detail = String(errMsg || 'unknown_error');
    st.lastStopReason = { reason: 'external_error', ts: nowMs, iso: new Date(nowMs).toISOString(), detail };
    this._recordEvent(key, 'fallback', 'external_error', detail, nowMs);
    this.logger.log(
      `[DiscoveryGuard] FALLBACK user="${key}" reason="external_error" detail="${detail}" -> fallback=NAS+Cache`
    );
  }

  getDiagnostics(user = null, nowMs = Date.now()) {
    const config = {
      skipDebounceMs: this.skipDebounceMs,
      prefetchThreshold: this.prefetchThreshold,
      hourlyCap: this.hourlyCap,
      dailyCap: this.dailyCap,
    };

    if (user) {
      const { key, st } = this._getState(user);
      const { hourlyUsed, dailyUsed } = this._pruneWindow(st, nowMs);
      return {
        config,
        user: key,
        hourlyUsed,
        dailyUsed,
        lastSkipAt: st.lastSkipAt || null,
        lastStopReason: st.lastStopReason,
        recentEvents: this.recentEvents.filter((e) => e.user === key).slice(-25),
      };
    }

    const users = {};
    for (const [key, st] of this.userStates.entries()) {
      const { hourlyUsed, dailyUsed } = this._pruneWindow(st, nowMs);
      users[key] = {
        hourlyUsed,
        dailyUsed,
        lastSkipAt: st.lastSkipAt || null,
        lastStopReason: st.lastStopReason,
      };
    }

    return {
      config,
      users,
      recentEvents: this.recentEvents.slice(-30),
    };
  }
}

module.exports = {
  DiscoveryGuard,
  DEFAULT_SKIP_DEBOUNCE_MS,
  DEFAULT_PREFETCH_THRESHOLD,
  DEFAULT_HOURLY_CAP,
  DEFAULT_DAILY_CAP,
  MANUAL_REPLENISH_HOURLY_CAP,
};
