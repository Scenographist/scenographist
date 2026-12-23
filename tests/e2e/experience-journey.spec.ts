import { test, expect, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import { avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
async function activate(page: Page, id: string) { await stop(page,id).focus(); await page.keyboard.press('Enter'); }
async function axe(page: Page, label: string, info: TestInfo, dialog = false) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  // Whole-page default rules plus component isolation. The existing shared
  // shell landmark fix is reused through the reviewed dependency landing.
  const whole = await new AxeBuilder({page}).analyze();
  const owned = await new AxeBuilder({page}).include(dialog ? '[data-testid="av-inspector"]' : '[data-testid="experience-workspace"]').analyze();
  for (const [scope,result] of [['whole-default',whole],['owned-default',owned]] as const) {
    await info.attach(`axe-${label}-${scope}`,{body:JSON.stringify(result),contentType:'application/json'});
    expect(result.violations.map(v => ({id:v.id,targets:v.nodes.map(n => n.target)})),`${label} ${scope}`).toEqual([]);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),`${label} overflow`).toBe(true);
}
for (const width of [1440,390]) test(`linked journey selection, keyboard order, take identity and AV at ${width}px`,async ({page,context},info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({width,height:width===390?844:900});await page.emulateMedia({reducedMotion:'reduce'});
  await fixtureOwner(context,`journey-${width}`);const api=context.request;
  const project=await (await api.post('/api/projects',{data:{title:'Synthetic three-room journey',category:'stage-design',chatType:'concept'}})).json();
  const initial=await (await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Entry, immersive room and exit',bounds:{width:20,depth:20,height:8}}})).json() as Scene;
  const objects=avObjects(), seeded={...initial,objects}, setup=avSetup(seeded,false);
  setup.zoneId='zone-entry';setup.routeId='route-journey';setup.input.lensThrowRatio={state:'missing'};
  const seededResponse=await api.post(`/api/scenes/${initial.id}/ops`,{data:{baseRevision:initial.revision,ops:[...objects.map(({provenance,...object})=>({type:'add',object})),experienceOp(savedPreset(initial)),avOp(setup)]}});
  expect(seededResponse.status()).toBe(200);
  const read=async()=>await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const original=await read(), plan=experienceOf(original)!;
  const takeResponse=await api.post(`/api/scenes/${initial.id}/takes`,{data:{name:'Before journey reorder'}});expect(takeResponse.status()).toBe(201);
  const take=await takeResponse.json(), frozen=await (await api.get(`/api/takes/${take.id}`)).json();
  expect(frozen.id).toBe(take.id);expect(experienceOf(frozen.snapshot)).toEqual(plan);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${initial.id}`);await expect(page.getByTestId('journey-rail')).toBeVisible();
  await expect.poll(()=>order(page)).toEqual(plan.routes[0].stopIds);
  const initialCanvas=page.getByLabel('Scene viewport',{exact:true}).first().locator('canvas');
  await expect(page.getByRole('button',{name:/^Expand dock/})).toBeVisible();
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});
  const visiblePlan=await initialCanvas.evaluate(canvas=>{
    let top=Math.max(0,canvas.getBoundingClientRect().top),bottom=Math.min(innerHeight,canvas.getBoundingClientRect().bottom);
    for(let parent=canvas.parentElement;parent;parent=parent.parentElement){
      if(/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)){const rect=parent.getBoundingClientRect();top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom);}
    }
    return Math.max(0,bottom-top);
  });
  expect(visiblePlan,'Plan must be visible before scrolling or selecting a stop').toBeGreaterThanOrEqual(200);
  const presentationRevision=(await read()).revision;
  await page.getByRole('button',{name:/^Blockout/}).focus();await page.keyboard.press('`');
  await expect(page.getByRole('region',{name:'Scene dock contents',exact:true})).toBeVisible();
  await page.keyboard.press('`');await expect(page.getByRole('region',{name:'Scene dock contents',exact:true})).toHaveCount(0);
  expect((await read()).revision).toBe(presentationRevision);
  await activate(page,'stop-arrival');await page.keyboard.press('ArrowRight');await expect(stop(page,'stop-immersive')).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('End');await expect(stop(page,'stop-return')).toHaveAttribute('aria-pressed','true');
  await activate(page,'stop-return');await expect(page.getByTestId('journey-selection')).toContainText('Stop 3 · Entry selected');
  await expect(stop(page,'stop-return')).toContainText('Selected');
  // Native rendered Plan ground picking, not a synthetic DOM callback.
  const viewport=page.getByLabel('Scene viewport',{exact:true}).first();await expect(viewport.getByText(/fps/).first()).toBeVisible();
  const canvas=viewport.locator('canvas');await canvas.scrollIntoViewIfNeeded();const box=(await canvas.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(300);
  for (const [x,z,id] of [[-6,-2,'stop-return'],[6,-2,'stop-immersive']] as const) {
    await canvas.click({position:{x:box.width/2+x*box.height/26,y:box.height/2+z*box.height/26}});
    await expect(stop(page,id)).toHaveAttribute('aria-pressed','true');
  }
  await activate(page,'stop-return');await axe(page,`selected-${width}`,info);
  await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
  await expect(stop(page,'stop-return')).toContainText('Selected');
  await info.attach(`selected-forced-colours-${width}`,{body:await page.screenshot(),contentType:'image/png'});
  await page.emulateMedia({forcedColors:'none',reducedMotion:'reduce'});
  // Hold a real write to prove pending state and selection survive acknowledgment.
  let release!:()=>void;const held=new Promise<void>(r=>{release=r;});let writing!:()=>void;const started=new Promise<void>(r=>{writing=r;});
  await page.route(`**/api/scenes/${initial.id}/ops`,async route=>{writing();await held;await route.continue();},{times:1});
  await stop(page,'stop-return').focus();await page.keyboard.press('Alt+ArrowUp');await started;
  await expect(page.getByTestId('journey-save-status')).toHaveText('Saving planning edit…');await expect(stop(page,'stop-return')).toBeFocused();
  release();await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  const moved=['stop-arrival','stop-return','stop-immersive'];await expect.poll(()=>order(page)).toEqual(moved);
  await expect(stop(page,'stop-return')).toBeFocused();expect(experienceOf(await read())!.routes[0].zoneIds).toEqual(['zone-entry','zone-entry','zone-immersive-exit']);
  expect(experienceOf(await read())!.routes[0].segmentIds).toEqual(plan.routes[0].segmentIds);
  // Server storage can be read before the client handles the acknowledgment; the rail
  // deliberately ignores a move while a write is pending, so wait for the visible ack.
  const acknowledged=()=>expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(async()=>experienceOf(await read())!.routes[0].stopIds).toEqual(plan.routes[0].stopIds);
  await acknowledged();await expect(stop(page,'stop-return')).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(async()=>experienceOf(await read())!.routes[0].stopIds).toEqual(moved);
  await acknowledged();await expect(stop(page,'stop-return')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');await expect.poll(async()=>experienceOf(await read())!.routes[0].stopIds).toEqual(plan.routes[0].stopIds);
  await expect(page.getByRole('button',{name:'Redo journey edit',exact:true})).toBeEnabled();await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async()=>experienceOf(await read())!.routes[0].stopIds).toEqual(moved);
  expect((await read()).objects).toEqual(original.objects);expect((await read()).settings['lens-av']).toEqual(original.settings['lens-av']);
  expect((await (await api.get(`/api/takes/${take.id}`)).json()).snapshot).toEqual(frozen.snapshot);
  await page.reload();await expect.poll(()=>order(page)).toEqual(moved);await activate(page,'stop-return');
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');
  const inspect=page.getByRole('button',{name:'Inspect selected zone AV',exact:true});await inspect.focus();await page.keyboard.press('Enter');
  const dialog=page.getByRole('dialog',{name:'AV inspector',exact:true});await expect(dialog).toBeVisible();
  await expect(page.getByRole('region',{name:'Journey AV context'})).toContainText('Entry · Stop 2');
  await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
  await page.getByLabel('AV zone',{exact:true}).selectOption('zone-immersive-exit');
  await expect(stop(page,'stop-immersive')).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('region',{name:'Journey AV context'})).toContainText('Immersive room / Exit · Stop 3');
  expect((await read()).settings['lens-av']).toEqual(original.settings['lens-av']);
  await axe(page,`av-${width}`,info,true);await page.keyboard.press('Escape');await expect(inspect).toBeFocused();
  await page.getByText('Zones and venue checks',{exact:true}).click();
  await page.getByRole('button',{name:/Outside venue: Visitor journey, segment across-notch/}).focus();await page.keyboard.press('Enter');
  await expect(page.getByTestId('journey-selection')).toContainText('Selected segment across-notch · no stop selected');
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await axe(page,`venue-${width}`,info);
  // A take restore keeps its original ID and route geometry/order. Reload has
  // no local history allowed to overwrite that externally restored revision.
  expect((await api.post(`/api/takes/${take.id}/restore`,{data:{}})).status()).toBe(200);await page.reload();
  await expect.poll(()=>order(page)).toEqual(plan.routes[0].stopIds);
  expect((await read()).id).toBe(initial.id);expect(experienceOf(await read())).toEqual(plan);
  await expect(page.getByRole('button',{name:'Undo journey edit',exact:true})).toBeDisabled();
  expect((await api.get(`/api/takes/${take.id}`)).status()).toBe(200);expect(errors).toEqual([]);
  await info.attach(`final-restored-${width}`,{body:await page.screenshot(),contentType:'image/png'});
});
