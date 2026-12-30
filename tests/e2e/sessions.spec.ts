import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// New session, All sessions and the rail's list (#1368). Synthetic data only.
async function project(context: BrowserContext, title: string, scenes: string[]) {
  const { id } = await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const ids: string[] = [];
  for (const scene of scenes) ids.push(((await (await context.request.post(`/api/projects/${id}/scenes`, { data: { title: scene } })).json()) as { id: string }).id);
  return { id, scenes: ids };
}
const start = async (context: BrowserContext, projectId: string, sceneId: string, title: string) =>
  ((await (await context.request.post('/api/sessions', { data: { operationId: crypto.randomUUID(), projectId, sceneId, title } })).json()) as { session: { id: string } }).session.id;
const clean = async (page: Page) => {
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};

test('a session is started, archived and brought back by keyboard at 1440x900', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'sessions-desktop');
  const { id, scenes: [room, gallery] } = await project(context, 'Gallery study', ['Second room', 'Gallery A']);
  await page.goto(`/studio/${room}`);
  const rail = page.getByRole('navigation', { name: 'Primary' });
  await expect(rail.getByTestId('link-active-workspace')).toHaveAttribute('aria-current', 'page');

  // From an open scene, New session starts on that scene.
  await rail.getByRole('link', { name: '+ New session' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'New session', level: 1 })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Second room/ })).toBeChecked();
  await clean(page);
  await page.getByRole('radio', { name: /Second room/ }).press('ArrowUp');
  await expect(page.getByRole('radio', { name: /Gallery A/ })).toBeChecked();
  await page.getByRole('textbox', { name: 'Name, if you want one' }).fill('The reveal');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/studio/${gallery}\\?session=session-[0-9a-f]{32}$`));
  await expect(rail.getByRole('link', { name: /^The reveal/ })).toHaveAttribute('aria-current', 'true');
  // The Studio opens as it always does.
  await expect(page.getByRole('heading', { name: 'Gallery A', exact: true })).toBeVisible();

  // Take 1 is made with the first take asked for. The newest one opens in Takes, where Branch is.
  expect((await context.request.post(`/api/scenes/${gallery}/takes`, { data: {} })).status()).toBe(201);
  await page.goto(`/sessions/new?scene=${gallery}`);
  await clean(page);
  await page.getByRole('link', { name: 'Branch from Take 2 instead' }).press('Enter');
  await expect(page.getByRole('button', { name: /Branch from here/ }).first()).toBeVisible();
  await page.goto(`/projects/${id}/conversations`);
  await page.getByRole('button', { name: 'Gallery study' }).press('Enter');
  await expect(page.getByRole('region', { name: 'Sessions · 1' }).getByRole('link', { name: /^The reveal/ })).toHaveAttribute('href', new RegExp(`^/studio/${gallery}\\?session=`));
  await clean(page);

  await rail.getByRole('link', { name: 'All sessions' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'All sessions', level: 1 })).toBeVisible();
  const said = page.getByTestId('sessions-said');
  await page.getByRole('button', { name: 'Archive: The reveal' }).press('Enter');
  await expect(said).toHaveText('“The reveal” is archived. The scene has not changed.');
  await expect(said).toBeFocused();
  await expect(page.getByText('No open sessions.')).toBeVisible();
  await expect(rail.getByRole('link', { name: /^The reveal/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Archived · 1' }).press('Enter');
  await page.getByRole('button', { name: 'Bring back: The reveal' }).press('Enter');
  await expect(said).toHaveText('“The reveal” is back in your list.');
  await expect(said).toBeFocused();
  await expect(rail.getByRole('link', { name: /^The reveal/ })).toBeVisible();
  await page.getByRole('button', { name: 'Open · 1' }).press('Enter');
  await clean(page);

  // Search reads names, and says so.
  await page.getByRole('searchbox').fill('gallery');
  await expect(page.getByTestId('search-count')).toHaveText('2 results for “gallery”.');
  await expect(page.getByRole('region', { name: 'Scenes' }).getByRole('link', { name: /Gallery A/ })).toHaveAttribute('href', `/studio/${gallery}`);
  await page.getByRole('searchbox').fill('nothing like it');
  await expect(page.getByTestId('search-count')).toContainText('only at the names');
  await clean(page);
});

test('a phone reaches sessions from More, and a deleted scene or an old chat is no dead end at 390x844', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 'sessions-phone');
  const { id, scenes: [hall, stage] } = await project(context, 'Harbour festival', ['Old hall', 'Main stage']);
  const gone = await start(context, id, hall, 'Check the sightline'), kept = await start(context, id, stage, `Long name ${'x'.repeat(80)}`);
  const chats: string[] = [];
  for (const title of ['Older chat', 'Newer chat']) chats.push(((await (await context.request.post(`/api/projects/${id}/chats`, { data: { title } })).json()) as { id: string }).id);
  await context.request.delete(`/api/scenes/${hall}`);
  await page.goto('/dashboard');
  await page.getByTestId('button-more').click();
  await page.getByRole('navigation', { name: 'More' }).getByRole('link', { name: /^All sessions/ }).click();
  await expect(page.getByTestId(`session-${kept}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open · 4' })).toBeVisible();
  await clean(page);
  for (const control of [page.getByRole('button', { name: /^Archive: Check/ }), page.getByRole('link', { name: '+ New session' }), page.getByRole('button', { name: 'Archived · 0' })])
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await expect(page.getByTestId(`session-${gone}`)).toContainText('Its scene is in Recently deleted');
  await page.getByTestId(`session-${gone}`).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Old hall' })).toBeVisible();
  await page.goBack();
  // The older of two chats opens, not the newest one.
  const read = page.waitForRequest((request) => request.url().endsWith(`/api/chats/${chats[0]}/messages`));
  await page.getByTestId(`session-${chats[0]}`).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${id}/conversations\\?chat=${chats[0]}$`));
  await read;
  // A chat made since the project's page read its list opens too, and a deleted one opens no other chat.
  const { id: late } = await (await context.request.post(`/api/projects/${id}/chats`, { data: { title: 'Late chat' } })).json() as { id: string };
  await page.goBack();
  const readLate = page.waitForRequest((request) => request.url().endsWith(`/api/chats/${late}/messages`));
  await page.getByTestId(`session-${late}`).getByRole('link').click();
  await readLate;
  await context.request.delete(`/api/chats/${late}`);
  await page.reload();
  await expect(page.getByTestId('linked-chat')).toContainText('is not in this project any more');
  await clean(page);
  await page.getByRole('button', { name: 'Open the newest chat' }).click();
  await expect(page.getByTestId('linked-chat')).toHaveCount(0);

  await page.goto('/sessions/new');
  await expect(page.getByRole('radio', { name: /Main stage/ })).toBeChecked();
  await clean(page);
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page).toHaveURL(new RegExp(`/studio/${stage}\\?session=`));
});

test("another account sees none of it, and someone else's session in an address opens nothing private", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'sessions-owner');
  const mine = await project(context, 'Private study', ['Private room']);
  const id = await start(context, mine.id, mine.scenes[0], 'Private session');
  const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  await fixtureOwner(other, 'sessions-other');
  const theirs = await other.newPage();
  await theirs.goto('/sessions');
  await expect(theirs.getByText('No open sessions.')).toBeVisible();
  await theirs.goto(`/studio/${mine.scenes[0]}?session=${id}`);
  await expect(theirs.getByRole('alert')).toBeVisible();
  await expect(theirs.locator('body')).not.toContainText('Private');
  await theirs.goto(`/sessions/new?scene=${mine.scenes[0]}`);
  await expect(theirs.getByText('A session is about a scene, and you have none yet.')).toBeVisible();
  await other.close();
});
