/**
 * Strategic Dashboard — Bellum Gloriosum
 * Interactive Application Controller
 */

(() => {
  'use strict';

  const STORAGE_KEY = 'bellum_gloriosum_state_v1';
  const D = window.BELLUM_DATA;

  let state = loadState();
  let selectedSectorId = null;
  let highlightedSectors = new Set();
  let highlightedRegionSectors = new Set();
  let hoveredSectorId = null;
  let sidebarCollapsed = true;
  let autoCollapse = true;
  let rightPanelCollapsed = {
    charHud: true,
    initiative: true,
    activeFleets: false,
    inactiveFleets: true,
    abilities: true
  };
  const SELECTED_CHAR_STORAGE_KEY = 'bellum_v2_selected_char';
  let charHudTab = 'skills'; // 'skills' | 'gear' | 'talents'
  let charHudSkillFilter = 'trained'; // 'all' | 'trained'
  let charHudSkillQuery = '';
  const vitalPushTimers = new Map();
  let activeFleetsFilter = 'contested';
  let syncRightPanelsRef = null;
  let abilityFactionFilter = 'allied';
  let abilityStatusFilter = 'both';
  let inactiveBonusFilter = 'other';
  let inactiveFactionFilter = 'allied';
  let inactiveFilter = '';
  let mapZoom = 1;
  let mapSearchQuery = '';
  let dragPayload = null; // { type: 'fleet' | 'pc' | 'nemesis' | 'party' | 'neuroglaive' | 'neuroglaive-move' | 'wormhole-gen', ... }
  let suppressNextHexClick = false;
  let initDragCharId = null;
  let logActorFilter = 'all';
  // v2.0 Multiplayer & Live Phase Resolution Spectator state
  let sessionRole = 'gm'; // 'gm' | 'player' (authenticated link role, distinct from local preview toggle)
  let isApplyingRemote = false;
  let isApplyingRpgs = false;
  let remoteLiveResolution = null;
  let liveResMinimized = false;
  let liveResFollowMap = true;
  let liveResPopoutWin = null;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getPhaseInfo(dayVal, metaObj) {
    const m = metaObj || (typeof state !== 'undefined' && state?.meta) || {};
    const len = Number(m.phaseLengthDays) || 20;
    const startDay = Number(m.startDay) || 150;
    const day = Number(dayVal) || startDay;
    const offset = Math.max(0, day - startDay);
    const phaseNum = Math.floor(offset / len) + 1;
    const dayInPhase = (offset % len) + 1;
    return { day, startDay, len, phaseNum, dayInPhase };
  }

  // Phase-partial arrival setback: floor((arrivalDayInPhase - 1) / 5) -> Day 1-5=0, 6-10=1, 11-15=2, 16-20=3
  function computeArrivalInfo(currentDay, transitDays) {
    const days = Math.max(0, Math.round(Number(transitDays) || 0));
    const curInfo = getPhaseInfo(currentDay, state.meta);
    const arrivalDay = curInfo.day + days;
    const arrInfo = getPhaseInfo(arrivalDay, state.meta);
    const daysAbsent = days === 0 ? 0 : (arrInfo.dayInPhase - 1);
    const setbackDice = Math.floor(daysAbsent / 5);
    return {
      arrivalDay,
      arrivalPhase: arrInfo.phaseNum,
      arrivalDayInPhase: arrInfo.dayInPhase,
      daysAbsent,
      setbackDice,
      skipsCurrentPhase: arrInfo.phaseNum > curInfo.phaseNum
    };
  }

  function isSsaiInSector(sectorId) {
    if (!sectorId) return false;
    return getCharsInSector(sectorId, { includePcs: true, includeNemeses: true }).some(ch =>
      charHasAbility(ch, 'quantum_entanglement')
    );
  }

  function hasQuantumEntanglement(chars) {
    return Array.isArray(chars) && chars.some(ch => ch && ch.status !== 'eliminated' && charHasAbility(ch, 'quantum_entanglement'));
  }

  function getSectorWormholeTypes(sectorId) {
    const sec = getSector(sectorId);
    const types = new Set();
    if (sec?.wormhole) types.add(sec.wormhole);
    if (typeof state !== 'undefined' && state?.generatedWormholes) {
      ['allied', 'mahact'].forEach(owner => {
        ['alpha', 'beta'].forEach(type => {
          if (state.generatedWormholes[owner]?.[type] === sectorId) types.add(type);
        });
      });
    }
    return [...types];
  }

  function getFleetWormholeInfo(fleet) {
    const sec = fleet && fleet.sector ? getSector(fleet.sector) : null;
    const whTypes = sec ? getSectorWormholeTypes(sec.id) : [];
    const primaryWh = whTypes[0] || null;
    if (!sec || !primaryWh || getTransitForFleet(fleet.id)) {
      return { inWormhole: false, wormhole: null, ssaiHere: false, mode: 'local', regions: sec ? [sec.regionId] : [], isSplit: false };
    }
    const ssaiHere = isSsaiInSector(sec.id);
    let mode = fleet.wormholeMode || 'local';
    if (mode === 'all' && !ssaiHere) mode = 'match';
    if (mode === 'local') {
      return { inWormhole: true, wormhole: primaryWh, ssaiHere, mode: 'local', regions: [sec.regionId], isSplit: false };
    }
    const targetRegions = new Set([sec.regionId]);
    state.sectors.forEach(s => {
      const sTypes = getSectorWormholeTypes(s.id);
      if (sTypes.length === 0) return;
      if (mode === 'all' || sTypes.some(t => whTypes.includes(t))) targetRegions.add(s.regionId);
    });
    return {
      inWormhole: true,
      wormhole: primaryWh,
      ssaiHere,
      mode,
      regions: [...targetRegions],
      isSplit: true
    };
  }

  const VUILRAITH_FORCE_NAMES = [
    'The Acheron Maw',
    'Skullstalker Brood',
    'The Leviathan Tendril',
    'Horde of the Unmade',
    'The Flesh-Shaper Synod',
    'Stinger Cloud',
    'The Looming Tide',
    'The Pyre-Horror Vanguard',
    'The Devourer Swarm',
    'Choir of the Demonships'
  ];

  function syncVuilraithForceNames() {
    if (!state.vuilraithForceNames || typeof state.vuilraithForceNames !== 'object') {
      state.vuilraithForceNames = {};
    }
    const activeRegionIds = new Set(
      state.sectors.filter(s => s.controller === 'vuilraith').map(s => s.regionId)
    );
    state.fleets.forEach(f => {
      if (f.faction === 'vuilraith' && f.sector) {
        const r = getSector(f.sector)?.regionId;
        if (r) activeRegionIds.add(r);
      }
    });
    Object.keys(state.vuilraithForceNames).forEach(rid => {
      if (!activeRegionIds.has(rid)) {
        delete state.vuilraithForceNames[rid];
      }
    });
    const used = new Set(Object.values(state.vuilraithForceNames));
    state.regions.map(r => r.id).filter(id => activeRegionIds.has(id)).forEach(rid => {
      if (state.vuilraithForceNames[rid]) return;
      const next = VUILRAITH_FORCE_NAMES.find(n => !used.has(n));
      if (next) {
        state.vuilraithForceNames[rid] = next;
        used.add(next);
      }
    });
  }

  function getVuilraithForceName(regionId) {
    syncVuilraithForceNames();
    return state.vuilraithForceNames[regionId] || 'Amalgamation';
  }

  function makeSnapshotPayload(srcState, label = '', phaseOverride = null) {
    const info = getPhaseInfo(srcState.meta.currentDay, srcState.meta);
    const day = info.day;
    const phase = phaseOverride != null ? Number(phaseOverride) : info.phaseNum;
    const session = Number(srcState.meta.session) || 39;
    return {
      id: `snap-${session}-p${phase}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      session,
      phase,
      currentDay: day,
      savedAt: new Date().toISOString(),
      label: label || `S${session} · P${phase} (Day ${day})`,
      sectors: clone(srcState.sectors),
      regions: clone(srcState.regions),
      fleets: clone(srcState.fleets),
      transits: clone(srcState.transits || []),
      pcs: clone(srcState.pcs),
      nemeses: clone(srcState.nemeses || []),
      initiative: clone(srcState.initiative || D.createInitialInitiative(srcState.pcs, srcState.nemeses)),
      characterAbilities: clone(srcState.characterAbilities || []),
      talentUses: clone(srcState.talentUses || {}),
      regionCombatMods: clone(srcState.regionCombatMods || {}),
      abilityUses: clone(srcState.abilityUses || {}),
      vuilraithForceNames: clone(srcState.vuilraithForceNames || {}),
      storyPoints: clone(srcState.storyPoints || ['player', 'gm', 'gm', 'gm', 'gm']),
      crisisPoints: clone(srcState.crisisPoints || []),
      vuilraithMaxAmalgamation: Number(srcState.vuilraithMaxAmalgamation) || 5,
      pendingPhase: srcState.pendingPhase ?? null
    };
  }

  function savePhaseSnapshot(phaseNum, label = '') {
    if (!Array.isArray(state.sessionSnapshots)) state.sessionSnapshots = [];
    const session = Number(state.meta.session) || 39;
    const phase = Number(phaseNum) || getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    const snap = makeSnapshotPayload(state, label || `S${session} · P${phase} Resolved`, phase);
    // Replace existing snapshot for exact same session+phase if re-resolved, otherwise append
    const existingIdx = state.sessionSnapshots.findIndex(sn => Number(sn.session) === session && Number(sn.phase || 1) === phase && String(sn.label || '').includes('Resolved'));
    if (existingIdx >= 0) state.sessionSnapshots[existingIdx] = snap;
    else state.sessionSnapshots.push(snap);
    state.sessionSnapshots.sort((a, b) => (a.currentDay - b.currentDay) || (a.session - b.session));
    return snap;
  }

  function ensureCurrentSessionSnapshot(s) {
    if (!Array.isArray(s.sessionSnapshots)) s.sessionSnapshots = [];
    const curSession = Number(s.meta.session) || 39;
    if (s.sessionSnapshots.length === 0) {
      const curPhase = getPhaseInfo(s.meta.currentDay, s.meta).phaseNum;
      s.sessionSnapshots.push(makeSnapshotPayload(s, `S${curSession} · P${curPhase} Baseline`, curPhase));
    }
    return s;
  }

  function getSessionSnapshot(sessionNum) {
    if (!Array.isArray(state.sessionSnapshots) || state.sessionSnapshots.length === 0) return null;
    // Prefer most recent snapshot matching current session, fallback to last saved snapshot
    const matches = state.sessionSnapshots.filter(sn => Number(sn.session) === Number(sessionNum));
    return matches.length ? matches[0] : state.sessionSnapshots[state.sessionSnapshots.length - 1];
  }

  function normalizeCharacterRecord(ch, fallbackFaction = 'allied', isNemesis = false) {
    const idLow = String(ch.id || '').toLowerCase();
    const nameLow = String(ch.name || '').toLowerCase();
    let defaultAbilities = [];
    if (!Array.isArray(ch.abilities)) {
      if (!isNemesis && (idLow === 'ssai' || nameLow === 'ssai')) {
        defaultAbilities = ['quantum_entanglement', 'prophet_r5'];
      } else if (!isNemesis && (idLow === 'telsa' || nameLow.includes("t'elsa") || nameLow.includes('telsa'))) {
        defaultAbilities = ['neuroglaive_counter'];
      }
    }
    const rawChars = ch.characteristics && typeof ch.characteristics === 'object' ? ch.characteristics : {};
    const characteristics = {};
    ['brawn', 'agility', 'intellect', 'cunning', 'willpower', 'presence'].forEach(ck => {
      const v = Number(rawChars[ck]);
      characteristics[ck] = Number.isFinite(v) && rawChars[ck] !== undefined && rawChars[ck] !== null && v > 0
        ? Math.max(1, Math.min(6, Math.round(v)))
        : 2;
    });
    const skills = {};
    let leadershipFromSkills = null;
    if (ch.skills && typeof ch.skills === 'object') {
      Object.entries(ch.skills).forEach(([k, v]) => {
        const cleanName = String(k || '').trim();
        if (!cleanName) return;
        const r = Math.max(0, Math.min(5, Math.round(Number(v) || 0)));
        if (cleanName.toLowerCase() === 'leadership') {
          leadershipFromSkills = Math.max(leadershipFromSkills || 0, r);
          if (r > 0) skills.Leadership = leadershipFromSkills;
        } else if (cleanName.toLowerCase() === 'medicine') {
          if (r > 0) skills.Medicine = Math.max(skills.Medicine || 0, r);
        } else if (r > 0) {
          skills[cleanName] = r;
        }
      });
    }
    const leadershipRanks = leadershipFromSkills !== null
      ? leadershipFromSkills
      : Math.max(0, Math.min(5, Math.round(Number(ch.leadershipRanks) || 0)));
    if (leadershipRanks > 0) skills.Leadership = leadershipRanks;
    const rawVitals = ch.rpgsVitals && typeof ch.rpgsVitals === 'object' ? ch.rpgsVitals : {};
    const normVitalPair = (pair, defMax = 12) => {
      const curRaw = Number(pair?.cur);
      const maxRaw = Number(pair?.max);
      const cur = Number.isFinite(curRaw) && pair?.cur !== null && pair?.cur !== undefined ? Math.max(0, Math.round(curRaw)) : 0;
      const max = Number.isFinite(maxRaw) && pair?.max !== null && pair?.max !== undefined && maxRaw > 0 ? Math.round(maxRaw) : defMax;
      return { cur, max };
    };
    const rpgsVitals = {
      wounds: normVitalPair(rawVitals.wounds, 12),
      strain: normVitalPair(rawVitals.strain, 12)
    };
    const crits = Array.isArray(ch.crits) ? clone(ch.crits) : [];
    const activeCritCount = crits.filter(cr => cr && !cr.healed).length;
    const baseCritCount = Math.max(0, Math.round(Number(ch.criticalInjuries) || 0));
    const base = {
      ...ch,
      faction: ch.faction || fallbackFaction,
      species: String(ch.species || '').trim(),
      career: String(ch.career || '').trim(),
      specialization: String(ch.specialization || '').trim(),
      soak: Math.max(0, Math.round(Number(ch.soak) || 0)),
      meleeDefense: Math.max(0, Math.round(Number(ch.meleeDefense) || 0)),
      rangedDefense: Math.max(0, Math.round(Number(ch.rangedDefense) || 0)),
      rpgsVitals,
      characteristics,
      skills,
      skillCharacteristics: ch.skillCharacteristics && typeof ch.skillCharacteristics === 'object' ? { ...ch.skillCharacteristics } : {},
      rpgsSkillPools: ch.rpgsSkillPools && typeof ch.rpgsSkillPools === 'object' ? clone(ch.rpgsSkillPools) : {},
      weapons: Array.isArray(ch.weapons) ? clone(ch.weapons) : [],
      armor: Array.isArray(ch.armor) ? clone(ch.armor) : [],
      equipment: Array.isArray(ch.equipment) ? clone(ch.equipment) : [],
      allTalents: Array.isArray(ch.allTalents) ? clone(ch.allTalents) : [],
      crits,
      leadershipRanks,
      talents: ch.talents && typeof ch.talents === 'object' ? { ...ch.talents } : {},
      abilities: Array.isArray(ch.abilities) ? [...ch.abilities] : defaultAbilities,
      criticalInjuries: crits.length ? Math.max(activeCritCount, baseCritCount) : baseCritCount,
      status: ch.status || 'active'
    };
    if (isNemesis) {
      base.hiddenFromPlayers = ch.hiddenFromPlayers !== undefined ? Boolean(ch.hiddenFromPlayers) : true;
      base.attachedFleetId = ch.attachedFleetId || null;
    }
    return base;
  }

  function mergeDefaultCharacterAbilities(existing) {
    const list = Array.isArray(existing) ? existing.map(a => ({ ...a, triggers: Array.isArray(a.triggers) ? [...a.triggers] : [] })) : [];
    (D.DEFAULT_CHARACTER_ABILITIES || []).forEach(def => {
      if (!list.some(a => a.id === def.id)) {
        list.unshift({ ...def, triggers: [...def.triggers] });
      }
    });
    return list;
  }

  // ===== PERSISTENCE =====
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          parsed.meta &&
          Number(parsed.meta.dataRevision || 0) >= 2 &&
          Array.isArray(parsed.sectors) &&
          Array.isArray(parsed.fleets)
        ) {
          const base = D.createInitialState();
          const pcsSrc = Array.isArray(parsed.pcs) && parsed.pcs.length ? parsed.pcs : base.pcs;
          const nemSrc = Array.isArray(parsed.nemeses) ? parsed.nemeses : base.nemeses;
          const pcsNorm = pcsSrc.map(p => normalizeCharacterRecord(p, 'allied', false));
          const nemNorm = nemSrc.map(n => normalizeCharacterRecord(n, n.faction || 'mahact', true));
          const merged = {
            ...base,
            ...parsed,
            meta: { ...base.meta, ...(parsed.meta || {}), dataRevision: 4 },
            travelRules: { ...base.travelRules, ...(parsed.travelRules || {}) },
            fleets: parsed.fleets.map(f => ({ ...f, hidden: Boolean(f.hidden) })),
            transits: Array.isArray(parsed.transits) ? parsed.transits : [],
            travelLog: Array.isArray(parsed.travelLog) ? parsed.travelLog : [],
            pcs: pcsNorm,
            nemeses: nemNorm,
            initiative: parsed.initiative && typeof parsed.initiative === 'object'
              ? parsed.initiative
              : D.createInitialInitiative(pcsNorm, nemNorm),
            characterAbilities: mergeDefaultCharacterAbilities(parsed.characterAbilities),
            talentUses: parsed.talentUses && typeof parsed.talentUses === 'object' ? parsed.talentUses : {},
            regionCombatMods: parsed.regionCombatMods && typeof parsed.regionCombatMods === 'object' ? parsed.regionCombatMods : {},
            abilityUses: parsed.abilityUses && typeof parsed.abilityUses === 'object' ? parsed.abilityUses : {},
            crisisPoints: Array.isArray(parsed.crisisPoints) ? parsed.crisisPoints : [],
            vuilraithMaxAmalgamation: Math.max(1, Math.min(5, Number(parsed.vuilraithMaxAmalgamation) || 5)),
            rollHistory: Array.isArray(parsed.rollHistory) ? parsed.rollHistory : [],
            pendingPhase: parsed.pendingPhase ?? null,
            sessionSnapshots: Array.isArray(parsed.sessionSnapshots) ? parsed.sessionSnapshots : []
          };
          return ensureCurrentSessionSnapshot(merged);
        }
      }
    } catch (e) {
      console.warn('Could not load saved state:', e);
    }
    return ensureCurrentSessionSnapshot(D.createInitialState());
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('Could not save state:', e);
    }
    if (!isApplyingRemote && typeof window !== 'undefined' && window.BELLUM_SYNC) {
      window.BELLUM_SYNC.syncDirtySlices(state, sessionRole);
    }
    if (!isApplyingRemote && !isApplyingRpgs && hasGmAuthority() && typeof window !== 'undefined' && window.BELLUM_RPGS && window.BELLUM_RPGS.isConnected()) {
      window.BELLUM_RPGS.notifyLocalStoryPoints(state.storyPoints);
    }
  }

  // ===== UNIFIED CHARACTER, NEMESIS & DYNAMIC ABILITY HELPERS =====
  function ensureCharacterData() {
    if (!Array.isArray(state.pcs)) state.pcs = [];
    if (!Array.isArray(state.nemeses)) state.nemeses = clone(D.INITIAL_NEMESES || []);
    if (!Array.isArray(state.characterAbilities)) {
      state.characterAbilities = mergeDefaultCharacterAbilities([]);
    }
    if (!state.talentUses || typeof state.talentUses !== 'object') state.talentUses = {};
    if (!state.regionCombatMods || typeof state.regionCombatMods !== 'object') state.regionCombatMods = {};
    state.pcs = state.pcs.map(p => (Array.isArray(p.abilities) && p.talents && p.characteristics && p.skills && p.rpgsVitals && p.soak !== undefined ? p : normalizeCharacterRecord(p, 'allied', false)));
    state.nemeses = state.nemeses.map(n => (Array.isArray(n.abilities) && n.talents && n.characteristics && n.skills && n.rpgsVitals && n.soak !== undefined ? n : normalizeCharacterRecord(n, n.faction || 'mahact', true)));
  }

  function getActivePcs() {
    ensureCharacterData();
    return state.pcs.filter(p => p && p.status !== 'eliminated');
  }

  function getActiveNemeses() {
    ensureCharacterData();
    return state.nemeses.filter(n => n && n.status !== 'eliminated');
  }

  function getVisibleNemeses() {
    ensureCharacterData();
    return isGM() ? state.nemeses : state.nemeses.filter(n => n && !n.hiddenFromPlayers);
  }

  function getCharacterAbilityDef(abilityId) {
    ensureCharacterData();
    return state.characterAbilities.find(a => a.id === abilityId) || null;
  }

  function charHasAbility(ch, abilityId) {
    return Boolean(ch && Array.isArray(ch.abilities) && ch.abilities.includes(abilityId));
  }

  function charHasTalent(ch, talentId) {
    return Boolean(ch && ch.talents && Number(ch.talents[talentId] || 0) > 0);
  }

  function normSkillKey(name) {
    return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function getCharacterSkillRank(ch, skillName) {
    const target = normSkillKey(skillName);
    if (!target || !ch) return 0;
    if (ch.skills && typeof ch.skills === 'object') {
      for (const [k, v] of Object.entries(ch.skills)) {
        if (normSkillKey(k) === target) {
          return Math.max(0, Math.min(5, Math.round(Number(v) || 0)));
        }
      }
    }
    if (target === 'leadership') {
      return Math.max(0, Math.min(5, Math.round(Number(ch.leadershipRanks) || 0)));
    }
    return 0;
  }

  function getDefaultSkillCharacteristic(skillName, fallback = 'intellect') {
    const target = normSkillKey(skillName);
    const def = (D.DEFAULT_GENESYS_SKILLS || []).find(s => normSkillKey(s.name) === target);
    return def?.characteristic || fallback;
  }

  function computeCharacterSkillPool(ch, skillName, defaultCharKey = 'intellect') {
    const target = normSkillKey(skillName);
    let charKey = '';
    if (ch?.skillCharacteristics && typeof ch.skillCharacteristics === 'object') {
      for (const [k, v] of Object.entries(ch.skillCharacteristics)) {
        if (normSkillKey(k) === target && v) {
          charKey = String(v).toLowerCase();
          break;
        }
      }
    }
    if (!charKey) charKey = getDefaultSkillCharacteristic(skillName, defaultCharKey);
    const rawCharVal = Number(ch?.characteristics?.[charKey]);
    const charVal = Number.isFinite(rawCharVal) && rawCharVal > 0
      ? Math.max(1, Math.min(6, Math.round(rawCharVal)))
      : 2;
    const ranks = getCharacterSkillRank(ch, skillName);
    const proficiency = Math.min(charVal, ranks);
    const ability = Math.abs(charVal - ranks);
    let boost = 0;
    let setback = 0;
    if (ch?.rpgsSkillPools && typeof ch.rpgsSkillPools === 'object') {
      for (const [k, rp] of Object.entries(ch.rpgsSkillPools)) {
        if (normSkillKey(k) === target && rp && typeof rp === 'object') {
          boost = Math.max(0, Math.round(Number(rp.boost) || 0));
          setback = Math.max(0, Math.round(Number(rp.setback) || 0));
          break;
        }
      }
    }
    return { proficiency, ability, boost, setback, charKey, charVal, ranks };
  }

  function formatRegionLabel(regionId) {
    const reg = getRegion(regionId);
    return reg && reg.name ? `${reg.id} (${reg.name})` : String(regionId || '');
  }

  function stripHtmlPlain(html) {
    return String(html || '')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getAllCharactersByIds(ids = []) {
    ensureCharacterData();
    const set = new Set(Array.isArray(ids) ? ids : []);
    return [...state.pcs, ...state.nemeses].filter(c => set.has(c.id));
  }

  function getCharsInSector(sectorId, { includePcs = true, includeNemeses = true, respectFog = false } = {}) {
    ensureCharacterData();
    if (!sectorId) return [];
    const out = [];
    if (includePcs) {
      state.pcs.forEach(p => {
        if (p && p.status !== 'eliminated' && p.sector === sectorId) out.push(p);
      });
    }
    if (includeNemeses) {
      state.nemeses.forEach(n => {
        if (!n || n.status === 'eliminated' || n.sector !== sectorId) return;
        if (respectFog && !isGM() && n.hiddenFromPlayers) return;
        out.push(n);
      });
    }
    return out;
  }

  function getCharsInRegion(regionId, opts = {}) {
    const reg = getRegion(regionId);
    if (!reg) return [];
    const out = [];
    const seen = new Set();
    reg.sectors.forEach(sid => {
      getCharsInSector(sid, opts).forEach(ch => {
        if (!seen.has(ch.id)) {
          seen.add(ch.id);
          out.push(ch);
        }
      });
    });
    return out;
  }

  function getAbilityEffectLabel(effectType) {
    if (!effectType || effectType === 'none') return '';
    if (effectType === 'builtin_quantum') return 'Built-in: α↔β Wormhole';
    if (effectType === 'builtin_neuroglaive') return 'Built-in: Cancels Neuroglaive';
    if (effectType === 'builtin_prophet') return 'Built-in: R5 +1 SZ (1 SP)';
    const opt = (D.ABILITY_EFFECT_OPTIONS || []).find(o => o.value === effectType);
    return opt ? opt.label : effectType;
  }

  function getAbilityReminders(chars, trigger, respectFog = !isGM()) {
    ensureCharacterData();
    const out = [];
    const seen = new Set();
    (Array.isArray(chars) ? chars : []).forEach(ch => {
      if (!ch || ch.status === 'eliminated') return;
      if (respectFog && ch.faction !== 'allied' && ch.hiddenFromPlayers) return;
      (ch.abilities || []).forEach(aid => {
        const ab = getCharacterAbilityDef(aid);
        if (!ab) return;
        const trigList = Array.isArray(ab.triggers) ? ab.triggers : [];
        if (!trigList.includes(trigger)) return;
        const key = `${ch.id}:${ab.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ char: ch, ab });
      });
    });
    return out;
  }

  function renderAbilityRemindersHtml(chars, trigger, heading = 'Character Ability Reminders') {
    const items = getAbilityReminders(chars, trigger, !isGM());
    if (!items.length) return '';
    const trigLabel = D.ABILITY_TRIGGER_LABELS?.[trigger] || trigger;
    return `
      <div class="ability-reminder-box">
        <div class="ability-reminder-head">
          <span>✦ ${esc(heading)}</span>
          <span class="muted mono" style="font-size:8.5px;">${esc(trigLabel)}</span>
        </div>
        ${items.map(({ char, ab }) => {
          const eff = getAbilityEffectLabel(ab.effectType);
          const isEnemy = char.faction !== 'allied';
          return `
            <div class="ability-reminder-row ${isEnemy ? 'enemy' : 'allied'}">
              <div class="flex-between wrap" style="gap:4px;">
                <span><strong>${esc(char.name)}</strong> · <span style="color:${isEnemy ? '#FCA5A5' : '#7DD3FC'};font-weight:700;">${esc(ab.name)}</span></span>
                ${eff ? `<span class="ability-eff-badge">${esc(eff)}</span>` : ''}
              </div>
              ${ab.description ? `<div class="muted" style="font-size:9.8px;line-height:1.3;">${esc(ab.description)}</div>` : ''}
            </div>`;
        }).join('')}
      </div>`;
  }

  function syncNemesisFogOfWar(silent = false) {
    ensureCharacterData();
    const alliedSectors = new Set();
    state.fleets.forEach(f => {
      if (f.faction === 'allied' && f.size > 0 && f.sector && !getTransitForFleet(f.id)) {
        alliedSectors.add(f.sector);
      }
    });
    state.pcs.forEach(p => {
      if (p && p.status !== 'eliminated' && p.sector) alliedSectors.add(p.sector);
    });
    const revealed = [];
    state.nemeses.forEach(n => {
      if (!n || n.status === 'eliminated' || !n.hiddenFromPlayers) return;
      if (n.sector && alliedSectors.has(n.sector)) {
        n.hiddenFromPlayers = false;
        revealed.push(n);
        if (!silent) {
          addLog(`👁 REVEALED: Nemesis ${n.name} (${D.FACTIONS[n.faction]?.short || n.faction}) spotted by Allied forces in ${n.sector}!`);
          toast(`Nemesis Revealed: ${n.name} spotted in ${n.sector}!`, 'warn');
        }
      }
    });
    return revealed;
  }

  // ===== STRATEGIC INITIATIVE & TURN ORDER HELPERS =====
  function findInitiativeChar(charId) {
    ensureCharacterData();
    if (!charId) return null;
    const pc = state.pcs.find(p => p.id === charId);
    if (pc) return { kind: 'pc', char: pc };
    const nem = state.nemeses.find(n => n.id === charId);
    if (nem) return { kind: 'nemesis', char: nem };
    return null;
  }

  function isCharEligibleForInitiative(charId) {
    const found = findInitiativeChar(charId);
    return Boolean(found && found.char && found.char.status !== 'eliminated');
  }

  function ensureInitiativeState() {
    ensureCharacterData();
    if (!state.initiative || typeof state.initiative !== 'object') {
      state.initiative = D.createInitialInitiative(state.pcs, state.nemeses);
    }
    const init = state.initiative;
    const allIds = [...state.pcs.map(p => p.id), ...state.nemeses.map(n => n.id)];
    const validSet = new Set(allIds);

    init.round = Math.max(1, Math.round(Number(init.round) || 1));
    init.roundsPerPhase = Math.max(1, Math.round(Number(init.roundsPerPhase) || 2));
    if (init.round > init.roundsPerPhase) init.round = init.roundsPerPhase;
    init.phaseReady = Boolean(init.phaseReady);
    init.logAsGm = Boolean(init.logAsGm);
    init.autoAdvanceDays = Boolean(init.autoAdvanceDays);
    if (typeof init.pendingNote !== 'string') init.pendingNote = '';

    const dedupeValid = arr => {
      const seen = new Set();
      const out = [];
      (Array.isArray(arr) ? arr : []).forEach(id => {
        if (validSet.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      });
      return out;
    };

    init.baseOrder = dedupeValid(init.baseOrder);
    init.roundOrder = dedupeValid(init.roundOrder);
    allIds.forEach(id => {
      if (!init.baseOrder.includes(id)) init.baseOrder.push(id);
      if (!init.roundOrder.includes(id)) init.roundOrder.push(id);
    });

    init.completedIds = dedupeValid(init.completedIds);
    init.skippedIds = dedupeValid(init.skippedIds);
    init.delayedIds = dedupeValid(init.delayedIds);

    if (!init.phaseReady) {
      const actedSet = new Set([...init.completedIds, ...init.skippedIds]);
      const activeOk = init.activeId && isCharEligibleForInitiative(init.activeId) && !actedSet.has(init.activeId);
      if (!activeOk) {
        init.activeId = init.roundOrder.find(id => isCharEligibleForInitiative(id) && !actedSet.has(id)) || null;
      }
    } else {
      init.activeId = null;
    }
    return init;
  }

  function getActiveLogActor() {
    const init = ensureInitiativeState();
    if (init.logAsGm || init.phaseReady || !init.activeId) {
      return { actorId: 'gm', actorName: 'GM', actorType: 'gm', round: init.round, isHiddenGmMove: false };
    }
    const found = findInitiativeChar(init.activeId);
    if (!found) {
      return { actorId: 'gm', actorName: 'GM', actorType: 'gm', round: init.round, isHiddenGmMove: false };
    }
    if (found.kind === 'pc') {
      return { actorId: found.char.id, actorName: found.char.name, actorType: 'pc', round: init.round, isHiddenGmMove: false };
    }
    return {
      actorId: found.char.id,
      actorName: found.char.name,
      actorType: 'nemesis',
      round: init.round,
      isHiddenGmMove: Boolean(found.char.hiddenFromPlayers)
    };
  }

  function formatLogEntryForView(e, gmView = isGM()) {
    const phasePart = e.phase ? `P${e.phase}` : '';
    const roundPart = e.round ? `R${e.round}` : '';
    if (!gmView && Boolean(e.isHiddenGmMove)) {
      const parts = [phasePart || 'P?', roundPart || 'R?', 'GM Move'].filter(Boolean);
      return {
        badge: parts.join(' · '),
        text: e.redactedText || 'GM took an action.',
        actorType: 'gm',
        isRedacted: true
      };
    }
    const actorLabel = e.actorName || '';
    const parts = [phasePart, roundPart, actorLabel].filter(Boolean);
    return {
      badge: parts.join(' · '),
      text: e.text || '',
      actorType: e.actorType || 'gm',
      isRedacted: false
    };
  }

  function commitInitiativeNote(explicitText = null) {
    const init = ensureInitiativeState();
    const raw = explicitText != null ? explicitText : init.pendingNote;
    const txt = String(raw || '').trim();
    init.pendingNote = '';
    if (!txt) return false;
    addLog(txt);
    return true;
  }

  function moveToNextInitiativeSlot() {
    const init = ensureInitiativeState();
    const actedSet = new Set([...init.completedIds, ...init.skippedIds]);
    const nextId = init.roundOrder.find(id => isCharEligibleForInitiative(id) && !actedSet.has(id));
    if (nextId) {
      init.activeId = nextId;
      return { advancedDays: false };
    }
    if (init.round < init.roundsPerPhase) {
      init.round += 1;
      init.roundOrder = [...init.baseOrder];
      init.completedIds = [];
      init.skippedIds = [];
      init.delayedIds = [];
      init.pendingNote = '';
      init.activeId = init.roundOrder.find(id => isCharEligibleForInitiative(id)) || null;
      addLog(`Initiative Round ${init.round - 1} complete — starting Round ${init.round} of ${init.roundsPerPhase}.`, {
        actorId: 'gm', actorName: 'GM', actorType: 'gm', round: init.round, isHiddenGmMove: false
      });
      if (init.autoAdvanceDays) {
        const halfPhase = Math.floor((Number(state.meta.phaseLengthDays) || 20) / 2);
        advanceDays(halfPhase, { suppressPhasePopup: true });
        toast(`Round ${init.round}/${init.roundsPerPhase} started (+${halfPhase}d auto-advanced).`, 'cyan');
        return { advancedDays: true };
      }
      toast(`Initiative Round ${init.round}/${init.roundsPerPhase} started!`, 'cyan');
      return { advancedDays: false };
    }
    init.phaseReady = true;
    init.activeId = null;
    init.pendingNote = '';
    const pNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    addLog(`All ${init.roundsPerPhase} Initiative Rounds complete for Phase ${pNum} — ready to Resolve Phase!`, {
      actorId: 'gm', actorName: 'GM', actorType: 'gm', round: init.round, isHiddenGmMove: false
    });
    toast(`All ${init.roundsPerPhase} Initiative Rounds complete — Ready to Resolve Phase!`, 'gold');
    return { advancedDays: false };
  }

  function advanceInitiativeTurn() {
    if (!isGM()) return;
    const init = ensureInitiativeState();
    if (init.phaseReady) return;
    commitInitiativeNote();
    if (init.activeId && !init.completedIds.includes(init.activeId)) {
      init.completedIds.push(init.activeId);
    }
    init.logAsGm = false;
    const res = moveToNextInitiativeSlot();
    if (!res.advancedDays) {
      saveState();
      renderAll();
    }
  }

  function skipInitiativeTurn() {
    if (!isGM()) return;
    const init = ensureInitiativeState();
    if (init.phaseReady || !init.activeId) return;
    const activeId = init.activeId;
    commitInitiativeNote();
    const found = findInitiativeChar(activeId);
    const isHiddenNem = found?.kind === 'nemesis' && Boolean(found.char.hiddenFromPlayers);
    addLog('Skipped turn.', {
      actorId: found ? found.char.id : 'gm',
      actorName: found ? found.char.name : 'GM',
      actorType: found ? found.kind : 'gm',
      round: init.round,
      isHiddenGmMove: isHiddenNem,
      redactedText: isHiddenNem ? 'GM took an action.' : ''
    });
    if (!init.skippedIds.includes(activeId)) init.skippedIds.push(activeId);
    init.logAsGm = false;
    const res = moveToNextInitiativeSlot();
    if (!res.advancedDays) {
      saveState();
      renderAll();
    }
  }

  function delayInitiativeTurn() {
    if (!isGM()) return;
    const init = ensureInitiativeState();
    if (init.phaseReady || !init.activeId) return;
    const actedSet = new Set([...init.completedIds, ...init.skippedIds]);
    const curIdx = init.roundOrder.indexOf(init.activeId);
    if (curIdx === -1) return;
    let nextIdx = -1;
    for (let i = curIdx + 1; i < init.roundOrder.length; i++) {
      const cand = init.roundOrder[i];
      if (isCharEligibleForInitiative(cand) && !actedSet.has(cand)) {
        nextIdx = i;
        break;
      }
    }
    if (nextIdx === -1) {
      toast('Already last in this round — use Skip or Next.', 'warn');
      return;
    }
    const delayedId = init.activeId;
    const found = findInitiativeChar(delayedId);
    const isHiddenNem = found?.kind === 'nemesis' && Boolean(found.char.hiddenFromPlayers);
    const tmp = init.roundOrder[curIdx];
    init.roundOrder[curIdx] = init.roundOrder[nextIdx];
    init.roundOrder[nextIdx] = tmp;
    if (!init.delayedIds.includes(delayedId)) init.delayedIds.push(delayedId);
    addLog('Delayed turn (shifted 1 spot down for this round).', {
      actorId: found ? found.char.id : 'gm',
      actorName: found ? found.char.name : 'GM',
      actorType: found ? found.kind : 'gm',
      round: init.round,
      isHiddenGmMove: isHiddenNem,
      redactedText: isHiddenNem ? 'GM took an action.' : ''
    });
    init.activeId = init.roundOrder[curIdx];
    init.logAsGm = false;
    init.pendingNote = '';
    saveState();
    renderAll();
  }

  function resetInitiativeForNewPhase(logReset = false) {
    const init = ensureInitiativeState();
    init.round = 1;
    init.roundOrder = [...init.baseOrder];
    init.completedIds = [];
    init.skippedIds = [];
    init.delayedIds = [];
    init.phaseReady = false;
    init.logAsGm = false;
    init.pendingNote = '';
    init.activeId = init.roundOrder.find(id => isCharEligibleForInitiative(id)) || null;
    if (logReset) {
      addLog('Initiative reset to Round 1 of 2.', {
        actorId: 'gm', actorName: 'GM', actorType: 'gm', round: 1, isHiddenGmMove: false
      });
    }
  }

  function reorderInitiativeBase(draggedId, targetId, insertAfter = false) {
    if (!isGM() || !draggedId || !targetId || draggedId === targetId) return;
    const init = ensureInitiativeState();
    const fromIdx = init.baseOrder.indexOf(draggedId);
    if (fromIdx === -1) return;
    const next = init.baseOrder.filter(id => id !== draggedId);
    let toIdx = next.indexOf(targetId);
    if (toIdx === -1) return;
    if (insertAfter) toIdx += 1;
    next.splice(toIdx, 0, draggedId);
    init.baseOrder = next;
    init.roundOrder = [...next];
    saveState();
    renderAll();
  }

  function stepInitiativeBase(charId, delta) {
    if (!isGM()) return;
    const init = ensureInitiativeState();
    const idx = init.baseOrder.indexOf(charId);
    const targetIdx = idx + Number(delta);
    if (idx === -1 || targetIdx < 0 || targetIdx >= init.baseOrder.length) return;
    const copy = [...init.baseOrder];
    const [item] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, item);
    init.baseOrder = copy;
    init.roundOrder = [...copy];
    saveState();
    renderAll();
  }

  function setActiveInitiativeChar(charId) {
    if (!isGM() || !isCharEligibleForInitiative(charId)) return;
    const init = ensureInitiativeState();
    init.completedIds = init.completedIds.filter(id => id !== charId);
    init.skippedIds = init.skippedIds.filter(id => id !== charId);
    init.phaseReady = false;
    init.activeId = charId;
    init.logAsGm = false;
    init.pendingNote = '';
    saveState();
    renderAll();
  }

  function openInitiativePanel() {
    if (autoCollapse) {
      Object.keys(rightPanelCollapsed).forEach(k => { rightPanelCollapsed[k] = true; });
    }
    rightPanelCollapsed.initiative = false;
    if (typeof syncRightPanelsRef === 'function') syncRightPanelsRef();
    const panel = el('initiative-panel');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function requestResolvePhase(phaseNum = null) {
    if (getActiveCrises().length > 0) {
      openPhaseResolutionWizard(phaseNum);
      return;
    }
    const init = ensureInitiativeState();
    if (!init.phaseReady) {
      const actedSet = new Set([...init.completedIds, ...init.skippedIds]);
      const remaining = init.roundOrder.filter(id => isCharEligibleForInitiative(id) && !actedSet.has(id)).length;
      openModal({
        title: `Resolve Phase Before Round ${init.roundsPerPhase} Finishes?`,
        bodyHtml: `
          <div class="info-callout" style="border-color:rgba(245,158,11,0.55);">
            <strong style="color:#FCD34D;">Initiative Round ${init.round} of ${init.roundsPerPhase} Still In Progress</strong>
            <p style="margin:6px 0 0;font-size:11.5px;color:var(--text-secondary);">
              There ${remaining === 1 ? 'is' : 'are'} still <strong>${remaining}</strong> turn${remaining === 1 ? '' : 's'} remaining in Round ${init.round}${init.round < init.roundsPerPhase ? ` (plus Round ${init.roundsPerPhase})` : ''}.
              Resolve Phase Mass Combat anyway?
            </p>
          </div>
        `,
        footerHtml: `
          <button type="button" class="btn" id="modal-cancel">Go Back</button>
          <button type="button" class="btn btn-gold" id="irp-confirm-btn">Resolve Phase Anyway</button>
        `,
        onMount: () => {
          el('modal-cancel').addEventListener('click', closeModal);
          el('irp-confirm-btn').addEventListener('click', () => {
            closeModal();
            openPhaseResolutionWizard(phaseNum);
          });
        }
      });
      return;
    }
    openPhaseResolutionWizard(phaseNum);
  }

  function promptAttachedNemesesOnFleetEliminated(eliminatedFleets, onComplete) {
    ensureCharacterData();
    const done = () => { if (typeof onComplete === 'function') onComplete(); };
    if (!isGM() || !Array.isArray(eliminatedFleets) || eliminatedFleets.length === 0) {
      done();
      return;
    }
    const idSet = new Set(eliminatedFleets.map(f => f.id));
    const affected = state.nemeses.filter(n => n && n.status !== 'eliminated' && n.attachedFleetId && idSet.has(n.attachedFleetId));
    if (!affected.length) {
      done();
      return;
    }
    openModal({
      title: 'Attached Nemesis — Fleet Eliminated',
      onRequestClose: done,
      bodyHtml: `
        <div class="info-callout warn">
          <strong>The following Nemesis command fleet${affected.length > 1 ? 's were' : ' was'} eliminated:</strong>
          <span>Choose whether each attached Nemesis is marked <strong>Eliminated</strong> or survives and detaches in their current sector.</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${affected.map(n => {
            const fl = eliminatedFleets.find(f => f.id === n.attachedFleetId);
            return `
              <div class="crisis-card" style="padding:8px 10px;border-color:rgba(248,113,113,0.45);">
                <div class="flex-between wrap" style="gap:6px;">
                  <span><strong style="color:#FCA5A5;">${esc(n.name)}</strong> <span class="muted">(${esc(fl?.name || 'fleet')} · ${esc(n.sector || '?')})</span></span>
                  <div class="flex-row" style="gap:10px;font-size:10.5px;">
                    <label style="cursor:pointer;display:inline-flex;align-items:center;gap:4px;">
                      <input type="radio" name="nem-elim-${esc(n.id)}" value="eliminate" />
                      <span style="color:#FCA5A5;font-weight:700;">Mark Eliminated</span>
                    </label>
                    <label style="cursor:pointer;display:inline-flex;align-items:center;gap:4px;">
                      <input type="radio" name="nem-elim-${esc(n.id)}" value="detach" checked />
                      <span>Survived (Detach)</span>
                    </label>
                  </div>
                </div>
              </div>`;
          }).join('')}
        </div>
      `,
      footerHtml: `<button type="button" class="btn btn-gold" id="nem-elim-apply">Confirm Fate &amp; Continue</button>`,
      onMount: body => {
        el('nem-elim-apply').addEventListener('click', () => {
          affected.forEach(n => {
            const choice = body.querySelector(`input[name="nem-elim-${n.id}"]:checked`)?.value || 'detach';
            const fl = eliminatedFleets.find(f => f.id === n.attachedFleetId);
            n.attachedFleetId = null;
            if (choice === 'eliminate') {
              n.status = 'eliminated';
              addLog(`NEMESIS ELIMINATED: ${n.name} went down with ${fl?.name || 'their fleet'} in ${n.sector || '?'}.`);
              toast(`${n.name} marked Eliminated.`, 'warn');
            } else {
              addLog(`NEMESIS SURVIVED: ${n.name} escaped ${fl?.name || 'their fleet'} and remains detached in ${n.sector || '?'}.`);
            }
          });
          saveState();
          renderAll();
          closeModal();
          done();
        });
      }
    });
  }

  function ensureRegionCombatMod(regionId) {
    ensureCharacterData();
    if (!state.regionCombatMods[regionId]) {
      state.regionCombatMods[regionId] = {
        phaseTemp: {
          alliedQualityOverride: null,
          alliedLeadBy: null,
          enemyQualityOverride: null,
          enemyLeadBy: null,
          enemyQualityPenalty: 0,
          enemyDecapNote: '',
          alliedBoost: 0,
          alliedSetbackRemove: 0,
          alliedSuccessBonus: 0,
          enemyBoostRemove: 0,
          enemySetbackAdd: 0,
          enemyFailureBonus: 0,
          conditionsBoost: [],
          conditionsSetback: [],
          notes: []
        },
        carryover: []
      };
    }
    const m = state.regionCombatMods[regionId];
    if (!m.phaseTemp) {
      m.phaseTemp = {
        alliedQualityOverride: null, alliedLeadBy: null,
        enemyQualityOverride: null, enemyLeadBy: null,
        enemyQualityPenalty: 0, enemyDecapNote: '',
        alliedBoost: 0, alliedSetbackRemove: 0, alliedSuccessBonus: 0,
        enemyBoostRemove: 0, enemySetbackAdd: 0, enemyFailureBonus: 0,
        conditionsBoost: [], conditionsSetback: [], notes: []
      };
    }
    if (!Array.isArray(m.phaseTemp.conditionsBoost)) m.phaseTemp.conditionsBoost = [];
    if (!Array.isArray(m.phaseTemp.conditionsSetback)) m.phaseTemp.conditionsSetback = [];
    if (!Array.isArray(m.phaseTemp.notes)) m.phaseTemp.notes = [];
    if (!Array.isArray(m.carryover)) m.carryover = [];
    return m;
  }

  function resetRegionPhaseTemp(regionId) {
    const m = ensureRegionCombatMod(regionId);
    m.phaseTemp = {
      alliedQualityOverride: null, alliedLeadBy: null,
      enemyQualityOverride: null, enemyLeadBy: null,
      enemyQualityPenalty: 0, enemyDecapNote: '',
      alliedBoost: 0, alliedSetbackRemove: 0, alliedSuccessBonus: 0,
      enemyBoostRemove: 0, enemySetbackAdd: 0, enemyFailureBonus: 0,
      conditionsBoost: [], conditionsSetback: [], notes: []
    };
  }

  function consumeRegionCarryoverForPhase(regionId, phaseNum) {
    const m = ensureRegionCombatMod(regionId);
    m.carryover = m.carryover.filter(eff => Number(eff.forPhase) > Number(phaseNum));
  }

  function computeRegionCustomAbilityEffects(regionId) {
    const chars = getCharsInRegion(regionId, { includePcs: true, includeNemeses: true, respectFog: !isGM() });
    const res = {
      alliedBoost: 0, alliedSetbackRemove: 0, alliedQDelta: 0, alliedUpgrade: 0,
      enemyBoost: 0, enemySetbackRemove: 0, enemyQDelta: 0, enemyUpgrade: 0,
      alliedSetbackFromEnemy: 0, enemySetbackFromAllied: 0,
      notes: []
    };
    chars.forEach(ch => {
      const isAllied = ch.faction === 'allied';
      (ch.abilities || []).forEach(aid => {
        const ab = getCharacterAbilityDef(aid);
        if (!ab || !ab.effectType || ab.effectType === 'none' || String(ab.effectType).startsWith('builtin_')) return;
        const lbl = `${ch.name} — ${ab.name}`;
        if (ab.effectType === 'boost') {
          if (isAllied) res.alliedBoost += 1;
          else res.enemyBoost += 1;
          res.notes.push(`${lbl}: +1 Boost (${isAllied ? 'Allied' : 'Enemy'})`);
        } else if (ab.effectType === 'setback_enemy') {
          if (isAllied) res.enemySetbackFromAllied += 1;
          else res.alliedSetbackFromEnemy += 1;
          res.notes.push(`${lbl}: +1 Setback vs ${isAllied ? 'Enemy' : 'Allied'}`);
        } else if (ab.effectType === 'remove_setback') {
          if (isAllied) res.alliedSetbackRemove += 1;
          else res.enemySetbackRemove += 1;
          res.notes.push(`${lbl}: -1 Setback (${isAllied ? 'Allied' : 'Enemy'})`);
        } else if (ab.effectType === 'quality_plus') {
          if (isAllied) res.alliedQDelta += 1;
          else res.enemyQDelta += 1;
          res.notes.push(`${lbl}: +1 Quality (${isAllied ? 'Allied' : 'Enemy'})`);
        } else if (ab.effectType === 'enemy_quality_minus') {
          if (isAllied) res.enemyQDelta -= 1;
          else res.alliedQDelta -= 1;
          res.notes.push(`${lbl}: -1 Quality vs ${isAllied ? 'Enemy' : 'Allied'}`);
        } else if (ab.effectType === 'upgrade_self') {
          if (isAllied) res.alliedUpgrade += 1;
          else res.enemyUpgrade += 1;
          res.notes.push(`${lbl}: Upgrade Pool +1 (${isAllied ? 'Allied' : 'Enemy'})`);
        }
      });
    });
    return res;
  }

  function computeRegionCombatModifiers(regionId, phaseNum = null) {
    const pNum = phaseNum != null ? Number(phaseNum) : getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    const mod = ensureRegionCombatMod(regionId);
    const t = mod.phaseTemp;
    const activeCarry = mod.carryover.filter(eff => Number(eff.forPhase) === pNum);
    const abEff = computeRegionCustomAbilityEffects(regionId);

    const out = {
      alliedBoost: (Number(t.alliedBoost) || 0) + (t.conditionsBoost.length || 0) + abEff.alliedBoost,
      alliedSetback: (Number(t.enemySetbackAdd) || 0) + (t.conditionsSetback.length || 0) + abEff.alliedSetbackFromEnemy,
      alliedSetbackRemove: (Number(t.alliedSetbackRemove) || 0) + abEff.alliedSetbackRemove,
      alliedUpgrade: abEff.alliedUpgrade,
      alliedDowngrade: 0,
      alliedQOverride: t.alliedQualityOverride != null ? Number(t.alliedQualityOverride) : null,
      alliedQDelta: abEff.alliedQDelta,
      enemyBoost: abEff.enemyBoost,
      enemyBoostRemove: Number(t.enemyBoostRemove) || 0,
      enemySetback: abEff.enemySetbackFromAllied,
      enemySetbackRemove: abEff.enemySetbackRemove,
      enemyUpgrade: abEff.enemyUpgrade,
      enemyDowngrade: 0,
      enemyQOverride: t.enemyQualityOverride != null ? Number(t.enemyQualityOverride) : null,
      enemyQDelta: abEff.enemyQDelta - (Number(t.enemyQualityPenalty) || 0),
      manualSuccess: Number(t.alliedSuccessBonus) || 0,
      manualFailure: Number(t.enemyFailureBonus) || 0,
      carryoverItems: activeCarry,
      notes: [...t.notes, ...abEff.notes]
    };

    activeCarry.forEach(eff => {
      if (eff.kind === 'allied_boost') out.alliedBoost += (Number(eff.val) || 1);
      else if (eff.kind === 'allied_setback') out.alliedSetback += (Number(eff.val) || 1);
      else if (eff.kind === 'allied_upgrade') out.alliedUpgrade += (Number(eff.val) || 1);
      else if (eff.kind === 'allied_downgrade') out.alliedDowngrade += (Number(eff.val) || 1);
      else if (eff.kind === 'allied_q_minus') out.alliedQDelta -= (Number(eff.val) || 1);
      else if (eff.kind === 'enemy_upgrade') out.enemyUpgrade += (Number(eff.val) || 1);
      else if (eff.kind === 'enemy_downgrade') out.enemyDowngrade += (Number(eff.val) || 1);
      else if (eff.kind === 'enemy_q_minus') out.enemyQDelta -= (Number(eff.val) || 1);
      if (eff.label) out.notes.push(`Carryover: ${eff.label}`);
    });
    out.alliedBoost = Math.max(0, out.alliedBoost - out.enemyBoostRemove);
    if (t.alliedLeadBy) out.notes.push(`Leading the Fight (Allied): ${t.alliedLeadBy} → Q${t.alliedQualityOverride}`);
    if (t.enemyLeadBy) out.notes.push(`Leading the Fight (Enemy): ${t.enemyLeadBy} → Q${t.enemyQualityOverride}`);
    if (t.enemyQualityPenalty > 0) out.notes.push(`Battlefield Decapitation: -${t.enemyQualityPenalty} Enemy Q`);
    if (t.conditionsBoost.length) out.notes.push(`Conditions: +${t.conditionsBoost.length} Boost`);
    if (t.conditionsSetback.length) out.notes.push(`Conditions: +${t.conditionsSetback.length} Setback`);
    return out;
  }

  function applyEffectiveQualityToPool(basePool, qOverride, qDelta) {
    if (!basePool || basePool.combinedSize <= 0) return { ...basePool };
    let q = qOverride != null ? Number(qOverride) : Number(basePool.weightedAvgQuality);
    q += (Number(qDelta) || 0);
    const maxQ = qOverride != null ? 6 : 5;
    q = Math.max(0, Math.min(maxQ, Math.round(q)));
    const sz = Number(basePool.combinedSize) || 0;
    const totalDice = Math.max(sz, q);
    const yellow = Math.min(sz, q);
    const green = Math.max(0, totalDice - yellow);
    return { combinedSize: sz, weightedAvgQuality: q, totalDice, yellow, green };
  }

  // ===== HELPERS =====
  const el = id => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getSector(id) {
    return state.sectors.find(s => s.id === id) || null;
  }

  function getRegion(id) {
    return state.regions.find(r => r.id === id) || null;
  }

  function getFleet(id) {
    return state.fleets.find(f => f.id === id) || null;
  }

  function getTransitForFleet(fleetId) {
    return state.transits.find(t => t.fleetId === fleetId) || null;
  }

  function hasGmAuthority() {
    return sessionRole === 'gm';
  }

  function isGM() {
    return sessionRole === 'gm' && state.meta.mode === 'gm';
  }

  function canControlFleet(fleet) {
    if (isGM()) return true;
    return fleet && fleet.faction === 'allied';
  }

  // ===== V2.0 MULTIPLAYER SYNC & LIVE PHASE RESOLUTION SPECTATOR =====
  function updateSyncBannerUI(statusOverride = null) {
    const st = statusOverride || (window.BELLUM_SYNC ? window.BELLUM_SYNC.getStatus() : { connected: false, transport: 'none', presence: [] });
    const dot = el('sync-dot');
    const lbl = el('sync-status-label');
    const modeSwitch = el('mode-switch');
    const lockedPill = el('player-locked-pill');
    const previewPill = el('gm-preview-pill');

    if (dot) {
      dot.classList.remove('offline', 'online', 'localtest');
      if (st.transport === 'firebase' && st.connected) dot.classList.add('online');
      else if (st.transport === 'localtest' && st.connected) dot.classList.add('localtest');
      else dot.classList.add('offline');
    }
    if (lbl) {
      const count = Array.isArray(st.presence) ? st.presence.length : 0;
      if (st.transport === 'firebase' && st.connected) lbl.textContent = `Live · ${count || 1}`;
      else if (st.transport === 'firebase') lbl.textContent = 'Connecting...';
      else if (st.transport === 'localtest' && st.connected) lbl.textContent = `Local Test · ${count || 1}`;
      else lbl.textContent = 'Solo (Local)';
    }
    if (modeSwitch) modeSwitch.classList.toggle('hidden', !hasGmAuthority());
    if (lockedPill) lockedPill.classList.toggle('hidden', hasGmAuthority());
    if (previewPill) previewPill.classList.toggle('hidden', !(hasGmAuthority() && !isGM()));
  }

  function applyRemoteSlices(slices) {
    if (!slices || typeof slices !== 'object') return;
    const spChangedFromRemote = Array.isArray(slices.storyPoints);
    isApplyingRemote = true;
    try {
      const localMode = sessionRole === 'player' ? 'player' : (state.meta?.mode || 'gm');
      if (slices.core && typeof slices.core === 'object') {
        const c = slices.core;
        if (c.meta && typeof c.meta === 'object') state.meta = { ...state.meta, ...c.meta, mode: localMode };
        if (c.travelRules) state.travelRules = clone(c.travelRules);
        if (Array.isArray(c.campaignRules)) state.campaignRules = clone(c.campaignRules);
        if (Array.isArray(c.regions)) state.regions = clone(c.regions);
        if (Array.isArray(c.sectors)) state.sectors = clone(c.sectors);
        if (Array.isArray(c.nemeses)) state.nemeses = clone(c.nemeses);
        if (c.initiative && typeof c.initiative === 'object') state.initiative = clone(c.initiative);
        if (Array.isArray(c.characterAbilities)) state.characterAbilities = clone(c.characterAbilities);
        if (c.talentUses && typeof c.talentUses === 'object') state.talentUses = clone(c.talentUses);
        if (c.regionCombatMods && typeof c.regionCombatMods === 'object') state.regionCombatMods = clone(c.regionCombatMods);
        if (c.abilityUses && typeof c.abilityUses === 'object') state.abilityUses = clone(c.abilityUses);
        if (c.vuilraithForceNames && typeof c.vuilraithForceNames === 'object') state.vuilraithForceNames = clone(c.vuilraithForceNames);
        if (Array.isArray(c.neuroglaiveTokens)) state.neuroglaiveTokens = clone(c.neuroglaiveTokens);
        if (Array.isArray(c.crisisPoints)) state.crisisPoints = clone(c.crisisPoints);
        if (c.vuilraithMaxAmalgamation != null) state.vuilraithMaxAmalgamation = Math.max(1, Math.min(5, Number(c.vuilraithMaxAmalgamation) || 5));
        if (c.generatedWormholes) state.generatedWormholes = clone(c.generatedWormholes);
        if (c.pendingPhase !== undefined) state.pendingPhase = c.pendingPhase;
        if (Array.isArray(c.sessionSnapshots)) state.sessionSnapshots = clone(c.sessionSnapshots);
      }
      if (Array.isArray(slices.storyPoints)) {
        state.storyPoints = clone(slices.storyPoints);
      }
      if (slices.pcsMap && typeof slices.pcsMap === 'object') {
        const current = Array.isArray(state.pcs) ? [...state.pcs] : [];
        Object.entries(slices.pcsMap).forEach(([id, obj]) => {
          if (!obj || !obj.id) return;
          const idx = current.findIndex(p => p.id === id || p.id === obj.id);
          if (idx >= 0) current[idx] = clone(obj);
          else current.push(clone(obj));
        });
        state.pcs = current;
      }
      if (Array.isArray(slices.pcsOrder) && slices.pcsOrder.length) {
        const byId = Object.fromEntries((state.pcs || []).map(p => [p.id, p]));
        const ordered = [];
        slices.pcsOrder.forEach(id => {
          if (byId[id]) ordered.push(byId[id]);
        });
        state.pcs = ordered;
      }
      if (slices.fleets && typeof slices.fleets === 'object') {
        if (Array.isArray(slices.fleets.fleets)) state.fleets = clone(slices.fleets.fleets);
        if (Array.isArray(slices.fleets.transits)) state.transits = clone(slices.fleets.transits);
      }
      if (slices.logs && typeof slices.logs === 'object') {
        if (Array.isArray(slices.logs.travelLog)) state.travelLog = clone(slices.logs.travelLog);
        if (Array.isArray(slices.logs.rollHistory)) state.rollHistory = clone(slices.logs.rollHistory);
      }
      state.meta.mode = localMode;
      ensureCharacterData();
      ensureInitiativeState();
      ensureAbilityState();
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
      renderAll();
    } finally {
      isApplyingRemote = false;
    }
    if (spChangedFromRemote && hasGmAuthority() && typeof window !== 'undefined' && window.BELLUM_RPGS && window.BELLUM_RPGS.isConnected()) {
      window.BELLUM_RPGS.notifyLocalStoryPoints(state.storyPoints);
    }
  }

  function applyRpgsStoryPoints(pool, meta = {}) {
    if (!pool || !window.BELLUM_RPGS) return;
    const rec = window.BELLUM_RPGS.reconcileStoryPointsArray(state.storyPoints, pool.lightSide, pool.darkSide);
    if (!rec.changed) return;
    isApplyingRpgs = true;
    try {
      state.storyPoints = rec.next;
      saveState();
    } finally {
      isApplyingRpgs = false;
    }
    renderStoryPoints();
    renderAbilitiesPanel();
    renderForces();
    if (!meta.isAuto) {
      const label = meta.isInitial
        ? `Synced Story Points from RPG Sessions (Players: ${pool.lightSide} · GM: ${pool.darkSide}).`
        : `RPG Sessions updated Story Points (Players: ${pool.lightSide} · GM: ${pool.darkSide}).`;
      toast(label, 'cyan');
    }
  }

  function isRpgsReady() {
    return Boolean(hasGmAuthority() && typeof window !== 'undefined' && window.BELLUM_RPGS && window.BELLUM_RPGS.isConnected());
  }

  function isRpgsRelayOnlyMode() {
    return Boolean(!isRpgsReady() && typeof window !== 'undefined' && window.BELLUM_SYNC && window.BELLUM_SYNC.isGmRpgsRelayOnline && window.BELLUM_SYNC.isGmRpgsRelayOnline());
  }

  function canUseRpgsAction() {
    return isRpgsReady() || isRpgsRelayOnlyMode();
  }

  function getVitalBarZoneClass(cur, max) {
    const c = Math.max(0, Number(cur) || 0);
    const m = Math.max(0, Number(max) || 0);
    const ratio = m > 0 ? c / m : (c > 0 ? 1 : 0);
    if (ratio < 1 / 3) return 'zone-green';
    if (ratio < 2 / 3) return 'zone-yellow';
    return c > m ? 'zone-red exceeded' : 'zone-red';
  }

  async function executeRpgsAction(action, payload = {}) {
    if (isRpgsReady()) {
      const R = window.BELLUM_RPGS;
      switch (action) {
        case 'dice_roll':
          return R.submitDiceRoll({ ...payload, genesysDiceDefs: D.GENESYS_DICE });
        case 'reroll_die':
          return R.rerollSingleDie({ ...payload, genesysDiceDefs: D.GENESYS_DICE });
        case 'numbered_roll':
          return R.submitNumberedRoll(payload);
        case 'update_vitals':
          return R.updateCharacterVitals(payload.characterId, payload.vitals || {});
        case 'add_crit':
          return R.addCriticalInjuryToCharacter(payload.characterId, payload.crit || {});
        case 'heal_crit':
          return R.updateCriticalInjuryOnCharacter(payload.characterId, payload.critItemId, { healed: payload.healed !== false });
        case 'delete_crit':
          return R.deleteCriticalInjuryOnCharacter(payload.characterId, payload.critItemId);
        case 'post_chat':
          return R.postChatMessage(payload);
        default:
          return { ok: false, error: `Unknown RPG Sessions action: ${action}` };
      }
    }
    if (typeof window !== 'undefined' && window.BELLUM_SYNC && window.BELLUM_SYNC.isGmRpgsRelayOnline && window.BELLUM_SYNC.isGmRpgsRelayOnline()) {
      return window.BELLUM_SYNC.sendRpgsRelayRequest(action, payload);
    }
    return { ok: false, unavailable: true, error: 'RPG Sessions is not connected.' };
  }

  async function handleIncomingRpgsRelayRequest(req) {
    if (!req || !req.id || typeof window === 'undefined' || !window.BELLUM_SYNC) return;
    if (!hasGmAuthority() || !isRpgsReady()) {
      window.BELLUM_SYNC.respondRpgsRelayRequest(req.id, { ok: false, error: 'GM is not connected to RPG Sessions.' });
      return;
    }
    try {
      const res = await executeRpgsAction(req.action, req.payload || {});
      window.BELLUM_SYNC.respondRpgsRelayRequest(req.id, res);
    } catch (err) {
      window.BELLUM_SYNC.respondRpgsRelayRequest(req.id, { ok: false, error: err?.message || 'GM relay error.' });
    }
  }

  function schedulePushVitalsToRpgs(ch) {
    if (!ch || !ch.id || !ch.rpgsCharId || !canUseRpgsAction()) return;
    const prevTimer = vitalPushTimers.get(ch.id);
    if (prevTimer) clearTimeout(prevTimer);
    const charId = ch.id;
    const rpgsCharId = ch.rpgsCharId;
    const wCur = Math.max(0, Math.round(Number(ch.rpgsVitals?.wounds?.cur) || 0));
    const sCur = Math.max(0, Math.round(Number(ch.rpgsVitals?.strain?.cur) || 0));
    const t = setTimeout(async () => {
      vitalPushTimers.delete(charId);
      const res = await executeRpgsAction('update_vitals', {
        characterId: rpgsCharId,
        vitals: { currentWounds: wCur, currentStrain: sCur }
      });
      if (!res.ok && !res.unavailable) {
        toast(`Saved locally, but RPG Sessions vitals sync failed: ${res.error || 'Error'}`, 'warn');
      }
    }, 500);
    vitalPushTimers.set(charId, t);
  }

  async function postToRpgsChat(markdown, { label = 'update', isAuto = false, multiChunk = false } = {}) {
    if (!isRpgsReady()) return { ok: false, skipped: true };
    if (isAuto && window.BELLUM_RPGS.getConfig().autoPostChat === false) {
      return { ok: false, skipped: true };
    }
    const res = multiChunk
      ? await window.BELLUM_RPGS.postChatChunks({ text: markdown })
      : await window.BELLUM_RPGS.postChatMessage({ text: markdown });
    if (res.ok) {
      const extra = res.total && res.total > 1 ? ` (${res.posted} messages)` : '';
      toast(`Posted ${label} to RPG Sessions${extra}!`, 'cyan');
    } else if (!res.skipped) {
      toast(`Could not post ${label} to RPG Sessions: ${res.error || 'Error'}`, 'warn');
    }
    return res;
  }

  function formatCrisisDeclaredMarkdown(cp) {
    if (!cp) return '';
    const regName = getRegion(cp.regionId)?.name || cp.regionName || cp.regionId;
    const initLabel = D.FACTIONS[cp.initiatedBy]?.name || cp.initiatedBy || 'Unknown';
    const pendingSecs = Array.isArray(cp.pendingSectors) ? cp.pendingSectors : [];
    const fb = pendingSecs.length && cp.pendingWinner
      ? `${pendingSecs.join(', ')} → ${D.FACTIONS[cp.pendingWinner]?.short || cp.pendingWinner}`
      : 'None selected';
    const lines = [
      `## ⚡ Crisis Point Declared — ${cp.regionId}: ${regName}`,
      `- **Initiated by:** ${initLabel} (S${cp.session} · P${cp.phaseNum} · Day ${cp.day})`,
      `- **Fallback if failed:** ${fb}`,
      cp.description ? `- **Stakes:** ${cp.description}` : '- _Territory control in this region is frozen until resolved._'
    ];
    return lines.join('\n');
  }

  function formatCrisisResolvedMarkdown(cp) {
    if (!cp) return '';
    const regName = getRegion(cp.regionId)?.name || cp.regionName || cp.regionId;
    const lines = [
      `## ⚡ Crisis Point Resolved — ${cp.regionId}: ${regName}`,
      `- **Result:** ${cp.territoryOutcome || 'Resolved'}`,
      cp.description ? `- **Description:** ${cp.description}` : '',
      cp.outcomeNote ? `- **Outcome Note:** ${cp.outcomeNote}` : ''
    ].filter(Boolean);
    return lines.join('\n');
  }

  function formatRegionCasualtiesMarkdown({ regionId, summaryLines = [], spendLines = [], fleetChanges = [], pNum = null } = {}) {
    const lines = [
      `### ⚔ ${formatRegionLabel(regionId)} — Casualties & Spends${pNum ? ` (Phase ${pNum})` : ''}`
    ];
    if (Array.isArray(summaryLines) && summaryLines.length) {
      summaryLines.forEach(sl => {
        const plain = stripHtmlPlain(sl);
        if (plain) lines.push(`> ${plain}`);
      });
    }
    if (Array.isArray(spendLines) && spendLines.length) {
      lines.push('- **Spends & Abilities:**');
      spendLines.forEach(sp => {
        const plain = stripHtmlPlain(sp);
        if (plain) lines.push(`  - ${plain}`);
      });
    }
    if (Array.isArray(fleetChanges) && fleetChanges.length) {
      lines.push(`- **Fleet Changes:** ${fleetChanges.join(', ')}`);
    }
    return lines.join('\n');
  }

  function formatPhaseSummaryMarkdown(pNum, stepSummaries = [], dayInfoText = '', arrivedNames = []) {
    const curS = Number(state.meta.session) || 39;
    const lines = [
      `## ⚔ Phase ${pNum} Resolution Complete (Session ${curS})`,
      dayInfoText ? dayInfoText : `Clock: Day ${state.meta.currentDay}`
    ];
    if (Array.isArray(arrivedNames) && arrivedNames.length) {
      lines.push(`**Arrivals:** ${arrivedNames.join(', ')}`);
    }
    if (Array.isArray(stepSummaries) && stepSummaries.length) {
      lines.push('');
      stepSummaries.forEach(ss => {
        const regName = getRegion(ss.regionId)?.name || ss.regionId;
        if (ss.crisisPoint) {
          const initShort = D.FACTIONS[ss.crisisInitiatedBy]?.short || ss.crisisInitiatedBy || '';
          lines.push(`- **${ss.regionId} (${regName}):** ⚡ Crisis Point declared${initShort ? ` by ${initShort}` : ''} (territory frozen)`);
        } else if (ss.type === 'unopposed') {
          const facShort = D.FACTIONS[ss.winner]?.short || ss.winner || '';
          lines.push(`- **${ss.regionId} (${regName}):** Unopposed — ${ss.flippedIds?.length ? `${ss.flippedIds.join(', ')} → ${facShort}` : 'no sectors flipped'}`);
        } else {
          const winShort = D.FACTIONS[ss.winner]?.short || ss.winner || '';
          const flipTxt = ss.flippedIds?.length ? ` · Captured: ${ss.flippedIds.join(', ')} → ${winShort}` : '';
          lines.push(`- **${ss.regionId} (${regName}):** Winner **${winShort}**${flipTxt}`);
        }
        if (Array.isArray(ss.fleetChanges) && ss.fleetChanges.length) {
          lines.push(`  - **Fleets:** ${ss.fleetChanges.join(', ')}`);
        }
        if (Array.isArray(ss.unlockedFleets) && ss.unlockedFleets.length) {
          lines.push(`  - **Unlocked:** ${ss.unlockedFleets.join(', ')}`);
        }
        if (ss.devoured) {
          lines.push(`  - **Devoured:** Region permanently devoured by Vuil'raith`);
        }
        if (Array.isArray(ss.spendLines) && ss.spendLines.length) {
          lines.push(`  - **Spends & Abilities:** ${ss.spendLines.map(stripHtmlPlain).filter(Boolean).join('; ')}`);
        }
      });
    }
    const counts = getStoryPointCounts();
    lines.push('', `*Story Points: Players ${counts.player} · GM ${counts.gm}*`);
    return lines.join('\n');
  }

  function renderCharAvatarHtml(ch, kind = 'pc', sizePx = 16) {
    const isPc = kind === 'pc';
    const isVuil = !isPc && ch?.faction === 'vuilraith';
    const fallbackHtml = isPc
      ? `<span class="pc-dot" style="background:${esc(ch.color || '#38BDF8')};width:${sizePx}px;height:${sizePx}px;font-size:${Math.max(7, Math.round(sizePx * 0.48))}px;flex-shrink:0;">${esc(ch.abbr || '')}</span>`
      : `<span class="nemesis-diamond" style="background:${esc(ch.color || '#EF4444')};width:${Math.max(12, sizePx - 2)}px;height:${Math.max(12, sizePx - 2)}px;"><span>${esc(ch.abbr || '')}</span></span>`;
    if (!ch?.portraitUrl) return fallbackHtml;
    const cls = isPc ? 'char-avatar pc' : `char-avatar nemesis ${isVuil ? 'vuilraith' : 'mahact'}`;
    return `<img class="${cls}" src="${esc(ch.portraitUrl)}" alt="${esc(ch.name || '')}" style="width:${sizePx}px;height:${sizePx}px;" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';" /><span style="display:none;align-items:center;justify-content:center;">${fallbackHtml}</span>`;
  }

  function applyMappedSheetToChar(ch, mapped) {
    if (!ch || !mapped) return false;
    ch.portraitUrl = mapped.portraitUrl || ch.portraitUrl || '';
    const nextChars = {};
    const prevChars = ch.characteristics && typeof ch.characteristics === 'object' ? ch.characteristics : {};
    ['brawn', 'agility', 'intellect', 'cunning', 'willpower', 'presence'].forEach(ck => {
      const mVal = Number(mapped.characteristics?.[ck]);
      const pVal = Number(prevChars[ck]);
      if (Number.isFinite(mVal) && mVal > 0) nextChars[ck] = Math.max(1, Math.min(6, Math.round(mVal)));
      else if (Number.isFinite(pVal) && pVal > 0) nextChars[ck] = Math.max(1, Math.min(6, Math.round(pVal)));
      else nextChars[ck] = 2;
    });
    ch.characteristics = nextChars;
    const nextSkills = {};
    if (mapped.skills && typeof mapped.skills === 'object') {
      Object.entries(mapped.skills).forEach(([k, v]) => {
        const clean = String(k || '').trim();
        const r = Math.max(0, Math.min(5, Math.round(Number(v) || 0)));
        if (!clean) return;
        if (clean.toLowerCase() === 'leadership') {
          if (r > 0) nextSkills.Leadership = Math.max(nextSkills.Leadership || 0, r);
        } else if (clean.toLowerCase() === 'medicine') {
          if (r > 0) nextSkills.Medicine = Math.max(nextSkills.Medicine || 0, r);
        } else if (r > 0) {
          nextSkills[clean] = r;
        }
      });
    }
    ch.leadershipRanks = Math.max(0, Math.min(5, Math.round(Number(mapped.leadershipRanks ?? nextSkills.Leadership) || 0)));
    if (ch.leadershipRanks > 0) nextSkills.Leadership = ch.leadershipRanks;
    else delete nextSkills.Leadership;
    ch.skills = nextSkills;
    ch.skillCharacteristics = { ...(mapped.skillCharacteristics || {}) };
    ch.rpgsSkillPools = clone(mapped.skillDicePools || {});
    if (mapped.species !== undefined) ch.species = mapped.species;
    if (mapped.career !== undefined) ch.career = mapped.career;
    if (mapped.specialization !== undefined) ch.specialization = mapped.specialization;
    if (mapped.soak !== undefined) ch.soak = Math.max(0, Math.round(Number(mapped.soak) || 0));
    if (mapped.meleeDefense !== undefined) ch.meleeDefense = Math.max(0, Math.round(Number(mapped.meleeDefense) || 0));
    if (mapped.rangedDefense !== undefined) ch.rangedDefense = Math.max(0, Math.round(Number(mapped.rangedDefense) || 0));
    ch.weapons = Array.isArray(mapped.weapons) ? clone(mapped.weapons) : (ch.weapons || []);
    ch.armor = Array.isArray(mapped.armor) ? clone(mapped.armor) : (ch.armor || []);
    ch.equipment = Array.isArray(mapped.equipment) ? clone(mapped.equipment) : (ch.equipment || []);
    ch.allTalents = Array.isArray(mapped.allTalents) ? clone(mapped.allTalents) : (ch.allTalents || []);
    ch.crits = Array.isArray(mapped.crits) ? clone(mapped.crits) : (ch.crits || []);
    ch.criticalInjuries = Math.max(0, Math.round(Number(mapped.criticalInjuries) || 0));
    ch.rpgsCritNames = Array.isArray(mapped.critNames) ? mapped.critNames : [];
    const prevV = ch.rpgsVitals || {};
    const mergeVital = (nextP, prevP) => ({
      cur: nextP?.cur !== null && nextP?.cur !== undefined && Number.isFinite(Number(nextP.cur))
        ? Math.max(0, Math.round(Number(nextP.cur)))
        : Math.max(0, Math.round(Number(prevP?.cur) || 0)),
      max: nextP?.max !== null && nextP?.max !== undefined && Number.isFinite(Number(nextP.max)) && Number(nextP.max) > 0
        ? Math.round(Number(nextP.max))
        : Math.max(1, Math.round(Number(prevP?.max) || 12))
    });
    ch.rpgsVitals = {
      wounds: mergeVital(mapped.wounds, prevV.wounds),
      strain: mergeVital(mapped.strain, prevV.strain)
    };
    ch.talents = { ...(mapped.talents || {}) };
    ch.rpgsLastSyncAt = new Date().toISOString();
    return true;
  }

  async function syncAllLinkedCharactersFromRpgs({ quiet = false } = {}) {
    if (!isRpgsReady()) {
      if (!quiet) toast('Connect RPG Sessions first to sync character sheets.', 'warn');
      return { ok: false, updated: 0, errors: 0 };
    }
    const targets = [
      ...(state.pcs || []).filter(p => p.rpgsCharId),
      ...(state.nemeses || []).filter(n => n.rpgsCharId)
    ];
    if (targets.length === 0) {
      if (!quiet) toast('No PCs or Nemeses are linked to RPG Sessions sheets yet (click ⚙ on a character).', 'cyan');
      return { ok: true, updated: 0, errors: 0 };
    }
    let updated = 0;
    let errors = 0;
    for (const ch of targets) {
      const res = await window.BELLUM_RPGS.fetchCharacterDetail(ch.rpgsCharId);
      if (!res.ok || !res.character) {
        errors += 1;
        continue;
      }
      const mapped = window.BELLUM_RPGS.mapCharacterSheetToBellum(res.character, D.MASS_COMBAT_TALENTS);
      if (mapped && applyMappedSheetToChar(ch, mapped)) updated += 1;
    }
    if (updated > 0) {
      saveState();
      renderAll();
    }
    if (!quiet) {
      toast(
        `Synced ${updated} linked character sheet${updated === 1 ? '' : 's'} from RPG Sessions${errors ? ` (${errors} failed)` : ''}.`,
        errors ? 'warn' : 'cyan'
      );
    }
    return { ok: errors === 0, updated, errors };
  }

  function broadcastLiveResolution(payloadOrNull) {
    if (!hasGmAuthority() || !window.BELLUM_SYNC) return;
    window.BELLUM_SYNC.publishLiveResolution(payloadOrNull);
  }

  function applyRemoteLiveResolution(payload) {
    remoteLiveResolution = payload && payload.active ? payload : null;
    if (!remoteLiveResolution) {
      if (!isGM()) {
        highlightedRegionSectors = new Set();
        highlightedSectors = new Set();
        renderHexMap();
      }
      const drawer = el('live-res-drawer');
      if (drawer) drawer.classList.add('hidden');
      syncLiveResolutionPopout(null);
      return;
    }
    if (!isGM()) {
      renderLiveResolutionSpectator();
      if (liveResFollowMap) {
        highlightedRegionSectors = new Set(remoteLiveResolution.regionSectors || []);
        highlightedSectors = new Set(remoteLiveResolution.selectedSectors || []);
        renderHexMap();
      }
    } else {
      const drawer = el('live-res-drawer');
      if (drawer) drawer.classList.add('hidden');
    }
  }

  function buildLiveResolutionSpectatorInnerHtml(lr) {
    if (!lr) {
      return `<div class="empty-state" style="padding:20px;">No Phase Resolution currently in progress.</div>`;
    }
    const dieOrder = ['proficiency', 'ability', 'boost', 'challenge', 'difficulty', 'setback'];
    const dieIconMap = {
      proficiency: 'yellow', ability: 'green', boost: 'boost',
      challenge: 'red', difficulty: 'purple', setback: 'setback'
    };

    const stepBar = (lr.stepsSummary || []).map(st => `
      <span class="phase-step-chip ${st.active ? 'active' : ''} ${st.done ? 'done' : ''} ${st.crisisPoint ? 'crisis' : ''}">
        ${esc(st.regionId)} · ${st.crisisPoint ? '⚡ Crisis' : (st.type === 'contested' ? 'Combat' : 'Unopposed')}${st.spentTriumphForCapture ? ' ★' : ''}
      </span>`).join('');

    const stageLabel = lr.stage === 'roller'
      ? '🎲 Rolling Mass Combat'
      : lr.stage === 'casualties'
        ? '⚔ Assigning Casualties'
        : (lr.stepType === 'contested' ? 'Setup & Territory' : 'Unopposed Conquest');

    let stageContent = '';
    if (lr.stage === 'roller' && lr.roller) {
      const rl = lr.roller;
      const diceIcons = dieOrder.map(id => {
        const cnt = Number(rl.counts?.[id]) || 0;
        if (!cnt) return '';
        const def = D.GENESYS_DICE[id];
        return `<span class="live-res-chip">${dieSvg(dieIconMap[id], def?.name || id)} ${cnt}× ${esc(def?.name || id)}</span>`;
      }).filter(Boolean).join('');
      const rerollSet = new Set(Array.isArray(rl.rerolledIndices) ? rl.rerolledIndices : []);
      const res = rl.lastResult;
      const rolledHtml = res ? `
        ${rl.maxRerolls > 0 ? `<div class="olp-bar" style="font-size:10px;"><strong>↻ One Last Push</strong> (${esc(rl.olpNames || '')}) — Rerolls: <strong>${rl.rerollsUsed || 0}/${rl.maxRerolls}</strong> · Strain: <strong>${(rl.rerollsUsed || 0) * 2}</strong></div>` : ''}
        <div class="rolled-tray">
          ${(res.rolled || []).map((r, idx) => {
            const def = D.GENESYS_DICE[r.dieId];
            const isRe = rerollSet.has(idx);
            return `<span class="rolled-die-badge ${isRe ? 'rerolled' : ''}" style="--d-color:${def?.color || '#94A3B8'};">${dieSvg(dieIconMap[r.dieId])}<span>${esc(r.face?.label || '')}${isRe ? ' ↻' : ''}</span></span>`;
          }).join('')}
        </div>
        <div class="net-summary-bar ${res.succeeded ? 'win' : 'lose'}">
          <div>
            <div style="font-size:9.5px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-muted);font-weight:700;">Net Result — ${res.succeeded ? 'Success' : 'Failure'}${res.source === 'rpgsessions' ? `<span class="rpgs-roll-origin-pill">RPG Sessions</span>` : ''}</div>
            <div class="flex-row wrap" style="margin-top:3px;">${formatNetResultBadges(res)}</div>
            ${res.rpgsResultText ? `<div class="muted" style="font-size:9.2px;margin-top:2px;">${esc(res.rpgsResultText)}</div>` : ''}
          </div>
          <div class="muted mono" style="font-size:9.5px;text-align:right;">Raw: ${res.raw?.s || 0}S ${res.raw?.tr || 0}Tr / ${res.raw?.f || 0}F ${res.raw?.de || 0}De<br/>${res.raw?.a || 0}A / ${res.raw?.t || 0}T</div>
        </div>` : `<div class="info-callout">GM is preparing the dice pool — waiting for the roll...</div>`;

      stageContent = `
        <div class="info-callout" style="padding:6px 8px;">
          <strong>${esc(rl.title || 'Mass Combat Roller')}</strong>
          <span class="muted" style="font-size:9.8px;">${esc(rl.contextLabel || '')}</span>
        </div>
        <div class="live-res-chip-list">${diceIcons || '<span class="muted">No dice added yet.</span>'}</div>
        ${rl.manual && (rl.manual.s || rl.manual.a || rl.manual.tr || rl.manual.f || rl.manual.t || rl.manual.de) ? `
          <div class="muted mono" style="font-size:9.5px;">Manual: +${rl.manual.s || 0}S +${rl.manual.a || 0}A +${rl.manual.tr || 0}Tr / +${rl.manual.f || 0}F +${rl.manual.t || 0}T +${rl.manual.de || 0}De</div>` : ''}
        ${rolledHtml}
      `;
    } else if (lr.stage === 'casualties' && lr.casualties) {
      const ca = lr.casualties;
      const clHtml = (ca.spendChecklist || []).length
        ? `<div class="spend-checklist">${ca.spendChecklist.map(it => `<span class="spend-check-item ${it.type} ${it.spent ? 'spent' : ''}">${it.spent ? '☑' : '☐'} ${esc(it.label)}</span>`).join('')}</div>`
        : '';
      const activeSugs = (ca.suggestions || []).filter(s => s.active);
      stageContent = `
        ${(ca.summaryLines || []).length ? `<div class="info-callout" style="padding:6px 8px;">${ca.summaryLines.map(l => `<div style="font-size:10.5px;">${l}</div>`).join('')}</div>` : ''}
        ${ca.crisisInitiated ? `<div class="crisis-trigger-card active" style="padding:6px 8px;"><div class="crisis-trigger-kicker">⚡ CRISIS POINT INITIATED (${esc(D.FACTIONS[ca.crisisInitiatedBy]?.short || ca.crisisInitiatedBy)})</div></div>` : ''}
        ${clHtml ? `<div><div class="form-label" style="margin-bottom:3px;">Spend Checklist</div>${clHtml}</div>` : ''}
        ${activeSugs.length ? `<div class="live-res-chip-list">${activeSugs.map(s => `<span class="live-res-chip selected">${s.isEnemy ? 'Enemy: ' : ''}${s.text.replace(/<[^>]+>/g, '')}</span>`).join('')}</div>` : ''}
        ${ca.surgeon?.applied ? `<div class="live-res-chip boost">🩺 Surgeon Commander: -1 Allied Loss applied</div>` : ''}
        ${ca.spentCapture ? `<div class="live-res-chip selected">★ Triumph spent for +1 Sector Capture</div>` : ''}
        ${(ca.carryoverQueued || []).length ? `<div><div class="form-label" style="margin-bottom:2px;">Queued Next-Phase Effects</div><div class="live-res-chip-list">${ca.carryoverQueued.map(c => `<span class="live-res-chip boost">${esc(c)}</span>`).join('')}</div></div>` : ''}
        <div class="info-callout warn" style="padding:5px 8px;">
          <strong>Suggested Losses:</strong>
          <div class="flex-row wrap" style="gap:10px;font-size:10.5px;">
            ${ca.suggested?.allied !== undefined ? `<span>Allied: <strong>-${ca.suggested.allied}</strong></span>` : ''}
            ${ca.suggested?.mahact !== undefined ? `<span>Mahact: <strong>-${ca.suggested.mahact}</strong></span>` : ''}
            ${ca.suggested?.vuilraith !== undefined ? `<span>Vuil'raith: <strong>-${ca.suggested.vuilraith}</strong></span>` : ''}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          ${(ca.fleets || []).map(f => `
            <div class="live-res-fleet-row ${esc(f.faction)}">
              <span><strong>${esc(f.name)}</strong> <span class="muted mono" style="font-size:9.3px;">(${esc(f.sector)})</span></span>
              <span class="mono">SZ ${f.currentSize} → <strong style="color:${f.delta < 0 ? '#FCA5A5' : (f.delta > 0 ? '#86EFAC' : '#F8FAFC')};">${f.nextSize}</strong> ${f.delta ? `(${f.delta > 0 ? `+${f.delta}` : f.delta})` : ''}</span>
            </div>`).join('')}
        </div>
      `;
    } else {
      const poolsHtml = (lr.pools || []).map(p => `
        <div class="live-res-mini-pool ${esc(p.faction)}">
          <div class="flex-between">
            <strong>${esc(p.label)}</strong>
            <span class="mono muted" style="font-size:9.5px;">${p.combinedSize}sz / ${p.weightedAvgQuality}q</span>
          </div>
          <div class="flex-between wrap" style="gap:4px;">
            <span class="dice-icons">${renderDicePoolHtml(p.yellow, p.green, p.setback, p.isEnemy, p.boost)}</span>
            <span class="muted" style="font-size:9.2px;">${esc(p.fleetsSummary || '')}</span>
          </div>
          ${(p.tags || []).length ? `<div class="live-res-chip-list">${p.tags.map(t => `<span class="live-res-chip ${esc(t.cls || '')}">${esc(t.text)}</span>`).join('')}</div>` : ''}
        </div>`).join('');

      const clHtml = (lr.spendChecklist || []).length
        ? `<div class="spend-checklist">${lr.spendChecklist.map(it => `<span class="spend-check-item ${it.type} ${it.spent ? 'spent' : ''}">${it.spent ? '☑' : '☐'} ${esc(it.label)}</span>`).join('')}</div>`
        : '';

      stageContent = `
        <div class="info-callout" style="padding:6px 8px;">
          <strong>Phase ${lr.phaseNum} — ${esc(lr.regionId)}: ${esc(lr.regionName || '')}</strong>
          <span class="muted" style="font-size:9.8px;">GM is walking through this region · ${lr.stepType === 'contested' ? 'Contested' : 'Unopposed'}</span>
        </div>
        ${(lr.carryover || []).length ? `<div class="live-res-chip-list">${lr.carryover.map(c => `<span class="live-res-chip selected">Carryover: ${esc(c)}</span>`).join('')}</div>` : ''}
        ${(lr.conditions || []).length ? `<div class="live-res-chip-list">${lr.conditions.map(c => `<span class="live-res-chip ${esc(c.cls)}">${esc(c.label)}</span>`).join('')}</div>` : ''}
        ${poolsHtml || '<div class="muted" style="font-size:10px;">No active fleets stationed here.</div>'}
        ${(lr.pcs || []).length || (lr.visibleNems || []).length ? `
          <div class="live-res-chip-list">
            ${(lr.pcs || []).map(p => `<span class="live-res-chip boost">${esc(p.name)} (L${p.leadershipRanks})${p.leading ? ' ★Lead' : ''}</span>`).join('')}
            ${(lr.visibleNems || []).map(n => `<span class="live-res-chip setback">${esc(n.name)} (L${n.leadershipRanks})${n.leading ? ' ★Lead' : ''}</span>`).join('')}
          </div>` : ''}
        ${lr.crisisPoint ? `<div class="crisis-trigger-card active" style="padding:6px 8px;"><div class="crisis-trigger-kicker">⚡ CRISIS POINT DECLARED${lr.seizeMomentUsed ? ' (SEIZE THE MOMENT)' : ''}</div><span style="font-size:10px;color:#FEF3C7;">Fallback sectors below only apply if the Crisis fails.</span></div>` : ''}
        ${(lr.summaryLines || []).length ? `<div class="info-callout" style="padding:6px 8px;border-color:rgba(232,199,123,0.45);">${lr.summaryLines.map(l => `<div style="font-size:10.2px;">${l}</div>`).join('')}${lr.lastResultBadges ? `<div class="flex-row wrap" style="margin-top:3px;gap:4px;">${lr.lastResultBadges}</div>` : ''}</div>` : ''}
        ${clHtml}
        <div>
          <div class="form-label" style="margin-bottom:3px;">${lr.crisisPoint ? 'Fallback Sectors' : 'Selected Sectors to Flip'} → <strong>${esc(D.FACTIONS[lr.winner]?.short || lr.winner || '')}</strong></div>
          <div class="live-res-chip-list">
            ${(lr.selectedSectors || []).length
              ? lr.selectedSectors.map(sid => `<span class="live-res-chip selected">${esc(sid)}</span>`).join('')
              : '<span class="muted" style="font-size:10px;">None selected yet</span>'}
          </div>
        </div>
      `;
    }

    return `
      <div class="phase-step-bar">${stepBar}</div>
      <span class="live-res-stage-pill ${esc(lr.stage || 'wizard')}">${stageLabel}</span>
      ${stageContent}
    `;
  }

  function syncLiveResolutionPopout(lr) {
    if (!liveResPopoutWin || liveResPopoutWin.closed) {
      liveResPopoutWin = null;
      return;
    }
    const root = liveResPopoutWin.document.getElementById('popout-root');
    if (!root) return;
    root.innerHTML = lr
      ? buildLiveResolutionSpectatorInnerHtml(lr)
      : `<div class="info-callout" style="margin:12px;"><strong>Phase Resolution Ended</strong><span class="muted">You can close this window or leave it open for the next phase.</span></div>`;
  }

  function openLiveResolutionPopout() {
    const win = window.open('', 'bellum_live_res_spectator', 'width=560,height=780,resizable=yes,scrollbars=yes');
    if (!win) {
      toast('Popup blocked — allow popups for this site to use Pop Out.', 'warn');
      return;
    }
    liveResPopoutWin = win;
    const styleHref = new URL('styles.css', window.location.href).href;
    win.document.open();
    win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Live Phase Resolution — Bellum Gloriosum</title>
  <link rel="stylesheet" href="${esc(styleHref)}" />
  <style>body{margin:0;padding:12px;background:#090E1A;color:#F1F5F9;display:flex;flex-direction:column;gap:8px;min-height:100vh;}</style>
</head>
<body>
  <div class="live-res-header" style="border-radius:8px;border:1px solid rgba(232,199,123,0.45);">
    <span class="live-res-title">⚡ Live Phase Resolution</span>
    <span class="muted mono" style="font-size:9.5px;">Spectator Window</span>
  </div>
  <div id="popout-root" style="display:flex;flex-direction:column;gap:8px;"></div>
</body>
</html>`);
    win.document.close();
    win.focus();
    setTimeout(() => syncLiveResolutionPopout(remoteLiveResolution), 80);
  }

  function renderLiveResolutionSpectator() {
    const drawer = el('live-res-drawer');
    if (!drawer) return;
    if (!remoteLiveResolution || isGM()) {
      drawer.classList.add('hidden');
      return;
    }
    const lr = remoteLiveResolution;
    drawer.classList.remove('hidden');
    drawer.classList.toggle('minimized', liveResMinimized);
    drawer.innerHTML = `
      <div class="live-res-header">
        <span class="live-res-title">⚡ Live Resolution · ${esc(lr.regionId || '')}</span>
        <div class="flex-row" style="gap:4px;">
          <button type="button" class="btn btn-xs ${liveResFollowMap ? 'btn-cyan' : ''}" id="lr-follow-btn" title="Highlight the GM's active region and selected sectors on your map">Map: ${liveResFollowMap ? 'Follow' : 'Free'}</button>
          <button type="button" class="btn btn-xs" id="lr-popout-btn" title="Open Live Resolution in a separate window">Pop Out ↗</button>
          <button type="button" class="btn btn-xs" id="lr-min-btn" title="${liveResMinimized ? 'Expand' : 'Minimize'}">${liveResMinimized ? '▲' : '—'}</button>
        </div>
      </div>
      <div class="live-res-body">${buildLiveResolutionSpectatorInnerHtml(lr)}</div>
    `;
    drawer.querySelector('#lr-follow-btn').addEventListener('click', () => {
      liveResFollowMap = !liveResFollowMap;
      if (liveResFollowMap && remoteLiveResolution) {
        highlightedRegionSectors = new Set(remoteLiveResolution.regionSectors || []);
        highlightedSectors = new Set(remoteLiveResolution.selectedSectors || []);
      } else {
        highlightedRegionSectors = new Set();
        highlightedSectors = new Set();
      }
      renderHexMap();
      renderLiveResolutionSpectator();
    });
    drawer.querySelector('#lr-popout-btn').addEventListener('click', openLiveResolutionPopout);
    drawer.querySelector('#lr-min-btn').addEventListener('click', () => {
      liveResMinimized = !liveResMinimized;
      renderLiveResolutionSpectator();
    });
    syncLiveResolutionPopout(lr);
  }

  function openMultiplayerModal() {
    if (!window.BELLUM_SYNC) return;
    const gmAuth = hasGmAuthority();

    function renderSyncModal(body) {
      const st = window.BELLUM_SYNC.getStatus();
      const links = window.BELLUM_SYNC.buildShareLinks();
      const presenceHtml = st.presence.length
        ? `<div class="sync-presence-list">${st.presence.map(p => `<span class="sync-presence-pill ${p.role}">${p.role === 'gm' ? '★' : '●'} ${esc(p.label)}${p.isMe ? ' (you)' : ''}</span>`).join('')}</div>`
        : '<div class="muted" style="font-size:10.5px;">Not connected to a live room yet.</div>';

      if (!gmAuth) {
        body.innerHTML = `
          <div class="info-callout">
            <strong>Connected as Player (Read + Allied/PC Edits)</strong>
            <span>Room: <strong class="mono">${esc(st.roomId)}</strong> · Transport: <strong>${esc(st.transport)}</strong></span>
            ${st.error ? `<span style="color:#FCA5A5;font-size:10.5px;">${esc(st.error)}</span>` : ''}
          </div>
          <div class="form-field">
            <label class="form-label" for="sync-display-name">Your Display Name</label>
            <div class="flex-row" style="gap:6px;">
              <input id="sync-display-name" class="form-input" value="${esc(st.displayLabel)}" placeholder="e.g., Alex (Ssai)" />
              <button type="button" class="btn btn-sm btn-cyan" id="sync-save-name">Save</button>
            </div>
          </div>
          <div class="form-field">
            <label class="form-label">Online Participants (${st.presence.length})</label>
            ${presenceHtml}
          </div>
        `;
        body.querySelector('#sync-save-name').addEventListener('click', () => {
          window.BELLUM_SYNC.setDisplayLabel(body.querySelector('#sync-display-name').value);
          toast('Display name updated.', 'cyan');
          renderSyncModal(body);
        });
        return;
      }

      const isLive = st.transport !== 'none';
      const activePlayerLink = st.transport === 'localtest' ? links.localTestPlayerUrl : links.playerUrl;
      body.innerHTML = `
        <div class="info-callout ${st.connected ? '' : 'warn'}">
          <strong>${st.transport === 'firebase' ? (st.connected ? '🟢 Live on Firebase Realtime DB' : 'Connecting to Firebase...') : st.transport === 'localtest' ? '🔵 Local Multi-Tab Test Active' : '⚪ Solo (Local Browser Storage)'}</strong>
          <span>Room: <strong class="mono">${esc(st.roomId)}</strong> · Players get Player View; GM keeps the GM/Player preview toggle.</span>
          ${st.error ? `<span style="color:#FCA5A5;font-size:10.5px;">${esc(st.error)}</span>` : ''}
        </div>

        <div class="form-field">
          <label class="form-label">Online Participants (${st.presence.length})</label>
          ${presenceHtml}
        </div>

        <div class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="sync-db-url">Firebase Realtime Database URL</label>
            <input id="sync-db-url" class="form-input mono" value="${esc(st.databaseURL || '')}" placeholder="https://your-project-default-rtdb.firebaseio.com" />
          </div>
          <div class="form-field">
            <label class="form-label" for="sync-room-id">Room ID (Private)</label>
            <div class="flex-row" style="gap:4px;">
              <input id="sync-room-id" class="form-input mono" value="${esc(st.roomId)}" placeholder="bellum-xxxx-xxxx-xxxx" />
              <button type="button" class="btn btn-xs" id="sync-gen-room" title="Generate private unguessable Room ID">Rand</button>
            </div>
          </div>
          <div class="form-field">
            <label class="form-label" for="sync-gm-key">GM Passphrase (Secret)</label>
            <div class="flex-row" style="gap:4px;">
              <input id="sync-gm-key" class="form-input mono" value="${esc(st.gmKey || '')}" placeholder="Leave blank or generate" />
              <button type="button" class="btn btn-xs" id="sync-gen-key" title="Generate random passphrase">Gen</button>
            </div>
          </div>
          <div class="form-field full">
            <label class="form-label" for="sync-display-name">Your Display Name</label>
            <input id="sync-display-name" class="form-input" value="${esc(st.displayLabel)}" placeholder="GM" />
          </div>
        </div>

        <div class="flex-row wrap" style="gap:6px;">
          <button type="button" class="btn btn-sm btn-gold" id="sync-connect-fb">Connect to Firebase &amp; Sync</button>
          <button type="button" class="btn btn-sm btn-cyan" id="sync-local-test">Test Locally (Open Player Tab)</button>
          ${st.transport === 'firebase' && st.connected ? `<button type="button" class="btn btn-sm" id="sync-push-full">Push My State to Room</button>` : ''}
          ${isLive ? `<button type="button" class="btn btn-sm btn-danger" id="sync-disconnect">Disconnect (Solo)</button>` : ''}
        </div>

        <div class="form-field" style="padding-top:6px;border-top:1px solid var(--border-subtle);">
          <label class="form-label">Player Link (safe to share on Discord)</label>
          <div class="live-res-link-box">
            <input class="form-input" readonly value="${esc(activePlayerLink)}" id="sync-player-link" />
            <button type="button" class="btn btn-xs btn-cyan" data-copy-link="sync-player-link">Copy</button>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" style="color:#FDE68A;">GM Link (keep private!)</label>
          <div class="live-res-link-box">
            <input class="form-input" readonly value="${esc(st.transport === 'localtest' ? links.localTestGmUrl : links.gmUrl)}" id="sync-gm-link" />
            <button type="button" class="btn btn-xs btn-gold" data-copy-link="sync-gm-link">Copy</button>
          </div>
        </div>
        <div class="muted" style="font-size:10px;">
          Need a free Firebase database? See <strong>FIREBASE_SETUP.md</strong> (~10–15 min one-time setup, \$0/mo). Use <strong>Test Locally</strong> right now to preview GM + Player + Live Phase Resolution across two browser tabs with zero setup.
        </div>
        ${(() => {
          if (!window.BELLUM_RPGS) return '';
          const rs = window.BELLUM_RPGS.getStatus();
          const rl = rs.rateLimit || {};
          const pillCls = rs.connected ? (rs.throttled ? 'throttled' : 'connected') : (rs.error ? 'error' : '');
          const pillText = rs.connected
            ? (rs.throttled ? 'Throttled' : `Connected${rs.gameName ? `: ${rs.gameName}` : ''}`)
            : (rs.error ? 'Error' : 'Off');
          const resetSec = rl.resetAt ? Math.max(0, Math.ceil((rl.resetAt - Date.now()) / 1000)) : null;
          const quotaText = rl.limit != null && rl.remaining != null
            ? `Quota: ${rl.remaining}/${rl.limit}${resetSec != null ? ` (resets in ${resetSec}s)` : ''}`
            : '';
          const lastSyncText = rs.lastSyncAt ? `Last sync: ${new Date(rs.lastSyncAt).toLocaleTimeString()}` : '';
          const acctText = rs.me
            ? `@${rs.me.username || rs.me.email || 'token'} (${(rs.me.scopes || []).join(', ') || 'unknown'})`
            : '';
          const infoParts = [acctText, quotaText, lastSyncText].filter(Boolean);
          const games = Array.isArray(rs.cachedGames) ? rs.cachedGames : [];
          const hasSavedInList = games.some(g => g.id === rs.gameId);
          const gameOptsHtml = [
            `<option value="">— Select a table or paste UUID below —</option>`,
            ...(!hasSavedInList && rs.gameId ? [`<option value="${esc(rs.gameId)}" selected>${esc(rs.gameName ? `${rs.gameName} (${rs.gameId.slice(0, 8)}…)` : rs.gameId)}</option>`] : []),
            ...games.map(g => `<option value="${esc(g.id)}" ${g.id === rs.gameId ? 'selected' : ''}>${esc(g.name)}${g.isGameMaster ? ' ★GM' : ''}</option>`)
          ].join('');
          const channels = Array.isArray(rs.cachedChannels) ? rs.cachedChannels : [];
          const hasChanInList = channels.some(ch => ch.id === rs.channelId);
          const chanOptsHtml = [
            `<option value="">General (Default)</option>`,
            ...(!hasChanInList && rs.channelId ? [`<option value="${esc(rs.channelId)}" selected>${esc(rs.channelName || rs.channelId.slice(0, 8))}</option>`] : []),
            ...channels.map(ch => `<option value="${esc(ch.id)}" ${ch.id === rs.channelId ? 'selected' : ''}>${esc(ch.name)}</option>`)
          ].join('');
          const openAttr = (rs.connected || rs.error || rs.proxyUrl || rs.token) ? 'open' : '';
          return `
            <details class="rpgs-details" id="rpgs-details" ${openAttr}>
              <summary class="rpgs-summary">
                <span class="rpgs-summary-label">RPG Sessions Integration</span>
                <span class="rpgs-status-pill ${pillCls}">${esc(pillText)}</span>
              </summary>
              <div class="rpgs-body">
                ${(infoParts.length || rs.error) ? `
                  <div class="info-callout ${rs.error ? 'warn' : ''}" style="padding:6px 8px;">
                    ${infoParts.length ? `<span class="mono" style="font-size:10px;">${esc(infoParts.join(' · '))}</span>` : ''}
                    ${rs.error ? `<span style="color:#FCA5A5;font-size:10.2px;">${esc(rs.error)}</span>` : ''}
                  </div>` : ''}
                <div class="form-grid">
                  <div class="form-field full">
                    <label class="form-label" for="rpgs-proxy-url">CORS Proxy URL (Cloudflare Worker)</label>
                    <input id="rpgs-proxy-url" class="form-input mono" value="${esc(rs.proxyUrl || '')}" placeholder="https://your-worker.workers.dev (blank = direct)" />
                  </div>
                  <div class="form-field full">
                    <label class="form-label" for="rpgs-token">RPG Sessions API Token (GM Browser Only)</label>
                    <div class="flex-row" style="gap:4px;">
                      <input id="rpgs-token" type="password" class="form-input mono" value="${esc(rs.token || '')}" placeholder="rpgs_live_..." autocomplete="off" />
                      <button type="button" class="btn btn-xs" id="rpgs-toggle-token">Show</button>
                    </div>
                  </div>
                  <div class="form-field full">
                    <label class="form-label" for="rpgs-game-select">Table / Game</label>
                    <div class="flex-row" style="gap:4px;">
                      <select id="rpgs-game-select" class="form-input" style="flex:1;">${gameOptsHtml}</select>
                      <button type="button" class="btn btn-xs btn-cyan" id="rpgs-load-games">Load Tables</button>
                    </div>
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="rpgs-game-id">Game UUID (auto-filled)</label>
                    <input id="rpgs-game-id" class="form-input mono" value="${esc(rs.gameId || '')}" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="rpgs-poll-sec">Poll Interval (Adventurer-safe)</label>
                    <select id="rpgs-poll-sec" class="form-input">
                      ${[[5, 'Every 5s'], [10, 'Every 10s (Recommended)'], [15, 'Every 15s'], [30, 'Every 30s'], [0, 'Manual only']].map(([v, label]) =>
                        `<option value="${v}" ${Number(rs.pollIntervalSec) === v ? 'selected' : ''}>${label}</option>`
                      ).join('')}
                    </select>
                  </div>
                  ${rs.connected ? `
                    <div class="form-field full">
                      <label class="form-label" for="rpgs-channel-select">Chat &amp; Roll Channel</label>
                      <div class="flex-row" style="gap:4px;">
                        <select id="rpgs-channel-select" class="form-input" style="flex:1;">${chanOptsHtml}</select>
                        <button type="button" class="btn btn-xs" id="rpgs-refresh-meta" title="Refresh channels &amp; character roster from RPG Sessions">↻</button>
                      </div>
                    </div>` : ''}
                </div>
                <div class="rpgs-opt-list">
                  <label class="rpgs-opt-item"><input type="checkbox" id="rpgs-opt-roll" ${rs.rollInRpgs !== false ? 'checked' : ''} /><span>Roll Mass Combat &amp; Dice in RPG Sessions by default</span></label>
                  <label class="rpgs-opt-item"><input type="checkbox" id="rpgs-opt-autopost" ${rs.autoPostChat !== false ? 'checked' : ''} /><span>Auto-post Phase Summaries &amp; Crisis Points to RPG Sessions chat</span></label>
                  <label class="rpgs-opt-item"><input type="checkbox" id="rpgs-opt-autosync" ${rs.autoSyncSheets !== false ? 'checked' : ''} /><span>Auto-sync linked PC/Nemesis sheets on connect</span></label>
                </div>
                <div class="flex-row wrap" style="gap:6px;">
                  <button type="button" class="btn btn-sm btn-gold" id="rpgs-connect">Connect &amp; Pull Story Points</button>
                  ${rs.connected ? `<button type="button" class="btn btn-sm btn-cyan" id="rpgs-sync-now">Sync Now ↻</button>` : ''}
                  ${rs.connected ? `<button type="button" class="btn btn-sm btn-cyan" id="rpgs-sync-sheets">Sync Linked Sheets ↻</button>` : ''}
                  ${rs.connected ? `<button type="button" class="btn btn-sm btn-danger" id="rpgs-disconnect">Disconnect</button>` : ''}
                </div>
                <div class="muted" style="font-size:9.8px;">
                  Need the ~5 min free proxy? See <strong>RPGSESSIONS_SETUP.md</strong>. Your token stays strictly in this browser's localStorage — never sent to Firebase or Players. Hidden Fog-of-War Nemeses are always redacted from public chat posts.
                </div>
              </div>
            </details>
          `;
        })()}
      `;

      const randomToken = (len) => {
        const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
        let out = '';
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
          const buf = new Uint32Array(len);
          window.crypto.getRandomValues(buf);
          for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
        } else {
          for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
        }
        return out;
      };

      body.querySelector('#sync-gen-room').addEventListener('click', () => {
        const tok = randomToken(12);
        body.querySelector('#sync-room-id').value = `bellum-${tok.slice(0, 4)}-${tok.slice(4, 8)}-${tok.slice(8, 12)}`;
      });

      body.querySelector('#sync-gen-key').addEventListener('click', () => {
        body.querySelector('#sync-gm-key').value = randomToken(16);
      });

      body.querySelectorAll('[data-copy-link]').forEach(btn => {
        btn.addEventListener('click', () => {
          const inp = body.querySelector(`#${btn.dataset.copyLink}`);
          if (!inp) return;
          inp.select();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(inp.value).then(() => toast('Link copied!', 'cyan')).catch(() => toast('Select and press Ctrl+C to copy.', 'warn'));
          } else {
            toast('Selected — press Ctrl+C to copy.', 'cyan');
          }
        });
      });

      body.querySelector('#sync-connect-fb').addEventListener('click', async () => {
        const dbUrl = body.querySelector('#sync-db-url').value.trim();
        const rId = body.querySelector('#sync-room-id').value.trim() || 'bellum-gloriosum';
        const gKey = body.querySelector('#sync-gm-key').value.trim();
        const lbl = body.querySelector('#sync-display-name').value.trim() || 'GM';
        const res = await window.BELLUM_SYNC.connect({
          transport: 'firebase',
          databaseURL: dbUrl,
          roomId: rId,
          gmKey: gKey,
          role: 'gm',
          displayLabel: lbl,
          seedIfEmpty: true
        });
        if (res?.ok) {
          sessionRole = res.role;
          toast(res.role === 'gm'
            ? (res.roomHasData ? `Connected to room "${res.roomId}"!` : `Created & seeded room "${res.roomId}"!`)
            : 'Connected in Player View (passphrase mismatch).', res.role === 'gm' ? 'cyan' : 'warn');
          renderAll();
        } else {
          toast(res?.error || 'Connection failed.', 'warn');
        }
        renderSyncModal(body);
      });

      body.querySelector('#sync-local-test').addEventListener('click', async () => {
        const rId = body.querySelector('#sync-room-id').value.trim() || 'bellum-gloriosum';
        const lbl = body.querySelector('#sync-display-name').value.trim() || 'GM';
        await window.BELLUM_SYNC.connect({ transport: 'localtest', roomId: rId, role: 'gm', displayLabel: lbl });
        sessionRole = 'gm';
        window.BELLUM_SYNC.pushFullState(state);
        const testLinks = window.BELLUM_SYNC.buildShareLinks();
        window.open(testLinks.localTestPlayerUrl, '_blank');
        toast('Local Test active! Opened a synced Player tab.', 'cyan');
        renderAll();
        renderSyncModal(body);
      });

      const pushBtn = body.querySelector('#sync-push-full');
      if (pushBtn) {
        pushBtn.addEventListener('click', () => {
          window.BELLUM_SYNC.pushFullState(state);
          toast('Pushed full campaign state to room.', 'gold');
        });
      }
      const discBtn = body.querySelector('#sync-disconnect');
      if (discBtn) {
        discBtn.addEventListener('click', () => {
          window.BELLUM_SYNC.disconnect();
          sessionRole = 'gm';
          toast('Disconnected — back in Solo (Local) mode.', 'warn');
          renderAll();
          renderSyncModal(body);
        });
      }

      // RPG Sessions Story Point Sync handlers
      if (window.BELLUM_RPGS) {
        const rpgsProxyEl = body.querySelector('#rpgs-proxy-url');
        const rpgsTokenEl = body.querySelector('#rpgs-token');
        const rpgsToggleTok = body.querySelector('#rpgs-toggle-token');
        const rpgsSelEl = body.querySelector('#rpgs-game-select');
        const rpgsIdEl = body.querySelector('#rpgs-game-id');
        const rpgsPollEl = body.querySelector('#rpgs-poll-sec');
        const rpgsLoadBtn = body.querySelector('#rpgs-load-games');
        const rpgsConnectBtn = body.querySelector('#rpgs-connect');
        const rpgsSyncNowBtn = body.querySelector('#rpgs-sync-now');
        const rpgsDiscBtn = body.querySelector('#rpgs-disconnect');

        const persistRpgsFields = () => {
          const gId = rpgsIdEl ? rpgsIdEl.value.trim() : '';
          const games = window.BELLUM_RPGS.getStatus().cachedGames || [];
          const found = games.find(g => g.id === gId);
          window.BELLUM_RPGS.savePartialConfig({
            proxyUrl: rpgsProxyEl ? rpgsProxyEl.value.trim() : '',
            token: rpgsTokenEl ? rpgsTokenEl.value.trim() : '',
            gameId: gId,
            gameName: found ? found.name : (window.BELLUM_RPGS.getConfig().gameId === gId ? window.BELLUM_RPGS.getConfig().gameName : ''),
            pollIntervalSec: rpgsPollEl ? Number(rpgsPollEl.value) : 10
          });
        };

        if (rpgsToggleTok && rpgsTokenEl) {
          rpgsToggleTok.addEventListener('click', () => {
            const hide = rpgsTokenEl.type === 'text';
            rpgsTokenEl.type = hide ? 'password' : 'text';
            rpgsToggleTok.textContent = hide ? 'Show' : 'Hide';
          });
        }
        if (rpgsSelEl && rpgsIdEl) {
          rpgsSelEl.addEventListener('change', () => {
            if (rpgsSelEl.value) rpgsIdEl.value = rpgsSelEl.value;
            persistRpgsFields();
          });
        }
        if (rpgsIdEl && rpgsSelEl) {
          rpgsIdEl.addEventListener('input', () => {
            const v = rpgsIdEl.value.trim();
            if ([...rpgsSelEl.options].some(o => o.value === v)) rpgsSelEl.value = v;
            else rpgsSelEl.value = '';
          });
        }
        if (rpgsPollEl) {
          rpgsPollEl.addEventListener('change', () => persistRpgsFields());
        }
        if (rpgsLoadBtn) {
          rpgsLoadBtn.addEventListener('click', async () => {
            persistRpgsFields();
            rpgsLoadBtn.disabled = true;
            rpgsLoadBtn.textContent = 'Loading...';
            const res = await window.BELLUM_RPGS.fetchAccountAndGames({
              proxyUrl: rpgsProxyEl.value.trim(),
              token: rpgsTokenEl.value.trim()
            });
            if (res.ok) {
              if (!rpgsIdEl.value.trim() && res.games.length === 1) {
                window.BELLUM_RPGS.savePartialConfig({ gameId: res.games[0].id, gameName: res.games[0].name });
              }
              toast(`Loaded ${res.games.length} active table${res.games.length === 1 ? '' : 's'} from RPG Sessions.`, res.warning ? 'warn' : 'cyan');
            } else {
              toast(res.error || 'Could not load RPG Sessions tables.', 'warn');
            }
            renderSyncModal(body);
          });
        }
        if (rpgsConnectBtn) {
          rpgsConnectBtn.addEventListener('click', async () => {
            const gId = rpgsIdEl.value.trim();
            const games = window.BELLUM_RPGS.getStatus().cachedGames || [];
            const found = games.find(g => g.id === gId);
            rpgsConnectBtn.disabled = true;
            rpgsConnectBtn.textContent = 'Connecting...';
            const res = await window.BELLUM_RPGS.connect({
              proxyUrl: rpgsProxyEl.value.trim(),
              token: rpgsTokenEl.value.trim(),
              gameId: gId,
              gameName: found ? found.name : (window.BELLUM_RPGS.getConfig().gameId === gId ? window.BELLUM_RPGS.getConfig().gameName : ''),
              pollIntervalSec: Number(rpgsPollEl.value)
            });
            if (res.ok) {
              toast(`RPG Sessions connected! Story Points set to Players: ${res.pool.lightSide} · GM: ${res.pool.darkSide}.`, 'cyan');
            } else {
              toast(res.error || 'Could not connect to RPG Sessions.', 'warn');
            }
            renderStoryPoints();
            renderSyncModal(body);
          });
        }
        if (rpgsSyncNowBtn) {
          rpgsSyncNowBtn.addEventListener('click', async () => {
            rpgsSyncNowBtn.disabled = true;
            const res = await window.BELLUM_RPGS.pollOnce({ force: true });
            if (res.ok) {
              toast(res.changed ? 'Pulled latest Story Points from RPG Sessions.' : 'Story Points already in sync with RPG Sessions.', 'cyan');
            } else if (!res.skipped) {
              toast(res.error || 'Sync failed.', 'warn');
            }
            renderStoryPoints();
            renderSyncModal(body);
          });
        }
        if (rpgsDiscBtn) {
          rpgsDiscBtn.addEventListener('click', () => {
            window.BELLUM_RPGS.disconnect({ clearAutoConnect: true });
            toast('Disconnected RPG Sessions integration.', 'warn');
            renderStoryPoints();
            renderSyncModal(body);
          });
        }
        const rpgsChanSel = body.querySelector('#rpgs-channel-select');
        if (rpgsChanSel) {
          rpgsChanSel.addEventListener('change', () => {
            const chans = window.BELLUM_RPGS.getStatus().cachedChannels || [];
            const found = chans.find(ch => ch.id === rpgsChanSel.value);
            window.BELLUM_RPGS.savePartialConfig({
              channelId: rpgsChanSel.value,
              channelName: found ? found.name : ''
            });
          });
        }
        const rpgsRefreshMetaBtn = body.querySelector('#rpgs-refresh-meta');
        if (rpgsRefreshMetaBtn) {
          rpgsRefreshMetaBtn.addEventListener('click', async () => {
            rpgsRefreshMetaBtn.disabled = true;
            const [chRes, rRes] = await Promise.all([
              window.BELLUM_RPGS.fetchChannels(),
              window.BELLUM_RPGS.fetchRoster()
            ]);
            if (chRes.ok && rRes.ok) {
              toast(`Refreshed ${chRes.channels.length} channel(s) & ${rRes.roster.length} character(s).`, 'cyan');
            } else {
              toast(chRes.error || rRes.error || 'Could not refresh RPG Sessions metadata.', 'warn');
            }
            renderSyncModal(body);
          });
        }
        const rpgsOptRoll = body.querySelector('#rpgs-opt-roll');
        if (rpgsOptRoll) rpgsOptRoll.addEventListener('change', () => window.BELLUM_RPGS.savePartialConfig({ rollInRpgs: rpgsOptRoll.checked }));
        const rpgsOptAutoPost = body.querySelector('#rpgs-opt-autopost');
        if (rpgsOptAutoPost) rpgsOptAutoPost.addEventListener('change', () => window.BELLUM_RPGS.savePartialConfig({ autoPostChat: rpgsOptAutoPost.checked }));
        const rpgsOptAutoSync = body.querySelector('#rpgs-opt-autosync');
        if (rpgsOptAutoSync) rpgsOptAutoSync.addEventListener('change', () => window.BELLUM_RPGS.savePartialConfig({ autoSyncSheets: rpgsOptAutoSync.checked }));
        const rpgsSyncSheetsBtn = body.querySelector('#rpgs-sync-sheets');
        if (rpgsSyncSheetsBtn) {
          rpgsSyncSheetsBtn.addEventListener('click', async () => {
            rpgsSyncSheetsBtn.disabled = true;
            rpgsSyncSheetsBtn.textContent = 'Syncing...';
            await syncAllLinkedCharactersFromRpgs({ quiet: false });
            renderSyncModal(body);
          });
        }
      }
    }

    openModal({
      title: gmAuth ? 'Live Multiplayer Sync & Share Links (v2.0)' : 'Live Session Connection',
      wide: true,
      bodyHtml: '',
      footerHtml: `<button type="button" class="btn btn-gold" id="modal-cancel">Close</button>`,
      onMount: body => {
        renderSyncModal(body);
        el('modal-cancel').addEventListener('click', closeModal);
      }
    });
  }

  function toast(message, variant = 'gold') {
    const container = el('toast-container');
    if (!container) return;
    const node = document.createElement('div');
    node.className = `toast ${variant}`;
    node.textContent = message;
    container.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transform = 'translateY(8px)';
      node.style.transition = 'all 0.2s ease';
      setTimeout(() => node.remove(), 220);
    }, 3400);
  }

  function addLog(entry, metaOverride = null) {
    const pInfo = getPhaseInfo(state.meta.currentDay, state.meta);
    const actor = metaOverride ? { ...getActiveLogActor(), ...metaOverride } : getActiveLogActor();
    const isHidden = Boolean(actor.isHiddenGmMove);
    state.travelLog.unshift({
      day: state.meta.currentDay,
      session: Number(state.meta.session) || 39,
      phase: pInfo.phaseNum,
      round: Number(actor.round) || 1,
      actorId: actor.actorId || 'gm',
      actorName: actor.actorName || 'GM',
      actorType: actor.actorType || 'gm',
      isHiddenGmMove: isHidden,
      redactedText: isHidden ? (metaOverride?.redactedText || 'GM took an action.') : '',
      timestamp: new Date().toISOString(),
      text: entry
    });
    if (state.travelLog.length > 1000) state.travelLog.length = 1000;
  }

  function ensureCrisisPoints() {
    if (!Array.isArray(state.crisisPoints)) state.crisisPoints = [];
    return state.crisisPoints;
  }

  function getActiveCrises() {
    return ensureCrisisPoints().filter(cp => cp && cp.status === 'active');
  }

  function getActiveCrisisForRegion(regionId) {
    return ensureCrisisPoints().find(cp => cp && cp.status === 'active' && cp.regionId === regionId) || null;
  }

  function renderCrisisPanel() {
    const panel = el('crisis-panel');
    if (!panel) return;
    const active = getActiveCrises();
    if (!active.length) {
      panel.classList.add('hidden');
      panel.innerHTML = '';
      return;
    }
    panel.classList.remove('hidden');
    const gm = isGM();
    const curVuilCap = Math.max(1, Math.min(5, Number(state.vuilraithMaxAmalgamation) || 5));

    panel.innerHTML = `
      <div class="crisis-panel-head">
        <div class="flex-row wrap" style="gap:8px;">
          <span class="crisis-bolt" aria-hidden="true">⚡</span>
          <h2 class="crisis-panel-title">CRISIS POINT${active.length > 1 ? `S (${active.length})` : ''} — ACTIVE</h2>
          <span class="crisis-block-pill">Blocks Next Phase Resolution</span>
        </div>
        <span class="muted mono" style="font-size:9.5px;">Persists across sessions until resolved by GM</span>
      </div>
      <div class="crisis-list">
        ${active.map(cp => {
          const reg = getRegion(cp.regionId);
          const regColor = reg?.color || '#EF4444';
          const regName = reg?.name || cp.regionName || cp.regionId;
          const initFac = cp.initiatedBy || 'allied';
          const initLabel = D.FACTIONS[initFac]?.name || initFac;
          const curOutcome = cp.pendingOutcome || 'succeed_region';
          const pendingSecs = Array.isArray(cp.pendingSectors) ? cp.pendingSectors : [];
          const pendingWin = cp.pendingWinner || null;
          const fallbackText = pendingSecs.length && pendingWin
            ? `${pendingSecs.join(', ')} → ${D.FACTIONS[pendingWin]?.short || pendingWin}`
            : 'No fallback sectors selected';

          const enemyFleetsAll = state.fleets.filter(f =>
            f.faction !== 'inactive' &&
            f.faction !== initFac &&
            f.size > 0
          );
          const regSet = new Set(reg ? reg.sectors : []);
          const enemyInReg = enemyFleetsAll.filter(f => regSet.has(f.sector));
          const enemyOther = enemyFleetsAll.filter(f => !regSet.has(f.sector));
          const defaultTarget = enemyInReg[0]?.id || (initFac !== 'vuilraith' ? '__vuil_amalgam__' : (enemyOther[0]?.id || ''));
          const curTarget = cp.pendingElimTarget || defaultTarget;

          return `
            <div class="crisis-card" data-crisis-id="${esc(cp.id)}">
              <div class="crisis-card-top">
                <div class="flex-row wrap" style="gap:6px;">
                  <span class="region-id-badge" style="background:${esc(regColor)};">${esc(cp.regionId)}</span>
                  <strong style="font-size:12.5px;color:#FEF3C7;">${esc(regName)}</strong>
                  <span class="crisis-meta-pill">Initiated by ${esc(initLabel)}</span>
                </div>
                <span class="mono muted" style="font-size:9.5px;">S${cp.session} · P${cp.phaseNum} · Day ${cp.day}</span>
              </div>
              <div class="crisis-fallback-note">
                <strong>If ${esc(D.FACTIONS[initFac]?.short || initFac)} FAILS (normal battle result):</strong>
                <span class="mono">${esc(fallbackText)}</span>
              </div>
              ${renderAbilityRemindersHtml(getCharsInRegion(cp.regionId, { includePcs: true, includeNemeses: true, respectFog: !isGM() }), 'crisis', 'Crisis Ability Reminders')}
              <div class="form-field" style="gap:3px;">
                <label class="form-label" style="color:#FDE68A;" for="crisis-desc-${esc(cp.id)}">Crisis Description</label>
                <textarea class="form-textarea crisis-desc-input" id="crisis-desc-${esc(cp.id)}" data-crisis-desc="${esc(cp.id)}" rows="2" placeholder="Describe the crisis event, stakes, and objectives...">${esc(cp.description || '')}</textarea>
              </div>
              ${gm ? `
                <div class="crisis-resolve-grid">
                  <div class="form-field" style="gap:3px;">
                    <label class="form-label" for="crisis-outmode-${esc(cp.id)}">Crisis Resolution</label>
                    <select class="form-select" id="crisis-outmode-${esc(cp.id)}" data-crisis-outcome-mode="${esc(cp.id)}">
                      <option value="succeed_region" ${curOutcome === 'succeed_region' ? 'selected' : ''}>${esc(D.FACTIONS[initFac]?.short || initFac)} SUCCEEDS — Take Control of ${esc(cp.regionId)}</option>
                      <option value="succeed_eliminate" ${curOutcome === 'succeed_eliminate' ? 'selected' : ''}>${esc(D.FACTIONS[initFac]?.short || initFac)} SUCCEEDS — Eliminate Enemy Fleet / -1 Amalg. Cap</option>
                      <option value="fail_normal" ${curOutcome === 'fail_normal' ? 'selected' : ''}>${esc(D.FACTIONS[initFac]?.short || initFac)} FAILS — Resolve Battle Normally</option>
                      <option value="custom" ${curOutcome === 'custom' ? 'selected' : ''}>Custom / Manual Override (no auto-change)</option>
                    </select>
                  </div>
                  <div class="form-field" style="gap:3px;">
                    <label class="form-label" for="crisis-out-${esc(cp.id)}">Outcome Note (for Logs)</label>
                    <input type="text" class="form-input" id="crisis-out-${esc(cp.id)}" data-crisis-outcome="${esc(cp.id)}" value="${esc(cp.outcomeNote || '')}" placeholder="Summary of how the crisis resolved..." />
                  </div>
                </div>
                ${curOutcome === 'succeed_eliminate' ? `
                  <div class="form-field" style="gap:3px;">
                    <label class="form-label" style="color:#FCA5A5;" for="crisis-elim-${esc(cp.id)}">Target Enemy Fleet to Eliminate (or reduce Vuil'raith Max Amalgamation)</label>
                    <select class="form-select" id="crisis-elim-${esc(cp.id)}" data-crisis-elim="${esc(cp.id)}">
                      ${enemyInReg.length ? `<optgroup label="Enemy Fleets in ${esc(cp.regionId)}">${enemyInReg.map(f => `<option value="${esc(f.id)}" ${curTarget === f.id ? 'selected' : ''}>${esc(f.name)} (${esc(D.FACTIONS[f.faction]?.short)} · ${esc(f.sector)} · SZ ${f.size}/Q ${f.quality})</option>`).join('')}</optgroup>` : ''}
                      ${initFac !== 'vuilraith' ? `<optgroup label="Vuil'raith Amalgamation"><option value="__vuil_amalgam__" ${curTarget === '__vuil_amalgam__' ? 'selected' : ''}>Vuil'raith Cabal — Decrease Max Amalgamation Dice (-1: ${curVuilCap} → ${Math.max(1, curVuilCap - 1)})</option></optgroup>` : ''}
                      ${enemyOther.length ? `<optgroup label="Other Active Enemy Fleets">${enemyOther.map(f => `<option value="${esc(f.id)}" ${curTarget === f.id ? 'selected' : ''}>${esc(f.name)} (${esc(D.FACTIONS[f.faction]?.short)} · ${esc(f.sector)} · SZ ${f.size}/Q ${f.quality})</option>`).join('')}</optgroup>` : ''}
                    </select>
                  </div>` : ''}
                <div class="crisis-resolve-foot">
                  <span class="muted" style="font-size:10px;">
                    ${curOutcome === 'succeed_region' ? `All sectors in <strong>${esc(cp.regionId)}</strong> will flip to <strong>${esc(D.FACTIONS[initFac]?.short || initFac)}</strong>.` :
                      curOutcome === 'succeed_eliminate' ? `Eliminates the chosen enemy fleet (or lowers Vuil'raith max Amalgamation cap by 1).` :
                      curOutcome === 'fail_normal' ? `Applies fallback battle result: <strong>${esc(fallbackText)}</strong>.` :
                      `No automatic territory or fleet changes will occur.`}
                  </span>
                  <div class="flex-row" style="gap:6px;">
                    ${isRpgsReady() ? `<button type="button" class="btn btn-xs btn-cyan" data-crisis-post="${esc(cp.id)}">Post to RPGS</button>` : ''}
                    <button type="button" class="btn btn-sm btn-crisis-resolve" data-crisis-resolve="${esc(cp.id)}">⚡ Resolve Crisis Point</button>
                  </div>
                </div>` : `
                <div class="crisis-player-note">Awaiting GM resolution before the next Mass Combat phase can begin.</div>`}
            </div>`;
        }).join('')}
      </div>`;

    panel.querySelectorAll('[data-crisis-desc]').forEach(ta => {
      ta.addEventListener('input', () => {
        const cp = ensureCrisisPoints().find(x => x.id === ta.dataset.crisisDesc);
        if (cp) { cp.description = ta.value; saveState(); }
      });
    });
    panel.querySelectorAll('[data-crisis-outcome]').forEach(inp => {
      inp.addEventListener('input', () => {
        const cp = ensureCrisisPoints().find(x => x.id === inp.dataset.crisisOutcome);
        if (cp) { cp.outcomeNote = inp.value; saveState(); }
      });
    });
    panel.querySelectorAll('[data-crisis-outcome-mode]').forEach(sel => {
      sel.addEventListener('change', () => {
        const cp = ensureCrisisPoints().find(x => x.id === sel.dataset.crisisOutcomeMode);
        if (!cp) return;
        cp.pendingOutcome = sel.value;
        saveState();
        renderCrisisPanel();
      });
    });
    panel.querySelectorAll('[data-crisis-elim]').forEach(sel => {
      sel.addEventListener('change', () => {
        const cp = ensureCrisisPoints().find(x => x.id === sel.dataset.crisisElim);
        if (cp) { cp.pendingElimTarget = sel.value; saveState(); }
      });
    });
    panel.querySelectorAll('[data-crisis-post]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cp = ensureCrisisPoints().find(x => x.id === btn.dataset.crisisPost);
        if (!cp) return;
        const descTa = panel.querySelector(`[data-crisis-desc="${cp.id}"]`);
        if (descTa) { cp.description = descTa.value.trim(); saveState(); }
        btn.disabled = true;
        await postToRpgsChat(formatCrisisDeclaredMarkdown(cp), { label: `Crisis Point (${cp.regionId})`, isAuto: false });
        btn.disabled = false;
      });
    });
    panel.querySelectorAll('[data-crisis-resolve]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cp = ensureCrisisPoints().find(x => x.id === btn.dataset.crisisResolve);
        if (!cp) return;
        const modeSel = panel.querySelector(`[data-crisis-outcome-mode="${cp.id}"]`);
        const elimSel = panel.querySelector(`[data-crisis-elim="${cp.id}"]`);
        const outInp = panel.querySelector(`[data-crisis-outcome="${cp.id}"]`);
        const descTa = panel.querySelector(`[data-crisis-desc="${cp.id}"]`);
        const mode = modeSel ? modeSel.value : (cp.pendingOutcome || 'succeed_region');
        if (descTa) cp.description = descTa.value.trim();
        if (outInp) cp.outcomeNote = outInp.value.trim();

        const reg = getRegion(cp.regionId);
        const initFac = cp.initiatedBy || 'allied';
        const initLabel = D.FACTIONS[initFac]?.name || initFac;
        let controlMsg = '';
        let resolvedWinner = initFac;

        const eliminatedFleets = [];
        if (mode === 'succeed_region' && reg) {
          const flippedIds = [...reg.sectors];
          flippedIds.forEach(sid => {
            const s = getSector(sid);
            if (s) s.controller = initFac;
          });
          if (initFac === 'vuilraith') {
            flippedIds.forEach(sid => checkAutoDevour(sid));
          } else {
            checkAutoFleetUnlock(flippedIds);
            if (initFac === 'mahact') checkMahactNoFleetReminder(flippedIds);
          }
          controlMsg = `${initLabel} SUCCEEDED — All sectors in ${reg.id} (${flippedIds.join(', ')}) → ${D.FACTIONS[initFac]?.short || initFac}.`;
        } else if (mode === 'succeed_eliminate') {
          const targetId = elimSel ? elimSel.value : cp.pendingElimTarget;
          if (targetId === '__vuil_amalgam__') {
            const oldCap = Math.max(1, Math.min(5, Number(state.vuilraithMaxAmalgamation) || 5));
            const newCap = Math.max(1, oldCap - 1);
            state.vuilraithMaxAmalgamation = newCap;
            controlMsg = `${initLabel} SUCCEEDED — Vuil'raith max Amalgamation dice permanently reduced (${oldCap} → ${newCap}).`;
          } else {
            const targetFleet = getFleet(targetId);
            if (targetFleet) {
              const oldSector = targetFleet.sector;
              const oldFac = D.FACTIONS[targetFleet.faction]?.short || targetFleet.faction;
              targetFleet.size = 0;
              targetFleet.active = false;
              targetFleet.faction = 'inactive';
              targetFleet.hidden = true;
              targetFleet.sector = null;
              state.transits = state.transits.filter(t => t.fleetId !== targetFleet.id);
              eliminatedFleets.push(targetFleet);
              controlMsg = `${initLabel} SUCCEEDED — Eliminated enemy fleet ${targetFleet.name} (${oldFac}, was at ${oldSector || '?'}, moved to Hidden).`;
            } else {
              controlMsg = `${initLabel} SUCCEEDED — No enemy fleet eliminated.`;
            }
          }
        } else if (mode === 'fail_normal') {
          const pendingSecs = Array.isArray(cp.pendingSectors) ? cp.pendingSectors : [];
          const pWin = cp.pendingWinner;
          resolvedWinner = pWin || 'custom';
          if (pendingSecs.length && pWin) {
            pendingSecs.forEach(sid => {
              const s = getSector(sid);
              if (s) s.controller = pWin;
            });
            if (pWin === 'vuilraith') {
              pendingSecs.forEach(sid => checkAutoDevour(sid));
            } else {
              checkAutoFleetUnlock(pendingSecs);
              if (pWin === 'mahact') checkMahactNoFleetReminder(pendingSecs);
            }
            controlMsg = `${initLabel} FAILED — Battle resolved normally: ${pendingSecs.join(', ')} → ${D.FACTIONS[pWin]?.short || pWin}.`;
          } else {
            controlMsg = `${initLabel} FAILED — Battle resolved normally (no fallback sectors were selected).`;
          }
        } else {
          resolvedWinner = 'custom';
          controlMsg = 'Custom / Manual Override — No automatic territory or fleet change.';
        }

        cp.status = 'resolved';
        cp.resolutionMode = mode;
        cp.winner = resolvedWinner;
        cp.resolvedSession = Number(state.meta.session) || 39;
        cp.resolvedPhase = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
        cp.resolvedDay = Number(state.meta.currentDay) || 150;
        cp.resolvedAt = new Date().toISOString();
        cp.territoryOutcome = controlMsg;

        addLog(`⚡ CRISIS RESOLVED in ${cp.regionId} (${reg?.name || cp.regionName}): ${controlMsg}${cp.description ? ` Description: ${cp.description}` : ''}${cp.outcomeNote ? ` Outcome: ${cp.outcomeNote}` : ''}`);
        toast(`Crisis Point in ${cp.regionId} resolved!`, 'gold');
        postToRpgsChat(formatCrisisResolvedMarkdown(cp), { label: `Crisis Resolution (${cp.regionId})`, isAuto: true });
        saveState();
        renderAll();
        if (eliminatedFleets.length) {
          promptAttachedNemesesOnFleetEliminated(eliminatedFleets);
        }
      });
    });
  }

  // ===== GENESYS DICE INLINE SVGs =====
  function dieSvg(type, title = '') {
    const t = title ? `<title>${esc(title)}</title>` : '';
    if (type === 'yellow') {
      // d12 Proficiency — hexagon
      return `<svg class="die-svg" viewBox="0 0 24 24" aria-label="Proficiency Die">${t}
        <polygon points="12,1.5 21.5,7 21.5,17 12,22.5 2.5,17 2.5,7" fill="#FACC15" stroke="#FEF9C3" stroke-width="1.6"/>
        <polygon points="12,5 18.2,8.6 18.2,15.4 12,19 5.8,15.4 5.8,8.6" fill="none" stroke="#854D0E" stroke-width="1"/>
      </svg>`;
    }
    if (type === 'green') {
      // d8 Ability — diamond
      return `<svg class="die-svg" viewBox="0 0 24 24" aria-label="Ability Die">${t}
        <polygon points="12,1.5 22,12 12,22.5 2,12" fill="#22C55E" stroke="#DCFCE7" stroke-width="1.6"/>
        <polygon points="12,6 17.5,12 12,18 6.5,12" fill="none" stroke="#14532D" stroke-width="1"/>
      </svg>`;
    }
    if (type === 'setback' || type === 'black') {
      // d6 Setback — square
      return `<svg class="die-svg" viewBox="0 0 24 24" aria-label="Setback Die">${t}
        <rect x="3" y="3" width="18" height="18" rx="3" fill="#1E293B" stroke="#94A3B8" stroke-width="1.6"/>
        <line x1="7" y1="7" x2="17" y2="17" stroke="#64748B" stroke-width="1.4"/>
      </svg>`;
    }
    if (type === 'purple') {
      // d8 Difficulty — purple diamond
      return `<svg class="die-svg" viewBox="0 0 24 24" aria-label="Difficulty Die">${t}
        <polygon points="12,1.5 22,12 12,22.5 2,12" fill="#9333EA" stroke="#F3E8FF" stroke-width="1.6"/>
      </svg>`;
    }
    if (type === 'red' || type === 'challenge') {
      // d12 Challenge — red hexagon
      return `<svg class="die-svg" viewBox="0 0 24 24" aria-label="Challenge Die">${t}
        <polygon points="12,1.5 21.5,7 21.5,17 12,22.5 2.5,17 2.5,7" fill="#DC2626" stroke="#FEE2E2" stroke-width="1.6"/>
        <polygon points="12,5 18.2,8.6 18.2,15.4 12,19 5.8,15.4 5.8,8.6" fill="none" stroke="#7F1D1D" stroke-width="1"/>
      </svg>`;
    }
    if (type === 'boost' || type === 'blue') {
      // d6 Boost — blue square
      return `<svg class="die-svg" viewBox="0 0 24 24" aria-label="Boost Die">${t}
        <rect x="3" y="3" width="18" height="18" rx="3" fill="#0EA5E9" stroke="#E0F2FE" stroke-width="1.6"/>
      </svg>`;
    }
    return '';
  }

  // When isEnemy is true (Mahact & Vuil'raith), renders Red (Challenge) & Purple (Difficulty) dice
  function renderDicePoolHtml(primary, secondary, setback = 0, isEnemy = false, boost = 0) {
    let html = '';
    const pType = isEnemy ? 'red' : 'yellow';
    const sType = isEnemy ? 'purple' : 'green';
    const pTitle = isEnemy ? 'Red Challenge (d12)' : 'Yellow Proficiency (d12)';
    const sTitle = isEnemy ? 'Purple Difficulty (d8)' : 'Green Ability (d8)';
    for (let i = 0; i < primary; i++) html += dieSvg(pType, pTitle);
    for (let i = 0; i < secondary; i++) html += dieSvg(sType, sTitle);
    for (let i = 0; i < boost; i++) html += dieSvg('boost', 'Blue Boost (d6) — Custodian of Mecatol');
    for (let i = 0; i < setback; i++) html += dieSvg('setback', 'Black Setback (d6)');
    return html || '<span class="muted">—</span>';
  }

  const R3_SPACE_CANNON_REGIONS = new Set(['R1', 'R2', 'R3', 'R4', 'R5', 'R7']);

  function ensureAbilityState() {
    if (!Array.isArray(state.neuroglaiveTokens)) state.neuroglaiveTokens = [];
    if (!state.generatedWormholes || typeof state.generatedWormholes !== 'object') {
      state.generatedWormholes = { allied: { alpha: null, beta: null }, mahact: { alpha: null, beta: null } };
    }
    if (!state.generatedWormholes.allied) state.generatedWormholes.allied = { alpha: null, beta: null };
    if (!state.generatedWormholes.mahact) state.generatedWormholes.mahact = { alpha: null, beta: null };
  }

  function ensureStoryPoints() {
    if (!Array.isArray(state.storyPoints)) {
      state.storyPoints = ['player', 'gm', 'gm', 'gm', 'gm'];
    }
  }

  function getStoryPointCounts() {
    ensureStoryPoints();
    let player = 0;
    let gm = 0;
    state.storyPoints.forEach(s => {
      if (s === 'player') player += 1;
      else gm += 1;
    });
    return { player, gm, total: state.storyPoints.length };
  }

  function spendStoryPoint(faction, reasonLabel) {
    ensureStoryPoints();
    if (faction === 'allied' || faction === 'player') {
      const idx = state.storyPoints.indexOf('player');
      if (idx === -1) {
        toast(`No Player Story Points available! Flip a Story Point to the Player side to use ${reasonLabel}.`, 'warn');
        return false;
      }
      state.storyPoints[idx] = 'gm';
      addLog(`STORY POINT SPENT (Players → GM): ${reasonLabel}.`);
      toast(`Spent 1 Player Story Point (${reasonLabel}) — flipped to GM side.`, 'gold');
      renderStoryPoints();
      return true;
    }
    const gIdx = state.storyPoints.indexOf('gm');
    if (gIdx !== -1) {
      state.storyPoints[gIdx] = 'player';
      addLog(`STORY POINT SPENT (GM → Players): ${reasonLabel}.`);
      toast(`Spent 1 GM Story Point (${reasonLabel}) — flipped to Player side.`, 'cyan');
      renderStoryPoints();
    }
    return true;
  }

  function syncRegionBonusOwners() {
    if (!state?.regions || !state?.sectors) return;
    state.regions.forEach(reg => {
      if (reg.bonusOwner === undefined) reg.bonusOwner = null;
      const allAllied = reg.sectors.length > 0 && reg.sectors.every(sid => getSector(sid)?.controller === 'allied');
      const allMahact = reg.sectors.length > 0 && reg.sectors.every(sid => getSector(sid)?.controller === 'mahact');
      if (allAllied) reg.bonusOwner = 'allied';
      else if (allMahact) reg.bonusOwner = 'mahact';
    });
  }

  function isRegionUnlockedBy(regionId, faction) {
    const reg = getRegion(regionId);
    if (!reg) return false;
    const curPhaseNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    if (reg.phaseOverride && Number(reg.phaseOverride.phaseNum) === curPhaseNum) {
      if (reg.phaseOverride.faction === faction) return true;
      return false;
    }
    if (regionId === 'R7') {
      return getSector('C3')?.controller === faction;
    }
    // Check live full control first (in case sync hasn't run yet)
    if (reg.sectors.length > 0 && reg.sectors.every(sid => getSector(sid)?.controller === faction)) {
      reg.bonusOwner = faction;
      return true;
    }
    return reg.bonusOwner === faction;
  }

  function getFleetR2Setback(fleet, phaseNum) {
    if (!fleet) return 0;
    const pNum = phaseNum != null ? Number(phaseNum) : getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    return Number(fleet.upgradedPhase) === pNum ? 2 : 0;
  }

  function getR3SpaceCannonModifiers(regionId) {
    if (!R3_SPACE_CANNON_REGIONS.has(regionId)) return { alliedBoost: 0, mahactSetback: 0 };
    return {
      alliedBoost: isRegionUnlockedBy('R3', 'allied') ? 1 : 0,
      mahactSetback: isRegionUnlockedBy('R3', 'mahact') ? 1 : 0
    };
  }

  function isTelsaInSectorOrList(sectorId, extraCharIds = []) {
    if (sectorId && getCharsInSector(sectorId, { includePcs: true, includeNemeses: true }).some(ch => charHasAbility(ch, 'neuroglaive_counter'))) {
      return true;
    }
    if (Array.isArray(extraCharIds) && getAllCharactersByIds(extraCharIds).some(ch => ch.status !== 'eliminated' && charHasAbility(ch, 'neuroglaive_counter'))) {
      return true;
    }
    return false;
  }

  function isNaaluFleet(f) {
    if (!f) return false;
    return String(f.id).toLowerCase().includes('naalu') || String(f.name || '').toLowerCase().includes('naalu');
  }

  function isNaaluInSector(sectorId, movingFleet = null) {
    if (movingFleet && isNaaluFleet(movingFleet)) return true;
    if (!sectorId) return false;
    return state.fleets.some(f => f.faction !== 'inactive' && f.sector === sectorId && isNaaluFleet(f));
  }

  function isNaaluInRegion(regionId) {
    const reg = getRegion(regionId);
    if (!reg) return false;
    return reg.sectors.some(sid => isNaaluInSector(sid));
  }

  function isTelsaInRegion(regionId) {
    return getCharsInRegion(regionId, { includePcs: true, includeNemeses: true }).some(ch =>
      charHasAbility(ch, 'neuroglaive_counter')
    );
  }

  function isMahactNeuroglaiveCanceledInSector(sectorId, movingFleet = null, extraPcIds = []) {
    return isTelsaInSectorOrList(sectorId, extraPcIds) || isNaaluInSector(sectorId, movingFleet);
  }

  function isMahactNeuroglaiveCanceledInRegion(regionId) {
    return isTelsaInRegion(regionId) || isNaaluInRegion(regionId);
  }

  function getNeuroglaiveTokensOnSector(sectorId) {
    ensureAbilityState();
    return state.neuroglaiveTokens.filter(t => t.sectorId === sectorId);
  }

  function getNeuroglaiveTokensForRegion(regionId) {
    ensureAbilityState();
    const reg = getRegion(regionId);
    if (!reg) return [];
    const set = new Set(reg.sectors);
    return state.neuroglaiveTokens.filter(t => set.has(t.sectorId));
  }

  function getGeneratedWormholesOnSector(sectorId) {
    ensureAbilityState();
    const out = [];
    ['allied', 'mahact'].forEach(owner => {
      ['alpha', 'beta'].forEach(type => {
        if (state.generatedWormholes[owner]?.[type] === sectorId) {
          out.push({ owner, type });
        }
      });
    });
    return out;
  }

  function applyNeuroglaiveOnArrival(fleet, toSector, carriedPcIds = []) {
    if (!fleet || !toSector) return;
    const tokens = getNeuroglaiveTokensOnSector(toSector);
    tokens.forEach(tok => {
      if (tok.owner === fleet.faction) return;
      if (tok.owner === 'mahact' && isMahactNeuroglaiveCanceledInSector(toSector, fleet, carriedPcIds)) {
        addLog(`Mahact Neuroglaive in ${toSector} CANCELED against ${fleet.name} (T'Elsa / Naalu Collective present).`);
        toast(`Mahact Neuroglaive in ${toSector} canceled (T'Elsa / Naalu)!`, 'cyan');
        return;
      }
      const oldSz = Number(fleet.size) || 0;
      if (oldSz > 0) {
        fleet.size = Math.max(0, oldSz - 1);
        addLog(`NEUROGLAIVE (${D.FACTIONS[tok.owner]?.short}) in ${toSector} reduced ${fleet.name} Size ${oldSz}→${fleet.size}.`);
        toast(`Neuroglaive! ${fleet.name} Size reduced (${oldSz}→${fleet.size}) entering ${toSector}.`, 'warn');
      }
    });
  }

  function checkAutoDevour(sectorId) {
    const sec = getSector(sectorId);
    if (!sec) return false;
    const reg = getRegion(sec.regionId);
    if (!reg || reg.devoured) return false;
    if (reg.sectors.every(sid => getSector(sid)?.controller === 'vuilraith')) {
      reg.devoured = true;
      addLog(`DEVOURED: Vuil'raith Cabal captured all of ${reg.id} (${reg.name}) — regional fleet bonuses permanently lost!`);
      toast(`${reg.id} (${reg.name}) has been DEVOURED by Vuil'raith!`, 'warn');
      return true;
    }
    return false;
  }

  function checkAutoFleetUnlock(sectorIds) {
    const ids = Array.isArray(sectorIds) ? sectorIds : [sectorIds];
    const checkedRegions = new Set();
    const unlocked = [];

    ids.forEach(sid => {
      const sec = getSector(sid);
      if (!sec || checkedRegions.has(sec.regionId)) return;
      checkedRegions.add(sec.regionId);
      const reg = getRegion(sec.regionId);
      if (!reg || reg.devoured) return;

      ['allied', 'mahact'].forEach(faction => {
        if (!isRegionUnlockedBy(reg.id, faction)) return;
        const candidates = state.fleets.filter(f =>
          f.faction === 'inactive' &&
          f.unlockType === faction &&
          D.getRegionBonusId(f) === reg.id
        );
        candidates.forEach(f => {
          f.faction = faction;
          f.hidden = false;
          if (!f.sector) f.sector = reg.sectors[0] || '';
          unlocked.push({ fleet: f, faction, reg });
          addLog(`AUTO-UNLOCK: ${D.FACTIONS[faction].short} unlocked ${reg.name} (${reg.id}) — ${f.name} automatically claimed and deployed to ${f.sector}.`);
          toast(`Fleet Bonus Unlocked! ${f.name} auto-claimed for ${D.FACTIONS[faction].short} at ${f.sector}.`, 'gold');
        });
      });
    });

    return unlocked;
  }

  function checkMahactNoFleetReminder(sectorIds) {
    const ids = Array.isArray(sectorIds) ? sectorIds : [sectorIds];
    const checkedRegions = new Set();
    const warnedRegions = [];

    ids.forEach(sid => {
      const sec = getSector(sid);
      if (!sec || sec.controller !== 'mahact' || checkedRegions.has(sec.regionId)) return;
      checkedRegions.add(sec.regionId);
      const reg = getRegion(sec.regionId);
      if (!reg) return;

      const hasActiveInRegion = state.fleets.some(f =>
        f.faction === 'mahact' &&
        f.sector &&
        getSector(f.sector)?.regionId === reg.id
      );
      const hasInTransitToRegion = state.transits.some(t => {
        const fl = getFleet(t.fleetId);
        return fl && fl.faction === 'mahact' && getSector(t.toSector)?.regionId === reg.id;
      });

      if (!hasActiveInRegion && !hasInTransitToRegion) {
        warnedRegions.push(reg);
        addLog(`GM REMINDER: Mahact gained sector ${sec.id} in ${reg.name} (${reg.id}) with no Mahact fleets present — consider deploying fleets to that region.`);
        toast(`GM Reminder: Mahact controls ${sec.id} in ${reg.name} (${reg.id}) with no Mahact fleets there — consider deploying fleets!`, 'warn');
      }
    });

    return warnedRegions;
  }

  // ===== DAY ADVANCEMENT & TRANSIT PROCESSING =====
  function advanceDays(delta, opts = {}) {
    const { suppressPhasePopup = false } = opts;
    const d = Number(delta);
    if (!Number.isFinite(d) || d === 0) return;

    const prevDay = state.meta.currentDay;
    const prevPhase = getPhaseInfo(prevDay, state.meta).phaseNum;
    state.meta.currentDay = Math.max(1, prevDay + d);
    const actualDelta = state.meta.currentDay - prevDay;
    const newPhase = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;

    const arrived = [];
    const remaining = [];

    for (const t of state.transits) {
      const fleet = getFleet(t.fleetId);
      if (!fleet) continue;
      if (actualDelta > 0) {
        t.daysRemaining = Math.max(0, t.daysRemaining - actualDelta);
      }
      if (t.daysRemaining <= 0) {
        fleet.sector = t.toSector;
        const arrInfo = t.arrivalPhase
          ? { arrivalPhase: t.arrivalPhase, setbackDice: Number(t.setbackDice) || 0 }
          : computeArrivalInfo(state.meta.currentDay, 0);
        // Compute setback from exact arrival day (fallback to stored setbackDice)
        const arrDayInfo = getPhaseInfo(t.arrivalDay || state.meta.currentDay, state.meta);
        const computedSb = Math.floor((arrDayInfo.dayInPhase - 1) / 5);
        fleet.arrivalPhase = arrDayInfo.phaseNum;
        fleet.arrivalSetbackDice = t.setbackDice != null ? Number(t.setbackDice) : computedSb;
        const carriedNames = [];
        const carriedCharIds = [...(Array.isArray(t.carryingPcIds) ? t.carryingPcIds : [])];
        if (Array.isArray(t.carryingPcIds) && t.carryingPcIds.length) {
          t.carryingPcIds.forEach(pid => {
            const pc = state.pcs.find(p => p.id === pid);
            if (pc) {
              pc.sector = t.toSector;
              carriedNames.push(pc.name);
            }
          });
        }
        if (Array.isArray(t.carryingNemesisIds) && t.carryingNemesisIds.length) {
          t.carryingNemesisIds.forEach(nid => {
            const nem = (state.nemeses || []).find(n => n.id === nid);
            if (nem) {
              nem.sector = t.toSector;
              carriedNames.push(nem.name);
              carriedCharIds.push(nem.id);
            }
          });
        }
        applyNeuroglaiveOnArrival(fleet, t.toSector, carriedCharIds);
        arrived.push({ fleet, to: t.toSector, from: t.fromSector, carriedNames, phase: fleet.arrivalPhase, setback: fleet.arrivalSetbackDice });
        addLog(`${fleet.name} arrived at ${t.toSector} (from ${t.fromSector}) in Phase ${fleet.arrivalPhase}${fleet.arrivalSetbackDice > 0 ? ` — ${fleet.arrivalSetbackDice} arrival Setback die` : ''}${carriedNames.length ? ` with ${carriedNames.join(', ')}` : ''}.`);
      } else {
        const liveArr = computeArrivalInfo(state.meta.currentDay, t.daysRemaining);
        t.arrivalDay = liveArr.arrivalDay;
        t.arrivalPhase = liveArr.arrivalPhase;
        t.setbackDice = liveArr.setbackDice;
        remaining.push(t);
      }
    }
    state.transits = remaining;

    if (arrived.length > 0) {
      syncNemesisFogOfWar();
      arrived.forEach(a => toast(`Arrival: ${a.fleet.name} reached ${a.to}${a.carriedNames.length ? ` (+ ${a.carriedNames.join(', ')})` : ''}!`, 'cyan'));
    } else if (actualDelta > 0) {
      toast(`Advanced to Day ${state.meta.currentDay} (+${actualDelta}d).`, 'gold');
    }

    const crossedPhase = actualDelta > 0 && newPhase > prevPhase;
    if (crossedPhase) {
      state.pendingPhase = prevPhase;
      addLog(`End of Phase ${prevPhase} reached (Day ${state.meta.currentDay}). Phase resolution ready.`);
    }

    saveState();
    renderAll();

    if (crossedPhase && !suppressPhasePopup) {
      setTimeout(() => openPhaseResolutionWizard(prevPhase), 180);
    }
  }

  function advanceSession() {
    const nextSession = (Number(state.meta.session) || 39) + 1;
    state.meta.session = nextSession;
    state.abilityUses = {};
    state.talentUses = {};
    addLog(`Advanced to Session ${nextSession}. Regional ability & once-per-session talent counters reset.`);
    toast(`Advanced to Session ${nextSession} — ability & talent counters reset!`, 'cyan');
    saveState();
    renderAll();
  }

  function confirmAdvanceSession() {
    const curS = Number(state.meta.session) || 39;
    const nextS = curS + 1;
    openModal({
      title: `Advance to Session ${nextS}?`,
      bodyHtml: `
        <div class="info-callout" style="border-color:rgba(245,158,11,0.55);">
          <strong style="color:#FCD34D;">Mass Combat Phase Not Resolved</strong>
          <p style="margin:6px 0 0;font-size:11.5px;color:var(--text-secondary);">
            Are you sure you want to advance from <strong>Session ${curS}</strong> to <strong>Session ${nextS}</strong> without resolving the mass combat phase?
          </p>
          <p style="margin:6px 0 0;font-size:10.5px;color:var(--text-muted);">
            Advancing will reset all regional ability activation counters. You can also launch <strong>Resolve Phase</strong> first.
          </p>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-cyan" id="adv-resolve-first">Resolve Phase First</button>
        <button type="button" class="btn btn-gold" id="adv-confirm-btn">Advance to Session ${nextS}</button>
      `,
      onMount: () => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('adv-resolve-first').addEventListener('click', () => {
          closeModal();
          openPhaseResolutionWizard();
        });
        el('adv-confirm-btn').addEventListener('click', () => {
          closeModal();
          advanceSession();
        });
      }
    });
  }

  // Diff between a baseline snapshot (target to revert to) and current state (or another snapshot)
  function computeStateDiff(baseSnap, curState) {
    const diffs = {
      meta: [],
      sectors: [],
      regions: [],
      fleets: [],
      pcs: [],
      transits: []
    };
    if (!baseSnap || !curState) return diffs;

    const curDay = curState.meta ? curState.meta.currentDay : curState.currentDay;
    if (Number(baseSnap.currentDay) !== Number(curDay)) {
      diffs.meta.push({ label: 'Current Day', detail: `Day ${curDay} → Day ${baseSnap.currentDay}`, cls: 'warn' });
    }

    // Sectors
    const baseSecMap = Object.fromEntries((baseSnap.sectors || []).map(s => [s.id, s]));
    (curState.sectors || []).forEach(cs => {
      const bs = baseSecMap[cs.id];
      if (!bs) return;
      if (bs.controller !== cs.controller) {
        diffs.sectors.push({
          label: `Sector ${cs.id}`,
          detail: `${D.FACTIONS[cs.controller]?.short || cs.controller} → ${D.FACTIONS[bs.controller]?.short || bs.controller}`,
          cls: 'warn'
        });
      }
      const cWorlds = Array.isArray(cs.keyWorlds) ? cs.keyWorlds.join(', ') : (cs.keyWorlds || '');
      const bWorlds = Array.isArray(bs.keyWorlds) ? bs.keyWorlds.join(', ') : (bs.keyWorlds || '');
      if (cWorlds !== bWorlds) {
        diffs.sectors.push({ label: `Sector ${cs.id} Worlds`, detail: `Updated key worlds restored`, cls: '' });
      }
    });

    // Regions (devoured)
    const baseRegMap = Object.fromEntries((baseSnap.regions || []).map(r => [r.id, r]));
    (curState.regions || []).forEach(cr => {
      const br = baseRegMap[cr.id];
      if (br && Boolean(br.devoured) !== Boolean(cr.devoured)) {
        diffs.regions.push({
          label: `${cr.id} (${cr.name})`,
          detail: `${cr.devoured ? 'Devoured' : 'Active'} → ${br.devoured ? 'Devoured' : 'Active'}`,
          cls: 'remove'
        });
      }
    });

    // Fleets
    const baseFlMap = Object.fromEntries((baseSnap.fleets || []).map(f => [f.id, f]));
    const curFlMap = Object.fromEntries((curState.fleets || []).map(f => [f.id, f]));
    (curState.fleets || []).forEach(cf => {
      const bf = baseFlMap[cf.id];
      if (!bf) {
        diffs.fleets.push({ label: cf.name, detail: `Created this session → Removed`, cls: 'remove' });
        return;
      }
      const changes = [];
      if (bf.faction !== cf.faction) changes.push(`${D.FACTIONS[cf.faction]?.short || cf.faction} → ${D.FACTIONS[bf.faction]?.short || bf.faction}`);
      if ((bf.sector || '') !== (cf.sector || '')) changes.push(`${cf.sector || '—'} → ${bf.sector || '—'}`);
      if (Number(bf.size) !== Number(cf.size)) changes.push(`SZ ${cf.size} → ${bf.size}`);
      if (Number(bf.quality) !== Number(cf.quality)) changes.push(`Q ${cf.quality} → ${bf.quality}`);
      if (bf.speed !== cf.speed) changes.push(`${cf.speed} → ${bf.speed}`);
      if (Boolean(bf.hidden) !== Boolean(cf.hidden)) changes.push(`${cf.hidden ? 'Hidden' : 'Visible'} → ${bf.hidden ? 'Hidden' : 'Visible'}`);
      if (changes.length) {
        diffs.fleets.push({ label: cf.name, detail: changes.join(' · '), cls: 'warn' });
      }
    });
    (baseSnap.fleets || []).forEach(bf => {
      if (!curFlMap[bf.id]) {
        diffs.fleets.push({ label: bf.name, detail: `Removed/merged → Restored (SZ ${bf.size})`, cls: 'add' });
      }
    });

    // PCs
    const basePcMap = Object.fromEntries((baseSnap.pcs || []).map(p => [p.id, p]));
    (curState.pcs || []).forEach(cp => {
      const bp = basePcMap[cp.id];
      if (bp && bp.sector !== cp.sector) {
        diffs.pcs.push({ label: cp.name, detail: `${cp.sector} → ${bp.sector}`, cls: '' });
      }
    });

    // Transits
    const curTrLen = (curState.transits || []).length;
    const baseTrLen = (baseSnap.transits || []).length;
    if (curTrLen !== baseTrLen) {
      diffs.transits.push({ label: 'Active Transits', detail: `${curTrLen} in transit → ${baseTrLen} in transit`, cls: '' });
    }

    return diffs;
  }

  function setDayManual(newDay) {
    const target = Math.max(1, Math.round(Number(newDay) || 1));
    const diff = target - state.meta.currentDay;
    if (diff > 0) {
      advanceDays(diff);
    } else {
      state.meta.currentDay = target;
      toast(`Current day set to Day ${target}.`, 'gold');
      saveState();
      renderAll();
    }
  }

  function resetPhase() {
    const info = getPhaseInfo(state.meta.currentDay, state.meta);
    state.meta.currentDay = info.startDay + (info.phaseNum - 1) * info.len;
    state.pendingPhase = null;
    toast(`Phase counter reset to start of Phase ${info.phaseNum} (Day ${state.meta.currentDay}).`, 'cyan');
    saveState();
    renderAll();
  }

  // ===== RENDER TOP BANNER =====
  function renderBanner() {
    el('banner-title').textContent = state.meta.title || 'STRATEGIC DASHBOARD';
    el('banner-subtitle').textContent = state.meta.subtitle || 'Bellum Gloriosum';
    el('btn-edit-session').textContent = String(state.meta.session ?? 39);
    const abLabel = el('abilities-session-label');
    if (abLabel) abLabel.textContent = `Session ${state.meta.session ?? 39} · Resets on Next Session`;

    const info = getPhaseInfo(state.meta.currentDay, state.meta);
    const pct = Math.min(100, Math.round((info.dayInPhase / info.len) * 100));

    el('btn-edit-day').textContent = String(info.day);
    el('day-phase-text').textContent = `Phase ${info.phaseNum} · ${info.dayInPhase}/${info.len}`;
    el('phase-bar-fill').style.width = `${pct}%`;

    const resPhaseBtn = el('btn-resolve-phase');
    if (resPhaseBtn) {
      if (state.pendingPhase || state.initiative?.phaseReady) {
        resPhaseBtn.classList.add('btn-warning-pulse');
        resPhaseBtn.textContent = `⚔ Resolve P${state.pendingPhase || info.phaseNum}!`;
      } else {
        resPhaseBtn.classList.remove('btn-warning-pulse');
        resPhaseBtn.textContent = '⚔ Resolve Phase';
      }
    }

    const gmBtn = el('btn-mode-gm');
    const plBtn = el('btn-mode-player');
    gmBtn.classList.toggle('active', isGM());
    plBtn.classList.toggle('active', !isGM());
    updateSyncBannerUI();

    const sessBtn = el('btn-edit-session');
    const dayBtn = el('btn-edit-day');
    if (sessBtn) sessBtn.classList.toggle('gm-readonly', !isGM());
    if (dayBtn) dayBtn.classList.toggle('gm-readonly', !isGM());

    document.querySelectorAll('.gm-only-btn').forEach(node => {
      node.style.display = isGM() ? '' : 'none';
    });

    const importBtn = el('btn-import-json');
    if (state.meta.jsonComplete) {
      importBtn.classList.remove('btn-warning-pulse');
      importBtn.title = 'Paste or upload campaign JSON';
    } else {
      importBtn.classList.add('btn-warning-pulse');
      importBtn.title = 'Initial JSON paste was truncated — click to import complete JSON';
    }
  }

  // ===== RENDER LEFT SIDEBAR =====
  function renderSidebar() {
    const body = el('sidebar-body');
    const speeds = state.travelRules.speedDaysPerSector;
    const diff = state.travelRules.partyDifficultyBySectors;

    const speedRows = Object.entries(speeds).map(([k, v]) =>
      `<div class="ref-row"><span>${esc(k)}</span><span class="speed-pill">${esc(v)}d / sec</span></div>`
    ).join('');

    const diffRows = Object.entries(diff).map(([k, v]) =>
      `<div class="ref-row"><span>${esc(k)} Sector${k === '1' ? '' : 's'}</span><span class="speed-pill" style="color:#E9D5FF;border-color:rgba(192,132,252,0.35);">${esc(v)}</span></div>`
    ).join('');

    const regionRows = state.regions.map(r =>
      `<div class="legend-item">
        <span class="region-dot" style="background:${esc(r.color)};color:${esc(r.color)};"></span>
        <span style="font-size:10.5px;"><strong>${esc(r.id)}</strong> ${esc(r.name)}</span>
      </div>`
    ).join('');

    const rulesHtml = state.campaignRules.map((rule, idx) =>
      `<div class="rule-card ${rule.pendingImport ? 'pending' : ''}">
        <div class="rule-card-title">
          <span>${esc(rule.title)}</span>
          ${isGM() ? `<button type="button" class="btn btn-xs" style="padding:0 4px;font-size:9px;" data-edit-rule="${idx}">Edit</button>` : ''}
        </div>
        <div class="rule-card-text">${esc(rule.text)}</div>
      </div>`
    ).join('');

    body.innerHTML = `
      <details class="ref-accordion" open>
        <summary>Party Travel Rules</summary>
        <div class="ref-content">
          <div style="font-size:9.5px;text-transform:uppercase;color:#94A3B8;font-weight:700;">Speed (Days / Sector)</div>
          ${speedRows}
          <div style="font-size:9.5px;text-transform:uppercase;color:#94A3B8;font-weight:700;margin-top:3px;">Genesys Check Difficulty</div>
          ${diffRows}
        </div>
      </details>

      <details class="ref-accordion" open>
        <summary>Control &amp; Fleet Badges</summary>
        <div class="ref-content">
          <div class="legend-item"><img class="legend-logo-img" src="${D.FACTION_LOGOS.allied}" alt="Allied" /><span>Allied / Reality Rebellion</span></div>
          <div class="legend-item"><img class="legend-logo-img" src="${D.FACTION_LOGOS.mahact}" alt="Mahact" /><span>Mahact Alliance</span></div>
          <div class="legend-item"><img class="legend-logo-img" src="${D.FACTION_LOGOS.vuilraith}" alt="Vuil'raith" /><span>Vuil'raith Cabal</span></div>
          <div class="legend-item"><span class="region-dot" style="border-radius:3px;background:#64748B;color:#64748B;"></span><span>INDEP. (Independent)</span></div>
        </div>
      </details>

      <details class="ref-accordion" open>
        <summary>Region Color Key</summary>
        <div class="ref-content">${regionRows}</div>
      </details>

      <details class="ref-accordion">
        <summary>Campaign Rules</summary>
        <div class="ref-content">${rulesHtml}</div>
      </details>

      ${(() => {
        const ref = D.MASS_COMBAT_REFERENCE;
        if (!ref) return '';
        return `
      <details class="ref-accordion">
        <summary>Mass Combat Reference</summary>
        <div class="ref-content mc-ref-content">
          <div class="mc-ref-note">${esc(ref.spRule)}</div>
          <div class="mc-ref-heading">Table 3–1: Force Size</div>
          <table class="mc-ref-table">
            <thead><tr><th>R</th><th>Tier</th><th>Space / Planetary</th></tr></thead>
            <tbody>
              ${ref.forceSize.map(r => `<tr><td class="mono">${r.rank}</td><td><strong>${esc(r.label)}</strong></td><td>${esc(r.space)} · ${esc(r.planetary)}</td></tr>`).join('')}
            </tbody>
          </table>
          <div class="mc-ref-heading">Table 3–2: Force Quality</div>
          <table class="mc-ref-table">
            <thead><tr><th>R</th><th>Tier</th><th>Example</th></tr></thead>
            <tbody>
              ${ref.forceQuality.map(r => `<tr><td class="mono">${r.rank}</td><td><strong>${esc(r.label)}</strong></td><td>${esc(r.desc)}</td></tr>`).join('')}
            </tbody>
          </table>
          <div class="mc-ref-heading">Table 3–4: Spending A &amp; T</div>
          <table class="mc-ref-table">
            <thead><tr><th>Roll</th><th>Effect</th></tr></thead>
            <tbody>
              ${ref.positiveSpends.map(r => `<tr><td class="mono" style="color:#7DD3FC;white-space:nowrap;">${esc(r.cost)}</td><td>${esc(r.desc)}</td></tr>`).join('')}
            </tbody>
          </table>
          <div class="mc-ref-heading">Table 3–5: Spending Th &amp; D</div>
          <table class="mc-ref-table">
            <thead><tr><th>Roll</th><th>Effect</th></tr></thead>
            <tbody>
              ${ref.negativeSpends.map(r => `<tr><td class="mono" style="color:#FCA5A5;white-space:nowrap;">${esc(r.cost)}</td><td>${esc(r.desc)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </details>`;
      })()}
    `;

    body.querySelectorAll('[data-edit-rule]').forEach(btn => {
      btn.addEventListener('click', () => openRuleEditor(Number(btn.dataset.editRule)));
    });
  }

  // ===== RENDER 5x5 FLAT-TOP HEX MAP (STAIRCASE, UP-RIGHT 0.5 * H PER COL) =====
  function renderHexMap() {
    const svg = el('hex-map-svg');
    const R = 74; // hex radius (center to vertex)
    const hexH = Math.sqrt(3) * R;
    const dx = 1.5 * R;
    const pad = 22;
    const startX = R + pad;
    const startY = 2.5 * hexH + pad; // room for col 4 stepping up by -2.0 * hexH

    // Precompute centers
    const centers = {};
    state.sectors.forEach(s => {
      const cx = startX + s.col * dx;
      const cy = startY + s.row * hexH - s.col * 0.5 * hexH;
      centers[s.id] = { cx, cy };
    });

    // Compute viewBox tightly
    const maxX = startX + 4 * dx + R + pad;
    const maxY = 7.0 * hexH + pad * 2;
    svg.setAttribute('viewBox', `0 0 ${Math.round(maxX)} ${Math.round(maxY)}`);

    function hexPoints(cx, cy, radius) {
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI / 180) * (60 * i);
        pts.push(`${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`);
      }
      return pts.join(' ');
    }

    function factionMedallionSvg(cx, cy, controller) {
      if (controller === 'independent') {
        return `
          <g>
            <rect x="${cx - 21}" y="${cy + 14}" width="42" height="14" rx="7" fill="rgba(15,23,42,0.88)" stroke="rgba(148,163,184,0.45)" stroke-width="1"/>
            <text x="${cx}" y="${cy + 24}" text-anchor="middle" fill="#CBD5E1" font-family="ui-monospace, monospace" font-size="8.2" font-weight="700" letter-spacing="0.4">INDEP.</text>
          </g>`;
      }
      const f = D.FACTIONS[controller] || D.FACTIONS.independent;
      const logoHref = D.FACTION_LOGOS[controller] || '';
      const my = cy + 20;
      return `
        <g>
          <circle cx="${cx}" cy="${my}" r="12" fill="rgba(9,14,26,0.92)" stroke="${f.color}" stroke-width="2" filter="url(#medallionShadow)"/>
          <image href="${logoHref}" x="${cx - 9.5}" y="${my - 9.5}" width="19" height="19" preserveAspectRatio="xMidYMid meet"/>
        </g>`;
    }

    // Active fleet counts stationed in each sector (excluding in-transit)
    const fleetsBySector = {};
    state.fleets.forEach(f => {
      if (f.faction === 'inactive' || !f.sector) return;
      if (getTransitForFleet(f.id)) return;
      if (!fleetsBySector[f.sector]) fleetsBySector[f.sector] = [];
      fleetsBySector[f.sector].push(f);
    });

    ensureCharacterData();
    const pcsBySector = {};
    state.pcs.forEach(p => {
      if (!p || p.status === 'eliminated' || !p.sector) return;
      if (!pcsBySector[p.sector]) pcsBySector[p.sector] = [];
      pcsBySector[p.sector].push(p);
    });
    const nemesesBySector = {};
    getVisibleNemeses().forEach(n => {
      if (!n || n.status === 'eliminated' || !n.sector) return;
      if (!nemesesBySector[n.sector]) nemesesBySector[n.sector] = [];
      nemesesBySector[n.sector].push(n);
    });

    // Draw subtle wormhole connector arcs in background
    const defs = `
      <defs>
        <filter id="medallionShadow" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="2" stdDeviation="2.2" flood-color="#000" flood-opacity="0.65"/>
        </filter>
        <filter id="hexGlowCyan" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="0" stdDeviation="3" flood-color="#22D3EE" flood-opacity="0.55"/>
        </filter>
        <filter id="mecatolElevation" x="-35%" y="-35%" width="170%" height="175%">
          <feDropShadow dx="0" dy="5" stdDeviation="5" flood-color="#000000" flood-opacity="0.88"/>
          <feDropShadow dx="0" dy="0" stdDeviation="3.2" flood-color="#F59E0B" flood-opacity="0.48"/>
        </filter>
        <linearGradient id="mecatolGoldStroke" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#FEF3C7"/>
          <stop offset="35%" stop-color="#F59E0B"/>
          <stop offset="70%" stop-color="#B45309"/>
          <stop offset="100%" stop-color="#FDE68A"/>
        </linearGradient>
        <radialGradient id="mecatolCoreFill" cx="50%" cy="42%" r="60%">
          <stop offset="0%" stop-color="#2D2312"/>
          <stop offset="55%" stop-color="#13192B"/>
          <stop offset="100%" stop-color="#090E1A"/>
        </radialGradient>
      </defs>`;

    // Transit route arrows showing actual path (including curved wormhole jumps)
    const transitLines = state.transits.map(t => {
      const f = getFleet(t.fleetId);
      const col = f ? (D.FACTIONS[f.faction]?.color || '#F59E0B') : '#F59E0B';
      const pathIds = Array.isArray(t.path) && t.path.length >= 2
        ? t.path
        : [t.fromSector, t.toSector];
      const sectorMap = Object.fromEntries(state.sectors.map(s => [s.id, s]));

      let segmentsSvg = '';
      for (let i = 0; i < pathIds.length - 1; i++) {
        const sA = sectorMap[pathIds[i]];
        const sB = sectorMap[pathIds[i + 1]];
        const a = centers[pathIds[i]];
        const b = centers[pathIds[i + 1]];
        if (!a || !b) continue;
        const isWhHop = Boolean(sA?.wormhole && sB?.wormhole && D.directHexDistance(sA.id, sB.id) > 1);
        if (isWhHop) {
          const isCross = sA.wormhole !== sB.wormhole;
          const whCol = isCross ? '#34D399' : (sA.wormhole === 'alpha' ? '#22D3EE' : '#F59E0B');
          const mx = (a.cx + b.cx) / 2;
          const my = (a.cy + b.cy) / 2;
          const dxLine = b.cx - a.cx;
          const dyLine = b.cy - a.cy;
          const len = Math.hypot(dxLine, dyLine) || 1;
          const nx = -dyLine / len;
          const ny = dxLine / len;
          const cxCtrl = mx + nx * 42;
          const cyCtrl = my + ny * 42;
          const whSymbol = isCross ? 'α↔β' : (sA.wormhole === 'alpha' ? 'α' : 'β');
          segmentsSvg += `
            <path d="M ${a.cx} ${a.cy} Q ${cxCtrl.toFixed(1)} ${cyCtrl.toFixed(1)} ${b.cx} ${b.cy}" fill="none" stroke="${whCol}" stroke-width="2.6" stroke-dasharray="4 3" opacity="0.95"/>
            <circle cx="${((a.cx + 2 * cxCtrl + b.cx) / 4).toFixed(1)}" cy="${((a.cy + 2 * cyCtrl + b.cy) / 4).toFixed(1)}" r="${isCross ? 11 : 8}" fill="#090E1A" stroke="${whCol}" stroke-width="1.4"/>
            <text x="${((a.cx + 2 * cxCtrl + b.cx) / 4).toFixed(1)}" y="${((a.cy + 2 * cyCtrl + b.cy) / 4 + 3).toFixed(1)}" text-anchor="middle" fill="${whCol}" font-family="ui-monospace, monospace" font-size="${isCross ? 7.2 : 8.5}" font-weight="800">${whSymbol}</text>`;
        } else {
          segmentsSvg += `<line x1="${a.cx}" y1="${a.cy}" x2="${b.cx}" y2="${b.cy}" stroke="${col}" stroke-width="2.4" stroke-dasharray="6 4" opacity="0.9"/>`;
          if (i < pathIds.length - 2) {
            segmentsSvg += `<circle cx="${b.cx}" cy="${b.cy}" r="3.8" fill="${col}" stroke="#090E1A" stroke-width="1.2"/>`;
          }
        }
      }

      const endC = centers[t.toSector];
      const badgeX = endC ? endC.cx + 26 : 0;
      const badgeY = endC ? endC.cy - 22 : 0;
      const badgeSvg = endC ? `
        <circle cx="${badgeX}" cy="${badgeY}" r="9.5" fill="#090E1A" stroke="#F59E0B" stroke-width="1.6"/>
        <text x="${badgeX}" y="${badgeY + 3.2}" text-anchor="middle" fill="#FCD34D" font-family="ui-monospace, monospace" font-size="7.8" font-weight="800">${t.daysRemaining}d</text>` : '';

      return `<g pointer-events="none">${segmentsSvg}${badgeSvg}</g>`;
    }).join('');

    // Build hexes (draw C3 / Mecatol Rex last so its elevated frame floats above neighbors)
    const orderedSectors = [...state.sectors].sort((a, b) => (a.id === 'C3' ? 1 : b.id === 'C3' ? -1 : 0));
    const hexMarkup = orderedSectors.map(s => {
      const { cx, cy } = centers[s.id];
      const region = getRegion(s.regionId);
      const rColor = region ? region.color : '#64748B';
      const isDevoured = Boolean(region?.devoured);
      const isSelected = selectedSectorId === s.id;
      const isMecatol = s.id === 'C3';

      // Key worlds lines (supports string or array; max 2 compact lines on hex face)
      const worldsText = Array.isArray(s.keyWorlds)
        ? s.keyWorlds.join(', ')
        : String(s.keyWorlds || '').trim();
      let worldsSvg = '';
      if (isMecatol) {
        const hasPc = (pcsBySector[s.id] || []).length > 0;
        const titleY = hasPc ? cy - 11 : cy - 15;
        worldsSvg = `
          <text x="${cx}" y="${titleY}" text-anchor="middle" fill="#FEF3C7" font-family="Georgia, 'Times New Roman', serif" font-size="10.2" font-weight="900" letter-spacing="0.55" style="text-transform:uppercase;">MECATOL REX</text>
          <text x="${cx}" y="${titleY + 10.5}" text-anchor="middle" fill="#FDE68A" fill-opacity="0.88" font-family="system-ui, sans-serif" font-size="6.4" font-weight="700" letter-spacing="0.3">Ixth · The Dark</text>`;
      } else if (worldsText) {
        const clean = worldsText.replace(/\s*\([^)]*\)/g, ''); // strip faction parentheticals on hex face for legibility
        const maxPerLine = s.wormhole ? 19 : 21;
        const words = clean.split(/,\s*|\s+/).filter(Boolean);
        let line1 = '';
        let line2 = '';
        for (const w of words) {
          const cand1 = line1 ? `${line1} ${w}` : w;
          if (!line2 && cand1.length <= maxPerLine) {
            line1 = cand1;
          } else {
            const cand2 = line2 ? `${line2} ${w}` : w;
            if (cand2.length <= maxPerLine) {
              line2 = cand2;
            } else {
              if (!line2) line2 = `${w.slice(0, maxPerLine - 1)}…`;
              else if (!line2.endsWith('…')) line2 = `${line2.replace(/,+$/, '')}…`;
              break;
            }
          }
        }
        line1 = line1.replace(/,\s*$/, '');
        line2 = line2.replace(/,\s*$/, '');
        const hasPc = (pcsBySector[s.id] || []).length > 0;
        const baseY = hasPc ? (s.wormhole ? cy - 20 : cy - 16) : (s.wormhole ? cy - 26 : cy - 18);
        if (line2 && !hasPc) {
          worldsSvg = `
            <text x="${cx}" y="${baseY}" text-anchor="middle" fill="#CBD5E1" font-size="7.1" font-weight="500">${esc(line1)}</text>
            <text x="${cx}" y="${baseY + 8.5}" text-anchor="middle" fill="#94A3B8" font-size="6.9" font-weight="500">${esc(line2)}</text>`;
        } else {
          const single = line2 ? `${line1.slice(0, 18)}…` : line1;
          worldsSvg = `<text x="${cx}" y="${baseY + (s.wormhole ? 5 : 4)}" text-anchor="middle" fill="#CBD5E1" font-size="7.2" font-weight="500">${esc(single)}</text>`;
        }
      }

      // Wormhole v1 centered pill + R6 generated wormhole pills
      let whSvg = '';
      if (s.wormhole === 'alpha') {
        whSvg = `<g>
          <rect x="${cx - 26}" y="${cy - 10}" width="52" height="16" rx="8" fill="rgba(8,51,68,0.92)" stroke="#22D3EE" stroke-width="1.3"/>
          <text x="${cx}" y="${cy + 1.5}" text-anchor="middle" fill="#67E8F9" font-family="ui-monospace, monospace" font-size="8.6" font-weight="800" letter-spacing="0.4">α ALPHA</text>
        </g>`;
      } else if (s.wormhole === 'beta') {
        whSvg = `<g>
          <rect x="${cx - 24}" y="${cy - 10}" width="48" height="16" rx="8" fill="rgba(69,26,3,0.92)" stroke="#F59E0B" stroke-width="1.3"/>
          <text x="${cx}" y="${cy + 1.5}" text-anchor="middle" fill="#FCD34D" font-family="ui-monospace, monospace" font-size="8.6" font-weight="800" letter-spacing="0.4">β BETA</text>
        </g>`;
      }
      let genWhSvg = '';
      const genWhs = getGeneratedWormholesOnSector(s.id);
      if (genWhs.length > 0) {
        genWhSvg = genWhs.map((gw, idx) => {
          const isAlpha = gw.type === 'alpha';
          const gy = (s.wormhole ? cy + 8 : cy - 10) + idx * 14;
          const gwFill = isAlpha ? 'rgba(30,27,75,0.94)' : 'rgba(76,29,149,0.92)';
          const gwStroke = isAlpha ? '#38BDF8' : '#F472B6';
          const gwText = isAlpha ? '#7DD3FC' : '#FBCFE8';
          const lbl = isAlpha ? '★ α GEN' : '★ β GEN';
          const ownerLbl = D.FACTIONS[gw.owner]?.short || gw.owner;
          return `<g class="whgen-map-pill ${isAlpha ? 'alpha' : 'beta'}" data-whgen-map-owner="${esc(gw.owner)}" data-whgen-map-type="${esc(gw.type)}" data-whgen-map-from="${esc(s.id)}" style="pointer-events:all;cursor:grab;">
            <title>Generated ${gw.type.toUpperCase()} Wormhole (R6 Wormhole Generator — ${esc(ownerLbl)}) · Drag to another sector to move (spends 1 Story Point)</title>
            <rect x="${cx - 27}" y="${gy}" width="54" height="13.5" rx="6.75" fill="${gwFill}" stroke="${gwStroke}" stroke-width="1.4" stroke-dasharray="3 2"/>
            <text x="${cx}" y="${gy + 9.5}" text-anchor="middle" fill="${gwText}" font-family="ui-monospace, monospace" font-size="7.4" font-weight="800" letter-spacing="0.35" style="pointer-events:none;user-select:none;">${lbl}</text>
          </g>`;
        }).join('');
      }
      const ngTokens = getNeuroglaiveTokensOnSector(s.id);
      if (ngTokens.length > 0) {
        whSvg += ngTokens.map((tok, idx) => {
          const nx = cx - 32;
          const ny = cy - 26 + idx * 18;
          const canceled = tok.owner === 'mahact' && isMahactNeuroglaiveCanceledInSector(s.id);
          const col = canceled ? '#94A3B8' : (tok.owner === 'allied' ? '#38BDF8' : '#F87171');
          const bg = canceled ? 'rgba(30,41,59,0.9)' : (tok.owner === 'allied' ? 'rgba(8,47,73,0.94)' : 'rgba(69,10,10,0.94)');
          const tip = `Neuroglaive Token (${D.FACTIONS[tok.owner]?.short})${canceled ? " — CANCELED (T'Elsa / Naalu Collective present)" : ': -1 Size to enemy fleets entering/fighting here. Despair or 4-Diff Skullduggery removes.'}`;
          return `<g>
            <title>${esc(tip)}</title>
            <circle cx="${nx}" cy="${ny}" r="10.2" fill="${bg}" stroke="${col}" stroke-width="1.6" ${canceled ? 'stroke-dasharray="2.5 2"' : ''} filter="url(#medallionShadow)"/>
            <image href="${D.NEUROGLAIVE_BADGE}" x="${nx - 8.8}" y="${ny - 8.8}" width="17.6" height="17.6" preserveAspectRatio="xMidYMid meet" opacity="${canceled ? '0.45' : '1'}"/>
            ${canceled ? `<line x1="${nx - 6.5}" y1="${ny - 6.5}" x2="${nx + 6.5}" y2="${ny + 6.5}" stroke="#F8FAFC" stroke-width="1.6"/>` : ''}
          </g>`;
        }).join('');
      }

      // Active fleet compact badges (up to 3 shown, then +N)
      const stationed = fleetsBySector[s.id] || [];
      let fleetBadgesSvg = '';
      if (stationed.length > 0) {
        const maxShow = 3;
        const shown = stationed.slice(0, maxShow);
        const startBx = cx - ((Math.min(stationed.length, maxShow + 1) * 28 - 4) / 2);
        fleetBadgesSvg = shown.map((f, idx) => {
          const fc = D.FACTIONS[f.faction]?.color || '#CBD5E1';
          const fd = D.FACTIONS[f.faction]?.dark || '#1E293B';
          const bx = startBx + idx * 28;
          return `<g>
            <title>${esc(f.name)} — Size ${f.size}, Qual ${f.quality} (${esc(f.speed)})</title>
            <rect x="${bx}" y="${cy + 36}" width="25" height="13" rx="3.5" fill="${fd}" stroke="${fc}" stroke-width="1"/>
            <text x="${bx + 12.5}" y="${cy + 45.5}" text-anchor="middle" fill="#F8FAFC" font-family="ui-monospace, monospace" font-size="7.8" font-weight="700">${f.size}/${f.quality}</text>
          </g>`;
        }).join('');
        if (stationed.length > maxShow) {
          const bx = startBx + maxShow * 28;
          fleetBadgesSvg += `<g>
            <rect x="${bx}" y="${cy + 36}" width="22" height="13" rx="3.5" fill="#1E293B" stroke="#94A3B8" stroke-width="1"/>
            <text x="${bx + 11}" y="${cy + 45.5}" text-anchor="middle" fill="#E2E8F0" font-family="ui-monospace, monospace" font-size="7.8" font-weight="700">+${stationed.length - maxShow}</text>
          </g>`;
        }
      }

      // Faction fleet presence logo symbols (every sector with Allied, Mahact, or Vuil'raith fleets)
      const presentFactions = [];
      if (stationed.some(f => f.faction === 'allied')) presentFactions.push('allied');
      if (stationed.some(f => f.faction === 'mahact')) presentFactions.push('mahact');
      if (stationed.some(f => f.faction === 'vuilraith') || s.controller === 'vuilraith') presentFactions.push('vuilraith');

      let fleetPresenceSvg = '';
      if (presentFactions.length > 0) {
        fleetPresenceSvg = presentFactions.map((fk, idx) => {
          const fc = D.FACTIONS[fk]?.color || '#CBD5E1';
          // Position cleanly flanking the control medallion / INDEP. pill
          let fx = cx - 34;
          let fy = cy + 20;
          if (presentFactions.length === 1) {
            fx = cx - 33;
          } else if (presentFactions.length === 2) {
            fx = idx === 0 ? cx - 34 : cx + 34;
          } else {
            fx = idx === 0 ? cx - 36 : idx === 1 ? cx + 36 : cx;
            fy = idx === 2 ? cy + 33 : cy + 20;
          }
          return `<g>
            <title>${D.FACTIONS[fk]?.name} fleet present in ${s.id}</title>
            <circle cx="${fx}" cy="${fy}" r="8.5" fill="rgba(9,14,26,0.92)" stroke="${fc}" stroke-width="1.3"/>
            <image href="${D.FACTION_LOGOS[fk]}" x="${fx - 6.8}" y="${fy - 6.8}" width="13.6" height="13.6" preserveAspectRatio="xMidYMid meet"/>
          </g>`;
        }).join('');
      }

      // PC tokens along upper arc
      const pcsHere = pcsBySector[s.id] || [];
      let pcSvg = '';
      if (pcsHere.length > 0) {
        const spacing = 15;
        const px0 = cx - ((pcsHere.length - 1) * spacing) / 2;
        pcSvg = pcsHere.map((p, i) => {
          const leadStr = p.leadershipRanks ? ` · Lead ${p.leadershipRanks}` : '';
          const abStr = (p.abilities || []).length ? ` · ${p.abilities.map(aid => getCharacterAbilityDef(aid)?.name || aid).join(', ')}` : '';
          return `
          <g>
            <title>${esc(p.name)} (${s.id}${leadStr}${abStr})</title>
            <circle cx="${px0 + i * spacing}" cy="${cy - 33}" r="6.8" fill="${esc(p.color)}" stroke="#090E1A" stroke-width="1.3"/>
            <text x="${px0 + i * spacing}" y="${cy - 30.2}" text-anchor="middle" fill="#090E1A" font-family="system-ui, sans-serif" font-size="6.4" font-weight="900">${esc(p.abbr)}</text>
          </g>`;
        }).join('');
      }

      // Nemesis diamond tokens along right flank (distinct from circular PC tokens)
      const nemsHere = nemesesBySector[s.id] || [];
      let nemSvg = '';
      if (nemsHere.length > 0) {
        nemSvg = nemsHere.map((n, idx) => {
          const nx = cx + 45;
          const ny = cy - 22 + idx * 17;
          const strokeCol = n.faction === 'vuilraith' ? '#C084FC' : '#F87171';
          const bgFill = n.faction === 'vuilraith' ? '#3B0764' : '#450A0A';
          const flName = n.attachedFleetId ? (getFleet(n.attachedFleetId)?.name || n.attachedFleetId) : 'Roaming';
          const tip = `NEMESIS: ${n.name} (${D.FACTIONS[n.faction]?.short || n.faction})\nFleet: ${flName}\nSector: ${s.id}${n.leadershipRanks ? ` · Leadership ${n.leadershipRanks}` : ''}${n.criticalInjuries ? ` · Crit Injuries: ${n.criticalInjuries}` : ''}${n.hiddenFromPlayers ? '\n[HIDDEN FROM PLAYERS — Fog of War]' : ''}`;
          return `
          <g opacity="${n.hiddenFromPlayers ? '0.62' : '1'}">
            <title>${esc(tip)}</title>
            <polygon points="${nx},${ny - 8.5} ${nx + 8.5},${ny} ${nx},${ny + 8.5} ${nx - 8.5},${ny}" fill="${bgFill}" stroke="${strokeCol}" stroke-width="1.5" ${n.hiddenFromPlayers ? 'stroke-dasharray="2.5 1.8"' : ''}/>
            <text x="${nx}" y="${ny + 2.4}" text-anchor="middle" fill="#FEF2F2" font-family="system-ui, sans-serif" font-size="5.6" font-weight="900">${esc(n.abbr)}</text>
          </g>`;
        }).join('');
      }

      // Subtle tint based on controller + region
      const ctrlTint = s.controller === 'allied'
        ? 'rgba(14,165,233,0.13)'
        : s.controller === 'mahact'
          ? 'rgba(239,68,68,0.13)'
          : s.controller === 'vuilraith'
            ? 'rgba(168,85,247,0.17)'
            : 'rgba(17,26,46,0.88)';

      const activeCrisis = getActiveCrisisForRegion(s.regionId);
      const isCrisis = Boolean(activeCrisis);
      const isPhaseRegHi = highlightedRegionSectors.has(s.id);
      const isPhaseHi = highlightedSectors.has(s.id);
      const isPhaseHover = hoveredSectorId === s.id;
      const crisisBadgeSvg = isCrisis ? `
        <g class="crisis-hex-badge" style="pointer-events:none;">
          <rect x="${cx - 51}" y="${cy - 18}" width="102" height="36" rx="10" fill="rgba(127,29,29,0.9)" stroke="#FBBF24" stroke-width="2.6"/>
          <text x="${cx}" y="${cy + 6}" text-anchor="middle" fill="#FEF08A" font-family="system-ui, sans-serif" font-size="16.5" font-weight="900" letter-spacing="0.8">⚡CRISIS</text>
        </g>` : '';
      return `
        <g class="hex-group ${isMecatol ? 'mecatol-hex' : ''} ${isSelected ? 'selected' : ''} ${isDevoured ? 'devoured' : ''} ${isCrisis ? 'crisis-region-hex' : ''} ${isPhaseRegHi ? 'phase-region-highlight' : ''} ${isPhaseHi ? 'phase-highlight' : ''} ${isPhaseHover ? 'phase-hover' : ''}" data-sector-id="${s.id}" data-region-id="${s.regionId}" tabindex="0" role="button" aria-label="Sector ${s.id}, Region ${s.regionId}, controlled by ${D.FACTIONS[s.controller]?.name}${isCrisis ? ' — ACTIVE CRISIS POINT' : ''}">
          <title>${esc(s.id)} (${esc(s.regionId)}) — ${esc(D.FACTIONS[s.controller]?.name)}${isCrisis ? `\n⚡ ACTIVE CRISIS POINT${activeCrisis.description ? `: ${activeCrisis.description}` : ''}` : ''}${worldsText ? `\nWorlds: ${esc(worldsText)}` : ''}</title>
          ${isMecatol ? `<polygon class="mecatol-plinth" points="${hexPoints(cx, cy + 4.5, R - 0.8)}" fill="#050811" stroke="#451A03" stroke-width="1.6" stroke-linejoin="round" style="pointer-events:none;"/>` : ''}
          <polygon class="hex-outer" points="${hexPoints(cx, cy, isMecatol ? R - 0.5 : R - 2)}" fill="${isMecatol ? 'url(#mecatolCoreFill)' : '#0A1120'}" stroke="${isCrisis ? '#F59E0B' : (isMecatol ? 'url(#mecatolGoldStroke)' : rColor)}" stroke-width="${isMecatol ? '4.4' : (isCrisis ? '3.4' : '2.4')}" stroke-linejoin="round" ${isMecatol ? 'filter="url(#mecatolElevation)"' : ''} style="pointer-events:all;"/>
          ${isCrisis ? `<polygon class="crisis-hex-pulse" points="${hexPoints(cx, cy, R - 4.2)}" fill="none" stroke="#EF4444" stroke-width="2.1" stroke-dasharray="6 3" stroke-linejoin="round" style="pointer-events:none;"/>` : ''}
          <polygon class="hex-inner" points="${hexPoints(cx, cy, isMecatol ? R - 6 : R - 6.5)}" fill="${isCrisis ? 'rgba(185,28,28,0.16)' : ctrlTint}" stroke="${isMecatol ? '#FDE68A' : rColor}" stroke-opacity="${isMecatol ? '0.62' : '0.32'}" stroke-width="${isMecatol ? '1.35' : '1'}" stroke-linejoin="round" style="pointer-events:all;"/>
          <g style="pointer-events:none;">
            <text x="${cx}" y="${cy - 45}" text-anchor="middle" fill="${isMecatol ? '#FDE68A' : '#F8FAFC'}" font-family="ui-monospace, monospace" font-size="${isMecatol ? '14' : '13.5'}" font-weight="900" letter-spacing="0.6">${s.id}</text>
            <text x="${cx + 30}" y="${cy - 46}" text-anchor="middle" fill="${isMecatol ? '#FCD34D' : rColor}" font-family="ui-monospace, monospace" font-size="8" font-weight="800">${s.regionId}</text>
            ${pcSvg}
            ${nemSvg}
            ${worldsSvg}
            ${whSvg}
            ${factionMedallionSvg(cx, cy, s.controller)}
            ${fleetPresenceSvg}
            ${fleetBadgesSvg}
            ${crisisBadgeSvg}
          </g>
          ${genWhSvg}
        </g>`;
    }).join('');

    svg.innerHTML = `${defs}${hexMarkup}${transitLines}`;

    // Bind sector click, hover (highlights fleets in sector, region bonus & ability cards), & drag-and-drop listeners
    svg.querySelectorAll('.hex-group').forEach(g => {
      const sid = g.dataset.sectorId;
      const rid = g.dataset.regionId;
      g.addEventListener('mouseenter', () => {
        document.querySelectorAll(`.fleet-chip[data-fleet-sector="${sid}"]`).forEach(chip => chip.classList.add('sector-hover'));
        if (rid) {
          document.querySelectorAll(`.inactive-card[data-bonus-region="${rid}"], .ability-card[data-ability-region="${rid}"]`).forEach(card => card.classList.add('region-hover'));
        }
      });
      g.addEventListener('mouseleave', () => {
        document.querySelectorAll(`.fleet-chip[data-fleet-sector="${sid}"]`).forEach(chip => chip.classList.remove('sector-hover'));
        if (rid) {
          document.querySelectorAll(`.inactive-card[data-bonus-region="${rid}"], .ability-card[data-ability-region="${rid}"]`).forEach(card => card.classList.remove('region-hover'));
        }
      });
      g.addEventListener('click', () => {
        if (suppressNextHexClick) {
          suppressNextHexClick = false;
          return;
        }
        selectedSectorId = sid;
        renderHexMap();
        openSectorModal(sid);
      });
      g.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectedSectorId = sid;
          renderHexMap();
          openSectorModal(sid);
        }
      });
      g.addEventListener('dragover', e => {
        if (!dragPayload) return;
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = (dragPayload.type === 'neuroglaive' || dragPayload.type === 'wormhole-gen') ? 'copy' : 'move';
        }
        g.classList.add('drop-target');
      });
      g.addEventListener('dragleave', e => {
        if (e.relatedTarget && g.contains(e.relatedTarget)) return;
        g.classList.remove('drop-target');
      });
      g.addEventListener('drop', e => {
        e.preventDefault();
        g.classList.remove('drop-target');
        if (!dragPayload) return;
        const payload = dragPayload;
        dragPayload = null;
        if (payload.type === 'fleet') {
          const fl = getFleet(payload.id);
          if (fl) {
            if (!canControlFleet(fl)) {
              toast('Switch to GM Mode to move non-Allied fleets.', 'warn');
              return;
            }
            if (fl.sector === sid) return;
            openMoveFleetModal(fl.id, sid);
          }
        } else if (payload.type === 'pc') {
          const pc = state.pcs.find(p => p.id === payload.id);
          if (pc && pc.sector !== sid) {
            openMovePcModal(pc.id, sid);
          }
        } else if (payload.type === 'nemesis') {
          if (!isGM()) { toast('Switch to GM Mode to move Nemeses.', 'warn'); return; }
          const nem = (state.nemeses || []).find(n => n.id === payload.id);
          if (nem && nem.sector !== sid) {
            openMoveNemesisModal(nem.id, sid);
          }
        } else if (payload.type === 'party') {
          openMovePartyModal(sid);
        } else if (payload.type === 'neuroglaive') {
          ensureAbilityState();
          const ownerFaction = payload.owner || 'allied';
          if (!isRegionUnlockedBy('R4', ownerFaction)) {
            toast('Neuroglaive (R4) is locked.', 'warn');
            return;
          }
          if (!spendStoryPoint(ownerFaction, 'Neuroglaive (R4)')) return;
          state.neuroglaiveTokens.push({
            id: `ng-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            owner: ownerFaction,
            sectorId: sid,
            placedDay: state.meta.currentDay
          });
          state.abilityUses[`R4:${ownerFaction}`] = Number(state.abilityUses[`R4:${ownerFaction}`] || 0) + 1;
          addLog(`NEUROGLAIVE (${D.FACTIONS[ownerFaction]?.short}): Placed token on sector ${sid} (Day ${state.meta.currentDay}).`);
          toast(`Neuroglaive token placed on ${sid}!`, 'gold');
          saveState();
          renderAll();
        } else if (payload.type === 'neuroglaive-move') {
          ensureAbilityState();
          const tok = state.neuroglaiveTokens.find(t => t.id === payload.id);
          if (!tok || tok.sectorId === sid) return;
          const old = tok.sectorId;
          tok.sectorId = sid;
          addLog(`NEUROGLAIVE (${D.FACTIONS[tok.owner]?.short}): Moved token from ${old} to ${sid}.`);
          toast(`Moved Neuroglaive token to ${sid}!`, 'cyan');
          saveState();
          renderAll();
        } else if (payload.type === 'wormhole-gen') {
          placeGeneratedWormhole(payload.owner || 'allied', payload.whType === 'beta' ? 'beta' : 'alpha', sid);
        }
      });
    });

    // Direct pointer-event drag-to-move for placed generated wormhole pills on the hex map
    svg.querySelectorAll('.whgen-map-pill').forEach(pill => {
      pill.addEventListener('pointerdown', e => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const owner = pill.dataset.whgenMapOwner || 'allied';
        const type = pill.dataset.whgenMapType === 'beta' ? 'beta' : 'alpha';
        const fromSid = pill.dataset.whgenMapFrom || '';
        const startX = e.clientX;
        const startY = e.clientY;
        let didDrag = false;
        let ghost = null;
        let hoverHex = null;

        const clearHover = () => {
          if (hoverHex) {
            hoverHex.classList.remove('drop-target');
            hoverHex = null;
          }
        };

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          pill.classList.remove('dragging');
          if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
          ghost = null;
          clearHover();
        };

        const findHexAt = (x, y) => {
          const stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
          for (const node of stack) {
            if (node && typeof node.closest === 'function') {
              const hex = node.closest('.hex-group');
              if (hex) return hex;
            }
          }
          return null;
        };

        const onMove = ev => {
          if (!didDrag && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
          if (!didDrag) {
            didDrag = true;
            pill.classList.add('dragging');
            ghost = document.createElement('div');
            ghost.className = `whgen-map-ghost ${type}`;
            ghost.textContent = `★ ${type === 'alpha' ? 'α' : 'β'} GEN`;
            document.body.appendChild(ghost);
          }
          if (ghost) {
            ghost.style.left = `${ev.clientX}px`;
            ghost.style.top = `${ev.clientY}px`;
          }
          const target = findHexAt(ev.clientX, ev.clientY);
          if (target !== hoverHex) {
            clearHover();
            if (target) {
              target.classList.add('drop-target');
              hoverHex = target;
            }
          }
        };

        const onUp = ev => {
          const target = didDrag ? findHexAt(ev.clientX, ev.clientY) : null;
          const targetSid = target ? target.dataset.sectorId : '';
          cleanup();
          if (didDrag) {
            suppressNextHexClick = true;
            setTimeout(() => { suppressNextHexClick = false; }, 120);
            if (targetSid && targetSid !== fromSid) {
              placeGeneratedWormhole(owner, type, targetSid);
            }
          }
        };

        const onCancel = () => {
          cleanup();
        };

        e.stopPropagation();
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });
    });
  }

  // ===== RENDER FORCES OVERVIEW PANEL =====
  function renderStoryPoints() {
    const bar = el('story-points-bar');
    if (!bar) return;
    ensureStoryPoints();
    const counts = getStoryPointCounts();
    const alliedLogo = D.FACTION_LOGOS?.allied || '';
    const vuilLogo = D.FACTION_LOGOS?.vuilraith || '';
    const mahactLogo = D.FACTION_LOGOS?.mahact || '';

    const tokensHtml = counts.total === 0
      ? `<span class="muted" style="font-size:10px;">Pool empty (0)</span>`
      : state.storyPoints.map((side, idx) => {
          const isPlayer = side === 'player';
          const tip = isPlayer
            ? `Story Point #${idx + 1} (Player / Allied side) — click to flip to GM side`
            : `Story Point #${idx + 1} (GM / Vuil'raith & Mahact side) — click to flip to Player side`;
          return `
            <button type="button" class="sp-token ${isPlayer ? 'player' : 'gm'}" data-sp-flip="${idx}" title="${esc(tip)}" aria-label="${esc(tip)}">
              ${isPlayer
                ? `<img class="sp-token-img" src="${alliedLogo}" alt="Player Story Point" />`
                : `<img class="sp-token-img sp-half-left" src="${vuilLogo}" alt="Vuil'raith half" />
                   <img class="sp-token-img sp-half-right" src="${mahactLogo}" alt="Mahact half" />
                   <span class="sp-divider-line" aria-hidden="true"></span>`}
            </button>`;
        }).join('');

    const rpgsSt = (hasGmAuthority() && window.BELLUM_RPGS) ? window.BELLUM_RPGS.getStatus() : null;
    const showRpgsBadge = Boolean(rpgsSt && (rpgsSt.connected || rpgsSt.error));
    let rpgsBadgeHtml = '';
    if (showRpgsBadge) {
      const rl = rpgsSt.rateLimit || {};
      const badgeCls = rpgsSt.connected ? (rpgsSt.throttled ? 'throttled' : 'connected') : 'error';
      const quotaTip = rl.limit != null && rl.remaining != null ? ` · Quota ${rl.remaining}/${rl.limit}` : '';
      const tip = rpgsSt.connected
        ? `RPG Sessions synced (${rpgsSt.gameName || rpgsSt.gameId})${quotaTip} — click to configure`
        : `RPG Sessions sync error: ${rpgsSt.error} — click to configure`;
      rpgsBadgeHtml = `
        <span class="sp-rpgs-wrap">
          <button type="button" class="sp-rpgs-badge ${badgeCls}" id="sp-rpgs-status" title="${esc(tip)}">RPGS</button>
          ${rpgsSt.connected ? `<button type="button" class="btn btn-xs sp-rpgs-sync-btn" id="sp-rpgs-pull" title="Sync Story Points from RPG Sessions now">↻</button>` : ''}
        </span>`;
    }

    bar.innerHTML = `
      <div class="sp-meta">
        <span class="sp-title">Story Points${rpgsBadgeHtml}</span>
        <span class="sp-counts">
          <span class="sp-count-player">Players: ${counts.player}</span>
          <span class="muted">·</span>
          <span class="sp-count-gm">GM: ${counts.gm}</span>
        </span>
      </div>
      <div class="sp-tokens-row">
        ${tokensHtml}
        ${isGM() ? `
          <div class="sp-gm-controls">
            <button type="button" class="btn btn-xs" id="sp-remove-btn" ${counts.total <= 0 ? 'disabled' : ''} title="Decrease total Story Points (GM)">−</button>
            <button type="button" class="btn btn-xs" id="sp-add-btn" ${counts.total >= 15 ? 'disabled' : ''} title="Increase total Story Points (GM)">+</button>
          </div>` : ''}
      </div>`;

    const rpgsStatusBtn = bar.querySelector('#sp-rpgs-status');
    if (rpgsStatusBtn) {
      rpgsStatusBtn.addEventListener('click', openMultiplayerModal);
    }
    const rpgsPullBtn = bar.querySelector('#sp-rpgs-pull');
    if (rpgsPullBtn) {
      rpgsPullBtn.addEventListener('click', async () => {
        rpgsPullBtn.disabled = true;
        const res = await window.BELLUM_RPGS.pollOnce({ force: true });
        if (res.ok) {
          toast(res.changed ? 'Pulled latest Story Points from RPG Sessions.' : 'Story Points already in sync.', 'cyan');
        } else if (!res.skipped) {
          toast(res.error || 'RPG Sessions sync failed.', 'warn');
        }
        renderStoryPoints();
      });
    }

    bar.querySelectorAll('[data-sp-flip]').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.spFlip);
        if (!Number.isInteger(i) || i < 0 || i >= state.storyPoints.length) return;
        state.storyPoints[i] = state.storyPoints[i] === 'player' ? 'gm' : 'player';
        addLog(`Flipped Story Point #${i + 1} to ${state.storyPoints[i] === 'player' ? 'Player (Allied)' : 'GM'} side.`);
        saveState();
        renderStoryPoints();
        renderAbilitiesPanel();
        renderForces();
      });
    });

    const addBtn = bar.querySelector('#sp-add-btn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (state.storyPoints.length >= 15) return;
        state.storyPoints.push('gm');
        addLog(`GM added a Story Point (total: ${state.storyPoints.length}).`);
        saveState();
        renderStoryPoints();
      });
    }
    const remBtn = bar.querySelector('#sp-remove-btn');
    if (remBtn) {
      remBtn.addEventListener('click', () => {
        if (state.storyPoints.length <= 0) return;
        const gmIdx = state.storyPoints.lastIndexOf('gm');
        if (gmIdx !== -1) state.storyPoints.splice(gmIdx, 1);
        else state.storyPoints.pop();
        addLog(`GM removed a Story Point (total: ${state.storyPoints.length}).`);
        saveState();
        renderStoryPoints();
        renderAbilitiesPanel();
        renderForces();
      });
    }
  }

  // ===== RENDER INITIATIVE ACTIVE TURN BAR & 2-COLUMN LADDER =====
  function renderInitiativeTurnBar() {
    const bar = el('initiative-turn-bar');
    if (!bar) return;
    const init = ensureInitiativeState();
    const pNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    const eligibleIds = init.roundOrder.filter(id => isCharEligibleForInitiative(id));
    const actedSet = new Set([...init.completedIds, ...init.skippedIds]);
    const actedCount = eligibleIds.filter(id => actedSet.has(id)).length;
    const totalEligible = eligibleIds.length;
    const found = init.activeId ? findInitiativeChar(init.activeId) : null;
    const isHiddenNem = found?.kind === 'nemesis' && Boolean(found.char.hiddenFromPlayers);
    const gm = isGM();

    let nextSlotExists = false;
    if (init.activeId && !init.phaseReady) {
      const curIdx = init.roundOrder.indexOf(init.activeId);
      for (let i = curIdx + 1; i < init.roundOrder.length; i++) {
        const cid = init.roundOrder[i];
        if (isCharEligibleForInitiative(cid) && !actedSet.has(cid)) {
          nextSlotExists = true;
          break;
        }
      }
    }

    let spotlightHtml = '';
    let activeLabel = 'Active';
    if (init.phaseReady) {
      activeLabel = 'Phase Ready';
      spotlightHtml = `
        <span class="init-actor-pill phase-ready">
          <span>✓ All ${init.roundsPerPhase} Rounds Complete — Ready for Mass Combat</span>
        </span>
        ${gm ? `
          <button type="button" class="btn btn-xs btn-gold" id="itb-resolve-btn">⚔ Resolve Phase</button>
          <button type="button" class="btn btn-xs" id="itb-restart-btn" title="Restart Initiative at Round 1/2">Restart R1</button>` : ''}`;
    } else if (!found) {
      spotlightHtml = `<span class="init-actor-pill gm-move"><span>No active characters remaining</span></span>`;
    } else if (isHiddenNem && !gm) {
      activeLabel = 'GM Move';
      spotlightHtml = `
        <span class="init-actor-pill gm-move" title="Hidden enemy commander taking a secret action">
          <span class="init-diamond-sm">◈</span>
          <strong>GM Move</strong>
          <span class="muted" style="font-size:9.5px;">Secret action</span>
        </span>`;
    } else if (found.kind === 'pc') {
      const p = found.char;
      activeLabel = p.name;
      const talCount = Object.values(p.talents || {}).filter(v => Number(v) > 0).length;
      spotlightHtml = `
        <span class="init-actor-pill pc" data-init-sec="${esc(p.sector)}" title="Hover to highlight ${esc(p.sector)} · Click to open sector">
          ${renderCharAvatarHtml(p, 'pc', 16)}
          <strong>${esc(p.name)}</strong>
          <span class="pc-sector">${esc(p.sector)}</span>
          ${p.leadershipRanks ? `<span class="pc-stat-tag">L${p.leadershipRanks}</span>` : ''}
          ${talCount ? `<span class="pc-stat-tag">T${talCount}</span>` : ''}
        </span>`;
    } else {
      const n = found.char;
      const isVuil = n.faction === 'vuilraith';
      activeLabel = isHiddenNem ? 'GM Move' : n.name;
      spotlightHtml = `
        <span class="init-actor-pill nemesis ${isVuil ? 'vuilraith' : 'mahact'}" data-init-sec="${esc(n.sector)}" title="Hover to highlight ${esc(n.sector)} · Click to open sector">
          ${renderCharAvatarHtml(n, 'nemesis', 16)}
          <strong>${esc(n.name)}</strong>
          <span class="pc-sector">${esc(n.sector)}</span>
          ${isHiddenNem ? `<span class="nemesis-hidden-tag" title="Hidden from Player View — players see 'GM Move'">Hidden · "GM Move"</span>` : ''}
        </span>`;
    }

    const activeInput = document.activeElement;
    const keepFocus = activeInput && activeInput.id === 'init-note-input';
    const selStart = keepFocus ? activeInput.selectionStart : null;
    const selEnd = keepFocus ? activeInput.selectionEnd : null;

    bar.innerHTML = `
      <div class="init-turn-main">
        <span class="init-round-pill" title="2 initiative rounds run before Phase Resolution">P${pNum} · R${init.round}/${init.roundsPerPhase}</span>
        <span class="muted mono" style="font-size:9.5px;white-space:nowrap;">${init.phaseReady ? `${totalEligible}/${totalEligible}` : `Turn ${Math.min(actedCount + 1, Math.max(1, totalEligible))}/${totalEligible}`}</span>
        ${spotlightHtml}
      </div>
      ${gm && !init.phaseReady ? `
        <div class="init-note-wrap">
          <input type="text" id="init-note-input" class="form-input init-note-input" value="${esc(init.pendingNote || '')}" placeholder="What is ${esc(activeLabel)} doing?" aria-label="Active turn action note" />
          <button type="button" class="btn btn-xs" id="itb-add-note" title="Save this note to the log without advancing the turn">+ Note</button>
        </div>` : ''}
      <div class="init-turn-controls">
        ${gm && !init.phaseReady ? `
          <button type="button" class="btn btn-xs btn-gm-log-toggle ${init.logAsGm ? 'active' : ''}" id="itb-log-gm" title="Toggle whether actions &amp; moves are logged under GM instead of the active character (auto-resets on Next Turn)">Log: ${init.logAsGm ? 'GM' : esc(activeLabel)}</button>
          <button type="button" class="btn btn-xs" id="itb-delay" ${nextSlotExists ? '' : 'disabled'} title="Shift this character 1 spot down for this round only">Delay ↓</button>
          <button type="button" class="btn btn-xs" id="itb-skip" title="Skip this turn for this round and advance">Skip</button>
          <button type="button" class="btn btn-xs btn-gold" id="itb-next" title="Commit note, mark done, and advance to the next slot">Next Turn →</button>` : ''}
        <button type="button" class="btn btn-xs btn-cyan" id="itb-open-order" title="Open the 2-column Initiative Ladder">Order</button>
      </div>
    `;

    // Restore focus if re-rendered while typing
    if (keepFocus) {
      const nextInp = bar.querySelector('#init-note-input');
      if (nextInp) {
        nextInp.focus();
        if (selStart != null && selEnd != null) nextInp.setSelectionRange(selStart, selEnd);
      }
    }

    bar.querySelectorAll('[data-init-sec]').forEach(node => {
      const sid = node.dataset.initSec;
      if (!sid) return;
      node.style.cursor = 'pointer';
      node.addEventListener('mouseenter', () => {
        hoveredSectorId = sid;
        renderHexMap();
      });
      node.addEventListener('mouseleave', () => {
        if (hoveredSectorId === sid) hoveredSectorId = null;
        renderHexMap();
      });
      node.addEventListener('click', () => {
        selectedSectorId = sid;
        renderHexMap();
        openSectorModal(sid);
      });
    });

    const noteInp = bar.querySelector('#init-note-input');
    if (noteInp) {
      noteInp.addEventListener('input', e => {
        state.initiative.pendingNote = e.target.value;
      });
      noteInp.addEventListener('blur', () => {
        saveState();
      });
      noteInp.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (commitInitiativeNote(noteInp.value)) {
            saveState();
            renderAll();
            toast('Action note logged.', 'cyan');
          }
        }
      });
    }
    const addNoteBtn = bar.querySelector('#itb-add-note');
    if (addNoteBtn) {
      addNoteBtn.addEventListener('click', () => {
        const val = noteInp ? noteInp.value : state.initiative.pendingNote;
        if (commitInitiativeNote(val)) {
          saveState();
          renderAll();
          toast('Action note logged.', 'cyan');
        } else {
          toast('Type a note first.', 'warn');
        }
      });
    }
    const gmLogBtn = bar.querySelector('#itb-log-gm');
    if (gmLogBtn) {
      gmLogBtn.addEventListener('click', () => {
        state.initiative.logAsGm = !state.initiative.logAsGm;
        saveState();
        renderInitiativeTurnBar();
      });
    }
    const delayBtn = bar.querySelector('#itb-delay');
    if (delayBtn) delayBtn.addEventListener('click', delayInitiativeTurn);
    const skipBtn = bar.querySelector('#itb-skip');
    if (skipBtn) skipBtn.addEventListener('click', skipInitiativeTurn);
    const nextBtn = bar.querySelector('#itb-next');
    if (nextBtn) nextBtn.addEventListener('click', advanceInitiativeTurn);
    const resolveBtn = bar.querySelector('#itb-resolve-btn');
    if (resolveBtn) resolveBtn.addEventListener('click', () => requestResolvePhase());
    const restartBtn = bar.querySelector('#itb-restart-btn');
    if (restartBtn) restartBtn.addEventListener('click', () => {
      resetInitiativeForNewPhase(true);
      saveState();
      renderAll();
      toast('Initiative restarted at Round 1/2.', 'cyan');
    });
    const orderBtn = bar.querySelector('#itb-open-order');
    if (orderBtn) orderBtn.addEventListener('click', openInitiativePanel);
  }

  function renderInitiativePanel() {
    const body = el('initiative-body');
    const metaEl = el('initiative-header-meta');
    const autoDaysBtn = el('btn-init-auto-days');
    if (!body) return;

    const init = ensureInitiativeState();
    const gm = isGM();
    const eligibleIds = init.roundOrder.filter(id => isCharEligibleForInitiative(id));
    const actedSet = new Set([...init.completedIds, ...init.skippedIds]);
    const doneSet = new Set(init.completedIds);
    const skipSet = new Set(init.skippedIds);
    const delaySet = new Set(init.delayedIds);
    const actedCount = eligibleIds.filter(id => actedSet.has(id)).length;

    if (metaEl) {
      metaEl.textContent = init.phaseReady
        ? '(Ready for Phase)'
        : `(R${init.round}/${init.roundsPerPhase} · ${actedCount}/${eligibleIds.length})`;
    }
    if (autoDaysBtn) {
      autoDaysBtn.textContent = `Auto +10d: ${init.autoAdvanceDays ? 'ON' : 'OFF'}`;
      autoDaysBtn.classList.toggle('btn-gold', Boolean(init.autoAdvanceDays));
    }

    const rowsHtml = init.roundOrder.map((cid, idx) => {
      const found = findInitiativeChar(cid);
      if (!found) return '';
      const ch = found.char;
      const isPc = found.kind === 'pc';
      const isVuil = !isPc && ch.faction === 'vuilraith';
      const isHidden = !isPc && Boolean(ch.hiddenFromPlayers);
      const isElim = ch.status === 'eliminated';
      const isActive = !init.phaseReady && init.activeId === cid;
      const isDone = doneSet.has(cid);
      const isSkipped = skipSet.has(cid);
      const isDelayed = delaySet.has(cid);

      const statusPill = isElim
        ? `<span class="init-status-pill ko">KO</span>`
        : isActive
          ? `<span class="init-status-pill active">▶ Active</span>`
          : isDone
            ? `<span class="init-status-pill done">✓ Done</span>`
            : isSkipped
              ? `<span class="init-status-pill skipped">↷ Skip</span>`
              : isDelayed
                ? `<span class="init-status-pill delayed">↓ Delay</span>`
                : '';

      let cardHtml = '';
      if (!isPc && isHidden && !gm) {
        cardHtml = `
          <div class="init-card gm-move">
            <div class="flex-between wrap" style="gap:4px;">
              <span class="flex-row" style="gap:5px;min-width:0;">
                <span class="init-diamond-sm">◈</span>
                <strong>GM Move</strong>
              </span>
              ${statusPill}
            </div>
          </div>`;
      } else {
        const iconHtml = renderCharAvatarHtml(ch, isPc ? 'pc' : 'nemesis', 16);
        cardHtml = `
          <div class="init-card ${isPc ? 'pc' : `nemesis ${isVuil ? 'vuilraith' : 'mahact'}`}" data-init-sec="${esc(ch.sector || '')}" title="Hover to highlight ${esc(ch.sector || '')}">
            <div class="flex-between wrap" style="gap:4px;">
              <span class="flex-row" style="gap:5px;min-width:0;">
                ${iconHtml}
                <strong class="init-card-name">${esc(ch.name)}</strong>
                ${ch.sector ? `<span class="pc-sector">${esc(ch.sector)}</span>` : ''}
                ${!isPc && isHidden ? `<span class="nemesis-hidden-tag" title="Hidden from Player View">Hidden</span>` : ''}
              </span>
              <span class="flex-row" style="gap:3px;">
                ${statusPill}
                ${gm && !isElim && !isActive ? `<button type="button" class="btn btn-xs init-jump-btn" data-init-jump="${esc(cid)}" title="Jump active spotlight to ${esc(ch.name)}">▶</button>` : ''}
              </span>
            </div>
          </div>`;
      }

      const rowCls = [
        'init-row',
        isActive ? 'is-active' : '',
        isDone ? 'is-done' : '',
        isSkipped ? 'is-skipped' : '',
        isDelayed ? 'is-delayed' : '',
        isElim ? 'is-eliminated' : ''
      ].filter(Boolean).join(' ');

      return `
        <div class="${rowCls}" data-init-id="${esc(cid)}" draggable="${gm ? 'true' : 'false'}">
          <div class="init-slot-cell">
            ${gm ? `<span class="init-grip" title="Drag row to reorder">⋮⋮</span>` : ''}
            <span class="init-slot-num">${idx + 1}</span>
            ${gm ? `
              <span class="init-step-btns">
                <button type="button" class="init-step-btn" data-init-step="-1" data-init-target="${esc(cid)}" ${idx === 0 ? 'disabled' : ''} title="Move up">↑</button>
                <button type="button" class="init-step-btn" data-init-step="1" data-init-target="${esc(cid)}" ${idx === init.roundOrder.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
              </span>` : ''}
          </div>
          <div class="init-col-left">${isPc ? cardHtml : ''}</div>
          <div class="init-col-right">${!isPc ? cardHtml : ''}</div>
        </div>`;
    }).join('');

    body.innerHTML = `
      <div class="init-ladder-head">
        <span>#</span>
        <span style="color:var(--f-allied);">Allied PCs</span>
        <span style="color:var(--f-mahact);">Enemy Nemeses</span>
      </div>
      <div class="init-ladder-list" id="init-ladder-list">
        ${rowsHtml || '<div class="empty-state">No characters available.</div>'}
      </div>
      <div class="muted" style="font-size:9.3px;padding:6px 8px;border-top:1px solid var(--border-subtle);line-height:1.3;">
        ${gm
          ? 'Drag rows to reorder across both sides · Delay shifts 1 spot down for <em>this round only</em> · 2 rounds per phase before Mass Combat.'
          : 'Turn order runs top to bottom (2 rounds per phase before Mass Combat). Hidden enemy slots appear as "GM Move".'}
      </div>
    `;

    body.querySelectorAll('[data-init-sec]').forEach(card => {
      const sid = card.dataset.initSec;
      if (!sid) return;
      card.addEventListener('mouseenter', () => {
        hoveredSectorId = sid;
        renderHexMap();
      });
      card.addEventListener('mouseleave', () => {
        if (hoveredSectorId === sid) hoveredSectorId = null;
        renderHexMap();
      });
    });

    if (!gm) return;

    body.querySelectorAll('[data-init-jump]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        setActiveInitiativeChar(btn.dataset.initJump);
      });
    });
    body.querySelectorAll('[data-init-step]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        stepInitiativeBase(btn.dataset.initTarget, Number(btn.dataset.initStep));
      });
    });

    const clearDropMarks = () => {
      body.querySelectorAll('.init-row').forEach(r => r.classList.remove('drag-over-top', 'drag-over-bottom'));
    };

    body.querySelectorAll('.init-row').forEach(row => {
      const cid = row.dataset.initId;
      row.addEventListener('dragstart', e => {
        initDragCharId = cid;
        row.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', `init:${cid}`);
        }
      });
      row.addEventListener('dragend', () => {
        initDragCharId = null;
        row.classList.remove('is-dragging');
        clearDropMarks();
      });
      row.addEventListener('dragover', e => {
        if (!initDragCharId || initDragCharId === cid) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = row.getBoundingClientRect();
        const isBottom = e.clientY > rect.top + rect.height / 2;
        row.classList.toggle('drag-over-top', !isBottom);
        row.classList.toggle('drag-over-bottom', isBottom);
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over-top', 'drag-over-bottom');
      });
      row.addEventListener('drop', e => {
        if (!initDragCharId || initDragCharId === cid) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const isBottom = e.clientY > rect.top + rect.height / 2;
        const dragged = initDragCharId;
        initDragCharId = null;
        clearDropMarks();
        reorderInitiativeBase(dragged, cid, isBottom);
      });
    });
  }

  function renderOverview() {
    renderStoryPoints();
    renderInitiativeTurnBar();
    const grid = el('overview-grid');
    if (!grid) return;

    const amalgam = D.computeVuilraithAmalgamation(state.sectors, state.vuilraithMaxAmalgamation || 5);
    const totalRegions = state.regions.length;
    const totalSectors = state.sectors.length;
    const amalgamPool = D.computeDicePool([{ size: amalgam.size, quality: amalgam.quality }]);
    const amalgamTip = `Amalgamation Calculation (Vuil'raith Cabal):\n• Size = min(5, sectors controlled) = min(5, ${amalgam.sectorsHeld}) = ${amalgam.size}\n• Quality = min(5, regions with ≥1 controlled sector) = min(5, ${amalgam.regionsHeld.length}) = ${amalgam.quality}\n• Dice Pool: Total = max(Size, Quality) = ${amalgamPool.totalDice}d; Red Challenge (d12) = min(Size, Quality) = ${amalgamPool.yellow}; Purple Difficulty (d8) = ${amalgamPool.green}.\n• Active in every sector/region the Vuil'raith control; mass combat losses replenish quickly up to Amalgamation levels.`;

    const custodian = getSector('C3')?.controller || 'independent';
    const custodianTip = 'Custodian of Mecatol (Controls C3 — Mecatol Rex)\n• Mass Combat: +1 Boost die on all Mass Combat checks.\n• Leadership: Any Leadership checks made by members while their force holds Mecatol Rex gain +2 Boost dice.';
    const custodianBadgeHtml = fk => fk === custodian
      ? `<span class="custodian-badge" title="${esc(custodianTip)}">${dieSvg('boost', 'Boost Die (d6)')}<span>Custodian of Mecatol</span></span>`
      : '';

    const cards = ['allied', 'mahact', 'vuilraith'].map(fk => {
      const fMeta = D.FACTIONS[fk];
      const logo = D.FACTION_LOGOS?.[fk] || '';
      const controlledSectors = state.sectors.filter(s => s.controller === fk).length;
      const fullRegions = state.regions.filter(r => r.sectors.every(sid => getSector(sid)?.controller === fk)).length;

      if (fk === 'vuilraith') {
        return `
          <div class="overview-card vuilraith" data-ov-faction="vuilraith" title="Hover to highlight Vuil'raith controlled sectors (solid) &amp; fleet-only sectors (dashed)">
            <div class="overview-card-head">
              ${logo ? `<img class="overview-logo" src="${logo}" alt="Vuil'raith Cabal" />` : ''}
              <span class="overview-name">${esc(fMeta.name)}</span>
            </div>
            ${custodianBadgeHtml(fk)}
            <div class="overview-stats">
              <div class="overview-stat">
                <span class="overview-stat-label">Regions</span>
                <span class="overview-stat-val">${fullRegions}/${totalRegions}</span>
              </div>
              <div class="overview-stat">
                <span class="overview-stat-label">Sectors</span>
                <span class="overview-stat-val">${controlledSectors}/${totalSectors}</span>
              </div>
            </div>
            <div class="overview-amalgam-box" title="${esc(amalgamTip)}">
              <div class="flex-between" style="gap:4px;">
                <span style="font-size:9.5px;font-weight:800;color:#F3E8FF;letter-spacing:0.04em;">AMALGAMATION</span>
                <span class="mono" style="font-size:9.8px;font-weight:700;color:#E9D5FF;">SZ ${amalgam.size} · Q ${amalgam.quality}</span>
              </div>
              <div class="dice-pool-row" style="gap:4px;">
                <span class="dice-icons">${renderDicePoolHtml(amalgamPool.yellow, amalgamPool.green, 0, true)}</span>
                <span class="mono" style="font-size:9.5px;color:#F3E8FF;">${amalgamPool.yellow}R ${amalgamPool.green}P</span>
              </div>
              <div class="overview-amalgam-formula">SZ=min(5,${amalgam.sectorsHeld}s) · Q=min(5,${amalgam.regionsHeld.length}r)</div>
            </div>
          </div>`;
      }

      const activeFleets = state.fleets.filter(f => f.faction === fk);
      const fleetStrength = activeFleets.reduce((sum, f) => sum + ((Number(f.size) || 0) * (Number(f.quality) || 0)), 0);

      return `
        <div class="overview-card ${fk}" data-ov-faction="${fk}" title="Hover to highlight ${esc(fMeta.short)} controlled sectors (solid) &amp; fleet-only sectors (dashed)">
          <div class="overview-card-head">
            ${logo ? `<img class="overview-logo" src="${logo}" alt="${esc(fMeta.name)}" />` : ''}
            <span class="overview-name">${esc(fMeta.name)}</span>
          </div>
          ${custodianBadgeHtml(fk)}
          <div class="overview-stats">
            <div class="overview-stat">
              <span class="overview-stat-label">Regions</span>
              <span class="overview-stat-val">${fullRegions}/${totalRegions}</span>
            </div>
            <div class="overview-stat">
              <span class="overview-stat-label">Sectors</span>
              <span class="overview-stat-val">${controlledSectors}/${totalSectors}</span>
            </div>
            <div class="overview-stat" title="Sum of (Fleet Size × Fleet Quality) across ${activeFleets.length} active fleet${activeFleets.length === 1 ? '' : 's'}">
              <span class="overview-stat-label">Fleet Str</span>
              <span class="overview-stat-val">${fleetStrength}</span>
            </div>
          </div>
        </div>`;
    });

    grid.innerHTML = cards.join('');

    const clearOvHighlights = () => {
      document.querySelectorAll('.hex-group').forEach(hex => {
        hex.classList.remove(
          'ov-ctrl-allied', 'ov-ctrl-mahact', 'ov-ctrl-vuilraith',
          'ov-fleet-allied', 'ov-fleet-mahact', 'ov-fleet-vuilraith'
        );
      });
    };

    grid.querySelectorAll('[data-ov-faction]').forEach(card => {
      const fk = card.dataset.ovFaction;
      card.addEventListener('mouseenter', () => {
        clearOvHighlights();
        const controlledIds = new Set(state.sectors.filter(s => s.controller === fk).map(s => s.id));
        const fleetIds = new Set(
          state.fleets
            .filter(f => f.faction === fk && f.sector && !controlledIds.has(f.sector))
            .map(f => f.sector)
        );
        controlledIds.forEach(sid => {
          const hex = document.querySelector(`.hex-group[data-sector-id="${sid}"]`);
          if (hex) hex.classList.add(`ov-ctrl-${fk}`);
        });
        fleetIds.forEach(sid => {
          const hex = document.querySelector(`.hex-group[data-sector-id="${sid}"]`);
          if (hex) hex.classList.add(`ov-fleet-${fk}`);
        });
      });
      card.addEventListener('mouseleave', clearOvHighlights);
    });
  }

  // ===== RENDER PC & NEMESIS ROSTER =====
  function renderPcRoster() {
    ensureCharacterData();
    const list = el('pc-roster-list');
    list.innerHTML = state.pcs.map(p => {
      const talCount = Object.values(p.talents || {}).filter(v => Number(v) > 0).length;
      const isElim = p.status === 'eliminated';
      const metaBadges = [
        p.leadershipRanks ? `L${p.leadershipRanks}` : '',
        talCount ? `T${talCount}` : '',
        p.criticalInjuries ? `🩸${p.criticalInjuries}` : ''
      ].filter(Boolean).join(' ');
      const vitalsTip = p.rpgsVitals
        ? [
            p.rpgsVitals.wounds?.max != null ? `Wounds: ${p.rpgsVitals.wounds.cur ?? 0}/${p.rpgsVitals.wounds.max}` : '',
            p.rpgsVitals.strain?.max != null ? `Strain: ${p.rpgsVitals.strain.cur ?? 0}/${p.rpgsVitals.strain.max}` : ''
          ].filter(Boolean).join(', ')
        : '';
      const critsTip = (p.rpgsCritNames || []).length ? `Crits: ${p.rpgsCritNames.join(', ')}` : '';
      const tipParts = [
        `${p.name} (${p.sector})`,
        p.leadershipRanks ? `Leadership: ${p.leadershipRanks}` : '',
        talCount ? `Talents: ${talCount}` : '',
        vitalsTip,
        critsTip,
        (p.abilities || []).length ? `Abilities: ${p.abilities.map(aid => getCharacterAbilityDef(aid)?.name || aid).join(', ')}` : '',
        isElim ? 'ELIMINATED' : 'Click to move or drag onto hex · Click ⚙ to edit talents/stats'
      ].filter(Boolean).join(' — ');
      return `
      <div class="pc-chip ${isElim ? 'char-eliminated' : ''}" draggable="${isElim ? 'false' : 'true'}" data-pc-id="${esc(p.id)}" title="${esc(tipParts)}">
        ${renderCharAvatarHtml(p, 'pc', 18)}
        <span>${esc(p.name)}</span>
        ${metaBadges ? `<span class="pc-stat-tag">${esc(metaBadges)}</span>` : ''}
        <span class="pc-loc-tag">${esc(p.sector || '?')}</span>
        <button type="button" class="pc-gear-btn" data-edit-pc="${esc(p.id)}" title="Edit ${esc(p.name)}'s talents, Leadership, and stats" aria-label="Edit ${esc(p.name)}">⚙</button>
      </div>`;
    }).join('');

    list.querySelectorAll('.pc-chip').forEach(chip => {
      const pcId = chip.dataset.pcId;
      chip.addEventListener('click', e => {
        if (e.target.closest('[data-edit-pc]')) return;
        openMovePcModal(pcId);
      });
      chip.addEventListener('dragstart', e => {
        dragPayload = { type: 'pc', id: pcId };
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', pcId);
      });
      chip.addEventListener('dragend', () => { dragPayload = null; });
    });
    list.querySelectorAll('[data-edit-pc]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        openCharacterEditorModal('pc', btn.dataset.editPc);
      });
    });

    // Nemeses row
    const nemRow = el('nemesis-roster-row');
    const nemList = el('nemesis-roster-list');
    if (nemRow && nemList) {
      const visible = getVisibleNemeses();
      nemRow.style.display = (!isGM() && visible.length === 0) ? 'none' : '';
      nemList.innerHTML = visible.length
        ? visible.map(n => {
            const isElim = n.status === 'eliminated';
            const isVuil = n.faction === 'vuilraith';
            const fl = n.attachedFleetId ? getFleet(n.attachedFleetId) : null;
            const flShort = fl ? fl.name.split(' ')[0] : '';
            const nVitalsTip = n.rpgsVitals
              ? [
                  n.rpgsVitals.wounds?.max != null ? `Wounds: ${n.rpgsVitals.wounds.cur ?? 0}/${n.rpgsVitals.wounds.max}` : '',
                  n.rpgsVitals.strain?.max != null ? `Strain: ${n.rpgsVitals.strain.cur ?? 0}/${n.rpgsVitals.strain.max}` : ''
                ].filter(Boolean).join(', ')
              : '';
            const tip = [
              `NEMESIS: ${n.name} (${D.FACTIONS[n.faction]?.short || n.faction})`,
              `Sector: ${n.sector || '?'}`,
              fl ? `Attached: ${fl.name}` : 'Roaming',
              n.leadershipRanks ? `Leadership: ${n.leadershipRanks}` : '',
              nVitalsTip,
              n.criticalInjuries ? `Crit Injuries: ${n.criticalInjuries}${(n.rpgsCritNames || []).length ? ` (${n.rpgsCritNames.join(', ')})` : ''}` : '',
              (n.abilities || []).length ? `Abilities: ${n.abilities.map(aid => getCharacterAbilityDef(aid)?.name || aid).join(', ')}` : '',
              n.hiddenFromPlayers ? 'HIDDEN (Fog of War — auto-reveals if Allies enter sector)' : '',
              isElim ? 'ELIMINATED' : (isGM() ? 'Click to move or drag onto hex · ⚙ to edit' : 'Revealed Enemy Nemesis')
            ].filter(Boolean).join('\n');
            return `
            <div class="pc-chip nemesis-chip ${isVuil ? 'vuilraith' : 'mahact'} ${n.hiddenFromPlayers ? 'is-hidden' : ''} ${isElim ? 'char-eliminated' : ''}" draggable="${isGM() && !isElim ? 'true' : 'false'}" data-nem-id="${esc(n.id)}" title="${esc(tip)}">
              ${renderCharAvatarHtml(n, 'nemesis', 16)}
              <span>${esc(n.name)}</span>
              ${flShort ? `<span class="nem-fleet-tag">${esc(flShort)}</span>` : ''}
              ${n.criticalInjuries ? `<span class="nemesis-crit-pill">🩸${n.criticalInjuries}</span>` : ''}
              ${n.hiddenFromPlayers && isGM() ? `<span class="nemesis-hidden-tag" title="Hidden from Player Mode (Fog of War)">👁‍🗨</span>` : ''}
              ${isElim ? `<span class="nemesis-elim-tag">KO</span>` : ''}
              <span class="pc-loc-tag">${esc(n.sector || '?')}</span>
              ${isGM() ? `<button type="button" class="pc-gear-btn" data-edit-nem="${esc(n.id)}" title="Edit Nemesis ${esc(n.name)}" aria-label="Edit ${esc(n.name)}">⚙</button>` : ''}
            </div>`;
          }).join('')
        : `<span class="muted" style="font-size:10px;font-style:italic;">${isGM() ? 'No Nemeses yet — click + Nemesis.' : 'None revealed.'}</span>`;

      nemList.querySelectorAll('.nemesis-chip').forEach(chip => {
        const nid = chip.dataset.nemId;
        chip.addEventListener('click', e => {
          if (e.target.closest('[data-edit-nem]')) return;
          if (isGM()) openMoveNemesisModal(nid);
          else openCharacterEditorModal('nemesis', nid);
        });
        if (isGM()) {
          chip.addEventListener('dragstart', e => {
            dragPayload = { type: 'nemesis', id: nid };
            if (e.dataTransfer) e.dataTransfer.setData('text/plain', nid);
          });
          chip.addEventListener('dragend', () => { dragPayload = null; });
        }
      });
      nemList.querySelectorAll('[data-edit-nem]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          openCharacterEditorModal('nemesis', btn.dataset.editNem);
        });
      });
    }

    el('travel-log-count').textContent = String(state.travelLog.length);
  }

  // ===== CHARACTER, NEMESIS & DYNAMIC ABILITY REGISTRY MODALS =====
  function openPcManagerModal() {
    ensureCharacterData();
    const gm = isGM();
    openModal({
      title: 'PC Talents, Leadership & Roster',
      wide: true,
      bodyHtml: `
        <div class="info-callout">
          <span><strong>Both GM and Players</strong> can edit each PC's Leadership ranks, Mass Combat talents, and Critical Injuries. ${gm ? 'GM can also add/remove PCs and assign custom abilities.' : 'Switch to GM Mode to add/remove PCs or assign custom abilities.'}</span>
        </div>
        <div class="pc-mgr-list">
          ${state.pcs.map(p => {
            const activeTals = Object.entries(p.talents || {})
              .filter(([, v]) => Number(v) > 0)
              .map(([tid, v]) => {
                const def = D.MASS_COMBAT_TALENTS?.[tid];
                return def ? (def.ranked ? `${def.name} (${v})` : def.name) : tid;
              });
            const abNames = (p.abilities || []).map(aid => getCharacterAbilityDef(aid)?.name || aid);
            return `
              <div class="pc-mgr-card ${p.status === 'eliminated' ? 'char-eliminated' : ''}">
                <div class="flex-between wrap" style="gap:6px;">
                  <div class="flex-row" style="gap:7px;">
                    ${renderCharAvatarHtml(p, 'pc', 20)}
                    <strong>${esc(p.name)}</strong>
                    <span class="pc-loc-tag">${esc(p.sector || '?')}</span>
                    <span class="speed-pill">Leadership ${p.leadershipRanks || 0}</span>
                    ${p.criticalInjuries ? `<span class="nemesis-crit-pill" title="${esc((p.rpgsCritNames || []).join(', '))}">🩸 ${p.criticalInjuries} Crit</span>` : ''}
                    ${p.rpgsCharId ? `<span class="rpgs-roll-origin-pill" title="Linked to RPG Sessions sheet">RPGS</span>` : ''}
                  </div>
                  <button type="button" class="btn btn-xs btn-cyan" data-mgr-edit-pc="${esc(p.id)}">Edit</button>
                </div>
                <div class="muted" style="font-size:10px;margin-top:3px;">
                  <strong>Talents:</strong> ${activeTals.length ? esc(activeTals.join(', ')) : '<em>None assigned</em>'}
                  ${abNames.length ? ` · <strong>Abilities:</strong> ${esc(abNames.join(', '))}` : ''}
                </div>
              </div>`;
          }).join('')}
        </div>
      `,
      footerHtml: `
        ${gm ? `<button type="button" class="btn btn-gold" id="mgr-add-pc" style="margin-right:auto;">+ Add PC</button>` : ''}
        ${gm && isRpgsReady() ? `<button type="button" class="btn btn-cyan" id="mgr-sync-rpgs">Sync RPGS Sheets ↻</button>` : ''}
        <button type="button" class="btn" id="modal-cancel">Close</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        const addBtn = el('mgr-add-pc');
        if (addBtn) addBtn.addEventListener('click', () => openCharacterEditorModal('pc', null));
        const syncBtn = el('mgr-sync-rpgs');
        if (syncBtn) {
          syncBtn.addEventListener('click', async () => {
            syncBtn.disabled = true;
            syncBtn.textContent = 'Syncing...';
            await syncAllLinkedCharactersFromRpgs({ quiet: false });
            openPcManagerModal();
          });
        }
        body.querySelectorAll('[data-mgr-edit-pc]').forEach(btn => {
          btn.addEventListener('click', () => openCharacterEditorModal('pc', btn.dataset.mgrEditPc));
        });
      }
    });
  }

  function openCharacterEditorModal(role = 'pc', charId = null) {
    ensureCharacterData();
    const isNem = role === 'nemesis';
    const isNew = !charId;
    const gm = isGM();
    // Players can edit PC talents/leadership/crits; Nemeses are GM-editable only
    const readOnly = isNem && !gm;
    const palette = ['#38BDF8', '#F472B6', '#FBBF24', '#34D399', '#A78BFA', '#FB7185', '#EF4444', '#F97316', '#A855F7'];

    const existing = isNew ? null : (isNem ? state.nemeses : state.pcs).find(c => c.id === charId);
    if (!isNew && !existing) return;

    const draft = isNew
      ? {
          id: `${isNem ? 'nem' : 'pc'}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: '',
          abbr: '',
          color: palette[Math.floor(Math.random() * palette.length)],
          faction: isNem ? 'mahact' : 'allied',
          sector: isNem ? 'C3' : (state.pcs[0]?.sector || 'D3'),
          attachedFleetId: null,
          leadershipRanks: 0,
          talents: {},
          abilities: [],
          criticalInjuries: 0,
          status: 'active',
          hiddenFromPlayers: isNem ? true : false
        }
      : clone(existing);
    const normDraft = normalizeCharacterRecord(draft, isNem ? (draft.faction || 'mahact') : 'allied', isNem);
    Object.assign(draft, normDraft);

    const gmIdentity = !readOnly && gm;

    const charDefs = D.GENESYS_CHARACTERISTICS || [
      { key: 'brawn', label: 'Brawn', abbr: 'Br' },
      { key: 'agility', label: 'Agility', abbr: 'Ag' },
      { key: 'intellect', label: 'Intellect', abbr: 'Int' },
      { key: 'cunning', label: 'Cunning', abbr: 'Cun' },
      { key: 'willpower', label: 'Willpower', abbr: 'Will' },
      { key: 'presence', label: 'Presence', abbr: 'Pr' }
    ];
    const medRanksInit = getCharacterSkillRank(draft, 'Medicine');
    const medPoolInit = computeCharacterSkillPool(draft, 'Medicine', 'intellect');

    const talentDefs = Object.values(D.MASS_COMBAT_TALENTS || {});
    const abilityDefs = state.characterAbilities || [];
    const fleetOptsForFaction = fac => state.fleets.filter(f => f.faction === fac && f.size > 0);
    const showRpgsLink = gmIdentity && isRpgsReady();
    const buildRosterOpts = (selectedId) => {
      const roster = (window.BELLUM_RPGS ? window.BELLUM_RPGS.getStatus().cachedRoster : []) || [];
      const hasSel = roster.some(r => r.id === selectedId);
      const opts = [`<option value="">— Not linked to RPG Sessions —</option>`];
      if (!hasSel && selectedId) {
        opts.push(`<option value="${esc(selectedId)}" selected>Linked (${esc(selectedId.slice(0, 8))}…)</option>`);
      }
      roster.forEach(r => {
        const tag = r.characterType === 'adversary' ? ' [NPC]' : ' [PC]';
        opts.push(`<option value="${esc(r.id)}" ${r.id === selectedId ? 'selected' : ''}>${esc(r.name || 'Unnamed')}${tag}</option>`);
      });
      return opts.join('');
    };

    openModal({
      title: readOnly
        ? `Nemesis Intel — ${draft.name}`
        : isNew
          ? (isNem ? 'Create New Enemy Nemesis (GM)' : 'Add Player Character (GM)')
          : `Edit ${isNem ? 'Nemesis' : 'PC'} — ${draft.name}`,
      wide: true,
      bodyHtml: `
        ${showRpgsLink ? `
          <div class="rpgs-link-box">
            <div class="flex-between wrap" style="gap:6px;">
              <span class="form-label" style="margin:0;color:#BAE6FD;">RPG Sessions Sheet Link (Optional)</span>
              <span class="muted mono" style="font-size:9px;" id="ch-rpgs-sync-note">${draft.rpgsLastSyncAt ? `Last synced ${new Date(draft.rpgsLastSyncAt).toLocaleTimeString()}` : 'Pulls Characteristics, Skills, Talents, Crits & Portrait'}</span>
            </div>
            <div class="flex-row wrap" style="gap:5px;">
              <select id="ch-rpgs-link" class="form-select" style="flex:1;min-width:180px;">${buildRosterOpts(draft.rpgsCharId || '')}</select>
              <button type="button" class="btn btn-xs" id="ch-rpgs-load-roster">Load Roster</button>
              <button type="button" class="btn btn-xs btn-cyan" id="ch-rpgs-pull-btn" ${draft.rpgsCharId ? '' : 'disabled'}>Pull Stats ↻</button>
            </div>
          </div>` : ''}
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="ch-name">Name</label>
            <input id="ch-name" class="form-input" value="${esc(draft.name)}" ${gmIdentity ? '' : 'disabled'} placeholder="${isNem ? 'e.g., Admiral Vorok' : 'e.g., Kael'}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-abbr">Token Abbr (1–3 chars)</label>
            <input id="ch-abbr" class="form-input mono" maxlength="3" value="${esc(draft.abbr)}" ${gmIdentity ? '' : 'disabled'} placeholder="Auto" />
          </div>
          ${isNem ? `
            <div class="form-field">
              <label class="form-label" for="ch-faction">Faction</label>
              <select id="ch-faction" class="form-select" ${gmIdentity ? '' : 'disabled'}>
                <option value="mahact" ${draft.faction === 'mahact' ? 'selected' : ''}>Mahact Alliance</option>
                <option value="vuilraith" ${draft.faction === 'vuilraith' ? 'selected' : ''}>Vuil'raith Cabal</option>
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="ch-attached">Attached Fleet (moves with fleet)</label>
              <select id="ch-attached" class="form-select" ${gmIdentity ? '' : 'disabled'}>
                <option value="">None (Roaming)</option>
                ${fleetOptsForFaction(draft.faction).map(f => `<option value="${esc(f.id)}" ${draft.attachedFleetId === f.id ? 'selected' : ''}>${esc(f.name)} (${esc(f.sector || '?')})</option>`).join('')}
              </select>
            </div>` : ''}
          <div class="form-field">
            <label class="form-label" for="ch-sector">Sector</label>
            <select id="ch-sector" class="form-select" ${gmIdentity ? '' : 'disabled'}>
              ${state.sectors.map(s => `<option value="${s.id}" ${s.id === draft.sector ? 'selected' : ''}>${s.id} (${s.regionId})</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-color">Token Color</label>
            <input type="color" id="ch-color" class="form-input" style="height:30px;padding:2px;" value="${esc(draft.color || '#38BDF8')}" ${gmIdentity ? '' : 'disabled'} />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-lead">Leadership Ranks (0–5, Leading the Fight)</label>
            <input type="number" id="ch-lead" class="form-input" min="0" max="5" value="${draft.leadershipRanks || 0}" ${readOnly ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-int">Intellect (1–6, Medicine)</label>
            <input type="number" id="ch-int" class="form-input" min="1" max="6" value="${draft.characteristics.intellect || 2}" ${readOnly ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-med">Medicine Ranks (0–5) <span id="ch-med-pool-preview" class="mono muted" style="font-size:9.5px;margin-left:4px;">(${medPoolInit.proficiency}Y ${medPoolInit.ability}G)</span></label>
            <input type="number" id="ch-med" class="form-input" min="0" max="5" value="${medRanksInit}" ${readOnly ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-crit">Critical Injuries</label>
            <input type="number" id="ch-crit" class="form-input" min="0" max="10" value="${draft.criticalInjuries || 0}" ${readOnly ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-soak">Soak</label>
            <input type="number" id="ch-soak" class="form-input" min="0" max="20" value="${draft.soak || 0}" ${readOnly ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-def-r">Defense (Ranged / Melee)</label>
            <div class="flex-row" style="gap:4px;">
              <input type="number" id="ch-def-r" class="form-input mono" min="0" max="10" value="${draft.rangedDefense || 0}" title="Ranged Defense" placeholder="R" ${readOnly ? 'disabled' : ''} />
              <span class="muted">/</span>
              <input type="number" id="ch-def-m" class="form-input mono" min="0" max="10" value="${draft.meleeDefense || 0}" title="Melee Defense" placeholder="M" ${readOnly ? 'disabled' : ''} />
            </div>
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-w-cur">Wounds (Current / Threshold)</label>
            <div class="flex-row" style="gap:4px;">
              <input type="number" id="ch-w-cur" class="form-input mono" min="0" max="99" value="${draft.rpgsVitals?.wounds?.cur ?? 0}" title="Current Wounds" ${readOnly ? 'disabled' : ''} />
              <span class="muted">/</span>
              <input type="number" id="ch-w-max" class="form-input mono" min="1" max="99" value="${draft.rpgsVitals?.wounds?.max ?? 12}" title="Wound Threshold" ${readOnly ? 'disabled' : ''} />
            </div>
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-s-cur">Strain (Current / Threshold)</label>
            <div class="flex-row" style="gap:4px;">
              <input type="number" id="ch-s-cur" class="form-input mono" min="0" max="99" value="${draft.rpgsVitals?.strain?.cur ?? 0}" title="Current Strain" ${readOnly ? 'disabled' : ''} />
              <span class="muted">/</span>
              <input type="number" id="ch-s-max" class="form-input mono" min="1" max="99" value="${draft.rpgsVitals?.strain?.max ?? 12}" title="Strain Threshold" ${readOnly ? 'disabled' : ''} />
            </div>
          </div>
          <div class="form-field">
            <label class="form-label" for="ch-status">Status</label>
            <select id="ch-status" class="form-select" ${gmIdentity ? '' : 'disabled'}>
              <option value="active" ${draft.status === 'active' ? 'selected' : ''}>Active</option>
              <option value="incapacitated" ${draft.status === 'incapacitated' ? 'selected' : ''}>Incapacitated</option>
              <option value="eliminated" ${draft.status === 'eliminated' ? 'selected' : ''}>Eliminated</option>
            </select>
          </div>
          ${isNem ? `
            <div class="form-field" style="justify-content:flex-end;">
              <label class="flex-row" style="cursor:${gmIdentity ? 'pointer' : 'default'};font-size:11px;padding-bottom:6px;">
                <input type="checkbox" id="ch-hidden" ${draft.hiddenFromPlayers ? 'checked' : ''} ${gmIdentity ? '' : 'disabled'} />
                <span>Hidden from Players (Fog of War)</span>
              </label>
            </div>` : ''}
        </div>

        <details class="ch-stats-details" id="ch-stats-details">
          <summary>
            <span class="form-label" style="margin:0;">All Characteristics &amp; Skill Ranks</span>
            <span id="ch-stats-summary" class="muted mono" style="font-size:9.5px;"></span>
          </summary>
          <div class="ch-char-grid">
            ${charDefs.map(c => `
              <div class="ch-char-box">
                <label for="ch-char-${c.key}" title="${esc(c.label)}">${esc(c.abbr)}</label>
                <input type="number" id="ch-char-${c.key}" class="form-input mono" min="1" max="6" value="${draft.characteristics[c.key] || 2}" data-ch-char="${c.key}" ${readOnly ? 'disabled' : ''} />
              </div>`).join('')}
          </div>
          <div id="ch-skills-grid-wrap"></div>
          ${!readOnly ? `
            <div class="ch-custom-skill-bar">
              <span class="muted" style="font-size:9.5px;font-weight:700;">Add Custom Skill:</span>
              <input type="text" id="ch-custom-skill-name" class="form-input" placeholder="e.g., Knowledge (Lore)" style="flex:1;min-width:130px;padding:2px 6px;font-size:10.5px;" />
              <select id="ch-custom-skill-char" class="form-select" style="width:auto;padding:2px 6px;font-size:10px;">
                ${charDefs.map(c => `<option value="${c.key}">${esc(c.abbr)}</option>`).join('')}
              </select>
              <input type="number" id="ch-custom-skill-rank" class="form-input mono" min="0" max="5" value="1" style="width:44px;padding:2px 4px;font-size:10.5px;" />
              <button type="button" class="btn btn-xs btn-cyan" id="ch-custom-skill-add">+ Add</button>
            </div>` : ''}
        </details>

        <details class="ch-stats-details" id="ch-gear-details">
          <summary>
            <span class="form-label" style="margin:0;">Weapons, Armor, Equipment &amp; Synced Talents</span>
            <span id="ch-gear-summary" class="muted mono" style="font-size:9.5px;"></span>
          </summary>
          <div id="ch-gear-wrap"></div>
          ${!readOnly ? `
            <div class="ch-custom-skill-bar">
              <span class="muted" style="font-size:9.5px;font-weight:700;">+ Weapon:</span>
              <input type="text" id="ch-add-w-name" class="form-input" placeholder="Name" style="flex:1;min-width:100px;padding:2px 6px;font-size:10px;" />
              <input type="text" id="ch-add-w-skill" class="form-input" placeholder="Skill (e.g., Ranged (Light))" style="width:125px;padding:2px 6px;font-size:10px;" />
              <input type="number" id="ch-add-w-dmg" class="form-input mono" placeholder="Dmg" style="width:48px;padding:2px 4px;font-size:10px;" />
              <input type="number" id="ch-add-w-crit" class="form-input mono" placeholder="Crit" style="width:48px;padding:2px 4px;font-size:10px;" />
              <input type="text" id="ch-add-w-range" class="form-input" placeholder="Range" style="width:70px;padding:2px 5px;font-size:10px;" />
              <button type="button" class="btn btn-xs btn-cyan" id="ch-add-w-btn">Add</button>
            </div>
            <div class="ch-custom-skill-bar" style="border-top:none;padding-top:2px;margin-top:4px;">
              <span class="muted" style="font-size:9.5px;font-weight:700;">+ Gear:</span>
              <input type="text" id="ch-add-g-name" class="form-input" placeholder="Item name" style="flex:1;min-width:130px;padding:2px 6px;font-size:10px;" />
              <input type="number" id="ch-add-g-qty" class="form-input mono" min="1" value="1" style="width:48px;padding:2px 4px;font-size:10px;" />
              <button type="button" class="btn btn-xs btn-cyan" id="ch-add-g-btn">Add</button>
            </div>` : ''}
        </details>

        <div class="form-field">
          <label class="form-label">Mass Combat Talents ${readOnly ? '' : '(Editable by ' + (isNem ? 'GM' : 'GM & Players') + ')'}</label>
          <div class="talent-pick-grid">
            ${talentDefs.map(t => {
              const curVal = Number(draft.talents?.[t.id] || 0);
              return `
                <div class="talent-pick-item" title="${esc(t.text)}">
                  <label class="flex-row" style="gap:5px;cursor:${readOnly ? 'default' : 'pointer'};min-width:0;">
                    <input type="checkbox" data-ch-tal="${esc(t.id)}" ${curVal > 0 ? 'checked' : ''} ${readOnly ? 'disabled' : ''} />
                    <span style="font-size:10.5px;"><strong>${esc(t.name)}</strong> <span class="muted">(T${t.tier})</span></span>
                  </label>
                  ${t.ranked ? `<input type="number" class="form-input mono" style="width:46px;padding:1px 4px;font-size:10px;" min="0" max="${t.maxRank || 5}" value="${curVal}" data-ch-tal-rank="${esc(t.id)}" ${readOnly ? 'disabled' : ''} title="Ranks in ${esc(t.name)}" />` : ''}
                  <div class="muted" style="font-size:9px;grid-column:1/-1;line-height:1.25;">${esc(t.text)}</div>
                </div>`;
            }).join('')}
          </div>
        </div>

        <div class="form-field">
          <div class="flex-between">
            <label class="form-label" style="margin:0;">Assigned Special &amp; Custom Abilities</label>
            ${gm ? `<button type="button" class="btn btn-xs" id="ch-open-ab-reg">Manage Registry</button>` : ''}
          </div>
          <div class="talent-pick-grid">
            ${abilityDefs.map(ab => {
              const checked = (draft.abilities || []).includes(ab.id);
              const effLbl = getAbilityEffectLabel(ab.effectType);
              const trigStr = (ab.triggers || []).map(tr => D.ABILITY_TRIGGER_LABELS?.[tr] || tr).join(', ');
              return `
                <label class="talent-pick-item" style="cursor:${gmIdentity ? 'pointer' : 'default'};">
                  <span class="flex-row" style="gap:5px;">
                    <input type="checkbox" data-ch-ab="${esc(ab.id)}" ${checked ? 'checked' : ''} ${gmIdentity ? '' : 'disabled'} />
                    <strong style="font-size:10.5px;">${esc(ab.name)}</strong>
                    ${ab.builtin ? `<span class="speed-pill" style="font-size:8px;padding:0 4px;">Built-in</span>` : ''}
                  </span>
                  <div class="muted" style="font-size:9px;grid-column:1/-1;line-height:1.25;">
                    ${esc(ab.description || '')}
                    ${effLbl ? ` <span style="color:#7DD3FC;">[${esc(effLbl)}]</span>` : ''}
                    ${trigStr ? ` <em>(${esc(trigStr)})</em>` : ''}
                  </div>
                </label>`;
            }).join('')}
          </div>
        </div>
      `,
      footerHtml: `
        ${!isNew && gm ? `<button type="button" class="btn btn-danger" id="ch-delete-btn" style="margin-right:auto;">Delete ${isNem ? 'Nemesis' : 'PC'}</button>` : ''}
        <button type="button" class="btn" id="modal-cancel">${readOnly ? 'Close' : 'Cancel'}</button>
        ${!readOnly ? `<button type="button" class="btn btn-gold" id="ch-save-btn">${isNew ? `Create ${isNem ? 'Nemesis' : 'PC'}` : 'Save Changes'}</button>` : ''}
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        const regBtn = body.querySelector('#ch-open-ab-reg');
        if (regBtn) regBtn.addEventListener('click', openAbilityRegistryModal);

        const charAbbrByKey = Object.fromEntries(charDefs.map(c => [c.key, c.abbr]));
        const setSkillRankInDraft = (skillName, rank, charKey = '') => {
          const clean = String(skillName || '').trim();
          const nk = normSkillKey(clean);
          if (!nk) return;
          const r = Math.max(0, Math.min(5, Math.round(Number(rank) || 0)));
          const canonical = nk === 'leadership' ? 'Leadership' : (nk === 'medicine' ? 'Medicine' : clean);
          // Remove any differently-cased duplicate
          Object.keys(draft.skills).forEach(existingKey => {
            if (normSkillKey(existingKey) === nk && existingKey !== canonical) {
              delete draft.skills[existingKey];
            }
          });
          if (r > 0) draft.skills[canonical] = r;
          else delete draft.skills[canonical];
          if (nk === 'leadership') draft.leadershipRanks = r;
          if (charKey) {
            Object.keys(draft.skillCharacteristics).forEach(ek => {
              if (normSkillKey(ek) === nk && ek !== canonical) delete draft.skillCharacteristics[ek];
            });
            draft.skillCharacteristics[canonical] = String(charKey).toLowerCase();
          }
        };

        const findCharKeyForSkill = (skillName, fallback = 'intellect') => {
          const nk = normSkillKey(skillName);
          for (const [k, v] of Object.entries(draft.skillCharacteristics || {})) {
            if (normSkillKey(k) === nk && v) return String(v).toLowerCase();
          }
          return getDefaultSkillCharacteristic(skillName, fallback);
        };

        const updateMedPreview = () => {
          const pv = body.querySelector('#ch-med-pool-preview');
          if (!pv) return;
          const pool = computeCharacterSkillPool(draft, 'Medicine', 'intellect');
          const extras = [];
          if (pool.boost > 0) extras.push(`${pool.boost}B`);
          if (pool.setback > 0) extras.push(`${pool.setback}K`);
          pv.textContent = `(${pool.proficiency}Y ${pool.ability}G${extras.length ? ` ${extras.join(' ')}` : ''})`;
        };

        const updateStatsSummary = () => {
          const sumEl = body.querySelector('#ch-stats-summary');
          if (!sumEl) return;
          const charStr = charDefs.map(c => `${c.abbr} ${draft.characteristics[c.key] || 2}`).join(' · ');
          const trainedCount = Object.values(draft.skills || {}).filter(v => Number(v) > 0).length;
          sumEl.textContent = `${charStr} · ${trainedCount} trained`;
        };

        const renderSkillsGrid = () => {
          const wrap = body.querySelector('#ch-skills-grid-wrap');
          if (!wrap) return;
          const defaults = D.DEFAULT_GENESYS_SKILLS || [];
          const defaultKeys = new Set(defaults.map(d => normSkillKey(d.name)));
          const byCat = { General: [], Social: [], Combat: [], Knowledge: [], 'Custom / Setting': [] };
          defaults.forEach(d => {
            const cat = byCat[d.category] ? d.category : 'General';
            byCat[cat].push({
              name: d.name,
              characteristic: findCharKeyForSkill(d.name, d.characteristic),
              ranks: getCharacterSkillRank(draft, d.name)
            });
          });
          Object.keys(draft.skills || {}).forEach(skName => {
            const nk = normSkillKey(skName);
            if (!nk || defaultKeys.has(nk)) return;
            const ck = findCharKeyForSkill(skName, 'intellect');
            const already = byCat['Custom / Setting'].some(x => normSkillKey(x.name) === nk);
            if (!already) {
              byCat['Custom / Setting'].push({
                name: skName,
                characteristic: ck,
                ranks: getCharacterSkillRank(draft, skName)
              });
            }
          });
          byCat['Custom / Setting'].sort((a, b) => a.name.localeCompare(b.name));

          wrap.innerHTML = Object.entries(byCat)
            .filter(([, list]) => list.length > 0)
            .map(([cat, list]) => `
              <div class="ch-skill-cat-title">${esc(cat)}</div>
              <div class="ch-skill-grid">
                ${list.map(sk => `
                  <div class="ch-skill-row ${sk.ranks > 0 ? 'trained' : ''}" data-ch-skill-row="${esc(normSkillKey(sk.name))}">
                    <span class="ch-skill-label" title="${esc(sk.name)} (${esc(charAbbrByKey[sk.characteristic] || sk.characteristic)})">${esc(sk.name)} <span class="muted">(${esc(charAbbrByKey[sk.characteristic] || sk.characteristic)})</span></span>
                    <input type="number" class="form-input mono" min="0" max="5" value="${sk.ranks}" data-ch-skill="${esc(sk.name)}" data-ch-skill-char="${esc(sk.characteristic)}" ${readOnly ? 'disabled' : ''} />
                  </div>`).join('')}
              </div>`).join('');

          wrap.querySelectorAll('[data-ch-skill]').forEach(inp => {
            inp.addEventListener('input', () => {
              const skName = inp.dataset.chSkill;
              const skChar = inp.dataset.chSkillChar || '';
              const val = Math.max(0, Math.min(5, Math.round(Number(inp.value) || 0)));
              setSkillRankInDraft(skName, val, skChar);
              const row = inp.closest('.ch-skill-row');
              if (row) row.classList.toggle('trained', val > 0);
              const nk = normSkillKey(skName);
              if (nk === 'leadership') {
                const leadEl = body.querySelector('#ch-lead');
                if (leadEl && leadEl.value !== String(val)) leadEl.value = String(val);
              } else if (nk === 'medicine') {
                const medEl = body.querySelector('#ch-med');
                if (medEl && medEl.value !== String(val)) medEl.value = String(val);
                updateMedPreview();
              }
              updateStatsSummary();
            });
          });
          updateStatsSummary();
          updateMedPreview();
        };

        // Top-level quick fields <-> expandable submenu two-way sync
        const leadTopEl = body.querySelector('#ch-lead');
        const intTopEl = body.querySelector('#ch-int');
        const medTopEl = body.querySelector('#ch-med');
        if (leadTopEl) {
          leadTopEl.addEventListener('input', () => {
            const val = Math.max(0, Math.min(5, Math.round(Number(leadTopEl.value) || 0)));
            setSkillRankInDraft('Leadership', val, findCharKeyForSkill('Leadership', 'presence'));
            body.querySelectorAll('[data-ch-skill]').forEach(inp => {
              if (normSkillKey(inp.dataset.chSkill) === 'leadership') {
                inp.value = String(val);
                inp.closest('.ch-skill-row')?.classList.toggle('trained', val > 0);
              }
            });
            updateStatsSummary();
          });
        }
        if (intTopEl) {
          intTopEl.addEventListener('input', () => {
            const val = Math.max(1, Math.min(6, Math.round(Number(intTopEl.value) || 2)));
            draft.characteristics.intellect = val;
            const subInt = body.querySelector('[data-ch-char="intellect"]');
            if (subInt && subInt.value !== String(val)) subInt.value = String(val);
            updateMedPreview();
            updateStatsSummary();
          });
        }
        if (medTopEl) {
          medTopEl.addEventListener('input', () => {
            const val = Math.max(0, Math.min(5, Math.round(Number(medTopEl.value) || 0)));
            setSkillRankInDraft('Medicine', val, findCharKeyForSkill('Medicine', 'intellect'));
            body.querySelectorAll('[data-ch-skill]').forEach(inp => {
              if (normSkillKey(inp.dataset.chSkill) === 'medicine') {
                inp.value = String(val);
                inp.closest('.ch-skill-row')?.classList.toggle('trained', val > 0);
              }
            });
            updateMedPreview();
            updateStatsSummary();
          });
        }
        body.querySelectorAll('[data-ch-char]').forEach(inp => {
          inp.addEventListener('input', () => {
            const ck = inp.dataset.chChar;
            const val = Math.max(1, Math.min(6, Math.round(Number(inp.value) || 2)));
            draft.characteristics[ck] = val;
            if (ck === 'intellect' && intTopEl && intTopEl.value !== String(val)) {
              intTopEl.value = String(val);
            }
            updateMedPreview();
            updateStatsSummary();
          });
        });

        const addCustomSkillBtn = body.querySelector('#ch-custom-skill-add');
        if (addCustomSkillBtn) {
          addCustomSkillBtn.addEventListener('click', () => {
            const nameInp = body.querySelector('#ch-custom-skill-name');
            const charSel = body.querySelector('#ch-custom-skill-char');
            const rankInp = body.querySelector('#ch-custom-skill-rank');
            const rawName = String(nameInp?.value || '').trim();
            if (!rawName) { toast('Enter a skill name first.', 'warn'); return; }
            const ck = charSel?.value || 'intellect';
            const r = Math.max(0, Math.min(5, Math.round(Number(rankInp?.value) || 1)));
            setSkillRankInDraft(rawName, r, ck);
            if (nameInp) nameInp.value = '';
            renderSkillsGrid();
            const nk = normSkillKey(rawName);
            if (nk === 'leadership' && leadTopEl) leadTopEl.value = String(r);
            if (nk === 'medicine' && medTopEl) medTopEl.value = String(r);
            toast(`Added skill "${rawName}" (${r}).`, 'cyan');
          });
        }

        renderSkillsGrid();

        const renderGearPreview = () => {
          const sumEl = body.querySelector('#ch-gear-summary');
          const wrap = body.querySelector('#ch-gear-wrap');
          const wCount = (draft.weapons || []).length;
          const aCount = (draft.armor || []).length;
          const gCount = (draft.equipment || []).length;
          const tCount = (draft.allTalents || []).length;
          if (sumEl) sumEl.textContent = `${wCount} Wpn · ${aCount} Arm · ${gCount} Gear · ${tCount} Tal`;
          if (!wrap) return;
          const parts = [];
          if (wCount) {
            parts.push(`<div class="ch-skill-cat-title">Weapons (${wCount})</div>` + draft.weapons.map((w, idx) => `
              <div class="char-hud-gear-row flex-between" style="gap:6px;margin-bottom:3px;">
                <span><strong>${esc(w.name)}</strong> <span class="muted">${esc(w.skillName || '')}${w.damageTotal != null ? ` · Dmg ${w.damageTotal}` : ''}${w.critRating != null ? ` · Crit ${w.critRating}` : ''}${w.range ? ` · ${esc(w.range)}` : ''}</span></span>
                ${!readOnly ? `<button type="button" class="btn btn-xs" data-ch-del-w="${idx}" title="Remove weapon">✕</button>` : ''}
              </div>`).join(''));
          }
          if (aCount) {
            parts.push(`<div class="ch-skill-cat-title">Armor (${aCount})</div>` + draft.armor.map((a, idx) => `
              <div class="char-hud-gear-row flex-between" style="gap:6px;margin-bottom:3px;">
                <span><strong>${esc(a.name)}</strong> <span class="muted">Soak ${a.soak || 0} · Def ${a.defense || 0}</span></span>
                ${!readOnly ? `<button type="button" class="btn btn-xs" data-ch-del-a="${idx}" title="Remove armor">✕</button>` : ''}
              </div>`).join(''));
          }
          if (gCount) {
            parts.push(`<div class="ch-skill-cat-title">Equipment (${gCount})</div>` + draft.equipment.map((g, idx) => `
              <div class="char-hud-gear-row flex-between" style="gap:6px;margin-bottom:3px;">
                <span><strong>${esc(g.name)}</strong>${g.quantity > 1 ? ` ×${g.quantity}` : ''}</span>
                ${!readOnly ? `<button type="button" class="btn btn-xs" data-ch-del-g="${idx}" title="Remove item">✕</button>` : ''}
              </div>`).join(''));
          }
          if (tCount) {
            parts.push(`<div class="ch-skill-cat-title">Synced Sheet Talents (${tCount})</div>` + draft.allTalents.map(t => `
              <div class="char-hud-gear-row" style="margin-bottom:3px;">
                <strong>${esc(t.name)}</strong>${t.ranked && t.ranks > 1 ? ` (Rank ${t.ranks})` : ''}${t.activationType ? ` <span class="muted">· ${esc(t.activationType)}</span>` : ''}
                ${t.summary ? `<div class="muted" style="font-size:9px;">${esc(t.summary)}</div>` : ''}
              </div>`).join(''));
          }
          wrap.innerHTML = parts.length ? parts.join('') : '<div class="muted" style="font-size:10px;">No weapons, gear, or synced talents yet — pull from RPG Sessions or add manually below.</div>';
          wrap.querySelectorAll('[data-ch-del-w]').forEach(b => b.addEventListener('click', () => {
            draft.weapons.splice(Number(b.dataset.chDelW), 1);
            renderGearPreview();
          }));
          wrap.querySelectorAll('[data-ch-del-a]').forEach(b => b.addEventListener('click', () => {
            draft.armor.splice(Number(b.dataset.chDelA), 1);
            renderGearPreview();
          }));
          wrap.querySelectorAll('[data-ch-del-g]').forEach(b => b.addEventListener('click', () => {
            draft.equipment.splice(Number(b.dataset.chDelG), 1);
            renderGearPreview();
          }));
        };
        const addWBtn = body.querySelector('#ch-add-w-btn');
        if (addWBtn) {
          addWBtn.addEventListener('click', () => {
            const name = String(body.querySelector('#ch-add-w-name')?.value || '').trim();
            if (!name) { toast('Enter a weapon name.', 'warn'); return; }
            const skillName = String(body.querySelector('#ch-add-w-skill')?.value || 'Ranged (Light)').trim();
            const dmgRaw = body.querySelector('#ch-add-w-dmg')?.value;
            const critRaw = body.querySelector('#ch-add-w-crit')?.value;
            const range = String(body.querySelector('#ch-add-w-range')?.value || '').trim();
            draft.weapons = Array.isArray(draft.weapons) ? draft.weapons : [];
            draft.weapons.push({
              id: `w_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              name,
              skillName,
              damage: dmgRaw !== '' ? Number(dmgRaw) : null,
              damageTotal: dmgRaw !== '' ? Number(dmgRaw) : null,
              critRating: critRaw !== '' ? Number(critRaw) : null,
              range,
              carryState: 'equipped',
              dicePool: null,
              qualities: []
            });
            ['#ch-add-w-name', '#ch-add-w-dmg', '#ch-add-w-crit', '#ch-add-w-range'].forEach(sel => {
              const elx = body.querySelector(sel);
              if (elx) elx.value = '';
            });
            renderGearPreview();
          });
        }
        const addGBtn = body.querySelector('#ch-add-g-btn');
        if (addGBtn) {
          addGBtn.addEventListener('click', () => {
            const name = String(body.querySelector('#ch-add-g-name')?.value || '').trim();
            if (!name) { toast('Enter an item name.', 'warn'); return; }
            const qty = Math.max(1, Math.round(Number(body.querySelector('#ch-add-g-qty')?.value) || 1));
            draft.equipment = Array.isArray(draft.equipment) ? draft.equipment : [];
            draft.equipment.push({
              id: `g_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              name,
              quantity: qty,
              encumbrance: 0,
              carryState: 'carried'
            });
            const elN = body.querySelector('#ch-add-g-name');
            if (elN) elN.value = '';
            renderGearPreview();
          });
        }
        renderGearPreview();

        // RPG Sessions Sheet Link handlers (GM only when connected)
        const rpgsSel = body.querySelector('#ch-rpgs-link');
        const rpgsLoadBtn = body.querySelector('#ch-rpgs-load-roster');
        const rpgsPullBtn = body.querySelector('#ch-rpgs-pull-btn');
        const rpgsNote = body.querySelector('#ch-rpgs-sync-note');
        if (rpgsSel && rpgsPullBtn) {
          rpgsSel.addEventListener('change', () => {
            draft.rpgsCharId = rpgsSel.value || null;
            rpgsPullBtn.disabled = !draft.rpgsCharId;
          });
        }
        if (rpgsLoadBtn && rpgsSel) {
          rpgsLoadBtn.addEventListener('click', async () => {
            rpgsLoadBtn.disabled = true;
            rpgsLoadBtn.textContent = 'Loading...';
            const rRes = await window.BELLUM_RPGS.fetchRoster();
            if (rRes.ok) {
              rpgsSel.innerHTML = buildRosterOpts(draft.rpgsCharId || rpgsSel.value || '');
              if (rpgsPullBtn) rpgsPullBtn.disabled = !rpgsSel.value;
              toast(`Loaded ${rRes.roster.length} character(s) from RPG Sessions.`, 'cyan');
            } else {
              toast(rRes.error || 'Could not load RPG Sessions roster.', 'warn');
            }
            rpgsLoadBtn.disabled = false;
            rpgsLoadBtn.textContent = 'Load Roster';
          });
        }
        if (rpgsPullBtn && rpgsSel) {
          rpgsPullBtn.addEventListener('click', async () => {
            const cid = rpgsSel.value;
            if (!cid) return;
            rpgsPullBtn.disabled = true;
            rpgsPullBtn.textContent = 'Pulling...';
            const dRes = await window.BELLUM_RPGS.fetchCharacterDetail(cid);
            if (dRes.ok && dRes.character) {
              const mapped = window.BELLUM_RPGS.mapCharacterSheetToBellum(dRes.character, D.MASS_COMBAT_TALENTS);
              if (mapped) {
                draft.rpgsCharId = cid;
                draft.portraitUrl = mapped.portraitUrl || draft.portraitUrl || '';
                draft.species = mapped.species || '';
                draft.career = mapped.career || '';
                draft.specialization = mapped.specialization || '';
                draft.soak = mapped.soak ?? draft.soak ?? 0;
                draft.meleeDefense = mapped.meleeDefense ?? draft.meleeDefense ?? 0;
                draft.rangedDefense = mapped.rangedDefense ?? draft.rangedDefense ?? 0;
                draft.weapons = clone(mapped.weapons || []);
                draft.armor = clone(mapped.armor || []);
                draft.equipment = clone(mapped.equipment || []);
                draft.allTalents = clone(mapped.allTalents || []);
                draft.crits = clone(mapped.crits || []);
                draft.rpgsCritNames = mapped.critNames || [];
                draft.rpgsVitals = {
                  wounds: {
                    cur: mapped.wounds?.cur ?? draft.rpgsVitals?.wounds?.cur ?? 0,
                    max: mapped.wounds?.max ?? draft.rpgsVitals?.wounds?.max ?? 12
                  },
                  strain: {
                    cur: mapped.strain?.cur ?? draft.rpgsVitals?.strain?.cur ?? 0,
                    max: mapped.strain?.max ?? draft.rpgsVitals?.strain?.max ?? 12
                  }
                };
                draft.rpgsLastSyncAt = new Date().toISOString();
                if (mapped.characteristics && typeof mapped.characteristics === 'object') {
                  charDefs.forEach(c => {
                    const mv = Number(mapped.characteristics[c.key]);
                    if (Number.isFinite(mv) && mv > 0) draft.characteristics[c.key] = Math.max(1, Math.min(6, Math.round(mv)));
                  });
                }
                const nextSkills = {};
                Object.entries(mapped.skills || {}).forEach(([k, v]) => {
                  const r = Math.max(0, Math.min(5, Math.round(Number(v) || 0)));
                  if (r > 0) nextSkills[k] = r;
                });
                draft.skills = nextSkills;
                draft.skillCharacteristics = { ...(mapped.skillCharacteristics || {}) };
                draft.rpgsSkillPools = clone(mapped.skillDicePools || {});
                draft.leadershipRanks = Math.max(0, Math.min(5, Math.round(Number(mapped.leadershipRanks) || 0)));
                if (draft.leadershipRanks > 0) draft.skills.Leadership = draft.leadershipRanks;

                if (leadTopEl) leadTopEl.value = String(draft.leadershipRanks);
                if (intTopEl) intTopEl.value = String(draft.characteristics.intellect || 2);
                const pulledMed = getCharacterSkillRank(draft, 'Medicine');
                if (medTopEl) medTopEl.value = String(pulledMed);
                body.querySelector('#ch-crit').value = String(mapped.criticalInjuries);
                const setVal = (sel, v) => { const e = body.querySelector(sel); if (e) e.value = String(v); };
                setVal('#ch-soak', draft.soak);
                setVal('#ch-def-r', draft.rangedDefense);
                setVal('#ch-def-m', draft.meleeDefense);
                setVal('#ch-w-cur', draft.rpgsVitals.wounds.cur);
                setVal('#ch-w-max', draft.rpgsVitals.wounds.max);
                setVal('#ch-s-cur', draft.rpgsVitals.strain.cur);
                setVal('#ch-s-max', draft.rpgsVitals.strain.max);
                charDefs.forEach(c => {
                  const elC = body.querySelector(`[data-ch-char="${c.key}"]`);
                  if (elC) elC.value = String(draft.characteristics[c.key] || 2);
                });
                renderSkillsGrid();
                renderGearPreview();
                const nameEl = body.querySelector('#ch-name');
                if (nameEl && !nameEl.value.trim() && mapped.rpgsName) nameEl.value = mapped.rpgsName;
                body.querySelectorAll('[data-ch-tal]').forEach(cb => {
                  const tid = cb.dataset.chTal;
                  const val = Number(mapped.talents?.[tid] || 0);
                  cb.checked = val > 0;
                  const rInp = body.querySelector(`[data-ch-tal-rank="${tid}"]`);
                  if (rInp) rInp.value = String(val);
                });
                const trainedN = Object.values(draft.skills).filter(v => Number(v) > 0).length;
                if (rpgsNote) rpgsNote.textContent = `Pulled ${mapped.rpgsName} (${trainedN} skill(s), ${draft.weapons.length} wpn, ${draft.allTalents.length} tal) — click Save`;
                toast(`Pulled full sheet from ${mapped.rpgsName}! Click Save Changes to apply.`, 'cyan');
              }
            } else {
              toast(dRes.error || 'Could not pull character sheet.', 'warn');
            }
            rpgsPullBtn.disabled = !rpgsSel.value;
            rpgsPullBtn.textContent = 'Pull Stats ↻';
          });
        }

        // Sync attached fleet dropdown when faction changes (Nemesis)
        const facSel = body.querySelector('#ch-faction');
        const attSel = body.querySelector('#ch-attached');
        if (facSel && attSel) {
          facSel.addEventListener('change', () => {
            const opts = fleetOptsForFaction(facSel.value);
            attSel.innerHTML = `<option value="">None (Roaming)</option>` + opts.map(f => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.sector || '?')})</option>`).join('');
          });
          attSel.addEventListener('change', () => {
            const fl = getFleet(attSel.value);
            const secSel = body.querySelector('#ch-sector');
            if (fl && fl.sector && secSel) secSel.value = fl.sector;
          });
        }

        // Sync ranked talent checkbox <-> number input
        body.querySelectorAll('[data-ch-tal]').forEach(cb => {
          cb.addEventListener('change', () => {
            const rInp = body.querySelector(`[data-ch-tal-rank="${cb.dataset.chTal}"]`);
            if (rInp) {
              if (cb.checked && Number(rInp.value) === 0) rInp.value = '1';
              if (!cb.checked) rInp.value = '0';
            }
          });
        });
        body.querySelectorAll('[data-ch-tal-rank]').forEach(inp => {
          inp.addEventListener('input', () => {
            const cb = body.querySelector(`[data-ch-tal="${inp.dataset.chTalRank}"]`);
            if (cb) cb.checked = Number(inp.value) > 0;
          });
        });

        const delBtn = el('ch-delete-btn');
        if (delBtn) {
          delBtn.addEventListener('click', () => {
            if (!confirm(`Remove ${draft.name} from the campaign roster?`)) return;
            if (isNem) state.nemeses = state.nemeses.filter(n => n.id !== draft.id);
            else state.pcs = state.pcs.filter(p => p.id !== draft.id);
            addLog(`Removed ${isNem ? 'Nemesis' : 'PC'} ${draft.name}.`);
            saveState();
            renderAll();
            closeModal();
          });
        }

        const saveBtn = el('ch-save-btn');
        if (saveBtn) {
          saveBtn.addEventListener('click', () => {
            const target = isNew ? draft : existing;
            const prevW = target.rpgsVitals?.wounds?.cur ?? 0;
            const prevS = target.rpgsVitals?.strain?.cur ?? 0;
            if (gmIdentity) {
              const nameVal = body.querySelector('#ch-name').value.trim();
              if (!nameVal) { toast('Name is required.', 'warn'); return; }
              target.name = nameVal;
              const abRaw = body.querySelector('#ch-abbr').value.trim();
              target.abbr = (abRaw || nameVal.slice(0, 2)).slice(0, 3);
              target.color = body.querySelector('#ch-color').value || target.color;
              target.sector = body.querySelector('#ch-sector').value;
              target.status = body.querySelector('#ch-status').value;
              if (isNem) {
                target.faction = body.querySelector('#ch-faction').value;
                target.attachedFleetId = body.querySelector('#ch-attached').value || null;
                target.hiddenFromPlayers = body.querySelector('#ch-hidden').checked;
              }
              target.abilities = [...body.querySelectorAll('[data-ch-ab]:checked')].map(cb => cb.dataset.chAb);
              if (showRpgsLink && rpgsSel) {
                target.rpgsCharId = rpgsSel.value || null;
                if (target.rpgsCharId) {
                  if (draft.portraitUrl) target.portraitUrl = draft.portraitUrl;
                  if (Array.isArray(draft.rpgsCritNames)) target.rpgsCritNames = draft.rpgsCritNames;
                  if (draft.rpgsLastSyncAt) target.rpgsLastSyncAt = draft.rpgsLastSyncAt;
                  if (draft.rpgsSkillPools) target.rpgsSkillPools = clone(draft.rpgsSkillPools);
                } else {
                  delete target.portraitUrl;
                  delete target.rpgsCritNames;
                  delete target.rpgsLastSyncAt;
                  delete target.rpgsSkillPools;
                }
              }
            }
            const nextChars = {};
            charDefs.forEach(c => {
              const subEl = body.querySelector(`[data-ch-char="${c.key}"]`);
              const val = subEl ? Number(subEl.value) : Number(draft.characteristics[c.key] || 2);
              nextChars[c.key] = Math.max(1, Math.min(6, Math.round(Number.isFinite(val) ? val : 2)));
            });
            if (intTopEl) {
              const topInt = Math.max(1, Math.min(6, Math.round(Number(intTopEl.value) || nextChars.intellect)));
              nextChars.intellect = topInt;
            }
            target.characteristics = nextChars;

            const savedSkills = {};
            Object.entries(draft.skills || {}).forEach(([k, v]) => {
              const r = Math.max(0, Math.min(5, Math.round(Number(v) || 0)));
              if (r > 0) savedSkills[k] = r;
            });
            const leadVal = Math.max(0, Math.min(5, Math.round(Number(body.querySelector('#ch-lead').value) || 0)));
            const medVal = Math.max(0, Math.min(5, Math.round(Number(medTopEl ? medTopEl.value : getCharacterSkillRank(draft, 'Medicine')) || 0)));
            Object.keys(savedSkills).forEach(k => {
              const nk = normSkillKey(k);
              if ((nk === 'leadership' && k !== 'Leadership') || (nk === 'medicine' && k !== 'Medicine')) delete savedSkills[k];
            });
            if (leadVal > 0) savedSkills.Leadership = leadVal; else delete savedSkills.Leadership;
            if (medVal > 0) savedSkills.Medicine = medVal; else delete savedSkills.Medicine;
            target.skills = savedSkills;
            target.skillCharacteristics = { ...(draft.skillCharacteristics || {}) };
            target.leadershipRanks = leadVal;
            target.species = draft.species || target.species || '';
            target.career = draft.career || target.career || '';
            target.specialization = draft.specialization || target.specialization || '';
            target.soak = Math.max(0, Math.round(Number(body.querySelector('#ch-soak')?.value) || 0));
            target.rangedDefense = Math.max(0, Math.round(Number(body.querySelector('#ch-def-r')?.value) || 0));
            target.meleeDefense = Math.max(0, Math.round(Number(body.querySelector('#ch-def-m')?.value) || 0));
            const nextWCur = Math.max(0, Math.round(Number(body.querySelector('#ch-w-cur')?.value) || 0));
            const nextWMax = Math.max(1, Math.round(Number(body.querySelector('#ch-w-max')?.value) || 12));
            const nextSCur = Math.max(0, Math.round(Number(body.querySelector('#ch-s-cur')?.value) || 0));
            const nextSMax = Math.max(1, Math.round(Number(body.querySelector('#ch-s-max')?.value) || 12));
            target.rpgsVitals = {
              wounds: { cur: nextWCur, max: nextWMax },
              strain: { cur: nextSCur, max: nextSMax }
            };
            target.weapons = clone(draft.weapons || []);
            target.armor = clone(draft.armor || []);
            target.equipment = clone(draft.equipment || []);
            target.allTalents = clone(draft.allTalents || []);
            target.crits = clone(draft.crits || []);
            target.criticalInjuries = Math.max(0, Math.round(Number(body.querySelector('#ch-crit').value) || 0));
            const newTalents = {};
            body.querySelectorAll('[data-ch-tal]').forEach(cb => {
              const tid = cb.dataset.chTal;
              const rInp = body.querySelector(`[data-ch-tal-rank="${tid}"]`);
              if (rInp) {
                const rVal = Math.max(0, Math.min(5, Math.round(Number(rInp.value) || 0)));
                if (rVal > 0) newTalents[tid] = rVal;
              } else if (cb.checked) {
                newTalents[tid] = 1;
              }
            });
            target.talents = newTalents;

            if (isNew) {
              if (isNem) state.nemeses.push(target);
              else state.pcs.push(target);
              addLog(`Created ${isNem ? 'Nemesis' : 'PC'} ${target.name} at ${target.sector}.`, {
                isHiddenGmMove: Boolean(isNem && target.hiddenFromPlayers),
                redactedText: 'GM took an action.'
              });
            } else {
              addLog(`Updated ${isNem ? 'Nemesis' : 'PC'} ${target.name} (Leadership ${target.leadershipRanks}, Int ${target.characteristics.intellect}, Med ${medVal}, Crit ${target.criticalInjuries}).`, {
                isHiddenGmMove: Boolean(isNem && target.hiddenFromPlayers),
                redactedText: 'GM took an action.'
              });
              if (target.rpgsCharId && (prevW !== nextWCur || prevS !== nextSCur)) {
                schedulePushVitalsToRpgs(target);
              }
            }
            syncNemesisFogOfWar();
            ensureInitiativeState();
            saveState();
            renderAll();
            closeModal();
          });
        }
      }
    });
  }

  function openMoveNemesisModal(nemId, preselectedDest = '') {
    ensureCharacterData();
    const nem = state.nemeses.find(n => n.id === nemId);
    if (!nem) return;
    const fleetOpts = state.fleets.filter(f => f.faction === nem.faction && f.size > 0);
    const travelRem = renderAbilityRemindersHtml([nem], 'travel', 'Nemesis Travel Ability Reminders');

    openModal({
      title: `Move Nemesis — ${nem.name}`,
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="mn-dest">Destination Sector</label>
            <select id="mn-dest" class="form-select">
              ${state.sectors.map(s => `<option value="${s.id}" ${s.id === (preselectedDest || nem.sector) ? 'selected' : ''}>${s.id} (${s.regionId})</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="mn-fleet">Attached Fleet</label>
            <select id="mn-fleet" class="form-select">
              <option value="">None (Detach / Roaming)</option>
              ${fleetOpts.map(f => `<option value="${esc(f.id)}" ${nem.attachedFleetId === f.id ? 'selected' : ''}>${esc(f.name)} (${esc(f.sector || '?')})</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label class="flex-row" style="cursor:pointer;font-size:11px;">
              <input type="checkbox" id="mn-hidden" ${nem.hiddenFromPlayers ? 'checked' : ''} />
              <span>Keep Hidden from Players (auto-reveals if Allies occupy destination)</span>
            </label>
          </div>
        </div>
        ${travelRem}
      `,
      footerHtml: `
        <button type="button" class="btn" id="mn-edit-btn" style="margin-right:auto;">Edit Nemesis</button>
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="mn-save-btn">Move Nemesis</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('mn-edit-btn').addEventListener('click', () => openCharacterEditorModal('nemesis', nem.id));
        el('mn-save-btn').addEventListener('click', () => {
          const old = nem.sector;
          nem.sector = body.querySelector('#mn-dest').value;
          nem.attachedFleetId = body.querySelector('#mn-fleet').value || null;
          nem.hiddenFromPlayers = body.querySelector('#mn-hidden').checked;
          addLog(`Nemesis ${nem.name} moved: ${old || '?'} → ${nem.sector}.`, {
            isHiddenGmMove: Boolean(nem.hiddenFromPlayers),
            redactedText: 'GM took an action.'
          });
          syncNemesisFogOfWar();
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  function openAbilityRegistryModal() {
    ensureCharacterData();
    const triggerKeys = Object.keys(D.ABILITY_TRIGGER_LABELS || {});
    let editingId = null;

    function renderReg(body) {
      const editing = editingId ? state.characterAbilities.find(a => a.id === editingId) : null;
      const listHtml = state.characterAbilities.map(ab => {
        const holders = [...state.pcs, ...state.nemeses].filter(c => charHasAbility(c, ab.id)).map(c => c.name);
        const effLbl = getAbilityEffectLabel(ab.effectType);
        const trigStr = (ab.triggers || []).map(tr => D.ABILITY_TRIGGER_LABELS?.[tr] || tr).join(' · ');
        return `
          <div class="pc-mgr-card">
            <div class="flex-between wrap" style="gap:6px;">
              <div class="flex-row wrap" style="gap:5px;">
                <strong>${esc(ab.name)}</strong>
                ${ab.builtin ? `<span class="speed-pill" style="font-size:8.5px;color:#FDE68A;">Built-in</span>` : `<span class="speed-pill" style="font-size:8.5px;color:#7DD3FC;">Custom</span>`}
                ${effLbl ? `<span class="ability-eff-badge">${esc(effLbl)}</span>` : ''}
              </div>
              <div class="flex-row" style="gap:4px;">
                <button type="button" class="btn btn-xs" data-areg-edit="${esc(ab.id)}">Edit</button>
                ${!ab.builtin ? `<button type="button" class="btn btn-xs btn-danger" data-areg-del="${esc(ab.id)}">Delete</button>` : ''}
              </div>
            </div>
            <div class="muted" style="font-size:10px;margin-top:3px;">${esc(ab.description || 'No description.')}</div>
            <div class="muted mono" style="font-size:9px;margin-top:3px;">
              Reminders: ${trigStr || 'None'} · Held by: ${holders.length ? esc(holders.join(', ')) : 'Unassigned'}
            </div>
          </div>`;
      }).join('');

      body.innerHTML = `
        <div class="info-callout">
          <span>Create reusable custom abilities with optional Mass Combat auto-effects and narrative reminder triggers, then assign them to any PC or Nemesis.</span>
        </div>
        <div class="pc-mgr-list" style="max-height:240px;overflow-y:auto;">${listHtml}</div>
        <hr style="border:none;border-top:1px solid rgba(148,163,184,0.2);margin:8px 0;" />
        <div class="form-label" style="color:var(--gold-2);">${editing ? `Edit Ability: ${esc(editing.name)}` : 'Create New Custom Ability'}</div>
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="areg-name">Ability Name</label>
            <input id="areg-name" class="form-input" value="${esc(editing?.name || '')}" placeholder="e.g., Fell Dominion" />
          </div>
          <div class="form-field">
            <label class="form-label" for="areg-eff">Auto-Effect (Mass Combat)</label>
            <select id="areg-eff" class="form-select" ${editing?.builtin ? 'disabled' : ''}>
              ${editing?.builtin
                ? `<option value="${esc(editing.effectType)}" selected>${esc(getAbilityEffectLabel(editing.effectType))}</option>`
                : (D.ABILITY_EFFECT_OPTIONS || []).map(o => `<option value="${esc(o.value)}" ${(editing?.effectType || 'none') === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label" for="areg-desc">Description (shown in reminder cards &amp; tooltips)</label>
            <textarea id="areg-desc" class="form-textarea" rows="2" placeholder="Describe what happens when this ability triggers...">${esc(editing?.description || '')}</textarea>
          </div>
          <div class="form-field full">
            <label class="form-label">Show Narrative Reminder When:</label>
            <div class="flex-row wrap" style="gap:8px;">
              ${triggerKeys.map(tk => {
                const checked = editing ? (editing.triggers || []).includes(tk) : tk === 'mass_combat';
                return `<label class="export-check-pill"><input type="checkbox" data-areg-trig="${esc(tk)}" ${checked ? 'checked' : ''} /><span>${esc(D.ABILITY_TRIGGER_LABELS[tk])}</span></label>`;
              }).join('')}
            </div>
          </div>
        </div>
        <div class="flex-row" style="justify-content:flex-end;gap:6px;margin-top:6px;">
          ${editing ? `<button type="button" class="btn btn-xs" id="areg-cancel-edit">Cancel Edit</button>` : ''}
          <button type="button" class="btn btn-sm btn-gold" id="areg-save-btn">${editing ? 'Save Ability' : '+ Add Ability'}</button>
        </div>
      `;

      body.querySelectorAll('[data-areg-edit]').forEach(btn => {
        btn.addEventListener('click', () => { editingId = btn.dataset.aregEdit; renderReg(body); });
      });
      body.querySelectorAll('[data-areg-del]').forEach(btn => {
        btn.addEventListener('click', () => {
          const aid = btn.dataset.aregDel;
          state.characterAbilities = state.characterAbilities.filter(a => a.id !== aid);
          state.pcs.forEach(p => { p.abilities = (p.abilities || []).filter(x => x !== aid); });
          state.nemeses.forEach(n => { n.abilities = (n.abilities || []).filter(x => x !== aid); });
          if (editingId === aid) editingId = null;
          saveState();
          renderAll();
          renderReg(body);
        });
      });
      const cancelEdit = body.querySelector('#areg-cancel-edit');
      if (cancelEdit) cancelEdit.addEventListener('click', () => { editingId = null; renderReg(body); });
      body.querySelector('#areg-save-btn').addEventListener('click', () => {
        const name = body.querySelector('#areg-name').value.trim();
        if (!name) { toast('Ability name is required.', 'warn'); return; }
        const desc = body.querySelector('#areg-desc').value.trim();
        const triggers = [...body.querySelectorAll('[data-areg-trig]:checked')].map(cb => cb.dataset.aregTrig);
        const effVal = body.querySelector('#areg-eff').value;
        if (editing) {
          editing.name = name;
          editing.description = desc;
          editing.triggers = triggers;
          if (!editing.builtin) editing.effectType = effVal;
          toast(`Updated ability: ${name}.`, 'cyan');
        } else {
          const newId = `ab_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_${Date.now().toString(36).slice(-3)}`;
          state.characterAbilities.push({ id: newId, name, builtin: false, effectType: effVal, triggers, description: desc });
          toast(`Added custom ability: ${name}!`, 'gold');
        }
        editingId = null;
        saveState();
        renderAll();
        renderReg(body);
      });
    }

    openModal({
      title: 'Character & Nemesis Ability Registry',
      wide: true,
      bodyHtml: '',
      footerHtml: `<button type="button" class="btn" id="modal-cancel">Close</button>`,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        renderReg(body);
      }
    });
  }

  // ===== RENDER 3x2 REGION CARDS =====
  function renderRegions() {
    const grid = el('regions-grid');
    if (!grid) return;
    let claimedTotal = 0;

    grid.innerHTML = state.regions.map(r => {
      const regSectors = r.sectors.map(sid => getSector(sid)).filter(Boolean);
      const total = regSectors.length;
      const counts = { allied: 0, mahact: 0, vuilraith: 0, independent: 0 };
      regSectors.forEach(s => { counts[s.controller] = (counts[s.controller] || 0) + 1; });
      claimedTotal += (total - counts.independent);

      let badgeHtml = '';
      if (r.devoured) {
        badgeHtml = `<span class="status-badge devoured">Devoured</span>`;
      } else if (counts.allied === total) {
        badgeHtml = `<span class="status-badge full-allied">Allied Ctrl</span>`;
      } else if (counts.mahact === total) {
        badgeHtml = `<span class="status-badge full-mahact">Mahact Ctrl</span>`;
      } else if (counts.vuilraith === total) {
        badgeHtml = `<span class="status-badge full-vuilraith">Cabal Ctrl</span>`;
      }

      return `
        <article class="region-card ${r.devoured ? 'devoured' : ''}" style="--r-color:${esc(r.color)};" data-region-id="${esc(r.id)}">
          <div class="region-card-head">
            <div class="region-name-wrap">
              <div class="region-title"><span class="region-id-badge">${esc(r.id)}</span>${esc(r.name)}</div>
              <div class="region-sectors-line">${r.sectors.map(sid => `<span class="region-sector-hover-pill" data-reg-sec="${esc(sid)}" title="Hover to highlight ${esc(sid)} on map">${esc(sid)}</span>`).join('<span class="region-sector-sep"> · </span>')}</div>
            </div>
            ${badgeHtml}
          </div>

          <div class="region-counts">
            <span class="count-pill allied">A:${counts.allied}</span>
            <span class="count-pill mahact">M:${counts.mahact}</span>
            <span class="count-pill vuilraith">V:${counts.vuilraith}</span>
            <span class="count-pill indep">I:${counts.independent}/${total}</span>
          </div>

          <div class="region-ability">${(() => {
            const ab = r.strategicAbility;
            if (!ab) return '';
            if (typeof ab === 'string') return esc(ab);
            if (ab.shared) return esc(ab.shared);
            const parts = [];
            if (ab.allied) parts.push(`<div style="margin-bottom:3px;"><strong style="color:#7DD3FC;">Allied:</strong> ${esc(ab.allied)}</div>`);
            if (ab.mahact) parts.push(`<div><strong style="color:#FCA5A5;">Mahact:</strong> ${esc(ab.mahact)}</div>`);
            return parts.join('');
          })()}</div>

          <div class="region-unlocks">
            <div class="unlock-line allied ${r.devoured ? 'devoured-locked' : ''}" title="${r.devoured ? 'LOCKED — Region Devoured by Vuil\'raith: ' : ''}${esc(r.alliedUnlock)}"><strong>Allied</strong><span>${esc(r.alliedUnlock)}</span></div>
            <div class="unlock-line mahact ${r.devoured ? 'devoured-locked' : ''}" title="${r.devoured ? 'LOCKED — Region Devoured by Vuil\'raith: ' : ''}${esc(r.mahactUnlock)}"><strong>Mahact</strong><span>${esc(r.mahactUnlock)}</span></div>
          </div>

          ${isGM() ? `
            <div class="flex-between" style="margin-top:auto;padding-top:2px;">
              <button type="button" class="btn btn-xs" data-edit-region="${esc(r.id)}">Edit Region</button>
              <button type="button" class="btn btn-xs ${r.devoured ? 'btn-gold' : ''}" data-toggle-devour="${esc(r.id)}">${r.devoured ? 'Restore' : 'Devour'}</button>
            </div>` : ''}
        </article>`;
    }).join('');

    el('region-summary-stat').textContent = `${claimedTotal} / ${state.sectors.length} Sectors Claimed`;

    grid.querySelectorAll('[data-edit-region]').forEach(btn => {
      btn.addEventListener('click', () => openRegionEditor(btn.dataset.editRegion));
    });
    grid.querySelectorAll('[data-toggle-devour]').forEach(btn => {
      btn.addEventListener('click', () => {
        const reg = getRegion(btn.dataset.toggleDevour);
        if (!reg) return;
        reg.devoured = !reg.devoured;
        addLog(`${reg.id} (${reg.name}) manually marked ${reg.devoured ? 'DEVOURED' : 'Restored'}.`);
        toast(`${reg.id} (${reg.name}) marked ${reg.devoured ? 'DEVOURED' : 'Restored'}.`, reg.devoured ? 'warn' : 'cyan');
        saveState();
        renderAll();
      });
    });
    grid.querySelectorAll('.region-card[data-region-id]').forEach(card => {
      const rid = card.dataset.regionId;
      card.addEventListener('mouseenter', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.add('bonus-region-hover'));
      });
      card.addEventListener('mouseleave', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.remove('bonus-region-hover'));
      });
    });
    grid.querySelectorAll('[data-reg-sec]').forEach(pill => {
      const sid = pill.dataset.regSec;
      pill.addEventListener('mouseenter', () => {
        hoveredSectorId = sid;
        renderHexMap();
        const rid = getSector(sid)?.regionId;
        if (rid) {
          document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.add('bonus-region-hover'));
        }
      });
      pill.addEventListener('mouseleave', () => {
        if (hoveredSectorId === sid) hoveredSectorId = null;
        renderHexMap();
        const rid = getSector(sid)?.regionId;
        if (rid && pill.closest('.region-card')?.matches(':hover')) {
          document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.add('bonus-region-hover'));
        }
      });
    });
  }

  function jumpToRegionalAbility(regionId, faction) {
    if (!regionId || !faction) return;
    // Ensure faction filter shows this ability
    if (abilityFactionFilter !== 'all' && abilityFactionFilter !== faction) {
      abilityFactionFilter = faction;
      document.querySelectorAll('[data-ab-faction]').forEach(b => b.classList.toggle('active', b.dataset.abFaction === abilityFactionFilter));
    }
    // Ensure status filter won't hide this ability
    const unlockedNow = isRegionUnlockedBy(regionId, faction);
    if ((abilityStatusFilter === 'unlocked' && !unlockedNow) || (abilityStatusFilter === 'locked' && unlockedNow)) {
      abilityStatusFilter = 'both';
      document.querySelectorAll('[data-ab-status]').forEach(b => b.classList.toggle('active', b.dataset.abStatus === abilityStatusFilter));
    }
    // Expand Regional Abilities panel (respecting autoCollapse)
    if (autoCollapse) {
      Object.keys(rightPanelCollapsed).forEach(k => { rightPanelCollapsed[k] = true; });
    }
    rightPanelCollapsed.abilities = false;
    if (typeof syncRightPanelsRef === 'function') syncRightPanelsRef();
    renderAbilitiesPanel();

    const targetKey = `${regionId}:${faction}`;
    const targetCard = document.querySelector(`.ability-card[data-ability-key="${targetKey}"]`);
    if (targetCard) {
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetCard.classList.remove('ability-card-focus');
      // Force reflow so repeat clicks re-trigger the animation
      void targetCard.offsetWidth;
      targetCard.classList.add('ability-card-focus');
      setTimeout(() => targetCard.classList.remove('ability-card-focus'), 2000);
    }
  }

  // ===== RENDER REGIONAL ABILITIES PANEL (UNIFIED) =====
  function renderAbilitiesPanel() {
    const grid = el('abilities-grid');
    if (!grid) return;
    ensureAbilityState();
    syncRegionBonusOwners();

    const cards = [];
    state.regions.forEach(r => {
      const ab = r.strategicAbility || {};
      const alliedTitle = typeof ab === 'object' ? (ab.alliedTitle || '') : '';
      const mahactTitle = typeof ab === 'object' ? (ab.mahactTitle || '') : '';
      const alliedText = typeof ab === 'string' ? ab : (ab.allied || ab.shared || '');
      const mahactText = typeof ab === 'string' ? ab : (ab.mahact || ab.shared || '');
      const alliedUnlocked = isRegionUnlockedBy(r.id, 'allied');
      const mahactUnlocked = isRegionUnlockedBy(r.id, 'mahact');

      const aKey = `${r.id}:allied`;
      const mKey = `${r.id}:mahact`;
      const aUses = Number(state.abilityUses[aKey] || 0);
      const mUses = Number(state.abilityUses[mKey] || 0);

      cards.push({
        key: aKey, region: r, faction: 'allied', factionLabel: 'Allied',
        title: alliedTitle, text: alliedText, unlockText: r.alliedUnlock || 'None',
        unlocked: alliedUnlocked, uses: aUses
      });
      cards.push({
        key: mKey, region: r, faction: 'mahact', factionLabel: 'Mahact',
        title: mahactTitle, text: mahactText, unlockText: r.mahactUnlock || 'None',
        unlocked: mahactUnlocked, uses: mUses
      });
    });

    const filtered = cards.filter(c => {
      if (abilityFactionFilter !== 'all' && c.faction !== abilityFactionFilter) return false;
      if (abilityStatusFilter === 'unlocked' && !c.unlocked) return false;
      if (abilityStatusFilter === 'locked' && c.unlocked) return false;
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No regional abilities match the selected filters.</div>`;
      return;
    }

    grid.innerHTML = filtered.map(c => {
      const r = c.region;
      const regLabel = `${r.name} (${r.id})`;
      const regSectors = r.sectors.map(sid => getSector(sid)).filter(Boolean);
      const total = regSectors.length;
      const counts = { allied: 0, mahact: 0, vuilraith: 0, independent: 0 };
      regSectors.forEach(s => { counts[s.controller] = (counts[s.controller] || 0) + 1; });
      const fullyHeldNow = counts[c.faction] === total;
      const curPhaseNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
      const hasPhaseOv = Boolean(r.phaseOverride && Number(r.phaseOverride.phaseNum) === curPhaseNum && r.phaseOverride.faction === c.faction);
      const hasOngoingOv = Boolean(r.bonusOwner === c.faction && !fullyHeldNow && r.id !== 'R7');
      const stickyRetained = hasOngoingOv && !hasPhaseOv;
      const statusLabel = hasPhaseOv
        ? `Override (P${curPhaseNum})`
        : (c.unlocked ? (stickyRetained ? 'Retained' : 'Unlocked') : 'Locked');

      const spCounts = getStoryPointCounts();
      const canAffordSp = c.faction !== 'allied' || spCounts.player > 0;
      const ngCanPlace = c.unlocked && canAffordSp;

      let extraControls = '';
      if (r.id === 'R4') {
        const myTokens = state.neuroglaiveTokens.filter(t => t.owner === c.faction);
        const ngImg = `<img src="${D.NEUROGLAIVE_BADGE}" alt="Neuroglaive badge" width="16" height="16" style="width:16px;height:16px;border-radius:50%;object-fit:cover;flex-shrink:0;pointer-events:none;border:1px solid ${c.faction === 'allied' ? '#38BDF8' : '#F87171'};" />`;
        extraControls = `
          <div class="ability-mech-row">
            <div class="ng-drag-token ${c.faction} ${ngCanPlace ? '' : 'disabled'}" draggable="${ngCanPlace ? 'true' : 'false'}" data-drag-ng="${c.faction}" title="${!c.unlocked ? 'Neuroglaive (R4) locked' : !canAffordSp ? 'No Player Story Point available' : 'Drag and drop onto any map sector to place a Neuroglaive token (spends 1 Story Point)'}">
              ${ngImg}
              <span>Drag to Place</span>
            </div>
            <button type="button" class="btn btn-xs ${ngCanPlace ? (c.faction === 'allied' ? 'btn-cyan' : 'btn-danger') : ''}" data-ng-place="${c.faction}" ${ngCanPlace ? '' : 'disabled'} title="${!canAffordSp ? 'No Player Story Point available' : 'Click to pick a sector from a dropdown (spends 1 Story Point)'}">Pick Sector</button>
            ${myTokens.map(tok => {
              const canc = tok.owner === 'mahact' && isMahactNeuroglaiveCanceledInSector(tok.sectorId);
              return `<div class="ng-token-pill ${tok.owner} ${canc ? 'canceled' : ''}" draggable="true" data-drag-ng-move="${esc(tok.id)}" title="Drag onto another map sector to move this token">
                ${ngImg}
                <span>${esc(tok.sectorId)}${canc ? " (Canceled)" : ''}</span>
                <button type="button" class="btn btn-xs" style="padding:0 4px;font-size:8.5px;" data-ng-skull="${esc(tok.id)}" title="Enemy 4-Difficulty Skullduggery check (Vuil'raith cannot attempt)">Skullduggery</button>
                ${isGM() ? `<button type="button" class="btn btn-xs btn-danger" style="padding:0 4px;font-size:8.5px;" data-ng-remove="${esc(tok.id)}" title="Remove Neuroglaive token">✕</button>` : ''}
              </div>`;
            }).join('')}
          </div>`;
      } else if (r.id === 'R6') {
        const gw = state.generatedWormholes[c.faction] || { alpha: null, beta: null };
        const whTip = (type, cur) => {
          const sym = type === 'alpha' ? 'α' : 'β';
          if (!c.unlocked) return 'Wormhole Generator (R6) is locked';
          if (!canAffordSp) return 'No Player Story Point available — flip a Story Point to the Player side first';
          return cur
            ? `Currently on ${cur} — drag onto any map sector to move ${sym} wormhole (spends 1 Story Point), or click to pick from list`
            : `Drag onto any map sector to place ${sym} wormhole (spends 1 Story Point), or click to pick from list`;
        };
        extraControls = `
          <div class="ability-mech-row">
            <div class="whgen-drag-pill alpha ${ngCanPlace ? '' : 'disabled'}" draggable="${ngCanPlace ? 'true' : 'false'}" data-drag-whgen="${c.faction}" data-drag-whgen-type="alpha" data-whgen-place="${c.faction}" data-whgen-type="alpha" title="${esc(whTip('alpha', gw.alpha))}">
              <span>⠿ ★ α Alpha</span>${gw.alpha ? `<span class="whgen-loc-tag">${esc(gw.alpha)}</span>` : ''}
            </div>
            ${gw.alpha ? `<button type="button" class="btn btn-xs" style="padding:0 4px;font-size:8.5px;" data-whgen-clear="${c.faction}" data-whgen-type="alpha" title="Remove generated α wormhole from ${esc(gw.alpha)}">✕ α</button>` : ''}
            <div class="whgen-drag-pill beta ${ngCanPlace ? '' : 'disabled'}" draggable="${ngCanPlace ? 'true' : 'false'}" data-drag-whgen="${c.faction}" data-drag-whgen-type="beta" data-whgen-place="${c.faction}" data-whgen-type="beta" title="${esc(whTip('beta', gw.beta))}">
              <span>⠿ ★ β Beta</span>${gw.beta ? `<span class="whgen-loc-tag">${esc(gw.beta)}</span>` : ''}
            </div>
            ${gw.beta ? `<button type="button" class="btn btn-xs" style="padding:0 4px;font-size:8.5px;" data-whgen-clear="${c.faction}" data-whgen-type="beta" title="Remove generated β wormhole from ${esc(gw.beta)}">✕ β</button>` : ''}
          </div>
          ${c.unlocked ? (canAffordSp
            ? `<div class="muted" style="font-size:8.6px;margin-top:2px;">Drag a pill (here or on the map) onto any sector to place/move — spends 1 Story Point.</div>`
            : `<div style="font-size:8.8px;margin-top:2px;color:#FCD34D;font-weight:700;">⚠ 0 Player Story Points — flip a Story Point to the Player side to place or move a wormhole.</div>`) : ''}`;
      }

      const gmOverrideRow = (isGM() && r.id !== 'R7') ? `
        <div class="ability-override-row">
          <span class="muted" style="font-size:8.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;">GM Override:</span>
          <button type="button" class="btn btn-xs ${hasPhaseOv ? 'btn-gold' : ''}" style="padding:0 5px;font-size:8.5px;" data-ab-ov-phase="${esc(r.id)}:${c.faction}" title="Grant ${c.factionLabel} this ability for the remainder of Phase ${curPhaseNum}">Phase</button>
          <button type="button" class="btn btn-xs ${hasOngoingOv ? (c.faction === 'allied' ? 'btn-cyan' : 'btn-danger') : ''}" style="padding:0 5px;font-size:8.5px;" data-ab-ov-ongoing="${esc(r.id)}:${c.faction}" title="Assign ${c.factionLabel} this ability ongoing (until cleared or opposing faction takes full control)">Ongoing</button>
          ${(hasPhaseOv || hasOngoingOv || r.bonusOwner === c.faction) ? `<button type="button" class="btn btn-xs" style="padding:0 5px;font-size:8.5px;" data-ab-ov-clear="${esc(r.id)}" title="Clear manual override / bonus owner for ${esc(r.id)}">Clear</button>` : ''}
        </div>` : '';

      return `
      <article class="ability-card ${c.faction} ${c.unlocked ? 'unlocked' : 'locked'}" data-ability-region="${esc(r.id)}" data-ability-key="${esc(c.key)}">
        <div class="ability-head" style="gap:6px;">
          <span class="ab-faction" style="font-weight:800;display:flex;align-items:center;gap:4px;min-width:0;">
            <span class="region-id-badge" style="background:${esc(r.color)};flex-shrink:0;" title="${esc(regLabel)}">${esc(r.id)}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(regLabel)} — ${c.factionLabel}">${esc(regLabel)}</span>
          </span>
          <span class="ab-status-pill ${c.unlocked ? `unlocked ${c.faction}` : 'locked'}" style="flex-shrink:0;" title="${hasPhaseOv ? `Manually granted for remainder of Phase ${curPhaseNum}` : stickyRetained ? 'Retained until the opposing faction fully controls all sectors in this region' : ''}">${esc(statusLabel)}</span>
        </div>
        <div class="flex-between" style="gap:4px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:5px;font-size:10px;font-weight:800;letter-spacing:0.04em;color:${c.faction === 'allied' ? '#7DD3FC' : '#FCA5A5'};">
            ${r.id === 'R4' ? `<img src="${D.NEUROGLAIVE_BADGE}" alt="Neuroglaive badge" width="20" height="20" style="width:20px;height:20px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1.5px solid ${c.faction === 'allied' ? '#38BDF8' : '#F87171'};box-shadow:0 0 6px ${c.faction === 'allied' ? 'rgba(56,189,248,0.4)' : 'rgba(248,113,113,0.4)'};" />` : ''}
            <span>${esc(c.title || `${c.factionLabel} Ability`)}</span>
          </div>
          <div class="region-counts" style="gap:3px;">
            <span class="count-pill allied" style="font-size:8.5px;padding:0 4px;">A:${counts.allied}</span>
            <span class="count-pill mahact" style="font-size:8.5px;padding:0 4px;">M:${counts.mahact}</span>
            <span class="count-pill vuilraith" style="font-size:8.5px;padding:0 4px;">V:${counts.vuilraith}</span>
            <span class="count-pill indep" style="font-size:8.5px;padding:0 4px;">I:${counts.independent}/${total}</span>
            ${r.devoured ? `<span class="status-badge devoured" style="font-size:8px;padding:0 4px;">Devoured</span>` : ''}
          </div>
        </div>
        <div class="ability-text">${esc(c.text)}</div>
        ${c.unlockText && c.unlockText !== 'None' ? `<div class="unlock-line ${c.faction} ${r.devoured ? 'devoured-locked' : ''}" style="font-size:9px;"><strong>Fleet</strong><span>${esc(c.unlockText)}</span></div>` : ''}
        ${extraControls}
        ${gmOverrideRow}
        ${(() => {
          const isOncePerSession = (r.id === 'R1' && c.faction === 'allied') || r.id === 'R2';
          if (!isOncePerSession && !isGM()) return '';
          return `
        <div class="ability-counter-row">
          <div class="flex-row" style="gap:4px;">
            ${isOncePerSession ? `<span class="ab-count-pill">${c.uses > 0 ? 'Used this session' : 'Ready'}</span>` : ''}
            ${isGM() ? `<button type="button" class="btn btn-xs" style="padding:1px 4px;font-size:8.5px;" data-ab-edit-reg="${esc(r.id)}" title="Edit region">Edit</button>` : ''}
            ${isGM() ? `<button type="button" class="btn btn-xs ${r.devoured ? 'btn-gold' : ''}" style="padding:1px 4px;font-size:8.5px;" data-ab-devour="${esc(r.id)}">${r.devoured ? 'Restore' : 'Devour'}</button>` : ''}
          </div>
          ${isOncePerSession ? `
          <div class="flex-row" style="gap:3px;">
            <button type="button" class="btn btn-xs" style="padding:1px 6px;font-size:9.5px;" data-ab-reset="${esc(c.key)}" ${c.uses > 0 ? '' : 'disabled'} title="Reset once-per-session usage">Reset</button>
          </div>` : ''}
        </div>`;
        })()}
      </article>`;
    }).join('');

    grid.querySelectorAll('.ability-card[data-ability-region]').forEach(card => {
      const rid = card.dataset.abilityRegion;
      if (!rid) return;
      card.addEventListener('mouseenter', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.add('bonus-region-hover'));
      });
      card.addEventListener('mouseleave', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.remove('bonus-region-hover'));
      });
    });

    grid.querySelectorAll('[data-ab-edit-reg]').forEach(btn => {
      btn.addEventListener('click', () => openRegionEditor(btn.dataset.abEditReg));
    });
    grid.querySelectorAll('[data-ab-devour]').forEach(btn => {
      btn.addEventListener('click', () => {
        const reg = getRegion(btn.dataset.abDevour);
        if (!reg) return;
        reg.devoured = !reg.devoured;
        addLog(`${reg.id} (${reg.name}) manually marked ${reg.devoured ? 'DEVOURED' : 'Restored'}.`);
        toast(`${reg.id} (${reg.name}) marked ${reg.devoured ? 'DEVOURED' : 'Restored'}.`, reg.devoured ? 'warn' : 'cyan');
        saveState();
        renderAll();
      });
    });
    grid.querySelectorAll('[data-ab-ov-phase]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [rid, fac] = btn.dataset.abOvPhase.split(':');
        const reg = getRegion(rid);
        if (!reg) return;
        const pNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
        reg.phaseOverride = { faction: fac, phaseNum: pNum };
        addLog(`GM OVERRIDE: Granted ${reg.name} (${reg.id}) ability to ${D.FACTIONS[fac]?.short} for remainder of Phase ${pNum}.`);
        toast(`${reg.id} ability granted to ${D.FACTIONS[fac]?.short} (Phase ${pNum} only).`, 'gold');
        saveState();
        renderAll();
      });
    });
    grid.querySelectorAll('[data-ab-ov-ongoing]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [rid, fac] = btn.dataset.abOvOngoing.split(':');
        const reg = getRegion(rid);
        if (!reg) return;
        reg.bonusOwner = fac;
        reg.phaseOverride = null;
        addLog(`GM OVERRIDE: Assigned ${reg.name} (${reg.id}) ability ongoing to ${D.FACTIONS[fac]?.short}.`);
        toast(`${reg.id} ability assigned ongoing to ${D.FACTIONS[fac]?.short}.`, 'cyan');
        saveState();
        renderAll();
      });
    });
    grid.querySelectorAll('[data-ab-ov-clear]').forEach(btn => {
      btn.addEventListener('click', () => {
        const rid = btn.dataset.abOvClear;
        const reg = getRegion(rid);
        if (!reg) return;
        reg.phaseOverride = null;
        reg.bonusOwner = null;
        syncRegionBonusOwners();
        addLog(`GM OVERRIDE: Cleared manual override for ${reg.name} (${reg.id}).`);
        toast(`Cleared manual override for ${reg.id}.`, 'cyan');
        saveState();
        renderAll();
      });
    });
    grid.querySelectorAll('[data-ng-place]').forEach(btn => {
      btn.addEventListener('click', () => openPlaceNeuroglaiveModal(btn.dataset.ngPlace));
    });
    grid.querySelectorAll('[data-drag-ng]').forEach(tok => {
      if (tok.getAttribute('draggable') !== 'true') return;
      tok.addEventListener('dragstart', e => {
        dragPayload = { type: 'neuroglaive', owner: tok.dataset.dragNg };
        tok.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', `ng:${tok.dataset.dragNg}`);
        }
      });
      tok.addEventListener('dragend', () => {
        dragPayload = null;
        tok.classList.remove('dragging');
        document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
      });
    });
    grid.querySelectorAll('[data-drag-ng-move]').forEach(pill => {
      pill.addEventListener('dragstart', e => {
        if (e.target.tagName === 'BUTTON') { e.preventDefault(); return; }
        dragPayload = { type: 'neuroglaive-move', id: pill.dataset.dragNgMove };
        pill.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', `ng-move:${pill.dataset.dragNgMove}`);
        }
      });
      pill.addEventListener('dragend', () => {
        dragPayload = null;
        pill.classList.remove('dragging');
        document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
      });
    });
    grid.querySelectorAll('[data-ng-remove]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.ngRemove;
        const tok = state.neuroglaiveTokens.find(t => t.id === tid);
        if (!tok) return;
        state.neuroglaiveTokens = state.neuroglaiveTokens.filter(t => t.id !== tid);
        addLog(`Removed ${D.FACTIONS[tok.owner]?.short} Neuroglaive token from ${tok.sectorId}.`);
        saveState();
        renderAll();
      });
    });
    grid.querySelectorAll('[data-ng-skull]').forEach(btn => {
      btn.addEventListener('click', () => openNeuroglaiveSkullduggeryModal(btn.dataset.ngSkull));
    });
    grid.querySelectorAll('[data-whgen-place]').forEach(btn => {
      btn.addEventListener('click', () => {
        const fac = btn.dataset.whgenPlace;
        if (!isRegionUnlockedBy('R6', fac)) {
          toast('Wormhole Generator (R6) is locked — take control of R6 or use GM Override.', 'warn');
          return;
        }
        if (fac === 'allied' && getStoryPointCounts().player <= 0) {
          toast('No Player Story Points available! Flip a Story Point to the Player side to place or move a wormhole.', 'warn');
          return;
        }
        openPlaceWormholeModal(fac, btn.dataset.whgenType);
      });
    });
    grid.querySelectorAll('[data-drag-whgen]').forEach(pill => {
      if (pill.getAttribute('draggable') !== 'true') return;
      pill.addEventListener('dragstart', e => {
        dragPayload = {
          type: 'wormhole-gen',
          owner: pill.dataset.dragWhgen,
          whType: pill.dataset.dragWhgenType
        };
        pill.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', `whgen:${pill.dataset.dragWhgen}:${pill.dataset.dragWhgenType}`);
        }
      });
      pill.addEventListener('dragend', () => {
        dragPayload = null;
        pill.classList.remove('dragging');
        document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
      });
    });
    grid.querySelectorAll('[data-whgen-clear]').forEach(btn => {
      btn.addEventListener('click', () => {
        const fac = btn.dataset.whgenClear;
        const type = btn.dataset.whgenType;
        const old = state.generatedWormholes[fac]?.[type];
        if (!old) return;
        state.generatedWormholes[fac][type] = null;
        addLog(`Removed ${D.FACTIONS[fac]?.short} generated ${type.toUpperCase()} wormhole from ${old}.`);
        toast(`Generated ${type.toUpperCase()} wormhole cleared from ${old}.`, 'cyan');
        saveState();
        renderAll();
      });
    });

    grid.querySelectorAll('[data-ab-reset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.abReset;
        const [rid, fac] = k.split(':');
        state.abilityUses[k] = 0;
        addLog(`Reset once-per-session usage for ${rid} (${fac === 'allied' ? 'Allied' : 'Mahact'}).`);
        toast(`Reset ${rid} (${fac === 'allied' ? 'Allied' : 'Mahact'}) usage for this session.`, 'cyan');
        saveState();
        renderAbilitiesPanel();
        renderForces();
      });
    });
  }

  // ===== RENDER ACTIVE FORCE COLUMNS & MASS COMBAT POOLS =====
  function renderForces() {
    const container = el('forces-grid');
    const amalgam = D.computeVuilraithAmalgamation(state.sectors, state.vuilraithMaxAmalgamation || 5);

    const curPhaseNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;

    function renderFleetChip(entry) {
      const f = entry.fleet || entry;
      const isProjected = Boolean(entry.isProjected);
      const isArriving = Boolean(entry.isArriving);
      const transit = getTransitForFleet(f.id);
      const controllable = canControlFleet(f) && !isProjected && !isArriving;
      const myOrigin = getFleetOriginFaction(f).toLowerCase();
      const sameSectorPeers = state.fleets.filter(other =>
        other.id !== f.id &&
        other.faction === f.faction &&
        other.sector &&
        other.sector === f.sector &&
        getFleetOriginFaction(other).toLowerCase() === myOrigin &&
        !getTransitForFleet(other.id)
      );

      const szLabel = f.startingSize && f.size < f.startingSize ? `${f.size}/${f.startingSize}` : String(f.size);
      const tip = `${f.name} · Faction: ${getFleetOriginFaction(f)}${f.homeworlds ? ` — Home: ${f.homeworlds}` : ''}${f.startingSize ? ` (Starting Size ${f.startingSize})` : ''}`;
      const whInfo = !isProjected && !isArriving && !transit ? getFleetWormholeInfo(f) : null;
      const whLabel = whInfo?.wormhole === 'alpha' ? 'α' : 'β';
      const entrySb = Number(entry.setbackDice) || 0;
      const arrInfo = transit ? computeArrivalInfo(state.meta.currentDay, transit.daysRemaining) : null;

      return `
        <div class="fleet-chip ${transit ? 'in-transit' : ''}" draggable="${controllable && !transit ? 'true' : 'false'}" data-fleet-id="${esc(f.id)}" data-fleet-sector="${esc(f.sector || '')}" title="${esc(tip)}">
          <div class="fleet-chip-top">
            <span class="fleet-name" title="${esc(tip)}">${esc(f.name)}</span>
            <span class="fleet-sector-pill">${transit ? `${esc(transit.fromSector)}→${esc(transit.toSector)}` : esc(f.sector || '—')}</span>
          </div>
          <div class="fleet-stats-row">
            <span>SZ <strong>${esc(szLabel)}</strong> · Q <strong>${f.quality}</strong></span>
            <span>${esc(f.speed)}</span>
          </div>
          ${isProjected ? `<div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;"><span class="fleet-projected-pill">⇄ WH Projected (${whInfo ? '' : 'from '}${esc(f.sector)})</span><span class="mono" style="font-size:9px;color:#CBD5E1;">+${entrySb} Setback</span></div>` : ''}
          ${isArriving && arrInfo ? `<div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;"><span class="fleet-arriving-pill">↳ Arrives P${arrInfo.arrivalPhase} (d${arrInfo.arrivalDayInPhase}/20)</span><span class="mono" style="font-size:9px;color:#FDE68A;">+${entrySb} Setback</span></div>` : ''}
          ${!isArriving && !isProjected && entrySb > 0 && !transit ? `<div style="font-size:9px;color:#CBD5E1;font-family:var(--font-mono);">+${entrySb} Setback${whInfo?.isSplit ? ' (WH split)' : ' (partial phase)'}</div>` : ''}
          ${transit && !isArriving && arrInfo ? `<div style="font-size:9.2px;color:#FCD34D;font-family:var(--font-mono);">Transit: ${transit.daysRemaining}d · Arrives P${arrInfo.arrivalPhase} (d${arrInfo.arrivalDayInPhase}/20) · ${arrInfo.setbackDice} Setback</div>` : ''}
          ${whInfo && whInfo.inWormhole ? `
            <div class="wh-split-row" title="Choose whether this fleet fights only in its local region or projects through wormholes (adds Setback = Fleet Size to each combat)">
              <button type="button" class="wh-split-btn ${whInfo.mode === 'local' ? 'active' : ''}" data-wh-fleet="${esc(f.id)}" data-wh-mode="local" ${controllable ? '' : 'disabled'}>Local</button>
              <button type="button" class="wh-split-btn ${whInfo.mode === 'match' ? 'active' : ''}" data-wh-fleet="${esc(f.id)}" data-wh-mode="match" ${controllable ? '' : 'disabled'}>${whLabel} Split</button>
              ${whInfo.ssaiHere ? `<button type="button" class="wh-split-btn quantum ${whInfo.mode === 'all' ? 'active' : ''}" data-wh-fleet="${esc(f.id)}" data-wh-mode="all" ${controllable ? '' : 'disabled'} title="Ssai Quantum Entanglement: connect α &amp; β wormholes">Quantum α+β</button>` : ''}
            </div>` : ''}
          ${!isProjected && !isArriving ? `
          <div class="fleet-actions-row">
            ${controllable && !transit ? `<button type="button" class="btn btn-xs" style="padding:1px 5px;font-size:9.5px;" data-move-fleet="${esc(f.id)}">Move</button>` : ''}
            ${controllable && !transit && f.size >= 2 ? `<button type="button" class="btn btn-xs" style="padding:1px 5px;font-size:9.5px;" data-split-fleet="${esc(f.id)}">Split</button>` : ''}
            ${controllable && !transit && sameSectorPeers.length > 0 ? `<button type="button" class="btn btn-xs" style="padding:1px 5px;font-size:9.5px;" data-combine-fleet="${esc(f.id)}">Merge</button>` : ''}
            ${isGM() ? `<button type="button" class="btn btn-xs btn-cyan" style="padding:1px 5px;font-size:9.5px;" data-edit-fleet="${esc(f.id)}">Edit</button>` : ''}
            ${isGM() && !transit ? `<button type="button" class="btn btn-xs" style="padding:1px 5px;font-size:9px;" data-deactivate-fleet="${esc(f.id)}" title="Move fleet back to Inactive">Deactivate</button>` : ''}
          </div>` : ''}
        </div>`;
    }

    const showMahact =
      state.fleets.some(f => f.faction === 'mahact') ||
      state.sectors.some(s => s.controller === 'mahact');
    const showVuil =
      state.sectors.some(s => s.controller === 'vuilraith') ||
      state.fleets.some(f => f.faction === 'vuilraith');

    const groupFleetsByRegion = factionKey => {
      const map = {};
      const push = (key, entry) => {
        if (!map[key]) map[key] = [];
        map[key].push(entry);
      };
      const activeFleets = state.fleets.filter(f => f.faction === factionKey);
      activeFleets.forEach(f => {
        const transit = getTransitForFleet(f.id);
        if (transit) {
          const arr = computeArrivalInfo(state.meta.currentDay, transit.daysRemaining);
          const destReg = getSector(transit.toSector)?.regionId;
          if (destReg && arr.arrivalPhase === curPhaseNum) {
            // Arrives within current phase: counts in destination region with partial-phase Setback dice
            push(destReg, { fleet: f, isArriving: true, isProjected: false, setbackDice: arr.setbackDice });
          } else {
            // Entirely in transit past current phase
            push('TRANSIT', { fleet: f, isArriving: false, isProjected: false, setbackDice: arr.setbackDice });
          }
          return;
        }
        const homeReg = getSector(f.sector)?.regionId || 'UNASSIGNED';
        const whInfo = getFleetWormholeInfo(f);
        const arrivalSb = (Number(f.arrivalPhase) === curPhaseNum) ? (Number(f.arrivalSetbackDice) || 0) : 0;
        const whSb = whInfo.isSplit ? (Number(f.size) || 0) : 0;
        const r2Sb = getFleetR2Setback(f, curPhaseNum);
        push(homeReg, { fleet: f, isArriving: false, isProjected: false, setbackDice: arrivalSb + whSb + r2Sb });
        if (whInfo.isSplit) {
          whInfo.regions.forEach(rid => {
            if (rid !== homeReg) {
              push(rid, { fleet: f, isArriving: false, isProjected: true, setbackDice: arrivalSb + whSb + r2Sb });
            }
          });
        }
      });
      return { activeFleets, map };
    };

    const alliedData = groupFleetsByRegion('allied');
    const mahactData = groupFleetsByRegion('mahact');
    const vuilData = groupFleetsByRegion('vuilraith');

    const vuilSectorsByRegion = {};
    state.sectors.forEach(s => {
      if (s.controller === 'vuilraith') {
        if (!vuilSectorsByRegion[s.regionId]) vuilSectorsByRegion[s.regionId] = [];
        vuilSectorsByRegion[s.regionId].push(s.id);
      }
    });

    const colCount = 1 + (showMahact ? 1 : 0) + (showVuil ? 1 : 0);
    const colClass = `cols-${colCount}`;

    syncVuilraithForceNames();

    const renderForceHeader = (factionKey, count) => {
      const fMeta = D.FACTIONS[factionKey];
      const subText = factionKey === 'vuilraith'
        ? `SZ ${amalgam.size} · Q ${amalgam.quality} · ${amalgam.sectorsHeld}s`
        : fMeta.subtitle;
      const titleText = factionKey === 'vuilraith' ? 'Vuil\'raith' : fMeta.name;
      const tip = factionKey === 'vuilraith'
        ? `Vuil'raith Cabal Amalgamation: Size = min(5, sectors held = ${amalgam.sectorsHeld}) · Quality = min(5, regions with sector = ${amalgam.regionsHeld.length})`
        : fMeta.name;
      const pillClass = factionKey === 'vuilraith' ? `count-pill vuilraith amalgam-label-pill` : `count-pill ${factionKey}`;
      return `
        <div class="force-col-head-card ${factionKey}" title="${esc(tip)}">
          <div style="min-width:0;">
            <div class="force-col-title">${esc(titleText)}</div>
            <div class="force-col-sub">${esc(subText)}</div>
          </div>
          <span class="${pillClass}">${esc(count)}</span>
        </div>`;
    };

    const custodian = getSector('C3')?.controller || 'independent';

    const renderFactionRegionCell = (factionKey, key, entries) => {
      if (!entries || entries.length === 0) {
        return `<div class="force-cell-empty">No ${factionKey === 'allied' ? 'Allied' : 'Mahact'} fleets</div>`;
      }
      const isEnemy = factionKey === 'mahact';
      const isRealRegion = key !== 'TRANSIT' && key !== 'UNASSIGNED';
      const pLbl = isEnemy ? 'R' : 'Y';
      const sLbl = isEnemy ? 'P' : 'G';
      const ngTokens = isRealRegion ? getNeuroglaiveTokensForRegion(key) : [];
      const enemyNg = ngTokens.filter(t => t.owner !== factionKey);
      const ngActive = enemyNg.some(t => !(t.owner === 'mahact' && isMahactNeuroglaiveCanceledInRegion(key)));
      const ngCanceled = enemyNg.length > 0 && !ngActive;

      const fleetObjs = entries.map(e => ngActive ? { ...e.fleet, size: Math.max(0, (Number(e.fleet.size) || 0) - 1) } : e.fleet);
      const pool = D.computeDicePool(fleetObjs);
      const fleetSetback = entries.reduce((acc, e) => acc + (Number(e.setbackDice) || 0), 0);
      const custodianBoost = isRealRegion && factionKey === 'allied' && custodian === 'allied' ? 1 : 0;
      const custodianSetback = isRealRegion && factionKey === 'mahact' && custodian === 'mahact' ? 1 : 0;
      const r3Mods = isRealRegion ? getR3SpaceCannonModifiers(key) : { alliedBoost: 0, mahactSetback: 0 };
      const r3Boost = factionKey === 'allied' ? r3Mods.alliedBoost : 0;
      const r3Setback = factionKey === 'mahact' ? r3Mods.mahactSetback : 0;
      const totalBoost = custodianBoost + r3Boost;
      const totalSetback = fleetSetback + custodianSetback + r3Setback;
      const modSummary = `${totalBoost > 0 ? ` · ${totalBoost}BL` : ''}${totalSetback > 0 ? ` · ${totalSetback}B` : ''}`;

      const stationedHere = isRealRegion
        ? entries.filter(e => !e.isProjected && !e.isArriving && !getTransitForFleet(e.fleet.id)).map(e => e.fleet)
        : [];
      const eligibleR2 = stationedHere.filter(f => (Number(f.quality) || 0) < 5);
      const skippedQ5 = stationedHere.filter(f => (Number(f.quality) || 0) >= 5);
      const eligibleIds = new Set(eligibleR2.map(f => f.id));

      const previewFleetObjs = entries.map(e => {
        let sz = Number(e.fleet.size) || 0;
        if (ngActive) sz = Math.max(0, sz - 1);
        let q = Number(e.fleet.quality) || 0;
        if (!e.isProjected && !e.isArriving && eligibleIds.has(e.fleet.id)) {
          q = Math.min(5, q + 1);
        }
        return { ...e.fleet, size: sz, quality: q };
      });
      const previewPool = D.computeDicePool(previewFleetObjs);
      const previewSetback = totalSetback + (eligibleR2.length * 2);
      const previewMods = `${totalBoost > 0 ? ` · ${totalBoost}BL` : ''}${previewSetback > 0 ? ` · ${previewSetback}B` : ''}`;

      const r2Unlocked = isRegionUnlockedBy('R2', factionKey);
      const r2Used = Number(state.abilityUses[`R2:${factionKey}`] || 0) > 0;
      const r2HasSp = factionKey !== 'allied' || getStoryPointCounts().player > 0;
      const r2HasTarget = eligibleR2.length > 0;
      const r2Disabled = !r2Unlocked || r2Used || !r2HasSp || !r2HasTarget;

      let r2Tip = '';
      if (!r2Unlocked) {
        r2Tip = 'Jol-Nar Technological Supremacy (R2) locked.';
      } else if (r2Used) {
        r2Tip = 'Already used this session.';
      } else if (!r2HasTarget) {
        r2Tip = stationedHere.length > 0
          ? 'No benefit: all stationed fleets in this region are already at max Quality 5.'
          : 'No stationed fleets in this region to upgrade.';
      } else if (!r2HasSp) {
        r2Tip = 'No Player Story Point available — flip a Story Point to the Player side to use.';
      } else {
        const upgList = eligibleR2.map(f => `${f.name} (Q${f.quality}→${Math.min(5, f.quality + 1)})`).join(', ');
        r2Tip = `Jol-Nar Technological Supremacy (1 Story Point):\n• Upgrades ${eligibleR2.length} fleet(s): ${upgList}\n• New Pool Preview: ${previewPool.combinedSize}sz/${previewPool.weightedAvgQuality}q → ${previewPool.yellow}${pLbl} ${previewPool.green}${sLbl}${previewMods}`;
        if (skippedQ5.length > 0) {
          r2Tip += `\n• Skipped (already Q5, no Setback): ${skippedQ5.map(f => f.name).join(', ')}`;
        }
      }

      return `
        <div class="force-cell ${factionKey}">
          <div class="rfg-head">
            <span class="mono muted">${pool.combinedSize}sz/${pool.weightedAvgQuality}q</span>
            <span class="mono">${pool.yellow}${pLbl} ${pool.green}${sLbl}${modSummary}</span>
          </div>
          <div class="dice-pool-row">
            <span class="dice-icons">${renderDicePoolHtml(pool.yellow, pool.green, totalSetback, isEnemy, totalBoost)}</span>
          </div>
          ${custodianBoost > 0 ? `<div class="custodian-pool-note boost" title="Controls C3 (Mecatol Rex): +1 Boost die on all Mass Combat checks.">Custodian: +1 Boost</div>` : ''}
          ${custodianSetback > 0 ? `<div class="custodian-pool-note setback" title="Controls C3 (Mecatol Rex): +1 Setback die in Mass Combat checks.">Custodian: +1 Setback</div>` : ''}
          ${r3Boost > 0 ? `<div class="custodian-pool-note boost" title="R3 Xxcha Space Cannon: +1 Boost die in R1–R5 & R7.">Space Cannon: +1 Boost</div>` : ''}
          ${r3Setback > 0 ? `<div class="custodian-pool-note setback" title="R3 Xxcha Space Cannon: +1 Setback die in R1–R5 & R7.">Space Cannon: +1 Setback</div>` : ''}
          ${ngActive ? `<div class="custodian-pool-note setback" title="Enemy Neuroglaive token in ${esc(key)}: -1 Size in Mass Combat.">🗡 Neuroglaive: -1 SZ</div>` : ''}
          ${ngCanceled ? `<div class="custodian-pool-note boost" title="Mahact Neuroglaive canceled by T'Elsa or Naalu Collective!">🗡 Neuroglaive Canceled</div>` : ''}
          ${isRealRegion ? (() => {
            const undoRec = state.r2UpgradeUndo?.[factionKey];
            const canUndoHere = r2Used && undoRec && undoRec.regionId === key;
            return `<div style="display:flex;justify-content:flex-end;gap:4px;">
              ${canUndoHere ? `<button type="button" class="btn btn-xs btn-gold" style="padding:1px 6px;font-size:9px;" data-r2-undo="${factionKey}" title="Undo Jol-Nar Tech Supremacy upgrade: restore fleet Quality, remove +2 Setback dice, reset usage, and refund Story Point.">Undo Upgrade</button>` : ''}
              <button type="button" class="btn btn-xs ${r2Disabled ? '' : (factionKey === 'allied' ? 'btn-cyan' : 'btn-danger')}" style="padding:1px 6px;font-size:9px;" data-r2-upgrade="${factionKey}:${esc(key)}" ${r2Disabled ? 'disabled' : ''} title="${esc(r2Tip)}">Upgrade${r2Used ? ' (Used)' : ''}</button>
            </div>`;
          })() : ''}
          ${entries.map(renderFleetChip).join('')}
        </div>`;
    };

    const renderVuilRegionCell = key => {
      const heldSectors = vuilSectorsByRegion[key] || [];
      const entries = vuilData.map[key] || [];
      if (heldSectors.length === 0 && entries.length === 0) {
        return `<div class="force-cell-empty vuil-empty">—</div>`;
      }
      const isRealRegion = key !== 'TRANSIT' && key !== 'UNASSIGNED';
      const forceName = getVuilraithForceName(key);
      const fleetObjs = entries.map(e => e.fleet);
      const poolInput = heldSectors.length > 0
        ? [{ size: amalgam.size, quality: amalgam.quality, name: forceName, isAmalgam: true }, ...fleetObjs]
        : fleetObjs;
      const pool = D.computeDicePool(poolInput);
      const fleetSetback = entries.reduce((acc, e) => acc + (Number(e.setbackDice) || 0), 0);
      const custodianSetback = isRealRegion && custodian === 'vuilraith' ? 1 : 0;
      const totalSetback = fleetSetback + custodianSetback;
      const sectorList = heldSectors.join(', ');
      return `
        <div class="force-cell vuilraith">
          <div class="rfg-head">
            <span class="mono muted">${pool.combinedSize}sz/${pool.weightedAvgQuality}q</span>
            <span class="mono">${pool.yellow}R ${pool.green}P${totalSetback > 0 ? ` · ${totalSetback}B` : ''}</span>
          </div>
          <div class="dice-pool-row">
            <span class="dice-icons">${renderDicePoolHtml(pool.yellow, pool.green, totalSetback, true, 0)}</span>
          </div>
          ${custodianSetback > 0 ? `<div class="custodian-pool-note setback" title="Controls C3 (Mecatol Rex): +1 Setback die in Mass Combat checks (opposing pool perspective).">Custodian: +1 Setback</div>` : ''}
          ${heldSectors.length > 0 ? `
            <div class="vuil-amalgam-chip" title="${esc(forceName)} — Vuil'raith Amalgamation force fighting in any region where the Cabal holds a sector (${esc(sectorList)}).">
              <div class="vuil-amalgam-top">
                <span class="vuil-amalgam-name">${esc(forceName)}</span>
                <span class="vuil-amalgam-secs">${esc(sectorList)}</span>
              </div>
              <div class="vuil-amalgam-sub">Amalg. · SZ <strong>${amalgam.size}</strong> · Q <strong>${amalgam.quality}</strong></div>
            </div>` : ''}
          ${entries.map(renderFleetChip).join('')}
        </div>`;
    };

    const regionOrder = [...state.regions.map(r => r.id), 'TRANSIT', 'UNASSIGNED'];
    const isKeyContested = k => {
      if (k === 'TRANSIT' || k === 'UNASSIGNED') return false;
      const aLen = (alliedData.map[k] || []).length;
      const mLen = showMahact ? (mahactData.map[k] || []).length : 0;
      const vLen = showVuil && ((vuilSectorsByRegion[k] && vuilSectorsByRegion[k].length > 0) || (vuilData.map[k] && vuilData.map[k].length > 0)) ? 1 : 0;
      return ((aLen > 0 ? 1 : 0) + (mLen > 0 ? 1 : 0) + vLen) >= 2;
    };
    const activeKeys = regionOrder.filter(k => {
      if (activeFleetsFilter === 'contested') {
        return isKeyContested(k);
      }
      // 'all' mode: show every real region (even uncontested/empty) so fleet & ability opportunities are visible
      if (k !== 'TRANSIT' && k !== 'UNASSIGNED') return true;
      return (alliedData.map[k] && alliedData.map[k].length > 0) ||
        (showMahact && mahactData.map[k] && mahactData.map[k].length > 0) ||
        (showVuil && ((vuilSectorsByRegion[k] && vuilSectorsByRegion[k].length > 0) || (vuilData.map[k] && vuilData.map[k].length > 0)));
    });

    const headerHtml = `
      <div class="force-compare-header ${colClass}">
        ${renderForceHeader('allied', alliedData.activeFleets.length)}
        ${showMahact ? renderForceHeader('mahact', mahactData.activeFleets.length) : ''}
        ${showVuil ? renderForceHeader('vuilraith', 'Amalgamation') : ''}
      </div>`;

    const bandsHtml = activeKeys.length
      ? activeKeys.map(k => {
          const reg = getRegion(k);
          const aList = alliedData.map[k] || [];
          const mList = mahactData.map[k] || [];
          const vHere = showVuil && ((vuilSectorsByRegion[k] && vuilSectorsByRegion[k].length > 0) || (vuilData.map[k] && vuilData.map[k].length > 0));
          const sidesPresent = (aList.length > 0 ? 1 : 0) + (showMahact && mList.length > 0 ? 1 : 0) + (vHere ? 1 : 0);
          const isContested = sidesPresent >= 2 && k !== 'TRANSIT' && k !== 'UNASSIGNED';
          const color = k === 'TRANSIT' ? '#F59E0B' : (reg?.color || '#64748B');
          const titleHtml = k === 'TRANSIT'
            ? `<span class="region-id-badge" style="background:#F59E0B;color:#090E1A;">→</span><span>In Transit (Next Phase+)</span>`
            : k === 'UNASSIGNED'
              ? `<span class="region-id-badge" style="background:#64748B;">?</span><span>Unassigned</span>`
              : `<span class="region-id-badge" style="background:${esc(color)};">${esc(k)}</span><span>${esc(reg?.name || k)}</span>`;
          const isRealRegion = Boolean(reg);
          let topBadgesHtml = '';
          let bonusStripHtml = '';
          if (isRealRegion) {
            const regSectors = reg.sectors.map(sid => getSector(sid)).filter(Boolean);
            const totalSecs = regSectors.length;
            const ctrlCounts = { allied: 0, mahact: 0, vuilraith: 0 };
            regSectors.forEach(s => {
              if (ctrlCounts[s.controller] !== undefined) ctrlCounts[s.controller] += 1;
            });
            const topBadges = [];
            if (totalSecs > 0 && ctrlCounts.allied === totalSecs) {
              topBadges.push(`<span class="force-ctrl-pill allied" title="All sectors in ${esc(reg.id)} controlled by Allied Forces">Allied Control</span>`);
            } else if (totalSecs > 0 && ctrlCounts.mahact === totalSecs) {
              topBadges.push(`<span class="force-ctrl-pill mahact" title="All sectors in ${esc(reg.id)} controlled by Mahact Alliance">Mahact Control</span>`);
            } else if (totalSecs > 0 && ctrlCounts.vuilraith === totalSecs) {
              topBadges.push(`<span class="force-ctrl-pill vuilraith" title="All sectors in ${esc(reg.id)} controlled by Vuil'raith Cabal">Vuil'raith Control</span>`);
            }
            if (reg.devoured) {
              topBadges.push(`<span class="status-badge devoured" style="font-size:8.5px;padding:1px 6px;" title="Region Devoured by Vuil'raith — regional fleet bonuses are permanently lost">Devoured</span>`);
            }
            if (getActiveCrisisForRegion(reg.id)) {
              topBadges.push(`<span class="force-crisis-pill" title="Active Crisis Point in ${esc(reg.id)} — must be resolved in the Crisis Panel before the next phase">⚡ Crisis Point</span>`);
            }
            if (isContested) {
              topBadges.push(`<span class="force-contested-pill">⚔ Contested</span>`);
            }
            topBadgesHtml = topBadges.length ? `<div class="force-top-badges">${topBadges.join('')}</div>` : '';

            if (!reg.devoured) {
              const ab = reg.strategicAbility || {};
              const formatAbilityTip = fac => {
                const title = typeof ab === 'object' ? (fac === 'allied' ? (ab.alliedTitle || '') : (ab.mahactTitle || '')) : '';
                const text = typeof ab === 'string' ? ab : (fac === 'allied' ? (ab.allied || ab.shared || '') : (ab.mahact || ab.shared || ''));
                const label = fac === 'allied' ? 'Allied' : 'Mahact';
                const status = isRegionUnlockedBy(reg.id, fac) ? 'Unlocked' : 'Locked';
                const head = `${label} Ability (${reg.id} · ${status})${title ? ` — ${title}` : ''}`;
                return `${head}\n${text || 'No ability description.'}\n(Click to view in Regional Abilities)`;
              };

              const getUnclaimedBonusFleets = fac => state.fleets.filter(f =>
                f.faction === 'inactive' &&
                f.unlockType === fac &&
                D.getRegionBonusId(f) === reg.id
              );
              const formatBonusFleetTip = fac => {
                const bonusFleets = getUnclaimedBonusFleets(fac);
                const label = fac === 'allied' ? 'Allied' : 'Mahact';
                return bonusFleets.map(bf => {
                  const p = D.computeDicePool([{ size: bf.size, quality: bf.quality }]);
                  const poolStr = fac === 'allied'
                    ? `${p.yellow} Yellow (Proficiency), ${p.green} Green (Ability)`
                    : `${p.yellow} Red (Challenge), ${p.green} Purple (Difficulty)`;
                  return `${label} Bonus Fleet: ${bf.name}\nSZ ${bf.size} · Q ${bf.quality} · ${bf.speed}\nDice Pool: ${poolStr}${bf.sector ? `\nDeploys to: ${bf.sector}` : ''}`;
                }).join('\n---\n');
              };

              const aAbUnlocked = isRegionUnlockedBy(reg.id, 'allied');
              const mAbUnlocked = isRegionUnlockedBy(reg.id, 'mahact');
              const aBonusFleets = getUnclaimedBonusFleets('allied');
              const mBonusFleets = getUnclaimedBonusFleets('mahact');
              const aFleetLocked = aBonusFleets.length > 0;
              const mFleetLocked = mBonusFleets.length > 0;

              bonusStripHtml = `
                <div class="force-bonus-strip ${colClass}">
                  <div class="force-fac-group allied">
                    <span class="force-fac-lbl">Allied</span>
                    <button type="button" class="force-mini-badge force-ability-link ${aAbUnlocked ? 'unlocked allied' : 'locked'}" data-goto-ability="${esc(reg.id)}:allied" title="${esc(formatAbilityTip('allied'))}">${aAbUnlocked ? 'Ability Unlocked' : 'Ability Locked'}</button>
                    ${aFleetLocked ? `<span class="force-mini-badge fleet-locked allied" title="${esc(formatBonusFleetTip('allied'))}">Fleet Locked</span>` : ''}
                  </div>
                  ${showMahact ? `
                  <div class="force-fac-group mahact">
                    <span class="force-fac-lbl">Mahact</span>
                    <button type="button" class="force-mini-badge force-ability-link ${mAbUnlocked ? 'unlocked mahact' : 'locked'}" data-goto-ability="${esc(reg.id)}:mahact" title="${esc(formatAbilityTip('mahact'))}">${mAbUnlocked ? 'Ability Unlocked' : 'Ability Locked'}</button>
                    ${mFleetLocked ? `<span class="force-mini-badge fleet-locked mahact" title="${esc(formatBonusFleetTip('mahact'))}">Fleet Locked</span>` : ''}
                  </div>` : ''}
                  ${showVuil ? '<div class="force-fac-spacer" aria-hidden="true"></div>' : ''}
                </div>`;
            }
          }
          return `
            <div class="force-region-band ${isContested ? 'contested' : ''}" style="--r-color:${esc(color)};" ${isRealRegion ? `data-band-region="${esc(k)}"` : ''}>
              <div class="force-region-band-head">
                <div class="force-region-band-title" ${isRealRegion ? `data-region-hover="${esc(k)}" title="Hover to highlight ${esc(reg?.name || k)} (${esc(k)}) and its fleets"` : ''}>${titleHtml}</div>
                ${topBadgesHtml}
              </div>
              ${bonusStripHtml}
              <div class="force-region-cells ${colClass}">
                ${renderFactionRegionCell('allied', k, aList)}
                ${showMahact ? renderFactionRegionCell('mahact', k, mList) : ''}
                ${showVuil ? renderVuilRegionCell(k) : ''}
              </div>
            </div>`;
        }).join('')
      : `<div class="empty-state">${activeFleetsFilter === 'contested' ? 'No contested regions right now.' : 'No active fleets deployed.'}</div>`;

    container.classList.add('forces-aligned');
    container.style.gridTemplateColumns = '';
    container.innerHTML = headerHtml + bandsHtml;

    // Bind clickable Ability badges -> jump to Regional Abilities panel
    container.querySelectorAll('[data-goto-ability]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const [rid, fac] = btn.dataset.gotoAbility.split(':');
        jumpToRegionalAbility(rid, fac);
      });
    });

    // Bind wormhole-split mode toggle buttons
    container.querySelectorAll('[data-wh-fleet]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const fl = getFleet(btn.dataset.whFleet);
        if (!fl) return;
        fl.wormholeMode = btn.dataset.whMode;
        const label = fl.wormholeMode === 'all' ? 'Quantum Entanglement (α+β)' : fl.wormholeMode === 'match' ? 'Wormhole Split' : 'Local Only';
        addLog(`${fl.name} combat projection set to ${label}.`);
        saveState();
        renderAll();
      });
    });

    // Bind R2 Jol-Nar Technological Supremacy Upgrade buttons
    container.querySelectorAll('[data-r2-upgrade]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const [fac, rid] = btn.dataset.r2Upgrade.split(':');
        if (!isRegionUnlockedBy('R2', fac) || Number(state.abilityUses[`R2:${fac}`] || 0) > 0) return;
        const allStationed = state.fleets.filter(f =>
          f.faction === fac &&
          f.sector &&
          getSector(f.sector)?.regionId === rid &&
          !getTransitForFleet(f.id)
        );
        const targets = allStationed.filter(f => (Number(f.quality) || 0) < 5);
        const skipped = allStationed.filter(f => (Number(f.quality) || 0) >= 5);
        if (allStationed.length === 0) {
          toast(`No stationed ${D.FACTIONS[fac]?.short} fleets in ${rid} to upgrade.`, 'warn');
          return;
        }
        if (targets.length === 0) {
          toast(`All stationed fleets in ${rid} are already at max Quality 5 — nothing upgraded.`, 'warn');
          return;
        }
        const hadSpToFlip = fac === 'allied' ? getStoryPointCounts().player > 0 : getStoryPointCounts().gm > 0;
        if (!spendStoryPoint(fac, 'Jol-Nar Technological Supremacy (R2)')) return;
        const undoEntries = [];
        const names = [];
        targets.forEach(f => {
          const oldQ = Number(f.quality) || 0;
          undoEntries.push({ id: f.id, oldQuality: oldQ, prevUpgradedPhase: f.upgradedPhase ?? null });
          f.quality = Math.min(5, oldQ + 1);
          f.upgradedPhase = curPhaseNum;
          names.push(`${f.name} (Q${oldQ}→${f.quality})`);
        });
        if (!state.r2UpgradeUndo || typeof state.r2UpgradeUndo !== 'object') state.r2UpgradeUndo = {};
        state.r2UpgradeUndo[fac] = {
          regionId: rid,
          phaseNum: curPhaseNum,
          fleets: undoEntries,
          flippedSp: hadSpToFlip
        };
        state.abilityUses[`R2:${fac}`] = 1;
        const skipNote = skipped.length ? ` (skipped Q5: ${skipped.map(f => f.name).join(', ')} — no Setback)` : '';
        addLog(`JOL-NAR TECH SUPREMACY (R2, ${D.FACTIONS[fac]?.short}) upgraded ${targets.length} fleet(s) in ${rid}: ${names.join(', ')}. Each gains +2 Setback dice during Phase ${curPhaseNum}.${skipNote}`);
        toast(`Upgraded ${targets.length} fleet(s) in ${rid} (+1Q, +2 Setback each)${skipped.length ? ` · skipped ${skipped.length} at Q5` : ''}.`, 'gold');
        saveState();
        renderAll();
      });
    });

    container.querySelectorAll('[data-r2-undo]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const fac = btn.dataset.r2Undo;
        const rec = state.r2UpgradeUndo?.[fac];
        if (!rec) return;
        const restoredNames = [];
        rec.fleets.forEach(item => {
          const fl = getFleet(item.id);
          if (!fl) return;
          fl.quality = item.oldQuality;
          fl.upgradedPhase = item.prevUpgradedPhase;
          restoredNames.push(`${fl.name} (Q${item.oldQuality})`);
        });
        state.abilityUses[`R2:${fac}`] = 0;
        if (rec.flippedSp) {
          ensureStoryPoints();
          if (fac === 'allied') {
            const gi = state.storyPoints.indexOf('gm');
            if (gi !== -1) state.storyPoints[gi] = 'player';
          } else {
            const pi = state.storyPoints.indexOf('player');
            if (pi !== -1) state.storyPoints[pi] = 'gm';
          }
        }
        delete state.r2UpgradeUndo[fac];
        addLog(`UNDO JOL-NAR TECH SUPREMACY (R2, ${D.FACTIONS[fac]?.short}) in ${rec.regionId}: restored ${restoredNames.join(', ')}, removed +2 Setback dice, and refunded Story Point.`);
        toast(`Undid R2 Upgrade in ${rec.regionId} — fleet Quality & Story Point restored.`, 'cyan');
        saveState();
        renderAll();
      });
    });

    // Hovering a region name in Active Fleets highlights the region on the map & its fleet badges
    container.querySelectorAll('.force-region-band-title[data-region-hover]').forEach(titleEl => {
      const rid = titleEl.dataset.regionHover;
      const band = titleEl.closest('.force-region-band');
      titleEl.addEventListener('mouseenter', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.add('bonus-region-hover'));
        if (band) band.querySelectorAll('.fleet-chip').forEach(chip => chip.classList.add('sector-hover'));
      });
      titleEl.addEventListener('mouseleave', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.remove('bonus-region-hover'));
        if (band) band.querySelectorAll('.fleet-chip').forEach(chip => chip.classList.remove('sector-hover'));
      });
    });

    // Bind events (including hover highlighting of the fleet's sector on the map)
    container.querySelectorAll('.fleet-chip').forEach(chip => {
      const fid = chip.dataset.fleetId;
      const fSec = chip.dataset.fleetSector;
      if (fSec) {
        chip.addEventListener('mouseenter', () => {
          const hex = document.querySelector(`.hex-group[data-sector-id="${fSec}"]`);
          if (hex) hex.classList.add('fleet-hover');
        });
        chip.addEventListener('mouseleave', () => {
          const hex = document.querySelector(`.hex-group[data-sector-id="${fSec}"]`);
          if (hex) hex.classList.remove('fleet-hover');
        });
      }
      chip.addEventListener('dragstart', e => {
        const fl = getFleet(fid);
        if (!fl || !canControlFleet(fl) || getTransitForFleet(fid)) {
          e.preventDefault();
          return;
        }
        dragPayload = { type: 'fleet', id: fid };
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', fid);
      });
      chip.addEventListener('dragend', () => { dragPayload = null; });
    });

    container.querySelectorAll('[data-move-fleet]').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); openMoveFleetModal(btn.dataset.moveFleet); });
    });
    container.querySelectorAll('[data-split-fleet]').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); openSplitFleetModal(btn.dataset.splitFleet); });
    });
    container.querySelectorAll('[data-combine-fleet]').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); openCombineModal(btn.dataset.combineFleet); });
    });
    container.querySelectorAll('[data-edit-fleet]').forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); openFleetEditorModal(btn.dataset.editFleet); });
    });
    container.querySelectorAll('[data-deactivate-fleet]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const fl = getFleet(btn.dataset.deactivateFleet);
        if (!fl) return;
        fl.faction = 'inactive';
        if (!fl.unlockTag || fl.unlockTag === 'Active' || fl.unlockType === 'active') {
          if (fl.id === 'ral_nel_consortium') {
            fl.unlockType = 'allied';
            fl.unlockTag = 'Allied Fleet Bonus (R5)';
          } else if (fl.id === 'arborec') {
            fl.unlockType = 'mahact';
            fl.unlockTag = 'Mahact Fleet Bonus (R5)';
          } else {
            fl.unlockType = 'negotiation';
            fl.unlockTag = fl.sector ? `Negotiation (${fl.sector})` : 'Negotiation';
          }
        }
        state.transits = state.transits.filter(t => t.fleetId !== fl.id);
        addLog(`Deactivated ${fl.name} (returned to Inactive Fleets).`);
        toast(`${fl.name} moved to Inactive Fleets.`, 'warn');
        saveState();
        renderAll();
      });
    });
  }

  // ===== RENDER ACTIVE TRANSIT QUEUE =====
  function renderTransitQueue() {
    const list = el('transit-list');
    el('transit-count-label').textContent = `${state.transits.length} In Transit`;

    if (state.transits.length === 0) {
      list.innerHTML = `<div class="empty-state">No fleets currently in transit. Drag a fleet onto a hex or click <strong>Move</strong> to schedule transit.</div>`;
      return;
    }

    list.innerHTML = state.transits.map(t => {
      const fleet = getFleet(t.fleetId);
      if (!fleet) return '';
      const fMeta = D.FACTIONS[fleet.faction] || D.FACTIONS.allied;
      const canEdit = canControlFleet(fleet);
      const liveArr = computeArrivalInfo(state.meta.currentDay, t.daysRemaining);
      return `
        <div class="transit-card">
          <div style="min-width:0;">
            <div class="flex-row" style="gap:5px;">
              <span class="region-dot" style="width:7px;height:7px;border-radius:50%;background:${fMeta.color};color:${fMeta.color};"></span>
              <strong style="font-size:11.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(fleet.name)}</strong>
              <span class="fleet-sector-pill">${esc(t.fromSector)} → ${esc(t.toSector)}</span>
            </div>
            <div class="flex-row wrap" style="margin-top:3px;font-size:9.8px;color:var(--text-muted);gap:8px;">
              <span style="color:#67E8F9;font-weight:700;">Arrives P${liveArr.arrivalPhase} (d${liveArr.arrivalDayInPhase}/20)</span>
              <span>Setback: <span class="dice-icons" style="vertical-align:middle;">${renderDicePoolHtml(0, 0, liveArr.setbackDice)}</span> (${liveArr.setbackDice})</span>
              ${t.enemySectors > 0 ? `<span style="color:#FCA5A5;">Astrocartography Diff: ${t.enemySectors}</span>` : ''}
            </div>
          </div>

          <div class="transit-days-ctrl" title="Adjust Days Remaining (e.g., -1d per Astrocartography net success)">
            <button type="button" class="btn btn-xs" data-transit-delta="-1" data-tid="${esc(t.id)}" ${canEdit ? '' : 'disabled'}>-</button>
            <input type="number" min="0" max="999" class="transit-days-input" value="${t.daysRemaining}" data-transit-input="${esc(t.id)}" ${canEdit ? '' : 'disabled'} aria-label="Days remaining for ${esc(fleet.name)}" />
            <span class="muted mono" style="font-size:10px;">/${t.totalDays}d</span>
            <button type="button" class="btn btn-xs" data-transit-delta="1" data-tid="${esc(t.id)}" ${canEdit ? '' : 'disabled'}>+</button>
          </div>

          <div class="flex-row">
            <button type="button" class="btn btn-xs btn-cyan" data-transit-arrive="${esc(t.id)}" ${canEdit ? '' : 'disabled'}>Arrive</button>
            ${canEdit ? `<button type="button" class="btn btn-xs btn-danger" data-transit-cancel="${esc(t.id)}" title="Cancel transit and return to origin">✕</button>` : ''}
          </div>
        </div>`;
    }).join('');

    list.querySelectorAll('[data-transit-delta]').forEach(btn => {
      btn.addEventListener('click', () => {
        const t = state.transits.find(x => x.id === btn.dataset.tid);
        if (!t) return;
        const delta = Number(btn.dataset.transitDelta);
        updateTransitDays(t.id, Math.max(0, t.daysRemaining + delta));
      });
    });

    list.querySelectorAll('[data-transit-input]').forEach(inp => {
      inp.addEventListener('change', () => {
        updateTransitDays(inp.dataset.transitInput, Math.max(0, Math.round(Number(inp.value) || 0)));
      });
    });

    list.querySelectorAll('[data-transit-arrive]').forEach(btn => {
      btn.addEventListener('click', () => updateTransitDays(btn.dataset.transitArrive, 0));
    });

    list.querySelectorAll('[data-transit-cancel]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = state.transits.findIndex(x => x.id === btn.dataset.transitCancel);
        if (idx === -1) return;
        const t = state.transits[idx];
        const fl = getFleet(t.fleetId);
        state.transits.splice(idx, 1);
        toast(`Cancelled transit for ${fl?.name || 'fleet'}.`, 'warn');
        saveState();
        renderAll();
      });
    });
  }

  function updateTransitDays(transitId, newDays) {
    const idx = state.transits.findIndex(x => x.id === transitId);
    if (idx === -1) return;
    const t = state.transits[idx];
    const fl = getFleet(t.fleetId);
    t.daysRemaining = Math.max(0, newDays);
    const liveArr = computeArrivalInfo(state.meta.currentDay, t.daysRemaining);
    t.arrivalDay = liveArr.arrivalDay;
    t.arrivalPhase = liveArr.arrivalPhase;
    t.setbackDice = liveArr.setbackDice;
    if (t.daysRemaining <= 0) {
      if (fl) {
        fl.sector = t.toSector;
        fl.arrivalPhase = liveArr.arrivalPhase;
        fl.arrivalSetbackDice = liveArr.setbackDice;
        addLog(`${fl.name} arrived at ${t.toSector} (from ${t.fromSector}) in Phase ${liveArr.arrivalPhase}${liveArr.setbackDice > 0 ? ` — ${liveArr.setbackDice} arrival Setback` : ''}.`);
        toast(`${fl.name} arrived at ${t.toSector}!`, 'cyan');
      }
      state.transits.splice(idx, 1);
    }
    saveState();
    renderAll();
  }

  // ===== RENDER INACTIVE FLEETS GRID =====
  function renderInactiveFleets() {
    const grid = el('inactive-grid');
    const allInactive = state.fleets.filter(f => f.faction === 'inactive' && !f.hidden);
    const hiddenCount = state.fleets.filter(f => f.faction === 'inactive' && f.hidden).length;
    const isBonusFleet = f => f.unlockType === 'allied' || f.unlockType === 'mahact';
    const byBonus = allInactive.filter(f => {
      if (inactiveBonusFilter === 'fleet') {
        if (!isBonusFleet(f)) return false;
        if (inactiveFactionFilter !== 'all' && f.unlockType !== inactiveFactionFilter) return false;
        return true;
      }
      return !isBonusFleet(f);
    });
    el('inactive-count-label').textContent = `(${byBonus.length}/${allInactive.length})`;
    const hidEl = el('hidden-count-label');
    if (hidEl) hidEl.textContent = String(hiddenCount);

    const q = inactiveFilter.trim().toLowerCase();
    const filtered = q
      ? byBonus.filter(f =>
          f.name.toLowerCase().includes(q) ||
          (f.sector || '').toLowerCase().includes(q) ||
          (f.unlockTag || '').toLowerCase().includes(q) ||
          (f.homeworlds || '').toLowerCase().includes(q)
        )
      : byBonus;

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">${byBonus.length === 0 ? `No visible ${inactiveBonusFilter === 'fleet' ? 'region bonus' : 'non-bonus'} inactive fleets.` : 'No inactive fleets match that filter.'}</div>`;
      return;
    }

    grid.innerHTML = filtered.map(f => {
      const bonusRid = D.getRegionBonusId(f);
      const isDevouredLocked = Boolean(bonusRid && getRegion(bonusRid)?.devoured);
      const tagClass = isDevouredLocked ? 'devoured' : (f.unlockType === 'allied' ? 'allied' : f.unlockType === 'mahact' ? 'mahact' : 'negotiation');
      const tagLabel = isDevouredLocked
        ? `DEVOURED (${bonusRid})`
        : (f.unlockTag || `Negotiation (${f.sector || 'Unassigned'})`);
      const tip = `${f.name}${f.homeworlds ? ` — Home: ${f.homeworlds}` : ''}${bonusRid ? ` — Hover to highlight ${bonusRid} on map` : ''}${isDevouredLocked ? ` — LOCKED: ${bonusRid} Devoured` : ''}`;
      return `
        <article class="inactive-card tag-${tagClass} ${isDevouredLocked ? 'devoured-locked' : ''}" data-bonus-region="${esc(bonusRid || '')}" title="${esc(tip)}">
          <div class="flex-between" style="gap:3px;">
            <span class="fleet-name" title="${esc(tip)}" style="font-size:10.5px;">${esc(f.name)}</span>
            <span class="fleet-sector-pill" style="font-size:9px;">${esc(f.sector || '—')}</span>
          </div>
          <span class="unlock-tag-pill ${tagClass}" title="${esc(tagLabel)}">${esc(tagLabel)}</span>
          <div class="fleet-stats-row">
            <span>SZ <strong>${f.size}</strong> · Q <strong>${f.quality}</strong></span>
            <span>${esc(f.speed === 'Very Fast' ? 'V.Fast' : f.speed)}</span>
          </div>
          ${isGM() ? `
          <div class="flex-row" style="margin-top:auto;gap:2px;">
            <button type="button" class="btn btn-xs btn-cyan" style="flex:1;padding:2px 4px;font-size:9.5px;" data-claim-fleet="${esc(f.id)}">${isDevouredLocked ? 'Locked' : 'Claim'}</button>
            <button type="button" class="btn btn-xs" style="padding:2px 4px;font-size:9.5px;" data-edit-fleet="${esc(f.id)}">Edit</button>
            <button type="button" class="btn btn-xs" style="padding:2px 4px;font-size:9.5px;" data-hide-fleet="${esc(f.id)}" title="Hide this inactive fleet">Hide</button>
          </div>` : ''}
        </article>`;
    }).join('');

    grid.querySelectorAll('.inactive-card[data-bonus-region]').forEach(card => {
      const rid = card.dataset.bonusRegion;
      if (!rid) return;
      card.addEventListener('mouseenter', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.add('bonus-region-hover'));
      });
      card.addEventListener('mouseleave', () => {
        document.querySelectorAll(`.hex-group[data-region-id="${rid}"]`).forEach(hex => hex.classList.remove('bonus-region-hover'));
      });
    });

    grid.querySelectorAll('[data-claim-fleet]').forEach(btn => {
      btn.addEventListener('click', () => openClaimFleetModal(btn.dataset.claimFleet));
    });
    grid.querySelectorAll('[data-edit-fleet]').forEach(btn => {
      btn.addEventListener('click', () => openFleetEditorModal(btn.dataset.editFleet));
    });
    grid.querySelectorAll('[data-hide-fleet]').forEach(btn => {
      btn.addEventListener('click', () => {
        const fl = getFleet(btn.dataset.hideFleet);
        if (!fl) return;
        fl.hidden = true;
        toast(`Hidden ${fl.name}. Restore via Hidden (${hiddenCount + 1}).`, 'gold');
        saveState();
        renderInactiveFleets();
      });
    });
  }

  // ===== MODAL CONTROLLER =====
  let modalOnRequestClose = null;

  function openModal({ title, bodyHtml, footerHtml = '', wide = false, dockedRight = false, onRequestClose = null, onMount = null }) {
    modalOnRequestClose = typeof onRequestClose === 'function' ? onRequestClose : null;
    el('modal-title').textContent = title;
    el('modal-body').innerHTML = bodyHtml;
    el('modal-footer').innerHTML = footerHtml;
    el('modal-box').classList.toggle('wide', Boolean(wide && !dockedRight));
    el('modal-backdrop').classList.toggle('docked-right', Boolean(dockedRight));
    el('modal-backdrop').classList.remove('hidden');
    if (typeof onMount === 'function') onMount(el('modal-body'), el('modal-footer'));
  }

  function requestCloseModal() {
    if (typeof modalOnRequestClose === 'function') {
      modalOnRequestClose();
      return;
    }
    closeModal();
  }

  function closeModal() {
    modalOnRequestClose = null;
    el('modal-backdrop').classList.add('hidden');
    el('modal-backdrop').classList.remove('docked-right');
    selectedSectorId = null;
    if (!isGM() && remoteLiveResolution && liveResFollowMap) {
      highlightedRegionSectors = new Set(remoteLiveResolution.regionSectors || []);
      highlightedSectors = new Set(remoteLiveResolution.selectedSectors || []);
    } else {
      highlightedSectors = new Set();
      highlightedRegionSectors = new Set();
    }
    hoveredSectorId = null;
    renderHexMap();
  }

  // ===== MODAL 1: SECTOR INSPECTOR & CONTROL =====
  function openSectorModal(sectorId) {
    const sector = getSector(sectorId);
    if (!sector) return;
    const region = getRegion(sector.regionId);
    const stationed = state.fleets.filter(f => f.faction !== 'inactive' && f.sector === sectorId && !getTransitForFleet(f.id));
    const pcsHere = state.pcs.filter(p => p.sector === sectorId);

    const gmEditable = isGM();
    const factionButtons = ['allied', 'mahact', 'vuilraith', 'independent'].map(fk => `
      <button type="button" class="faction-pick-btn ${fk} ${sector.controller === fk ? 'active' : ''}" data-pick-ctrl="${fk}" ${gmEditable ? '' : 'disabled'}>
        ${esc(D.FACTIONS[fk].short)}
      </button>`).join('');

    openModal({
      title: `Sector ${sector.id} — ${region?.name || sector.regionId}`,
      bodyHtml: `
        <div class="flex-between wrap">
          <div class="flex-row">
            <span class="region-id-badge" style="background:${esc(region?.color || '#3B82F6')};">${esc(sector.regionId)}</span>
            ${sector.wormhole === 'alpha' ? '<span class="speed-pill" style="color:#67E8F9;border-color:#22D3EE;">α ALPHA Wormhole</span>' : ''}
            ${sector.wormhole === 'beta' ? '<span class="speed-pill" style="color:#FCD34D;border-color:#F59E0B;">β BETA Wormhole</span>' : ''}
          </div>
          ${region?.devoured ? '<span class="status-badge devoured">Region Devoured</span>' : ''}
        </div>

        <div class="form-field">
          <label class="form-label">${gmEditable ? 'Controlling Faction (auto-recalculates Region &amp; Amalgamation)' : 'Controlling Faction (Read-only in Player Mode)'}</label>
          <div class="faction-pick-grid" id="sector-ctrl-grid">${factionButtons}</div>
        </div>

        <div class="form-field">
          <label class="form-label" for="sector-worlds-input">Key Worlds</label>
          <textarea id="sector-worlds-input" class="form-textarea" style="min-height:60px;font-family:var(--font-sans);" placeholder="List key worlds in this sector" ${gmEditable ? '' : 'readonly'}>${esc(Array.isArray(sector.keyWorlds) ? sector.keyWorlds.join(', ') : (sector.keyWorlds || ''))}</textarea>
        </div>

        <div class="info-callout">
          <strong>Stationed Active Fleets (${stationed.length})</strong>
          ${stationed.length ? stationed.map(f => `<div class="flex-between"><span>${esc(f.name)} (${D.FACTIONS[f.faction]?.short})</span><span class="mono">SZ ${f.startingSize && f.size < f.startingSize ? `${f.size}/${f.startingSize}` : f.size} · Q ${f.quality} · ${esc(f.speed)}</span></div>`).join('') : '<span class="muted">None</span>'}
        </div>

        <div class="flex-between">
          <span style="font-size:11px;color:var(--text-secondary);"><strong>PCs Here:</strong> ${pcsHere.length ? pcsHere.map(p => esc(p.name)).join(', ') : 'None'}</span>
          <button type="button" class="btn btn-xs btn-cyan" id="sector-move-party-btn">Move Entire Party Here</button>
        </div>
        ${(() => {
          const nemsHere = getCharsInSector(sectorId, { includePcs: false, includeNemeses: true, respectFog: !isGM() });
          return nemsHere.length
            ? `<div class="muted" style="font-size:10.5px;"><strong>Nemeses Here:</strong> ${nemsHere.map(n => `<span style="color:${n.faction === 'vuilraith' ? '#E9D5FF' : '#FCA5A5'};font-weight:700;">${esc(n.name)}</span>${n.hiddenFromPlayers && isGM() ? ' <em>(Hidden)</em>' : ''}`).join(', ')}</div>`
            : '';
        })()}
        ${renderAbilityRemindersHtml(getCharsInSector(sectorId, { includePcs: true, includeNemeses: true, respectFog: !isGM() }), 'sector_control', 'Sector Control Reminders')}
      `,
      footerHtml: gmEditable
        ? `
        <button type="button" class="btn" id="modal-cancel">Close</button>
        <button type="button" class="btn btn-gold" id="sector-save-btn">Save Sector</button>
      `
        : `<button type="button" class="btn btn-gold" id="modal-cancel">Close</button>`,
      onMount: body => {
        let picked = sector.controller;
        if (gmEditable) {
          body.querySelectorAll('[data-pick-ctrl]').forEach(b => {
            b.addEventListener('click', () => {
              picked = b.dataset.pickCtrl;
              body.querySelectorAll('[data-pick-ctrl]').forEach(x => x.classList.toggle('active', x.dataset.pickCtrl === picked));
            });
          });
        }

        body.querySelector('#sector-move-party-btn').addEventListener('click', () => {
          openMovePartyModal(sector.id);
        });

        el('modal-cancel').addEventListener('click', closeModal);
        const saveBtn = el('sector-save-btn');
        if (saveBtn) {
          saveBtn.addEventListener('click', () => {
            if (!isGM()) return;
            const prev = sector.controller;
            sector.controller = picked;
            sector.keyWorlds = body.querySelector('#sector-worlds-input').value.trim();
            if (prev !== picked) {
              addLog(`Sector ${sector.id} control changed: ${D.FACTIONS[prev]?.short} → ${D.FACTIONS[picked]?.short}.`);
              if (picked === 'vuilraith') {
                if (!checkAutoDevour(sector.id)) {
                  toast(`${sector.id} now controlled by ${D.FACTIONS[picked]?.name}.`, 'cyan');
                }
              } else {
                toast(`${sector.id} now controlled by ${D.FACTIONS[picked]?.name}.`, 'cyan');
                checkAutoFleetUnlock(sector.id);
                if (picked === 'mahact') checkMahactNoFleetReminder(sector.id);
              }
            } else {
              toast(`Updated Sector ${sector.id}.`, 'gold');
            }
            saveState();
            renderAll();
            closeModal();
          });
        }
      }
    });
  }

  // ===== MODAL 2: MOVE FLEET (WORMHOLE + TRANSIT QUEUE + SETBACK) =====
  function openMoveFleetModal(fleetId, preselectedDest = '') {
    const fleet = getFleet(fleetId);
    if (!fleet) return;

    ensureCharacterData();
    const pcsInSector = state.pcs.filter(p => p && p.status !== 'eliminated' && p.sector === fleet.sector);
    const nemsInSector = isGM()
      ? state.nemeses.filter(n => n && n.status !== 'eliminated' && (n.attachedFleetId === fleet.id || (n.faction === fleet.faction && n.sector === fleet.sector)))
      : [];
    const sectorOptions = state.sectors.map(s =>
      `<option value="${s.id}" ${s.id === (preselectedDest || fleet.sector) ? 'selected' : ''}>${s.id} (${s.regionId}${s.wormhole ? ` · ${s.wormhole === 'alpha' ? 'α' : 'β'}` : ''})</option>`
    ).join('');

    const passengersHtml = pcsInSector.length ? `
      <div class="form-field">
        <div class="flex-between">
          <label class="form-label" style="margin:0;">Move Characters with Fleet (${pcsInSector.length} in ${esc(fleet.sector)})</label>
          <div class="flex-row" style="gap:4px;">
            <button type="button" class="btn btn-xs" id="mp-all-btn" style="padding:1px 5px;font-size:9px;">All</button>
            <button type="button" class="btn btn-xs" id="mp-none-btn" style="padding:1px 5px;font-size:9px;">None</button>
          </div>
        </div>
        <div class="pc-pass-list">
          ${pcsInSector.map(p => `
            <label class="pc-pass-row">
              <span class="flex-row" style="gap:6px;">
                <input type="checkbox" data-carry-pc="${esc(p.id)}" />
                <span class="pc-dot" style="background:${esc(p.color)};width:16px;height:16px;font-size:8px;">${esc(p.abbr)}</span>
                <strong>${esc(p.name)}</strong>
              </span>
              <span class="muted mono" style="font-size:10px;">${esc(p.sector)}</span>
            </label>`).join('')}
        </div>
      </div>` : '';

    const nemPassengersHtml = nemsInSector.length ? `
      <div class="form-field">
        <label class="form-label" style="margin:0;color:#FCA5A5;">Move Attached Nemeses with Fleet</label>
        <div class="pc-pass-list">
          ${nemsInSector.map(n => `
            <label class="pc-pass-row">
              <span class="flex-row" style="gap:6px;">
                <input type="checkbox" data-carry-nem="${esc(n.id)}" ${n.attachedFleetId === fleet.id ? 'checked' : ''} />
                <span class="nemesis-diamond" style="background:${esc(n.color)};width:14px;height:14px;font-size:7px;"><span>${esc(n.abbr)}</span></span>
                <strong>${esc(n.name)}</strong>
                ${n.attachedFleetId === fleet.id ? `<span class="nem-fleet-tag">Attached</span>` : ''}
              </span>
              <span class="muted mono" style="font-size:10px;">${esc(n.sector)}</span>
            </label>`).join('')}
        </div>
      </div>` : '';

    openModal({
      title: `Move Fleet — ${fleet.name}`,
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label">Origin Sector</label>
            <input class="form-input mono" value="${esc(fleet.sector || 'Unassigned')}" disabled />
          </div>
          <div class="form-field">
            <label class="form-label" for="move-dest-select">Destination Sector</label>
            <select id="move-dest-select" class="form-select">${sectorOptions}</select>
          </div>
          <div class="form-field">
            <label class="form-label">Speed</label>
            <input class="form-input" value="${esc(fleet.speed)} (${D.SPEED_DAYS_PER_SECTOR[fleet.speed] || 20}d/sector)" disabled />
          </div>
          <div class="form-field">
            <label class="form-label" for="move-astro-input">Astrocartography Net Successes (-1d ea)</label>
            <input type="number" id="move-astro-input" class="form-input" min="0" max="20" value="0" />
          </div>
          <div class="form-field full">
            <label class="flex-row" style="cursor:pointer;font-size:11.5px;">
              <input type="checkbox" id="move-use-wh" checked />
              <span>Use Wormhole-to-Wormhole shortcuts (0 days per α–α or β–β jump)</span>
            </label>
          </div>
          <div class="form-field full" id="move-wh-both-wrap" style="display:none;">
            <label class="flex-row" style="cursor:pointer;font-size:11.5px;color:#FDE68A;">
              <input type="checkbox" id="move-wh-both" />
              <span>Participating in Mass Combat on BOTH sides of wormhole (Setback = Fleet Size: ${fleet.size})</span>
            </label>
          </div>
        </div>
        ${passengersHtml}
        ${nemPassengersHtml}
        <div id="move-travel-reminders"></div>
        <div class="info-callout" id="move-preview-box"></div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-cyan" id="move-instant-btn">Move Instantly</button>
        <button type="button" class="btn btn-gold" id="move-queue-btn">Send in Transit</button>
      `,
      onMount: body => {
        const destSel = body.querySelector('#move-dest-select');
        const useWhChk = body.querySelector('#move-use-wh');
        const bothWrap = body.querySelector('#move-wh-both-wrap');
        const bothChk = body.querySelector('#move-wh-both');
        const astroInp = body.querySelector('#move-astro-input');
        const preview = body.querySelector('#move-preview-box');
        const remBox = body.querySelector('#move-travel-reminders');

        const allBtn = body.querySelector('#mp-all-btn');
        const noneBtn = body.querySelector('#mp-none-btn');
        if (allBtn) allBtn.addEventListener('click', () => { body.querySelectorAll('[data-carry-pc]').forEach(cb => { cb.checked = true; }); calc(); });
        if (noneBtn) noneBtn.addEventListener('click', () => { body.querySelectorAll('[data-carry-pc]').forEach(cb => { cb.checked = false; }); calc(); });
        body.querySelectorAll('[data-carry-pc], [data-carry-nem]').forEach(cb => cb.addEventListener('change', calc));

        function getCarriedPcIds() {
          return [...body.querySelectorAll('[data-carry-pc]:checked')].map(cb => cb.dataset.carryPc);
        }
        function getCarriedNemIds() {
          return [...body.querySelectorAll('[data-carry-nem]:checked')].map(cb => cb.dataset.carryNem);
        }

        function calc() {
          const toId = destSel.value;
          const carriedPcIds = getCarriedPcIds();
          const carriedNemIds = getCarriedNemIds();
          const carriedChars = getAllCharactersByIds([...carriedPcIds, ...carriedNemIds]);
          const qeHolders = carriedChars.filter(ch => charHasAbility(ch, 'quantum_entanglement'));
          const qeActive = hasQuantumEntanglement(carriedChars);
          const res = D.findShortestPath(fleet.sector, toId, state.sectors, useWhChk.checked, qeActive);
          const perSec = D.SPEED_DAYS_PER_SECTOR[fleet.speed] || 20;
          const baseDays = res.steps * perSec;
          const astro = Math.max(0, Math.round(Number(astroInp.value) || 0));
          const finalDays = Math.max(0, baseDays - astro);
          const enemyCrossed = D.countEnemySectors(res.path, fleet.faction, state.sectors);
          bothWrap.style.display = res.usedWormhole ? 'block' : 'none';
          const arr = computeArrivalInfo(state.meta.currentDay, finalDays);
          const whSplitSb = (res.usedWormhole && bothChk.checked) ? fleet.size : 0;
          const setback = arr.setbackDice + whSplitSb;

          if (remBox) {
            remBox.innerHTML = renderAbilityRemindersHtml(carriedChars, 'travel', 'Travel Ability Reminders');
          }

          preview.innerHTML = `
            <div class="flex-between">
              <strong>Route: ${esc(res.path.join(' → ') || toId)}</strong>
              <span class="mono">${res.steps} sec${res.usedWormhole ? ` (${res.wormholeHops} WH${res.usedCrossWormhole ? ' α↔β' : ''})` : ''}</span>
            </div>
            <div class="flex-between wrap" style="gap:6px;">
              <span>Transit Time: <strong class="mono">${finalDays} days</strong>${astro ? ` (base ${baseDays}d - ${astro}d)` : ''}</span>
              <span style="color:#67E8F9;font-weight:700;">Arrives: Phase ${arr.arrivalPhase} (Day ${arr.arrivalDayInPhase}/20 · d${arr.arrivalDay})</span>
            </div>
            <div class="flex-between wrap" style="gap:6px;">
              <span class="muted" style="font-size:10px;">Days absent in Phase ${arr.arrivalPhase}: <strong>${arr.daysAbsent}</strong> → ${arr.setbackDice} partial-phase${whSplitSb > 0 ? ` + ${whSplitSb} WH split` : ''} Setback</span>
              <span>Setback Dice: <span class="dice-icons" style="vertical-align:middle;">${renderDicePoolHtml(0, 0, setback)}</span> (${setback})</span>
            </div>
            ${arr.skipsCurrentPhase ? `<div style="color:#FDE68A;">⏳ <strong>Long Journey:</strong> Entirely in transit during Phase ${getPhaseInfo(state.meta.currentDay, state.meta).phaseNum} — will not participate in Mass Combat until <strong>Phase ${arr.arrivalPhase}</strong>.</div>` : ''}
            ${qeActive ? `<div style="color:#6EE7B7;">✦ <strong>Quantum Entanglement (${esc(qeHolders.map(c => c.name).join(', '))} aboard):</strong> α ↔ β cross-wormhole jumps enabled (0 days).</div>` : ''}
            ${enemyCrossed > 0 ? `<div style="color:#FCA5A5;">⚠ Crosses <strong>${enemyCrossed}</strong> enemy-controlled sector${enemyCrossed === 1 ? '' : 's'} (Astrocartography Diff ${enemyCrossed}).</div>` : ''}
          `;
          return {
            toId, path: res.path, baseDays, finalDays, setback,
            arrivalDay: arr.arrivalDay, arrivalPhase: arr.arrivalPhase,
            arrivalSetback: arr.setbackDice, enemyCrossed,
            bothSides: res.usedWormhole && bothChk.checked
          };
        }

        destSel.addEventListener('change', calc);
        useWhChk.addEventListener('change', calc);
        bothChk.addEventListener('change', calc);
        astroInp.addEventListener('input', calc);
        calc();

        el('modal-cancel').addEventListener('click', closeModal);
        el('move-instant-btn').addEventListener('click', () => {
          const c = calc();
          const from = fleet.sector;
          fleet.sector = c.toId;
          fleet.arrivalPhase = null;
          fleet.arrivalSetbackDice = 0;
          const carriedPcs = getCarriedPcIds();
          const carriedNems = getCarriedNemIds();
          const carriedNames = [];
          carriedPcs.forEach(pid => {
            const pc = state.pcs.find(p => p.id === pid);
            if (pc) { pc.sector = c.toId; carriedNames.push(pc.name); }
          });
          carriedNems.forEach(nid => {
            const nem = state.nemeses.find(n => n.id === nid);
            if (nem) { nem.sector = c.toId; carriedNames.push(nem.name); }
          });
          applyNeuroglaiveOnArrival(fleet, c.toId, [...carriedPcs, ...carriedNems]);
          syncNemesisFogOfWar();
          addLog(`${fleet.name} moved immediately: ${from} → ${c.toId}${carriedNames.length ? ` (carrying ${carriedNames.join(', ')})` : ''}.`);
          toast(`${fleet.name} repositioned to ${c.toId}${carriedNames.length ? ` with ${carriedNames.join(', ')}` : ''}.`, 'cyan');
          saveState();
          renderAll();
          closeModal();
        });
        el('move-queue-btn').addEventListener('click', () => {
          const c = calc();
          if (c.toId === fleet.sector) {
            toast('Choose a different destination sector.', 'warn');
            return;
          }
          const carriedPcs = getCarriedPcIds();
          const carriedNems = getCarriedNemIds();
          const carriedNames = [
            ...carriedPcs.map(pid => state.pcs.find(p => p.id === pid)?.name),
            ...carriedNems.map(nid => state.nemeses.find(n => n.id === nid)?.name)
          ].filter(Boolean);
          if (c.finalDays === 0) {
            const from = fleet.sector;
            fleet.sector = c.toId;
            fleet.arrivalPhase = c.arrivalPhase;
            fleet.arrivalSetbackDice = c.arrivalSetback;
            if (c.bothSides) fleet.wormholeMode = 'match';
            carriedPcs.forEach(pid => {
              const pc = state.pcs.find(p => p.id === pid);
              if (pc) pc.sector = c.toId;
            });
            carriedNems.forEach(nid => {
              const nem = state.nemeses.find(n => n.id === nid);
              if (nem) nem.sector = c.toId;
            });
            applyNeuroglaiveOnArrival(fleet, c.toId, [...carriedPcs, ...carriedNems]);
            syncNemesisFogOfWar();
            addLog(`${fleet.name} jumped via wormhole: ${from} → ${c.toId} (0d${c.bothSides ? `, WH split Setback ${fleet.size}` : ''})${carriedNames.length ? ` with ${carriedNames.join(', ')}` : ''}.`);
            toast(`${fleet.name} arrived instantly at ${c.toId} (0 days)!`, 'cyan');
          } else {
            state.transits.push({
              id: `tr-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              fleetId: fleet.id,
              fromSector: fleet.sector,
              toSector: c.toId,
              path: c.path,
              carryingPcIds: carriedPcs,
              carryingNemesisIds: carriedNems,
              totalDays: c.baseDays,
              daysRemaining: c.finalDays,
              arrivalDay: c.arrivalDay,
              arrivalPhase: c.arrivalPhase,
              setbackDice: c.arrivalSetback,
              enemySectors: c.enemyCrossed,
              wormholeBothSides: c.bothSides
            });
            addLog(`${fleet.name} departed ${fleet.sector} → ${c.toId} (${c.finalDays}d, arrives Phase ${c.arrivalPhase}, ${c.arrivalSetback} Setback)${carriedNames.length ? ` carrying ${carriedNames.join(', ')}` : ''}.`);
            toast(`${fleet.name} entered transit (${c.finalDays}d · arrives P${c.arrivalPhase})${carriedNames.length ? ` w/ ${carriedNames.length} char(s)` : ''}.`, 'gold');
          }
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  // ===== MODAL 3: SPLIT FLEET =====
  function getFleetOriginFaction(fleet) {
    if (!fleet) return '';
    if (fleet.originFaction && String(fleet.originFaction).trim()) {
      return String(fleet.originFaction).trim();
    }
    const name = String(fleet.name || '').trim();
    if (/^hacan\b/i.test(name)) return 'Hacan';
    return name;
  }

  function getAllOriginFactions() {
    const set = new Set(['Hacan']);
    state.fleets.forEach(f => {
      const of = getFleetOriginFaction(f);
      if (of) set.add(of);
    });
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function openSplitFleetModal(fleetId) {
    const fleet = getFleet(fleetId);
    if (!fleet || fleet.size < 2) return;
    const defaultA = Math.ceil(fleet.size / 2);
    const defaultB = fleet.size - defaultA;
    const origFac = getFleetOriginFaction(fleet);

    openModal({
      title: `Split Fleet — ${fleet.name} (Size ${fleet.size})`,
      bodyHtml: `
        <div class="info-callout" style="margin-bottom:8px;">
          <span>Faction preserved for re-merging: <strong>${esc(origFac)}</strong></span>
          <span class="muted" style="font-size:10.5px;">Both fleets inherit <strong>Quality ${fleet.quality}</strong> and <strong>${esc(fleet.speed)}</strong> speed.</span>
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="split-name-a">Fleet 1 Name</label>
            <input id="split-name-a" class="form-input" value="${esc(fleet.name)} 1st" />
          </div>
          <div class="form-field">
            <label class="form-label" for="split-size-a">Fleet 1 Size (1–${fleet.size - 1})</label>
            <input type="number" id="split-size-a" class="form-input" min="1" max="${fleet.size - 1}" value="${defaultA}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="split-name-b">Fleet 2 Name</label>
            <input id="split-name-b" class="form-input" value="${esc(fleet.name)} 2nd" />
          </div>
          <div class="form-field">
            <label class="form-label" for="split-size-b">Fleet 2 Size</label>
            <input type="number" id="split-size-b" class="form-input" value="${defaultB}" disabled />
          </div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="split-confirm-btn">Split Fleet</button>
      `,
      onMount: body => {
        const sa = body.querySelector('#split-size-a');
        const sb = body.querySelector('#split-size-b');
        sa.addEventListener('input', () => {
          const val = Math.min(fleet.size - 1, Math.max(1, Math.round(Number(sa.value) || 1)));
          sa.value = String(val);
          sb.value = String(fleet.size - val);
        });
        el('modal-cancel').addEventListener('click', closeModal);
        el('split-confirm-btn').addEventListener('click', () => {
          const sizeA = Math.min(fleet.size - 1, Math.max(1, Math.round(Number(sa.value) || 1)));
          const sizeB = fleet.size - sizeA;
          const qVal = fleet.quality;
          const spVal = fleet.speed;
          const nameA = body.querySelector('#split-name-a').value.trim() || `${fleet.name} 1st`;
          const nameB = body.querySelector('#split-name-b').value.trim() || `${fleet.name} 2nd`;

          fleet.name = nameA;
          fleet.size = sizeA;
          fleet.quality = qVal;
          fleet.speed = spVal;
          fleet.originFaction = origFac;

          state.fleets.push({
            id: `f-split-${Date.now()}`,
            name: nameB,
            originFaction: origFac,
            faction: fleet.faction,
            sector: fleet.sector,
            size: sizeB,
            quality: qVal,
            speed: spVal,
            unlockTag: '',
            homeSector: fleet.sector
          });

          addLog(`Split ${origFac} into ${nameA} (SZ ${sizeA}) & ${nameB} (SZ ${sizeB}) in ${fleet.sector}.`);
          toast(`Split fleet into ${nameA} and ${nameB}.`, 'cyan');
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  // ===== MODAL 4: COMBINE FLEETS (SAME FACTION, SAME SECTOR) =====
  function openCombineModal(anchorFleetId = null) {
    const anchor = anchorFleetId ? getFleet(anchorFleetId) : null;
    const eligibleGroups = [];
    const byKey = {};
    state.fleets.forEach(f => {
      if (f.faction === 'inactive' || !f.sector || getTransitForFleet(f.id)) return;
      if (!canControlFleet(f)) return;
      const orig = getFleetOriginFaction(f);
      const k = `${f.faction}|${f.sector}|${orig.toLowerCase()}`;
      if (!byKey[k]) byKey[k] = { faction: f.faction, sector: f.sector, originFaction: orig, fleets: [] };
      byKey[k].fleets.push(f);
    });
    Object.values(byKey).forEach(entry => {
      if (entry.fleets.length >= 2) {
        eligibleGroups.push(entry);
      }
    });

    if (eligibleGroups.length === 0) {
      openModal({
        title: 'Combine Fleets',
        bodyHtml: `<div class="info-callout warn">No sectors currently hold 2 or more controlled fleets from the same faction ready to merge. (Fleets from different factions cannot be merged — e.g. Hacan Mercenary fleets can merge together, and split fleets can re-merge.)</div>`,
        footerHtml: `<button type="button" class="btn" id="modal-cancel">Close</button>`,
        onMount: () => el('modal-cancel').addEventListener('click', closeModal)
      });
      return;
    }

    const anchorOrig = anchor ? getFleetOriginFaction(anchor).toLowerCase() : null;
    const defaultGroup = anchor
      ? eligibleGroups.find(g => g.faction === anchor.faction && g.sector === anchor.sector && g.originFaction.toLowerCase() === anchorOrig) || eligibleGroups[0]
      : eligibleGroups[0];

    const groupOpts = eligibleGroups.map((g, i) =>
      `<option value="${i}" ${g === defaultGroup ? 'selected' : ''}>${D.FACTIONS[g.faction].short} · ${esc(g.originFaction)} in ${g.sector} (${g.fleets.length} fleets)</option>`
    ).join('');

    openModal({
      title: 'Combine Fleets',
      bodyHtml: `
        <div class="form-field">
          <label class="form-label" for="combine-group-sel">Faction &amp; Sector</label>
          <select id="combine-group-sel" class="form-select">${groupOpts}</select>
        </div>
        <div id="combine-checkboxes" style="display:flex;flex-direction:column;gap:5px;"></div>
        <div class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="combine-name">Combined Fleet Name</label>
            <input id="combine-name" class="form-input" />
          </div>
          <div class="form-field">
            <label class="form-label" for="combine-qual">Quality (default weighted avg)</label>
            <input type="number" id="combine-qual" class="form-input" min="0" max="5" />
          </div>
          <div class="form-field">
            <label class="form-label" for="combine-speed">Speed</label>
            <select id="combine-speed" class="form-select">
              ${Object.keys(D.SPEED_DAYS_PER_SECTOR).map(sp => `<option value="${sp}">${sp}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="info-callout" id="combine-preview"></div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="combine-confirm-btn">Merge Selected Fleets</button>
      `,
      onMount: body => {
        const grpSel = body.querySelector('#combine-group-sel');
        const boxWrap = body.querySelector('#combine-checkboxes');
        const nameInp = body.querySelector('#combine-name');
        const qualInp = body.querySelector('#combine-qual');
        const speedSel = body.querySelector('#combine-speed');
        const preview = body.querySelector('#combine-preview');

        function renderCheckboxes() {
          const g = eligibleGroups[Number(grpSel.value)] || eligibleGroups[0];
          boxWrap.innerHTML = g.fleets.map(f => `
            <label class="flex-between" style="padding:5px 8px;background:rgba(9,14,26,0.55);border:1px solid var(--border-subtle);border-radius:6px;cursor:pointer;">
              <span class="flex-row"><input type="checkbox" checked data-cf="${esc(f.id)}" /><strong>${esc(f.name)}</strong></span>
              <span class="mono muted">SZ ${f.size} · Q ${f.quality} · ${esc(f.speed)}</span>
            </label>`).join('');
          nameInp.value = g.fleets[0].name;
          speedSel.value = g.fleets[0].speed;
          boxWrap.querySelectorAll('[data-cf]').forEach(c => c.addEventListener('change', recalc));
          recalc();
        }

        function recalc() {
          const g = eligibleGroups[Number(grpSel.value)] || eligibleGroups[0];
          const chosenIds = [...boxWrap.querySelectorAll('[data-cf]:checked')].map(c => c.dataset.cf);
          const chosen = g.fleets.filter(f => chosenIds.includes(f.id));
          const pool = D.computeDicePool(chosen);
          const cappedSize = Math.min(5, pool.combinedSize);
          qualInp.value = String(pool.weightedAvgQuality);
          preview.innerHTML = `Selected <strong>${chosen.length}</strong> fleets → Combined Size: <strong class="mono">${cappedSize}</strong>${pool.combinedSize > 5 ? ` (capped from ${pool.combinedSize})` : ''} · Weighted Quality: <strong class="mono">${pool.weightedAvgQuality}</strong>`;
          return { g, chosen, cappedSize };
        }

        grpSel.addEventListener('change', renderCheckboxes);
        renderCheckboxes();

        el('modal-cancel').addEventListener('click', closeModal);
        el('combine-confirm-btn').addEventListener('click', () => {
          const { g, chosen, cappedSize } = recalc();
          if (chosen.length < 2) {
            toast('Select at least 2 fleets to combine.', 'warn');
            return;
          }
          const primary = chosen[0];
          const removeIds = new Set(chosen.slice(1).map(f => f.id));
          primary.name = nameInp.value.trim() || primary.name;
          primary.originFaction = g.originFaction;
          primary.size = cappedSize;
          primary.quality = Math.min(5, Math.max(0, Math.round(Number(qualInp.value) || primary.quality)));
          primary.speed = speedSel.value || primary.speed;

          state.fleets = state.fleets.filter(f => !removeIds.has(f.id));
          addLog(`Combined ${chosen.length} fleets in ${g.sector} into ${primary.name} (SZ ${primary.size}, Q ${primary.quality}).`);
          toast(`Merged into ${primary.name}!`, 'cyan');
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  // ===== MODAL 5: CLAIM / ACTIVATE INACTIVE FLEET =====
  function openClaimFleetModal(fleetId) {
    if (!isGM()) {
      toast('Switch to GM Mode to claim inactive fleets.', 'warn');
      return;
    }
    const fleet = getFleet(fleetId);
    if (!fleet) return;
    const defaultFaction = fleet.unlockType === 'mahact' ? 'mahact' : 'allied';
    const defaultSector = fleet.sector || 'D3';

    openModal({
      title: `Activate Fleet — ${fleet.name}`,
      bodyHtml: `
        <div class="info-callout">
          <strong>${esc(fleet.name)}</strong>
          <span>Size ${fleet.size} · Quality ${fleet.quality} · Speed ${esc(fleet.speed)} · ${esc(fleet.unlockTag || 'Negotiation')}</span>
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="claim-faction">Assign to Faction</label>
            <select id="claim-faction" class="form-select">
              <option value="allied" ${defaultFaction === 'allied' ? 'selected' : ''}>Allied Forces (Reality Rebellion)</option>
              ${isGM() ? `<option value="mahact" ${defaultFaction === 'mahact' ? 'selected' : ''}>Mahact Alliance</option>
              <option value="vuilraith">Vuil'raith Cabal (Exception)</option>` : ''}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="claim-sector">Deploy to Sector</label>
            <select id="claim-sector" class="form-select">
              ${state.sectors.map(s => `<option value="${s.id}" ${s.id === defaultSector ? 'selected' : ''}>${s.id} (${s.regionId})</option>`).join('')}
            </select>
          </div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="claim-confirm-btn">Activate onto Map</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('claim-confirm-btn').addEventListener('click', () => {
          fleet.faction = body.querySelector('#claim-faction').value;
          fleet.sector = body.querySelector('#claim-sector').value;
          addLog(`Activated ${fleet.name} for ${D.FACTIONS[fleet.faction].name} in ${fleet.sector}.`);
          toast(`${fleet.name} deployed to ${fleet.sector}!`, 'cyan');
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  // ===== MODAL 6: GM FLEET EDITOR / ADD FLEET =====
  function openFleetEditorModal(fleetId = null, defaultFaction = 'allied') {
    const isNew = !fleetId;
    const fleet = isNew
      ? {
          id: `f-custom-${Date.now()}`,
          name: '',
          faction: defaultFaction,
          sector: defaultFaction === 'inactive' ? '' : 'D3',
          size: 2,
          startingSize: 2,
          homeworlds: '',
          quality: 3,
          speed: 'Average',
          unlockType: 'negotiation',
          unlockTag: defaultFaction === 'inactive' ? 'Negotiation' : '',
          hidden: false
        }
      : getFleet(fleetId);
    if (!fleet) return;

    const originOptions = getAllOriginFactions();
    const curOrigin = isNew ? '' : getFleetOriginFaction(fleet);

    openModal({
      title: isNew ? (defaultFaction === 'inactive' ? 'Create New Inactive Fleet (GM)' : 'Add New Fleet (GM)') : `Edit Fleet — ${fleet.name}`,
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="fe-name">Fleet Name</label>
            <input id="fe-name" class="form-input" value="${esc(fleet.name)}" placeholder="e.g., Hacan Mercenary Fleet 4" />
          </div>
          <div class="form-field full">
            <label class="form-label" for="fe-origin">Fleet Faction (for merging — pick existing or type new)</label>
            <input id="fe-origin" class="form-input" list="fe-origin-list" value="${esc(curOrigin)}" placeholder="Defaults to fleet name (or Hacan for Hacan Mercenaries)" />
            <datalist id="fe-origin-list">
              ${originOptions.map(o => `<option value="${esc(o)}"></option>`).join('')}
            </datalist>
            <span class="muted" style="font-size:9.5px;">Only fleets with the same Fleet Faction, alignment, and sector can merge.</span>
          </div>
          <div class="form-field">
            <label class="form-label" for="fe-faction">Controlling Faction</label>
            <select id="fe-faction" class="form-select">
              <option value="allied" ${fleet.faction === 'allied' ? 'selected' : ''}>Allied Forces</option>
              <option value="mahact" ${fleet.faction === 'mahact' ? 'selected' : ''}>Mahact Alliance</option>
              <option value="vuilraith" ${fleet.faction === 'vuilraith' ? 'selected' : ''}>Vuil'raith Cabal</option>
              <option value="inactive" ${fleet.faction === 'inactive' ? 'selected' : ''}>Inactive</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="fe-sector">Sector</label>
            <select id="fe-sector" class="form-select">
              <option value="" ${!fleet.sector ? 'selected' : ''}>Unassigned</option>
              ${state.sectors.map(s => `<option value="${s.id}" ${s.id === fleet.sector ? 'selected' : ''}>${s.id} (${s.regionId})</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="fe-size">Size (0–5)</label>
            <input type="number" id="fe-size" class="form-input" min="0" max="5" value="${fleet.size}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="fe-qual">Quality (0–5)</label>
            <input type="number" id="fe-qual" class="form-input" min="0" max="5" value="${fleet.quality}" />
          </div>
          <div class="form-field">
            <label class="form-label" for="fe-speed">Speed</label>
            <select id="fe-speed" class="form-select">
              ${Object.keys(D.SPEED_DAYS_PER_SECTOR).map(sp => `<option value="${sp}" ${sp === fleet.speed ? 'selected' : ''}>${sp}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="fe-utype">Inactive Tag Style</label>
            <select id="fe-utype" class="form-select">
              <option value="negotiation" ${fleet.unlockType === 'negotiation' ? 'selected' : ''}>Negotiation (Slate)</option>
              <option value="allied" ${fleet.unlockType === 'allied' ? 'selected' : ''}>Allied Fleet Bonus (Blue)</option>
              <option value="mahact" ${fleet.unlockType === 'mahact' ? 'selected' : ''}>Mahact Fleet Bonus (Red)</option>
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label" for="fe-utag">Unlock Tag Label</label>
            <input id="fe-utag" class="form-input" value="${esc(fleet.unlockTag || '')}" placeholder="e.g., Allied Fleet Bonus (R1) or Negotiation (C2)" />
          </div>
          <div class="form-field full">
            <label class="flex-row" style="cursor:pointer;font-size:11.5px;">
              <input type="checkbox" id="fe-hidden" ${fleet.hidden ? 'checked' : ''} />
              <span>Hide from main Inactive Fleets grid</span>
            </label>
          </div>
        </div>
      `,
      footerHtml: `
        ${!isNew ? `<button type="button" class="btn btn-danger" id="fe-delete-btn" style="margin-right:auto;">Delete</button>` : ''}
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="fe-save-btn">${isNew ? 'Create Fleet' : 'Save Changes'}</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        if (!isNew) {
          el('fe-delete-btn').addEventListener('click', () => {
            state.fleets = state.fleets.filter(f => f.id !== fleet.id);
            state.transits = state.transits.filter(t => t.fleetId !== fleet.id);
            toast(`Deleted fleet ${fleet.name}.`, 'warn');
            saveState();
            renderAll();
            closeModal();
            promptAttachedNemesesOnFleetEliminated([fleet]);
          });
        }
        el('fe-save-btn').addEventListener('click', () => {
          const name = body.querySelector('#fe-name').value.trim();
          if (!name) { toast('Fleet name is required.', 'warn'); return; }
          const oldSize = isNew ? 0 : (Number(fleet.size) || 0);
          const rawOrigin = body.querySelector('#fe-origin').value.trim();
          fleet.name = name;
          fleet.originFaction = rawOrigin || (/^hacan\b/i.test(name) ? 'Hacan' : name);
          fleet.faction = body.querySelector('#fe-faction').value;
          fleet.sector = body.querySelector('#fe-sector').value;
          fleet.size = Math.min(5, Math.max(0, Math.round(Number(body.querySelector('#fe-size').value) || 0)));
          if (isNew) fleet.startingSize = fleet.size;
          fleet.quality = Math.min(5, Math.max(0, Math.round(Number(body.querySelector('#fe-qual').value) || 0)));
          fleet.speed = body.querySelector('#fe-speed').value;
          fleet.unlockType = body.querySelector('#fe-utype').value;
          fleet.unlockTag = body.querySelector('#fe-utag').value.trim();
          fleet.hidden = body.querySelector('#fe-hidden').checked;
          if (fleet.faction === 'inactive') {
            state.transits = state.transits.filter(t => t.fleetId !== fleet.id);
          }
          if (isNew) state.fleets.push(fleet);
          syncNemesisFogOfWar();
          toast(`${isNew ? 'Created' : 'Saved'} ${fleet.name}.`, 'cyan');
          saveState();
          renderAll();
          closeModal();
          if (!isNew && oldSize > 0 && fleet.size === 0) {
            promptAttachedNemesesOnFleetEliminated([fleet]);
          }
        });
      }
    });
  }

  // ===== MODAL 7: MOVE PC / MOVE ENTIRE PARTY =====
  function openMovePcModal(pcId, preselectedDest = '') {
    const pc = state.pcs.find(p => p.id === pcId);
    if (!pc) return;
    openPartyTravelDialog({ mode: 'single', pc, preselectedDest });
  }

  function openMovePartyModal(preselectedDest = '') {
    openPartyTravelDialog({ mode: 'party', preselectedDest });
  }

  function openPartyTravelDialog({ mode, pc = null, preselectedDest = '' }) {
    const activePcs = getActivePcs();
    const movingPcs = mode === 'single' ? [pc] : activePcs;
    const origin = mode === 'single' ? pc.sector : (activePcs[0]?.sector || state.pcs[0]?.sector || 'D3');
    const title = mode === 'single' ? `Move PC — ${pc.name}` : 'Move Entire Party';

    openModal({
      title,
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="pt-dest">Destination Sector</label>
            <select id="pt-dest" class="form-select">
              ${state.sectors.map(s => `<option value="${s.id}" ${s.id === (preselectedDest || origin) ? 'selected' : ''}>${s.id} (${s.regionId}${s.wormhole ? ` · ${s.wormhole === 'alpha' ? 'α' : 'β'}` : ''})</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="pt-speed">Travel Speed</label>
            <select id="pt-speed" class="form-select">
              ${Object.entries(D.SPEED_DAYS_PER_SECTOR).map(([sp, days]) => `<option value="${sp}" ${sp === 'Fast' ? 'selected' : ''}>${sp} (${days}d / sector)</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label class="flex-row" style="cursor:pointer;font-size:11.5px;">
              <input type="checkbox" id="pt-use-wh" checked />
              <span>Use Wormhole-to-Wormhole jumps (0 sectors / 0 days)</span>
            </label>
          </div>
          <div class="form-field full">
            <label class="flex-row" style="cursor:pointer;font-size:11.5px;">
              <input type="checkbox" id="pt-advance-days" />
              <span>Also advance Global Day Tracker by travel days</span>
            </label>
          </div>
        </div>
        <div class="info-callout" id="pt-preview"></div>
      `,
      footerHtml: `
        ${mode === 'single' && pc ? `<button type="button" class="btn" id="pt-edit-pc-btn" style="margin-right:auto;">Edit PC</button>` : ''}
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-cyan" id="pt-instant-btn">Move Instantly</button>
        <button type="button" class="btn btn-gold" id="pt-confirm-btn">${mode === 'single' ? `Move ${esc(pc.name)}` : `Move Entire Party (${movingPcs.length})`}</button>
      `,
      onMount: body => {
        const destSel = body.querySelector('#pt-dest');
        const speedSel = body.querySelector('#pt-speed');
        const whChk = body.querySelector('#pt-use-wh');
        const advChk = body.querySelector('#pt-advance-days');
        const preview = body.querySelector('#pt-preview');

        function calc() {
          const toId = destSel.value;
          const allowCross = hasQuantumEntanglement(movingPcs);
          const qeNames = movingPcs.filter(p => charHasAbility(p, 'quantum_entanglement')).map(p => p.name).join(', ');
          const res = D.findShortestPath(origin, toId, state.sectors, whChk.checked, allowCross);
          const days = res.steps * (D.SPEED_DAYS_PER_SECTOR[speedSel.value] || 10);
          const diff = D.getPartyDifficulty(res.steps);
          let diceHtml = '';
          for (let i = 0; i < diff.purple; i++) diceHtml += dieSvg('purple', 'Difficulty');
          for (let i = 0; i < diff.red; i++) diceHtml += dieSvg('red', 'Challenge');

          preview.innerHTML = `
            <div class="flex-between">
              <strong>${esc(origin)} → ${esc(toId)} (${res.steps} sec${res.usedWormhole ? `, via WH${res.usedCrossWormhole ? ' α↔β' : ''}` : ''})</strong>
              <span class="mono">${days} days</span>
            </div>
            <div class="flex-between">
              <span>Party Travel Check: <strong>${esc(diff.label)}</strong></span>
              <span class="dice-icons">${diceHtml || '<span class="muted">0</span>'}</span>
            </div>
            ${allowCross ? `<div style="color:#6EE7B7;">✦ <strong>Quantum Entanglement${qeNames ? ` (${esc(qeNames)})` : ''}:</strong> α ↔ β cross-wormhole jumps enabled (0 days).</div>` : ''}
            ${renderAbilityRemindersHtml(movingPcs, 'travel', 'Party Travel Ability Reminders')}
          `;
          return { toId, days, diff, res };
        }

        destSel.addEventListener('change', calc);
        speedSel.addEventListener('change', calc);
        whChk.addEventListener('change', calc);
        calc();

        el('modal-cancel').addEventListener('click', closeModal);
        const editPcBtn = el('pt-edit-pc-btn');
        if (editPcBtn && pc) editPcBtn.addEventListener('click', () => openCharacterEditorModal('pc', pc.id));
        el('pt-instant-btn').addEventListener('click', () => {
          const toId = destSel.value;
          if (mode === 'single') {
            pc.sector = toId;
            addLog(`${pc.name} moved immediately to ${toId}.`);
            toast(`${pc.name} moved instantly to ${toId}.`, 'cyan');
          } else {
            movingPcs.forEach(p => { p.sector = toId; });
            addLog(`Entire party moved immediately to ${toId}.`);
            toast(`Entire party moved instantly to ${toId}!`, 'cyan');
          }
          syncNemesisFogOfWar();
          saveState();
          renderAll();
          closeModal();
        });
        el('pt-confirm-btn').addEventListener('click', () => {
          const c = calc();
          if (mode === 'single') {
            pc.sector = c.toId;
            addLog(`${pc.name} traveled to ${c.toId} (${c.days}d, ${c.diff.label}).`);
            toast(`${pc.name} moved to ${c.toId}.`, 'cyan');
          } else {
            movingPcs.forEach(p => { p.sector = c.toId; });
            addLog(`Entire party traveled to ${c.toId} (${speedSel.value}, ${c.days}d, ${c.diff.label}).`);
            toast(`Entire party moved to ${c.toId}!`, 'cyan');
          }
          syncNemesisFogOfWar();
          if (advChk.checked && c.days > 0) {
            advanceDays(c.days);
            closeModal();
            return;
          }
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  // ===== MODAL 8: EDIT REGION / RULE / TRAVEL LOG =====
  function openRegionEditor(regionId) {
    const r = getRegion(regionId);
    if (!r) return;
    const ab = r.strategicAbility || {};
    const isSplit = typeof ab === 'object' && !ab.shared && (ab.allied !== undefined || ab.mahact !== undefined);
    const sharedText = typeof ab === 'string' ? ab : (ab.shared || '');

    openModal({
      title: `Edit ${r.id} — ${r.name}`,
      bodyHtml: `
        <div class="form-field">
          <label class="form-label" for="re-name">Region Name</label>
          <input id="re-name" class="form-input" value="${esc(r.name)}" />
        </div>
        ${isSplit ? `
          <div class="form-field">
            <label class="form-label" for="re-ability-allied">Allied Strategic Ability</label>
            <textarea id="re-ability-allied" class="form-textarea" style="min-height:60px;font-family:var(--font-sans);">${esc(ab.allied || '')}</textarea>
          </div>
          <div class="form-field">
            <label class="form-label" for="re-ability-mahact">Mahact Strategic Ability</label>
            <textarea id="re-ability-mahact" class="form-textarea" style="min-height:60px;font-family:var(--font-sans);">${esc(ab.mahact || '')}</textarea>
          </div>
        ` : `
          <div class="form-field">
            <label class="form-label" for="re-ability">Strategic Ability (Shared)</label>
            <textarea id="re-ability" class="form-textarea" style="min-height:80px;font-family:var(--font-sans);">${esc(sharedText)}</textarea>
          </div>
        `}
        <div class="form-field">
          <label class="form-label" for="re-allied">Allied Fleet Unlock</label>
          <input id="re-allied" class="form-input" value="${esc(r.alliedUnlock)}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="re-mahact">Mahact Fleet Unlock</label>
          <input id="re-mahact" class="form-input" value="${esc(r.mahactUnlock)}" />
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="re-save-btn">Save Region</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('re-save-btn').addEventListener('click', () => {
          r.name = body.querySelector('#re-name').value.trim() || r.name;
          if (isSplit) {
            r.strategicAbility = {
              allied: body.querySelector('#re-ability-allied').value.trim(),
              mahact: body.querySelector('#re-ability-mahact').value.trim()
            };
          } else {
            r.strategicAbility = {
              shared: body.querySelector('#re-ability').value.trim()
            };
          }
          r.alliedUnlock = body.querySelector('#re-allied').value.trim();
          r.mahactUnlock = body.querySelector('#re-mahact').value.trim();
          toast(`Updated ${r.id}.`, 'cyan');
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  function openRuleEditor(idx) {
    const rule = state.campaignRules[idx];
    if (!rule) return;
    openModal({
      title: `Edit Rule — ${rule.title}`,
      bodyHtml: `
        <div class="form-field">
          <label class="form-label" for="rule-title">Title</label>
          <input id="rule-title" class="form-input" value="${esc(rule.title)}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rule-text">Text</label>
          <textarea id="rule-text" class="form-textarea" style="min-height:110px;font-family:var(--font-sans);">${esc(rule.text)}</textarea>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="rule-save-btn">Save Rule</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('rule-save-btn').addEventListener('click', () => {
          rule.title = body.querySelector('#rule-title').value.trim() || rule.title;
          rule.text = body.querySelector('#rule-text').value.trim();
          rule.pendingImport = false;
          toast(`Updated rule "${rule.title}".`, 'cyan');
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  function openTravelLogModal() {
    const gm = isGM();
    ensureCharacterData();
    const visibleNems = getVisibleNemeses();
    const actorOptions = [
      { id: 'all', label: 'All Actors' },
      { id: 'gm', label: 'GM / System' },
      ...state.pcs.map(p => ({ id: p.id, label: p.name })),
      ...visibleNems.map(n => ({ id: n.id, label: n.name }))
    ];
    if (!actorOptions.some(o => o.id === logActorFilter)) logActorFilter = 'all';

    function renderLogBody(body) {
      const filtered = state.travelLog.filter(e => {
        if (logActorFilter === 'all') return true;
        if (logActorFilter === 'gm') {
          if (!gm && e.isHiddenGmMove) return true;
          return !e.actorId || e.actorId === 'gm' || e.actorType === 'gm';
        }
        if (!gm && e.isHiddenGmMove) return false;
        return e.actorId === logActorFilter;
      });
      const listHtml = filtered.length
        ? filtered.map(e => {
            const view = formatLogEntryForView(e, gm);
            const badgeCls = view.actorType === 'pc' ? 'pc' : (view.actorType === 'nemesis' ? 'nemesis' : 'gm');
            return `
              <div class="flex-between" style="gap:8px;padding:5px 8px;background:rgba(9,14,26,0.55);border-radius:6px;border-left:2px solid ${view.actorType === 'pc' ? 'var(--f-allied)' : (view.actorType === 'nemesis' ? 'var(--f-mahact)' : 'var(--gold-2)')};">
                <div style="display:flex;align-items:baseline;flex-wrap:wrap;gap:6px;min-width:0;">
                  ${view.badge ? `<span class="log-actor-badge ${badgeCls}">${esc(view.badge)}</span>` : ''}
                  <span style="font-size:11.5px;${view.isRedacted ? 'font-style:italic;color:var(--text-muted);' : ''}">${esc(view.text)}</span>
                </div>
                <span class="mono muted" style="font-size:10px;flex-shrink:0;">Day ${e.day}</span>
              </div>`;
          }).join('')
        : '<div class="empty-state">No events logged for this filter.</div>';

      body.innerHTML = `
        <div class="flex-between wrap" style="gap:8px;margin-bottom:4px;">
          <label class="flex-row" style="gap:6px;font-size:10.5px;">
            <span class="muted">Filter Actor:</span>
            <select id="log-actor-filter" class="form-select" style="padding:2px 6px;font-size:10.5px;min-width:140px;">
              ${actorOptions.map(o => `<option value="${esc(o.id)}" ${o.id === logActorFilter ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
            </select>
          </label>
          <span class="muted mono" style="font-size:10px;">Showing ${filtered.length} / ${state.travelLog.length}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;">${listHtml}</div>
      `;
      const sel = body.querySelector('#log-actor-filter');
      if (sel) {
        sel.addEventListener('change', () => {
          logActorFilter = sel.value;
          renderLogBody(body);
        });
      }
    }

    openModal({
      title: 'Campaign & Travel Log',
      wide: true,
      bodyHtml: '',
      footerHtml: `
        ${state.travelLog.length ? `<button type="button" class="btn btn-danger" id="log-clear-btn" style="margin-right:auto;">Clear Log</button>` : ''}
        <button type="button" class="btn btn-cyan" id="log-open-export-btn">Export Unified Logs</button>
        <button type="button" class="btn" id="modal-cancel">Close</button>
      `,
      onMount: body => {
        renderLogBody(body);
        el('modal-cancel').addEventListener('click', closeModal);
        const expBtn = el('log-open-export-btn');
        if (expBtn) expBtn.addEventListener('click', () => openExportLogsModal());
        const clr = el('log-clear-btn');
        if (clr) clr.addEventListener('click', () => {
          state.travelLog = [];
          saveState();
          renderAll();
          closeModal();
        });
      }
    });
  }

  function openExportLogsModal() {
    const curSession = Number(state.meta.session) || 39;
    const sessionSet = new Set([curSession]);
    const inferSession = item => Number(item?.session) || curSession;

    (state.travelLog || []).forEach(e => sessionSet.add(inferSession(e)));
    (state.rollHistory || []).forEach(r => sessionSet.add(inferSession(r)));
    ensureCrisisPoints().forEach(cp => {
      if (cp.session) sessionSet.add(Number(cp.session));
      if (cp.resolvedSession) sessionSet.add(Number(cp.resolvedSession));
    });
    (state.sessionSnapshots || []).forEach(sn => {
      if (sn.session) sessionSet.add(Number(sn.session));
    });

    const allSessions = [...sessionSet].filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    const selectedSessions = new Set(allSessions);
    const includes = {
      events: true,
      crises: true,
      rolls: true,
      snapshots: true
    };

    function formatUnifiedLogs(forPublicChat = false) {
      const chosen = allSessions.filter(s => selectedSessions.has(s));
      const lines = [];
      lines.push(`# ${state.meta.title || 'STRATEGIC DASHBOARD'} — ${state.meta.subtitle || 'Bellum Gloriosum'}`);
      lines.push(`Unified Campaign Log Export · Generated ${new Date().toLocaleString()}`);
      lines.push(`Included Sessions: ${chosen.length ? chosen.map(s => `Session ${s}`).join(', ') : 'None'}`);
      lines.push('');

      if (chosen.length === 0) {
        lines.push('_No sessions selected._');
        return lines.join('\n');
      }

      chosen.forEach(sNum => {
        const sEvents = includes.events
          ? (state.travelLog || []).filter(e => inferSession(e) === sNum).slice().reverse()
          : [];
        const sCrises = includes.crises
          ? ensureCrisisPoints().filter(cp => Number(cp.session) === sNum || Number(cp.resolvedSession) === sNum)
          : [];
        const sRolls = includes.rolls
          ? (state.rollHistory || []).filter(r => inferSession(r) === sNum).slice().reverse()
          : [];
        const sSnaps = includes.snapshots
          ? (state.sessionSnapshots || []).filter(sn => Number(sn.session) === sNum)
          : [];

        lines.push(`## Session ${sNum}`);
        if (!sEvents.length && !sCrises.length && !sRolls.length && !sSnaps.length) {
          lines.push('_No recorded entries for this session._');
          lines.push('');
          return;
        }

        if (sCrises.length) {
          lines.push('');
          lines.push('### Crisis Points');
          sCrises.forEach(cp => {
            const regName = getRegion(cp.regionId)?.name || cp.regionName || cp.regionId;
            const initLabel = D.FACTIONS[cp.initiatedBy]?.name || cp.initiatedBy || 'Unknown';
            const statusStr = cp.status === 'resolved'
              ? `RESOLVED (S${cp.resolvedSession || sNum} · Day ${cp.resolvedDay ?? '?'})`
              : 'ACTIVE / UNRESOLVED';
            lines.push(`- **${cp.regionId} — ${regName}** [${statusStr}]`);
            lines.push(`  - Initiated: Session ${cp.session} · Phase ${cp.phaseNum} · Day ${cp.day} by ${initLabel}`);
            lines.push(`  - Description: ${cp.description ? cp.description : '_No description entered._'}`);
            if (cp.status === 'resolved') {
              const winLabel = cp.winner === 'custom' ? 'Custom / Manual Override' : (D.FACTIONS[cp.winner]?.name || cp.winner || 'Unknown');
              lines.push(`  - Winner: ${winLabel}`);
              if (cp.territoryOutcome) lines.push(`  - Territory Result: ${cp.territoryOutcome}`);
              lines.push(`  - Outcome Note: ${cp.outcomeNote ? cp.outcomeNote : '_No outcome note entered._'}`);
            }
          });
        }

        if (sEvents.length) {
          lines.push('');
          lines.push('### Campaign & Travel Events');
          const gmExport = forPublicChat ? false : isGM();
          sEvents.forEach(e => {
            const view = formatLogEntryForView(e, gmExport);
            const tag = view.badge ? ` · ${view.badge}` : (e.phase ? ` · P${e.phase}` : '');
            lines.push(`- **[Day ${e.day ?? '?'}${tag}]** ${view.text}`);
          });
        }

        if (sRolls.length) {
          lines.push('');
          lines.push('### Dice Roll History');
          sRolls.forEach(r => {
            const phaseTag = r.phase ? ` · P${r.phase}` : '';
            const net = [];
            if (r.netSuccess > 0) net.push(`${r.netSuccess} Success`);
            else if (r.netSuccess < 0) net.push(`${Math.abs(r.netSuccess)} Failure`);
            else net.push('0 Net Success');
            if (r.netAdvantage > 0) net.push(`${r.netAdvantage} Advantage`);
            else if (r.netAdvantage < 0) net.push(`${Math.abs(r.netAdvantage)} Threat`);
            if (r.triumph > 0) net.push(`${r.triumph} Triumph`);
            if (r.despair > 0) net.push(`${r.despair} Despair`);
            lines.push(`- **[Day ${r.day ?? '?'}${phaseTag}] ${r.label || 'Roll'}** (${r.pool || 'pool'}) → ${net.join(', ')}`);
          });
        }

        if (sSnaps.length) {
          lines.push('');
          lines.push('### Phase / Session Snapshots');
          sSnaps.forEach(sn => {
            lines.push(`- **${sn.label || `S${sn.session} · P${sn.phase || 1}`}** (Day ${sn.currentDay ?? '?'})`);
          });
        }

        lines.push('');
      });

      return lines.join('\n').trim() + '\n';
    }

    function downloadTextFile(filename, content, mime = 'text/markdown') {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    openModal({
      title: 'Export Unified Campaign Logs',
      wide: true,
      bodyHtml: `
        <div class="export-logs-controls">
          <div class="form-field" style="gap:5px;">
            <div class="flex-between wrap" style="gap:6px;">
              <label class="form-label" style="margin:0;">Select Sessions to Include</label>
              <div class="flex-row" style="gap:4px;">
                <button type="button" class="btn btn-xs" id="exp-sel-all">All</button>
                <button type="button" class="btn btn-xs" id="exp-sel-cur">Current (S${curSession})</button>
                <button type="button" class="btn btn-xs" id="exp-sel-none">None</button>
              </div>
            </div>
            <div class="export-session-pills" id="exp-session-list">
              ${allSessions.map(sNum => {
                const countE = (state.travelLog || []).filter(e => inferSession(e) === sNum).length;
                const countC = ensureCrisisPoints().filter(cp => Number(cp.session) === sNum || Number(cp.resolvedSession) === sNum).length;
                const countR = (state.rollHistory || []).filter(r => inferSession(r) === sNum).length;
                return `
                  <label class="export-check-pill">
                    <input type="checkbox" data-exp-session="${sNum}" checked />
                    <span><strong>Session ${sNum}</strong> <span class="muted mono" style="font-size:9px;">(${countE} ev${countC ? ` · ${countC} crisis` : ''}${countR ? ` · ${countR} rolls` : ''})</span></span>
                  </label>`;
              }).join('')}
            </div>
          </div>

          <div class="form-field" style="gap:5px;">
            <label class="form-label" style="margin:0;">Include Log Categories</label>
            <div class="flex-row wrap" style="gap:8px;">
              <label class="export-check-pill"><input type="checkbox" data-exp-cat="events" checked /><span>Campaign &amp; Travel Events</span></label>
              <label class="export-check-pill"><input type="checkbox" data-exp-cat="crises" checked /><span>Crisis Points (Desc &amp; Outcome)</span></label>
              <label class="export-check-pill"><input type="checkbox" data-exp-cat="rolls" checked /><span>Dice Roll History</span></label>
              <label class="export-check-pill"><input type="checkbox" data-exp-cat="snapshots" checked /><span>Phase Snapshots</span></label>
            </div>
          </div>

          <div class="form-field" style="gap:4px;">
            <label class="form-label" style="margin:0;" for="exp-logs-preview">Unified Log Preview (Markdown / Notes)</label>
            <textarea id="exp-logs-preview" class="form-textarea mono" rows="13" readonly style="font-size:10.5px;line-height:1.45;"></textarea>
          </div>
        </div>
      `,
      footerHtml: `
        ${isGM() && isRpgsReady() ? `<button type="button" class="btn btn-cyan" id="exp-post-rpgs" style="margin-right:auto;" title="Post selected sessions to RPG Sessions chat (Fog-of-War Nemeses redacted)">Post to RPG Sessions</button>` : ''}
        <button type="button" class="btn" id="exp-copy-btn">Copy to Clipboard</button>
        <button type="button" class="btn btn-cyan" id="exp-dl-txt">Download .txt</button>
        <button type="button" class="btn btn-gold" id="exp-dl-md">Download .md</button>
        <button type="button" class="btn" id="modal-cancel">Close</button>
      `,
      onMount: body => {
        const preview = body.querySelector('#exp-logs-preview');
        const refresh = () => {
          preview.value = formatUnifiedLogs(false);
        };
        refresh();

        const syncSessionChecks = () => {
          body.querySelectorAll('[data-exp-session]').forEach(chk => {
            chk.checked = selectedSessions.has(Number(chk.dataset.expSession));
          });
          refresh();
        };

        body.querySelectorAll('[data-exp-session]').forEach(chk => {
          chk.addEventListener('change', () => {
            const s = Number(chk.dataset.expSession);
            if (chk.checked) selectedSessions.add(s);
            else selectedSessions.delete(s);
            refresh();
          });
        });
        body.querySelectorAll('[data-exp-cat]').forEach(chk => {
          chk.addEventListener('change', () => {
            includes[chk.dataset.expCat] = chk.checked;
            refresh();
          });
        });
        body.querySelector('#exp-sel-all').addEventListener('click', () => {
          allSessions.forEach(s => selectedSessions.add(s));
          syncSessionChecks();
        });
        body.querySelector('#exp-sel-cur').addEventListener('click', () => {
          selectedSessions.clear();
          selectedSessions.add(curSession);
          syncSessionChecks();
        });
        body.querySelector('#exp-sel-none').addEventListener('click', () => {
          selectedSessions.clear();
          syncSessionChecks();
        });

        el('modal-cancel').addEventListener('click', closeModal);
        const postRpgsBtn = el('exp-post-rpgs');
        if (postRpgsBtn) {
          postRpgsBtn.addEventListener('click', async () => {
            if (selectedSessions.size === 0) {
              toast('Select at least one session to post.', 'warn');
              return;
            }
            postRpgsBtn.disabled = true;
            postRpgsBtn.textContent = 'Posting...';
            await postToRpgsChat(formatUnifiedLogs(true), { label: 'Unified Logs', isAuto: false, multiChunk: true });
            postRpgsBtn.disabled = false;
            postRpgsBtn.textContent = 'Post to RPG Sessions';
          });
        }
        el('exp-copy-btn').addEventListener('click', () => {
          const text = preview.value;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => toast('Unified logs copied to clipboard!', 'cyan')).catch(() => {
              preview.select();
              document.execCommand('copy');
              toast('Unified logs copied to clipboard!', 'cyan');
            });
          } else {
            preview.select();
            document.execCommand('copy');
            toast('Unified logs copied to clipboard!', 'cyan');
          }
        });
        el('exp-dl-md').addEventListener('click', () => {
          const tag = [...selectedSessions].sort((a, b) => a - b).join('-') || 'none';
          downloadTextFile(`bellum-gloriosum-logs-s${tag}.md`, preview.value, 'text/markdown');
          toast('Downloaded unified Markdown log!', 'gold');
        });
        el('exp-dl-txt').addEventListener('click', () => {
          const tag = [...selectedSessions].sort((a, b) => a - b).join('-') || 'none';
          downloadTextFile(`bellum-gloriosum-logs-s${tag}.txt`, preview.value, 'text/plain');
          toast('Downloaded unified text log!', 'cyan');
        });
      }
    });
  }

  // ===== MODAL 9: SMART JSON IMPORT (FULL SNAPSHOT OR PARTIAL SEED JSON) =====
  function openImportJsonModal() {
    openModal({
      title: 'Import Campaign JSON',
      wide: true,
      bodyHtml: `
        ${!state.meta.jsonComplete ? `<div class="info-callout warn">Your initial prompt paste was truncated inside <code>campaignRules</code>. Paste your full JSON below (or upload the <code>.json</code> file) to populate exact planet names, region abilities, inactive fleet unlock tags, and the last 4 campaign rules!</div>` : ''}
        <div class="flex-between">
          <span class="muted" style="font-size:11px;">Accepts full exported dashboard snapshots OR raw campaign seed JSON (partial merge supported).</span>
          <button type="button" class="btn btn-xs btn-cyan" id="import-upload-btn">Upload .json File</button>
        </div>
        <textarea id="import-json-textarea" class="form-textarea" placeholder='Paste JSON here... e.g. { "meta": {...}, "campaignRules": [...], "regions": [...], "sectors": [...], "fleets": [...] }'></textarea>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="import-apply-btn">Import &amp; Merge</button>
      `,
      onMount: body => {
        el('import-upload-btn').addEventListener('click', () => el('json-file-input').click());
        el('modal-cancel').addEventListener('click', closeModal);
        el('import-apply-btn').addEventListener('click', () => {
          const raw = body.querySelector('#import-json-textarea').value.trim();
          if (!raw) { toast('Paste JSON or upload a file first.', 'warn'); return; }
          applyImportedJson(raw);
        });
      }
    });
  }

  function applyImportedJson(rawText) {
    let data;
    try {
      data = JSON.parse(rawText);
    } catch (err) {
      toast(`Invalid JSON: ${err.message}`, 'warn');
      return;
    }

    if (data.meta && typeof data.meta === 'object') {
      state.meta = { ...state.meta, ...data.meta, jsonComplete: true };
    }
    if (data.travelRules && typeof data.travelRules === 'object') {
      state.travelRules = { ...state.travelRules, ...data.travelRules };
    }
    if (Array.isArray(data.campaignRules) && data.campaignRules.length) {
      state.campaignRules = data.campaignRules.map(r => ({
        title: r.title || 'Rule',
        text: r.text || r.description || '',
        pendingImport: false
      }));
    }
    if (Array.isArray(data.regions) && data.regions.length) {
      data.regions.forEach(inR => {
        const target = getRegion(inR.id);
        if (target) {
          Object.assign(target, {
            name: inR.name ?? target.name,
            color: inR.color ?? target.color,
            sectors: Array.isArray(inR.sectors) ? inR.sectors : target.sectors,
            devoured: typeof inR.devoured === 'boolean' ? inR.devoured : target.devoured,
            strategicAbility: inR.strategicAbility ?? inR.ability ?? target.strategicAbility,
            alliedUnlock: inR.alliedUnlock ?? inR.alliedFleetUnlock ?? target.alliedUnlock,
            mahactUnlock: inR.mahactUnlock ?? inR.mahactFleetUnlock ?? target.mahactUnlock
          });
        }
      });
    }
    if (Array.isArray(data.sectors) && data.sectors.length) {
      data.sectors.forEach(inS => {
        const id = inS.id || inS.sectorId;
        const target = getSector(id);
        if (target) {
          if (inS.regionId || inS.region) target.regionId = inS.regionId || inS.region;
          if (inS.wormhole !== undefined) {
            target.wormhole = inS.wormhole ? String(inS.wormhole).toLowerCase() : null;
            if (target.wormhole === 'α') target.wormhole = 'alpha';
            if (target.wormhole === 'β') target.wormhole = 'beta';
          }
          if (inS.controllingFaction || inS.controller || inS.faction) {
            const c = String(inS.controllingFaction || inS.controller || inS.faction).toLowerCase();
            if (c.includes('allied') || c.includes('church')) target.controller = 'allied';
            else if (c.includes('mahact')) target.controller = 'mahact';
            else if (c.includes('vuil')) target.controller = 'vuilraith';
            else target.controller = 'independent';
          }
          const worlds = inS.keyWorlds ?? inS.worlds ?? inS.planets;
          if (Array.isArray(worlds)) target.keyWorlds = worlds.join(', ');
          else if (typeof worlds === 'string') target.keyWorlds = worlds;
        }
      });
    }
    if (Array.isArray(data.fleets) && data.fleets.length) {
      if (data.fleets[0].id && data.transits !== undefined) {
        state.fleets = data.fleets;
      } else {
        data.fleets.forEach(inF => {
          const normName = String(inF.name || '').toLowerCase();
          const match = state.fleets.find(f =>
            (inF.id && f.id === inF.id) ||
            f.name.toLowerCase() === normName
          );
          const normFaction = inF.faction
            ? (String(inF.faction).toLowerCase().includes('allied') || String(inF.faction).toLowerCase().includes('church') ? 'allied'
              : String(inF.faction).toLowerCase().includes('mahact') ? 'mahact'
              : String(inF.faction).toLowerCase().includes('vuil') ? 'vuilraith'
              : 'inactive')
            : null;
          const acq = inF.acquisition || inF.unlockTag || inF.unlock || '';
          const inferredType = inF.unlockType || (
            acq.toLowerCase().includes('allied fleet bonus') ? 'allied'
              : acq.toLowerCase().includes('mahact fleet bonus') ? 'mahact'
                : acq.toLowerCase() === 'active' ? 'active'
                  : 'negotiation'
          );
          if (match) {
            if (normFaction) match.faction = normFaction;
            if (inF.sector !== undefined) match.sector = inF.sector || '';
            if (inF.size !== undefined) match.size = Number(inF.size);
            if (inF.startingSize !== undefined) match.startingSize = Number(inF.startingSize);
            if (inF.homeworlds !== undefined) match.homeworlds = inF.homeworlds;
            if (inF.quality !== undefined) match.quality = Number(inF.quality);
            if (inF.speed) match.speed = inF.speed;
            if (acq) {
              match.unlockTag = acq;
              match.unlockType = inferredType;
            }
          } else if (inF.name) {
            state.fleets.push({
              id: inF.id || `f-imp-${Math.random().toString(36).slice(2, 8)}`,
              name: inF.name,
              faction: normFaction || 'inactive',
              sector: inF.sector || '',
              size: Number(inF.size ?? 1),
              startingSize: Number(inF.startingSize ?? inF.size ?? 1),
              homeworlds: inF.homeworlds || null,
              quality: Number(inF.quality ?? 1),
              speed: inF.speed || 'Average',
              unlockType: inferredType,
              unlockTag: acq
            });
          }
        });
      }
    }
    if (Array.isArray(data.transits)) state.transits = data.transits;
    else if (Array.isArray(data.activeTransits)) state.transits = data.activeTransits;
    if (Array.isArray(data.pcs) && data.pcs.length) {
      state.pcs = data.pcs.map(p => normalizeCharacterRecord(p, 'allied', false));
    } else if (Array.isArray(data.playerCharacters) && data.playerCharacters.length) {
      data.playerCharacters.forEach(inPc => {
        const pc = state.pcs.find(p => p.id === inPc.id || p.name.toLowerCase() === String(inPc.name || '').toLowerCase());
        if (pc && inPc.sector) pc.sector = inPc.sector;
      });
    }
    if (Array.isArray(data.nemeses)) {
      state.nemeses = data.nemeses.map(n => normalizeCharacterRecord(n, n.faction || 'mahact', true));
    }
    if (Array.isArray(data.characterAbilities)) {
      state.characterAbilities = mergeDefaultCharacterAbilities(data.characterAbilities);
    }
    if (data.talentUses && typeof data.talentUses === 'object') {
      state.talentUses = data.talentUses;
    }
    if (data.regionCombatMods && typeof data.regionCombatMods === 'object') {
      state.regionCombatMods = data.regionCombatMods;
    }
    if (data.vuilraithMaxAmalgamation != null) {
      state.vuilraithMaxAmalgamation = Math.max(1, Math.min(5, Number(data.vuilraithMaxAmalgamation) || 5));
    }
    if (data.initiative && typeof data.initiative === 'object') {
      state.initiative = clone(data.initiative);
    }
    if (Array.isArray(data.travelLog)) state.travelLog = data.travelLog;

    state.meta.jsonComplete = true;
    state.meta.dataRevision = 4;
    ensureCharacterData();
    ensureInitiativeState();
    syncNemesisFogOfWar(true);
    saveState();
    renderAll();
    closeModal();
    toast('JSON imported and merged successfully!', 'cyan');
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bellum-gloriosum-session-${state.meta.session}-day-${state.meta.currentDay}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported campaign JSON snapshot.', 'cyan');
  }

  // ===== MODAL 10: HIDDEN INACTIVE FLEETS RESTORE MENU =====
  function openHiddenFleetsModal() {
    const hidden = state.fleets.filter(f => f.faction === 'inactive' && f.hidden);
    openModal({
      title: `Hidden Inactive Fleets (${hidden.length})`,
      bodyHtml: hidden.length === 0
        ? `<div class="empty-state">No hidden inactive fleets. Use the <strong>Hide</strong> button on any inactive fleet card to tuck it away here.</div>`
        : hidden.map(f => `
          <div class="flex-between" style="padding:7px 9px;background:rgba(9,14,26,0.65);border:1px solid var(--border-subtle);border-radius:7px;">
            <div>
              <strong>${esc(f.name)}</strong>
              <div class="muted mono" style="font-size:10px;">${esc(f.sector || 'Unassigned')} · SZ ${f.size} · Q ${f.quality} · ${esc(f.speed)}</div>
            </div>
            <button type="button" class="btn btn-xs btn-cyan" data-unhide-fleet="${esc(f.id)}">Restore</button>
          </div>`).join(''),
      footerHtml: `
        ${hidden.length > 0 ? `<button type="button" class="btn btn-gold" id="unhide-all-btn" style="margin-right:auto;">Restore All</button>` : ''}
        <button type="button" class="btn" id="modal-cancel">Close</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        const allBtn = el('unhide-all-btn');
        if (allBtn) {
          allBtn.addEventListener('click', () => {
            hidden.forEach(f => { f.hidden = false; });
            saveState();
            renderInactiveFleets();
            toast(`Restored ${hidden.length} hidden fleets.`, 'cyan');
            closeModal();
          });
        }
        body.querySelectorAll('[data-unhide-fleet]').forEach(btn => {
          btn.addEventListener('click', () => {
            const fl = getFleet(btn.dataset.unhideFleet);
            if (!fl) return;
            fl.hidden = false;
            saveState();
            renderInactiveFleets();
            toast(`Restored ${fl.name} to Inactive Fleets.`, 'cyan');
            openHiddenFleetsModal();
          });
        });
      }
    });
  }

  // ===== MODAL 11: GENESYS 6-DIE ROLLER & ROLL HISTORY =====
  function formatNetResultBadges(res) {
    const badges = [];
    if (res.netSuccess > 0) badges.push(`<span class="net-badge s">+${res.netSuccess} Success</span>`);
    else if (res.netSuccess < 0) badges.push(`<span class="net-badge f">${Math.abs(res.netSuccess)} Failure</span>`);
    else badges.push(`<span class="net-badge f" style="opacity:0.7;">0 Net Success (Fail)</span>`);

    if (res.netAdvantage > 0) badges.push(`<span class="net-badge a">+${res.netAdvantage} Advantage</span>`);
    else if (res.netAdvantage < 0) badges.push(`<span class="net-badge t">${Math.abs(res.netAdvantage)} Threat</span>`);

    if (res.triumph > 0) badges.push(`<span class="net-badge tr">${res.triumph} Triumph</span>`);
    if (res.despair > 0) badges.push(`<span class="net-badge de">${res.despair} Despair</span>`);
    return badges.join(' ');
  }

  function formatRollPoolSummary(counts) {
    const labels = [
      ['proficiency', 'Y'],
      ['ability', 'G'],
      ['boost', 'B'],
      ['challenge', 'R'],
      ['difficulty', 'P'],
      ['setback', 'Blk']
    ];
    return labels.filter(([k]) => (counts[k] || 0) > 0).map(([k, l]) => `${counts[k]}${l}`).join(' ') || 'Manual only';
  }

  function openGenesysDiceRollerModal(opts = {}) {
    const {
      title = 'Genesys Dice Roller',
      contextLabel = 'Custom Check',
      noteHtml = '',
      initialDice = {},
      initialManual = {},
      applyButtonLabel = '',
      onApplyResult = null,
      onCancel = null,
      isMassCombat = false,
      oneLastPushPcs = [],
      actorId = null,
      onLiveUpdate = null,
      onCombatNote = null
    } = opts;

    const counts = {
      proficiency: Number(initialDice.proficiency) || 0,
      ability: Number(initialDice.ability) || 0,
      boost: Number(initialDice.boost) || 0,
      challenge: Number(initialDice.challenge) || 0,
      difficulty: Number(initialDice.difficulty) || 0,
      setback: Number(initialDice.setback) || 0
    };
    const manual = {
      s: Number(initialManual.s) || 0,
      a: Number(initialManual.a) || 0,
      tr: Number(initialManual.tr) || 0,
      f: Number(initialManual.f) || 0,
      t: Number(initialManual.t) || 0,
      de: Number(initialManual.de) || 0
    };

    const maxRerolls = (Array.isArray(oneLastPushPcs) ? oneLastPushPcs : []).reduce(
      (sum, p) => sum + Math.max(0, Number(p?.talents?.one_last_push) || 0),
      0
    );
    const olpNames = (Array.isArray(oneLastPushPcs) ? oneLastPushPcs : [])
      .filter(p => Number(p?.talents?.one_last_push) > 0)
      .map(p => `${p.name} (${Number(p.talents.one_last_push)})`)
      .join(', ');

    let lastResult = null;
    let lastRollHistoryId = null;
    let rerollsUsed = 0;
    let rerolledIndices = new Set();
    let showingHistory = false;
    let useRpgsRoll = Boolean(
      isRpgsReady()
        ? (window.BELLUM_RPGS.getConfig().rollInRpgs !== false)
        : isRpgsRelayOnlyMode()
    );

    const dieOrder = ['proficiency', 'ability', 'boost', 'challenge', 'difficulty', 'setback'];
    const dieIconMap = {
      proficiency: 'yellow',
      ability: 'green',
      boost: 'boost',
      challenge: 'red',
      difficulty: 'purple',
      setback: 'setback'
    };

    function renderRollerBody(body) {
      const builderHtml = dieOrder.map(id => {
        const def = D.GENESYS_DICE[id];
        return `
          <div class="die-counter-card ${def.positive ? 'pos' : 'neg'}" style="--d-color:${def.color};">
            <div class="flex-row" style="gap:6px;min-width:0;">
              ${dieSvg(dieIconMap[id], `${def.name} (d${def.sides})`)}
              <div style="min-width:0;">
                <div style="font-size:11px;font-weight:700;color:#F8FAFC;">${esc(def.name)}</div>
                <div class="muted" style="font-size:9px;">d${def.sides} · ${def.positive ? 'Positive' : 'Negative'}</div>
              </div>
            </div>
            <div class="die-stepper">
              <button type="button" class="btn btn-xs" data-die-step="-1" data-die-id="${id}">-</button>
              <span class="die-count-val" id="dc-${id}">${counts[id]}</span>
              <button type="button" class="btn btn-xs" data-die-step="1" data-die-id="${id}">+</button>
            </div>
          </div>`;
      }).join('');

      const olpBarHtml = isMassCombat && lastResult && maxRerolls > 0 ? `
        <div class="olp-bar">
          <div class="flex-between wrap" style="gap:6px;">
            <span><strong>↻ One Last Push</strong> <span class="muted">(${esc(olpNames)})</span></span>
            <span class="mono">Rerolls: <strong>${rerollsUsed} / ${maxRerolls}</strong> · Strain: <strong>${rerollsUsed * 2}</strong></span>
          </div>
          <div class="muted" style="font-size:9.8px;margin-top:2px;">
            ${rerollsUsed < maxRerolls
              ? `Click any un-rerolled Boost or Setback die below to reroll it once (2 strain each)${lastResult.source === 'rpgsessions' ? ' — recorded in RPG Sessions' : ''}.`
              : 'All One Last Push rerolls spent for this roll.'}
          </div>
        </div>` : '';

      const resultHtml = lastResult ? `
        ${olpBarHtml}
        <div class="form-field">
          <label class="form-label">Rolled Faces (${lastResult.rolled.length} dice)</label>
          <div class="rolled-tray">
            ${lastResult.rolled.length
              ? lastResult.rolled.map((r, idx) => {
                  const def = D.GENESYS_DICE[r.dieId];
                  const isOlpDie = isMassCombat && maxRerolls > 0 && (r.dieId === 'boost' || r.dieId === 'setback');
                  const wasRerolled = rerolledIndices.has(idx);
                  if (isOlpDie && !wasRerolled && rerollsUsed < maxRerolls) {
                    return `<button type="button" class="rolled-die-badge rerollable" data-reroll-idx="${idx}" style="--d-color:${def.color};" title="One Last Push: Click to reroll this ${esc(def.name)} die (2 strain)">${dieSvg(dieIconMap[r.dieId])}<span>${esc(r.face.label)}</span></button>`;
                  }
                  if (wasRerolled) {
                    return `<span class="rolled-die-badge rerolled" style="--d-color:${def.color};" title="Rerolled via One Last Push">${dieSvg(dieIconMap[r.dieId])}<span>${esc(r.face.label)} ↻</span></span>`;
                  }
                  return `<span class="rolled-die-badge" style="--d-color:${def.color};">${dieSvg(dieIconMap[r.dieId])}<span>${esc(r.face.label)}</span></span>`;
                }).join('')
              : '<span class="muted">No dice rolled — manual symbols only.</span>'}
          </div>
        </div>
        <div class="net-summary-bar ${lastResult.succeeded ? 'win' : 'lose'}">
          <div>
            <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.08em;color:var(--text-muted);font-weight:700;">Net Result — ${lastResult.succeeded ? 'Success' : 'Failure'}${lastResult.source === 'rpgsessions' ? `<span class="rpgs-roll-origin-pill">RPG Sessions</span>` : ''}</div>
            <div class="flex-row wrap" style="margin-top:4px;">${formatNetResultBadges(lastResult)}</div>
            ${lastResult.rpgsResultText ? `<div class="muted" style="font-size:9.5px;margin-top:2px;">${esc(lastResult.rpgsResultText)}</div>` : ''}
          </div>
          <div class="muted mono" style="font-size:10px;text-align:right;">
            Raw: ${lastResult.raw.s}S ${lastResult.raw.tr}Tr / ${lastResult.raw.f}F ${lastResult.raw.de}De<br/>
            ${lastResult.raw.a}A / ${lastResult.raw.t}T
          </div>
        </div>` : `<div class="info-callout">Adjust the dice pool or manual symbols above, then click <strong>Roll Pool</strong>. Triumph adds 1 Triumph + 1 Success (cancellable). Despair adds 1 Despair + 1 Failure (cancellable).</div>`;

      const historyHtml = state.rollHistory.length === 0
        ? `<div class="empty-state">No rolls recorded yet.</div>`
        : state.rollHistory.map(h => `
          <div class="history-item">
            <div class="flex-between">
              <strong>${esc(h.label)}</strong>
              <span class="muted mono" style="font-size:9.5px;">Day ${h.day} · S${h.session} · ${esc(h.pool)}</span>
            </div>
            <div class="flex-row wrap" style="margin-top:4px;">${formatNetResultBadges(h)}</div>
          </div>`).join('');

      body.innerHTML = `
        ${noteHtml ? `<div class="info-callout warn">${noteHtml}</div>` : ''}
        <div class="flex-between wrap">
          <div class="flex-row" style="gap:6px;">
            <span class="form-label" style="margin:0;">Check:</span>
            <input type="text" id="dr-label" class="form-input" value="${esc(contextLabel)}" style="width:240px;padding:3px 7px;font-size:11px;" />
          </div>
          <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
            ${canUseRpgsAction() ? `
              <label class="rpgs-roll-toggle ${useRpgsRoll ? '' : 'off'}" title="When ON, rolls are sent to RPG Sessions (and relayed to Discord if configured)">
                <input type="checkbox" id="dr-use-rpgs" ${useRpgsRoll ? 'checked' : ''} style="margin:0;" />
                <span>${isRpgsReady() ? 'Roll in RPGS' : 'Roll in RPGS (via GM)'}</span>
              </label>` : ''}
            ${isMassCombat && isRegionUnlockedBy('R1', 'allied') ? (() => {
              const used = Number(state.abilityUses['R1:allied'] || 0) > 0;
              const noSp = getStoryPointCounts().player <= 0;
              return `<button type="button" class="btn btn-xs ${used || noSp ? '' : 'btn-gold'}" id="dr-war-sun-btn" ${used || noSp || counts.difficulty <= 0 ? 'disabled' : ''} title="${noSp && !used ? 'No Player Story Point available — flip a Story Point to the Player side to use.' : 'Once per session, spend 1 story point during a Mass Combat check to remove one difficulty dice prior to the check.'}">War Sun Dread Strike${used ? ' (Used)' : (noSp ? ' (No SP)' : '')}</button>`;
            })() : ''}
            <button type="button" class="btn btn-xs" id="dr-clear-btn">Clear</button>
            <button type="button" class="btn btn-xs ${showingHistory ? 'btn-gold' : ''}" id="dr-toggle-history">History (${state.rollHistory.length})</button>
          </div>
        </div>

        ${showingHistory ? `
          <div class="flex-between">
            <span class="form-label">Roll History</span>
            ${state.rollHistory.length ? `<button type="button" class="btn btn-xs btn-danger" id="dr-clear-history">Clear History</button>` : ''}
          </div>
          <div class="history-list">${historyHtml}</div>
        ` : `
          <div class="dice-builder-grid">${builderHtml}</div>
          <div class="form-field">
            <label class="form-label">Manual Symbol Modifiers (added before cancellation)</label>
            <div class="manual-sym-grid">
              <div class="manual-sym-box"><label for="ms-s">Success</label><input id="ms-s" type="number" min="0" value="${manual.s}" /></div>
              <div class="manual-sym-box"><label for="ms-a">Advant.</label><input id="ms-a" type="number" min="0" value="${manual.a}" /></div>
              <div class="manual-sym-box"><label for="ms-tr">Triumph</label><input id="ms-tr" type="number" min="0" value="${manual.tr}" /></div>
              <div class="manual-sym-box"><label for="ms-f">Failure</label><input id="ms-f" type="number" min="0" value="${manual.f}" /></div>
              <div class="manual-sym-box"><label for="ms-t">Threat</label><input id="ms-t" type="number" min="0" value="${manual.t}" /></div>
              <div class="manual-sym-box"><label for="ms-de">Despair</label><input id="ms-de" type="number" min="0" value="${manual.de}" /></div>
            </div>
          </div>
          ${resultHtml}
        `}
      `;

      const lblInp = body.querySelector('#dr-label');
      const useRpgsCb = body.querySelector('#dr-use-rpgs');
      if (useRpgsCb) {
        useRpgsCb.addEventListener('change', () => {
          useRpgsRoll = useRpgsCb.checked;
          const wrap = useRpgsCb.closest('.rpgs-roll-toggle');
          if (wrap) wrap.classList.toggle('off', !useRpgsRoll);
        });
      }
      const syncManual = () => {
        if (!body.querySelector('#ms-s')) return;
        manual.s = Math.max(0, Math.round(Number(body.querySelector('#ms-s').value) || 0));
        manual.a = Math.max(0, Math.round(Number(body.querySelector('#ms-a').value) || 0));
        manual.tr = Math.max(0, Math.round(Number(body.querySelector('#ms-tr').value) || 0));
        manual.f = Math.max(0, Math.round(Number(body.querySelector('#ms-f').value) || 0));
        manual.t = Math.max(0, Math.round(Number(body.querySelector('#ms-t').value) || 0));
        manual.de = Math.max(0, Math.round(Number(body.querySelector('#ms-de').value) || 0));
      };

      const emitRollerLive = () => {
        if (typeof onLiveUpdate !== 'function') return;
        onLiveUpdate({
          title,
          contextLabel: lblInp ? (lblInp.value.trim() || contextLabel) : contextLabel,
          counts: { ...counts },
          manual: { ...manual },
          lastResult: lastResult ? clone(lastResult) : null,
          rerollsUsed,
          maxRerolls,
          olpNames,
          rerolledIndices: [...rerolledIndices]
        });
      };

      body.querySelectorAll('[data-die-step]').forEach(btn => {
        btn.addEventListener('click', () => {
          syncManual();
          const id = btn.dataset.dieId;
          counts[id] = Math.max(0, Math.min(20, counts[id] + Number(btn.dataset.dieStep)));
          body.querySelector(`#dc-${id}`).textContent = String(counts[id]);
          emitRollerLive();
        });
      });

      body.querySelectorAll('[data-reroll-idx]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!lastResult || rerollsUsed >= maxRerolls) return;
          const idx = Number(btn.dataset.rerollIdx);
          if (!Number.isInteger(idx) || rerolledIndices.has(idx)) return;
          const entry = lastResult.rolled[idx];
          if (!entry || (entry.dieId !== 'boost' && entry.dieId !== 'setback')) return;
          const def = D.GENESYS_DICE[entry.dieId];
          const oldLabel = entry.face.label;
          let newLabel = '';

          if (lastResult.source === 'rpgsessions' && lastResult.rpgsMessageId && Number.isInteger(entry.rpgsDieIndex) && canUseRpgsAction()) {
            btn.disabled = true;
            const rRes = await executeRpgsAction('reroll_die', {
              messageId: lastResult.rpgsMessageId,
              dieIndex: entry.rpgsDieIndex,
              counts,
              manual: lastResult.manual || manual
            });
            if (!rRes.ok) {
              btn.disabled = false;
              toast(rRes.error || 'Could not reroll die in RPG Sessions.', 'warn');
              return;
            }
            lastResult = rRes.result;
            newLabel = lastResult.rolled[idx]?.face?.label || 'rerolled';
          } else {
            const faceIdx = Math.floor(Math.random() * def.faces.length);
            const newFace = def.faces[faceIdx];
            lastResult.rolled[idx] = { dieId: entry.dieId, faceIdx, face: newFace };
            newLabel = newFace.label;

            const baseMan = lastResult.manual || manual;
            const totals = {
              s: Number(baseMan.s) || 0,
              a: Number(baseMan.a) || 0,
              tr: Number(baseMan.tr) || 0,
              f: Number(baseMan.f) || 0,
              t: Number(baseMan.t) || 0,
              de: Number(baseMan.de) || 0
            };
            lastResult.rolled.forEach(r => {
              totals.s += r.face.s || 0;
              totals.a += r.face.a || 0;
              totals.tr += r.face.tr || 0;
              totals.f += r.face.f || 0;
              totals.t += r.face.t || 0;
              totals.de += r.face.de || 0;
            });
            lastResult = { ...lastResult, rolled: lastResult.rolled, ...D.computeGenesysNet(totals) };
          }

          rerolledIndices.add(idx);
          rerollsUsed += 1;
          const hEntry = lastRollHistoryId
            ? state.rollHistory.find(h => h.id === lastRollHistoryId)
            : state.rollHistory[0];
          if (hEntry) {
            hEntry.netSuccess = lastResult.netSuccess;
            hEntry.netAdvantage = lastResult.netAdvantage;
            hEntry.triumph = lastResult.triumph;
            hEntry.despair = lastResult.despair;
            hEntry.succeeded = lastResult.succeeded;
          }
          addLog(`ONE LAST PUSH (${olpNames || 'PC'}): Rerolled ${def.name} die (${oldLabel} → ${newLabel}) in ${lblInp ? lblInp.value.trim() || contextLabel : contextLabel} (${rerollsUsed}/${maxRerolls}, ${rerollsUsed * 2} strain).`);
          if (typeof onCombatNote === 'function') onCombatNote(`One Last Push (${olpNames || 'PC'}): rerolled ${def.name} (${oldLabel} → ${newLabel})`);
          toast(`One Last Push: ${def.name} ${oldLabel} → ${newLabel} (2 strain)`, 'cyan');
          saveState();
          renderRollerBody(body);
        });
      });

      const warSunBtn = body.querySelector('#dr-war-sun-btn');
      if (warSunBtn) {
        warSunBtn.addEventListener('click', () => {
          if (counts.difficulty <= 0 || Number(state.abilityUses['R1:allied'] || 0) > 0) return;
          if (!spendStoryPoint('allied', 'War Sun Dread Strike (R1)')) return;
          syncManual();
          counts.difficulty = Math.max(0, counts.difficulty - 1);
          state.abilityUses['R1:allied'] = 1;
          addLog(`WAR SUN DREAD STRIKE (R1, Allied): Spent 1 Story Point to remove 1 Difficulty die from ${contextLabel}.`);
          if (typeof onCombatNote === 'function') onCombatNote('War Sun Dread Strike (R1, Allied): -1 Difficulty die (1 SP)');
          toast('War Sun Dread Strike: Removed 1 Difficulty die!', 'gold');
          saveState();
          renderAbilitiesPanel();
          renderRollerBody(body);
        });
      }

      body.querySelector('#dr-clear-btn').addEventListener('click', () => {
        dieOrder.forEach(id => { counts[id] = 0; });
        Object.keys(manual).forEach(k => { manual[k] = 0; });
        lastResult = null;
        lastRollHistoryId = null;
        rerollsUsed = 0;
        rerolledIndices = new Set();
        renderRollerBody(body);
      });

      body.querySelector('#dr-toggle-history').addEventListener('click', () => {
        syncManual();
        showingHistory = !showingHistory;
        renderRollerBody(body);
      });

      const clrHist = body.querySelector('#dr-clear-history');
      if (clrHist) {
        clrHist.addEventListener('click', () => {
          state.rollHistory = [];
          lastRollHistoryId = null;
          saveState();
          renderRollerBody(body);
        });
      }

      const rollBtn = el('dr-roll-btn');
      const applyBtn = el('dr-apply-btn');
      if (applyBtn) applyBtn.disabled = !lastResult;

      if (rollBtn) {
        rollBtn.onclick = async () => {
          syncManual();
          const labelVal = lblInp ? lblInp.value.trim() || contextLabel : contextLabel;
          rerollsUsed = 0;
          rerolledIndices = new Set();
          if (useRpgsRoll && canUseRpgsAction()) {
            const origLabel = rollBtn.textContent;
            rollBtn.disabled = true;
            rollBtn.textContent = isRpgsReady() ? 'Rolling in RPGS...' : 'Rolling via GM...';
            const res = await executeRpgsAction('dice_roll', {
              counts,
              manual,
              description: labelVal,
              actorId
            });
            rollBtn.disabled = false;
            rollBtn.textContent = origLabel;
            if (!res.ok) {
              toast(res.error || 'RPG Sessions roll failed — uncheck "Roll in RPGS" to roll locally.', 'warn');
              return;
            }
            lastResult = res.result;
          } else {
            lastResult = D.rollGenesysPool(counts, manual);
          }
          lastRollHistoryId = `roll-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
          state.rollHistory.unshift({
            id: lastRollHistoryId,
            day: state.meta.currentDay,
            session: Number(state.meta.session) || 39,
            phase: getPhaseInfo(state.meta.currentDay, state.meta).phaseNum,
            label: labelVal,
            pool: formatRollPoolSummary(counts),
            netSuccess: lastResult.netSuccess,
            netAdvantage: lastResult.netAdvantage,
            triumph: lastResult.triumph,
            despair: lastResult.despair,
            succeeded: lastResult.succeeded,
            source: lastResult.source || 'local'
          });
          if (state.rollHistory.length > 500) state.rollHistory.length = 500;
          showingHistory = false;
          saveState();
          renderRollerBody(body);
        };
      }

      if (applyBtn && typeof onApplyResult === 'function') {
        applyBtn.onclick = () => {
          if (!lastResult) return;
          onApplyResult(lastResult);
        };
      }
      body.querySelectorAll('.manual-sym-box input').forEach(inp => {
        inp.addEventListener('change', () => { syncManual(); emitRollerLive(); });
      });
      emitRollerLive();
    }

    const hasReturn = typeof onCancel === 'function';
    openModal({
      title,
      wide: true,
      onRequestClose: hasReturn ? onCancel : null,
      bodyHtml: '',
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">${hasReturn ? '← Back to Phase' : 'Close'}</button>
        <button type="button" class="btn btn-gold" id="dr-roll-btn">Roll Pool</button>
        ${applyButtonLabel && onApplyResult ? `<button type="button" class="btn btn-cyan" id="dr-apply-btn" disabled>${esc(applyButtonLabel)}</button>` : ''}
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', hasReturn ? onCancel : closeModal);
        renderRollerBody(body);
      }
    });
  }

  // ===== REGION MASS COMBAT RESOLVER (SUPPORTS 2-WAY & 3-WAY BATTLES + LOSS PROMPT) =====
  function getRegionCombatants(regionId, phaseNum = null) {
    const reg = getRegion(regionId);
    const pNum = phaseNum != null ? Number(phaseNum) : getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    const allied = [];
    const mahact = [];
    const vuilFleets = [];
    const setbacks = { allied: 0, mahact: 0, vuilraith: 0 };

    const addToSide = (f, sb) => {
      if (f.faction === 'allied') allied.push(f);
      else if (f.faction === 'mahact') mahact.push(f);
      else if (f.faction === 'vuilraith') vuilFleets.push(f);
      if (setbacks[f.faction] != null) setbacks[f.faction] += (Number(sb) || 0);
    };

    state.fleets.forEach(f => {
      if (f.faction === 'inactive') return;
      const transit = getTransitForFleet(f.id);
      if (transit) {
        const destReg = getSector(transit.toSector)?.regionId;
        if (destReg !== regionId) return;
        const arr = computeArrivalInfo(state.meta.currentDay, transit.daysRemaining);
        if (arr.arrivalPhase === pNum) {
          addToSide(f, arr.setbackDice + getFleetR2Setback(f, pNum));
        }
        return;
      }
      const homeReg = getSector(f.sector)?.regionId;
      const whInfo = getFleetWormholeInfo(f);
      const arrivalSb = (Number(f.arrivalPhase) === pNum) ? (Number(f.arrivalSetbackDice) || 0) : 0;
      const whSb = whInfo.isSplit ? (Number(f.size) || 0) : 0;
      const r2Sb = getFleetR2Setback(f, pNum);
      if (homeReg === regionId || (whInfo.isSplit && whInfo.regions.includes(regionId))) {
        addToSide(f, arrivalSb + whSb + r2Sb);
      }
    });

    const vuilHoldsSector = Boolean(reg && reg.sectors.some(sid => getSector(sid)?.controller === 'vuilraith'));
    const amalgam = D.computeVuilraithAmalgamation(state.sectors, state.vuilraithMaxAmalgamation || 5);
    const vuilPoolInput = vuilHoldsSector
      ? [{ size: amalgam.size, quality: amalgam.quality, name: getVuilraithForceName(regionId), isAmalgam: true }, ...vuilFleets]
      : vuilFleets;

    const regNgTokens = getNeuroglaiveTokensForRegion(regionId);
    const ngFor = fk => {
      const enemyToks = regNgTokens.filter(t => t.owner !== fk);
      if (enemyToks.length === 0) return { active: false, canceled: false };
      const active = enemyToks.some(t => !(t.owner === 'mahact' && isMahactNeuroglaiveCanceledInRegion(regionId)));
      return { active, canceled: !active };
    };
    const neuroglaive = {
      allied: ngFor('allied'),
      mahact: ngFor('mahact'),
      vuilraith: ngFor('vuilraith'),
      tokens: regNgTokens
    };
    const applyNg = (list, fk) => neuroglaive[fk]?.active
      ? list.map(f => ({ ...f, size: Math.max(0, (Number(f.size) || 0) - 1) }))
      : list;

    return {
      allied,
      mahact,
      vuilFleets,
      vuilHoldsSector,
      amalgam,
      vuilPoolInput,
      setbacks,
      neuroglaive,
      alliedPoolInput: applyNg(allied, 'allied'),
      mahactPoolInput: applyNg(mahact, 'mahact'),
      vuilPoolInputNg: applyNg(vuilPoolInput, 'vuilraith'),
      hasAllied: allied.length > 0,
      hasMahact: mahact.length > 0,
      hasVuil: vuilPoolInput.length > 0 && vuilPoolInput.some(f => f.size > 0)
    };
  }

  function calcSideLosses(netSuccess) {
    // By default: winning side loses 1, losing side loses 2 (1 base + 1 additional loss)
    if (netSuccess >= 1) {
      return { attackerLoss: 1, defenderLoss: 2, winner: 'attacker', loser: 'defender' };
    }
    return { attackerLoss: 2, defenderLoss: 1, winner: 'defender', loser: 'attacker' };
  }

  function buildSpendChecklist(resList) {
    const items = [];
    let idx = 0;
    resList.forEach(({ labelPrefix, res }) => {
      if (!res) return;
      const pfx = labelPrefix ? `${labelPrefix}: ` : '';
      for (let i = 1; i <= (res.triumph || 0); i++) {
        items.push({ id: `sc-${idx++}`, type: 'tr', label: `${pfx}Triumph #${i}`, spent: false });
      }
      for (let i = 1; i <= (res.despair || 0); i++) {
        items.push({ id: `sc-${idx++}`, type: 'de', label: `${pfx}Despair #${i}`, spent: false });
      }
      if ((res.netAdvantage || 0) > 0) {
        for (let i = 1; i <= res.netAdvantage; i++) {
          items.push({ id: `sc-${idx++}`, type: 'a', label: `${pfx}Advantage #${i}`, spent: false });
        }
      } else if ((res.netAdvantage || 0) < 0) {
        for (let i = 1; i <= Math.abs(res.netAdvantage); i++) {
          items.push({ id: `sc-${idx++}`, type: 't', label: `${pfx}Threat #${i}`, spent: false });
        }
      }
    });
    return items;
  }

  function renderSpendChecklistHtml(items) {
    if (!items || items.length === 0) {
      return `<div class="muted" style="font-size:10.5px;font-style:italic;">No Advantage, Threat, Triumph, or Despair symbols remaining to spend.</div>`;
    }
    return `<div class="spend-checklist">
      ${items.map(it => `
        <label class="spend-check-item ${it.type} ${it.spent ? 'spent' : ''}" data-sc-wrap="${esc(it.id)}">
          <input type="checkbox" data-sc-id="${esc(it.id)}" ${it.spent ? 'checked' : ''} />
          <span>${esc(it.label)}</span>
        </label>`).join('')}
    </div>`;
  }

  function bindSpendChecklistEvents(container, items) {
    container.querySelectorAll('[data-sc-id]').forEach(cb => {
      cb.addEventListener('change', () => {
        const item = items.find(x => x.id === cb.dataset.scId);
        if (!item) return;
        item.spent = cb.checked;
        const wrap = container.querySelector(`[data-sc-wrap="${item.id}"]`);
        if (wrap) wrap.classList.toggle('spent', item.spent);
      });
    });
  }

  function toggleChecklistItemsByType(items, type, count, markSpent) {
    let changed = 0;
    for (const it of items) {
      if (it.type !== type) continue;
      if (markSpent && !it.spent) {
        it.spent = true;
        changed++;
      } else if (!markSpent && it.spent) {
        it.spent = false;
        changed++;
      }
      if (changed >= count) break;
    }
  }

  function renderRegionMiniPoolsHtml(regionId) {
    const c = getRegionCombatants(regionId);
    const custodian = getSector('C3')?.controller || 'independent';
    const r3 = getR3SpaceCannonModifiers(regionId);
    const mod = computeRegionCombatModifiers(regionId);
    const blocks = [];
    if (c.hasAllied) {
      const pBase = D.computeDicePool(c.alliedPoolInput);
      const pEff = applyEffectiveQualityToPool(pBase, mod.alliedQOverride, mod.alliedQDelta);
      const pUp = D.applyUpgradesAndDowngrades(pEff.yellow, pEff.green, mod.alliedUpgrade, mod.alliedDowngrade);
      const custBoost = custodian === 'allied' ? 1 : 0;
      const totalBoost = custBoost + r3.alliedBoost + mod.alliedBoost;
      const totalSb = Math.max(0, (Number(c.setbacks?.allied) || 0) + mod.alliedSetback - mod.alliedSetbackRemove);
      const modTxt = `${totalBoost > 0 ? ` · ${totalBoost}BL` : ''}${totalSb > 0 ? ` · ${totalSb}B` : ''}${mod.manualSuccess > 0 ? ` · +${mod.manualSuccess}S` : ''}`;
      blocks.push(`
        <div class="rcp-card allied">
          <div class="flex-between">
            <strong style="color:#7DD3FC;">Allied Forces</strong>
            <span class="mono muted">${pEff.combinedSize}sz / ${pEff.weightedAvgQuality}q · ${pUp.yellow}Y ${pUp.green}G${modTxt}</span>
          </div>
          <div class="flex-between" style="margin-top:3px;">
            <span class="dice-icons">${renderDicePoolHtml(pUp.yellow, pUp.green, totalSb, false, totalBoost)}</span>
            <span class="muted" style="font-size:9.5px;">${c.allied.map(f => `${esc(f.name)} (${f.size})`).join(', ')}</span>
          </div>
          <div class="flex-row wrap" style="gap:4px;margin-top:3px;">
            ${custBoost > 0 ? `<div class="custodian-pool-note boost">Custodian: +1 Boost</div>` : ''}
            ${r3.alliedBoost > 0 ? `<div class="custodian-pool-note boost">Space Cannon: +1 Boost</div>` : ''}
            ${mod.alliedQOverride != null ? `<div class="custodian-pool-note boost">Lead Q${mod.alliedQOverride}</div>` : ''}
            ${mod.alliedQDelta !== 0 ? `<div class="custodian-pool-note ${mod.alliedQDelta > 0 ? 'boost' : 'setback'}">Q ${mod.alliedQDelta > 0 ? `+${mod.alliedQDelta}` : mod.alliedQDelta}</div>` : ''}
            ${mod.alliedUpgrade > 0 ? `<div class="custodian-pool-note boost">Up +${mod.alliedUpgrade}</div>` : ''}
            ${mod.alliedDowngrade > 0 ? `<div class="custodian-pool-note setback">Down -${mod.alliedDowngrade}</div>` : ''}
            ${mod.manualSuccess > 0 ? `<div class="custodian-pool-note boost">+${mod.manualSuccess} Success</div>` : ''}
            ${c.neuroglaive.allied.active ? `<div class="custodian-pool-note setback">🗡 Neuroglaive: -1 SZ</div>` : ''}
            ${c.neuroglaive.allied.canceled ? `<div class="custodian-pool-note boost">🗡 Neuroglaive Canceled</div>` : ''}
          </div>
        </div>`);
    }
    if (c.hasMahact) {
      const pBase = D.computeDicePool(c.mahactPoolInput);
      const pEff = applyEffectiveQualityToPool(pBase, mod.enemyQOverride, mod.enemyQDelta);
      const pUp = D.applyUpgradesAndDowngrades(pEff.yellow, pEff.green, mod.enemyUpgrade, mod.enemyDowngrade);
      const custSb = custodian === 'mahact' ? 1 : 0;
      const totalBoost = mod.enemyBoost;
      const totalSb = Math.max(0, (Number(c.setbacks?.mahact) || 0) + custSb + r3.mahactSetback + mod.enemySetback - mod.enemySetbackRemove);
      const modTxt = `${totalBoost > 0 ? ` · ${totalBoost}BL` : ''}${totalSb > 0 ? ` · ${totalSb}B` : ''}${mod.manualFailure > 0 ? ` · +${mod.manualFailure}F` : ''}`;
      blocks.push(`
        <div class="rcp-card mahact">
          <div class="flex-between">
            <strong style="color:#FCA5A5;">Mahact Alliance</strong>
            <span class="mono muted">${pEff.combinedSize}sz / ${pEff.weightedAvgQuality}q · ${pUp.yellow}R ${pUp.green}P${modTxt}</span>
          </div>
          <div class="flex-between" style="margin-top:3px;">
            <span class="dice-icons">${renderDicePoolHtml(pUp.yellow, pUp.green, totalSb, true, totalBoost)}</span>
            <span class="muted" style="font-size:9.5px;">${c.mahact.map(f => `${esc(f.name)} (${f.size})`).join(', ')}</span>
          </div>
          <div class="flex-row wrap" style="gap:4px;margin-top:3px;">
            ${custSb > 0 ? `<div class="custodian-pool-note setback">Custodian: +1 Setback</div>` : ''}
            ${r3.mahactSetback > 0 ? `<div class="custodian-pool-note setback">Space Cannon: +1 Setback</div>` : ''}
            ${mod.enemyQOverride != null ? `<div class="custodian-pool-note setback">Enemy Lead Q${mod.enemyQOverride}</div>` : ''}
            ${mod.enemyQDelta !== 0 ? `<div class="custodian-pool-note ${mod.enemyQDelta < 0 ? 'boost' : 'setback'}">Q ${mod.enemyQDelta > 0 ? `+${mod.enemyQDelta}` : mod.enemyQDelta}</div>` : ''}
            ${mod.enemyUpgrade > 0 ? `<div class="custodian-pool-note setback">Up +${mod.enemyUpgrade}</div>` : ''}
            ${mod.enemyDowngrade > 0 ? `<div class="custodian-pool-note boost">Down -${mod.enemyDowngrade}</div>` : ''}
            ${mod.manualFailure > 0 ? `<div class="custodian-pool-note setback">+${mod.manualFailure} Failure</div>` : ''}
            ${c.neuroglaive.mahact.active ? `<div class="custodian-pool-note setback">🗡 Neuroglaive: -1 SZ</div>` : ''}
          </div>
        </div>`);
    }
    if (c.hasVuil) {
      const pBase = D.computeDicePool(c.vuilPoolInputNg);
      const pEff = applyEffectiveQualityToPool(pBase, mod.enemyQOverride, mod.enemyQDelta);
      const pUp = D.applyUpgradesAndDowngrades(pEff.yellow, pEff.green, mod.enemyUpgrade, mod.enemyDowngrade);
      const custSb = custodian === 'vuilraith' ? 1 : 0;
      const totalBoost = mod.enemyBoost;
      const totalSb = Math.max(0, (Number(c.setbacks?.vuilraith) || 0) + custSb + mod.enemySetback - mod.enemySetbackRemove);
      const modTxt = `${totalBoost > 0 ? ` · ${totalBoost}BL` : ''}${totalSb > 0 ? ` · ${totalSb}B` : ''}${mod.manualFailure > 0 ? ` · +${mod.manualFailure}F` : ''}`;
      blocks.push(`
        <div class="rcp-card vuilraith">
          <div class="flex-between">
            <strong style="color:#E9D5FF;">Vuil'raith Cabal</strong>
            <span class="mono muted">${pEff.combinedSize}sz / ${pEff.weightedAvgQuality}q · ${pUp.yellow}R ${pUp.green}P${modTxt}</span>
          </div>
          <div class="flex-between" style="margin-top:3px;">
            <span class="dice-icons">${renderDicePoolHtml(pUp.yellow, pUp.green, totalSb, true, totalBoost)}</span>
            <span class="muted" style="font-size:9.5px;">${c.vuilPoolInput.map(f => `${esc(f.name)} (${f.size})`).join(', ')}</span>
          </div>
          <div class="flex-row wrap" style="gap:4px;margin-top:3px;">
            ${custSb > 0 ? `<div class="custodian-pool-note setback">Custodian: +1 Setback</div>` : ''}
            ${mod.enemyQOverride != null ? `<div class="custodian-pool-note setback">Enemy Lead Q${mod.enemyQOverride}</div>` : ''}
            ${mod.enemyQDelta !== 0 ? `<div class="custodian-pool-note ${mod.enemyQDelta < 0 ? 'boost' : 'setback'}">Q ${mod.enemyQDelta > 0 ? `+${mod.enemyQDelta}` : mod.enemyQDelta}</div>` : ''}
            ${mod.enemyUpgrade > 0 ? `<div class="custodian-pool-note setback">Up +${mod.enemyUpgrade}</div>` : ''}
            ${mod.enemyDowngrade > 0 ? `<div class="custodian-pool-note boost">Down -${mod.enemyDowngrade}</div>` : ''}
            ${mod.manualFailure > 0 ? `<div class="custodian-pool-note setback">+${mod.manualFailure} Failure</div>` : ''}
            ${c.neuroglaive.vuilraith.active ? `<div class="custodian-pool-note setback">🗡 Neuroglaive: -1 SZ</div>` : ''}
            ${c.neuroglaive.vuilraith.canceled ? `<div class="custodian-pool-note boost">🗡 Neuroglaive Canceled</div>` : ''}
          </div>
        </div>`);
    }
    const notesHtml = mod.notes.length
      ? `<div class="muted" style="font-size:9.3px;margin-top:4px;padding:4px 6px;border-radius:4px;background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.2);">${mod.notes.map(n => esc(n)).join(' · ')}</div>`
      : '';
    return blocks.length
      ? `<div class="region-combat-pools">${blocks.join('')}${notesHtml}</div>`
      : `<div class="muted" style="font-size:10.5px;">No active fleets currently stationed in ${esc(regionId)}.</div>`;
  }

  function openFleetLossModal({ regionId, summaryLines, baseSuggestedByFaction, battleResults, spendChecklist, suggestions = [], captureSuggestion = null, combatNotes = [], onDone = null, onCancel = null, onLiveUpdate = null }) {
    const c = getRegionCombatants(regionId);
    const regLabel = formatRegionLabel(regionId);
    const pNum = getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;
    const regionChars = getCharsInRegion(regionId, { includePcs: true, includeNemeses: true, respectFog: !isGM() });
    const prophetChars = getCharsInRegion(regionId, { includePcs: true, includeNemeses: false })
      .filter(p => charHasAbility(p, 'prophet_r5'));
    const surgeonPcs = getCharsInRegion(regionId, { includePcs: true, includeNemeses: false })
      .filter(p => charHasTalent(p, 'surgeon_commander'))
      .sort((a, b) => {
        const pa = computeCharacterSkillPool(a, 'Medicine', 'intellect');
        const pb = computeCharacterSkillPool(b, 'Medicine', 'intellect');
        return (pb.proficiency * 2 + pb.ability) - (pa.proficiency * 2 + pa.ability);
      });
    const editableFleets = [...c.allied, ...c.mahact, ...c.vuilFleets];
    const deltas = {};
    const activePrevention = new Set();
    const abilitySpends = [];
    let appliedFleetChanges = [];
    let appliedSpendLines = [];
    let spentCapture = false;
    let confirmSkip = false;
    let crisisInitiated = false;
    let crisisInitiatedBy = null;
    let crisisCritType = null; // 'tr' or 'de'
    let confirmCrisis = false;
    let pendingCrisisBy = null;
    let pendingCrisisCritType = null;
    let surgeonApplied = false;
    let surgeonPcId = surgeonPcs[0]?.id || '';
    let surgeonMedProf = 0;
    let surgeonMedAbil = 2;
    let surgeonMedBoost = 0;
    let surgeonMedSetback = 0;
    let surgeonMedDiff = 3;
    let surgeonMedChal = 0;
    let surgeonPoolHint = '';
    let surgeonRollText = '';
    let surgeonRollRecord = null;
    const loadSurgeonPool = pcId => {
      const pc = surgeonPcs.find(p => p.id === pcId) || surgeonPcs[0];
      if (!pc) return;
      surgeonPcId = pc.id;
      const pool = computeCharacterSkillPool(pc, 'Medicine', 'intellect');
      surgeonMedProf = pool.proficiency;
      surgeonMedAbil = pool.ability;
      surgeonMedBoost = pool.boost;
      surgeonMedSetback = pool.setback;
      surgeonMedDiff = 3;
      surgeonMedChal = 0;
      const charAbbr = (D.GENESYS_CHARACTERISTICS || []).find(ch => ch.key === pool.charKey)?.abbr || pool.charKey;
      surgeonPoolHint = `${charAbbr} ${pool.charVal} · Med ${pool.ranks}`;
    };
    if (surgeonPcs.length > 0) loadSurgeonPool(surgeonPcs[0].id);
    const activeCarryKeys = new Set();
    const carryoverOptions = [
      { key: 'a_boost', kind: 'allied_boost', val: 1, neg: false, btn: '+1 Boost (AA/T)', label: '+1 Boost to Allied' },
      { key: 'a_up', kind: 'allied_upgrade', val: 1, neg: false, btn: 'Upgrade Ability (AAA/T)', label: 'Upgrade Allied Ability' },
      { key: 'e_dn', kind: 'enemy_downgrade', val: 1, neg: false, btn: 'Downgrade Diff (AAA/T)', label: 'Downgrade Enemy Difficulty' },
      { key: 'e_qm', kind: 'enemy_q_minus', val: 1, neg: false, btn: '-1 Enemy Q (AAA/T)', label: '-1 Enemy Quality' },
      { key: 'a_sb1', kind: 'allied_setback', val: 1, neg: true, btn: '+1 Setback (Th/D)', label: '+1 Setback to Allied' },
      { key: 'a_sb2', kind: 'allied_setback', val: 2, neg: true, btn: '+2 Setback (ThTh/D)', label: '+2 Setback to Allied' },
      { key: 'e_up', kind: 'enemy_upgrade', val: 1, neg: true, btn: 'Upgrade Diff (ThThTh/D)', label: 'Upgrade Enemy Difficulty' },
      { key: 'a_dn', kind: 'allied_downgrade', val: 1, neg: true, btn: 'Downgrade Ability (ThThTh/D)', label: 'Downgrade Allied Ability' },
      { key: 'a_qm', kind: 'allied_q_minus', val: 1, neg: true, btn: '-1 Allied Q / Comms (D)', label: '-1 Allied Quality / Comms Disrupted' }
    ];

    const totalTr =
      (Number(battleResults?.res?.triumph) || 0) +
      (Number(battleResults?.res1?.triumph) || 0) +
      (Number(battleResults?.res2?.triumph) || 0);
    const totalDe =
      (Number(battleResults?.res?.despair) || 0) +
      (Number(battleResults?.res1?.despair) || 0) +
      (Number(battleResults?.res2?.despair) || 0);

    function getSpentCritCounts() {
      let trSpent = 0;
      let deSpent = 0;
      suggestions.forEach(s => {
        if (!activePrevention.has(s.id)) return;
        if (s.spendType === 'tr') trSpent += (s.spendCount || 1);
        if (s.spendType === 'de') deSpent += (s.spendCount || 1);
      });
      if (spentCapture && captureSuggestion) {
        if (captureSuggestion.spendType === 'tr') trSpent += 1;
        if (captureSuggestion.spendType === 'de') deSpent += 1;
      }
      if (crisisInitiated) {
        if (crisisCritType === 'tr') trSpent += 2;
        if (crisisCritType === 'de') deSpent += 2;
      }
      return { trSpent, deSpent, trLeft: Math.max(0, totalTr - trSpent), deLeft: Math.max(0, totalDe - deSpent) };
    }

    function computeCurrentSuggested() {
      const sug = { ...baseSuggestedByFaction };
      suggestions.forEach(s => {
        if (activePrevention.has(s.id) && sug[s.faction] !== undefined) {
          const d = s.delta !== undefined ? s.delta : -1;
          sug[s.faction] = Math.max(0, sug[s.faction] + d);
        }
      });
      if (surgeonApplied && sug.allied !== undefined) {
        sug.allied = Math.max(0, sug.allied - 1);
      }
      return sug;
    }

    function autoDistributeDeltas() {
      editableFleets.forEach(f => { deltas[f.id] = 0; });
      const sug = computeCurrentSuggested();
      Object.entries(sug).forEach(([fac, loss]) => {
        let rem = Math.max(0, loss);
        const list = editableFleets.filter(f => f.faction === fac).sort((a, b) => a.size - b.size);
        for (const fl of list) {
          if (rem <= 0) break;
          const take = Math.min(fl.size, rem);
          deltas[fl.id] = -take;
          rem -= take;
        }
      });
    }
    autoDistributeDeltas();

    function renderLossBody(body) {
      const curSug = computeCurrentSuggested();
      const crit = getSpentCritCounts();
      const critBudgetHtml = (totalTr > 0 || totalDe > 0)
        ? `<span class="mono muted" style="font-size:10px;">${totalTr > 0 ? `Triumphs: <strong style="color:#FDE68A;">${crit.trLeft}/${totalTr}</strong>` : ''}${totalTr > 0 && totalDe > 0 ? ' · ' : ''}${totalDe > 0 ? `Despairs: <strong style="color:#FCA5A5;">${crit.deLeft}/${totalDe}</strong>` : ''}</span>`
        : '';
      const capDisabled = !spentCapture && captureSuggestion && (
        (captureSuggestion.spendType === 'tr' && crit.trLeft <= 0) ||
        (captureSuggestion.spendType === 'de' && crit.deLeft <= 0)
      );
      const capCritLabel = captureSuggestion?.spendType === 'de' ? 'Despair' : 'Triumph';
      body.innerHTML = `
        <div class="info-callout">
          <strong>Battle Summary</strong>
          ${summaryLines.map(l => `<div>${l}</div>`).join('')}
        </div>

        ${renderAbilityRemindersHtml(regionChars, 'casualty', 'Casualty Ability Reminders')}

        <div class="info-callout">
          <div class="flex-between">
            <strong>Net Results Spend Checklist</strong>
            <span class="muted" style="font-size:10px;">Check off as you spend (persists back to Phase Tracker)</span>
          </div>
          <div id="loss-checklist-wrap">${renderSpendChecklistHtml(spendChecklist)}</div>
        </div>

        ${(() => {
          const sp = getStoryPointCounts();
          const attFac = battleResults?.attackerKey || (c.hasAllied ? 'allied' : 'mahact');
          const defFac = battleResults?.defenderKey || (c.hasMahact ? 'mahact' : 'vuilraith');
          const canAttCrisis = totalTr >= 2 && (crisisInitiated || crit.trLeft >= 2);
          const canDefCrisis = totalDe >= 2 && (crisisInitiated || crit.deLeft >= 2);
          if (!crisisInitiated && totalTr < 2 && totalDe < 2) return '';
          if (crisisInitiated) {
            return `
              <div class="crisis-trigger-card active" id="loss-crisis-card">
                <div class="flex-between wrap" style="gap:8px;">
                  <div>
                    <div class="crisis-trigger-kicker">⚡ CRISIS POINT INITIATED</div>
                    <div style="font-size:11px;color:#FEF3C7;margin-top:2px;">
                      Initiated by <strong>${esc(D.FACTIONS[crisisInitiatedBy]?.name || crisisInitiatedBy)}</strong> (2 ${crisisCritType === 'de' ? 'Despairs' : 'Triumphs'} + 1 Story Point spent).
                      <strong>Losses will still be assigned</strong>, but <strong>NO territories will flip</strong>. Region <strong>${esc(regionId)}</strong> will remain in Crisis until resolved.
                    </div>
                  </div>
                  <button type="button" class="btn btn-xs" id="loss-crisis-undo" title="Cancel Crisis Point and refund the Story Point &amp; Triumphs">Undo Crisis</button>
                </div>
              </div>`;
          }
          const attNoSp = attFac === 'allied' ? sp.player <= 0 : sp.gm <= 0;
          const defNoSp = defFac === 'allied' ? sp.player <= 0 : sp.gm <= 0;
          return `
            <div class="crisis-trigger-card" id="loss-crisis-card">
              <div class="flex-between wrap" style="gap:8px;">
                <div>
                  <div class="crisis-trigger-kicker">⚡ CRISIS POINT AVAILABLE</div>
                  <div style="font-size:10.8px;color:#FEE2E2;margin-top:2px;">
                    A side rolled <strong>2+ Triumphs</strong>! Spend <strong>both Triumphs + 1 Story Point</strong> to freeze territory control in <strong>${esc(regionId)}</strong> and declare a major Crisis Point session. Fleet losses still apply.
                  </div>
                </div>
                <div class="flex-row wrap" style="gap:6px;">
                  ${totalTr >= 2 ? `<button type="button" class="btn btn-sm btn-crisis-initiate" data-crisis-start="${esc(attFac)}:tr" ${(!canAttCrisis || attNoSp) ? 'disabled' : ''}>⚡ Initiate Crisis Point (${esc(D.FACTIONS[attFac]?.short)})${attNoSp ? ' · No SP' : ''}</button>` : ''}
                  ${totalDe >= 2 ? `<button type="button" class="btn btn-sm btn-crisis-initiate" data-crisis-start="${esc(defFac)}:de" ${(!canDefCrisis || defNoSp) ? 'disabled' : ''}>⚡ Initiate Crisis Point (${esc(D.FACTIONS[defFac]?.short)})${defNoSp ? ' · No SP' : ''}</button>` : ''}
                </div>
              </div>
              ${confirmCrisis ? `
                <div class="unrolled-confirm-bar" id="loss-crisis-confirm-bar" style="margin-top:8px;border-color:rgba(251,191,36,0.75);background:rgba(127,29,29,0.55);">
                  <strong style="color:#FEF08A;">Confirm Crisis Point in ${esc(regionId)}?</strong>
                  <span>This spends <strong>2 ${pendingCrisisCritType === 'de' ? 'Despairs' : 'Triumphs'} + 1 Story Point</strong> for <strong>${esc(D.FACTIONS[pendingCrisisBy]?.name || pendingCrisisBy)}</strong>. Losses will still be applied, but <strong>no sectors in ${esc(regionId)} will flip</strong>. The Crisis Panel will block the next Mass Combat phase until the GM resolves it.</span>
                  <div class="flex-row">
                    <button type="button" class="btn btn-xs" id="loss-crisis-cancel">Cancel</button>
                    <button type="button" class="btn btn-xs btn-crisis-initiate" id="loss-crisis-confirm">Confirm &amp; Declare Crisis Point</button>
                  </div>
                </div>` : ''}
            </div>`;
        })()}

        ${suggestions.length ? `
          <div class="form-field">
            <div class="flex-between">
              <label class="form-label" style="margin:0;">Triumph / Despair &amp; Advantage Casualty Spends</label>
              ${critBudgetHtml}
            </div>
            ${suggestions.map(s => {
              const on = activePrevention.has(s.id);
              const noCritLeft = !on && (
                (s.spendType === 'tr' && crit.trLeft < (s.spendCount || 1)) ||
                (s.spendType === 'de' && crit.deLeft < (s.spendCount || 1))
              );
              const btnLabel = on
                ? 'Applied ✓ (Undo)'
                : (s.buttonLabel || (s.delta > 0 ? 'Inflict +1 Loss' : 'Reduce Loss (-1)'));
              return `
                <div class="suggestion-card ${s.isEnemy ? 'enemy' : ''} ${on ? 'active' : ''}">
                  <span>${s.text}</span>
                  <button type="button" class="btn btn-xs ${on ? 'btn-gold' : 'btn-cyan'}" data-prev-toggle="${esc(s.id)}" ${noCritLeft ? 'disabled title="No unspent Triumph/Despair remaining"' : ''}>${esc(btnLabel)}</button>
                </div>`;
            }).join('')}
          </div>` : ''}

        ${captureSuggestion ? `
          <div class="suggestion-card ${spentCapture ? 'active' : ''}">
            <span>${captureSuggestion.text}</span>
            <button type="button" class="btn btn-xs ${spentCapture ? 'btn-gold' : 'btn-cyan'}" id="loss-capture-toggle" ${capDisabled ? 'disabled title="No unspent Triumph/Despair remaining"' : ''}>${spentCapture ? 'Applied ✓ (Undo)' : `Use ${capCritLabel} (+1 Sector)`}</button>
          </div>` : ''}

        ${surgeonPcs.length > 0 && baseSuggestedByFaction.allied !== undefined ? (() => {
          const surgWillRpgs = Boolean(isRpgsReady() && window.BELLUM_RPGS.getConfig().rollInRpgs !== false);
          return `
          <div class="suggestion-card ${surgeonApplied ? 'active' : ''}" id="loss-surgeon-card" style="flex-direction:column;align-items:stretch;gap:6px;">
            <div class="flex-between wrap" style="gap:6px;">
              <span><strong>🩺 Surgeon Commander</strong> (${esc(surgeonPcs.map(p => p.name).join(', '))}): Hard (◆◆◆) Medicine check to reduce Allied fleet casualties by <strong>1</strong>.${surgeonPoolHint ? ` <span class="muted mono" style="font-size:9.3px;">[${esc(surgeonPoolHint)}]</span>` : ''}</span>
              <button type="button" class="btn btn-xs ${surgeonApplied ? 'btn-gold' : 'btn-cyan'}" id="loss-surgeon-toggle">${surgeonApplied ? 'Applied -1 Allied Loss ✓ (Undo)' : 'Apply -1 Allied Loss (Success)'}</button>
            </div>
            <div class="flex-row wrap" style="gap:6px;font-size:10px;">
              ${surgeonPcs.length > 1 ? `<select id="surg-pc-sel" class="form-select" style="width:auto;padding:1px 4px;font-size:9.8px;">${surgeonPcs.map(p => `<option value="${esc(p.id)}" ${p.id === surgeonPcId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : ''}
              <label class="flex-row" style="gap:3px;">Prof (Y): <input type="number" id="surg-prof" class="form-input" min="0" max="6" value="${surgeonMedProf}" style="width:40px;padding:1px 4px;font-size:10px;" /></label>
              <label class="flex-row" style="gap:3px;">Abil (G): <input type="number" id="surg-abil" class="form-input" min="0" max="6" value="${surgeonMedAbil}" style="width:40px;padding:1px 4px;font-size:10px;" /></label>
              <label class="flex-row" style="gap:3px;">Boost (B): <input type="number" id="surg-boost" class="form-input" min="0" max="6" value="${surgeonMedBoost}" style="width:40px;padding:1px 4px;font-size:10px;" /></label>
              <label class="flex-row" style="gap:3px;">Setback (K): <input type="number" id="surg-setback" class="form-input" min="0" max="6" value="${surgeonMedSetback}" style="width:40px;padding:1px 4px;font-size:10px;" /></label>
              <label class="flex-row" style="gap:3px;">Diff (P): <input type="number" id="surg-diff" class="form-input" min="0" max="6" value="${surgeonMedDiff}" style="width:40px;padding:1px 4px;font-size:10px;" /></label>
              <label class="flex-row" style="gap:3px;">Chal (R): <input type="number" id="surg-chal" class="form-input" min="0" max="6" value="${surgeonMedChal}" style="width:40px;padding:1px 4px;font-size:10px;" /></label>
              <button type="button" class="btn btn-xs ${surgWillRpgs ? 'btn-cyan' : ''}" id="loss-surgeon-roll">${surgWillRpgs ? 'Roll Medicine (RPGS)' : 'Roll Medicine'}</button>
              ${surgeonRollText ? `<span class="mono" style="font-size:9.8px;">${esc(surgeonRollText)}</span>` : ''}
            </div>
          </div>`;
        })() : ''}

        ${(() => {
          const abilityCards = [];
          const winner = battleResults?.winner;
          const r1MahactOk = isRegionUnlockedBy('R1', 'mahact') && winner === 'mahact' && c.mahact.length > 0;
          if (r1MahactOk) {
            abilityCards.push(`
              <div class="suggestion-card enemy">
                <span><strong>Relentless Assimilation (R1, Mahact):</strong> Spend 1 Story Point after winning to increase a Mahact fleet's size by +1 (max 5).</span>
                <div class="flex-row" style="gap:4px;">
                  ${c.mahact.length > 1 ? `<select id="loss-r1-mahact-sel" class="form-select" style="padding:1px 4px;font-size:9.5px;">${c.mahact.map(f => `<option value="${esc(f.id)}">${esc(f.name)} (SZ ${f.size})</option>`).join('')}</select>` : ''}
                  <button type="button" class="btn btn-xs btn-danger" id="loss-r1-mahact-btn" title="After winning a Mass Combat, spend a Story Point to increase the fleet size by 1.">Relentless Assimilation</button>
                </div>
              </div>`);
          }
          const r5AlliedOk = isRegionUnlockedBy('R5', 'allied') && c.allied.length > 0;
          if (r5AlliedOk && totalTr > 0) {
            abilityCards.push(`
              <div class="suggestion-card">
                <span><strong>Rise of the Faithful (R5, Allied):</strong> Spending a Triumph to increase fleet size grants <strong>+2 Size</strong> instead of +1.</span>
                <div class="flex-row" style="gap:4px;">
                  ${c.allied.length > 1 ? `<select id="loss-r5-allied-sel" class="form-select" style="padding:1px 4px;font-size:9.5px;">${c.allied.map(f => `<option value="${esc(f.id)}">${esc(f.name)} (SZ ${f.size})</option>`).join('')}</select>` : ''}
                  <button type="button" class="btn btn-xs btn-cyan" id="loss-r5-allied-tr-btn" ${crit.trLeft <= 0 ? 'disabled' : ''}>Triumph (+2 SZ)</button>
                </div>
              </div>`);
          }
          if (r5AlliedOk && winner === 'allied' && prophetChars.length > 0) {
            const prophetNames = prophetChars.map(p => p.name).join(', ');
            const noSp = getStoryPointCounts().player <= 0;
            abilityCards.push(`
              <div class="suggestion-card">
                <span><strong>Rise of the Faithful — Prophet (${esc(prophetNames)}) Bonus:</strong> Allies won with ${esc(prophetNames)} present in ${esc(regionId)}! Spend 1 Story Point to increase an Allied fleet's size by <strong>+1</strong>.</span>
                <div class="flex-row" style="gap:4px;">
                  ${c.allied.length > 1 ? `<select id="loss-r5-ssai-sel" class="form-select" style="padding:1px 4px;font-size:9.5px;">${c.allied.map(f => `<option value="${esc(f.id)}">${esc(f.name)} (SZ ${f.size})</option>`).join('')}</select>` : ''}
                  <button type="button" class="btn btn-xs ${noSp ? '' : 'btn-gold'}" id="loss-r5-ssai-btn" ${noSp ? 'disabled title="No Player Story Point available"' : ''}>Prophet Bonus (+1 SZ)${noSp ? ' (No SP)' : ''}</button>
                </div>
              </div>`);
          }
          const r5MahactOk = isRegionUnlockedBy('R5', 'mahact') && c.mahact.length > 0;
          if (r5MahactOk && (totalTr > 0 || totalDe > 0)) {
            abilityCards.push(`
              <div class="suggestion-card enemy">
                <span><strong>Arborec Expansion (R5, Mahact):</strong> Whenever a Triumph is spent to increase Mahact fleet size, it instead increases by <strong>+2 Size</strong>.</span>
                <div class="flex-row" style="gap:4px;">
                  ${c.mahact.length > 1 ? `<select id="loss-r5-mahact-sel" class="form-select" style="padding:1px 4px;font-size:9.5px;">${c.mahact.map(f => `<option value="${esc(f.id)}">${esc(f.name)} (SZ ${f.size})</option>`).join('')}</select>` : ''}
                  <button type="button" class="btn btn-xs btn-danger" id="loss-r5-mahact-btn">Arborec (+2 SZ)</button>
                </div>
              </div>`);
          }
          if (c.neuroglaive.tokens.length > 0 && totalDe > 0) {
            c.neuroglaive.tokens.forEach(tok => {
              abilityCards.push(`
                <div class="suggestion-card enemy">
                  <span><strong>🗡 Neuroglaive (${esc(D.FACTIONS[tok.owner]?.short)} on ${esc(tok.sectorId)}):</strong> Spend <strong>1 Despair</strong> rolled in ${esc(regionId)} to clear this token.</span>
                  <button type="button" class="btn btn-xs btn-gold" data-loss-clear-ng="${esc(tok.id)}">Clear Neuroglaive</button>
                </div>`);
            });
          }
          return abilityCards.length ? `<div class="form-field"><label class="form-label">Regional Ability Actions</label>${abilityCards.join('')}</div>` : '';
        })()}

        <div class="form-field">
          <div class="flex-between wrap" style="gap:4px;">
            <label class="form-label" style="margin:0;">Queue Next-Phase Effects (Phase ${pNum + 1} · Tables 3–4 &amp; 3–5)</label>
            <span class="muted" style="font-size:9.5px;">Applied automatically in ${esc(regionId)} during Phase ${pNum + 1}</span>
          </div>
          <div class="pw-carryover-strip">
            ${carryoverOptions.map(opt => {
              const on = activeCarryKeys.has(opt.key);
              return `<button type="button" class="btn btn-xs ${on ? (opt.neg ? 'btn-danger' : 'btn-gold') : ''}" data-carry-opt="${esc(opt.key)}" title="${esc(opt.label)} for Phase ${pNum + 1}">${on ? '✓ ' : ''}${esc(opt.btn)}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="info-callout warn">
          <strong>Suggested Faction Losses</strong>
          <div class="flex-row wrap" style="gap:12px;">
            ${curSug.allied !== undefined ? `<span>Allied: <strong>-${curSug.allied}</strong></span>` : ''}
            ${curSug.mahact !== undefined ? `<span>Mahact: <strong>-${curSug.mahact}</strong></span>` : ''}
            ${curSug.vuilraith !== undefined ? `<span>Vuil'raith: <strong>-${curSug.vuilraith}</strong> (note: Amalgamation auto-rebuilds from sectors held)</span>` : ''}
          </div>
        </div>

        <div class="loss-grid" id="loss-grid">
          ${editableFleets.length ? editableFleets.map(f => `
            <div class="loss-row ${f.faction}">
              <div>
                <strong>${esc(f.name)}</strong>
                <div class="muted mono" style="font-size:10px;">${D.FACTIONS[f.faction]?.short} · ${esc(f.sector)} · Current SZ ${f.size}</div>
              </div>
              <div class="die-stepper">
                <button type="button" class="btn btn-xs" data-loss-step="-1" data-fid="${esc(f.id)}">-1</button>
                <span class="die-count-val" id="lv-${esc(f.id)}" style="min-width:34px;color:${deltas[f.id] < 0 ? '#FCA5A5' : '#F8FAFC'};">${Math.max(0, f.size + deltas[f.id])}</span>
                <button type="button" class="btn btn-xs" data-loss-step="1" data-fid="${esc(f.id)}">+1</button>
              </div>
              <span class="muted mono" id="ld-${esc(f.id)}" style="font-size:10px;min-width:38px;text-align:right;">${deltas[f.id] === 0 ? '0' : deltas[f.id]}</span>
            </div>`).join('') : '<div class="empty-state">No individual fleets to adjust (Amalgamation auto-scales from held sectors).</div>'}
        </div>

        ${confirmSkip ? `
          <div class="unrolled-confirm-bar" id="loss-skip-warn" style="border-color:rgba(248,113,113,0.65);background:rgba(127,29,29,0.28);">
            <strong style="color:#FCA5A5;">Skip Fleet Casualties?</strong>
            <span>No impact to the fleets will occur if you skip this step — all fleet sizes will remain unchanged. Are you sure you want to continue?</span>
            <div class="flex-row">
              <button type="button" class="btn btn-xs" id="loss-skip-back">Go Back</button>
              <button type="button" class="btn btn-xs btn-danger" id="loss-skip-confirm">Yes, Skip Fleet Changes</button>
            </div>
          </div>` : ''}
      `;

      bindSpendChecklistEvents(body.querySelector('#loss-checklist-wrap'), spendChecklist);

      // Bind Surgeon Commander PC selector, inline roll (RPGS-aware) & toggle (#3)
      const surgPcSel = body.querySelector('#surg-pc-sel');
      if (surgPcSel) {
        surgPcSel.addEventListener('change', () => {
          loadSurgeonPool(surgPcSel.value);
          renderLossBody(body);
        });
      }
      const bindSurgNum = (sel, setter) => {
        const inp = body.querySelector(sel);
        if (inp) inp.addEventListener('input', () => setter(Math.max(0, Math.min(6, Math.round(Number(inp.value) || 0)))));
      };
      bindSurgNum('#surg-prof', v => { surgeonMedProf = v; });
      bindSurgNum('#surg-abil', v => { surgeonMedAbil = v; });
      bindSurgNum('#surg-boost', v => { surgeonMedBoost = v; });
      bindSurgNum('#surg-setback', v => { surgeonMedSetback = v; });
      bindSurgNum('#surg-diff', v => { surgeonMedDiff = v; });
      bindSurgNum('#surg-chal', v => { surgeonMedChal = v; });
      const surgRollBtn = body.querySelector('#loss-surgeon-roll');
      if (surgRollBtn) {
        surgRollBtn.addEventListener('click', async () => {
          surgeonMedProf = Math.max(0, Math.min(6, Math.round(Number(body.querySelector('#surg-prof')?.value) || 0)));
          surgeonMedAbil = Math.max(0, Math.min(6, Math.round(Number(body.querySelector('#surg-abil')?.value) || 0)));
          surgeonMedBoost = Math.max(0, Math.min(6, Math.round(Number(body.querySelector('#surg-boost')?.value) || 0)));
          surgeonMedSetback = Math.max(0, Math.min(6, Math.round(Number(body.querySelector('#surg-setback')?.value) || 0)));
          surgeonMedDiff = Math.max(0, Math.min(6, Math.round(Number(body.querySelector('#surg-diff')?.value) || 0)));
          surgeonMedChal = Math.max(0, Math.min(6, Math.round(Number(body.querySelector('#surg-chal')?.value) || 0)));
          const medCounts = {
            proficiency: surgeonMedProf,
            ability: surgeonMedAbil,
            boost: surgeonMedBoost,
            setback: surgeonMedSetback,
            difficulty: surgeonMedDiff,
            challenge: surgeonMedChal
          };
          const chosenPc = surgeonPcs.find(p => p.id === surgeonPcId) || surgeonPcs[0];
          const rollerName = chosenPc?.name || surgeonPcs.map(p => p.name).join(', ') || 'PC';
          const willUseRpgs = Boolean(isRpgsReady() && window.BELLUM_RPGS.getConfig().rollInRpgs !== false);
          let r = null;
          if (willUseRpgs) {
            const origText = surgRollBtn.textContent;
            surgRollBtn.disabled = true;
            surgRollBtn.textContent = 'Rolling in RPGS...';
            const res = await window.BELLUM_RPGS.submitDiceRoll({
              counts: medCounts,
              description: `Surgeon Commander (Hard Medicine) — ${regLabel} (${rollerName})`,
              genesysDiceDefs: D.GENESYS_DICE
            });
            surgRollBtn.disabled = false;
            surgRollBtn.textContent = origText;
            if (!res.ok) {
              toast(res.error || 'RPG Sessions roll failed for Surgeon Commander.', 'warn');
              return;
            }
            r = res.result;
          } else {
            r = D.rollGenesysPool(medCounts);
          }
          const extras = [];
          if (r.triumph > 0) extras.push(`${r.triumph} Tr`);
          if (r.despair > 0) extras.push(`${r.despair} De`);
          const srcTag = r.source === 'rpgsessions' ? ' [RPGS]' : '';
          surgeonRollText = `${r.succeeded ? '✓ Success' : '✕ Failure'} (${r.netSuccess >= 0 ? `+${r.netSuccess}` : r.netSuccess}S, ${r.netAdvantage >= 0 ? `+${r.netAdvantage}` : r.netAdvantage}A${extras.length ? `, ${extras.join(', ')}` : ''})${srcTag}`;
          surgeonRollRecord = {
            rollerName,
            succeeded: Boolean(r.succeeded),
            summary: surgeonRollText,
            source: r.source || 'local'
          };
          state.rollHistory.unshift({
            id: `roll-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            day: state.meta.currentDay,
            session: Number(state.meta.session) || 39,
            phase: pNum,
            label: `Surgeon Commander Medicine — ${regLabel} (${rollerName})`,
            pool: formatRollPoolSummary(medCounts),
            netSuccess: r.netSuccess,
            netAdvantage: r.netAdvantage,
            triumph: r.triumph,
            despair: r.despair,
            succeeded: r.succeeded,
            source: r.source || 'local'
          });
          if (state.rollHistory.length > 500) state.rollHistory.length = 500;
          if (r.succeeded && !surgeonApplied) {
            surgeonApplied = true;
            autoDistributeDeltas();
            addLog(`SURGEON COMMANDER (${rollerName}): Hard Medicine check succeeded in ${regLabel} — Allied casualties reduced by 1.`);
            toast('Surgeon Commander succeeded! -1 Allied casualty applied.', 'cyan');
          } else {
            addLog(`SURGEON COMMANDER (${rollerName}): Hard Medicine check ${r.succeeded ? 'succeeded' : 'failed'} in ${regLabel}.`);
          }
          saveState();
          renderLossBody(body);
        });
      }
      const surgToggleBtn = body.querySelector('#loss-surgeon-toggle');
      if (surgToggleBtn) {
        surgToggleBtn.addEventListener('click', () => {
          surgeonApplied = !surgeonApplied;
          autoDistributeDeltas();
          renderLossBody(body);
        });
      }

      // Bind Next-Phase Carryover toggles (#8)
      body.querySelectorAll('[data-carry-opt]').forEach(btn => {
        btn.addEventListener('click', () => {
          const opt = carryoverOptions.find(o => o.key === btn.dataset.carryOpt);
          if (!opt) return;
          const mod = ensureRegionCombatMod(regionId);
          const tagId = `loss-carry-${pNum}-${opt.key}`;
          if (activeCarryKeys.has(opt.key)) {
            activeCarryKeys.delete(opt.key);
            mod.carryover = mod.carryover.filter(e => e.id !== tagId);
          } else {
            activeCarryKeys.add(opt.key);
            mod.carryover.push({
              id: tagId,
              forPhase: pNum + 1,
              kind: opt.kind,
              val: opt.val,
              label: opt.label
            });
          }
          saveState();
          renderLossBody(body);
        });
      });

      // Bind Crisis Point initiation, confirmation, and undo
      body.querySelectorAll('[data-crisis-start]').forEach(btn => {
        btn.addEventListener('click', () => {
          const [fac, cType] = btn.dataset.crisisStart.split(':');
          pendingCrisisBy = fac;
          pendingCrisisCritType = cType;
          confirmCrisis = true;
          renderLossBody(body);
          const bar = body.querySelector('#loss-crisis-confirm-bar');
          if (bar) bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      });
      const crisisCancelBtn = body.querySelector('#loss-crisis-cancel');
      if (crisisCancelBtn) {
        crisisCancelBtn.addEventListener('click', () => {
          confirmCrisis = false;
          pendingCrisisBy = null;
          pendingCrisisCritType = null;
          renderLossBody(body);
        });
      }
      const crisisConfirmBtn = body.querySelector('#loss-crisis-confirm');
      if (crisisConfirmBtn) {
        crisisConfirmBtn.addEventListener('click', () => {
          if (!spendStoryPoint(pendingCrisisBy, `Crisis Point (${regLabel})`)) return;
          crisisInitiated = true;
          crisisInitiatedBy = pendingCrisisBy;
          crisisCritType = pendingCrisisCritType;
          confirmCrisis = false;
          spentCapture = false;
          toggleChecklistItemsByType(spendChecklist, crisisCritType, 2, true);
          addLog(`⚡ CRISIS POINT initiated in ${regLabel} by ${D.FACTIONS[crisisInitiatedBy]?.name || crisisInitiatedBy} (spent 2 ${crisisCritType === 'de' ? 'Despairs' : 'Triumphs'} + 1 Story Point). Losses apply; territory frozen.`);
          toast(`⚡ Crisis Point declared in ${regLabel}!`, 'gold');
          renderLossBody(body);
        });
      }
      const crisisUndoBtn = body.querySelector('#loss-crisis-undo');
      if (crisisUndoBtn) {
        crisisUndoBtn.addEventListener('click', () => {
          if (crisisInitiatedBy === 'allied') {
            const gIdx = state.storyPoints.indexOf('gm');
            if (gIdx !== -1) state.storyPoints[gIdx] = 'player';
          } else {
            const pIdx = state.storyPoints.indexOf('player');
            if (pIdx !== -1) state.storyPoints[pIdx] = 'gm';
          }
          toggleChecklistItemsByType(spendChecklist, crisisCritType, 2, false);
          crisisInitiated = false;
          crisisInitiatedBy = null;
          crisisCritType = null;
          saveState();
          renderOverview();
          renderLossBody(body);
        });
      }

      // Bind R1 Relentless Assimilation, R5 Rise of the Faithful / Arborec Expansion, and R4 Despair Clear Neuroglaive
      const bumpDelta = (selId, fallbackFleet, amount, label) => {
        const fid = selId && body.querySelector(selId) ? body.querySelector(selId).value : fallbackFleet?.id;
        const fl = getFleet(fid);
        if (!fl) return;
        const next = Math.min(5, fl.size + (deltas[fid] || 0) + amount);
        deltas[fid] = next - fl.size;
        addLog(`${label} in ${regLabel}: ${fl.name} +${amount} size (pending SZ ${next}).`);
        abilitySpends.push(`${label}: ${fl.name} +${amount} SZ`);
        toast(`${label}: ${fl.name} +${amount} SZ!`, 'gold');
        renderLossBody(body);
      };
      const r1mBtn = body.querySelector('#loss-r1-mahact-btn');
      if (r1mBtn) r1mBtn.addEventListener('click', () => {
        if (!spendStoryPoint('mahact', 'Relentless Assimilation (R1)')) return;
        bumpDelta('#loss-r1-mahact-sel', c.mahact[0], 1, 'Relentless Assimilation (R1)');
      });
      const r5aTrBtn = body.querySelector('#loss-r5-allied-tr-btn');
      if (r5aTrBtn) r5aTrBtn.addEventListener('click', () => {
        toggleChecklistItemsByType(spendChecklist, 'tr', 1, true);
        bumpDelta('#loss-r5-allied-sel', c.allied[0], 2, 'Rise of the Faithful (R5 Triumph)');
      });
      const r5SsaiBtn = body.querySelector('#loss-r5-ssai-btn');
      if (r5SsaiBtn) r5SsaiBtn.addEventListener('click', () => {
        const pNames = prophetChars.map(p => p.name).join(', ') || 'Prophet';
        if (!spendStoryPoint('allied', `Rise of the Faithful — Prophet (${pNames})`)) return;
        bumpDelta('#loss-r5-ssai-sel', c.allied[0], 1, `Rise of the Faithful — Prophet (${pNames})`);
      });
      const r5mBtn = body.querySelector('#loss-r5-mahact-btn');
      if (r5mBtn) r5mBtn.addEventListener('click', () => bumpDelta('#loss-r5-mahact-sel', c.mahact[0], 2, 'Arborec Expansion (R5)'));
      body.querySelectorAll('[data-loss-clear-ng]').forEach(btn => {
        btn.addEventListener('click', () => {
          const tid = btn.dataset.lossClearNg;
          const tok = state.neuroglaiveTokens.find(t => t.id === tid);
          if (!tok) return;
          state.neuroglaiveTokens = state.neuroglaiveTokens.filter(t => t.id !== tid);
          toggleChecklistItemsByType(spendChecklist, 'de', 1, true);
          addLog(`Spent Despair in ${regLabel} to clear ${D.FACTIONS[tok.owner]?.short} Neuroglaive token on ${tok.sectorId}.`);
          abilitySpends.push(`Spent 1 Despair: cleared ${D.FACTIONS[tok.owner]?.short} Neuroglaive on ${tok.sectorId}`);
          toast(`Cleared Neuroglaive token from ${tok.sectorId}!`, 'cyan');
          saveState();
          renderHexMap();
          renderAbilitiesPanel();
          renderLossBody(body);
        });
      });

      const skipBack = body.querySelector('#loss-skip-back');
      const skipConfirm = body.querySelector('#loss-skip-confirm');
      if (skipBack) {
        skipBack.addEventListener('click', () => {
          confirmSkip = false;
          renderLossBody(body);
        });
      }
      if (skipConfirm) {
        skipConfirm.addEventListener('click', () => {
          if (typeof onDone === 'function') onDone(finalize(true));
          else closeModal();
        });
      }

      body.querySelectorAll('[data-prev-toggle]').forEach(btn => {
        btn.addEventListener('click', () => {
          const sid = btn.dataset.prevToggle;
          const s = suggestions.find(x => x.id === sid);
          if (!s) return;
          const turningOn = !activePrevention.has(sid);
          if (turningOn) {
            const cNow = getSpentCritCounts();
            if (s.spendType === 'tr' && cNow.trLeft < (s.spendCount || 1)) return;
            if (s.spendType === 'de' && cNow.deLeft < (s.spendCount || 1)) return;
            activePrevention.add(sid);
          } else {
            activePrevention.delete(sid);
          }
          toggleChecklistItemsByType(spendChecklist, s.spendType, s.spendCount, turningOn);
          autoDistributeDeltas();
          renderLossBody(body);
        });
      });

      const capBtn = body.querySelector('#loss-capture-toggle');
      if (capBtn && captureSuggestion) {
        capBtn.addEventListener('click', () => {
          if (!spentCapture) {
            const cNow = getSpentCritCounts();
            if (captureSuggestion.spendType === 'tr' && cNow.trLeft <= 0) return;
            if (captureSuggestion.spendType === 'de' && cNow.deLeft <= 0) return;
          }
          spentCapture = !spentCapture;
          toggleChecklistItemsByType(spendChecklist, captureSuggestion.spendType, 1, spentCapture);
          renderLossBody(body);
        });
      }

      const emitLossLive = () => {
        if (typeof onLiveUpdate !== 'function') return;
        onLiveUpdate({
          summaryLines: [...summaryLines],
          spendChecklist: clone(spendChecklist || []),
          suggested: computeCurrentSuggested(),
          suggestions: suggestions.map(s => ({ id: s.id, text: s.text, active: activePrevention.has(s.id), isEnemy: Boolean(s.isEnemy) })),
          captureSuggestion: captureSuggestion ? clone(captureSuggestion) : null,
          spentCapture,
          surgeon: { available: surgeonPcs.length > 0 && baseSuggestedByFaction.allied !== undefined, applied: surgeonApplied, rollText: surgeonRollText },
          crisisInitiated,
          crisisInitiatedBy,
          carryoverQueued: carryoverOptions.filter(o => activeCarryKeys.has(o.key)).map(o => o.label),
          fleets: editableFleets.map(f => ({
            id: f.id,
            name: f.name,
            faction: f.faction,
            sector: f.sector,
            currentSize: f.size,
            delta: deltas[f.id] || 0,
            nextSize: Math.max(0, Math.min(5, f.size + (deltas[f.id] || 0)))
          }))
        });
      };

      const clWrapLoss = body.querySelector('#loss-checklist-wrap');
      if (clWrapLoss) {
        clWrapLoss.querySelectorAll('input[type="checkbox"]').forEach(cb => {
          cb.addEventListener('change', emitLossLive);
        });
      }

      body.querySelectorAll('[data-loss-step]').forEach(btn => {
        btn.addEventListener('click', () => {
          const fid = btn.dataset.fid;
          const fl = getFleet(fid);
          if (!fl) return;
          const next = Math.max(0, Math.min(5, fl.size + deltas[fid] + Number(btn.dataset.lossStep)));
          deltas[fid] = next - fl.size;
          body.querySelector(`#lv-${fid}`).textContent = String(next);
          body.querySelector(`#lv-${fid}`).style.color = deltas[fid] < 0 ? '#FCA5A5' : (deltas[fid] > 0 ? '#86EFAC' : '#F8FAFC');
          body.querySelector(`#ld-${fid}`).textContent = deltas[fid] > 0 ? `+${deltas[fid]}` : String(deltas[fid]);
          emitLossLive();
        });
      });

      emitLossLive();
    }

    const collectCurrentSpendsForSkip = () => {
      const list = [...(Array.isArray(combatNotes) ? combatNotes : [])];
      if (surgeonRollRecord) {
        list.push(`Surgeon Commander (${surgeonRollRecord.rollerName}): ${surgeonRollRecord.summary}${surgeonApplied ? ' (-1 Allied casualty applied)' : ''}`);
      } else if (surgeonApplied) {
        const chosenPc = surgeonPcs.find(p => p.id === surgeonPcId) || surgeonPcs[0];
        list.push(`Surgeon Commander (${chosenPc?.name || 'PC'}): -1 Allied casualty applied`);
      }
      list.push(...abilitySpends);
      return list;
    };

    const finalize = (skipped = false) => ({
      ...battleResults,
      summaryLines,
      spendChecklist,
      captureSuggestion,
      spentTriumphForCapture: spentCapture,
      captureTargets: spentCapture && captureSuggestion ? captureSuggestion.targetSectors : [],
      crisisInitiated,
      crisisInitiatedBy,
      crisisCritType,
      fleetChanges: skipped ? [] : appliedFleetChanges,
      spendLines: skipped ? collectCurrentSpendsForSkip() : appliedSpendLines
    });

    const requestSkipWarn = body => {
      if (!confirmSkip) {
        confirmSkip = true;
        renderLossBody(body);
        const warnEl = body.querySelector('#loss-skip-warn');
        if (warnEl) warnEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (typeof onDone === 'function') onDone(finalize(true));
      else closeModal();
    };

    openModal({
      title: `Mass Combat Casualties — ${regLabel}`,
      wide: true,
      onRequestClose: () => requestSkipWarn(el('modal-body')),
      bodyHtml: '',
      footerHtml: `
        <button type="button" class="btn" id="loss-skip-btn">Skip Changes</button>
        <button type="button" class="btn btn-gold" id="loss-apply-btn">Apply Fleet Sizes</button>
      `,
      onMount: body => {
        renderLossBody(body);
        el('loss-skip-btn').addEventListener('click', () => requestSkipWarn(body));
        el('loss-apply-btn').addEventListener('click', () => {
          const changes = [];
          const eliminatedFleets = [];
          editableFleets.forEach(f => {
            if (deltas[f.id] !== 0) {
              const old = f.size;
              f.size = Math.max(0, Math.min(5, f.size + deltas[f.id]));
              if (old > 0 && f.size === 0) {
                changes.push(`${f.name} ${old}→0 (Eliminated)`);
                eliminatedFleets.push(f);
              } else if (f.size > old) {
                changes.push(`${f.name} ${old}→${f.size} (+${f.size - old})`);
              } else {
                changes.push(`${f.name} ${old}→${f.size}`);
              }
            }
          });
          const spendLines = [...(Array.isArray(combatNotes) ? combatNotes : [])];
          suggestions.forEach(s => {
            if (!activePrevention.has(s.id)) return;
            const txt = s.logText || stripHtmlPlain(s.text);
            spendLines.push(txt);
            addLog(`Mass Combat spend in ${regLabel}: ${txt}.`);
          });
          if (spentCapture && captureSuggestion) {
            const capCritLbl = captureSuggestion.spendType === 'de' ? 'Despair' : 'Triumph';
            const capMsg = captureSuggestion.capturesRegion
              ? `Spent 1 ${capCritLbl} to capture an extra sector and claim all of ${regLabel}`
              : `Spent 1 ${capCritLbl} to capture an extra sector in ${regLabel}`;
            spendLines.push(capMsg);
            addLog(`${capMsg}.`);
          }
          if (surgeonRollRecord) {
            spendLines.push(`Surgeon Commander (${surgeonRollRecord.rollerName}): ${surgeonRollRecord.summary}${surgeonApplied ? ' (-1 Allied casualty applied)' : ''}`);
          } else if (surgeonApplied) {
            const chosenPc = surgeonPcs.find(p => p.id === surgeonPcId) || surgeonPcs[0];
            const rollerName = chosenPc?.name || 'PC';
            spendLines.push(`Surgeon Commander (${rollerName}): -1 Allied casualty applied`);
            addLog(`SURGEON COMMANDER (${rollerName}): -1 Allied casualty applied in ${regLabel}.`);
          }
          abilitySpends.forEach(a => spendLines.push(a));
          if (crisisInitiated) {
            spendLines.push(`⚡ Crisis Point declared by ${D.FACTIONS[crisisInitiatedBy]?.short || crisisInitiatedBy} (2 ${crisisCritType === 'de' ? 'Despairs' : 'Triumphs'} + 1 SP)`);
          }
          if (changes.length) {
            addLog(`Mass Combat fleet changes in ${regLabel}: ${changes.join(', ')}.`);
            toast(`Updated fleet sizes in ${regLabel}.`, 'cyan');
          }
          if (activeCarryKeys.size > 0) {
            const labels = carryoverOptions.filter(o => activeCarryKeys.has(o.key)).map(o => o.label);
            spendLines.push(`Queued for Phase ${pNum + 1}: ${labels.join(', ')}`);
            addLog(`Queued Phase ${pNum + 1} carryover effects in ${regLabel}: ${labels.join(', ')}.`);
          }
          appliedFleetChanges = changes;
          appliedSpendLines = spendLines;
          saveState();
          renderAll();
          if (changes.length > 0 || spendLines.length > 0) {
            postToRpgsChat(
              formatRegionCasualtiesMarkdown({ regionId, summaryLines, spendLines, fleetChanges: changes, pNum }),
              { label: `${regionId} casualties & spends`, isAuto: true }
            );
          }
          promptAttachedNemesesOnFleetEliminated(eliminatedFleets, () => {
            if (typeof onDone === 'function') onDone(finalize(false));
            else closeModal();
          });
        });
      }
    });
  }

  function buildPreventSuggestions(attackerKey, defenderKey, res, idPrefix = '') {
    const out = [];
    const attName = D.FACTIONS[attackerKey].short;
    const defName = D.FACTIONS[defenderKey].short;
    const trCount = Number(res.triumph) || 0;
    const deCount = Number(res.despair) || 0;

    for (let i = 1; i <= trCount; i++) {
      const idx = trCount > 1 ? ` #${i}` : '';
      out.push({
        id: `${idPrefix}att-tr-red-${i}`,
        faction: attackerKey,
        delta: -1,
        isEnemy: false,
        spendType: 'tr',
        spendCount: 1,
        buttonLabel: 'Reduce Loss (-1)',
        logText: `${attName} spent 1 Triumph: -1 ${attName} casualty`,
        text: `<strong>Triumph${idx} (${attName}):</strong> Spend <strong>1 Triumph</strong> to reduce <strong>${attName}</strong> fleet loss by 1.`
      });
      out.push({
        id: `${idPrefix}att-tr-inf-${i}`,
        faction: defenderKey,
        delta: 1,
        isEnemy: false,
        spendType: 'tr',
        spendCount: 1,
        buttonLabel: 'Inflict +1 Loss',
        logText: `${attName} spent 1 Triumph: +1 ${defName} casualty`,
        text: `<strong>Triumph${idx} (${attName}):</strong> Spend <strong>1 Triumph</strong> to inflict <strong>+1</strong> additional casualty on <strong>${defName}</strong>.`
      });
    }

    for (let i = 1; i <= deCount; i++) {
      const idx = deCount > 1 ? ` #${i}` : '';
      out.push({
        id: `${idPrefix}def-de-red-${i}`,
        faction: defenderKey,
        delta: -1,
        isEnemy: true,
        spendType: 'de',
        spendCount: 1,
        buttonLabel: 'Reduce Enemy (-1)',
        logText: `${defName} spent 1 Despair: -1 ${defName} casualty`,
        text: `<strong>Despair${idx} (${defName}):</strong> Enemy can spend <strong>1 Despair</strong> to reduce <strong>${defName}</strong> fleet loss by 1.`
      });
      out.push({
        id: `${idPrefix}def-de-inf-${i}`,
        faction: attackerKey,
        delta: 1,
        isEnemy: true,
        spendType: 'de',
        spendCount: 1,
        buttonLabel: 'Inflict +1 Loss',
        logText: `${defName} spent 1 Despair: +1 ${attName} casualty`,
        text: `<strong>Despair${idx} (${defName}):</strong> Enemy can spend <strong>1 Despair</strong> to inflict <strong>+1</strong> additional casualty on <strong>${attName}</strong>.`
      });
    }

    if (res.netSuccess <= 0 && (res.netAdvantage || 0) >= 3) {
      out.push({
        id: `${idPrefix}att-adv`,
        faction: attackerKey,
        delta: -1,
        isEnemy: false,
        spendType: 'a',
        spendCount: 3,
        buttonLabel: 'Prevent 2nd Loss',
        logText: `${attName} spent 3 Advantages: prevented 2nd ${attName} casualty`,
        text: `${attName} lost — spend <strong>3 Advantages</strong> to prevent the 2nd casualty (2 → 1).`
      });
    } else if (res.netSuccess > 0 && (res.netAdvantage || 0) <= -3) {
      out.push({
        id: `${idPrefix}def-thr`,
        faction: defenderKey,
        delta: -1,
        isEnemy: true,
        spendType: 't',
        spendCount: 3,
        buttonLabel: 'Prevent 2nd Loss',
        logText: `${defName} spent 3 Threats: prevented 2nd ${defName} casualty`,
        text: `${defName} lost — enemy can spend <strong>3 Threats</strong> to prevent their 2nd casualty (2 → 1).`
      });
    }
    return out;
  }

  function getRecommendedCaptureSectors(regionId, winnerKey, count = 1) {
    const reg = getRegion(regionId);
    if (!reg) return [];
    const unowned = reg.sectors.filter(sid => getSector(sid)?.controller !== winnerKey);
    // Prefer Independent sectors first, then enemy-controlled sectors
    unowned.sort((a, b) => {
      const aInd = getSector(a)?.controller === 'independent' ? 0 : 1;
      const bInd = getSector(b)?.controller === 'independent' ? 0 : 1;
      if (aInd !== bInd) return aInd - bInd;
      return a.localeCompare(b);
    });
    return unowned.slice(0, count);
  }

  function buildRegionCaptureSuggestion(regionId, winnerKey, res, isRollerWinner) {
    const reg = getRegion(regionId);
    if (!reg) return null;
    const unowned = reg.sectors.filter(sid => getSector(sid)?.controller !== winnerKey);
    if (unowned.length < 2) return null;
    const hasCrit = isRollerWinner ? (res.triumph || 0) >= 1 : (res.despair || 0) >= 1;
    if (!hasCrit) return null;
    const critLabel = isRollerWinner ? 'Triumph' : 'Despair';
    const targetSectors = getRecommendedCaptureSectors(regionId, winnerKey, 2);
    const capturesRegion = unowned.length === 2;
    return {
      spendType: isRollerWinner ? 'tr' : 'de',
      winner: winnerKey,
      targetSectors,
      capturesRegion,
      text: capturesRegion
        ? `<strong>Region Capture Opportunity!</strong> Only 2 sectors left (${targetSectors.join(', ')}) in ${reg.id} — spend <strong>1 ${critLabel}</strong> to capture the 2nd sector and claim all of <strong>${reg.id}</strong>!`
        : `<strong>Additional Sector Opportunity!</strong> Spend <strong>1 ${critLabel}</strong> to capture an additional sector in ${reg.id} (recommended: ${targetSectors.join(', ')}).`
    };
  }

  function openRegionMassCombat(regionId, onDone = null, onCancel = null, liveHooks = null) {
    const reg = getRegion(regionId);
    if (!reg) return;
    const regLabel = formatRegionLabel(reg.id);
    const rollerNotes = Array.isArray(liveHooks?.initialCombatNotes) ? [...liveHooks.initialCombatNotes] : [];
    const c = getRegionCombatants(regionId);
    const custodian = getSector('C3')?.controller || 'independent';
    const r3 = getR3SpaceCannonModifiers(regionId);
    const mod = computeRegionCombatModifiers(regionId);
    const regionChars = getCharsInRegion(regionId, { includePcs: true, includeNemeses: true, respectFog: !isGM() });
    const enemyOnlyChars = getCharsInRegion(regionId, { includePcs: false, includeNemeses: true, respectFog: !isGM() });
    const oneLastPushPcs = getCharsInRegion(regionId, { includePcs: true, includeNemeses: false })
      .filter(p => charHasTalent(p, 'one_last_push'));
    const mcRemAllHtml = renderAbilityRemindersHtml(regionChars, 'mass_combat', 'Mass Combat Ability Reminders');
    const mcRemEnemyHtml = renderAbilityRemindersHtml(enemyOnlyChars, 'mass_combat', 'Mass Combat Ability Reminders');

    const buildSidePool = (list, isAllied, useAlliedMods) => {
      const base = D.computeDicePool(list);
      if (!useAlliedMods) return base;
      const eff = applyEffectiveQualityToPool(
        base,
        isAllied ? mod.alliedQOverride : mod.enemyQOverride,
        isAllied ? mod.alliedQDelta : mod.enemyQDelta
      );
      return D.applyUpgradesAndDowngrades(
        eff.yellow,
        eff.green,
        isAllied ? mod.alliedUpgrade : mod.enemyUpgrade,
        isAllied ? mod.alliedDowngrade : mod.enemyDowngrade
      );
    };

    const sideModifiersFor = (posKeys, negKeys, applyAlliedMods = false) => {
      let boost = 0;
      let setback = 0;
      const notes = [];
      if (posKeys.includes(custodian)) {
        boost += 1;
        notes.push(`<strong>Custodian of Mecatol:</strong> +1 Boost die for <strong>${esc(D.FACTIONS[custodian]?.short)}</strong> (holds C3).`);
      } else if (negKeys.includes(custodian)) {
        setback += 1;
        notes.push(`<strong>Custodian of Mecatol:</strong> +1 Setback die (opposing <strong>${esc(D.FACTIONS[custodian]?.short)}</strong> holds C3).`);
      }
      if (r3.alliedBoost > 0 && posKeys.includes('allied')) {
        boost += 1;
        notes.push(`<strong>Xxcha Space Cannon (R3, Allied):</strong> +1 Boost die in ${esc(regionId)}.`);
      } else if (r3.alliedBoost > 0 && negKeys.includes('allied')) {
        setback += 1;
        notes.push(`<strong>Xxcha Space Cannon (R3, Allied):</strong> +1 Setback die (opposing Allied).`);
      }
      if (r3.mahactSetback > 0 && posKeys.includes('mahact')) {
        setback += 1;
        notes.push(`<strong>Xxcha Space Cannon (R3, Mahact):</strong> +1 Setback die in ${esc(regionId)}.`);
      } else if (r3.mahactSetback > 0 && negKeys.includes('mahact')) {
        boost += 1;
        notes.push(`<strong>Xxcha Space Cannon (R3, Mahact):</strong> +1 Boost die (opposing Mahact Setback).`);
      }
      const posSb = posKeys.reduce((s, k) => s + (Number(c.setbacks?.[k]) || 0), 0);
      const negSb = negKeys.reduce((s, k) => s + (Number(c.setbacks?.[k]) || 0), 0);
      if (posSb > 0) {
        setback += posSb;
        notes.push(`<strong>Arrival / WH / Upgrade Setback:</strong> +${posSb} Black Setback die${posSb === 1 ? '' : 's'} for <strong>${posKeys.map(k => esc(D.FACTIONS[k]?.short)).join('/')}</strong>.`);
      }
      if (negSb > 0) {
        boost += negSb;
        notes.push(`<strong>Opposing Arrival / WH / Upgrade Setback:</strong> +${negSb} Blue Boost die${negSb === 1 ? '' : 's'} (representing Setback on <strong>${negKeys.map(k => esc(D.FACTIONS[k]?.short)).join('/')}</strong>).`);
      }
      if (applyAlliedMods && posKeys.includes('allied')) {
        boost += mod.alliedBoost + Math.max(0, mod.enemySetback - mod.enemySetbackRemove);
        setback = Math.max(0, setback + mod.alliedSetback - mod.alliedSetbackRemove) + mod.enemyBoost;
        mod.notes.forEach(n => notes.push(esc(n)));
      }
      [...posKeys, ...negKeys].forEach(k => {
        if (c.neuroglaive[k]?.active) {
          notes.push(`<strong>🗡 Neuroglaive:</strong> -1 Size applied to <strong>${esc(D.FACTIONS[k]?.short)}</strong>.`);
        } else if (c.neuroglaive[k]?.canceled) {
          notes.push(`<strong>🗡 Neuroglaive Canceled:</strong> T'Elsa or Naalu Collective protects <strong>${esc(D.FACTIONS[k]?.short)}</strong>.`);
        }
      });
      return { boost, setback, note: notes.join('<br/>') };
    };

    const sidesCount = [c.hasAllied, c.hasMahact, c.hasVuil].filter(Boolean).length;
    if (sidesCount < 2) {
      const posPool = buildSidePool(c.alliedPoolInput, true, true);
      const negPool = buildSidePool([...c.mahactPoolInput, ...c.vuilPoolInputNg], false, true);
      const cb = sideModifiersFor(['allied'], ['mahact', 'vuilraith'], true);
      openGenesysDiceRollerModal({
        title: `Mass Combat — ${regLabel}`,
        contextLabel: `${regLabel} — Mass Combat`,
        noteHtml: `Fewer than 2 opposing factions currently have active forces in <strong>${esc(regLabel)}</strong>. Loaded available dice so you can adjust manually.${cb.note ? `<br/>${cb.note}` : ''}${mcRemAllHtml ? `<div style="margin-top:6px;">${mcRemAllHtml}</div>` : ''}`,
        initialDice: {
          proficiency: posPool.yellow,
          ability: posPool.green,
          challenge: negPool.yellow,
          difficulty: negPool.green,
          boost: cb.boost,
          setback: cb.setback
        },
        initialManual: { s: mod.manualSuccess, f: mod.manualFailure },
        oneLastPushPcs,
        isMassCombat: true,
        onLiveUpdate: liveHooks?.onRollerUpdate || null,
        onCombatNote: note => rollerNotes.push(note),
        onCancel
      });
      return;
    }

    // 3-WAY BATTLE: First Mahact vs Vuil'raith, then Allied vs Combined (Mahact + Vuil'raith)
    if (c.hasAllied && c.hasMahact && c.hasVuil) {
      const mPool = buildSidePool(c.mahactPoolInput, false, false);
      const vPool = buildSidePool(c.vuilPoolInputNg, false, false);
      const cb1 = sideModifiersFor(['mahact'], ['vuilraith'], false);

      openGenesysDiceRollerModal({
        title: `Mass Combat (Step 1/2) — ${regLabel}: Mahact vs Vuil'raith`,
        contextLabel: `${regLabel} — Battle 1: Mahact vs Vuil'raith`,
        noteHtml: `<strong>3-Way Region:</strong> First resolve <strong>Mahact</strong> (Yellow/Green roller) vs <strong>Vuil'raith</strong> (Red/Purple). Next you'll roll Allied vs their combined force, then adjust casualties from <em>both</em> battles combined.${cb1.note ? `<br/>${cb1.note}` : ''}${mcRemEnemyHtml ? `<div style="margin-top:6px;">${mcRemEnemyHtml}</div>` : ''}`,
        initialDice: {
          proficiency: mPool.yellow,
          ability: mPool.green,
          challenge: vPool.yellow,
          difficulty: vPool.green,
          boost: cb1.boost,
          setback: cb1.setback
        },
        applyButtonLabel: 'Next: Allied vs Combined →',
        isMassCombat: true,
        onLiveUpdate: liveHooks?.onRollerUpdate || null,
        onCombatNote: note => rollerNotes.push(note),
        onCancel,
        onApplyResult: res1 => {
          const loss1 = calcSideLosses(res1.netSuccess);
          const aPool = buildSidePool(c.alliedPoolInput, true, true);
          const combPool = buildSidePool([...c.mahactPoolInput, ...c.vuilPoolInputNg], false, true);
          const cb2 = sideModifiersFor(['allied'], ['mahact', 'vuilraith'], true);

          openGenesysDiceRollerModal({
            title: `Mass Combat (Step 2/2) — ${regLabel}: Allied vs Combined Enemy`,
            contextLabel: `${regLabel} — Battle 2: Allied vs Mahact + Vuil'raith`,
            noteHtml: `<strong>Mechanical Simplification:</strong> Mahact &amp; Vuil'raith are <em>not</em> allied, but their dice are combined here against Allied. After rolling, you'll be prompted to apply combined casualties from <strong>both</strong> battles.${cb2.note ? `<br/>${cb2.note}` : ''}${mcRemAllHtml ? `<div style="margin-top:6px;">${mcRemAllHtml}</div>` : ''}`,
            initialDice: {
              proficiency: aPool.yellow,
              ability: aPool.green,
              challenge: combPool.yellow,
              difficulty: combPool.green,
              boost: cb2.boost,
              setback: cb2.setback
            },
            initialManual: { s: mod.manualSuccess, f: mod.manualFailure },
            oneLastPushPcs,
            applyButtonLabel: 'Review Combined Losses →',
            isMassCombat: true,
            onLiveUpdate: liveHooks?.onRollerUpdate || null,
            onCombatNote: note => rollerNotes.push(note),
            onCancel,
            onApplyResult: res2 => {
              const loss2 = calcSideLosses(res2.netSuccess);
              const suggested = {
                allied: loss2.attackerLoss,
                mahact: loss1.attackerLoss + loss2.defenderLoss,
                vuilraith: loss1.defenderLoss + loss2.defenderLoss
              };
              const lines = [
                `Battle 1 (Mahact vs Vuil'raith): Net <strong>${res1.netSuccess >= 0 ? `+${res1.netSuccess}` : res1.netSuccess}</strong> → Mahact -${loss1.attackerLoss}, Vuil'raith -${loss1.defenderLoss}`,
                `Battle 2 (Allied vs Combined): Net <strong>${res2.netSuccess >= 0 ? `+${res2.netSuccess}` : res2.netSuccess}</strong> → Allied -${loss2.attackerLoss}, Combined Enemy -${loss2.defenderLoss} each`
              ];
              const checklist = buildSpendChecklist([
                { labelPrefix: 'B1', res: res1 },
                { labelPrefix: 'B2', res: res2 }
              ]);
              const preventSuggestions = [
                ...buildPreventSuggestions('mahact', 'vuilraith', res1, 'b1-'),
                ...buildPreventSuggestions('allied', 'mahact', res2, 'b2-')
              ];
              const capSug = res2.succeeded ? buildRegionCaptureSuggestion(regionId, 'allied', res2, true) : null;

              openFleetLossModal({
                regionId,
                summaryLines: lines,
                baseSuggestedByFaction: suggested,
                battleResults: { res1, res2, winner: res2.succeeded ? 'allied' : (res1.succeeded ? 'mahact' : 'vuilraith'), netSuccess: res2.netSuccess },
                spendChecklist: checklist,
                suggestions: preventSuggestions,
                captureSuggestion: capSug,
                combatNotes: rollerNotes,
                onLiveUpdate: liveHooks?.onLossUpdate || null,
                onDone,
                onCancel
              });
            }
          });
        }
      });
      return;
    }

    // 2-WAY BATTLE
    const attackerKey = c.hasAllied ? 'allied' : 'mahact';
    const defenderKey = c.hasAllied ? (c.hasMahact ? 'mahact' : 'vuilraith') : 'vuilraith';
    const useAlliedMods = attackerKey === 'allied';
    const attPool = buildSidePool(attackerKey === 'allied' ? c.alliedPoolInput : c.mahactPoolInput, useAlliedMods, useAlliedMods);
    const defPool = buildSidePool(defenderKey === 'mahact' ? c.mahactPoolInput : c.vuilPoolInputNg, false, useAlliedMods);
    const cb = sideModifiersFor([attackerKey], [defenderKey], useAlliedMods);
    const remHtml = useAlliedMods ? mcRemAllHtml : mcRemEnemyHtml;

    openGenesysDiceRollerModal({
      title: `Mass Combat — ${regLabel}: ${D.FACTIONS[attackerKey].short} vs ${D.FACTIONS[defenderKey].short}`,
      contextLabel: `${regLabel} — ${D.FACTIONS[attackerKey].short} vs ${D.FACTIONS[defenderKey].short}`,
      noteHtml: `${cb.note || ''}${remHtml ? `<div style="margin-top:6px;">${remHtml}</div>` : ''}`,
      initialDice: {
        proficiency: attPool.yellow,
        ability: attPool.green,
        challenge: defPool.yellow,
        difficulty: defPool.green,
        boost: cb.boost,
        setback: cb.setback
      },
      initialManual: useAlliedMods ? { s: mod.manualSuccess, f: mod.manualFailure } : {},
      oneLastPushPcs: useAlliedMods ? oneLastPushPcs : [],
      applyButtonLabel: 'Review Losses →',
      isMassCombat: true,
      onLiveUpdate: liveHooks?.onRollerUpdate || null,
      onCombatNote: note => rollerNotes.push(note),
      onCancel,
      onApplyResult: res => {
        const losses = calcSideLosses(res.netSuccess);
        const suggested = {
          [attackerKey]: losses.attackerLoss,
          [defenderKey]: losses.defenderLoss
        };
        const winner = res.succeeded ? attackerKey : defenderKey;
        const lines = [
          `${D.FACTIONS[attackerKey].short} vs ${D.FACTIONS[defenderKey].short}: Net <strong>${res.netSuccess >= 0 ? `+${res.netSuccess}` : res.netSuccess}</strong> → Winner: <strong>${D.FACTIONS[winner].short}</strong>`
        ];
        const checklist = buildSpendChecklist([{ labelPrefix: '', res }]);
        const preventSuggestions = buildPreventSuggestions(attackerKey, defenderKey, res, '');
        const capSug = buildRegionCaptureSuggestion(regionId, winner, res, res.succeeded);

        openFleetLossModal({
          regionId,
          summaryLines: lines,
          baseSuggestedByFaction: suggested,
          battleResults: { res, winner, netSuccess: res.netSuccess },
          spendChecklist: checklist,
          suggestions: preventSuggestions,
          captureSuggestion: capSug,
          combatNotes: rollerNotes,
          onLiveUpdate: liveHooks?.onLossUpdate || null,
          onDone,
          onCancel
        });
      }
    });
  }

  // ===== R4 NEUROGLAIVE & R6 WORMHOLE GENERATOR MODALS =====
  function openPlaceNeuroglaiveModal(ownerFaction) {
    ensureAbilityState();
    const facLabel = D.FACTIONS[ownerFaction]?.short || ownerFaction;
    const opts = state.sectors.map(s => `<option value="${esc(s.id)}">${esc(s.id)} — ${esc(s.regionId)} (${esc(D.FACTIONS[s.controller]?.short)})</option>`).join('');
    openModal({
      title: `Place Neuroglaive Token (${facLabel})`,
      bodyHtml: `
        <div class="info-callout">
          <span>Spend <strong>1 Story Point</strong> to place a <strong>${esc(facLabel)} Neuroglaive</strong> token on a sector.</span>
          <span class="muted" style="font-size:10.5px;">Each time an enemy fleet conducts Mass Combat in that region or moves into the sector, its Size is reduced by 1.${ownerFaction === 'mahact' ? " Canceled if T'Elsa or the Naalu Collective fleet is present or moving into the sector." : ''}</span>
        </div>
        <div class="form-field">
          <label class="form-label" for="ng-sector-sel">Target Sector</label>
          <select id="ng-sector-sel" class="form-select">${opts}</select>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="ng-place-confirm">Place Token</button>
      `,
      onMount: () => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('ng-place-confirm').addEventListener('click', () => {
          if (!spendStoryPoint(ownerFaction, 'Neuroglaive (R4)')) return;
          const sid = el('ng-sector-sel').value;
          state.neuroglaiveTokens.push({
            id: `ng-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            owner: ownerFaction,
            sectorId: sid,
            placedDay: state.meta.currentDay
          });
          state.abilityUses[`R4:${ownerFaction}`] = Number(state.abilityUses[`R4:${ownerFaction}`] || 0) + 1;
          addLog(`NEUROGLAIVE (${facLabel}): Placed token on sector ${sid} (Day ${state.meta.currentDay}).`);
          toast(`Neuroglaive token placed on ${sid}!`, 'gold');
          saveState();
          closeModal();
          renderAll();
        });
      }
    });
  }

  function openNeuroglaiveSkullduggeryModal(tokenId) {
    ensureAbilityState();
    const tok = state.neuroglaiveTokens.find(t => t.id === tokenId);
    if (!tok) return;
    const ownerShort = D.FACTIONS[tok.owner]?.short || tok.owner;
    const sec = getSector(tok.sectorId);
    const regLbl = sec ? formatRegionLabel(sec.regionId) : '';
    const enemyFaction = tok.owner === 'allied' ? 'mahact' : 'allied';
    const enemyFleets = state.fleets.filter(f => f.faction === enemyFaction && f.sector === tok.sectorId && !getTransitForFleet(f.id));
    openGenesysDiceRollerModal({
      title: `Neuroglaive Skullduggery Check — ${tok.sectorId}${regLbl ? ` · ${regLbl}` : ''}`,
      contextLabel: `Clear ${ownerShort} Neuroglaive — ${tok.sectorId}${regLbl ? ` (${regLbl})` : ''}`,
      noteHtml: `<strong>4 Difficulty Skullduggery Check:</strong> Enemy spends 1 Story Point using a fleet in <strong>${esc(tok.sectorId)}</strong> to remove the Neuroglaive token. <em>Vuil'raith cannot attempt Skullduggery.</em>${enemyFleets.length ? `<br/>Eligible fleet(s) in sector: <strong>${enemyFleets.map(f => esc(f.name)).join(', ')}</strong>.` : `<br/><span style="color:#FCD34D;">Note: No non-Vuil'raith enemy fleet currently stationed in ${esc(tok.sectorId)} — GM may still adjust pool and roll.</span>`}<br/>Enter the enemy's dice pool above against the 4 Difficulty (Purple) dice, then click <strong>Roll Pool</strong>.`,
      initialDice: {
        proficiency: 0,
        ability: 0,
        boost: 0,
        challenge: 0,
        difficulty: 4,
        setback: 0
      },
      applyButtonLabel: 'Apply Check Result',
      onApplyResult: res => {
        const where = `${tok.sectorId}${regLbl ? ` · ${regLbl}` : ''}`;
        if (res.succeeded) {
          state.neuroglaiveTokens = state.neuroglaiveTokens.filter(t => t.id !== tokenId);
          addLog(`NEUROGLAIVE CLEARED (${where}): Successful 4-Difficulty Skullduggery check removed ${ownerShort} token.`);
          toast(`Success! Neuroglaive token removed from ${tok.sectorId}.`, 'cyan');
          postToRpgsChat(`🗡 **Neuroglaive Cleared (${where}):** Successful 4-Difficulty Skullduggery check removed the ${ownerShort} Neuroglaive token.`, { label: 'Neuroglaive Skullduggery', isAuto: true });
        } else {
          addLog(`NEUROGLAIVE RESISTED (${where}): Failed 4-Difficulty Skullduggery check (${ownerShort} token remains).`);
          toast(`Failed — Neuroglaive token remains on ${tok.sectorId}.`, 'warn');
          postToRpgsChat(`🛡 **Neuroglaive Resisted (${where}):** Failed 4-Difficulty Skullduggery check — ${ownerShort} Neuroglaive token remains.`, { label: 'Neuroglaive Skullduggery', isAuto: true });
        }
        saveState();
        closeModal();
        renderAll();
      }
    });
  }

  function placeGeneratedWormhole(ownerFaction, whType, sid) {
    ensureAbilityState();
    const owner = ownerFaction === 'mahact' ? 'mahact' : 'allied';
    const type = whType === 'beta' ? 'beta' : 'alpha';
    if (!isRegionUnlockedBy('R6', owner)) {
      toast('Wormhole Generator (R6) is locked.', 'warn');
      return false;
    }
    if (!sid || !getSector(sid)) return false;
    const facLabel = D.FACTIONS[owner]?.short || owner;
    const sym = type === 'alpha' ? 'α ALPHA' : 'β BETA';
    const current = state.generatedWormholes[owner]?.[type] || null;
    if (current === sid) {
      toast(`Generated ${sym} wormhole is already on ${sid}.`, 'cyan');
      return false;
    }
    if (!spendStoryPoint(owner, 'Wormhole Generator (R6)')) return false;
    state.generatedWormholes[owner][type] = sid;
    state.abilityUses[`R6:${owner}`] = Number(state.abilityUses[`R6:${owner}`] || 0) + 1;
    addLog(`WORMHOLE GENERATOR (R6, ${facLabel}): ${current ? `Moved ${sym} from ${current} to ${sid}` : `Placed ${sym} on ${sid}`}.`);
    toast(`Generated ${sym} ${current ? 'moved' : 'placed'} on ${sid}!`, 'gold');
    saveState();
    renderAll();
    return true;
  }

  function openPlaceWormholeModal(ownerFaction, whType) {
    ensureAbilityState();
    const facLabel = D.FACTIONS[ownerFaction]?.short || ownerFaction;
    const sym = whType === 'alpha' ? 'α ALPHA' : 'β BETA';
    const current = state.generatedWormholes[ownerFaction]?.[whType] || null;
    const opts = state.sectors.map(s => `<option value="${esc(s.id)}" ${s.id === current ? 'selected' : ''}>${esc(s.id)} — ${esc(s.regionId)}${s.wormhole ? ` (natural ${s.wormhole})` : ''}</option>`).join('');
    openModal({
      title: `Wormhole Generator — Place ${sym} (${facLabel})`,
      bodyHtml: `
        <div class="info-callout">
          <span>Spend <strong>1 Story Point</strong> to place a generated <strong>${sym}</strong> wormhole in any sector.</span>
          <span class="muted" style="font-size:10.5px;">${current ? `Currently placed on <strong>${esc(current)}</strong> — placing it elsewhere will <strong>move</strong> the existing token.` : 'Marked with a dashed ★ pill on the map to distinguish it from natural wormholes.'}</span>
        </div>
        <div class="form-field">
          <label class="form-label" for="whgen-sector-sel">Target Sector</label>
          <select id="whgen-sector-sel" class="form-select">${opts}</select>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-gold" id="whgen-confirm">${current ? `Move ${sym}` : `Place ${sym}`}</button>
      `,
      onMount: () => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('whgen-confirm').addEventListener('click', () => {
          const sid = el('whgen-sector-sel').value;
          if (placeGeneratedWormhole(ownerFaction, whType, sid)) {
            closeModal();
          }
        });
      }
    });
  }

  // ===== MODAL 12: END-OF-PHASE (20-DAY) WALKTHROUGH WIZARD =====
  function getNeighboringRegionSectors(regionId) {
    const reg = getRegion(regionId);
    if (!reg) return [];
    const inside = new Set(reg.sectors);
    const neighbors = new Set();
    reg.sectors.forEach(sid => {
      state.sectors.forEach(s => {
        if (!inside.has(s.id) && D.directHexDistance(sid, s.id) === 1) {
          neighbors.add(s.id);
        }
      });
    });
    return [...neighbors].sort();
  }

  function openPhaseResolutionWizard(phaseNum) {
    const activeCrises = getActiveCrises();
    if (activeCrises.length > 0) {
      const listHtml = activeCrises.map(cp => {
        const reg = getRegion(cp.regionId);
        return `<li><strong>${esc(cp.regionId)} — ${esc(reg?.name || cp.regionName)}</strong> (initiated S${cp.session} · P${cp.phaseNum})</li>`;
      }).join('');
      openModal({
        title: '⚡ Crisis Point Must Be Resolved First',
        bodyHtml: `
          <div class="crisis-trigger-card active">
            <div class="crisis-trigger-kicker">PHASE RESOLUTION BLOCKED</div>
            <p style="font-size:11.5px;color:#FEF3C7;margin:6px 0;">
              The next Mass Combat phase cannot be resolved until the GM resolves all active Crisis Points in the <strong>Crisis Point Panel</strong>:
            </p>
            <ul style="margin:4px 0 0 18px;font-size:11.5px;color:#FDE68A;">${listHtml}</ul>
          </div>
        `,
        footerHtml: `<button type="button" class="btn btn-gold" id="modal-cancel">Go to Crisis Panel</button>`,
        onMount: () => {
          el('modal-cancel').addEventListener('click', () => {
            closeModal();
            const p = el('crisis-panel');
            if (p) p.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
        }
      });
      return;
    }

    const pNum = phaseNum || state.pendingPhase || getPhaseInfo(state.meta.currentDay, state.meta).phaseNum;

    // Build queue of steps: Contested regions first, then Unopposed regions
    const steps = [];
    state.regions.forEach(r => {
      const c = getRegionCombatants(r.id);
      const activeSides = [c.hasAllied && 'allied', c.hasMahact && 'mahact', c.hasVuil && 'vuilraith'].filter(Boolean);
      const ctrlSides = [...new Set(r.sectors.map(sid => getSector(sid)?.controller).filter(x => x && x !== 'independent'))];

      if (activeSides.length >= 2) {
        steps.push({
          type: 'contested',
          regionId: r.id,
          sides: activeSides,
          done: false,
          combatRolled: false,
          summaryLines: [],
          lastResultBadges: '',
          spendChecklist: [],
          spentTriumphForCapture: false,
          captureSuggestion: null,
          crisisPoint: false,
          crisisInitiatedBy: null,
          lastWinner: activeSides[0]
        });
      } else if (activeSides.length === 1 && (activeSides[0] === 'mahact' || activeSides[0] === 'vuilraith')) {
        steps.push({ type: 'unopposed', regionId: r.id, faction: activeSides[0], done: false });
      } else if (activeSides.length === 0 && ctrlSides.length === 1 && (ctrlSides[0] === 'mahact' || ctrlSides[0] === 'vuilraith')) {
        steps.push({ type: 'unopposed', regionId: r.id, faction: ctrlSides[0], done: false });
      }
    });

    if (steps.length === 0) {
      state.pendingPhase = null;
      saveState();
      renderBanner();
      promptAdvanceSessionAfterPhase(pNum);
      return;
    }

    let stepIdx = 0;
    const stepSummaries = [];
    let selectedSectors = new Set();
    let confirmSkipRoll = false;
    let confirmCancelPhase = false;
    let confirmPwCrisis = false;
    let confirmSeizeMoment = false;
    let pendingPwCrisisBy = null;
    let pendingPwCrisisCritType = null;
    let conditionsOpen = false;
    const prePhaseBackup = clone({
      sectors: state.sectors,
      regions: state.regions,
      fleets: state.fleets,
      transits: state.transits,
      pcs: state.pcs,
      nemeses: state.nemeses || [],
      initiative: state.initiative || null,
      characterAbilities: state.characterAbilities || [],
      talentUses: state.talentUses || {},
      regionCombatMods: state.regionCombatMods || {},
      vuilraithMaxAmalgamation: Math.max(1, Math.min(5, Number(state.vuilraithMaxAmalgamation) || 5)),
      abilityUses: state.abilityUses,
      vuilraithForceNames: state.vuilraithForceNames || {},
      storyPoints: state.storyPoints || ['player', 'gm', 'gm', 'gm', 'gm'],
      crisisPoints: state.crisisPoints || [],
      travelLogLen: state.travelLog.length
    });

    function emitWizardLive(stage = 'wizard', extra = {}) {
      if (!hasGmAuthority() || !window.BELLUM_SYNC) return;
      const cur = steps[stepIdx];
      const reg = cur ? getRegion(cur.regionId) : null;
      if (!cur || !reg) return;
      const c = getRegionCombatants(reg.id);
      const custodian = getSector('C3')?.controller || 'independent';
      const r3 = getR3SpaceCannonModifiers(reg.id);
      const mod = computeRegionCombatModifiers(reg.id);
      const modObj = ensureRegionCombatMod(reg.id);
      const pTemp = modObj.phaseTemp;
      const pools = [];
      if (c.hasAllied) {
        const pBase = D.computeDicePool(c.alliedPoolInput);
        const pEff = applyEffectiveQualityToPool(pBase, mod.alliedQOverride, mod.alliedQDelta);
        const pUp = D.applyUpgradesAndDowngrades(pEff.yellow, pEff.green, mod.alliedUpgrade, mod.alliedDowngrade);
        const boost = (custodian === 'allied' ? 1 : 0) + r3.alliedBoost + mod.alliedBoost;
        const setback = Math.max(0, (Number(c.setbacks?.allied) || 0) + mod.alliedSetback - mod.alliedSetbackRemove);
        const tags = [];
        if (custodian === 'allied') tags.push({ cls: 'boost', text: 'Custodian +1 BL' });
        if (r3.alliedBoost > 0) tags.push({ cls: 'boost', text: 'Space Cannon +1 BL' });
        if (c.neuroglaive.allied.active) tags.push({ cls: 'setback', text: 'Neuroglaive -1 SZ' });
        if (mod.manualSuccess > 0) tags.push({ cls: 'boost', text: `+${mod.manualSuccess}S` });
        pools.push({ faction: 'allied', label: 'Allied Forces', isEnemy: false, combinedSize: pEff.combinedSize, weightedAvgQuality: pEff.weightedAvgQuality, yellow: pUp.yellow, green: pUp.green, boost, setback, fleetsSummary: c.allied.map(f => `${f.name} (${f.size})`).join(', '), tags });
      }
      if (c.hasMahact) {
        const pBase = D.computeDicePool(c.mahactPoolInput);
        const pEff = applyEffectiveQualityToPool(pBase, mod.enemyQOverride, mod.enemyQDelta);
        const pUp = D.applyUpgradesAndDowngrades(pEff.yellow, pEff.green, mod.enemyUpgrade, mod.enemyDowngrade);
        const boost = mod.enemyBoost;
        const setback = Math.max(0, (Number(c.setbacks?.mahact) || 0) + (custodian === 'mahact' ? 1 : 0) + r3.mahactSetback + mod.enemySetback - mod.enemySetbackRemove);
        const tags = [];
        if (custodian === 'mahact') tags.push({ cls: 'setback', text: 'Custodian +1 B' });
        if (r3.mahactSetback > 0) tags.push({ cls: 'setback', text: 'Space Cannon +1 B' });
        if (c.neuroglaive.mahact.active) tags.push({ cls: 'setback', text: 'Neuroglaive -1 SZ' });
        if (mod.manualFailure > 0) tags.push({ cls: 'setback', text: `+${mod.manualFailure}F` });
        pools.push({ faction: 'mahact', label: 'Mahact Alliance', isEnemy: true, combinedSize: pEff.combinedSize, weightedAvgQuality: pEff.weightedAvgQuality, yellow: pUp.yellow, green: pUp.green, boost, setback, fleetsSummary: c.mahact.map(f => `${f.name} (${f.size})`).join(', '), tags });
      }
      if (c.hasVuil) {
        const pBase = D.computeDicePool(c.vuilPoolInputNg);
        const pEff = applyEffectiveQualityToPool(pBase, mod.enemyQOverride, mod.enemyQDelta);
        const pUp = D.applyUpgradesAndDowngrades(pEff.yellow, pEff.green, mod.enemyUpgrade, mod.enemyDowngrade);
        const boost = mod.enemyBoost;
        const setback = Math.max(0, (Number(c.setbacks?.vuilraith) || 0) + (custodian === 'vuilraith' ? 1 : 0) + mod.enemySetback - mod.enemySetbackRemove);
        const tags = [];
        if (custodian === 'vuilraith') tags.push({ cls: 'setback', text: 'Custodian +1 B' });
        if (c.neuroglaive.vuilraith.active) tags.push({ cls: 'setback', text: 'Neuroglaive -1 SZ' });
        pools.push({ faction: 'vuilraith', label: "Vuil'raith Cabal", isEnemy: true, combinedSize: pEff.combinedSize, weightedAvgQuality: pEff.weightedAvgQuality, yellow: pUp.yellow, green: pUp.green, boost, setback, fleetsSummary: c.vuilPoolInput.map(f => `${f.name} (${f.size})`).join(', '), tags });
      }

      const condLabels = [];
      (pTemp.conditionsBoost || []).forEach(id => {
        const def = (D.MASS_COMBAT_CONDITIONS?.boost || []).find(x => x.id === id);
        if (def) condLabels.push({ cls: 'boost', label: `+BL: ${def.label}` });
      });
      (pTemp.conditionsSetback || []).forEach(id => {
        const def = (D.MASS_COMBAT_CONDITIONS?.setback || []).find(x => x.id === id);
        if (def) condLabels.push({ cls: 'setback', label: `+B: ${def.label}` });
      });

      const regPcs = getCharsInRegion(reg.id, { includePcs: true, includeNemeses: false });
      const visibleNems = getCharsInRegion(reg.id, { includePcs: false, includeNemeses: true, respectFog: true });
      const hiddenNemNames = new Set(getCharsInRegion(reg.id, { includePcs: false, includeNemeses: true, respectFog: false }).filter(n => n.hiddenFromPlayers).map(n => n.name));
      const enemyLeadSafe = pTemp.enemyLeadBy && hiddenNemNames.has(pTemp.enemyLeadBy) ? 'Hidden Enemy Commander' : pTemp.enemyLeadBy;

      const payload = {
        active: true,
        phaseNum: pNum,
        stage,
        stepIdx,
        stepType: cur.type,
        regionId: reg.id,
        regionName: reg.name,
        regionSectors: [...reg.sectors],
        selectedSectors: [...selectedSectors],
        winner: cur.type === 'contested' ? (cur.lastWinner || cur.sides?.[0] || 'allied') : cur.faction,
        stepsSummary: steps.map((st, i) => ({
          regionId: st.regionId,
          type: st.type,
          active: i === stepIdx,
          done: Boolean(st.done),
          crisisPoint: Boolean(st.crisisPoint),
          spentTriumphForCapture: Boolean(st.spentTriumphForCapture)
        })),
        pools,
        conditions: condLabels,
        carryover: (modObj.carryover || []).filter(e => Number(e.forPhase) === pNum).map(e => e.label || e.kind),
        pcs: regPcs.map(p => ({ id: p.id, name: p.name, leadershipRanks: Number(p.leadershipRanks) || 0, leading: pTemp.alliedLeadBy === p.name })),
        visibleNems: visibleNems.map(n => ({ id: n.id, name: n.name, leadershipRanks: Number(n.leadershipRanks) || 0, leading: enemyLeadSafe === n.name })),
        summaryLines: cur.summaryLines || [],
        lastResultBadges: cur.lastResultBadges || '',
        spendChecklist: clone(cur.spendChecklist || []),
        captureSuggestion: cur.captureSuggestion ? clone(cur.captureSuggestion) : null,
        spentTriumphForCapture: Boolean(cur.spentTriumphForCapture),
        crisisPoint: Boolean(cur.crisisPoint),
        crisisInitiatedBy: cur.crisisInitiatedBy || null,
        seizeMomentUsed: Boolean(cur.seizeMomentUsed),
        ...extra
      };
      broadcastLiveResolution(payload);
    }

    function executeCancelPhase() {
      state.sectors = clone(prePhaseBackup.sectors);
      state.regions = clone(prePhaseBackup.regions);
      state.fleets = clone(prePhaseBackup.fleets);
      state.transits = clone(prePhaseBackup.transits);
      state.pcs = clone(prePhaseBackup.pcs);
      state.nemeses = clone(prePhaseBackup.nemeses || []);
      if (prePhaseBackup.initiative) state.initiative = clone(prePhaseBackup.initiative);
      state.characterAbilities = clone(prePhaseBackup.characterAbilities || []);
      state.talentUses = clone(prePhaseBackup.talentUses || {});
      state.regionCombatMods = clone(prePhaseBackup.regionCombatMods || {});
      state.vuilraithMaxAmalgamation = Math.max(1, Math.min(5, Number(prePhaseBackup.vuilraithMaxAmalgamation) || 5));
      state.abilityUses = clone(prePhaseBackup.abilityUses);
      state.vuilraithForceNames = clone(prePhaseBackup.vuilraithForceNames || {});
      state.storyPoints = clone(prePhaseBackup.storyPoints || ['player', 'gm', 'gm', 'gm', 'gm']);
      state.crisisPoints = clone(prePhaseBackup.crisisPoints || []);
      state.pendingPhase = null;
      state.travelLog = state.travelLog.slice(0, prePhaseBackup.travelLogLen);
      highlightedRegionSectors = new Set();
      highlightedSectors = new Set();
      hoveredSectorId = null;
      broadcastLiveResolution(null);
      saveState();
      renderAll();
      closeModal();
      toast(`Phase ${pNum} resolution cancelled — all changes undone.`, 'warn');
    }

    function cancelEntirePhase() {
      confirmSkipRoll = false;
      confirmSeizeMoment = false;
      confirmCancelPhase = true;
      renderStep();
      const warnEl = document.querySelector('#pw-cancel-warn');
      if (warnEl) warnEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function syncHighlights() {
      const cur = steps[stepIdx];
      const reg = cur ? getRegion(cur.regionId) : null;
      highlightedRegionSectors = new Set(reg ? reg.sectors : []);
      highlightedSectors = new Set(selectedSectors);
      renderHexMap();
    }

    function bindSectorPillHighlights(body) {
      body.querySelectorAll('[data-pw-sec]').forEach(b => {
        const sid = b.dataset.pwSec;
        b.addEventListener('click', () => {
          if (selectedSectors.has(sid)) selectedSectors.delete(sid);
          else selectedSectors.add(sid);
          b.classList.toggle('selected', selectedSectors.has(sid));
          syncHighlights();
          emitWizardLive('wizard');
        });
        b.addEventListener('mouseenter', () => {
          hoveredSectorId = sid;
          renderHexMap();
        });
        b.addEventListener('mouseleave', () => {
          if (hoveredSectorId === sid) hoveredSectorId = null;
          renderHexMap();
        });
      });
    }

    function advanceFromStep(cur, winner) {
      let flippedIds = [];
      let unlocked = [];
      let devouredNow = false;
      if (cur.spentTriumphForCapture && !cur.captureLoggedInLoss && cur.captureSuggestion) {
        const capCritLbl = cur.captureSuggestion.spendType === 'de' ? 'Despair' : 'Triumph';
        const capMsg = cur.captureSuggestion.capturesRegion
          ? `Spent 1 ${capCritLbl} to capture an extra sector and claim all of ${formatRegionLabel(cur.regionId)}`
          : `Spent 1 ${capCritLbl} to capture an extra sector in ${formatRegionLabel(cur.regionId)}`;
        if (!Array.isArray(cur.spendLines)) cur.spendLines = [];
        cur.spendLines.push(capMsg);
        addLog(`${capMsg}.`);
      }
      if (cur.crisisPoint) {
        const reg = getRegion(cur.regionId);
        const cpList = ensureCrisisPoints();
        const pendingSecs = [...selectedSectors];
        let targetCp = cpList.find(cp => cp.status === 'active' && cp.regionId === cur.regionId);
        if (!targetCp) {
          targetCp = {
            id: `crisis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            regionId: cur.regionId,
            regionName: reg?.name || cur.regionId,
            initiatedBy: cur.crisisInitiatedBy || winner || 'allied',
            pendingSectors: pendingSecs,
            pendingWinner: winner || cur.lastWinner || 'allied',
            pendingOutcome: 'succeed_region',
            session: Number(state.meta.session) || 39,
            phaseNum: pNum,
            day: Number(state.meta.currentDay) || 150,
            description: '',
            status: 'active',
            winner: null,
            outcomeNote: '',
            createdAt: new Date().toISOString()
          };
          cpList.push(targetCp);
          postToRpgsChat(formatCrisisDeclaredMarkdown(targetCp), { label: `Crisis Point (${cur.regionId})`, isAuto: true });
        }
        const fbStr = pendingSecs.length ? ` (Fallback if failed: ${pendingSecs.join(', ')} → ${D.FACTIONS[winner]?.short || winner})` : '';
        addLog(`Phase ${pNum} in ${formatRegionLabel(cur.regionId)}: ⚡ CRISIS POINT declared by ${D.FACTIONS[cur.crisisInitiatedBy]?.short || cur.crisisInitiatedBy}. Territory control frozen until resolved.${fbStr}`);
      } else if (selectedSectors.size > 0) {
        flippedIds = [...selectedSectors];
        flippedIds.forEach(sid => {
          const s = getSector(sid);
          if (s) s.controller = winner;
        });
        if (winner === 'vuilraith') {
          flippedIds.forEach(sid => {
            if (checkAutoDevour(sid)) devouredNow = true;
          });
        } else {
          unlocked = checkAutoFleetUnlock(flippedIds) || [];
          if (winner === 'mahact') checkMahactNoFleetReminder(flippedIds);
        }
        addLog(`Phase ${pNum} ${cur.type === 'contested' ? 'conquest' : 'Unopposed Conquest'} in ${formatRegionLabel(cur.regionId)}: ${flippedIds.join(', ')} → ${D.FACTIONS[winner].short}.`);
      }
      stepSummaries.push({
        regionId: cur.regionId,
        type: cur.type,
        crisisPoint: Boolean(cur.crisisPoint),
        crisisInitiatedBy: cur.crisisInitiatedBy || null,
        winner,
        flippedIds: flippedIds.slice(),
        fleetChanges: Array.isArray(cur.fleetChanges) ? cur.fleetChanges.slice() : [],
        spendLines: Array.isArray(cur.spendLines) ? cur.spendLines.slice() : [],
        unlockedFleets: unlocked.map(u => `${u.fleet.name} (${D.FACTIONS[u.faction]?.short} @ ${u.fleet.sector})`),
        devoured: devouredNow
      });
      if (cur.type === 'contested') {
        resetRegionPhaseTemp(cur.regionId);
        consumeRegionCarryoverForPhase(cur.regionId, pNum);
      }
      cur.done = true;
      selectedSectors = new Set();
      confirmSkipRoll = false;
      confirmCancelPhase = false;
      confirmPwCrisis = false;
      confirmSeizeMoment = false;
      pendingPwCrisisBy = null;
      pendingPwCrisisCritType = null;
      if (stepIdx < steps.length - 1) {
        stepIdx++;
        renderStep();
      } else {
        state.pendingPhase = null;
        broadcastLiveResolution(null);
        saveState();
        renderAll();
        promptAdvanceSessionAfterPhase(pNum, stepSummaries);
      }
    }

    function renderStep() {
      const cur = steps[stepIdx];
      const reg = getRegion(cur.regionId);
      const stepBar = steps.map((st, i) => `
        <span class="phase-step-chip ${i === stepIdx ? 'active' : ''} ${st.done ? 'done' : ''} ${st.crisisPoint ? 'crisis' : ''}">
          ${esc(st.regionId)} · ${st.crisisPoint ? '⚡ Crisis' : (st.type === 'contested' ? 'Combat' : 'Unopposed')}${st.spentTriumphForCapture ? ' ★' : ''}
        </span>`).join('');

      if (cur.type === 'contested') {
        const modObj = ensureRegionCombatMod(reg.id);
        const pTemp = modObj.phaseTemp;
        const activeCarry = modObj.carryover.filter(e => Number(e.forPhase) === pNum);
        const regPcs = getCharsInRegion(reg.id, { includePcs: true, includeNemeses: false });
        const enemyNems = getCharsInRegion(reg.id, { includePcs: false, includeNemeses: true, respectFog: !isGM() });
        const allRegChars = [...regPcs, ...enemyNems];
        const seizePcs = regPcs.filter(p => charHasTalent(p, 'seize_the_moment'));
        const decapPcs = regPcs.filter(p => charHasTalent(p, 'battlefield_decapitation'));
        const activePcCount = getActivePcs().length;
        const nemRatioNote = enemyNems.length > Math.floor(activePcCount / 2);
        const condBoostSet = new Set(pTemp.conditionsBoost || []);
        const condSbSet = new Set(pTemp.conditionsSetback || []);
        const condCount = condBoostSet.size + condSbSet.size;
        const playerSp = getStoryPointCounts().player;
        const seizeAvailable = seizePcs.length > 0 && !Number(state.talentUses['seize_the_moment'] || 0) && !cur.crisisPoint;
        const alliedModActive = pTemp.alliedQualityOverride != null || pTemp.alliedBoost > 0 || pTemp.alliedSetbackRemove > 0 || pTemp.alliedSuccessBonus > 0 || pTemp.enemyQualityPenalty > 0;
        const enemyModActive = pTemp.enemyQualityOverride != null || pTemp.enemySetbackAdd > 0 || pTemp.enemyBoostRemove > 0 || pTemp.enemyFailureBonus > 0;

        syncHighlights();
        emitWizardLive('wizard');
        openModal({
          title: `Phase ${pNum} — ${formatRegionLabel(reg.id)}: Contested`,
          dockedRight: true,
          onRequestClose: cancelEntirePhase,
          bodyHtml: `
            <div class="phase-step-bar">${stepBar}</div>
            <div class="info-callout">
              <strong>${esc(reg.id)} — ${esc(reg.name)}</strong>
              <span class="muted" style="font-size:10px;">Region highlighted in blue on the map · Selected flip sectors in gold.</span>
            </div>

            ${seizeAvailable ? `
              <div class="crisis-trigger-card" id="pw-seize-card">
                <div class="flex-between wrap" style="gap:6px;">
                  <div>
                    <div class="crisis-trigger-kicker">⚡ SEIZE THE MOMENT (${esc(seizePcs.map(p => p.name).join(', '))})</div>
                    <div style="font-size:10.2px;color:#FEE2E2;margin-top:2px;">
                      Once per session, spend <strong>2 Player Story Points</strong> before rolling to immediately turn <strong>${esc(reg.id)}</strong> into an Allied-initiated <strong>Crisis Point</strong>.
                    </div>
                  </div>
                  <button type="button" class="btn btn-sm btn-crisis-initiate" id="pw-seize-btn" ${playerSp < 2 ? 'disabled title="Requires 2 Player Story Points"' : ''}>⚡ Seize the Moment (2 SP)${playerSp < 2 ? ` · ${playerSp}/2` : ''}</button>
                </div>
                ${confirmSeizeMoment ? `
                  <div class="unrolled-confirm-bar" id="pw-seize-confirm-bar" style="margin-top:6px;border-color:rgba(251,191,36,0.75);background:rgba(127,29,29,0.55);">
                    <strong style="color:#FEF08A;">Confirm Seize the Moment in ${esc(reg.id)}?</strong>
                    <span>Spends <strong>2 Player Story Points</strong> and marks <strong>${esc(reg.id)}</strong> as an Allied Crisis Point (once per session).</span>
                    <div class="flex-row">
                      <button type="button" class="btn btn-xs" id="pw-seize-cancel">Cancel</button>
                      <button type="button" class="btn btn-xs btn-crisis-initiate" id="pw-seize-confirm">Confirm &amp; Spend 2 SP</button>
                    </div>
                  </div>` : ''}
              </div>` : ''}

            ${renderAbilityRemindersHtml(allRegChars, 'mass_combat', 'Mass Combat Ability Reminders')}

            ${activeCarry.length > 0 ? `
              <div class="form-field">
                <label class="form-label" style="margin:0;">Active Phase ${pNum} Carryover Effects</label>
                <div class="pw-carryover-strip">
                  ${activeCarry.map(eff => `
                    <span class="phase-step-chip active" style="display:inline-flex;align-items:center;gap:4px;">
                      <span>${esc(eff.label || eff.kind)}</span>
                      <button type="button" class="btn btn-xs" style="padding:0 4px;font-size:8.5px;line-height:1.2;" data-pw-clear-carry="${esc(eff.id)}" title="Clear carryover effect">✕</button>
                    </span>`).join('')}
                </div>
              </div>` : ''}

            ${(regPcs.length > 0 || enemyNems.length > 0) ? `
              <div class="pw-char-panel">
                <div class="flex-between" style="margin-bottom:4px;">
                  <span class="form-label" style="margin:0;">Characters &amp; Actions in ${esc(reg.id)}</span>
                  <span class="muted" style="font-size:9px;">Updates dice pools below live</span>
                </div>
                <div class="pw-char-grid">
                  <div class="pw-char-col allied">
                    <div class="pw-char-col-title">Allied PCs (${regPcs.length})</div>
                    ${regPcs.length ? regPcs.map(p => {
                      const baseQ = Math.min(6, Math.max(0, Number(p.leadershipRanks) || 0));
                      const isLeading = pTemp.alliedLeadBy === p.name;
                      const leadQ = isLeading && pTemp.alliedQualityOverride != null ? pTemp.alliedQualityOverride : baseQ;
                      return `
                        <div class="pw-action-row">
                          <span class="pw-char-name">
                            <strong>${esc(p.name)}</strong>
                            <span class="pc-stat-tag">L${baseQ}</span>
                            ${p.criticalInjuries > 0 ? `<span class="nemesis-crit-pill" title="Critical Injuries">Crit ${p.criticalInjuries}</span>` : ''}
                          </span>
                          <div class="flex-row" style="gap:3px;">
                            <button type="button" class="btn btn-xs ${isLeading ? 'btn-gold' : ''}" data-pw-lead-allied="${esc(p.id)}" title="Leading the Fight: Replace Allied Quality with Leadership (${baseQ})">${isLeading ? `Lead Q${leadQ} ✓` : `Lead Q${baseQ}`}</button>
                            ${(isLeading || charHasTalent(p, 'fight_at_the_front')) ? `<button type="button" class="btn btn-xs ${isLeading && leadQ > baseQ ? 'btn-cyan' : ''}" data-pw-lead-allied-plus="${esc(p.id)}" title="Fight at the Front / bonus: +1 Quality (max 6)">+1</button>` : ''}
                          </div>
                        </div>`;
                    }).join('') : '<div class="muted" style="font-size:9.5px;">No PCs in region.</div>'}
                    ${regPcs.length ? `
                      <div class="flex-row wrap" style="gap:3px;margin-top:4px;padding-top:4px;border-top:1px solid rgba(148,163,184,0.18);">
                        <button type="button" class="btn btn-xs ${pTemp.alliedBoost > 0 ? 'btn-cyan' : ''}" data-pw-mod="alliedBoost">+1 Boost${pTemp.alliedBoost > 0 ? ` (${pTemp.alliedBoost})` : ''}</button>
                        <button type="button" class="btn btn-xs ${pTemp.alliedSetbackRemove > 0 ? 'btn-cyan' : ''}" data-pw-mod="alliedSetbackRemove">-1 SB${pTemp.alliedSetbackRemove > 0 ? ` (${pTemp.alliedSetbackRemove})` : ''}</button>
                        <button type="button" class="btn btn-xs ${pTemp.alliedSuccessBonus > 0 ? 'btn-gold' : ''}" data-pw-mod="alliedSuccessBonus">+1 Succ${pTemp.alliedSuccessBonus > 0 ? ` (${pTemp.alliedSuccessBonus})` : ''}</button>
                        ${alliedModActive ? `<button type="button" class="btn btn-xs" id="pw-reset-allied-mods" title="Reset Allied combat mods">Reset</button>` : ''}
                      </div>` : ''}
                    ${decapPcs.length > 0 ? `
                      <div class="flex-row wrap" style="gap:3px;margin-top:4px;padding-top:4px;border-top:1px solid rgba(251,191,36,0.22);">
                        <span class="muted" style="font-size:9px;font-weight:700;">⚔ Decap:</span>
                        <button type="button" class="btn btn-xs ${pTemp.enemyQualityPenalty === 1 ? 'btn-gold' : ''}" data-pw-decap-q="1">-1 En Q</button>
                        <button type="button" class="btn btn-xs ${pTemp.enemyQualityPenalty === 2 ? 'btn-gold' : ''}" data-pw-decap-q="2">-2 En Q</button>
                        ${enemyNems.length > 0 ? `
                          <select id="pw-decap-nem-sel" class="form-select" style="padding:1px 3px;font-size:9px;max-width:110px;">
                            ${enemyNems.map(n => `<option value="${esc(n.id)}">${esc(n.name)}</option>`).join('')}
                          </select>
                          <button type="button" class="btn btn-xs btn-danger" id="pw-decap-crit-btn">+1 Crit</button>
                          ${isGM() && isRpgsReady() && enemyNems.some(n => n.rpgsCharId) ? `<label class="rpgs-decap-push" title="Also add this Critical Injury directly to the linked Nemesis's RPG Sessions sheet"><input type="checkbox" id="pw-decap-push-rpgs" checked style="margin:0;" /><span>+ Push to RPGS</span></label>` : ''}` : ''}
                      </div>` : ''}
                  </div>
                  <div class="pw-char-col enemy">
                    <div class="pw-char-col-title">Enemy Nemeses (${enemyNems.length})</div>
                    ${nemRatioNote ? `<div class="muted" style="font-size:8.8px;color:#FCD34D;margin-bottom:3px;">⚠ &gt;${Math.floor(activePcCount / 2)} Nemeses vs ${activePcCount} PCs — check extra leadership/action rules (p. 33).</div>` : ''}
                    ${enemyNems.length ? enemyNems.map(n => {
                      const nQ = Math.min(6, Math.max(0, Number(n.leadershipRanks) || 0));
                      const isLeading = pTemp.enemyLeadBy === n.name;
                      return `
                        <div class="pw-action-row">
                          <span class="pw-char-name">
                            <strong>${esc(n.name)}</strong>
                            <span class="pc-stat-tag">L${nQ}</span>
                            ${n.hiddenFromPlayers ? `<span class="nemesis-hidden-tag">Hidden</span>` : ''}
                            ${n.criticalInjuries > 0 ? `<span class="nemesis-crit-pill">Crit ${n.criticalInjuries}</span>` : ''}
                          </span>
                          ${isGM() ? `<button type="button" class="btn btn-xs ${isLeading ? 'btn-danger' : ''}" data-pw-lead-enemy="${esc(n.id)}" title="Replace Enemy Quality with Nemesis Leadership (${nQ})">${isLeading ? `Lead Q${nQ} ✓` : `Lead Q${nQ}`}</button>` : ''}
                        </div>`;
                    }).join('') : '<div class="muted" style="font-size:9.5px;">No visible Nemeses in region.</div>'}
                    ${isGM() && enemyNems.length ? `
                      <div class="flex-row wrap" style="gap:3px;margin-top:4px;padding-top:4px;border-top:1px solid rgba(248,113,113,0.22);">
                        <button type="button" class="btn btn-xs ${pTemp.enemySetbackAdd > 0 ? 'btn-danger' : ''}" data-pw-mod="enemySetbackAdd">+1 SB${pTemp.enemySetbackAdd > 0 ? ` (${pTemp.enemySetbackAdd})` : ''}</button>
                        <button type="button" class="btn btn-xs ${pTemp.enemyBoostRemove > 0 ? 'btn-danger' : ''}" data-pw-mod="enemyBoostRemove">-1 Boost${pTemp.enemyBoostRemove > 0 ? ` (${pTemp.enemyBoostRemove})` : ''}</button>
                        <button type="button" class="btn btn-xs ${pTemp.enemyFailureBonus > 0 ? 'btn-danger' : ''}" data-pw-mod="enemyFailureBonus">+1 Fail${pTemp.enemyFailureBonus > 0 ? ` (${pTemp.enemyFailureBonus})` : ''}</button>
                        ${enemyModActive ? `<button type="button" class="btn btn-xs" id="pw-reset-enemy-mods">Reset</button>` : ''}
                      </div>` : ''}
                  </div>
                </div>
              </div>` : ''}

            <details class="pw-cond-details" id="pw-cond-details" ${conditionsOpen ? 'open' : ''}>
              <summary class="form-label" style="cursor:pointer;margin:0;user-select:none;">Terrain &amp; Conditions (Table 3–3)${condCount > 0 ? ` — ${condCount} active` : ''}</summary>
              <div class="pw-cond-grid">
                <div>
                  <div class="muted" style="font-size:9px;font-weight:700;color:#7DD3FC;margin-bottom:3px;">+1 Boost Conditions</div>
                  ${(D.MASS_COMBAT_CONDITIONS?.boost || []).map(co => `
                    <label class="pw-cond-item">
                      <input type="checkbox" data-pw-cond-boost="${esc(co.id)}" ${condBoostSet.has(co.id) ? 'checked' : ''} />
                      <span>${esc(co.label)}</span>
                    </label>`).join('')}
                </div>
                <div>
                  <div class="muted" style="font-size:9px;font-weight:700;color:#FCA5A5;margin-bottom:3px;">+1 Setback Conditions</div>
                  ${(D.MASS_COMBAT_CONDITIONS?.setback || []).map(co => `
                    <label class="pw-cond-item">
                      <input type="checkbox" data-pw-cond-sb="${esc(co.id)}" ${condSbSet.has(co.id) ? 'checked' : ''} />
                      <span>${esc(co.label)}</span>
                    </label>`).join('')}
                </div>
              </div>
            </details>

            <div class="form-field">
              <label class="form-label">Fleets &amp; Dice Pools in ${esc(reg.id)}</label>
              ${renderRegionMiniPoolsHtml(reg.id)}
            </div>

            ${cur.combatRolled ? `
              <div class="info-callout" style="border-color:rgba(232,199,123,0.48);">
                <strong>Mass Combat Result</strong>
                ${(cur.summaryLines || []).map(l => `<div style="font-size:10.8px;">${l}</div>`).join('')}
                ${cur.lastResultBadges ? `<div class="flex-row wrap" style="margin-top:4px;gap:4px;">${cur.lastResultBadges}</div>` : ''}
              </div>` : ''}

            ${(() => {
              if (!cur.combatRolled) return '';
              const trLeft = (cur.spendChecklist || []).filter(it => it.type === 'tr' && !it.spent).length;
              const deLeft = (cur.spendChecklist || []).filter(it => it.type === 'de' && !it.spent).length;
              const sp = getStoryPointCounts();
              const attFac = cur.attackerKey || cur.sides[0] || 'allied';
              const defFac = cur.defenderKey || cur.sides[1] || 'mahact';
              const attNoSp = attFac === 'allied' ? sp.player <= 0 : sp.gm <= 0;
              const defNoSp = defFac === 'allied' ? sp.player <= 0 : sp.gm <= 0;
              if (cur.crisisPoint) {
                return `
                  <div class="crisis-trigger-card active">
                    <div class="flex-between wrap" style="gap:8px;">
                      <div>
                        <div class="crisis-trigger-kicker">⚡ CRISIS POINT DECLARED — ${esc(reg.id)}</div>
                        <div style="font-size:11px;color:#FEF3C7;margin-top:3px;">
                          Initiated by <strong>${esc(D.FACTIONS[cur.crisisInitiatedBy]?.name || cur.crisisInitiatedBy)}</strong>${cur.seizeMomentUsed ? ' via <em>Seize the Moment</em> (2 SP)' : ''}.
                          Select the <strong>fallback territories below</strong> — they will NOT flip now, and are only applied if the Crisis Point <strong>FAILS</strong>.
                        </div>
                      </div>
                      <button type="button" class="btn btn-xs" id="pw-crisis-undo" title="Undo Crisis Point and refund the Story Point(s)">Undo Crisis</button>
                    </div>
                  </div>`;
              }
              if (trLeft < 2 && deLeft < 2) return '';
              return `
                <div class="crisis-trigger-card" id="pw-crisis-card">
                  <div class="flex-between wrap" style="gap:8px;">
                    <div>
                      <div class="crisis-trigger-kicker">⚡ CRISIS POINT AVAILABLE</div>
                      <div style="font-size:10.6px;color:#FEE2E2;margin-top:2px;">
                        Unspent Triumphs remain! Spend <strong>2 Triumphs + 1 Story Point</strong> to initiate a Crisis Point in <strong>${esc(reg.id)}</strong>. Losses still apply, and the fallback territories below only take effect if the Crisis fails.
                      </div>
                    </div>
                    <div class="flex-row wrap" style="gap:6px;">
                      ${trLeft >= 2 ? `<button type="button" class="btn btn-sm btn-crisis-initiate" data-pw-crisis-start="${esc(attFac)}:tr" ${attNoSp ? 'disabled' : ''}>⚡ Initiate Crisis Point (${esc(D.FACTIONS[attFac]?.short)})${attNoSp ? ' · No SP' : ''}</button>` : ''}
                      ${deLeft >= 2 ? `<button type="button" class="btn btn-sm btn-crisis-initiate" data-pw-crisis-start="${esc(defFac)}:de" ${defNoSp ? 'disabled' : ''}>⚡ Initiate Crisis Point (${esc(D.FACTIONS[defFac]?.short)})${defNoSp ? ' · No SP' : ''}</button>` : ''}
                    </div>
                  </div>
                  ${confirmPwCrisis ? `
                    <div class="unrolled-confirm-bar" id="pw-crisis-confirm-bar" style="margin-top:8px;border-color:rgba(251,191,36,0.75);background:rgba(127,29,29,0.55);">
                      <strong style="color:#FEF08A;">Confirm Crisis Point in ${esc(reg.id)}?</strong>
                      <span>This spends <strong>2 ${pendingPwCrisisCritType === 'de' ? 'Despairs' : 'Triumphs'} + 1 Story Point</strong> for <strong>${esc(D.FACTIONS[pendingPwCrisisBy]?.name || pendingPwCrisisBy)}</strong>. Territories below will be saved as the <strong>fallback battle result</strong> if the Crisis fails.</span>
                      <div class="flex-row">
                        <button type="button" class="btn btn-xs" id="pw-crisis-cancel">Cancel</button>
                        <button type="button" class="btn btn-xs btn-crisis-initiate" id="pw-crisis-confirm">Confirm &amp; Declare Crisis Point</button>
                      </div>
                    </div>` : ''}
                </div>`;
            })()}

            ${!cur.combatRolled && cur.crisisPoint && cur.seizeMomentUsed ? `
              <div class="crisis-trigger-card active">
                <div class="flex-between wrap" style="gap:8px;">
                  <div>
                    <div class="crisis-trigger-kicker">⚡ SEIZE THE MOMENT — CRISIS POINT ACTIVE</div>
                    <div style="font-size:10.6px;color:#FEF3C7;margin-top:2px;">
                      Territory control in <strong>${esc(reg.id)}</strong> is frozen. You may still roll combat for casualties &amp; fallback sectors, or undo Seize the Moment.
                    </div>
                  </div>
                  <button type="button" class="btn btn-xs" id="pw-crisis-undo">Undo (Refund 2 SP)</button>
                </div>
              </div>` : ''}

            ${cur.captureSuggestion ? `
              <div class="suggestion-card ${cur.spentTriumphForCapture ? 'active' : ''}">
                <span>${cur.spentTriumphForCapture ? '★ <strong>Applied:</strong> ' : ''}${cur.captureSuggestion.text}</span>
                <button type="button" class="btn btn-xs ${cur.spentTriumphForCapture ? 'btn-gold' : 'btn-cyan'}" id="pw-capture-toggle">${cur.spentTriumphForCapture ? 'Undo' : 'Use Triumph'}</button>
              </div>` : (cur.spentTriumphForCapture ? `
              <div class="suggestion-card active">
                <span>★ <strong>Reminder:</strong> You spent <strong>1 Triumph</strong> to capture an additional sector in <strong>${esc(reg.id)}</strong>!</span>
              </div>` : '')}

            ${cur.combatRolled ? `
              <div class="form-field">
                <label class="form-label">Net Results Checklist (remaining spends for ${esc(reg.id)})</label>
                <div id="pw-checklist-wrap">${renderSpendChecklistHtml(cur.spendChecklist)}</div>
              </div>` : ''}

            ${renderAbilityRemindersHtml(allRegChars, 'sector_control', 'Sector Control Ability Reminders')}

            <div class="form-field">
              <label class="form-label" style="${cur.crisisPoint ? 'color:#FDE68A;' : ''}">${cur.crisisPoint ? 'Fallback sectors if Crisis Point FAILS (saved, NOT flipped yet):' : 'Select sectors flipped by conquest (highlights on map)'}</label>
              <div class="sector-pick-pills" id="pw-sector-pills">
                ${reg.sectors.map(sid => {
                  const sec = getSector(sid);
                  return `<button type="button" class="sector-pill-btn ${selectedSectors.has(sid) ? 'selected' : ''}" data-pw-sec="${sid}">${sid} (${D.FACTIONS[sec.controller]?.short})</button>`;
                }).join('')}
              </div>
            </div>

            <div class="form-field">
              <label class="form-label" for="pw-winner" style="${cur.crisisPoint ? 'color:#FDE68A;' : ''}">${cur.crisisPoint ? 'Assign fallback sectors to (if Crisis fails):' : 'Assign flipped sectors to:'}</label>
              <select id="pw-winner" class="form-select" style="max-width:220px;">
                ${cur.sides.map(s => `<option value="${s}" ${s === cur.lastWinner ? 'selected' : ''}>${D.FACTIONS[s].name}</option>`).join('')}
              </select>
            </div>

            ${confirmSkipRoll ? `
              <div class="unrolled-confirm-bar">
                <strong>Combat has not been rolled for ${esc(reg.id)} yet.</strong>
                <span>Are you sure you want to apply sector changes and proceed without rolling Mass Combat?</span>
                <div class="flex-row">
                  <button type="button" class="btn btn-xs" id="pw-skip-cancel">Go Back &amp; Roll</button>
                  <button type="button" class="btn btn-xs btn-gold" id="pw-skip-confirm">Yes, Proceed Without Rolling</button>
                </div>
              </div>` : ''}

            ${confirmCancelPhase ? `
              <div class="unrolled-confirm-bar" id="pw-cancel-warn" style="border-color:rgba(248,113,113,0.65);background:rgba(127,29,29,0.28);">
                <strong style="color:#FCA5A5;">Cancel Phase ${pNum} Resolution?</strong>
                <span>${steps.some(s => s.done || s.combatRolled)
                  ? `Cancelling will undo all phase resolution performed so far and return to the state before Phase ${pNum} started.`
                  : `Are you sure you want to cancel Phase ${pNum} resolution without making any changes?`}</span>
                <div class="flex-row">
                  <button type="button" class="btn btn-xs" id="pw-cancel-keep">Keep Resolving</button>
                  <button type="button" class="btn btn-xs btn-danger" id="pw-cancel-confirm">Yes, Cancel &amp; Undo Phase</button>
                </div>
              </div>` : ''}
          `,
          footerHtml: `
            <button type="button" class="btn btn-danger" id="pw-cancel-phase" style="margin-right:auto;" title="Cancel and undo all changes made during this phase resolution">Cancel Phase</button>
            <button type="button" class="btn btn-cyan" id="pw-roll-btn">${cur.combatRolled ? 'Re-Roll Combat' : 'Roll Combat'}</button>
            <button type="button" class="btn ${cur.crisisPoint ? 'btn-crisis-initiate' : 'btn-gold'}" id="pw-next-btn">${cur.crisisPoint ? (stepIdx === steps.length - 1 ? '⚡ Mark Crisis & Finish' : '⚡ Mark Crisis & Next →') : (stepIdx === steps.length - 1 ? 'Apply & Finish' : 'Apply & Next →')}</button>
          `,
          onMount: body => {
            el('pw-cancel-phase').addEventListener('click', cancelEntirePhase);
            const cancelKeep = body.querySelector('#pw-cancel-keep');
            const cancelConfirm = body.querySelector('#pw-cancel-confirm');
            if (cancelKeep) cancelKeep.addEventListener('click', () => { confirmCancelPhase = false; renderStep(); });
            if (cancelConfirm) cancelConfirm.addEventListener('click', executeCancelPhase);
            bindSectorPillHighlights(body);
            const clWrap = body.querySelector('#pw-checklist-wrap');
            if (clWrap) bindSpendChecklistEvents(clWrap, cur.spendChecklist);

            const condDet = body.querySelector('#pw-cond-details');
            if (condDet) {
              condDet.addEventListener('toggle', () => { conditionsOpen = condDet.open; });
            }

            // Seize the Moment (#2)
            const seizeBtn = body.querySelector('#pw-seize-btn');
            if (seizeBtn) {
              seizeBtn.addEventListener('click', () => {
                confirmSeizeMoment = true;
                renderStep();
                const bar = el('pw-seize-confirm-bar');
                if (bar) bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              });
            }
            const seizeCancel = body.querySelector('#pw-seize-cancel');
            if (seizeCancel) seizeCancel.addEventListener('click', () => { confirmSeizeMoment = false; renderStep(); });
            const seizeConfirm = body.querySelector('#pw-seize-confirm');
            if (seizeConfirm) {
              seizeConfirm.addEventListener('click', () => {
                if (getStoryPointCounts().player < 2) { toast('Need 2 Player Story Points!', 'warn'); return; }
                let flipped = 0;
                for (let i = 0; i < state.storyPoints.length && flipped < 2; i++) {
                  if (state.storyPoints[i] === 'player') {
                    state.storyPoints[i] = 'gm';
                    flipped++;
                  }
                }
                state.talentUses['seize_the_moment'] = 1;
                cur.crisisPoint = true;
                cur.crisisInitiatedBy = 'allied';
                cur.seizeMomentUsed = true;
                confirmSeizeMoment = false;
                addLog(`⚡ SEIZE THE MOMENT (${seizePcs.map(p => p.name).join(', ')}): Spent 2 Player Story Points to initiate a Crisis Point in ${formatRegionLabel(reg.id)}!`);
                toast(`⚡ Seize the Moment: Crisis Point declared in ${formatRegionLabel(reg.id)}!`, 'gold');
                saveState();
                renderOverview();
                renderStep();
              });
            }

            // Clear active Carryover chip (#8)
            body.querySelectorAll('[data-pw-clear-carry]').forEach(btn => {
              btn.addEventListener('click', () => {
                const cid = btn.dataset.pwClearCarry;
                modObj.carryover = modObj.carryover.filter(e => e.id !== cid);
                saveState();
                renderStep();
              });
            });

            // Character & Nemesis Leading the Fight / Actions (#4, #6, #7, #10)
            body.querySelectorAll('[data-pw-lead-allied]').forEach(btn => {
              btn.addEventListener('click', () => {
                const p = regPcs.find(x => x.id === btn.dataset.pwLeadAllied);
                if (!p) return;
                if (pTemp.alliedLeadBy === p.name) {
                  pTemp.alliedLeadBy = null;
                  pTemp.alliedQualityOverride = null;
                } else {
                  pTemp.alliedLeadBy = p.name;
                  pTemp.alliedQualityOverride = Math.min(6, Math.max(0, Number(p.leadershipRanks) || 0));
                }
                saveState();
                renderStep();
              });
            });
            body.querySelectorAll('[data-pw-lead-allied-plus]').forEach(btn => {
              btn.addEventListener('click', () => {
                const p = regPcs.find(x => x.id === btn.dataset.pwLeadAlliedPlus);
                if (!p) return;
                const baseQ = Math.min(6, Math.max(0, Number(p.leadershipRanks) || 0));
                if (pTemp.alliedLeadBy !== p.name) {
                  pTemp.alliedLeadBy = p.name;
                  pTemp.alliedQualityOverride = Math.min(6, baseQ + 1);
                } else {
                  const curQ = Number(pTemp.alliedQualityOverride ?? baseQ);
                  pTemp.alliedQualityOverride = curQ > baseQ ? baseQ : Math.min(6, baseQ + 1);
                }
                saveState();
                renderStep();
              });
            });
            body.querySelectorAll('[data-pw-lead-enemy]').forEach(btn => {
              btn.addEventListener('click', () => {
                const n = enemyNems.find(x => x.id === btn.dataset.pwLeadEnemy);
                if (!n) return;
                if (pTemp.enemyLeadBy === n.name) {
                  pTemp.enemyLeadBy = null;
                  pTemp.enemyQualityOverride = null;
                } else {
                  pTemp.enemyLeadBy = n.name;
                  pTemp.enemyQualityOverride = Math.min(6, Math.max(0, Number(n.leadershipRanks) || 0));
                }
                saveState();
                renderStep();
              });
            });
            body.querySelectorAll('[data-pw-mod]').forEach(btn => {
              btn.addEventListener('click', () => {
                const k = btn.dataset.pwMod;
                pTemp[k] = (Number(pTemp[k]) || 0) + 1;
                saveState();
                renderStep();
              });
            });
            const rstAllied = body.querySelector('#pw-reset-allied-mods');
            if (rstAllied) rstAllied.addEventListener('click', () => {
              pTemp.alliedLeadBy = null;
              pTemp.alliedQualityOverride = null;
              pTemp.alliedBoost = 0;
              pTemp.alliedSetbackRemove = 0;
              pTemp.alliedSuccessBonus = 0;
              pTemp.enemyQualityPenalty = 0;
              saveState();
              renderStep();
            });
            const rstEnemy = body.querySelector('#pw-reset-enemy-mods');
            if (rstEnemy) rstEnemy.addEventListener('click', () => {
              pTemp.enemyLeadBy = null;
              pTemp.enemyQualityOverride = null;
              pTemp.enemySetbackAdd = 0;
              pTemp.enemyBoostRemove = 0;
              pTemp.enemyFailureBonus = 0;
              saveState();
              renderStep();
            });
            body.querySelectorAll('[data-pw-decap-q]').forEach(btn => {
              btn.addEventListener('click', () => {
                const val = Number(btn.dataset.pwDecapQ);
                pTemp.enemyQualityPenalty = pTemp.enemyQualityPenalty === val ? 0 : val;
                saveState();
                renderStep();
              });
            });
            const decapCritBtn = body.querySelector('#pw-decap-crit-btn');
            if (decapCritBtn) decapCritBtn.addEventListener('click', () => {
              const nid = body.querySelector('#pw-decap-nem-sel')?.value;
              const nem = state.nemeses.find(x => x.id === nid);
              if (!nem) return;
              const pushRpgs = Boolean(body.querySelector('#pw-decap-push-rpgs')?.checked);
              nem.criticalInjuries = Math.max(0, (Number(nem.criticalInjuries) || 0) + 1);
              const byNames = decapPcs.map(p => p.name).join(', ');
              addLog(`BATTLEFIELD DECAPITATION (${byNames}): Inflicted +1 Critical Injury on ${nem.name} in ${formatRegionLabel(reg.id)} (total ${nem.criticalInjuries}).`);
              if (!Array.isArray(cur.decapNotes)) cur.decapNotes = [];
              cur.decapNotes.push(`Battlefield Decapitation (${byNames}): +1 Crit on ${nem.hiddenFromPlayers ? 'an enemy Nemesis' : nem.name}`);
              toast(`+1 Critical Injury on ${nem.name} (total ${nem.criticalInjuries})!`, 'warn');
              if (pushRpgs && nem.rpgsCharId && isRpgsReady()) {
                window.BELLUM_RPGS.addCriticalInjuryToCharacter(nem.rpgsCharId, {
                  name: 'Battlefield Decapitation (Mass Combat)',
                  description: `Inflicted by ${byNames} during Phase ${pNum} Mass Combat in ${reg.id} (${reg.name}).`,
                  severity: 1
                }).then(r => {
                  if (r.ok) toast(`Added Critical Injury to ${nem.name}'s RPG Sessions sheet!`, 'cyan');
                  else toast(`Local crit saved, but RPG Sessions update failed: ${r.error || 'Error'}`, 'warn');
                });
              }
              saveState();
              renderPcRoster();
              renderStep();
            });

            // Terrain & Conditions checkboxes (#9)
            body.querySelectorAll('[data-pw-cond-boost]').forEach(cb => {
              cb.addEventListener('change', () => {
                const cid = cb.dataset.pwCondBoost;
                const set = new Set(pTemp.conditionsBoost || []);
                if (cb.checked) set.add(cid); else set.delete(cid);
                pTemp.conditionsBoost = [...set];
                conditionsOpen = true;
                saveState();
                renderStep();
              });
            });
            body.querySelectorAll('[data-pw-cond-sb]').forEach(cb => {
              cb.addEventListener('change', () => {
                const cid = cb.dataset.pwCondSb;
                const set = new Set(pTemp.conditionsSetback || []);
                if (cb.checked) set.add(cid); else set.delete(cid);
                pTemp.conditionsSetback = [...set];
                conditionsOpen = true;
                saveState();
                renderStep();
              });
            });

            // Bind post-combat Crisis Point buttons inside Phase Resolution
            body.querySelectorAll('[data-pw-crisis-start]').forEach(btn => {
              btn.addEventListener('click', () => {
                const [fac, cType] = btn.dataset.pwCrisisStart.split(':');
                pendingPwCrisisBy = fac;
                pendingPwCrisisCritType = cType;
                confirmPwCrisis = true;
                renderStep();
                const bar = el('pw-crisis-confirm-bar');
                if (bar) bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              });
            });
            const pwCCancel = body.querySelector('#pw-crisis-cancel');
            if (pwCCancel) pwCCancel.addEventListener('click', () => {
              confirmPwCrisis = false;
              pendingPwCrisisBy = null;
              pendingPwCrisisCritType = null;
              renderStep();
            });
            const pwCConfirm = body.querySelector('#pw-crisis-confirm');
            if (pwCConfirm) pwCConfirm.addEventListener('click', () => {
              if (!spendStoryPoint(pendingPwCrisisBy, `Crisis Point (${reg.id})`)) return;
              cur.crisisPoint = true;
              cur.crisisInitiatedBy = pendingPwCrisisBy;
              cur.crisisCritType = pendingPwCrisisCritType;
              confirmPwCrisis = false;
              toggleChecklistItemsByType(cur.spendChecklist, cur.crisisCritType, 2, true);
              addLog(`⚡ CRISIS POINT initiated in ${formatRegionLabel(reg.id)} by ${D.FACTIONS[cur.crisisInitiatedBy]?.name || cur.crisisInitiatedBy} (spent 2 ${cur.crisisCritType === 'de' ? 'Despairs' : 'Triumphs'} + 1 Story Point).`);
              toast(`⚡ Crisis Point declared in ${formatRegionLabel(reg.id)}!`, 'gold');
              renderStep();
            });
            const pwCUndo = body.querySelector('#pw-crisis-undo');
            if (pwCUndo) pwCUndo.addEventListener('click', () => {
              if (cur.seizeMomentUsed) {
                let refunded = 0;
                for (let i = 0; i < state.storyPoints.length && refunded < 2; i++) {
                  if (state.storyPoints[i] === 'gm') { state.storyPoints[i] = 'player'; refunded++; }
                }
                delete state.talentUses['seize_the_moment'];
                cur.seizeMomentUsed = false;
              } else {
                if (cur.crisisInitiatedBy === 'allied') {
                  const gIdx = state.storyPoints.indexOf('gm');
                  if (gIdx !== -1) state.storyPoints[gIdx] = 'player';
                } else {
                  const pIdx = state.storyPoints.indexOf('player');
                  if (pIdx !== -1) state.storyPoints[pIdx] = 'gm';
                }
                toggleChecklistItemsByType(cur.spendChecklist, cur.crisisCritType || 'tr', 2, false);
              }
              cur.crisisPoint = false;
              cur.crisisInitiatedBy = null;
              cur.crisisCritType = null;
              saveState();
              renderOverview();
              renderStep();
            });

            const capToggle = body.querySelector('#pw-capture-toggle');
            if (capToggle && cur.captureSuggestion) {
              capToggle.addEventListener('click', () => {
                cur.spentTriumphForCapture = !cur.spentTriumphForCapture;
                toggleChecklistItemsByType(cur.spendChecklist, cur.captureSuggestion.spendType, 1, cur.spentTriumphForCapture);
                const recs = getRecommendedCaptureSectors(reg.id, cur.lastWinner, cur.spentTriumphForCapture ? 2 : 1);
                selectedSectors = new Set(recs);
                renderStep();
              });
            }

            const skipCancel = body.querySelector('#pw-skip-cancel');
            const skipConfirm = body.querySelector('#pw-skip-confirm');
            if (skipCancel) {
              skipCancel.addEventListener('click', () => { confirmSkipRoll = false; renderStep(); });
            }
            if (skipConfirm) {
              skipConfirm.addEventListener('click', () => {
                const winEl = body.querySelector('#pw-winner');
                const winner = winEl ? winEl.value : cur.lastWinner;
                advanceFromStep(cur, winner);
              });
            }

            const pwWinSel = body.querySelector('#pw-winner');
            if (pwWinSel) {
              pwWinSel.addEventListener('change', () => {
                cur.lastWinner = pwWinSel.value;
                emitWizardLive('wizard');
              });
            }
            const pwClEl = body.querySelector('#pw-checklist-wrap');
            if (pwClEl) {
              pwClEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
                cb.addEventListener('change', () => emitWizardLive('wizard'));
              });
            }

            el('pw-roll-btn').addEventListener('click', () => {
              confirmSkipRoll = false;
              confirmPwCrisis = false;
              confirmSeizeMoment = false;
              const initialCombatNotes = Array.isArray(cur.decapNotes) ? [...cur.decapNotes] : [];
              if (Number(pTemp.enemyQualityPenalty) > 0) {
                initialCombatNotes.push(`Battlefield Decapitation: -${pTemp.enemyQualityPenalty} Enemy Quality`);
              }
              openRegionMassCombat(reg.id, result => {
                cur.combatRolled = true;
                cur.summaryLines = result?.summaryLines || [];
                cur.spendChecklist = result?.spendChecklist || [];
                cur.captureSuggestion = result?.captureSuggestion || null;
                cur.spentTriumphForCapture = Boolean(result?.spentTriumphForCapture);
                cur.captureLoggedInLoss = Boolean(result?.spentTriumphForCapture);
                cur.fleetChanges = Array.isArray(result?.fleetChanges) ? result.fleetChanges.slice() : [];
                cur.spendLines = Array.isArray(result?.spendLines) ? result.spendLines.slice() : [];
                if (result?.crisisInitiated) {
                  cur.crisisPoint = true;
                  cur.crisisInitiatedBy = result.crisisInitiatedBy || null;
                  cur.crisisCritType = result.crisisCritType || null;
                }
                cur.attackerKey = result?.attackerKey || cur.sides[0] || 'allied';
                cur.defenderKey = result?.defenderKey || cur.sides[1] || 'mahact';
                if (result?.winner) cur.lastWinner = result.winner;
                if (result?.res2) cur.lastResultBadges = formatNetResultBadges(result.res2);
                else if (result?.res) cur.lastResultBadges = formatNetResultBadges(result.res);
                else cur.lastResultBadges = '';

                const wantCount = cur.spentTriumphForCapture ? 2 : 1;
                const recTargets = (cur.spentTriumphForCapture && Array.isArray(result?.captureTargets) && result.captureTargets.length)
                  ? result.captureTargets
                  : getRecommendedCaptureSectors(reg.id, cur.lastWinner, wantCount);
                selectedSectors = new Set(recTargets);
                renderStep();
              }, () => renderStep(), {
                initialCombatNotes,
                onRollerUpdate: r => emitWizardLive('roller', { roller: r }),
                onLossUpdate: l => emitWizardLive('casualties', { casualties: l })
              });
            });
            el('pw-next-btn').addEventListener('click', () => {
              if (!cur.combatRolled && !cur.crisisPoint && !confirmSkipRoll) {
                confirmSkipRoll = true;
                renderStep();
                return;
              }
              const winEl = body.querySelector('#pw-winner');
              const winner = winEl ? winEl.value : cur.lastWinner;
              advanceFromStep(cur, winner);
            });
          }
        });
      } else {
        // UNOPPOSED CONQUEST: 2 sectors (may include neighboring region sectors)
        const neighborIds = getNeighboringRegionSectors(reg.id);
        const unopposedChars = getCharsInRegion(reg.id, { includePcs: true, includeNemeses: true, respectFog: !isGM() });
        const candidates = [
          ...reg.sectors.filter(sid => getSector(sid)?.controller !== cur.faction),
          ...neighborIds.filter(sid => getSector(sid)?.controller !== cur.faction)
        ];
        if (selectedSectors.size === 0) {
          candidates.slice(0, 2).forEach(sid => selectedSectors.add(sid));
        }
        syncHighlights();
        emitWizardLive('wizard');
        openModal({
          title: `Phase ${pNum} — ${formatRegionLabel(reg.id)}: Unopposed`,
          dockedRight: true,
          onRequestClose: cancelEntirePhase,
          bodyHtml: `
            <div class="phase-step-bar">${stepBar}</div>
            <div class="info-callout warn">
              <strong>${D.FACTIONS[cur.faction].name} is unopposed in ${esc(reg.id)}.</strong>
              <span>Region highlighted in blue · Queued flip sectors in gold (default 2, incl. neighbors).</span>
            </div>
            <div class="form-field">
              <label class="form-label">Fleets &amp; Dice Pools in ${esc(reg.id)}</label>
              ${renderRegionMiniPoolsHtml(reg.id)}
            </div>
            ${renderAbilityRemindersHtml(unopposedChars, 'sector_control', 'Sector Control Ability Reminders')}
            <div class="form-field">
              <label class="form-label">Region Sectors (${esc(reg.id)})</label>
              <div class="sector-pick-pills">
                ${reg.sectors.map(sid => {
                  const sec = getSector(sid);
                  return `<button type="button" class="sector-pill-btn ${selectedSectors.has(sid) ? 'selected' : ''}" data-pw-sec="${sid}">${sid} (${D.FACTIONS[sec.controller]?.short})</button>`;
                }).join('')}
              </div>
            </div>
            <div class="form-field">
              <label class="form-label">Neighboring Region Sectors</label>
              <div class="sector-pick-pills">
                ${neighborIds.map(sid => {
                  const sec = getSector(sid);
                  return `<button type="button" class="sector-pill-btn ${selectedSectors.has(sid) ? 'selected' : ''}" data-pw-sec="${sid}">${sid} · ${sec.regionId} (${D.FACTIONS[sec.controller]?.short})</button>`;
                }).join('')}
              </div>
            </div>
            ${confirmCancelPhase ? `
              <div class="unrolled-confirm-bar" id="pw-cancel-warn" style="border-color:rgba(248,113,113,0.65);background:rgba(127,29,29,0.28);">
                <strong style="color:#FCA5A5;">Cancel Phase ${pNum} Resolution?</strong>
                <span>${steps.some(s => s.done || s.combatRolled)
                  ? `Cancelling will undo all phase resolution performed so far and return to the state before Phase ${pNum} started.`
                  : `Are you sure you want to cancel Phase ${pNum} resolution without making any changes?`}</span>
                <div class="flex-row">
                  <button type="button" class="btn btn-xs" id="pw-cancel-keep">Keep Resolving</button>
                  <button type="button" class="btn btn-xs btn-danger" id="pw-cancel-confirm">Yes, Cancel &amp; Undo Phase</button>
                </div>
              </div>` : ''}
          `,
          footerHtml: `
            <button type="button" class="btn btn-danger" id="pw-cancel-phase" style="margin-right:auto;" title="Cancel and undo all changes made during this phase resolution">Cancel Phase</button>
            <button type="button" class="btn btn-gold" id="pw-next-btn">${stepIdx === steps.length - 1 ? 'Capture & Finish' : 'Capture & Next →'}</button>
          `,
          onMount: body => {
            el('pw-cancel-phase').addEventListener('click', cancelEntirePhase);
            const cancelKeep = body.querySelector('#pw-cancel-keep');
            const cancelConfirm = body.querySelector('#pw-cancel-confirm');
            if (cancelKeep) cancelKeep.addEventListener('click', () => { confirmCancelPhase = false; renderStep(); });
            if (cancelConfirm) cancelConfirm.addEventListener('click', executeCancelPhase);
            bindSectorPillHighlights(body);
            el('pw-next-btn').addEventListener('click', () => {
              advanceFromStep(cur, cur.faction);
            });
          }
        });
      }
    }

    renderStep();
  }

  function promptAdvanceSessionAfterPhase(pNum, stepSummaries = []) {
    const curS = Number(state.meta.session) || 39;
    const nextS = curS + 1;
    const phaseLen = Number(state.meta.phaseLengthDays) || 20;
    const startDay = Number(state.meta.startDay) || 150;
    const nextPhaseStartDay = startDay + (Number(pNum) * phaseLen);
    const prevDay = Number(state.meta.currentDay) || startDay;
    const advancedDays = Math.max(0, nextPhaseStartDay - prevDay);

    state.fleets.forEach(f => {
      if (f.arrivalPhase && Number(f.arrivalPhase) <= pNum) {
        f.arrivalPhase = null;
        f.arrivalSetbackDice = 0;
      }
      if (f.upgradedPhase && Number(f.upgradedPhase) <= pNum) {
        f.upgradedPhase = null;
      }
    });
    state.regions.forEach(reg => {
      if (reg.phaseOverride && Number(reg.phaseOverride.phaseNum) <= pNum) {
        addLog(`Phase ${pNum} override expired for ${reg.name} (${reg.id}).`);
        reg.phaseOverride = null;
      }
      resetRegionPhaseTemp(reg.id);
      consumeRegionCarryoverForPhase(reg.id, pNum);
    });

    const arrivedNames = [];
    if (advancedDays > 0) {
      state.meta.currentDay = nextPhaseStartDay;
      const remaining = [];
      for (const t of state.transits) {
        const fleet = getFleet(t.fleetId);
        if (!fleet) continue;
        t.daysRemaining = Math.max(0, t.daysRemaining - advancedDays);
        if (t.daysRemaining <= 0) {
          fleet.sector = t.toSector;
          const arrDayInfo = getPhaseInfo(t.arrivalDay || state.meta.currentDay, state.meta);
          const computedSb = Math.floor((arrDayInfo.dayInPhase - 1) / 5);
          fleet.arrivalPhase = arrDayInfo.phaseNum;
          fleet.arrivalSetbackDice = t.setbackDice != null ? Number(t.setbackDice) : computedSb;
          // Clear if it arrived during the phase that just finished resolving
          if (fleet.arrivalPhase <= pNum) {
            fleet.arrivalPhase = null;
            fleet.arrivalSetbackDice = 0;
          }
          const carriedNames = [];
          if (Array.isArray(t.carryingPcIds) && t.carryingPcIds.length) {
            t.carryingPcIds.forEach(pid => {
              const pc = state.pcs.find(p => p.id === pid);
              if (pc) {
                pc.sector = t.toSector;
                carriedNames.push(pc.name);
              }
            });
          }
          if (Array.isArray(t.carryingNemesisIds) && t.carryingNemesisIds.length) {
            t.carryingNemesisIds.forEach(nid => {
              const nem = state.nemeses.find(n => n.id === nid);
              if (nem) {
                nem.sector = t.toSector;
                carriedNames.push(nem.name);
              }
            });
          }
          applyNeuroglaiveOnArrival(fleet, t.toSector, [...(t.carryingPcIds || []), ...(t.carryingNemesisIds || [])]);
          arrivedNames.push(`${fleet.name} → ${t.toSector}`);
          addLog(`${fleet.name} arrived at ${t.toSector} (from ${t.fromSector})${carriedNames.length ? ` with ${carriedNames.join(', ')}` : ''} during Phase ${pNum} completion.`);
        } else {
          const liveArr = computeArrivalInfo(state.meta.currentDay, t.daysRemaining);
          t.arrivalDay = liveArr.arrivalDay;
          t.arrivalPhase = liveArr.arrivalPhase;
          t.setbackDice = liveArr.setbackDice;
          remaining.push(t);
        }
      }
      state.transits = remaining;
      addLog(`Phase ${pNum} complete — clock advanced from Day ${prevDay} to Day ${state.meta.currentDay} (+${advancedDays}d).`);
    }

    syncNemesisFogOfWar();
    state.pendingPhase = null;
    resetInitiativeForNewPhase(false);
    savePhaseSnapshot(pNum, `S${curS} · P${pNum} Resolved`);
    saveState();
    highlightedSectors = new Set();
    highlightedRegionSectors = new Set();
    hoveredSectorId = null;
    renderAll();

    const dayMsgPlain = advancedDays > 0
      ? `Clock advanced: Day ${prevDay} → Day ${state.meta.currentDay} (+${advancedDays}d, start of Phase ${pNum + 1}).`
      : `Clock: Day ${state.meta.currentDay} (Phase ${pNum + 1}).`;
    const phaseMd = formatPhaseSummaryMarkdown(pNum, stepSummaries, dayMsgPlain, arrivedNames);
    if (isRpgsReady() && window.BELLUM_RPGS.getConfig().autoPostChat !== false) {
      postToRpgsChat(phaseMd, { label: `Phase ${pNum} summary`, isAuto: true });
    }

    const dayMsg = advancedDays > 0
      ? `<span style="color:#FDE68A;font-size:11px;">Clock advanced from <strong>Day ${prevDay}</strong> → <strong>Day ${state.meta.currentDay}</strong> (+${advancedDays}d, start of Phase ${pNum + 1}).${arrivedNames.length ? ` Arrived: <strong>${esc(arrivedNames.join(', '))}</strong>.` : ''}</span>`
      : `<span class="muted" style="font-size:10.5px;">Current day: <strong>Day ${state.meta.currentDay}</strong> (Phase ${pNum + 1}).</span>`;

    openModal({
      title: `Phase ${pNum} Complete — Snapshot Saved`,
      bodyHtml: `
        <div class="info-callout">
          <strong>Phase ${pNum} resolved &amp; saved to Timeline (S${curS} · P${pNum}).</strong>
          ${dayMsg}
          <span>Would you like to advance from <strong>Session ${curS}</strong> to <strong>Session ${nextS}</strong>?</span>
          <span class="muted" style="font-size:10.5px;">Advancing saves a full state snapshot for the Timeline and resets all regional ability activation counters.</span>
        </div>
      `,
      footerHtml: `
        ${isRpgsReady() ? `<button type="button" class="btn btn-cyan" id="pa-post-rpgs" style="margin-right:auto;">Post Summary to RPGS</button>` : ''}
        <button type="button" class="btn" id="pa-stay-btn">Stay on Session ${curS}</button>
        <button type="button" class="btn btn-gold" id="pa-advance-btn">Advance to Session ${nextS}</button>
      `,
      onMount: () => {
        const postBtn = el('pa-post-rpgs');
        if (postBtn) {
          postBtn.addEventListener('click', async () => {
            postBtn.disabled = true;
            await postToRpgsChat(phaseMd, { label: `Phase ${pNum} summary`, isAuto: false });
            postBtn.disabled = false;
          });
        }
        el('pa-stay-btn').addEventListener('click', () => {
          closeModal();
          toast(`Phase ${pNum} complete (Day ${state.meta.currentDay}) — staying on Session ${curS}.`, 'cyan');
        });
        el('pa-advance-btn').addEventListener('click', () => {
          advanceSession();
          closeModal();
        });
      }
    });
  }

  // ===== MODAL 13: RESET SESSION (WITH DETAILED DIFF CONFIRMATION) =====
  function renderDiffHtml(diffObj) {
    const sections = [
      ['Timeline / Day', diffObj.meta],
      ['Sector Control & Worlds', diffObj.sectors],
      ['Region Devoured Status', diffObj.regions],
      ['Fleets', diffObj.fleets],
      ['Player Characters', diffObj.pcs],
      ['Active Transits', diffObj.transits]
    ];
    let totalCount = 0;
    const html = sections.map(([title, items]) => {
      if (!items || !items.length) return '';
      totalCount += items.length;
      return `
        <div class="diff-section-title">${esc(title)} (${items.length})</div>
        ${items.map(it => `<div class="diff-item ${it.cls || ''}"><strong>${esc(it.label)}</strong><span class="mono muted" style="font-size:10px;text-align:right;">${esc(it.detail)}</span></div>`).join('')}`;
    }).join('');
    return { totalCount, html };
  }

  function openResetSessionModal() {
    ensureCurrentSessionSnapshot(state);
    const snap = getSessionSnapshot(state.meta.session);
    if (!snap) {
      toast('No saved snapshot found for this session.', 'warn');
      return;
    }
    const diffObj = computeStateDiff(snap, state);
    const { totalCount, html } = renderDiffHtml(diffObj);

    openModal({
      title: `Reset Session ${state.meta.session}`,
      wide: true,
      bodyHtml: totalCount === 0
        ? `<div class="info-callout">Everything already matches the saved start of <strong>Session ${state.meta.session}</strong> (Day ${snap.currentDay}). No changes will be reverted.</div>`
        : `
          <div class="info-callout warn">
            <strong>Confirm Revert to Start of Session ${state.meta.session} (Day ${snap.currentDay})</strong>
            <span>Review the <strong>${totalCount}</strong> change${totalCount === 1 ? '' : 's'} that will be reverted below:</span>
          </div>
          <div class="diff-list">${html}</div>`,
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="rs-confirm-btn" ${totalCount === 0 ? 'disabled' : ''}>Confirm Reset Session ${state.meta.session}</button>
      `,
      onMount: () => {
        el('modal-cancel').addEventListener('click', closeModal);
        el('rs-confirm-btn').addEventListener('click', () => {
          state.meta.currentDay = snap.currentDay;
          state.sectors = clone(snap.sectors);
          state.regions = clone(snap.regions);
          state.fleets = clone(snap.fleets);
          state.transits = clone(snap.transits || []);
          state.pcs = clone(snap.pcs);
          if (Array.isArray(snap.nemeses)) state.nemeses = clone(snap.nemeses);
          if (snap.initiative && typeof snap.initiative === 'object') state.initiative = clone(snap.initiative);
          if (Array.isArray(snap.characterAbilities)) state.characterAbilities = clone(snap.characterAbilities);
          if (snap.talentUses && typeof snap.talentUses === 'object') state.talentUses = clone(snap.talentUses);
          if (snap.regionCombatMods && typeof snap.regionCombatMods === 'object') state.regionCombatMods = clone(snap.regionCombatMods);
          if (snap.vuilraithMaxAmalgamation != null) state.vuilraithMaxAmalgamation = Math.max(1, Math.min(5, Number(snap.vuilraithMaxAmalgamation) || 5));
          state.abilityUses = clone(snap.abilityUses || {});
          state.vuilraithForceNames = clone(snap.vuilraithForceNames || {});
          if (Array.isArray(snap.storyPoints) && snap.storyPoints.length) state.storyPoints = clone(snap.storyPoints);
          state.pendingPhase = snap.pendingPhase ?? null;
          ensureCharacterData();
          ensureInitiativeState();
          syncNemesisFogOfWar(true);
          addLog(`Reverted Session ${state.meta.session} back to its starting snapshot (Day ${snap.currentDay}).`);
          saveState();
          renderAll();
          closeModal();
          toast(`Session ${state.meta.session} reverted to start snapshot!`, 'warn');
        });
      }
    });
  }

  // ===== MODAL 14: SESSION TIMELINE VIEWER =====
  function renderMiniMapSvg(snap) {
    const R = 36;
    const hexH = Math.sqrt(3) * R;
    const dx = 1.5 * R;
    const pad = 12;
    const startX = R + pad;
    const startY = 2.5 * hexH + pad;
    const maxX = startX + 4 * dx + R + pad;
    const maxY = 7.0 * hexH + pad * 2;
    const regMap = Object.fromEntries((snap.regions || []).map(r => [r.id, r]));

    function hexPts(cx, cy, rad) {
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 180) * (60 * i);
        pts.push(`${(cx + rad * Math.cos(ang)).toFixed(1)},${(cy + rad * Math.sin(ang)).toFixed(1)}`);
      }
      return pts.join(' ');
    }

    const fleetCounts = {};
    (snap.fleets || []).forEach(f => {
      if (f.faction === 'inactive' || !f.sector) return;
      if (!fleetCounts[f.sector]) fleetCounts[f.sector] = [];
      fleetCounts[f.sector].push(f);
    });

    const hexes = (snap.sectors || []).map(s => {
      const cx = startX + s.col * dx;
      const cy = startY + s.row * hexH - s.col * 0.5 * hexH;
      const reg = regMap[s.regionId];
      const rCol = reg?.color || '#64748B';
      const fill = s.controller === 'allied' ? 'rgba(14,165,233,0.45)'
        : s.controller === 'mahact' ? 'rgba(239,68,68,0.45)'
          : s.controller === 'vuilraith' ? 'rgba(168,85,247,0.52)'
            : 'rgba(17,26,46,0.9)';
      const devDash = reg?.devoured ? 'stroke-dasharray="3 2"' : '';
      const fHere = fleetCounts[s.id] || [];
      return `<g>
        <title>${esc(s.id)} (${esc(s.regionId)}) — ${esc(D.FACTIONS[s.controller]?.name)}${fHere.length ? `\nFleets: ${fHere.map(f => `${f.name} (${f.size}/${f.quality})`).join(', ')}` : ''}</title>
        <polygon points="${hexPts(cx, cy, R - 1.5)}" fill="${fill}" stroke="${rCol}" stroke-width="2" ${devDash}/>
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="#F8FAFC" font-family="ui-monospace, monospace" font-size="9.5" font-weight="800">${s.id}</text>
        <text x="${cx}" y="${cy + 9}" text-anchor="middle" fill="#E2E8F0" font-family="ui-monospace, monospace" font-size="7" font-weight="700">${D.FACTIONS[s.controller]?.short || ''}</text>
        ${fHere.length ? `<circle cx="${cx}" cy="${cy + 19}" r="5" fill="#090E1A" stroke="#FACC15" stroke-width="1"/><text x="${cx}" y="${cy + 21.6}" text-anchor="middle" fill="#FACC15" font-family="ui-monospace, monospace" font-size="6.5" font-weight="800">${fHere.length}</text>` : ''}
      </g>`;
    }).join('');

    return `<svg class="timeline-mini-svg" viewBox="0 0 ${Math.round(maxX)} ${Math.round(maxY)}" role="img" aria-label="Session ${snap.session} map snapshot">${hexes}</svg>`;
  }

  function revertToSnapshot(snap, labelText) {
    if (!snap) return;
    const diffObj = computeStateDiff(snap, state);
    const { totalCount, html } = renderDiffHtml(diffObj);
    openModal({
      title: `Confirm Revert — ${labelText}`,
      wide: true,
      bodyHtml: totalCount === 0
        ? `<div class="info-callout">Current state already matches <strong>${esc(labelText)}</strong> (Session ${snap.session}, Day ${snap.currentDay}).</div>`
        : `
          <div class="info-callout warn">
            <strong>Revert dashboard to ${esc(labelText)}?</strong>
            <span>Session ${snap.session} · Day ${snap.currentDay} — <strong>${totalCount}</strong> change${totalCount === 1 ? '' : 's'} will be reverted:</span>
          </div>
          <div class="diff-list">${html}</div>`,
      footerHtml: `
        <button type="button" class="btn" id="rev-back">← Back to Timeline</button>
        <button type="button" class="btn btn-danger" id="rev-confirm" ${totalCount === 0 ? 'disabled' : ''}>Revert to ${esc(labelText)}</button>
      `,
      onMount: () => {
        el('rev-back').addEventListener('click', openTimelineModal);
        el('rev-confirm').addEventListener('click', () => {
          state.meta.session = Number(snap.session) || state.meta.session;
          state.meta.currentDay = Number(snap.currentDay) || 1;
          state.sectors = clone(snap.sectors);
          state.regions = clone(snap.regions);
          state.fleets = clone(snap.fleets);
          state.transits = clone(snap.transits || []);
          state.pcs = clone(snap.pcs);
          if (Array.isArray(snap.nemeses)) state.nemeses = clone(snap.nemeses);
          if (snap.initiative && typeof snap.initiative === 'object') state.initiative = clone(snap.initiative);
          if (Array.isArray(snap.characterAbilities)) state.characterAbilities = clone(snap.characterAbilities);
          if (snap.talentUses && typeof snap.talentUses === 'object') state.talentUses = clone(snap.talentUses);
          if (snap.regionCombatMods && typeof snap.regionCombatMods === 'object') state.regionCombatMods = clone(snap.regionCombatMods);
          if (snap.vuilraithMaxAmalgamation != null) state.vuilraithMaxAmalgamation = Math.max(1, Math.min(5, Number(snap.vuilraithMaxAmalgamation) || 5));
          state.abilityUses = clone(snap.abilityUses || {});
          state.vuilraithForceNames = clone(snap.vuilraithForceNames || {});
          if (Array.isArray(snap.storyPoints) && snap.storyPoints.length) state.storyPoints = clone(snap.storyPoints);
          state.pendingPhase = snap.pendingPhase ?? null;
          ensureCharacterData();
          ensureInitiativeState();
          syncNemesisFogOfWar(true);
          addLog(`Reverted dashboard to Timeline snapshot: ${labelText} (Day ${snap.currentDay}).`);
          saveState();
          renderAll();
          closeModal();
          toast(`Reverted to ${labelText}!`, 'warn');
        });
      }
    });
  }

  function openTimelineModal() {
    ensureCurrentSessionSnapshot(state);
    const len = state.meta.phaseLengthDays || 20;
    const curPhase = Math.floor(((Number(state.meta.currentDay) || 1) - 1) / len) + 1;

    // Saved phase/session snapshots + live "Now" entry for comparison
    const entries = state.sessionSnapshots.map(sn => {
      const p = Number(sn.phase) || (Math.floor(((Number(sn.currentDay) || 1) - 1) / len) + 1);
      return {
        id: sn.id || `s-${sn.session}-p${p}`,
        label: `S${sn.session} · P${p}`,
        title: sn.label || `Session ${sn.session} · Phase ${p} (Day ${sn.currentDay})`,
        isSaved: true,
        snap: sn
      };
    });
    entries.push({
      id: 'now',
      label: `Now (S${state.meta.session}·P${curPhase})`,
      title: `Current Live State — Session ${state.meta.session} · Phase ${curPhase} (Day ${state.meta.currentDay})`,
      isSaved: false,
      snap: makeSnapshotPayload(state, 'Current Live State', curPhase)
    });

    let activeIdx = entries.length - 1;

    function renderTimeline(body) {
      const entry = entries[activeIdx];
      const prevEntry = activeIdx > 0 ? entries[activeIdx - 1] : null;

      let changesBlock = `<div class="empty-state">Baseline snapshot — no earlier phase saved to compare against.</div>`;
      if (prevEntry) {
        const dObj = computeStateDiff(entry.snap, prevEntry.snap);
        const res = renderDiffHtml(dObj);
        changesBlock = res.totalCount === 0
          ? `<div class="empty-state">No map, fleet, or PC changes since ${esc(prevEntry.label)}.</div>`
          : `<div class="diff-list" style="max-height:300px;">${res.html}</div>`;
      }

      const counts = { allied: 0, mahact: 0, vuilraith: 0, independent: 0 };
      (entry.snap.sectors || []).forEach(s => { counts[s.controller] = (counts[s.controller] || 0) + 1; });

      const revBtn = el('tl-revert-btn');
      if (revBtn) {
        revBtn.style.display = (isGM() && entry.isSaved) ? '' : 'none';
        revBtn.textContent = `Revert to ${entry.label}`;
        revBtn.onclick = () => revertToSnapshot(entry.snap, entry.label);
      }

      body.innerHTML = `
        <div class="flex-between wrap">
          <div class="timeline-chips">
            ${entries.map((e, i) => `<button type="button" class="timeline-chip ${i === activeIdx ? 'active' : ''}" data-tl-idx="${i}">${esc(e.label)}</button>`).join('')}
          </div>
          <div class="flex-row">
            <button type="button" class="btn btn-xs" id="tl-prev" ${activeIdx === 0 ? 'disabled' : ''}>← Prev</button>
            <button type="button" class="btn btn-xs" id="tl-next" ${activeIdx === entries.length - 1 ? 'disabled' : ''}>Next →</button>
          </div>
        </div>
        <div class="timeline-layout">
          <div class="timeline-map-wrap">
            ${renderMiniMapSvg(entry.snap)}
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
            <div class="info-callout">
              <strong>${esc(entry.title)}</strong>
              <div class="flex-row wrap" style="gap:6px;margin-top:3px;">
                <span class="count-pill allied">Allied: ${counts.allied}</span>
                <span class="count-pill mahact">Mahact: ${counts.mahact}</span>
                <span class="count-pill vuilraith">Vuil'raith: ${counts.vuilraith}</span>
                <span class="count-pill indep">Indep: ${counts.independent}</span>
              </div>
            </div>
            <div class="form-label">${prevEntry ? `Changes from ${esc(prevEntry.label)} → ${esc(entry.label)}` : 'Phase Snapshot Summary'}</div>
            ${changesBlock}
          </div>
        </div>
      `;

      body.querySelectorAll('[data-tl-idx]').forEach(btn => {
        btn.addEventListener('click', () => { activeIdx = Number(btn.dataset.tlIdx); renderTimeline(body); });
      });
      const prevBtn = body.querySelector('#tl-prev');
      const nextBtn = body.querySelector('#tl-next');
      if (prevBtn) prevBtn.addEventListener('click', () => { if (activeIdx > 0) { activeIdx--; renderTimeline(body); } });
      if (nextBtn) nextBtn.addEventListener('click', () => { if (activeIdx < entries.length - 1) { activeIdx++; renderTimeline(body); } });
    }

    openModal({
      title: 'Campaign Timeline (Session & Phase)',
      wide: true,
      bodyHtml: '',
      footerHtml: `
        <button type="button" class="btn btn-danger" id="tl-revert-btn" style="margin-right:auto;display:none;">Revert to Snapshot</button>
        <button type="button" class="btn btn-gold" id="modal-cancel">Close</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        renderTimeline(body);
      }
    });
  }

  // ===== MAP PLANET / FACTION SEARCH =====
  function computeMapSearchMatches(rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return { query: '', matchedSectors: new Map(), missingEntries: [] };

    const matchedSectors = new Map(); // sectorId -> Set of reasons
    const addMatch = (sid, reason) => {
      if (!sid || !getSector(sid)) return;
      if (!matchedSectors.has(sid)) matchedSectors.set(sid, new Set());
      matchedSectors.get(sid).add(reason);
    };

    // 1. Direct sector ID & keyWorlds search
    state.sectors.forEach(s => {
      const worldsStr = Array.isArray(s.keyWorlds) ? s.keyWorlds.join(', ') : String(s.keyWorlds || '');
      if (s.id.toLowerCase() === q || (q.length >= 2 && s.id.toLowerCase().includes(q))) {
        addMatch(s.id, `Sector ${s.id}`);
      }
      if (worldsStr.toLowerCase().includes(q)) {
        // Find matching planet fragment(s)
        const parts = worldsStr.split(',').map(p => p.trim()).filter(p => p.toLowerCase().includes(q));
        addMatch(s.id, parts.length ? parts.join(', ') : 'World match');
      }
    });

    // 2. Canonical TI Wiki Home Systems lookup (assumes co-homeworlds share the same sector)
    const missingEntries = [];
    (D.FACTION_HOME_SYSTEMS || []).forEach(entry => {
      const factionHit =
        entry.faction.toLowerCase().includes(q) ||
        (entry.aliases || []).some(a => a.toLowerCase().includes(q));
      const matchedPlanets = (entry.planets || []).filter(p => p.toLowerCase().includes(q));
      if (!factionHit && matchedPlanets.length === 0) return;

      if (!entry.included) {
        missingEntries.push({
          faction: entry.faction,
          planets: entry.planets || [],
          note: entry.note || ''
        });
        // If there is still a map reference sector (e.g., Naalu Mallac System on B3 edge), highlight it too
        if (entry.sector) {
          addMatch(entry.sector, `${entry.faction} ref (homeworlds not on map)`);
        }
      } else if (entry.sector) {
        const label = matchedPlanets.length
          ? `${matchedPlanets.join(', ')} (${entry.faction})`
          : `${entry.faction} — ${entry.planets.join(', ')}`;
        addMatch(entry.sector, label);
      }
    });

    return { query: q, matchedSectors, missingEntries };
  }

  function applyMapSearchHighlights() {
    const svg = el('hex-map-svg');
    if (!svg) return;
    const hexes = svg.querySelectorAll('.hex-group');
    const q = mapSearchQuery.trim();
    if (!q) {
      hexes.forEach(h => {
        h.classList.remove('search-match', 'search-dim');
      });
      return;
    }
    const { matchedSectors } = computeMapSearchMatches(q);
    hexes.forEach(h => {
      const sid = h.dataset.sectorId;
      if (matchedSectors.has(sid)) {
        h.classList.add('search-match');
        h.classList.remove('search-dim');
      } else {
        h.classList.remove('search-match');
        h.classList.add('search-dim');
      }
    });
  }

  function renderMapSearchUI() {
    const resultsEl = el('map-search-results');
    const clearBtn = el('btn-map-search-clear');
    const q = mapSearchQuery.trim();
    if (clearBtn) clearBtn.classList.toggle('hidden', !q);
    applyMapSearchHighlights();
    if (!resultsEl) return;

    if (!q) {
      resultsEl.classList.add('hidden');
      resultsEl.innerHTML = '';
      return;
    }

    const { matchedSectors, missingEntries } = computeMapSearchMatches(q);
    const pills = [];

    matchedSectors.forEach((reasons, sid) => {
      const sec = getSector(sid);
      const reg = sec ? getRegion(sec.regionId) : null;
      const reasonText = [...reasons].slice(0, 2).join(' · ');
      pills.push(`
        <button type="button" class="search-result-pill" data-search-sec="${esc(sid)}" title="Click to inspect Sector ${esc(sid)}">
          <span class="region-id-badge" style="background:${esc(reg?.color || '#3B82F6')};">${esc(sid)}</span>
          <span>${esc(reasonText)}</span>
        </button>`);
    });

    missingEntries.forEach(m => {
      const planetStr = m.planets.length ? ` (${m.planets.join(', ')})` : '';
      pills.push(`
        <span class="search-not-included" title="${esc(m.note || 'Homeworld is not included on this map')}">
          Not included on map: <strong>${esc(m.faction)}</strong>${esc(planetStr)}
        </span>`);
    });

    if (pills.length === 0) {
      pills.push(`<span class="search-not-included">No matching planets, sectors, or factions found on map.</span>`);
    }

    resultsEl.innerHTML = pills.join('');
    resultsEl.classList.remove('hidden');

    resultsEl.querySelectorAll('[data-search-sec]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.searchSec;
        selectedSectorId = sid;
        renderHexMap();
        applyMapSearchHighlights();
        openSectorModal(sid);
      });
    });
  }

  // ===== DYNAMIC CHARACTER SHEET HUD PANEL =====
  function readSelectedHudCharPref() {
    try {
      const raw = localStorage.getItem(SELECTED_CHAR_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.id) return { role: parsed.role === 'nemesis' ? 'nemesis' : 'pc', id: String(parsed.id) };
      }
    } catch { /* ignore */ }
    return null;
  }

  function saveSelectedHudCharPref(role, id) {
    try {
      localStorage.setItem(SELECTED_CHAR_STORAGE_KEY, JSON.stringify({ role: role === 'nemesis' ? 'nemesis' : 'pc', id: String(id || '') }));
    } catch { /* ignore */ }
  }

  function getSelectedHudCharacter() {
    ensureCharacterData();
    const pref = readSelectedHudCharPref();
    if (pref) {
      if (pref.role === 'nemesis' && isGM()) {
        const nem = state.nemeses.find(n => n.id === pref.id);
        if (nem) return { char: nem, role: 'nemesis' };
      } else {
        const pc = state.pcs.find(p => p.id === pref.id);
        if (pc) return { char: pc, role: 'pc' };
      }
    }
    if (state.pcs.length > 0) return { char: state.pcs[0], role: 'pc' };
    if (isGM() && state.nemeses.length > 0) return { char: state.nemeses[0], role: 'nemesis' };
    return { char: null, role: 'pc' };
  }

  function buildMergedSkillsForChar(ch) {
    const defaults = D.DEFAULT_GENESYS_SKILLS || [];
    const seen = new Set();
    const out = [];
    const findCharKey = (skillName, fallback = 'intellect') => {
      const nk = normSkillKey(skillName);
      for (const [k, v] of Object.entries(ch?.skillCharacteristics || {})) {
        if (normSkillKey(k) === nk && v) return String(v).toLowerCase();
      }
      return getDefaultSkillCharacteristic(skillName, fallback);
    };
    defaults.forEach(d => {
      const nk = normSkillKey(d.name);
      seen.add(nk);
      const pool = computeCharacterSkillPool(ch, d.name, d.characteristic);
      out.push({ name: d.name, category: d.category, characteristic: findCharKey(d.name, d.characteristic), ranks: pool.ranks, pool });
    });
    Object.keys(ch?.skills || {}).forEach(skName => {
      const nk = normSkillKey(skName);
      if (!nk || seen.has(nk)) return;
      seen.add(nk);
      const ck = findCharKey(skName, 'intellect');
      const pool = computeCharacterSkillPool(ch, skName, ck);
      out.push({ name: skName, category: 'Custom / Setting', characteristic: ck, ranks: pool.ranks, pool });
    });
    return out;
  }

  function renderMiniDiceIcons(pool) {
    if (!pool) return '';
    const bits = [];
    for (let i = 0; i < (pool.proficiency || 0); i++) bits.push(dieSvg('yellow', 'Proficiency'));
    for (let i = 0; i < (pool.ability || 0); i++) bits.push(dieSvg('green', 'Ability'));
    for (let i = 0; i < (pool.boost || 0); i++) bits.push(dieSvg('boost', 'Boost'));
    for (let i = 0; i < (pool.setback || 0); i++) bits.push(dieSvg('setback', 'Setback'));
    return `<span class="char-hud-dice-mini">${bits.join('') || '<span class="muted">—</span>'}</span>`;
  }

  function openSkillRollForChar(ch, skillName) {
    if (!ch || !skillName) return;
    const pool = computeCharacterSkillPool(ch, skillName, getDefaultSkillCharacteristic(skillName, 'intellect'));
    const charAbbr = (D.GENESYS_CHARACTERISTICS || []).find(c => c.key === pool.charKey)?.abbr || pool.charKey;
    openGenesysDiceRollerModal({
      title: `${ch.name} — ${skillName}`,
      contextLabel: `${ch.name}: ${skillName}`,
      noteHtml: `Pre-filled from <strong>${esc(ch.name)}</strong> (${esc(charAbbr)} ${pool.charVal} · ${esc(skillName)} ${pool.ranks}${pool.boost || pool.setback ? ' · includes sheet modifiers' : ''}). Adjust Difficulty, Boost, or Setback below before rolling.`,
      initialDice: {
        proficiency: pool.proficiency,
        ability: pool.ability,
        boost: pool.boost,
        setback: pool.setback,
        difficulty: 2
      },
      actorId: ch.rpgsCharId || null
    });
  }

  function openWeaponRollForChar(ch, weapon) {
    if (!ch || !weapon) return;
    const pool = weapon.dicePool
      ? {
          proficiency: Number(weapon.dicePool.proficiency) || 0,
          ability: Number(weapon.dicePool.ability) || 0,
          boost: Number(weapon.dicePool.boost) || 0,
          setback: Number(weapon.dicePool.setback) || 0
        }
      : computeCharacterSkillPool(ch, weapon.skillName || 'Ranged (Light)', getDefaultSkillCharacteristic(weapon.skillName || 'Ranged (Light)', 'agility'));
    const details = [
      weapon.skillName ? `Skill: <strong>${esc(weapon.skillName)}</strong>` : '',
      weapon.damageTotal != null ? `Damage: <strong>${esc(weapon.damageTotal)}</strong>` : '',
      weapon.critRating != null ? `Crit: <strong>${esc(weapon.critRating)}</strong>` : '',
      weapon.range ? `Range: <strong>${esc(weapon.range)}</strong>` : '',
      (weapon.qualities || []).length ? `Qualities: ${esc(weapon.qualities.join(', '))}` : ''
    ].filter(Boolean).join(' · ');
    openGenesysDiceRollerModal({
      title: `${ch.name} — ${weapon.name}`,
      contextLabel: `${ch.name}: ${weapon.name} Attack`,
      noteHtml: details || `Attack roll for ${esc(weapon.name)}.`,
      initialDice: {
        proficiency: pool.proficiency,
        ability: pool.ability,
        boost: pool.boost,
        setback: pool.setback,
        difficulty: 2
      },
      actorId: ch.rpgsCharId || null
    });
  }

  function openUseSkillModal(ch) {
    if (!ch) return;
    const charAbbrByKey = Object.fromEntries((D.GENESYS_CHARACTERISTICS || []).map(c => [c.key, c.abbr]));
    let query = '';
    let filterMode = 'all';

    openModal({
      title: `Use Skill — ${ch.name}`,
      wide: true,
      bodyHtml: `
        <div class="flex-between wrap" style="gap:6px;">
          <input type="text" id="us-search" class="form-input" placeholder="Search skills (e.g., Medicine, Leadership, Cool)..." style="flex:1;min-width:180px;padding:4px 8px;font-size:11px;" />
          <div class="filter-seg">
            <button type="button" class="filter-seg-btn active" data-us-filt="all">All</button>
            <button type="button" class="filter-seg-btn" data-us-filt="trained">Trained</button>
          </div>
        </div>
        <div id="us-list" class="char-hud-list" style="max-height:420px;overflow-y:auto;"></div>
      `,
      footerHtml: `<button type="button" class="btn" id="modal-cancel">Close</button>`,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        const listEl = body.querySelector('#us-list');
        const renderList = () => {
          const q = query.trim().toLowerCase();
          const skills = buildMergedSkillsForChar(ch).filter(sk => {
            if (filterMode === 'trained' && sk.ranks <= 0) return false;
            if (q && !sk.name.toLowerCase().includes(q) && !sk.category.toLowerCase().includes(q)) return false;
            return true;
          }).sort((a, b) => (b.ranks > 0 ? 1 : 0) - (a.ranks > 0 ? 1 : 0) || a.name.localeCompare(b.name));
          listEl.innerHTML = skills.length
            ? skills.map(sk => `
              <div class="char-hud-skill-row ${sk.ranks > 0 ? 'trained' : ''}">
                <span style="min-width:0;"><strong>${esc(sk.name)}</strong> <span class="muted">(${esc(charAbbrByKey[sk.characteristic] || sk.characteristic)} · R${sk.ranks})</span></span>
                <div class="flex-row" style="gap:6px;">
                  ${renderMiniDiceIcons(sk.pool)}
                  <button type="button" class="btn btn-xs btn-cyan" data-us-roll="${esc(sk.name)}">Roll</button>
                </div>
              </div>`).join('')
            : '<div class="muted" style="font-size:10.5px;padding:8px 0;">No skills match your filter.</div>';
          listEl.querySelectorAll('[data-us-roll]').forEach(btn => {
            btn.addEventListener('click', () => openSkillRollForChar(ch, btn.dataset.usRoll));
          });
        };
        const searchInp = body.querySelector('#us-search');
        if (searchInp) {
          searchInp.addEventListener('input', () => { query = searchInp.value; renderList(); });
          setTimeout(() => searchInp.focus(), 40);
        }
        body.querySelectorAll('[data-us-filt]').forEach(btn => {
          btn.addEventListener('click', () => {
            filterMode = btn.dataset.usFilt;
            body.querySelectorAll('[data-us-filt]').forEach(b => b.classList.toggle('active', b.dataset.usFilt === filterMode));
            renderList();
          });
        });
        renderList();
      }
    });
  }

  function openRollCritModal(ch) {
    if (!ch) return;
    ensureCharacterData();
    const activeCrits = (Array.isArray(ch.crits) ? ch.crits : []).filter(c => c && !c.healed);
    const critCount = Math.max(activeCrits.length, Number(ch.criticalInjuries) || 0);
    let extraBonus = 0;
    let manualD100 = '';
    let useRpgs = Boolean(isRpgsReady() ? (window.BELLUM_RPGS.getConfig().rollInRpgs !== false) : isRpgsRelayOnlyMode());
    let rollOut = null; // { rawRoll, bonus, total, entry, source, messageId }

    const renderBody = body => {
      const totalBonus = critCount * 10 + extraBonus;
      const sevPips = n => '◆'.repeat(Math.max(1, Math.min(4, Number(n) || 1)));
      body.innerHTML = `
        <div class="info-callout">
          <span><strong>${esc(ch.name)}</strong> currently has <strong>${critCount}</strong> active Critical ${critCount === 1 ? 'Injury' : 'Injuries'} → automatic <strong>+${critCount * 10}</strong> modifier on d100 roll.</span>
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="crit-extra-bonus">Extra Modifier (Vicious / Durable)</label>
            <input type="number" id="crit-extra-bonus" class="form-input mono" value="${extraBonus}" placeholder="e.g., 10 or -10" />
          </div>
          <div class="form-field">
            <label class="form-label" for="crit-manual-d100">Optional Manual d100 (1–100)</label>
            <input type="number" id="crit-manual-d100" class="form-input mono" min="1" max="100" value="${esc(manualD100)}" placeholder="Leave blank to roll" />
          </div>
        </div>
        <div class="flex-between wrap" style="gap:6px;">
          <span class="mono muted" style="font-size:10.5px;">Total Bonus: <strong>${totalBonus >= 0 ? `+${totalBonus}` : totalBonus}</strong></span>
          <div class="flex-row" style="gap:6px;">
            ${canUseRpgsAction() ? `
              <label class="rpgs-roll-toggle ${useRpgs ? '' : 'off'}">
                <input type="checkbox" id="crit-use-rpgs" ${useRpgs ? 'checked' : ''} style="margin:0;" />
                <span>${isRpgsReady() ? 'Roll in RPGS' : 'Roll in RPGS (via GM)'}</span>
              </label>` : ''}
            <button type="button" class="btn btn-sm btn-danger" id="crit-roll-btn">Roll d100 Critical Injury</button>
          </div>
        </div>
        ${rollOut ? `
          <div class="crit-roll-preview">
            <div class="flex-between wrap" style="gap:6px;">
              <strong style="color:#FCA5A5;font-size:12.5px;">${esc(rollOut.entry.name)} <span style="color:#FDE68A;">(${sevPips(rollOut.entry.severity)})</span></strong>
              <span class="mono" style="font-size:10.5px;">d100: <strong>${rollOut.rawRoll}</strong> ${rollOut.bonus >= 0 ? `+ ${rollOut.bonus}` : `− ${Math.abs(rollOut.bonus)}`} = <strong style="color:#FEF08A;">${rollOut.total}</strong>${rollOut.source === 'rpgsessions' ? ' <span class="rpgs-roll-origin-pill">RPGS</span>' : ''}</span>
            </div>
            <div style="font-size:10.8px;color:#FEE2E2;">${esc(rollOut.entry.effect)}</div>
          </div>` : ''}
      `;
      const extraInp = body.querySelector('#crit-extra-bonus');
      if (extraInp) extraInp.addEventListener('input', () => { extraBonus = Math.round(Number(extraInp.value) || 0); });
      const manInp = body.querySelector('#crit-manual-d100');
      if (manInp) manInp.addEventListener('input', () => { manualD100 = manInp.value; });
      const useCb = body.querySelector('#crit-use-rpgs');
      if (useCb) useCb.addEventListener('change', () => { useRpgs = useCb.checked; renderBody(body); });
      const applyBtn = el('crit-apply-btn');
      if (applyBtn) applyBtn.disabled = !rollOut;

      const rollBtn = body.querySelector('#crit-roll-btn');
      if (rollBtn) {
        rollBtn.addEventListener('click', async () => {
          extraBonus = Math.round(Number(body.querySelector('#crit-extra-bonus')?.value) || 0);
          manualD100 = String(body.querySelector('#crit-manual-d100')?.value || '').trim();
          const bonus = critCount * 10 + extraBonus;
          let rawRoll = 0;
          let total = 0;
          let source = 'local';
          let messageId = null;

          if (manualD100 !== '') {
            rawRoll = Math.max(1, Math.min(100, Math.round(Number(manualD100) || 1)));
            total = Math.max(1, rawRoll + bonus);
            source = 'manual';
          } else if (useRpgs && canUseRpgsAction()) {
            const orig = rollBtn.textContent;
            rollBtn.disabled = true;
            rollBtn.textContent = isRpgsReady() ? 'Rolling in RPGS...' : 'Rolling via GM...';
            const res = await executeRpgsAction('numbered_roll', {
              dice: ['d100'],
              bonus,
              description: `Critical Injury — ${ch.name} (${bonus >= 0 ? `+${bonus}` : bonus})`,
              actorId: ch.rpgsCharId || null
            });
            rollBtn.disabled = false;
            rollBtn.textContent = orig;
            if (!res.ok) {
              toast(res.error || 'RPG Sessions d100 roll failed — uncheck "Roll in RPGS" to roll locally.', 'warn');
              return;
            }
            rawRoll = Number(res.rawRoll) || 1;
            total = Math.max(1, Number(res.total) || (rawRoll + bonus));
            source = 'rpgsessions';
            messageId = res.messageId || null;
          } else {
            rawRoll = Math.floor(Math.random() * 100) + 1;
            total = Math.max(1, rawRoll + bonus);
          }
          const entry = D.lookupCriticalInjury(total);
          rollOut = { rawRoll, bonus, total, entry, source, messageId };
          renderBody(body);
        });
      }
    };

    openModal({
      title: `Roll Critical Injury — ${ch.name}`,
      bodyHtml: '',
      footerHtml: `
        <button type="button" class="btn" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="crit-apply-btn" disabled>Apply to ${esc(ch.name)}</button>
      `,
      onMount: body => {
        el('modal-cancel').addEventListener('click', closeModal);
        renderBody(body);
        el('crit-apply-btn').addEventListener('click', async () => {
          if (!rollOut) return;
          const applyBtn = el('crit-apply-btn');
          applyBtn.disabled = true;
          const newCrit = {
            id: `crit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: rollOut.entry.name,
            d100: rollOut.total,
            severity: rollOut.entry.severity,
            healed: false,
            description: rollOut.entry.effect,
            critTableName: 'Genesys Core'
          };
          ch.crits = Array.isArray(ch.crits) ? ch.crits : [];
          ch.crits.push(newCrit);
          ch.criticalInjuries = Math.max(
            ch.crits.filter(c => !c.healed).length,
            (Number(ch.criticalInjuries) || 0) + 1
          );
          ch.rpgsCritNames = ch.crits.filter(c => !c.healed).map(c => c.name);
          addLog(`CRITICAL INJURY (${ch.name}): Rolled ${rollOut.total} (d100 ${rollOut.rawRoll}${rollOut.bonus >= 0 ? `+${rollOut.bonus}` : rollOut.bonus}) — ${rollOut.entry.name} (${'◆'.repeat(rollOut.entry.severity)}): ${rollOut.entry.effect}`);
          saveState();
          renderAll();

          if (ch.rpgsCharId && canUseRpgsAction()) {
            const pRes = await executeRpgsAction('add_crit', {
              characterId: ch.rpgsCharId,
              crit: {
                name: newCrit.name,
                description: newCrit.description,
                severity: newCrit.severity,
                d100: newCrit.d100
              }
            });
            if (pRes.ok) {
              const createdId = pRes.data?.id || pRes.data?.item?.id || pRes.data?.data?.id;
              if (createdId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(createdId))) {
                newCrit.id = String(createdId);
                saveState();
              }
              toast(`Applied "${newCrit.name}" to ${ch.name} & pushed to RPG Sessions!`, 'cyan');
            } else if (!pRes.unavailable) {
              toast(`Applied locally, but RPG Sessions crit push failed: ${pRes.error || 'Error'}`, 'warn');
            }
          } else {
            toast(`Applied "${newCrit.name}" to ${ch.name}!`, 'warn');
          }

          if (canUseRpgsAction() && (!isRpgsReady() || window.BELLUM_RPGS.getConfig().autoPostChat !== false)) {
            executeRpgsAction('post_chat', {
              text: `🩸 **Critical Injury — ${ch.name}:** Rolled **${rollOut.total}** (d100 ${rollOut.rawRoll}${rollOut.bonus >= 0 ? ` + ${rollOut.bonus}` : ` − ${Math.abs(rollOut.bonus)}`}) → **${newCrit.name}** (${'◆'.repeat(newCrit.severity)})\n> ${newCrit.description}`
            });
          }
          closeModal();
        });
      }
    });
  }

  function adjustCharacterVital(ch, kind, delta) {
    if (!ch) return;
    if (!ch.rpgsVitals || typeof ch.rpgsVitals !== 'object') {
      ch.rpgsVitals = { wounds: { cur: 0, max: 12 }, strain: { cur: 0, max: 12 } };
    }
    const slot = kind === 'strain' ? 'strain' : 'wounds';
    const pair = ch.rpgsVitals[slot] || { cur: 0, max: 12 };
    const nextCur = Math.max(0, Math.min(99, Math.round((Number(pair.cur) || 0) + delta)));
    if (nextCur === pair.cur) return;
    ch.rpgsVitals[slot] = { cur: nextCur, max: Math.max(1, Math.round(Number(pair.max) || 12)) };
    saveState();
    renderCharHudPanel();
    schedulePushVitalsToRpgs(ch);
  }

  function renderCharHudPanel() {
    const panelEl = el('char-hud-panel');
    const headerWrap = el('char-hud-header-content');
    const bodyEl = el('char-hud-body');
    if (!headerWrap || !bodyEl) return;
    ensureCharacterData();

    const { char: ch, role } = getSelectedHudCharacter();
    const isCollapsed = Boolean(rightPanelCollapsed.charHud);
    const arrow = isCollapsed ? '▶' : '▼';

    if (!ch) {
      if (panelEl) panelEl.classList.remove('is-active-turn');
      headerWrap.innerHTML = `
        <div class="char-hud-row1">
          <div class="char-hud-identity">
            <button type="button" class="btn btn-xs" id="btn-toggle-char-hud" aria-expanded="${!isCollapsed}" aria-controls="char-hud-body">${arrow}</button>
            <h2 class="panel-title char-hud-name">My Character</h2>
          </div>
          <span class="muted" style="font-size:10px;">No characters yet</span>
        </div>`;
      bodyEl.innerHTML = `<div class="muted" style="font-size:10.5px;">Add a PC in the roster bar to track their sheet here.</div>`;
      return;
    }

    const initState = ensureInitiativeState();
    const isMyTurn = Boolean(!initState.phaseReady && initState.activeId && initState.activeId === ch.id);
    if (panelEl) panelEl.classList.toggle('is-active-turn', isMyTurn);

    const wCur = Math.max(0, Math.round(Number(ch.rpgsVitals?.wounds?.cur) || 0));
    const wMax = Math.max(1, Math.round(Number(ch.rpgsVitals?.wounds?.max) || 12));
    const sCur = Math.max(0, Math.round(Number(ch.rpgsVitals?.strain?.cur) || 0));
    const sMax = Math.max(1, Math.round(Number(ch.rpgsVitals?.strain?.max) || 12));
    const wPct = Math.min(100, Math.round((wCur / wMax) * 100));
    const sPct = Math.min(100, Math.round((sCur / sMax) * 100));
    const wZone = getVitalBarZoneClass(wCur, wMax);
    const sZone = getVitalBarZoneClass(sCur, sMax);
    const activeCrits = (Array.isArray(ch.crits) ? ch.crits : []).filter(cr => cr && !cr.healed);
    const critBadgeCount = Math.max(activeCrits.length, Number(ch.criticalInjuries) || 0);
    const charDefs = D.GENESYS_CHARACTERISTICS || [];
    const charAbbrByKey = Object.fromEntries(charDefs.map(c => [c.key, c.abbr]));
    const isNem = role === 'nemesis';
    const relayBadge = isRpgsRelayOnlyMode() && ch.rpgsCharId
      ? `<span class="char-hud-relay-pill" title="Rolls and Wounds/Strain updates relay through GM's RPG Sessions">RPGS Relay</span>`
      : '';

    headerWrap.innerHTML = `
      <div class="char-hud-row1">
        <div class="char-hud-identity">
          <button type="button" class="btn btn-xs" id="btn-toggle-char-hud" aria-expanded="${!isCollapsed}" aria-controls="char-hud-body" title="Expand or collapse Character Sheet">${arrow}</button>
          ${renderCharAvatarHtml(ch, isNem ? 'nemesis' : 'pc', 18)}
          <h2 class="panel-title char-hud-name" title="${esc(ch.name)}">${esc(ch.name)}</h2>
          ${isMyTurn ? `<span class="char-hud-turn-badge" title="Active turn in Initiative (Round ${initState.round}/${initState.roundsPerPhase})">It is your turn</span>` : ''}
          ${isNem ? `<span class="nem-fleet-tag">NEM</span>` : ''}
          ${critBadgeCount ? `<span class="nemesis-crit-pill" title="${critBadgeCount} active Critical ${critBadgeCount === 1 ? 'Injury' : 'Injuries'}">🩸${critBadgeCount}</span>` : ''}
          ${relayBadge}
        </div>
        <div class="char-hud-quick-actions panel-header-controls">
          <span class="char-hud-stat-pill soak" title="Soak Value">Soak ${ch.soak || 0}</span>
          <span class="char-hud-stat-pill def" title="Defense (Ranged / Melee)">Def ${ch.rangedDefense || 0}/${ch.meleeDefense || 0}</span>
          <button type="button" class="btn btn-xs btn-cyan" id="chud-use-skill" title="Pick a skill to roll for ${esc(ch.name)}">Use Skill</button>
          <button type="button" class="btn btn-xs btn-danger" id="chud-roll-crit" title="Roll d100 Critical Injury (+10 per active crit)">Roll Crit</button>
        </div>
      </div>
      <div class="char-hud-row2 panel-header-controls">
        <div class="vital-bar-box ${wCur > wMax ? 'exceeded' : ''}">
          <div class="vital-bar-head">
            <span class="vital-bar-label">Wounds</span>
            <div class="vital-bar-ctrl">
              <button type="button" class="btn btn-xs vital-step-btn" id="chud-w-dec" aria-label="Decrease wounds">−</button>
              <span class="vital-bar-val">${wCur}/${wMax}</span>
              <button type="button" class="btn btn-xs vital-step-btn" id="chud-w-inc" aria-label="Increase wounds">+</button>
            </div>
          </div>
          <div class="vital-bar-track"><div class="vital-bar-fill ${wZone}" style="width:${wPct}%;"></div></div>
        </div>
        <div class="vital-bar-box ${sCur > sMax ? 'exceeded' : ''}">
          <div class="vital-bar-head">
            <span class="vital-bar-label">Strain</span>
            <div class="vital-bar-ctrl">
              <button type="button" class="btn btn-xs vital-step-btn" id="chud-s-dec" aria-label="Decrease strain">−</button>
              <span class="vital-bar-val">${sCur}/${sMax}</span>
              <button type="button" class="btn btn-xs vital-step-btn" id="chud-s-inc" aria-label="Increase strain">+</button>
            </div>
          </div>
          <div class="vital-bar-track"><div class="vital-bar-fill ${sZone}" style="width:${sPct}%;"></div></div>
        </div>
      </div>`;

    headerWrap.querySelectorAll('.panel-header-controls').forEach(ctrl => {
      ctrl.addEventListener('click', e => e.stopPropagation());
    });
    el('chud-use-skill')?.addEventListener('click', () => openUseSkillModal(ch));
    el('chud-roll-crit')?.addEventListener('click', () => openRollCritModal(ch));
    el('chud-w-dec')?.addEventListener('click', () => adjustCharacterVital(ch, 'wounds', -1));
    el('chud-w-inc')?.addEventListener('click', () => adjustCharacterVital(ch, 'wounds', 1));
    el('chud-s-dec')?.addEventListener('click', () => adjustCharacterVital(ch, 'strain', -1));
    el('chud-s-inc')?.addEventListener('click', () => adjustCharacterVital(ch, 'strain', 1));

    const selectOpts = [
      `<optgroup label="Player Characters">${state.pcs.map(p => `<option value="pc:${esc(p.id)}" ${role === 'pc' && p.id === ch.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</optgroup>`
    ];
    if (isGM() && state.nemeses.length) {
      selectOpts.push(`<optgroup label="Enemy Nemeses (GM)">${state.nemeses.map(n => `<option value="nemesis:${esc(n.id)}" ${role === 'nemesis' && n.id === ch.id ? 'selected' : ''}>${esc(n.name)}${n.hiddenFromPlayers ? ' (Hidden)' : ''}</option>`).join('')}</optgroup>`);
    }
    const metaSubtitle = [ch.species, ch.career, ch.specialization].filter(Boolean).join(' · ');

    let tabHtml = '';
    if (charHudTab === 'skills') {
      const q = charHudSkillQuery.trim().toLowerCase();
      const allSkills = buildMergedSkillsForChar(ch).filter(sk => {
        if (charHudSkillFilter === 'trained' && sk.ranks <= 0) return false;
        if (q && !sk.name.toLowerCase().includes(q) && !sk.category.toLowerCase().includes(q)) return false;
        return true;
      }).sort((a, b) => (b.ranks > 0 ? 1 : 0) - (a.ranks > 0 ? 1 : 0) || a.name.localeCompare(b.name));
      tabHtml = `
        <div class="flex-between wrap" style="gap:5px;">
          <input type="text" id="chud-skill-search" class="form-input" value="${esc(charHudSkillQuery)}" placeholder="Filter skills..." style="flex:1;min-width:110px;padding:2px 6px;font-size:10px;" />
          <div class="filter-seg">
            <button type="button" class="filter-seg-btn ${charHudSkillFilter === 'trained' ? 'active' : ''}" data-chud-sf="trained">Trained</button>
            <button type="button" class="filter-seg-btn ${charHudSkillFilter === 'all' ? 'active' : ''}" data-chud-sf="all">All</button>
          </div>
        </div>
        <div class="char-hud-list">
          ${allSkills.length ? allSkills.map(sk => `
            <div class="char-hud-skill-row ${sk.ranks > 0 ? 'trained' : ''}">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${esc(sk.name)}</strong> <span class="muted">(${esc(charAbbrByKey[sk.characteristic] || sk.characteristic)} · R${sk.ranks})</span></span>
              <div class="flex-row" style="gap:5px;flex-shrink:0;">
                ${renderMiniDiceIcons(sk.pool)}
                <button type="button" class="btn btn-xs btn-cyan" style="padding:1px 6px;font-size:9.5px;" data-chud-roll-sk="${esc(sk.name)}">Roll</button>
              </div>
            </div>`).join('') : `<div class="muted" style="font-size:10px;">${charHudSkillFilter === 'trained' ? 'No trained skills yet — switch to All or sync from RPG Sessions.' : 'No matching skills.'}</div>`}
        </div>`;
    } else if (charHudTab === 'gear') {
      const wList = Array.isArray(ch.weapons) ? ch.weapons : [];
      const aList = Array.isArray(ch.armor) ? ch.armor : [];
      const gList = Array.isArray(ch.equipment) ? ch.equipment : [];
      tabHtml = `
        <div class="char-hud-section-lbl">Weapons (${wList.length})</div>
        <div class="char-hud-list">
          ${wList.length ? wList.map((w, idx) => {
            const wPool = w.dicePool || computeCharacterSkillPool(ch, w.skillName || 'Ranged (Light)', getDefaultSkillCharacteristic(w.skillName || 'Ranged (Light)', 'agility'));
            return `
              <div class="char-hud-weapon-card">
                <div class="flex-between wrap" style="gap:5px;">
                  <div><strong>${esc(w.name)}</strong> ${w.carryState ? `<span class="muted" style="font-size:9px;">(${esc(w.carryState)})</span>` : ''}</div>
                  <div class="flex-row" style="gap:5px;">
                    ${renderMiniDiceIcons(wPool)}
                    <button type="button" class="btn btn-xs btn-gold" style="padding:1px 6px;font-size:9.5px;" data-chud-roll-wpn="${idx}">Attack</button>
                  </div>
                </div>
                <div class="muted" style="font-size:9.3px;margin-top:2px;">
                  ${[
                    w.skillName ? esc(w.skillName) : '',
                    w.damageTotal != null ? `Dmg ${esc(w.damageTotal)}` : '',
                    w.critRating != null ? `Crit ${esc(w.critRating)}` : '',
                    w.range ? esc(w.range) : '',
                    (w.qualities || []).length ? esc(w.qualities.join(', ')) : ''
                  ].filter(Boolean).join(' · ')}
                </div>
              </div>`;
          }).join('') : '<div class="muted" style="font-size:10px;">No weapons listed.</div>'}
        </div>
        ${aList.length ? `
          <div class="char-hud-section-lbl">Armor (${aList.length})</div>
          <div class="char-hud-list">${aList.map(a => `
            <div class="char-hud-gear-row flex-between">
              <strong>${esc(a.name)}</strong>
              <span class="muted mono" style="font-size:9.5px;">Soak ${a.soak || 0} · Def ${a.defense || 0}</span>
            </div>`).join('')}</div>` : ''}
        <div class="char-hud-section-lbl">Equipment (${gList.length})</div>
        <div class="char-hud-list">
          ${gList.length ? gList.map(g => `
            <div class="char-hud-gear-row flex-between">
              <span>${esc(g.name)}</span>
              <span class="muted mono" style="font-size:9.5px;">${g.quantity > 1 ? `×${g.quantity}` : ''}${g.carryState ? ` ${esc(g.carryState)}` : ''}</span>
            </div>`).join('') : '<div class="muted" style="font-size:10px;">No equipment listed.</div>'}
        </div>`;
    } else {
      const mcDefs = D.MASS_COMBAT_TALENTS || {};
      const mcNames = new Set(Object.values(mcDefs).map(d => normSkillKey(d.name)));
      const tList = Array.isArray(ch.allTalents) ? [...ch.allTalents] : [];
      const seenT = new Set(tList.map(t => normSkillKey(t.name)));
      Object.entries(ch.talents || {}).forEach(([tid, rank]) => {
        if (Number(rank) <= 0) return;
        const def = mcDefs[tid];
        if (def && !seenT.has(normSkillKey(def.name))) {
          tList.push({ id: tid, name: def.name, ranked: Boolean(def.ranked), ranks: Number(rank), activationType: 'Mass Combat', summary: def.text, description: def.text });
        }
      });
      tabHtml = `
        <div class="char-hud-list">
          ${tList.length ? tList.map(t => {
            const isMc = mcNames.has(normSkillKey(t.name));
            return `
              <div class="char-hud-talent-card ${isMc ? 'mc-talent' : ''}">
                <div class="flex-between wrap" style="gap:4px;">
                  <strong>${esc(t.name)}${t.ranked && t.ranks > 1 ? ` (${t.ranks})` : ''}</strong>
                  <span class="muted" style="font-size:9px;">${isMc ? '⚔ Mass Combat' : esc(t.activationType || '')}</span>
                </div>
                ${(t.summary || t.description) ? `<div class="muted" style="font-size:9.4px;margin-top:2px;line-height:1.25;">${esc(t.summary || t.description)}</div>` : ''}
              </div>`;
          }).join('') : '<div class="muted" style="font-size:10px;">No talents yet — sync from RPG Sessions or edit character.</div>'}
        </div>`;
    }

    bodyEl.innerHTML = `
      <div class="char-hud-toolbar">
        <select id="chud-char-sel" class="form-select" aria-label="Select active character">${selectOpts.join('')}</select>
        <button type="button" class="btn btn-xs" id="chud-edit-btn">Edit ${isNem ? 'Nemesis' : 'PC'}</button>
        ${isGM() && isRpgsReady() && ch.rpgsCharId ? `<button type="button" class="btn btn-xs btn-cyan" id="chud-sync-btn" title="Refresh this character's sheet from RPG Sessions">Sync ↻</button>` : ''}
      </div>
      ${metaSubtitle ? `<div class="char-hud-meta">${esc(metaSubtitle)}</div>` : ''}
      <div class="char-hud-chars-strip">
        ${charDefs.map(c => `<div class="char-hud-char-tile" title="${esc(c.label)}"><span class="k">${esc(c.abbr)}</span><span class="v">${ch.characteristics?.[c.key] || 2}</span></div>`).join('')}
      </div>
      ${activeCrits.length ? `
        <div class="char-hud-crit-list">
          <div class="char-hud-section-lbl" style="color:#FCA5A5;">Active Critical Injuries (${activeCrits.length})</div>
          ${activeCrits.map((cr, idx) => `
            <div class="char-hud-crit-card">
              <div class="flex-between wrap" style="gap:4px;">
                <span><strong>${esc(cr.name)}</strong> <span style="color:#FDE68A;">${'◆'.repeat(Math.max(1, Math.min(4, Number(cr.severity) || 1)))}</span>${cr.d100 != null ? ` <span class="muted mono">(${cr.d100})</span>` : ''}</span>
                <button type="button" class="btn btn-xs" style="padding:0 5px;font-size:9px;" data-chud-heal-crit="${idx}" title="Mark Critical Injury as healed">Heal</button>
              </div>
              ${cr.description ? `<div class="muted" style="font-size:9.2px;margin-top:2px;">${esc(cr.description)}</div>` : ''}
            </div>`).join('')}
        </div>` : ''}
      <div class="char-hud-subtabs" role="tablist">
        <button type="button" class="char-hud-subtab ${charHudTab === 'skills' ? 'active' : ''}" data-chud-tab="skills">Skills</button>
        <button type="button" class="char-hud-subtab ${charHudTab === 'gear' ? 'active' : ''}" data-chud-tab="gear">Weapons &amp; Gear</button>
        <button type="button" class="char-hud-subtab ${charHudTab === 'talents' ? 'active' : ''}" data-chud-tab="talents">Talents</button>
      </div>
      ${tabHtml}
    `;

    el('chud-char-sel')?.addEventListener('change', e => {
      const [r, id] = String(e.target.value || '').split(':');
      if (id) {
        saveSelectedHudCharPref(r, id);
        renderCharHudPanel();
      }
    });
    el('chud-edit-btn')?.addEventListener('click', () => openCharacterEditorModal(role, ch.id));
    el('chud-sync-btn')?.addEventListener('click', async () => {
      const sb = el('chud-sync-btn');
      if (!sb || !ch.rpgsCharId) return;
      sb.disabled = true;
      sb.textContent = '...';
      const dRes = await window.BELLUM_RPGS.fetchCharacterDetail(ch.rpgsCharId);
      if (dRes.ok && dRes.character) {
        const mapped = window.BELLUM_RPGS.mapCharacterSheetToBellum(dRes.character, D.MASS_COMBAT_TALENTS);
        if (mapped && applyMappedSheetToChar(ch, mapped)) {
          saveState();
          renderAll();
          toast(`Synced ${ch.name} from RPG Sessions!`, 'cyan');
        }
      } else {
        toast(dRes.error || `Could not sync ${ch.name}.`, 'warn');
        sb.disabled = false;
        sb.textContent = 'Sync ↻';
      }
    });
    bodyEl.querySelectorAll('[data-chud-tab]').forEach(btn => {
      btn.addEventListener('click', () => { charHudTab = btn.dataset.chudTab; renderCharHudPanel(); });
    });
    bodyEl.querySelectorAll('[data-chud-sf]').forEach(btn => {
      btn.addEventListener('click', () => { charHudSkillFilter = btn.dataset.chudSf; renderCharHudPanel(); });
    });
    const skSearch = bodyEl.querySelector('#chud-skill-search');
    if (skSearch) {
      skSearch.addEventListener('input', () => {
        charHudSkillQuery = skSearch.value;
        const pos = skSearch.selectionStart;
        renderCharHudPanel();
        const nextInp = el('chud-skill-search');
        if (nextInp) { nextInp.focus(); try { nextInp.setSelectionRange(pos, pos); } catch { /* ignore */ } }
      });
    }
    bodyEl.querySelectorAll('[data-chud-roll-sk]').forEach(btn => {
      btn.addEventListener('click', () => openSkillRollForChar(ch, btn.dataset.chudRollSk));
    });
    bodyEl.querySelectorAll('[data-chud-roll-wpn]').forEach(btn => {
      btn.addEventListener('click', () => {
        const w = (ch.weapons || [])[Number(btn.dataset.chudRollWpn)];
        if (w) openWeaponRollForChar(ch, w);
      });
    });
    bodyEl.querySelectorAll('[data-chud-heal-crit]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const targetCrit = activeCrits[Number(btn.dataset.chudHealCrit)];
        if (!targetCrit) return;
        targetCrit.healed = true;
        const remActive = (ch.crits || []).filter(cr => cr && !cr.healed);
        ch.criticalInjuries = remActive.length;
        ch.rpgsCritNames = remActive.map(cr => cr.name);
        addLog(`Healed Critical Injury "${targetCrit.name}" on ${ch.name}.`);
        saveState();
        renderAll();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(targetCrit.id || ''));
        if (ch.rpgsCharId && isUuid && canUseRpgsAction()) {
          const hRes = await executeRpgsAction('heal_crit', { characterId: ch.rpgsCharId, critItemId: targetCrit.id, healed: true });
          if (hRes.ok) toast(`Marked "${targetCrit.name}" healed in RPG Sessions.`, 'cyan');
          else if (!hRes.unavailable) toast(`Healed locally; RPGS sync failed: ${hRes.error || 'Error'}`, 'warn');
        }
      });
    });
  }

  // ===== RENDER ALL =====
  function renderAll() {
    renderBanner();
    renderCrisisPanel();
    renderOverview();
    renderSidebar();
    renderHexMap();
    applyMapSearchHighlights();
    renderPcRoster();
    renderCharHudPanel();
    renderRegions();
    renderInitiativePanel();
    renderAbilitiesPanel();
    renderForces();
    renderTransitQueue();
    renderInactiveFleets();
    renderLiveResolutionSpectator();
  }

  // ===== EVENT WIRING =====
  function init() {
    el('btn-mode-player').addEventListener('click', () => {
      if (!hasGmAuthority()) return;
      state.meta.mode = 'player';
      toast('Previewing Player View (Allied fleets unlocked).', 'cyan');
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
      renderAll();
    });
    el('btn-mode-gm').addEventListener('click', () => {
      if (!hasGmAuthority()) return;
      state.meta.mode = 'gm';
      toast('Switched to GM Mode (all fleets & editing unlocked).', 'gold');
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
      renderAll();
    });

    const liveSyncBtn = el('btn-live-sync');
    if (liveSyncBtn) liveSyncBtn.addEventListener('click', openMultiplayerModal);

    el('btn-advance-session').addEventListener('click', confirmAdvanceSession);
    el('btn-timeline-view').addEventListener('click', openTimelineModal);
    el('btn-open-dice-roller').addEventListener('click', () => openGenesysDiceRollerModal());
    const expLogsBtn = el('btn-export-logs');
    if (expLogsBtn) expLogsBtn.addEventListener('click', openExportLogsModal);
    el('btn-day-plus-1').addEventListener('click', () => advanceDays(1));
    el('btn-day-plus-5').addEventListener('click', () => advanceDays(5));
    el('btn-resolve-phase').addEventListener('click', () => requestResolvePhase());
    el('btn-reset-phase').addEventListener('click', resetPhase);
    el('btn-edit-day').addEventListener('click', () => {
      if (!isGM()) return;
      const val = prompt('Set Current Day:', String(state.meta.currentDay));
      if (val !== null && val.trim() !== '') setDayManual(val);
    });
    el('btn-edit-session').addEventListener('click', () => {
      if (!isGM()) return;
      const val = prompt('Set Session Number:', String(state.meta.session));
      if (val !== null && val.trim() !== '') {
        state.meta.session = Math.max(1, Math.round(Number(val) || 39));
        ensureCurrentSessionSnapshot(state);
        saveState();
        renderAll();
      }
    });

    el('btn-toggle-sidebar').addEventListener('click', () => {
      sidebarCollapsed = !sidebarCollapsed;
      el('left-column').classList.toggle('sidebar-collapsed', sidebarCollapsed);
      el('btn-toggle-sidebar').textContent = sidebarCollapsed ? '▶' : '◀';
    });

    const rightPanelMap = {
      charHud: { panel: 'char-hud-panel', btn: 'btn-toggle-char-hud', header: 'char-hud-panel-header' },
      initiative: { panel: 'initiative-panel', btn: 'btn-toggle-initiative', header: 'initiative-panel-header' },
      activeFleets: { panel: 'active-fleets-panel', btn: 'btn-toggle-active-fleets', header: 'active-fleets-panel-header' },
      inactiveFleets: { panel: 'inactive-panel', btn: 'btn-toggle-inactive', header: 'inactive-panel-header' },
      abilities: { panel: 'abilities-panel', btn: 'btn-toggle-abilities', header: 'abilities-panel-header' }
    };

    const syncRightPanels = () => {
      Object.entries(rightPanelMap).forEach(([key, ids]) => {
        const collapsed = Boolean(rightPanelCollapsed[key]);
        const panel = el(ids.panel);
        const btn = el(ids.btn);
        if (panel) panel.classList.toggle('panel-collapsed', collapsed);
        if (btn) {
          btn.textContent = collapsed ? '▶' : '▼';
          btn.setAttribute('aria-expanded', String(!collapsed));
        }
      });

      // Dynamic relocation: if all 3 panels are open including Regional Abilities,
      // move Regional Abilities under Active Transit Queue on the left stack.
      const abPanel = el('abilities-panel');
      const leftStack = el('left-stack');
      const rightCol = el('right-column');
      const openCount = ['initiative', 'activeFleets', 'inactiveFleets', 'abilities']
        .filter(k => !rightPanelCollapsed[k]).length;
      const moveToLeft = openCount >= 3 && !rightPanelCollapsed.abilities;
      if (abPanel && leftStack && rightCol) {
        if (moveToLeft && abPanel.parentElement !== leftStack) {
          leftStack.appendChild(abPanel);
        } else if (!moveToLeft && abPanel.parentElement !== rightCol) {
          rightCol.appendChild(abPanel);
        }
      }

      const acBtn = el('btn-auto-collapse');
      const acLabel = el('auto-collapse-label');
      if (acBtn) {
        acBtn.classList.toggle('active', autoCollapse);
        acBtn.setAttribute('aria-pressed', String(autoCollapse));
      }
      if (acLabel) acLabel.textContent = `Auto Collapse: ${autoCollapse ? 'ON' : 'OFF'}`;
    };

    syncRightPanelsRef = syncRightPanels;

    const toggleRightPanel = key => {
      const isCurrentlyCollapsed = Boolean(rightPanelCollapsed[key]);
      if (autoCollapse && isCurrentlyCollapsed) {
        Object.keys(rightPanelCollapsed).forEach(k => { rightPanelCollapsed[k] = true; });
        rightPanelCollapsed[key] = false;
      } else {
        rightPanelCollapsed[key] = !isCurrentlyCollapsed;
      }
      syncRightPanels();
    };

    const acToggleBtn = el('btn-auto-collapse');
    if (acToggleBtn) {
      acToggleBtn.addEventListener('click', () => {
        autoCollapse = !autoCollapse;
        if (autoCollapse) {
          const openKeys = Object.keys(rightPanelCollapsed).filter(k => !rightPanelCollapsed[k]);
          if (openKeys.length > 1) {
            const keep = openKeys.includes('activeFleets') ? 'activeFleets' : openKeys[0];
            Object.keys(rightPanelCollapsed).forEach(k => { rightPanelCollapsed[k] = (k !== keep); });
          }
        }
        syncRightPanels();
      });
    }

    Object.entries(rightPanelMap).forEach(([key, ids]) => {
      const header = el(ids.header);
      if (header) header.addEventListener('click', () => toggleRightPanel(key));
    });

    document.querySelectorAll('.panel-header-controls').forEach(ctrl => {
      ctrl.addEventListener('click', e => e.stopPropagation());
    });

    document.querySelectorAll('[data-af-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeFleetsFilter = btn.dataset.afFilter;
        document.querySelectorAll('[data-af-filter]').forEach(b => b.classList.toggle('active', b.dataset.afFilter === activeFleetsFilter));
        renderForces();
      });
    });

    document.querySelectorAll('[data-inact-bonus]').forEach(btn => {
      btn.addEventListener('click', () => {
        inactiveBonusFilter = btn.dataset.inactBonus;
        document.querySelectorAll('[data-inact-bonus]').forEach(b => b.classList.toggle('active', b.dataset.inactBonus === inactiveBonusFilter));
        renderInactiveFleets();
      });
    });

    document.querySelectorAll('[data-inact-faction]').forEach(btn => {
      btn.addEventListener('click', () => {
        inactiveFactionFilter = btn.dataset.inactFaction;
        document.querySelectorAll('[data-inact-faction]').forEach(b => b.classList.toggle('active', b.dataset.inactFaction === inactiveFactionFilter));
        renderInactiveFleets();
      });
    });

    document.querySelectorAll('[data-ab-faction]').forEach(btn => {
      btn.addEventListener('click', () => {
        abilityFactionFilter = btn.dataset.abFaction;
        document.querySelectorAll('[data-ab-faction]').forEach(b => b.classList.toggle('active', b.dataset.abFaction === abilityFactionFilter));
        renderAbilitiesPanel();
      });
    });

    document.querySelectorAll('[data-ab-status]').forEach(btn => {
      btn.addEventListener('click', () => {
        abilityStatusFilter = btn.dataset.abStatus;
        document.querySelectorAll('[data-ab-status]').forEach(b => b.classList.toggle('active', b.dataset.abStatus === abilityStatusFilter));
        renderAbilitiesPanel();
      });
    });

    syncRightPanels();

    const movePartyPill = el('btn-move-party');
    movePartyPill.addEventListener('click', () => openMovePartyModal());
    movePartyPill.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMovePartyModal();
      }
    });
    movePartyPill.addEventListener('dragstart', e => {
      dragPayload = { type: 'party', id: 'all' };
      if (e.dataTransfer) e.dataTransfer.setData('text/plain', 'party');
    });
    movePartyPill.addEventListener('dragend', () => { dragPayload = null; });
    el('btn-travel-log').addEventListener('click', openTravelLogModal);
    const managePcsBtn = el('btn-manage-pcs');
    if (managePcsBtn) managePcsBtn.addEventListener('click', () => openPcManagerModal());
    const addPcBtn = el('btn-add-pc');
    if (addPcBtn) addPcBtn.addEventListener('click', () => openCharacterEditorModal('pc', null));
    const addNemBtn = el('btn-add-nemesis');
    if (addNemBtn) addNemBtn.addEventListener('click', () => openCharacterEditorModal('nemesis', null));
    const manageAbBtn = el('btn-manage-abilities');
    if (manageAbBtn) manageAbBtn.addEventListener('click', () => openAbilityRegistryModal());
    el('btn-combine-any').addEventListener('click', () => openCombineModal());
    el('btn-add-fleet').addEventListener('click', () => openFleetEditorModal(null, 'allied'));
    el('btn-add-inactive-fleet').addEventListener('click', () => openFleetEditorModal(null, 'inactive'));
    el('btn-hidden-fleets').addEventListener('click', openHiddenFleetsModal);
    el('btn-export-json').addEventListener('click', exportJson);
    el('btn-import-json').addEventListener('click', openImportJsonModal);
    el('btn-reset-state').addEventListener('click', openResetSessionModal);

    el('inactive-filter-input').addEventListener('input', e => {
      inactiveFilter = e.target.value;
      renderInactiveFleets();
    });

    el('json-file-input').addEventListener('change', e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const ta = el('import-json-textarea');
        if (ta) ta.value = String(reader.result || '');
        else applyImportedJson(String(reader.result || ''));
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    el('modal-close-btn').addEventListener('click', requestCloseModal);
    el('modal-backdrop').addEventListener('click', e => {
      if (e.target === el('modal-backdrop')) requestCloseModal();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !el('modal-backdrop').classList.contains('hidden')) {
        requestCloseModal();
      }
    });

    const computeFitZoom = () => {
      const svgEl = el('hex-map-svg');
      const stageEl = el('hex-stage');
      if (!svgEl || !stageEl) return 0.55;
      const vb = svgEl.viewBox && svgEl.viewBox.baseVal;
      const vbW = (vb && vb.width) ? vb.width : 646;
      const vbH = (vb && vb.height) ? vb.height : 945;
      const stageW = Math.max(200, stageEl.clientWidth - 20);
      const stageH = Math.max(200, stageEl.clientHeight - 16);
      // At width: 100%, SVG height = stageW * (vbH / vbW)
      const heightAt100 = stageW * (vbH / vbW);
      if (heightAt100 <= stageH) return 1;
      const fit = stageH / heightAt100;
      // Round down to nearest 5% so the entire map fits without scrolling, min 50%
      return Math.max(0.5, Math.min(1, Math.floor((fit * 100) / 5) * 5 / 100));
    };

    const applyMapZoom = next => {
      mapZoom = Math.min(2.5, Math.max(0.5, Math.round(next * 100) / 100));
      const svgEl = el('hex-map-svg');
      const stageEl = el('hex-stage');
      const readoutEl = el('btn-map-zoom-reset');
      if (svgEl) svgEl.style.width = `${Math.round(mapZoom * 100)}%`;
      if (stageEl) {
        const overflowsX = svgEl ? (stageEl.clientWidth * mapZoom > stageEl.clientWidth + 2) : mapZoom > 1;
        stageEl.style.justifyContent = overflowsX ? 'flex-start' : 'center';
      }
      if (readoutEl) readoutEl.textContent = `${Math.round(mapZoom * 100)}%`;
    };
    const zoomOutBtn = el('btn-map-zoom-out');
    const zoomInBtn = el('btn-map-zoom-in');
    const zoomResetBtn = el('btn-map-zoom-reset');
    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => applyMapZoom(mapZoom - 0.1));
    if (zoomInBtn) zoomInBtn.addEventListener('click', () => applyMapZoom(mapZoom + 0.1));
    if (zoomResetBtn) zoomResetBtn.addEventListener('click', () => applyMapZoom(computeFitZoom()));
    const hexStageEl = el('hex-stage');
    if (hexStageEl) {
      hexStageEl.addEventListener('wheel', e => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        applyMapZoom(mapZoom + (e.deltaY < 0 ? 0.1 : -0.1));
      }, { passive: false });
    }

    const mapSearchInput = el('map-search-input');
    const mapSearchClear = el('btn-map-search-clear');
    if (mapSearchInput) {
      mapSearchInput.addEventListener('input', e => {
        mapSearchQuery = e.target.value;
        renderMapSearchUI();
      });
      mapSearchInput.addEventListener('keydown', e => {
        if (e.key === 'Escape' && mapSearchQuery) {
          e.stopPropagation();
          mapSearchQuery = '';
          mapSearchInput.value = '';
          renderMapSearchUI();
        }
      });
    }
    if (mapSearchClear) {
      mapSearchClear.addEventListener('click', () => {
        mapSearchQuery = '';
        if (mapSearchInput) {
          mapSearchInput.value = '';
          mapSearchInput.focus();
        }
        renderMapSearchUI();
      });
    }

    const initAutoDaysBtn = el('btn-init-auto-days');
    if (initAutoDaysBtn) {
      initAutoDaysBtn.addEventListener('click', () => {
        if (!isGM()) return;
        const init = ensureInitiativeState();
        init.autoAdvanceDays = !init.autoAdvanceDays;
        saveState();
        renderAll();
        toast(`Auto +10d on Round 1 → 2: ${init.autoAdvanceDays ? 'ON' : 'OFF'}.`, init.autoAdvanceDays ? 'gold' : 'cyan');
      });
    }
    const initResetBtn = el('btn-init-reset-round');
    if (initResetBtn) {
      initResetBtn.addEventListener('click', () => {
        if (!isGM()) return;
        resetInitiativeForNewPhase(true);
        saveState();
        renderAll();
        toast('Initiative reset to Round 1/2.', 'cyan');
      });
    }

    ensureCharacterData();
    ensureInitiativeState();
    syncNemesisFogOfWar(true);
    const initRpgsBridge = () => {
      if (typeof window === 'undefined' || !window.BELLUM_RPGS) return;
      window.BELLUM_RPGS.init({
        getStoryPoints: () => state.storyPoints,
        hasGmAuthority,
        onRemotePool: applyRpgsStoryPoints,
        onStatusChange: () => {
          renderStoryPoints();
          renderCharHudPanel();
          if (window.BELLUM_SYNC && hasGmAuthority()) {
            window.BELLUM_SYNC.setRpgsRelayAvailable(window.BELLUM_RPGS.isConnected());
          }
        },
        onConnectedExtras: ({ isAuto }) => syncAllLinkedCharactersFromRpgs({ quiet: isAuto })
      });
    };
    if (typeof window !== 'undefined' && window.BELLUM_SYNC) {
      window.BELLUM_SYNC.init({
        getState: () => state,
        applyRemoteSlices,
        applyRemoteLiveResolution,
        onRpgsRelayRequest: handleIncomingRpgsRelayRequest,
        onStatusChange: st => {
          const prevRole = sessionRole;
          sessionRole = st.sessionRole || 'gm';
          if (sessionRole === 'player') state.meta.mode = 'player';
          updateSyncBannerUI(st);
          if (prevRole !== sessionRole) renderAll();
          else renderCharHudPanel();
        },
        onPresenceChange: () => {
          updateSyncBannerUI();
          renderCharHudPanel();
        }
      }).then(res => {
        if (res && res.role) {
          const prev = sessionRole;
          sessionRole = res.role;
          if (sessionRole === 'player') state.meta.mode = 'player';
          updateSyncBannerUI();
          if (prev !== sessionRole) renderAll();
        }
      }).finally(initRpgsBridge);
    } else {
      initRpgsBridge();
    }
    renderAll();
    requestAnimationFrame(() => applyMapZoom(computeFitZoom()));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
