/**
 * Bellum Gloriosum v2.0 — RPG Sessions Story Point Sync Bridge
 *
 * Runs strictly in the GM's browser:
 *   RPG Sessions API  <-->  GM Browser  <-->  Firebase Realtime DB  <-->  Players
 *
 * Security notes:
 * - Proxy URL, API token, and chosen gameId are stored ONLY in the GM's localStorage.
 * - They are NEVER written to Firebase, URL query params, or Player Links.
 * - Players never talk to RPG Sessions directly.
 *
 * Rate-limit notes:
 * - Respects X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, and Retry-After
 *   so it adapts automatically to any RPG Sessions Patreon tier (incl. Adventurer).
 * - Pauses automatic polling while the GM tab is hidden and slows down if remaining quota < 25%.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'bellum_v2_rpgs_cfg';
  const DEFAULT_BASE_URL = 'https://app.rpgsessions.com';
  const ALLOWED_POLL_SECONDS = [5, 10, 15, 30, 0];

  const callbacks = {
    getStoryPoints: null,
    hasGmAuthority: null,
    onRemotePool: null,
    onStatusChange: null
  };

  let config = {
    proxyUrl: '',
    token: '',
    gameId: '',
    gameName: '',
    pollIntervalSec: 10,
    autoConnect: false
  };

  let connected = false;
  let initialPullDone = false;
  let syncing = false;
  let throttled = false;
  let lastSyncedPool = null; // { lightSide, darkSide, total }
  let lastSyncAt = 0;
  let writeEpoch = 0;
  let pendingTarget = null; // { lightSide, darkSide, total }
  let debounceTimer = null;
  let pollTimer = null;
  let backoffUntil = 0;
  let rateLimit = {
    limit: null,
    remaining: null,
    resetAt: null,
    updatedAt: 0
  };
  let me = null;
  let cachedGames = [];
  let errorMsg = '';
  let visibilityBound = false;

  function readStorage(key) {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function writeStorage(key, val) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
    } catch {
      // ignore quota/privacy errors
    }
  }

  function normalizeProxyUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  function normalizePollSec(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n)) return 10;
    if (ALLOWED_POLL_SECONDS.includes(n)) return n;
    if (n <= 0) return 0;
    return Math.max(5, Math.min(120, Math.round(n)));
  }

  function loadConfig() {
    try {
      const raw = readStorage(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          config = {
            proxyUrl: normalizeProxyUrl(parsed.proxyUrl),
            token: String(parsed.token || '').trim(),
            gameId: String(parsed.gameId || '').trim(),
            gameName: String(parsed.gameName || '').trim(),
            pollIntervalSec: normalizePollSec(parsed.pollIntervalSec),
            autoConnect: Boolean(parsed.autoConnect)
          };
        }
      }
    } catch {
      // ignore malformed local config
    }
    return { ...config };
  }

  function saveConfig(patch) {
    config = {
      ...config,
      ...patch
    };
    config.proxyUrl = normalizeProxyUrl(config.proxyUrl);
    config.token = String(config.token || '').trim();
    config.gameId = String(config.gameId || '').trim();
    config.gameName = String(config.gameName || '').trim();
    config.pollIntervalSec = normalizePollSec(config.pollIntervalSec);
    config.autoConnect = Boolean(config.autoConnect);
    writeStorage(STORAGE_KEY, JSON.stringify(config));
    return { ...config };
  }

  // ===== PURE HELPERS =====
  function countStoryPoints(arr) {
    let lightSide = 0;
    let darkSide = 0;
    if (Array.isArray(arr)) {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] === 'player') lightSide += 1;
        else darkSide += 1;
      }
    }
    return { lightSide, darkSide, total: lightSide + darkSide };
  }

  function reconcileStoryPointsArray(currentArr, targetLightRaw, targetDarkRaw) {
    const arr = Array.isArray(currentArr) ? currentArr.slice() : [];
    const targetLight = Math.max(0, Math.round(Number(targetLightRaw) || 0));
    const targetDark = Math.max(0, Math.round(Number(targetDarkRaw) || 0));
    const targetTotal = targetLight + targetDark;

    let { lightSide: curLight, darkSide: curDark } = countStoryPoints(arr);
    if (curLight === targetLight && curDark === targetDark && arr.length === targetTotal) {
      return { changed: false, next: arr };
    }

    // Trim excess tokens from the right, preferring the side that currently has too many
    while (arr.length > targetTotal && curDark > targetDark) {
      const idx = arr.lastIndexOf('gm');
      if (idx === -1) break;
      arr.splice(idx, 1);
      curDark -= 1;
    }
    while (arr.length > targetTotal && curLight > targetLight) {
      const idx = arr.lastIndexOf('player');
      if (idx === -1) break;
      arr.splice(idx, 1);
      curLight -= 1;
    }
    while (arr.length > targetTotal) {
      const removed = arr.pop();
      if (removed === 'player') curLight -= 1;
      else curDark -= 1;
    }

    // Add missing tokens up to targetTotal
    while (arr.length < targetTotal && curLight < targetLight) {
      arr.push('player');
      curLight += 1;
    }
    while (arr.length < targetTotal && curDark < targetDark) {
      arr.push('gm');
      curDark += 1;
    }

    // Balance sides by flipping in place so badge order stays stable
    if (curLight > targetLight) {
      let toFlip = curLight - targetLight;
      for (let i = arr.length - 1; i >= 0 && toFlip > 0; i--) {
        if (arr[i] === 'player') {
          arr[i] = 'gm';
          toFlip -= 1;
        }
      }
    } else if (curLight < targetLight) {
      let toFlip = targetLight - curLight;
      for (let i = 0; i < arr.length && toFlip > 0; i++) {
        if (arr[i] !== 'player') {
          arr[i] = 'player';
          toFlip -= 1;
        }
      }
    }

    return { changed: true, next: arr };
  }

  function pushChunkedOps(ops, action, side, amount) {
    let left = Math.max(0, Math.round(Number(amount) || 0));
    while (left > 0) {
      const chunk = Math.min(10, left);
      ops.push({ action, side, amount: chunk });
      left -= chunk;
    }
  }

  function computePoolOperations(fromPool, toPool) {
    let curLight = Math.max(0, Math.round(Number(fromPool?.lightSide) || 0));
    let curDark = Math.max(0, Math.round(Number(fromPool?.darkSide) || 0));
    const toLight = Math.max(0, Math.round(Number(toPool?.lightSide) || 0));
    const toDark = Math.max(0, Math.round(Number(toPool?.darkSide) || 0));

    const ops = [];
    const dTotal = (toLight + toDark) - (curLight + curDark);

    if (dTotal === 0) {
      if (curLight > toLight) pushChunkedOps(ops, 'flip', 'player', curLight - toLight);
      else if (curDark > toDark) pushChunkedOps(ops, 'flip', 'gm', curDark - toDark);
      return ops;
    }

    if (dTotal > 0) {
      if (toLight >= curLight && toDark >= curDark) {
        if (toLight > curLight) pushChunkedOps(ops, 'add', 'player', toLight - curLight);
        if (toDark > curDark) pushChunkedOps(ops, 'add', 'gm', toDark - curDark);
      } else {
        const growSide = toLight > curLight ? 'player' : 'gm';
        pushChunkedOps(ops, 'add', growSide, dTotal);
        if (growSide === 'player') curLight += dTotal;
        else curDark += dTotal;
        if (curLight > toLight) pushChunkedOps(ops, 'flip', 'player', curLight - toLight);
        else if (curDark > toDark) pushChunkedOps(ops, 'flip', 'gm', curDark - toDark);
      }
      return ops;
    }

    // dTotal < 0
    const rem = -dTotal;
    if (toLight <= curLight && toDark <= curDark) {
      if (curLight > toLight) pushChunkedOps(ops, 'remove', 'player', curLight - toLight);
      if (curDark > toDark) pushChunkedOps(ops, 'remove', 'gm', curDark - toDark);
    } else {
      const shrinkSide = curLight > toLight ? 'player' : 'gm';
      pushChunkedOps(ops, 'remove', shrinkSide, rem);
      if (shrinkSide === 'player') curLight -= rem;
      else curDark -= rem;
      if (curLight > toLight) pushChunkedOps(ops, 'flip', 'player', curLight - toLight);
      else if (curDark > toDark) pushChunkedOps(ops, 'flip', 'gm', curDark - toDark);
    }
    return ops;
  }

  function generateUuid() {
    const c = (typeof window !== 'undefined' && window.crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    const bytes = new Uint8Array(16);
    if (c && typeof c.getRandomValues === 'function') {
      c.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function getHeader(headers, name) {
    if (!headers) return null;
    if (typeof headers.get === 'function') {
      return headers.get(name) ?? headers.get(name.toLowerCase()) ?? null;
    }
    const lower = name.toLowerCase();
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === lower) return headers[k];
    }
    return null;
  }

  function parseRateLimitHeaders(headers) {
    const limRaw = getHeader(headers, 'X-RateLimit-Limit');
    const remRaw = getHeader(headers, 'X-RateLimit-Remaining');
    const rstRaw = getHeader(headers, 'X-RateLimit-Reset');

    let updated = false;
    if (limRaw != null && limRaw !== '') {
      const lim = Number(limRaw);
      if (Number.isFinite(lim) && lim >= 0) {
        rateLimit.limit = lim;
        updated = true;
      }
    }
    if (remRaw != null && remRaw !== '') {
      const rem = Number(remRaw);
      if (Number.isFinite(rem) && rem >= 0) {
        rateLimit.remaining = rem;
        updated = true;
      }
    }
    if (rstRaw != null && rstRaw !== '') {
      const rst = Number(rstRaw);
      if (Number.isFinite(rst) && rst > 0) {
        // Handle Unix epoch seconds (> 1e9) or delta seconds
        rateLimit.resetAt = rst > 1e9 ? rst * 1000 : Date.now() + rst * 1000;
        updated = true;
      }
    }
    if (updated) rateLimit.updatedAt = Date.now();
  }

  function parseRetryAfterMs(headers) {
    const raw = getHeader(headers, 'Retry-After');
    if (raw == null || raw === '') return 30000;
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) return Math.max(1000, Math.round(secs * 1000));
    const dt = Date.parse(raw);
    if (Number.isFinite(dt)) return Math.max(1000, dt - Date.now());
    return 30000;
  }

  function getStatus() {
    return {
      connected,
      initialPullDone,
      syncing,
      throttled,
      proxyUrl: config.proxyUrl,
      token: config.token,
      gameId: config.gameId,
      gameName: config.gameName,
      pollIntervalSec: config.pollIntervalSec,
      autoConnect: config.autoConnect,
      lastSyncedPool: lastSyncedPool ? { ...lastSyncedPool } : null,
      lastSyncAt,
      backoffUntil,
      rateLimit: { ...rateLimit },
      me: me ? { ...me } : null,
      cachedGames: cachedGames.slice(),
      error: errorMsg
    };
  }

  function emitStatus() {
    if (typeof callbacks.onStatusChange === 'function') callbacks.onStatusChange(getStatus());
  }

  function isConnected() {
    return connected;
  }

  function getConfig() {
    return { ...config };
  }

  function savePartialConfig(patch) {
    const res = saveConfig(patch);
    emitStatus();
    return res;
  }

  function getBaseUrl(overrideProxyUrl) {
    const raw = overrideProxyUrl !== undefined ? normalizeProxyUrl(overrideProxyUrl) : config.proxyUrl;
    return raw || DEFAULT_BASE_URL;
  }

  // ===== HTTP CLIENT =====
  async function apiRequest(method, path, body = null, overrides = null) {
    const token = String(overrides?.token !== undefined ? overrides.token : config.token).trim();
    if (!token) {
      return { ok: false, status: 0, error: 'Enter your RPG Sessions API token (rpgs_live_...).' };
    }
    const base = getBaseUrl(overrides?.proxyUrl);
    const url = `${base}${path}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json'
    };
    const fetchOpts = { method, headers };
    if (body != null) {
      headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(body);
    }

    const fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function')
      ? window.fetch.bind(window)
      : (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) {
      return { ok: false, status: 0, error: 'Fetch API is unavailable in this environment.' };
    }

    let resp;
    try {
      resp = await fetchFn(url, fetchOpts);
    } catch (err) {
      const msg = err && err.name === 'TypeError'
        ? 'Blocked by browser CORS or unreachable proxy — check your Cloudflare Worker Proxy URL (see RPGSESSIONS_SETUP.md).'
        : (err?.message || 'Network request to RPG Sessions failed.');
      return { ok: false, status: 0, networkError: true, error: msg };
    }

    parseRateLimitHeaders(resp.headers);

    let data = null;
    try {
      const text = await resp.text();
      if (text) data = JSON.parse(text);
    } catch {
      data = null;
    }

    if (resp.status === 429) {
      const retryAfterMs = parseRetryAfterMs(resp.headers);
      backoffUntil = Date.now() + retryAfterMs;
      throttled = true;
      const waitSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
      errorMsg = `Rate limited by RPG Sessions — waiting ${waitSec}s...`;
      emitStatus();
      return { ok: false, status: 429, retryAfterMs, error: errorMsg, data };
    }

    if (!resp.ok) {
      const apiErr = data?.error || `HTTP ${resp.status}`;
      const code = data?.code || '';
      return { ok: false, status: resp.status, code, error: apiErr, data };
    }

    return { ok: true, status: resp.status, data };
  }

  async function fetchAccountAndGames(opts = {}) {
    const overrides = {
      proxyUrl: opts.proxyUrl !== undefined ? opts.proxyUrl : config.proxyUrl,
      token: opts.token !== undefined ? opts.token : config.token
    };
    const meRes = await apiRequest('GET', '/api/v1/me', null, overrides);
    if (!meRes.ok) {
      errorMsg = meRes.error;
      emitStatus();
      return { ok: false, error: meRes.error, rateLimit: { ...rateLimit } };
    }
    const scopes = Array.isArray(meRes.data?.scopes) ? meRes.data.scopes : [];
    if (scopes.length && !scopes.includes('read')) {
      errorMsg = 'This API token is missing the required "read" scope.';
      emitStatus();
      return { ok: false, error: errorMsg, me: meRes.data, rateLimit: { ...rateLimit } };
    }

    const gamesRes = await apiRequest('GET', '/api/v1/games?status=active&limit=100&sort=recent-desc', null, overrides);
    if (!gamesRes.ok) {
      errorMsg = gamesRes.error;
      emitStatus();
      return { ok: false, error: gamesRes.error, me: meRes.data, rateLimit: { ...rateLimit } };
    }

    me = meRes.data;
    cachedGames = Array.isArray(gamesRes.data?.data) ? gamesRes.data.data : [];
    errorMsg = scopes.length && !scopes.includes('write')
      ? 'Connected read-only: token is missing the "write" scope (Bellum Gloriosum flips will not push back).'
      : '';
    emitStatus();
    return { ok: true, me, games: cachedGames.slice(), rateLimit: { ...rateLimit }, warning: errorMsg };
  }

  // ===== RATE-LIMIT AWARE SCHEDULER =====
  function computeEffectivePollMs() {
    const now = Date.now();
    if (now < backoffUntil) {
      throttled = true;
      if (config.pollIntervalSec <= 0) return 0;
      const base = config.pollIntervalSec * 1000;
      return Math.max(base, backoffUntil - now + 500);
    }
    if (config.pollIntervalSec <= 0) {
      throttled = false;
      return 0;
    }
    const base = config.pollIntervalSec * 1000;
    if (rateLimit.limit && rateLimit.limit > 0 && rateLimit.remaining != null) {
      if (rateLimit.remaining <= 2 && rateLimit.resetAt && rateLimit.resetAt > now) {
        throttled = true;
        return Math.max(base, rateLimit.resetAt - now + 1000);
      }
      const lowThreshold = Math.max(4, Math.ceil(rateLimit.limit * 0.25));
      if (rateLimit.remaining < lowThreshold) {
        throttled = true;
        return Math.min(60000, Math.max(base * 2, 15000));
      }
    }
    throttled = false;
    return base;
  }

  function clearPollTimer() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleNextPoll() {
    clearPollTimer();
    if (!connected) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const ms = computeEffectivePollMs();
    if (ms <= 0) return;
    pollTimer = setTimeout(() => {
      pollOnce({ force: false });
    }, ms);
  }

  function handleVisibilityChange() {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      clearPollTimer();
    } else if (connected) {
      pollOnce({ force: false });
    }
  }

  function bindVisibilityListener() {
    if (visibilityBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = true;
  }

  // ===== CONNECT / DISCONNECT / SYNC =====
  async function connect(opts = {}) {
    const prevConnected = connected;
    clearPollTimer();
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    pendingTarget = null;

    saveConfig({
      proxyUrl: opts.proxyUrl !== undefined ? opts.proxyUrl : config.proxyUrl,
      token: opts.token !== undefined ? opts.token : config.token,
      gameId: opts.gameId !== undefined ? opts.gameId : config.gameId,
      gameName: opts.gameName !== undefined ? opts.gameName : config.gameName,
      pollIntervalSec: opts.pollIntervalSec !== undefined ? opts.pollIntervalSec : config.pollIntervalSec,
      autoConnect: true
    });

    if (!config.token) {
      errorMsg = 'Enter your RPG Sessions API token (rpgs_live_...).';
      connected = false;
      initialPullDone = false;
      emitStatus();
      return { ok: false, error: errorMsg };
    }
    if (!config.gameId) {
      errorMsg = 'Select or enter an RPG Sessions Game ID.';
      connected = false;
      initialPullDone = false;
      emitStatus();
      return { ok: false, error: errorMsg };
    }

    // Best-effort account metadata lookup if missing
    if (!me) {
      const meRes = await apiRequest('GET', '/api/v1/me');
      if (meRes.ok) {
        me = meRes.data;
        const foundGame = cachedGames.find(g => g.id === config.gameId);
        if (foundGame && !config.gameName) saveConfig({ gameName: foundGame.name });
      } else if (meRes.status === 401 || meRes.status === 403 || meRes.networkError || meRes.status === 429) {
        errorMsg = meRes.error;
        connected = false;
        initialPullDone = false;
        emitStatus();
        return { ok: false, error: meRes.error };
      }
    }

    // Pull initial pool — RPG Sessions is source of truth on initial connect
    const poolRes = await apiRequest('GET', `/api/v1/game/${encodeURIComponent(config.gameId)}/destiny-pool`);
    if (!poolRes.ok) {
      errorMsg = poolRes.error;
      connected = false;
      initialPullDone = false;
      emitStatus();
      return { ok: false, error: poolRes.error };
    }

    const pool = {
      lightSide: Math.max(0, Math.round(Number(poolRes.data?.lightSide) || 0)),
      darkSide: Math.max(0, Math.round(Number(poolRes.data?.darkSide) || 0)),
      total: Math.max(0, Math.round(Number(poolRes.data?.total) || 0))
    };
    pool.total = pool.lightSide + pool.darkSide;

    connected = true;
    initialPullDone = true;
    lastSyncedPool = pool;
    lastSyncAt = Date.now();
    backoffUntil = 0;
    const scopes = Array.isArray(me?.scopes) ? me.scopes : [];
    errorMsg = scopes.length && !scopes.includes('write')
      ? 'Read-only token (missing "write" scope) — flips in Bellum Gloriosum will not push back.'
      : '';

    bindVisibilityListener();
    if (typeof callbacks.onRemotePool === 'function') {
      callbacks.onRemotePool({ ...pool }, { isInitial: true, isAuto: Boolean(opts.isAuto), gameName: config.gameName });
    }
    computeEffectivePollMs();
    scheduleNextPoll();
    emitStatus();
    return { ok: true, pool: { ...pool }, reconnected: prevConnected, gameName: config.gameName };
  }

  function disconnect({ clearAutoConnect = true } = {}) {
    clearPollTimer();
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    connected = false;
    initialPullDone = false;
    syncing = false;
    throttled = false;
    pendingTarget = null;
    errorMsg = '';
    if (clearAutoConnect) saveConfig({ autoConnect: false });
    emitStatus();
  }

  async function pollOnce({ force = false } = {}) {
    if (!connected) return { ok: false, skipped: true, error: 'Not connected.' };
    if (!force && (syncing || pendingTarget || Date.now() < backoffUntil)) {
      scheduleNextPoll();
      return { ok: false, skipped: true };
    }
    if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return { ok: false, skipped: true };
    }

    const epochAtStart = writeEpoch;
    const res = await apiRequest('GET', `/api/v1/game/${encodeURIComponent(config.gameId)}/destiny-pool`);
    if (!res.ok) {
      if (res.status === 401) {
        errorMsg = res.error;
        disconnect({ clearAutoConnect: true });
        return res;
      }
      if (res.status !== 429) {
        errorMsg = res.error;
        emitStatus();
      }
      scheduleNextPoll();
      return res;
    }

    // Discard stale GET if a local/Player write was queued while this poll was in flight
    if (writeEpoch !== epochAtStart || pendingTarget != null) {
      scheduleNextPoll();
      return { ok: true, discarded: true };
    }

    const pool = {
      lightSide: Math.max(0, Math.round(Number(res.data?.lightSide) || 0)),
      darkSide: Math.max(0, Math.round(Number(res.data?.darkSide) || 0)),
      total: 0
    };
    pool.total = pool.lightSide + pool.darkSide;
    lastSyncAt = Date.now();
    lastSyncedPool = pool;
    const scopes = Array.isArray(me?.scopes) ? me.scopes : [];
    errorMsg = scopes.length && !scopes.includes('write')
      ? 'Read-only token (missing "write" scope) — flips in Bellum Gloriosum will not push back.'
      : '';

    const localCounts = typeof callbacks.getStoryPoints === 'function'
      ? countStoryPoints(callbacks.getStoryPoints())
      : pool;
    const changed = localCounts.lightSide !== pool.lightSide || localCounts.darkSide !== pool.darkSide;
    if (changed && typeof callbacks.onRemotePool === 'function') {
      callbacks.onRemotePool({ ...pool }, { isInitial: false, gameName: config.gameName });
    }
    computeEffectivePollMs();
    scheduleNextPoll();
    emitStatus();
    return { ok: true, pool: { ...pool }, changed };
  }

  function notifyLocalStoryPoints(arr) {
    if (!connected || !initialPullDone) return false;
    const target = countStoryPoints(arr);
    const baseline = pendingTarget || lastSyncedPool;
    if (baseline && baseline.lightSide === target.lightSide && baseline.darkSide === target.darkSide) {
      return false;
    }
    writeEpoch += 1;
    pendingTarget = target;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      flushPendingWrites();
    }, 250);
    return true;
  }

  async function flushPendingWrites() {
    if (!connected || syncing || !pendingTarget) return;
    if (Date.now() < backoffUntil) {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        flushPendingWrites();
      }, Math.max(500, backoffUntil - Date.now() + 250));
      return;
    }

    syncing = true;
    emitStatus();
    try {
      while (connected && pendingTarget) {
        const target = pendingTarget;
        pendingTarget = null;
        const fromPool = lastSyncedPool || { lightSide: 0, darkSide: 0, total: 0 };
        const ops = computePoolOperations(fromPool, target);
        if (ops.length === 0) continue;

        for (let i = 0; i < ops.length; i++) {
          const op = ops[i];
          const res = await apiRequest(
            'POST',
            `/api/v1/game/${encodeURIComponent(config.gameId)}/destiny-pool`,
            { operationId: generateUuid(), ...op }
          );
          if (!res.ok) {
            pendingTarget = null;
            if (res.status !== 429) {
              errorMsg = res.status === 409
                ? 'RPG Sessions pool changed externally — re-syncing...'
                : res.error;
              emitStatus();
            }
            if (res.status === 409 || res.status === 400) {
              syncing = false;
              await pollOnce({ force: true });
            }
            return;
          }
          if (res.data?.pool) {
            lastSyncedPool = {
              lightSide: Math.max(0, Math.round(Number(res.data.pool.lightSide) || 0)),
              darkSide: Math.max(0, Math.round(Number(res.data.pool.darkSide) || 0)),
              total: 0
            };
            lastSyncedPool.total = lastSyncedPool.lightSide + lastSyncedPool.darkSide;
            lastSyncAt = Date.now();
          }
        }
        errorMsg = '';
      }
    } finally {
      syncing = false;
      computeEffectivePollMs();
      scheduleNextPoll();
      emitStatus();
    }
  }

  function init(cb = {}) {
    callbacks.getStoryPoints = cb.getStoryPoints || null;
    callbacks.hasGmAuthority = cb.hasGmAuthority || null;
    callbacks.onRemotePool = cb.onRemotePool || null;
    callbacks.onStatusChange = cb.onStatusChange || null;
    loadConfig();
    const isGmAuth = typeof callbacks.hasGmAuthority === 'function' ? callbacks.hasGmAuthority() : false;
    if (isGmAuth && config.autoConnect && config.token && config.gameId) {
      return connect({ ...config, isAuto: true });
    }
    emitStatus();
    return Promise.resolve({ ok: true, connected: false });
  }

  window.BELLUM_RPGS = {
    init,
    connect,
    disconnect,
    pollOnce,
    notifyLocalStoryPoints,
    fetchAccountAndGames,
    getStatus,
    getConfig,
    savePartialConfig,
    isConnected,
    countStoryPoints,
    reconcileStoryPointsArray,
    computePoolOperations
  };
})();
