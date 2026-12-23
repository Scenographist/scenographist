// Shared fixtures for the lens panel tests: a scene, objects and a mounted panel.
import { render, screen } from "@testing-library/react";
import { expect } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryFn } from "@/lib/queryClient";
import { applyOps, validateScene, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { modePanels } from "@/components/studio/mode-panels";
import "./index";

export const base = (discipline: Scene["discipline"], objects: SceneObject[] = [], settings: Scene["settings"] = {}): Scene => ({
  id: "s",
  projectId: "p",
  title: "Test scene",
  discipline,
  revision: 1,
  settings,
  bounds: { width: 20, depth: 16, height: 10 },
  objects,
});
export const obj = (o: Partial<SceneObject> & Pick<SceneObject, "id" | "kind">): SceneObject => ({
  parentId: null,
  name: o.id,
  group: "set",
  role: o.kind,
  params: {},
  position: { x: 0, y: 0.5, z: 0 },
  size: { width: 1, depth: 1, height: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  provenance: "exact",
  ...o,
});
/** jsdom has no SVG geometry: map client pixels 1:1 to plan metres. */
export function stubSvgGeometry() {
  const proto = SVGSVGElement.prototype as unknown as Record<string, unknown>;
  proto.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform(this: { x: number; y: number }) { return { x: this.x, y: this.y }; } });
  proto.getScreenCTM = () => ({ inverse: () => ({}) });
  if (!("PointerEvent" in window))
    (window as unknown as Record<string, unknown>).PointerEvent = class extends MouseEvent {
      pointerId = 1;
    };
}
export const planAt = (label: string) => (x: number, z: number) => ({
  el: screen.getByLabelText(label, { selector: "svg" }),
  init: { clientX: x, clientY: z },
});
export function mount(scene: Scene, mode: Parameters<typeof modePanels>[0], selected: string[] = [], disabled = false) {
  const edits: SceneOp[][] = [];
  const selections: string[] = [];
  const Panel = modePanels(mode, scene.discipline)[0].component;
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  const ui = (s: Scene) => (
    <QueryClientProvider client={client}>
      <Panel scene={s} selected={selected} onSelect={(id) => selections.push(id)} onEdit={(ops) => edits.push(ops)} disabled={disabled} />
    </QueryClientProvider>
  );
  const utils = render(ui(scene));
  return { edits, selections, ...utils, rerender: (s: Scene) => utils.rerender(ui(s)) };
}
/** Every op a panel emits must apply and validate against the real scene rules. */
export function accept(scene: Scene, ops: SceneOp[]) {
  const next = applyOps(scene, ops);
  expect(validateScene(next)).toEqual([]);
  return next;
}
