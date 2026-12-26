import { describe, expect, it, vi } from 'vitest';
import { Playback, type PlaybackEvent } from '../../shared/playback/engine';
import { seconds } from '../../shared/playback/ticks';
import { floorKind, landmarkInSpace, rigAt, snapTurn, spotForViewpoint, teleport, teleportProblem, viewerInWorld, xrWorldFromSnapshot, SEATED_EYE_HEIGHT_M } from '../../shared/xr/navigation';
import { distance, round, roundVec, toLocal, toWorld, vec } from '../../shared/xr/space';
import { unfilledHeadsetRecord, VrController } from '../../shared/xr/vr-session';
import { deepFreeze, threeRoomScene, threeRoomScore } from '../../tests/fixtures/playback/three-room';
import { LANDMARKS, landmarkScene, landmarkViewpoints } from '../../tests/fixtures/xr/landmarks';
import { MockXr, pose } from '../../tests/fixtures/xr/mock-xr';

const world = () => xrWorldFromSnapshot('take-a', deepFreeze(landmarkScene()), landmarkViewpoints());
const pairwise = (pts: readonly { x: number; y: number; z: number }[]) => [distance(pts[0], pts[1]), distance(pts[1], pts[2]), distance(pts[0], pts[2])].map((d) => round(d, 9));
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('#384 frozen VR navigation', () => {
  it('reads a frozen take without writing, from the local transform double', () => {
    const scene = deepFreeze(threeRoomScene());
    const w = xrWorldFromSnapshot('take-a', scene);
    expect(w.source).toBe('double');
    expect(w.takeId).toBe('take-a');
    expect(Object.isFrozen(w) && Object.isFrozen(w.stops[0].position)).toBe(true);
    // Reuses the route stops: one per ordered visit, at its zone, facing along the route.
    expect(w.stops.map((s) => [s.id, s.zoneId, s.position.x, round(s.yaw, 6)])).toEqual([
      ['stop-a', 'room-a', -8, round(-Math.PI / 2, 6)], ['stop-b', 'room-b', 0, round(-Math.PI / 2, 6)], ['stop-c', 'room-c', 8, round(-Math.PI / 2, 6)]]);
  });

  it('maps world metres into the reference space and back, seated and standing', () => {
    const w = world();
    const vp = w.viewpoints[0];
    const standing = rigAt(w, spotForViewpoint(vp), 'standing', 'local-floor');
    expect(roundVec(viewerInWorld(standing, vec(0, 1.7, 0), 0).position)).toEqual(vec(0, 1.7, 0));
    const seated = rigAt(w, spotForViewpoint(vp), 'seated', 'local');
    expect(viewerInWorld(seated, vec(0, 0, 0), 0).position.y).toBe(SEATED_EYE_HEIGHT_M);
    for (const p of LANDMARKS) expect(roundVec(toWorld(standing, toLocal(standing, p)))).toEqual(roundVec(p));
    // Facing the viewpoint's target: the second landmark is 2 m straight ahead (-Z in the space).
    expect(roundVec(landmarkInSpace(standing, LANDMARKS[1]))).toEqual(vec(0, 0, -2));
    expect(floorKind('standing', 'local-floor')).toBe('tracked');
    expect(floorKind('standing', 'local')).toBe('estimated');
    expect(floorKind('seated', 'local')).toBe('seated');
  });

  it('teleports only to walkable, unblocked floor and keeps the rig on refusal', () => {
    const w = world();
    const rig = rigAt(w, spotForViewpoint(w.viewpoints[0]), 'standing', 'local-floor');
    const head = vec(0.3, 1.7, 0.2); // the viewer stands off-centre in their play area
    const ok = teleport(w, rig, head, { x: 3, z: -2 });
    expect(ok.ok).toBe(true);
    const at = viewerInWorld(ok.rig, head, 0).position;
    expect([round(at.x), round(at.z)]).toEqual([3, -2]);
    expect(teleport(w, rig, head, { x: 9, z: 0 })).toEqual({ ok: false, error: 'Not a walkable area of this take', rig });
    expect(teleportProblem(w, { x: 1.5, z: -1 })).toBe('Blocked by plinth');
    expect(teleportProblem(w, { x: NaN, z: 0 })).toBe('No floor there');
  });

  it('snap-turns about the viewer, keeping the viewer in place and every landmark distance unchanged', () => {
    const w = world();
    let rig = rigAt(w, spotForViewpoint(w.viewpoints[1]), 'standing', 'local-floor');
    const head = vec(0.5, 1.7, -0.4);
    const start = viewerInWorld(rig, head, 0).position;
    const before = LANDMARKS.map((p) => round(distance(start, p), 9));
    for (let i = 0; i < 4; i++) {
      rig = snapTurn(rig, head, Math.PI / 2);
      const here = viewerInWorld(rig, head, 0).position;
      expect(roundVec(here)).toEqual(roundVec(start));
      expect(LANDMARKS.map((p) => round(distance(here, p), 9))).toEqual(before);
      expect(pairwise(LANDMARKS.map((p) => landmarkInSpace(rig, p)))).toEqual([2, 3, round(Math.sqrt(13), 9)]);
    }
    expect(round(rig.yaw, 9)).toBe(round(rigAt(w, spotForViewpoint(w.viewpoints[1]), 'standing', 'local-floor').yaw, 9));
  });

  it('revisits the three synthetic positions with the desktop axes and distances', () => {
    const w = world();
    const seen = w.viewpoints.map((vp) => viewerInWorld(rigAt(w, spotForViewpoint(vp), 'standing', 'local-floor'), vec(0, 1.6, 0), 0));
    expect(seen.map((s) => roundVec({ ...s.position, y: 0 }))).toEqual(LANDMARKS.map((p) => roundVec(p)));
    expect(seen.map((s) => roundVec(s.axes.forward, 6))).toEqual([vec(0, 0, -1), vec(1, 0, 0), roundVec(vec(-3 / Math.sqrt(13), 0, 2 / Math.sqrt(13)), 6)]);
    for (const s of seen) expect(s.axes.up).toEqual(vec(0, 1, 0));
    expect(pairwise(seen.map((s) => s.position))).toEqual([2, 3, round(Math.sqrt(13), 9)]);
  });
});

describe('#384 VR session recovery and evidence (mocked XR, no device)', () => {
  it('offers only the desktop path without WebXR and never asks for a session unprompted', async () => {
    const focus = vi.fn();
    const none = new VrController(world(), { xr: undefined, focusDesktop: focus });
    expect(await none.supported()).toBe(false);
    expect(await none.enter('standing')).toBe(false);
    expect(none.events).toEqual([{ type: 'entry-failed', message: 'This browser has no WebXR; keep reviewing on the desktop view' }]);
    const xr = new MockXr();
    const vr = new VrController(world(), { xr });
    expect(await vr.supported()).toBe(true);
    expect(xr.requests).toBe(0);
    expect(await new VrController(world(), { xr: new MockXr({ supported: false }) }).supported()).toBe(false);
  });

  it('returns focus to the desktop after a cancelled entry', async () => {
    const focus = vi.fn();
    const vr = new VrController(world(), { xr: new MockXr({ refuse: true }), focusDesktop: focus });
    expect(await vr.enter('seated')).toBe(false);
    expect(vr.state).toBe('desktop');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(vr.events.at(-1)).toEqual({ type: 'entry-failed', message: 'VR did not start (cancelled or not allowed); the desktop review is unchanged' });
  });

  it('falls back to an estimated floor and enters at the chosen viewpoint', async () => {
    const xr = new MockXr({ spaces: ['local'] });
    const vr = new VrController(world(), { xr });
    await vr.enter('standing', { viewpointId: 'vp-north' });
    expect(vr.events[0]).toEqual({ type: 'entered', posture: 'standing', space: 'local', floor: 'estimated' });
    xr.last.frame(0, pose(0, 0, 0));
    expect(roundVec(vr.viewer().position)).toEqual(vec(0, 1.6, -2));
  });

  it('suspends navigation while tracking is lost and resumes when it returns', async () => {
    const xr = new MockXr();
    const vr = new VrController(world(), { xr });
    await vr.enter('standing');
    xr.last.frame(0, pose(0, 1.7, 0));
    xr.last.frame(11, null);
    expect(vr.state).toBe('suspended');
    expect(vr.teleport({ x: 3, z: -2 })).toEqual({ ok: false, error: 'Tracking lost: hold still until the view returns' });
    expect(vr.turn('left')).toBe(false);
    xr.last.frame(22, null); // still lost: one loss event, not one per frame
    xr.last.frame(33, pose(0, 1.7, 0));
    expect(vr.events.filter((e) => e.type.startsWith('tracking'))).toEqual([{ type: 'tracking-lost', atMs: 11 }, { type: 'tracking-recovered', atMs: 33 }]);
    expect(vr.teleport({ x: 3, z: -2 })).toEqual({ ok: true });
    xr.last.hide();
    expect(vr.state).toBe('suspended');
    xr.last.frame(44, pose(0, 1.7, 0));
    expect(vr.state).toBe('suspended');
    xr.last.visibilityState = 'visible';
    xr.last.frame(55, pose(0, 1.7, 0));
    expect(vr.state).toBe('immersive');
  });

  it('keeps the take and origin through exit and re-entry, with no duplicate handlers', async () => {
    const xr = new MockXr();
    const focus = vi.fn();
    const vr = new VrController(world(), { xr, focusDesktop: focus });
    for (const round of [1, 2, 3]) {
      await vr.enter(round % 2 ? 'standing' : 'seated', { viewpointId: 'vp-east', stopId: null });
      expect(vr.attachedListeners).toBe(2);
      expect(xr.last.listenerCount).toBe(2);
      await vr.exit();
      expect(vr.attachedListeners).toBe(0);
      expect(xr.last.listenerCount).toBe(0);
      expect(vr.state).toBe('desktop');
    }
    expect(vr.events.filter((e) => e.type === 'exited')).toEqual(Array(3).fill({ type: 'exited', takeId: 'take-a', viewpointId: 'vp-east', stopId: null }));
    expect(focus).toHaveBeenCalledTimes(3);
    await flush();
  });

  it('binds viewer position to T1 zone entry: one presence input per change, one cue per entry', async () => {
    const xr = new MockXr();
    const pb = new Playback(threeRoomScore());
    const applied: unknown[] = [];
    pb.apply({ kind: 'play' });
    const vr = new VrController(xrWorldFromSnapshot('take-a', threeRoomScene()), { xr, playback: { apply: (i) => { applied.push(i); pb.apply(i); } } });
    await vr.enter('standing', { stopId: 'stop-b' });
    let t = 0;
    const walk = (x: number) => { xr.last.frame(t, pose(0, 1.7, -x)); pb.advance(seconds(1 / 90)); t += 1000 / 90; };
    for (let x = 0; x <= 9; x += 0.5) walk(x); // stop B (x=0) facing +x: local -z is world +x
    for (let i = 0; i < 20; i++) walk(9); // standing still in room C sends nothing more
    expect(applied).toEqual([{ kind: 'presence', zoneIds: ['room-b'] }, { kind: 'presence', zoneIds: [] }, { kind: 'presence', zoneIds: ['room-c'] }]);
    expect(pb.events.filter((e: PlaybackEvent) => e.type === 'cue' && e.cueId === 'cue-c-enter')).toHaveLength(1);
  });

  it('aims at a stop, open floor or nothing, from where the viewer now stands', async () => {
    const xr = new MockXr();
    const vr = new VrController(xrWorldFromSnapshot('take-a', threeRoomScene()), { xr });
    const down = (forward: number) => vec(0, -1.2, -forward);
    expect(vr.aim(vec(0, 1.2, 0), down(2))).toBeNull(); // not in VR
    await vr.enter('standing', { stopId: 'stop-b' }); // at x = 0, facing +x
    xr.last.frame(0, pose(0, 1.7, 0));
    const open = vr.aim(vec(0, 1.2, 0), down(2))!;
    expect([round(open.x, 6), round(open.z, 6), open.stop]).toEqual([2, 0, null]);
    expect(vr.aim(vec(0, 1.2, 0), down(8.4))).toMatchObject({ x: 8, stop: { id: 'stop-c' } }); // near a stop snaps to it
    expect(vr.aim(vec(0, 1.2, 0), down(4))).toBeNull(); // between rooms
    expect(vr.aim(vec(0, 1.2, 0), vec(0, 0, -1))).toBeNull(); // level
    xr.last.frame(11, null);
    expect(vr.aim(vec(0, 1.2, 0), down(2))).toBeNull(); // tracking lost
  });

  it('draws the take before saying it is in VR, and ends the session when it cannot', async () => {
    const xr = new MockXr(), focus = vi.fn(), seen: unknown[] = [];
    const vr: VrController = new VrController(world(), { xr, focusDesktop: focus, present: async (session, space, kind) => { seen.push([session === xr.last, !!space, kind, vr.state]); } });
    expect(await vr.enter('standing')).toBe(true);
    expect(seen).toEqual([[true, true, 'local-floor', 'requesting']]);
    await vr.exit();
    const broken = new VrController(world(), { xr, focusDesktop: focus, present: async () => { throw new Error('no context'); } });
    expect(await broken.enter('standing')).toBe(false);
    expect(broken.state).toBe('desktop');
    expect(broken.attachedListeners).toBe(0);
    expect(xr.last.ended).toBe(true);
    expect(xr.last.listenerCount).toBe(0);
    expect(broken.events.at(-1)).toEqual({ type: 'entry-failed', message: 'The headset view could not be drawn; the desktop review is unchanged' });
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it('measures simulated frame intervals and counts dropped frames', async () => {
    const xr = new MockXr({ hz: 90 });
    const vr = new VrController(world(), { xr });
    await vr.enter('standing');
    const times = [0];
    for (let i = 1; i <= 100; i++) times.push(times[i - 1] + (i === 40 || i === 70 ? 3000 / 90 : 1000 / 90));
    for (const t of times) xr.last.frame(t, pose(0, 1.7, 0));
    const s = vr.frameStats();
    expect(s.frames).toBe(101);
    expect(round(s.medianMs!, 3)).toBe(round(1000 / 90, 3));
    expect(round(s.p95Ms!, 3)).toBe(round(1000 / 90, 3));
    expect(s.dropped).toBe(4);
  });

  it('leaves the physical headset record unfilled and pending', () => {
    const r = unfilledHeadsetRecord();
    expect(r.status).toBe('pending');
    const values = Object.entries(r).filter(([k]) => k !== 'status' && k !== 'landmarks').map(([, v]) => v);
    expect(values.every((v) => v === null)).toBe(true);
    expect(r.landmarks).toEqual({ seated: null, standing: null });
  });
});
