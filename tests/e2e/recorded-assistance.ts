import type {Page} from '@playwright/test';
/** Only call in a test that already intercepts the model-create response.
 * The actual Worker remains unavailable and no provider is contacted. */
export async function recordedAssistance(page:Page){
  await page.route('**/api/capabilities',route=>route.fulfill({json:{contract:'scenographist.capabilities/v1',capabilities:[{id:'analysis.breakdown',state:'available',message:'Synthetic recorded-response fixture only'}]}}));
}
