import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import pages from '../../policy/pages.json' with { type: 'json' };
import { fixtureOwner } from './fixture-auth';

// #1337: one automated scan of every page that no other test names. An automated
// scan finds only part of what matters; it is not a screen-reader pass.
test.use({ storageState: { cookies: [], origins: [] } });
const swept = pages.pages.filter((p) => !('test' in p));

for (const who of ['visitor', 'owner']) for (const [width, height] of [[1440, 900], [390, 844]] as const)
  test(`every ${who} page passes the automated accessibility scan at ${width} px`, async ({ page, context }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    let project = '';
    if (who === 'owner') {
      await fixtureOwner(context, 'page-accessibility');
      project = (await (await context.request.post('/api/projects', { data: { title: 'Synthetic project', category: 'stage-design', chatType: 'concept' } })).json()).id;
    }
    for (const { route, name } of swept.filter((p) => p.who === who)) {
      await test.step(name, async () => {
        await page.goto(route.replace(':id', project));
        await expect(page.locator('h1, [role="dialog"]').first()).toBeVisible();
        await expect(page.getByText(/^(Loading|Opening)\b.*…$/)).toHaveCount(0);
        expect(await page.title(), name).not.toBe('');
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect.soft(violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), name).toEqual([]);
      });
    }
  });
