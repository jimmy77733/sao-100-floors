/**
 * 第 47 層 — 交易系統（NPC 本人交易/攤位/素材賣出/親密度殺價/防具）
 * 價格表驅動：config/trade-config.js（晚單位，待 Cardinal 定案）。
 * 存檔 localStorage sao_f47_trade_v1：親密度、素材庫存、道具、防具裝備。
 * 演出：成交 burst＋音效＋Col toast；缺錢搖頭台詞；首次購買專屬台詞。
 */
import { ITEMS, MATERIALS, SHOPS, DROPS, AFFINITY, HAGGLE, priceFor, sellPriceOf,
  haggleRoll, defToMitigation, shopForNpc } from '../config/trade-config.js';
import { createTradeUI } from '../ui/trade-ui.js';

let kernel;
const SAVE_KEY = 'sao_f47_trade_v1';
const state = { affinity: {}, chats: {}, materials: {}, items: {},
  armorOwned: [], equipped: {}, firstBuy: {}, haggleLock: {} };
let ui = null;

function load() {
  try { const raw = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (raw && typeof raw === 'object') for (const k of Object.keys(state))
      if (raw[k] && typeof raw[k] === 'object') state[k] = raw[k];
  } catch (e) { /* 存檔損壞用預設，不擋遊戲 */ }
  state.armorOwned = (state.armorOwned || []).filter(id => ITEMS[id]?.kind === 'armor');
}
function save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (e) {} }
const affinityOf = id => Math.min(AFFINITY.max, state.affinity[id] || 0);
function addAffinity(id, n, why) {
  if (!id) return;
  const before = affinityOf(id);
  state.affinity[id] = Math.min(AFFINITY.max, before + n);
  if (state.affinity[id] > before && why)
    kernel.toast(`與${why}的親密度 +${n}（${state.affinity[id]}）`, 'AFFINITY', 1800);
  save();
}
const totalDef = () => Object.values(state.equipped)
  .reduce((s, id) => s + (ITEMS[id]?.def || 0), 0);
const mitigation = () => defToMitigation(totalDef());

function addMaterial(id, n = 1, quiet = false) {
  if (!MATERIALS[id]) return;
  state.materials[id] = (state.materials[id] || 0) + n; save();
  if (!quiet) kernel.toast(`獲得素材「${MATERIALS[id].name}」×${n}（持有 ${state.materials[id]}，可到店家賣出）`, 'ITEM GET', 2400);
}
function dropFor(mon) { // 擊殺掉落入庫（取代舊 toast-only 素材）
  const table = DROPS[mon.dropKind || mon.kind] || [];
  let delay = 650;
  for (const [id, chance, max] of table) if (Math.random() < chance) {
    const n = 1 + ((Math.random() * max) | 0);
    setTimeout(() => addMaterial(id, n), delay); delay += 500;
  }
}
function fx(npc, colDelta) {
  const p = kernel.player;
  kernel.burst(p.pos.x, p.y + 1.6, p.pos.z, 26, 0xffd23e, 2.0, 1.2, -0.8, 1.6);
  if (npc) kernel.burst(npc.pos.x, (npc.y || p.y) + 1.8, npc.pos.z, 18, 0xffb7cf, 1.6, 1.0, -0.6, 1.4);
  kernel.Snd.coin(); kernel.updateHUD();
  if (colDelta) kernel.toast(`Col ${colDelta > 0 ? '+' : ''}${colDelta.toLocaleString()}（持有 ${p.col.toLocaleString()}）`,
    'COL', 2000);
}
const FIRST_LINES = { flora: '芙蘿拉：「第一筆生意！這束花的心意，我記下了。」',
  mitsu: '蜜月：「開張大吉！蜜蜂們都醒了。」', otto: '奧托：「哼，眼光不錯。種子要好好種。」',
  bard: '里拉：「這一杯，我為你多唱一段。」', aoi: '小葵：「染坊的第一位客人！悠真你看！」',
  rei: '玲音：「謝謝你……琉璃回來，我會告訴她是你幫的忙。」',
  baba: '花婆婆：「好孩子，這香氣配你。」', marian: '瑪莉安：「路上小心，累了就回旅館。」' };

const trade = {
  state, haggleOff: 0, affinityOf, totalDef, mitigation, addMaterial, dropFor,
  openShop(shop, npc) { ui.open(shop, npc); },
  shopForNpc,
  /* 閒聊：親密度上升、解除殺價冷卻 */
  onChat(npc) {
    state.chats[npc.id] = (state.chats[npc.id] || 0) + 1;
    if (state.haggleLock[npc.id] > 0) state.haggleLock[npc.id]--;
    addAffinity(npc.id, AFFINITY.perChat, npc.name); save();
  },
  onGift(npc) { addAffinity(npc.id, AFFINITY.perGift, npc.name); },
  tryHaggle(npc) {
    if (!npc) return '攤位不殺價，找店主本人聊聊吧。';
    if (state.haggleLock[npc.id] > 0) return `${npc.name}搖搖頭：「剛才不是談過了嗎？先聊聊別的。」`;
    const r = haggleRoll(affinityOf(npc.id));
    state.haggleLock[npc.id] = HAGGLE.cooldownChats; save();
    if (r.ok) { trade.haggleOff = r.off;
      kernel.Snd.ui();
      return `${npc.name}笑了：「看在交情上，這次便宜 ${(r.off * 100).toFixed(0)}%！」`; }
    return `${npc.name}為難地搖頭：「這已經是實價了……常來聊聊，我再想想。」`;
  },
  act(tab, id, qty, shop, npc) {
    const p = kernel.player;
    if (tab === 'buy') {
      const def = ITEMS[id], price = priceFor(def, npc ? affinityOf(npc.id) : 0, trade.haggleOff);
      const total = price.final * qty;
      if (p.col < total) { kernel.Snd.ui();
        return npc ? `${npc.name}搖搖頭：「Col 好像不夠呢（還差 ${(total - p.col).toLocaleString()}）。」`
                   : `Col 不足（還差 ${(total - p.col).toLocaleString()}）。`; }
      p.col -= total;
      if (def.kind === 'armor') { if (!state.armorOwned.includes(id)) state.armorOwned.push(id);
        if (!state.equipped[def.slot]) state.equipped[def.slot] = id; }
      else if (def.kind === 'flower') { if (kernel.giveFlower) kernel.giveFlower(def.name);
        else p.hasFlower = def.name; if (qty > 1) state.items[id] = (state.items[id] || 0) + qty - 1; }
      else state.items[id] = (state.items[id] || 0) + qty;
      trade.haggleOff = 0;
      if (npc) addAffinity(npc.id, AFFINITY.perTrade);
      save(); fx(npc, -total);
      let m = `買下了「${def.name}」×${qty}。`;
      if (npc && !state.firstBuy[shop.id]) { state.firstBuy[shop.id] = 1; save();
        m += ' ' + (FIRST_LINES[npc.id] || ''); }
      if (def.kind === 'armor') m += ` 已裝備（總防禦 ${totalDef()}，減傷 ${(mitigation() * 100).toFixed(1)}%）。`;
      return m;
    }
    if (tab === 'sell') {
      const have = state.materials[id] || 0, n = Math.min(qty, have);
      if (!n) return '沒有這個素材了。';
      const total = sellPriceOf(id) * n;
      state.materials[id] = have - n; p.col += total;
      if (npc) addAffinity(npc.id, AFFINITY.perTrade);
      save(); fx(npc, total);
      return `賣出「${MATERIALS[id].name}」×${n}，獲得 ${total.toLocaleString()} Col。`;
    }
    // bag
    const def = ITEMS[id];
    if (def.kind === 'armor') {
      if (state.equipped[def.slot] === id) delete state.equipped[def.slot];
      else state.equipped[def.slot] = id;
      save(); kernel.Snd.ui();
      return `${state.equipped[def.slot] === id ? '裝備' : '卸下'}了「${def.name}」。總防禦 ${totalDef()}，減傷 ${(mitigation() * 100).toFixed(1)}%。`;
    }
    if ((state.items[id] || 0) <= 0) return '數量不足。';
    state.items[id]--;
    if (def.heal) p.hp = Math.min(p.maxhp, p.hp + def.heal);
    if (def.buff) p.buff = Math.max(p.buff, def.buff);
    if (def.kind === 'flower' && kernel.giveFlower) kernel.giveFlower(def.name);
    save(); fx(null, 0);
    return `使用了「${def.name}」${def.heal ? `，HP 回復 ${def.heal}` : ''}${def.buff ? `，劍技提升 ${def.buff} 秒` : ''}。`;
  },
  snapshot: () => JSON.parse(JSON.stringify(state)),
  restore(s) { if (!s || typeof s !== 'object') return false;
    for (const k of Object.keys(state)) if (s[k] && typeof s[k] === 'object') state[k] = s[k];
    save(); return true; },
};

/* 攤位/倉庫場景互動點（nearestInteract 的 cand 注入） */
function tradeInteract(cand) {
  for (const s of SHOPS) if (s.stall)
    cand(s.stall[0], s.stall[1], 2.6, `交易・${s.name}`, () => {
      const npc = s.npc ? kernel.npcs.find(n => n.id === s.npc) : null;
      ui.open(s, npc);
    });
}

export function register(context) {
  kernel = context;
  kernel.trade = trade;
  kernel.tradeInteract = tradeInteract;
}
export async function init(context) {
  kernel = context;
  load();
  ui = createTradeUI(kernel, trade);
  /* 防具減傷：包裝 damagePlayer（Boss/怪物傷害皆經此） */
  const origDamage = kernel.damagePlayer;
  if (origDamage && !origDamage._tradeWrapped) {
    const wrapped = (dmg, from) => {
      const m = mitigation();
      origDamage(m > 0 ? Math.max(1, Math.round(dmg * (1 - m))) : dmg, from);
    };
    wrapped._tradeWrapped = true;
    kernel.damagePlayer = wrapped;
  }
  kernel._mark?.('trade');
}
