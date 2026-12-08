import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Eye, EyeOff, Lock, Unlock } from "lucide-react";
import { StatusDot } from "@/components/ui/status-dot";
import type { Scene, SceneOp } from "@shared/scene";
import { PartList, partParams } from "./part-view";
import { SplitParts } from "./split-parts";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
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
}: {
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
        <SplitParts sceneId={scene.id} object={isolatedObject} disabled={disabled} />
      </nav>
    );
  return (
    <nav
      aria-label="Scene outliner"
      className="p-3 overflow-auto h-full font-mono text-xs"
    >
      {header}
      {(["set", "props", "people", "lights", "cameras", "world"] as const).map((group) => {
        const objects = scene.objects.filter((o) => o.group === group);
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
            const expanded = !collapsed.has(o.id);
            return (
              <div key={o.id} role="treeitem" aria-level={depth + 1}
                aria-selected={selected.includes(o.id)}
                aria-expanded={hasChildren ? expanded : undefined}>
                <div
                  className={`flex items-center gap-1 py-1 border-l-2 ${selected.includes(o.id) ? "border-primary bg-primary/10" : "border-transparent"}`}
                  style={{ paddingLeft: depth * 16 + 4 }}
                >
                  {hasChildren ? (
                    <button aria-label={`${expanded ? "Collapse" : "Expand"} ${o.name}`}
                      onClick={() => setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(o.id)) next.delete(o.id); else next.add(o.id);
                        return next;
                      })}>
                      {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                  ) : <span className="w-3 shrink-0" />}
                  <button
                    aria-label={o.name}
                    className="text-left flex-1 min-w-0 flex items-center gap-2 p-1"
                    onClick={(e) => onSelect(o.id, e.shiftKey)}
                    onDoubleClick={() => o.kind !== "part" && onIsolate?.(o.id)}
                  >
                    <StatusDot status={o.status} />
                    <span className="truncate">
                      {o.kind === "part" ? partParams(o).name : o.name}
                    </span>
                    {o.kind === "world" && <ProvenanceTag value={o.provenance} />}
                  </button>
                  <button className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm focus-visible:ring-1 focus-visible:ring-ring" aria-label={`${o.visible ? "Hide" : "Show"} ${o.name}`} disabled={disabled}
                    onClick={() => onEdit([{ type: "set visible", id: o.id, visible: !o.visible }])}>
                    {o.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  <button aria-label={`${o.locked ? "Unlock" : "Lock"} ${o.name}`} disabled={disabled}
                    onClick={() => onEdit([{ type: "set locked", id: o.id, locked: !o.locked }])} className="ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm focus-visible:ring-1 focus-visible:ring-ring">
                    {o.locked ? <Lock size={13} /> : <Unlock size={13} />}
                  </button>
                </div>
                {hasChildren && expanded && <div role="group">{rows(o.id, depth + 1)}</div>}
              </div>
            );
          });
        return (
          <section key={group} className="mb-5">
            <h3 className="uppercase tracking-wider text-muted-foreground mb-2">{group}</h3>
            <div role="tree" aria-label={`${group} objects`}>{rows(null, 0)}</div>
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
    </nav>
  );
}
