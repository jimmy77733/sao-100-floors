/**
 * 第 47 層 aincrad-save 遷移驗證（node tests-shared-save.mjs）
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
  createFloor47Save, chestRewardId, GREENHOUSE_FIRST_REWARD, BOSS_FIRST_REWARD,
  LA_ID, START_COL, resolveInnLoad, mergeSlices, defaultWorld,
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
  "sao_f47_v2_save": JSON.stringify({
    chests: ["chest-a"], seeds: ["s1", "s2"], viewpoints: ["v1"], petals: 5,
    visited: ["inn"], wishes: 2, bouquetBest: 88, greenhouseBlooms: 3,
    rareFlowers: 1, milestones: ["petal-trail"], petalTrail: true,
    flowerCrown: false, lampOn: false, windmillOn: true, waterwheelOn: true,
    campfireLit: true,
    innSave: { x: 29, z: 2, yaw: 0, hp: 8450, col: 9000, stage: 1,
      weapons: { owned: ["dew-blade", "pollen-rapier"], equipped: "pollen-rapier" },
      at: "2026/12/29", savedAt: 1000 },
    col: 9000,
  }),
  "sao_f47_weapons_v1": JSON.stringify({ owned: ["dew-blade", "pollen-rapier"], equipped: "pollen-rapier" }),
  "sao_f47_v2_save_boss": JSON.stringify({ clears: 2, deaths: 1, best: 240.5 }),
});
const identity = () => fakeStorage({ sao_player_id: "JimmyTest" });
const fresh = () => fakeStorage({});

async function main() {
  /* 1) w.once 遷移：舊鍵進 floor047_world、全域 player 不動、獎勵補記、舊鍵保留 */
  {
    const adapter = memoryAdapter();
    const storage = legacyData();
    const a = createFloor47Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    const r = await a.start();
    assert.equal(r.mode, "shared");
    assert.equal(r.migration, "ran");
    const w = a.world();
    assert.equal(w.col, 9000);
    assert.equal(w.level, 47);
    assert.deepEqual(w.weapons.owned, ["dew-blade", "pollen-rapier"]);
    assert.equal(w.weapons.equipped, "pollen-rapier");
    assert.equal(w.boss.clears, 2);
    assert.equal(w.boss.best, 240.5);
    assert.equal(w.expansion.lampOn, false);
    assert.equal(w.expansion.innSave.col, 9000);
    const doc = a.doc();
    assert.equal(doc.player.handle, "JimmyTest");       // 共用身分
    assert.equal(doc.player.col, 0);                    // A 方案：不併全域 Col
    assert.equal(doc.player.level, 56);                 // 模組幕別佔位等級，未被本層改寫
    assert.equal(doc.inventory.items.length, 0);        // 武器不進全域 inventory
    assert.ok(doc.progression.cleared_bosses.includes(47));
    assert.ok(doc.progression.unlocked_floors.includes(48));
    assert.ok(doc.progression.last_attack_bonuses.includes(LA_ID));
    assert.equal(doc.progression.current_floor, 47);    // enterFloor
    assert.ok(isRewardClaimed(doc, 47, chestRewardId("chest-a"))); // 已開寶箱補記
    assert.ok(isRewardClaimed(doc, 47, GREENHOUSE_FIRST_REWARD));
    assert.ok(isRewardClaimed(doc, 47, BOSS_FIRST_REWARD));
    assert.ok(isRewardClaimed(doc, 47, "weapon-pollen-rapier")); // 已持有武器補記，不重複扣款
    assert.ok(storage.getItem("sao_f47_v2_save"));      // 舊鍵保留備份
    ok("w.once 遷移：world/身分/通關/LA/獎勵補記，全域 player.col 與 inventory 不動");

    /* 2) 重開不重複遷移、已補記獎勵不再發 */
    const b = createFloor47Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    const r2 = await b.start();
    assert.equal(r2.migration, "already");
    assert.equal(b.world().col, 9000);
    const claim = await b.claimReward(chestRewardId("chest-a"), { col: 800 });
    assert.equal(claim.claimed, false);
    assert.equal(b.world().col, 9000);
    ok("重開回 already，Col 不重複發放、補記寶箱不再發獎");
    a.close(); b.close();
  }

  /* 3) 更舊一代鍵（sao47-expansion-v1 / sao47-boss）也能遷移 */
  {
    const adapter = memoryAdapter();
    const storage = fakeStorage({
      "sao47-expansion-v1": JSON.stringify({ chests: [], seeds: [], col: 7000 }),
      "sao47-boss": JSON.stringify({ clears: 1, deaths: 0, best: 300 }),
    });
    const a = createFloor47Save({ adapter, storage, legacy: identity(), mirror: false, channel: null });
    await a.start();
    assert.equal(a.world().col, 7000);
    assert.equal(a.world().boss.clears, 1);
    assert.ok(a.doc().progression.cleared_bosses.includes(47));
    ok("更舊一代舊鍵 fallback 遷移");
    a.close();
  }

  /* 4) 雙分頁：同時遷移只搬一次；收集聯集；Col 差額合併；舊分頁不蓋開關/旅館存檔 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const a = createFloor47Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor47Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make() });
    const [ra, rb] = await Promise.all([a.start(), b.start()]);
    assert.deepEqual([ra.migration, rb.migration].sort(), ["already", "ran"]);
    const expA = a.world().expansion; expA.chests.push("chest-A");
    expA.lampOn = true; // A 開燈（相對基準改過）
    expA.innSave = { ...expA.innSave, col: 5400, savedAt: 2000 }; // A 在旅館存檔
    a.persist({ wallet: { col: 5400 }, expansion: expA }); // A 花 3,600
    const expB = b.world().expansion; expB.seeds.push("sB"); expB.petals += 2;
    b.persist({ wallet: { col: 10000 }, expansion: expB }); // B 賺 1,000，開關/innSave 未改
    await Promise.all([a.settled(), b.settled()]);
    const check = createFloor47Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, 6400); // 9000 - 3600 + 1000
    assert.ok(check.world().expansion.chests.includes("chest-A"));
    assert.ok(check.world().expansion.seeds.includes("sB"));
    assert.equal(check.world().expansion.petals, 7);
    assert.equal(check.world().expansion.lampOn, true);      // B 的舊快照沒把燈關回去
    assert.equal(check.world().expansion.innSave.savedAt, 2000); // B 沒蓋掉 A 的旅館存檔
    ok("雙分頁同時遷移只搬一次；收集聯集、Col/計數差額、開關與旅館存檔不被舊頁蓋回");
    a.close(); b.close(); check.close();
  }

  /* 5) 雙分頁買武器只扣一次；寶箱/溫室首開只發一次 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const a = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    await a.start(); await b.start();
    assert.equal(a.world().col, null); // 新玩家未登記，本地用 START_COL
    const buy = (s) => s.claimReward("weapon-vine-katana", { col: -7800 },
      (w, next) => { if (!next.weapons.owned.includes("vine-katana")) next.weapons.owned.push("vine-katana"); });
    const [w1, w2] = await Promise.all([buy(a), buy(b)]);
    assert.deepEqual([w1.claimed, w2.claimed].sort(), [false, true]);
    const [c1, c2] = await Promise.all([
      a.claimReward(chestRewardId("chest-x"), { col: 800 }),
      b.claimReward(chestRewardId("chest-x"), { col: 800 }),
    ]);
    assert.deepEqual([c1.claimed, c2.claimed].sort(), [false, true]);
    const [g1, g2] = await Promise.all([
      a.claimReward(GREENHOUSE_FIRST_REWARD, { col: 150 }),
      b.claimReward(GREENHOUSE_FIRST_REWARD, { col: 150 }),
    ]);
    assert.deepEqual([g1.claimed, g2.claimed].sort(), [false, true]);
    const check = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, START_COL - 7800 + 800 + 150);
    assert.ok(check.world().weapons.owned.includes("vine-katana"));
    assert.equal(check.doc().player.col, 0);
    ok("雙分頁買武器同筆扣款只扣一次；寶箱/溫室首開只發一次");
    a.close(); b.close(); check.close();
  }

  /* 6) Boss 結算：首通 LA＋女王之冠、重打給 Col；掉落後商店購買不再扣款 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const a = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    const b = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: make() });
    await a.start(); await b.start();
    const record = { clears: 1, deaths: 0, best: 200 };
    const [bossA, bossB] = await Promise.all([
      a.settleBoss({ col: 9800, weaponId: "flora-crown", record }),
      b.settleBoss({ col: 9800, weaponId: "flora-crown", record }),
    ]);
    assert.deepEqual([bossA.first, bossB.first].sort(), [false, true]);
    assert.deepEqual([bossA.droppedWeapon, bossB.droppedWeapon].sort(), [false, true]);
    // 掉落已登記 weapon-flora-crown：商店再買不扣款
    const buyCrown = await a.claimReward("weapon-flora-crown", { col: -12800 });
    assert.equal(buyCrown.claimed, false);
    const check = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, START_COL + 9800 * 2); // 兩頁各通關一次，每次都給 Col
    assert.equal(check.world().boss.clears, 2);            // 通關次數差額合併
    assert.ok(check.world().weapons.owned.includes("flora-crown"));
    assert.ok(check.doc().progression.cleared_bosses.includes(47));
    assert.ok(check.doc().progression.unlocked_floors.includes(48));
    assert.deepEqual(check.doc().progression.last_attack_bonuses, [LA_ID]);
    ok("Boss 結算：首通 LA/掉落只發一次、重打 Col 照給、掉落後購買不重複扣款");
    a.close(); b.close(); check.close();
  }

  /* 7) 旅館存檔一致性：存檔後打 Boss 得冠，讀檔保留女王之冠與 Col */
  {
    // 純函數判定
    const resolved = resolveInnLoad(
      { owned: ["dew-blade", "flora-crown"], equipped: "flora-crown" },
      { owned: ["dew-blade"], equipped: "dew-blade" },
      12480 + 9800);
    assert.ok(resolved.weapons.owned.includes("flora-crown")); // 掉落不消失
    assert.equal(resolved.weapons.equipped, "dew-blade");      // 裝備回快照
    assert.equal(resolved.col, 22280);                         // 收入不沒收
    const spent = resolveInnLoad(
      { owned: ["dew-blade", "vine-katana"], equipped: "vine-katana" },
      { owned: ["dew-blade"], equipped: "dew-blade" }, 4680);
    assert.ok(spent.weapons.owned.includes("vine-katana"));
    assert.equal(spent.col, 4680);                             // 支出不退費白拿

    // 整合：旅館存檔 → Boss 結算 → 讀檔合併寫回，女王之冠仍在 world
    const adapter = memoryAdapter();
    const a = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await a.start();
    const exp = a.world().expansion;
    exp.innSave = { x: 29, z: 2, yaw: 0, hp: 8450, col: START_COL, stage: 0,
      weapons: { owned: ["dew-blade"], equipped: "dew-blade" }, at: "t", savedAt: 5000 };
    a.persist({ expansion: exp, wallet: { col: START_COL } });
    await a.settled();
    const settle = await a.settleBoss({ col: 9800, weaponId: "flora-crown",
      record: { clears: 1, deaths: 0, best: 180 } });
    assert.equal(settle.droppedWeapon, true);
    // 讀檔：武器聯集 + Col 保留目前值，寫回 world
    const cur = a.world();
    const load = resolveInnLoad(cur.weapons, cur.expansion.innSave.weapons, START_COL + 9800);
    a.persist({ weapons: load.weapons, wallet: { col: load.col } });
    await a.settled();
    const check = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.ok(check.world().weapons.owned.includes("flora-crown"));
    assert.equal(check.world().col, START_COL + 9800);
    ok("旅館讀檔保留 Boss 掉落女王之冠與 Col（不沒收、不退費）");
    a.close(); check.close();
  }

  /* 8) mergeSlices 純函數：舊分頁例行存檔不蓋新旅館存檔/開關 */
  {
    const latest = defaultWorld();
    latest.expansion.lampOn = false;
    latest.expansion.innSave = { x: 1, z: 2, yaw: 0, hp: 8450, col: 100, stage: 0,
      weapons: null, at: "new", savedAt: 9000 };
    const base = { wallet: { col: START_COL }, boss: { clears: 0, deaths: 0 },
      expansion: defaultWorld().expansion };
    const stale = defaultWorld().expansion; // 舊頁：lampOn=true、innSave=null，未改過
    const merged = mergeSlices(latest, { expansion: stale }, base);
    assert.equal(merged.expansion.lampOn, false);
    assert.equal(merged.expansion.innSave.savedAt, 9000);
    ok("mergeSlices：未改過的開關/旅館存檔不被舊分頁蓋回");
  }

  /* 9) onReplaced：他分頁重新開始 → 本頁停寫、提示、不退回舊鍵 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    const notices = [];
    let replacedCalls = 0;
    const a = createFloor47Save({
      adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: make(),
      onNotice: (t, body) => notices.push(`${t}:${body}`),
      onReplaced: () => { replacedCalls++; },
    });
    await a.start();
    assert.equal(a.mode, "shared");
    const other = openSave({ floor: 47, adapter, legacy: identity(), mirror: false, channel: make() });
    await other.load();
    assert.equal((await other.replace(null, { confirmed: true })).ok, true);
    assert.equal(a.mode, "frozen");
    assert.equal(replacedCalls, 1);
    assert.ok(notices.some((n) => n.includes("重新整理")));
    assert.equal(a.persist({ wallet: { col: 1 } }), true); // 擋寫（handled，不寫舊鍵）
    const claim = await a.claimReward(chestRewardId("chest-z"), { col: 800 });
    assert.equal(claim.ok, false);
    const check = createFloor47Save({ adapter, storage: fresh(), legacy: identity(), mirror: false, channel: null });
    await check.start();
    assert.equal(check.world().col, null); // 舊頁的 1 Col 沒有寫進新存檔
    ok("onReplaced：他分頁重新開始後本頁 frozen 停寫並提示重載");
    a.close(); other.close(); check.close();
  }

  /* 10) restarted 詢問：拒絕不搬、同意才搬 */
  for (const [yes, expectCol] of [[false, null], [true, 9000]]) {
    const adapter = memoryAdapter();
    const seed = openSave({ floor: 47, adapter, legacy: identity(), mirror: false, channel: null });
    await seed.load();
    await seed.replace(null, { confirmed: true });
    seed.close();
    let asked = 0;
    const a = createFloor47Save({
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

  /* 11) 共用存檔壞掉 / 舊鍵讀不到 → legacy 模式，不寫共用主檔 */
  {
    const adapter = memoryAdapter(new Map([["main", "{broken json"]]));
    const a = createFloor47Save({ adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null });
    const r = await a.start();
    assert.equal(r.mode, "legacy");
    assert.equal(a.world().col, 9000);
    assert.equal(a.persist({ wallet: { col: 1 } }), false); // 呼叫端退回舊鍵
    const claim = await a.claimReward("weapon-vine-katana", { col: -7800 });
    assert.equal(claim.legacy, true); // 舊邏輯發獎/扣款
    a.close();

    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
    const b = createFloor47Save({ adapter: memoryAdapter(), storage: throwing, legacy: identity(), mirror: false, channel: null });
    const r2 = await b.start();
    assert.equal(r2.mode, "legacy");
    assert.equal(r2.status, "old-unreadable");
    b.close();
  }
  ok("共用檔壞掉/舊鍵讀不到退回 legacy，不覆寫共用主檔");

  /* 12) ?dev=1 唯讀試玩：不寫共用、不寫舊鍵 */
  {
    const adapter = memoryAdapter();
    const a = createFloor47Save({
      adapter, storage: legacyData(), legacy: identity(), mirror: false, channel: null,
      openSaveImpl: (opts) => openSave({ ...opts, dev: true }),
    });
    const r = await a.start();
    assert.equal(r.mode, "dev");
    assert.equal(a.world().col, 9000);
    assert.equal(a.persist({ wallet: { col: 1 } }), true);
    assert.equal(adapter.map.size, 0);
    a.close();
  }
  ok("dev 唯讀試玩不寫任何存檔");

  /* 13) #1110 預設保護：未接 onReplaced 的舊分頁不覆寫正式主檔 */
  {
    const adapter = memoryAdapter();
    const make = channelBus();
    let issue = null;
    const oldTab = openSave({
      floor: 47, adapter, legacy: identity(), mirror: false, channel: make(),
      onStorageIssue: (i) => { issue = i; },
    });
    await oldTab.load();
    await oldTab.patch((w) => w.setWorld({ col: 111 }));
    const other = openSave({ floor: 47, adapter, legacy: identity(), mirror: false, channel: make() });
    await other.load();
    assert.equal((await other.replace(null, { confirmed: true })).ok, true);
    assert.equal(issue?.reason, "replaced");
    const r = await oldTab.patch((w) => w.setWorld({ col: 999 }));
    assert.equal(r.persistent, false);
    const check = openSave({ floor: 47, adapter, legacy: identity(), mirror: false, channel: null });
    const loaded = await check.load();
    assert.equal(loaded.doc.floor047_world, undefined);
    oldTab.close(); other.close(); check.close();
  }
  ok("#1110 預設保護：未接 onReplaced 的舊分頁不覆寫正式主檔");

  console.log(`\ntests-shared-save: ${passed} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
