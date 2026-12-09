import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { rendererInfo } from './renderer-info';
import type { Scene, SceneObjectInput } from '../../shared/scene';

let group = 0;
async function fixture(context: BrowserContext, saved = true) {
  await fixtureOwner(context, `field-studio-${group++}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Field acceptance', category: 'stage-design', chatType: 'concept' } })).json();
  const response = await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Acceptance audit scene', bounds: { width: 24, depth: 18, height: 12 } } });
  expect(response.status()).toBe(201);
  let scene = await response.json() as Scene;
  const objects: SceneObjectInput[] = ['Assembly', 'Plinth', 'Screen'].map((name, i) => ({
    id: name, name, parentId: i === 2 ? 'Assembly' : null, kind: 'box', group: 'set', role: 'platform', params: {},
    position: { x: i === 1 ? -3 : i === 2 ? 3 : 0, y: 1, z: 0 }, size: { width: 2, height: 2, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  }));
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);scene = await added.json() as Scene;
  let takeId: string | undefined;
  if (saved) {
    const take = await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Site visit take' } });
    expect(take.status()).toBe(201);takeId = (await take.json()).id;
  }
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  return { scene: await read(), read, takeId };
}
const key = async (control: Locator) => { await control.focus();await control.press('Enter'); };
const actions = (page: Page) => page.getByRole('navigation', { name: 'Field actions' });
const action = (page: Page, name: string) => actions(page).getByRole('button', { name: new RegExp(`^${name}`) });
async function close(page: Page) {
  const dialog = page.getByRole('dialog');
  await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
}

test('real opt-in Studio gives the canvas 60% of screen height and keeps primary hit areas on screen', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();const f = await fixture(context);const measurements = [];
    await page.goto(`/studio/${f.scene.id}`);
    await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
    await page.getByRole('button', { name: 'Field mode', exact: true }).tap();
    await expect(page).toHaveURL(/field=1/);
    for (const [width, height] of [[390, 844], [844, 390], [320, 568], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      const canvas = page.getByTestId('field-viewport').locator('canvas');
      await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
      // ResizeObserver follows CSS layout. An old, oversized canvas can pass a
      // height-only assertion before it shrinks, so require the actual fit too.
      await expect.poll(async () => {
        const [rendered, area] = await Promise.all([canvas.boundingBox(), page.getByTestId('field-viewport').boundingBox()]);
        return !!rendered && !!area && Math.abs(rendered.height-area.height)<1 && Math.abs(rendered.width-area.width)<1
          && rendered.y+rendered.height<=height && rendered.height/height>=.6;
      }).toBe(true);
      const box = (await canvas.boundingBox())!;
      expect(box.height / height).toBeGreaterThanOrEqual(.6);
      await expect(canvas).toBeInViewport({ ratio: 1 });
      for (const name of ['Select', 'Measure', 'Comment', 'More']) {
        const button = action(page, name), b = (await button.boundingBox())!;
        expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
        expect(b.y + b.height).toBeLessThanOrEqual(height);expect(b.x + b.width).toBeLessThanOrEqual(width);
        if (await button.isEnabled()) expect(await button.evaluate(el => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2); return !!hit && (hit===el || el.contains(hit)); })).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      measurements.push({ width, height, canvas: box, ratio: box.height/height });
      await info.attach(`field-${width}x${height}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
    expect((await f.read()).objects).toEqual(f.scene.objects);
    await info.attach('viewport-measurements', { body: JSON.stringify({ measurements, browser: browser.version(), renderer: await rendererInfo(page), device: 'Chromium emulation; no VoiceOver/TalkBack or physical-device claim' }), contentType: 'application/json' });
    await page.reload();await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    await page.getByRole('button', { name: 'Full Studio', exact: true }).tap();
    await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeFocused();
  } finally { await context.close(); }
});

test('keyboard field selection, coordinates, secondary sheets and saved-take comments use real Studio data', async ({ page, context }, info) => {
  test.setTimeout(120_000);await page.setViewportSize({ width: 390, height: 844 });await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => { (window as any).fieldPointers=0;for(const type of ['pointerdown','mousedown','touchstart'])window.addEventListener(type,()=>{(window as any).fieldPointers++;},true); });
  const f = await fixture(context);const errors: string[] = [];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${f.scene.id}`);await expect(page.getByRole('button',{name:'Field mode',exact:true})).toBeVisible();await page.locator('body').press('Shift+B');
  await expect(page.getByTestId('studio-field-mode')).toBeVisible();await expect(page.getByRole('button',{name:'Full Studio',exact:true})).toBeFocused();
  const audit = async (state: string) => {
    const result = await new AxeBuilder({ page }).analyze();
    await info.attach(`axe-${state}`,{body:JSON.stringify(result),contentType:'application/json'});
    expect(result.violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)}))).toEqual([]);
  };
  await audit('field-empty-selection');
  await page.locator('body').press('q');const chooser = page.getByRole('dialog',{name:'Choose an object'});await expect(chooser).toBeVisible();
  await audit('field-chooser');await key(chooser.getByRole('button',{name:'Screen',exact:true}));
  await expect(action(page,'Select')).toBeFocused();await expect(page.getByTestId('field-selection')).toContainText('Screen');
  await page.locator('body').press('m');const measure = page.getByRole('dialog',{name:'Measure scene distance'});await expect(measure).toBeVisible();
  for (const [label,value] of [['Point A x','0 m'],['Point A y','0 m'],['Point A z','0 m'],['Point B x','3 m'],['Point B y','4 m'],['Point B z','0 m']]) {
    const input=measure.getByLabel(label,{exact:true});await input.focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type(value);await page.keyboard.press('Tab');
  }
  await audit('field-measure');await key(measure.getByRole('button',{name:'Measure coordinates',exact:true}));
  await expect(action(page,'Measure')).toBeFocused();await expect(page.getByTestId('field-measurement')).toHaveText('Scene distance 5.0 m');
  expect((await f.read()).objects).toEqual(f.scene.objects);
  await page.locator('body').press('Shift+M');const more=page.getByRole('dialog',{name:'More tools'});await expect(more).toBeVisible();
  await audit('field-more');const x=more.getByLabel('position x',{exact:true});await x.focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type('5');await page.keyboard.press('Tab');
  await expect.poll(async()=> (await f.read()).objects.find(o=>o.id==='Screen')!.position.x).toBe(5);
  await close(page);await expect(action(page,'More')).toBeFocused();await expect(page.getByTestId('field-measurement')).toHaveCount(0);
  for(const title of ['Takes','Share for review','Export']) {
    await page.locator('body').press('Shift+M');await key(page.getByRole('dialog',{name:'More tools'}).getByRole('button',{name:new RegExp(`^${title}`)}));
    await expect(page.getByRole('dialog',{name:title,exact:true})).toBeVisible();await close(page);await expect(action(page,'More')).toBeFocused();
  }
  await page.locator('body').press('Shift+B');await expect(page.getByRole('button',{name:'Field mode',exact:true})).toBeFocused();
  await page.locator('body').press('i');await expect(page.getByLabel('Name',{exact:true})).toHaveValue('Screen');
  await page.locator('body').press('Shift+B');await expect(page.getByTestId('field-selection')).toContainText('Screen');
  await page.locator('body').press('Shift+J');const share=page.getByRole('dialog',{name:'Share for review',exact:true});await expect(share).toBeVisible();
  await expect(share.getByRole('region',{name:'Comment target'})).toContainText('Screen');await expect(share.getByTestId('share-create')).toBeEnabled();
  // Do not clone the document for axe across the disabled-to-ready paint as
  // the immutable take lookup finishes. No axe rule or target is excluded.
  await expect(share.getByTestId('share-create')).toHaveCSS('opacity','1');
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});
  await audit('field-comment-handoff');await key(share.getByTestId('share-create'));const link=share.getByLabel('Created review link');await expect(link).toHaveValue(/object=Screen/);
  // A different frozen take must not keep a previously created link visible.
  await key(share.getByTestId('share-take'));await key(page.getByRole('option',{name:/Take 1/}));
  await expect(link).toHaveCount(0);await expect(share.getByTestId('share-create')).toBeDisabled();
  await key(share.getByTestId('share-take'));await key(page.getByRole('option',{name:/Site visit take/}));
  await expect(share.getByTestId('share-create')).toBeEnabled();await key(share.getByTestId('share-create'));await expect(link).toHaveValue(/object=Screen/);
  expect(await page.evaluate(()=>(window as any).fieldPointers)).toBe(0);
  await key(share.getByRole('link',{name:'Open saved-take review'}));await expect(page.getByTestId('review-phone')).toBeVisible();
  await page.getByLabel('Your name').focus();await page.keyboard.type('Field reviewer');await key(page.getByRole('button',{name:/^Comments \(/}));
  await expect(page.getByLabel('Object to comment on')).toHaveValue('Screen');await key(page.getByRole('button',{name:'Pin comment',exact:true}));
  const comment=page.getByLabel('Comment on pinned object');await expect(comment).toBeFocused();await page.keyboard.type('Check this screen from the entrance');await page.keyboard.press('Tab');await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').locator('article')).toContainText('Check this screen from the entrance');
  const ownerReview=await (await context.request.get(`/api/scenes/${f.scene.id}/review`)).json();
  expect(ownerReview.threads).toEqual(expect.arrayContaining([expect.objectContaining({objectId:'Screen',takeId:f.takeId,body:'Check this screen from the entrance'})]));
  expect(await page.evaluate(()=>(window as any).fieldPointers)).toBe(0);expect(errors).toEqual([]);
  const invalid = new URL(page.url());invalid.searchParams.set('object','not-in-this-take');await page.goto(invalid.href);
  await key(page.getByRole('button',{name:/^Comments \(/}));await expect(page.getByLabel('Object to comment on')).toHaveValue('');await expect(page.getByRole('button',{name:'Pin comment',exact:true})).toBeDisabled();
});

test('field measurement follows imperial display and the inspector stays editable through WebGL loss',async({page,context},info)=>{
  await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const f=await fixture(context);
  await page.goto(`/studio/${f.scene.id}`);await page.getByLabel('Display units',{exact:true}).selectOption('imperial');
  await expect.poll(async()=> (await f.read()).settings['lens-arch']).toMatchObject({units:'imperial'});
  await expect(page.getByRole('button',{name:'Field mode',exact:true})).toBeEnabled();await key(page.getByRole('button',{name:'Field mode',exact:true}));
  await key(action(page,'Select'));await key(page.getByRole('button',{name:'Screen',exact:true}));await key(action(page,'Measure'));
  const measure=page.getByRole('dialog',{name:'Measure scene distance'});
  await expect(measure.getByLabel('Point A x',{exact:true})).toHaveValue(/^9' 10/);
  for(const[label,value]of[['Point A x','0 m'],['Point A y','0 m'],['Point A z','0 m'],['Point B x','3 ft'],['Point B y','4 ft'],['Point B z','0 m']]){await measure.getByLabel(label,{exact:true}).fill(value);await measure.getByLabel(label,{exact:true}).press('Tab');}
  await key(measure.getByRole('button',{name:'Measure coordinates',exact:true}));await expect(page.getByTestId('field-measurement')).toHaveText(`Scene distance 5' 0"`);
  expect((await f.read()).objects).toEqual(f.scene.objects);
  const canvas=page.getByTestId('field-viewport').locator('canvas');await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  expect(await canvas.evaluate((el:HTMLCanvasElement)=>{const gl=el.getContext('webgl2')??el.getContext('webgl');const ext=gl?.getExtension('WEBGL_lose_context');ext?.loseContext();return!!ext;})).toBe(true);
  const notice=page.getByTestId('viewport-context-lost');await expect(notice).toBeVisible();
  await page.locator('body').press('i');await expect(page.getByLabel('Name',{exact:true})).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type('Screen renamed');await page.keyboard.press('Tab');
  await expect.poll(async()=> (await f.read()).objects.find(o=>o.id==='Screen')!.name).toBe('Screen renamed');
  await close(page);await expect(action(page,'More')).toBeFocused();
  const axe=await new AxeBuilder({page}).analyze();await info.attach('axe-field-context-loss',{body:JSON.stringify(axe),contentType:'application/json'});expect(axe.violations).toEqual([]);
  await key(page.getByTestId('button-restart-viewport'));await expect(notice).toHaveCount(0);await expect(page.getByLabel('Scene viewport',{exact:true})).toBeFocused();await expect(canvas).toHaveCount(1);
  await page.locator('body').press('Shift+B');await page.getByLabel('Display units',{exact:true}).selectOption('metric');
  await expect.poll(async()=> (await f.read()).settings['lens-arch']).toMatchObject({units:'metric'});
  expect((await f.read()).objects.map(o=>({...o,name:o.id}))).toEqual(f.scene.objects);
});

test('touch Plan picking mirrors selection and measures actual points without editing geometry',async({browser},info)=>{
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
  try {
    const page=await context.newPage();const f=await fixture(context);await page.goto(`/studio/${f.scene.id}?field=1`);
    await action(page,'More').tap();await page.getByLabel('Field view').selectOption('plan');await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).tap();await expect(action(page,'More')).toBeFocused();
    const canvas=page.getByTestId('field-viewport').locator('canvas');await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
    const box=(await canvas.boundingBox())!,px=box.height/(24*1.3);
    await canvas.tap({position:{x:box.width/2+3*px,y:box.height/2}});await expect(page.getByTestId('field-selection')).toContainText('Screen');
    await action(page,'Measure').tap();await page.getByRole('button',{name:'Pick in viewport',exact:true}).tap();
    for(const[x,z]of[[-6,6],[-3,10]])await canvas.tap({position:{x:box.width/2+x*px,y:box.height/2+z*px}});
    await expect(page.getByTestId('field-measurement')).toHaveText('Scene distance 5.0 m');expect((await f.read()).objects).toEqual(f.scene.objects);
    await action(page,'Select').tap();await expect(page.getByRole('button',{name:'Screen',exact:true})).toHaveAttribute('aria-pressed','true');await close(page);
    expect((await canvas.boundingBox())!.height/844).toBeGreaterThanOrEqual(.6);
    await info.attach('touch-environment',{body:JSON.stringify({browser:browser.version(),renderer:await rendererInfo(page),physicalDevice:'NOT RUN',spokenVoiceOver:'NOT RUN',spokenTalkBack:'NOT RUN'}),contentType:'application/json'});
  }finally{await context.close();}
});

test('unsaved or missing comment targets fail closed, and DOM generation-state names stay intact (not spoken AT)',async({page,context})=>{
  test.setTimeout(120_000);await page.setViewportSize({width:390,height:844});const f=await fixture(context,false);
  await page.route(`**/api/scenes/${f.scene.id}/dress/jobs`,route=>route.fulfill({json:{creditsSpent:0,jobs:[
    {id:'running',objectId:'Screen',kind:'object',status:'running',progress:42,supersededBy:null},
    {id:'failed',objectId:'Plinth',kind:'object',status:'failed',progress:0,error:'Fixture failure',supersededBy:null},
    {id:'ready',objectId:'Assembly',kind:'object',status:'succeeded',progress:100,assetKey:'fixture-candidate.glb',supersededBy:null},
  ]}}));
  await page.goto(`/studio/${f.scene.id}?field=1`);await key(action(page,'Select'));const chooser=page.getByRole('dialog',{name:'Choose an object'});
  await expect(chooser.getByRole('button',{name:'Screen · generating 42%',exact:true})).toBeVisible();await expect(chooser.getByRole('button',{name:'Plinth · failed',exact:true})).toBeVisible();await expect(chooser.getByRole('button',{name:'Assembly · candidates ready',exact:true})).toBeVisible();
  await key(chooser.getByRole('button',{name:'Screen · generating 42%',exact:true}));await key(action(page,'Comment'));
  const share=page.getByRole('dialog',{name:'Share for review'});await expect(share.getByTestId('share-create')).toBeDisabled();await expect(share.getByRole('region',{name:'Comment target'})).toContainText('not available');
  await close(page);await expect(action(page,'Comment')).toBeFocused();expect((await f.read()).objects).toEqual(f.scene.objects);
});
