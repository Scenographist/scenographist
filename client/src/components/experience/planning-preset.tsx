import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { nothingFocused } from "@/lib/return-focus";
import { useShortcut } from "@/lib/shortcuts";
import type { ExperiencePlan } from "@shared/lens/experience/schema";
import type { Discipline } from "@shared/scene";

type Profile = ExperiencePlan["profile"];

const presets = [
  { id: "experiential", name: "Experience", profile: "experiential", detail: "Plan visitor stops and dwell zones." },
  { id: "exhibition-event", name: "Exhibition", profile: "exhibition-event", detail: "Plan stand footprints and visitor routes against the venue grid." },
  { id: "event", name: "Event", profile: "exhibition-event", detail: "Event opens the shared Exhibition plan for venue zones and a visitor route." },
] as const;

const examples = [
  { id: "stage", name: "Stage", detail: "Set out scenery, rigging and seating." },
  { id: "game", name: "Game", detail: "Lay out a level and inspect its connections." },
  { id: "film", name: "Film", detail: "Block the set before framing camera shots." },
  { id: "architecture", name: "Architecture", detail: "Sketch a plan for dimensions and sections." },
] as const;

/** Preview choices are local. Only an explicit apply changes the saved planning profile. */
export function PlanningPreset({ discipline, profile, busy, blocked, onApply }: {
  discipline: Discipline;
  profile: Profile | null;
  busy: boolean;
  blocked: boolean;
  onApply: (profile: Profile | null) => void;
}) {
  const id = useId();
  const [preview, setPreview] = useState<string | null>(null);
  const control = useRef<HTMLSelectElement>(null);
  const attempted = useRef<{ profile: Profile | null }>();
  const choice = preview ?? "keep";
  const preset = presets.find(item => item.id === choice);
  const example = examples.find(item => item.id === choice);
  const remove = choice === "remove" && profile !== null;
  const current = profile === "experiential" ? "Experience" : profile === "exhibition-event" ? "Exhibition / Event" : "Standard studio";
  const canApply = remove || (preset !== undefined && preset.profile !== profile);
  const exampleNotice = `Discipline example only. This scene uses ${discipline}.`;
  const detail = preset?.detail ?? example?.detail ?? (remove
    ? "Removes the saved planning data. Undo planning edit can restore it in this session."
    : profile ? "Keep the saved planning view and its authored zones and routes." : "Keep the standard Plan and Perspective views.");

  useEffect(() => {
    if (busy || !attempted.current) return;
    if (attempted.current.profile === profile) setPreview(null);
    attempted.current = undefined;
    if (nothingFocused()) control.current?.focus();
  }, [busy, profile]);

  useShortcut({ id: "experience-preview-preset", label: "Studio: preview a planning preset", key: "", enabled: () => !blocked, run: () => {
    const details = control.current?.closest("details");
    if (details) details.open = true;
    control.current?.focus();
  } });

  function apply() {
    if (!canApply || blocked) return;
    const next = preset?.profile ?? null;
    attempted.current = { profile: next };
    onApply(next);
  }

  return (
    <div className="space-y-2" role="group" aria-label="Starting intent">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label htmlFor={id}>Planning preset</label>
        <select id={id} ref={control} value={choice === "remove" && !remove ? "keep" : choice} disabled={blocked}
          aria-describedby={`${id}-preview`} className="min-h-11 max-w-full rounded border bg-background px-2 text-xs focus-visible:outline focus-visible:outline-ring sm:min-h-9"
          onChange={event => setPreview(event.target.value === "keep" ? null : event.target.value)}>
          <option value="keep">Keep current view</option>
          <optgroup label="Optional planning presets">
            {presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </optgroup>
          <optgroup label="Discipline examples · preview only">
            {examples.map(item => <option key={item.id} value={item.id}>{item.name} example</option>)}
          </optgroup>
          {profile && <option value="remove">Remove saved planning preset</option>}
        </select>
        <span>Current · {current}</span>
      </div>
      <p id={`${id}-preview`} role="status" className="text-muted-foreground">
        {preset && <span className="text-foreground">Preview · {preset.name}. </span>}
        {detail}{example && ` ${exampleNotice}`}
      </p>
      {(preset || example) && (
        <div role="img" aria-label={`Starting view preview: Plan and ${preset ? "Journey" : "Perspective"}`}
          className="flex w-fit gap-1 text-[11px] text-muted-foreground">
          <span className={`rounded-sm border bg-muted px-2 py-1 ${preset ? "lg:order-last" : ""}`}>Plan</span>
          <span className="rounded-sm border bg-muted px-2 py-1">{preset ? "Journey" : "Perspective"}</span>
        </div>
      )}
      {preview !== null && (
        <div className="flex flex-wrap gap-2">
          {(preset || remove) && <Button type="button" size="sm" variant={remove ? "destructive" : "default"}
            className="min-h-11 sm:min-h-9" disabled={blocked || !canApply} onClick={apply}>
            {remove ? "Remove planning preset" : "Apply preset"}
          </Button>}
          <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy}
            onClick={() => { setPreview(null); control.current?.focus(); }}>Cancel preview</Button>
        </div>
      )}
    </div>
  );
}
