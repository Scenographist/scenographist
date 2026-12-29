import { expect, test, type APIResponse } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { toAdvanced } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

// #1147: equipment is not tied to one kind of scene, and what is placed is still there after a reload.
for (const [discipline, wanted] of [['stage', ['Camera', 'LED wall (curved)', 'Projector', 'Line array', 'LED screen']], ['film', ['Hung light', 'Loudspeaker']]] as const)
  test(`a ${discipline} scene takes equipment of every trade`, async ({ page, context }, testInfo) => {
    test.setTimeout(90_000);
    await fixtureOwner(context, `equipment-${discipline}`);
    const api = context.request;
    const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Equipment', category: 'stage-design', chatType: 'concept' } }), 201);
    const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Equipment', discipline, bounds: { width: 16, depth: 14, height: 8 } } }), 201);
    const read = () => api.get(`/api/scenes/${scene.id}`).then((reply) => payload<Scene>(reply));
    await page.goto(`/studio/${scene.id}`);
    await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
    await toAdvanced(page);
    const palette = page.getByTestId('equipment-palette');
    await palette.getByText('Production equipment').click();
    for (const [i, label] of wanted.entries()) {
      await palette.getByRole('button', { name: `Add ${label}`, exact: true }).press('Enter');
      await expect.poll(async () => (await read()).revision).toBe(scene.revision + i + 1);
    }
    const kinds = (await read()).objects.map((o) => o.kind).sort();
    expect(kinds).toEqual(discipline === 'stage' ? ['camera', 'led_screen', 'led_wall', 'loudspeaker', 'projector'] : ['fixture', 'lighting_position', 'loudspeaker']);
    // The last piece is selected, so its own settings are open.
    await expect(page.getByTestId(discipline === 'stage' ? 'led_screen-inspector' : 'loudspeaker-inspector')).toBeVisible();
    await page.reload();
    await expect(page.getByText(discipline === 'stage' ? 'Projector 1' : 'Loudspeaker 1', { exact: true }).first()).toBeVisible();
    await testInfo.attach(`${discipline}.png`, { body: await page.screenshot(), contentType: 'image/png' });
  });
