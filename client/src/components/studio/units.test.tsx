import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LengthInput } from '@/components/ui/length-input';
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { BlockoutFields, Inspector } from "./inspector";
import { formatLength, getDisplayUnits, setDisplayUnits } from "@/lib/units";

const object = {
  id: "box", parentId: null, name: "Platform", group: "set", role: "platform", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false,
} as Scene["objects"][number];
const scene = { id: "s", projectId: "p", title: "Hall", discipline: "architecture", revision: 0, settings: {}, bounds: { width: 10, depth: 8, height: 4 }, objects: [object] } as Scene;

afterEach(() => {
  cleanup();
  setDisplayUnits("metric");
  vi.unstubAllGlobals();
});

it("formats lengths in the open scene's units unless units are given", () => {
  expect(getDisplayUnits()).toBe("metric");
  expect(formatLength(1)).toBe("1.0 m");
  setDisplayUnits("imperial");
  expect(formatLength(1)).toBe(`3' 3 3/8"`);
  expect(formatLength(1, "metric")).toBe("1.0 m");
});

it("re-renders Inspector readouts in feet and inches when the scene switches to imperial", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Inspector scene={scene} object={object} onEdit={() => {}} disabled={false} />
    </QueryClientProvider>,
  );
  expect(screen.getAllByText("1.0 m").length).toBeGreaterThan(0);
  act(() => setDisplayUnits("imperial"));
  expect(screen.getAllByText(`3' 3 3/8"`).length).toBeGreaterThan(0);
  expect(screen.queryByText("1.0 m")).toBeNull();
});

it.each([["an object", object, 1], ["a wall", { ...object, kind: "wall" }, 2]] as const)("keeps the base of %s in place from every Height box", (_name, object, count) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
  const onEdit = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Inspector scene={scene} object={object} onEdit={onEdit} disabled={false} />
    </QueryClientProvider>,
  );
  const boxes = screen.getAllByLabelText(/height/i).filter((el) => el.tagName === "INPUT");
  expect(boxes).toHaveLength(count);
  for (const box of boxes) {
    onEdit.mockClear();
    fireEvent.change(box, { target: { value: "3" } });
    fireEvent.blur(box);
    expect(onEdit).toHaveBeenCalledTimes(1);
    const ops = onEdit.mock.calls[0][0];
    expect(ops).toHaveLength(2);
    expect(ops).toEqual(expect.arrayContaining([
      { type: "resize", id: "box", size: { width: 1, height: 3, depth: 1 } },
      { type: "move", id: "box", position: { x: 0, y: 1.5, z: 0 } },
    ]));
  }
});

it('never writes back rounded display text through repeated switches, blurs or rerenders', () => {
  const commit = vi.fn(), value = -Math.PI / 7;
  const ui = render(<LengthInput aria-label="Signed position" value={value} onCommit={commit} />);
  for (let i=0;i<40;i++) {
    act(() => setDisplayUnits(i%2 ? 'metric' : 'imperial'));
    fireEvent.blur(screen.getByLabelText('Signed position'));
    ui.rerender(<LengthInput aria-label="Signed position" value={value} onCommit={commit} />);
  }
  expect(commit).not.toHaveBeenCalled();
});

it('validates mixed/fractional input and canonical bounds without treating blank as zero', () => {
  const commit=vi.fn();
  render(<LengthInput aria-label="Length" value={1} min={.001} onCommit={commit} />);
  const input=screen.getByLabelText('Length');
  for(const value of ['', '1/0 in', '-2 ft']) {
    fireEvent.change(input,{target:{value}});fireEvent.blur(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(commit).not.toHaveBeenCalled();
  }
  fireEvent.change(input,{target:{value:'1m 3/8 in'}});fireEvent.blur(input);
  expect(commit).toHaveBeenCalledWith(1+.375*.0254);
  expect(input.getAttribute('aria-invalid')).toBe('false');
});

it('asks a phone for number keys only for a size in metres, and reads the comma they may have', () => {
  const commit = vi.fn();
  const ui = render(<><LengthInput aria-label="Size" value={2} positive onCommit={commit} /><LengthInput aria-label="Position" value={2} onCommit={commit} /></>);
  const keys = () => ['Size', 'Position'].map((name) => (screen.getByLabelText(name) as HTMLInputElement).inputMode);
  expect(keys()).toEqual(['decimal', 'text']);
  const type = (name: string, value: string) => { fireEvent.change(screen.getByLabelText(name), { target: { value } }); fireEvent.blur(screen.getByLabelText(name)); };
  type('Size', '2,25');
  expect(commit.mock.calls).toEqual([[2.25]]);
  // With a unit a comma could as well mean thousands.
  type('Size', '1,200 mm'); type('Position', '2,25');
  expect(commit).toHaveBeenCalledTimes(1);
  act(() => setDisplayUnits('imperial'));
  expect(keys()).toEqual(['text', 'text']);
  ui.unmount();
});

const fields = (over: Partial<typeof object>, onEdit: (ops: unknown[]) => void) =>
  render(<BlockoutFields scene={scene} object={{ ...object, ...over } as typeof object} onEdit={onEdit} disabled={false} />);
const visit = (label: string) => { const input = screen.getByLabelText(label) as HTMLInputElement; fireEvent.focus(input); fireEvent.blur(input); return input; };

it('shows readable sizes, elevation and rotation, and focus or blur writes nothing (#840)', () => {
  const onEdit = vi.fn();
  // Elevation is 0.15 + 2.8e-17 - 0.3/2: residue around zero. Rotation has more digits than the old field showed.
  const ui = fields({ size: { width: 3.8, depth: 2.9999999999999996, height: 0.30000000000000004 },
    position: { x: 0, y: 0.15000000000000005, z: 0 }, rotation: { x: 0, y: 12.34567, z: 0 } }, onEdit);
  expect(visit('Depth').value).toBe('3');
  expect(visit('Height').value).toBe('0.3');
  expect(visit('Elevation').value).toBe('0');
  expect(visit('Rotation').value).toBe('12.34567');
  expect(visit('Width').value).toBe('3.8');
  expect(ui.container.textContent).toContain('0.0 m');
  expect(ui.container.textContent).not.toMatch(/e-1/);
  act(() => setDisplayUnits('imperial'));
  for (const label of ['Width', 'Depth', 'Height', 'Elevation']) visit(label);
  expect(onEdit).not.toHaveBeenCalled();
});

it('treats the same length written another way as no edit, and keeps a real edit exact (#840)', () => {
  const onEdit = vi.fn();
  fields({ size: { width: 1, depth: 2.9999999999999996, height: 1 } }, onEdit);
  const depth = screen.getByLabelText('Depth') as HTMLInputElement;
  for (const text of ['3.00', '3 m', '300 cm', '3']) {
    fireEvent.change(depth, { target: { value: text } }); fireEvent.blur(depth);
    expect(depth.value).toBe('3');
  }
  expect(onEdit).not.toHaveBeenCalled();
  fireEvent.change(depth, { target: { value: '3.000000001' } }); fireEvent.blur(depth);
  expect(onEdit).toHaveBeenCalledExactlyOnceWith([{ type: 'resize', id: 'box', size: { width: 1, depth: 3.000000001, height: 1 } }]);
});

it('refuses zero and negative sizes in plain words and accepts very small ones (#840)', () => {
  const onEdit = vi.fn();
  fields({}, onEdit);
  const width = () => screen.getByLabelText('Width') as HTMLInputElement;
  const enter = (value: string) => { fireEvent.change(width(), { target: { value } }); fireEvent.blur(width()); };
  for (const value of ['-1', '0', '0 mm']) {
    enter(value);
    expect(screen.getByRole('alert').textContent).toBe('Length must be more than 0, for example 0.5 m or 5 mm.');
  }
  act(() => setDisplayUnits('imperial'));
  enter('-1');
  expect(screen.getByRole('alert').textContent).toBe('Length must be more than 0, for example 2\' 6" or 1/8".');
  expect(onEdit).not.toHaveBeenCalled();
  act(() => setDisplayUnits('metric'));
  enter('0.000001');
  expect(onEdit).toHaveBeenCalledExactlyOnceWith([{ type: 'resize', id: 'box', size: { width: 0.000001, depth: 1, height: 1 } }]);
});

it('states other bounds with a unit', () => {
  render(<LengthInput aria-label="Length" value={1} min={0.01} max={5} onCommit={vi.fn()} />);
  const input = screen.getByLabelText('Length');
  fireEvent.change(input, { target: { value: '9' } }); fireEvent.blur(input);
  expect(screen.getByRole('alert').textContent).toBe('Length must be at least 0.01 m and at most 5 m.');
});

it('does not write a rotation whose field hides arithmetic residue (#840)', () => {
  const onEdit = vi.fn();
  fields({ rotation: { x: 0, y: 29.999999999999996, z: 0 } }, onEdit);
  expect(visit('Rotation').value).toBe('30');
  expect(onEdit).not.toHaveBeenCalled();
  const input = screen.getByLabelText('Rotation');
  fireEvent.change(input, { target: { value: '30.125' } }); fireEvent.blur(input);
  expect(onEdit).toHaveBeenCalledExactlyOnceWith([{ type: 'rotate', id: 'box', rotation: { x: 0, y: 30.125, z: 0 } }]);
});

it('reads a length as it is typed by the same rule that saves it', () => {
  const drafts = vi.fn(), commits = vi.fn();
  render(<LengthInput aria-label="Aperture width" value={2.0000000000000004} units="metric" positive max={3} onDraft={drafts} onCommit={commits} />);
  const field = screen.getByLabelText('Aperture width');
  for (const [text, means] of [['0', null], ['-1', null], ['3.01', null], ['wide', null], ['0.000001', 0.000001], ['2.2', 2.2], ['2.00 m', 2.0000000000000004]] as const) {
    fireEvent.change(field, { target: { value: text } });
    expect(drafts, text).toHaveBeenLastCalledWith(means);
    if (means === null) { fireEvent.blur(field); expect(commits, text).not.toHaveBeenCalled(); }
  }
  fireEvent.blur(field);
  expect(commits).not.toHaveBeenCalled(); // "2.00 m" is the stored length
});
