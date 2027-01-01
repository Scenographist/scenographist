import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LengthInput } from "@/components/ui/length-input";
import { WholeSceneParameters } from "@/components/studio/whole-scene-parameters";
import { formatLength } from "@/lib/units";
import { categoryFor } from "@/lib/project-category";
import { useShortcut } from "@/lib/shortcuts";
import { MAX_SCENE_SIZE, MIN_SCENE_SIZE } from "@shared/brief-policy";
import { THREE_ROOM_BRIEF } from "@shared/deterministic-breakdown";
import { disciplineSchema, type Discipline } from "@shared/scene";
import { HARBOUR_LIGHT_SIZE } from "@shared/harbour-light";
import { FREE_SAMPLES } from "@shared/scene-creation";
import { BriefField, SAMPLE_BRIEF, type useBriefSpeech } from "./brief-field";
import { SAMPLE, refusalClass, useRefusal, type CreationStart } from "./creation-panel";
import { ReferenceImages, type useReferenceImages } from "./reference-images";
import { TEMPLATES, type SceneTemplate } from "./templates";
import type { PartsDraft } from "./use-parts-draft";
import { NEW_PROJECT, type useSceneCreation } from "./use-scene-creation";
import { axes, type Axis, type SceneForm } from "./new-scene-sheet";

export const touch = "h-11 sm:h-9 touch:min-h-11";
const field = `block w-full border bg-background p-2 ${touch}`;
/** 44 px on a phone, with the browser's own open and closed mark. */
const summary = "cursor-pointer py-3 leading-5 sm:py-0";
export const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** Enter still held from the press that opened the sheet repeats on the button it focuses; it must not create. */
const notHeld = (event: React.KeyboardEvent) => { if (event.repeat) event.preventDefault(); };

/** What each way on does. It names no price: only the server has one. */
const NEXT = [
  ["Start blank", "An empty scene opens in Studio, in the room size given or assumed. Your brief is kept with it, for you only."],
  ["Or review the brief", "Free, and it sends none of your words. You see what you gave and what is missing."],
  ["List the parts", "By hand, or read from a brief that lists each part with its size. Both are free and use no AI."],
  ["Check the parts and sizes", "Each can be changed. A part added by hand starts as an assumed 1 m box."],
  ["Open the scene", "Each part becomes a plain box in a new scene. No AI is used."],
] as const;

/** The three room sizes, each of which may stay empty: on the form, and in the review while one is missing. */
export function RoomFields({ form: { units, sizes, setSize, setTyped, setTemplate }, filled = [] }: {
  form: SceneForm;
  /** The axes filled by a button, once for each press: a new field each time, or one would keep showing what was typed over it. */
  filled?: readonly Axis[];
}) {
  return (
    <div className="grid grid-cols-3 gap-3 sm:max-w-md">
      {axes.map((axis) => (
        <label key={`${axis}${filled.filter((one) => one === axis).length}`} className="text-muted-foreground">
          {capital(axis)} ({units === "imperial" ? "ft & in" : "m"})
          <LengthInput aria-label={`Scene ${axis}`} className={`${touch} text-foreground`} placeholder="Unknown" min={MIN_SCENE_SIZE} max={MAX_SCENE_SIZE} value={sizes[axis]}
            onDraft={(value) => { if (value !== sizes[axis]) setTemplate(null); setTyped((now) => ({ ...now, [axis]: value })); }}
            onCommit={(value) => setSize(axis, value)} onEmpty={() => setSize(axis, undefined)} />
        </label>
      ))}
    </div>
  );
}

/**
 * The one New scene form (#353): what the person knows, any of it left empty,
 * and the ways on. Projects, Scenes and Studio all open it through openNewScene.
 * Not a <form>: Enter in a field would press the first button that has no type.
 */
export function SceneFormFields({ form, creation, parts, images, speech, helpId, blankNote, error, focusStart, onSketch }: {
  form: SceneForm;
  creation: ReturnType<typeof useSceneCreation>;
  parts: PartsDraft;
  images: ReturnType<typeof useReferenceImages>;
  speech: ReturnType<typeof useBriefSpeech>;
  helpId: string;
  blankNote: string;
  error: ReactNode;
  /** Opened, or filled again, for one start: its button takes focus once it can be pressed. */
  focusStart: boolean;
  /** Opens the board: empty, or on the sketch of this picture. */
  onSketch: (key?: string) => void;
}) {
  const id = useId();
  const {
    units, brief, projects, projectsMoved, destination, destinationId, setProjectId, destinationTouched, destinationRestored, setDestinationPicks,
    newProjectTitle, setNewProjectTitle, setNewProjectCategory, discipline, setDiscipline, setSizes, setTyped, keepSizes, given, template, setTemplate,
    emptySize, invalidSizes, droppedSizes, busy, setError, setView, typedName, setTypedName, kept, showings,
  } = form;
  const { sceneName, nameFor, nameNote, creationStart, canCreate, firstReplyDue, empty } = creation;
  const project = useRef<HTMLSelectElement>(null), blank = useRef<HTMLButtonElement>(null), sample = useRef<HTMLButtonElement>(null), clearing = useRef<HTMLButtonElement>(null);
  const refusal = useRefusal(form.error, busy);
  useLayoutEffect(() => { refusal.action.current = creationStart === "blank" ? blank.current : sample.current; });
  // A button that waits for the project list cannot hold focus yet, and focus the person has moved is left alone.
  const wanted = useRef(focusStart), pressable = canCreate(creationStart);
  useEffect(() => {
    if (!wanted.current || !pressable) return;
    const at = document.activeElement;
    if (at && at !== document.body && at.getAttribute("role") !== "dialog") return;
    wanted.current = false;
    (creationStart === "blank" ? blank : sample).current?.focus();
  }, [pressable, creationStart, form.error]);
  // The proposed name can arrive while its field is in use. Select it then, so
  // what is typed next takes its place ("Entry court", never "Scene 2Entry court").
  const nameField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (typedName === null && nameField.current === document.activeElement) nameField.current?.select();
  }, [typedName, sceneName]);

  const { briefField, writeBrief } = speech;
  // Palette commands for the form's controls (design system: every control is
  // in ⌘K). They move focus and save nothing; plain keys are typed into fields.
  useShortcut({ id: "new-scene-start-blank", label: "New scene: start blank (free)", key: "", group: "New scene", run: useCallback(() => blank.current?.focus(), []) });
  useShortcut({ id: "new-scene-try-sample", label: "New scene: open the free sample", key: "", group: "New scene", run: useCallback(() => sample.current?.focus(), []) });
  useShortcut({ id: "new-scene-change-destination", label: "New scene: change destination", key: "", group: "New scene", run: useCallback(() => project.current?.focus(), []) });
  useShortcut({ id: "new-scene-write-brief", label: "New scene: write the brief", key: "", group: "New scene", run: useCallback(() => briefField.current?.focus(), [briefField]) });

  useShortcut({ id: "new-scene-clear-draft", label: "New scene: clear the draft kept on this device", key: "", group: "New scene", run: useCallback(() => clearing.current?.focus(), []), enabled: useCallback(() => !!clearing.current, []) });

  const chooseKind = (kind: Discipline) => { setDiscipline(kind); setNewProjectCategory(categoryFor[kind]); };
  // New fields for each template: one that keeps its value would keep showing what was typed over it.
  const [filled, setFilled] = useState(0);
  const applyTemplate = ({ name, discipline: kind, size }: SceneTemplate) => { chooseKind(kind); setSizes(size); setTyped({}); setTemplate(name); setFilled((n) => n + 1); };
  const left = axes.filter((axis) => given[axis] === undefined && !invalidSizes.includes(axis));
  const sizeNote = template ? `From the ${template} template.`
    : left.length && form.destinationReady ? `Empty sizes in a blank scene: ${left.map((axis) => { const { value, fromVenue } = emptySize(axis); return `${axis} ${formatLength(value, units)} ${fromVenue ? "from the project's venue" : "assumed"}`; }).join(", ")}.` : "";
  const goOn = () => {
    if (busy || invalidSizes.length) return;
    keepSizes();
    setError(""); setView("review");
  };
  /** Sample words fill an empty brief only. */
  const fill = (text: string) => { writeBrief(text); briefField.current?.focus(); };
  const start = (which: CreationStart) => void empty(which);
  const known = destinationId === NEW_PROJECT || projects.some((p) => p.id === destinationId);
  const next = <ol className="space-y-3 pt-2">{NEXT.map(([name, detail]) => <li key={name}>{name}<br /><span className="text-muted-foreground">{detail}</span></li>)}</ol>;
  return (
    // The scroll margin keeps a focused field clear of the phone's action row.
    <div role="form" className="max-w-6xl py-5 text-sm lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-8 [&_:is(input,select,summary,button,textarea)]:scroll-mb-28"
      aria-label="Create a scene" data-testid="creation-panel">
      {/* While a request is on its way nothing can be changed here: the reply closes the form, and what was added meanwhile would go with it. */}
      <fieldset role="presentation" disabled={busy} className="space-y-5 min-w-0">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {destination.state === "failed" ? (
            <div role="alert" className="border border-destructive p-3 space-y-2 sm:col-span-2">
              <p><span aria-hidden>▲ </span>Couldn't load projects. Nothing was created; your choices are kept.</p>
              <Button type="button" variant="outline" className={touch} disabled={destination.retrying} onClick={destination.retry}>
                {destination.retrying ? "Retrying…" : "Retry"}
              </Button>
            </div>
          ) : (
            <label className="block min-w-0">
              Project
              <select ref={project} className={field} disabled={destination.state === "loading"} value={destination.state === "loading" ? "" : known ? destinationId : ""}
                onChange={(e) => {
                  destinationTouched.current = true;
                  destinationRestored.current = false;
                  setProjectId(e.target.value);
                  setDestinationPicks((n) => n + 1);
                }}>
                {destination.state === "loading" ? <option value="">Loading projects…</option> : <>
                  {!known && <option value="">{projectsMoved ? "Choose again" : "Choose a project"}</option>}
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  <option value={NEW_PROJECT}>New project…</option>
                </>}
              </select>
            </label>
          )}
          {destination.state !== "failed" && destination.state !== "loading" && destinationId === NEW_PROJECT && (
            <label className="block min-w-0">
              Name of the new project
              <Input className={touch} value={newProjectTitle} maxLength={200} placeholder="It is made with the scene" onChange={(e) => setNewProjectTitle(e.target.value)} />
            </label>
          )}
          <label className="block min-w-0">
            Kind of scene
            <select className={field} value={discipline} onChange={(e) => chooseKind(e.target.value as Discipline)}>
              {disciplineSchema.options.map((d) => <option key={d} value={d}>{capital(d)}</option>)}
            </select>
          </label>
        </div>

        <fieldset aria-describedby={`${id}-size`}>
          <legend>Room size, if known</legend>
          <RoomFields key={`${filled}-${showings}`} form={form} />
          <p id={`${id}-size`} className="mt-1 text-xs text-muted-foreground" data-testid="size-note">
            {sizeNote}{discipline === "stage" && " For a stage, this is the playing area that scenery must fit in; seating and lighting may sit outside it."} Units change in Settings.
          </p>
          {!!droppedSizes.length && <p role="alert" className="mt-1 text-xs text-destructive">
            Not kept from the review: {droppedSizes.join(", ")}. A size must be from {formatLength(MIN_SCENE_SIZE, units)} to {formatLength(MAX_SCENE_SIZE, units)}.
          </p>}
        </fieldset>

        <div className="space-y-2">
          <BriefField form={form} speech={speech} helpId={helpId} picturesDisabled={images.uploading || images.references.length >= 6}
            onAttach={() => images.picker.current?.click()} onSketch={() => onSketch()} onReview={goOn} />
          <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground" data-testid="form-kept">
            {/* Said once when it is not kept; the time of each change is only shown. */}
            <span role="status" className={kept.unkept && kept.status ? undefined : "sr-only"}>{kept.unkept && kept.status}</span>
            {!kept.unkept && kept.status && <span>{kept.status}</span>}
            {kept.clearable && <button ref={clearing} type="button" className="min-h-11 underline underline-offset-4 sm:min-h-6 touch:min-h-11" disabled={images.uploading}
              onClick={() => { speech.dictation.stop(); kept.clear(); briefField.current?.focus({ preventScroll: true }); }}>Clear draft</button>}
            {kept.cleared && <button type="button" className="min-h-11 underline underline-offset-4 sm:min-h-6 touch:min-h-11"
              onClick={() => { speech.dictation.stop(); kept.undoClear(); briefField.current?.focus({ preventScroll: true }); }}>Undo clear</button>}
          </p>
          <ReferenceImages {...images} onEdit={onSketch} />
        </div>
        {parts.unfinished && (
          <p className="flex flex-wrap items-center gap-3 border p-3">
            <span className="flex-1 basis-56">A parts list was started for this project. Opening it leaves the brief above as it is.</span>
            <Button type="button" variant="outline" className={touch} disabled={busy} onClick={() => void parts.openUnfinished()}>Open the unfinished parts list</Button>
          </p>
        )}

        <div role="group" aria-labelledby={`${id}-templates`}>
          <p id={`${id}-templates`} className="mb-2 text-muted-foreground">Or start from</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {TEMPLATES.map((one) => (
              <button key={one.name} type="button" aria-pressed={template === one.name} onClick={() => applyTemplate(one)}
                className="min-h-11 rounded-md border p-3 text-left aria-pressed:border-primary">
                {one.name}<br /><span className="text-xs text-muted-foreground">{axes.map((axis) => formatLength(one.size[axis], units)).join(" × ")}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button ref={sample} data-start="sample" type="button" variant="outline" className={touch} disabled={!canCreate(SAMPLE)} onKeyDown={notHeld} onClick={() => start(SAMPLE)}>
            {firstReplyDue && creationStart !== "blank" ? "Creating…" : "Open the free sample"}
          </Button>
          <span className="flex-1 basis-56 text-muted-foreground">
            {FREE_SAMPLES[SAMPLE].label}: {FREE_SAMPLES[SAMPLE].summary}. It opens at once, in a room of at least {axes.map((axis) => formatLength(HARBOUR_LIGHT_SIZE[axis], units)).join(" × ")}, with none of your words{brief.trim() ? "; your brief stays as a draft on this device" : ""}.
          </span>
        </div>

        <details className="border p-3">
          <summary className={summary}>
            More options <span className="ml-2 text-xs text-muted-foreground">scene name, parameters, sample text</span>
          </summary>
          <div className="space-y-3 pt-3">
            <div>
              <label htmlFor={`${id}-name`}>Scene name</label>
              <Input ref={nameField} id={`${id}-name`} className={touch} value={sceneName} placeholder={nameFor("blank")} maxLength={200}
                onChange={(e) => setTypedName(e.target.value)} onBlur={() => { if (!typedName?.trim()) setTypedName(null); }}
                aria-describedby={nameNote ? `${id}-name-note` : undefined} />
            </div>
            <details className="border p-3">
              <summary>Advanced · whole-scene parameters</summary>
              <WholeSceneParameters value={form.parameters} />
            </details>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" className={touch} disabled={!!brief.trim()} aria-describedby={`${id}-fill`} onClick={() => fill(SAMPLE_BRIEF)}>Use sample text</Button>
              <Button type="button" variant="outline" className={touch} disabled={!!brief.trim()} aria-describedby={`${id}-fill`} onClick={() => fill(THREE_ROOM_BRIEF)}>Use three-room recipe</Button>
              <span id={`${id}-fill`} className="flex-1 basis-56 text-xs text-muted-foreground">Both fill an empty brief and never replace yours. The recipe lists each part with its size, one on a line.</span>
            </div>
          </div>
        </details>

        {error && <div ref={refusal.alert} role="alert" className={refusalClass}>{error}</div>}
        {nameNote && <p id={`${id}-name-note`} role="status" className="text-xs text-muted-foreground">{nameNote}</p>}
        <p className="text-xs text-muted-foreground">{blankNote}</p>
        {/* On a phone the action row stays in view while the choices scroll:
            stuck to the sheet's edge, past its 24 px padding. */}
        <div data-testid="creation-actions" className="border-t bg-background pt-4 flex gap-3 justify-between max-sm:sticky max-sm:-bottom-6 max-sm:z-10 max-sm:gap-2 max-sm:pt-2 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))] [@media(max-height:499px)]:sticky [@media(max-height:499px)]:-bottom-6 [@media(max-height:499px)]:z-10 [@media(max-height:499px)]:py-2">
          <Button ref={blank} data-start="blank" type="button" variant="outline" className="h-12 whitespace-normal leading-tight max-sm:min-w-0 max-sm:flex-1 sm:h-9 touch:min-h-11" disabled={!canCreate("blank")}
            onKeyDown={notHeld} onClick={() => start("blank")}>
            {firstReplyDue && creationStart === "blank" ? "Creating…" : "Start blank · free"}
          </Button>
          <Button type="button" className="h-12 whitespace-normal leading-tight max-sm:min-w-0 max-sm:flex-1 sm:h-9 touch:min-h-11" disabled={busy || invalidSizes.length > 0} onClick={goOn}>
            Review brief · free
          </Button>
        </div>
      </fieldset>
      <aside aria-label="What happens next" className="max-lg:mt-6 lg:border-l lg:pl-6">
        <h2 className="hidden lg:block font-mono text-xs text-muted-foreground">What happens next</h2>
        <div className="hidden lg:block">{next}</div>
        <details className="border p-3 lg:hidden"><summary className={summary}>What happens next</summary>{next}</details>
      </aside>
    </div>
  );
}
