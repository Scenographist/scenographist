import type { Page } from '@playwright/test';

/** Report the active context, rather than inferring GPU use from launch flags. */
export async function rendererInfo(page: Page) {
  return page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas) => {
    const gl = (canvas as HTMLCanvasElement).getContext('webgl2');
    if (!gl) return { version: null, renderer: null };
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      version: String(gl.getParameter(gl.VERSION)),
      renderer: String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    };
  });
}
