import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { brief as briefInSheet, projectPicker, sheet } from './new-scene';
import { briefDestinationKnown, openBrief } from './brief-destination';

// #134: the keyboard brief path must survive backing out. The New scene sheet
// opens from ⌘/Ctrl+Enter in the Brief, not from a trigger button, so closing
// it has to hand focus back to the Brief with the typed text intact.
for (const width of [1280, 390]) {
  test(`closing the New scene sheet returns focus to the Brief at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, `brief-sheet-focus-${width}`);
    await page.goto('/dashboard');
    await briefDestinationKnown(page);
    const brief = page.getByRole('textbox', { name: 'Brief' });
    const dialog = sheet(page);
    const text = 'Pavilion entry hall with a plinth for a sculpture and one low bench';
    await brief.focus();
    await page.keyboard.type(text);

    // Escape from inside the sheet.
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(dialog).toBeVisible();
    // Act once the sheet has taken focus, as a person would.
    await expect.poll(() => dialog.evaluate(d => d.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(brief).toBeFocused();
    await expect(brief).toHaveValue(text);

    // The sheet's own Close button, reached and pressed by keyboard.
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(brief).toBeFocused();
    await expect(brief).toHaveValue(text);

    // Typing continues in the same field without another Tab.
    await page.keyboard.type(' and two benches');
    await expect(brief).toHaveValue(`${text} and two benches`);
  });
}

// #134: Escape while a reference upload is still in flight, then re-entry
// with a different project. The reopened sheet belongs to the new project
// only: no stale upload status or reference, and the late upload response
// does not attach to it. Focus returns to the Brief both times.
test('Escape during an in-flight upload, then re-entry with another project, shows only the new project', async ({ page, context }) => {
  await fixtureOwner(context, 'brief-sheet-upload');
  const project = async (title: string) => (await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json()).id as string;
  const first = await project('Synthetic project A'), second = await project('Synthetic project B');
  await page.goto('/dashboard');
  await openBrief(page);
  const region = page.getByRole('region', { name: 'Brief' });
  const brief = region.getByRole('textbox', { name: 'Brief' });
  const dialog = sheet(page), sheetProject = projectPicker(page);
  const text = 'Pavilion entry hall with a plinth for a sculpture and one low bench';
  const inSheet = () => expect.poll(() => dialog.evaluate(d => d.contains(document.activeElement))).toBe(true);
  await region.getByRole('combobox', { name: 'Project' }).selectOption(first);
  await brief.focus();
  await page.keyboard.type(text); // long enough to open the sheet (#836); the model is unavailable here
  await page.keyboard.press('ControlOrMeta+Enter');
  await briefInSheet(page);
  await expect(sheetProject).toHaveValue(first);

  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let uploads = 0;
  await page.route('**/api/assets', async route => { uploads++; await held; await route.continue(); });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('synthetic in-flight reference')]);
  await dialog.locator('input[type=file]').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png });
  await expect(dialog.getByRole('status').filter({ hasText: 'Uploading images…' })).toBeVisible();
  await inSheet();
  await page.keyboard.press('Escape');
  // The picture on its way would be lost, so closing asks first.
  const ask = page.getByRole('alertdialog', { name: 'This would be lost' });
  await expect(ask).toContainText('What is still uploading.');
  await ask.getByRole('button', { name: 'Close anyway' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(brief).toBeFocused();

  await region.getByRole('combobox', { name: 'Project' }).selectOption(second);
  await brief.focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await briefInSheet(page);
  await expect(sheetProject).toHaveValue(second);
  await expect(dialog.getByText('Uploading images…')).toHaveCount(0);
  await expect(dialog.getByText('Reference images · 0/6')).toBeVisible();
  await expect(dialog.locator('input[type=file]')).toBeEnabled();
  release();
  await expect.poll(() => uploads).toBe(1);
  await page.waitForLoadState('networkidle');
  await expect(dialog.getByText('Reference images · 0/6')).toBeVisible();
  await expect(sheetProject).toHaveValue(second);
  await inSheet();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(brief).toBeFocused();
  await expect(brief).toHaveValue(text);
});
