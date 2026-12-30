/**
 * 第 55 層 鋼鐵要塞格朗札姆 — aincrad-save 試點橋接（S06，A 方案）
 *
 * 共用存檔只共用身分＋通關/獎勵領取紀錄；等級/Col/武器/收集/Boss 紀錄
 * 留在 floor055_world（形狀與合併規則見 shared-save-world.js），
 * 不寫 player.col / player.level / inventory，不改物價與數值。
 * 舊三鍵以 w.once 一次性遷移（舊鍵保留）；一次性獎勵走 w.claimReward；
 * 基底含上游 #1110：未接 onReplaced 的舊分頁預設也受保護（降級記憶體、
 * 不把舊進度寫回正式主檔）；本層仍接 onReplaced 做停寫＋重載提示，不退回寫舊鍵。
 * API 簽名依上游 docs/shared/aincrad-save/save.js（2026-12-30 main 實查）。
 */
import { openSave } from "../../../../shared/aincrad-save/save.js";
import {
  FLOOR, OLD_KEYS, START_COL, LA_ID, BOSS_FIRST_REWARD, ICE_ALL_REWARD,
  chestRewardId, defaultWorld, normalizeWorld, worldFromLegacy,
  mergeMigration, mergeSlices, nonNegInt,
} from "./shared-save-world.js";

export {
  FLOOR, OLD_KEYS, START_COL, LA_ID, BOSS_FIRST_REWARD, ICE_ALL_REWARD,
  chestRewardId, defaultWorld, normalizeWorld, worldFromLegacy,
  mergeMigration, mergeSlices,
};
const ONCE_NAME = "old-save-v1";

const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * 橋接實例。options 皆可注入供 Node 測試：
 * { openSaveImpl, storage（localStorage 形狀）, askRestart, onNotice, reload, channel, adapter, legacy }
 * mode: 'pending' | 'shared'（共用存檔）| 'legacy'（共用不可用，退回舊鍵）|
 *       'frozen'（他分頁換檔，停寫）| 'dev'（?dev=1 唯讀試玩，不寫任何存檔）
 */
export function createFloor55Save(options = {}) {
  const open = options.openSaveImpl || openSave;
  const storage = options.storage !== undefined ? options.storage
    : (typeof localStorage !== "undefined" ? localStorage : null);
  const askRestart = options.askRestart || (async () => {
    try {
      return typeof confirm === "function"
        && confirm("你曾在其他樓層重新開始或匯入存檔。要把第 55 層以前的進度（收集、Col、武器、Boss 紀錄）帶進這份存檔嗎？");
    } catch { return false; }
  });
  const notice = (title, body, opts) => { try { options.onNotice?.(title, body, opts); } catch { /* 提示失敗不擋遊戲 */ } };
  const reload = options.reload || (() => { try { location.reload(); } catch { /* 非瀏覽器環境 */ } });

  let save = null;
  let mode = "pending";
  let status = "pending";
  let doc = null;
  let world = defaultWorld();
  let legacy = null;          // {expansion, weapons, boss} 已解析舊鍵
  let tail = Promise.resolve();
  let pendingSlices = null;   // coalesce：等待寫入的最新片段
  let sliceQueued = false;
  const base = { wallet: null, boss: null }; // 差額基準（本頁上次成功寫入/載入的值）

  function setWorldCache(next) {
    world = normalizeWorld(next);
    base.wallet = {
      col: world.col === null ? START_COL : world.col,
      heal: world.heal,
      ingot: world.ingot,
    };
    base.boss = { clears: world.boss.clears };
  }

  function readLegacy() {
    // 三鍵在同一個 try 讀完：任一鍵讀取丟錯就整批不搬（MIGRATION.md），下次再試。
    const out = {};
    for (const [name, key] of Object.entries(OLD_KEYS)) {
      const raw = storage.getItem(key); // 丟錯往外傳，由呼叫端處理
      if (raw == null) { out[name] = null; continue; }
      try { out[name] = JSON.parse(raw); }
      catch { out[name] = null; /* 內容壞掉只略過該鍵，原文留在舊鍵 */ }
    }
    return out;
  }

  function moveLegacy(w) {
    const legacyWorld = worldFromLegacy(legacy);
    const merged = mergeMigration(w.world(), legacyWorld);
    // 舊進度已領過的一次性獎勵先補記，避免遷移後重開寶箱/重打首通再領一次。
    for (const chestId of legacyWorld.expansion.collected.chest)
      w.claimReward(chestRewardId(chestId), () => {});
    if (legacyWorld.expansion.collected.ice.length >= 10)
      w.claimReward(ICE_ALL_REWARD, () => {});
    for (const weaponId of legacyWorld.weapons.ownedWeapons)
      if (weaponId !== "standard-sword") w.claimReward(`weapon-${weaponId}`, () => {});
    if (legacyWorld.boss.clears > 0) {
      w.clearBoss();
      w.claimReward(BOSS_FIRST_REWARD, () => {});
      if (legacyWorld.boss.la === true) w.addLastAttackBonus(LA_ID);
    }
    w.setWorld(merged);
  }

  async function migrate() {
    let r = await save.patch((w) => w.once(ONCE_NAME, moveLegacy));
    while (r.ok && r.value === "restarted") {
      // 玩家全部重新開始過：問過才搬；回答只適用於詢問當時那份進度（MIGRATION.md 範例）。
      const asked = r.doc.save_meta.restarted_at;
      const snapshot = asked === undefined ? JSON.stringify(r.doc) : null;
      const yes = await askRestart();
      r = await save.patch((w) => {
        if (snapshot !== null) {
          const current = w.get();
          if (current.save_meta?.moved_old?.f055?.includes(ONCE_NAME)) return "already";
          if (JSON.stringify(current) !== snapshot) return "restarted";
        }
        return w.once(ONCE_NAME, yes ? moveLegacy : () => {}, { afterRestart: asked });
      });
    }
    return r;
  }

  function enqueue(job) {
    const run = tail.then(job, job);
    tail = run.catch(() => {});
    return run;
  }

  function applyResult(r) {
    if (r?.ok && r.doc) {
      doc = r.doc;
      if (r.doc.floor055_world) {
        const keepBase = clone(base);
        setWorldCache(r.doc.floor055_world);
        // 差額基準以「本頁本地值」為準，不被別頁的新值洗掉；由呼叫端在成功後推進。
        base.wallet = keepBase.wallet; base.boss = keepBase.boss;
      }
    }
    if (r && !r.ok && r.reason === "replaced") freeze();
    return r;
  }

  function freeze() {
    if (mode === "frozen") return;
    mode = "frozen";
    pendingSlices = null;
    notice("存檔已在其他分頁更換",
      "另一個分頁重新開始或匯入了存檔，這一頁的進度已過期並停止存檔。請重新整理頁面再繼續。",
      { banner: true });
    options.onReplaced?.();
  }

  async function start() {
    if (save) return { mode, status, world: clone(world) };
    try { legacy = storage ? readLegacy() : { expansion: null, weapons: null, boss: null }; }
    catch (e) {
      // 舊鍵讀不到：不建立共用進度、不標記已遷移，下次載入再試；本頁退回舊鍵模式遊玩。
      mode = "legacy"; status = "old-unreadable";
      notice("舊存檔暫時讀不到", "第 55 層舊進度這次沒有搬入共用存檔，原文保留。重新整理後會再試。", { banner: true });
      setWorldCache(worldFromLegacy(null));
      return { mode, status, world: clone(world) };
    }
    save = open({
      floor: FLOOR,
      ...(options.adapter ? { adapter: options.adapter } : {}),
      ...(options.channel !== undefined ? { channel: options.channel } : {}),
      ...(options.legacy !== undefined ? { legacy: options.legacy } : {}),
      ...(options.mirror !== undefined ? { mirror: options.mirror } : {}),
      onStorageIssue: ({ notice: n }) => notice("存檔提示", n?.zh || "儲存裝置出問題，進度可能只存在這一頁。"),
      onReplaced: () => freeze(),
    });
    const first = await save.load();
    status = first.status;
    doc = first.doc ?? null;
    if (save.dev) {
      mode = "dev";
      setWorldCache(doc?.floor055_world || worldFromLegacy(legacy));
      return { mode, status, world: clone(world) };
    }
    if (status !== "ok" && status !== "empty") {
      // readonly（版本太新）/ unusable（壞掉）/ unavailable（含 legacy-unreadable）：
      // 不寫共用主檔，退回舊鍵續存，原文與共用檔都不動。
      mode = "legacy";
      setWorldCache(worldFromLegacy(legacy));
      notice("共用存檔暫時不可用",
        first.notice?.zh || "這次先用第 55 層原本的存檔方式遊玩，共用存檔沒有被更動。",
        { banner: true });
      return { mode, status, world: clone(world) };
    }
    const migrated = await migrate();
    if (!migrated.ok) {
      mode = migrated.reason === "replaced" ? "frozen" : "legacy";
      if (mode === "legacy") {
        setWorldCache(worldFromLegacy(legacy));
        notice("舊進度尚未搬入", "這次先用第 55 層原本的存檔方式遊玩，舊進度保留，下次載入會再試。", { banner: true });
      }
      return { mode, status, world: clone(world) };
    }
    doc = migrated.doc;
    const entered = await save.patch((w) => { w.enterFloor(); });
    if (entered.ok) doc = entered.doc;
    else if (entered.reason === "replaced") { freeze(); return { mode, status, world: clone(world) }; }
    mode = "shared";
    setWorldCache(doc?.floor055_world || defaultWorld()); // 拒絕帶入/新玩家：world 為空，不回讀舊鍵
    return { mode, status, world: clone(world), migration: migrated.value };
  }

  /** 片段存檔（同步呼叫、非同步寫入）。回 true = 已由橋接處理；false = 呼叫端退回舊鍵寫入。 */
  function persist(slices) {
    if (mode === "legacy" || mode === "pending") return false;
    if (mode === "frozen" || mode === "dev") return true; // 擋寫：不寫共用、也不寫舊鍵
    pendingSlices = { ...(pendingSlices || {}), ...clone(slices) };
    if (!sliceQueued) {
      sliceQueued = true;
      enqueue(async () => {
        sliceQueued = false;
        const sending = pendingSlices; pendingSlices = null;
        if (!sending || mode !== "shared") return;
        const baseAtSend = clone(base);
        const r = applyResult(await save.patch((w) =>
          w.setWorld(mergeSlices(w.world(), sending, baseAtSend))));
        if (r.ok) {
          if (sending.wallet) base.wallet = { ...base.wallet, ...sending.wallet };
          if (sending.boss) base.boss = { clears: sending.boss.clears };
        } else if (mode === "shared") {
          // 寫入失敗保留片段，下次 persist 一併重送（差額基準未推進，不會重複計算）。
          pendingSlices = { ...sending, ...(pendingSlices || {}) };
        }
      });
    }
    return true;
  }

  /**
   * 一次性獎勵：grant = {col, heal, ingot}（寫進 world 的差額），
   * extra(w, nextWorld) 可在同筆寫入加別的 world 變更（如武器持有）。
   * 回 {ok, claimed, persistent}；claimed=false 表示已領過（不重複發）。
   * legacy 模式回 claimed=true 由呼叫端以舊邏輯發獎；frozen 回 ok=false 不發。
   */
  function claimReward(id, grant = {}, extra = null) {
    if (mode === "legacy") return Promise.resolve({ ok: true, claimed: true, legacy: true });
    if (mode === "dev") return Promise.resolve({ ok: true, claimed: true, dev: true });
    if (mode !== "shared") return Promise.resolve({ ok: false, claimed: false, reason: mode });
    return enqueue(async () => {
      if (mode !== "shared") return { ok: false, claimed: false, reason: mode };
      const r = applyResult(await save.patch((w) => w.claimReward(id, () => {
        const next = normalizeWorld(w.world());
        if (Number.isFinite(grant.col)) next.col = nonNegInt((next.col ?? START_COL) + grant.col);
        if (Number.isFinite(grant.heal)) next.heal = nonNegInt(next.heal + grant.heal);
        if (Number.isFinite(grant.ingot)) next.ingot = nonNegInt(next.ingot + grant.ingot);
        if (extra) extra(w, next);
        w.setWorld(next);
      })));
      if (!r.ok) return { ok: false, claimed: false, reason: r.reason || r.status };
      if (r.value === true) {
        // 本地即將同步加獎，差額基準同步推進，避免下次片段存檔重複計算。
        if (base.wallet) {
          if (Number.isFinite(grant.col)) base.wallet.col += grant.col;
          if (Number.isFinite(grant.heal)) base.wallet.heal += grant.heal;
          if (Number.isFinite(grant.ingot)) base.wallet.ingot += grant.ingot;
        }
      }
      return { ok: true, claimed: r.value === true, persistent: r.persistent !== false };
    });
  }

  /** 每日軍需：同一天只領一次，以 patch 內最新 supplyDay 原子判定（不用 claimReward，避免紀錄逐日累積）。 */
  function claimSupply(day, grant = {}) {
    if (mode === "legacy") return Promise.resolve({ ok: true, claimed: true, legacy: true });
    if (mode === "dev") return Promise.resolve({ ok: true, claimed: true, dev: true });
    if (mode !== "shared") return Promise.resolve({ ok: false, claimed: false, reason: mode });
    return enqueue(async () => {
      if (mode !== "shared") return { ok: false, claimed: false, reason: mode };
      const r = applyResult(await save.patch((w) => {
        const next = normalizeWorld(w.world());
        if (next.expansion.supplyDay === day) return false;
        next.expansion.supplyDay = day;
        if (Number.isFinite(grant.col)) next.col = nonNegInt((next.col ?? START_COL) + grant.col);
        if (Number.isFinite(grant.heal)) next.heal = nonNegInt(next.heal + grant.heal);
        w.setWorld(next);
        return true;
      }));
      if (!r.ok) return { ok: false, claimed: false, reason: r.reason || r.status };
      if (r.value === true && base.wallet) {
        if (Number.isFinite(grant.col)) base.wallet.col += grant.col;
        if (Number.isFinite(grant.heal)) base.wallet.heal += grant.heal;
      }
      return { ok: true, claimed: r.value === true, persistent: r.persistent !== false };
    });
  }

  /**
   * Boss 勝利結算（同筆 patch）：clearBoss＋首通 claimReward（Col/水晶錠/LA/武器）或重複獎勵，
   * Boss 紀錄與武器持有寫回 world。回 {ok, first, col, ingot, droppedWeapon, legacy?}。
   */
  function settleBoss({ firstCol, repeatCol, ingot, weaponId, record }) {
    if (mode === "legacy" || mode === "dev")
      return Promise.resolve({ ok: true, legacy: mode === "legacy", dev: mode === "dev" });
    if (mode !== "shared") return Promise.resolve({ ok: false, reason: mode });
    return enqueue(async () => {
      if (mode !== "shared") return { ok: false, reason: mode };
      const baseAtSend = clone(base);
      const r = applyResult(await save.patch((w) => {
        w.clearBoss();
        let droppedWeapon = false;
        const applyGrant = (col, ing, la) => {
          const next = mergeSlices(w.world(), { boss: la ? { ...record, la: true } : record }, baseAtSend);
          next.col = nonNegInt((next.col ?? START_COL) + col);
          next.ingot = nonNegInt(next.ingot + ing);
          if (weaponId && !next.weapons.ownedWeapons.includes(weaponId)) {
            next.weapons.ownedWeapons.push(weaponId);
            droppedWeapon = true;
          }
          w.setWorld(next);
        };
        const first = w.claimReward(BOSS_FIRST_REWARD, () => {
          w.addLastAttackBonus(LA_ID);
          applyGrant(firstCol, ingot, true);
        });
        if (!first) applyGrant(repeatCol, 0, false);
        return { first, col: first ? firstCol : repeatCol, ingot: first ? ingot : 0, droppedWeapon };
      }));
      if (!r.ok) return { ok: false, reason: r.reason || r.status };
      if (base.wallet) { base.wallet.col += r.value.col; base.wallet.ingot += r.value.ingot; }
      base.boss = { clears: record.clears };
      return { ok: true, ...r.value, persistent: r.persistent !== false };
    });
  }

  return {
    start,
    persist,
    claimReward,
    claimSupply,
    settleBoss,
    reload,
    get mode() { return mode; },
    get status() { return status; },
    world: () => clone(world),
    doc: () => doc,
    /** 等待已排入的寫入完成（驗證/離頁前用）。 */
    settled: () => tail,
    close: () => { try { save?.close?.(); } catch { /* 已關閉 */ } },
  };
}

/* ---- kernel 模組介面（main.js 組裝；init 順序在 expansion/weapon/boss 之前） ---- */
let kernel;
let bridge = null;

export function register(context) {
  kernel = context;
  bridge = createFloor55Save({
    onNotice: (title, body, opts) => {
      if (kernel.toast) kernel.toast(title, body, 6);
      else console.warn(`[floor-055 save] ${title}: ${body}`);
      if (opts?.banner && typeof document !== "undefined" && document.body && !document.getElementById("f055SaveNotice")) {
        const bar = document.createElement("div");
        bar.id = "f055SaveNotice";
        bar.setAttribute("role", "alert");
        bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:2147483646;"
          + "max-width:min(92vw,620px);padding:10px 14px;border-radius:8px;background:rgba(24,16,8,.94);"
          + "color:#ffe9c8;border:1px solid #c8a04e;font:600 14px/1.5 system-ui,sans-serif;text-align:center";
        bar.textContent = `${title}：${body} `;
        const btn = document.createElement("button");
        btn.type = "button"; btn.textContent = "重新整理";
        btn.style.cssText = "margin-left:8px;padding:4px 12px;border-radius:4px;cursor:pointer";
        btn.addEventListener("click", () => location.reload());
        bar.appendChild(btn);
        document.body.appendChild(bar);
      }
    },
  });
  kernel.sharedSave = bridge;
}

export async function init(context) {
  kernel = context;
  const r = await bridge.start();
  if (r.mode === "shared" && r.migration === "ran")
    kernel.toast?.("存檔已搬入共用存檔",
      "第 55 層的收集、Col、武器與 Boss 紀錄已搬入；舊存檔保留備份。", 4);
}
