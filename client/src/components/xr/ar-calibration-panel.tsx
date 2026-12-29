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
import { ArCalibrationFlow, basisIssues, type Candidate } from "@shared/xr/ar-flow";
import { surveyFit, TOLERANCES, type Use } from "@shared/xr/calibration";
import type { Vec3 } from "@shared/xr/space";
import { deviceToSite, levelFloor, registerSite, takeToDevice, type Registration } from "@shared/xr/ar-register";
import type { SessionLike, XrSystemLike } from "@shared/xr/vr-session";
import type { ArDevice, OpenArDevice } from "@/lib/ar-present";
import { observationPrefix, readArObservations, saveArObservation } from "@/lib/ar-observations";
import { browserXr } from "@/lib/xr-system";

export interface ArSensors { floorNormal(): Vec3 | null; now(): string; newId(): string }
const NONE: Vec3[] = [];
const USES: Record<Use, string> = { "visual-review": "Visual review", "layout-check": "Layout check", "setting-out": "Setting out" };

export function ArCalibrationPanel({ takeId, candidates, extent = NONE, sensors, xr = browserXr(), tracking = "tracking", openDevice, pointingM = null }: {
  takeId: string; candidates: Candidate[]; extent?: Vec3[]; sensors: ArSensors; xr?: XrSystemLike | null;
  /** Tracking as the AR session reports it; a change is applied to the flow. */
  tracking?: "tracking" | "lost";
  /** Draws over the camera and reads the marker. Without it the panel only calibrates. */
  openDevice?: OpenArDevice;
  /** How closely the person can hold the marker on a mark, ± metres, as they declared it. */
  pointingM?: number | null;
}) {
  const section = useRef<HTMLElement>(null);
  const device = useRef<ArDevice | null>(null);
  const [ready, setReady] = useState(false);
  /** Marks pointed at so far, and what they are for. */
  const [aim, setAim] = useState<Vec3[]>([]);
  /** Pointing at the same marks again, to see how far the heading has moved. */
  const [checkingHeading, setCheckingHeading] = useState(false);
  const [placed, setPlaced] = useState<Registration | null>(null);
  const [heading, setHeading] = useState<string | null>(null);
  const [who, setWho] = useState({ device: "", operator: "" });
  const forget = () => { setPlaced(null); setHeading(null); setAim([]); setCheckingHeading(false); device.current?.show([], null); };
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
    const r = await enterAr(xr, openDevice ? section.current ?? undefined : undefined);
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
      device.current = null; setReady(false); forget();
      setMode("plan");
      setPlanReason("AR ended. The 2D plan is available. Align again in a new session.");
    };
    // Positions pointed at before a loss may no longer be where they were.
    const moved = (now: "lost" | "restored") => { flow.tracking(now); if (now === "lost") forget(); refresh(); };
    const visible = () => {
      moved(session.visibilityState === "visible" ? "restored" : "lost");
    };
    session.addEventListener("end", end);
    session.addEventListener("visibilitychange", visible);
    active.current = { session, detach: () => {
      session.removeEventListener("end", end);
      session.removeEventListener("visibilitychange", visible);
    } };
    setMode("ar"); setPlanReason(null);
    if (!openDevice) return;
    if (!(session as { domOverlayState?: unknown }).domOverlayState) {
      // Without them on screen there would be no way to mark anything, or to see that it is unsure.
      await session.end().catch(() => undefined);
      setPlanReason("This browser can't show the controls over the camera; showing the 2D plan");
      return;
    }
    try {
      const opened = await openDevice(session, moved);
      if (active.current?.session !== session) return;
      device.current = opened; setReady(true);
    } catch {
      if (active.current?.session !== session) return;
      await session.end().catch(() => undefined);
      setPlanReason("The 3D view could not be drawn over the camera; showing the 2D plan");
    }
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
  /** The floor as it was read. The record keeps this, not the levelled one. */
  const floorNormal = () => openDevice ? device.current?.floorNormal() ?? null : sensors.floorNormal();
  // The floor under the marker changes without an event.
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(refresh, 500);
    return () => clearInterval(timer);
  }, [ready]);
  const calibrate = () => {
    flow.forgetChecks(); forget();
    const measuredFloor = floorNormal() ?? { x: 0, y: 0, z: 0 };
    const r = flow.solve({ floorNormal: openDevice ? levelFloor(measuredFloor) ?? measuredFloor : measuredFloor, measuredFloor, observedAt: sensors.now(), id: sensors.newId() });
    setError(r.ok ? null : r.error);
    if (!r.ok) calibrateRef.current?.focus();
    refresh();
  };
  const act = (fn: () => unknown) => { try { fn(); setError(null); } catch (e) { setError((e as Error).message); } refresh(); };

  const issues = flow.issues();
  const status = flow.status();
  const draft = flow.draft;
  const warning = flow.spacingWarning();
  const floor = mode === "ar" ? flow.checkFloor(floorNormal()) : null;
  const saved = archive?.takeId === takeId ? archive.records : undefined;
  const label = (id: string) => candidates.find((c) => c.id === id)?.label ?? id;
  const committed = status.kind === "aligned" ? flow.committedCalibration : null;
  const fit = committed && surveyFit(committed);
  const checks = committed ? candidates.filter((c) => !committed.references.some((r) => r.id === c.id) && basisIssues(c).length === 0) : [];
  const point = () => {
    const found = device.current?.point() ?? null;
    setError(found ? null : "No floor under the marker. Point the device at the floor.");
    return found;
  };
  const mark = () => {
    const found = committed && point();
    if (!found) return;
    const points = [...aim, found];
    if (points.length < 2) { setAim(points); if (!placed) device.current?.show(points, null); return; }
    if (placed) {
      const r = flow.measureOrientation(deviceToSite(placed, points[0]), deviceToSite(placed, points[1]), "m");
      setAim([]); setCheckingHeading(false);
      if (r.error !== undefined) setError(r.error); else setHeading(`Heading is off by ${r.deg.toFixed(2)}°`);
      return;
    }
    const misfit = flow.surveyProblem();
    if (misfit) { forget(); setError(misfit); return; }
    const tolerance = flow.declaration?.toleranceM ?? TOLERANCES["visual-review"];
    const r = registerSite(committed, [points[0], points[1]], tolerance + 2 * (pointingM ?? 0));
    if (!r.ok) { forget(); setError(r.error); return; }
    setPlaced(r.registration); setAim([]);
    device.current?.show([], takeToDevice(committed, r.registration));
  };
  const measure = (c: Candidate) => {
    const found = placed && point();
    if (!found) return;
    const phase = flow.confidence().kind === "unknown" ? "initial" as const : "after-walk" as const;
    const r = flow.measure({ id: c.id, take: c.take, site: deviceToSite(placed, found), unit: "m", accuracy: pointingM, survey: c.site && c.unit ? { site: c.site, unit: c.unit } : undefined }, phase, sensors.now());
    if ("error" in r) setError(r.error);
    refresh();
  };
  const receipt = () => {
    const body = JSON.stringify(flow.receipt({ device: who.device.trim() || null, operator: who.operator.trim() || null, browser: navigator.userAgent, observedAt: sensors.now(),
      marks: placed && pointingM !== null ? { distanceErrorM: placed.mismatchM, heightErrorM: placed.heightMismatchM, pointingM } : null }), null, 2);
    const url = URL.createObjectURL(new Blob([body], { type: "application/json" })), link = document.createElement("a");
    link.href = url; link.download = `ar-receipt-${takeId}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };
  const drift = flow.drift();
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
    <section ref={section} aria-label={`AR calibration · take ${takeId}`} className="font-mono text-xs" data-testid="ar-calibration">
      {/* Over the camera the browser makes the section fill the screen, so the controls keep to the bottom. */}
      <div className={`space-y-3 ${mode === "ar" && openDevice ? "absolute inset-x-0 bottom-0 max-h-[45dvh] overflow-auto border-t bg-card p-3" : ""}`}>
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
        <select value={flow.declaration?.use ?? ""} onChange={(e) => {
          // The marks were accepted for the old tolerance, so they are pointed at again for the new one.
          flow.declare(e.target.value as Use, sensors.now()); forget(); refresh();
        }}>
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
        {status.kind !== "idle" && <button type="button" className="h-11 rounded border px-3" onClick={() => { forget(); act(() => flow.reset()); }}>Reset alignment on this device</button>}
      </div>
      {error && <p role="alert" data-testid="ar-error">{error}</p>}
      <p role="status" data-testid="ar-status">{flow.statusText()}</p>
      <p data-testid="ar-confidence">{flow.confidenceText()}</p>
      {ready && committed && (
        <section aria-label="Place on site" className="space-y-2" data-testid="ar-place">
          {!placed || checkingHeading ? (
            <>
              <p role="status">{`Hold the ring on ${label(committed.references[aim.length].id)}, then mark it.`}</p>
              <button type="button" className="h-11 rounded bg-primary px-3 text-primary-foreground" onClick={mark}>Mark {label(committed.references[aim.length].id)}</button>
            </>
          ) : (
            <>
              <p role="status">{`The take is placed. The marks agree with the survey to ${Math.round(placed.mismatchM * 1000)} mm, and to ${Math.round(placed.heightMismatchM * 1000)} mm in height. Between them the survey and the take differ by ${Math.round(fit!.distanceErrorM * 1000)} mm, and by ${Math.round(fit!.heightErrorM * 1000)} mm in height.`}</p>
              <div className="flex flex-wrap gap-2">
                {checks.map((c) => flow.checkProblem(c.id) ? <p key={c.id} role="note" data-testid="ar-check-problem">{flow.checkProblem(c.id)}</p> : <button key={c.id} type="button" className="h-11 rounded border px-3" onClick={() => measure(c)}>Check {c.label}{flow.confidence().kind === "measured" && " after walking"}</button>)}
                <button type="button" className="h-11 rounded border px-3" onClick={() => setCheckingHeading(true)}>Check heading</button>
                <button type="button" className="h-11 rounded border px-3" onClick={() => { flow.forgetChecks(); forget(); }}>Mark both again</button>
              </div>
              {!checks.length && <p>Add a third surveyed mark to check the placement.</p>}
            </>
          )}
          {drift && <p data-testid="ar-drift">{`After walking, the check moved by ${Math.round(drift.driftM * 1000)} mm.`}</p>}
          {heading && <p data-testid="ar-heading">{heading}</p>}
        </section>
      )}
      {openDevice && flow.confidence().kind === "measured" && (
        <fieldset className="space-y-2">
          <legend>Record</legend>
          <label className="block">Device model <input className="h-11 w-full rounded border bg-background px-2" value={who.device} onChange={(e) => setWho({ ...who, device: e.target.value })} /></label>
          <label className="block">Your role, not your name <input className="h-11 w-full rounded border bg-background px-2" value={who.operator} onChange={(e) => setWho({ ...who, operator: e.target.value })} /></label>
          <button type="button" className="h-11 rounded border px-3" onClick={receipt}>Download record</button>
        </fieldset>
      )}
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
      </div>
    </section>
  );
}
