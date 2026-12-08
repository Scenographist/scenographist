import type {Scene} from '../../scene';
import {containsPoint, objectFootprint, polygonsIntersect, polygonArea, routeClearance, routeDistance} from './geometry';
import {validateExperiencePlan} from './schema';
export const EXPERIENCE_LIMITS='Static plan-box geometry and explicitly labelled assumptions only; no fire, accessibility, crowd-capacity, electrical or structural certification.';
export const MAX_EXPERIENCE_WORK=2_000_000;
export function analyzeExperience(raw:unknown,scene:Pick<Scene,'objects'|'bounds'>) {
  const plan=validateExperiencePlan(raw,scene),objects=new Map(scene.objects.map(o=>[o.id,o]));
  const obstacles=scene.objects.filter(o=>o.visible&&!['world','lights','cameras','people'].includes(o.group)&&o.kind!=='volume'&&o.kind!=='opening');
  const footprints=obstacles.map(objectFootprint);
  const work=plan.routes.reduce((n,r)=>n+(r.points.length-1)*obstacles.length*16,0)+obstacles.length*(obstacles.length-1)*8+plan.zones.reduce((n,z,i)=>n+plan.zones.slice(i+1).reduce((m,b)=>m+z.outline.length*b.outline.length,0),0);
  if(work>MAX_EXPERIENCE_WORK)throw new Error('Analysis complexity exceeds the bounded plan budget; reduce routes, zones or obstacles');
  const zones=plan.zones.map(z=>({...z,areaM2:polygonArea(z.outline),visualOnly:z.objectIds.some(id=>objects.get(id)!.provenance==='visual only')}));
  const relationships=[];
  for(let i=0;i<zones.length;i++)for(let j=i+1;j<zones.length;j++)if(polygonsIntersect(zones[i].outline,zones[j].outline))relationships.push({a:zones[i].id,b:zones[j].id,relationship:'touch-or-overlap' as const});
  const routes=plan.routes.map(r=>{
    const lengthM=routeDistance(r.points),clearanceM=routeClearance(r.points,footprints.map(f=>f.outline));
    return {...r,lengthM,clearanceM,centredCorridorWidthM:clearanceM===null?null:2*clearanceM,underTarget:clearanceM===null?null:2*clearanceM<r.targetWidthM,
      assumedTravelSeconds:r.assumedSpeedMps===null?null:lengthM/r.assumedSpeedMps};
  });
  const equipment=plan.equipment.map(e=>{
    const o=objects.get(e.objectId)!;
    return {...e,name:o.name,quantity:1,widthM:o.size.width,depthM:o.size.depth,heightM:o.size.height,material:o.material,position:o.position,rotation:o.rotation,provenance:o.provenance};
  });
  const conflicts=[];let conflictCount=0;
  for(let i=0;i<obstacles.length;i++)for(let j=i+1;j<obstacles.length;j++)if(polygonsIntersect(footprints[i].outline,footprints[j].outline)) {
    conflictCount++;
    if(conflicts.length<1000)conflicts.push({a:obstacles[i].id,b:obstacles[j].id,approximation:[footprints[i].approximation,footprints[j].approximation],visualOnly:[obstacles[i],obstacles[j]].some(o=>o.provenance==='visual only')});
  }
  const placements=plan.pointsOfInterest.filter(p=>p.zoneId&&!containsPoint(p.position,zones.find(z=>z.id===p.zoneId)!.outline)).map(p=>({id:p.id,reason:'Point is outside its assigned zone'}));
  return {plan,zones,routes,equipment,relationships,conflicts,conflictCount,conflictsTruncated:conflictCount>conflicts.length,placements,
    indicativePower:{knownRatedWatts:equipment.reduce((n,e)=>n+(e.ratedWatts??0),0),unknownItems:equipment.filter(e=>e.ratedWatts===null).length,estimatedItems:equipment.filter(e=>e.powerSource==='owner-estimate').length,diversityApplied:false,circuitSizingAvailable:false},
    sequence:plan.sequence,notice:EXPERIENCE_LIMITS};
}
