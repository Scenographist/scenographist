import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as THREE from "three";
import type { NativeCells } from "@shared/native-cells/manifest";
import { NATIVE_COMPOSITION_KEY, type NativeComposition } from "@shared/native/composition";
import { takeContents } from "@shared/native/frozen-scene";
import type { FrozenNativeManifest } from "@shared/native/frozen-take";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import type { Scene } from "@shared/scene";
import { takesSettings, type Take } from "@shared/takes";
import { Button } from "@/components/ui/button";
import { streamFrozenNativeWorld } from "@/components/studio/frozen-native-preview";
import { Viewport, type CameraPose, type ViewportExtras } from "@/components/studio/viewport";

type Summary = NativeCells["objects"][number];

export function FrozenCells({ take }: { take: Take }) {
  const [open, setOpen] = useState(false);
  const composition = take.snapshot?.settings[NATIVE_COMPOSITION_KEY] as Partial<NativeComposition> | undefined;
  const native = !!composition?.instances?.some(instance => instance.definitionId !== null);
  if (!take.snapshot || (!native && !take.snapshot.objects.length)) return null;
  return (
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="rounded border p-2">
      <summary className="min-h-11 cursor-pointer py-3">{native ? "Preview frozen cells" : "What this take keeps"}</summary>
      {open && <LoadManifest take={take} snapshot={take.snapshot} />}
    </details>
  );
}

interface UnusableFile { objectId: string; name: string; reason: string }
const REASONS: Record<string, string> = {
  missing: "file is missing", unreadable: "file is damaged", "outside-texture": "needs a texture that is not in its file",
  unmade: "world has no finished file",
};
class FilesRefused extends Error {
  constructor(readonly objects: UnusableFile[]) { super("Some files cannot be frozen"); }
}

function LoadManifest({ take, snapshot }: { take: Take; snapshot: Scene }) {
  const proxies = useRef<string[]>([]);
  const manifest = useQuery({
    queryKey: ["frozen-cell-preview", snapshot.projectId, take.id],
    queryFn: async ({ signal }): Promise<FrozenNativeManifest> => {
      const endpoint = `/api/takes/${encodeURIComponent(take.id)}/native-world/v1`;
      const options = { credentials: "same-origin" as const, signal };
      let response = await fetch(endpoint, options);
      if (response.status === 404) response = await fetch(endpoint, { ...options, method: "POST",
        ...(proxies.current.length ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proxies: proxies.current }) } : {}) });
      if (response.status === 422) {
        const details = (await response.json().catch(() => null) as { details?: { reason?: string; objects?: UnusableFile[] } } | null)?.details;
        if (details?.reason === "frozen_files" && details.objects?.length) throw new FilesRefused(details.objects);
      }
      if (!response.ok) throw new Error("Frozen preview is unavailable");
      return (await response.json()).manifest;
    },
    staleTime: Infinity,
    retry: false,
  });
  if (manifest.isPending) return <p role="status">Preparing frozen preview…</p>;
  if (!manifest.data) {
    const refused = manifest.error instanceof FilesRefused ? manifest.error.objects : [];
    return <div className="space-y-2">
      <p role="status">{refused.length ? "This take cannot be frozen yet. Some objects have no usable file." : "Frozen preview is unavailable."}</p>
      {refused.length > 0 && <>
        <ul className="list-disc pl-5">{refused.map(object => <li key={object.objectId}>{object.name}: {REASONS[object.reason] ?? "file cannot be used"}</li>)}</ul>
        <Button size="sm" className="min-h-11" disabled={manifest.isFetching} onClick={() => {
          proxies.current = Array.from(new Set([...proxies.current, ...refused.map(object => object.objectId)]));
          void manifest.refetch();
        }}>Freeze these as boxes</Button>
        <p>This take then keeps the boxes. Your scene does not change.</p>
      </>}
      <Button size="sm" variant={refused.length ? "outline" : "default"} disabled={manifest.isFetching} onClick={() => void manifest.refetch()}>Retry preview</Button>
    </div>;
  }
  return <div className="space-y-2">
    <TakeContents manifest={manifest.data} snapshot={snapshot} />
    {manifest.data.definitions.length > 0 && <CellViewport take={take} snapshot={snapshot} manifest={manifest.data} />}
  </div>;
}

const MOST_NAMES = 6;
const named = (names: string[]) =>
  names.length > MOST_NAMES ? `${names.slice(0, MOST_NAMES).join(", ")} and ${names.length - MOST_NAMES} more` : names.join(", ");

/** Says in words what is stored with the take, what is only recorded, and what is not in it. */
function TakeContents({ manifest, snapshot }: { manifest: FrozenNativeManifest; snapshot: Scene }) {
  const kept = takeContents(manifest.scene, manifest.cameraLighting, snapshot), score = ["Playback score"];
  const rows = [
    ["Files kept", [...manifest.composition.definitions.map(recipe => recipe.name), ...kept.files, ...(manifest.score ? score : [])]],
    ["Sizes and settings kept, no file needed", kept.described],
    ["Only a record kept, the source is in another program", kept.recorded],
    ["Frozen as boxes, without their files", kept.boxes],
    ["Not in this frozen take", [...kept.absent, ...(!manifest.score && snapshot.settings[PLAYBACK_SETTINGS_KEY] ? score : [])]],
  ] as const;
  return <>
    <p>This take cannot change. Looking at it does not change your scene.</p>
    <dl aria-label="What this take keeps" className="space-y-1">{rows.map(([label, list]) => list.length > 0 && <div key={label}>
      <dt className="text-muted-foreground">{label} · {list.length}</dt><dd className="break-words">{named([...list])}</dd>
    </div>)}</dl>
  </>;
}

function CellViewport({ take, snapshot, manifest }: { take: Take; snapshot: Scene; manifest: FrozenNativeManifest }) {
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [ready, setReady] = useState<string[]>([]);
  const [status, setStatus] = useState<{ text: string; failure?: "manifest" | "detail" }>({ text: "Loading frozen world summaries…" });
  const [selected, setSelected] = useState<string>("");
  const [retry, setRetry] = useState(0);
  const defaultCamera = takesSettings(snapshot).camera;
  const toPoint = ([x, y, z]: readonly number[]) => ({ x, y, z });
  const [pose, setPose] = useState<CameraPose & { key: string }>(() => ({
    key: "initial", position: toPoint(defaultCamera.position), target: toPoint(defaultCamera.target),
  }));
  const stream = useRef<ReturnType<typeof streamFrozenNativeWorld>>();
  const setOutline = useRef<(object: Summary | undefined) => void>();
  const objectControl = useRef<HTMLSelectElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const poseSequence = useRef(0);
  const selectedSummary = summaries.find(object => object.id === selected);
  const showBounds = !!selectedSummary && !ready.includes(selected);
  const proxy = useRef<Summary>();
  proxy.current = showBounds ? selectedSummary : undefined;
  const scene = useMemo(() => ({ ...snapshot, settings: {}, objects: [] }), [snapshot]);

  useEffect(() => { setOutline.current?.(showBounds ? selectedSummary : undefined); }, [showBounds, selectedSummary]);

  const extras: ViewportExtras = useCallback(({ world, orbit, renderer }) => {
    const outline = new THREE.Box3Helper(new THREE.Box3(), 0x8d959e);
    const outlineFor = (object: Summary | undefined) => {
      outline.visible = !!object;
      if (object) {
        outline.box.min.fromArray(object.bounds.min);
        outline.box.max.fromArray(object.bounds.max);
      }
    };
    setOutline.current = outlineFor;
    outlineFor(proxy.current);
    world.add(outline);
    const controller = streamFrozenNativeWorld({
      takeId: take.id, projectId: snapshot.projectId, sceneId: snapshot.id, revision: take.sceneRevision, world, manifest,
      status: (text, failure) => setStatus({ text, failure }), summaries: setSummaries,
      readyObjects: setReady,
    });
    stream.current = controller;
    const move = () => controller.update(orbit.target);
    move();
    orbit.addEventListener("change", move);
    const contextLost = () => {
      controller.dispose();
      setReady([]);
      setStatus({ text: "Graphics paused · object summaries available" });
    };
    renderer.domElement.addEventListener("webglcontextlost", contextLost);
    return () => {
      renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      orbit.removeEventListener("change", move);
      controller.dispose();
      outline.removeFromParent();
      outline.dispose();
      stream.current = undefined;
      setOutline.current = undefined;
    };
  }, [take.id, take.sceneRevision, snapshot.id, snapshot.projectId, manifest, retry]);

  const choose = (id: string) => {
    setSelected(id);
    const object = summaries.find(summary => summary.id === id);
    if (!object) return;
    const [x, y, z] = object.bounds.min.map((value, index) => (value + object.bounds.max[index]) / 2);
    setPose({ key: String(++poseSequence.current), target: { x, y, z }, position: { x: x + 5, y: y + 4, z: z + 5 } });
  };

  return (
    <section aria-label="Frozen cell preview" className="space-y-2">
      <h3 className="font-serif text-xl leading-tight">Frozen cells</h3>
      <p>Take {take.number} · revision {take.sceneRevision}</p>
      <p ref={statusLine} tabIndex={-1} role="status" data-testid="frozen-cell-status">{status.text}</p>
      {summaries.length > 0 && <label className="block">Frozen object
        <select ref={objectControl} className="block h-11 w-full rounded border bg-background px-2" value={selected}
          onChange={event => choose(event.target.value)}>
          <option value="">Choose an object</option>
          {summaries.map(object => <option key={object.id} value={object.id}>{object.name} · {object.id}</option>)}
        </select>
      </label>}
      {showBounds && <p>Bounds only · measurements pending verified mesh</p>}
      <div className="h-52 overflow-hidden rounded border" data-testid="frozen-cell-viewport">
        <Viewport scene={scene} assetUrl={() => ""} readOnly isolatedPreview extras={extras} goTo={pose}
          minimalReadouts maxPixelRatio={1} contextLostHint="Object summaries and the selected frozen revision remain available."
          restartFocus={() => { (objectControl.current ?? statusLine.current)?.focus(); return true; }} />
      </div>
      {status.failure && <Button variant="outline" className="min-h-11" onClick={() => {
        (objectControl.current ?? statusLine.current)?.focus();
        if (status.failure === "detail") stream.current?.retry();
        else setRetry(value => value + 1);
      }}>{status.failure === "detail" ? "Retry cell detail" : "Retry world summaries"}</Button>}
    </section>
  );
}
