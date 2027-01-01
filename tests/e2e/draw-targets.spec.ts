import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Locator, type CDPSession } from '@playwright/test';
test.use({ channel: 'chromium', isMobile: true, hasTouch: true, deviceScaleFactor: 2, screenshot: 'off', trace: 'off' });

async function hit(page: Page, cdp: CDPSession, control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const box = (await control.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await control.evaluate(el => {
    (window as any).targetHits = [];
    el.addEventListener('pointerdown', e => (window as any).targetHits.push({ trusted: e.isTrusted, type: (e as PointerEvent).pointerType }));
  });
  for (const [px, py] of [[x,y],[box.x+2,y],[box.x+box.width-2,y],[x,box.y+2],[x,box.y+box.height-2]]) {
    expect(await control.evaluate((el,[x,y]) => el.contains(document.elementFromPoint(x,y)),[px,py])).toBe(true);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:px,y:py,id:0,force:.5}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  }
  expect(await page.evaluate(() => (window as any).targetHits)).toEqual(Array.from({length:5},()=>({trusted:true,type:'touch'})));
}
for (const [width,height] of [[320,844],[390,844],[844,390]]) {
  test('Draw keeps reachable targets at '+width+'x'+height, async ({page,context}) => {
    await page.setViewportSize({width,height});
    await page.route('**/api/**', route => {
      const {pathname:p,searchParams}=new URL(route.request().url());
      if(route.request().method()!=='GET') throw new Error('No API writes in Draw target fixture');
      return route.fulfill({json:p==='/api/auth/user'?{id:'draw-target',firstName:'Fixture',email:'fixture@example.test'}
        // A list asked for by the page answers with an empty page, as the server does.
        :searchParams.has('limit')?{items:[],next:null,total:0,formats:[]}:[]});
    });
    // The board is part of New scene now (#155): the old address opens it there, over the brief.
    await page.goto('/draw');
    const canvas=page.getByTestId('canvas-drawing');
    await expect(canvas).toBeVisible();
    // It slides in, and a stroke begun while it still moves is cancelled: draw once it is at rest.
    await expect.poll(()=>page.getByTestId('brief-sketch').evaluate(el=>el.getAnimations({subtree:true}).every(a=>a.playState==='finished'))).toBe(true);
    const b=(await canvas.boundingBox())!;
    await page.mouse.move(b.x+b.width*.2,b.y+b.height*.2);
    await page.mouse.down(); await page.mouse.move(b.x+b.width*.8,b.y+b.height*.8,{steps:8}); await page.mouse.up();
    await expect(page.getByTestId('button-use-sketch')).toBeEnabled();
    const cdp=await context.newCDPSession(page), rail=page.getByTestId('draw-tool-rail');
    const buttons=rail.getByRole('button');
    expect(await buttons.count()).toBe(12);
    for(const button of await buttons.all()){
      await button.scrollIntoViewIfNeeded();
      const r=(await button.boundingBox())!;
      expect(Math.min(r.width,r.height)).toBeGreaterThanOrEqual(24);
      if(await button.isEnabled()) await hit(page,cdp,button);
    }
    if(await rail.evaluate(el=>el.scrollHeight>el.clientHeight)){
      await buttons.first().scrollIntoViewIfNeeded();
      const r=(await rail.boundingBox())!, before=await rail.evaluate(el=>el.scrollTop);
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:r.x+r.width/2,y:r.y+r.height-24,id:0}]});
      for(let i=1;i<=6;i++){
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:r.x+r.width/2,y:r.y+r.height-24-i*16,id:0}]});
        await page.evaluate(()=>new Promise(requestAnimationFrame));
      }
      await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
      expect(await rail.evaluate(el=>el.scrollTop)).toBeGreaterThan(before);
    }
    for(const id of ['button-cancel-sketch','button-use-sketch']) await hit(page,cdp,page.getByTestId(id));
    await page.getByTestId('button-color-picker').tap();
    const colours=page.locator('button[data-testid^="button-color-"]:not([data-testid="button-color-picker"])');
    expect(await colours.count()).toBe(10);
    await colours.first().tap({ trial: true });
    for(const button of await colours.all()){
      const r=(await button.boundingBox())!;
      expect(Math.min(r.width,r.height)).toBeGreaterThanOrEqual(24);
      await hit(page,cdp,button);
    }
    await page.keyboard.press('Escape');
    await page.getByTestId('button-stroke-width').tap();
    await hit(page,cdp,page.getByRole('slider'));
    expect((await new AxeBuilder({page}).withRules(['target-size']).analyze()).violations).toEqual([]);
    await page.keyboard.press('Escape');
    await page.getByTestId('button-undo').tap();
    await expect(page.getByTestId('button-use-sketch')).toBeDisabled();
    await hit(page,cdp,page.getByTestId('button-redo'));
    await page.getByTestId('button-redo').tap();
    await expect(page.getByTestId('button-use-sketch')).toBeEnabled();
    expect((await new AxeBuilder({page}).withRules(['target-size']).analyze()).violations).toEqual([]);
  });
}
