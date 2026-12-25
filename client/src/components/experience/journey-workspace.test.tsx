import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import '@shared/registrations';
import { applyOps, type Scene, type SceneOp } from '@shared/scene';
import { experienceOf, experienceOp, newExperience } from '@shared/lens/experience/saved';
import { savedPreset } from '../../../../tests/fixtures/experience/saved-preset';
import { avScene } from '../../../../tests/fixtures/experience/av';
import { BlockoutWorkspace } from '../studio/blockout';
import { CommandPalette } from '../command-palette';
// cmdk measures its list; jsdom has neither API.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
vi.mock('../studio/viewport', () => ({ Viewport: ({ onPlanSelect, onSelect }: any) => <div><button onClick={() => onPlanSelect?.({x:-6,z:-2})}>Pick Entry ground</button><button onClick={() => onPlanSelect?.({x:6,z:-2})}>Pick Exit ground</button><button onClick={() => onSelect?.('screen', false)}>Pick screen object</button></div> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function mount(empty = false) {
  let server = avScene();server.settings = { ...server.settings, ...applyOps(server, [experienceOp(savedPreset(server))]).settings };
  const plan = experienceOf(server)!;plan.zones.push({ ...plan.zones[0], id: 'unvisited', name: 'Unvisited room' });
  server.settings['lens-experience'] = empty ? newExperience(server, 'experiential') : plan;
  const calls: SceneOp[][] = [], client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['/api/scenes', server.id], server);
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (!init?.body) return Response.json(server);
    const {baseRevision, ops} = JSON.parse(init.body);expect(baseRevision).toBe(server.revision);calls.push(ops);
    server = {...applyOps(server, ops), revision:server.revision+1};return Response.json(server);
  }));
  let setPending!: (value: boolean) => void;
  function Harness() {
    const {data} = useQuery<Scene>({queryKey:['/api/scenes',server.id], enabled:false});const [selected,setSelected] = useState<string[]>([]);const [pending,updatePending] = useState(false);setPending=updatePending;
    return <BlockoutWorkspace scene={data!} selected={selected} onSelect={id=>setSelected([id])} tool="select" disabled={pending} assetUrl={k=>k} onDress={()=>{}} onEdit={ops=>{server={...applyOps(server,ops),revision:server.revision+1};client.setQueryData(['/api/scenes',server.id],server);}} />;
  }
  render(<QueryClientProvider client={client}><Harness/></QueryClientProvider>);
  return { read:()=>structuredClone(server),calls,client,setPending:(value:boolean)=>act(()=>setPending(value)) };
}
const stop = (id:string) => document.querySelector<HTMLButtonElement>(`[data-journey-stop="${id}"]`)!;
it('links the native ground-pick callback and numbered visits both ways, retaining the selected revisit', () => {
  const h=mount();fireEvent.click(stop('stop-return'));
  expect(screen.getByTestId('journey-selection').textContent).toContain('Stop 3 · Entry selected');
  expect(stop('stop-return').textContent).toContain('Selected');
  fireEvent.click(screen.getByText('Pick Entry ground'));expect(stop('stop-return').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByText('Pick Exit ground'));expect(stop('stop-immersive').getAttribute('aria-pressed')).toBe('true');
  expect(h.calls).toEqual([]);
});
it('moves stable paired visits with Alt+arrows, keeps focus and restores order through the existing planning history', async () => {
  const h=mount(), original=experienceOf(h.read())!;const selected=stop('stop-return');
  selected.focus();fireEvent.keyDown(selected,{key:'ArrowUp',altKey:true});
  await waitFor(()=>expect(experienceOf(h.read())!.routes[0].stopIds).toEqual(['stop-arrival','stop-return','stop-immersive']));
  expect(document.activeElement).toBe(selected);expect(selected.getAttribute('aria-pressed')).toBe('true');
  expect(experienceOf(h.read())!.routes[0].zoneIds).toEqual(['zone-entry','zone-entry','zone-immersive-exit']);
  expect(experienceOf(h.read())!.routes[0].segmentIds).toEqual(original.routes[0].segmentIds);
  await waitFor(()=>expect(screen.getByTestId('journey-save-status').textContent).toBe('Planning edit saved'));
  fireEvent.keyDown(selected,{key:'z',ctrlKey:true});await waitFor(()=>expect(experienceOf(h.read())).toEqual(original));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Redo journey edit'})).toHaveProperty('disabled',false));
  fireEvent.click(screen.getByRole('button',{name:'Redo journey edit'}));await waitFor(()=>expect(experienceOf(h.read())!.routes[0].stopIds[1]).toBe('stop-return'));
});
it('uses plain arrows for selection only, and shows unvisited zones and exact venue segments without a fabricated stop', () => {
  const h=mount();stop('stop-arrival').focus();fireEvent.keyDown(stop('stop-arrival'),{key:'ArrowDown'});
  expect(stop('stop-immersive').getAttribute('aria-pressed')).toBe('true');expect(h.calls).toEqual([]);
  fireEvent.click(screen.getByText('Zones and venue checks'));fireEvent.click(within(screen.getByRole('list',{name:'Journey zones'})).getByRole('button',{name:'Unvisited room'}));
  expect(screen.getByText('Selected zone has no visit on a route.')).toBeTruthy();
  expect(document.querySelector('[data-journey-stop][aria-pressed="true"]')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/Outside venue: Visitor journey, segment across-notch/}));
  expect(screen.getByTestId('journey-selection').textContent).toContain('Selected segment across-notch · no stop selected');
});
it('opens linked AV context without silently changing evidence, selects the zone back from AV, and restores invoker focus', async () => {
  const h=mount(), before=h.read();fireEvent.click(stop('stop-return'));
  const inspect=screen.getByRole('button',{name:'Inspect selected zone AV'});inspect.focus();fireEvent.click(inspect);
  await screen.findByRole('dialog',{name:'AV inspector'});
  expect(screen.getByRole('region',{name:'Journey AV context'}).textContent).toContain('Entry · Stop 3');
  expect(h.read()).toEqual(before);expect(screen.getByLabelText('AV zone')).toHaveProperty('value','');
  fireEvent.click(screen.getByRole('button',{name:'Use selected journey zone for AV'}));
  expect(screen.getByLabelText('AV zone')).toHaveProperty('value','zone-entry');expect(h.read()).toEqual(before);
  fireEvent.change(screen.getByLabelText('AV zone'),{target:{value:'zone-immersive-exit'}});
  expect(stop('stop-immersive').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:'Close'}));await waitFor(()=>expect(document.activeElement).toBe(inspect));
});
it('keeps the selected visit and canonical order after a refused save and permits an explicit retry', async () => {
  const h=mount(), original=experienceOf(h.read());
  const success=globalThis.fetch;vi.stubGlobal('fetch',vi.fn(async (url,init)=>init?.method==='POST'?Response.json({error:'Recorded order unavailable'},{status:503}):success(url,init)));
  fireEvent.keyDown(stop('stop-return'),{key:'ArrowUp',altKey:true});
  await waitFor(()=>expect(within(screen.getByTestId('journey-rail')).getByRole('alert').textContent).toContain('Recorded order unavailable'));
  expect(experienceOf(h.read())).toEqual(original);expect(stop('stop-return').getAttribute('aria-pressed')).toBe('true');
  vi.stubGlobal('fetch',success);fireEvent.keyDown(stop('stop-return'),{key:'ArrowUp',altKey:true});
  await waitFor(()=>expect(experienceOf(h.read())!.routes[0].stopIds[1]).toBe('stop-return'));
});

it('does not describe an unrelated scene write as a pending planning save', () => {
  const h=mount();h.setPending(true);
  expect(screen.getByTestId('journey-save-status').textContent).not.toContain('Saving');
  expect(screen.getByRole('button',{name:'Move stop 2 earlier'})).toHaveProperty('disabled',true);
  expect(h.calls).toEqual([]);
});
it('guides an opted-in empty plan without inventing visits or AV associations', () => {
  const h=mount(true);expect(screen.getByText(/No journey stops yet/)).toBeTruthy();
  expect(document.querySelectorAll('[data-journey-stop]')).toHaveLength(0);
  expect(screen.getByRole('button',{name:'Inspect selected zone AV'})).toHaveProperty('disabled',true);
  expect(h.calls).toEqual([]);
});

it.each([false,true,'page content'])('restores native DOM-move focus loss while respecting another control (focus elsewhere: %s)', async elsewhere => {
  const h=mount();let complete!:(response:Response)=>void;let ops:SceneOp[]=[];
  vi.stubGlobal('fetch',vi.fn(async (_url,init)=>{ops=JSON.parse(init.body).ops;return new Promise<Response>(r=>{complete=r;});}));
  const selected=stop('stop-arrival');selected.focus();fireEvent.keyDown(selected,{key:'ArrowDown',altKey:true});
  const other=screen.getByRole('button',{name:'Inspect selected zone AV'});
  // Chromium drops activeElement when React moves a focused DOM node.
  // JSDOM does not; explicitly reproduce that observed native precondition.
  if(elsewhere===true)other.focus();else selected.blur();
  if(elsewhere==='page content'){
    // #543: a dialog opened and closed meanwhile rests focus on <main>, which is still no control.
    const main=render(<main><CommandPalette/></main>).getByRole('main');
    fireEvent.keyDown(window,{key:'?'});fireEvent.keyDown(document.activeElement!,{key:'Escape'});
    await waitFor(()=>expect(document.activeElement).toBe(main));
  }
  const next={...applyOps(h.read(),ops),revision:h.read().revision+1};
  await act(async()=>complete(Response.json(next)));
  await waitFor(()=>expect(Array.from(document.querySelectorAll('[data-journey-stop]')).map(n=>n.getAttribute('data-journey-stop'))).toEqual(['stop-immersive','stop-arrival','stop-return']));
  await waitFor(()=>expect(document.activeElement).toBe(elsewhere===true?other:selected));
});
