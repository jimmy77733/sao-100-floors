/**
 * 第 55 層 鋼鐵要塞格朗札姆 — aincrad-save 試點 world 形狀與合併邏輯（S06，A 方案）
 *
 * A 方案邊界（Jimmy 2026-12-30 拍板）：
 * - 共用存檔只共用「身分（player.handle，由模組處理）＋通關/獎勵領取紀錄」
 *   （progression.cleared_bosses、last_attack_bonuses、reward_claims）。
 * - 等級（本層顯示 Lv74，無升級系統）、Col（起始 128,400）、武器持有/裝備、
 *   收集/魚圖鑑/補給日期/Boss 紀錄全部留在 floor055_world，
 *   不寫 player.col / player.level / inventory，不改任何物價與數值。
 *
 * 舊 localStorage 三鍵（sao055-expansion-v1 / sao055-weapons-v1 /
 * sao055-boss-ironlord）以 w.once('old-save-v1') 一次性遷移，舊鍵保留不刪、
 * 遷移後不再寫入（共用存檔不可用時才退回舊鍵續存，見 mode='legacy'）。
 * sao-audio-055（音量/語音偏好）依 MIGRATION.md 留在本地，不遷移。
 *
 * 雙分頁：每次 patch 都從 w.world() 最新內容逐欄合併（收集聯集、魚圖鑑取大、
 * Col/回復結晶/水晶錠用差額、Boss 通關次數用差額），不把開頁時的整份快照寫回去。
 * 一次性獎勵（寶箱、冰晶全收集、Boss 首通）走 w.claimReward，發獎與紀錄同筆寫入。
 * 他分頁重新開始/匯入（onReplaced）時本頁停寫並提示重載，不再寫入正式主檔，
 * 也不退回寫舊鍵（避免舊進度復活）。
 *
 * API 簽名依上游 docs/shared/aincrad-save/save.js（2026-12-30 main 實查）：
 * openSave({floor, onReplaced, onStorageIssue}) → {load, patch, onChange, close, dev}
 * patch 回呼 w：w.once(name, fn, {afterRestart}) / w.claimReward(id, fn) /
 * w.world() / w.setWorld(obj) / w.enterFloor() / w.clearBoss() /
 * w.addLastAttackBonus(id) 皆同步；load/patch 回 Promise 且不丟例外（結果物件）。
 */

export const FLOOR = 55;
export const OLD_KEYS = {
  expansion: "sao055-expansion-v1",
  weapons: "sao055-weapons-v1",
  boss: "sao055-boss-ironlord",
};
export const START_COL = 128400; // player.js 起始 Col，本試點不改數值
export const FLOOR_LEVEL = 74;    // shared-menu 顯示等級；本層無升級系統，只登記在 world
export const LA_ID = "la-f055-ironlord-hammer";
export const BOSS_FIRST_REWARD = "boss-first-clear";
export const ICE_ALL_REWARD = "ice-all-10";
const ONCE_NAME = "old-save-v1";
const COLLECT_KINDS = ["crystal", "badge", "ice", "chest", "view"];

/** claimReward id 規則：小寫英數開頭，後續可用 _ . -（save.js REWARD_ID_RE）。 */
export function chestRewardId(chestId) {
  const clean = String(chestId).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^[^a-z0-9]+/, "");
  return `chest-${clean || "unknown"}`;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const intOr = (v, fallback) => (Number.isFinite(v) ? Math.round(v) : fallback);
export const nonNegInt = (v, fallback = 0) => Math.max(0, intOr(v, fallback));
const idList = (v) => (Array.isArray(v)
  ? [...new Set(v.filter((x) => typeof x === "string" || typeof x === "number").map(String))]
  : []);
const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];

export function defaultWorld() {
  return {
    v: 1,
    level: FLOOR_LEVEL,
    col: null, // null = 尚未登記（新玩家用 START_COL，第一次存檔才寫入）
    heal: 3,
    ingot: 0,
    expansion: {
      collected: { crystal: [], badge: [], ice: [], chest: [], view: [] },
      fish: {},
      supplyDay: null,
      revealed: false,
    },
    weapons: { ownedWeapons: ["standard-sword"], equippedWeapon: "standard-sword" },
    boss: { clears: 0, best: null, la: false },
  };
}

/** 把任意來源（world / 舊鍵組裝）整理成固定形狀；看不懂的欄位丟棄，數值夾回合理範圍。 */
export function normalizeWorld(raw) {
  const d = defaultWorld();
  if (!isObj(raw)) return d;
  const exp = isObj(raw.expansion) ? raw.expansion : {};
  const collected = {};
  for (const kind of COLLECT_KINDS) collected[kind] = idList(exp.collected?.[kind]);
  const fish = {};
  if (isObj(exp.fish)) for (const [k, v] of Object.entries(exp.fish)) fish[k] = nonNegInt(v);
  const owned = idList(raw.weapons?.ownedWeapons);
  if (!owned.includes("standard-sword")) owned.unshift("standard-sword");
  const equipped = typeof raw.weapons?.equippedWeapon === "string" && owned.includes(raw.weapons.equippedWeapon)
    ? raw.weapons.equippedWeapon : "standard-sword";
  return {
    v: 1,
    level: nonNegInt(raw.level, FLOOR_LEVEL) || FLOOR_LEVEL,
    col: Number.isFinite(raw.col) ? nonNegInt(raw.col) : null,
    heal: nonNegInt(raw.heal, d.heal),
    ingot: nonNegInt(raw.ingot, 0),
    expansion: {
      collected,
      fish,
      supplyDay: typeof exp.supplyDay === "string" ? exp.supplyDay : null,
      revealed: exp.revealed === true,
    },
    weapons: { ownedWeapons: owned, equippedWeapon: equipped },
    boss: {
      clears: nonNegInt(raw.boss?.clears),
      best: Number.isFinite(raw.boss?.best) ? Math.max(0, Math.round(raw.boss.best)) : null,
      la: raw.boss?.la === true,
    },
  };
}

/** 舊三鍵（已解析物件或 null）組裝成 world 形狀。 */
export function worldFromLegacy(legacy) {
  const exp = isObj(legacy?.expansion) ? legacy.expansion : {};
  return normalizeWorld({
    col: Number.isFinite(exp.col) ? exp.col : null,
    expansion: {
      collected: exp.collected,
      fish: exp.fish,
      supplyDay: exp.supplyDay,
      revealed: exp.revealed,
    },
    weapons: isObj(legacy?.weapons) ? legacy.weapons : undefined,
    boss: isObj(legacy?.boss) ? legacy.boss : undefined,
  });
}

/**
 * 遷移合併：existing 是共用存檔裡已有的 floor055_world（可能已用新版玩過一段），
 * legacyWorld 是舊鍵進度。原則：完成過的不倒退（收集聯集、通關取大、最佳取小），
 * Col 以 existing 為準（避免已花掉的錢因遷移復活/重複發放），existing 未登記才用舊值。
 */
export function mergeMigration(existingRaw, legacyWorld) {
  const cur = normalizeWorld(existingRaw);
  const old = normalizeWorld(legacyWorld);
  const hasExisting = isObj(existingRaw);
  const collected = {};
  for (const kind of COLLECT_KINDS) collected[kind] = union(cur.expansion.collected[kind], old.expansion.collected[kind]);
  const fish = { ...old.expansion.fish };
  for (const [k, v] of Object.entries(cur.expansion.fish)) fish[k] = Math.max(fish[k] || 0, v);
  const owned = union(cur.weapons.ownedWeapons, old.weapons.ownedWeapons);
  const bests = [cur.boss.best, old.boss.best].filter((v) => v !== null);
  return {
    v: 1,
    level: cur.level,
    col: hasExisting && cur.col !== null ? cur.col : old.col,
    heal: hasExisting ? cur.heal : old.heal,
    ingot: hasExisting ? Math.max(cur.ingot, old.ingot) : old.ingot,
    expansion: {
      collected,
      fish,
      supplyDay: [cur.expansion.supplyDay, old.expansion.supplyDay].filter(Boolean).sort().pop() || null,
      revealed: cur.expansion.revealed || old.expansion.revealed,
    },
    weapons: {
      ownedWeapons: owned,
      equippedWeapon: hasExisting && owned.includes(cur.weapons.equippedWeapon) ? cur.weapons.equippedWeapon : old.weapons.equippedWeapon,
    },
    boss: {
      clears: Math.max(cur.boss.clears, old.boss.clears),
      best: bests.length ? Math.min(...bests) : null,
      la: cur.boss.la || old.boss.la,
    },
  };
}

/** 雙分頁逐欄合併：latest 是主檔最新 world，slices 是本頁要寫的片段，base 是本頁上次基準。 */
export function mergeSlices(latestRaw, slices, base) {
  const next = normalizeWorld(latestRaw);
  if (slices.expansion) {
    const s = normalizeWorld({ expansion: slices.expansion }).expansion;
    for (const kind of COLLECT_KINDS)
      next.expansion.collected[kind] = union(next.expansion.collected[kind], s.collected[kind]);
    for (const [k, v] of Object.entries(s.fish))
      next.expansion.fish[k] = Math.max(next.expansion.fish[k] || 0, v);
    if (s.supplyDay && (!next.expansion.supplyDay || s.supplyDay > next.expansion.supplyDay))
      next.expansion.supplyDay = s.supplyDay;
    next.expansion.revealed = next.expansion.revealed || s.revealed;
  }
  if (slices.weapons) {
    const s = normalizeWorld({ weapons: slices.weapons }).weapons;
    next.weapons.ownedWeapons = union(next.weapons.ownedWeapons, s.ownedWeapons);
    if (next.weapons.ownedWeapons.includes(s.equippedWeapon))
      next.weapons.equippedWeapon = s.equippedWeapon;
  }
  if (slices.boss) {
    const s = normalizeWorld({ boss: slices.boss }).boss;
    const delta = Math.max(0, s.clears - nonNegInt(base?.boss?.clears));
    next.boss.clears += delta;
    const bests = [next.boss.best, s.best].filter((v) => v !== null);
    next.boss.best = bests.length ? Math.min(...bests) : null;
    next.boss.la = next.boss.la || s.la;
  }
  if (slices.wallet) {
    // 差額寫法：本頁花/賺多少就加減多少，別頁同時的增減不會被蓋掉。
    for (const key of ["col", "heal", "ingot"]) {
      const local = slices.wallet[key];
      if (!Number.isFinite(local)) continue;
      const baseVal = base?.wallet?.[key];
      if (next[key] === null || !Number.isFinite(baseVal)) next[key] = nonNegInt(local);
      else next[key] = nonNegInt(next[key] + (Math.round(local) - Math.round(baseVal)));
    }
  }
  return next;
}

