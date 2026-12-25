import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LengthInput } from '@/components/ui/length-input';
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { Inspector } from "./inspector";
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

it.each([["an object", object, 1], ["a wall", { ...object, kind: "wall" }, 2]] as const)("keeps the lower end of %s in place from every Height box", (_name, object, count) => {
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
