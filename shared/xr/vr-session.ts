/**
 * X1 (#384): the VR session adapter.
 *
 * It speaks to a WebXR-shaped system through the narrow interfaces below.
 * Tests pass a mock; the browser passes `navigator.xr`. Nothing starts without
 * an explicit `enter()`. When entry is refused, cancelled or ends, the desktop
 * review takes over again with the same take.
 */
import type { Input } from "../playback/engine";
import { floorHit, floorKind, pickStop, presence, referenceSpacePreference, rigAt, snapTurn, spotForViewpoint, teleport, teleportProblem, viewerInWorld, type Posture, type Space, type XrStop, type XrWorld } from "./navigation";
import { rotateY, toWorld, vec, wrapAngle, type Rig, type Vec3 } from "./space";

export interface PoseLike { transform: { position: { x: number; y: number; z: number }; orientation: { x: number; y: number; z: number; w: number } }; emulatedPosition?: boolean }
export interface FrameLike { getViewerPose(space: unknown): PoseLike | null | undefined }
export interface SessionLike {
  requestReferenceSpace(type: Space): Promise<unknown>;
  requestAnimationFrame(cb: (time: number, frame: FrameLike) => void): number;
  cancelAnimationFrame?(handle: number): void;
  addEventListener(type: "end" | "visibilitychange", cb: () => void): void;
  removeEventListener(type: "end" | "visibilitychange", cb: () => void): void;
  end(): Promise<void>;
  readonly frameRate?: number;
  readonly visibilityState?: "visible" | "visible-blurred" | "hidden";
}
export interface XrSystemLike {
  isSessionSupported(mode: "immersive-vr" | "immersive-ar"): Promise<boolean>;
  requestSession(mode: "immersive-vr" | "immersive-ar", init?: { optionalFeatures?: string[]; requiredFeatures?: string[]; domOverlay?: { root: unknown } }): Promise<SessionLike>;
}

export type VrState = "desktop" | "requesting" | "immersive" | "suspended";
export type VrEvent =
  | { type: "entered"; posture: Posture; space: Space; floor: "tracked" | "estimated" | "seated" }
  | { type: "entry-failed"; message: string }
  | { type: "tracking-lost"; atMs: number }
  | { type: "tracking-recovered"; atMs: number }
  | { type: "exited"; takeId: string; viewpointId: string | null; stopId: string | null }
  | { type: "posture"; posture: Posture }
  | { type: "reset" };

/** Where the viewer came from in the desktop review, so exit returns there. */
export interface Origin { viewpointId?: string | null; stopId?: string | null }

/** Yaw of a unit quaternion about +Y (the head's heading). */
export function headingOf(q: { x: number; y: number; z: number; w: number }) {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
}

export class VrController {
  state: VrState = "desktop";
  rig: Rig | null = null;
  head: Vec3 = vec(0, 0, 0);
  headYaw = 0;
  readonly events: VrEvent[] = [];
  /** Display frame intervals in ms, from the session's own timestamps. */
  readonly intervals: number[] = [];
  private session: SessionLike | null = null;
  private entryEpoch = 0;
  private frameHandle: number | null = null;
  private space: unknown = null;
  private lastTime: number | null = null;
  private lastPresence = "";
  private listeners = 0;
  private origin: Origin = {};
  private posture: Posture = "standing";
  private spaceKind: Space | null = null;
  private spot: { position: Vec3; yaw: number } | null = null;
  private onEnd = () => this.ended();
  private onVisibility = () => { if (this.session && this.concealed(this.session)) this.lose(this.lastTime ?? 0); };

  constructor(
    readonly world: XrWorld,
    private readonly opts: { xr?: XrSystemLike | null; playback?: { apply(input: Input): void }; focusDesktop?: () => void; snapStep?: number;
      /** Draws the take into the headset. Entry fails, and the session ends, when it can't. */
      present?: (session: SessionLike, space: unknown, kind: Space) => Promise<void> } = {},
  ) {}

  /** Whether immersive VR can be offered at all; the desktop review is always available. */
  async supported(): Promise<boolean> {
    if (!this.opts.xr) return false;
    try { return await this.opts.xr.isSessionSupported("immersive-vr"); } catch { return false; }
  }

  /** Explicit entry, from a user action only. */
  async enter(posture: Posture, origin: Origin = {}): Promise<boolean> {
    if (this.state !== "desktop") return false;
    if (!this.opts.xr) return this.fail("This browser has no WebXR; keep reviewing on the desktop view");
    const epoch = ++this.entryEpoch;
    const returnTo = { ...origin };
    this.state = "requesting";
    let session: SessionLike;
    try {
      session = await this.opts.xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor"] });
    } catch {
      return epoch === this.entryEpoch && this.fail("VR did not start (cancelled or not allowed); the desktop review is unchanged");
    }
    if (epoch !== this.entryEpoch) {
      await session.end().catch(() => undefined);
      return false;
    }
    let endedDuringEntry = false;
    const ended = () => { endedDuringEntry = true; };
    session.addEventListener("end", ended);
    let space: unknown = null, kind: Space | null = null;
    for (const k of referenceSpacePreference(posture)) {
      if (epoch !== this.entryEpoch || endedDuringEntry) break;
      try {
        space = await session.requestReferenceSpace(k);
        if (space != null) { kind = k; break; }
      } catch { /* try the next */ }
    }
    let drawn = true;
    if (kind && this.opts.present && epoch === this.entryEpoch && !endedDuringEntry) {
      try { await this.opts.present(session, space, kind); } catch { drawn = false; }
    }
    session.removeEventListener("end", ended);
    if (epoch !== this.entryEpoch || endedDuringEntry || !kind || !drawn) {
      if (!endedDuringEntry) await session.end().catch(() => undefined);
      if (epoch !== this.entryEpoch) return false;
      return this.fail(endedDuringEntry ? "VR ended during entry; the desktop review is unchanged" :
        kind ? "The headset view could not be drawn; the desktop review is unchanged" :
        "This headset offers no usable reference space; the desktop review is unchanged");
    }
    this.session = session; this.space = space; this.origin = returnTo;
    session.addEventListener("end", this.onEnd); session.addEventListener("visibilitychange", this.onVisibility); this.listeners += 2;
    const vp = this.world.viewpoints.find((v) => v.id === returnTo.viewpointId);
    const stop = this.world.stops.find((s) => s.id === returnTo.stopId) ?? this.world.stops[0];
    const spot = vp ? spotForViewpoint(vp) : stop ? { position: stop.position, yaw: stop.yaw } : { position: vec(0, 0, 0), yaw: 0 };
    this.rig = rigAt(this.world, spot, posture, kind);
    this.posture = posture; this.spaceKind = kind; this.spot = spot;
    this.state = "immersive"; this.lastTime = null; this.lastPresence = ""; this.intervals.length = 0;
    this.events.push({ type: "entered", posture, space: kind, floor: floorKind(posture, kind) });
    this.requestFrame(session);
    return true;
  }

  private fail(message: string) {
    this.state = "desktop";
    this.events.push({ type: "entry-failed", message });
    this.opts.focusDesktop?.();
    return false;
  }

  private concealed(session: SessionLike) {
    return session.visibilityState === "hidden" || session.visibilityState === "visible-blurred";
  }

  private requestFrame(session: SessionLike) {
    this.frameHandle = session.requestAnimationFrame((time, frame) => this.loop(session, time, frame));
  }

  private loop(session: SessionLike, time: number, frame: FrameLike) {
    if (this.session !== session) return;
    this.frameHandle = null;
    if (this.concealed(session)) {
      this.lose(this.lastTime ?? 0);
      this.lastTime = null;
      this.requestFrame(session);
      return;
    }
    if (this.lastTime !== null && Number.isFinite(time) && time > this.lastTime) this.intervals.push(time - this.lastTime);
    this.lastTime = time;
    const pose = frame.getViewerPose(this.space);
    if (!pose || pose.emulatedPosition) this.lose(time);
    else {
      if (this.state === "suspended") { this.state = "immersive"; this.events.push({ type: "tracking-recovered", atMs: time }); }
      const p = pose.transform.position;
      this.head = vec(p.x, p.y, p.z); this.headYaw = headingOf(pose.transform.orientation);
      this.feedPresence();
    }
    if (this.session === session) this.requestFrame(session);
  }

  private lose(time: number) {
    if (this.state !== "immersive") return;
    this.state = "suspended";
    this.events.push({ type: "tracking-lost", atMs: time });
  }

  private feedPresence() {
    if (!this.rig || !this.opts.playback) return;
    const zones = presence(this.world, this.viewer().position);
    const key = zones.join("|");
    if (key === this.lastPresence) return; // only changes reach T1, so no duplicate zone inputs
    this.lastPresence = key;
    this.opts.playback.apply({ kind: "presence", zoneIds: zones });
  }

  viewer() { return viewerInWorld(this.rig!, this.head, this.headYaw); }

  /** Teleport and turning are suspended while tracking is lost. */
  teleport(dest: { x: number; z: number }): { ok: boolean; error?: string } {
    if (this.state !== "immersive" || !this.rig) return { ok: false, error: this.state === "suspended" ? "Tracking lost: hold still until the view returns" : "Not in VR" };
    const r = teleport(this.world, this.rig, this.head, dest);
    this.rig = r.rig;
    if (r.ok) this.feedPresence();
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }
  turn(direction: "left" | "right"): boolean {
    if (this.state !== "immersive" || !this.rig) return false;
    const step = this.opts.snapStep ?? Math.PI / 4;
    this.rig = snapTurn(this.rig, this.head, direction === "left" ? step : -step);
    return true;
  }

  /** Switch seated/standing in place: only the height changes; world scale and every landmark stay put. */
  setPosture(posture: Posture): boolean {
    if (!this.rig || !this.spaceKind || this.state === "desktop") return false;
    const lifted = rigAt(this.world, { position: this.rig.position, yaw: this.rig.yaw }, posture, this.spaceKind);
    this.rig = { yaw: this.rig.yaw, position: vec(this.rig.position.x, lifted.position.y, this.rig.position.z) };
    this.posture = posture;
    this.events.push({ type: "posture", posture });
    return true;
  }
  get currentPosture() { return this.posture; }

  /** Explicit "Reset view": put the viewer back on the entry spot, facing its direction, wherever they now stand. */
  resetOrigin(): boolean {
    if (this.state !== "immersive" || !this.rig || !this.spot) return false;
    const yaw = wrapAngle(this.spot.yaw - this.headYaw);
    const head = rotateY(vec(this.head.x, 0, this.head.z), yaw);
    this.rig = { yaw, position: vec(this.spot.position.x - head.x, this.rig.position.y, this.spot.position.z - head.z) };
    this.events.push({ type: "reset" });
    return true;
  }

  /** Jump to a desktop review viewpoint; refused once the session is ending or tracking is lost. */
  goToViewpoint(id: string): { ok: boolean; error?: string } {
    if (this.state !== "immersive" || !this.rig) return { ok: false, error: this.state === "suspended" ? "Tracking lost: hold still until the view returns" : "Not in VR" };
    const vp = this.world.viewpoints.find((v) => v.id === id);
    if (!vp) return { ok: false, error: `Viewpoint ${id} is not in take ${this.world.takeId}` };
    this.spot = spotForViewpoint(vp);
    this.rig = rigAt(this.world, this.spot, this.posture, this.spaceKind!);
    return this.resetOrigin() ? { ok: true } : { ok: false, error: "Not in VR" };
  }

  /** Point a controller ray (in the reference space) at the floor to choose a named review stop, then go there. */
  selectStop(rayOrigin: Vec3, rayDir: Vec3): { ok: true; stop: XrStop } | { ok: false; error: string } {
    if (this.state !== "immersive" || !this.rig) return { ok: false, error: this.state === "suspended" ? "Tracking lost: hold still until the view returns" : "Not in VR" };
    const stop = pickStop(this.world, toWorld(this.rig, rayOrigin), rotateY(rayDir, this.rig.yaw));
    if (!stop) return { ok: false, error: "Point at a review stop on the floor" };
    const moved = this.teleport({ x: stop.position.x, z: stop.position.z });
    return moved.ok ? { ok: true, stop } : { ok: false, error: moved.error ?? "That stop can't be reached" };
  }

  /** Where a ray (in the reference space) would take the viewer: a named stop, or open walkable floor. */
  aim(rayOrigin: Vec3, rayDir: Vec3): { x: number; z: number; stop: XrStop | null } | null {
    if (this.state !== "immersive" || !this.rig) return null;
    const origin = toWorld(this.rig, rayOrigin), dir = rotateY(rayDir, this.rig.yaw);
    const stop = pickStop(this.world, origin, dir), hit = stop ? { x: stop.position.x, z: stop.position.z } : floorHit(this.world, origin, dir);
    return hit && !teleportProblem(this.world, hit) ? { ...hit, stop } : null;
  }

  /** The visible Exit control. */
  async exit() {
    ++this.entryEpoch;
    if (this.state === "requesting") this.state = "desktop";
    const session = this.session;
    if (!session) return;
    try { await session.end(); }
    catch { /* release the adapter even if the XR runtime no longer accepts session calls */ }
    finally { if (this.session === session) this.ended(); }
  }

  private ended() {
    const session = this.session;
    if (!session) return;
    if (this.frameHandle !== null) session.cancelAnimationFrame?.(this.frameHandle);
    this.frameHandle = null;
    session.removeEventListener("end", this.onEnd); session.removeEventListener("visibilitychange", this.onVisibility); this.listeners -= 2;
    this.session = null; this.space = null; this.rig = null; this.state = "desktop"; this.spot = null; this.spaceKind = null;
    this.events.push({ type: "exited", takeId: this.world.takeId, viewpointId: this.origin.viewpointId ?? null, stopId: this.origin.stopId ?? null });
    this.opts.focusDesktop?.();
  }

  /** Session listeners currently attached (for the no-duplicate-handlers check). */
  get attachedListeners() { return this.listeners; }

  /** Median and p95 frame time, and frames that took longer than 1.5 display intervals. */
  frameStats(nominalHz = this.session?.frameRate ?? 90) {
    const sorted = [...this.intervals].sort((a, b) => a - b);
    const pick = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : null);
    const budget = 1000 / nominalHz;
    const dropped = this.intervals.reduce((n, d) => n + Math.max(0, Math.round(d / budget) - 1), 0);
    return { frames: this.intervals.length + (this.lastTime === null ? 0 : 1), medianMs: pick(0.5), p95Ms: pick(0.95), dropped, nominalHz };
  }

  /** Frame-time distribution in whole display intervals: 1 = on time, 2 = one missed, 3+ = more. */
  frameHistogram(nominalHz = this.session?.frameRate ?? 90) {
    const budget = 1000 / nominalHz;
    const bins = { onTime: 0, oneLate: 0, twoOrMoreLate: 0 };
    for (const d of this.intervals) { const n = Math.max(1, Math.round(d / budget)); if (n === 1) bins.onTime++; else if (n === 2) bins.oneLate++; else bins.twoOrMoreLate++; }
    return bins;
  }
}

/**
 * What a run on a physical headset must record. Filled only from a real run:
 * every field stays null, and status stays "pending", until someone observes it.
 */
export interface HeadsetRecord {
  status: "pending" | "observed";
  headset: string | null; runtimeBuild: string | null; browser: string | null; refreshHz: number | null;
  workload: string | null; medianFrameMs: number | null; p95FrameMs: number | null; droppedFrames: number | null;
  trackingLossEvents: number | null; reentry: string | null; seatedCompleted: boolean | null;
  landmarks: { seated: boolean | null; standing: boolean | null }; assetBudget: string | null;
  /** Independent proof: who ran it, when, and where the raw capture is kept. */
  operator: string | null; observedAt: string | null; captureRef: string | null;
}
export function unfilledHeadsetRecord(): HeadsetRecord {
  return { status: "pending", headset: null, runtimeBuild: null, browser: null, refreshHz: null, workload: null, medianFrameMs: null, p95FrameMs: null,
    droppedFrames: null, trackingLossEvents: null, reentry: null, seatedCompleted: null, landmarks: { seated: null, standing: null }, assetBudget: null,
    operator: null, observedAt: null, captureRef: null };
}

/**
 * How an emulated capture was made, so it is never mistaken for a headset run.
 * WebXR has no dropped-frame counter: drops are inferred from the gaps between
 * XRSession.requestAnimationFrame timestamps against an assumed refresh rate.
 */
export function fixtureCapture(stats: ReturnType<VrController["frameStats"]>, histogram: ReturnType<VrController["frameHistogram"]>) {
  return {
    kind: "emulated" as const, runtime: "mock WebXR (tests/fixtures/xr/mock-xr.ts)", refreshHzAssumed: stats.nominalHz,
    droppedFramesMethod: "inferred from requestAnimationFrame timestamp gaps; WebXR exposes no dropped-frame counter",
    stats, histogram,
  };
}
