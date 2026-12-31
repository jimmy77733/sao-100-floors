/**
 * 第 56 層 帕尼村 — 交易系統（2026-12-30）
 * 職責：商人 NPC 交易（買/賣/賣回）、閒聊親密度與殺價、雜貨效果 Buff、
 *       防具彙總（減傷/重量）、素材庫存閉環、要塞巡邏敵對化微調。
 * 價格全部引用 trade-data.js PRICE_TABLE_56（待 Cardinal 定案，只改表）。
 * 存檔：expState.materials/affinity/ownedArmors/equippedArmor/tradeSeen
 *       隨 minigames save() 一起寫入 sao56-expansion-v1。
 * 依賴（kernel 共享）：expState, saveExpansion, P, npcs, toast, subtitle, SFX,
 *   startDialogue/closeDialogue（包裝）、weaponCatalog/buyWeapon/equipWeapon/
 *   weaponOwned、expUI.refresh、groundH、burst、V3
 * 匯出（kernel 共享）：openTrade, openTradeByName, tradeState, addMaterial,
 *   armorStats, armorDamageMul, atkBuffMul, applyGoodsEffect, buyGoods,
 *   sellMaterial, sellBack, buyArmor, equipArmor, useGoods, updateTrade
 */

import {
  PRICE_TABLE_56, GOODS56, goodsById, goodsByName, ARMORS56, armorById,
  ARMOR_SLOTS, MATERIAL_PRICES56, TRADERS56, isTrader,
  affinityDiscount, haggleRoll, buyPrice, sellBackPrice, materialPrice,
} from "./trade-data.js";

let kernel;
const CHAT_COOLDOWN_MS = 45000;   // 同一商人閒聊親密度冷卻（防連點刷）
let buffs = { atkMul: 1, atkUntil: 0, lampUntil: 0 };
let fortAlert = { warnedAt: 0, shoveCd: 0 };

function st(){
  const s = kernel.expState || (kernel.expState = {});
  if(!s.materials || typeof s.materials !== "object") s.materials = {};
  if(!s.affinity || typeof s.affinity !== "object") s.affinity = {};
  if(!Array.isArray(s.ownedArmors)) s.ownedArmors = [];
  if(!s.ownedArmors.includes("cloth-wrap")) s.ownedArmors.unshift("cloth-wrap");
  s.ownedArmors = [...new Set(s.ownedArmors)].filter(id => armorById(id));
  if(!s.equippedArmor || typeof s.equippedArmor !== "object") s.equippedArmor = {};
  for(const slot of ARMOR_SLOTS){
    const id = s.equippedArmor[slot];
    if(id && (!armorById(id) || armorById(id).slot !== slot || !s.ownedArmors.includes(id)))
      delete s.equippedArmor[slot];
  }
  if(!s.equippedArmor.body) s.equippedArmor.body = "cloth-wrap";
  if(!s.tradeSeen || typeof s.tradeSeen !== "object") s.tradeSeen = {};
  if(!s.inventory || typeof s.inventory !== "object") s.inventory = {};
  return s;
}
function persist(){
  if(typeof kernel.saveExpansion === "function") kernel.saveExpansion();
  if(kernel.expUI) kernel.expUI.refresh();
}
function todayStr(){
  const d = new Date();
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}
function affinityOf(name){ return (st().affinity[name] | 0); }
function haggleOf(name){ return haggleRoll(name, affinityOf(name), todayStr()); }
function priceFor(name, base){ return buyPrice(base, affinityOf(name), haggleOf(name)); }

/* ── 素材庫存（掉落/採集入庫，與舊 P.loot 顯示同步）── */
function addMaterial(name, n){
  const s = st();
  s.materials[name] = (s.materials[name] || 0) + (n || 1);
  if(kernel.P){
    kernel.P.loot = kernel.P.loot || {};
    kernel.P.loot[name] = s.materials[name];
  }
  persist();
  return s.materials[name];
}
function syncLootFromMaterials(){
  if(!kernel.P) return;
  kernel.P.loot = Object.assign({}, st().materials);
}

/* ── 防具彙總 ── */
function armorStats(){
  const s = st();
  let defPct = 0, defFlat = 0, weight = 0;
  const pieces = {};
  for(const slot of ARMOR_SLOTS){
    const a = armorById(s.equippedArmor[slot]);
    if(!a) continue;
    pieces[slot] = a;
    defPct += a.defPct; defFlat += a.defFlat; weight += a.weight;
  }
  defPct = Math.min(0.45, defPct);   // 減傷上限 45%，防疊滿無敵
  return { defPct, defFlat, weight, pieces };
}
/* movement.damagePlayer 呼叫：回傳實際傷害（至少 1） */
function armorDamageMul(amount){
  const a = armorStats();
  return Math.max(1, Math.round(amount * (1 - a.defPct) - a.defFlat));
}
function atkBuffMul(){
  return (kernel.perfTime || 0) < buffs.atkUntil ? buffs.atkMul : 1;
}
function lampOilActive(){ return (kernel.perfTime || 0) < buffs.lampUntil; }

/* ── 雜貨效果（補齊原 3 件無效果：磨石/燈油/毛毯，及新雜貨）── */
function applyGoodsEffect(id){
  const P = kernel.P, now = kernel.perfTime || 0;
  const heal = n => { P.hp = Math.min(P.maxHp, P.hp + n); };
  switch(id){
    case "ration": heal(35); return "吃下松脂乾糧 · HP +35";
    case "well-water": P.stamina = P.maxStamina; return "喝下夜井甜水 · 耐力全滿";
    case "whetstone":
      buffs.atkMul = 1.12; buffs.atkUntil = now + 180;
      return "磨利劍刃 · 攻擊 +12%（180 秒）";
    case "chisel-tool":
      buffs.atkMul = Math.max(atkBuffMul(), 1.06); buffs.atkUntil = now + 120;
      return "鑿刀上手 · 攻擊 +6%（120 秒）";
    case "trap-kit":
      buffs.atkMul = Math.max(atkBuffMul(), 1.08); buffs.atkUntil = now + 150;
      return "伏擊準備完成 · 攻擊 +8%（150 秒）";
    case "lamp-oil":
      buffs.lampUntil = now + 300;
      return "添了燈油 · 夜間燈火更亮更遠（300 秒）";
    case "wool":
      heal(25); P.stamina = P.maxStamina;
      return "裹著毛毯休息 · HP +25、耐力全滿";
    case "heal-crystal": heal(60); return "捏碎回復結晶 · HP +60";
    case "spice": heal(20); P.stamina = P.maxStamina; return "香料下肚 · HP +20、耐力全滿";
    case "fodder": heal(15); return "嚼了草料（意外的香）· HP +15";
    default: return null;   // 收藏品無使用效果
  }
}
function useGoods(name){
  const g = goodsByName(name), s = st();
  if(!g || !(s.inventory[name] > 0)) return false;
  const msg = applyGoodsEffect(g.id);
  if(!msg){ kernel.toast(name + "是收藏品，可在商人處賣回", 2.4); return false; }
  s.inventory[name]--;
  if(s.inventory[name] <= 0) delete s.inventory[name];
  if(kernel.SFX) kernel.SFX.ui();
  kernel.toast(msg, 3);
  persist();
  return true;
}

/* ── 買賣 ── */
function spendCoins(npcName, price){
  const s = st();
  if((s.coins || 0) < price){
    const t = TRADERS56[npcName];
    if(t) kernel.subtitle(npcName, t.noMoney, 3.6);
    kernel.toast("珂爾不夠（需要 " + price + "，持有 " + (s.coins || 0) + "）", 2.6);
    return false;
  }
  s.coins -= price;
  return true;
}
function firstBuyLine(npcName){
  const s = st(), t = TRADERS56[npcName];
  if(t && !s.tradeSeen[npcName]){
    s.tradeSeen[npcName] = 1;
    kernel.subtitle(npcName, t.firstBuy, 3.8);
  }
}
function buyGoods(npcName, goodsId, qty){
  const g = goodsById(goodsId);
  if(!g) return false;
  qty = Math.max(1, Math.min(20, qty | 0 || 1));
  const price = priceFor(npcName, g.price) * qty;
  if(!spendCoins(npcName, price)) return false;
  const s = st();
  s.inventory[g.name] = (s.inventory[g.name] || 0) + qty;
  if(kernel.SFX) kernel.SFX.coin();
  kernel.toast("買入 " + g.name + " ×" + qty + "（-" + price + " 珂爾）· 在交易面板「使用」", 3);
  firstBuyLine(npcName);
  persist();
  return true;
}
function buyArmor(npcName, armorId){
  const a = armorById(armorId), s = st();
  if(!a) return false;
  if(s.ownedArmors.includes(armorId)){ kernel.toast("已持有「" + a.name + "」", 2.4); return false; }
  const price = priceFor(npcName, a.price);
  if(!spendCoins(npcName, price)) return false;
  s.ownedArmors.push(armorId);
  if(kernel.SFX) kernel.SFX.coin();
  kernel.toast("買入防具「" + a.name + "」· 點「裝備」穿上", 3.2);
  firstBuyLine(npcName);
  persist();
  return true;
}
function equipArmor(armorId){
  const a = armorById(armorId), s = st();
  if(!a || !s.ownedArmors.includes(armorId)) return false;
  if(kernel.bossInArena || kernel.bossCombat){
    kernel.toast("Boss 戰中不可更換防具", 2.4); return false;
  }
  s.equippedArmor[a.slot] = armorId;
  if(kernel.SFX) kernel.SFX.ui();
  const sum = armorStats();
  kernel.toast("已裝備「" + a.name + "」· 總減傷 " + Math.round(sum.defPct * 100) +
    "%＋固定 " + sum.defFlat, 3);
  persist();
  return true;
}
function sellMaterial(npcName, name, qty){
  const s = st();
  const have = s.materials[name] || 0;
  qty = qty === "all" ? have : Math.max(1, Math.min(have, qty | 0 || 1));
  if(!have || qty <= 0 || !MATERIAL_PRICES56[name]) return false;
  const unit = materialPrice(name, affinityOf(npcName));
  s.materials[name] -= qty;
  if(s.materials[name] <= 0) delete s.materials[name];
  s.coins = (s.coins || 0) + unit * qty;
  syncLootFromMaterials();
  if(kernel.SFX) kernel.SFX.coin();
  kernel.toast("賣出 " + name + " ×" + qty + "（+" + unit * qty + " 珂爾）", 3);
  persist();
  return true;
}
/* 賣回：雜貨/防具/武器（裝備中不可賣，起始裝備不可賣） */
function sellBack(npcName, kind, idOrName){
  const s = st();
  if(kind === "goods"){
    const g = goodsByName(idOrName);
    if(!g || !(s.inventory[idOrName] > 0)) return false;
    const price = sellBackPrice(g.price);
    s.inventory[idOrName]--;
    if(s.inventory[idOrName] <= 0) delete s.inventory[idOrName];
    s.coins = (s.coins || 0) + price;
    kernel.toast("賣回 " + idOrName + "（+" + price + " 珂爾）", 2.8);
  }else if(kind === "armor"){
    const a = armorById(idOrName);
    if(!a || a.starter || !s.ownedArmors.includes(idOrName)) return false;
    if(s.equippedArmor[a.slot] === idOrName){
      kernel.toast("裝備中的防具不可賣，先換下", 2.6); return false;
    }
    const price = sellBackPrice(a.price);
    s.ownedArmors = s.ownedArmors.filter(x => x !== idOrName);
    s.coins = (s.coins || 0) + price;
    kernel.toast("賣回防具「" + a.name + "」（+" + price + " 珂爾）", 2.8);
  }else if(kind === "weapon"){
    const w = (kernel.weaponCatalog ? kernel.weaponCatalog() : [])
      .find(x => x.id === idOrName);
    if(!w || w.starter || !kernel.weaponOwned(idOrName)) return false;
    if(kernel.currentWeapon().id === idOrName){
      kernel.toast("裝備中的武器不可賣，先切換", 2.6); return false;
    }
    const price = sellBackPrice(w.price);
    s.ownedWeapons = (s.ownedWeapons || []).filter(x => x !== idOrName);
    s.coins = (s.coins || 0) + price;
    kernel.toast("賣回武器「" + w.name + "」（+" + price + " 珂爾）", 2.8);
  }else return false;
  if(kernel.SFX) kernel.SFX.coin();
  persist();
  return true;
}

/* ── 開店（UI 在 trade-ui.js，經 kernel.tradeUI 注入）── */
function openTrade(npc){
  if(!npc || !isTrader(npc.name)) return false;
  if(kernel.bossInArena || kernel.bossCombat){
    kernel.toast("Boss 戰中不可交易", 2.4); return false;
  }
  if(kernel.tradeUI) return kernel.tradeUI.open(npc);
  if(kernel.expUI) kernel.expUI.showShop();   // UI 未載入時退回舊商店
  return true;
}
function openTradeByName(name){
  const npc = (kernel.npcs || []).find(n => n.name === name);
  return npc ? openTrade(npc) : false;
}

/* ── 閒聊親密度：包裝 startDialogue，商人先出「閒聊/交易」選擇 ── */
function wrapDialogue(){
  const origStart = kernel.startDialogue;
  if(typeof origStart !== "function" || origStart._tradeWrapped) return;
  const wrapped = function(n, opts){
    if(n && isTrader(n.name) && !(opts && opts.chatOnly) && kernel.tradeUI){
      kernel.tradeUI.choice(n, () => {
        grantChatAffinity(n.name);
        origStart(n);
      }, () => openTrade(n));
      return;
    }
    if(n && isTrader(n.name)) grantChatAffinity(n.name);
    return origStart(n);
  };
  wrapped._tradeWrapped = true;
  kernel.startDialogue = wrapped;
}
function grantChatAffinity(name){
  const s = st();
  s.chatAt = s.chatAt || {};
  const now = Date.now();
  if(now - (s.chatAt[name] || 0) < CHAT_COOLDOWN_MS) return;
  s.chatAt[name] = now;
  s.affinity[name] = Math.min(20, (s.affinity[name] | 0) + PRICE_TABLE_56.affinityPerChat);
  const off = Math.round(affinityDiscount(s.affinity[name]) * 100);
  kernel.toast("與" + name + "親密度 +" + PRICE_TABLE_56.affinityPerChat +
    "（現 " + s.affinity[name] + "，交易折扣 " + off + "%" +
    (s.affinity[name] >= PRICE_TABLE_56.haggleMinAffinity ? "，有機會殺價" : "") + "）", 3.2);
  persist();
}

/* ── 要塞巡邏敵對化微調 ──
   聖龍哨兵不主動攻擊（劇情未定案）：靠近要塞吊閘先警告，硬闖警戒圈
   會被哨兵推離（無傷害）＋警戒冷卻；要塞周邊另有巡邏野獸（creatures）。 */
function updateFortPatrol(dt){
  if(!kernel.P || !kernel.P.started || kernel.bossInArena) return;
  fortAlert.shoveCd = Math.max(0, fortAlert.shoveCd - dt);
  const gate = { x: 84, z: -16 };
  const d = Math.hypot(kernel.P.pos.x - gate.x, kernel.P.pos.z - gate.z);
  const now = kernel.perfTime || 0;
  if(d < 17 && d >= 9 && now - fortAlert.warnedAt > 25){
    fortAlert.warnedAt = now;
    kernel.subtitle("聖龍聯合哨兵", "吊閘警戒圈，停步。攻略會議有結論前，誰都不能穿過去。", 4);
  }
  if(d < 9 && fortAlert.shoveCd <= 0){
    fortAlert.shoveCd = 6;
    const dx = kernel.P.pos.x - gate.x, dz = kernel.P.pos.z - gate.z;
    const len = Math.hypot(dx, dz) || 1;
    kernel.P.vel.x += dx / len * 9;
    kernel.P.vel.z += dz / len * 9;
    kernel.P.shake = Math.max(kernel.P.shake || 0, .35);
    kernel.subtitle("聖龍聯合哨兵", "退後！再闖警戒圈，我們就當敵對勢力處理。", 4);
    if(kernel.SFX) kernel.SFX.hurt(false);
    if(kernel.burst) kernel.burst(
      kernel.P.pos.clone().add(new kernel.V3(0, 1.2, 0)), 14,
      { cols:[0x9fb4d8, 0xd8e4f0, 0xffffff], s0:1, s1:4, g:6, life:.6 });
  }
}

function updateTrade(dt){
  updateFortPatrol(dt);
  /* 燈油效果：路燈光暈放大（exploration 每幀寫 opacity，這裡只縮放） */
  const lamps = kernel.explore && kernel.explore.devices && kernel.explore.devices.lamps;
  if(lamps){
    const target = lampOilActive() ? 3.1 : 2.1;
    for(const lamp of lamps)
      if(lamp.sprite) lamp.sprite.scale.set(target, target, 1);
  }
}

function tradeState(){
  const s = st();
  return {
    coins: s.coins || 0, materials: Object.assign({}, s.materials),
    affinity: Object.assign({}, s.affinity),
    ownedArmors: s.ownedArmors.slice(),
    equippedArmor: Object.assign({}, s.equippedArmor),
    armor: armorStats(), atkBuffMul: atkBuffMul(), lampOil: lampOilActive(),
    priceTable: PRICE_TABLE_56,
  };
}

export function register(context){
  kernel = context;
  kernel.openTrade = openTrade;
  kernel.openTradeByName = openTradeByName;
  kernel.tradeState = tradeState;
  kernel.addMaterial = addMaterial;
  kernel.armorStats = armorStats;
  kernel.armorDamageMul = armorDamageMul;
  kernel.atkBuffMul = atkBuffMul;
  kernel.applyGoodsEffect = applyGoodsEffect;
  kernel.buyGoods = buyGoods;
  kernel.sellMaterial = sellMaterial;
  kernel.sellBack = sellBack;
  kernel.buyArmor = buyArmor;
  kernel.equipArmor = equipArmor;
  kernel.useGoods = useGoods;
  kernel.updateTrade = updateTrade;
  kernel.tradePriceFor = priceFor;
  kernel.tradeAffinityOf = affinityOf;
  kernel.tradeHaggleOf = haggleOf;
  kernel.isTrader56 = isTrader;
}

export async function init(context){
  kernel = context;
  st();
  /* 舊存檔 P.loot（未持久化）與素材庫存合併一次 */
  if(kernel.P && kernel.P.loot){
    for(const [name, n] of Object.entries(kernel.P.loot))
      if(MATERIAL_PRICES56[name] && !(st().materials[name] > 0))
        st().materials[name] = n;
  }
  syncLootFromMaterials();
  wrapDialogue();
  persist();
}
