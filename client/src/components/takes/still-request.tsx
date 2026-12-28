import { useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PROFILES } from "../../../../native/render/profiles";
import { cameraOptics } from "@shared/lens/film/optics";
import { cameraParamsSchema, type CameraParams } from "@shared/lens/film/schema";
import { rotate } from "@shared/lens/geometry";
import { exactRig } from "@shared/equipment/exact";
import { isComponent } from "@shared/equipment/inventory";
import type { Scene, SceneObject } from "@shared/scene";
import type { Take } from "@shared/takes";
import { Viewport } from "@/components/studio/viewport";
import { Button } from "@/components/ui/button";
import { useShortcut } from "@/lib/shortcuts";
import { useCapability } from "@/hooks/use-assistance-availability";

const assetUrl = (key: string) => `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}`;
const resolution = (profile: keyof typeof PROFILES) => `${PROFILES[profile].width} × ${PROFILES[profile].height}`;

export function StillRequest({ take }: { take: Take }) {
  const summary = useRef<HTMLElement>(null);
  const availability = useId();
  const [open, setOpen] = useState(false);
  const [cameraId, setCameraId] = useState("");
  const [preview, setPreview] = useState(false);
  const detail = useQuery<Take>({ queryKey: [`/api/takes/${take.id}`], enabled: open, staleTime: Infinity });
  const still = useCapability("render.still", open);
  const snapshot = detail.data?.id === take.id ? detail.data.snapshot : undefined;
  const cameras = snapshot?.objects.flatMap(object => {
    if (object.kind !== "camera") return [];
    const params = cameraParamsSchema.safeParse(object.params);
    return params.success ? [{ object, params: params.data }] : [];
  }) ?? [];
  const missing = useMemo(() => (snapshot ? exactRig(snapshot, isComponent).missing : []), [snapshot]);
  const selected = cameras.find(camera => camera.object.id === cameraId);

  useShortcut({ id: "take-render-still", label: "Takes: plan a still", key: "", run: () => {
    setOpen(true);
    summary.current?.focus();
  } });

  return (
    <details className="mt-3 rounded-md border p-3 text-xs" open={open} onToggle={event => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) setPreview(false);
    }}>
      <summary ref={summary} className="cursor-pointer font-serif text-lg" onKeyDown={event => {
        if (event.key === "Enter") event.stopPropagation();
      }}>Render still</summary>
      {open && <div className="space-y-3 pt-2">
        <p>Take {take.number} · {take.name} · Revision {take.sceneRevision}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt>Preview output</dt><dd>{resolution("preview")} px</dd>
          <dt>Final output</dt><dd>{resolution("final")} px</dd>
          <dt>Output colour</dt><dd>sRGB · Standard view</dd>
        </dl>
        {detail.isPending ? <p role="status">Loading frozen cameras…</p> : detail.isError || !snapshot ? (
          <div className="space-y-1">
            <p role="alert">The frozen view could not be loaded.</p>
            <Button type="button" size="sm" variant="outline" disabled={detail.isFetching} onClick={() => void detail.refetch()}>Retry loading take</Button>
          </div>
        ) : cameras.length === 0 ? <p>This take has no render camera.</p> : (
          <label className="block space-y-1">
            <span>Frozen camera</span>
            <select className="block min-h-11 w-full rounded border bg-background p-2" value={cameraId} onChange={event => {
              setCameraId(event.target.value);
              setPreview(false);
            }}>
              <option value="">Choose a camera</option>
              {cameras.map(({ object }) => <option key={object.id} value={object.id}>{object.name}</option>)}
            </select>
          </label>
        )}
        {missing.length > 0 && <div data-testid="still-missing-shapes">
          <p>A final still would be refused. {missing.length === 1 ? "This component has" : `These ${missing.length} components have`} no exact shape:</p>
          <ul className="max-h-40 list-disc overflow-auto pl-5">{missing.map(m => <li key={m.id}>{m.name}: {m.reason}</li>)}</ul>
        </div>}
        <p id={availability} className="text-muted-foreground" data-testid="still-availability">Render unavailable. {still?.message}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled aria-describedby={availability}>Render</Button>
          <Button type="button" size="sm" variant={preview ? "outline" : "default"} className="min-h-11 sm:min-h-9"
            disabled={!selected} aria-expanded={preview} onClick={() => setPreview(value => !value)}>
            {preview ? "Hide manual preview" : "Show manual preview"}
          </Button>
        </div>
        {preview && snapshot && selected && (
          <FrozenCameraPreview snapshot={snapshot} selected={selected} />
        )}
      </div>}
    </details>
  );
}

function FrozenCameraPreview({ snapshot, selected }: {
  snapshot: Scene;
  selected: { object: SceneObject; params: CameraParams };
}) {
  const { object, params } = selected;
  const { x, y, z } = object.position;
  const direction = rotate({ x: 0, y: 0, z: -1 }, object.rotation);
  const up = rotate({ x: 0, y: 1, z: 0 }, object.rotation);
  const fov = cameraOptics({ ...params, aspect: "16:9" }).vertical;
  return (
    <figure className="space-y-1">
      <div className="aspect-video overflow-hidden rounded border">
        <Viewport scene={snapshot} assetUrl={assetUrl} readOnly isolatedPreview minimalReadouts
          contextLostHint="The frozen take and camera selection are still available."
          cameraPose={{ position: [x, y, z], target: [x + direction.x, y + direction.y, z + direction.z], up: [up.x, up.y, up.z], fov }} />
      </div>
      <figcaption className="text-muted-foreground">Manual framing preview · Frozen camera and scene · Colour proof pending</figcaption>
    </figure>
  );
}
