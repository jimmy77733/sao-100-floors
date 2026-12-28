/**
 * 第 47 層 回憶之丘與繁花之城 — L-System 程序花叢（2026-12-28 試點）
 * 職責：在既有花海（flower-sea.js 的十字面片花 + 英雄花）之上補一層
 *       有立體分枝結構的花叢/灌木叢，讓花海有前景層次而非只有平面花。
 * 方法（threejs_game_art_quality references/08 程序植物節 +
 *       references/19 FastNoiseLite 參數詞彙，皆為概念、無外部庫）：
 *  1) L-System 文法：axiom X，隨機規則展開 iterations=3 代，
 *     3D 海龜解讀（F 枝段、+ - & ^ 轉向、[ ] 分枝、L 葉、B 花），
 *     分支角 22–34°、長度衰減 0.76–0.84、末端節點才掛花。
 *  2) 自實作 value-noise fBm（FastNoiseLite 詞彙 frequency / octaves /
 *     lacunarity / gain / domain warp），世界座標取樣：
 *     密度噪聲決定花叢成片/留白，色帶噪聲（warp 後）決定花色分區，
 *     並與既有 flowerBand 色帶對齊（同區同色、邊界才混）。
 * 效能預算：全場花叢烘成 2 個 merged geometry（枝葉 1 + 花頭 1），
 *     淨增 draw calls = 2；不投陰影（免陰影 pass 再 +2），只收陰影。
 *     每叢約 26 枝段（三稜柱）+ ~40 葉片（菱形 2 tri）+ ~9 花頭，
 *     目標 340 叢，新增約 13 萬 tri（實測值見 window.__lsystemFlora047）。
 *     代價：整場合併的 bounding sphere 很大，幾乎永遠不被 frustum cull，
 *     頂點成本恆定支付——這是「只 +2 draw calls」的交換，見回報。
 * 開關：預設開啟；?pilot=0 關閉（前後對照截圖用）。
 * 種子：自有 mulberry 種子，不消耗 kernel.rng 序列，
 *       開/關本模組不改變其餘場景的隨機佈置（對照才乾淨）。
 * 依賴（kernel 共享）：THREE, scene, groundH, pathX, FIELDS, HILL, POND,
 *       SHRINE, flowerBand, colliderNear, buildings, localToWorld,
 *       treeSpots, windUni, mulberry
 * 匯出（kernel 共享）：buildLSystemFlora, lsystemFloraStats
 *       （window.__lsystemFlora047 同步）
 */

let kernel;

/* ---------- FastNoiseLite 風格 value-noise fBm（自實作） ---------- */
/* 參數詞彙與 FastNoiseLite 對齊：frequency 尺度、octaves 細節層數、
   lacunarity 每層頻率倍率、gain 每層振幅衰減；輸出正規化到約 0..1。 */
function makeNoise({ seed = 1, frequency = 0.01, octaves = 4, lacunarity = 2.0, gain = 0.5 } = {}) {
  const hash = (ix, iz) => {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const value = (x, z) => {
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
    const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
    const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  return (x, z) => {
    let amp = 1, freq = frequency, sum = 0, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * value(x * freq, z * freq);
      norm += amp; amp *= gain; freq *= lacunarity;
    }
    return sum / norm;
  };
}

/* 密度：大尺度成片/留白（約 70m 波長）；色帶：warp 後的斜向分區；
   葉色：細顆粒讓同叢葉色有明暗變化。 */
const densityNoise = makeNoise({ seed: 4711, frequency: 0.014, octaves: 4, lacunarity: 2.02, gain: 0.52 });
const zoneNoise = makeNoise({ seed: 4723, frequency: 0.0085, octaves: 3, lacunarity: 2.0, gain: 0.5 });
const warpNoise = makeNoise({ seed: 4731, frequency: 0.006, octaves: 2, lacunarity: 2.0, gain: 0.5 });
const leafNoise = makeNoise({ seed: 4747, frequency: 0.11, octaves: 2, lacunarity: 2.1, gain: 0.5 });

/* 花色分區：warp 把色帶邊界扭成自然曲線，再量化成 5 帶，
   帶序與 flower-fields 的 BAND_TYPES 一致（粉→黃→紫→藍→白）。 */
const ZONE_TYPES = [0, 1, 2, 5, 4];
function zoneType(x, z) {
  const wx = x + (warpNoise(x, z) - 0.5) * 46;
  const wz = z + (warpNoise(z + 91, x - 57) - 0.5) * 46;
  const n = zoneNoise(wx, wz);
  return ZONE_TYPES[Math.min(4, Math.floor(n * 5))];
}

const BLOSSOM_COLS = [0xff6b9d, 0xffc83d, 0xa882f5, 0xff8fb8, 0xfff6ea, 0x63b3ff];
const LEAF_DARK = 0x2f6b3e, LEAF_LIGHT = 0x74c255, STEM_COL = 0x4a6b35;

/* ---------- merged geometry 建構器（indexed，頂點色 + 風擺權重） ---------- */
function makeBuilder() {
  return { pos: [], nor: [], col: [], sway: [], idx: [], tris: 0 };
}
const _c = () => new kernel.THREE.Color();
function pushVert(b, p, n, color, sway) {
  b.pos.push(p.x, p.y, p.z); b.nor.push(n.x, n.y, n.z);
  b.col.push(color.r, color.g, color.b); b.sway.push(sway);
  return b.pos.length / 3 - 1;
}
function pushTri(b, a, c, d) { b.idx.push(a, c, d); b.tris++; }

/* 枝段：三稜柱（6 tri），半徑向末端收細；法線取徑向近似。 */
function addSegment(b, a, tip, r0, r1, color, sway0, sway1, roll) {
  const dir = tip.clone().sub(a); const len = dir.length() || 1e-5; dir.divideScalar(len);
  const ref = Math.abs(dir.y) > 0.92 ? new kernel.THREE.Vector3(1, 0, 0) : new kernel.THREE.Vector3(0, 1, 0);
  const u = new kernel.THREE.Vector3().crossVectors(dir, ref).normalize();
  const v = new kernel.THREE.Vector3().crossVectors(dir, u);
  const base = [], top = [];
  for (let i = 0; i < 3; i++) {
    const t = roll + i * (Math.PI * 2 / 3);
    const off = u.clone().multiplyScalar(Math.cos(t)).add(v.clone().multiplyScalar(Math.sin(t)));
    base.push(pushVert(b, a.clone().add(off.clone().multiplyScalar(r0)), off, color, sway0));
    top.push(pushVert(b, tip.clone().add(off.clone().multiplyScalar(r1)), off, color, sway1));
  }
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    pushTri(b, base[i], base[j], top[j]); pushTri(b, base[i], top[j], top[i]);
  }
}

/* 葉片：菱形 2 tri，微下垂；DoubleSide 材質兩面可見。 */
function addLeaf(b, center, dir, len, wid, color, sway) {
  const side = new kernel.THREE.Vector3().crossVectors(dir, new kernel.THREE.Vector3(0, 1, 0));
  if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
  const mid = center.clone().add(dir.clone().multiplyScalar(len * 0.45)); mid.y += len * 0.10;
  const tip = center.clone().add(dir.clone().multiplyScalar(len)); tip.y -= len * 0.16;
  const n = new kernel.THREE.Vector3().crossVectors(
    mid.clone().sub(center), side).normalize();
  if (n.y < 0) n.negate();
  const i0 = pushVert(b, center, n, color, sway);
  const i1 = pushVert(b, mid.clone().add(side.clone().multiplyScalar(wid)), n, color, sway);
  const i2 = pushVert(b, tip, n, color, Math.min(1, sway + 0.15));
  const i3 = pushVert(b, mid.clone().add(side.clone().multiplyScalar(-wid)), n, color, sway);
  pushTri(b, i0, i1, i2); pushTri(b, i0, i2, i3);
}

/* 花頭：5 片三角花瓣（微上翹）+ 黃色花心小金字塔，共 9 tri。 */
function addBlossom(b, center, facing, r, petal, sway, roll) {
  const ref = Math.abs(facing.y) > 0.92 ? new kernel.THREE.Vector3(1, 0, 0) : new kernel.THREE.Vector3(0, 1, 0);
  const u = new kernel.THREE.Vector3().crossVectors(facing, ref).normalize();
  const v = new kernel.THREE.Vector3().crossVectors(facing, u);
  const heart = _c().set(0xffd23e);
  const cIdx = pushVert(b, center.clone().add(facing.clone().multiplyScalar(r * 0.16)), facing, heart, sway);
  for (let i = 0; i < 5; i++) {
    const t = roll + i * (Math.PI * 2 / 5);
    const radial = u.clone().multiplyScalar(Math.cos(t)).add(v.clone().multiplyScalar(Math.sin(t)));
    const tang = u.clone().multiplyScalar(-Math.sin(t)).add(v.clone().multiplyScalar(Math.cos(t)));
    const tip = center.clone().add(radial.clone().multiplyScalar(r))
      .add(facing.clone().multiplyScalar(r * 0.30));
    const l = center.clone().add(radial.clone().multiplyScalar(r * 0.34))
      .add(tang.clone().multiplyScalar(r * 0.34));
    const rr = center.clone().add(radial.clone().multiplyScalar(r * 0.34))
      .add(tang.clone().multiplyScalar(-r * 0.34));
    const n = facing;
    const il = pushVert(b, l, n, petal, sway);
    const ir = pushVert(b, rr, n, petal, sway);
    const it = pushVert(b, tip, n, petal, Math.min(1, sway + 0.1));
    pushTri(b, il, ir, it);
    /* 花心：相鄰瓣基之間的黃色三角 */
    const t2 = roll + ((i + 1) % 5) * (Math.PI * 2 / 5);
    const radial2 = u.clone().multiplyScalar(Math.cos(t2)).add(v.clone().multiplyScalar(Math.sin(t2)));
    const tang2 = u.clone().multiplyScalar(-Math.sin(t2)).add(v.clone().multiplyScalar(Math.cos(t2)));
    const l2 = center.clone().add(radial2.clone().multiplyScalar(r * 0.34))
      .add(tang2.clone().multiplyScalar(-r * 0.34));
    const il2 = pushVert(b, l2, n, heart, sway);
    pushTri(b, ir, il2, cIdx);
  }
}

/* ---------- L-System 文法與 3D 海龜 ---------- */
/* 隨機規則：同文法、不同種子長出不同叢形（重現性由種子保證）。 */
const RULES = [
  { p: 0.45, s: "F[+&XL][-^XL]FX" },
  { p: 0.75, s: "F[&XL][+^XL]FX" },
  { p: 1.00, s: "F[+XL]F[-XL]X" },
];
function expand(rng, iterations) {
  let s = "X";
  for (let it = 0; it < iterations; it++) {
    let out = "";
    for (const ch of s) {
      if (ch !== "X") { out += ch; continue; }
      const r = rng();
      out += RULES.find((rule) => r <= rule.p).s;
    }
    s = out;
  }
  return s;
}

function growShrub(rng, base, scale, blossomCol, leafTint, builders, stats) {
  const sentence = expand(rng, 3); /* 灌木 3 代（4 代面數爆炸，見 08 節） */
  const branchAngle = (26 + rng() * 12) * Math.PI / 180; /* 26–38°，灌木要攤開不要長成小松樹 */
  const decay = 0.76 + rng() * 0.08;                     /* 長度衰減 0.76–0.84 */
  const up = new kernel.THREE.Vector3(0, 1, 0);
  const stemCol = _c().set(STEM_COL).offsetHSL(0, 0, (rng() - 0.5) * 0.05);
  const leafCol = () => _c().set(LEAF_DARK).lerp(_c().set(LEAF_LIGHT),
    Math.min(1, Math.max(0, leafTint + (rng() - 0.5) * 0.45)));
  let st = {
    pos: base.clone(),
    dir: new kernel.THREE.Vector3((rng() - 0.5) * 0.35, 1, (rng() - 0.5) * 0.35).normalize(),
    len: 0.36 * scale, rad: 0.030 * scale, depth: 0,
  };
  const stack = [];
  const rotate = (axis, ang) => {
    st.dir.applyAxisAngle(axis, ang).normalize();
  };
  const sideAxis = () => {
    const s = new kernel.THREE.Vector3().crossVectors(st.dir, up);
    return s.lengthSq() < 1e-6 ? new kernel.THREE.Vector3(1, 0, 0) : s.normalize();
  };
  const swayOf = (p) => Math.min(1, Math.max(0, (p.y - base.y) / (1.25 * scale)));
  for (const ch of sentence) {
    if (ch === "F") {
      const tip = st.pos.clone().add(st.dir.clone().multiplyScalar(st.len));
      addSegment(builders.leaf, st.pos, tip, st.rad, st.rad * 0.72,
        stemCol, swayOf(st.pos), swayOf(tip), rng() * Math.PI);
      stats.segments++;
      st.pos = tip;
      st.dir.lerp(up, 0.04).normalize(); /* 向光性微回正（弱，保留攤開感） */
      st.len *= 0.94; st.rad *= 0.88;
    } else if (ch === "+") rotate(up, branchAngle * (0.75 + rng() * 0.5));
    else if (ch === "-") rotate(up, -branchAngle * (0.75 + rng() * 0.5));
    else if (ch === "&") rotate(sideAxis(), branchAngle * (0.7 + rng() * 0.6));
    else if (ch === "^") rotate(sideAxis(), -branchAngle * (0.7 + rng() * 0.6));
    else if (ch === "[") {
      stack.push({ ...st, pos: st.pos.clone(), dir: st.dir.clone() });
      st.depth++; st.len *= decay; st.rad *= 0.78;
    } else if (ch === "]") {
      st = stack.pop();
    } else if (ch === "L") {
      const dir = st.dir.clone();
      dir.applyAxisAngle(up, rng() * Math.PI * 2);
      dir.y = Math.abs(dir.y) * 0.22 + 0.05; dir.normalize();
      addLeaf(builders.leaf, st.pos, dir, (0.27 + rng() * 0.16) * scale,
        (0.10 + rng() * 0.055) * scale, leafCol(), swayOf(st.pos));
      stats.leaves++;
    } else if (ch === "X") {
      /* 末端節點：葉簇 + 機率開花（花只掛末端，見 08 節） */
      if (rng() < 0.85) {
        const dir = st.dir.clone();
        dir.applyAxisAngle(up, rng() * Math.PI * 2);
        dir.y = Math.abs(dir.y) * 0.25 + 0.06; dir.normalize();
        addLeaf(builders.leaf, st.pos, dir, (0.24 + rng() * 0.15) * scale,
          (0.095 + rng() * 0.05) * scale, leafCol(), swayOf(st.pos));
        stats.leaves++;
      }
      if (rng() < 0.52) {
        const facing = st.dir.clone().lerp(up, 0.55).normalize();
        const petal = _c().set(blossomCol)
          .lerp(_c().set(0xffffff), rng() * 0.22)
          .offsetHSL((rng() - 0.5) * 0.02, 0, (rng() - 0.5) * 0.05);
        addBlossom(builders.blossom, st.pos.clone().add(facing.clone().multiplyScalar(0.05 * scale)),
          facing, (0.165 + rng() * 0.08) * scale, petal, swayOf(st.pos), rng() * Math.PI);
        stats.blossoms++;
      }
    }
  }
}

/* ---------- 佈點：噪聲密度 × 既有花海結構 ---------- */
function scatterOK(x, z) {
  if (kernel.buildings && kernel.localToWorld) for (const b of kernel.buildings) {
    const dp = kernel.localToWorld(b, b.doorX || 0, b.d / 2 + 1.3);
    if (Math.hypot(x - dp.x, z - dp.z) < 2.6) return false; /* 門前淨空 */
  }
  if (Math.abs(x) < 6.6 && z > -24 && z < 46) return false;            /* 主街 */
  if (Math.hypot(x, z - 20) < 16.2) return false;                      /* 廣場 */
  if (Math.abs(z + 4) < 4 && x < -4 && x > -32) return false;
  if (Math.abs(z + 2) < 4 && x > 4 && x < 32) return false;
  if (z < -18 && z > -88 && Math.abs(x - kernel.pathX(z)) < 3.4) return false; /* 花道 */
  if (Math.hypot(x - kernel.SHRINE.x, z - kernel.SHRINE.z) < 8.6) return false;
  if (Math.hypot(x - kernel.POND.x, z - kernel.POND.z) < kernel.POND.r + 0.9) return false;
  if (Math.hypot(x, z + 146) < 33) return false;                       /* Boss 競技場 */
  if (kernel.treeSpots) for (const t of kernel.treeSpots) {
    if (Math.abs(t.x - x) < 2 && Math.abs(t.z - z) < 2
      && Math.hypot(t.x - x, t.z - z) < 1.9) return false;             /* 不貼樹幹 */
  }
  if (kernel.colliderNear) for (const c of kernel.colliderNear(x, z)) {
    if (c.r !== undefined) {
      const dx = x - c.x, dz = z - c.z, R = c.r + 0.35;
      if (dx * dx + dz * dz < R * R) return false;
    } else if (Math.abs(x - c.x) < c.hw + c.hd && Math.abs(z - c.z) < c.hw + c.hd) {
      const dx = x - c.x, dz = z - c.z;
      const lx = dx * c.cos - dz * c.sin, lz = dx * c.sin + dz * c.cos;
      if (Math.abs(lx) < c.hw + 0.4 && Math.abs(lz) < c.hd + 0.4) return false;
    }
  }
  return true;
}

function pickSpots(rng) {
  const spots = [], grid = new Map();
  const tryAdd = (x, z, boost) => {
    if (spots.length >= 340) return;
    const d = densityNoise(x, z);
    /* 密度噪聲決定成片/留白：低噪聲區幾乎不長，高噪聲區成叢；
       boost 讓花道/花田緣等結構位置即使噪聲偏低也保留層次。 */
    if (rng() > Math.min(0.96, Math.max(0, (d - 0.34) * 1.9) + boost)) return;
    if (!scatterOK(x, z)) return;
    const gx = Math.floor(x / 1.7), gz = Math.floor(z / 1.7);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const cell = grid.get((gx + i) + "," + (gz + j));
      if (cell) for (const s of cell) if (Math.hypot(s.x - x, s.z - z) < 1.7) return;
    }
    const spot = { x, z, density: d };
    spots.push(spot);
    const k = gx + "," + gz;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(spot);
  };
  /* 1) 花道兩側：前景層次主舞台（花帶與櫻花隧道之間） */
  for (let z = -23; z > -83; z -= 0.95) for (const s of [-1, 1]) {
    tryAdd(kernel.pathX(z) + s * (4.1 + rng() * 1.9), z + (rng() - 0.5) * 0.9, 0.34);
  }
  /* 2) 花田邊緣：給色塊一個立體收邊 */
  for (const f of kernel.FIELDS) {
    const n = Math.floor((f[2] + f[3]) * 1.15);
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, d = 0.84 + rng() * 0.30;
      tryAdd(f[0] + Math.cos(a) * d * f[2], f[1] + Math.sin(a) * d * f[3], 0.22);
    }
  }
  /* 3) 回憶之丘坡面：同心色環之間補叢 */
  for (let i = 0; i < 260; i++) {
    const a = rng() * Math.PI * 2, d = 15 + Math.sqrt(rng()) * 22;
    tryAdd(kernel.HILL.x + Math.cos(a) * d, kernel.HILL.z + Math.sin(a) * d, 0.18);
  }
  /* 4) 城鎮花園緣：廣場環、主街邊、池畔 */
  for (let i = 0; i < 90; i++) {
    const a = rng() * Math.PI * 2, d = 16.8 + rng() * 4.2;
    tryAdd(Math.cos(a) * d, 20 + Math.sin(a) * d, 0.10);
  }
  for (let z = -20; z < 44; z += 1.6) for (const s of [-1, 1]) {
    tryAdd(s * (7.3 + rng() * 1.6), z + (rng() - 0.5), 0.06);
  }
  for (let i = 0; i < 60; i++) {
    const a = rng() * Math.PI * 2, d = kernel.POND.r + 1.6 + rng() * 2.6;
    tryAdd(kernel.POND.x + Math.cos(a) * d, kernel.POND.z + Math.sin(a) * d, 0.14);
  }
  /* 5) 野外噪聲斑塊：只在密度噪聲高處成叢，填空地不用大樹 */
  for (let x = -102; x <= 102; x += 6.5) for (let z = -126; z <= 76; z += 6.5) {
    tryAdd(x + (rng() - 0.5) * 5.4, z + (rng() - 0.5) * 5.4, -0.10);
  }
  return spots;
}

/* 風擺：相位吃世界座標（合併幾何的 position 即世界座標），
   幅度吃 aSway（叢基 0 → 枝梢 1）；與 flower-sea 陣風同相位方向。 */
function windify(mat, strength) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = kernel.windUni.uTime;
    sh.vertexShader = "uniform float uTime;\nattribute float aSway;\n"
      + sh.vertexShader.replace("#include <begin_vertex>",
        `#include <begin_vertex>
         float ph = position.x * 0.34 + position.z * 0.26;
         float wave = sin(uTime * 0.85 - (position.x * 0.85 + position.z * 0.52) * 0.085
           + sin(position.x * 0.021 + position.z * 0.017) * 2.4);
         float gust = pow(wave * 0.5 + 0.5, 2.2);
         float swayAmt = (sin(uTime * 1.9 + ph) * 0.35 + gust * 0.9) * aSway * ${strength};
         transformed.x += swayAmt;
         transformed.z += swayAmt * 0.45;`);
  };
  return mat;
}

function buildLSystemFlora() {
  const enabled = !(typeof location !== "undefined"
    && new URLSearchParams(location.search).get("pilot") === "0");
  const stats = {
    enabled, shrubs: 0, segments: 0, leaves: 0, blossoms: 0,
    triangles: 0, drawCalls: 0, zones: {},
  };
  kernel.lsystemFloraStats = stats;
  if (typeof window !== "undefined") window.__lsystemFlora047 = stats;
  if (!enabled) return stats;

  const rng = kernel.mulberry(470128); /* 自有種子，不動 kernel.rng */
  const spots = pickSpots(rng);
  const builders = { leaf: makeBuilder(), blossom: makeBuilder() };
  for (const s of spots) {
    /* 色帶：噪聲分區為主，與既有 flowerBand 同帶時最和諧；
       兩者不一致時多數跟隨 flowerBand（既有花海色帶優先），
       讓新花叢像從原花海長出來、不是外加一層雜色。 */
    const zt = zoneType(s.x, s.z);
    const band = kernel.flowerBand ? kernel.flowerBand(s.x, s.z).t : zt;
    const type = rng() < 0.68 ? band : zt;
    stats.zones[type] = (stats.zones[type] || 0) + 1;
    const scale = (0.86 + s.density * 0.58) * (0.85 + rng() * 0.4);
    const base = new kernel.THREE.Vector3(s.x, kernel.groundH(s.x, s.z) - 0.04, s.z);
    growShrub(rng, base, scale, BLOSSOM_COLS[type], leafNoise(s.x, s.z), builders, stats);
    stats.shrubs++;
  }

  const finish = (b, mat, name) => {
    const g = new kernel.THREE.BufferGeometry();
    g.setAttribute("position", new kernel.THREE.BufferAttribute(new Float32Array(b.pos), 3));
    g.setAttribute("normal", new kernel.THREE.BufferAttribute(new Float32Array(b.nor), 3));
    g.setAttribute("color", new kernel.THREE.BufferAttribute(new Float32Array(b.col), 3));
    g.setAttribute("aSway", new kernel.THREE.BufferAttribute(new Float32Array(b.sway), 1));
    g.setIndex(b.idx);
    g.computeBoundingSphere();
    const mesh = new kernel.THREE.Mesh(g, mat);
    mesh.name = name;
    mesh.castShadow = false;   /* 免陰影 pass 額外 draw call */
    mesh.receiveShadow = true;
    kernel.scene.add(mesh);
    stats.triangles += b.tris;
    stats.drawCalls++;
    return mesh;
  };
  finish(builders.leaf, windify(new kernel.THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.88, side: kernel.THREE.DoubleSide,
  }), "0.055"), "lsystem-flora-branches");
  finish(builders.blossom, windify(new kernel.THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.62, side: kernel.THREE.DoubleSide,
  }), "0.065"), "lsystem-flora-blossoms");
  return stats;
}

export function register(context) {
  kernel = context;
  kernel.buildLSystemFlora = buildLSystemFlora;
}

export async function init(context) {
  kernel = context;
}
