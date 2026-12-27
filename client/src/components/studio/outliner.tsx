import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Eye, EyeOff, Lock, Unlock } from "lucide-react";
import { nothingFocused } from "@/lib/return-focus";
import { StatusDot } from "@/components/ui/status-dot";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import { MODEL_FAILED, useFailedModels } from "./model-failures";
import { objectDressState, type DressState } from "./dress";
import type { StudioMode } from "./mode-panels";
import { PartList, partParams } from "./part-view";
import { SplitParts } from "./split-parts";
import { ProvenanceTag } from "@/components/ui/provenance-tag";

/**
 * A part row shows its part name, every other row the object name. A name the
 * scene accepts can still be blank (for example a space typed in the
 * Inspector), which would leave the row and its Hide/Lock buttons without an
 * accessible name, so a blank name reads as "Unnamed <kind>" (#137).
 */
const displayName = (o: SceneObject) => {
  const name = o.kind === "part" ? partParams(o).name : o.name;
  return typeof name === "string" && name.trim() ? name : `Unnamed ${o.kind}`;
};
export function Outliner({
  scene,
  selected,
  onSelect,
  onEdit,
  disabled,
  isolated,
  onIsolate,
  hovered,
  onHover,
  header,
  onAddWorld,
  mode,
  jobs,
  onOpenMaterials,
  onDressMode,
}: {
  /** Dress mode shows each object's generation state from these jobs. */
  mode?: StudioMode;
  jobs?: GenerationJob[];
  /** Part view recovery actions after a failed or blocked split. */
  onOpenMaterials?: () => void;
  onDressMode?: () => void;
  /** Add one empty World through the workspace edit path. */
  onAddWorld?: () => void;
  header?: ReactNode;
  scene: Scene;
  selected: string[];
  onSelect: (id: string, extend: boolean) => void;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
  /** #23: when set, the outliner lists this object's parts only. */
  isolated?: string | null;
  /** Double-clicking an object isolates it; null returns to the scene. */
  onIsolate?: (id: string | null) => void;
  hovered?: string | null;
  onHover?: (id: string | null) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const filterInput = useRef<HTMLInputElement>(null);
  const tree = useRef<HTMLElement>(null);
  const modelFailed = useFailedModels(), markId = useId();
  // A focused row can leave the DOM because another session moved it under a
  // new parent (React remounts it) or removed its object. Focus would then
  // fall to the page body. When that happens, and only then, put it back on
  // the same object's row, else the next row, else the previous one, else the
  // filter (#137). A user moving focus elsewhere, such as onto the canvas,
  // leaves the row connected and is left alone.
  useEffect(() => {
    const nav = tree.current;
    if (!nav) return;
    // A native listener: React does not dispatch onBlur for a node it removes.
    const keepRowFocus = (e: FocusEvent) => {
      const row = e.target as HTMLElement;
      const id = row.dataset?.objectRow;
      if (!id || e.relatedTarget) return;
      const order = Array.from(nav.querySelectorAll<HTMLElement>("[data-object-row]")).map((b) => b.dataset.objectRow!);
      const at = order.indexOf(id);
      setTimeout(() => {
        if (row.isConnected || !nav.isConnected) return;
        if (!nothingFocused()) return;
        const find = (rowId: string) => nav.querySelector<HTMLElement>(`[data-object-row="${CSS.escape(rowId)}"]`);
        const next = [id, ...order.slice(at + 1), ...order.slice(0, Math.max(at, 0)).reverse()]
          .map(find).find((b): b is HTMLElement => !!b);
        (next ?? filterInput.current)?.focus({ preventScroll: true });
      }, 0);
    };
    nav.addEventListener("focusout", keepRowFocus);
    return () => nav.removeEventListener("focusout", keepRowFocus);
  });
  // Canvas and inspector selection must remain reachable in this keyboard list.
  // Do not move focus: a pointer pick must not interrupt an inspector edit.
  useEffect(() => {
    const byId = new Map(scene.objects.map((o) => [o.id, o]));
    const ancestors = new Set<string>();
    for (const id of selected) {
      let parent = byId.get(id)?.parentId;
      while (parent && !ancestors.has(parent)) {
        ancestors.add(parent);
        parent = byId.get(parent)?.parentId;
      }
    }
    setCollapsed((current) => {
      if (!Array.from(ancestors).some((id) => current.has(id))) return current;
      return new Set(Array.from(current).filter((id) => !ancestors.has(id)));
    });
  }, [selected, scene.objects]);
  const dressing = mode === "Dress";
  const needle = filter.trim().toLowerCase();
  // A match keeps its ancestors so it stays reachable in the tree.
  const shown = useMemo(() => {
    if (!needle) return null;
    const byId = new Map(scene.objects.map((o) => [o.id, o]));
    const ids = new Set<string>();
    for (const o of scene.objects) {
      const label = displayName(o);
      if (!label.toLowerCase().includes(needle)) continue;
      let current: SceneObject | undefined = o;
      while (current && !ids.has(current.id)) {
        ids.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
    }
    return ids;
  }, [needle, scene.objects]);
  const isolatedObject = isolated
    ? scene.objects.find((o) => o.id === isolated)
    : undefined;
  if (isolatedObject)
    return (
      <nav aria-label="Scene outliner" className="p-3 overflow-auto h-full">
        <PartList
          scene={scene}
          object={isolatedObject}
          selected={selected}
          hovered={hovered}
          onSelect={onSelect}
          onHover={onHover}
          onEdit={onEdit}
          onExit={onIsolate ? () => onIsolate(null) : undefined}
          disabled={disabled}
        />
        <SplitParts
          sceneId={scene.id}
          object={isolatedObject}
          disabled={disabled}
          onOpenMaterials={onOpenMaterials}
          onDressMode={onDressMode}
        />
      </nav>
    );
  return (
    <nav
      ref={tree}
      aria-label="Scene outliner"
      className="p-3 overflow-auto h-full font-mono text-xs"
    >
      {header}
      <h2 className="sr-only">Scene objects</h2>
      <input
        ref={filterInput}
        type="search"
        aria-label="Filter objects"
        placeholder="Filter objects"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        className="mb-3 w-full rounded-[3px] border bg-background px-2 py-1"
      />
      {shown && shown.size === 0 && (
        <p role="status" className="mb-3 text-muted-foreground">
          No objects match “{filter.trim()}”.
        </p>
      )}
      {shown && selected.some((id) => !shown.has(id)) && (
        <p role="status" className="mb-3">
          Selection hidden by filter. <button type="button" className="min-h-6 underline" onClick={() => { setFilter(""); filterInput.current?.focus(); }}>Show selected objects</button>
        </p>
      )}
      {(["set", "props", "people", "lights", "cameras", "world"] as const).map((group) => {
        const all = scene.objects.filter((o) => o.group === group);
        const objects = shown ? all.filter((o) => shown.has(o.id)) : all;
        if (shown && !objects.length) return null;
        const ids = new Set(objects.map((o) => o.id));
        const children = new Map<string | null, typeof objects>();
        for (const object of objects) {
          const parent = object.parentId && ids.has(object.parentId) ? object.parentId : null;
          const siblings = children.get(parent) ?? [];
          siblings.push(object);
          children.set(parent, siblings);
        }
        const rows = (parent: string | null, depth: number): ReactNode =>
          children.get(parent)?.map((o) => {
            const hasChildren = children.has(o.id);
            // The name a row shows is the name it is announced by (#139).
            const name = displayName(o);
            const expanded = !!shown || !collapsed.has(o.id);
            const state: DressState | null = dressing ? objectDressState(o, jobs ?? []) : null;
            const stateLabel =
              state?.kind === "generating"
                ? `generating ${state.progress}%`
                : state?.kind === "failed"
                  ? "failed"
                  : state?.kind === "unknown"
                  ? "result not known"
                  : state?.kind === "candidates"
                    ? "candidates ready"
                    : null;
            return (
              <div key={o.id} role="treeitem" aria-level={depth + 1}
                aria-selected={selected.includes(o.id)}
                aria-expanded={hasChildren ? expanded : undefined}>
                <div
                  className={`flex items-center gap-1 py-1 border-l-2 ${selected.includes(o.id) ? "border-primary bg-primary/10" : "border-transparent"}`}
                  style={{ paddingLeft: depth * 16 + 4 }}
                >
                  {hasChildren ? (
                    <button className="inline-flex h-6 w-6 shrink-0 items-center justify-center" aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
                      onClick={() => setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(o.id)) next.delete(o.id); else next.add(o.id);
                        return next;
                      })}>
                      {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                  ) : <span className="w-3 shrink-0" />}
                  <button
                    data-object-row={o.id}
                    aria-label={stateLabel ? `${name} · ${stateLabel}` : name}
                    aria-describedby={modelFailed(o) ? `${markId}-${o.id}` : undefined}
                    aria-pressed={selected.includes(o.id)}
                    className="text-left flex-1 min-w-0 flex items-center gap-2 p-1"
                    onClick={(e) => onSelect(o.id, e.shiftKey)}
                    onDoubleClick={() => o.kind !== "part" && onIsolate?.(o.id)}
                  >
                    {/* The row text says the state, so the dot is decorative. */}
                    <StatusDot
                      decorative
                      status={
                        state?.kind === "generating" || state?.kind === "failed"
                          ? state.kind
                          : o.status
                      }
                    />
                    <span className="truncate">
                      {name}
                    </span>
                    {/* A flex gap separates pixels, but not the label's DOM words. */}
                    {stateLabel && " "}
                    {stateLabel && (
                      <span
                        className={`shrink-0 text-[10px] ${state?.kind === "failed" ? "text-destructive" : "text-primary"}`}
                      >
                        {stateLabel}
                      </span>
                    )}
                  </button>
                  {(dressing || o.kind === "world" || o.provenance === "visual only") && (
                    <ProvenanceTag value={o.provenance} />
                  )}
                  <button className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm focus-visible:ring-1 focus-visible:ring-ring" aria-label={`${o.visible ? "Hide" : "Show"} ${name}`} disabled={disabled}
                    onClick={() => onEdit([{ type: "set visible", id: o.id, visible: !o.visible }])}>
                    {o.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  <button aria-label={`${o.locked ? "Unlock" : "Lock"} ${name}`} disabled={disabled}
                    onClick={() => onEdit([{ type: "set locked", id: o.id, locked: !o.locked }])} className="ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm focus-visible:ring-1 focus-visible:ring-ring">
                    {o.locked ? <Lock size={13} /> : <Unlock size={13} />}
                  </button>
                </div>
                {/* Its own line: the row is too narrow for it. */}
                {modelFailed(o) && (
                  <p id={`${markId}-${o.id}`} className="text-[10px] text-amber-700 dark:text-amber-400" style={{ paddingLeft: depth * 16 + 40 }}>{MODEL_FAILED}</p>
                )}
                {hasChildren && expanded && <div role="group">{rows(o.id, depth + 1)}</div>}
              </div>
            );
          });
        return (
          <section key={group} className="mb-5">
            <h3 className="uppercase tracking-wider text-muted-foreground mb-2">
              {group} <span aria-hidden="true">{objects.length}</span><span className="sr-only">{objects.length} {objects.length === 1 ? "object" : "objects"}</span>
            </h3>
            {objects.length > 0 && <div role="tree" aria-label={`${group} objects`}>{rows(null, 0)}</div>}
            {!objects.length && (
              <span className="text-muted-foreground" data-testid={group === "world" ? "world-empty" : undefined}>
                {group === "world"
                  ? "No world yet. A world is the environment around the set: a Gaussian splat kept apart from mesh objects."
                  : "No objects"}
              </span>
            )}
            {group === "world" && onAddWorld && (
              <button type="button" className="block mt-2 text-primary disabled:opacity-50"
                disabled={disabled} onClick={onAddWorld}>
                + Add world
              </button>
            )}
          </section>
        );
      })}
      {dressing && (
        <ul aria-label="Dress legend" className="mt-2 space-y-1 border-t pt-2 text-[10px] text-muted-foreground">
          <li><StatusDot decorative status="blockout" /> grey · not dressed</li>
          <li><StatusDot decorative status="draft" /> draft · <StatusDot decorative status="final" /> final</li>
          <li><StatusDot decorative status="generating" /> generating · <span className="text-primary">candidates ready</span></li>
          <li><StatusDot decorative status="failed" /> failed · grey primitive unchanged</li>
        </ul>
      )}
    </nav>
  );
}
