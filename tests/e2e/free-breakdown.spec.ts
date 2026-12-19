import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

for (const width of [1440,390]) test(`free manual rows work without a hosted quote, save edits and reopen at ${width}px`,async({page,context})=>{
  await page.setViewportSize({width,height:900});
  await fixtureOwner(context,`b1-manual-${width}`);
  const project=await (await context.request.post('/api/projects',{data:{title:'Manual exhibition',category:'stage-design',chatType:'concept'}})).json();
  let hosted=0;page.on('request',r=>{if(r.method()==='POST' && new URL(r.url()).pathname==='/api/breakdowns') hosted++;});
  await page.route('**/api/breakdowns/price?*',r=>r.fulfill({status:503,json:{error:'Synthetic unavailable historical quote'}}));
  await page.goto('/projects/new');
  const sheet=page.getByRole('dialog',{name:'New scene'});
  // #353: the sheet opens on creation; free brief authoring is under More options.
  await sheet.getByText('More options').click();
  await sheet.getByRole('button',{name:'Write a brief instead'}).click();
  await expect(sheet.getByRole('button',{name:'Start breakdown',exact:true})).toBeDisabled();
  await sheet.getByRole('combobox',{name:'Project',exact:true}).selectOption(project.id);
  const made = page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/breakdowns/manual');
  await sheet.getByRole('button',{name:'Write rows manually'}).click();
  const id = (await (await made).json()).id;
  await sheet.getByLabel('Element 1',{exact:true}).fill('Sculpture plinth');
  await sheet.getByLabel('Material 1',{exact:true}).fill('birch plywood');
  await sheet.getByLabel('Material 1',{exact:true}).press('Tab');
  await expect.poll(async()=> (await (await context.request.get(`/api/breakdowns/${id}`)).json()).rows[0].element).toBe('Sculpture plinth');
  await page.keyboard.press('Escape');
  await page.getByTestId('button-new-scene-header').click();
  // #353: choosing the project as the destination restores its saved draft.
  await sheet.getByRole('button',{name:'Change'}).click();
  await sheet.getByRole('combobox',{name:'Project',exact:true}).selectOption(project.id);
  await expect(sheet.getByLabel('Element 1',{exact:true})).toHaveValue('Sculpture plinth');
  await sheet.getByRole('button',{name:'Review confirmation'}).click();
  await sheet.getByRole('button',{name:/Draft blockout/}).click();
  await expect(page).toHaveURL(/\/studio\//);
  const scene=await (await context.request.get(new URL(page.url()).pathname.replace('/studio/','/api/scenes/'))).json();
  expect(scene.objects[0]).toMatchObject({name:'Sculpture plinth',material:'birch plywood'});
  expect(await (await context.request.get(`/api/scenes/${scene.id}/jobs`)).json()).toBeNull();
  expect(hosted).toBe(0);
});

test('Commands discovers the three-room recipe; a real committed draft survives lost acknowledgement and reopens',async({page,context})=>{
  await fixtureOwner(context,'b1-recipe-recovery');
  await page.goto('/dashboard');
  await page.getByRole('button',{name:'Open commands ⌘K'}).click();
  await page.getByPlaceholder('Find a command').fill('workspace tools');
  await page.getByRole('option',{name:/Help: workspace tools/}).click();
  await page.getByRole('button',{name:'Open free three-room sample'}).click();
  const sheet=page.getByRole('dialog',{name:'New scene'});
  let dropped=false, originalId='';
  await page.route('**/api/breakdowns/deterministic',async route=>{
    if(!dropped){dropped=true;const response=await route.fetch();expect(response.status()).toBe(201);originalId=(await response.json()).id;await route.abort('failed');}
    else await route.continue();
  });
  await sheet.getByRole('button',{name:'Parse explicit dimensions'}).click();
  await expect(sheet.getByRole('alert').filter({hasText:/acknowledgement/})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('button-new-scene-header').click();
  const recovered=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/breakdowns/deterministic');
  await sheet.getByRole('button',{name:'Retry original draft'}).click();
  await expect(sheet.getByLabel('Element 1',{exact:true})).toHaveValue('Entrance');
  await expect(sheet.getByLabel('Element 3',{exact:true})).toHaveValue('Quiet exit');
  const draft=await (await recovered).json();
  expect(draft).toMatchObject({id:originalId,quotedCredits:0,modelId:'explicit-lines/v1'});
  const {default:AxeBuilder}=await import('@axe-core/playwright');
  const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
  expect(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))).toEqual([]);
});
