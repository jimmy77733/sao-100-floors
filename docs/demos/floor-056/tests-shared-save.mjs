/**
 * 第 56 層 aincrad-save 遷移驗證（node tests-shared-save.mjs）
 *
 * 用上游真實 docs/shared/aincrad-save/save.js + memoryAdapter：
 * 兩個 bridge session 共用同一 adapter = 兩個分頁（save.js README 明載此用法），
 * BroadcastChannel 以假 bus 串接，驗證 onReplaced 停寫。
 * 誠實標示：這是 Node 模擬，不是瀏覽器 IndexedDB / 真雙分頁實測；
 * 真機與瀏覽器雙分頁仍待人工驗證（見 README「共用存檔遷移」）。
 */
import assert from "node:assert/strict";
import { openSave, memoryAdapter, isRewardClaimed } from "../../shared/aincrad-save/save.js";
import {
  createFloor56Save, chestRewardId, ESCORT_REWARD, BOSS_FIRST_REWARD, LA_ID, START_COL,
} from "./js/systems/shared-save.js";

let passed = 0;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };

function fakeStorage(map = {}) {
  const data = new Map(Object.entries(map));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    _data: data,
  };
}
function channelBus() {
  const peers = new Set();
  return () => {
    const ch = {
      listeners: new Set(),
      addEventListener: (type, fn) => { if (type === "message") ch.listeners.add(fn); },
      removeEventListener: (type, fn) => ch.listeners.delete(fn),
      postMessage: (msg) => {
        for (const peer of peers) if (peer !== ch)
          for (const fn of peer.listeners) fn({ data: msg });
      },
      close: () => peers.delete(ch),
    };
    peers.add(ch);
    return ch;
  };
}
const legacyData = () => fakeStorage({
  "sao56-expansion-v1": JSON.stringify({
    coins: 640, inventory: { "上等磨石": 2, "松脂乾糧": 1 }, escortDone: true,
    ownedWeapons: ["watch-sword", "nightwell-dagger"], equippedWeapon: "nightwell-dagger",
    clueLullaby: true, statueStage: 2,
    chests: ["chest-granary", "chest-tree"], stelae: ["stele-well"], views: ["view-watch"],
  }),
  "sao56-boss-record": JSON.stringify({ clears: 2, deaths: 3, bestTime: 412.5, la: true, lastClear: "2026-12-29T10:00:00.000Z" }),
});
const identity = () => fakeStorage({ sao_player_id: "JimmyTest" });

async function main() {
  /* 1) w.once 遷移：舊兩鍵進 floor056_world、全域 player 不動、獎勵補記、舊鍵保留 */
  {
    const adapter = memoryAdapter();
    const storage = legacyData();
    const a = createFloor56Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    const r = await a.start();
    assert.equal(r.mode, "shared");
    assert.equal(r.migration, "ran");
    const w = a.world();
    assert.equal(w.col, 640);
    assert.equal(w.level, 75);
    assert.deepEqual(w.weapons.ownedWeapons, ["watch-sword", "nightwell-dagger"]);
    assert.equal(w.weapons.equippedWeapon, "nightwell-dagger");
    assert.equal(w.boss.clears, 2);
    assert.equal(w.boss.deaths, 3);
    assert.equal(w.boss.bestTime, 412.5);
    assert.deepEqual(w.collected.chest, ["chest-granary", "chest-tree"]);
    assert.equal(w.inventory["上等磨石"], 2);
    assert.equal(w.escortDone, true);
    const doc = a.doc();
    assert.equal(doc.player.handle, "JimmyTest");       // 共用身分
    assert.equal(doc.player.col, 0);                    // A 方案：不併全域 Col
    assert.equal(doc.player.level, 68);                 // 模組預設佔位等級，未被本層改寫
    assert.equal(doc.inventory.items.length, 0);        // 武器/物品不進全域 inventory
    assert.ok(doc.progression.cleared_bosses.includes(56));
    assert.ok(doc.progression.unlocked_floors.includes(57));
    assert.ok(doc.progression.last_attack_bonuses.includes(LA_ID));
    assert.equal(doc.progression.current_floor, 56);    // enterFloor
    assert.ok(isRewardClaimed(doc, 56, chestRewardId("chest-granary"))); // 已開寶箱補記
    assert.ok(isRewardClaimed(doc, 56, ESCORT_REWARD));
    assert.ok(isRewardClaimed(doc, 56, BOSS_FIRST_REWARD));
    assert.ok(isRewardClaimed(doc, 56, "weapon-nightwell-dagger")); // 已持有武器補記，不重複扣款
    assert.ok(storage.getItem("sao56-expansion-v1"));   // 舊鍵保留備份
    assert.ok(storage.getItem("sao56-boss-record"));
    ok("w.once 遷移：world/身分/通關/LA/獎勵補記，全域 player.col 與 inventory 不動");

    /* 2) 重開（新 session）不重複遷移、珂爾不重複發放 */
    const b = createFloor56Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    const r2 = await b.start();
    assert.equal(r2.migration, "already");
    assert.equal(b.world().col, 640);
    ok("重開回 already，珂爾不重複發放");

    /* 3) 已補記的寶箱/護送 claimReward 不再發獎 */
    const claim = await b.claimReward(chestRewardId("chest-granary"), { col: 45 });
    assert.equal(claim.claimed, false);
    const escort = await b.claimReward(ESCORT_REWARD, { col: 130 });
    assert.equal(escort.claimed, false);
    assert.equal(b.world().col, 640);
    ok("遷移補記後 claimReward 回 false，不重複發獎");
    a.close(); b.close();
  }

  /* 4) 雙分頁：同時遷移只搬一次；收集聯集；珂爾/物品差額合併 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const a = createFloor56Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor56Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make() });
    const [ra, rb] = await Promise.all([a.start(), b.start()]);
    assert.deepEqual([ra.migration, rb.migration].sort(), ["already", "ran"]);
    assert.equal(a.world().col, 640);
    // A 花 260 買匕首價位、物品 +1；B 賺 90、石碑 +1（皆以 640 為基準）→ 470，互不蓋掉
    a.persist({ wallet: { col: 380 }, inventory: { "上等磨石": 3, "松脂乾糧": 1 },
      collected: { chest: ["chest-granary", "chest-tree"], stele: ["stele-well"], view: ["view-watch"] } });
    b.persist({ wallet: { col: 730 }, inventory: { "上等磨石": 2, "松脂乾糧": 1 },
      collected: { chest: ["chest-granary", "chest-tree"], stele: ["stele-well", "stele-gate"], view: ["view-watch"] } });
    await Promise.all([a.settled(), b.settled()]);
    const check = createFloor56Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, 470);
    assert.equal(check.world().inventory["上等磨石"], 3);
    assert.deepEqual(check.world().collected.stele.sort(), ["stele-gate", "stele-well"]);
    ok("雙分頁同時遷移只搬一次；收集聯集、珂爾/物品差額合併");
    a.close(); b.close(); check.close();
  }

  /* 5) 雙分頁 claimReward / 護送 / 買武器同筆扣款 / Boss 首通：各只發一次 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const fresh = () => fakeStorage({});
    const a = createFloor56Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor56Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    await a.start(); await b.start();
    assert.equal(a.world().col, null); // 新玩家未登記，本地用 START_COL=120
    const chestGrant = (w, next) => {
      next.inventory["上等磨石"] = (next.inventory["上等磨石"] || 0) + 1;
      if (!next.collected.chest.includes("chest-canyon")) next.collected.chest.push("chest-canyon");
    };
    const [c1, c2] = await Promise.all([
      a.claimReward(chestRewardId("chest-canyon"), { col: 110 }, chestGrant),
      b.claimReward(chestRewardId("chest-canyon"), { col: 110 }, chestGrant),
    ]);
    assert.deepEqual([c1.claimed, c2.claimed].sort(), [false, true]);
    const [e1, e2] = await Promise.all([
      a.claimReward(ESCORT_REWARD, { col: 130 }, (w, next) => { next.escortDone = true; }),
      b.claimReward(ESCORT_REWARD, { col: 130 }, (w, next) => { next.escortDone = true; }),
    ]);
    assert.deepEqual([e1.claimed, e2.claimed].sort(), [false, true]);
    // 買武器同筆扣款：雙分頁同時買巡邏長槍 520，只扣一次（錢/武器同筆防護）
    const buyGrant = (w, next) => {
      if (!next.weapons.ownedWeapons.includes("patrol-spear")) next.weapons.ownedWeapons.push("patrol-spear");
    };
    const [w1, w2] = await Promise.all([
      a.claimReward("weapon-patrol-spear", { col: -520 }, buyGrant),
      b.claimReward("weapon-patrol-spear", { col: -520 }, buyGrant),
    ]);
    assert.deepEqual([w1.claimed, w2.claimed].sort(), [false, true]);
    const record = { clears: 1, deaths: 0, bestTime: 500, la: false, lastClear: "2026-12-30T12:00:00.000Z" };
    const [bossA, bossB] = await Promise.all([
      a.settleBoss({ weaponId: "gatekeeper-greatsword", record }),
      b.settleBoss({ weaponId: "gatekeeper-greatsword", record }),
    ]);
    assert.deepEqual([bossA.first, bossB.first].sort(), [false, true]);
    assert.deepEqual([bossA.droppedWeapon, bossB.droppedWeapon].sort(), [false, true]);
    const check = createFloor56Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    // 起始 120 + 寶箱 110 + 護送 130 - 買長槍 520（只扣一次，夾到 0 不為負）
    assert.equal(check.world().col, Math.max(0, START_COL + 110 + 130 - 520));
    assert.equal(check.world().inventory["上等磨石"], 1);
    assert.equal(check.world().boss.clears, 2); // 兩頁各通關一次，差額合併
    assert.ok(check.world().weapons.ownedWeapons.includes("patrol-spear"));
    assert.ok(check.world().weapons.ownedWeapons.includes("gatekeeper-greatsword"));
    assert.ok(check.doc().progression.cleared_bosses.includes(56));
    assert.deepEqual(check.doc().progression.last_attack_bonuses, [LA_ID]);
    assert.equal(check.doc().player.col, 0);
    ok("雙分頁 claimReward/護送/買武器同筆扣款/Boss 首通各只發一次");
    a.close(); b.close(); check.close();
  }

  /* 6) onReplaced：他分頁重新開始 → 本頁停寫、提示、不退回舊鍵 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const notices = [];
    let replacedCalls = 0;
    const a = createFloor56Save({
      adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make(),
      onNotice: (t, body) => notices.push(`${t}:${body}`),
      onReplaced: () => { replacedCalls++; },
    });
    await a.start();
    assert.equal(a.mode, "shared");
    const other = openSave({ floor: 56, adapter, legacy: identity(), mirror: false, channel: make() });
    await other.load();
    const replaced = await other.replace(null, { confirmed: true }); // 他分頁重新開始
    assert.equal(replaced.ok, true);
    assert.equal(a.mode, "frozen");
    assert.equal(replacedCalls, 1);
    assert.ok(notices.some((n) => n.includes("重新整理")));
    assert.equal(a.persist({ wallet: { col: 1 } }), true); // 擋寫（handled，不寫舊鍵）
    const claim = await a.claimReward(chestRewardId("chest-well"), { col: 95 });
    assert.equal(claim.ok, false);
    assert.equal(claim.claimed, false);
    const check = createFloor56Save({ adapter, storage: fakeStorage({}), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, null); // 舊頁的 1 珂爾沒有寫進新存檔
    ok("onReplaced：他分頁重新開始後本頁 frozen 停寫並提示重載");
    a.close(); other.close(); check.close();
  }

  /* 7) restarted 詢問：拒絕不搬、同意才搬 */
  for (const [yes, expectCol] of [[false, null], [true, 640]]) {
    const adapter = memoryAdapter();
    const seed = openSave({ floor: 56, adapter, legacy: identity(), mirror: false, channel: null });
    await seed.load();
    await seed.replace(null, { confirmed: true }); // 全部重新開始，留下 restarted_at
    seed.close();
    let asked = 0;
    const a = createFloor56Save({
      adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null,
      askRestart: async () => { asked++; return yes; },
    });
    const r = await a.start();
    assert.equal(asked, 1);
    assert.equal(r.migration, "ran");
    assert.equal(a.world().col, expectCol);
    a.close();
  }
  ok("restarted：先問玩家，拒絕不搬、同意才搬");

  /* 8) 共用存檔壞掉 / 舊鍵讀不到 → legacy 模式，不寫共用主檔 */
  {
    const adapter = memoryAdapter(new Map([["main", "{broken json"]]));
    const a = createFloor56Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null });
    const r = await a.start();
    assert.equal(r.mode, "legacy");
    assert.equal(a.world().col, 640); // 以舊鍵進度遊玩
    assert.equal(a.persist({ wallet: { col: 1 } }), false); // 呼叫端退回舊鍵
    const claim = await a.claimReward(chestRewardId("chest-well"), { col: 95 });
    assert.equal(claim.claimed, true); // legacy 由呼叫端以舊邏輯發獎
    a.close();

    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
    const b = createFloor56Save({ adapter: memoryAdapter(), storage: throwing, legacy: identity(), mirror: false, channel: null });
    const r2 = await b.start();
    assert.equal(r2.mode, "legacy");
    assert.equal(r2.status, "old-unreadable");
    b.close();
  }
  ok("共用檔壞掉/舊鍵讀不到退回 legacy，不覆寫共用主檔");

  /* 9) ?dev=1 唯讀試玩：不寫共用、不寫舊鍵，獎勵只在本頁 */
  {
    const adapter = memoryAdapter();
    const storage = legacyData();
    const a = createFloor56Save({
      adapter, storage, legacy: identity(), mirror: false, channel: null,
      openSaveImpl: (opts) => openSave({ ...opts, dev: true }),
    });
    const r = await a.start();
    assert.equal(r.mode, "dev");
    assert.equal(a.world().col, 640);
    assert.equal(a.persist({ wallet: { col: 1 } }), true);
    const claim = await a.claimReward(chestRewardId("chest-well"), { col: 95 });
    assert.equal(claim.claimed, true);
    assert.equal(adapter.map.size, 0); // 共用主檔未建立
    a.close();
  }
  ok("dev 唯讀試玩不寫任何存檔");

  /* 10) #1110 預設保護：未接 onReplaced 的舊分頁，換檔後不把舊進度寫回正式主檔 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    let issue = null;
    const oldTab = openSave({
      floor: 56, adapter, legacy: identity(), mirror: false, channel: make(),
      onStorageIssue: (i) => { issue = i; },
    });
    await oldTab.load();
    await oldTab.patch((w) => w.setWorld({ col: 111 }));
    const other = openSave({ floor: 56, adapter, legacy: identity(), mirror: false, channel: make() });
    await other.load();
    assert.equal((await other.replace(null, { confirmed: true })).ok, true);
    assert.equal(issue?.reason, "replaced"); // 預設降級通知
    const r = await oldTab.patch((w) => w.setWorld({ col: 999 }));
    assert.equal(r.persistent, false);       // 只寫記憶體
    const check = openSave({ floor: 56, adapter, legacy: identity(), mirror: false, channel: null });
    const loaded = await check.load();
    assert.equal(loaded.doc.floor056_world, undefined); // 正式主檔未被舊頁覆寫
    oldTab.close(); other.close(); check.close();
  }
  ok("#1110 預設保護：未接 onReplaced 的舊分頁不覆寫正式主檔");

  console.log(`\ntests-shared-save: ${passed} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
