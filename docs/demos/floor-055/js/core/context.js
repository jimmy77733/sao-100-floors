/**
 * 第 55 層 鋼鐵要塞格朗札姆 — 共享核心 context（kernel）
 * 職責：模組之間共享狀態的唯一通道。跨模組變數都掛在 kernel 上，
 * 模組內變數留在模組內。每個模組檔頭都列了它讀/寫哪些 kernel 變數。
 * renderFrame 是後製鏈的唯一接入點（兩套不疊加，見 postprocessing.js）：
 * EffectComposer bloom 鏈啟用時走它；?post=cinema 或本鏈建立失敗時走
 * floor-001 aincrad-lighting 電影管線；其餘（?post=0／手機／低 FPS）直繪。
 */
export function createKernel(THREE) {
  const kernel = {
    THREE,
    cinemaPipeline: null,
    renderFrame() {
      // info.autoReset 已關（renderer.js）：手動歸零，draw calls 才含全部 pass
      kernel.renderer.info.reset();
      if (kernel.postFrame) kernel.postFrame(performance.now());
      if (kernel.composer && kernel.useBloom) {
        try {
          kernel.composer.render();
          return;
        } catch (e) {
          console.warn('[floor-055] EffectComposer 渲染失敗，降級直繪', e);
          kernel.useBloom = false;
          kernel.postState = 'failed-render';
        }
      }
      if (kernel.cinemaPipeline) {
        try {
          const night = (kernel.nightT ?? kernel.night ?? 0) > 0.5;
          kernel.cinemaPipeline.setMood(night ? 'dusk' : 'afternoon');
          kernel.cinemaPipeline.render(kernel.scene);
          return;
        } catch (e) {
          console.warn('[floor-055] aincrad-lighting 渲染失敗，降級直繪', e);
          kernel.cinemaPipeline = null;
        }
      }
      kernel.renderer.render(kernel.scene, kernel.camera);
    },
  };
  return kernel;
}
