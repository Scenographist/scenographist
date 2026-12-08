import { expect, test } from '@playwright/test';
import cases from '../../evals/breakdown/cases.json' with { type: 'json' };

test('brief references and keyboard attribution remain usable at desktop, tablet and phone sizes', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  expect((await context.request.post('/api/auth/register',{data:{email:`brief-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
  const project=await (await context.request.post('/api/projects',{data:{title:'Brief evaluation',category:'stage-design',chatType:'concept'}})).json();
  const scene=await (await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:'Brief evaluation'}})).json();
  const fixture=cases[0];
  const rows=fixture.response.rows.map(row=>{const start=fixture.brief.indexOf(row.sourcePhrase);return {...row,source:{start,end:start+row.sourcePhrase.length},assumed:false};});
  // Explicitly recorded UI response, never a provider call or measured model result.
  await page.route('**/api/breakdowns',route=>route.fulfill({status:201,json:{id:'browser-recording',projectId:project.id,sceneId:null,brief:fixture.brief,discipline:'stage',fixedDimensions:fixture.fixedDimensions,referenceKeys:[],header:fixture.response.header,rows,status:'draft',modelId:'offline-recording',durationMs:0,error:null,quotedCredits:1,createdAt:'',updatedAt:''}}));
  let uploads=0;
  page.on('request',request=>{if(request.url().endsWith('/api/assets')&&request.method()==='POST') uploads++;});
  for(const viewport of [{name:'desktop',width:1440,height:900},{name:'tablet',width:834,height:1112},{name:'phone',width:390,height:844}]) {
    await page.setViewportSize(viewport);await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(`/studio/${scene.id}`);
    await page.getByRole('button',{name:'+ New scene N',exact:true}).click();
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
