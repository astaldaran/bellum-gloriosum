/**
 * Bellum Gloriosum v2.0 — Real-Time Multiplayer Sync Engine
 * Supports:
 *  - Firebase Realtime Database (cloud, $0/mo Spark tier, always online)
 *  - Local Multi-Tab Test Transport (BroadcastChannel + localStorage, zero setup)
 *  - Solo Offline Mode (no transport active; pure localStorage fallback)
 *
 * Slice-based state partitioning prevents concurrent edit clobbering and
 * enforces client-side GM vs. Player write boundaries:
 *   GM writes:     core, storyPoints, pcs/<id>, pcsOrder, fleets, logs, liveResolution
 *   Player writes: storyPoints, pcs/<id>, fleets, logs
 */
(() => {
  'use strict';

  const CFG_STORAGE_KEY = 'bellum_v2_sync_cfg';
  const CLIENT_ID_KEY = 'bellum_v2_client_id';
  const LOCAL_ROOM_PREFIX = 'bellum_v2_localroom_';

  const callbacks = {
    getState: null,
    applyRemoteSlices: null,
    applyRemoteLiveResolution: null,
    onStatusChange: null,
    onPresenceChange: null,
    onRpgsRelayRequest: null
  };

  function safeKey(raw) {
    return String(raw || 'default')
      .trim()
      .replace(/[.#$\[\]\/]+/g, '-')
      .replace(/\s+/g, '-')
      .slice(0, 64) || 'default';
  }

  function hashKey(str) {
    // Lightweight deterministic djb2-x2 hash so raw GM passphrase isn't stored in DB
    const s = String(str || '');
    let h1 = 5381;
    let h2 = 52711;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = ((h1 << 5) + h1) ^ c;
      h2 = ((h2 << 5) + h2) ^ c;
    }
    return `${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
  }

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
      // ignore storage quota / privacy errors
    }
  }

  function getOrCreateClientId() {
    let cid = readStorage(CLIENT_ID_KEY);
    if (!cid) {
      cid = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      writeStorage(CLIENT_ID_KEY, cid);
    }
    return cid;
  }

  const clientId = getOrCreateClientId();
  let seq = 0;
  let transport = 'none'; // 'none' | 'firebase' | 'localtest'
  let connected = false;
  let errorMsg = '';
  let roomId = 'bellum-gloriosum';
  let databaseURL = '';
  let gmKey = '';
  let sessionRole = 'gm'; // 'gm' | 'player'
  let displayLabel = 'GM';
  let presenceMap = {}; // clientId -> { role, label, onlineAt }
  let lastSent = {
    core: '',
    storyPoints: '',
    pcs: {},
    pcsOrder: '',
    fleets: '',
    logs: ''
  };
  let lastLiveResJson = '';

  // Active transport handles
  let fbDb = null;
  let fbRefs = [];
  let fbPresenceRef = null;
  let bc = null;
  let bcHeartbeatTimer = null;
  let bcPruneTimer = null;
  let bcUnloadHandler = null;
  let rpgsRelayAvailable = false;
  const processedRelayIds = new Set();
  const pendingRelayResolvers = new Map();

  function nextSeq() {
    seq += 1;
    return seq;
  }

  function getFileConfig() {
    const fc = (typeof window !== 'undefined' && window.BELLUM_FIREBASE_CONFIG) || {};
    return {
      databaseURL: String(fc.databaseURL || '').trim().replace(/\/+$/, ''),
      defaultRoom: safeKey(fc.defaultRoom || 'bellum-gloriosum'),
      gmKey: String(fc.gmKey || '').trim()
    };
  }

  function loadSavedConfig() {
    try {
      const raw = readStorage(CFG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {
      // ignore
    }
    return {};
  }

  function saveConfig(patch) {
    const cur = loadSavedConfig();
    writeStorage(CFG_STORAGE_KEY, JSON.stringify({ ...cur, ...patch }));
  }

  function parseConnectionParams() {
    const fileCfg = getFileConfig();
    const saved = loadSavedConfig();
    const search = (typeof window !== 'undefined' && window.location && window.location.search) || '';
    const params = typeof URLSearchParams !== 'undefined' ? new URLSearchParams(search) : null;

    const urlRoom = params ? params.get('room') : null;
    const urlDb = params ? params.get('db') : null;
    const urlGm = params ? params.get('gm') : null;
    const urlRole = params ? params.get('role') : null;
    const urlLocalTest = params ? params.get('localtest') === '1' : false;

    const resolvedRoom = safeKey(urlRoom || saved.roomId || fileCfg.defaultRoom || 'bellum-gloriosum');
    const resolvedDb = String(urlDb || saved.databaseURL || fileCfg.databaseURL || '').trim().replace(/\/+$/, '');
    const savedGmKeyForRoom = (saved.roomId === resolvedRoom && saved.gmKey) ? String(saved.gmKey) : '';
    const effectiveGmKey = String((urlGm && urlGm !== '1' ? urlGm : '') || savedGmKeyForRoom || fileCfg.gmKey || '').trim();

    const shouldAutoLocalTest = urlLocalTest;
    const shouldAutoFirebase = !shouldAutoLocalTest && Boolean(resolvedDb) && (Boolean(urlDb) || Boolean(urlRoom) || Boolean(urlRole) || Boolean(urlGm) || Boolean(fileCfg.databaseURL) || saved.autoConnect === true);
    const hasLiveTarget = shouldAutoLocalTest || shouldAutoFirebase;

    let resolvedRole = 'gm';
    if (hasLiveTarget) {
      if (urlRole === 'player') {
        resolvedRole = 'player';
      } else if (urlGm) {
        if (fileCfg.gmKey && urlGm !== '1' && urlGm !== fileCfg.gmKey) {
          resolvedRole = 'player';
        } else {
          resolvedRole = 'gm';
        }
      } else if (shouldAutoLocalTest && urlRole === 'gm') {
        resolvedRole = 'gm';
      } else if (saved.autoConnect && saved.roomId === resolvedRoom && saved.lastRole === 'gm') {
        resolvedRole = 'gm';
      } else {
        // Sharing a plain site URL without ?gm=... always lands in Player View
        resolvedRole = 'player';
      }
    }

    return {
      roomId: resolvedRoom,
      databaseURL: resolvedDb,
      gmKey: effectiveGmKey,
      urlGm: urlGm || '',
      role: resolvedRole,
      autoConnectTransport: shouldAutoLocalTest ? 'localtest' : (shouldAutoFirebase ? 'firebase' : 'none'),
      displayLabel: saved.displayLabel || (resolvedRole === 'gm' ? 'GM' : 'Player')
    };
  }

  function getPresenceList() {
    return Object.entries(presenceMap).map(([id, info]) => ({
      clientId: id,
      role: info?.role || 'player',
      label: info?.label || (info?.role === 'gm' ? 'GM' : 'Player'),
      rpgsRelay: Boolean(info?.rpgsRelay),
      onlineAt: Number(info?.onlineAt) || 0,
      isMe: id === clientId
    })).sort((a, b) => (a.role === b.role ? a.label.localeCompare(b.label) : (a.role === 'gm' ? -1 : 1)));
  }

  function isGmRpgsRelayOnline() {
    return Object.values(presenceMap).some(p => p && p.role === 'gm' && p.rpgsRelay === true);
  }

  function buildMyPresenceInfo() {
    return {
      role: sessionRole,
      label: displayLabel,
      rpgsRelay: Boolean(sessionRole === 'gm' && rpgsRelayAvailable),
      onlineAt: Date.now()
    };
  }

  function setRpgsRelayAvailable(flag) {
    const next = Boolean(flag);
    const prev = rpgsRelayAvailable;
    rpgsRelayAvailable = next;
    const effective = Boolean(sessionRole === 'gm' && rpgsRelayAvailable);
    const presenceChanged = Boolean(presenceMap[clientId] && presenceMap[clientId].rpgsRelay !== effective);
    if (presenceMap[clientId]) {
      presenceMap[clientId] = buildMyPresenceInfo();
    }
    if (transport === 'firebase' && fbPresenceRef && connected) {
      if (next !== prev || presenceChanged) {
        fbPresenceRef.update({ rpgsRelay: effective, onlineAt: Date.now() }).catch(() => {});
      }
    } else if (transport === 'localtest' && bc && (next !== prev || presenceChanged)) {
      bc.postMessage({ type: 'presence_pong', clientId, info: { role: sessionRole, label: displayLabel, rpgsRelay: effective } });
    }
    if (next !== prev && typeof callbacks.onPresenceChange === 'function') {
      callbacks.onPresenceChange(getPresenceList());
    }
  }

  function getStatus() {
    return {
      connected,
      transport,
      roomId,
      databaseURL,
      gmKey,
      sessionRole,
      displayLabel,
      clientId,
      presence: getPresenceList(),
      error: errorMsg
    };
  }

  function emitStatus() {
    if (typeof callbacks.onStatusChange === 'function') callbacks.onStatusChange(getStatus());
  }

  function emitPresence() {
    if (typeof callbacks.onPresenceChange === 'function') callbacks.onPresenceChange(getPresenceList());
    emitStatus();
  }

  function buildShareLinks() {
    const originPath = (typeof window !== 'undefined' && window.location)
      ? `${window.location.origin}${window.location.pathname}`
      : 'http://localhost:8766/';
    const fileCfg = getFileConfig();
    const r = safeKey(roomId);
    const needDbParam = Boolean(databaseURL) && databaseURL !== fileCfg.databaseURL;
    const baseParts = [`room=${encodeURIComponent(r)}`];
    if (needDbParam) baseParts.push(`db=${encodeURIComponent(databaseURL)}`);

    const playerUrl = `${originPath}?${baseParts.join('&')}&role=player`;
    const gmParam = gmKey ? encodeURIComponent(gmKey) : '1';
    const gmUrl = `${originPath}?${baseParts.join('&')}&gm=${gmParam}`;
    const localTestPlayerUrl = `${originPath}?room=${encodeURIComponent(r)}&localtest=1&role=player`;
    const localTestGmUrl = `${originPath}?room=${encodeURIComponent(r)}&localtest=1&role=gm`;
    return { playerUrl, gmUrl, localTestPlayerUrl, localTestGmUrl };
  }

  function buildSlices(state) {
    if (!state || typeof state !== 'object') return null;
    const metaCopy = { ...(state.meta || {}) };
    // Never sync local preview toggle (GM vs Player preview)
    delete metaCopy.mode;

    const core = {
      meta: metaCopy,
      travelRules: state.travelRules || {},
      campaignRules: state.campaignRules || [],
      regions: state.regions || [],
      sectors: state.sectors || [],
      nemeses: state.nemeses || [],
      initiative: state.initiative || null,
      characterAbilities: state.characterAbilities || [],
      talentUses: state.talentUses || {},
      regionCombatMods: state.regionCombatMods || {},
      abilityUses: state.abilityUses || {},
      vuilraithForceNames: state.vuilraithForceNames || {},
      neuroglaiveTokens: state.neuroglaiveTokens || [],
      crisisPoints: state.crisisPoints || [],
      vuilraithMaxAmalgamation: Math.max(1, Math.min(5, Number(state.vuilraithMaxAmalgamation) || 5)),
      generatedWormholes: state.generatedWormholes || { allied: { alpha: null, beta: null }, mahact: { alpha: null, beta: null } },
      pendingPhase: state.pendingPhase ?? null,
      sessionSnapshots: state.sessionSnapshots || []
    };

    const pcsMap = {};
    const pcsOrder = [];
    (Array.isArray(state.pcs) ? state.pcs : []).forEach(p => {
      if (!p || !p.id) return;
      pcsMap[p.id] = p;
      pcsOrder.push(p.id);
    });

    return {
      coreJson: JSON.stringify(core),
      storyPointsJson: JSON.stringify(state.storyPoints || []),
      pcsMapJson: Object.fromEntries(Object.entries(pcsMap).map(([id, obj]) => [id, JSON.stringify(obj)])),
      pcsOrderJson: JSON.stringify(pcsOrder),
      fleetsJson: JSON.stringify({ fleets: state.fleets || [], transits: state.transits || [] }),
      logsJson: JSON.stringify({
        travelLog: (Array.isArray(state.travelLog) ? state.travelLog : []).slice(0, 500),
        rollHistory: (Array.isArray(state.rollHistory) ? state.rollHistory : []).slice(0, 300)
      })
    };
  }

  function snapshotLastSent(state) {
    const built = buildSlices(state);
    if (!built) return;
    lastSent = {
      core: built.coreJson,
      storyPoints: built.storyPointsJson,
      pcs: { ...built.pcsMapJson },
      pcsOrder: built.pcsOrderJson,
      fleets: built.fleetsJson,
      logs: built.logsJson
    };
  }

  function isOwnEcho(env) {
    return env && env.clientId === clientId && Number(env.seq) <= seq;
  }

  function makeEnvelope(json) {
    return {
      json,
      clientId,
      seq: nextSeq(),
      updatedAt: Date.now()
    };
  }

  // ===== LOCAL MULTI-TAB TEST TRANSPORT (BroadcastChannel + localStorage) =====
  function getLocalRoomKey() {
    return `${LOCAL_ROOM_PREFIX}${safeKey(roomId)}`;
  }

  function readLocalRoom() {
    try {
      const raw = readStorage(getLocalRoomKey());
      return raw ? JSON.parse(raw) : { slices: { pcs: {} }, liveResolution: null };
    } catch {
      return { slices: { pcs: {} }, liveResolution: null };
    }
  }

  function writeLocalRoom(roomObj) {
    writeStorage(getLocalRoomKey(), JSON.stringify(roomObj));
  }

  function writeSliceToLocal(slicePath, jsonVal, isDelete = false) {
    const env = makeEnvelope(isDelete ? null : jsonVal);
    const room = readLocalRoom();
    if (!room.slices) room.slices = {};
    if (!room.slices.pcs) room.slices.pcs = {};
    if (slicePath === 'liveResolution') {
      room.liveResolution = isDelete ? null : env;
    } else if (slicePath.startsWith('pcs/')) {
      const pcId = slicePath.slice(4);
      if (isDelete) delete room.slices.pcs[pcId];
      else room.slices.pcs[pcId] = env;
    } else {
      if (isDelete) delete room.slices[slicePath];
      else room.slices[slicePath] = env;
    }
    writeLocalRoom(room);
    if (bc) {
      bc.postMessage({ type: 'slice', path: slicePath, env, isDelete });
    }
  }

  function connectLocalTest(opts = {}) {
    disconnect();
    roomId = safeKey(opts.roomId || roomId);
    sessionRole = opts.role === 'player' ? 'player' : 'gm';
    displayLabel = String(opts.displayLabel || (sessionRole === 'gm' ? 'GM' : 'Player')).trim() || 'Player';
    transport = 'localtest';
    errorMsg = '';

    if (typeof BroadcastChannel === 'undefined') {
      connected = false;
      errorMsg = 'BroadcastChannel is not supported in this browser.';
      emitStatus();
      return { ok: false, error: errorMsg };
    }

    bc = new BroadcastChannel(`bellum_v2_room_${roomId}`);
    connected = true;
    presenceMap = { [clientId]: { role: sessionRole, label: displayLabel, onlineAt: Date.now() } };

    // Hydrate from existing local room snapshot if present
    const room = readLocalRoom();
    const initialSlices = {};
    let hasExisting = false;
    if (room.slices?.core?.json) {
      try {
        initialSlices.core = JSON.parse(room.slices.core.json);
        lastSent.core = room.slices.core.json;
        hasExisting = true;
      } catch { /* ignore */ }
    }
    if (room.slices?.storyPoints?.json) {
      try {
        initialSlices.storyPoints = JSON.parse(room.slices.storyPoints.json);
        lastSent.storyPoints = room.slices.storyPoints.json;
        hasExisting = true;
      } catch { /* ignore */ }
    }
    if (room.slices?.pcsOrder?.json) {
      try {
        initialSlices.pcsOrder = JSON.parse(room.slices.pcsOrder.json);
        lastSent.pcsOrder = room.slices.pcsOrder.json;
        hasExisting = true;
      } catch { /* ignore */ }
    }
    if (room.slices?.pcs && typeof room.slices.pcs === 'object') {
      const pcsMap = {};
      Object.entries(room.slices.pcs).forEach(([k, env]) => {
        if (env?.json) {
          try {
            const obj = JSON.parse(env.json);
            if (obj?.id) {
              pcsMap[obj.id] = obj;
              lastSent.pcs[obj.id] = env.json;
              hasExisting = true;
            }
          } catch { /* ignore */ }
        }
      });
      if (Object.keys(pcsMap).length) initialSlices.pcsMap = pcsMap;
    }
    if (room.slices?.fleets?.json) {
      try {
        initialSlices.fleets = JSON.parse(room.slices.fleets.json);
        lastSent.fleets = room.slices.fleets.json;
        hasExisting = true;
      } catch { /* ignore */ }
    }
    if (room.slices?.logs?.json) {
      try {
        initialSlices.logs = JSON.parse(room.slices.logs.json);
        lastSent.logs = room.slices.logs.json;
        hasExisting = true;
      } catch { /* ignore */ }
    }

    if (hasExisting && typeof callbacks.applyRemoteSlices === 'function') {
      callbacks.applyRemoteSlices(initialSlices);
    } else if (sessionRole === 'gm' && typeof callbacks.getState === 'function') {
      pushFullState(callbacks.getState());
    }

    if (room.liveResolution?.json && typeof callbacks.applyRemoteLiveResolution === 'function') {
      try {
        callbacks.applyRemoteLiveResolution(JSON.parse(room.liveResolution.json));
      } catch { /* ignore */ }
    }

    bc.onmessage = evt => {
      const msg = evt?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'presence_ping' || msg.type === 'presence_pong') {
        if (msg.clientId && msg.info) {
          presenceMap[msg.clientId] = { ...msg.info, onlineAt: Date.now() };
          emitPresence();
        }
        if (msg.type === 'presence_ping' && bc) {
          bc.postMessage({ type: 'presence_pong', clientId, info: { role: sessionRole, label: displayLabel, rpgsRelay: Boolean(sessionRole === 'gm' && rpgsRelayAvailable) } });
        }
        return;
      }
      if (msg.type === 'rpgs_relay_req') {
        if (sessionRole === 'gm' && msg.clientId !== clientId && msg.id && !processedRelayIds.has(msg.id) && typeof callbacks.onRpgsRelayRequest === 'function') {
          processedRelayIds.add(msg.id);
          if (processedRelayIds.size > 200) processedRelayIds.delete(processedRelayIds.values().next().value);
          callbacks.onRpgsRelayRequest({ id: msg.id, action: msg.action, payload: msg.payload, fromClientId: msg.clientId });
        }
        return;
      }
      if (msg.type === 'rpgs_relay_res') {
        const resolver = msg.id ? pendingRelayResolvers.get(msg.id) : null;
        if (resolver) {
          pendingRelayResolvers.delete(msg.id);
          resolver(msg.response || { ok: false, error: 'Relay failed.' });
        }
        return;
      }
      if (msg.type === 'presence_leave') {
        if (msg.clientId && presenceMap[msg.clientId]) {
          delete presenceMap[msg.clientId];
          emitPresence();
        }
        return;
      }
      if (msg.type === 'slice') {
        const { path, env, isDelete } = msg;
        if (!isDelete && isOwnEcho(env)) return;
        handleIncomingSingleSlice(path, env, isDelete);
      }
    };

    bc.postMessage({ type: 'presence_ping', clientId, info: { role: sessionRole, label: displayLabel, rpgsRelay: Boolean(sessionRole === 'gm' && rpgsRelayAvailable) } });
    bcHeartbeatTimer = setInterval(() => {
      if (bc) {
        presenceMap[clientId] = buildMyPresenceInfo();
        bc.postMessage({ type: 'presence_pong', clientId, info: { role: sessionRole, label: displayLabel, rpgsRelay: Boolean(sessionRole === 'gm' && rpgsRelayAvailable) } });
      }
    }, 8000);
    bcPruneTimer = setInterval(() => {
      const cutoff = Date.now() - 22000;
      let changed = false;
      Object.keys(presenceMap).forEach(id => {
        if (id !== clientId && (presenceMap[id]?.onlineAt || 0) < cutoff) {
          delete presenceMap[id];
          changed = true;
        }
      });
      if (changed) emitPresence();
    }, 10000);
    bcUnloadHandler = () => {
      if (bc) bc.postMessage({ type: 'presence_leave', clientId });
    };
    if (typeof window !== 'undefined') window.addEventListener('beforeunload', bcUnloadHandler);

    saveConfig({ roomId, lastRole: sessionRole, displayLabel, autoConnect: false });
    emitPresence();
    return { ok: true, transport: 'localtest', role: sessionRole, roomId };
  }

  function handleIncomingSingleSlice(path, env, isDelete = false) {
    if (path === 'liveResolution') {
      if (typeof callbacks.applyRemoteLiveResolution !== 'function') return;
      if (isDelete || !env?.json) {
        lastLiveResJson = '';
        callbacks.applyRemoteLiveResolution(null);
        return;
      }
      lastLiveResJson = env.json;
      try {
        callbacks.applyRemoteLiveResolution(JSON.parse(env.json));
      } catch {
        callbacks.applyRemoteLiveResolution(null);
      }
      return;
    }

    if (typeof callbacks.applyRemoteSlices !== 'function') return;
    if (isDelete || !env?.json) {
      if (path.startsWith('pcs/')) {
        const pcKey = path.slice(4);
        delete lastSent.pcs[pcKey];
      }
      return;
    }

    try {
      const parsed = JSON.parse(env.json);
      if (path === 'core') {
        lastSent.core = env.json;
        callbacks.applyRemoteSlices({ core: parsed });
      } else if (path === 'storyPoints') {
        lastSent.storyPoints = env.json;
        callbacks.applyRemoteSlices({ storyPoints: parsed });
      } else if (path === 'pcsOrder') {
        lastSent.pcsOrder = env.json;
        callbacks.applyRemoteSlices({ pcsOrder: parsed });
      } else if (path.startsWith('pcs/')) {
        const id = parsed?.id || path.slice(4);
        lastSent.pcs[id] = env.json;
        callbacks.applyRemoteSlices({ pcsMap: { [id]: parsed } });
      } else if (path === 'fleets') {
        lastSent.fleets = env.json;
        callbacks.applyRemoteSlices({ fleets: parsed });
      } else if (path === 'logs') {
        lastSent.logs = env.json;
        callbacks.applyRemoteSlices({ logs: parsed });
      }
    } catch {
      // ignore malformed remote payload
    }
  }

  // ===== FIREBASE REALTIME DATABASE TRANSPORT =====
  function getFirebaseApp(dbUrl) {
    if (typeof window === 'undefined' || !window.firebase || typeof window.firebase.database !== 'function') {
      return null;
    }
    const appName = `bellum_v2_${hashKey(dbUrl)}`;
    const existing = window.firebase.apps.find(a => a.name === appName);
    if (existing) return existing;
    return window.firebase.initializeApp({ databaseURL: dbUrl }, appName);
  }

  function writeSliceToFirebase(slicePath, jsonVal, isDelete = false) {
    if (!fbDb) return;
    const base = `rooms/${roomId}`;
    const fullPath = slicePath === 'liveResolution'
      ? `${base}/liveResolution`
      : `${base}/slices/${slicePath}`;
    const ref = fbDb.ref(fullPath);
    if (isDelete) {
      ref.remove().catch(err => {
        errorMsg = err?.message || 'Firebase write failed';
        emitStatus();
      });
    } else {
      ref.set(makeEnvelope(jsonVal)).catch(err => {
        errorMsg = err?.message || 'Firebase write failed';
        emitStatus();
      });
    }
  }

  function attachFbListener(ref, eventName, handler) {
    ref.on(eventName, handler, err => {
      errorMsg = err?.message || 'Firebase read permission error';
      emitStatus();
    });
    fbRefs.push({ ref, eventName, handler });
  }

  async function connectFirebase(opts = {}) {
    disconnect();
    const dbUrl = String(opts.databaseURL || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[a-zA-Z0-9.-]+/.test(dbUrl)) {
      errorMsg = 'Please enter a valid Firebase Realtime Database URL starting with https://';
      emitStatus();
      return { ok: false, error: errorMsg };
    }
    const app = getFirebaseApp(dbUrl);
    if (!app) {
      errorMsg = 'Firebase SDK did not load (check internet connection). You can use Local Test mode offline.';
      emitStatus();
      return { ok: false, error: errorMsg };
    }

    databaseURL = dbUrl;
    roomId = safeKey(opts.roomId || roomId);
    gmKey = String(opts.gmKey || '').trim();
    sessionRole = opts.role === 'player' ? 'player' : 'gm';
    displayLabel = String(opts.displayLabel || (sessionRole === 'gm' ? 'GM' : 'Player')).trim() || 'Player';
    transport = 'firebase';
    errorMsg = '';

    fbDb = app.database();
    const roomBase = `rooms/${roomId}`;

    try {
      // Optional GM passphrase check against room's gmKeyHash
      if (sessionRole === 'gm') {
        const hashSnap = await fbDb.ref(`${roomBase}/meta/gmKeyHash`).once('value');
        const existingHash = hashSnap.val();
        if (existingHash) {
          if (!gmKey || hashKey(gmKey) !== existingHash) {
            sessionRole = 'player';
            errorMsg = 'GM passphrase did not match this room — connected in Player View.';
          }
        } else if (gmKey) {
          await fbDb.ref(`${roomBase}/meta/gmKeyHash`).set(hashKey(gmKey));
        }
      }

      // Check whether room already has campaign data
      const coreSnap = await fbDb.ref(`${roomBase}/slices/core`).once('value');
      const roomHasData = coreSnap.exists();
      if (!roomHasData && sessionRole === 'gm' && opts.seedIfEmpty !== false && typeof callbacks.getState === 'function') {
        pushFullState(callbacks.getState());
      } else if (roomHasData) {
        snapshotLastSent(callbacks.getState ? callbacks.getState() : null);
      }

      // Presence & connection status
      const connRef = fbDb.ref('.info/connected');
      fbPresenceRef = fbDb.ref(`${roomBase}/presence/${clientId}`);
      attachFbListener(connRef, 'value', snap => {
        connected = Boolean(snap.val());
        if (connected && fbPresenceRef) {
          fbPresenceRef.onDisconnect().remove().catch(() => {});
          fbPresenceRef.set(buildMyPresenceInfo()).catch(() => {});
        }
        emitStatus();
      });

      attachFbListener(fbDb.ref(`${roomBase}/presence`), 'value', snap => {
        presenceMap = snap.val() || {};
        emitPresence();
      });

      // GM relay listener for Player RPG Sessions actions (rolls, vitals, crits)
      if (sessionRole === 'gm') {
        attachFbListener(fbDb.ref(`${roomBase}/rpgsRelay`), 'child_added', snap => {
          const val = snap.val();
          const reqId = snap.key || val?.id;
          if (!val || !reqId || val.status !== 'pending' || val.clientId === clientId) return;
          if (processedRelayIds.has(reqId)) return;
          if (val.createdAt && Date.now() - Number(val.createdAt) > 30000) return;
          processedRelayIds.add(reqId);
          if (processedRelayIds.size > 200) processedRelayIds.delete(processedRelayIds.values().next().value);
          if (typeof callbacks.onRpgsRelayRequest === 'function') {
            callbacks.onRpgsRelayRequest({ id: reqId, action: val.action, payload: val.payload, fromClientId: val.clientId });
          }
        });
      }

      // Slice listeners
      ['core', 'storyPoints', 'pcsOrder', 'fleets', 'logs'].forEach(key => {
        attachFbListener(fbDb.ref(`${roomBase}/slices/${key}`), 'value', snap => {
          const env = snap.val();
          if (!env || isOwnEcho(env)) return;
          handleIncomingSingleSlice(key, env, false);
        });
      });

      const pcsRef = fbDb.ref(`${roomBase}/slices/pcs`);
      attachFbListener(pcsRef, 'child_added', snap => {
        const env = snap.val();
        if (!env || isOwnEcho(env)) return;
        handleIncomingSingleSlice(`pcs/${snap.key}`, env, false);
      });
      attachFbListener(pcsRef, 'child_changed', snap => {
        const env = snap.val();
        if (!env || isOwnEcho(env)) return;
        handleIncomingSingleSlice(`pcs/${snap.key}`, env, false);
      });
      attachFbListener(pcsRef, 'child_removed', snap => {
        handleIncomingSingleSlice(`pcs/${snap.key}`, null, true);
      });

      attachFbListener(fbDb.ref(`${roomBase}/liveResolution`), 'value', snap => {
        const env = snap.val();
        if (!env) {
          handleIncomingSingleSlice('liveResolution', null, true);
          return;
        }
        if (isOwnEcho(env)) return;
        handleIncomingSingleSlice('liveResolution', env, false);
      });

      connected = true;
      saveConfig({
        databaseURL,
        roomId,
        gmKey: sessionRole === 'gm' ? gmKey : '',
        lastRole: sessionRole,
        displayLabel,
        autoConnect: true
      });
      emitStatus();
      return { ok: true, transport: 'firebase', role: sessionRole, roomId, roomHasData };
    } catch (err) {
      errorMsg = err?.message || 'Failed to connect to Firebase Realtime Database.';
      disconnect(true);
      return { ok: false, error: errorMsg };
    }
  }

  function disconnect(keepError = false) {
    if (fbPresenceRef) {
      fbPresenceRef.remove().catch(() => {});
      fbPresenceRef = null;
    }
    fbRefs.forEach(({ ref, eventName, handler }) => {
      try { ref.off(eventName, handler); } catch { /* ignore */ }
    });
    fbRefs = [];
    fbDb = null;

    if (bcUnloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', bcUnloadHandler);
      bcUnloadHandler = null;
    }
    if (bcHeartbeatTimer) { clearInterval(bcHeartbeatTimer); bcHeartbeatTimer = null; }
    if (bcPruneTimer) { clearInterval(bcPruneTimer); bcPruneTimer = null; }
    if (bc) {
      try { bc.postMessage({ type: 'presence_leave', clientId }); } catch { /* ignore */ }
      try { bc.close(); } catch { /* ignore */ }
      bc = null;
    }

    connected = false;
    transport = 'none';
    presenceMap = {};
    if (!keepError) errorMsg = '';
    saveConfig({ autoConnect: false });
    emitStatus();
  }

  function writeSlice(path, jsonVal, isDelete = false) {
    if (transport === 'firebase') writeSliceToFirebase(path, jsonVal, isDelete);
    else if (transport === 'localtest') writeSliceToLocal(path, jsonVal, isDelete);
  }

  function pushFullState(state) {
    if (transport === 'none' || !state) return [];
    const built = buildSlices(state);
    if (!built) return [];
    const pushed = [];
    if (sessionRole === 'gm') {
      writeSlice('core', built.coreJson);
      lastSent.core = built.coreJson;
      pushed.push('core');

      writeSlice('pcsOrder', built.pcsOrderJson);
      lastSent.pcsOrder = built.pcsOrderJson;
      pushed.push('pcsOrder');
    }
    writeSlice('storyPoints', built.storyPointsJson);
    lastSent.storyPoints = built.storyPointsJson;
    pushed.push('storyPoints');

    Object.entries(built.pcsMapJson).forEach(([id, jsonStr]) => {
      writeSlice(`pcs/${safeKey(id)}`, jsonStr);
      lastSent.pcs[id] = jsonStr;
      pushed.push(`pcs/${safeKey(id)}`);
    });

    writeSlice('fleets', built.fleetsJson);
    lastSent.fleets = built.fleetsJson;
    pushed.push('fleets');

    writeSlice('logs', built.logsJson);
    lastSent.logs = built.logsJson;
    pushed.push('logs');
    return pushed;
  }

  function syncDirtySlices(state, roleOverride = null) {
    const role = roleOverride || sessionRole;
    if (transport === 'none' || !state) return [];
    const built = buildSlices(state);
    if (!built) return [];
    const emitted = [];

    // GM-only slices: core & pcsOrder (and PC deletion)
    if (role === 'gm') {
      if (built.coreJson !== lastSent.core) {
        lastSent.core = built.coreJson;
        writeSlice('core', built.coreJson);
        emitted.push('core');
      }
      if (built.pcsOrderJson !== lastSent.pcsOrder) {
        lastSent.pcsOrder = built.pcsOrderJson;
        writeSlice('pcsOrder', built.pcsOrderJson);
        emitted.push('pcsOrder');
      }
      Object.keys(lastSent.pcs).forEach(oldId => {
        if (!(oldId in built.pcsMapJson)) {
          delete lastSent.pcs[oldId];
          writeSlice(`pcs/${safeKey(oldId)}`, null, true);
          emitted.push(`pcs/${safeKey(oldId)}:del`);
        }
      });
    }

    // Shared slices (allowed for both GM & Players)
    if (built.storyPointsJson !== lastSent.storyPoints) {
      lastSent.storyPoints = built.storyPointsJson;
      writeSlice('storyPoints', built.storyPointsJson);
      emitted.push('storyPoints');
    }
    Object.entries(built.pcsMapJson).forEach(([id, jsonStr]) => {
      if (lastSent.pcs[id] !== jsonStr) {
        lastSent.pcs[id] = jsonStr;
        writeSlice(`pcs/${safeKey(id)}`, jsonStr);
        emitted.push(`pcs/${safeKey(id)}`);
      }
    });
    if (built.fleetsJson !== lastSent.fleets) {
      lastSent.fleets = built.fleetsJson;
      writeSlice('fleets', built.fleetsJson);
      emitted.push('fleets');
    }
    if (built.logsJson !== lastSent.logs) {
      lastSent.logs = built.logsJson;
      writeSlice('logs', built.logsJson);
      emitted.push('logs');
    }
    return emitted;
  }

  function publishLiveResolution(payloadOrNull) {
    if (transport === 'none' || sessionRole !== 'gm') return false;
    if (!payloadOrNull) {
      if (lastLiveResJson === '') return false;
      lastLiveResJson = '';
      writeSlice('liveResolution', null, true);
      return true;
    }
    const jsonStr = JSON.stringify({ ...payloadOrNull, active: true, updatedAt: Date.now() });
    if (jsonStr === lastLiveResJson) return false;
    lastLiveResJson = jsonStr;
    writeSlice('liveResolution', jsonStr, false);
    return true;
  }

  function setDisplayLabel(label) {
    const clean = String(label || '').trim().slice(0, 40) || (sessionRole === 'gm' ? 'GM' : 'Player');
    displayLabel = clean;
    saveConfig({ displayLabel: clean });
    if (presenceMap[clientId]) {
      presenceMap[clientId] = { ...presenceMap[clientId], label: clean, onlineAt: Date.now() };
    }
    if (transport === 'firebase' && fbPresenceRef) {
      fbPresenceRef.update({ label: clean, onlineAt: Date.now() }).catch(() => {});
    } else if (transport === 'localtest' && bc) {
      bc.postMessage({ type: 'presence_pong', clientId, info: { role: sessionRole, label: clean } });
    }
    emitPresence();
  }

  async function init(opts = {}) {
    Object.assign(callbacks, opts);
    const parsed = parseConnectionParams();
    roomId = parsed.roomId;
    databaseURL = parsed.databaseURL;
    gmKey = parsed.gmKey;
    sessionRole = parsed.role;
    displayLabel = parsed.displayLabel;

    if (parsed.autoConnectTransport === 'localtest') {
      return connectLocalTest({
        roomId: parsed.roomId,
        role: parsed.role,
        displayLabel: parsed.displayLabel
      });
    }
    if (parsed.autoConnectTransport === 'firebase') {
      return connectFirebase({
        databaseURL: parsed.databaseURL,
        roomId: parsed.roomId,
        gmKey: parsed.urlGm && parsed.urlGm !== '1' ? parsed.urlGm : parsed.gmKey,
        role: parsed.role,
        displayLabel: parsed.displayLabel,
        seedIfEmpty: parsed.role === 'gm'
      });
    }
    emitStatus();
    return { ok: true, transport: 'none', role: sessionRole, roomId };
  }

  async function connect(opts = {}) {
    if (opts.transport === 'localtest') {
      return connectLocalTest(opts);
    }
    return connectFirebase(opts);
  }

  function sendRpgsRelayRequest(action, payload = {}, timeoutMs = 15000) {
    if (transport === 'none' || !connected) {
      return Promise.resolve({ ok: false, unavailable: true, error: 'Not connected to multiplayer room.' });
    }
    const reqId = `rr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    if (transport === 'localtest' && bc) {
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          pendingRelayResolvers.delete(reqId);
          resolve({ ok: false, timeout: true, error: 'GM did not respond to RPG Sessions request in time.' });
        }, timeoutMs);
        pendingRelayResolvers.set(reqId, res => {
          clearTimeout(timer);
          resolve(res);
        });
        bc.postMessage({ type: 'rpgs_relay_req', id: reqId, clientId, action, payload, createdAt: Date.now() });
      });
    }
    if (transport === 'firebase' && fbDb) {
      return new Promise(resolve => {
        const ref = fbDb.ref(`rooms/${roomId}/rpgsRelay/${reqId}`);
        let settled = false;
        const cleanup = () => {
          try { ref.off('value', onVal); } catch { /* ignore */ }
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          ref.remove().catch(() => {});
          resolve({ ok: false, timeout: true, error: 'GM did not respond to RPG Sessions request in time.' });
        }, timeoutMs);
        const onVal = snap => {
          const val = snap.val();
          if (!val || (val.status !== 'done' && val.status !== 'error')) return;
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          ref.remove().catch(() => {});
          resolve(val.response || { ok: false, error: 'Relay failed.' });
        };
        ref.set({ id: reqId, clientId, action, payload, status: 'pending', createdAt: Date.now() })
          .then(() => { ref.on('value', onVal); })
          .catch(err => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, error: err?.message || 'Could not send request to GM.' });
          });
      });
    }
    return Promise.resolve({ ok: false, unavailable: true, error: 'Relay unavailable.' });
  }

  function respondRpgsRelayRequest(reqId, response) {
    if (!reqId) return;
    if (transport === 'localtest' && bc) {
      try { bc.postMessage({ type: 'rpgs_relay_res', id: reqId, response }); } catch { /* ignore */ }
      return;
    }
    if (transport === 'firebase' && fbDb) {
      const ref = fbDb.ref(`rooms/${roomId}/rpgsRelay/${reqId}`);
      ref.update({
        status: response?.ok ? 'done' : 'error',
        response: response || { ok: false, error: 'Unknown error.' },
        respondedAt: Date.now()
      }).catch(() => {});
      setTimeout(() => {
        ref.remove().catch(() => {});
      }, 20000);
    }
  }

  window.BELLUM_SYNC = {
    init,
    connect,
    disconnect,
    pushFullState,
    syncDirtySlices,
    publishLiveResolution,
    setDisplayLabel,
    setRpgsRelayAvailable,
    isGmRpgsRelayOnline,
    sendRpgsRelayRequest,
    respondRpgsRelayRequest,
    getStatus,
    buildShareLinks,
    // Exposed for deterministic testing
    _buildSlices: buildSlices,
    _setSessionForTest: (t, role, presence = null) => {
      transport = t;
      sessionRole = role;
      if (presence) presenceMap = presence;
    }
  };
})();
