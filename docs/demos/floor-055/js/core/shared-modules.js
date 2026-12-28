/**
 * 第 55 層 鋼鐵要塞格朗札姆 — 上游共用模組接入（相對路徑 import，不複製檔案）
 * 職責：載入專案共用的 LINK START 登入、SAO VFX、floor-001 光影管線。
 * 路徑以部署位置 docs/demos/floor-055/ 為準：
 *   登入  ../../../../shared/link-start-login.js   （docs/shared/）
 *   VFX   ../../../../sao-vfx.js                   （docs/）
 *   光影  ../../../floor-001/aincrad-lighting.js   （docs/demos/floor-001/）
 * 全部動態 import + 失敗降級：共用模組不在時場景照常運作，只少了該效果。
 * 參數開關：?nolinkstart 跳過登入、?novfx 跳過 VFX、?lighting=legacy 用原本渲染。
 */
export async function loadSharedModules(kernel, { floorNumber, floorTitle, lightingOnly = false }) {
  const q = new URLSearchParams(location.search);
  if (!lightingOnly) {
    if (!q.has('nolinkstart') && !q.has('shot')) {
      try {
        const { launchLinkStartLogin } = await import('../../../../shared/link-start-login.js');
        launchLinkStartLogin({ floorNumber, floorTitle, allowCustomId: true });
      } catch (e) { console.info('[shared] link-start-login 未就緒，略過登入過場', e); }
    }
    if (!q.has('novfx')) {
      try {
        const { initSaoVfx } = await import('../../../../sao-vfx.js');
        initSaoVfx();
      } catch (e) { console.info('[shared] sao-vfx 未就緒，略過', e); }
    }
    return;
  }
  // 光影管線：只在 ?post=cinema 或 EffectComposer 後製鏈建立失敗時載入，
  // 與新 bloom 鏈二選一不疊加；?post=0／手機自動關／legacy／軟體渲染都不載入。
  if (kernel.postState !== 'cinema' && kernel.postState !== 'failed') return;
  if (q.get('lighting') === 'legacy' || kernel.LOWPOWER) return;
  try {
    const { createAincradCinemaPipeline } = await import('../../../floor-001/aincrad-lighting.js');
    kernel.cinemaPipeline = createAincradCinemaPipeline(kernel.renderer, kernel.camera);
    if (kernel.cinemaPipeline) console.info('[shared] aincrad-lighting 電影級光影管線已啟用（?lighting=legacy 可退回）');
  } catch (e) { console.info('[shared] aincrad-lighting 未就緒，維持原渲染', e); }
}
