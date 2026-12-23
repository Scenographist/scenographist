import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import '@shared/registrations';
import { applyOps, type Scene, type SceneOp } from '@shared/scene';
import { avScene, avSetup, projectionComparison } from '../../../../tests/fixtures/experience/av';
import { AV_COMPARISON_KEY, avOf, avOp } from '@shared/lens/experience/av-scene';
import { AvInspector } from './av-inspector';
import type { RefusedEdit } from '@/hooks/use-scene';
import { savedPreset } from '../../../../tests/fixtures/experience/saved-preset';
import { setDisplayUnits } from '@/lib/units';
import { formatLengthIn } from '@shared/units';
afterEach(cleanup);
function mount(seed = avScene(), disabled = false) {
  let current = seed; const calls = vi.fn();
  function Harness() {
    const [scene, setScene] = useState(seed), [selected, select] = useState<string[]>([]);
    return <AvInspector scene={scene} selected={selected} onSelect={id => select([id])} disabled={disabled} onEdit={(ops: SceneOp[]) => {
      calls(ops); current = applyOps(scene, ops); current.revision++; setScene(current);
    }} />;
  }
  const rendered = render(<Harness />);
  fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  return { read: () => current, calls, ...rendered };
}

it('keeps drafts and lens evidence independent when editing two saved setups', async () => {
  const fixture = projectionComparison();
  const seed = { ...avScene(), objects: fixture.objects };
  seed.settings = applyOps(seed, [avOp(fixture.primary), avOp(fixture.comparison, AV_COMPARISON_KEY)]).settings;
  const { read, calls } = mount(seed);
  fireEvent.click(screen.getByText('Compare projection setups'));
  const primary = await screen.findByRole('region', { name: 'Primary setup' });
  const comparison = screen.getByRole('region', { name: 'Comparison setup' });
  expect(within(primary).getByRole('status').textContent).toBe('4.800 m – 6.000 m · measured');
  expect(within(comparison).getByRole('status').textContent).toBe('2.400 m – 3.000 m · measured');

  fireEvent.change(screen.getByLabelText('Ceiling height (m)'), { target: { value: '4.1' } });
  fireEvent.click(within(comparison).getByRole('button', { name: 'Edit comparison setup' }));
  const viewer = screen.getByTestId('av-viewerDistanceM').textContent;
  fireEvent.change(screen.getByLabelText('Projector lens object'), { target: { value: 'unknown-lens' } });
  expect(within(comparison).getByRole('status').textContent).toBe('Blocked: missing Lens throw ratio');
  expect(within(primary).getByRole('status').textContent).toBe('4.800 m – 6.000 m · measured');
  expect(screen.getByTestId('av-viewerDistanceM').textContent).toBe(viewer);
  fireEvent.click(within(primary).getByRole('button', { name: 'Edit primary setup' }));
  expect(screen.getByLabelText('Ceiling height (m)')).toHaveProperty('value', '4.1');
  fireEvent.click(within(comparison).getByRole('button', { name: 'Edit comparison setup' }));
  expect(screen.getByLabelText('Projector lens object')).toHaveProperty('value', 'unknown-lens');
  fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));

  expect(calls).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ key: AV_COMPARISON_KEY })]);
  expect(avOf(read())).toEqual(fixture.primary);
  expect(avOf(read(), AV_COMPARISON_KEY)).toMatchObject({ lensObjectId: 'unknown-lens', input: { lensThrowRatio: { state: 'missing' } } });
  expect(within(comparison).getByText('Saved setup')).toBeTruthy();
});
it('binds existing objects, names the missing lens, saves evidence and supports linked keyboard selection', async () => {
  const { read } = mount();
  fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: 'screen' } });
  fireEvent.change(screen.getByLabelText('Projector lens object'), { target: { value: 'lens' } });
  fireEvent.change(screen.getByLabelText('Viewer eye object'), { target: { value: 'viewer' } });
  expect(screen.getByTestId('av-throwDistanceMinM').textContent).toContain('Blocked: missing Lens throw ratio');
  expect(screen.getByTestId('av-viewerDistanceM').textContent).toContain('6.053 m');
  fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '1.5' } });
  expect(screen.getByRole('button', { name: 'Save AV setup' })).toHaveProperty('disabled', true);
  fireEvent.change(screen.getByLabelText('Lens maximum ratio'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Ceiling height (m)'), { target: { value: '3.2' } });
  expect(screen.getByTestId('av-throwDistanceMinM').textContent).toContain('6.000 m');
  expect(screen.getByTestId('av-screenTopCeilingClearanceM').textContent).toContain('assumed');
  const plan = screen.getByRole('group', { name: 'AV plan (X/Z) · metres' });
  const elevation = screen.getByRole('group', { name: 'AV elevation (X/Y) · metres' });
  const button = within(plan).getByRole('button', { name: 'Select Screen Fixture screen in plan' });
  act(() => button.focus()); fireEvent.keyDown(button, { key: 'Enter' });
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(within(elevation).getByRole('button', { name: 'Select Screen Fixture screen in elevation' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('AV setup saved'));
  expect(avOf(read())).toMatchObject({ screenObjectId: 'screen', lensObjectId: 'lens', viewerObjectId: 'viewer' });
  fireEvent.click(screen.getByRole('button', { name: 'Mark lens ratio missing' }));
  fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '1.5' } });
  fireEvent.change(screen.getByLabelText('Lens maximum ratio'), { target: { value: '2' } });
  expect(screen.getByRole('status').textContent).toBe('AV setup saved');
  expect(screen.getByRole('button', { name: 'Save AV setup' })).toHaveProperty('disabled', true);
});
it('refuses reversed/blank ratios and keeps a generated source assumed without editing geometry', () => {
  const scene = avScene(); scene.objects[0].provenance = 'visual only';
  scene.settings = applyOps(scene, [avOp(avSetup(scene, false))]).settings;
  const objects = JSON.stringify(scene.objects), { read } = mount(scene);
  expect(screen.getByLabelText('Screen width evidence').getAttribute('value')).not.toBe('measured');
  expect(within(screen.getByLabelText('Screen width evidence')).getByRole('option', { name: 'Measured' })).toHaveProperty('disabled', true);
  expect(screen.getByTestId('av-throwDistanceMinM').textContent).toContain('assumed');
  fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '3' } });
  expect(screen.getByRole('alert').textContent).toContain('valid ratio range');
  expect(screen.getByRole('button', { name: 'Save AV setup' })).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('button', { name: 'Mark lens ratio missing' }));
  expect(screen.getByTestId('av-throwDistanceMaxM').textContent).toContain('Blocked: missing Lens throw ratio');
  fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));
  expect(JSON.stringify(read().objects)).toBe(objects);
});
it('is absent for existing scenes without an opted-in preset and respects disabled editing', () => {
  const scene = avScene(); scene.settings = {};
  const view = render(<AvInspector scene={scene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  expect(screen.queryByTestId('av-inspector')).toBeNull(); view.unmount();
  mount(avScene(), true);
  expect(screen.getByLabelText('Screen object').matches(':disabled')).toBe(true);
});
it('downgrades an edited measured ratio instead of retaining its old measurement label', () => {
  const scene = avScene(); scene.settings = applyOps(scene, [avOp(avSetup(scene))]).settings;
  const { read } = mount(scene);
  expect((screen.getByLabelText('Lens throw ratio evidence') as HTMLSelectElement).value).toBe('measured');
  fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '1.6' } });
  expect((screen.getByLabelText('Lens throw ratio evidence') as HTMLSelectElement).value).toBe('assumed');
  expect((screen.getByLabelText('Lens throw ratio source') as HTMLSelectElement).value).toBe('estimate');
  expect(screen.getByTestId('av-throwDistanceMinM').textContent).toContain('assumed');
  fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));
  expect(avOf(read())!.input.lensThrowRatio).toMatchObject({ state: 'assumed', source: 'estimate', value: { min: 1.6, max: 2 } });
});
it('does not acknowledge an optimistic write and retains the draft after refusal', async () => {
  const seed = avScene(); let refuse!: () => void;
  function Harness() {
    const [scene, setScene] = useState(seed), [pending, setPending] = useState(false), [refused, setRefused] = useState<RefusedEdit | null>(null);
    return <AvInspector scene={scene} selected={[]} onSelect={vi.fn()} disabled={pending} refused={refused} onEdit={ops => {
      setPending(true); setScene(applyOps(seed, ops));
      refuse = () => { setScene(seed); setRefused({ ops, message: 'Recorded AV write refusal', time: new Date().toISOString() }); setPending(false); };
    }} />;
  }
  render(<Harness />); fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: 'screen' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));
  expect(screen.getByRole('status').textContent).toBe('Saving AV setup…');
  act(() => refuse());
  expect((await screen.findByRole('alert')).textContent).toContain('Recorded AV write refusal');
  expect((screen.getByLabelText('Screen object') as HTMLSelectElement).value).toBe('screen');
  expect(screen.getByRole('status').textContent).toBe('AV changes are not saved');
  expect(screen.getByRole('button', { name: 'Save AV setup' })).toHaveProperty('disabled', false);
});
it('does not acknowledge an optimistic write while a server hold keeps it unsaved', async () => {
  const seed = avScene(); let hold!: () => void;
  function Harness() {
    const [scene, setScene] = useState(seed), [pending, setPending] = useState(false), [unsaved, setUnsaved] = useState(false);
    return <AvInspector scene={scene} selected={[]} onSelect={vi.fn()} disabled={pending} unsaved={unsaved} unsavedReason={unsaved ? 'Recorded AV persistence unavailable' : null} onEdit={ops => {
      setPending(true); setScene(applyOps(seed, ops));
      hold = () => { setPending(false); setUnsaved(true); };
    }} />;
  }
  render(<Harness />); fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: 'screen' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));
  expect(screen.getByRole('status').textContent).toBe('Saving AV setup…');
  act(() => hold());
  expect((await screen.findByRole('alert')).textContent).toContain('Recorded AV persistence unavailable');
  expect((screen.getByLabelText('Screen object') as HTMLSelectElement).value).toBe('screen');
  expect(screen.getByRole('status').textContent).toBe('AV changes are not saved');
});
it('keeps what is typed while an earlier save is held, whatever becomes of that save', () => {
  for (const end of ['accepted', 'another reason', 'discarded'] as const) {
    const seed = avScene(); let set!: (next: { scene: ReturnType<typeof avScene>; unsaved: boolean; reason?: string }) => void, shown = seed;
    const Harness = () => {
      const [state, setState] = useState<{ scene: ReturnType<typeof avScene>; unsaved: boolean; reason?: string }>({ scene: seed, unsaved: false }); set = setState;
      return <AvInspector scene={state.scene} selected={[]} onSelect={vi.fn()} disabled={false} unsaved={state.unsaved} unsavedReason={state.reason} onEdit={ops => {
        shown = applyOps(seed, ops); setState({ scene: shown, unsaved: true, reason: 'Server error' });
      }} />;
    };
    render(<Harness />); fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
    fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: 'screen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save AV setup' }));
    expect(screen.getByText(/Evidence source: pending write/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Ceiling height (m)'), { target: { value: '3.7' } });
    act(() => set(end === 'accepted' ? { scene: shown, unsaved: false } : end === 'discarded' ? { scene: seed, unsaved: false } : { scene: shown, unsaved: true, reason: 'No connection' }));
    expect((screen.getByLabelText('Ceiling height (m)') as HTMLInputElement).value, end).toBe('3.7');
    expect(screen.getByRole('status').textContent, end).toBe('AV changes are not saved');
    cleanup();
  }
});
it('shows a measured fit from independent hand values and removes it when the measurement basis changes', async () => {
  // Hand values from the fixture coordinates alone (screen 4 x 2.25 m centred at
  // (0, 2, 0) facing +Z, lens at (0, 2, 7) with ratio 1.5–2, viewer eye at (0, 1.2, 6)).
  const hand = {
    throwMin: (4 * 1.5).toFixed(3), throwMax: (4 * 2).toFixed(3), lensToPlane: (7 - 0).toFixed(3),
    viewer: Math.hypot(6, 2 - 1.2).toFixed(3), span: (2 * Math.atan(2 / 6) * 180 / Math.PI).toFixed(3),
  };
  const seed = avScene(); seed.settings = applyOps(seed, [avOp(avSetup(seed))]).settings;
  const snapshot = structuredClone(seed); // what a frozen take holds
  let push!: (next: Scene) => void;
  function Harness() {
    const [scene, setScene] = useState(seed); push = setScene;
    return <AvInspector scene={scene} selected={[]} onSelect={vi.fn()} disabled={false} onEdit={ops => setScene(s => ({ ...applyOps(s, ops), revision: s.revision + 1 }))} />;
  }
  render(<Harness />); fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  const row = (id: string) => screen.getByTestId(`av-${id}`).textContent!;
  const measuredFit = () => {
    expect((screen.getByLabelText('Screen width evidence') as HTMLSelectElement).value).toBe('measured');
    expect((screen.getByLabelText('Lens throw ratio evidence') as HTMLSelectElement).value).toBe('measured');
    expect(row('throwDistanceMinM')).toBe(`Throw distance, shortest · measured${hand.throwMin} m`);
    expect(row('throwDistanceMaxM')).toContain(`· measured${hand.throwMax} m`);
    expect(row('lensNormalDistanceM')).toContain(`· measured${hand.lensToPlane} m`);
    expect(row('viewerDistanceM')).toContain(`· measured${hand.viewer} m`);
    expect(row('viewerHorizontalSpanDeg')).toContain(`· measured${hand.span} degrees`);
    expect(row('lensWithinThrowRange')).toMatch(/^Lens within throw range · measuredYes yes\/no/);
    // An estimated ceiling stays assumed beside measured inputs.
    expect(row('screenTopCeilingClearanceM')).toContain('· assumed');
  };
  measuredFit();
  expect(screen.getByText(/Evidence source: saved/).textContent).toContain('saved');

  // 1. The screen is resized in Studio after it was surveyed.
  act(() => push({ ...applyOps(seed, [{ type: 'resize', id: 'screen', size: { width: 5, depth: .1, height: 2.25 } }]), revision: 2 }));
  expect((screen.getByLabelText('Screen width evidence') as HTMLSelectElement).value).toBe('assumed');
  expect(row('throwDistanceMinM')).toBe(`Throw distance, shortest · assumed${(5 * 1.5).toFixed(3)} m`);
  expect(row('lensWithinThrowRange')).not.toContain('· measured');

  // 2. Another client rebinds the projector through a raw settings write, keeping every claim.
  act(() => push({ ...applyOps(seed, [avOp({ ...avOf(seed)!, lensObjectId: 'unknown-lens' })]), revision: 3 }));
  expect(row('lensWithinThrowRange').startsWith('Lens within throw range · blockedBlocked: missing Lens throw ratio')).toBe(true);
  expect(row('throwDistanceMinM')).toBe('Throw distance, shortest · blockedBlocked: missing Lens throw ratio');
  expect(screen.getByRole('list', { name: 'Unresolved AV questions' }).textContent).toContain('Lens throw ratio (ratio) is missing');

  // 3. A frozen take holding the surveyed state is restored: the measured fit returns unchanged.
  act(() => push({ ...structuredClone(snapshot), revision: 4 }));
  measuredFit();

  // 4. An unsaved edit that changes the basis, then the dialog's own revert.
  fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '1.6' } });
  expect(row('lensWithinThrowRange')).toContain('· assumed');
  fireEvent.click(screen.getByRole('button', { name: 'Discard AV changes' }));
  measuredFit();
});
it('keeps a removed journey zone/route visible as a stale AV reference instead of "no zone" or None (#136)', () => {
  const seed = avScene(), setup = avSetup(seed, false);
  const plan = seed.settings['lens-experience'] as { zones: { id: string; name: string }[] };
  plan.zones = [{ ...structuredClone(savedZone), id: 'zone-entry', name: 'Arrival hall' }] as never;
  setup.zoneId = 'zone-removed'; setup.routeId = 'route-removed'; seed.settings['lens-av'] = setup;
  const before = structuredClone(setup);
  function Harness() {
    return <AvInspector scene={seed} selected={[]} onSelect={() => {}} disabled={false} onEdit={() => {}}
      journey={{ routeId: null, stopId: null, zoneId: 'zone-entry', segmentId: null }} />;
  }
  render(<Harness />); fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  const context = screen.getByRole('region', { name: 'Journey AV context' }).textContent!;
  expect(context).toContain('Selected journey zone: Arrival hall');
  expect(context).toContain('belong to a missing zone (zone-removed); its evidence is not moved to another zone');
  expect(context).not.toContain('no zone');
  const zone = screen.getByLabelText('AV zone') as HTMLSelectElement, route = screen.getByLabelText('AV route') as HTMLSelectElement;
  expect(zone.value).toBe('zone-removed'); expect(zone.selectedOptions[0].textContent).toBe('Missing zone · zone-removed'); expect(zone.selectedOptions[0].disabled).toBe(true);
  expect(route.value).toBe('route-removed'); expect(route.selectedOptions[0].textContent).toBe('Missing route · route-removed');
  const questions = within(screen.getByRole('list', { name: 'Unresolved AV questions' })).getAllByRole('listitem').map(li => li.textContent);
  expect(questions).toEqual(expect.arrayContaining(['Selected zone is missing', 'Selected route is missing']));
  expect(screen.getByRole('status').textContent).toBe('AV setup saved');
  expect(seed.settings['lens-av']).toEqual(before);
});
const savedZone = { kind: 'experience', outline: [{ x: -7, z: -3 }, { x: -5, z: -3 }, { x: -5, z: -1 }, { x: -7, z: -1 }], objectIds: [], notes: '' };
it('keeps measured/assumed evidence and the measured basis of imperial display when the journey selection switches (#136, #135)', () => {
  const seed = avScene(); seed.settings['lens-experience'] = savedPreset(seed);
  const setup = avSetup(seed); setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey';
  seed.settings = applyOps(seed, [avOp(setup)]).settings;
  const before = structuredClone(avOf(seed));
  const visit = (stopId: string, zoneId: string) => ({ routeId: 'route-journey', stopId, zoneId, segmentId: null });
  const view = (journey: ReturnType<typeof visit>) => <AvInspector scene={seed} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} journey={journey} />;
  const { rerender } = render(view(visit('stop-arrival', 'zone-entry')));
  fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  const states = () => ['Screen width', 'Lens throw ratio', 'Ceiling height'].map(l => (screen.getByLabelText(`${l} evidence`) as HTMLSelectElement).value);
  const snapshot = () => ({ states: states(), min: screen.getByTestId('av-throwDistanceMinM').textContent, status: screen.getByRole('status').textContent });
  const metric = snapshot();
  expect(metric).toEqual({ states: ['measured', 'measured', 'assumed'], min: 'Throw distance, shortest · measured6.000 m', status: 'AV setup saved' });
  for (const [stopId, zoneId] of [['stop-immersive', 'zone-immersive-exit'], ['stop-return', 'zone-entry'], ['stop-arrival', 'zone-entry']] as const) {
    rerender(view(visit(stopId, zoneId)));
    expect(snapshot()).toEqual(metric);
    expect(screen.getByRole('region', { name: 'Journey AV context' }).textContent).toContain(zoneId === 'zone-entry' ? 'associated with this zone' : 'belong to Entry');
  }
  try {
    act(() => setDisplayUnits('imperial'));
    const imperial = `Throw distance, shortest · measured${formatLengthIn(6, 'imperial', 3)}`;
    expect(screen.getByTestId('av-throwDistanceMinM').textContent).toBe(imperial);
    rerender(view(visit('stop-immersive', 'zone-immersive-exit')));
    expect(screen.getByTestId('av-throwDistanceMinM').textContent).toBe(imperial);
    expect(states()).toEqual(metric.states);
  } finally { act(() => setDisplayUnits('metric')); }
  expect(avOf(seed)).toEqual(before);
});
it('places plan and elevation markers by hand-checked scale after the scene dimensions change (#135)', () => {
  // scale = min(280 / width, 100 / depth) in plan, min(280 / width, 100 / height) in elevation;
  // plan (160 + x·s, 70 + z·s), elevation (160 + x·s, 120 − y·s). The viewer is moved to x = 3 m.
  const at = (bounds: Scene['bounds']) => {
    const scene = avScene(); scene.bounds = bounds;
    scene.objects = scene.objects.map(o => o.id === 'viewer' ? { ...o, position: { x: 3, y: 1.2, z: 6 } } : o);
    scene.settings['lens-av'] = avSetup(scene, false);
    return scene;
  };
  const marker = (view: string, role: string, name: string) => {
    const circle = screen.getByRole('button', { name: `Select ${role} ${name} in ${view}` }).querySelector('circle')!;
    return [Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy'))];
  };
  const { rerender } = render(<AvInspector scene={at({ width: 20, depth: 20, height: 8 })} selected={[]} onSelect={() => {}} onEdit={() => {}} disabled={false} />);
  fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  // 20 × 20 × 8 m: plan s = min(14, 5) = 5; elevation s = min(14, 12.5) = 12.5.
  expect(marker('plan', 'Viewer eye', 'Fixture viewer')).toEqual([175, 100]);
  expect(marker('plan', 'Projector lens', 'Fixture lens')).toEqual([160, 105]);
  expect(marker('elevation', 'Viewer eye', 'Fixture viewer')).toEqual([197.5, 105]);
  expect(marker('elevation', 'Screen', 'Fixture screen')).toEqual([160, 95]);
  rerender(<AvInspector scene={at({ width: 40, depth: 10, height: 4 })} selected={[]} onSelect={() => {}} onEdit={() => {}} disabled={false} />);
  // 40 × 10 × 4 m: plan s = min(7, 10) = 7; elevation s = min(7, 25) = 7.
  expect(marker('plan', 'Viewer eye', 'Fixture viewer')).toEqual([181, 112]);
  expect(marker('plan', 'Projector lens', 'Fixture lens')).toEqual([160, 119]);
  const [ex, ey] = marker('elevation', 'Viewer eye', 'Fixture viewer');
  expect(ex).toBe(181); expect(ey).toBeCloseTo(111.6, 9);
  expect(marker('elevation', 'Screen', 'Fixture screen')).toEqual([160, 106]);
});
it('blocks throw after the lens binding is removed and needs a fresh ratio when it is restored, in either display unit (#135)', () => {
  const seed = avScene(); seed.settings = applyOps(seed, [avOp(avSetup(seed))]).settings;
  const row = (id: string) => screen.getByTestId(`av-${id}`).textContent!;
  try {
    for (const units of ['metric', 'imperial'] as const) {
      setDisplayUnits(units); cleanup();
      render(<AvInspector scene={seed} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} />);
      fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
      expect(row('throwDistanceMinM')).toBe(`Throw distance, shortest · measured${units === 'metric' ? '6.000 m' : formatLengthIn(6, 'imperial', 3)}`);
      // 35. Removing the lens after a result was computed blocks it and names the missing input.
      fireEvent.change(screen.getByLabelText('Projector lens object'), { target: { value: '' } });
      expect(row('throwDistanceMinM')).toBe('Throw distance, shortest · blockedBlocked: missing Lens throw ratio');
      expect(row('lensNormalDistanceM')).toContain('Blocked: missing Lens throw ratio, Lens position');
      expect(screen.getByRole('list', { name: 'Unresolved AV questions' }).textContent).toContain('Lens position (m) is missing');
      // 36. Restoring the same lens does not resurrect the ratio; re-entering it returns the result in the display unit.
      fireEvent.change(screen.getByLabelText('Projector lens object'), { target: { value: 'lens' } });
      expect(row('throwDistanceMinM')).toBe('Throw distance, shortest · blockedBlocked: missing Lens throw ratio');
      fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '1.5' } });
      fireEvent.change(screen.getByLabelText('Lens maximum ratio'), { target: { value: '2' } });
      expect(row('throwDistanceMinM')).toBe(`Throw distance, shortest · assumed${units === 'metric' ? '6.000 m' : formatLengthIn(6, 'imperial', 3)}`);
      expect(row('throwDistanceMaxM')).toContain(units === 'metric' ? '8.000 m' : formatLengthIn(8, 'imperial', 3));
      // Inputs stay canonical metres whatever the display unit.
      expect((screen.getByLabelText('Lens position evidence') as HTMLSelectElement).value).toBe('assumed');
      expect(screen.getByRole('status').textContent).toBe('AV changes are not saved');
    }
  } finally { setDisplayUnits('metric'); }
});
it('recomputes with a changed screen and kept lens ratio, blocks on missing width, drops stale results on invalid input and keeps AV zone on a viewer swap after a zone switch (#135, #136)', async () => {
  const { selectJourneyStop } = await import('./journey-selection');
  const seed = avScene();
  seed.objects.push({ ...seed.objects[0], id: 'screen-2', name: 'Second screen', position: { x: 0, y: 2, z: -1 }, size: { width: 3, depth: .1, height: 1.7 } });
  seed.settings['lens-experience'] = savedPreset(seed);
  seed.settings = applyOps(seed, [avOp(avSetup(seed))]).settings;
  const plan = savedPreset(seed), row = (id: string) => screen.getByTestId(`av-${id}`).textContent!;
  const view = (stopId: string) => <AvInspector scene={seed} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} journey={selectJourneyStop(plan, stopId)} onJourneyZone={vi.fn()} />;
  const { rerender } = render(view('stop-arrival'));
  fireEvent.click(screen.getByText('AV inspector · evidence and geometry'));
  // 41. Another screen, same lens: throw follows the new width (3 m × 1.5–2), the lens ratio keeps its evidence,
  // and the fit is re-evaluated against the new screen plane (8 m / 3 m = 2.667 > 2).
  fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: 'screen-2' } });
  expect(row('throwDistanceMinM')).toBe('Throw distance, shortest · assumed4.500 m');
  expect(row('throwDistanceMaxM')).toContain('· assumed6.000 m');
  expect((screen.getByLabelText('Lens throw ratio evidence') as HTMLSelectElement).value).toBe('measured');
  expect(row('lensWithinThrowRange')).toMatch(/^Lens within throw range · assumedNo yes\/no/);
  // 44. Measured → missing width: unbinding the screen blocks every screen-dependent result by name.
  fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: '' } });
  expect(row('throwDistanceMinM')).toBe('Throw distance, shortest · blockedBlocked: missing Screen width');
  expect(row('viewerDistanceM')).toContain('Blocked: missing Screen width, Screen height, Screen placement');
  expect(screen.getByRole('list', { name: 'Unresolved AV questions' }).textContent).toContain('Screen width (m) is missing');
  // 45. Invalid input removes every computed value rather than showing the last valid one.
  fireEvent.change(screen.getByLabelText('Screen object'), { target: { value: 'screen' } });
  expect(row('throwDistanceMinM')).toContain('6.000 m');
  fireEvent.change(screen.getByLabelText('Lens minimum ratio'), { target: { value: '3' } });
  expect(screen.queryByTestId('av-throwDistanceMinM')).toBeNull();
  expect(screen.queryByRole('group', { name: /AV plan/ })).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('valid ratio range');
  fireEvent.click(screen.getByRole('button', { name: 'Discard AV changes' }));
  // 42. Switching the journey to another zone, then swapping the viewer: viewing results follow the new
  // viewer (√(3² + 7²) = 7.616 m), and the AV evidence stays with its own zone association.
  rerender(view('stop-immersive'));
  expect(screen.getByRole('region', { name: 'Journey AV context' }).textContent).toContain('Selected journey zone: Immersive room / Exit · Stop 2.');
  fireEvent.change(screen.getByLabelText('Viewer eye object'), { target: { value: 'unknown-lens' } });
  expect(row('viewerDistanceM')).toContain('· assumed7.616 m');
  expect((screen.getByLabelText('AV zone') as HTMLSelectElement).value).toBe('');
  expect(screen.getByRole('region', { name: 'Journey AV context' }).textContent).toContain('Selecting a stop does not reassign or save AV evidence.');
});
