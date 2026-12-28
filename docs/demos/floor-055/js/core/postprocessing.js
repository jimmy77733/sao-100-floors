/**
 * 第 55 層 鋼鐵要塞格朗札姆 — 後製鏈試點（輝光 bloom＋色調輸出）
 * 職責：EffectComposer + RenderPass + UnrealBloomPass + OutputPass 選型試點，
 *       以及手機／低 FPS 自動降級。選型理由見 README「後製鏈選型試點」。
 * 依賴（kernel 共享）：THREE（含 main.js 併入的 addons）、renderer、scene、camera、LOWPOWER
 * 匯出（kernel 共享）：composer、useBloom、bloomPass、postState、postResize、postFrame
 *
 * 開關（URL 參數）：
 *   ?post=1       強制開 bloom（手機／軟體渲染也開，供截圖對照）
 *   ?post=0       強制關，走 renderer 直繪（對照組；cinema 管線也不載入）
 *   ?post=cinema  走舊 floor-001 aincrad-lighting 電影管線（保留 A/B 逃生口）
 *   無參數        桌面開、手機／LOWPOWER 關；?lighting=legacy 視同關
 * 兩套後製不疊加：本鏈啟用時不載入 cinema 管線（見 shared-modules.js），
 * 本鏈建立失敗時才退回 cinema，再失敗退回直繪（見 context.js renderFrame）。
 */

let kernel;
let forced = false;      // ?post=1 強制開時不做低 FPS 自動關閉（截圖對照用）
let frameEMA = 16;       // 幀間隔 EMA（ms）
let lastFrameAt = 0;
let framesSeen = 0;
let slowChecks = 0;

function isMobileLike() {
  const ua = navigator.userAgent || '';
  if (navigator.userAgentData && navigator.userAgentData.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  // 觸控筆電 pointer 仍是 fine；粗指標＋小邊 <820 才算手機／小平板
  return window.matchMedia && window.matchMedia('(pointer: coarse)').matches &&
    Math.min(window.innerWidth, window.innerHeight) < 820;
}

/** loop.js resize() 與自適應畫質改 pixelRatio 後呼叫，同步 composer 尺寸。 */
function postResize(w, h) {
  if (!kernel.composer) return;
  kernel.composer.setPixelRatio(kernel.renderer.getPixelRatio());
  kernel.composer.setSize(w, h);
}

/**
 * 每幀由 context.renderFrame 呼叫：低 FPS 自動關閉 bloom。
 * loop.js 的自適應畫質（降解析度／關陰影）先跑約 8 秒仍救不回來
 * （幀間隔 EMA >34ms ≈ <29fps，連續兩次檢查）才關，且不自動重開，避免震盪。
 */
function postFrame(now) {
  if (!kernel.useBloom || forced) return;
  if (lastFrameAt) frameEMA = frameEMA * 0.95 + Math.min(now - lastFrameAt, 100) * 0.05;
  lastFrameAt = now;
  if (++framesSeen < 480 || framesSeen % 120 !== 0) return;
  if (frameEMA > 34) {
    if (++slowChecks >= 2) {
      kernel.useBloom = false;
      kernel.postState = 'auto-off-lowfps';
      console.info('[floor-055] 低 FPS（幀間隔 EMA ' + frameEMA.toFixed(1) + 'ms），自動關閉 bloom，?post=1 可強制開');
    }
  } else slowChecks = 0;
}

/** 先註冊函數（等同原單檔閉包的函數提升），main 組裝時最先呼叫。 */
export function register(context) {
  kernel = context;
  kernel.composer = null;
  kernel.useBloom = false;
  kernel.bloomPass = null;
  kernel.postState = 'off';
  kernel.postResize = postResize;
  kernel.postFrame = postFrame;
}

/** 依原單檔順序執行本模組的頂層敘述（main.js 排在 renderer 之後）。 */
export async function init(context) {
  kernel = context;

  const q = new URLSearchParams(location.search);
  const post = q.get('post');
  if (post === 'cinema') { kernel.postState = 'cinema'; return; }
  forced = post === '1';
  const want = forced || (post !== '0' && q.get('lighting') !== 'legacy' &&
    !kernel.LOWPOWER && !isMobileLike());
  if (!want) {
    kernel.postState = post === '0' || q.get('lighting') === 'legacy' ? 'off' : 'auto-off-device';
    return;
  }

  try {
    const THREE = kernel.THREE;
    const w = window.innerWidth, h = window.innerHeight;
    // 明給 HalfFloat + MSAA render target：預設 RT 無 samples，
    // 會比直繪（antialias:true）與舊 cinema 管線（4x MSAA）更鋸齒。
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: Math.min(4, kernel.renderer.capabilities.maxSamples || 0),
    });
    kernel.composer = new THREE.EffectComposer(kernel.renderer, rt);
    kernel.composer.setPixelRatio(kernel.renderer.getPixelRatio());
    kernel.composer.setSize(w, h);
    kernel.composer.addPass(new THREE.RenderPass(kernel.scene, kernel.camera));
    // threshold 高、strength 低：只讓雪光高光／火盆／技能劍光等 >0.85 線性亮度發光，
    // 一般雪地與石牆不糊。色調維持 renderer 的 ACES 1.12，由結尾 OutputPass 統一輸出。
    kernel.bloomPass = new THREE.UnrealBloomPass(
      new THREE.Vector2(w / 2, h / 2), 0.38, 0.55, 0.85);
    kernel.composer.addPass(kernel.bloomPass);
    kernel.composer.addPass(new THREE.OutputPass());
    kernel.useBloom = true;
    kernel.postState = forced ? 'on-forced' : 'on';
  } catch (e) {
    console.info('[floor-055] EffectComposer 後製建立失敗，退回 cinema／直繪', e);
    kernel.composer = null;
    kernel.bloomPass = null;
    kernel.useBloom = false;
    kernel.postState = 'failed';
  }
}
