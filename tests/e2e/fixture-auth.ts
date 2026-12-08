import { expect, type BrowserContext } from '@playwright/test';

const owners=new Map<string,Awaited<ReturnType<BrowserContext['cookies']>>>();
/** Reuse a legitimate fixture session across related cases, retaining separate
 * scenes/projects and normal authentication/rate limits. Anonymous review
 * contexts never call this helper. Groups also bound each owner's API budget. */
export async function fixtureOwner(context:BrowserContext,group:string) {
  const cookies=owners.get(group);
  if(cookies) {await context.addCookies(cookies);return;}
  const response=await context.request.post('/api/auth/register',{data:{email:`${group}-${crypto.randomUUID()}@example.test`,password:'test-password-123'}});
  expect(response.status()).toBe(201);
  owners.set(group,await context.cookies());
}
