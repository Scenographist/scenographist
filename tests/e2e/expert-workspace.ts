import type { BrowserContext } from '@playwright/test';

/** #5: Studio opens in Guided for a browser with no stored workspace choice.
 * playwright.config.ts stores the Advanced choice for the default context;
 * contexts a spec creates itself (browser.newContext, persistent profiles,
 * other origins such as a paced proxy) start without it. This stores the same
 * choice for every origin the context opens, unless the page already has one,
 * so a spec that exercises the expert workspace keeps opening it. */
export async function expertWorkspace(context: BrowserContext) {
  await context.addInitScript(() => {
    try {
      if (!localStorage.getItem('scenographist.studio-workspace')) localStorage.setItem('scenographist.studio-workspace', 'advanced');
    } catch { /* storage blocked: Studio falls back to Guided */ }
  });
  return context;
}
