import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useShortcut } from "@/lib/shortcuts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LengthInput } from "@/components/ui/length-input";
import { CostLine } from "@/components/ui/cost-line";
import { disciplineSchema, type Discipline } from "@shared/scene";
import { CURRENT_SAMPLE, FREE_SAMPLES, type FreeSample, type SceneCreation } from "@shared/scene-creation";
import type { Project } from "@shared/schema";
import type { CreationCheck } from "@/lib/free-scene-recovery";
import { cn } from "@/lib/utils";

/** Value of the destination control for a project created with the scene. */
export const NEW_DESTINATION = "new";
export type CreationStart = "blank" | FreeSample;
export const SAMPLE: FreeSample = CURRENT_SAMPLE;

/** Where the scene goes: only a known destination can be created into (#514). */
export type DestinationState =
  | { state: "loading" }
  | { state: "failed"; retry: () => void; retrying: boolean }
  | { state: "empty" }
  | { state: "chosen"; projects: Project[] };

function useOnline() {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  return online;
}

const clock = (at: Date) => at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const row = "min-h-16 sm:min-h-14";

/**
 * A refusal on a phone could land outside the scrolled sheet, with focus lost
 * to the dialog with the button that was busy (#543 F10). Its alert speaks
 * once by itself; bring it into view and give lost focus back to the action.
 */
function useRefusal(error: string, busy: boolean) {
  const alert = useRef<HTMLDivElement>(null), action = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!error || busy) return;
    const at = document.activeElement;
    if (!at || at === document.body || at.getAttribute("role") === "dialog") action.current?.focus({ preventScroll: true });
    alert.current?.scrollIntoView?.({ block: "nearest" });
  }, [error, busy]);
  return { alert, action };
}
const refusalClass = "scroll-mb-28 scroll-mt-4 border border-destructive p-3 whitespace-pre-wrap break-words";

/**
 * The shared creation sheet body (#353): Start blank or Try a sample, both
 * free, into one known destination. Projects, Scenes and Studio all open it
 * through openNewScene and every path sends the same POST /api/scenes/create.
 */
export function CreationPanel(props: {
  destination: DestinationState;
  projectId: string;
  onProjectChange: (id: string) => void;
  projectName: string;
  onProjectNameChange: (name: string) => void;
  sceneName: string;
  onSceneNameChange: (name: string) => void;
  /** The name shown is the sheet's proposal, not one the person typed. */
  nameProposed: boolean;
  /** What the proposed name waits for, or cannot promise. */
  nameNote?: string;
  start: CreationStart;
  onStartChange: (start: CreationStart) => void;
  discipline: Discipline;
  onDisciplineChange: (d: Discipline) => void;
  sizeFields: ReactNode;
  /** The brief of the choices shown, when they came from one (#362). */
  brief?: string;
  unitsLabel: string;
  busy: boolean;
  error: string;
  onCreate: () => void;
  onCancel: () => void;
  onWriteBrief: () => void;
}) {
  const id = useId();
  const [changing, setChanging] = useState(false);
  const picker = useRef<HTMLSelectElement>(null);
  useEffect(() => { if (changing) picker.current?.focus(); }, [changing]);
  // The proposed name can arrive while its field is in use. Select it then, so
  // what is typed next takes its place ("Entry court", never "Scene 2Entry court").
  const nameField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (props.nameProposed && nameField.current === document.activeElement) nameField.current?.select();
  }, [props.nameProposed, props.sceneName]);
  const { destination } = props;
  const refusal = useRefusal(props.error, props.busy);
  // Palette commands for the sheet's controls (design system: every control
  // is in ⌘K). Palette-only: plain keys are typed into the sheet's fields.
  const latest = useRef(props);
  latest.current = props;
  useShortcut({ id: "new-scene-start-blank", label: "New scene: start blank (free)", key: "", group: "New scene",
    run: useCallback(() => latest.current.onStartChange("blank"), []) });
  useShortcut({ id: "new-scene-try-sample", label: "New scene: try a sample (free)", key: "", group: "New scene",
    run: useCallback(() => latest.current.onStartChange(SAMPLE), []) });
  useShortcut({ id: "new-scene-change-destination", label: "New scene: change destination", key: "", group: "New scene",
    run: useCallback(() => setChanging(true), []) });
  useShortcut({ id: "new-scene-write-brief", label: "New scene: write a brief instead", key: "", group: "New scene",
    run: useCallback(() => latest.current.onWriteBrief(), []) });
  const together = destination.state === "empty" || (destination.state === "chosen" && props.projectId === NEW_DESTINATION);
  const selected = destination.state === "chosen" ? destination.projects.find(p => p.id === props.projectId) : undefined;
  const ready = (destination.state === "empty" || (destination.state === "chosen" && (!!selected || props.projectId === NEW_DESTINATION)))
    && !!props.sceneName.trim() && (!together || !!props.projectName.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !props.busy) props.onCreate();
  };
  const action = destination.state === "empty" ? "Create project and scene" : "Create scene";
  const startOptions: { value: CreationStart; label: string; detail: string }[] = [
    { value: "blank", label: "Start blank", detail: `Empty plan in ${props.unitsLabel}, no rooms. Opens in Studio, plan view.` },
    { value: SAMPLE, label: "Try a sample", detail: `${FREE_SAMPLES[SAMPLE].label}: ${FREE_SAMPLES[SAMPLE].summary}.` },
  ];
  return (
    // The scroll margin keeps a focused field clear of the phone's action row.
    <form className="py-5 space-y-5 text-sm [&_:is(input,select,summary,button)]:scroll-mb-28" aria-label="Create a scene" onSubmit={submit} data-testid="creation-panel">
      <fieldset className="space-y-2">
        <legend className="font-mono text-xs text-muted-foreground mb-2">Start from</legend>
        {startOptions.map(option => (
          <label key={option.value}
            className={cn("flex items-start gap-3 border p-3 cursor-pointer", row,
              props.start === option.value ? "border-primary" : "border-border")}>
            <input type="radio" name={`${id}-start`} value={option.value} className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]"
              checked={props.start === option.value} onChange={() => props.onStartChange(option.value)}
              aria-describedby={`${id}-${option.value}`} />
            <span className="flex-1 min-w-0">
              <span className="flex flex-wrap justify-between gap-2">
                <span className="font-medium">{option.label}</span>
                <span className="font-mono text-xs">Free · 0 credits</span>
              </span>
              <span id={`${id}-${option.value}`} className="block text-muted-foreground">{option.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {destination.state === "loading" && (
        <p role="status" className="font-mono text-xs">Destination · loading projects… Create waits for the list.</p>
      )}
      {destination.state === "failed" && (
        <div role="alert" className="border border-destructive p-3 space-y-2">
          <p><span aria-hidden>▲ </span>Couldn't load projects. Nothing was created; your choices are kept.</p>
          <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={destination.retrying} onClick={destination.retry}>
            {destination.retrying ? "Retrying…" : "Retry"}
          </Button>
        </div>
      )}

      {together && (
        <section aria-label="Proposed together" className="border p-3 space-y-3">
          <p className="font-mono text-xs text-muted-foreground">
            {destination.state === "empty" ? "Proposed together · no project to pick" : "New project with this scene"}
          </p>
          <div>
            <span className="flex justify-between"><label htmlFor={`${id}-project`}>Project name</label><span className="font-mono text-xs text-muted-foreground">new</span></span>
            <Input id={`${id}-project`} className="h-11 sm:h-9" value={props.projectName} maxLength={200} onChange={e => props.onProjectNameChange(e.target.value)} />
          </div>
        </section>
      )}

      {destination.state !== "failed" && (
        <div>
          <span className="flex justify-between"><label htmlFor={`${id}-scene`}>Scene name</label>{together && <span className="font-mono text-xs text-muted-foreground">new</span>}</span>
          <Input ref={nameField} id={`${id}-scene`} className="h-11 sm:h-9" value={props.sceneName} maxLength={200} onChange={e => props.onSceneNameChange(e.target.value)}
            aria-describedby={props.nameNote ? `${id}-name-note` : undefined} />
          {props.nameNote && <p id={`${id}-name-note`} role="status" className="mt-1 font-mono text-xs text-muted-foreground">{props.nameNote}</p>}
        </div>
      )}

      {destination.state === "chosen" && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 border p-3 min-h-14">
            <span>
              <span className="block font-mono text-xs text-muted-foreground">Destination · selected</span>
              <span data-testid="creation-destination">{selected?.title ?? (props.projectId === NEW_DESTINATION ? `${props.projectName.trim() || "New project"} · new` : "Choose a project")}</span>
            </span>
            {!changing && (
              <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={() => setChanging(true)}>
                Change
              </Button>
            )}
          </div>
          {changing && (
            <label className="block">
              Project
              <select ref={picker} className="block w-full border bg-background p-2 h-11 sm:h-9" value={props.projectId}
                onChange={e => props.onProjectChange(e.target.value)}>
                {!selected && props.projectId !== NEW_DESTINATION && <option value="">Choose a project</option>}
                {destination.projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                <option value={NEW_DESTINATION}>New project with this scene · free</option>
              </select>
            </label>
          )}
        </div>
      )}

      {props.brief && <BriefKept brief={props.brief} />}
      <p className="text-muted-foreground">Both free. No brief, credit balance or render queue needed.</p>

      <details className="border p-3">
        <summary className="cursor-pointer min-h-11 sm:min-h-0 flex items-center">
          More options <span className="ml-2 font-mono text-xs text-muted-foreground">discipline, scene size, brief</span>
        </summary>
        <div className="space-y-3 pt-3">
          <label className="block">
            Discipline
            <select className="block w-full border bg-background p-2 h-11 sm:h-9" value={props.discipline}
              onChange={e => props.onDisciplineChange(e.target.value as Discipline)}>
              {disciplineSchema.options.map(d => <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
            </select>
          </label>
          {props.sizeFields}
          <p className="text-muted-foreground font-mono text-xs">Units: {props.unitsLabel} · change in Settings</p>
          <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={props.onWriteBrief}>Write a brief instead</Button>
        </div>
      </details>

      {props.error && (
        <div ref={refusal.alert} role="alert" className={refusalClass}>
          <span aria-hidden>▲ </span>{props.error}
        </div>
      )}

      {/* On a phone the action row stays in view while the choices scroll:
          stuck to the sheet's edge, past its 24 px padding. */}
      <div data-testid="creation-actions" className="border-t bg-background pt-4 flex flex-col sm:flex-row gap-3 sm:justify-between sm:items-center max-sm:sticky max-sm:-bottom-6 max-sm:z-10 max-sm:gap-2 max-sm:pt-2 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))] [@media(max-height:499px)]:sticky [@media(max-height:499px)]:-bottom-6 [@media(max-height:499px)]:z-10 [@media(max-height:499px)]:py-2">
        <span className="font-mono text-xs text-muted-foreground" data-testid="creation-cost">One saved scene · 0 credits</span>
        <span className="flex gap-2">
          <Button type="button" variant="outline" className="h-12 sm:h-9 touch:min-h-11" onClick={props.onCancel}>
            Cancel <kbd className="hidden sm:inline ml-2 text-xs" aria-hidden>Esc</kbd>
          </Button>
          <Button ref={refusal.action} type="submit" className="min-w-0 flex-1 h-12 whitespace-normal leading-tight sm:h-9 sm:flex-none touch:min-h-11" disabled={!ready || props.busy}>
            {props.busy ? "Creating…" : action} <kbd className="hidden sm:inline ml-2 text-xs" aria-hidden>↵</kbd>
          </Button>
        </span>
      </div>
    </form>
  );
}

function BriefKept({ brief }: { brief: string }) {
  return <p className="border p-3 font-mono text-xs" data-testid="creation-brief">Brief · {brief.length} characters · kept with the scene</p>;
}

/** The last attempt: `lost` while a scene may exist, `status` when the server turned it away. */
export interface CreationFailure { at: Date; lost: boolean; status?: number }

/**
 * A creation that sent but has no acknowledgement (#353). The choices are
 * kept, and Retry resends the same request id, so it can never make two.
 */
export function InterruptedCreation(props: {
  request: SceneCreation;
  projects: Project[] | undefined;
  failure: CreationFailure | null;
  /** Whether the server has a saved scene for a request found on opening (#543). */
  check?: CreationCheck;
  failures: number;
  busy: boolean;
  error: string;
  onRetry: () => void;
  onStartOver: () => void;
}) {
  const online = useOnline();
  const { request } = props;
  const destination = request.project.kind === "new"
    ? `${request.project.title} · new`
    : props.projects?.find(p => p.id === (request.project as { id: string }).id)?.title ?? "Your existing project";
  const exhausted = props.failures >= 2;
  const refusal = useRefusal(props.error, props.busy);
  return (
    <section className="py-5 space-y-4 text-sm" aria-label="Interrupted creation" data-testid="creation-interrupted">
      <p className="font-mono text-xs text-muted-foreground">Choices kept · nothing else was sent</p>
      <p role="status" className="border p-3">
        <span aria-hidden>▲ </span>
        {props.failure?.lost === false
          ? `Not created · refused ${clock(props.failure.at)}`
          : `Not confirmed · ${props.failure
            ? props.failure.status ? `last attempt refused ${clock(props.failure.at)}` : `connection lost ${clock(props.failure.at)}`
            : props.busy ? "asking Scenographist…"
              : props.check === "sending" ? "still being created, no reply yet"
              : props.check === "checking" ? "checking whether it was saved…"
              : props.check === "none" ? "no saved scene was found" : "whether it was saved could not be checked"}`}
      </p>
      <p>
        {props.failure?.lost === false
          ? "Retry sends the same choices again. No credits are used."
          : "Retry sends the same request once, so it cannot make two. If the reply was lost after saving, retry opens that scene. No credits are used."}
        {props.failure?.status === 401 && <>{" "}<a href="/login" target="_blank" rel="noopener" className="underline inline-flex min-h-11 sm:min-h-0 items-center">Sign in in a new tab</a></>}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border p-3">
        <dt className="text-muted-foreground">Start from</dt>
        <dd>{request.sample ? `Try a sample · ${FREE_SAMPLES[request.sample].label}` : "Start blank"} · Free</dd>
        <dt className="text-muted-foreground">Destination</dt>
        <dd>{destination}</dd>
        <dt className="text-muted-foreground">Scene name</dt>
        <dd>{request.title}</dd>
        {request.brief && <><dt className="text-muted-foreground">Brief</dt><dd>{request.brief.length} characters · kept with the scene</dd></>}
      </dl>
      {props.error && (
        <div ref={refusal.alert} role="alert" className={refusalClass}>
          <span aria-hidden>▲ </span>{props.error}
        </div>
      )}
      {exhausted && (
        <p className="text-muted-foreground">
          {online ? "Still not confirmed. These choices stay here; create again when you are ready." : "You are offline. These choices stay here and Create returns when you are online."}
        </p>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        <Button ref={refusal.action} className="h-12 sm:h-9" disabled={props.busy || (exhausted && !online)} onClick={props.onRetry}>
          {props.busy ? "Retrying…" : exhausted ? "Create scene" : "Retry once"}
        </Button>
        <Button variant="outline" className="h-11 sm:h-9" disabled={props.busy} onClick={props.onStartOver}>Start a different scene</Button>
      </div>
      <p className="text-muted-foreground">Starting a different scene leaves any scene that was already saved in Projects. It does not delete it.</p>
    </section>
  );
}
