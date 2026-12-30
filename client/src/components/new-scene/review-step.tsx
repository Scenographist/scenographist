import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { CostLine } from "@/components/ui/cost-line";
import { formatLength } from "@/lib/units";
import { briefLengthRefusal, briefLongEnough } from "@shared/brief-policy";
import type { Scene } from "@shared/scene";
import { missingWords, readListed, reviewActions, type ReviewAction } from "./brief-review";
import { refusalClass, useRefusal } from "./creation-panel";
import { RoomFields, capital, touch } from "./scene-form";
import type { PartsDraft } from "./use-parts-draft";
import { NEW_PROJECT, type useSceneCreation } from "./use-scene-creation";
import { axes, type Axis, type SceneForm } from "./new-scene-sheet";

const cell = "border-t p-2 text-left align-top font-normal break-words";

/** Shown wherever a paid reading could start and its price could not be read. */
export function PriceAlert({ parts: { assistanceAvailable, priceQuery } }: { parts: PartsDraft }) {
  if (!assistanceAvailable || !priceQuery.isError) return null;
  return (
    <div role="alert" className="border border-destructive p-3">
      Breakdown price unavailable. Retry before starting a model call.
      <Button variant="outline" disabled={priceQuery.isFetching} onClick={() => void priceQuery.refetch()}>Retry price</Button>
    </div>
  );
}

/** What was given, what is missing and what each way on costs. Opening it sends nothing. */
export function ReviewStep({ form, creation, parts, uploading, heard, heading, blankNote, error, onBack }: {
  form: SceneForm;
  creation: ReturnType<typeof useSceneCreation>;
  parts: PartsDraft;
  uploading: boolean;
  /** Words heard and not added to the brief. */
  heard?: string;
  heading: RefObject<HTMLHeadingElement>;
  blankNote: string;
  error: ReactNode;
  onBack: () => void;
}) {
  const id = useId();
  const {
    units, brief, projects, destination, destinationId, destinationReady, destinationMissing, newProjectTitle, discipline, references, pictureName,
    given, roomSize, setSize, template, emptySize, sizeRefusal, partsSizeRefusal, freeRequest, busy,
  } = form;
  const { price, priceQuery, priceReady, assistanceAvailable, assistanceReason, assistanceRead, startedList } = parts;
  const { canCreate, creationStart, firstReplyDue, empty, nameNote } = creation;
  const { listed, problem } = useMemo(() => readListed(brief), [brief]);
  const missing = missingWords(brief, listed || !!problem);
  const longEnough = briefLongEnough(brief), paid = assistanceAvailable && !!price && !priceQuery.isError;
  const checking = !paid && (!assistanceRead || (assistanceAvailable && priceQuery.isPending && priceQuery.fetchStatus !== "paused"));

  // A list already started is offered alone, until the person asks for another one.
  const [another, setAnother] = useState(false);
  const started = another ? null : startedList;
  // A paid button that comes after the free ones were on screen takes the place of none of them,
  // or a press meant for a free one could pay. It then stands below them all.
  const late = useRef(false);
  const offers = reviewActions({ unanswered: !!freeRequest, started, listed, paid, checking: checking && !late.current, longEnough });
  const paidBelow = late.current && offers.includes("paid");
  const actions = paidBelow ? offers.filter((action) => action !== "paid") : offers;
  useEffect(() => { if (!offers.includes("paid") && !offers.includes("checking")) late.current = true; });

  // Fields that were needed stay while they are filled in: they must not close under the person.
  const [askRoom] = useState(!roomSize), room = useRef<HTMLDivElement>(null);
  const [filled, setFilled] = useState<Axis[]>([]);
  const left = axes.filter((axis) => given[axis] === undefined);
  const size = (bounds: Partial<Scene["bounds"]>) => axes.map((axis) => bounds[axis] ? formatLength(bounds[axis], units) : `${axis} not known`).join(" × ");
  const assumed = (which: readonly Axis[]) => which.map((axis) => {
    const { value, fromVenue } = emptySize(axis);
    return `${axis} ${formatLength(value, units)} ${fromVenue ? "from the project's venue" : "assumed"}`;
  }).join(", ");
  const useSize = (axis: Axis) => {
    setSize(axis, emptySize(axis).value);
    setFilled((all) => [...all, axis]);
  };
  // The button goes with its press: the field it filled takes the focus.
  useLayoutEffect(() => {
    if (filled.length) room.current?.querySelector<HTMLElement>(`[aria-label="Scene ${filled[filled.length - 1]}"]`)?.focus();
  }, [filled]);

  const pressed = useRef<HTMLButtonElement | null>(null), main = useRef<HTMLButtonElement>(null);
  const refusal = useRefusal(form.error, busy);
  useLayoutEffect(() => { refusal.action.current = pressed.current?.isConnected ? pressed.current : main.current; });
  useEffect(() => { if (another) heading.current?.focus(); }, [another, heading]);

  const waits = destinationMissing || partsSizeRefusal;
  const act: Record<ReviewAction, { label: string; off?: boolean; why?: string; run: () => void }> = {
    retry: { label: "Retry original draft", run: () => void parts.startFree(freeRequest!.method) },
    open: { label: started === "same" ? "Open the parts list you started · free" : "Open the unfinished parts list", run: () => void parts.openUnfinished() },
    another: { label: "Start another list", run: () => setAnother(true) },
    listed: { label: "Read the listed sizes · free", off: !!waits, why: waits ? `${id}-waits` : undefined, run: () => void parts.startFree("deterministic") },
    manual: { label: "List the parts yourself · free", off: !!waits, why: waits ? `${id}-waits` : undefined, run: () => void parts.startFree("manual") },
    checking: { label: "Checking…", off: true, run: () => {} },
    paid: {
      label: `Read the brief · ${price?.credits} ${price?.unit}`, off: !!waits || uploading || !longEnough || !priceReady,
      why: waits ? `${id}-waits` : longEnough ? undefined : `${id}-short`, run: () => void parts.start(),
    },
  };
  /** The second click of a double click on "Review brief" can land here, on a phone in the very same place. It must not start or pay for anything. */
  const press = (run: () => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 1) return;
    pressed.current = e.currentTarget;
    run();
  };
  const button = (action: ReviewAction, isMain: boolean) => {
    const { label, off, why, run } = act[action];
    return (
      <Button key={action} ref={isMain ? main : undefined} type="button" variant={isMain ? "default" : "outline"} disabled={busy || off} aria-describedby={why}
        className={`h-auto min-h-11 whitespace-normal leading-tight sm:min-h-9 touch:min-h-11 ${isMain ? "max-sm:min-w-0 max-sm:flex-[2] sm:min-w-64" : ""}`}
        onClick={press(run)}>
        {label}
      </Button>
    );
  };

  const project = destination.state === "loading" || destination.state === "failed" ? "Not known yet"
    : destinationId === NEW_PROJECT ? `${newProjectTitle.trim() || "No name yet"} · new`
    : projects.find((p) => p.id === destinationId)?.title ?? "Not chosen";
  const reads = offers.includes("paid") && longEnough;
  const readers = [offers.includes("listed") && "line by line, without AI, only if you press Read the listed sizes", reads && "by a model only if you press Read the brief"].filter(Boolean);
  // The list on offer is not made from this form, so what is said here is not about it.
  const listRoom = started || freeRequest ? " The parts list already started keeps its own room size." : "";
  const gave: { name: string; what: ReactNode; fate: string }[] = [
    { name: "Project", what: `${project}, ${discipline}`, fate: destinationId === NEW_PROJECT ? "It is made with the scene or the parts list." : "The scene is made here." },
    { name: "Room", what: left.length === axes.length ? "Not given" : `${size(given)}${template ? `, from the ${template} template` : ""}`,
      fate: roomSize ? listRoom ? `Start blank gets this size.${listRoom}` : "The scene gets this size."
        : `Start blank uses ${assumed(left)}.${listRoom || (left.length === axes.length ? " A parts list works out the room from its parts." : " A parts list needs all three sizes.")}` },
    { name: "Your words", what: brief.trim()
        ? <div role="region" aria-label="Your words" tabIndex={0} className="max-h-48 overflow-y-auto whitespace-pre-wrap">{brief}</div> : "Nothing yet",
      fate: !brief.trim() ? "There is nothing to keep with the scene."
        : `${readers.length ? `Read ${readers.join("; ")}.` : "Nothing reads them."} They are kept with the scene, for you only.` },
    ...(heard ? [{ name: "From your voice", what: heard, fate: "Not in the brief yet. Go back to the brief to add it." }] : []),
    ...references.map((key, i) => ({
      name: `Picture ${i + 1}`, what: <><img alt={pictureName(key)} className="h-14 w-20 rounded bg-white object-contain" src={`/api/assets/${key}`} />{pictureName(key)}</>,
      fate: reads && price?.readsImages ? "Read only if you press Read the brief. Not added to the scene." : "Not read, and not added to the scene.",
    })),
  ];
  return (
    <div className="max-w-6xl space-y-5 text-sm lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-8 lg:space-y-0 [&_:is(input,button,[tabindex='0'])]:scroll-mb-28" data-testid="review-step">
      <div className="min-w-0 space-y-5">
        <section aria-labelledby={`${id}-gave`} className="space-y-2">
          <h3 id={`${id}-gave`} className="font-mono text-xs text-muted-foreground">What you gave</h3>
          <table className="w-full table-fixed border-b" aria-labelledby={`${id}-gave`}>
            <thead className="text-xs text-muted-foreground">
              <tr><th scope="col" className="w-[22%] p-2 text-left font-normal">Part</th><th scope="col" className="p-2 text-left font-normal">As you gave it</th><th scope="col" className="w-[38%] p-2 text-left font-normal">What happens to it</th></tr>
            </thead>
            <tbody>
              {gave.map(({ name, what, fate }) => <tr key={name}><th scope="row" className={cell}>{name}</th><td className={cell}>{what}</td><td className={`${cell} text-muted-foreground`}>{fate}</td></tr>)}
            </tbody>
          </table>
        </section>

        <section aria-labelledby={`${id}-missing`} className="space-y-3" data-testid="review-missing">
          <h3 id={`${id}-missing`} className="font-mono text-xs text-muted-foreground">What is missing</h3>
          {!askRoom && !problem && !missing.length && <p>Nothing that can be checked here.</p>}
          {askRoom && (
            <div ref={room} role="group" aria-label="Room size" aria-describedby={`${id}-room`} className="space-y-2">
              <RoomFields form={form} filled={filled} />
              {left.length < axes.length && left.map((axis) => {
                const { value, fromVenue } = emptySize(axis);
                return <Button key={axis} type="button" variant="outline" className={`mr-2 ${touch}`} onClick={() => useSize(axis)}>
                  Use {formatLength(value, units)}{left.length > 1 || fromVenue ? ` for the ${axis}` : ""}{fromVenue ? ", from the project's venue" : ""}
                </Button>;
              })}
              <p id={`${id}-room`} role="status" className="text-xs text-muted-foreground">
                {sizeRefusal || (roomSize ? "The room size is complete."
                  : left.length === axes.length ? "The room size is not given. You can leave it empty."
                  : `The room ${left.join(" and ")} ${left.length > 1 ? "are" : "is"} not given.`)}
              </p>
            </div>
          )}
          {problem && <p role="status" className="border border-destructive p-3" data-testid="review-line">{problem}</p>}
          {!!missing.length && <>
            <ul className="space-y-1" aria-label="Brief checks">
              {missing.map((check) => <li key={check.key}>{check.label}<span className="text-muted-foreground"> · {check.hint}</span></li>)}
            </ul>
            <p className="text-xs text-muted-foreground">These help a reader of the brief. None of them stops you from listing the parts yourself or starting blank.</p>
          </>}
          <details className="border p-3">
            <summary className="cursor-pointer py-3 leading-5 sm:py-0">How a parts list is made</summary>
            <p className="pt-2 text-muted-foreground">Listed by hand, a part starts as an assumed 1 m box for you to edit. To have the sizes read, give each part its own line in the brief: Name | set/prop/light/people | quantity | width x depth x height (each with units) | material. Put “room:” before the name of a room. Each part becomes a plain box, not surveyed geometry.</p>
          </details>
        </section>

        {freeRequest ? <p role="status" className="border p-3">An earlier draft request has no acknowledgement. Recover its original inputs before starting another.</p>
          : started && <p className="border p-3" data-testid="review-started">
            {started === "same" && brief.trim() ? "You started a parts list from these same words." : "A parts list was started for this project."}
            {" "}This tab keeps one list for each project: after you start another, this one cannot be opened again.
          </p>}
        {error && <div ref={refusal.alert} role="alert" className={refusalClass}>{error}</div>}
        {uploading && <p role="status">Uploading images…</p>}
        {waits && !started && !freeRequest && <p id={`${id}-waits`} role="status">{waits}</p>}
        {offers.includes("paid") && !longEnough && <p id={`${id}-short`} className="text-muted-foreground">{briefLengthRefusal(brief)}</p>}
        {nameNote && <p role="status" className="text-xs text-muted-foreground">{nameNote}</p>}
        <p className="text-xs text-muted-foreground">{blankNote}</p>
        {/* On a phone the main button and Start blank stay in view, as on the form. The wrapper gives way there, or it would hold the row back. */}
        <div className="flex flex-wrap items-center gap-3 border-t pt-4 max-sm:contents">
          <div className="flex flex-wrap gap-3 max-sm:mt-5">
            <Button type="button" variant="outline" className={touch} disabled={busy} onClick={onBack}>Back to the brief</Button>
            {actions.slice(1).map((action) => button(action, false))}
          </div>
          <div data-testid="review-actions" className="flex gap-3 bg-background sm:ml-auto max-sm:sticky max-sm:-bottom-6 max-sm:z-10 max-sm:mt-3 max-sm:gap-2 max-sm:border-t max-sm:pt-2 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))]">
            <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal leading-tight max-sm:min-w-0 max-sm:flex-1 sm:min-h-9 touch:min-h-11" disabled={!canCreate("blank")}
              onClick={press(() => void empty())}>
              {firstReplyDue && creationStart === "blank" ? "Creating…" : "Start blank · free"}
            </Button>
            {button(actions[0], true)}
          </div>
        </div>
        {paidBelow && <div className="flex sm:justify-end">{button("paid", false)}</div>}
      </div>
      <aside aria-label="What it costs" className="space-y-3 lg:border-l lg:pl-6">
        <h3 className="font-mono text-xs text-muted-foreground">What it costs</h3>
        <p>This review is free. So are listing the parts, turning them into a scene, and Start blank.</p>
        <PriceAlert parts={parts} />
        {!assistanceAvailable ? <p role="status" className="text-muted-foreground">{assistanceRead ? `No paid reading is offered. ${assistanceReason}` : "Checking whether a model can read the brief…"}</p>
          : paid ? (
            <div data-testid="breakdown-price">
              <p>Having the brief read is paid:</p>
              <CostLine state="known" amount={price.credits} unit={price.unit} />
              <p className="text-xs text-muted-foreground">${price.usd.toFixed(2)} · one model call ({price.model.split("/").pop()}) · about {price.minutes} min</p>
              {price.imagesNote && <p className="text-xs text-muted-foreground" data-testid="images-note">{price.imagesNote}</p>}
            </div>
          ) : <CostLine state={priceQuery.isError ? "unavailable" : "estimating"} unavailableReason="price could not be read" />}
      </aside>
    </div>
  );
}
