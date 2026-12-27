import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { blankButton, kind, openSizes, projectName, sheet, sizeField, startBlank } from './new-scene';

// #353 (production QA, 23 December 2026): with projects already there, New
// project led to a scene in an existing one, and a Game scene made in a Stage
// project opened as Stage. Free creation only: a model or paid request fails.
const names = ['Stage', 'Film', 'Architecture', 'Interior', 'Game'] as const;
function watchPaid(page: Page) {
  const paid: string[] = [];
  page.on('request', r => {
    const path = new URL(r.url()).pathname;
    if (r.method() === 'POST' && /^\/api\/(breakdowns|generate|generations|jobs|images|iterate|chats)(\/|$)/.test(path)) paid.push(path);
  });
  return paid;
}

test('New project names a new project in a workspace that already has some, and Cancel writes nothing', async ({ page, context }) => {
  await fixtureOwner(context, 'new-project-populated');
  const paid = watchPaid(page), api = context.request;
  for (const title of ['First', 'Second']) await api.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } });
  const titles = async () => (await (await api.get('/api/projects')).json() as { title: string }[]).map(p => p.title).sort();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/projects');
    await page.getByRole('button', { name: 'New project · free' }).press('Enter');
    await expect(projectName(page)).toHaveValue('New project');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // No name, no creation.
    await projectName(page).fill(' ');
    await expect(blankButton(page)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
  }
  expect(await titles()).toEqual(['First', 'Second']);
  await page.getByRole('button', { name: 'New project · free' }).click();
  await projectName(page).fill('Third');
  await startBlank(page, (create) => create.dblclick());
  await expect(page).toHaveURL(/\/studio\//);
  expect(await titles()).toEqual(['First', 'Second', 'Third']);
  expect(paid).toEqual([]);
});

for (const name of names) test(`${name} chosen from Studio is kept in a Stage project, with its size, after reload`, async ({ page, context }) => {
  await fixtureOwner(context, `discipline-kept-${name.toLowerCase()}`);
  const paid = watchPaid(page), api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Stage project', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const seed = await (await api.post('/api/scenes/create', { data: { requestId: crypto.randomUUID(), project: { kind: 'existing', id: project.id }, title: 'Seed', discipline: 'stage', bounds: { width: 24, depth: 18, height: 12 } } })).json() as { id: string };
  await page.goto(`/studio/${seed.id}`);
  await page.getByTestId('blockout-empty').waitFor();
  await page.keyboard.press('n');
  await (await kind(page)).selectOption({ label: name });
  await openSizes(page);
  for (const [axis, value] of [['width', '12'], ['depth', '8'], ['height', '4']] as const) {
    const field = sizeField(page, axis);
    await field.fill(value);
    await field.press('Tab');
  }
  await startBlank(page);
  await expect(page).not.toHaveURL(new RegExp(seed.id));
  const id = new URL(page.url()).pathname.split('/').pop()!;
  await page.reload();
  await page.getByTestId('blockout-empty').waitFor();
  await expect(page.getByText(new RegExp(`^${name} · 12\\.0 m`, 'i')).first()).toBeVisible();
  expect(await (await api.get(`/api/scenes/${id}`)).json()).toMatchObject({ projectId: project.id, discipline: name.toLowerCase(), bounds: { width: 12, depth: 8, height: 4 } });
  expect(await (await api.get(`/api/projects/${project.id}/scenes`)).json()).toHaveLength(2);
  expect(await (await api.get('/api/projects')).json()).toHaveLength(1);
  expect(paid).toEqual([]);
});
