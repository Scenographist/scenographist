import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

for (const entry of ['dashboard','projects','studio'] as const) test(`fresh ${entry} entry creates one free editable Game scene and reopens`, async ({page,context}) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, `b1-first-${entry}`);
  await page.goto(`/${entry}`);
  if (entry === 'projects') await page.getByRole('button',{name:'Create New Project'}).click();
  else if (entry === 'studio') await page.getByRole('button',{name:'Create project and scene · 0 credits'}).click();
  else await page.getByRole('button',{name:'New scene',exact:true}).click();
  const sheet = page.getByRole('dialog',{name:'New scene'});
  await expect(sheet).toBeVisible();
  await sheet.getByLabel('Project name',{exact:true}).fill(`Synthetic ${entry} project`);
  await sheet.getByRole('combobox',{name:'Discipline',exact:true}).selectOption('game');
  // Dismiss before confirming: no writes at all.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);
  await page.getByTestId('button-new-scene-header').click();
  await sheet.getByRole('combobox',{name:'Discipline',exact:true}).selectOption('game');
  await sheet.getByRole('button',{name:'Create empty scene',exact:true}).click();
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
  await page.locator('body').press('ControlOrMeta+z');
  await expect(width).toHaveValue(before);
  await page.reload();
  await expect(page.getByRole('treeitem')).toContainText('Volume 1');
  expect((await (await context.request.get(`/api/scenes/${sceneId}`)).json()).discipline).toBe('game');
  expect(await (await context.request.get(`/api/scenes/${sceneId}/jobs`)).json()).toBeNull();
  const usage = await (await context.request.get('/api/usage/scenes')).json();
  expect(usage.rows.find((r:{sceneId:string})=>r.sceneId===sceneId)?.credits ?? 0).toBe(0);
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
  await sheet.getByRole('button',{name:'Create empty scene',exact:true}).click();
  await expect(sheet.getByRole('alert')).toContainText('Creation was not acknowledged');
  await page.keyboard.press('Escape');
  await page.getByTestId('button-new-scene-header').click();
  await sheet.getByRole('button',{name:'Retry original creation'}).click();
  await expect(page).toHaveURL(/\/studio\//);
  const projects = await (await context.request.get('/api/projects')).json();
  expect(projects).toHaveLength(1);
  expect(await (await context.request.get(`/api/projects/${projects[0].id}/scenes`)).json()).toHaveLength(1);
});
