import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import type { Scene, SceneObject } from "@shared/scene";
import { Viewport } from "@/components/studio/viewport";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CommandPalette } from "@/components/command-palette";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";

/**
 * #156 field-mode PROTOTYPE. Development-only (/dev/field-mode), tree-shaken
 * from production like the gallery. It follows the unsigned #158 candidate
 * wireframes and is not the shipped Studio: Studio, its selection/focus rules
 * (#137) and the review layout are untouched. Synthetic scene only.
 */
const part = (id: string, name: string, x: number, z: number, size: SceneObject["size"], provenance: SceneObject["provenance"]): SceneObject => ({
  id, parentId: null, name, group: "set", role: "", kind: "box", params: {},
  position: { x, y: size.height / 2, z }, size, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance,
});
export const fieldScene: Scene = {
  id: "field-fixture", projectId: "field-fixture", title: "Acceptance audit scene", discipline: "stage", revision: 1, settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [
    part("plinth", "Sculpture plinth", -4, 0, { width: 1.2, depth: 1.2, height: 0.9 }, "exact"),
    part("screen", "Projection screen", 4, -6, { width: 6, depth: 0.2, height: 3.4 }, "exact"),
    part("coral", "Coral sculpture", -4, 0, { width: 0.8, depth: 0.8, height: 1.6 }, "visual only"),
  ],
};

type Panel = "select" | "comment" | "more" | null;
const centreDistance = (a: SceneObject, b: SceneObject) =>
  Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);

export default function FieldModePrototype() {
  const [selected, setSelected] = useState<string>("plinth");
  const [measure, setMeasure] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [draft, setDraft] = useState("");
  const [comments, setComments] = useState<{ objectId: string; body: string }[]>([]);
  const triggers = {
    select: useRef<HTMLButtonElement>(null),
    measure: useRef<HTMLButtonElement>(null),
    comment: useRef<HTMLButtonElement>(null),
    more: useRef<HTMLButtonElement>(null),
  };
  const object = fieldScene.objects.find((o) => o.id === selected)!;
  const nearest = useMemo(
    () => fieldScene.objects.filter((o) => o.id !== selected).sort((a, b) => centreDistance(object, a) - centreDistance(object, b))[0],
    [object, selected],
  );
  const open = useCallback((p: Exclude<Panel, null>) => setPanel(p), []);
  const closeTo = (ref: RefObject<HTMLButtonElement>) => (event: Event) => {
    // Return focus to the action that opened the sheet, also when a key opened it.
    event.preventDefault();
    ref.current?.focus();
  };
  useShortcut({ id: "field-select", label: "Field mode: choose an object", key: "s", run: () => open("select") });
  useShortcut({ id: "field-measure", label: "Field mode: show or hide measurements", key: "m", run: () => setMeasure((m) => !m) });
  useShortcut({ id: "field-comment", label: "Field mode: comment on the selection", key: "c", run: () => open("comment") });
  useShortcut({ id: "field-more", label: "Field mode: more tools", key: "shift+m", run: () => open("more") });

  const onPick = useCallback((hit: { objectId: string }) => setSelected(hit.objectId), []);
  const actions: { id: "select" | "measure" | "comment" | "more"; label: string; key: string; run: () => void; pressed?: boolean }[] = [
    { id: "select", label: "Select", key: "S", run: () => open("select") },
    { id: "measure", label: "Measure", key: "M", run: () => setMeasure((m) => !m), pressed: measure },
    { id: "comment", label: "Comment", key: "C", run: () => open("comment") },
    { id: "more", label: "More", key: "⇧M", run: () => open("more") },
  ];
  const sheetSide = "bottom" as const;
  return (
    <div className="fixed inset-0 flex flex-col bg-background text-foreground [@media(max-height:500px)]:flex-row" data-testid="field-mode">
      <main aria-label="Field mode" className="flex min-h-0 flex-1 flex-col">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3 text-xs">
          <h1 className="min-w-0 flex-1 truncate">{fieldScene.title} · field mode</h1>
          <span className="rounded-sm border border-dashed border-amber-500 px-1.5 text-[11px] text-amber-500">prototype · not shipped</span>
          <CommandPalette />
        </header>
        <div className="relative min-h-0 flex-1" data-testid="field-viewport">
          <Viewport scene={fieldScene} assetUrl={(k) => k} readOnly selected={[selected]} onPick={onPick} worldLayout="phone" />
        </div>
      </main>
      <div className="flex shrink-0 flex-col border-t bg-card [@media(max-height:500px)]:w-56 [@media(max-height:500px)]:border-l [@media(max-height:500px)]:border-t-0">
        <section aria-label="Selection" aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs" data-testid="field-selection">
          <span className="font-medium">{object.name}</span>
          <ProvenanceTag value={object.provenance} />
          {measure && (
            <span className="w-full font-mono text-muted-foreground" data-testid="field-measure">
              {formatLength(object.size.width)} × {formatLength(object.size.depth)} × {formatLength(object.size.height)} · {formatLength(centreDistance(object, nearest))} to {nearest.name}
            </span>
          )}
        </section>
        <nav aria-label="Field actions" className="grid grid-cols-4 gap-1 p-2 [@media(max-height:500px)]:mt-auto [@media(max-height:500px)]:grid-cols-2">
          {actions.map((a) => (
            <Button
              key={a.id}
              ref={triggers[a.id]}
              variant={a.pressed ? "default" : "outline"}
              className="h-12 flex-col gap-0 text-xs"
              aria-pressed={a.pressed}
              aria-keyshortcuts={a.key === "⇧M" ? "Shift+M" : a.key}
              onClick={a.run}
            >
              {a.label}
              <kbd className="text-[10px] opacity-70">{a.key}</kbd>
            </Button>
          ))}
        </nav>
      </div>

      <Sheet open={panel === "select"} onOpenChange={(o) => !o && setPanel(null)}>
        <SheetContent side={sheetSide} onCloseAutoFocus={closeTo(triggers.select)} className="max-h-[60vh] overflow-y-auto">
          <SheetHeader><SheetTitle>Choose an object</SheetTitle><SheetDescription>The same selection as tapping it in the view.</SheetDescription></SheetHeader>
          <ul className="mt-3 space-y-1">
            {fieldScene.objects.map((o) => (
              <li key={o.id}>
                <Button variant={o.id === selected ? "secondary" : "ghost"} className="h-11 w-full justify-between" aria-current={o.id === selected} onClick={() => { setSelected(o.id); setPanel(null); }}>
                  {o.name} <ProvenanceTag value={o.provenance} />
                </Button>
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "comment"} onOpenChange={(o) => !o && setPanel(null)}>
        <SheetContent side={sheetSide} onCloseAutoFocus={closeTo(triggers.comment)}>
          <SheetHeader><SheetTitle>Comment on {object.name}</SheetTitle><SheetDescription>Kept on this device in the prototype.</SheetDescription></SheetHeader>
          <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (!draft.trim()) return; setComments((c) => [...c, { objectId: selected, body: draft.trim() }]); setDraft(""); setPanel(null); }}>
            <Textarea autoFocus aria-label="Comment" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What should change?" />
            <Button className="h-11 w-full" disabled={!draft.trim()}>Save comment</Button>
          </form>
          {comments.length > 0 && <p className="mt-2 text-xs text-muted-foreground" data-testid="field-comment-count">{comments.length} comment{comments.length > 1 ? "s" : ""} in this visit</p>}
        </SheetContent>
      </Sheet>
      <Sheet open={panel === "more"} onOpenChange={(o) => !o && setPanel(null)}>
        <SheetContent side={sheetSide} onCloseAutoFocus={closeTo(triggers.more)}>
          <SheetHeader><SheetTitle>More tools</SheetTitle><SheetDescription>Everything else stays in full Studio.</SheetDescription></SheetHeader>
          <p className="mt-3 text-sm text-muted-foreground">Full Studio, Takes, Share for review and Export open the existing screens. They are not wired in this prototype.</p>
        </SheetContent>
      </Sheet>
    </div>
  );
}
