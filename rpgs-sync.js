/**
 * Bellum Gloriosum v2.0 — RPG Sessions Integration Bridge
 *
 * Runs strictly in the GM's browser:
 *   RPG Sessions API  <-->  GM Browser  <-->  Firebase Realtime DB  <-->  Players
 *
 * Supports:
 * - Story Point sync (bidirectional, adaptive Adventurer-tier rate limiting)
 * - #1 Mass Combat & Dice Roller integration (preview -> submit -> single-die reroll)
 * - #2 Chat / Discord battle reports & Crisis Point messages (channel picker + chunking)
 * - #3 PC & Nemesis sheet sync (portraits, Leadership, Mass Combat talents, Crits)
 *      + optional Battlefield Decapitation Critical Injury write-back
 *
 * Security notes:
 * - Proxy URL, API token, and chosen gameId/channelId are stored ONLY in the GM's localStorage.
 * - They are NEVER written to Firebase, URL query params, or Player Links.
 * - Players never talk to RPG Sessions directly.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'bellum_v2_rpgs_cfg';
  const DEFAULT_BASE_URL = 'https://app.rpgsessions.com';
  const ALLOWED_POLL_SECONDS = [5, 10, 15, 30, 0];

  const DICE_TYPE_TO_ID = {
    NDSProficiency: 'proficiency',
    NDSAbility: 'ability',
    NDSBoost: 'boost',
    NDSChallenge: 'challenge',
    NDSDifficulty: 'difficulty',
    NDSSetback: 'setback'
  };
  const ID_TO_DICE_TYPE = {
    proficiency: 'NDSProficiency',
    ability: 'NDSAbility',
    boost: 'NDSBoost',
    challenge: 'NDSChallenge',
    difficulty: 'NDSDifficulty',
    setback: 'NDSSetback'
  };
  const MANUAL_TO_DICE_TYPE = {
    s: 'NDSSuccess',
    a: 'NDSAdvantage',
    tr: 'NDSTriumph',
    f: 'NDSFailure',
    t: 'NDSThreat',
    de: 'NDSDespair'
  };

  const callbacks = {
    getStoryPoints: null,
    hasGmAuthority: null,
    onRemotePool: null,
    onStatusChange: null,
    onConnectedExtras: null
  };

  let config = {
    proxyUrl: '',
    token: '',
    gameId: '',
    gameName: '',
    pollIntervalSec: 10,
    autoConnect: false,
    rollInRpgs: true,
    autoPostChat: true,
    autoSyncSheets: true,
    channelId: '',
    channelName: ''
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
  let cachedChannels = [];
  let cachedRoster = [];
  let cachedActors = [];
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
            autoConnect: Boolean(parsed.autoConnect),
            rollInRpgs: parsed.rollInRpgs !== false,
            autoPostChat: parsed.autoPostChat !== false,
            autoSyncSheets: parsed.autoSyncSheets !== false,
            channelId: String(parsed.channelId || '').trim(),
            channelName: String(parsed.channelName || '').trim()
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
    config.rollInRpgs = config.rollInRpgs !== false;
    config.autoPostChat = config.autoPostChat !== false;
    config.autoSyncSheets = config.autoSyncSheets !== false;
    config.channelId = String(config.channelId || '').trim();
    config.channelName = String(config.channelName || '').trim();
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

  function buildDiceTypesArray(counts = {}, manual = {}) {
    const out = [];
    for (const [id, apiType] of Object.entries(ID_TO_DICE_TYPE)) {
      const n = Math.max(0, Math.round(Number(counts?.[id]) || 0));
      for (let i = 0; i < n && out.length < 100; i++) out.push(apiType);
    }
    for (const [k, apiType] of Object.entries(MANUAL_TO_DICE_TYPE)) {
      const n = Math.max(0, Math.round(Number(manual?.[k]) || 0));
      for (let i = 0; i < n && out.length < 100; i++) out.push(apiType);
    }
    return out;
  }

  function convertRpgsRollToResult(msgData, actionsData, counts = {}, manual = {}, genesysDiceDefs = null) {
    const roll = msgData?.roll || {};
    const s = Math.max(0, Number(roll.success) || 0);
    const f = Math.max(0, Number(roll.failure) || 0);
    const a = Math.max(0, Number(roll.advantage) || 0);
    const t = Math.max(0, Number(roll.threat) || 0);
    const tr = Math.max(0, Number(roll.triumph) || 0);
    const de = Math.max(0, Number(roll.despair) || 0);

    const netSuccess = s - f;
    const netAdvantage = a - t;
    const succeeded = netSuccess > 0;
    const raw = { s, f, a, t, tr, de };

    const rolled = [];
    const diceArr = Array.isArray(actionsData?.dice) ? actionsData.dice : [];
    for (let i = 0; i < diceArr.length; i++) {
      const d = diceArr[i];
      const dieId = DICE_TYPE_TO_ID[d?.type];
      if (!dieId) continue; // skip static manual symbol tokens
      const curFaceNum = Number(d.currentFace);
      const faceIdx = Number.isFinite(curFaceNum) ? Math.max(0, Math.round(curFaceNum) - 1) : 0;
      const faces = genesysDiceDefs?.[dieId]?.faces;
      const face = (Array.isArray(faces) && faces[faceIdx]) ? faces[faceIdx] : { label: `#${d.currentFace}` };
      rolled.push({
        dieId,
        faceIdx,
        rpgsDieIndex: Number.isInteger(d.index) ? d.index : i,
        face
      });
    }

    return {
      rolled,
      counts: { ...counts },
      manual: {
        s: Number(manual?.s) || 0,
        a: Number(manual?.a) || 0,
        tr: Number(manual?.tr) || 0,
        f: Number(manual?.f) || 0,
        t: Number(manual?.t) || 0,
        de: Number(manual?.de) || 0
      },
      raw,
      netSuccess,
      netAdvantage,
      triumph: tr,
      despair: de,
      succeeded,
      source: 'rpgsessions',
      rpgsMessageId: msgData?.id || null,
      rpgsResultText: roll.resultText || ''
    };
  }

  function normName(str) {
    return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function normalizeCharKey(raw) {
    const k = normName(raw);
    if (!k) return null;
    if (k === 'brawn' || k === 'br') return 'brawn';
    if (k === 'agility' || k === 'ag') return 'agility';
    if (k === 'intellect' || k === 'int') return 'intellect';
    if (k === 'cunning' || k === 'cun') return 'cunning';
    if (k === 'willpower' || k === 'will' || k === 'wil') return 'willpower';
    if (k === 'presence' || k === 'pr' || k === 'pre') return 'presence';
    return null;
  }

  function parseRpgsSkillDicePool(dicePool) {
    if (!Array.isArray(dicePool) || !dicePool.length) return null;
    const out = { proficiency: 0, ability: 0, boost: 0, setback: 0, challenge: 0, difficulty: 0 };
    const map = {
      NDSProficiency: 'proficiency',
      NDSAbility: 'ability',
      NDSBoost: 'boost',
      NDSSetback: 'setback',
      NDSChallenge: 'challenge',
      NDSDifficulty: 'difficulty'
    };
    let found = false;
    for (const token of dicePool) {
      const key = map[token];
      if (key) {
        out[key] += 1;
        found = true;
      }
    }
    return found ? out : null;
  }

  function mapCharacterSheetToBellum(sheetData, massCombatTalentDefs = {}) {
    if (!sheetData || typeof sheetData !== 'object') return null;
    const detail = sheetData.detail && typeof sheetData.detail === 'object' ? sheetData.detail : {};

    // Characteristics (check sheetData.characteristics first, fallback detail.characteristics)
    const rawChars = (sheetData.characteristics && typeof sheetData.characteristics === 'object')
      ? sheetData.characteristics
      : ((detail.characteristics && typeof detail.characteristics === 'object') ? detail.characteristics : {});
    const characteristics = {};
    for (const ck of ['brawn', 'agility', 'intellect', 'cunning', 'willpower', 'presence']) {
      const val = Number(rawChars[ck]);
      if (rawChars[ck] !== undefined && rawChars[ck] !== null && Number.isFinite(val) && val >= 0) {
        characteristics[ck] = Math.max(1, Math.min(6, Math.round(val)));
      }
    }

    // All skills from standard skills and template skills (deduplicated by normalized name)
    let leadershipRanks = 0;
    let medicineRanks = 0;
    const skills = {};
    const skillCharacteristics = {};
    const skillDicePools = {};
    const seenSkillKeys = {};
    const allSkills = [
      ...(Array.isArray(detail.skills) ? detail.skills : []),
      ...(Array.isArray(detail.templateSkills) ? detail.templateSkills : [])
    ];
    for (const sk of allSkills) {
      const rawName = String(sk?.name || '').trim();
      const nk = normName(rawName);
      if (!nk) continue;
      const displayName = seenSkillKeys[nk] || (nk === 'leadership' ? 'Leadership' : (nk === 'medicine' ? 'Medicine' : rawName));
      seenSkillKeys[nk] = displayName;
      const ranks = Math.min(5, Math.max(0, Math.round(Number(sk?.ranks) || 0)));
      skills[displayName] = Math.max(skills[displayName] || 0, ranks);
      const ck = normalizeCharKey(sk?.characteristic);
      if (ck && !skillCharacteristics[displayName]) skillCharacteristics[displayName] = ck;
      const parsedPool = parseRpgsSkillDicePool(sk?.dicePool);
      if (parsedPool && !skillDicePools[displayName]) skillDicePools[displayName] = parsedPool;
      if (nk === 'leadership') leadershipRanks = Math.max(leadershipRanks, ranks);
      if (nk === 'medicine') medicineRanks = Math.max(medicineRanks, ranks);
    }

    // Match Mass Combat talents by normalized name
    const talentLookup = {};
    for (const def of Object.values(massCombatTalentDefs || {})) {
      if (def && def.id && def.name) talentLookup[normName(def.name)] = def;
    }
    const talents = {};
    const rawTalents = Array.isArray(detail.talents) ? detail.talents : [];
    for (const tal of rawTalents) {
      if (tal?.purchased === false) continue;
      const def = talentLookup[normName(tal?.name)];
      if (!def) continue;
      if (def.ranked) {
        const r = Math.max(1, Math.round(Number(tal?.ranks) || 1));
        talents[def.id] = Math.min(def.maxRank || 5, (talents[def.id] || 0) + r);
      } else {
        talents[def.id] = 1;
      }
    }

    // Active (unhealed) critical injuries + full crits list
    const rawCrits = Array.isArray(detail.crits) ? detail.crits : [];
    const crits = rawCrits.map(cr => ({
      id: cr?.id || null,
      name: String(cr?.name || 'Critical Injury').trim(),
      d100: cr?.d100 !== undefined && cr?.d100 !== null ? Number(cr.d100) : null,
      severity: Math.max(1, Math.min(5, Math.round(Number(cr?.severity) || 1))),
      healed: Boolean(cr?.healed),
      description: String(cr?.description || '').trim(),
      critTableName: String(cr?.critTableName || '').trim()
    }));
    const activeCrits = crits.filter(c => !c.healed);

    // Full purchased talents list
    const allTalents = rawTalents
      .filter(t => t && t.purchased !== false && t.name)
      .map(t => ({
        id: t.id || null,
        name: String(t.name || '').trim(),
        ranked: Boolean(t.ranked),
        ranks: Math.max(1, Math.round(Number(t.ranks) || 1)),
        activationType: String(t.activationType || '').trim(),
        summary: String(t.summary || '').trim(),
        description: String(t.description || '').trim()
      }));

    // Weapons, Armor & Equipment
    const weapons = (Array.isArray(detail.weapons) ? detail.weapons : []).map(w => ({
      id: w?.id || null,
      name: String(w?.name || 'Weapon').trim(),
      skillName: String(w?.skillName || '').trim(),
      range: String(w?.range || '').trim(),
      damage: w?.damage ?? null,
      damageTotal: w?.damageTotal ?? w?.damage ?? null,
      critRating: w?.critRating ?? null,
      carryState: String(w?.carryState || '').trim(),
      dicePool: parseRpgsSkillDicePool(w?.dicePool),
      qualities: Array.isArray(w?.qualities)
        ? w.qualities.map(q => (typeof q === 'string' ? q : [q?.name, q?.ranks || q?.rating].filter(Boolean).join(' '))).filter(Boolean)
        : []
    }));

    const armor = (Array.isArray(detail.armor) ? detail.armor : []).map(a => ({
      id: a?.id || null,
      name: String(a?.name || 'Armor').trim(),
      defense: Number(a?.defense) || 0,
      soak: Number(a?.soak) || 0,
      encumbrance: Number(a?.encumbrance) || 0,
      carryState: String(a?.carryState || '').trim()
    }));

    const equipment = (Array.isArray(detail.equipment) ? detail.equipment : []).map(eq => ({
      id: eq?.id || null,
      name: String(eq?.name || 'Item').trim(),
      quantity: Math.max(1, Math.round(Number(eq?.quantity) || 1)),
      encumbrance: Number(eq?.encumbrance) || 0,
      carryState: String(eq?.carryState || '').trim()
    }));

    return {
      rpgsCharId: sheetData.id || null,
      rpgsName: sheetData.name || '',
      portraitUrl: sheetData.image || '',
      species: String(sheetData.species || '').trim(),
      career: String(sheetData.career || '').trim(),
      specialization: String(sheetData.specialization || '').trim(),
      soak: Math.max(0, Math.round(Number(sheetData.soak) || 0)),
      meleeDefense: Math.max(0, Math.round(Number(sheetData.meleeDefense) || 0)),
      rangedDefense: Math.max(0, Math.round(Number(sheetData.rangedDefense) || 0)),
      wounds: {
        cur: sheetData.currentWounds ?? null,
        max: sheetData.woundThreshold ?? null
      },
      strain: {
        cur: sheetData.currentStrain ?? null,
        max: sheetData.strainThreshold ?? null
      },
      characteristics,
      skills,
      skillCharacteristics,
      skillDicePools,
      leadershipRanks,
      medicineRanks,
      talents,
      allTalents,
      weapons,
      armor,
      equipment,
      crits,
      criticalInjuries: activeCrits.length,
      critNames: activeCrits.map(c => c.name).filter(Boolean)
    };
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
      rollInRpgs: config.rollInRpgs,
      autoPostChat: config.autoPostChat,
      autoSyncSheets: config.autoSyncSheets,
      channelId: config.channelId,
      channelName: config.channelName,
      lastSyncedPool: lastSyncedPool ? { ...lastSyncedPool } : null,
      lastSyncAt,
      backoffUntil,
      rateLimit: { ...rateLimit },
      me: me ? { ...me } : null,
      cachedGames: cachedGames.slice(),
      cachedChannels: cachedChannels.slice(),
      cachedRoster: cachedRoster.slice(),
      cachedActors: cachedActors.slice(),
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
      let apiErr = data?.error || `HTTP ${resp.status}`;
      if (resp.status === 403 && /route or method not allowed by proxy/i.test(apiErr)) {
        apiErr = `${apiErr} (Update your Cloudflare Worker with the latest cloudflare-worker/rpgs-proxy.js)`;
      }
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
      ? 'Connected read-only: token is missing the "write" scope (Bellum Gloriosum flips/rolls/posts will not push back).'
      : '';
    emitStatus();
    return { ok: true, me, games: cachedGames.slice(), rateLimit: { ...rateLimit }, warning: errorMsg };
  }

  function canRollAsActor(actorId) {
    if (!actorId) return false;
    return cachedActors.some(a => a && a.actorId === actorId);
  }

  // ===== #1 DICE ROLLING =====
  async function previewAndSubmitRoll(rollPayload, allowFallbackWithoutActor = false) {
    const gPath = `/api/v1/game/${encodeURIComponent(config.gameId)}`;
    const prevRes = await apiRequest('POST', `${gPath}/rolls/preview`, rollPayload);
    if (!prevRes.ok || !prevRes.data?.fingerprint) {
      if (allowFallbackWithoutActor && rollPayload.actorId && (prevRes.status === 400 || prevRes.status === 403)) {
        const retryPayload = { ...rollPayload };
        delete retryPayload.actorId;
        return previewAndSubmitRoll(retryPayload, false);
      }
      return { ok: false, status: prevRes.status, error: prevRes.error || 'Could not preview roll in RPG Sessions.' };
    }

    const subRes = await apiRequest('POST', `${gPath}/rolls`, {
      operationId: generateUuid(),
      fingerprint: prevRes.data.fingerprint,
      roll: rollPayload
    });
    if (!subRes.ok) {
      if (allowFallbackWithoutActor && rollPayload.actorId && (subRes.status === 400 || subRes.status === 403)) {
        const retryPayload = { ...rollPayload };
        delete retryPayload.actorId;
        return previewAndSubmitRoll(retryPayload, false);
      }
      return { ok: false, status: subRes.status, error: subRes.error || 'Could not submit roll to RPG Sessions.' };
    }
    if (subRes.data?.kind !== 'rolled' || !subRes.data?.messageId) {
      return { ok: false, error: 'RPG Sessions roll did not complete immediately.' };
    }
    const messageId = subRes.data.messageId;
    const [msgRes, actRes] = await Promise.all([
      apiRequest('GET', `${gPath}/rolls/${encodeURIComponent(messageId)}`),
      apiRequest('GET', `${gPath}/rolls/${encodeURIComponent(messageId)}/actions`)
    ]);
    if (!msgRes.ok) {
      return { ok: false, error: msgRes.error || 'Roll posted, but could not fetch result.' };
    }
    return { ok: true, messageId, msgData: msgRes.data, actData: actRes.ok ? actRes.data : null };
  }

  async function submitDiceRoll({ counts = {}, manual = {}, description = '', actorId = null, channelId = undefined, genesysDiceDefs = null } = {}) {
    if (!connected || !config.gameId) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    const diceTypes = buildDiceTypesArray(counts, manual);
    if (diceTypes.length === 0) {
      return { ok: false, error: 'Add at least one die or manual symbol before rolling.' };
    }
    const effChan = channelId !== undefined ? String(channelId || '').trim() : config.channelId;
    const rollPayload = {
      kind: 'dice',
      diceTypes,
      description: String(description || '').slice(0, 1000)
    };
    if (effChan) rollPayload.channelId = effChan;
    const attachActor = Boolean(actorId && (cachedActors.length === 0 || canRollAsActor(actorId)));
    if (attachActor) rollPayload.actorId = actorId;

    const res = await previewAndSubmitRoll(rollPayload, attachActor);
    if (!res.ok) return res;
    const result = convertRpgsRollToResult(res.msgData, res.actData, counts, manual, genesysDiceDefs);
    return { ok: true, messageId: res.messageId, result };
  }

  async function submitNumberedRoll({ dice = ['d100'], bonus = 0, description = '', actorId = null, channelId = undefined } = {}) {
    if (!connected || !config.gameId) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    const cleanDice = Array.isArray(dice) && dice.length ? dice.map(String) : ['d100'];
    const numBonus = Math.round(Number(bonus) || 0);
    const effChan = channelId !== undefined ? String(channelId || '').trim() : config.channelId;
    const rollPayload = {
      kind: 'numbered',
      dice: cleanDice,
      bonus: numBonus,
      description: String(description || '').slice(0, 1000)
    };
    if (effChan) rollPayload.channelId = effChan;
    const attachActor = Boolean(actorId && (cachedActors.length === 0 || canRollAsActor(actorId)));
    if (attachActor) rollPayload.actorId = actorId;

    const res = await previewAndSubmitRoll(rollPayload, attachActor);
    if (!res.ok) return res;

    const diceArr = Array.isArray(res.actData?.dice) ? res.actData.dice : [];
    const faceSum = diceArr.reduce((sum, d) => sum + (Number.isFinite(Number(d?.currentFace)) ? Number(d.currentFace) : 0), 0);
    const resultText = String(res.msgData?.roll?.resultText || '');
    let rawRoll = 0;
    if (diceArr.length > 0 && faceSum > 0) {
      rawRoll = faceSum;
    } else {
      const m = resultText.match(/-?\d+/);
      if (m) {
        const parsedNum = Number(m[0]);
        rawRoll = Number.isFinite(parsedNum) ? Math.max(1, parsedNum - numBonus) : 1;
      } else {
        rawRoll = 1;
      }
    }
    const total = rawRoll + numBonus;
    return { ok: true, messageId: res.messageId, rawRoll, bonus: numBonus, total, resultText, source: 'rpgsessions' };
  }

  async function rerollSingleDie({ messageId, dieIndex, counts = {}, manual = {}, genesysDiceDefs = null } = {}) {
    if (!connected || !config.gameId) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    if (!messageId || !Number.isInteger(Number(dieIndex))) {
      return { ok: false, error: 'Missing RPG Sessions roll messageId or dieIndex.' };
    }
    const gPath = `/api/v1/game/${encodeURIComponent(config.gameId)}`;
    const actPostRes = await apiRequest('POST', `${gPath}/rolls/${encodeURIComponent(messageId)}/actions`, {
      operationId: generateUuid(),
      action: 'reroll',
      mode: 'single',
      dieIndex: Number(dieIndex)
    });
    if (!actPostRes.ok) {
      return { ok: false, error: actPostRes.error || 'Could not reroll die in RPG Sessions.' };
    }
    const newMsgId = actPostRes.data?.messageId;
    if (!newMsgId) {
      return { ok: false, error: 'Reroll did not return an updated roll message.' };
    }
    const [msgRes, actRes] = await Promise.all([
      apiRequest('GET', `${gPath}/rolls/${encodeURIComponent(newMsgId)}`),
      apiRequest('GET', `${gPath}/rolls/${encodeURIComponent(newMsgId)}/actions`)
    ]);
    if (!msgRes.ok) {
      return { ok: false, error: msgRes.error || 'Rerolled, but could not fetch updated result.' };
    }
    const result = convertRpgsRollToResult(msgRes.data, actRes.ok ? actRes.data : null, counts, manual, genesysDiceDefs);
    return { ok: true, messageId: newMsgId, result };
  }

  // ===== #2 CHANNELS & CHAT MESSAGES =====
  async function fetchChannels() {
    if (!connected || !config.gameId) {
      return { ok: false, channels: [], actors: [], error: 'RPG Sessions is not connected.' };
    }
    const res = await apiRequest('GET', `/api/v1/game/${encodeURIComponent(config.gameId)}/rolls/context`);
    if (!res.ok) {
      return { ok: false, channels: cachedChannels.slice(), actors: cachedActors.slice(), error: res.error };
    }
    cachedChannels = Array.isArray(res.data?.channels) ? res.data.channels : [];
    cachedActors = Array.isArray(res.data?.actors) ? res.data.actors : [];
    emitStatus();
    return { ok: true, channels: cachedChannels.slice(), actors: cachedActors.slice() };
  }

  async function postChatMessage({ text, channelId = undefined, isPrivate = false } = {}) {
    if (!connected || !config.gameId) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    let messageText = String(text || '').trim();
    if (!messageText) {
      return { ok: false, error: 'Cannot post an empty message.' };
    }
    if (messageText.length > 3990) {
      messageText = `${messageText.slice(0, 3975)}\n…(truncated)`;
    }
    const effChan = channelId !== undefined ? String(channelId || '').trim() : config.channelId;
    const payload = { messageText };
    if (effChan) payload.channelId = effChan;
    if (isPrivate) payload.isPrivate = true;

    const res = await apiRequest('POST', `/api/v1/game/${encodeURIComponent(config.gameId)}/messages`, payload);
    if (!res.ok) {
      return { ok: false, error: res.error || 'Failed to post message to RPG Sessions.' };
    }
    return { ok: true, message: res.data };
  }

  async function postChatChunks({ text, channelId = undefined, isPrivate = false, maxChunks = 4 } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return { ok: false, error: 'Cannot post an empty message.' };
    const limit = 3800;
    const chunks = [];
    if (raw.length <= limit) {
      chunks.push(raw);
    } else {
      const lines = raw.split('\n');
      let cur = '';
      for (const line of lines) {
        const candidate = cur ? `${cur}\n${line}` : line;
        if (candidate.length > limit) {
          if (cur) chunks.push(cur);
          if (line.length > limit) {
            chunks.push(line.slice(0, limit - 12) + '…(cont)');
            cur = '';
          } else {
            cur = line;
          }
          if (chunks.length >= maxChunks) break;
        } else {
          cur = candidate;
        }
      }
      if (cur && chunks.length < maxChunks) chunks.push(cur);
      if (chunks.length === maxChunks && raw.length > chunks.join('\n').length + 20) {
        chunks[chunks.length - 1] = `${chunks[chunks.length - 1].slice(0, limit - 40)}\n…(remaining lines omitted — use Export .md)`;
      }
    }

    let posted = 0;
    for (let i = 0; i < chunks.length; i++) {
      const prefix = chunks.length > 1 ? `*(Part ${i + 1}/${chunks.length})*\n` : '';
      const res = await postChatMessage({ text: prefix + chunks[i], channelId, isPrivate });
      if (!res.ok) {
        return { ok: false, posted, total: chunks.length, error: res.error };
      }
      posted += 1;
    }
    return { ok: true, posted, total: chunks.length };
  }

  // ===== #3 ROSTER, CHARACTER SHEETS & CRIT WRITE-BACK =====
  async function fetchRoster() {
    if (!connected || !config.gameId) {
      return { ok: false, roster: [], error: 'RPG Sessions is not connected.' };
    }
    const res = await apiRequest(
      'GET',
      `/api/v1/game/${encodeURIComponent(config.gameId)}/roster?kind=character&view=gm&limit=100&imageWidth=96`
    );
    if (!res.ok) {
      return { ok: false, roster: cachedRoster.slice(), error: res.error };
    }
    cachedRoster = Array.isArray(res.data?.data) ? res.data.data : [];
    emitStatus();
    return { ok: true, roster: cachedRoster.slice() };
  }

  async function fetchCharacterDetail(characterId) {
    if (!connected || !config.gameId) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    if (!characterId) {
      return { ok: false, error: 'Missing character ID.' };
    }
    const res = await apiRequest(
      'GET',
      `/api/v1/game/${encodeURIComponent(config.gameId)}/character/${encodeURIComponent(characterId)}?view=gm&detail=true&imageWidth=96`
    );
    if (!res.ok) {
      return { ok: false, error: res.error || 'Could not load character sheet.' };
    }
    return { ok: true, character: res.data };
  }

  function formatCharEditError(res, fallback) {
    if (res && res.status === 404) {
      return 'No edit access (404) — ask the character owner to enable "GM Control" in this character\'s RPG Sessions sheet settings.';
    }
    return res?.error || fallback;
  }

  async function updateCharacterVitals(characterId, { currentWounds = undefined, currentStrain = undefined } = {}) {
    if (!connected) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    if (!characterId) {
      return { ok: false, error: 'Character is not linked to an RPG Sessions sheet.' };
    }
    const attributes = [];
    if (currentWounds !== undefined && currentWounds !== null && Number.isFinite(Number(currentWounds))) {
      attributes.push({ attribute: '[nds character attribute] wounds current', value: Math.max(0, Math.round(Number(currentWounds))) });
    }
    if (currentStrain !== undefined && currentStrain !== null && Number.isFinite(Number(currentStrain))) {
      attributes.push({ attribute: '[nds character attribute] strain current', value: Math.max(0, Math.round(Number(currentStrain))) });
    }
    if (attributes.length === 0) {
      return { ok: false, error: 'No vitals provided to update.' };
    }
    const res = await apiRequest(
      'PATCH',
      `/api/v1/characters/${encodeURIComponent(characterId)}`,
      { attributes }
    );
    if (!res.ok) {
      return { ok: false, status: res.status, error: formatCharEditError(res, 'Failed to update character vitals on RPG Sessions.') };
    }
    return { ok: true, data: res.data };
  }

  async function addCriticalInjuryToCharacter(characterId, { name, description = '', severity = 1, d100 = undefined } = {}) {
    if (!connected) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    if (!characterId) {
      return { ok: false, error: 'Character is not linked to an RPG Sessions sheet.' };
    }
    const custom = {
      name: String(name || 'Battlefield Decapitation (Mass Combat)').trim(),
      description: String(description || 'Inflicted during Mass Combat in Bellum Gloriosum.').trim(),
      severity: Math.max(1, Math.min(5, Math.round(Number(severity) || 1)))
    };
    if (d100 !== undefined && d100 !== null && Number.isFinite(Number(d100))) {
      custom.d100 = Math.max(1, Math.round(Number(d100)));
    }
    const res = await apiRequest(
      'POST',
      `/api/v1/characters/${encodeURIComponent(characterId)}/critical_injury`,
      { custom }
    );
    if (!res.ok) {
      return { ok: false, status: res.status, error: formatCharEditError(res, 'Failed to add Critical Injury on RPG Sessions.') };
    }
    return { ok: true, data: res.data };
  }

  async function updateCriticalInjuryOnCharacter(characterId, critItemId, { healed = true } = {}) {
    if (!connected) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    if (!characterId || !critItemId) {
      return { ok: false, error: 'Missing character or critical injury ID.' };
    }
    const res = await apiRequest(
      'PATCH',
      `/api/v1/characters/${encodeURIComponent(characterId)}/critical_injury/${encodeURIComponent(critItemId)}`,
      { fields: { healed: Boolean(healed) } }
    );
    if (!res.ok) {
      return { ok: false, status: res.status, error: formatCharEditError(res, 'Failed to update Critical Injury on RPG Sessions.') };
    }
    return { ok: true, data: res.data };
  }

  async function deleteCriticalInjuryOnCharacter(characterId, critItemId) {
    if (!connected) {
      return { ok: false, error: 'RPG Sessions is not connected.' };
    }
    if (!characterId || !critItemId) {
      return { ok: false, error: 'Missing character or critical injury ID.' };
    }
    const res = await apiRequest(
      'DELETE',
      `/api/v1/characters/${encodeURIComponent(characterId)}/critical_injury/${encodeURIComponent(critItemId)}`
    );
    if (!res.ok) {
      return { ok: false, status: res.status, error: formatCharEditError(res, 'Failed to remove Critical Injury on RPG Sessions.') };
    }
    return { ok: true, data: res.data };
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

  // ===== CONNECT / DISCONNECT / STORY POINT SYNC =====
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
      rollInRpgs: opts.rollInRpgs !== undefined ? opts.rollInRpgs : config.rollInRpgs,
      autoPostChat: opts.autoPostChat !== undefined ? opts.autoPostChat : config.autoPostChat,
      autoSyncSheets: opts.autoSyncSheets !== undefined ? opts.autoSyncSheets : config.autoSyncSheets,
      channelId: opts.channelId !== undefined ? opts.channelId : config.channelId,
      channelName: opts.channelName !== undefined ? opts.channelName : config.channelName,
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
      total: 0
    };
    pool.total = pool.lightSide + pool.darkSide;

    connected = true;
    initialPullDone = true;
    lastSyncedPool = pool;
    lastSyncAt = Date.now();
    backoffUntil = 0;
    const scopes = Array.isArray(me?.scopes) ? me.scopes : [];
    errorMsg = scopes.length && !scopes.includes('write')
      ? 'Read-only token (missing "write" scope) — flips, rolls, and chat posts will not push back.'
      : '';

    bindVisibilityListener();
    if (typeof callbacks.onRemotePool === 'function') {
      callbacks.onRemotePool({ ...pool }, { isInitial: true, isAuto: Boolean(opts.isAuto), gameName: config.gameName });
    }
    computeEffectivePollMs();
    scheduleNextPoll();
    emitStatus();

    // Non-blocking hydration of channels, roster, and optional linked character sheets
    Promise.allSettled([fetchChannels(), fetchRoster()]).then(() => {
      if (connected && config.autoSyncSheets && typeof callbacks.onConnectedExtras === 'function') {
        callbacks.onConnectedExtras({ isAuto: Boolean(opts.isAuto) });
      }
    });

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
    cachedActors = [];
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
      ? 'Read-only token (missing "write" scope) — flips, rolls, and chat posts will not push back.'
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
    callbacks.onConnectedExtras = cb.onConnectedExtras || null;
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
    fetchChannels,
    fetchRoster,
    fetchCharacterDetail,
    submitDiceRoll,
    submitNumberedRoll,
    rerollSingleDie,
    canRollAsActor,
    postChatMessage,
    postChatChunks,
    updateCharacterVitals,
    addCriticalInjuryToCharacter,
    updateCriticalInjuryOnCharacter,
    deleteCriticalInjuryOnCharacter,
    getStatus,
    getConfig,
    savePartialConfig,
    isConnected,
    countStoryPoints,
    reconcileStoryPointsArray,
    computePoolOperations,
    buildDiceTypesArray,
    convertRpgsRollToResult,
    mapCharacterSheetToBellum
  };
})();
