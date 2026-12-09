import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import '@shared/registrations';
import { applyOps, type Scene, type SceneOp } from '@shared/scene';
import { avScene, avSetup } from '../../../../tests/fixtures/experience/av';
import { avOf, avOp } from '@shared/lens/experience/av-scene';
import { AvInspector } from './av-inspector';
import type { RefusedEdit } from '@/hooks/use-scene';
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
