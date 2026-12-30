/**
 * AR on site for one frozen take (#385). The person types the survey here, then
 * opens AR in the panel below it. The survey is kept on this device for this take,
 * as an entry in progress, and the take is never changed.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArCalibrationPanel, type ArSensors } from "@/components/xr/ar-calibration-panel";
import { Button } from "@/components/ui/button";
import type { OpenArDevice } from "@/lib/ar-present";
import type { XrStage } from "@/lib/xr-present";
import type { Candidate } from "@shared/xr/ar-flow";
import { toMetres, type Method, type Unit } from "@shared/xr/calibration";
import { vec } from "@shared/xr/space";

const UNITS: Unit[] = ["m", "cm", "mm", "ft", "in"];
const METHODS: Record<Exclude<Method, "hit-test">, string> = { "total-station": "Total station", "laser-measure": "Laser measure", tape: "Tape", drawing: "Drawing" };
const NAMES = ["First mark", "Second mark", "Check mark"];
const FIELDS = [["takeX", "Take x"], ["takeY", "Take height"], ["takeZ", "Take z"], ["siteX", "Site x"], ["siteY", "Site height"], ["siteZ", "Site z"]] as const;
type Mark = Record<(typeof FIELDS)[number][0], string>;
interface Survey { unit: Unit; method: Exclude<Method, "hit-test"> | ""; by: string; accuracy: string; pointing: string; checked: string | null; marks: Mark[] }
const BLANK: Survey = { unit: "m", method: "", by: "", accuracy: "", pointing: "", checked: null,
  marks: NAMES.map(() => ({ takeX: "", takeY: "0", takeZ: "", siteX: "", siteY: "0", siteZ: "" })) };

const key = (takeId: string) => `scenographist:ar-survey:${encodeURIComponent(takeId)}`;
function saved(takeId: string): Survey {
  try {
    const found = JSON.parse(localStorage.getItem(key(takeId)) ?? "null") as Partial<Survey> | null;
    if (found && UNITS.includes(found.unit!) && Array.isArray(found.marks) && found.marks.length === NAMES.length
      && found.marks.every((m) => FIELDS.every(([f]) => typeof m?.[f] === "string"))
      && [found.by, found.accuracy, found.pointing].every((v) => typeof v === "string") && (found.method === "" || found.method! in METHODS))
      // Confirmed again on each visit: the marks may have moved.
      return { ...BLANK, ...found, checked: null } as Survey;
  } catch { /* Start blank. */ }
  return BLANK;
}
/** A plain number with a point. "1,5" is refused, not read as 15. */
const number = (text: string) => /^\s*[-+]?(?:\d+\.?\d*|\.\d+)\s*$/.test(text) ? Number(text) : null;

export function surveyCandidates(survey: Survey): Candidate[] {
  return survey.marks.map((mark, i) => {
    const at = (names: readonly (keyof Mark)[]) => { const [x, y, z] = names.map((n) => number(mark[n])); return x === null || y === null || z === null ? null : vec(x, y, z); };
    const take = at(["takeX", "takeY", "takeZ"]), site = at(["siteX", "siteY", "siteZ"]);
    return {
      id: `mark-${i + 1}`, label: NAMES[i], take: take ?? vec(NaN, NaN, NaN), unit: survey.unit, accuracy: number(survey.accuracy), verified: survey.checked !== null && !!take && !!site,
      ...(take && site ? { site } : {}),
      ...(survey.method && survey.checked ? { provenance: { method: survey.method, by: survey.by.trim() || null, at: survey.checked } } : {}),
    };
  });
}

const sensors: ArSensors = { floorNormal: () => null, now: () => new Date().toISOString(), newId: () => crypto.randomUUID() };

export function SiteReview({ takeId, stage }: { takeId: string; stage: () => XrStage | null }) {
  const [open, setOpen] = useState(false);
  const [survey, setSurvey] = useState(() => saved(takeId));
  useEffect(() => { setSurvey(saved(takeId)); }, [takeId]);
  const change = (next: Partial<Survey>) => setSurvey((now) => {
    // A changed number has not been checked.
    const after = { ...now, checked: null, ...next };
    try { localStorage.setItem(key(takeId), JSON.stringify(after)); } catch { /* It still works for this visit. */ }
    return after;
  });
  const candidates = useMemo(() => surveyCandidates(survey), [survey]);
  const pointing = number(survey.pointing), pointingM = pointing !== null && pointing > 0 ? toMetres(vec(pointing, 0, 0), survey.unit).x : null;
  const openDevice = useCallback<OpenArDevice>(async (session, tracking) => (await import("@/lib/ar-present")).presentAr(stage, session, tracking), [stage]);
  const complete = candidates.every((c) => c.site) && survey.method !== "" && (number(survey.accuracy) ?? 0) > 0 && pointingM !== null;

  const field = "h-11 w-full rounded border bg-background px-2";
  return (
    <details name="review-device" className="px-3 font-mono text-xs" onToggle={(event) => { if (event.currentTarget.open) setOpen(true); }}>
      <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline focus-visible:outline-2">AR on site</summary>
      {/* Mounted once opened: closing this must not end a session. */}
      {open && <div className="absolute inset-x-2 bottom-full z-20 max-h-[60dvh] max-w-md space-y-4 overflow-auto rounded border bg-card p-3 shadow-lg">
        <section aria-label="Survey" className="space-y-3">
          <h2 className="font-serif text-xl leading-tight">Survey</h2>
          <p className="text-muted-foreground">Enter three marks you measured on site. Two place the take and the third checks it. Take positions are in metres.</p>
          <div className="grid grid-cols-2 gap-2">
            <label>Site unit<select className={field} value={survey.unit} onChange={(e) => change({ unit: e.target.value as Unit })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></label>
            <label>Measured with<select className={field} value={survey.method} onChange={(e) => change({ method: e.target.value as Survey["method"] })}>
              <option value="" disabled>Choose</option>{Object.entries(METHODS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
            <label>Survey accuracy, ± {survey.unit}<input className={field} inputMode="decimal" value={survey.accuracy} onChange={(e) => change({ accuracy: e.target.value })} /></label>
            <label>Pointing accuracy, ± {survey.unit}<input className={field} inputMode="decimal" value={survey.pointing} onChange={(e) => change({ pointing: e.target.value })} /></label>
            <label className="col-span-2">Measured by (a role, not a name)<input className={field} value={survey.by} onChange={(e) => change({ by: e.target.value })} /></label>
          </div>
          {survey.marks.map((mark, i) => (
            <fieldset key={NAMES[i]} className="grid grid-cols-3 gap-2">
              <legend>{NAMES[i]}</legend>
              {FIELDS.map(([name, text]) => <label key={name}>{text}
                <input className={field} inputMode="text" value={mark[name]} aria-invalid={mark[name].trim() !== "" && number(mark[name]) === null}
                  onChange={(e) => change({ marks: survey.marks.map((m, n) => n === i ? { ...m, [name]: e.target.value } : m) })} /></label>)}
            </fieldset>
          ))}
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" disabled={!complete} checked={survey.checked !== null}
            onChange={(e) => change({ checked: e.target.checked ? new Date().toISOString() : null })} />I checked these numbers against the survey</label>
          {!complete && <p>Fill in every mark, the method and both accuracies first.</p>}
        </section>
        {survey.checked !== null
          ? <ArCalibrationPanel takeId={takeId} candidates={candidates} sensors={sensors} openDevice={openDevice} pointingM={pointingM} />
          : <p role="status">AR opens after the survey is checked.</p>}
        <Button type="button" variant="outline" className="min-h-11" onClick={(event) => { const box = event.currentTarget.closest("details"); if (box) { box.open = false; box.querySelector("summary")?.focus(); } }}>Close</Button>
      </div>}
    </details>
  );
}
