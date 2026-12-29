// Fixture bodies, their light and gobos, and which lights may cast shadows (#1152).
import * as THREE from "three";
import type { SceneObject } from "@shared/scene";
import type { FixtureParams, Gobo } from "@shared/lens/stage/schema";
import { kelvinRgb, peakCandela } from "@shared/lens/stage/light";
import { unrotate } from "@shared/lens/geometry";

/** Strength of a fixture with no stated output, as before; and Studio's scale for one that has it. */
const PLAIN = 40, PER_CANDELA = 1 / 500;
/** The nearest lights cast shadows. A gobo needs its shadow map, so a few more may have one. */
export const SHADOWS = 4, EXTRA_GOBOS = 2;
/** Textures a lit surface may need for itself and the sun's shadow. A surface over the device's limit is not drawn at all. */
const OWN_TEXTURES = 8;

/** Original patterns: white lets light through. Drawn here, not taken from a maker's range. */
export function goboTexture(gobo: Gobo, turn: number) {
  const n = 256, data = new Uint8Array(n * n * 4), a = (turn * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const open = (x: number, y: number) => {
    const r = Math.hypot(x, y);
    if (r > 0.98) return false;
    if (gobo === "window") return Math.abs(x) < 0.62 && Math.abs(y) < 0.72 && Math.abs(x) > 0.05 && Math.abs(Math.abs(y) - 0.24) > 0.04;
    if (gobo === "bars") return Math.abs(((y * 4 + 100) % 1) - 0.5) < 0.28;
    if (gobo === "dots") return Math.hypot(((x * 3 + 100.5) % 1) - 0.5, ((y * 3 + 100.5) % 1) - 0.5) < 0.3;
    return Math.sin(x * 9 + Math.sin(y * 7) * 1.7) + Math.sin(y * 11 + Math.sin(x * 5) * 2.1) > -0.15;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = ((i + 0.5) / n) * 2 - 1, v = ((j + 0.5) / n) * 2 - 1;
    data.fill(open(u * cos + v * sin, v * cos - u * sin) ? 255 : 0, (j * n + i) * 4, (j * n + i) * 4 + 3);
    data[(j * n + i) * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, n, n);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Makes the parts of one fixture. They share a material for each colour: every material keeps about 15 kB of shader values (#157). */
function partMaker() {
  const materials = new Map<number, THREE.Material>();
  return (geometry: THREE.BufferGeometry, color = 0x111827, y = 0, z = 0) => {
    const material = materials.get(color) ?? new THREE.MeshStandardMaterial({ color, roughness: 0.8 });
    materials.set(color, material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(0, y, z);
    return mesh;
  };
}
const tube = (front: number, back: number, length: number) => new THREE.CylinderGeometry(front, back, length, 16).rotateX(Math.PI / 2);
/** A generic body pointing along +Z, no longer than 0.42 m, so it stays inside the light's own shadow-free zone. */
function head(type: FixtureParams["type"], part: ReturnType<typeof partMaker>) {
  const g = new THREE.Group(), glass = 0x94a3b8;
  if (type === "profile") g.add(part(new THREE.BoxGeometry(0.17, 0.17, 0.15), undefined, 0, -0.12), part(tube(0.06, 0.06, 0.24), undefined, 0, 0.06), part(tube(0.05, 0.05, 0.01), glass, 0, 0.185));
  else if (type === "fresnel") {
    g.add(part(new THREE.BoxGeometry(0.2, 0.2, 0.2), undefined, 0, -0.03), part(tube(0.085, 0.085, 0.02), glass, 0, 0.08));
    for (const s of [-1, 1]) { const door = part(new THREE.BoxGeometry(0.19, 0.005, 0.1), undefined, s * 0.11, 0.12); door.rotation.x = -s * 0.35; g.add(door); }
  } else if (type === "wash") g.add(part(tube(0.14, 0.1, 0.16)), part(tube(0.125, 0.125, 0.01), glass, 0, 0.085));
  else g.add(part(tube(0.09, 0.11, 0.22)), part(tube(0.08, 0.08, 0.01), glass, 0, 0.115));
  return g;
}
export function fixture(o: SceneObject) {
  const p = o.params as FixtureParams, g = new THREE.Group();
  const f = unrotate({ x: p.focus.x - o.position.x, y: p.focus.y - o.position.y, z: p.focus.z - o.position.z }, o.rotation), focus = new THREE.Vector3(f.x, f.y, f.z);
  const part = partMaker(), body = head(p.type, part);
  if (focus.lengthSq() > 0) body.lookAt(focus);
  g.add(body);
  // A yoke up to where it hangs; a moving head carries its base there too.
  for (const s of [-1, 1]) { const arm = part(new THREE.BoxGeometry(0.012, 0.2, 0.03), 0x374151, 0.08); arm.position.x = s * 0.145; g.add(arm); }
  g.add(p.type === "moving head" ? part(new THREE.BoxGeometry(0.3, 0.07, 0.22), 0x1f2937, 0.2) : part(new THREE.BoxGeometry(0.3, 0.012, 0.03), 0x374151, 0.18));

  const peak = peakCandela(p), field = Math.min(170, p.fieldAngle ?? p.beamAngle);
  const colour = new THREE.Color(p.colour);
  if (p.colourTemperature !== undefined) { const [r, green, b] = kelvinRgb(p.colourTemperature); colour.multiply(new THREE.Color().setRGB(r, green, b, THREE.LinearSRGBColorSpace)); }
  // With a stated output, light falls off with distance squared, so two fixtures compare as their figures say.
  const spot = new THREE.SpotLight(colour, 0, 0, THREE.MathUtils.degToRad(field / 2), p.fieldAngle === undefined ? 0.3 : Math.min(1, 1 - p.beamAngle / field), peak === null ? 1.5 : 2);
  // three.js starts a spotlight 1 m above its parent; this one is in the fixture.
  spot.position.set(0, 0, 0);
  spot.target.position.copy(focus);
  spot.shadow.mapSize.set(1024, 1024);
  Object.assign(spot.shadow.camera, { near: 0.3, far: 200 });
  spot.shadow.bias = -0.0005;
  spot.shadow.normalBias = 0.02;
  spot.shadow.autoUpdate = false;
  const full = (peak === null ? PLAIN : peak * PER_CANDELA) * (p.level ?? 1);
  spot.intensity = full;
  // The pattern goes on the light only while it casts: three.js gives every light with a map a texture in every surface.
  spot.userData.stage = { full, positionId: p.positionId, gobo: p.gobo === undefined ? null : goboTexture(p.gobo, p.goboTurn ?? 0) };
  g.add(spot, spot.target);
  return g;
}

/** A floor that shows only what spotlights put on it, so Studio's own light and the grid look as they did. */
export function lightCatcher(width: number, depth: number) {
  const material = new THREE.MeshLambertMaterial({ color: 0x8b8f92, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  material.onBeforeCompile = (shader) => { shader.fragmentShader = catcherShader(shader.fragmentShader); };
  material.customProgramCacheKey = () => "stage-light-catcher";
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2), material);
  floor.position.y = 0.001;
  floor.receiveShadow = true;
  floor.name = "light-catcher";
  return floor;
}
export function catcherShader(source: string) {
  const lights = THREE.ShaderChunk.lights_fragment_begin.replace(/#if \( NUM_DIR_LIGHTS > 0 \) && defined\( RE_Direct \)/, "#if 0");
  const out = source.replace("#include <lights_fragment_begin>", lights).replace("reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance", "reflectedLight.directDiffuse");
  return out;
}

/**
 * Which of these lights cast: the nearest `SHADOWS`, then the nearest gobos that are left, as far as the
 * device's textures go. A shadow takes one and a gobo another.
 */
export function castingLights<T>(lights: { light: T; distance: number; gobo: boolean }[], maxTextures: number): Set<T> {
  const near = [...lights].sort((a, b) => a.distance - b.distance);
  let left = maxTextures - OWN_TEXTURES;
  return new Set([...near.slice(0, SHADOWS), ...near.slice(SHADOWS).filter((l) => l.gobo).slice(0, EXTRA_GOBOS)]
    .filter((l) => { const cost = l.gobo ? 2 : 1; if (cost > left) return false; left -= cost; return true; }).map((l) => l.light));
}
const REFRESH_MS = 250;
/** Runs the lights of one view: levels every frame, shadows a few times a second. */
export function stageLights(world: THREE.Object3D, maxTextures: number) {
  const spots: THREE.SpotLight[] = [], at = new THREE.Vector3();
  world.traverseVisible((node) => { if ((node as THREE.SpotLight).isSpotLight && node.userData.stage) spots.push(node as THREE.SpotLight); });
  let last = -Infinity;
  return {
    spots,
    update(camera: THREE.Vector3, levels: ReadonlyMap<string, number> | null, now: number) {
      for (const s of spots) {
        // A cue fired by walking names the light itself, so it goes before the rehearsal's level for its position.
        const { full, cue, positionId } = s.userData.stage;
        s.intensity = full * (cue ?? levels?.get(positionId) ?? 1);
      }
      if (now - last < REFRESH_MS) return;
      last = now;
      // A light that is out needs no shadow, so it does not use up a place.
      const lit = spots.filter((s) => s.intensity > 0).map((light) => ({ light, distance: light.getWorldPosition(at).distanceTo(camera), gobo: light.userData.stage.gobo !== null }));
      const casting = castingLights(lit, maxTextures);
      for (const s of spots) { s.castShadow = casting.has(s); s.map = s.castShadow ? s.userData.stage.gobo : null; s.shadow.needsUpdate = s.castShadow; }
    },
    dispose() { for (const s of spots) { s.userData.stage.gobo?.dispose(); s.dispose(); } },
  };
}
