/**
 * #385: the calibration panel for on-site AR of one frozen take. It is an
 * isolated adapter: it reads the take's reference points, keeps calibrations
 * as observations on this device and never writes the take. AR is requested
 * only from the explicit button; without support or permission the 2D plan
 * stays in charge. Floor and tracking come from the AR session through
 * `sensors`, mocked in tests.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { enterAr } from "@shared/xr/ar-session";
import { ArCalibrationFlow, type Candidate } from "@shared/xr/ar-flow";
import { TOLERANCES, type Use } from "@shared/xr/calibration";
import type { Vec3 } from "@shared/xr/space";
import type { SessionLike, XrSystemLike } from "@shared/xr/vr-session";
import { observationPrefix, readArObservations, saveArObservation } from "@/lib/ar-observations";
import { browserXr } from "@/lib/xr-system";

export interface ArSensors { floorNormal(): Vec3 | null; now(): string; newId(): string }
const NONE: Vec3[] = [];
const USES: Record<Use, string> = { "visual-review": "Visual review", "layout-check": "Layout check", "setting-out": "Setting out" };

export function ArCalibrationPanel({ takeId, candidates, extent = NONE, sensors, xr = browserXr(), tracking = "tracking" }: {
  takeId: string; candidates: Candidate[]; extent?: Vec3[]; sensors: ArSensors; xr?: XrSystemLike | null;
  /** Tracking as the AR session reports it; a change is applied to the flow. */
  tracking?: "tracking" | "lost";
}) {
  // One flow per take: choosing another take starts clean, so no stale calibration carries over.
  // Hosts pass stable (memoised) `candidates` and `extent`; a new array restarts the flow.
  const flow = useMemo(() => new ArCalibrationFlow(takeId, candidates, extent), [takeId, candidates, extent]);
  const [, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  useEffect(() => {
    flow.tracking(tracking === "lost" ? "lost" : "restored");
    refresh();
  }, [tracking, flow]);
  const [mode, setMode] = useState<"plan" | "ar" | "asking">("plan");
  const [planReason, setPlanReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const calibrateRef = useRef<HTMLButtonElement>(null);
  const request = useRef(0);
  const pending = useRef(false);
  const active = useRef<{ session: SessionLike; detach: () => void } | null>(null);
  const [archive, setArchive] = useState<{ takeId: string; records: ReturnType<typeof readArObservations> | null } | null>(null);
  const [archiveMessage, setArchiveMessage] = useState<{ takeId: string; text: string; failed: boolean } | null>(null);

  const readArchive = () => {
    try { setArchive({ takeId, records: readArObservations(window.localStorage, takeId) }); }
    catch { setArchive({ takeId, records: null }); }
  };

  useEffect(() => {
    readArchive();
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(observationPrefix(takeId))) readArchive();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [takeId]);

  useEffect(() => {
    setMode("plan"); setPlanReason(null); setError(null);
    return () => {
      request.current++;
      pending.current = false;
      const current = active.current;
      active.current = null;
      current?.detach();
      if (current) {
        flow.tracking("restarted");
        void current.session.end().catch(() => undefined);
      }
    };
  }, [flow, xr]);
  const openAr = async () => {
    if (pending.current || active.current) return;
    const attempt = ++request.current;
    pending.current = true;
    setMode("asking");
    const r = await enterAr(xr);
    if (attempt !== request.current) {
      if (r.mode === "ar") void r.session.end().catch(() => undefined);
      return;
    }
    pending.current = false;
    if (r.mode === "plan") { setMode("plan"); setPlanReason(r.reason); return; }
    const { session } = r;
    const end = () => {
      if (active.current?.session !== session) return;
      active.current.detach();
      active.current = null;
      flow.tracking("restarted");
      setMode("plan");
      setPlanReason("AR ended. The 2D plan is available. Align again in a new session.");
    };
    const visible = () => {
      flow.tracking(session.visibilityState === "visible" ? "restored" : "lost");
      refresh();
    };
    session.addEventListener("end", end);
    session.addEventListener("visibilitychange", visible);
    active.current = { session, detach: () => {
      session.removeEventListener("end", end);
      session.removeEventListener("visibilitychange", visible);
    } };
    setMode("ar"); setPlanReason(null);
  };
  const returnToPlan = async () => {
    const current = active.current;
    if (!current) return;
    try { await current.session.end(); }
    catch { setError("The browser could not end the AR session. Use the device exit control."); }
  };
  const toggle = (id: string) => {
    const now = flow.selected;
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id].slice(-2);
    flow.select(next);
    setError(null); refresh();
  };
  const calibrate = () => {
    const r = flow.solve({ floorNormal: sensors.floorNormal() ?? { x: 0, y: 0, z: 0 }, observedAt: sensors.now(), id: sensors.newId() });
    setError(r.ok ? null : r.error);
    if (!r.ok) calibrateRef.current?.focus();
    refresh();
  };
  const act = (fn: () => unknown) => { try { fn(); setError(null); } catch (e) { setError((e as Error).message); } refresh(); };

  const issues = flow.issues();
  const status = flow.status();
  const draft = flow.draft;
  const warning = flow.spacingWarning();
  const floor = mode === "ar" ? flow.checkFloor(sensors.floorNormal()) : null;
  const saved = archive?.takeId === takeId ? archive.records : undefined;
  const saveObservation = () => {
    const calibration = flow.committedCalibration;
    if (!calibration || flow.status().kind !== "aligned" || mode !== "ar") return;
    try {
      saveArObservation(window.localStorage, calibration);
      readArchive();
      setArchiveMessage({ takeId, text: `Observation ${calibration.id} saved on this device.`, failed: false });
    } catch {
      setArchiveMessage({ takeId, text: "Could not save the observation on this device. Check browser storage and retry while aligned.", failed: true });
    }
  };

  return (
    <section aria-label={`AR calibration · take ${takeId}`} className="space-y-3 font-mono text-xs" data-testid="ar-calibration">
      <h2 className="font-serif text-2xl leading-tight">Site calibration</h2>
      <p className="text-muted-foreground">Take {takeId} · frozen geometry. AR uses the camera to find the floor. The 2D plan stays available.</p>
      {mode === "ar" ? <div className="flex items-center gap-2"><p data-testid="ar-mode">AR open</p>
        <button type="button" className="h-11 rounded border px-3" onClick={() => void returnToPlan()}>Return to plan</button></div> : (
        <button type="button" className="h-11 rounded bg-primary px-3 text-primary-foreground" onClick={() => void openAr()} aria-disabled={mode === "asking"}>Open AR</button>
      )}
      {planReason && <p role="status" data-testid="ar-plan">{planReason}</p>}

      <fieldset>
        <legend>Reference points (pick two)</legend>
        {candidates.map((c) => (
          <label key={c.id} className="flex items-center gap-1">
            <input type="checkbox" checked={flow.selected.includes(c.id)} onChange={() => toggle(c.id)} />
            {c.label}{c.unit ? ` · ${c.unit}` : ""}{c.accuracy ? ` ±${c.accuracy} ${c.unit ?? ""}`.trimEnd() : ""}
          </label>
        ))}
      </fieldset>
      {issues.length > 0 && <ul aria-label="Before calibrating" data-testid="ar-issues">{issues.map((i) => <li key={i.message}>{i.message}</li>)}</ul>}

      <label className="flex items-center gap-1">Intended use
        <select value={flow.declaration?.use ?? ""} onChange={(e) => { flow.declare(e.target.value as Use, sensors.now()); refresh(); }}>
          <option value="" disabled>Choose before measuring</option>
          {(Object.keys(USES) as Use[]).map((u) => <option key={u} value={u}>{USES[u]} (±{TOLERANCES[u]} m)</option>)}
        </select>
      </label>
      {warning && <p role="note" data-testid="ar-spacing">{warning}</p>}
      {floor && <p data-testid="ar-floor">{floor.text}</p>}

      <div className="flex flex-wrap gap-2">
        <button ref={calibrateRef} type="button" className="h-11 rounded border px-3" aria-disabled={mode !== "ar" || issues.length > 0} onClick={() => { if (mode === "ar" && issues.length === 0) calibrate(); }}>
          {status.kind === "stale" ? "Realign" : "Calibrate"}
        </button>
        {draft && <button type="button" className="h-11 rounded border px-3" onClick={() => act(() => flow.commit())}>Use this alignment</button>}
        {draft && <button type="button" className="h-11 rounded border px-3" onClick={() => act(() => flow.cancel())}>Cancel</button>}
        {status.kind !== "idle" && <button type="button" className="h-11 rounded border px-3" onClick={() => act(() => flow.reset())}>Reset alignment on this device</button>}
      </div>
      {error && <p role="alert" data-testid="ar-error">{error}</p>}
      <p role="status" data-testid="ar-status">{flow.statusText()}</p>
      <p data-testid="ar-confidence">{flow.confidenceText()}</p>
      <details className="rounded border px-3">
        <summary className="min-h-11 cursor-pointer py-3">Calibration observations</summary>
        <div className="space-y-2 pb-3">
          <p className="text-muted-foreground">Device history for this take. Saved alignments are reference only until alignment and an independent checkpoint are verified in the field.</p>
          {saved === null && <p role="alert">Saved observations could not be read on this device.</p>}
          {saved && <>
            {saved.unreadable > 0 && <p role="status">Some saved observations could not be read.</p>}
            {saved.records.length === 0 ? <p>No saved observations for this take.</p> : (
              <ul aria-label="Saved calibration observations" className="space-y-2">
                {saved.records.map(record => <li key={record.id} className="break-words">
                  <p>{record.id} · 1:1 scale · Reference only</p>
                  <p className="text-muted-foreground"><time dateTime={record.observedAt}>{record.observedAt}</time> · {record.references.map(reference => `${reference.id} (${reference.unit})`).join(" + ")}</p>
                </li>)}
              </ul>
            )}
          </>}
          <button type="button" className="min-h-11 rounded border px-3" disabled={mode !== "ar" || status.kind !== "aligned"} onClick={saveObservation}>Save observation</button>
          {archiveMessage?.takeId === takeId && <p role={archiveMessage.failed ? "alert" : "status"}>{archiveMessage.text}</p>}
        </div>
      </details>
    </section>
  );
}
