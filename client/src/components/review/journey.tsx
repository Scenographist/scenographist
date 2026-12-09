import type { Scene } from '@shared/scene';
import { experienceOf } from '@shared/lens/experience/saved';
import { reviewStops } from '@shared/review-stops';
import type { CameraPose, ViewportExtras } from '@/components/studio/viewport';
import * as THREE from 'three';
import { Button } from '@/components/ui/button';

/** Zone overview, not an invented eye-level waypoint or measured sightline. */
export function journeyOverview(scene: Scene, stopId: string, aspect = 1): CameraPose | null {
  const stop = reviewStops(scene).find(s => s.id === stopId);
  const zone = stop && experienceOf(scene)?.zones.find(z => z.id === stop.zoneId);
  if (!zone?.outline.length) return null;
  const xs = zone.outline.map(p => p.x), zs = zone.outline.map(p => p.z);
  const width = Math.max(...xs) - Math.min(...xs), depth = Math.max(...zs) - Math.min(...zs);
  const target = {x: (Math.min(...xs) + Math.max(...xs)) / 2, y: 0, z: (Math.min(...zs) + Math.max(...zs)) / 2};
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const halfAngle = Math.min(Math.PI / 8, Math.atan(Math.tan(Math.PI / 8) * ratio));
  const offset = Math.max(1, Math.hypot(width, depth) / 2 * 1.1 / Math.sin(halfAngle)) / Math.sqrt(3);
  return {target, position: {x: target.x + offset, y: offset, z: target.z + offset}, fov: 45};
}

export function reviewTokenFromUrl(value: string, origin: string) {
  const url = new URL(value, origin), match = /^\/review\/([^/]+)\/?$/.exec(url.pathname);
  if (url.origin !== origin || url.username || url.password || !match) throw new Error('Use a review link from this site.');
  const token = decodeURIComponent(match[1]);
  if (!token || token.length > 200 || token.includes('/')) throw new Error('This review link is invalid.');
  return token;
}

export function journeyOverlay(scene: Scene, selected: string | null): ViewportExtras {
  return ({world}) => {
    const group = new THREE.Group();
    let plan;try {plan = experienceOf(scene);} catch {return () => {}; }
    const selectedZone = reviewStops(scene).find(stop => stop.id === selected)?.zoneId;
    for (const zone of plan?.zones ?? []) {
      const active = zone.id === selectedZone;
      const points = [...zone.outline, zone.outline[0]].map(p => new THREE.Vector3(p.x, .04, p.z));
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const line = new THREE.Line(geometry, active ? new THREE.LineDashedMaterial({color:0x53f7cc,dashSize:.15,gapSize:.1,depthTest:false}) : new THREE.LineBasicMaterial({color:0x8d959e}));
      line.computeLineDistances();group.add(line);
      if (active) group.add(new THREE.Points(geometry,new THREE.PointsMaterial({color:0x53f7cc,size:9,sizeAttenuation:false,depthTest:false})));
    }
    world.add(group);
    return () => {
      world.remove(group);const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
      group.traverse(object => {const mesh=object as THREE.Mesh;if(mesh.geometry)geometries.add(mesh.geometry);if(mesh.material)for(const material of [mesh.material].flat())materials.add(material);});
      geometries.forEach(geometry => geometry.dispose());materials.forEach(material => material.dispose());
    };
  };
}

export function JourneyWalkthrough({scene, selected, onSelect}: {scene: Scene; selected: string | null; onSelect: (id: string) => void}) {
  const stops = reviewStops(scene);
  if (!stops.length) return null;
  return <nav aria-label="Journey walkthrough" className="shrink-0 border-t p-2 text-xs font-mono">
    <div className="flex gap-2 overflow-x-auto pb-1">
      {stops.map(s => <Button key={s.id} size="sm" variant={s.id === selected ? 'secondary' : 'outline'} className="h-auto min-h-11 shrink-0 max-w-64 whitespace-normal text-left" aria-current={s.id === selected ? 'step' : undefined} data-review-stop={s.id} onClick={() => onSelect(s.id)}>
        {s.number}. {s.zoneName}{s.id === selected && ' · Selected'}
      </Button>)}
    </div>
    <p className="text-muted-foreground">Zone overview · arrows or number keys select stops. This is not an eye-level route.</p>
  </nav>;
}
