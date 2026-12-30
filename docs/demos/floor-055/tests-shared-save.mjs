/**
 * 第 55 層 aincrad-save 試點驗證（node tests-shared-save.mjs）
 *
 * 用上游真實 docs/shared/aincrad-save/save.js + memoryAdapter：
 * 兩個 bridge session 共用同一 adapter = 兩個分頁（save.js README 明載此用法），
 * BroadcastChannel 以假 bus 串接，驗證 onReplaced 停寫。
 * 誠實標示：這是 Node 模擬，不是瀏覽器 IndexedDB / 真雙分頁實測；
 * 真機與瀏覽器雙分頁仍待人工驗證（見 README「共用存檔試點」）。
 */
import assert from "node:assert/strict";
import { openSave, memoryAdapter, isRewardClaimed } from "../../shared/aincrad-save/save.js";
import {
  createFloor55Save, chestRewardId, ICE_ALL_REWARD, BOSS_FIRST_REWARD, LA_ID, START_COL,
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
  "sao055-expansion-v1": JSON.stringify({
    collected: { crystal: ["c1"], badge: [], ice: ["i1", "i2", "i3", "i4", "i5", "i6", "i7", "i8", "i9", "i10"], chest: ["vault"], view: ["tower"] },
    fish: { moon: 2 }, supplyDay: "2026-12-29", revealed: true, col: 100000,
  }),
  "sao055-weapons-v1": JSON.stringify({ ownedWeapons: ["standard-sword", "snow-warhammer"], equippedWeapon: "snow-warhammer" }),
  "sao055-boss-ironlord": JSON.stringify({ clears: 2, best: 180, la: true }),
});
const identity = () => fakeStorage({ sao_player_id: "JimmyTest" });

async function main() {
  /* 1) w.once 遷移：舊三鍵進 floor055_world、全域 player 不動、獎勵補記、舊鍵保留 */
  {
    const adapter = memoryAdapter();
    const storage = legacyData();
    const a = createFloor55Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    const r = await a.start();
    assert.equal(r.mode, "shared");
    assert.equal(r.migration, "ran");
    const w = a.world();
    assert.equal(w.col, 100000);
    assert.equal(w.level, 74);
    assert.deepEqual(w.weapons.ownedWeapons, ["standard-sword", "snow-warhammer"]);
    assert.equal(w.weapons.equippedWeapon, "snow-warhammer");
    assert.equal(w.boss.clears, 2);
    assert.equal(w.expansion.supplyDay, "2026-12-29");
    const doc = a.doc();
    assert.equal(doc.player.handle, "JimmyTest");       // 共用身分
    assert.equal(doc.player.col, 0);                    // A 方案：不併全域 Col
    assert.equal(doc.player.level, 68);                 // 模組預設佔位等級，未被本層改寫
    assert.equal(doc.inventory.items.length, 0);        // 武器不進全域 inventory
    assert.ok(doc.progression.cleared_bosses.includes(55));
    assert.ok(doc.progression.unlocked_floors.includes(56));
    assert.ok(doc.progression.last_attack_bonuses.includes(LA_ID));
    assert.equal(doc.progression.current_floor, 55);    // enterFloor
    assert.ok(isRewardClaimed(doc, 55, chestRewardId("vault"))); // 已開寶箱補記
    assert.ok(isRewardClaimed(doc, 55, ICE_ALL_REWARD));
    assert.ok(isRewardClaimed(doc, 55, BOSS_FIRST_REWARD));
    assert.ok(isRewardClaimed(doc, 55, "weapon-snow-warhammer")); // 已持有武器補記，不重複扣款
    assert.ok(storage.getItem("sao055-expansion-v1"));  // 舊鍵保留備份
    ok("w.once 遷移：world/身分/通關/LA/獎勵補記，全域 player.col 與 inventory 不動");

    /* 2) 重開（新 session）不重複遷移、Col 不重複發放 */
    const b = createFloor55Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    const r2 = await b.start();
    assert.equal(r2.migration, "already");
    assert.equal(b.world().col, 100000);
    ok("重開回 already，Col 不重複發放");

    /* 3) 已補記的寶箱 claimReward 不再發獎 */
    const claim = await b.claimReward(chestRewardId("vault"), { col: 26000 });
    assert.equal(claim.claimed, false);
    assert.equal(b.world().col, 100000);
    ok("遷移補記後 claimReward 回 false，不重複發獎");
    a.close(); b.close();
  }

  /* 4) 雙分頁：同時遷移只搬一次；收集聯集；Col 差額合併 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const a = createFloor55Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor55Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make() });
    const [ra, rb] = await Promise.all([a.start(), b.start()]);
    assert.deepEqual([ra.migration, rb.migration].sort(), ["already", "ran"]);
    assert.equal(a.world().col, 100000);
    // A 花 4,500 買武器、B 賺 1,000（皆以 100,000 為基準）→ 96,500，互不蓋掉
    a.persist({ wallet: { col: 95500, heal: 3, ingot: 0 }, expansion: { collected: { crystal: ["c1", "cA"], badge: [], ice: [], chest: ["vault"], view: ["tower"] }, fish: { moon: 2 }, supplyDay: "2026-12-29", revealed: true } });
    b.persist({ wallet: { col: 101000, heal: 3, ingot: 0 }, expansion: { collected: { crystal: ["c1", "cB"], badge: [], ice: [], chest: ["vault"], view: ["tower"] }, fish: { moon: 5 }, supplyDay: "2026-12-29", revealed: true } });
    await Promise.all([a.settled(), b.settled()]);
    const check = createFloor55Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, 96500);
    assert.deepEqual(check.world().expansion.collected.crystal.sort(), ["c1", "cA", "cB"]);
    assert.equal(check.world().expansion.fish.moon, 5);
    ok("雙分頁同時遷移只搬一次；收集聯集、魚圖鑑取大、Col 差額合併");
    a.close(); b.close(); check.close();
  }

  /* 5) 雙分頁 claimReward / 每日軍需 / Boss 首通：各只發一次 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const fresh = () => fakeStorage({});
    const a = createFloor55Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor55Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    await a.start(); await b.start();
    assert.equal(a.world().col, null); // 新玩家未登記，本地用 START_COL
    const [c1, c2] = await Promise.all([
      a.claimReward(chestRewardId("tower"), { col: 14000, heal: 1 }),
      b.claimReward(chestRewardId("tower"), { col: 14000, heal: 1 }),
    ]);
    assert.deepEqual([c1.claimed, c2.claimed].sort(), [false, true]);
    const [s1, s2] = await Promise.all([
      a.claimSupply("2026-12-30", { col: 1500, heal: 2 }),
      b.claimSupply("2026-12-30", { col: 1500, heal: 2 }),
    ]);
    assert.deepEqual([s1.claimed, s2.claimed].sort(), [false, true]);
    const [w1, w2] = await Promise.all([
      a.claimReward("weapon-snow-warhammer", { col: -4500 }),
      b.claimReward("weapon-snow-warhammer", { col: -4500 }),
    ]);
    assert.deepEqual([w1.claimed, w2.claimed].sort(), [false, true]);
    const record = { clears: 1, best: 200, la: false };
    const [bossA, bossB] = await Promise.all([
      a.settleBoss({ firstCol: 120000, repeatCol: 30000, ingot: 3, weaponId: "ironlord-hammer", record }),
      b.settleBoss({ firstCol: 120000, repeatCol: 30000, ingot: 3, weaponId: "ironlord-hammer", record }),
    ]);
    assert.deepEqual([bossA.first, bossB.first].sort(), [false, true]);
    const check = createFloor55Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    // 起始 128,400 + 寶箱 14,000 + 軍需 1,500 - 買武器 4,500 + 首通 120,000 + 重複 30,000
    assert.equal(check.world().col, START_COL + 14000 + 1500 - 4500 + 120000 + 30000);
    assert.equal(check.world().ingot, 3);
    assert.equal(check.world().boss.clears, 2); // 兩頁各通關一次，差額合併
    assert.ok(check.world().weapons.ownedWeapons.includes("ironlord-hammer"));
    assert.ok(check.doc().progression.cleared_bosses.includes(55));
    assert.deepEqual(check.doc().progression.last_attack_bonuses, [LA_ID]);
    assert.equal(check.doc().player.col, 0);
    ok("雙分頁 claimReward/軍需/Boss 首通各只發一次，金額與通關紀錄正確");
    a.close(); b.close(); check.close();
  }

  /* 6) onReplaced：他分頁重新開始 → 本頁停寫、提示、不退回舊鍵 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const notices = [];
    let replacedCalls = 0;
    const a = createFloor55Save({
      adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make(),
      onNotice: (t, body) => notices.push(`${t}:${body}`),
      onReplaced: () => { replacedCalls++; },
    });
    await a.start();
    assert.equal(a.mode, "shared");
    const other = openSave({ floor: 55, adapter, legacy: identity(), mirror: false, channel: make() });
    await other.load();
    const replaced = await other.replace(null, { confirmed: true }); // 他分頁重新開始
    assert.equal(replaced.ok, true);
    assert.equal(a.mode, "frozen");
    assert.equal(replacedCalls, 1);
    assert.ok(notices.some((n) => n.includes("重新整理")));
    assert.equal(a.persist({ wallet: { col: 1, heal: 0, ingot: 0 } }), true); // 擋寫（handled，不寫舊鍵）
    const claim = await a.claimReward(chestRewardId("bath"), { col: 9000 });
    assert.equal(claim.ok, false);
    assert.equal(claim.claimed, false);
    const check = createFloor55Save({ adapter, storage: fakeStorage({}), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, null); // 舊頁的 1 Col 沒有寫進新存檔
    ok("onReplaced：他分頁重新開始後本頁 frozen 停寫並提示重載");
    a.close(); other.close(); check.close();
  }

  /* 7) restarted 詢問：拒絕不搬、同意才搬 */
  for (const [yes, expectCol] of [[false, null], [true, 100000]]) {
    const adapter = memoryAdapter();
    const seed = openSave({ floor: 55, adapter, legacy: identity(), mirror: false, channel: null });
    await seed.load();
    await seed.replace(null, { confirmed: true }); // 全部重新開始，留下 restarted_at
    seed.close();
    let asked = 0;
    const a = createFloor55Save({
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
    const a = createFloor55Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null });
    const r = await a.start();
    assert.equal(r.mode, "legacy");
    assert.equal(a.world().col, 100000); // 以舊鍵進度遊玩
    assert.equal(a.persist({ wallet: { col: 1, heal: 0, ingot: 0 } }), false); // 呼叫端退回舊鍵
    a.close();

    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
    const b = createFloor55Save({ adapter: memoryAdapter(), storage: throwing, legacy: identity(), mirror: false, channel: null });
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
    const a = createFloor55Save({
      adapter, storage, legacy: identity(), mirror: false, channel: null,
      openSaveImpl: (opts) => openSave({ ...opts, dev: true }),
    });
    const r = await a.start();
    assert.equal(r.mode, "dev");
    assert.equal(a.world().col, 100000);
    assert.equal(a.persist({ wallet: { col: 1, heal: 0, ingot: 0 } }), true);
    const claim = await a.claimReward(chestRewardId("bath"), { col: 9000 });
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
      floor: 55, adapter, legacy: identity(), mirror: false, channel: make(),
      onStorageIssue: (i) => { issue = i; },
    });
    await oldTab.load();
    await oldTab.patch((w) => w.setWorld({ col: 111 }));
    const other = openSave({ floor: 55, adapter, legacy: identity(), mirror: false, channel: make() });
    await other.load();
    assert.equal((await other.replace(null, { confirmed: true })).ok, true);
    assert.equal(issue?.reason, "replaced"); // 預設降級通知
    const r = await oldTab.patch((w) => w.setWorld({ col: 999 }));
    assert.equal(r.persistent, false);       // 只寫記憶體
    const check = openSave({ floor: 55, adapter, legacy: identity(), mirror: false, channel: null });
    const loaded = await check.load();
    assert.equal(loaded.doc.floor055_world, undefined); // 正式主檔未被舊頁覆寫
    oldTab.close(); other.close(); check.close();
  }
  ok("#1110 預設保護：未接 onReplaced 的舊分頁不覆寫正式主檔");

  console.log(`\ntests-shared-save: ${passed} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
