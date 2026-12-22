import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CadPartSpec, CadSolid } from "@shared/cad-part";
import type { CadApplyInput, SavedCadParams } from "@shared/native-cad/saved";
import type { SceneObject } from "@shared/scene";
import { lengthInput, parseLength, type DisplayUnits } from "@shared/units";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { viewportBridge } from "./viewport-bridge";

export interface CadOpeningPreview {
  spec: CadPartSpec;
  solids: CadSolid[];
}

/** The quick field changes an existing enclosed, through-depth opening. A
 * recipe with several bodies, cuts or instances keeps the general editor. */
export function editableCadOpening(saved: SavedCadParams, object: SceneObject) {
  const recipe = saved.recipe;
  if (recipe.version !== 1 || recipe.components.length !== 1 || !object.visible) return null;
  const component = recipe.components[0];
  const cut = component.subtract[0];
  if (component.repeat || component.subtract.length !== 1 || !cut?.id) return null;
  const epsilon = 1e-9;
  const minimumWidth = recipe.minimumFeature;
  const maximumWidth = component.size.width - 2 * (Math.abs(cut.center.x) + minimumWidth);
  const heightLimit = component.size.height - 2 * (Math.abs(cut.center.y) + minimumWidth);
  if (cut.size.depth / 2 + epsilon < component.size.depth / 2 + Math.abs(cut.center.z) ||
      cut.size.width > maximumWidth + epsilon || cut.size.height > heightLimit + epsilon ||
      (["width", "height", "depth"] as const).some(axis => Math.abs(component.size[axis] - object.size[axis]) > epsilon)) return null;
  return { recipe, component, cut, minimumWidth, maximumWidth };
}

function resizeCadOpening(opening: NonNullable<ReturnType<typeof editableCadOpening>>, width: number): CadPartSpec {
  return { ...opening.recipe, components: [{ ...opening.component, subtract: [{ ...opening.cut, size: { ...opening.cut.size, width } }] }] };
}

type Preview = CadOpeningPreview & { width: number; revision: number; operationId: string };
const boundsLine = (width: number, height: number, depth: number, units: DisplayUnits) =>
  [width, height, depth].map(value => formatLength(value, units, 2)).join(" × ");

export function CadOpeningEditor({ object, saved, opening, revision, active, blocked, busy, onStart, onInput, onPreview, onApply }: {
  object: SceneObject;
  saved: SavedCadParams;
  opening: NonNullable<ReturnType<typeof editableCadOpening>>;
  revision: number;
  active: boolean;
  blocked: boolean;
  busy: boolean;
  onStart: () => void;
  onInput: () => void;
  onPreview: (spec: CadPartSpec) => Promise<CadOpeningPreview | undefined>;
  onApply: (input: CadApplyInput) => void;
}) {
  const units = useDisplayUnits();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{ text: string; units: DisplayUnits } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [invalid, setInvalid] = useState(false);
  const hintId = useId();
  const returnFocus = useRef(false);
  const lastSent = useRef<string>();
  const editButton = useRef<HTMLButtonElement>(null);
  const widthField = useRef<HTMLInputElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const currentWidth = opening.cut.size.width;
  const draftUnits = draft?.units ?? units;
  const text = draft?.text ?? lengthInput(currentWidth, units);
  const width = draft ? parseLength(draft.text, draftUnits) : currentWidth;
  const stale = !!preview && (preview.revision !== revision || preview.operationId !== saved.operationId);
  const matches = !!preview && !stale && preview.width === width;
  const canApply = matches && !blocked;
  const limitMessage = `Enter an opening width from ${formatLength(opening.minimumWidth, draftUnits, 3)} to ${formatLength(opening.maximumWidth, draftUnits, 3)}.`;

  useEffect(() => {
    if (editing) widthField.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (!editing && active && !blocked && returnFocus.current) {
      returnFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing, active, blocked]);
  useEffect(() => {
    if (!lastSent.current || lastSent.current !== saved.operationId) return;
    lastSent.current = undefined;
    setDraft(null);
    setPreview(null);
    setInvalid(false);
    returnFocus.current = true;
    setEditing(false);
  }, [saved.operationId]);

  // Only a current comparison belongs on the canvas. Draw it over the same
  // object pose and asset centre the viewport uses for the saved display mesh.
  const position = object.position, rotation = object.rotation;
  const displayCenter = saved.displayCenterM;
  const component = opening.component, original = opening.cut;
  useEffect(() => {
    if (!editing || !preview || stale) return;
    viewportBridge.setOverlay("cad-opening-comparison", three => {
      const group = new three.Group();
      group.position.set(position.x, position.y, position.z);
      group.rotation.set(...([rotation.x, rotation.y, rotation.z].map(three.MathUtils.degToRad) as [number, number, number]), "ZYX");
      for (const solid of preview.solids) {
        const box = new three.BoxGeometry(solid.size.width, solid.size.height, solid.size.depth);
        const wires = new three.WireframeGeometry(box);
        box.dispose();
        const mesh = new three.LineSegments(wires, new three.LineBasicMaterial({ color: 0x53f7cc, opacity: .24, transparent: true, depthTest: false }));
        mesh.position.set(solid.center.x - displayCenter[0], solid.center.y - displayCenter[1], solid.center.z - displayCenter[2]);
        group.add(mesh);
      }
      const x = component.position.x + original.center.x - displayCenter[0];
      const y = component.position.y + original.center.y - displayCenter[1];
      const z = component.position.z + component.size.depth / 2 - displayCenter[2] + .001;
      const bottom = y - original.size.height / 2, top = y + original.size.height / 2;
      function edges(width: number, dashed: boolean) {
        const left = x - width / 2, right = x + width / 2;
        const geometry = new three.BufferGeometry().setFromPoints([
          new three.Vector3(left, bottom, z), new three.Vector3(right, bottom, z),
          new three.Vector3(right, top, z), new three.Vector3(left, top, z), new three.Vector3(left, bottom, z),
        ]);
        const material = dashed
          ? new three.LineDashedMaterial({ color: 0xe6e9ec, dashSize: .06, gapSize: .045, depthTest: false })
          : new three.LineBasicMaterial({ color: 0x53f7cc, depthTest: false });
        const line = new three.Line(geometry, material);
        line.computeLineDistances();
        return line;
      }
      group.add(edges(currentWidth, true), edges(preview.width, false));
      const right = x + Math.max(currentWidth, preview.width) / 2;
      const offset = Math.min(.12, component.size.width * .08);
      const marker = new three.BufferGeometry().setFromPoints([
        new three.Vector3(right, bottom, z), new three.Vector3(right + offset, bottom, z),
        new three.Vector3(right + offset, top, z), new three.Vector3(right, top, z),
      ]);
      group.add(new three.Line(marker, new three.LineBasicMaterial({ color: 0xe6e9ec, depthTest: false })));
      return group;
    });
    return () => viewportBridge.setOverlay("cad-opening-comparison", null);
  }, [editing, preview, stale, position, rotation, displayCenter, component, original, currentWidth]);

  function start() {
    onStart();
    setEditing(true);
  }
  function cancel() {
    setDraft(null);
    setPreview(null);
    setInvalid(false);
    onInput();
    returnFocus.current = true;
    setEditing(false);
  }
  async function evaluate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || width === currentWidth) return;
    if (width === null || width < opening.minimumWidth || width > opening.maximumWidth + 1e-9) {
      setInvalid(true);
      widthField.current?.focus();
      return;
    }
    setInvalid(false);
    const result = await onPreview(resizeCadOpening(opening, width));
    if (result) setPreview({ ...result, width, revision, operationId: saved.operationId });
  }
  function apply() {
    if (!canApply || !preview) return;
    const operationId = crypto.randomUUID();
    lastSent.current = operationId;
    onApply({ operationId, objectId: object.id, baseRevision: preview.revision, spec: preview.spec });
  }
  useShortcut({ id: "studio-edit-cad-opening", key: "", label: "CAD: edit opening", enabled: () => active && !blocked && !editing, run: start });
  useShortcut({ id: "studio-cancel-cad-opening", key: "", label: "CAD: cancel opening edit", enabled: () => active && !blocked && editing, run: cancel });
  useShortcut({ id: "studio-preview-cad-opening", key: "", label: "CAD: focus opening preview", enabled: () => active && !blocked && editing && width !== currentWidth, run: () => previewButton.current?.focus() });
  useShortcut({ id: "studio-apply-cad-opening", key: "", label: "CAD: focus Apply opening", enabled: () => active && canApply, run: () => applyButton.current?.focus() });

  return (
    <section aria-label="Opening edit" className="space-y-2 rounded-md border bg-card p-3">
      <h3 className="font-serif text-2xl leading-none">Opening</h3>
      <p role="status" className="text-muted-foreground">Saved width {formatLength(currentWidth, units, 2)}. Fixed height {formatLength(original.size.height, units, 2)}.</p>
      {!editing && <Button type="button" ref={editButton} variant="outline" className="min-h-11 sm:min-h-9"
        disabled={blocked} onClick={start}>Edit opening</Button>}
      {editing && (
        <form onSubmit={event => void evaluate(event)} className="space-y-2" aria-busy={busy}>
          <label className="block space-y-1">
            <span>Opening width</span>
            <Input ref={widthField} value={text} type="text" disabled={blocked} aria-invalid={invalid} aria-describedby={hintId}
              className="min-h-11 sm:min-h-9" onChange={event => {
                setInvalid(false);
                setDraft({ text: event.target.value, units: draftUnits });
                onInput();
              }} />
          </label>
          <p className="text-muted-foreground" id={hintId}>Bare values are {draftUnits === "imperial" ? "feet" : "metres"}. Explicit units are accepted.</p>
          {invalid && <p role="alert" className="text-destructive">{limitMessage}</p>}
          {preview && (
            <div role="status" className="space-y-1 rounded-sm border bg-background p-2">
              <p className="font-medium">{formatLength(currentWidth, units, 2)} → {formatLength(preview.width, units, 2)}</p>
              <p className="text-muted-foreground">Outer width × height × depth stays {boundsLine(component.size.width, component.size.height, component.size.depth, units)}.</p>
              <p>{stale ? "Scene changed. Recheck the opening before applying."
                : matches ? "Solid evaluation passed. Canvas shows a tessellated preview."
                : "Showing the last valid tessellated preview. Check the revised width before applying."}</p>
              {!stale && <p className="text-muted-foreground">Dashed edge is saved. Solid edge is proposed.<span className="md:hidden"> Open Viewport to compare.</span></p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" ref={previewButton} size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={blocked || width === currentWidth}>
              {stale ? "Recheck opening" : "Preview opening"}
            </Button>
            <Button type="button" ref={applyButton} size="sm" className="min-h-11 sm:min-h-9" disabled={!canApply} onClick={apply}>Apply opening</Button>
            <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={blocked} onClick={cancel}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
