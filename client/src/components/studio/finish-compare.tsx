/**
 * A finished object beside what is there now. Two read-only 3D views of the one
 * object, then two answers: leave it, or put the finished one in. Putting it in
 * is the existing choose request: it changes the model and status only, and
 * starts no job.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { fitRatio, type GenerationJob } from "@shared/dress";
import { applyOps, lockViolation, meshPartsOf, objectBox, paletteOf, PARTS_MATERIALS_KEY, type Scene, type SceneLog, type SceneObject, type SceneOp } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { FINISH_PARAM } from "@/components/renders/job-words";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { Viewport } from "./viewport";

/** What an object held before a result was put in. A new model unmatches the object's parts, so their matches are here too. */
export interface BeforeFinish {
  /** The revision it was read from. */
  revision: number;
  asset: string | null;
  status: SceneObject["status"];
  parts: { id: string; match: Record<string, unknown> }[];
}
/** By job: what this page put in, and can still take out. Null once the object has held another model since. */
export type PutIn = Record<string, BeforeFinish | null>;

const usable = (job: GenerationJob) => job.kind === "object" && job.status === "succeeded" && !!job.assetKey && !job.supersededBy;
const statusOf = (job: GenerationJob) => job.quality ?? "draft";
const matched = (scene: Scene, objectId: string) => meshPartsOf(scene.objects, objectId).filter((part) => part.params.meshRef != null);

export function beforeFinish(scene: Scene, object: SceneObject): BeforeFinish {
  return {
    revision: scene.revision,
    asset: object.asset,
    status: object.status,
    parts: matched(scene, object.id).map(({ id, params }) => ({ id, match: { meshRef: params.meshRef, ...("sourceNodeIndex" in params && { sourceNodeIndex: params.sourceNodeIndex }) } })),
  };
}
// A lock refuses a part's match, and would take the whole Undo with it.
const lockedPart = (scene: Scene, part: SceneObject) => !!lockViolation(scene, part, "set params");
/** Only the model, the status and the parts' matches go back: a size, name or material changed since stays. */
export function takeOutOps(scene: Scene, objectId: string, before: BeforeFinish): SceneOp[] {
  return [
    { type: "set asset", id: objectId, asset: before.asset },
    { type: "set status", id: objectId, status: before.status },
    ...before.parts.flatMap(({ id, match }): SceneOp[] => {
      const part = scene.objects.find((o) => o.id === id);
      if (!part || lockedPart(scene, part)) return [];
      // A split of the finished model may have matched it since: that match belongs to the model going out.
      const { sourceNodeIndex, ...params } = part.params;
      return [{ type: "set params", id, params: { ...params, ...match } }];
    }),
  ];
}
/** From the scene's log: whether this result went in right after `revision`, and whether the object was given a model again later. Null when it cannot be read. */
async function sincePut(sceneId: string, job: GenerationJob, revision: number) {
  try {
    const log = await (await apiRequest("GET", `/api/scenes/${sceneId}/ops?since=${revision}`)).json() as SceneLog[];
    const given = log.flatMap((entry) => entry.ops.flatMap((op) => op.type === "set asset" && op.id === job.objectId ? [{ revision: entry.revision, asset: op.asset }] : []));
    return { putIn: given[0]?.revision === revision + 1 && given[0].asset === job.assetKey, again: given.length > 1 };
  } catch { return null; }
}
/** Opens the result that Renders named in the address, once: it then leaves the address, so a reload or Back does not open it again. */
export function useFinishLink(sceneId: string | undefined, readJobs: (options?: { cancelRefetch: boolean }) => Promise<{ data?: { jobs: GenerationJob[] }; error: Error | null; isFetching: boolean }>, onCompare: (jobId: string) => void) {
  const asked = new URLSearchParams(useSearch()).get(FINISH_PARAM), [, navigate] = useLocation();
  useEffect(() => {
    if (!sceneId || !asked) return;
    let left = false;
    // Read again: a list kept from an earlier visit may be from before this one finished.
    void (async () => {
      let answer = await readJobs();
      // A job event during the read starts it over, and this one then ends with the old list: wait for the new read.
      while (!left && answer.isFetching) answer = await readJobs({ cancelRefetch: false });
      if (left) return;
      const { data, error } = answer;
      const params = new URLSearchParams(window.location.search);
      params.delete(FINISH_PARAM);
      navigate(`/studio/${sceneId}${params.size ? `?${params}` : ""}`, { replace: true });
      // An object that is gone is said in the sheet itself.
      if (!error && data?.jobs.some((job) => job.id === asked && usable(job))) onCompare(asked);
      else toast({ title: "Nothing to compare", variant: "destructive", duration: 15_000,
        description: `${error ? "The finished result could not be read. Try again from Renders." : "That finished result is no longer there, or a newer one replaced it."} The scene was not changed.` });
    })();
    return () => { left = true; };
  }, [sceneId, asked]);
}
/** How long the sheet waits for an answer. It cannot be closed meanwhile: an edit made then would be refused. */
const ANSWER_MS = 20_000;

/** The way in, on one finished result: compare it, or come back to one that was put in here. Null when there is neither. */
export function CompareButton({ object, job, putIn, onCompare, className }: { object: SceneObject; job: GenerationJob; putIn: PutIn; onCompare: (jobId: string) => void; className?: string }) {
  const there = object.asset === job.assetKey;
  if (!usable(job) || (there && !putIn[job.id])) return null;
  return (
    <Button size="sm" type="button" variant="outline" className={className} onClick={() => onCompare(job.id)}>
      {there ? "Look again or undo" : "Compare with what is there now"}
    </Button>
  );
}
/** For the simple Studio, which has no list of candidates: the newest finished result, or the one just put in. */
export function FinishedNote({ object, jobs, putIn, onCompare }: { object: SceneObject; jobs: GenerationJob[]; putIn: PutIn; onCompare: (jobId: string) => void }) {
  const mine = jobs.filter((job) => job.objectId === object.id && usable(job));
  // The scene's jobs are listed newest first.
  const job = mine.find((j) => j.assetKey === object.asset && putIn[j.id]) ?? mine[0], there = job?.assetKey === object.asset;
  if (!job || (there && !putIn[job.id])) return null;
  return (
    <div data-testid="finished-note" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">
      <span>{there ? "The finished one is in the scene." : "A finished one is ready."}</span>
      <CompareButton object={object} job={job} putIn={putIn} onCompare={onCompare} className="min-h-11" />
    </div>
  );
}

/** The object and its parts alone, on the floor at the centre, in the scene's own materials. */
function alone(scene: Scene, object: SceneObject): Scene {
  const box = objectBox(object), x = (box.min.x + box.max.x) / 2, z = (box.min.z + box.max.z) / 2;
  const palette = paletteOf(scene);
  return {
    ...scene,
    settings: palette ? { [PARTS_MATERIALS_KEY]: palette } : {},
    bounds: { width: box.max.x - box.min.x, depth: box.max.z - box.min.z, height: box.max.y - box.min.y },
    objects: [{ ...object, visible: true }, ...meshPartsOf(scene.objects, object.id)]
      .map((o) => ({ ...o, position: { x: o.position.x - x, y: o.position.y - box.min.y, z: o.position.z - z } })),
  };
}

function ObjectView({ heading, scene, picture, assetUrl, children }: { heading: string; scene: Scene; picture?: string | null; assetUrl: (key: string) => string; children: ReactNode }) {
  const [object] = scene.objects, { asset, size } = object, { bounds } = scene;
  const [trouble, setTrouble] = useState(""), [fill, setFill] = useState<{ asset: string; percent: number } | null>(null);
  useEffect(() => setTrouble(""), [asset]);
  const onUnavailable = useCallback((off: boolean) => { if (off) setTrouble("3D is not available here right now."); }, []);
  const onModelFailed = useCallback((message: string) => setTrouble(`The 3D model could not be loaded: ${serverReason(message).replace(/\.$/, "")}.`), []);
  const goTo = useMemo(() => {
    const far = Math.hypot(bounds.width, bounds.depth, bounds.height) * 1.9;
    return { key: `${bounds.width}|${bounds.depth}|${bounds.height}`, position: { x: far * 0.55, y: bounds.height / 2 + far * 0.35, z: far * 0.8 }, target: { x: 0, y: bounds.height / 2, z: 0 } };
  }, [bounds.width, bounds.depth, bounds.height]);
  const percent = asset && fill?.asset === asset ? fill.percent : null;
  return (
    <section aria-label={heading} className="flex min-h-60 flex-col overflow-hidden rounded-md border">
      <h3 className="px-3 py-2 text-xs uppercase tracking-wider text-muted-foreground">{heading}</h3>
      <div className="relative min-h-0 flex-1">
        {trouble ? (
          <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 overflow-y-auto bg-muted/40 p-3 text-center text-xs">
            {picture && <img src={picture} alt="A picture of the finished object" className="min-h-0 max-h-[50%] object-contain" />}
            <p>{trouble}</p>
            <Button size="sm" type="button" variant="outline" className="min-h-11" onClick={() => setTrouble("")}>Try again</Button>
          </div>
        ) : (
          <div className="absolute inset-0">
            <Viewport scene={scene} assetUrl={assetUrl} readOnly isolatedPreview minimalReadouts="scale" selected={[object.id]} goTo={goTo} onUnavailable={onUnavailable} onModelFailed={onModelFailed}
              onMeasured={(id, key, { bbox }) => { if (id === object.id) setFill({ asset: key, percent: fitRatio(bbox, object.size).percent }); }} />
          </div>
        )}
      </div>
      <div className="space-y-0.5 px-3 py-2 text-xs">
        {children}
        <p className="text-muted-foreground">
          {formatLength(size.width, undefined, 2)} × {formatLength(size.depth, undefined, 2)} × {formatLength(size.height, undefined, 2)}
          {percent !== null ? ` · fills ${percent} % of the box` : asset && !trouble && " · loading the model…"}
        </p>
      </div>
    </section>
  );
}

export function FinishCompare({ scene, job, jobs, putIn, onPutIn, onClose, assetUrl }: {
  scene: Scene;
  /** The result being compared; undefined while this is closed. */
  job: GenerationJob | undefined;
  /** All of this scene's. */
  jobs: GenerationJob[];
  putIn: PutIn;
  onPutIn: (jobId: string, before: BeforeFinish | null) => void;
  onClose: () => void;
  assetUrl: (key: string) => string;
}) {
  useDisplayUnits();
  const client = useQueryClient(), box = sceneOutboxes(client).for(scene.id);
  const edits = useSyncExternalStore(box.subscribe, box.snapshot);
  const [busy, setBusy] = useState<"put" | "undo" | null>(null), working = useRef(false);
  const [problem, setProblem] = useState<{ of: "put" | "undo"; text: string } | null>(null),
    // The revision Undo was pressed on: while the scene still shows it, with an edit waiting, that is not saved.
    [undone, setUndone] = useState<number | null>(null);
  const status = useRef<HTMLDivElement>(null), shown = useRef(job?.id), name = useRef("");
  shown.current = job?.id;
  useEffect(() => { setProblem(null); setUndone(null); }, [job?.id]);
  const object = job && scene.objects.find((o) => o.id === job.objectId);
  const there = !!object && object.asset === job.assetKey;
  // Kept for an object that is removed meanwhile, and while the sheet slides away.
  if (object) name.current = object.name;
  const before = job && putIn[job.id];
  const undoable = there && before && object.status === statusOf(job) ? before : undefined;

  // An answer can be lost after the server put it in. Right after the revision it was pressed on, this result is that press.
  const [pressed, setPressed] = useState<{ job: GenerationJob; before: BeforeFinish } | null>(null);
  const settle = async (was: NonNullable<typeof pressed>, next: Scene) => {
    const { job, before } = was;
    if (next.revision <= before.revision || next.objects.find((o) => o.id === job.objectId)?.asset !== job.assetKey) return;
    // Somebody else's edit may have come on top before this page read the scene again: the log tells them apart.
    const since = next.revision === before.revision + 1 ? { putIn: true, again: false } : await sincePut(scene.id, job, before.revision);
    if (!since) return;
    setPressed((now) => now === was ? null : now);
    if (since.putIn) onPutIn(job.id, since.again ? null : before);
  };
  useEffect(() => { if (pressed) void settle(pressed, scene); }, [pressed, scene, job?.id]);
  // Another model took this one's place, so what was there before it is no longer the step back.
  // An Undo not saved yet may still be refused, so only the saved scene counts.
  useEffect(() => {
    const saved = box.busy ? undefined : client.getQueryData<Scene>(["/api/scenes", scene.id]);
    for (const { id, objectId, assetKey } of jobs) {
      const holds = putIn[id] && saved?.objects.find((o) => o.id === objectId);
      if (holds && holds.asset !== assetKey) onPutIn(id, null);
    }
  }, [scene, edits, jobs, putIn]);

  const run = async (what: "put" | "undo", work: () => Promise<string | null>) => {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setProblem(null);
    setUndone(null);
    const mine = job!.id, text = await work();
    working.current = false;
    setBusy(null);
    if (shown.current === mine) { setProblem(text ? { of: what, text } : null); status.current?.focus(); }
    // Closed meanwhile: it is said where the person is now.
    else if (text) toast({ title: what === "put" ? "The finished object was not put in" : "Undo was not saved", description: text, variant: "destructive" });
  };
  const put = () => run("put", async () => {
    const press = { job: job!, before: beforeFinish(scene, object!) };
    let late: ReturnType<typeof setTimeout> | undefined;
    setPressed(press);
    try {
      const next = await Promise.race([
        apiRequest("POST", `/api/jobs/${job!.id}/choose`, { baseRevision: scene.revision }).then(async (answer) => {
          const next = await answer.json() as Scene;
          // Here, so an answer after the wait is still shown: the next edit needs its revision.
          client.setQueryData<Scene>(["/api/scenes", scene.id], box.read(next));
          return next;
        }),
        new Promise<never>((_, reject) => { late = setTimeout(() => reject(new Error("There is no answer yet.")), ANSWER_MS); }),
      ]);
      await settle(press, next);
      return null;
    } catch (error) {
      const code = errorStatus(error), refused = !!code && code < 500 && code !== 408;
      if (refused) setPressed(null);
      void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
      return `${serverReason(error instanceof Error ? error.message : "")} ${refused ? "Nothing was put in the scene." : "It is not known if it was put in. You can press again: it cannot go in twice."}`;
    } finally {
      clearTimeout(late);
    }
  });
  const undo = () => run("undo", async () => {
    const revision = scene.revision;
    // Another model may have come and gone without this page seeing it.
    if (revision > undoable!.revision + 1 && (await sincePut(scene.id, job!, undoable!.revision))?.again) {
      onPutIn(job!.id, null);
      return "The object has held another model since. Nothing was undone.";
    }
    // An earlier refusal stays up until it is dismissed: it is not this one's.
    const earlier = box.snapshot().refused;
    await box.editAt(revision, takeOutOps(scene, object!.id, undoable!));
    const after = box.snapshot();
    if (after.refused && after.refused !== earlier) return `${after.refused.message.replace(/\.$/, "")}. Nothing was undone.`;
    if (after.conflict) return "The scene changed while this was being saved. Close this to choose what to keep.";
    setUndone(revision);
    return null;
  });

  const now = useMemo(() => object && alone(scene, object), [scene, object]);
  const finished = useMemo(() => {
    if (!now || !job) return;
    // As the scene itself would do it, parts included.
    try { return applyOps(now, [{ type: "set asset", id: job.objectId!, asset: job.assetKey }, { type: "set status", id: job.objectId!, status: statusOf(job) }]); }
    catch { return; }
  }, [now, job]);
  const unsaved = undone === scene.revision && !there && edits.count > 0;
  const waiting = edits.conflict ? "The scene changed while an edit of yours was waiting. Close this to choose what to keep." : edits.count && !busy && !unsaved ? "Another edit is not saved yet. This waits for it." : "";
  const unmatched = object && !there ? matched(scene, object.id).length : 0;
  const locked = undoable && undoable.parts.some(({ id }) => { const part = scene.objects.find((o) => o.id === id); return part && lockedPart(scene, part); });
  const [say, more] = busy ? [busy === "put" ? "Putting it in the scene…" : "Undoing…", ""]
    : undone !== null && !there ? unsaved ? ["Undone here, not saved yet.", "Studio keeps trying and says when it is saved."]
      : ["Undone.", `What was there before is back.${object?.provenance === "visual only" && !object.asset ? " The object stays marked “visual only”." : ""}`]
    : there ? ["The finished object is in the scene.", undoable ? `Undo brings back what was there before.${locked ? " Its parts are locked, so they are not matched to the old model again. Unlock them first to keep that." : ""}`
      : job && job.id in putIn ? "The object was changed since, so it cannot be undone here."
      : pressed?.job.id === job?.id ? "It is not known yet if it was put in from here, so there is no Undo." : "It was not put in from here, so there is nothing to undo here."]
    : [job && job.id in putIn ? "The finished object is not in the scene." : "Nothing has changed yet.", `It goes into the same box, in the same place. This makes a new revision, and Undo brings back what was there.${unmatched ? ` ${unmatched === 1 ? "1 part loses its match" : `${unmatched} parts lose their match`} to the model until the object is split again.` : ""}`];
  return (
    <Sheet open={!!job} onOpenChange={(open) => !open && busy !== "put" && onClose()}>
      <SheetContent side="right" aria-describedby={undefined} className="flex w-full flex-col gap-3 overflow-y-auto p-4 font-mono sm:max-w-4xl"
        onOpenAutoFocus={(event) => { event.preventDefault(); status.current?.focus(); }}>
        <SheetHeader className="pr-8 text-left"><SheetTitle className="break-words font-serif">{name.current || "Finished object"}</SheetTitle></SheetHeader>
        {job && now && finished && (
          <div className="grid flex-1 auto-rows-fr gap-3 sm:grid-cols-2">
            <ObjectView heading="In the scene now" scene={now} assetUrl={assetUrl}>
              <p>{object!.asset ? "3D model" : "Plain shape, no 3D model"} · {object!.status}</p>
            </ObjectView>
            <ObjectView heading={there ? "Finished, now in the scene" : "Finished, not in the scene yet"} scene={finished} picture={job.thumbnailUrl} assetUrl={assetUrl}>
              <p>3D model · {statusOf(job)}</p>
            </ObjectView>
          </div>
        )}
        {job && <section aria-label="Your decision" // On a phone held sideways the answers are beside the words, or the views have no height left.
          className="space-y-3 border-t pt-3 text-sm [@media(max-height:500px)]:flex [@media(max-height:500px)]:flex-wrap [@media(max-height:500px)]:items-center [@media(max-height:500px)]:gap-3 [@media(max-height:500px)]:space-y-0 [@media(max-height:500px)]:text-xs">
          <div ref={status} role="status" tabIndex={-1} className="outline-none [@media(max-height:500px)]:min-w-64 [@media(max-height:500px)]:flex-1">
            {object ? <><strong className="font-medium text-primary">{say}</strong> {more} <span className="text-muted-foreground">Revision {scene.revision}.</span></>
              : "This object is no longer in the scene, so there is nothing to compare. The finished one stays in Renders."}
          </div>
          {object && problem && (problem.of === "undo") === there && <p role="alert" className="text-destructive">{problem.text}</p>}
          {object && waiting && <p>{waiting}</p>}
          <div className="flex flex-wrap gap-2">
            {!object || there ? <>
              {undoable && <Button type="button" variant="outline" className="min-h-11" disabled={!!busy || !!waiting} onClick={undo}>Undo</Button>}
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Close</Button>
            </> : <>
              <Button type="button" variant="outline" className="min-h-11" disabled={!!busy} onClick={onClose}>Leave it as it is</Button>
              <Button type="button" className="min-h-11" disabled={!!busy || !!waiting || unsaved || !finished} onClick={put}>Put it in the scene · free</Button>
            </>}
          </div>
        </section>}
      </SheetContent>
    </Sheet>
  );
}
