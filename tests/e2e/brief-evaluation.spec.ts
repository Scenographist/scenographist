import { recordedAssistance } from './recorded-assistance';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import cases from '../../evals/breakdown/cases.json' with { type: 'json' };

test('an interrupted second reference preserves the first R2 receipt and retries only the missing image', async ({ page, context }, testInfo) => {
  // Keep this additional upload/readback traffic out of the existing workspace
  // cases' per-owner rate budget; retain normal registration pacing and limits.
  await fixtureOwner(context, 'brief-reference-recovery');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Reference recovery', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Reference recovery' } })).json();
  const receipts: string[] = [];
  let attempts = 0;
  await page.route('**/api/assets', async route => {
    attempts++;
    if (attempts === 2) return route.abort('connectionreset'); // Before the second write reaches the Worker.
    const response = await route.fetch(); // Real local owner-scoped upload and R2 receipt.
    expect(response.status()).toBe(201);
    receipts.push((await response.json()).key);
    await route.fulfill({ response });
  });
  let submitted: { referenceKeys: string[] } | undefined;
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async route => {
    submitted = route.request().postDataJSON();
    // Authored failure recording: no AI binding or provider request.
    await route.fulfill({ status: 503, json: { error: 'Recorded model unavailable' } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: '+ New scene N', exact: true }).click();
  // #353: the sheet opens on creation; the brief is under More options.
  await page.getByText('More options').click(); await page.getByRole('button', { name: 'Write a brief instead' }).click();
  await page.getByLabel('Design brief or script page').fill(cases[0].brief);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const first = { name: 'first.png', mimeType: 'image/png', buffer: png };
  const second = { name: 'second.png', mimeType: 'image/png', buffer: png };
  await page.getByLabel('Reference images').setInputFiles([first, second]);
  // #543: plain words, not the browser's own transport message.
  await expect(page.getByRole('alert')).toContainText('Scenographist could not be reached');
  await expect(page.locator('label').filter({ has: page.getByLabel('Reference images') })).toContainText('1/6');
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(1);
  await testInfo.attach('reference-receipt-retained-after-interruption', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByLabel('Reference images').setInputFiles(second);
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(2);
  for (const key of receipts) {
    const read = await context.request.get(`/api/assets/${key}`);
    expect(read.ok()).toBe(true);
    expect(await read.body()).toEqual(png);
  }
  const start = page.getByRole('button', { name: 'Start breakdown', exact: true });
  await expect(start).toBeEnabled();
  await start.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => submitted?.referenceKeys).toEqual(receipts);
  expect(new Set(receipts).size).toBe(2);
  expect(attempts).toBe(3);
});

test('brief references and keyboard attribution remain usable at desktop, tablet and phone sizes', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  await fixtureOwner(context,'workspace-ui');
  const project=await (await context.request.post('/api/projects',{data:{title:'Brief evaluation',category:'stage-design',chatType:'concept'}})).json();
  const scene=await (await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:'Brief evaluation'}})).json();
  const fixture=cases[0];
  const rows=fixture.response.rows.map(row=>{const start=fixture.brief.indexOf(row.sourcePhrase);return {...row,source:{start,end:start+row.sourcePhrase.length},assumed:false};});
  // Explicitly recorded UI response, never a provider call or measured model result.
  await recordedAssistance(page);
  await page.route('**/api/breakdowns',route=>route.fulfill({status:201,json:{id:'browser-recording',projectId:project.id,sceneId:null,brief:fixture.brief,discipline:'stage',fixedDimensions:fixture.fixedDimensions,referenceKeys:[],header:fixture.response.header,rows,status:'draft',modelId:'offline-recording',durationMs:0,error:null,quotedCredits:1,createdAt:'',updatedAt:''}}));
  let uploads=0;
  page.on('request',request=>{if(request.url().endsWith('/api/assets')&&request.method()==='POST') uploads++;});
  for(const viewport of [{name:'desktop',width:1440,height:900},{name:'tablet',width:834,height:1112},{name:'phone',width:390,height:844}]) {
    await page.setViewportSize(viewport);await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(`/studio/${scene.id}`);
    await page.getByRole('button',{name:'+ New scene N',exact:true}).click();
    await page.getByText('More options').click(); await page.getByRole('button', { name: 'Write a brief instead' }).click();
    await page.getByLabel('Reference images').setInputFiles({name:'oversize.png',mimeType:'image/png',buffer:Buffer.alloc(5*1024*1024+1)});
    await expect(page.getByRole('alert')).toContainText('at most 5 MB');
    expect(uploads).toBe(0);
    await page.getByLabel('Design brief or script page').fill(fixture.brief);
    await page.getByRole('button',{name:'Start breakdown',exact:true}).click();
    const element=page.getByLabel('Element 1',{exact:true});await expect(element).toBeVisible();await element.focus();
    expect((await element.boundingBox())!.width).toBeGreaterThanOrEqual(120);
    const source=page.getByRole('region',{name:'Brief source',exact:true});
    await expect(source.locator('mark')).toHaveText(rows[0].sourcePhrase);
    await page.getByLabel('Performers',{exact:true}).focus();await expect(source.locator('mark')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    if(viewport.name==='phone'){const table=page.getByRole('region',{name:'Breakdown elements',exact:true});await table.focus();await table.press('ArrowRight');await expect.poll(()=>table.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);}
    await testInfo.attach(`brief-${viewport.name}-recorded-response`,{body:await page.screenshot(),contentType:'image/png'});
  }
});

test('price failure blocks model actions and a recorded failed run reopens for retry', async ({ page, context }, testInfo) => {
  await fixtureOwner(context,'workspace-ui');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Brief recovery', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Brief recovery' } })).json();
  const fixture = cases[0];
  const recorded = { id: 'failed-browser-recording', projectId: project.id, sceneId: null, brief: fixture.brief,
    discipline: 'stage', fixedDimensions: fixture.fixedDimensions, referenceKeys: [], header: fixture.response.header,
    rows: [], status: 'failed', modelId: 'offline-recording', durationMs: 0, error: 'Recorded provider failure', quotedCredits: 1, createdAt: '', updatedAt: '' };
  let quoteAvailable = false, modelSubmissions = 0;
  await page.route('**/api/breakdowns/price?*', async route => {
    if (!quoteAvailable) await route.fulfill({ status: 503, json: { error: 'Recorded quote read failure' } });
    else await route.continue(); // Actual local price read, no model invocation.
  });
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', route => {
    modelSubmissions++;
    return route.fulfill({ status: 503, json: { error: recorded.error, details: { breakdownId: recorded.id } } });
  });
  // These failures and retry data are authored UI recordings, not provider results.
  await page.route(`**/api/breakdowns/${recorded.id}`, route => route.fulfill({ json: recorded }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: '+ New scene N', exact: true }).click();
  // #353: the sheet opens on creation; the brief is under More options.
  await page.getByText('More options').click(); await page.getByRole('button', { name: 'Write a brief instead' }).click();
  await page.getByLabel('Design brief or script page').fill(fixture.brief);
  await expect(page.getByRole('button', { name: 'Retry price', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start breakdown', exact: true })).toBeDisabled();
  expect(modelSubmissions).toBe(0);
  await testInfo.attach('brief-phone-price-unavailable', { body: await page.screenshot(), contentType: 'image/png' });
  quoteAvailable = true;
  await page.getByRole('button', { name: 'Retry price', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start breakdown', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Start breakdown', exact: true }).click();
  await expect(page.getByTestId('button-retry-breakdown')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: '+ New scene N', exact: true }).click();
  await expect(page.getByTestId('button-retry-breakdown')).toBeVisible();
  await expect(page.getByTestId('breakdown-failed')).toContainText(recorded.error);
  const retryBounds = (await page.getByTestId('button-retry-breakdown').boundingBox())!;
  expect(retryBounds.x + retryBounds.width).toBeLessThanOrEqual(390);
  expect(modelSubmissions).toBe(1); // Reopening never automatically spends again.
  await testInfo.attach('brief-phone-recorded-failure-reopened', { body: await page.screenshot(), contentType: 'image/png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
