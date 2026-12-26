import AxeBuilder from '@axe-core/playwright';
import { expertWorkspace } from './expert-workspace';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { rendererInfo } from './renderer-info';
import { checkedScene } from './scene-read';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// Frames are being drawn: the viewport's own frame count over the last 0.75 s.
// Field shows no frame rate (#156), so it is read from the element.
const drawing = (page: Page) => expect(page.getByLabel('Scene viewport').first()).toHaveAttribute('data-render-stats', /^[1-9]\d* fps/);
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
  const read = async () => checkedScene(await api.get(`/api/scenes/${scene.id}`), scene.id);
  return { scene: await read(), read, takeId };
}

// #459: four injected responses for the read helper. No browser, no server:
// the three refusals fail in the helper, each at its own check, and the altered
// scene passes the helper and fails at the same comparison the cases use.
test('the scene read helper names a 401, a 429 and a wrong scene, and leaves an altered scene to the comparison', async () => {
  const object = { id: 'Screen', name: 'Screen', position: { x: 3, y: 1, z: 0 } };
  const baseline = { id: 'scene-synthetic', revision: 4, objects: [object] };
  const secret = 'SYNTHETIC-CREDENTIAL', marker = 'SYNTHETIC-BODY-MARKER';
  const injected = (status: number, body: unknown, contentType = 'application/json; charset=utf-8') => ({
    status: () => status,
    headers: () => ({ 'content-type': contentType, 'set-cookie': `session=${secret}` }),
    json: async () => { if (typeof body === 'string') throw new SyntaxError(`Unexpected token in ${body}`); return body; },
  });
  const failure = async (response: ReturnType<typeof injected>) => {
    const error = await checkedScene(response, baseline.id).then(() => null, (e: Error) => e);
    expect(error, 'the injected response must be refused by the helper').not.toBeNull();
    expect(error!.message.toLowerCase()).not.toContain(secret.toLowerCase());
    expect(error!.message).not.toContain(marker);
    expect(error!.stack ?? '').not.toContain(marker);
    return error!.message;
  };
  expect(await failure(injected(401, { error: marker }))).toBe('scene read failed: unauthorized (HTTP 401)');
  expect(await failure(injected(429, { error: marker }))).toBe('scene read failed: rate limited (HTTP 429)');
  expect(await failure(injected(200, { ...baseline, id: `other-${marker}` }))).toBe('scene read failed: wrong scene (the response is for a different scene id)');
  // The neighbouring categories, so that none of them can pass as another.
  expect(await failure(injected(503, { error: marker }))).toBe('scene read failed: unexpected status (HTTP 503)');
  expect(await failure(injected(200, `<html>${marker}</html>`, 'text/html; charset=utf-8'))).toBe('scene read failed: not JSON (an HTML response)');
  // The content type is a header value too: it is classified, never echoed.
  expect(await failure(injected(200, marker, `text/${secret.toLowerCase()}`))).toBe('scene read failed: not JSON (another content type)');
  expect(await failure(injected(200, marker, ''))).toBe('scene read failed: not JSON (no content type)');
  expect(await failure(injected(200, marker))).toBe('scene read failed: undecodable JSON');
  expect(await failure(injected(200, [marker]))).toBe('scene read failed: not a scene (the response is not an object)');
  expect(await failure(injected(200, { id: baseline.id, error: marker }))).toBe('scene read failed: objects missing (objects is undefined, not an array)');
  expect(await failure(injected(200, { id: baseline.id, objects: { [marker]: 1 } }))).toBe('scene read failed: objects missing (objects is object, not an array)');

  // A valid response reaches the comparison and passes it.
  expect((await checkedScene(injected(200, structuredClone(baseline)), baseline.id)).objects).toEqual(baseline.objects);
  // A valid but altered scene is not the helper's business: the comparison fails.
  const altered = await checkedScene(injected(200, { ...baseline, objects: [{ ...object, position: { ...object.position, x: 5 } }] }), baseline.id);
  let compared = '';
  try { expect(altered.objects).toEqual(baseline.objects); } catch (error) { compared = (error as Error).message; }
  expect(compared).toContain('toEqual');
  expect(compared).not.toContain('scene read failed');
});

// #459: the cases only benefit if `fixture().read` goes through the helper.
// The real fixture runs against the local server; afterwards its scene reads
// are answered with an injected refusal, which `read` must report by category.
test('the fixture read refuses an injected 401 instead of returning it as a scene', async ({ browser }) => {
  const context = await expertWorkspace(await browser.newContext());
  const marker = 'SYNTHETIC-BODY-MARKER';
  let refuse = false, intercepted = 0;
  const request = new Proxy(context.request, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (property === 'get') return async (url: string, ...rest: unknown[]) => {
        const real = await target.get(url, ...rest as []);
        if (!refuse || !/^\/api\/scenes\/[^/]+$/.test(url)) return real;
        intercepted += 1;
        return { status: () => 401, headers: () => ({ 'content-type': 'application/json' }), json: async () => ({ error: marker }) };
      };
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const wrapped = new Proxy(context, {
    get(target, property) {
      if (property === 'request') return request;
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const { scene, read } = await fixture(wrapped, false);
  // A valid response still reaches the comparison the cases make.
  expect((await read()).objects).toEqual(scene.objects);
  refuse = true;
  const error = await read().then(() => null, (e: Error) => e);
  expect(intercepted).toBe(1);
  expect(error, 'read() must not hand a refused response to the comparison').not.toBeNull();
  expect(error!.message).toBe('scene read failed: unauthorized (HTTP 401)');
  expect(error!.message).not.toContain(marker);
  await context.close();
});
const key = async (control: Locator) => { await control.focus();await control.press('Enter'); };
const actions = (page: Page) => page.getByRole('navigation', { name: 'Field actions' });
const action = (page: Page, name: string) => actions(page).getByRole('button', { name: new RegExp(`^${name}`) });
// Radix registers a new sheet as the top dismissable layer in a follow-up
// render. An Escape in the frame after focus lands can be ignored (3 of 150
// immediate presses, on main too), so wait two frames first. Not a retry.
const settle = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
// Field's Note sheet (#156) posts a draft through the existing saved-take review.
async function postToReview(page: Page, how: 'key' | 'tap') {
  const note = action(page, 'Note');
  if (how === 'key') await key(note); else await note.tap();
  const sheet = page.getByRole('dialog', { name: /^Note on / });await expect(sheet).toBeVisible();
  const post = sheet.getByRole('button', { name: /^Post to review/ });
  if (how === 'key') await key(post); else await post.tap();
}
async function close(page: Page) {
  const dialog = page.getByRole('dialog');
  await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await settle(page);await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
}

test('real opt-in Studio gives the canvas 60% of screen height and keeps primary hit areas on screen', async ({ browser }, info) => {
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();const f = await fixture(context);const measurements = [];
    await page.goto(`/studio/${f.scene.id}`);
    await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
    await page.getByRole('button', { name: 'Field mode', exact: true }).tap();
    await expect(page).toHaveURL(/field=1/);
    for (const [width, height] of [[390, 844], [844, 390], [320, 568], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      const canvas = page.getByTestId('field-viewport').locator('canvas');
      await drawing(page);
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
      for (const name of ['Select', 'Measure', 'Note', 'More']) {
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
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).tap();
    await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeFocused();
  } finally { await context.close(); }
});

test('keyboard field selection, coordinates, secondary sheets and saved-take comments use real Studio data', async ({ page, context }, info) => {
  test.setTimeout(120_000);await page.setViewportSize({ width: 390, height: 844 });await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => { (window as any).fieldPointers=0;for(const type of ['pointerdown','mousedown','touchstart'])window.addEventListener(type,()=>{(window as any).fieldPointers++;},true); });
  const f = await fixture(context);const errors: string[] = [];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${f.scene.id}`);await expect(page.getByRole('button',{name:'Field mode',exact:true})).toBeVisible();await page.locator('body').press('Shift+B');
  await expect(page.getByTestId('studio-field-mode')).toBeVisible();await expect(page.getByRole('button',{name:'Back to Studio',exact:true})).toBeFocused();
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
  await expect(action(page,'Measure')).toBeFocused();await expect(page.getByTestId('field-measurement')).toHaveText('Scene distance 5.00 m');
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
  const canvas=page.getByTestId('field-viewport').locator('canvas');await drawing(page);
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
  const context=await expertWorkspace(await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'}));
  try {
    const page=await context.newPage();const f=await fixture(context);await page.goto(`/studio/${f.scene.id}?field=1`);
    // One canvas with a Plan/3D switch on it (#156), in place of the view menu in More.
    const plan=page.getByRole('group',{name:'Field view'}).getByRole('button',{name:'Plan',exact:true});await plan.tap();await expect(plan).toHaveAttribute('aria-pressed','true');
    const canvas=page.getByTestId('field-viewport').locator('canvas');await drawing(page);
    const box=(await canvas.boundingBox())!,px=box.height/(24*1.3);
    await canvas.tap({position:{x:box.width/2+3*px,y:box.height/2}});await expect(page.getByTestId('field-selection')).toContainText('Screen');
    await action(page,'Measure').tap();await page.getByRole('button',{name:'Pick in viewport',exact:true}).tap();
    for(const[x,z]of[[-6,6],[-3,10]])await canvas.tap({position:{x:box.width/2+x*px,y:box.height/2+z*px}});
    await expect(page.getByTestId('field-measurement')).toHaveText('Scene distance 5.00 m');expect((await f.read()).objects).toEqual(f.scene.objects);
    await action(page,'Select').tap();await expect(page.getByRole('button',{name:'Screen',exact:true})).toHaveAttribute('aria-pressed','true');await close(page);
    // The canvas takes the room the sheet gave back one frame after the sheet is gone.
    await expect.poll(async()=>(await canvas.boundingBox())!.height/844).toBeGreaterThanOrEqual(.6);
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
  await key(chooser.getByRole('button',{name:'Screen · generating 42%',exact:true}));await postToReview(page,'key');
  const share=page.getByRole('dialog',{name:'Share for review'});await expect(share.getByTestId('share-create')).toBeDisabled();await expect(share.getByRole('region',{name:'Comment target'})).toContainText('not available');
  await close(page);await expect(action(page,'Note')).toBeFocused();expect((await f.read()).objects).toEqual(f.scene.objects);
});

// Session 09 extension (#156): the secondary sheet across rotation, large text,
// and the full Studio round trip. Chromium emulation only; no spoken AT claim.
const tris = async (page: Page) => Number((await page.locator('[aria-label="Scene viewport"][data-render-stats*=" tris"]').first().getAttribute('data-render-stats'))?.match(/([\d,]+) tris/)?.[1].replaceAll(',', '') ?? -1);
async function fits(page: Page, width: number, height: number, minimum = .6) {
  const canvas = page.getByTestId('field-viewport').locator('canvas');
  await expect.poll(async () => {
    const [rendered, area] = await Promise.all([canvas.boundingBox(), page.getByTestId('field-viewport').boundingBox()]);
    return !!rendered && !!area && Math.abs(rendered.height-area.height)<1 && Math.abs(rendered.width-area.width)<1
      && rendered.y+rendered.height<=height && rendered.x+rendered.width<=width && rendered.height/height>=minimum;
  }).toBe(true);
  return (await canvas.boundingBox())!;
}
const noAxeViolations = async (page: Page, info: Parameters<Parameters<typeof test>[2]>[1], state: string) => {
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${state}`, { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))).toEqual([]);
};

for (const input of ['touch', 'keyboard'] as const) test(`${input}: More stays open with the selection and an uncommitted inspector draft across 390×844 → 844×390 → 390×844; Escape returns focus`, async ({ browser }, info) => {
  test.setTimeout(120_000);
  const touch = input === 'touch';
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();const f = await fixture(context);const errors: string[] = [];page.on('pageerror', e => errors.push(e.message));
    const press = async (control: Locator) => touch ? await control.tap() : await key(control);
    await page.goto(`/studio/${f.scene.id}`);
    const entry = page.getByRole('button', { name: 'Field mode', exact: true });await expect(entry).toBeEnabled();
    if (touch) await entry.tap(); else await page.locator('body').press('Shift+B');
    await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    if (touch) await action(page, 'Select').tap(); else await page.locator('body').press('q');
    await press(page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Screen', exact: true }));
    await expect(action(page, 'Select')).toBeFocused();await expect(page.getByTestId('field-selection')).toContainText('Screen');
    if (touch) await action(page, 'More').tap(); else await page.locator('body').press('Shift+M');
    const more = page.getByRole('dialog', { name: 'More tools' });await expect(more).toBeVisible();
    // Reduced motion: the sheet has no running animation longer than a frame.
    expect(await more.evaluate(el => el.getAnimations({ subtree: true }).every(a => Number(a.effect?.getComputedTiming().duration ?? 0) <= 1))).toBe(true);
    const x = more.getByLabel('position x', { exact: true });
    if (touch) await x.tap(); else await x.focus();
    await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type('4');
    const revision = (await f.read()).revision;
    const record = [];
    for (const [width, height] of [[844, 390], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await expect(more).toBeVisible();await expect(x).toBeFocused();await expect(x).toHaveValue('4');await expect(x).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId('field-selection')).toContainText('Screen');
      const sheet = (await more.boundingBox())!;
      expect(sheet.x).toBeGreaterThanOrEqual(0);expect(sheet.x + sheet.width).toBeLessThanOrEqual(width + .5);expect(sheet.y + sheet.height).toBeLessThanOrEqual(height + .5);
      const close = more.getByRole('button', { name: 'Close', exact: true });await expect(close).toBeInViewport({ ratio: 1 });
      const c = (await close.boundingBox())!;expect(Math.min(c.width, c.height)).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await noAxeViolations(page, info, `${input}-more-open-${width}x${height}`);
      record.push({ width, height, sheet });
    }
    // The draft was not committed by the resize; Tab commits it to the real scene.
    expect((await f.read()).revision).toBe(revision);
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await f.read()).objects.find(o => o.id === 'Screen')!.position.x).toBe(4);
    if (touch) await more.getByRole('button', { name: 'Close', exact: true }).tap();
    else { await expect.poll(() => more.evaluate(el => el.contains(document.activeElement))).toBe(true);await settle(page);await page.keyboard.press('Escape'); }
    await expect(more).toHaveCount(0);await expect(action(page, 'More')).toBeFocused();
    await expect(page.getByTestId('field-selection')).toContainText('Screen');
    const box = await fits(page, 390, 844);
    // Landscape keeps every primary action and its keyboard equivalent; each
    // sheet closes back to the control that opened it.
    await page.setViewportSize({ width: 844, height: 390 });const landscape = await fits(page, 844, 390);
    for (const [name, shortcut, title] of [['Select', 'q', 'Choose an object'], ['Measure', 'm', 'Measure scene distance'], ['More', 'Shift+M', 'More tools']] as const) {
      if (touch) await action(page, name).tap(); else await page.locator('body').press(shortcut);
      const dialog = page.getByRole('dialog', { name: title });await expect(dialog).toBeVisible();
      if (touch) await dialog.getByRole('button', { name: 'Close', exact: true }).tap(); else await close(page);
      await expect(dialog).toHaveCount(0);await expect(action(page, name)).toBeFocused();
    }
    await expect(page.getByTestId('field-selection')).toContainText('Screen');
    await page.setViewportSize({ width: 390, height: 844 });await fits(page, 390, 844);
    const screen = (await f.read()).objects.find(o => o.id === 'Screen')!;
    expect((await f.read()).objects.map(o => o.id === 'Screen' ? { ...o, position: { ...o.position, x: 3 } } : o)).toEqual(f.scene.objects);
    expect(screen.position.x).toBe(4);expect(errors).toEqual([]);
    await info.attach(`${input}-rotation`, { body: JSON.stringify({ record, portraitCanvas: box, landscapeCanvas: landscape, browser: browser.version(), device: 'Chromium emulation; no physical device or spoken AT' }), contentType: 'application/json' });
  } finally { await context.close(); }
});

test('enlarged text in 844×390 keeps the field canvas at least half the field width and every action reachable', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();const f = await fixture(context);
    // Text-only enlargement as a browser's font-size preference applies it (rem),
    // not page zoom. 200% is the WCAG 1.4.4 resize-text level.
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '200%'; }));
    await page.goto(`/studio/${f.scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    const record = [];
    for (const [width, height] of [[390, 844], [844, 390], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await drawing(page);
      const canvas = page.getByTestId('field-viewport').locator('canvas'), field = page.getByTestId('studio-field-mode');
      await expect.poll(async () => {
        const [rendered, area, section] = await Promise.all([canvas.boundingBox(), page.getByTestId('field-viewport').boundingBox(), field.boundingBox()]);
        // Height is not compared: Viewport keeps its own 160 px minimum.
        return !!rendered && !!area && !!section && Math.abs(rendered.width-area.width)<1
          && area.height > 0 && rendered.width >= section.width/2 - 1;
      }).toBe(true);
      expect(await field.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      for (const name of ['Select', 'Measure', 'Note', 'More']) {
        const button = action(page, name);await button.scrollIntoViewIfNeeded();await expect(button).toBeInViewport({ ratio: 1 });
        const b = (await button.boundingBox())!;expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
        expect(await button.evaluate(el => { const content = [...el.childNodes].reduce((w, n) => { const r = document.createRange();r.selectNodeContents(n);return Math.max(w, r.getBoundingClientRect().width); }, 0);return content <= el.clientWidth + 1; })).toBe(true);
        if (await button.isEnabled()) expect(await button.evaluate(el => { const r = el.getBoundingClientRect();const hit = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2);return !!hit && (hit === el || el.contains(hit)); })).toBe(true);
      }
      await noAxeViolations(page, info, `large-text-${width}x${height}`);
      record.push({ width, height, canvas: await canvas.boundingBox(), field: await field.boundingBox() });
      await info.attach(`large-text-${width}x${height}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
    await action(page, 'More').tap();const more = page.getByRole('dialog', { name: 'More tools' });await expect(more).toBeVisible();
    await more.getByRole('button', { name: 'Close', exact: true }).tap();await expect(action(page, 'More')).toBeFocused();
    expect((await f.read()).objects).toEqual(f.scene.objects);
    await info.attach('large-text-measurements', { body: JSON.stringify({ record, note: 'App shell header/sidebar overflow at 200% is outside field mode and not asserted here' }), contentType: 'application/json' });
  } finally { await context.close(); }
});

test('field ↔ full Studio round trip keeps the selection, and the free viewport regains its transform controls', async ({ page, context }) => {
  test.setTimeout(120_000);await page.setViewportSize({ width: 390, height: 844 });await page.emulateMedia({ reducedMotion: 'reduce' });
  const f = await fixture(context);
  await page.goto(`/studio/${f.scene.id}`);await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeEnabled();
  await page.locator('body').press('Shift+B');await expect(page.getByTestId('studio-field-mode')).toBeVisible();
  await page.locator('body').press('q');await key(page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Screen', exact: true }));
  await expect(page.getByTestId('field-selection')).toContainText('Screen');
  await drawing(page);
  // The field canvas is read-only: no transform gizmo with a selection.
  await page.locator('body').press('m');await close(page);await expect.poll(() => tris(page)).toBeGreaterThan(0);const plain = await tris(page);
  await page.locator('body').press('q');await close(page);await expect.poll(() => tris(page)).toBe(plain);
  // W is a free-viewport tool: it leaves field mode for full Studio with Move.
  await page.locator('body').press('w');await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
  await expect(page).not.toHaveURL(/field=1/);
  await expect(page.getByRole('button', { name: /^move W$/i })).toBeVisible();
  // #156: a phone shows one Blockout view at a time; only 3D reports triangles.
  await page.locator('body').press('Shift+X');
  await expect.poll(() => tris(page)).toBeGreaterThan(plain);
  await page.locator('body').press('i');await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Screen');
  await page.locator('body').press('Shift+B');await expect(page.getByTestId('studio-field-mode')).toBeVisible();await expect(page.getByRole('button', { name: 'Back to Studio', exact: true })).toBeFocused();
  await expect(page.getByTestId('field-selection')).toContainText('Screen');await expect.poll(() => tris(page)).toBe(plain);
  await page.locator('body').press('Shift+B');await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeFocused();
  // Full Studio returns to the Inspector panel chosen before; V shows the viewport.
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Screen');await page.locator('body').press('v');
  await expect.poll(() => tris(page)).toBeGreaterThan(0);const gizmo = await tris(page);
  // In full Studio, Measure hides the gizmo and Select brings it back.
  await page.locator('body').press('m');await expect.poll(() => tris(page)).toBeLessThan(gizmo);
  await page.locator('body').press('q');await expect.poll(() => tris(page)).toBe(gizmo);
  await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
  expect((await f.read()).objects).toEqual(f.scene.objects);
});

test('a sheet leaves the scene in use, scopes an abandoned draft to its object, and full Studio dismisses it cleanly; tablet widths stay viewport-first', async ({ page, context }, info) => {
  test.setTimeout(120_000);await page.setViewportSize({ width: 390, height: 844 });await page.emulateMedia({ reducedMotion: 'reduce' });
  const f = await fixture(context);await page.goto(`/studio/${f.scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
  // Nothing selected: Note is natively disabled, so it is announced as unavailable.
  await expect(action(page, 'Note')).toBeDisabled();
  expect(await actions(page).ariaSnapshot()).toBe('- navigation "Field actions":\n  - button "Select Q" [pressed]\n  - button "Measure M"\n  - button "Note N" [disabled]\n  - button "More ⇧M"');
  await page.locator('body').press('q');await key(page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Screen', exact: true }));
  await expect(action(page, 'Note')).toBeEnabled();
  await page.locator('body').press('Shift+M');const more = page.getByRole('dialog', { name: 'More tools' });await expect(more).toBeVisible();
  // The scene above the sheet stays in use: it is there for AT, takes the focus, and the sheet stays open.
  expect(await page.evaluate(() => { const v = document.querySelector<HTMLElement>('[aria-label="Scene viewport"]')!;v.focus();return { hidden: !!v.closest('[aria-hidden="true"]'), focused: document.activeElement === v }; })).toEqual({ hidden: false, focused: true });
  await expect(more).toBeVisible();await more.getByRole('button', { name: /^Find object/ }).focus();
  for (let i = 0; i < 8; i++) { await page.keyboard.press('Tab');expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true); }
  // Escape abandons an uncommitted draft: no revision, and it does not follow the selection.
  const revision = (await f.read()).revision;
  const x = more.getByLabel('position x', { exact: true });await x.focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type('7');
  await page.keyboard.press('Escape');await expect(more).toHaveCount(0);await expect(action(page, 'More')).toBeFocused();
  await page.locator('body').press('q');await key(page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Plinth', exact: true }));
  await page.locator('body').press('Shift+M');await expect(more.getByLabel('Name', { exact: true })).toHaveValue('Plinth');await expect(more.getByLabel('position x', { exact: true })).toHaveValue('-3');
  expect((await f.read()).revision).toBe(revision);
  // Shift+B from a sheet button leaves field mode with no sheet, inert layer or stale focus.
  await more.getByRole('button', { name: /^Takes/ }).focus();await page.keyboard.press('Shift+B');
  await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeFocused();
  expect(await page.evaluate(() => ({ pointer: document.body.style.pointerEvents, hidden: document.querySelectorAll('[data-aria-hidden]').length }))).toEqual({ pointer: '', hidden: 0 });
  // A restarted WebGL view keeps the field selection.
  await page.locator('body').press('Shift+B');await expect(page.getByTestId('field-selection')).toContainText('Plinth');
  const canvas = page.getByTestId('field-viewport').locator('canvas');await drawing(page);
  await canvas.evaluate((el: HTMLCanvasElement) => { (el.getContext('webgl2') ?? el.getContext('webgl'))?.getExtension('WEBGL_lose_context')?.loseContext(); });
  await expect(page.getByTestId('viewport-context-lost')).toBeVisible();await key(page.getByTestId('button-restart-viewport'));
  await expect(page.getByTestId('viewport-context-lost')).toHaveCount(0);await expect(page.getByTestId('field-selection')).toContainText('Plinth');
  const tablets = [];
  for (const [width, height] of [[768, 1024], [834, 1194], [1194, 834]] as const) {
    await page.setViewportSize({ width, height });const box = await fits(page, width, height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await noAxeViolations(page, info, `tablet-${width}x${height}`);tablets.push({ width, height, canvas: box, ratio: box.height / height });
  }
  await info.attach('tablet-measurements', { body: JSON.stringify(tablets), contentType: 'application/json' });
  expect((await f.read()).objects).toEqual(f.scene.objects);
});

test('Back closes an open field sheet and stays in Studio; after any other close one Back leaves, and exits are not undone', async ({ browser }) => {
  test.setTimeout(150_000);
  // The four parts below are independent. Each fresh() (project page, then Studio)
  // spends about ten RL_DEFAULT requests; one fixture owner for all seven reached
  // 76 in 9 s locally and was refused (429) in CI, so each part gets its own
  // context and fixture owner (its own budget), never a raised limit.
  const part = async (run: (s: { page: Page, f: Awaited<ReturnType<typeof fixture>>, project: string, studio: string, fresh: () => Promise<void>, path: () => string }) => Promise<void>) => {
    const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
    try {
      const page = await context.newPage();const f = await fixture(context);
      const project = (await (await context.request.get(`/api/scenes/${f.scene.id}`)).json()).projectId as string;
      const studio = `/studio/${f.scene.id}?field=1`;
      const fresh = async () => { await page.goto(`/projects/${project}`);await page.goto(studio);await expect(page.getByTestId('studio-field-mode')).toBeVisible(); };
      const path = () => { const u = new URL(page.url());return u.pathname + u.search; };
      await run({ page, f, project, studio, fresh, path });
      expect((await f.read()).objects).toEqual(f.scene.objects);
    } finally { await context.close(); }
  };
  await part(async ({ page, studio, fresh, path }) => {
    await fresh();
    await action(page, 'Select').tap();await page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Screen', exact: true }).tap();
    await expect(page.getByTestId('field-selection')).toContainText('Screen');
    // Back with each sheet open: the sheet closes, Studio and the selection stay, focus returns.
    for (const [name, title] of [['More', 'More tools'], ['Measure', 'Measure scene distance'], ['Select', 'Choose an object']] as const) {
      await action(page, name).tap();await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('dialog')).toHaveCount(0);expect(path()).toBe(studio);
      await expect(page.getByTestId('studio-field-mode')).toBeVisible();await expect(page.getByTestId('field-selection')).toContainText('Screen');
      await expect(action(page, name)).toBeFocused();
    }
  });
  // Closed by Close, Escape or a choice, the entry is gone: one Back leaves Studio.
  await part(async ({ page, project, studio, fresh, path }) => {
    for (const how of ['close', 'escape', 'choice'] as const) {
      await fresh();
      if (how === 'choice') { await action(page, 'Select').tap();await page.getByRole('dialog').getByRole('button', { name: 'Plinth', exact: true }).tap(); }
      else { await action(page, 'More').tap();const more = page.getByRole('dialog', { name: 'More tools' });await expect(more).toBeVisible();
        if (how === 'close') await more.getByRole('button', { name: 'Close', exact: true }).tap(); else { await settle(page);await page.keyboard.press('Escape'); } }
      await expect(page.getByRole('dialog')).toHaveCount(0);await expect.poll(path).toBe(studio);
      await page.goBack();await expect.poll(path).toBe(`/projects/${project}`);
    }
  });
  // Leaving field mode with a sheet open (Shift+B, the sheet's Full Studio) is not undone by
  // the sheet's entry, and the next Back leaves Studio rather than returning to field mode.
  await part(async ({ page, f, project, fresh, path }) => {
    for (const how of ['shortcut', 'button'] as const) {
      await fresh();await action(page, 'More').tap();const more = page.getByRole('dialog', { name: 'More tools' });await expect(more).toBeVisible();
      if (how === 'shortcut') { await more.getByRole('button', { name: /^Takes/ }).focus();await page.keyboard.press('Shift+B'); }
      else await more.getByRole('button', { name: /^Full Studio/ }).tap();
      await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);await expect.poll(path).toBe(`/studio/${f.scene.id}`);
      await page.waitForTimeout(300);expect(path()).toBe(`/studio/${f.scene.id}`);await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeFocused();
      await page.goBack();await expect.poll(path).toBe(`/projects/${project}`);
    }
  });
  // A handoff (Takes) waits for the entry to go, then opens its own dialog in Studio.
  await part(async ({ page, studio, fresh, path }) => {
    await fresh();await action(page, 'More').tap();await page.getByRole('dialog', { name: 'More tools' }).getByRole('button', { name: /^Takes/ }).tap();
    await expect(page.getByRole('dialog', { name: 'Takes', exact: true })).toBeVisible();expect(path()).toBe(studio);
  });
});

test('short portrait keeps the bottom bar, selection names its generation state, and Share keeps focus and its input in view', async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 460 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();const f = await fixture(context);
    // Browser chrome can leave a portrait phone under 500px tall: only landscape gets the side rail.
    let jobs: Record<string, unknown>[] = [{ id: 'j1', kind: 'object', status: 'running', objectId: 'Screen', progress: 40, supersededBy: null, assetKey: null, error: null }];
    await page.route(/\/dress\/jobs$/, route => route.fulfill({ json: { jobs } }));
    await page.goto(`/studio/${f.scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    const canvas = (await page.getByTestId('field-viewport').boundingBox())!, bar = (await actions(page).boundingBox())!;
    expect(canvas.width).toBe(390);expect(bar.y).toBeGreaterThanOrEqual(canvas.y + canvas.height - 1);
    // The selection line, not only the chooser, says the object is generating, then that it failed.
    await action(page, 'Select').tap();await page.getByRole('dialog').getByRole('button', { name: 'Screen · generating 40%' }).tap();
    await expect(page.getByTestId('field-selection')).toContainText('generating');
    jobs = [{ ...jobs[0], status: 'failed', error: 'provider down' }];
    await expect(page.getByTestId('field-selection')).toContainText('generation failed', { timeout: 10_000 });
    // Comment: a shrinking visible height keeps the focused input in view; a refused link
    // keeps focus in the sheet through Creating… and Retry, and sends one request per attempt.
    await page.setViewportSize({ width: 320, height: 568 });
    await postToReview(page, 'tap');const sheet = page.getByTestId('share-sheet');await expect(sheet).toBeVisible();
    const create = sheet.getByTestId('share-create');await expect(create).toBeEnabled();
    const password = sheet.getByLabel(/password/i).first();await password.focus();
    await page.setViewportSize({ width: 320, height: 380 });
    await expect.poll(async () => { const b = (await password.boundingBox())!;return b.y >= 0 && b.y + b.height <= 380; }).toBe(true);
    await password.fill('');await page.setViewportSize({ width: 320, height: 568 });
    let posts = 0;let release!: () => void;const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(/review-links$/, async route => { if (route.request().method() !== 'POST') return route.continue();posts++;await held;await route.fulfill({ status: 500, json: { message: 'Review links unavailable' } }); });
    await create.tap();await expect(create).toHaveText('Creating link…');await expect(create).toBeFocused();
    await create.tap({ force: true });await create.press('Enter');release();
    await expect(sheet.getByRole('alert')).toContainText('Review links unavailable');await expect(create).toHaveText('Retry');
    await expect(create).toBeFocused();await expect(create).toBeEnabled();expect(posts).toBe(1);
    expect((await f.read()).objects).toEqual(f.scene.objects);
  } finally { await context.close(); }
});

test('a stale sheet entry reached by Forward or left by a reload is skipped, so one Back still leaves Studio', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
  // Plain-http LAN origins (device fallback) have no crypto.randomUUID.
  await context.addInitScript(() => { Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true }); });
  try {
    const page = await context.newPage();const f = await fixture(context, false);
    const project = (await (await context.request.get(`/api/scenes/${f.scene.id}`)).json()).projectId as string;
    const studio = `/studio/${f.scene.id}?field=1`;
    const fresh = async () => { await page.goto(`/projects/${project}`);await page.goto(studio);await expect(page.getByTestId('studio-field-mode')).toBeVisible(); };
    const path = () => { const u = new URL(page.url());return u.pathname + u.search; };
    // Forward onto a dismissed sheet's entry, or a reload with a sheet open, leaves a stale
    // entry above Studio: it is skipped, so one Back still leaves.
    await fresh();await action(page, 'More').tap();await expect(page.getByRole('dialog', { name: 'More tools' })).toBeVisible();
    await page.goBack();await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goForward();await expect.poll(path).toBe(studio);await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goBack();await expect.poll(path).toBe(`/projects/${project}`);
    await fresh();await action(page, 'More').tap();await expect(page.getByRole('dialog', { name: 'More tools' })).toBeVisible();
    await page.reload();await expect(page.getByTestId('studio-field-mode')).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goBack();await expect.poll(path).toBe(`/projects/${project}`);
  } finally { await context.close(); }
});

// Session 09 (#156 release check): the Share overlay in landscape against short portrait.
// Same controls by name in both; every control stays inside the viewport when focused by keyboard.
test('Share for review offers the same controls in 844×390 landscape as in 390×460 portrait, each in view when focused', async ({ browser }) => {
  test.setTimeout(150_000);
  const seen: Record<string, string[]> = {};
  for (const [width, height] of [[390, 460], [844, 390]] as const) {
    const context = await expertWorkspace(await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
    try {
      const page = await context.newPage();const f = await fixture(context);
      await page.goto(`/studio/${f.scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
      await key(action(page, 'Select'));await key(page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Screen', exact: true }));
      await postToReview(page, 'key');
      const sheet = page.getByTestId('share-sheet');await expect(sheet).toBeVisible();
      // Ready state before reading names: the takes picker has loaded (it reads "Loading
      // takes…" until then), the comment target is verified in that take, and the links
      // and review sections have loaded (their errors would add Retry buttons).
      await expect(sheet.getByTestId('share-take')).not.toContainText('Loading takes…');
      await expect(sheet.getByRole('region', { name: 'Comment target' })).toContainText(/Take \d+ · revision \d+ · Screen/);
      await expect(sheet.getByTestId('share-create')).toBeEnabled();
      await expect(sheet.getByText('No links yet.')).toBeVisible();
      await expect(sheet.getByTestId('review-summary')).toContainText('No decisions or comments yet.');
      // Measure after layout settles: until a frame starts the slide-in, Chromium holds
      // it at its first keyframe (translateX(100%)) even under reduced motion, so a
      // late frame reads as a sheet off the right edge. Wait for its animations to end.
      // Bounded: a sheet animation that never finishes fails here, by name, not at the test timeout.
      expect(await sheet.evaluate(el => Promise.race([
        Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined))).then(() => 'settled'),
        new Promise((r) => setTimeout(() => r('share sheet animations still running after 10 s'), 10_000)),
      ]))).toBe('settled');await settle(page);
      const box = (await sheet.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(-1);expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      const controls = sheet.locator('button:visible, input:visible, select:visible, textarea:visible, [role="combobox"]:visible');
      const names: string[] = [];
      for (let i = 0; i < await controls.count(); i++) {
        const c = controls.nth(i);
        names.push(`${await c.evaluate(el => el.tagName.toLowerCase())}:${(await c.getAttribute('aria-label')) ?? (await c.textContent())?.trim() ?? ''}`);
        await c.focus();
        await expect.poll(async () => { const b = await c.boundingBox();return !!b && b.y >= 0 && b.y + b.height <= height + 1 && b.x >= -1 && b.x + b.width <= width + 1; }, { message: `${names[i]} in view at ${width}×${height}` }).toBe(true);
      }
      seen[`${width}x${height}`] = names;
      await close(page);await expect(action(page, 'Note')).toBeFocused();
      expect((await f.read()).objects).toEqual(f.scene.objects);
    } finally { await context.close(); }
  }
  expect(seen['844x390'].length).toBeGreaterThan(2);
  expect(seen['844x390']).toEqual(seen['390x460']);
});
