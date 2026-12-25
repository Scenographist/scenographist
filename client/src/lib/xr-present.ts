/**
 * Draws a frozen take into a headset (#384): the desktop viewport's own scene,
 * once per eye, from the rig that `VrController` moves. It reads the take and
 * never changes it. Loaded only when someone enters VR.
 */
import * as THREE from "three";
import type { Space } from "@shared/xr/navigation";
import type { SessionLike, VrController } from "@shared/xr/vr-session";

export interface XrStage { renderer: THREE.WebGLRenderer; world: THREE.Scene }

const MINT = 0x7fe3c4;
/** Thumbstick travel that turns, and how far it must return before the next turn. */
const TURN = 0.7, REST = 0.3;

function exitPanel() {
  const canvas = document.createElement("canvas");
  canvas.width = 512; canvas.height = 160;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = "#111615"; g.fillRect(0, 0, 512, 160);
    g.strokeStyle = "#7fe3c4"; g.lineWidth = 8; g.strokeRect(4, 4, 504, 152);
    g.fillStyle = "#ffffff"; g.font = "64px monospace"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("Exit VR", 256, 84);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.125), new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide }));
  mesh.name = "vr-exit";
  return mesh;
}

export async function presentTake(stage: () => XrStage | null, controller: VrController, session: SessionLike, space: unknown, kind: Space) {
  const first = stage();
  if (!first) throw new Error("The 3D view is not ready");
  const { renderer } = first, { xr } = renderer;
  const rig = new THREE.Group(), camera = new THREE.PerspectiveCamera(70, 1, 0.05, 2000);
  rig.add(camera);
  const exit = exitPanel();
  exit.visible = false;
  rig.add(exit);

  const line = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -5)]);
  const ray = new THREE.LineBasicMaterial({ color: MINT });
  const spot = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.25, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: MINT }));
  spot.visible = false;
  const pointer = (hand: THREE.Object3D) => {
    const direction = new THREE.Vector3(0, 0, -1).transformDirection(hand.matrix);
    return { origin: new THREE.Vector3().setFromMatrixPosition(hand.matrix), direction };
  };
  const caster = new THREE.Raycaster();
  const onExit = (hand: THREE.Object3D) => {
    if (!exit.visible) return false;
    hand.updateWorldMatrix(true, false);
    exit.updateWorldMatrix(true, false);
    caster.set(new THREE.Vector3().setFromMatrixPosition(hand.matrixWorld), new THREE.Vector3(0, 0, -1).transformDirection(hand.matrixWorld));
    return caster.intersectObject(exit, false).length > 0;
  };
  const select = (event: { target: THREE.Object3D }) => {
    if (onExit(event.target)) { void controller.exit(); return; }
    const { origin, direction } = pointer(event.target);
    const to = controller.aim(origin, direction);
    if (to) controller.teleport(to);
  };
  const hands = [0, 1].map((i) => {
    const hand = xr.getController(i);
    hand.add(new THREE.Line(line, ray));
    hand.addEventListener("select", select as never);
    rig.add(hand);
    return hand;
  });

  const turned = new WeakSet<object>();
  const sticks = () => {
    for (const source of Array.from((session as unknown as XRSession).inputSources ?? [])) {
      const axes = source.gamepad?.axes;
      if (!axes) continue;
      // The thumbstick is axes 2 and 3 in the standard mapping; a touchpad is 0 and 1.
      const x = axes.length > 2 ? axes[2] : axes[0] ?? 0;
      if (Math.abs(x) < REST) turned.delete(source);
      else if (Math.abs(x) > TURN && !turned.has(source)) { turned.add(source); controller.turn(x < 0 ? "left" : "right"); }
    }
  };

  const draw = () => {
    const now = stage();
    // The desktop view was rebuilt on another canvas: this session has nothing to draw into.
    if (!now || now.renderer !== renderer) { if (now) void controller.exit(); return; }
    if (rig.parent !== now.world) now.world.add(rig, spot);
    if (controller.rig) {
      sticks();
      const { position, yaw } = controller.rig;
      rig.position.set(position.x, position.y, position.z);
      rig.rotation.y = yaw;
      if (!exit.visible && controller.state === "immersive") {
        // Low and to the left of where the viewer first looks, so it never covers the scene.
        const { head, headYaw } = controller;
        exit.position.set(-0.55, -0.45, -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), headYaw).add(new THREE.Vector3(head.x, head.y, head.z));
        exit.rotation.y = headYaw;
        // Only once the controller has read a pose.
        exit.visible = controller.frameStats().frames > 0;
      }
      const aims = hands.filter((hand) => hand.visible).map((hand) => { const p = pointer(hand); return controller.aim(p.origin, p.direction); });
      const to = aims.find(Boolean);
      spot.visible = !!to;
      if (to) spot.position.set(to.x, controller.world.floorY + 0.01, to.z);
    }
    renderer.render(now.world, camera);
  };
  // The headset would keep a picture that never changes. The way back in is on the screen, so end the session.
  const lost = () => void controller.exit();
  const finish = () => {
    renderer.domElement.removeEventListener("webglcontextlost", lost);
    session.removeEventListener("end", finish);
    renderer.setAnimationLoop(null);
    xr.enabled = false;
    for (const hand of hands) { hand.removeEventListener("select", select as never); hand.clear(); }
    rig.removeFromParent(); spot.removeFromParent();
    line.dispose(); ray.dispose(); spot.geometry.dispose(); spot.material.dispose();
    exit.geometry.dispose(); exit.material.map?.dispose(); exit.material.dispose();
  };

  xr.enabled = true;
  try {
    xr.setReferenceSpaceType(kind as XRReferenceSpaceType);
    await xr.setSession(session as unknown as XRSession);
    // three.js learns of controllers only from this event, and the headset may have sent it while this
    // code was still loading. Send it again for those already connected; three.js skips any it knows.
    const added = Array.from((session as unknown as XRSession).inputSources ?? []);
    if (added.length) (session as unknown as EventTarget).dispatchEvent(Object.assign(new Event("inputsourceschange"), { session, added, removed: [] }));
    // The same space the controller reads poses in, so the picture and the pose agree.
    xr.setReferenceSpace(space as XRReferenceSpace);
  } catch (error) {
    finish();
    throw error;
  }
  // After three's own listener, which restores the canvas size first.
  session.addEventListener("end", finish);
  renderer.domElement.addEventListener("webglcontextlost", lost);
  if (renderer.getContext().isContextLost()) lost();
  renderer.setAnimationLoop(draw);
}
