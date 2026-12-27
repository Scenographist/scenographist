/**
 * Draws a frozen take over the camera (#385): the desktop viewport's own scene,
 * placed by the marks the person pointed at. Until then only the marker shows.
 * It reads the take and never changes it. Loaded only when someone opens AR.
 */
import * as THREE from "three";
import type { SessionLike } from "@shared/xr/vr-session";
import type { Turn } from "@shared/xr/ar-register";
import { vec, type Vec3 } from "@shared/xr/space";
import type { XrStage } from "./xr-present";

export interface ArDevice {
  /** Where the marker is, in the session's space, or null while no floor is found. */
  point(): Vec3 | null;
  /** Up from the surface under the marker. */
  floorNormal(): Vec3 | null;
  /** Dots on the marks pointed at, and the take once it is placed. */
  show(marks: Vec3[], take: Turn | null): void;
}
export type OpenArDevice = (session: SessionLike, tracking: (now: "lost" | "restored") => void) => Promise<ArDevice>;

const MINT = 0x7fe3c4;
/** Frames without a trusted pose before tracking counts as lost. */
const LOST_FRAMES = 30;

export async function presentAr(stage: () => XrStage | null, session: SessionLike, tracking: (now: "lost" | "restored") => void): Promise<ArDevice> {
  const first = stage();
  if (!first) throw new Error("The 3D view is not ready");
  const { renderer } = first, { xr } = renderer, native = session as unknown as XRSession;
  // `rig` is the session's space. It sits in an empty scene until the take is placed.
  const empty = new THREE.Scene(), rig = new THREE.Group(), camera = new THREE.PerspectiveCamera(70, 1, 0.05, 2000);
  rig.add(camera);
  empty.add(rig);
  const paint = new THREE.MeshBasicMaterial({ color: MINT, depthTest: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.04, 0.05, 32).rotateX(-Math.PI / 2), paint);
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.006, 16).rotateX(-Math.PI / 2), paint);
  const spot = new THREE.CircleGeometry(0.02, 24).rotateX(-Math.PI / 2), marks = new THREE.Group();
  ring.add(dot);
  ring.renderOrder = dot.renderOrder = 999;
  ring.visible = false;
  rig.add(ring, marks);

  let world: THREE.Scene | null = null, background: THREE.Scene["background"] = null;
  const leaveWorld = () => { if (world) world.background = background; world = null; };
  let placed: Turn | null = null, hit: { point: Vec3; normal: Vec3 } | null = null, source: XRHitTestSource | null = null;
  let missing = 0, lost = false;

  const draw = (_time: number, frame?: XRFrame) => {
    // three.js also calls this from the page's own loop. Those calls carry no pose and no floor.
    if (!frame) return;
    const now = stage(), space = xr.getReferenceSpace();
    // The desktop view was rebuilt on another canvas: this session has nothing to draw into.
    if (!now || now.renderer !== renderer) { if (now) void session.end().catch(() => undefined); return; }
    const pose = space ? frame.getViewerPose(space) : null;
    if (pose && !pose.emulatedPosition) { missing = 0; if (lost) { lost = false; tracking("restored"); } }
    else if (++missing === LOST_FRAMES && !lost) { lost = true; tracking("lost"); }
    hit = null;
    if (pose && space && source) {
      const found = frame.getHitTestResults(source)[0]?.getPose(space);
      if (found) {
        const { x, y, z } = found.transform.position, m = found.transform.matrix;
        hit = { point: vec(x, y, z), normal: vec(m[4], m[5], m[6]) };
      }
    }
    ring.visible = !!hit;
    if (hit) ring.position.set(hit.point.x, hit.point.y, hit.point.z);
    if (placed) {
      if (world !== now.world) {
        leaveWorld();
        // The camera picture is the background.
        ({ background } = now.world); world = now.world; world.background = null;
        world.add(rig);
      }
      // The session's space, seen from the take.
      rig.rotation.y = -placed.yaw;
      rig.position.set(-placed.translation.x, -placed.translation.y, -placed.translation.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), -placed.yaw);
    } else if (rig.parent !== empty) {
      leaveWorld();
      empty.add(rig);
      rig.rotation.y = 0; rig.position.set(0, 0, 0);
    }
    renderer.render(rig.parent as THREE.Scene, camera);
  };
  // The device moved the origin of its space: every position read before this is somewhere else now.
  let origin: XRReferenceSpace | null = null;
  const jumped = () => { tracking("lost"); if (!lost) tracking("restored"); };
  const gone = () => void session.end().catch(() => undefined);
  const finish = () => {
    renderer.domElement.removeEventListener("webglcontextlost", gone);
    session.removeEventListener("end", finish);
    origin?.removeEventListener("reset", jumped);
    renderer.setAnimationLoop(null);
    xr.enabled = false;
    source?.cancel?.();
    leaveWorld();
    rig.removeFromParent();
    ring.geometry.dispose(); dot.geometry.dispose(); spot.dispose(); paint.dispose();
  };

  xr.enabled = true;
  try {
    const space = await native.requestReferenceSpace("local-floor").then(() => "local-floor" as const, () => "local" as const);
    xr.setReferenceSpaceType(space);
    await xr.setSession(native);
    origin = xr.getReferenceSpace();
    origin?.addEventListener("reset", jumped);
    source = (await native.requestHitTestSource?.({ space: await native.requestReferenceSpace("viewer") })) ?? null;
  } catch (error) {
    finish();
    throw error;
  }
  // After three's own listener, which restores the canvas size first.
  session.addEventListener("end", finish);
  renderer.domElement.addEventListener("webglcontextlost", gone);
  if (renderer.getContext().isContextLost()) gone();
  renderer.setAnimationLoop(draw);

  return {
    point: () => hit && { ...hit.point },
    floorNormal: () => hit && { ...hit.normal },
    show(points, take) {
      placed = take;
      marks.clear();
      for (const p of points) {
        const mesh = new THREE.Mesh(spot, paint);
        mesh.renderOrder = 998;
        mesh.position.set(p.x, p.y + 0.002, p.z);
        marks.add(mesh);
      }
    },
  };
}
