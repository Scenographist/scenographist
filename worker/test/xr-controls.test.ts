import { describe, expect, it, vi } from 'vitest';
import { pickStop, rigAt, spotForViewpoint, viewerInWorld, xrWorldFromSnapshot } from '../../shared/xr/navigation';
import { distance, round, roundVec, vec } from '../../shared/xr/space';
import { fixtureCapture, unfilledHeadsetRecord, VrController } from '../../shared/xr/vr-session';
import { deepFreeze, threeRoomScene } from '../../tests/fixtures/playback/three-room';
import { LANDMARKS, landmarkScene, landmarkViewpoints } from '../../tests/fixtures/xr/landmarks';
import { MockXr, pose } from '../../tests/fixtures/xr/mock-xr';
import type { Scene } from '../../shared/scene';

const world = (scene: Scene = landmarkScene()) => xrWorldFromSnapshot('take-a', deepFreeze(scene), landmarkViewpoints());
async function inVr(opts: { posture?: 'seated' | 'standing'; viewpointId?: string; spaces?: ('local-floor' | 'local' | 'viewer')[]; scene?: Scene } = {}) {
  const xr = new MockXr(opts.spaces ? { spaces: opts.spaces } : {});
  const focus = vi.fn();
  const vr = new VrController(opts.scene ? xrWorldFromSnapshot('take-a', opts.scene, landmarkViewpoints()) : world(), { xr, focusDesktop: focus, snapStep: Math.PI / 2 });
  await vr.enter(opts.posture ?? 'standing', { viewpointId: opts.viewpointId ?? 'vp-origin' });
  return { xr, vr, focus };
}
const landmarkDistances = (vr: VrController) => LANDMARKS.map((p) => round(distance(vr.viewer().position, p), 9));

describe('#384 VR controls (mocked XR, no headset)', () => {
  it('switches seated and standing in place: height changes, scale and landmarks do not', async () => {
    const { xr, vr } = await inVr({ posture: 'standing', spaces: ['local'] });
    xr.last.frame(0, pose(0.2, 0, -0.1));
    const standing = vr.viewer().position;
    expect(round(standing.y, 9)).toBe(1.6);
    expect(vr.setPosture('seated')).toBe(true);
    const seated = vr.viewer().position;
    expect(round(seated.y, 9)).toBe(1.2);
    expect([round(seated.x, 9), round(seated.z, 9)]).toEqual([round(standing.x, 9), round(standing.z, 9)]);
    // 1:1 scale: a 0.5 m head movement is 0.5 m in the world.
    xr.last.frame(11, pose(0.7, 0, -0.1));
    expect(round(distance(vr.viewer().position, seated), 9)).toBe(0.5);
    vr.setPosture('standing');
    expect(round(vr.viewer().position.y, 9)).toBe(1.6);
    expect(vr.events.filter((e) => e.type === 'posture')).toEqual([{ type: 'posture', posture: 'seated' }, { type: 'posture', posture: 'standing' }]);
  });

  it('turns left and right about the listener, and left then right restores the heading', async () => {
    const { xr, vr } = await inVr();
    xr.last.frame(0, pose(0.4, 1.7, -0.3));
    const at = roundVec(vr.viewer().position), before = landmarkDistances(vr), yaw = vr.rig!.yaw;
    vr.turn('left');
    expect(round(vr.viewer().yaw, 9)).toBe(round(yaw + Math.PI / 2, 9));
    expect(roundVec(vr.viewer().position)).toEqual(at);
    vr.turn('right'); vr.turn('right');
    expect(round(vr.viewer().yaw, 9)).toBe(round(yaw - Math.PI / 2, 9));
    expect(roundVec(vr.viewer().position)).toEqual(at);
    expect(landmarkDistances(vr)).toEqual(before);
    vr.turn('left');
    expect(round(vr.rig!.yaw, 9)).toBe(round(yaw, 9));
  });

  it('refuses a teleport onto a wall and keeps the viewer where they were', async () => {
    const scene = landmarkScene();
    scene.objects.push({ ...scene.objects[0], id: 'wall-north', name: 'North wall', position: { x: 1.5, y: 1.5, z: -3.5 }, size: { width: 7, height: 3, depth: 0.2 } });
    const { xr, vr } = await inVr({ scene });
    xr.last.frame(0, pose(0, 1.7, 0));
    const before = roundVec(vr.viewer().position);
    expect(vr.teleport({ x: 1, z: -3.5 })).toEqual({ ok: false, error: 'Blocked by wall-north' });
    expect(roundVec(vr.viewer().position)).toEqual(before);
    expect(vr.teleport({ x: 1, z: -3 })).toEqual({ ok: true });
  });

  it('selects a named review stop with a controller ray and goes there', async () => {
    const scene = threeRoomScene();
    const w = xrWorldFromSnapshot('take-a', scene);
    expect(w.stops.map((s) => s.label)).toEqual(['Stop 1 · Room A', 'Stop 2 · Room B', 'Stop 3 · Room C']);
    const xr = new MockXr();
    const vr = new VrController(w, { xr });
    await vr.enter('standing', { stopId: 'stop-b' });
    xr.last.frame(0, pose(0, 1.6, 0));
    // Stop B faces +x; stop C is 8 m ahead. Aim from the hand (1.2 m up) at the floor 8 m ahead.
    const r = vr.selectStop(vec(0, 1.2, 0), vec(0, -1.2, -8));
    expect(r.ok && r.stop.label).toBe('Stop 3 · Room C');
    expect([round(vr.viewer().position.x, 9), round(vr.viewer().position.z, 9)]).toEqual([8, 0]);
    expect(vr.selectStop(vec(0, 1.2, 0), vec(0, 0.2, -1))).toEqual({ ok: false, error: 'Point at a review stop on the floor' });
    expect(pickStop(w, vec(0, 1.2, 0), vec(4, -1.2, 0))).toBeNull(); // between stops: nothing within 0.75 m
  });

  it('resets the tracked space only on the explicit action', async () => {
    const { xr, vr } = await inVr({ viewpointId: 'vp-north' });
    xr.last.frame(0, pose(1.5, 1.7, 0.8, Math.PI / 3)); // the person has walked and turned in the room
    const drifted = vr.viewer();
    xr.last.frame(11, pose(1.5, 1.7, 0.8, Math.PI / 3));
    expect(roundVec(vr.viewer().position)).toEqual(roundVec(drifted.position)); // frames alone never reset
    expect(vr.resetOrigin()).toBe(true);
    const back = vr.viewer();
    expect([round(back.position.x, 9), round(back.position.z, 9)]).toEqual([0, -2]);
    expect(round(back.yaw, 9)).toBe(round(spotForViewpoint(landmarkViewpoints()[1]).yaw, 9));
    expect(vr.events.filter((e) => e.type === 'reset')).toHaveLength(1);
  });

  it('restores desktop focus after exiting a mocked session', async () => {
    const { vr, focus } = await inVr();
    await vr.exit();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(vr.state).toBe('desktop');
  });
});

describe('#384 VR recovery and evidence (mocked XR, no headset)', () => {
  it('a session that ends while changing viewpoints leaves the desktop review intact and refuses the change', async () => {
    const { xr, vr, focus } = await inVr();
    xr.last.frame(0, pose(0, 1.7, 0));
    const ending = xr.last.end(); // the runtime closes the session (headset removed)
    expect(vr.goToViewpoint('vp-east')).toEqual({ ok: false, error: 'Not in VR' });
    await ending;
    expect([vr.state, vr.rig, vr.attachedListeners, xr.last.listenerCount]).toEqual(['desktop', null, 0, 0]);
    expect(focus).toHaveBeenCalledTimes(1);
    xr.last.frame(22, pose(0, 1.7, 0)); // a late frame after closure does nothing
    expect(vr.state).toBe('desktop');
  });

  it('goes to a viewpoint while immersive, and refuses an unknown one by take', async () => {
    const { xr, vr } = await inVr();
    xr.last.frame(0, pose(0.3, 1.7, 0.3));
    expect(vr.goToViewpoint('vp-east')).toEqual({ ok: true });
    expect([round(vr.viewer().position.x, 9), round(vr.viewer().position.z, 9)]).toEqual([3, -2]);
    expect(vr.goToViewpoint('vp-other')).toEqual({ ok: false, error: 'Viewpoint vp-other is not in take take-a' });
  });

  it('repeat entry uses the requested take, not the previous one', async () => {
    const xr = new MockXr();
    const a = new VrController(xrWorldFromSnapshot('take-a', landmarkScene(), landmarkViewpoints()), { xr });
    await a.enter('standing', { viewpointId: 'vp-north' }); await a.exit();
    const b = new VrController(xrWorldFromSnapshot('take-b', landmarkScene(), []), { xr });
    await b.enter('standing', { viewpointId: 'vp-north' }); // take B has no such viewpoint: its first stop or origin
    xr.last.frame(0, pose(0, 1.7, 0));
    await b.exit();
    expect(a.events.at(-1)).toMatchObject({ type: 'exited', takeId: 'take-a' });
    expect(b.events.at(-1)).toMatchObject({ type: 'exited', takeId: 'take-b' });
    expect(xr.sessions).toHaveLength(2);
  });

  it('collects a simulated frame-time distribution and tags the capture as emulated', async () => {
    const { xr, vr } = await inVr();
    let t = 0;
    const gaps = [...Array(90).fill(1), 2, 2, 3, ...Array(30).fill(1)];
    xr.last.frame(t, pose(0, 1.7, 0));
    for (const g of gaps) { t += (g * 1000) / 90; xr.last.frame(t, pose(0, 1.7, 0)); }
    const hist = vr.frameHistogram();
    expect(hist).toEqual({ onTime: 120, oneLate: 2, twoOrMoreLate: 1 });
    const cap = fixtureCapture(vr.frameStats(), hist);
    expect(cap).toMatchObject({ kind: 'emulated', refreshHzAssumed: 90, stats: { dropped: 4 } });
    expect(cap.droppedFramesMethod).toMatch(/WebXR exposes no dropped-frame counter/);
  });

  it('compares the three positions with the desktop frame after posture changes, turns and teleports', async () => {
    const { xr, vr } = await inVr({ posture: 'seated', spaces: ['local'] });
    xr.last.frame(0, pose(0, 0, 0));
    for (const vp of landmarkViewpoints()) {
      vr.turn('left'); vr.setPosture(vr.currentPosture === 'seated' ? 'standing' : 'seated');
      expect(vr.goToViewpoint(vp.id)).toEqual({ ok: true });
      const v = vr.viewer();
      // Desktop viewpoints are in the same metres/Y-up frame: same floor point, same facing direction.
      expect([round(v.position.x, 9), round(v.position.z, 9)]).toEqual([vp.position.x, vp.position.z]);
      const desk = spotForViewpoint(vp);
      expect(round(v.yaw, 9)).toBe(round(desk.yaw, 9));
    }
    const standing = rigAt(world(), spotForViewpoint(landmarkViewpoints()[0]), 'standing', 'local-floor');
    expect(roundVec(viewerInWorld(standing, vec(0, 1.6, 0), 0).position)).toEqual(vec(0, 1.6, 0));
  });

  it('prepares named-headset fields for an independent operator, all unfilled', () => {
    const r = unfilledHeadsetRecord();
    expect([r.status, r.operator, r.observedAt, r.captureRef, r.headset, r.refreshHz]).toEqual(['pending', null, null, null, null, null]);
  });
});
