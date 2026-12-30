/**
 * 第 47 層 回憶之丘與繁花之城 — aincrad-save 遷移 world 形狀與合併邏輯（A 方案）
 *
 * A 方案邊界（沿 55 層試點，Jimmy 2026-12-30 拍板）：
 * - 共用存檔只共用「身分（player.handle，由模組處理）＋通關/獎勵領取紀錄」
 *   （progression.cleared_bosses、last_attack_bonuses、reward_claims）。
 * - 等級（本層顯示 Lv47、HP 8450，無升級系統）、Col（起始 12,480）、
 *   武器持有/裝備、探索收集/旅館存檔/Boss 紀錄全部留在 floor047_world，
 *   不寫 player.col / player.level / inventory，不改任何物價與數值尺度。
 *
 * 舊 localStorage 鍵以 w.once('old-save-v1') 一次性遷移，舊鍵保留不刪、
 * 遷移後不再寫入（共用存檔不可用時才退回舊鍵續存，見 shared-save.js mode='legacy'）：
 *   sao_f47_v2_save（更舊 sao47-expansion-v1）→ world.expansion + world.col
 *   sao_f47_weapons_v1（owned/equipped）      → world.weapons
 *   sao_f47_v2_save_boss（更舊 sao47-boss）   → world.boss（clears/deaths/best）
 *
 * 雙分頁：每次 patch 都從 w.world() 最新內容逐欄合併（收集聯集、計數差額、
 * Col 差額、Boss 次數差額、開關/旅館存檔只在本頁改過時才套用），
 * 不把開頁時的整份快照寫回去。一次性獎勵（寶箱、溫室首開、Boss 首通、
 * 武器購買）走 w.claimReward，發獎/扣款與紀錄同筆寫入。
 * 他分頁重新開始/匯入（onReplaced）時本頁停寫並提示重載，不退回寫舊鍵。
 *
 * 旅館存檔一致性：讀檔只還原位置/HP，武器取「目前持有 ∪ 快照」、
 * Col 保留目前值（resolveInnLoad）。存檔後打 Boss 掉落的繁花女王之冠
 * 不會因讀檔消失，存檔後買武器也不會因讀檔退費白拿。
 *
 * API 簽名依上游 docs/shared/aincrad-save/save.js（2026-12-30 main 實查，
 * 含 #1110 未接 onReplaced 的舊分頁預設保護）。
 */

export const FLOOR = 47;
export const OLD_KEYS = {
  expansion: "sao_f47_v2_save",
  expansionLegacy: "sao47-expansion-v1",
  weapons: "sao_f47_weapons_v1",
  boss: "sao_f47_v2_save_boss",
  bossLegacy: "sao47-boss",
};
export const START_COL = 12480; // player.js 起始 Col，本遷移不改數值
export const FLOOR_LEVEL = 47;  // index.html 顯示 Lv.47；本層無升級系統，只登記在 world
export const STARTER_WEAPON = "dew-blade";
export const BOSS_DROP_WEAPON = "flora-crown"; // 繁花女王之冠（Boss 掉落或 12,800 Col 購買）
export const LA_ID = "la-f047-flora-crown";
export const BOSS_FIRST_REWARD = "boss-first-clear";
export const GREENHOUSE_FIRST_REWARD = "greenhouse-first-bloom";
const LIST_KINDS = ["chests", "seeds", "viewpoints", "visited", "milestones"];
const DELTA_COUNTERS = ["petals", "wishes", "greenhouseBlooms", "rareFlowers"];
const TOGGLES = ["lampOn", "windmillOn", "waterwheelOn", "campfireLit"];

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
const bestOf = (a, b) => {
  const vals = [a, b].filter((v) => Number.isFinite(v) && v > 0);
  return vals.length ? Math.min(...vals) : 0; // best=0 表示尚無紀錄（舊鍵形狀）
};

export function defaultExpansion() {
  return {
    chests: [], seeds: [], viewpoints: [], petals: 0, visited: [],
    wishes: 0, bouquetBest: 0, greenhouseBlooms: 0, rareFlowers: 0,
    milestones: [], petalTrail: false, flowerCrown: false, lampOn: true,
    windmillOn: true, waterwheelOn: true, campfireLit: false, innSave: null,
  };
}
export function defaultWorld() {
  return {
    v: 1,
    level: FLOOR_LEVEL,
    col: null, // null = 尚未登記（新玩家用 START_COL，第一次存檔才寫入）
    expansion: defaultExpansion(),
    weapons: { owned: [STARTER_WEAPON], equipped: STARTER_WEAPON },
    boss: { clears: 0, deaths: 0, best: 0 },
  };
}

function normalizeInnSave(raw) {
  if (!isObj(raw) || !Number.isFinite(raw.x) || !Number.isFinite(raw.z)) return null;
  return {
    x: raw.x, z: raw.z, yaw: Number.isFinite(raw.yaw) ? raw.yaw : 0,
    hp: nonNegInt(raw.hp), col: nonNegInt(raw.col), stage: nonNegInt(raw.stage),
    weapons: isObj(raw.weapons) && Array.isArray(raw.weapons.owned)
      ? { owned: idList(raw.weapons.owned),
          equipped: typeof raw.weapons.equipped === "string" ? raw.weapons.equipped : "" }
      : null,
    at: typeof raw.at === "string" ? raw.at : "",
    savedAt: Number.isFinite(raw.savedAt) ? raw.savedAt : 0,
  };
}
export function normalizeExpansion(raw) {
  const d = defaultExpansion();
  if (!isObj(raw)) return d;
  const out = { ...d };
  for (const k of LIST_KINDS) out[k] = idList(raw[k]);
  for (const k of [...DELTA_COUNTERS, "bouquetBest"]) out[k] = nonNegInt(raw[k]);
  for (const k of ["petalTrail", "flowerCrown"]) out[k] = raw[k] === true;
  for (const k of TOGGLES) out[k] = typeof raw[k] === "boolean" ? raw[k] : d[k];
  out.innSave = normalizeInnSave(raw.innSave);
  return out;
}
export function normalizeWeapons(raw) {
  const owned = idList(raw?.owned);
  if (!owned.includes(STARTER_WEAPON)) owned.unshift(STARTER_WEAPON);
  return {
    owned,
    equipped: typeof raw?.equipped === "string" && owned.includes(raw.equipped)
      ? raw.equipped : STARTER_WEAPON,
  };
}
export function normalizeBoss(raw) {
  return {
    clears: nonNegInt(raw?.clears),
    deaths: nonNegInt(raw?.deaths),
    best: Number.isFinite(raw?.best) && raw.best > 0 ? raw.best : 0,
  };
}
/** 把任意來源（world / 舊鍵組裝）整理成固定形狀；看不懂的欄位丟棄，數值夾回合理範圍。 */
export function normalizeWorld(raw) {
  const d = defaultWorld();
  if (!isObj(raw)) return d;
  return {
    v: 1,
    level: nonNegInt(raw.level, FLOOR_LEVEL) || FLOOR_LEVEL,
    col: Number.isFinite(raw.col) ? nonNegInt(raw.col) : null,
    expansion: normalizeExpansion(raw.expansion),
    weapons: normalizeWeapons(raw.weapons),
    boss: normalizeBoss(raw.boss),
  };
}

/** 舊鍵（已解析物件或 null；expansion/boss 已由呼叫端挑好新舊鍵）組裝成 world 形狀。 */
export function worldFromLegacy(legacy) {
  const exp = isObj(legacy?.expansion) ? legacy.expansion : {};
  return normalizeWorld({
    col: Number.isFinite(exp.col) ? exp.col : null,
    expansion: exp,
    weapons: isObj(legacy?.weapons) ? legacy.weapons : undefined,
    boss: isObj(legacy?.boss) ? legacy.boss : undefined,
  });
}

function newerInnSave(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return (b.savedAt || 0) > (a.savedAt || 0) ? b : a;
}

/**
 * 遷移合併：existing 是共用存檔裡已有的 floor047_world（可能已用新版玩過一段），
 * legacyWorld 是舊鍵進度。原則：完成過的不倒退（收集聯集、通關取大、最佳取小），
 * Col/稀有花材/開關以 existing 為準（避免已花掉的錢與素材因遷移復活），
 * existing 未登記才用舊值。
 */
export function mergeMigration(existingRaw, legacyWorld) {
  const cur = normalizeWorld(existingRaw);
  const old = normalizeWorld(legacyWorld);
  const hasExisting = isObj(existingRaw);
  const exp = normalizeExpansion(cur.expansion);
  for (const k of LIST_KINDS) exp[k] = union(cur.expansion[k], old.expansion[k]);
  for (const k of ["petals", "wishes", "greenhouseBlooms", "bouquetBest"])
    exp[k] = Math.max(cur.expansion[k], old.expansion[k]);
  exp.rareFlowers = hasExisting ? cur.expansion.rareFlowers : old.expansion.rareFlowers;
  exp.petalTrail = cur.expansion.petalTrail || old.expansion.petalTrail;
  exp.flowerCrown = cur.expansion.flowerCrown || old.expansion.flowerCrown;
  if (!hasExisting) for (const k of TOGGLES) exp[k] = old.expansion[k];
  exp.innSave = hasExisting
    ? newerInnSave(cur.expansion.innSave, old.expansion.innSave)
    : old.expansion.innSave;
  const owned = union(cur.weapons.owned, old.weapons.owned);
  return {
    v: 1,
    level: cur.level,
    col: hasExisting && cur.col !== null ? cur.col : old.col,
    expansion: exp,
    weapons: {
      owned,
      equipped: hasExisting && owned.includes(cur.weapons.equipped)
        ? cur.weapons.equipped : old.weapons.equipped,
    },
    boss: {
      clears: Math.max(cur.boss.clears, old.boss.clears),
      deaths: Math.max(cur.boss.deaths, old.boss.deaths),
      best: bestOf(cur.boss.best, old.boss.best),
    },
  };
}

/**
 * 雙分頁逐欄合併：latest 是主檔最新 world，slices 是本頁要寫的片段，
 * base 是本頁上次基準（{wallet:{col}, boss, expansion}）。
 * 開關與旅館存檔只在本頁相對 base 改過時才套用，舊分頁的例行存檔
 * 不會把別頁剛切的開關/剛存的旅館存檔蓋回去。
 */
export function mergeSlices(latestRaw, slices, base) {
  const next = normalizeWorld(latestRaw);
  if (slices.expansion) {
    const s = normalizeExpansion(slices.expansion);
    const b = normalizeExpansion(base?.expansion);
    for (const k of LIST_KINDS) next.expansion[k] = union(next.expansion[k], s[k]);
    for (const k of DELTA_COUNTERS)
      next.expansion[k] = nonNegInt(next.expansion[k] + (s[k] - b[k]));
    next.expansion.bouquetBest = Math.max(next.expansion.bouquetBest, s.bouquetBest);
    next.expansion.petalTrail = next.expansion.petalTrail || s.petalTrail;
    next.expansion.flowerCrown = next.expansion.flowerCrown || s.flowerCrown;
    for (const k of TOGGLES) if (s[k] !== b[k]) next.expansion[k] = s[k];
    if (s.innSave && JSON.stringify(s.innSave) !== JSON.stringify(b.innSave)
        && (s.innSave.savedAt || 0) >= (next.expansion.innSave?.savedAt || 0))
      next.expansion.innSave = s.innSave;
  }
  if (slices.weapons) {
    const s = normalizeWeapons(slices.weapons);
    next.weapons.owned = union(next.weapons.owned, s.owned);
    if (next.weapons.owned.includes(s.equipped)) next.weapons.equipped = s.equipped;
  }
  if (slices.boss) {
    const s = normalizeBoss(slices.boss);
    next.boss.clears += Math.max(0, s.clears - nonNegInt(base?.boss?.clears));
    next.boss.deaths += Math.max(0, s.deaths - nonNegInt(base?.boss?.deaths));
    next.boss.best = bestOf(next.boss.best, s.best);
  }
  if (slices.wallet && Number.isFinite(slices.wallet.col)) {
    // 差額寫法：本頁花/賺多少就加減多少，別頁同時的增減不會被蓋掉。
    const local = Math.round(slices.wallet.col);
    const baseVal = base?.wallet?.col;
    next.col = next.col === null || !Number.isFinite(baseVal)
      ? nonNegInt(local)
      : nonNegInt(next.col + (local - Math.round(baseVal)));
  }
  return next;
}

/**
 * 旅館讀檔的武器/Col 判定（純函數）：武器永遠取聯集（存檔後取得的
 * Boss 掉落/購買武器不消失），裝備回到快照（快照武器不在聯集時維持目前），
 * Col 保留目前值——存檔後的收入不沒收、支出不退費。
 */
export function resolveInnLoad(currentWeapons, snapshotWeapons, currentCol) {
  const cur = normalizeWeapons(currentWeapons);
  const snapOwned = idList(snapshotWeapons?.owned);
  const owned = union(cur.owned, snapOwned);
  const equipped = typeof snapshotWeapons?.equipped === "string"
    && owned.includes(snapshotWeapons.equipped)
    ? snapshotWeapons.equipped : cur.equipped;
  return { weapons: { owned, equipped }, col: nonNegInt(currentCol) };
}
