/**
 * 第 56 層 帕尼村與巨樹古道 — aincrad-save 遷移 world 形狀與合併邏輯（A 方案）
 *
 * A 方案邊界（Jimmy 2026-12-30 拍板，沿 55 試點模式）：
 * - 共用存檔只共用「身分（player.handle，由模組處理）＋通關/獎勵領取紀錄」
 *   （progression.cleared_bosses、last_attack_bonuses、reward_claims）。
 * - 等級（本層顯示 Lv75，無升級系統）、珂爾（起始 120，武器價 260–880 的
 *   本層小尺度不動）、武器持有/裝備、物品欄、護送/搖籃曲線索/石像階段、
 *   寶箱/石碑/觀景收集、Boss 紀錄全部留在 floor056_world，
 *   不寫 player.col / player.level / inventory，不改任何物價與數值。
 *
 * 舊 localStorage 兩鍵（sao56-expansion-v1 / sao56-boss-record）以
 * w.once('old-save-v1') 一次性遷移，舊鍵保留不刪、遷移後不再寫入
 * （共用存檔不可用時才退回舊鍵續存，見 mode='legacy'）。
 * sao-audio-56（音量/語音偏好）依 MIGRATION.md 留在本地，不遷移。
 *
 * 雙分頁：每次 patch 都從 w.world() 最新內容逐欄合併（收集聯集、旗標 OR、
 * 石像階段取大、珂爾/物品數量/Boss 通關與死亡次數用差額），
 * 不把開頁時的整份快照寫回去。原本錢與武器同寫一筆 JSON 的防護，
 * 遷移後由 w.claimReward 同筆扣 world.col＋登記武器持有承接（買武器只扣一次）。
 * 一次性獎勵（寶箱、護送委託、Boss 首通）走 w.claimReward，發獎與紀錄同筆寫入。
 * 他分頁重新開始/匯入（onReplaced）時本頁停寫並提示重載，不再寫入正式主檔，
 * 也不退回寫舊鍵（避免舊進度復活）；基底含上游 #1110 預設保護。
 *
 * API 簽名依上游 docs/shared/aincrad-save/save.js（2026-12-30 main 實查）：
 * openSave({floor, onReplaced, onStorageIssue}) → {load, patch, onChange, close, dev}
 * patch 回呼 w：w.once(name, fn, {afterRestart}) / w.claimReward(id, fn) /
 * w.world() / w.setWorld(obj) / w.enterFloor() / w.clearBoss() /
 * w.addLastAttackBonus(id) 皆同步；load/patch 回 Promise 且不丟例外（結果物件）。
 */

export const FLOOR = 56;
export const OLD_KEYS = {
  expansion: "sao56-expansion-v1",
  boss: "sao56-boss-record",
};
export const START_COL = 120;   // config.js EXP56.startCoins，本遷移不改數值
export const FLOOR_LEVEL = 75;  // shared-menu 顯示等級；本層無升級系統，只登記在 world
export const STARTER_WEAPON = "watch-sword";
export const LA_ID = "la-f056-gatekeeper-greatsword";
export const BOSS_FIRST_REWARD = "boss-first-clear";
export const ESCORT_REWARD = "escort-reward";
const COLLECT_KINDS = ["chest", "stele", "view"];

/** claimReward id 規則：小寫英數開頭，後續可用 _ . -（save.js REWARD_ID_RE）。
 *  56 寶箱 id 本身已是 chest-*，直接清洗使用，不再加前綴。 */
export function chestRewardId(chestId) {
  const clean = String(chestId).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^[^a-z0-9]+/, "");
  return clean || "chest-unknown";
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const intOr = (v, fallback) => (Number.isFinite(v) ? Math.round(v) : fallback);
export const nonNegInt = (v, fallback = 0) => Math.max(0, intOr(v, fallback));
const idList = (v) => (Array.isArray(v)
  ? [...new Set(v.filter((x) => typeof x === "string" || typeof x === "number").map(String))]
  : []);
const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];
const countMap = (v) => {
  const out = {};
  if (isObj(v)) for (const [k, n] of Object.entries(v)) if (nonNegInt(n) > 0) out[k] = nonNegInt(n);
  return out;
};

export function defaultWorld() {
  return {
    v: 1,
    level: FLOOR_LEVEL,
    col: null, // null = 尚未登記（新玩家用 START_COL，第一次存檔才寫入）
    inventory: {},
    escortDone: false,
    clueLullaby: false,
    statueStage: 0,
    collected: { chest: [], stele: [], view: [] },
    weapons: { ownedWeapons: [STARTER_WEAPON], equippedWeapon: STARTER_WEAPON },
    boss: { clears: 0, deaths: 0, bestTime: null, la: false, lastClear: null },
  };
}

/** 把任意來源（world / 舊鍵組裝）整理成固定形狀；看不懂的欄位丟棄，數值夾回合理範圍。 */
export function normalizeWorld(raw) {
  const d = defaultWorld();
  if (!isObj(raw)) return d;
  const collected = {};
  for (const kind of COLLECT_KINDS) collected[kind] = idList(raw.collected?.[kind]);
  const owned = idList(raw.weapons?.ownedWeapons);
  if (!owned.includes(STARTER_WEAPON)) owned.unshift(STARTER_WEAPON);
  const equipped = typeof raw.weapons?.equippedWeapon === "string" && owned.includes(raw.weapons.equippedWeapon)
    ? raw.weapons.equippedWeapon : STARTER_WEAPON;
  return {
    v: 1,
    level: nonNegInt(raw.level, FLOOR_LEVEL) || FLOOR_LEVEL,
    col: Number.isFinite(raw.col) ? nonNegInt(raw.col) : null,
    inventory: countMap(raw.inventory),
    escortDone: raw.escortDone === true,
    clueLullaby: raw.clueLullaby === true,
    statueStage: Math.min(2, nonNegInt(raw.statueStage)),
    collected,
    weapons: { ownedWeapons: owned, equippedWeapon: equipped },
    boss: {
      clears: nonNegInt(raw.boss?.clears),
      deaths: nonNegInt(raw.boss?.deaths),
      bestTime: Number.isFinite(raw.boss?.bestTime) ? Math.max(0, raw.boss.bestTime) : null,
      la: raw.boss?.la === true,
      lastClear: typeof raw.boss?.lastClear === "string" ? raw.boss.lastClear : null,
    },
  };
}

/** 舊兩鍵（已解析物件或 null）組裝成 world 形狀。舊 expansion 鍵的收集欄位是
 *  chests/stelae/views 陣列（minigames.js save() 形狀），在此對應到 collected。 */
export function worldFromLegacy(legacy) {
  const exp = isObj(legacy?.expansion) ? legacy.expansion : {};
  return normalizeWorld({
    col: Number.isFinite(exp.coins) ? exp.coins : null,
    inventory: exp.inventory,
    escortDone: exp.escortDone,
    clueLullaby: exp.clueLullaby,
    statueStage: exp.statueStage,
    collected: { chest: exp.chests, stele: exp.stelae, view: exp.views },
    weapons: {
      ownedWeapons: exp.ownedWeapons,
      equippedWeapon: exp.equippedWeapon,
    },
    boss: isObj(legacy?.boss) ? legacy.boss : undefined,
  });
}

/**
 * 遷移合併：existing 是共用存檔裡已有的 floor056_world（可能已用新版玩過一段），
 * legacyWorld 是舊鍵進度。原則：完成過的不倒退（收集聯集、通關取大、最佳取小），
 * 珂爾以 existing 為準（避免已花掉的錢因遷移復活/重複發放），existing 未登記才用舊值。
 */
export function mergeMigration(existingRaw, legacyWorld) {
  const cur = normalizeWorld(existingRaw);
  const old = normalizeWorld(legacyWorld);
  const hasExisting = isObj(existingRaw);
  const collected = {};
  for (const kind of COLLECT_KINDS) collected[kind] = union(cur.collected[kind], old.collected[kind]);
  const inventory = { ...old.inventory };
  for (const [k, v] of Object.entries(cur.inventory)) inventory[k] = Math.max(inventory[k] || 0, v);
  const owned = union(cur.weapons.ownedWeapons, old.weapons.ownedWeapons);
  const bests = [cur.boss.bestTime, old.boss.bestTime].filter((v) => v !== null);
  return {
    v: 1,
    level: cur.level,
    col: hasExisting && cur.col !== null ? cur.col : old.col,
    inventory,
    escortDone: cur.escortDone || old.escortDone,
    clueLullaby: cur.clueLullaby || old.clueLullaby,
    statueStage: Math.max(cur.statueStage, old.statueStage),
    collected,
    weapons: {
      ownedWeapons: owned,
      equippedWeapon: hasExisting && owned.includes(cur.weapons.equippedWeapon) ? cur.weapons.equippedWeapon : old.weapons.equippedWeapon,
    },
    boss: {
      clears: Math.max(cur.boss.clears, old.boss.clears),
      deaths: Math.max(cur.boss.deaths, old.boss.deaths),
      bestTime: bests.length ? Math.min(...bests) : null,
      la: cur.boss.la || old.boss.la,
      lastClear: [cur.boss.lastClear, old.boss.lastClear].filter(Boolean).sort().pop() || null,
    },
  };
}

/** 雙分頁逐欄合併：latest 是主檔最新 world，slices 是本頁要寫的片段，base 是本頁上次基準。 */
export function mergeSlices(latestRaw, slices, base) {
  const next = normalizeWorld(latestRaw);
  if (slices.collected) {
    const s = normalizeWorld({ collected: slices.collected }).collected;
    for (const kind of COLLECT_KINDS) next.collected[kind] = union(next.collected[kind], s[kind]);
  }
  if (slices.flags) {
    next.escortDone = next.escortDone || slices.flags.escortDone === true;
    next.clueLullaby = next.clueLullaby || slices.flags.clueLullaby === true;
    next.statueStage = Math.max(next.statueStage, Math.min(2, nonNegInt(slices.flags.statueStage)));
  }
  if (slices.inventory) {
    // 差額寫法：本頁多拿/少掉多少就加減多少，別頁同時的增減不會被蓋掉。
    const local = countMap(slices.inventory);
    const keys = new Set([...Object.keys(local), ...Object.keys(base?.inventory || {})]);
    for (const k of keys) {
      const delta = (local[k] || 0) - (base?.inventory?.[k] || 0);
      if (!delta) continue;
      const v = nonNegInt((next.inventory[k] || 0) + delta);
      if (v > 0) next.inventory[k] = v; else delete next.inventory[k];
    }
  }
  if (slices.weapons) {
    const s = normalizeWorld({ weapons: slices.weapons }).weapons;
    next.weapons.ownedWeapons = union(next.weapons.ownedWeapons, s.ownedWeapons);
    if (next.weapons.ownedWeapons.includes(s.equippedWeapon))
      next.weapons.equippedWeapon = s.equippedWeapon;
  }
  if (slices.boss) {
    const s = normalizeWorld({ boss: slices.boss }).boss;
    next.boss.clears += Math.max(0, s.clears - nonNegInt(base?.boss?.clears));
    next.boss.deaths += Math.max(0, s.deaths - nonNegInt(base?.boss?.deaths));
    const bests = [next.boss.bestTime, s.bestTime].filter((v) => v !== null);
    next.boss.bestTime = bests.length ? Math.min(...bests) : null;
    next.boss.la = next.boss.la || s.la;
    if (s.lastClear && (!next.boss.lastClear || s.lastClear > next.boss.lastClear))
      next.boss.lastClear = s.lastClear;
  }
  if (slices.wallet && Number.isFinite(slices.wallet.col)) {
    // 差額寫法：本頁花/賺多少就加減多少，別頁同時的增減不會被蓋掉。
    const baseVal = base?.wallet?.col;
    if (next.col === null || !Number.isFinite(baseVal)) next.col = nonNegInt(slices.wallet.col);
    else next.col = nonNegInt(next.col + (Math.round(slices.wallet.col) - Math.round(baseVal)));
  }
  return next;
}
