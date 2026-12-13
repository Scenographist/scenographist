import type { BrowserContext } from '@playwright/test';
import { awaitRegistrationSlot, ledgerFor, registerPaced } from './registration-pacing';

const owners=new Map<string,Awaited<ReturnType<BrowserContext['cookies']>>>();
const port=Number(process.env.SCENOGRAPHIST_E2E_PORT ?? 4180);
// One ledger per local server (playwright.config.ts derives baseURL the same way).
const pacing={file:ledgerFor(`127.0.0.1:${port}`)};
/** Wait for this server's next registration slot before an auth request that
 * the caller makes itself (#460). Shared with fixtureOwner and other workers. */
export const authSlot=()=>awaitRegistrationSlot(pacing);
/** Reuse a legitimate fixture session across related cases, retaining separate
 * scenes/projects and normal authentication/rate limits. Anonymous review
 * contexts never call this helper. Groups also bound each owner's API budget. */
export async function fixtureOwner(context:BrowserContext,group:string) {
  const cookies=owners.get(group);
  if(cookies) {await context.addCookies(cookies);return;}
  // Real auth limits are shared by every fixture owner at the local edge.
  // Pace distinct accounts instead of relaxing that limit or spoofing an IP.
  // The pacing is shared across worker processes, so a restarted Playwright
  // worker keeps the spacing; a refusal names the limiter (#460).
  await registerPaced(context.request,{email:`${group}-${crypto.randomUUID()}@example.test`,password:'test-password-123'},pacing);
  owners.set(group,await context.cookies());
}
