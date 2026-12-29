import AxeBuilder from '@axe-core/playwright';
import { expect, test, type CDPSession, type Page } from '@playwright/test';
test.use({ channel: 'chromium', isMobile: true, hasTouch: true, deviceScaleFactor: 2, screenshot: 'off', trace: 'off' });
async function nativeHits(page: Page, cdp: CDPSession, selector: string) {
  const ids = await page.locator(selector).evaluateAll(els => els.filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).pointerEvents !== 'none'
      && getComputedStyle(el).clip !== 'rect(0px, 0px, 0px, 0px)' && !el.matches(':disabled,[aria-disabled="true"]') && !el.querySelector('button,a[href],input,textarea,select,[role="slider"]');
  }).map((el, i) => { el.setAttribute('data-s08-hit', String(i)); return String(i); }));
  await page.evaluate(() => {
    (window as any).hitEvents = [];
    document.addEventListener('pointerdown', e => (window as any).hitEvents.push({
      id: (e.target as Element).closest('[data-s08-hit]')?.getAttribute('data-s08-hit'), trusted: e.isTrusted,
      type: (e as PointerEvent).pointerType,
    }), true);
  });
  let count = 0;
  const small = [];
  for (const id of ids) {
    const control = page.locator(`[data-s08-hit="${id}"]`);
    await control.scrollIntoViewIfNeeded();
    const box = (await control.boundingBox())!;
    if (Math.min(box.width, box.height) < 24) small.push({ id: await control.getAttribute('data-testid'), width: box.width, height: box.height });
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    for (const [px, py] of [[x, y], [box.x + 2, y], [box.x + box.width - 2, y], [x, box.y + 2], [x, box.y + box.height - 2]]) {
      const hit = await control.evaluate((el, [x, y]) => ({ matches: el.contains(document.elementFromPoint(x, y)), id: el.getAttribute('data-testid'), tag: el.tagName, actualTag: document.elementFromPoint(x, y)?.tagName, rects: Array.from(el.getClientRects(), r => [r.x,r.y,r.width,r.height]) }), [px, py]);
      if (!hit.matches) console.log('Hit miss', JSON.stringify({ ...hit, point: [px,py] }));
      expect(hit.matches).toBe(true);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: px, y: py, id: 0, force: .5 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      count++;
      expect(await page.evaluate(() => (window as any).hitEvents.at(-1))).toEqual({ id, trusted: true, type: 'touch' });
    }
  }
  return { controls: ids.length, points: count, small };
}


for (const [width,height] of [[320,844],[390,844],[844,390]]) {
  test('Landing controls have reachable hit surfaces at '+width+'x'+height,async({page,context})=>{
    await page.setViewportSize({width,height});
    // Authored prices: a plan without one has no link to measure (#132).
    await page.route('**/api/stripe/products',route=>route.fulfill({json:{data:['studio','production'].map(tier=>({
      id:`fixture-${tier}`,name:tier,description:null,active:true,metadata:{tier},
      prices:[{id:`fixture-price-${tier}`,unit_amount:1200,currency:'usd',active:true,lookup_key:tier,recurring:{interval:'month'}}],
    }))}}));
    await page.goto('/');
    await expect(page.getByRole('group',{name:'Choose image'}).getByRole('button').first()).toBeVisible();
    // The plan links render only once GET /api/stripe/products settles (success or
    // error); until then #plans shows skeletons with aria-busy=true. Count after it.
    await expect(page.locator('#plans')).toHaveAttribute('aria-busy','false');
    await expect(page.locator('#plans a[href^="/login?next=checkout&tier="]')).toHaveCount(1);
    await expect(page.locator('#plans a[href="/login"]')).toHaveCount(1);
    const header=page.getByRole('banner');
    for(const link of await header.getByRole('link').all()){
      if(!await link.isVisible())continue;
      const r=(await link.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x+r.width).toBeLessThanOrEqual(width);
    }
    const cdp=await context.newCDPSession(page);
    const hits=await nativeHits(page,cdp,'a[href],button');
    // One fewer than before Production closed: its card has no link.
    expect(hits.controls).toBeGreaterThanOrEqual(18);
    console.log('Landing native hit coverage',{width,height,controls:hits.controls,points:hits.points});
    expect((await new AxeBuilder({page}).withRules(['target-size']).analyze()).violations).toEqual([]);
  });
}
