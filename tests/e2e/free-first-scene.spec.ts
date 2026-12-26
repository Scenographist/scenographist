import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

for (const entry of ['dashboard','projects','studio'] as const) test(`fresh ${entry} entry creates one free editable Game scene and reopens`, async ({page,context}) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, `b1-first-${entry}`);
  const paid:string[]=[];
  page.on('request',request=>{const path=new URL(request.url()).pathname;if(request.method()==='POST' && (/^\/api\/(breakdowns|generate|generations|jobs|images)(\/|$)/.test(path) || path.startsWith('/api/stripe/')))paid.push(path);});
  await page.goto(`/${entry}`);
  if (entry === 'projects') await page.getByRole('button',{name:'New scene · free'}).click();
  else if (entry === 'studio') await page.getByRole('button',{name:'Create project and scene · 0 credits'}).click();
  else {
    const firstRun=page.getByTestId('first-run');
    await expect(firstRun).toBeVisible();
    // Both entry points are intentional once the empty scene list arrives:
    // the header's New scene and, on Scenes (#362), Start blank beside Try a sample.
    // Scope the first-run action instead of racing the async list response.
    await expect(page.getByTestId('button-new-scene-header')).toBeVisible();
    await firstRun.getByRole('button',{name:/^Start blank/}).click();
  }
  const sheet = page.getByRole('dialog',{name:'New scene'});
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Project name',{exact:true}).fill(`Synthetic ${entry} project`);
  // #353: discipline is a secondary control under More options.
  await sheet.getByText('More options').click();
  await sheet.getByRole('combobox',{name:'Discipline',exact:true}).selectOption('game');
  // Dismiss before confirming: no writes at all.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);
  await page.getByTestId('button-new-scene-header').click();
  await sheet.getByText('More options').click();
  await sheet.getByRole('combobox',{name:'Discipline',exact:true}).selectOption('game');
  await sheet.getByRole('button',{name:/^Create project and scene/}).click();
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  const projects = await (await context.request.get('/api/projects')).json();
  expect(projects).toHaveLength(1);
  const scenes = await (await context.request.get(`/api/projects/${projects[0].id}/scenes`)).json();
  expect(scenes).toHaveLength(1); expect(scenes[0].discipline).toBe('game');
  await page.getByRole('toolbar',{name:'Blockout tools'}).getByRole('button',{name:/^volume/i}).click();
  await page.getByRole('button',{name:'Place volume'}).click();
  const width = page.getByLabel('Width',{exact:true});
  await expect(width).toBeVisible();
  const before = await width.inputValue();
  await width.fill('2'); await width.press('Tab');
  await expect.poll(async()=> (await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].size.width).toBe(2);
  // Leave the text editor: fields keep native text undo. Scene Undo must be
  // accepted by the server, not merely change an input's local text buffer.
  await page.getByRole('button',{name:'Undo scene edit'}).focus();
  await page.locator('body').press('ControlOrMeta+z');
  await expect(width).toHaveValue(before);
  await expect.poll(async()=> (await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].size.width).toBe(Number(before));
  await page.getByRole('button',{name:'Redo scene edit'}).click();
  await expect.poll(async()=> (await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].size.width).toBe(2);
  await page.getByRole('button',{name:'Undo scene edit'}).click();
  await expect.poll(async()=> (await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].size.width).toBe(Number(before));
  await page.reload();
  await expect(page.getByRole('treeitem')).toContainText('Volume 1');
  expect((await (await context.request.get(`/api/scenes/${sceneId}`)).json()).discipline).toBe('game');
  expect((await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].size.width).toBe(Number(before));
  expect(await (await context.request.get(`/api/scenes/${sceneId}/jobs`)).json()).toBeNull();
  const usage = await (await context.request.get('/api/usage/scenes')).json();
  expect(usage.rows.find((r:{sceneId:string})=>r.sceneId===sceneId)).toMatchObject({credits:null});
  expect(paid).toEqual([]); // No priced job; null usage is not an account balance.
});

test('a lost creation acknowledgement can be recovered after closing and reopening without duplicates', async ({page,context}) => {
  await fixtureOwner(context,'b1-lost-ack');
  let interrupted = false;
  await page.route('**/api/scenes/create', async route => {
    if (!interrupted) { interrupted = true; const response = await route.fetch(); expect(response.status()).toBe(201); await route.abort('failed'); }
    else await route.continue();
  });
  await page.goto('/projects/new');
  const sheet=page.getByRole('dialog',{name:'New scene'});
  await sheet.getByRole('button',{name:/^Create project and scene/}).click();
  await expect(sheet.getByRole('alert')).toContainText('Creation was not acknowledged');
  await expect(sheet.getByTestId('creation-interrupted').getByRole('status')).toContainText('Not confirmed · connection lost');
  await page.keyboard.press('Escape');
  await page.getByTestId('button-new-scene-header').click();
  // #543: reopening asks the server, which already has the scene, so nothing is sent twice.
  await expect(sheet.getByTestId('creation-interrupted')).toHaveCount(0);
  await sheet.getByRole('link',{name:'Open scene'}).click();
  await expect(page).toHaveURL(/\/studio\//);
  const projects = await (await context.request.get('/api/projects')).json();
  expect(projects).toHaveLength(1);
  expect(await (await context.request.get(`/api/projects/${projects[0].id}/scenes`)).json()).toHaveLength(1);
});

test('an existing Stage project creates an explicitly Game scene with its metric venue bounds and no extra project',async({page,context})=>{
 await fixtureOwner(context,'b1-existing-game');
 const project=await (await context.request.post('/api/projects',{data:{title:'Existing stage venue',category:'stage-design',chatType:'concept',spatialConstraints:{width:12,depth:8,height:4}}})).json();
 await page.goto('/projects/new');const sheet=page.getByRole('dialog',{name:'New scene'});
 await sheet.getByRole('button',{name:'Change'}).click();
 await sheet.getByRole('combobox',{name:'Project',exact:true}).selectOption(project.id);
 await sheet.getByText('More options').click();
 await sheet.getByRole('combobox',{name:'Discipline',exact:true}).selectOption('game');
 await sheet.getByRole('button',{name:/^Create scene/}).click();await expect(page).toHaveURL(/\/studio\//);
 const scenes=await (await context.request.get(`/api/projects/${project.id}/scenes`)).json();
 expect(scenes).toHaveLength(1);expect(scenes[0]).toMatchObject({projectId:project.id,discipline:'game',bounds:{width:12,depth:8,height:4}});
 expect(await (await context.request.get('/api/projects')).json()).toHaveLength(1);
});

test('a deleted unacknowledged creation refuses replay and can be explicitly replaced in its original project',async({page,context})=>{
 await fixtureOwner(context,'b1-deleted-receipt');let original:{id:string;projectId:string}|undefined;
 await page.route('**/api/scenes/create',async route=>{if(!original){const response=await route.fetch();expect(response.status()).toBe(201);original=await response.json();await route.abort('failed');}else await route.continue();});
 await page.goto('/projects/new');const sheet=page.getByRole('dialog',{name:'New scene'});
 await sheet.getByRole('button',{name:/^Create project and scene/}).click();await expect(sheet.getByRole('alert')).toContainText('not acknowledged');
 expect((await context.request.delete(`/api/scenes/${original!.id}`)).status()).toBe(204);
 await sheet.getByRole('button',{name:'Retry once'}).click();await expect(sheet.getByRole('alert')).toContainText('deleted');
 // #543: a retry that cannot pass returns to the form instead of offering itself again.
 await expect(sheet.getByTestId('creation-interrupted')).toHaveCount(0);
 await sheet.getByRole('button',{name:'Change'}).click();
 await expect(sheet.getByRole('combobox',{name:'Project',exact:true}).locator(`option[value="${original!.projectId}"]`)).toBeAttached();
 await sheet.getByRole('combobox',{name:'Project',exact:true}).selectOption(original!.projectId);
 await sheet.getByRole('button',{name:/^Create scene/}).click();await expect(page).toHaveURL(/\/studio\//);
 expect(new URL(page.url()).pathname).not.toContain(original!.id);
 expect(await (await context.request.get('/api/projects')).json()).toHaveLength(1);
 expect(await (await context.request.get(`/api/projects/${original!.projectId}/scenes`)).json()).toHaveLength(1);
});
