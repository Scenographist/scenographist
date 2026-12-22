import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import '@shared/registrations';
import { applyOps, type Scene, type SceneOp } from '@shared/scene';
import { experienceOf, experienceOp } from '@shared/lens/experience/saved';
import { savedPreset } from '../../../../tests/fixtures/experience/saved-preset';
import { useExperienceTools } from './experience-tools';
const base: Scene = { id: 'synthetic-plan', projectId: 'project', title: 'Journey', discipline: 'stage', bounds: { width: 20, depth: 12, height: 8 }, revision: 1, settings: {}, objects: [] };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function mount(seed: Scene = applyOps(base, [experienceOp(savedPreset(base))]), fail = false) {
    let server = structuredClone(seed);
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
        const body = JSON.parse(init.body) as {
            baseRevision: number;
            ops: SceneOp[];
        };
        calls.push(body);
        if (fail || body.baseRevision !== server.revision)
            return Response.json({ error: 'Scene changed; retry.' }, { status: 409 });
        server = applyOps(server, body.ops);
        server.revision++;
        return Response.json(server);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['/api/scenes', seed.id], seed);
    function Harness() { const query = useQuery<Scene>({ queryKey: ['/api/scenes', seed.id], enabled: false }); return useExperienceTools(query.data!, false).panel; }
    render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
    fireEvent.click(screen.getByText('Experience / Exhibition planning'));
    const read = () => experienceOf(client.getQueryData<Scene>(['/api/scenes', seed.id])!)!;
    return { client, read, calls };
}
function point(x: number, z: number) {
    fireEvent.change(screen.getByLabelText('Planning X (m)'), { target: { value: String(x) } });
    fireEvent.change(screen.getByLabelText('Planning Z (m)'), { target: { value: String(z) } });
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }));
}
it('redraws a zone and undo/redoes accepted operations without changing route IDs or order', async () => {
    const { read } = mount(), original = structuredClone(read());
    fireEvent.click(screen.getByRole('button', { name: 'Edit Entry outline' }));
    for (const [x, z] of [[-7, -3], [-4, -3], [-4, -1], [-7, -1]])
        point(x, z);
    fireEvent.click(screen.getByRole('button', { name: 'Finish zone' }));
    await waitFor(() => expect(read().zones[0].outline[1].x).toBe(-4));
    expect(read().zones[0].id).toBe(original.zones[0].id);
    expect(read().routes).toEqual(original.routes);
    fireEvent.click(screen.getByRole('button', { name: 'Undo planning edit' }));
    await waitFor(() => expect(read()).toEqual(original));
    fireEvent.click(screen.getByRole('button', { name: 'Redo planning edit' }));
    await waitFor(() => expect(read().zones[0].outline[1].x).toBe(-4));
    expect(read().routes).toEqual(original.routes);
});
it('creates an opt-in preset and a route with stable point/segment IDs and editable ordered zones', async () => {
    const { read, calls } = mount(base);
    expect(screen.queryByRole('button', { name: 'Draw zone' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Planning preset'), { target: { value: 'exhibition-event' } });
    expect(calls).toHaveLength(0);
    expect(screen.getByRole('img', { name: 'Starting view preview: Plan and Journey' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apply preset' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Draw route' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Draw zone' }));
    for (const [x, z] of [[-2, -2], [2, -2], [2, 2], [-2, 2]])
        point(x, z);
    fireEvent.click(screen.getByRole('button', { name: 'Finish zone' }));
    await waitFor(() => expect(read().zones).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Draw route' }));
    point(-1, 0);
    point(1, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Finish route' }));
    await waitFor(() => expect(read().routes).toHaveLength(1));
    const route = read().routes[0];
    expect(route.waypointIds).toHaveLength(2);
    expect(route.segmentIds).toHaveLength(1);
    expect(new Set([route.id, ...route.waypointIds!, ...route.segmentIds!]).size).toBe(4);
    expect(route.zoneIds).toEqual([read().zones[0].id]);
    expect(route.stopIds).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Route 1 append zone'), { target: { value: read().zones[0].id } });
    await waitFor(() => expect(read().routes[0].zoneIds).toEqual([route.zoneIds![0], route.zoneIds![0]]));
    expect(read().routes[0].segmentIds).toEqual(route.segmentIds);
    expect(read().routes[0].stopIds[0]).toBe(route.stopIds[0]);
    expect(new Set(read().routes[0].stopIds).size).toBe(2);
    expect(calls).toHaveLength(4);
});
it('keeps the preview after a refused save and leaves discipline examples read-only', async () => {
    const h = mount(undefined, true), original = structuredClone(h.read());
    const picker = screen.getByLabelText<HTMLSelectElement>('Planning preset');
    fireEvent.change(picker, { target: { value: 'film' } });
    expect(screen.queryByRole('button', { name: 'Apply preset' })).toBeNull();
    expect(h.calls).toHaveLength(0);
    fireEvent.change(picker, { target: { value: 'event' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply preset' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Scene changed'));
    expect(picker.value).toBe('event');
    expect((screen.getByRole('button', { name: 'Apply preset' }) as HTMLButtonElement).disabled).toBe(false);
    expect(h.read()).toEqual(original);
    expect(h.calls).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel preview' }));
    expect(picker.value).toBe('keep');
    expect(document.activeElement).toBe(picker);
});
it('refuses stale undo after another scene revision and retains a failed draft for retry', async () => {
    const h = mount(undefined, true), original = structuredClone(h.read());
    fireEvent.click(screen.getByRole('button', { name: 'Draw route' }));
    point(0, 0);
    point(1, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Finish route' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Scene changed'));
    expect(h.read()).toEqual(original);
    expect(screen.getByLabelText('Planning draft')).not.toBeNull();
    expect((screen.getByRole('button', { name: 'Undo planning edit' }) as HTMLButtonElement).disabled).toBe(true);
});
it('disables history when an unrelated edit arrives and rejects outside points before sending', async () => {
    const h = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Draw route' }));
    point(0, 0);
    point(1, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Finish route' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Undo planning edit' }) as HTMLButtonElement).disabled).toBe(false));
    act(() => h.client.setQueryData<Scene>(['/api/scenes', base.id], old => ({ ...old!, revision: old!.revision + 1 })));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Undo planning edit' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Draw route' }));
    point(100, 0);
    expect(screen.getByRole('alert').textContent).toContain('inside the scene bounds');
    expect(h.calls).toHaveLength(1);
});
it('redraws an existing route without replacing its ordered zone, waypoint or segment keys',async()=>{
  const h=mount(),route=structuredClone(h.read().routes[0]);
  fireEvent.click(screen.getByRole('button',{name:'Edit Visitor journey path'}));
  for(const [x,z] of [[-6,-2],[-4,1],[4,1],[6,-2]])point(x,z);
  fireEvent.click(screen.getByRole('button',{name:'Finish route'}));
  await waitFor(()=>expect(h.read().routes[0].points[1].z).toBe(1));
  expect(h.read().routes).toHaveLength(1);
  expect(h.read().routes[0]).toEqual({...route,points:[{x:-6,z:-2},{x:-4,z:1},{x:4,z:1},{x:6,z:-2}]});
});
it('does not replace a newer socket revision with a late accepted HTTP response',async()=>{
  const h=mount(),before=h.client.getQueryData<Scene>(['/api/scenes',base.id])!;
  let complete:(response:Response)=>void=()=>{};
  vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{complete=resolve;})));
  fireEvent.click(screen.getByRole('button',{name:'Draw route'}));point(0,0);point(1,0);
  fireEvent.click(screen.getByRole('button',{name:'Finish route'}));
  const newer={...before,revision:before.revision+2,title:'Newer socket result'};
  act(()=>{h.client.setQueryData<Scene>(['/api/scenes',base.id],newer);});
  await act(async()=>{complete(Response.json({...before,revision:before.revision+1}));});
  await waitFor(()=>expect((screen.getByRole('button',{name:'Draw route'}) as HTMLButtonElement).disabled).toBe(false));
  expect(h.client.getQueryData(['/api/scenes',base.id])).toEqual(newer);
  expect((screen.getByRole('button',{name:'Undo planning edit'}) as HTMLButtonElement).disabled).toBe(true);
});
it('does not silently recreate a route removed by another editor while its draft is open',async()=>{
  const h=mount();
  fireEvent.click(screen.getByRole('button',{name:'Edit Visitor journey path'}));point(0,0);point(1,0);
  act(()=>h.client.setQueryData<Scene>(['/api/scenes',base.id],old=>({...old!,revision:old!.revision+1,settings:{...old!.settings,'lens-experience':{...h.read(),routes:[]}}})));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Edit Visitor journey path'})).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'Finish route'}));
  expect(h.calls).toHaveLength(0);
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('changed while drawing'));
  expect(h.calls).toHaveLength(0);expect(h.read().routes).toEqual([]);
  expect(screen.getByLabelText('Planning draft')).not.toBeNull();
});

it('reorders the paired stop identities and distinguishes repeated visits to the same zone',async()=>{
  const h=mount(),route=structuredClone(h.read().routes[0]);
  fireEvent.click(screen.getByRole('button',{name:'Move Visitor journey zone 3 earlier'}));
  await waitFor(()=>expect(h.read().routes[0].stopIds).toEqual([route.stopIds[0],route.stopIds[2],route.stopIds[1]]));
  expect(h.read().routes[0].zoneIds).toEqual([route.zoneIds[0],route.zoneIds[2],route.zoneIds[1]]);
  expect(h.read().routes[0].waypointIds).toEqual(route.waypointIds);
  expect(h.read().routes[0].segmentIds).toEqual(route.segmentIds);
});
it('keeps a pending planning write blocking and reports its outcome across leaving and re-entering Blockout (#136)', async () => {
    const seed = applyOps({ ...base, id: 'remount-plan' }, [experienceOp(savedPreset(base))]);
    let resolve!: (r: Response) => void; const calls: { baseRevision: number }[] = [];
    vi.stubGlobal('fetch', vi.fn((_url, init) => { calls.push(JSON.parse(init.body)); return new Promise<Response>(r => { resolve = r; }); }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['/api/scenes', seed.id], seed);
    let tools!: ReturnType<typeof useExperienceTools>;
    function Tools() { const query = useQuery<Scene>({ queryKey: ['/api/scenes', seed.id], enabled: false }); tools = useExperienceTools(query.data!, false); return <p data-testid="write">{tools.busy ? 'busy' : 'idle'}|{tools.status}|{tools.error}</p>; }
    const view = (shown: boolean) => <QueryClientProvider client={client}>{shown && <Tools />}</QueryClientProvider>;
    const { rerender } = render(view(true));
    const plan = experienceOf(seed)!, moved = structuredClone(plan); moved.routes[0].stopIds.reverse(); moved.routes[0].zoneIds.reverse();
    act(() => { void tools.save(moved); });
    expect(screen.getByTestId('write').textContent).toBe('busy||');
    rerender(view(false)); rerender(view(true)); // Blockout → Dress → Blockout
    expect(screen.getByTestId('write').textContent).toBe('busy||');
    expect(tools.blocked).toBe(true);
    act(() => { void tools.save(plan); }); // a second move while the first is unacknowledged is not sent
    expect(calls).toHaveLength(1);
    rerender(view(false)); // the refusal lands while Blockout is closed
    await act(async () => { resolve(Response.json({ error: 'Scene revision changed; reload and retry' }, { status: 409 })); });
    rerender(view(true));
    await waitFor(() => expect(screen.getByTestId('write').textContent).toBe('idle|Planning edit not saved|Scene revision changed; reload and retry'));
    expect(tools.blocked).toBe(false);
});
