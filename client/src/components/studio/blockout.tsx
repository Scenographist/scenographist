/**
 * Blockout mode (#7): plan and perspective over one scene and one selection,
 * a primitive tool strip, live dimensions while drawing, and a footer with
 * footprint area, tallest point, element count and the Structure locked switch.
 * Nothing here calls a model or spends credits.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  blockoutKinds,
  blockoutSettings,
  type BlockoutKind,
  type Scene,
  type SceneOp,
} from "@shared/scene";
import {
  elementCount,
  footprintArea,
  primitiveDefaults,
  primitiveGroup,
  tallestPoint,
} from "@shared/blockout-geometry";
import { objectsToDress } from "@shared/dress";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { registerShortcut } from "@/lib/shortcuts";
import { formatArea, formatLength } from "@/lib/units";
import { Viewport, type PlanDraw, type ViewportExtras, type ViewportTool } from "./viewport";

const toolKeys: Record<BlockoutKind, string> = {
  wall: "shift+w",
  platform: "shift+p",
  stair: "shift+s",
  ramp: "shift+r",
  opening: "shift+o",
  column: "shift+c",
  volume: "shift+v",
  figure: "shift+f",
};

export function drawToOp(scene: Scene, draw: PlanDraw): SceneOp {
  const width = Math.abs(draw.x1 - draw.x0) || 0.5,
    depth = Math.abs(draw.z1 - draw.z0) || 0.3;
  const { size, params } = primitiveDefaults(draw.kind, width, depth);
  const count = scene.objects.filter((o) => o.kind === draw.kind).length + 1;
  const name = `${draw.kind[0].toUpperCase()}${draw.kind.slice(1)} ${count}`;
  return {
    type: "add",
    object: {
      id: `object-${crypto.randomUUID()}`,
      parentId: null,
      name,
      group: primitiveGroup(draw.kind),
      role: "",
      kind: draw.kind,
      params,
      position: {
        x: draw.kind === "figure" ? draw.x1 : (draw.x0 + draw.x1) / 2,
        y: size.height / 2,
        z: draw.kind === "figure" ? draw.z1 : (draw.z0 + draw.z1) / 2,
      },
      size,
      rotation: { x: 0, y: 0, z: 0 },
      status: "blockout",
      asset: null,
      material: null,
      notes: null,
      visible: true,
      locked: false,
    },
  };
}

export function BlockoutWorkspace({
  scene,
  selected,
  tool,
  onSelect,
  onEdit,
  disabled,
  assetUrl,
  onDress,
  estimate,
  extras,
}: {
  scene: Scene;
  selected: string[];
  tool: ViewportTool;
  onSelect: (id: string, extend: boolean) => void;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
  assetUrl: (key: string) => string;
  onDress: () => void;
  estimate?: ReactNode;
  /** Viewport overlays, e.g. the command rail's ghosts (#11). */
  extras?: ViewportExtras;
}) {
  const [drawKind, setDrawKind] = useState<BlockoutKind | null>(null);
  const settings = blockoutSettings(scene);
  useEffect(() => {
    const off = [
      ...blockoutKinds.map((kind) =>
        registerShortcut({
          id: `blockout-tool-${kind}`,
          label: `Blockout: draw ${kind}`,
          key: toolKeys[kind],
          run: () => setDrawKind((k) => (k === kind ? null : kind)),
        }),
      ),
      registerShortcut({
        id: "blockout-tool-none",
        label: "Blockout: stop drawing",
        key: "escape",
        run: () => setDrawKind(null),
      }),
    ];
    return () => off.forEach((fn) => fn());
  }, []);
  const toDress = objectsToDress(scene).length;
  const shared = {
    scene,
    selected,
    onSelect,
    onEdit,
    disabled,
    assetUrl,
    transformLocked: settings.structureLocked,
    extras,
  };
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 min-h-0 flex">
        <div
          role="toolbar"
          aria-orientation="vertical"
          aria-label="Blockout tools"
          className="flex flex-col gap-1 border-r p-1 min-h-0 overflow-y-auto"
        >
          {blockoutKinds.map((kind) => (
            <Button
              key={kind}
              size="sm"
              variant={drawKind === kind ? "secondary" : "ghost"}
              aria-pressed={drawKind === kind}
              disabled={disabled}
              className="justify-start capitalize text-xs"
              onClick={() => setDrawKind((k) => (k === kind ? null : kind))}
            >
              {kind}
              <kbd className="ml-auto pl-2 text-[10px]">
                ⇧{toolKeys[kind].slice(-1).toUpperCase()}
              </kbd>
            </Button>
          ))}
        </div>
        <ResizablePanelGroup direction="horizontal" className="flex-1">
          <ResizablePanel defaultSize={50} minSize={20}>
            <Viewport
              {...shared}
              view="plan"
              tool={drawKind ? "select" : tool}
              drawKind={drawKind}
              onDraw={(draw) => onEdit([drawToOp(scene, draw)])}
            />
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize={50} minSize={20}>
            <Viewport {...shared} tool={tool} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      <BlockoutFooter
        scene={scene}
        disabled={disabled}
        onEdit={onEdit}
        toDress={toDress}
        onDress={onDress}
        estimate={estimate}
      />
    </div>
  );
}

export function BlockoutFooter({
  scene,
  disabled,
  onEdit,
  toDress,
  onDress,
  estimate,
}: {
  scene: Scene;
  disabled: boolean;
  onEdit: (ops: SceneOp[]) => void;
  toDress: number;
  onDress: () => void;
  estimate?: ReactNode;
}) {
  const settings = blockoutSettings(scene);
  return (
    <footer
      aria-label="Blockout summary"
      className="flex flex-wrap items-center gap-4 border-t px-3 py-2 text-xs font-mono"
    >
      <span>
        Footprint{" "}
        <strong>{formatArea(footprintArea(scene.objects))}</strong>
      </span>
      <span>
        Tallest <strong>{formatLength(tallestPoint(scene.objects))}</strong>
      </span>
      <span>
        <strong>{elementCount(scene.objects)}</strong>{" "}
        {elementCount(scene.objects) === 1 ? "element" : "elements"}
      </span>
      <label className="flex items-center gap-2">
        <Switch
          aria-label="Structure locked"
          checked={settings.structureLocked}
          disabled={disabled}
          onCheckedChange={(structureLocked) =>
            onEdit([
              {
                type: "set scene setting",
                key: "blockout",
                value: { ...settings, structureLocked },
              },
            ])
          }
        />
        Structure locked
      </label>
      {settings.structureLocked && (
        <span className="text-muted-foreground">
          Position and size are fixed; surface and detail can still change.
        </span>
      )}
      <span className="ml-auto flex items-center gap-3">
        <span role="status">
          {toDress} {toDress === 1 ? "object" : "objects"} to generate
          {estimate}
        </span>
        <Button size="sm" onClick={onDress} disabled={!toDress}>
          Dress this blockout
        </Button>
      </span>
    </footer>
  );
}
