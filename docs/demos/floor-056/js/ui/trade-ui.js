/**
 * 第 56 層 帕尼村 — 交易介面（2026-12-30）
 * 職責：商人「閒聊/看看商品」選擇、買賣面板（買入/賣出/持有）、
 *       商品預覽（程序化 Canvas 圖示＋屬性條＋效果/賣回價）、數量選擇、
 *       親密度/殺價顯示、成交金幣飛入動畫。樣式在 css/trade.css。
 * 效能：預覽用 2D Canvas 圖示（非 WebGL），面板開啟不新增 draw call；
 *       圖示以 icon+hue 快取 dataURL，列表重繪不重畫。
 * 授權：圖示全部程序化繪製，無外部素材。
 * 依賴（kernel 共享）：expState, P, toast, SFX, tradePriceFor,
 *   tradeAffinityOf, tradeHaggleOf, buyGoods, buyArmor, equipArmor,
 *   sellMaterial, sellBack, useGoods, weaponCatalog, weaponOwned,
 *   currentWeapon, buyWeapon, equipWeapon, armorStats
 * 匯出（kernel 共享）：tradeUI {open, choice, close, panelOpen}
 */

import {
  PRICE_TABLE_56, GOODS56, goodsById, ARMORS56, armorById, ARMOR_SLOT_LABEL,
  MATERIAL_PRICES56, MATERIAL_ICON, TRADERS56, sellBackPrice, materialPrice,
  affinityDiscount,
} from "../systems/trade-data.js";

let kernel;
let rootEl, panelEl, choiceEl;
let cur = null;   // {npc, tab, selected:{kind,id}, qty}
const iconCache = {};

function el(tag, cls, text){
  const e = document.createElement(tag);
  if(cls) e.className = cls;
  if(text != null) e.textContent = text;
  return e;
}
function btn(label, fn, cls){
  const b = el("button", "trBtn" + (cls ? " " + cls : ""), label);
  b.type = "button";
  b.addEventListener("click", e => {
    e.stopPropagation(); b.blur();
    if(kernel.SFX) kernel.SFX.ui();
    fn();
  });
  return b;
}

/* ── 程序化圖示（Canvas 2D，128px，依 kind 畫輪廓＋高光）── */
function drawIcon(g, icon, hue){
  const S = 128, cx = 64, cy = 66;
  const grad = g.createRadialGradient(cx - 18, cy - 24, 8, cx, cy, 62);
  grad.addColorStop(0, "rgba(255,255,255,.28)");
  grad.addColorStop(.45, "rgba(255,255,255,.05)");
  grad.addColorStop(1, "rgba(0,0,0,.28)");
  g.fillStyle = grad;
  g.beginPath(); g.arc(cx, cy, 58, 0, 7); g.fill();
  g.strokeStyle = "rgba(216,201,164,.55)"; g.lineWidth = 2;
  g.beginPath(); g.arc(cx, cy, 58, 0, 7); g.stroke();
  g.fillStyle = hue; g.strokeStyle = hue; g.lineCap = "round"; g.lineJoin = "round";
  const dark = "rgba(20,16,10,.55)", light = "rgba(255,255,255,.75)";
  const poly = pts => {
    g.beginPath();
    pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]));
    g.closePath(); g.fill();
  };

  /* 防具美化（2026-12-31 Jimmy：太醜重做）：分材質多層繪製——
     布裹/皮甲/鐵胸/鱗鎧/斗篷各自輪廓、陰影漸層、扣具鉚釘與高光。 */
  const shade = (hex, f) => {
    const n = parseInt(hex.slice(1), 16);
    const c = v => Math.max(0, Math.min(255, Math.round(v * f)));
    return "rgb(" + c(n >> 16) + "," + c((n >> 8) & 255) + "," + c(n & 255) + ")";
  };
  const torso = (wTop, wBot, yTop, yBot) => { g.beginPath();
    g.moveTo(cx - 13, yTop);
    g.quadraticCurveTo(cx, yTop + 11, cx + 13, yTop);
    g.quadraticCurveTo(cx + wTop, yTop + 5, cx + wTop + 3, yTop + 20);
    g.quadraticCurveTo(cx + wTop - 6, yTop + 34, cx + wBot - 4, (yTop + yBot) / 2);
    g.quadraticCurveTo(cx + wBot, yBot - 8, cx + wBot - 2, yBot);
    g.quadraticCurveTo(cx, yBot + 5, cx - wBot + 2, yBot);
    g.quadraticCurveTo(cx - wBot, yBot - 8, cx - wBot + 4, (yTop + yBot) / 2);
    g.quadraticCurveTo(cx - wTop + 6, yTop + 34, cx - wTop - 3, yTop + 20);
    g.quadraticCurveTo(cx - wTop, yTop + 5, cx - 13, yTop);
    g.closePath(); };
  const fillGrad = (x0, x1, stops) => {
    const gr = g.createLinearGradient(x0, 0, x1, 0);
    stops.forEach(s => gr.addColorStop(s[0], s[1]));
    g.fillStyle = gr; g.fill(); };
  const rivets = pts => pts.forEach(pt => {
    g.beginPath(); g.arc(pt[0], pt[1], 2.3, 0, 7);
    g.fillStyle = "#e8d9a8"; g.fill();
    g.strokeStyle = "rgba(60,44,18,.8)"; g.lineWidth = 1; g.stroke();
    g.beginPath(); g.arc(pt[0] - .8, pt[1] - .8, .9, 0, 7);
    g.fillStyle = "rgba(255,255,255,.9)"; g.fill(); });
  const drawArmorBody = kind => {
    if (kind === "cloak") {                    // 斗篷：兜帽＋垂褶＋金扣
      g.beginPath();
      g.moveTo(cx, 24);
      g.quadraticCurveTo(cx + 30, 30, cx + 34, 58);
      g.quadraticCurveTo(cx + 38, 88, cx + 30, 104);
      g.quadraticCurveTo(cx, 96, cx - 30, 104);
      g.quadraticCurveTo(cx - 38, 88, cx - 34, 58);
      g.quadraticCurveTo(cx - 30, 30, cx, 24);
      g.closePath();
      fillGrad(cx - 36, cx + 36, [[0, shade(hue, .62)], [.4, shade(hue, 1.18)], [.65, hue], [1, shade(hue, .55)]]);
      g.strokeStyle = shade(hue, .4); g.lineWidth = 2; g.stroke();
      g.save(); g.clip();
      g.strokeStyle = shade(hue, .55); g.lineWidth = 3; g.lineCap = "round";
      [-20, -9, 3, 15, 25].forEach((dx, i) => { g.beginPath();
        g.moveTo(cx + dx * .5, 46);
        g.quadraticCurveTo(cx + dx, 74, cx + dx * 1.15, 104);
        g.strokeStyle = shade(hue, i % 2 ? .6 : 1.25); g.stroke(); });
      g.restore();
      g.beginPath(); g.ellipse(cx, 40, 17, 14, 0, 0, 7);       // 兜帽內側
      g.fillStyle = shade(hue, .45); g.fill();
      g.strokeStyle = "#e8ddc4"; g.lineWidth = 4; g.stroke();   // 毛邊
      g.beginPath(); g.ellipse(cx, 41, 11, 9, 0, 0, 7);
      g.fillStyle = "rgba(16,12,8,.85)"; g.fill();
      g.beginPath(); g.arc(cx, 58, 6, 0, 7);                    // 金扣＋鍊
      g.fillStyle = "#ffd75e"; g.fill();
      g.strokeStyle = "#9a7418"; g.lineWidth = 1.6; g.stroke();
      g.strokeStyle = "#d9b84a"; g.lineWidth = 2;
      g.beginPath(); g.moveTo(cx - 18, 52); g.quadraticCurveTo(cx, 62, cx + 18, 52); g.stroke();
      return;
    }
    torso(27, 25, 30, 102);
    fillGrad(cx - 30, cx + 30, [[0, shade(hue, .66)], [.36, shade(hue, 1.22)], [.62, hue], [1, shade(hue, .58)]]);
    g.save(); torso(27, 25, 30, 102); g.clip();
    if (kind === "cloth") {                    // 布裹：斜纏布帶＋縫線＋結
      g.lineWidth = 11; g.lineCap = "round";
      for (let i = 0; i < 6; i++) {
        g.strokeStyle = shade(hue, i % 2 ? .88 : 1.14);
        g.beginPath(); g.moveTo(cx - 32, 44 + i * 12);
        g.quadraticCurveTo(cx, 52 + i * 12, cx + 32, 40 + i * 12); g.stroke(); }
      g.setLineDash([4, 3]); g.strokeStyle = "rgba(90,72,44,.75)"; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(cx, 40); g.lineTo(cx, 100); g.stroke(); g.setLineDash([]);
    } else if (kind === "leather") {           // 皮甲：胸片＋皮帶扣＋鉚釘
      g.strokeStyle = shade(hue, .5); g.lineWidth = 2.4;
      g.beginPath(); g.moveTo(cx, 42); g.lineTo(cx, 100); g.stroke();
      [58, 74, 90].forEach(y => { g.beginPath();
        g.moveTo(cx - 27, y); g.quadraticCurveTo(cx, y + 6, cx + 27, y); g.stroke(); });
      g.fillStyle = "rgba(255,235,200,.16)";
      g.beginPath(); g.ellipse(cx - 13, 56, 9, 15, .25, 0, 7); g.fill();
      g.beginPath(); g.ellipse(cx + 13, 56, 9, 15, -.25, 0, 7); g.fill();
    } else if (kind === "iron") {              // 鐵胸：胸肌弧＋中脊＋裙甲片
      g.fillStyle = "rgba(255,255,255,.28)";
      g.beginPath(); g.ellipse(cx - 13, 55, 10, 16, .3, 0, 7); g.fill();
      g.beginPath(); g.ellipse(cx + 13, 55, 10, 16, -.3, 0, 7); g.fill();
      g.strokeStyle = shade(hue, .48); g.lineWidth = 3;
      g.beginPath(); g.moveTo(cx, 42); g.quadraticCurveTo(cx + 2, 68, cx, 88); g.stroke();
      g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(cx - 3, 44); g.quadraticCurveTo(cx - 1, 68, cx - 3, 86); g.stroke();
      for (let r = 0; r < 3; r++) {             // fauld 裙甲三片
        g.beginPath();
        g.moveTo(cx - 25 + r * 2, 86 + r * 7);
        g.quadraticCurveTo(cx, 94 + r * 7, cx + 25 - r * 2, 86 + r * 7);
        g.lineTo(cx + 23 - r * 2, 93 + r * 7);
        g.quadraticCurveTo(cx, 101 + r * 7, cx - 23 + r * 2, 93 + r * 7);
        g.closePath();
        g.fillStyle = shade(hue, 1.05 - r * .14); g.fill();
        g.strokeStyle = shade(hue, .45); g.lineWidth = 1.6; g.stroke(); }
    } else {                                   // 鱗鎧：交錯鱗片
      for (let r = 0; r < 6; r++) for (let i = -3; i <= 3; i++) {
        const x = cx + i * 11 + (r % 2) * 5.5, y = 46 + r * 10;
        g.beginPath(); g.arc(x, y, 7.2, 0, Math.PI);
        g.fillStyle = shade(hue, (r + i) % 2 ? 1.16 : .9); g.fill();
        g.strokeStyle = shade(hue, .42); g.lineWidth = 1.4; g.stroke();
        g.beginPath(); g.arc(x - 2, y + 1.6, 3.8, .15, Math.PI * .8);
        g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 1.4; g.stroke(); }
    }
    g.fillStyle = "rgba(255,255,255,.14)";     // 左高光
    g.beginPath(); g.ellipse(cx - 15, 64, 6, 30, .1, 0, 7); g.fill();
    g.restore();
    torso(27, 25, 30, 102);
    g.strokeStyle = shade(hue, .38); g.lineWidth = 2.2; g.stroke();
    // 肩甲＋領口滾邊
    [-1, 1].forEach(sgn => {
      g.beginPath(); g.ellipse(cx + sgn * 26, 42, 10, 7.5, sgn * .55, 0, 7);
      g.fillStyle = shade(hue, 1.28); g.fill();
      g.strokeStyle = shade(hue, .42); g.lineWidth = 1.6; g.stroke();
      g.beginPath(); g.ellipse(cx + sgn * 26, 44, 10, 7.5, sgn * .55, .2, Math.PI - .2);
      g.strokeStyle = shade(hue, .6); g.stroke(); });
    g.beginPath(); g.moveTo(cx - 13, 30);
    g.quadraticCurveTo(cx, 41, cx + 13, 30);
    g.strokeStyle = kind === "iron" || kind === "scale" ? "#d9b84a" : shade(hue, .5);
    g.lineWidth = 3.4; g.stroke();
    if (kind === "leather" || kind === "cloth") {   // 腰帶＋金扣/布結
      g.fillStyle = kind === "leather" ? "#4a2f18" : shade(hue, .7);
      g.fillRect(cx - 25, 88, 50, 8);
      g.strokeStyle = "rgba(30,20,10,.7)"; g.lineWidth = 1.2;
      g.strokeRect(cx - 25, 88, 50, 8);
      if (kind === "leather") {
        g.fillStyle = "#ffd75e"; g.beginPath(); g.roundRect(cx - 7, 88.8, 14, 6.4, 2); g.fill();
        g.strokeStyle = "#9a7418"; g.stroke();
        rivets([[cx - 20, 92], [cx + 20, 92], [cx - 18, 52], [cx + 18, 52]]);
      } else {
        g.beginPath(); g.ellipse(cx + 8, 92, 6, 4.4, .5, 0, 7);
        g.fillStyle = shade(hue, 1.2); g.fill(); g.stroke();
        g.beginPath(); g.moveTo(cx + 10, 95); g.quadraticCurveTo(cx + 16, 102, cx + 13, 108);
        g.strokeStyle = shade(hue, .8); g.lineWidth = 4; g.lineCap = "round"; g.stroke(); }
    }
    if (kind === "iron") rivets([[cx - 19, 48], [cx + 19, 48], [cx - 21, 80], [cx + 21, 80], [cx, 46]]);
    if (kind === "scale") rivets([[cx - 20, 44], [cx + 20, 44]]);
  };
  switch(icon){
    case "ration": case "fodder":
      g.save(); g.translate(cx, cy); g.rotate(-.5);
      g.fillRect(-34, -13, 68, 26);
      g.fillStyle = dark;
      [-20, 0, 20].forEach(x => g.fillRect(x - 3, -13, 6, 26));
      g.fillStyle = light; g.fillRect(-34, -13, 68, 5);
      g.restore(); break;
    case "flask":
      poly([[54,34],[74,34],[74,50],[88,74],[88,96],[40,96],[40,74],[54,50]]);
      g.fillStyle = light; g.fillRect(50, 76, 28, 5);
      g.fillStyle = dark; g.fillRect(52, 28, 24, 8); break;
    case "stone":
      poly([[34,84],[48,48],[84,42],[98,78],[82,96],[46,96]]);
      g.strokeStyle = light; g.lineWidth = 3;
      g.beginPath(); g.moveTo(48, 70); g.lineTo(84, 62); g.stroke(); break;
    case "lamp":
      g.fillRect(56, 30, 16, 10);
      poly([[44,44],[84,44],[92,92],[36,92]]);
      g.fillStyle = "#ffd75e";
      g.beginPath(); g.ellipse(cx, 70, 11, 17, 0, 0, 7); g.fill();
      g.fillStyle = "#fff3c8";
      g.beginPath(); g.ellipse(cx, 74, 5, 9, 0, 0, 7); g.fill(); break;
    case "blanket": case "cloth":
      poly([[32,44],[96,38],[100,88],[36,96]]);
      g.strokeStyle = dark; g.lineWidth = 4;
      [56, 70, 84].forEach(y => {
        g.beginPath(); g.moveTo(34, y); g.lineTo(98, y - 6); g.stroke();
      });
      g.strokeStyle = light; g.lineWidth = 3;
      g.beginPath(); g.moveTo(34, 50); g.lineTo(97, 44); g.stroke(); break;
    case "crystal": case "core": case "moss-crystal":
      poly([[64,26],[88,58],[76,100],[52,100],[40,58]]);
      g.fillStyle = light; poly([[64,26],[72,58],[64,100],[56,58]]);
      g.fillStyle = "rgba(255,255,255,.9)";
      g.beginPath(); g.arc(56, 50, 4, 0, 7); g.fill(); break;
    case "spice":
      poly([[44,52],[84,52],[94,98],[34,98]]);
      g.fillStyle = dark; g.fillRect(50, 38, 28, 14);
      g.fillStyle = light;
      [[54,72],[68,80],[76,66]].forEach(p => {
        g.beginPath(); g.arc(p[0], p[1], 4, 0, 7); g.fill();
      }); break;
    case "horseshoe":
      g.lineWidth = 15;
      g.beginPath(); g.arc(cx, 62, 30, Math.PI * .95, Math.PI * 2.05); g.stroke();
      g.fillStyle = dark;
      [[40,44],[88,44],[36,70],[92,70]].forEach(p => {
        g.beginPath(); g.arc(p[0], p[1], 3.4, 0, 7); g.fill();
      }); break;
    case "chisel":
      g.save(); g.translate(cx, cy); g.rotate(.7);
      g.fillRect(-7, -42, 14, 62);
      poly([[-7,20],[7,20],[2,44],[-2,44]]);
      g.fillStyle = dark; g.fillRect(-10, -48, 20, 10);
      g.restore(); break;
    case "trap":
      g.lineWidth = 6;
      g.beginPath(); g.arc(cx, 74, 32, 0, 7); g.stroke();
      g.beginPath(); g.moveTo(cx, 74); g.lineTo(cx, 36); g.stroke();
      g.fillStyle = dark;
      for(let i = 0; i < 8; i++){
        const a = i / 8 * Math.PI * 2;
        g.beginPath();
        g.arc(cx + Math.cos(a) * 32, 74 + Math.sin(a) * 32, 4, 0, 7); g.fill();
      } break;
    case "armor-cloth": drawArmorBody("cloth"); break;
    case "armor-leather": drawArmorBody("leather"); break;
    case "armor-iron": drawArmorBody("iron"); break;
    case "armor-scale": drawArmorBody("scale"); break;
    case "cloak": drawArmorBody("cloak"); break;
    case "helm": case "helm-silver": {
      const silver = icon === "helm-silver";
      g.beginPath();                            // 盔體
      g.moveTo(cx - 32, 78);
      g.quadraticCurveTo(cx - 34, 38, cx, 30);
      g.quadraticCurveTo(cx + 34, 38, cx + 32, 78);
      g.quadraticCurveTo(cx, 86, cx - 32, 78);
      g.closePath();
      fillGrad(cx - 34, cx + 34, [[0, shade(hue, .6)], [.38, shade(hue, 1.25)], [.62, hue], [1, shade(hue, .55)]]);
      g.strokeStyle = shade(hue, .38); g.lineWidth = 2.2; g.stroke();
      g.save(); g.clip();
      g.strokeStyle = shade(hue, .55); g.lineWidth = 2.4;   // 盔片縫
      [-18, 0, 18].forEach(dx => { g.beginPath();
        g.moveTo(cx + dx * .4, 32);
        g.quadraticCurveTo(cx + dx, 54, cx + dx * 1.25, 82); g.stroke(); });
      g.fillStyle = "rgba(255,255,255,.4)";     // 高光
      g.beginPath(); g.ellipse(cx - 15, 48, 6, 15, .35, 0, 7); g.fill();
      g.restore();
      if (silver) {                             // 銀盔：中脊＋羽飾座
        g.beginPath(); g.moveTo(cx - 3, 30);
        g.quadraticCurveTo(cx, 18, cx + 3, 30); g.lineTo(cx + 3, 40); g.lineTo(cx - 3, 40);
        g.closePath(); g.fillStyle = "#d9b84a"; g.fill();
        g.strokeStyle = "#9a7418"; g.lineWidth = 1.4; g.stroke(); }
      g.fillStyle = shade(hue, .72);            // 盔簷帶
      g.beginPath(); g.roundRect(cx - 35, 74, 70, 10, 4); g.fill();
      g.strokeStyle = shade(hue, .4); g.lineWidth = 1.8; g.stroke();
      rivets([[cx - 26, 79], [cx - 13, 79], [cx + 13, 79], [cx + 26, 79]]);
      [-1, 1].forEach(sgn => {                  // 護頰片
        g.beginPath();
        g.moveTo(cx + sgn * 30, 82); g.lineTo(cx + sgn * 14, 82);
        g.quadraticCurveTo(cx + sgn * 16, 100, cx + sgn * 24, 104);
        g.quadraticCurveTo(cx + sgn * 31, 96, cx + sgn * 30, 82);
        g.closePath(); g.fillStyle = shade(hue, .88); g.fill();
        g.strokeStyle = shade(hue, .42); g.lineWidth = 1.6; g.stroke(); });
      g.beginPath();                            // 鼻護
      g.moveTo(cx - 5, 82); g.lineTo(cx + 5, 82); g.lineTo(cx + 3.4, 102);
      g.quadraticCurveTo(cx, 105, cx - 3.4, 102); g.closePath();
      g.fillStyle = shade(hue, 1.12); g.fill();
      g.strokeStyle = shade(hue, .42); g.lineWidth = 1.6; g.stroke();
      break; }
    case "boots": case "boots-iron": {
      const iron = icon === "boots-iron";
      [[-19, -5, 1], [7, 3, 0]].forEach(pair => {
        const dx = pair[0], dy = pair[1], back = pair[2];
        g.beginPath();
        g.moveTo(cx + dx - 11, 30 + dy); g.lineTo(cx + dx + 11, 30 + dy);
        g.quadraticCurveTo(cx + dx + 12, 62 + dy, cx + dx + 15, 74 + dy);
        g.quadraticCurveTo(cx + dx + 30, 80 + dy, cx + dx + 30, 94 + dy);
        g.lineTo(cx + dx - 11, 94 + dy);
        g.quadraticCurveTo(cx + dx - 13, 60 + dy, cx + dx - 11, 30 + dy);
        g.closePath();
        fillGrad(cx + dx - 12, cx + dx + 30,
          [[0, shade(hue, back ? .62 : .8)], [.45, shade(hue, back ? .92 : 1.28)], [1, shade(hue, back ? .5 : .68)]]);
        g.strokeStyle = shade(hue, .36); g.lineWidth = 2; g.stroke();
        g.save(); g.clip();
        if (iron) {                             // 脛甲片三段
          [44, 58, 72].forEach((y, i) => {
            g.beginPath(); g.moveTo(cx + dx - 13, y + dy);
            g.quadraticCurveTo(cx + dx, y + 6 + dy, cx + dx + 14, y + dy);
            g.strokeStyle = shade(hue, .45); g.lineWidth = 2.6; g.stroke();
            g.beginPath(); g.moveTo(cx + dx - 13, y + 3 + dy);
            g.quadraticCurveTo(cx + dx, y + 9 + dy, cx + dx + 14, y + 3 + dy);
            g.strokeStyle = "rgba(255,255,255,.5)"; g.lineWidth = 1.4; g.stroke(); });
        } else {                                // 綁帶
          g.strokeStyle = "#e8d9b8"; g.lineWidth = 2.2; g.lineCap = "round";
          for (let i = 0; i < 3; i++) { const y = 44 + dy + i * 11;
            g.beginPath(); g.moveTo(cx + dx - 7, y); g.lineTo(cx + dx + 7, y + 7); g.stroke();
            g.beginPath(); g.moveTo(cx + dx + 7, y); g.lineTo(cx + dx - 7, y + 7); g.stroke(); } }
        g.fillStyle = "rgba(255,255,255,.3)";   // 鞋頭高光
        g.beginPath(); g.ellipse(cx + dx + 19, 86 + dy, 8, 4, -.3, 0, 7); g.fill();
        g.restore();
        g.fillStyle = iron ? shade(hue, 1.15) : "#5a3d22";   // 靴口
        g.beginPath(); g.roundRect(cx + dx - 13, 24 + dy, 26, 10, 4); g.fill();
        g.strokeStyle = shade(hue, .4); g.lineWidth = 1.6; g.stroke();
        if (iron) rivets([[cx + dx - 7, 29 + dy], [cx + dx + 7, 29 + dy]]);
        g.fillStyle = "#2e2012";                // 厚底
        g.beginPath(); g.roundRect(cx + dx - 12, 94 + dy, 43, 7, 3); g.fill(); });
      break; }
    case "scale": case "scale-big":
      poly([[64,30],[92,58],[82,98],[46,98],[36,58]]);
      g.strokeStyle = dark; g.lineWidth = 3;
      [54, 70, 86].forEach(y => {
        g.beginPath(); g.moveTo(42, y); g.lineTo(86, y); g.stroke();
      }); break;
    case "woolball":
      g.beginPath(); g.arc(cx, cy, 34, 0, 7); g.fill();
      g.strokeStyle = dark; g.lineWidth = 3;
      [-18, 0, 18].forEach(o => {
        g.beginPath(); g.arc(cx + o, cy, 24, .4, 2.6); g.stroke();
      }); break;
    case "fang":
      poly([[48,32],[78,38],[70,78],[56,100],[52,66]]);
      g.fillStyle = light; poly([[54,40],[64,44],[58,84],[54,62]]); break;
    case "shard":
      poly([[38,84],[58,36],[76,58],[92,44],[88,92],[52,98]]);
      g.fillStyle = light; poly([[58,36],[66,62],[52,92],[48,60]]); break;
    case "herb":
      g.lineWidth = 5;
      g.beginPath(); g.moveTo(cx, 100); g.quadraticCurveTo(60, 66, 64, 34); g.stroke();
      [[46,58,-.8],[82,52,.8],[48,78,-.7],[80,74,.7]].forEach(p => {
        g.save(); g.translate(p[0], p[1]); g.rotate(p[2]);
        g.beginPath(); g.ellipse(0, 0, 17, 8, 0, 0, 7); g.fill(); g.restore();
      }); break;
    case "coin-old":
      g.beginPath(); g.arc(cx, cy, 34, 0, 7); g.fill();
      g.strokeStyle = dark; g.lineWidth = 4;
      g.beginPath(); g.arc(cx, cy, 25, 0, 7); g.stroke();
      g.fillStyle = dark; g.font = "bold 30px serif";
      g.textAlign = "center"; g.fillText("56", cx, cy + 11); break;
    case "bone":
      g.save(); g.translate(cx, cy); g.rotate(.7);
      g.fillRect(-8, -34, 16, 68);
      [[-10,-38],[10,-38],[-10,38],[10,38]].forEach(p => {
        g.beginPath(); g.arc(p[0], p[1], 11, 0, 7); g.fill();
      });
      g.restore(); break;
    case "wing":
      poly([[34,92],[44,44],[78,30],[94,52],[74,62],[90,78],[58,84],[66,98]]);
      g.strokeStyle = dark; g.lineWidth = 3;
      g.beginPath(); g.moveTo(40, 88); g.lineTo(84, 44); g.stroke(); break;
    case "gear-wood":
      for(let i = 0; i < 8; i++){
        const a = i / 8 * Math.PI * 2;
        g.save(); g.translate(cx, cy); g.rotate(a);
        g.fillRect(-7, -46, 14, 20); g.restore();
      }
      g.beginPath(); g.arc(cx, cy, 30, 0, 7); g.fill();
      g.fillStyle = dark;
      g.beginPath(); g.arc(cx, cy, 11, 0, 7); g.fill(); break;
    case "weapon":
      g.save(); g.translate(cx, cy); g.rotate(.75);
      poly([[-6,-46],[6,-46],[4,18],[-4,18]]);
      g.fillStyle = dark; g.fillRect(-22, 18, 44, 8);
      g.fillRect(-5, 26, 10, 24);
      g.beginPath(); g.arc(0, 56, 8, 0, 7); g.fill();
      g.restore(); break;
    default:
      g.beginPath(); g.arc(cx, cy, 30, 0, 7); g.fill();
  }
}
function iconURL(icon, hue){
  const key = icon + "|" + hue;
  if(iconCache[key]) return iconCache[key];
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  drawIcon(c.getContext("2d"), icon, hue);
  return (iconCache[key] = c.toDataURL());
}

/* ── 目錄組裝 ── */
function catalogFor(npcName){
  const t = TRADERS56[npcName];
  const items = [];
  for(const id of t.goods){
    const g = goodsById(id);
    if(g) items.push({ kind:"goods", id, name:g.name, base:g.price, icon:g.icon,
      hue:g.hue, desc:g.desc, effect:g.effect, stats:g.stats, cat:"雜貨" });
  }
  const weapons = kernel.weaponCatalog ? kernel.weaponCatalog() : [];
  for(const id of t.weapons){
    const w = weapons.find(x => x.id === id);
    if(w) items.push({ kind:"weapon", id, name:w.name, base:w.price, icon:"weapon",
      hue:w.trailCss || "#ffd75e", desc:w.desc, effect:w.feel,
      stats:{ 單發:Math.round(w.dmgMul * 100), 攻速:Math.round(w.speedMul * 100),
        距離:Math.round(w.rangeMul * 100) }, cat:"武器 · " + w.category });
  }
  for(const id of t.armors){
    const a = armorById(id);
    if(a) items.push({ kind:"armor", id, name:a.name, base:a.price, icon:a.icon,
      hue:a.hue, desc:a.desc,
      effect:"裝備欄位：" + ARMOR_SLOT_LABEL[a.slot] + " · 減傷 " +
        Math.round(a.defPct * 100) + "%＋固定 " + a.defFlat + " · 重量 " + a.weight + "kg",
      stats:a.stats, cat:"防具 · " + ARMOR_SLOT_LABEL[a.slot] });
  }
  return items;
}
function ownedCount(item){
  const s = kernel.expState;
  if(item.kind === "goods") return s.inventory[item.name] || 0;
  if(item.kind === "weapon") return kernel.weaponOwned(item.id) ? 1 : 0;
  if(item.kind === "armor") return s.ownedArmors.includes(item.id) ? 1 : 0;
  return 0;
}
function isEquipped(item){
  const s = kernel.expState;
  if(item.kind === "weapon") return kernel.currentWeapon().id === item.id;
  if(item.kind === "armor"){
    const a = armorById(item.id);
    return a && s.equippedArmor[a.slot] === item.id;
  }
  return false;
}

function close(){
  panelEl.style.display = "none";
  panelEl.innerHTML = "";
  choiceEl.style.display = "none";
  kernel.uiPanelOpen = false;
  cur = null;
}
function panelOpen(){ return panelEl.style.display === "block"; }

function coinFly(fromEl){
  const coin = el("div", "trCoinFly", "◉");
  const r = fromEl.getBoundingClientRect();
  coin.style.left = (r.left + r.width / 2) + "px";
  coin.style.top = (r.top + r.height / 2) + "px";
  document.body.appendChild(coin);
  requestAnimationFrame(() => {
    coin.style.transform = "translate(-38vw,-42vh) scale(.5)";
    coin.style.opacity = "0";
  });
  setTimeout(() => coin.remove(), 750);
}

function statBars(stats){
  const wrap = el("div", "trStats");
  for(const [k, v] of Object.entries(stats || {})){
    const row = el("div", "trStatRow");
    row.appendChild(el("span", "trStatLab", k));
    const bar = el("div", "trStatBar"), fill = el("i");
    fill.style.width = Math.min(100, Math.max(4, v)) + "%";
    bar.appendChild(fill);
    row.appendChild(bar);
    row.appendChild(el("span", "trStatVal", String(v)));
    wrap.appendChild(row);
  }
  return wrap;
}

function render(){
  if(!cur) return;
  const npc = cur.npc, name = npc.name, t = TRADERS56[name];
  const s = kernel.expState;
  const aff = kernel.tradeAffinityOf(name);
  const haggle = kernel.tradeHaggleOf(name);
  const offPct = Math.round((affinityDiscount(aff) + haggle) * 100);
  panelEl.innerHTML = "";

  const head = el("div", "trHead");
  const titleBox = el("div");
  titleBox.appendChild(el("h2", null, t.shopName));
  titleBox.appendChild(el("div", "trSub",
    name + " · 親密度 " + aff + "（折扣 " + offPct + "%" +
    (haggle > 0 ? "，含殺價成功 -" + Math.round(haggle * 100) + "%" : "") + "）"));
  head.appendChild(titleBox);
  const coinsEl = el("div", "trCoins", "珂爾 " + (s.coins || 0));
  head.appendChild(coinsEl);
  head.appendChild(btn("×", close, "trClose"));
  panelEl.appendChild(head);
  panelEl.appendChild(el("div", "trGreet",
    haggle > 0 ? name + "：「" + t.haggle + "」" : name + "：「" + t.greet + "」"));

  const tabs = el("div", "trTabs");
  [["buy", "買入"], ["sell", "賣出素材"], ["bag", "持有物品"]].forEach(([id, label]) => {
    const b = btn(label, () => { cur.tab = id; cur.selected = null; cur.qty = 1; render(); },
      "trTab" + (cur.tab === id ? " on" : ""));
    tabs.appendChild(b);
  });
  panelEl.appendChild(tabs);

  const body = el("div", "trBody");
  const list = el("div", "trList");
  const preview = el("div", "trPreview");
  body.appendChild(list);
  body.appendChild(preview);
  panelEl.appendChild(body);
  panelEl.appendChild(el("div", "trFoot",
    "價格表 " + PRICE_TABLE_56.version + " · " + PRICE_TABLE_56.status +
    " · Esc 關閉"));

  let items = [];
  if(cur.tab === "buy"){
    items = catalogFor(name).map(it => Object.assign({}, it, {
      price: kernel.tradePriceFor(name, it.base),
    }));
  }else if(cur.tab === "sell"){
    items = t.buyback
      .filter(m => (s.materials[m] || 0) > 0)
      .map(m => ({ kind:"material", id:m, name:m, base:MATERIAL_PRICES56[m],
        price: materialPrice(m, aff), icon:MATERIAL_ICON[m] || "shard",
        hue:"#c8b88a", desc:"野外素材，" + name + "收購中。",
        effect:"單價 " + materialPrice(m, aff) + " 珂爾（親密度加成後）",
        stats:{ 持有:s.materials[m] }, cat:"素材" }));
    if(!items.length)
      list.appendChild(el("div", "trHint",
        "目前沒有" + name + "收購的素材。去南水車溪谷、對角野外討伐/採集後再來。"));
  }else{
    for(const g of GOODS56)
      if((s.inventory[g.name] || 0) > 0)
        items.push({ kind:"goods", id:g.id, name:g.name, base:g.price,
          price:sellBackPrice(g.price), icon:g.icon, hue:g.hue, desc:g.desc,
          effect:g.effect, stats:g.stats, cat:"雜貨" });
    for(const a of ARMORS56)
      if(s.ownedArmors.includes(a.id))
        items.push({ kind:"armor", id:a.id, name:a.name, base:a.price,
          price:sellBackPrice(a.price), icon:a.icon, hue:a.hue, desc:a.desc,
          effect:"欄位：" + ARMOR_SLOT_LABEL[a.slot] + " · 減傷 " +
            Math.round(a.defPct * 100) + "%＋固定 " + a.defFlat,
          stats:a.stats, cat:"防具 · " + ARMOR_SLOT_LABEL[a.slot] });
    const weapons = kernel.weaponCatalog ? kernel.weaponCatalog() : [];
    for(const w of weapons)
      if(kernel.weaponOwned(w.id))
        items.push({ kind:"weapon", id:w.id, name:w.name, base:w.price,
          price:sellBackPrice(w.price), icon:"weapon", hue:w.trailCss || "#ffd75e",
          desc:w.desc, effect:w.feel,
          stats:{ 單發:Math.round(w.dmgMul * 100), 攻速:Math.round(w.speedMul * 100) },
          cat:"武器 · " + w.category });
    if(!items.length)
      list.appendChild(el("div", "trHint", "背包是空的。先到「買入」逛逛。"));
  }

  if(!cur.selected && items.length) cur.selected = items[0];
  const sel = cur.selected &&
    items.find(i => i.kind === cur.selected.kind && i.id === cur.selected.id);
  if(sel) cur.selected = sel;

  for(const it of items){
    const card = el("button", "trCard" + (sel === it ? " on" : ""));
    card.type = "button";
    const img = el("img", "trCardIcon");
    img.src = iconURL(it.icon, it.hue);
    img.alt = it.name;
    card.appendChild(img);
    const info = el("div", "trCardInfo");
    info.appendChild(el("b", null, it.name));
    const own = it.kind === "material" ? (s.materials[it.name] || 0) : ownedCount(it);
    info.appendChild(el("span", null,
      it.cat + (own ? " · 持有 ×" + own : "") + (isEquipped(it) ? " · 裝備中" : "")));
    const priceLine = el("span", "trPrice");
    if(cur.tab === "buy" && it.price < it.base){
      const strike = el("s", null, it.base + "");
      priceLine.appendChild(strike);
      priceLine.appendChild(document.createTextNode(" " + it.price + " 珂爾"));
    }else if(cur.tab === "bag" && it.base === 0){
      priceLine.textContent = "起始裝備";
    }else{
      priceLine.textContent = it.price + " 珂爾" +
        (cur.tab === "bag" ? "（賣回）" : cur.tab === "sell" ? " / 個" : "");
    }
    info.appendChild(priceLine);
    card.appendChild(info);
    card.addEventListener("click", e => {
      e.stopPropagation(); card.blur();
      if(kernel.SFX) kernel.SFX.ui();
      cur.selected = it; cur.qty = 1; render();
    });
    list.appendChild(card);
  }

  /* ── 預覽 ── */
  if(!sel){
    preview.appendChild(el("div", "trHint", "點左側商品看預覽。"));
    return;
  }
  const big = el("img", "trBigIcon");
  big.src = iconURL(sel.icon, sel.hue);
  big.alt = sel.name;
  preview.appendChild(big);
  preview.appendChild(el("h3", "trPrevName", sel.name));
  preview.appendChild(el("div", "trPrevCat", sel.cat));
  preview.appendChild(el("p", "trPrevDesc", sel.desc));
  preview.appendChild(el("div", "trPrevEffect", sel.effect));
  preview.appendChild(statBars(sel.stats));
  const own = sel.kind === "material" ? (s.materials[sel.name] || 0) : ownedCount(sel);
  preview.appendChild(el("div", "trPrevOwn",
    "持有 ×" + own + (isEquipped(sel) ? " · 裝備中" : "") +
    (sel.kind !== "material" && sel.base > 0 ? " · 賣回價 " + sellBackPrice(sel.base) + " 珂爾" : "")));

  const actions = el("div", "trActions");
  if(cur.tab === "buy"){
    if(sel.kind === "goods"){
      const qtyRow = el("div", "trQty");
      qtyRow.appendChild(btn("−", () => { cur.qty = Math.max(1, cur.qty - 1); render(); }));
      qtyRow.appendChild(el("span", "trQtyVal", "×" + cur.qty));
      qtyRow.appendChild(btn("＋", () => { cur.qty = Math.min(20, cur.qty + 1); render(); }));
      actions.appendChild(qtyRow);
    }
    const total = sel.price * (sel.kind === "goods" ? cur.qty : 1);
    const already = (sel.kind === "weapon" || sel.kind === "armor") && own > 0;
    const buyBtn = btn(already ? "已持有" : "買入 · " + total + " 珂爾", ev => {
      let ok = false;
      if(sel.kind === "goods") ok = kernel.buyGoods(name, sel.id, cur.qty);
      else if(sel.kind === "armor") ok = kernel.buyArmor(name, sel.id);
      else if(sel.kind === "weapon"){
        /* 武器沿用 weapon-shop 購買（價格已上修）；折扣以差額退回 */
        const before = s.coins || 0;
        ok = kernel.buyWeapon(sel.id);
        if(ok && sel.price < sel.base){
          s.coins = before - sel.price;
          if(kernel.saveExpansion) kernel.saveExpansion();
        }
      }
      if(ok) coinFly(buyBtn);
      render();
    }, "trBuy");
    if(already || (s.coins || 0) < total) buyBtn.disabled = true;
    if(!already && (s.coins || 0) < total)
      buyBtn.textContent = "珂爾不夠 · " + total;
    actions.appendChild(buyBtn);
    if(already && (sel.kind === "weapon" || sel.kind === "armor") && !isEquipped(sel)){
      actions.appendChild(btn("裝備", () => {
        if(sel.kind === "weapon") kernel.equipWeapon(sel.id);
        else kernel.equipArmor(sel.id);
        render();
      }));
    }
  }else if(cur.tab === "sell"){
    actions.appendChild(btn("賣 1 · +" + sel.price, () => {
      if(kernel.sellMaterial(name, sel.name, 1)) coinFly(actions);
      render();
    }, "trBuy"));
    actions.appendChild(btn("全賣 ×" + own + " · +" + sel.price * own, () => {
      if(kernel.sellMaterial(name, sel.name, "all")) coinFly(actions);
      cur.selected = null; render();
    }));
  }else{
    if(sel.kind === "goods"){
      actions.appendChild(btn("使用", () => { kernel.useGoods(sel.name); render(); }, "trBuy"));
    }
    if((sel.kind === "weapon" || sel.kind === "armor") && !isEquipped(sel)){
      actions.appendChild(btn("裝備", () => {
        if(sel.kind === "weapon") kernel.equipWeapon(sel.id);
        else kernel.equipArmor(sel.id);
        render();
      }, "trBuy"));
    }
    const starter = (sel.kind === "armor" && armorById(sel.id).starter) ||
      (sel.kind === "weapon" && sel.base === 0);
    const sellBtn = btn(starter ? "起始裝備不可賣" :
      isEquipped(sel) ? "裝備中不可賣" : "賣回 · +" + sel.price, () => {
        if(kernel.sellBack(name, sel.kind, sel.kind === "goods" ? sel.name : sel.id))
          coinFly(actions);
        render();
      });
    if(starter || isEquipped(sel)) sellBtn.disabled = true;
    actions.appendChild(sellBtn);
  }
  preview.appendChild(actions);
  const armorSum = kernel.armorStats ? kernel.armorStats() : null;
  if(armorSum)
    preview.appendChild(el("div", "trArmorSum",
      "目前防具總減傷 " + Math.round(armorSum.defPct * 100) + "%＋固定 " +
      armorSum.defFlat + " · 總重量 " + armorSum.weight.toFixed(1) + "kg"));
}

function open(npc){
  cur = { npc, tab:"buy", selected:null, qty:1 };
  choiceEl.style.display = "none";
  panelEl.style.display = "block";
  kernel.uiPanelOpen = true;
  if(kernel.SFX) kernel.SFX.ui();
  render();
  return true;
}

function choice(npc, onChat, onTrade){
  choiceEl.innerHTML = "";
  const t = TRADERS56[npc.name];
  choiceEl.appendChild(el("div", "trChoiceName", npc.name));
  choiceEl.appendChild(el("div", "trChoiceSub",
    t.shopName + " · 親密度 " + kernel.tradeAffinityOf(npc.name)));
  const row = el("div", "trChoiceRow");
  row.appendChild(btn("閒聊", () => {
    choiceEl.style.display = "none";
    kernel.uiPanelOpen = false;
    onChat();
  }));
  row.appendChild(btn("看看商品", () => {
    choiceEl.style.display = "none";
    onTrade();
  }, "trBuy"));
  row.appendChild(btn("離開", () => {
    choiceEl.style.display = "none";
    kernel.uiPanelOpen = false;
  }));
  choiceEl.appendChild(row);
  choiceEl.style.display = "block";
  kernel.uiPanelOpen = true;
  if(kernel.SFX) kernel.SFX.ui();
}

function buildUI(){
  rootEl = el("div"); rootEl.id = "trRoot";
  panelEl = el("div"); panelEl.id = "trPanel"; panelEl.style.display = "none";
  choiceEl = el("div"); choiceEl.id = "trChoice"; choiceEl.style.display = "none";
  rootEl.appendChild(panelEl);
  rootEl.appendChild(choiceEl);
  document.body.appendChild(rootEl);
  kernel.tradeUI = { open, choice, close, panelOpen,
    choiceOpen: () => choiceEl.style.display === "block" };
}

export function register(context){
  kernel = context;
}

export async function init(context){
  kernel = context;
  buildUI();
}
