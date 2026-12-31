/**
 * 第 47 層 — 交易介面（買/賣/背包防具三頁籤＋商品預覽）
 * 預覽圖全程序化 Canvas 繪製（無外部圖檔、不破圖）；只在開啟/狀態變更時重繪，
 * 不掛每幀迴圈，避免卡頓。價格來自 config/trade-config.js（晚單位換算）。
 */
import { ITEMS, MATERIALS, ARMOR_SLOTS, AFFINITY, affinityTier, priceFor, sellPriceOf, defToMitigation } from '../config/trade-config.js';

const CSS = `
#trade47{position:fixed;inset:0;display:none;align-items:center;justify-content:center;z-index:60;
 background:rgba(24,16,28,.45);backdrop-filter:blur(3px);font-family:inherit}
#trade47.open{display:flex}
#trade47 .panel{width:min(880px,94vw);max-height:92vh;display:flex;flex-direction:column;border-radius:18px;
 background:linear-gradient(160deg,#fff8ee,#ffeef4 55%,#eef6ff);border:2px solid #d98aa8;
 box-shadow:0 18px 50px rgba(60,20,40,.45);color:#3a2430;overflow:hidden}
#trade47 header{display:flex;align-items:center;gap:12px;padding:12px 16px 8px;flex-wrap:wrap}
#trade47 h2{margin:0;font-size:20px;letter-spacing:.06em}
#trade47 .keeper{font-size:13px;color:#8a5a70}
#trade47 .hearts{color:#e86a8a;font-size:15px;letter-spacing:2px}
#trade47 .colbox{margin-left:auto;font-weight:700;background:#fff;border:1.5px solid #e8b84d;
 border-radius:999px;padding:4px 14px}
#trade47 .tabs{display:flex;gap:8px;padding:0 16px}
#trade47 .tabs button{border:1.5px solid #d98aa8;background:#fff;color:#7a3a54;border-radius:12px 12px 0 0;
 padding:7px 18px;font-weight:700;cursor:pointer}
#trade47 .tabs button.on{background:#e86a8a;color:#fff}
#trade47 .body{display:flex;gap:14px;padding:14px 16px;overflow:auto}
#trade47 .list{flex:1.25;display:flex;flex-direction:column;gap:8px;min-width:0}
#trade47 .row{display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.82);
 border:1.5px solid #ecc4d4;border-radius:12px;padding:6px 10px;cursor:pointer;text-align:left;width:100%}
#trade47 .row.sel{border-color:#e86a8a;box-shadow:0 0 0 2px #ffc4dc}
#trade47 .row img{width:44px;height:44px;border-radius:10px;background:#fff}
#trade47 .row .iname{font-weight:700;color:#3a2430}
#trade47 .row .sub{font-size:12px;color:#8a5a70}
#trade47 .row .pr{margin-left:auto;font-weight:800;color:#b8860b;white-space:nowrap}
#trade47 .row .pr s{color:#b09aa4;font-weight:400;margin-right:6px}
#trade47 .prev{flex:1;min-width:230px;background:rgba(255,255,255,.7);border:1.5px solid #ecc4d4;
 border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px;align-self:flex-start}
#trade47 .prev canvas{width:min(100%,300px);aspect-ratio:1.25;border-radius:12px;margin:0 auto;display:block}
#trade47 .prev .desc{font-size:13.5px;line-height:1.55}
#trade47 .qty{display:flex;align-items:center;gap:10px}
#trade47 .qty button{width:34px;height:34px;border-radius:10px;border:1.5px solid #d98aa8;background:#fff;
 font-size:18px;font-weight:800;cursor:pointer}
#trade47 .act{background:linear-gradient(180deg,#ff8fb8,#e86a8a);color:#fff;border:0;border-radius:12px;
 padding:11px;font-weight:800;font-size:15px;cursor:pointer}
#trade47 .act:disabled{filter:grayscale(.7);opacity:.55;cursor:not-allowed}
#trade47 .ghost{background:#fff;border:1.5px solid #d98aa8;color:#7a3a54;border-radius:12px;
 padding:9px;font-weight:700;cursor:pointer}
#trade47 .msg{min-height:20px;font-size:13px;color:#7a3a54;padding:0 16px 10px}
#trade47 .close{margin-left:8px;border:0;background:#7a3a54;color:#fff;width:32px;height:32px;
 border-radius:50%;font-weight:800;cursor:pointer}
@media(max-width:640px){#trade47 .body{flex-direction:column}#trade47 .prev{order:-1}}`;

/* 程序化商品圖：依 icon 種類繪製，hue 主色；回傳 dataURL 快取 */
const iconCache = new Map();
export function itemIconURL(icon, hue, size = 176) {
  const key = icon + hue + size;
  if (iconCache.has(key)) return iconCache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = size;
  drawItem(c.getContext('2d'), size, icon, hue);
  const url = c.toDataURL(); iconCache.set(key, url); return url;
}
function drawItem(g, s, icon, hue) {
  const u = s / 100, cx = 50 * u, cy = 54 * u;
  const bg = g.createRadialGradient(cx, 42 * u, 6 * u, cx, cy, 58 * u);
  bg.addColorStop(0, '#ffffff'); bg.addColorStop(1, hue + '33');
  g.fillStyle = bg; g.fillRect(0, 0, s, s);
  g.strokeStyle = 'rgba(122,58,84,.25)'; g.lineWidth = 1.4 * u;
  g.beginPath(); g.ellipse(cx, 86 * u, 30 * u, 7 * u, 0, 0, 7); g.fillStyle = 'rgba(90,50,70,.14)'; g.fill();
  const petal = (x, y, r, col, rot = 0) => {
    g.save(); g.translate(x, y); g.rotate(rot);
    for (let i = 0; i < 6; i++) { g.rotate(Math.PI / 3);
      g.beginPath(); g.ellipse(0, -r * .62, r * .42, r * .66, 0, 0, 7);
      g.fillStyle = col; g.fill(); g.stroke(); }
    g.beginPath(); g.arc(0, 0, r * .34, 0, 7); g.fillStyle = '#ffd23e'; g.fill(); g.stroke(); g.restore();
  };
  const leaf = (x, y, r, rot) => { g.save(); g.translate(x, y); g.rotate(rot);
    g.beginPath(); g.ellipse(0, 0, r * .34, r, 0, 0, 7); g.fillStyle = '#7d9a5e'; g.fill(); g.stroke();
    g.beginPath(); g.moveTo(0, -r); g.lineTo(0, r); g.strokeStyle = '#4a6a34'; g.stroke(); g.restore(); };
  const bottle = (col, neck = 16) => {
    g.beginPath(); g.moveTo(cx - 7 * u, 22 * u); g.lineTo(cx + 7 * u, 22 * u);
    g.lineTo(cx + 7 * u, (22 + neck) * u); g.quadraticCurveTo(cx + 24 * u, 52 * u, cx + 22 * u, 72 * u);
    g.quadraticCurveTo(cx + 20 * u, 86 * u, cx, 86 * u); g.quadraticCurveTo(cx - 20 * u, 86 * u, cx - 22 * u, 72 * u);
    g.quadraticCurveTo(cx - 24 * u, 52 * u, cx - 7 * u, (22 + neck) * u); g.closePath();
    g.fillStyle = col; g.fill(); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath();
    g.ellipse(cx - 10 * u, 58 * u, 5 * u, 14 * u, .3, 0, 7); g.fill();
    g.fillStyle = '#a87e52'; g.fillRect(cx - 8 * u, 14 * u, 16 * u, 9 * u); g.strokeRect(cx - 8 * u, 14 * u, 16 * u, 9 * u);
  };

  /* 防具美化（2026-12-31 Jimmy：太醜重做）：分材質多層繪製——
     輪廓/陰影漸層/二級細節（鱗片、藤編、縫線、扣具）/高光。 */
  const shade = (hex, f) => {
    const n = parseInt(hex.slice(1), 16);
    const c = v => Math.max(0, Math.min(255, Math.round(v * f)));
    return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
  };
  const vestPath = () => { g.beginPath();
    g.moveTo(cx - 15 * u, 18 * u);
    g.quadraticCurveTo(cx, 30 * u, cx + 15 * u, 18 * u);           // 領口
    g.quadraticCurveTo(cx + 27 * u, 24 * u, cx + 29 * u, 38 * u);  // 肩
    g.quadraticCurveTo(cx + 22 * u, 44 * u, cx + 21 * u, 52 * u);  // 袖窿
    g.quadraticCurveTo(cx + 19 * u, 66 * u, cx + 23 * u, 86 * u);  // 腰→下襬
    g.quadraticCurveTo(cx, 90 * u, cx - 23 * u, 86 * u);
    g.quadraticCurveTo(cx - 19 * u, 66 * u, cx - 21 * u, 52 * u);
    g.quadraticCurveTo(cx - 22 * u, 44 * u, cx - 29 * u, 38 * u);
    g.quadraticCurveTo(cx - 27 * u, 24 * u, cx - 15 * u, 18 * u);
    g.closePath(); };
  const drawVest = kind => {
    vestPath();
    const gr = g.createLinearGradient(cx - 26 * u, 0, cx + 26 * u, 0);
    gr.addColorStop(0, shade(hue, .72)); gr.addColorStop(.38, shade(hue, 1.18));
    gr.addColorStop(.62, hue); gr.addColorStop(1, shade(hue, .6));
    g.fillStyle = gr; g.fill();
    g.save(); vestPath(); g.clip();
    if (kind === 'petal') {           // 花瓣鱗：交錯半圓鱗片三排
      for (let r = 0; r < 5; r++) for (let i = -3; i <= 3; i++) {
        const x = cx + (i * 11 + (r % 2) * 5.5) * u, y = (40 + r * 10) * u;
        g.beginPath(); g.arc(x, y, 6.4 * u, 0, Math.PI);
        g.fillStyle = shade(hue, r % 2 ? 1.12 : .92); g.fill();
        g.strokeStyle = shade(hue, .55); g.lineWidth = 1.1 * u; g.stroke();
        g.beginPath(); g.arc(x - 1.6 * u, y + 1.4 * u, 3.4 * u, .15, Math.PI * .8);
        g.strokeStyle = 'rgba(255,255,255,.5)'; g.stroke(); }
    } else {                          // 藤編：斜交編織＋葉
      g.lineWidth = 4.6 * u; g.lineCap = 'round';
      for (let i = -6; i <= 6; i++) {
        g.strokeStyle = shade(hue, i % 2 ? 1.15 : .8);
        g.beginPath(); g.moveTo(cx + (i * 8 - 18) * u, 34 * u);
        g.lineTo(cx + (i * 8 + 14) * u, 90 * u); g.stroke();
        g.strokeStyle = shade(hue, i % 2 ? .78 : 1.08);
        g.beginPath(); g.moveTo(cx + (i * 8 + 18) * u, 34 * u);
        g.lineTo(cx + (i * 8 - 14) * u, 90 * u); g.stroke(); }
      leaf(cx - 17 * u, 46 * u, 8 * u, -.9); leaf(cx + 18 * u, 58 * u, 8 * u, .9);
      leaf(cx - 15 * u, 74 * u, 7 * u, -.7);
    }
    g.fillStyle = 'rgba(255,255,255,.20)';                        // 左側高光
    g.beginPath(); g.ellipse(cx - 12 * u, 52 * u, 6 * u, 26 * u, .12, 0, 7); g.fill();
    g.restore();
    vestPath(); g.strokeStyle = shade(hue, .45); g.lineWidth = 2 * u; g.stroke();
    // 領口滾邊＋肩甲片
    g.beginPath(); g.moveTo(cx - 15 * u, 18 * u);
    g.quadraticCurveTo(cx, 30 * u, cx + 15 * u, 18 * u);
    g.strokeStyle = '#e8b84d'; g.lineWidth = 3.4 * u; g.stroke();
    for (const sgn of [-1, 1]) {
      g.beginPath(); g.ellipse(cx + sgn * 24 * u, 33 * u, 8 * u, 6 * u, sgn * .5, 0, 7);
      g.fillStyle = shade(hue, .98); g.fill();
      g.strokeStyle = shade(hue, .5); g.lineWidth = 1.4 * u; g.stroke(); }
    // 中襟扣＋腰帶金扣
    g.strokeStyle = shade(hue, .5); g.lineWidth = 1.6 * u;
    g.beginPath(); g.moveTo(cx, 30 * u); g.lineTo(cx, 74 * u); g.stroke();
    for (const y of [38, 48, 58]) { g.beginPath(); g.arc(cx, y * u, 2.2 * u, 0, 7);
      g.fillStyle = '#ffd23e'; g.fill(); g.strokeStyle = '#b8860b'; g.lineWidth = u; g.stroke(); }
    g.fillStyle = '#6a4c2c'; g.fillRect(cx - 22 * u, 74 * u, 44 * u, 7 * u);
    g.strokeStyle = '#4a3418'; g.lineWidth = 1.2 * u; g.strokeRect(cx - 22 * u, 74 * u, 44 * u, 7 * u);
    g.fillStyle = '#ffd23e'; g.beginPath(); g.roundRect(cx - 6 * u, 74.6 * u, 12 * u, 5.8 * u, 2 * u); g.fill();
    g.strokeStyle = '#b8860b'; g.stroke();
    petal(cx, 33 * u, 6.5 * u, '#ffffff');
  };
  switch (icon) {
    case 'bouquet':
      g.strokeStyle = '#5d7d46'; g.lineWidth = 3 * u;
      for (const dx of [-14, -5, 5, 14]) { g.beginPath(); g.moveTo(cx, 88 * u);
        g.quadraticCurveTo(cx + dx * u * .5, 62 * u, cx + dx * u, 40 * u); g.stroke(); }
      g.fillStyle = '#fff4e0'; g.beginPath(); g.moveTo(cx - 16 * u, 58 * u); g.lineTo(cx + 16 * u, 58 * u);
      g.lineTo(cx + 5 * u, 90 * u); g.lineTo(cx - 5 * u, 90 * u); g.closePath(); g.fill(); g.stroke();
      petal(cx - 15 * u, 36 * u, 13 * u, hue); petal(cx + 15 * u, 34 * u, 12 * u, '#ffffff');
      petal(cx, 26 * u, 15 * u, hue); leaf(cx - 20 * u, 50 * u, 11 * u, -.8); leaf(cx + 20 * u, 50 * u, 11 * u, .8);
      break;
    case 'crown':
      for (const sgn of [-1, 1]) {              // 緞帶尾
        g.beginPath(); g.moveTo(cx + sgn * 26 * u, 66 * u);
        g.quadraticCurveTo(cx + sgn * 34 * u, 80 * u, cx + sgn * 28 * u, 92 * u);
        g.lineTo(cx + sgn * 20 * u, 86 * u);
        g.quadraticCurveTo(cx + sgn * 24 * u, 76 * u, cx + sgn * 20 * u, 68 * u);
        g.closePath(); g.fillStyle = '#e86a8a'; g.fill();
        g.strokeStyle = '#b84a6c'; g.lineWidth = 1.3 * u; g.stroke(); }
      g.beginPath(); g.ellipse(cx, cy + 6 * u, 33 * u, 21 * u, 0, 0, 7);
      g.lineWidth = 8 * u; g.strokeStyle = '#5d7d46'; g.stroke();
      g.beginPath(); g.ellipse(cx, cy + 4 * u, 33 * u, 21 * u, 0, 0, 7);
      g.lineWidth = 3 * u; g.strokeStyle = '#93b874'; g.stroke();
      for (let i = 0; i < 9; i++) { const a = Math.PI * (0.04 + i * 0.115);
        leaf(cx + Math.cos(a) * 35 * u, cy + 6 * u - Math.sin(a) * 23 * u, 8 * u, -a + Math.PI / 2); }
      g.strokeStyle = '#c46a8a'; g.lineWidth = 1.5 * u;
      for (let i = 0; i < 7; i++) { const a = Math.PI * (0.08 + i * 0.14);
        petal(cx + Math.cos(a) * 32 * u, cy + 5 * u - Math.sin(a) * 21 * u,
          (i === 3 ? 13 : 9.5) * u, i % 2 ? '#ffffff' : hue); }
      for (const [x, y] of [[26, 58], [74, 58], [36, 72], [64, 72]]) {
        g.beginPath(); g.arc(x * u, y * u, 2.6 * u, 0, 7);
        g.fillStyle = '#ffd23e'; g.fill(); g.strokeStyle = '#b8860b'; g.lineWidth = u; g.stroke(); }
      break;
    case 'potion': bottle(hue); petal(cx, 64 * u, 8 * u, '#ffffff'); break;
    case 'perfume': bottle(hue, 8);
      g.fillStyle = '#e8b84d'; g.beginPath(); g.arc(cx, 12 * u, 7 * u, 0, 7); g.fill(); g.stroke(); break;
    case 'jar':
      g.fillStyle = hue; g.beginPath(); g.roundRect(cx - 22 * u, 34 * u, 44 * u, 50 * u, 10 * u); g.fill(); g.stroke();
      g.fillStyle = '#a87e52'; g.beginPath(); g.roundRect(cx - 24 * u, 24 * u, 48 * u, 13 * u, 6 * u); g.fill(); g.stroke();
      g.fillStyle = 'rgba(255,255,255,.5)'; g.fillRect(cx - 15 * u, 42 * u, 7 * u, 34 * u); break;
    case 'tea':
      g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(cx - 26 * u, 46 * u); g.lineTo(cx + 26 * u, 46 * u);
      g.quadraticCurveTo(cx + 22 * u, 78 * u, cx, 80 * u); g.quadraticCurveTo(cx - 22 * u, 78 * u, cx - 26 * u, 46 * u);
      g.fill(); g.stroke();
      g.fillStyle = hue; g.beginPath(); g.ellipse(cx, 46 * u, 26 * u, 6 * u, 0, 0, 7); g.fill(); g.stroke();
      g.strokeStyle = 'rgba(150,120,140,.6)'; g.lineWidth = 2.4 * u;
      for (const dx of [-10, 2, 13]) { g.beginPath(); g.moveTo(cx + dx * u, 38 * u);
        g.bezierCurveTo(cx + (dx - 6) * u, 28 * u, cx + (dx + 6) * u, 22 * u, cx + dx * u, 13 * u); g.stroke(); }
      petal(cx, 64 * u, 7 * u, hue); break;
    case 'crystal':
      for (const [dx, h, w] of [[-16, 34, 13], [0, 52, 17], [16, 28, 12]]) {
        g.beginPath(); g.moveTo(cx + (dx - w) * u, 86 * u); g.lineTo(cx + dx * u, (86 - h) * u);
        g.lineTo(cx + (dx + w) * u, 86 * u); g.closePath();
        const gr = g.createLinearGradient(cx, (86 - h) * u, cx, 86 * u);
        gr.addColorStop(0, '#ffffff'); gr.addColorStop(1, hue); g.fillStyle = gr; g.fill(); g.stroke(); }
      break;
    case 'seed':
      g.fillStyle = '#f4e3c2'; g.beginPath(); g.roundRect(cx - 24 * u, 30 * u, 48 * u, 54 * u, 8 * u); g.fill(); g.stroke();
      g.fillStyle = hue; g.fillRect(cx - 24 * u, 30 * u, 48 * u, 13 * u); g.strokeRect(cx - 24 * u, 30 * u, 48 * u, 13 * u);
      petal(cx, 62 * u, 11 * u, hue); break;
    case 'herb':
      for (let i = -2; i <= 2; i++) leaf(cx + i * 9 * u, cy, 30 * u, i * .32);
      g.strokeStyle = '#a87e52'; g.lineWidth = 5 * u; g.beginPath();
      g.moveTo(cx - 16 * u, 76 * u); g.lineTo(cx + 16 * u, 76 * u); g.stroke(); break;
    case 'vest-petal': drawVest('petal'); break;
    case 'vest-vine': drawVest('vine'); break;
    case 'vest': drawVest('petal'); break;
    case 'boots':
      for (const [dx, dy, back] of [[-16, -4, 1], [10, 2, 0]]) {
        const gr = g.createLinearGradient(cx + (dx - 10) * u, 0, cx + (dx + 24) * u, 0);
        gr.addColorStop(0, shade(hue, back ? .7 : .95));
        gr.addColorStop(.45, shade(hue, back ? .95 : 1.3));
        gr.addColorStop(1, shade(hue, back ? .55 : .75));
        g.beginPath();
        g.moveTo(cx + (dx - 10) * u, (20 + dy) * u); g.lineTo(cx + (dx + 10) * u, (20 + dy) * u);
        g.quadraticCurveTo(cx + (dx + 11) * u, (52 + dy) * u, cx + (dx + 13) * u, (64 + dy) * u);
        g.quadraticCurveTo(cx + (dx + 27) * u, (70 + dy) * u, cx + (dx + 27) * u, (82 + dy) * u);
        g.lineTo(cx + (dx - 10) * u, (82 + dy) * u);
        g.quadraticCurveTo(cx + (dx - 12) * u, (50 + dy) * u, cx + (dx - 10) * u, (20 + dy) * u);
        g.closePath(); g.fillStyle = gr; g.fill();
        g.strokeStyle = shade(hue, .42); g.lineWidth = 1.8 * u; g.stroke();
        // 花邊靴口
        g.fillStyle = back ? '#e8a8bc' : '#ffb7cf';
        g.beginPath(); g.roundRect(cx + (dx - 12) * u, (15 + dy) * u, 24 * u, 10 * u, 5 * u); g.fill();
        g.strokeStyle = '#c46a8a'; g.lineWidth = 1.3 * u; g.stroke();
        for (let i = 0; i < 4; i++) petal(cx + (dx - 7 + i * 5) * u, (20 + dy) * u, 3.2 * u, '#ffffff');
        // 綁帶交叉＋金扣帶
        g.strokeStyle = '#f4e3c2'; g.lineWidth = 2 * u; g.lineCap = 'round';
        for (let i = 0; i < 3; i++) { const y = 34 + dy + i * 9;
          g.beginPath(); g.moveTo(cx + (dx - 6) * u, y * u); g.lineTo(cx + (dx + 6) * u, (y + 6) * u); g.stroke();
          g.beginPath(); g.moveTo(cx + (dx + 6) * u, y * u); g.lineTo(cx + (dx - 6) * u, (y + 6) * u); g.stroke(); }
        g.fillStyle = '#e8b84d'; g.fillRect(cx + (dx - 10) * u, (60 + dy) * u, 22 * u, 5 * u);
        g.strokeStyle = '#b8860b'; g.lineWidth = u; g.strokeRect(cx + (dx - 10) * u, (60 + dy) * u, 22 * u, 5 * u);
        // 鞋頭高光＋厚底
        g.fillStyle = 'rgba(255,255,255,.35)';
        g.beginPath(); g.ellipse(cx + (dx + 18) * u, (74 + dy) * u, 7 * u, 3.4 * u, -.3, 0, 7); g.fill();
        g.fillStyle = '#3d2a16'; g.beginPath();
        g.roundRect(cx + (dx - 11) * u, (82 + dy) * u, 39 * u, 6 * u, 3 * u); g.fill(); }
      break;
    case 'gloves':
      for (const [dx, sgn] of [[-16, -1], [16, 1]]) {
        const gr = g.createLinearGradient(cx + (dx - 13) * u, 0, cx + (dx + 13) * u, 0);
        gr.addColorStop(0, shade(hue, .75)); gr.addColorStop(.45, shade(hue, 1.25));
        gr.addColorStop(1, shade(hue, .65));
        g.fillStyle = gr; g.strokeStyle = shade(hue, .42); g.lineWidth = 1.7 * u;
        for (let i = 0; i < 4; i++) {           // 四指（長短不一）
          const fx = dx - 10.5 + i * 7, fh = [26, 32, 30, 23][i];
          g.beginPath(); g.roundRect(cx + (fx - 3.2) * u, (46 - fh) * u, 6.4 * u, fh * u, 3.2 * u);
          g.fill(); g.stroke(); }
        g.beginPath();                          // 拇指
        g.ellipse(cx + (dx + sgn * 14) * u, 56 * u, 5 * u, 11 * u, sgn * .7, 0, 7);
        g.fill(); g.stroke();
        g.beginPath();                          // 掌身
        g.roundRect(cx + (dx - 13) * u, 42 * u, 26 * u, 32 * u, 9 * u); g.fill(); g.stroke();
        g.fillStyle = 'rgba(255,240,214,.5)';  // 掌心皮革補片＋縫線
        g.beginPath(); g.ellipse(cx + dx * u, 58 * u, 8 * u, 10 * u, 0, 0, 7); g.fill();
        g.setLineDash([3 * u, 2.4 * u]); g.strokeStyle = '#f4e3c2'; g.lineWidth = 1.4 * u;
        g.beginPath(); g.ellipse(cx + dx * u, 58 * u, 8 * u, 10 * u, 0, 0, 7); g.stroke();
        g.setLineDash([]);
        const cg = g.createLinearGradient(0, 72 * u, 0, 88 * u);   // 袖口
        cg.addColorStop(0, '#e8d2ac'); cg.addColorStop(1, '#b89868');
        g.fillStyle = cg; g.beginPath();
        g.roundRect(cx + (dx - 14) * u, 72 * u, 28 * u, 15 * u, 4 * u); g.fill();
        g.strokeStyle = '#8a6c42'; g.lineWidth = 1.5 * u; g.stroke();
        petal(cx + dx * u, 79.5 * u, 4.6 * u, '#ff8fb8'); }
      break;
    case 'scarf':
      g.strokeStyle = hue; g.lineWidth = 13 * u; g.lineCap = 'round';
      g.beginPath(); g.arc(cx, 42 * u, 24 * u, .2, Math.PI - .2); g.stroke();
      g.beginPath(); g.moveTo(cx + 20 * u, 52 * u); g.quadraticCurveTo(cx + 28 * u, 72 * u, cx + 22 * u, 88 * u); g.stroke();
      g.strokeStyle = '#f2c94c'; g.lineWidth = 3 * u;
      g.beginPath(); g.arc(cx, 42 * u, 24 * u, .4, Math.PI - .4); g.stroke(); break;
    case 'charm': {
      for (let i = 0; i <= 12; i++) {           // 金鍊環
        const a = Math.PI * (0.12 + i * 0.0633);
        g.beginPath(); g.arc(cx + Math.cos(a) * 25 * u, 38 * u - Math.sin(a) * 22 * u, 2.4 * u, 0, 7);
        g.strokeStyle = i % 2 ? '#d9a83e' : '#b8860b'; g.lineWidth = 1.6 * u; g.stroke(); }
      const glow = g.createRadialGradient(cx, 66 * u, 4 * u, cx, 66 * u, 30 * u);
      glow.addColorStop(0, hue + '66'); glow.addColorStop(1, hue + '00');
      g.fillStyle = glow; g.beginPath(); g.arc(cx, 66 * u, 30 * u, 0, 7); g.fill();
      const drop = () => { g.beginPath(); g.moveTo(cx, 42 * u);
        g.bezierCurveTo(cx + 17 * u, 60 * u, cx + 15 * u, 76 * u, cx, 88 * u);
        g.bezierCurveTo(cx - 15 * u, 76 * u, cx - 17 * u, 60 * u, cx, 42 * u);
        g.closePath(); };
      drop(); const gr = g.createRadialGradient(cx - 6 * u, 56 * u, 3 * u, cx, 68 * u, 26 * u);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(.45, hue); gr.addColorStop(1, shade(hue, .55));
      g.fillStyle = gr; g.fill();
      g.save(); drop(); g.clip();               // 切面
      g.strokeStyle = 'rgba(255,255,255,.65)'; g.lineWidth = 1.4 * u;
      for (const dx of [-9, 0, 9]) { g.beginPath(); g.moveTo(cx, 42 * u);
        g.quadraticCurveTo(cx + dx * u, 64 * u, cx + dx * .6 * u, 88 * u); g.stroke(); }
      g.beginPath(); g.moveTo(cx - 16 * u, 64 * u);
      g.quadraticCurveTo(cx, 70 * u, cx + 16 * u, 64 * u); g.stroke();
      g.fillStyle = 'rgba(255,255,255,.85)';
      g.beginPath(); g.ellipse(cx - 7 * u, 58 * u, 3.4 * u, 7 * u, .35, 0, 7); g.fill();
      g.restore();
      drop(); g.strokeStyle = '#b8860b'; g.lineWidth = 2.4 * u; g.stroke();
      g.beginPath(); g.arc(cx, 42 * u, 4.4 * u, 0, 7);   // 金鑲座
      g.fillStyle = '#ffd23e'; g.fill(); g.strokeStyle = '#b8860b'; g.lineWidth = 1.4 * u; g.stroke();
      petal(cx, 70 * u, 5.4 * u, 'rgba(255,255,255,.9)'); break; }
    case 'box':
      g.fillStyle = '#c98a5e'; g.beginPath(); g.roundRect(cx - 28 * u, 44 * u, 56 * u, 40 * u, 5 * u); g.fill(); g.stroke();
      g.fillStyle = hue; g.beginPath(); g.roundRect(cx - 30 * u, 32 * u, 60 * u, 15 * u, 6 * u); g.fill(); g.stroke();
      g.strokeStyle = '#e8b84d'; g.lineWidth = 5 * u; g.beginPath();
      g.moveTo(cx, 32 * u); g.lineTo(cx, 84 * u); g.stroke(); petal(cx, 39 * u, 7 * u, '#ffffff'); break;
    default: petal(cx, cy, 26 * u, hue);
  }
  // 星光點綴（固定位置，不閃爍）
  g.fillStyle = 'rgba(232,184,77,.85)';
  for (const [x, y] of [[18, 20], [84, 26], [78, 78], [14, 70]]) {
    g.beginPath(); g.moveTo(x * u, (y - 5) * u); g.lineTo((x + 1.6) * u, y * u);
    g.lineTo(x * u, (y + 5) * u); g.lineTo((x - 1.6) * u, y * u); g.closePath(); g.fill(); }
}

export function createTradeUI(kernel, trade) {
  const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
  const root = document.createElement('div'); root.id = 'trade47';
  root.innerHTML = `<div class="panel" role="dialog" aria-label="交易">
    <header><h2 class="ttl"></h2><span class="keeper"></span><span class="hearts"></span>
    <span class="colbox"></span><button class="close" aria-label="關閉">✕</button></header>
    <div class="tabs"><button data-t="buy">購買</button><button data-t="sell">賣出素材</button>
    <button data-t="bag">背包・防具</button></div>
    <div class="body"><div class="list"></div><div class="prev"></div></div>
    <div class="msg"></div></div>`;
  document.body.appendChild(root);
  const $ = s => root.querySelector(s);
  let shop = null, npc = null, tab = 'buy', sel = null, qty = 1, msg = '';
  const affinity = () => npc ? trade.affinityOf(npc.id) : 0;

  function rows() {
    if (tab === 'buy') return shop.items.map(id => ({ id, def: ITEMS[id], mat: false }));
    if (tab === 'sell') return Object.keys(MATERIALS)
      .filter(id => trade.state.materials[id] > 0 && (!shop.buys.length || shop.buys.includes(id)))
      .map(id => ({ id, def: MATERIALS[id], mat: true }));
    const owned = Object.keys(trade.state.items).filter(id => trade.state.items[id] > 0);
    const armor = Object.keys(ITEMS).filter(id => ITEMS[id].kind === 'armor' && trade.state.armorOwned.includes(id));
    return [...new Set([...owned, ...armor])].map(id => ({ id, def: ITEMS[id], mat: false }));
  }
  function render() {
    if (!shop) return;
    const a = affinity(), tier = affinityTier(a);
    $('.ttl').textContent = shop.name;
    $('.keeper').textContent = npc ? `${npc.name}・${AFFINITY.tierNames[tier]}（親密度 ${a}）` : shop.keeper;
    $('.hearts').textContent = '♥'.repeat(tier + 1) + '♡'.repeat(4 - tier);
    $('.colbox').textContent = `Col ${kernel.player.col.toLocaleString()}`;
    root.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    const list = rows();
    if (!list.some(r => r.id === sel)) { sel = list[0]?.id || null; qty = 1; }
    $('.list').innerHTML = list.length ? '' :
      `<div style="padding:18px;color:#8a5a70">${tab === 'sell' ? '沒有這間店收購的素材。去野外打怪/採集再來吧。' : '背包是空的。'}</div>`;
    for (const r of list) {
      const b = document.createElement('button');
      b.className = 'row' + (r.id === sel ? ' sel' : '');
      let priceHtml = '', sub = r.def.desc;
      if (tab === 'buy') { const p = priceFor(r.def, a, trade.haggleOff);
        priceHtml = (p.off ? `<s>${p.base.toLocaleString()}</s>` : '') + p.final.toLocaleString() + ' Col';
        sub = `${r.def.nights} 晚・${r.def.kind === 'armor' ? ARMOR_SLOTS[r.def.slot] + '防具 防禦+' + r.def.def : r.def.desc}`; }
      else if (tab === 'sell') { priceHtml = sellPriceOf(r.id).toLocaleString() + ' Col';
        sub = `持有 ${trade.state.materials[r.id]}・收購價`; }
      else { const n = trade.state.items[r.id] || 0;
        const eq = r.def.kind === 'armor' && trade.state.equipped[r.def.slot] === r.id;
        priceHtml = eq ? '裝備中' : (n ? '×' + n : '已持有');
        sub = r.def.kind === 'armor' ? `${ARMOR_SLOTS[r.def.slot]}防具 防禦+${r.def.def}` : r.def.desc; }
      b.innerHTML = `<img alt="" src="${itemIconURL(r.def.icon, r.def.hue, 96)}">
        <span><span class="iname">${r.def.name}</span><br><span class="sub">${sub}</span></span>
        <span class="pr">${priceHtml}</span>`;
      b.onclick = () => { sel = r.id; qty = 1; render(); };
      $('.list').appendChild(b);
    }
    renderPrev(list.find(r => r.id === sel));
    $('.msg').textContent = msg;
  }
  function renderPrev(r) {
    const prev = $('.prev');
    if (!r) { prev.innerHTML = '<div class="desc">選擇左側商品查看預覽。</div>'; return; }
    const a = affinity();
    const maxQty = tab === 'sell' ? trade.state.materials[r.id] : tab === 'buy' ? 99 : (trade.state.items[r.id] || 1);
    qty = Math.max(1, Math.min(qty, Math.max(1, maxQty)));
    let priceLine = '', actLabel = '', actDisabled = false;
    if (tab === 'buy') { const p = priceFor(r.def, a, trade.haggleOff);
      priceLine = `單價 ${p.final.toLocaleString()} Col（${r.def.nights} 晚${p.off ? `，已折 ${(p.off * 100).toFixed(0)}%` : ''}）× ${qty} ＝ <b>${(p.final * qty).toLocaleString()} Col</b>`;
      actLabel = '購買'; actDisabled = kernel.player.col < p.final * qty; }
    else if (tab === 'sell') { const p = sellPriceOf(r.id);
      priceLine = `收購 ${p.toLocaleString()} Col × ${qty} ＝ <b>${(p * qty).toLocaleString()} Col</b>`;
      actLabel = '賣出'; }
    else if (r.def.kind === 'armor') {
      const eq = trade.state.equipped[r.def.slot] === r.id;
      priceLine = `${ARMOR_SLOTS[r.def.slot]}防具・防禦 +${r.def.def}（總減傷 ${(defToMitigation(trade.totalDef()) * 100).toFixed(1)}%）`;
      actLabel = eq ? '卸下' : '裝備'; }
    else { priceLine = `持有 ${trade.state.items[r.id] || 0} 個`; actLabel = '使用'; }
    prev.innerHTML = `<canvas width="440" height="352"></canvas>
      <div style="font-weight:800;font-size:17px">${r.def.name}</div>
      <div class="desc">${r.def.desc}</div><div class="desc">${priceLine}</div>
      ${tab !== 'bag' ? `<div class="qty"><button data-q="-1">−</button><b>數量 ${qty}</b><button data-q="1">＋</button></div>` : ''}
      <button class="act" ${actDisabled ? 'disabled' : ''}>${actLabel}</button>
      ${tab === 'buy' && npc ? `<button class="ghost haggle">殺價看看（親密度越高越容易）</button>` : ''}`;
    const cv = prev.querySelector('canvas'), g = cv.getContext('2d');
    const img = new Image();
    img.onload = () => { g.drawImage(img, 72, 8, 296, 296);
      g.fillStyle = 'rgba(58,36,48,.75)'; g.font = '700 17px sans-serif'; g.textAlign = 'center';
      g.fillText(r.def.name, 220, 336); };
    img.src = itemIconURL(r.def.icon, r.def.hue, 352);
    prev.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { qty += +b.dataset.q; render(); });
    prev.querySelector('.act').onclick = () => { msg = trade.act(tab, r.id, qty, shop, npc) || ''; render(); };
    const hg = prev.querySelector('.haggle');
    if (hg) hg.onclick = () => { msg = trade.tryHaggle(npc) || ''; render(); };
  }
  root.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { tab = b.dataset.t; sel = null; qty = 1; render(); });
  $('.close').onclick = () => close();
  root.addEventListener('pointerdown', e => { if (e.target === root) close(); });
  addEventListener('keydown', e => { if (e.code === 'Escape' && root.classList.contains('open')) close(); });
  function open(s, n) { shop = s; npc = n || null; tab = 'buy'; sel = null; qty = 1; msg = '';
    trade.haggleOff = 0; root.classList.add('open'); kernel.tradeOpen = true; render(); }
  function close() { root.classList.remove('open'); kernel.tradeOpen = false; shop = null; }
  return { open, close, render, get isOpen() { return root.classList.contains('open'); } };
}
