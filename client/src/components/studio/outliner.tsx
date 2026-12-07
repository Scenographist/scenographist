import type { ReactNode } from "react";
import { Eye, EyeOff, Lock, Unlock } from "lucide-react";
import { StatusDot } from "@/components/ui/status-dot";
import type { Scene, SceneOp } from "@shared/scene";
import { PartList, partParams } from "./part-view";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { defaultWorldParams, newWorldObject } from "@shared/world";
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
}: {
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
      </nav>
    );
  return (
    <nav
      aria-label="Scene outliner"
      className="p-3 overflow-auto h-full font-mono text-xs"
    >
      {header}
      {(["set", "props", "people", "lights", "cameras", "world"] as const).map(
        (group) => (
          <section key={group} className="mb-5">
            <h3 className="uppercase tracking-wider text-muted-foreground mb-2">
              {group}
            </h3>
            {scene.objects
              .filter((o) => o.group === group)
              .map((o) => (
                <div
                  key={o.id}
                  className={`flex items-center gap-1 py-1 border-l-2 ${selected.includes(o.id) ? "border-primary bg-primary/10" : "border-transparent"}`}
                  style={{ paddingLeft: o.parentId ? 16 : 4 }}
                >
                  <button
                    aria-label={o.name}
                    className="text-left flex-1 min-w-0 flex items-center gap-2 p-1"
                    onClick={(e) => onSelect(o.id, e.shiftKey)}
                    onDoubleClick={() =>
                      o.kind !== "part" && onIsolate?.(o.id)
                    }
                  >
                    <StatusDot status={o.status} />
                    <span className="truncate">
                      {o.kind === "part" ? partParams(o).name : o.name}
                    </span>
                    {o.kind === "world" && <ProvenanceTag value={o.provenance} />}
                  </button>
                  <button
                    aria-label={`${o.visible ? "Hide" : "Show"} ${o.name}`}
                    disabled={disabled}
                    onClick={() =>
                      onEdit([
                        { type: "set visible", id: o.id, visible: !o.visible },
                      ])
                    }
                  >
                    {o.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  <button
                    aria-label={`${o.locked ? "Unlock" : "Lock"} ${o.name}`}
                    disabled={disabled}
                    onClick={() =>
                      onEdit([
                        { type: "set locked", id: o.id, locked: !o.locked },
                      ])
                    }
                    className="ml-1"
                  >
                    {o.locked ? <Lock size={13} /> : <Unlock size={13} />}
                  </button>
                </div>
              ))}
            {!scene.objects.some((o) => o.group === group) && (
              <span className="text-muted-foreground/60">No objects</span>
            )}
            {group === "world" && (
              <button
                className="block mt-2 text-primary disabled:opacity-50"
                disabled={disabled}
                onClick={() => {
                  const id = `world-${crypto.randomUUID().slice(0, 8)}`;
                  onEdit([
                    {
                      type: "add",
                      object: newWorldObject(scene.bounds, id, "World", defaultWorldParams()),
                    } as SceneOp,
                  ]);
                  onSelect(id, false);
                }}
              >
                + Add world
              </button>
            )}
          </section>
        ),
      )}
    </nav>
  );
}
