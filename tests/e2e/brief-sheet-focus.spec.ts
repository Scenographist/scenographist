import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #134: the keyboard brief path must survive backing out. The New scene sheet
// opens from ⌘/Ctrl+Enter in the Brief, not from a trigger button, so closing
// it has to hand focus back to the Brief with the typed text intact.
for (const width of [1280, 390]) {
  test(`closing the New scene sheet returns focus to the Brief at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, `brief-sheet-focus-${width}`);
    await page.goto('/dashboard');
    const brief = page.getByRole('textbox', { name: 'Brief' });
    const dialog = page.getByRole('dialog', { name: 'New scene' });
    const text = 'Pavilion entry hall with a plinth for a sculpture';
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
