/** Portable planning data, deliberately not registered as a scene setting yet. */
import {z} from 'zod';
import {validPolygon} from './geometry';
import type {Scene} from '../../scene';
const id=z.string().trim().min(1).max(100);
// Existing scene object IDs are opaque; validate presence without normalizing keys.
const sceneObjectId=z.string().min(1).max(100).refine(value=>value.trim().length>0,'Scene object IDs must not be empty');
const text=z.string().trim().min(1).max(200);
const coordinate=z.number().finite().min(-10000).max(10000);
const point=z.object({x:coordinate,z:coordinate}).strict();
const duration=z.number().finite().min(0).max(86400).nullable();
const polygon=z.array(point).min(3).max(64).refine(validPolygon,'A zone needs a simple, non-zero-area polygon');
export const experiencePlanSchema=z.object({
  version:z.literal(1),units:z.literal('m'),profile:z.enum(['experiential','exhibition-event']),
  grid:z.object({origin:point,spacing:z.number().finite().positive().max(100)}).strict(),
  zones:z.array(z.object({id,name:text,kind:z.enum(['experience','exhibitor','booth','dwell','interaction','sound']),outline:polygon,objectIds:z.array(sceneObjectId).max(500),notes:z.string().max(2000)}).strict()).max(100),
  routes:z.array(z.object({id,name:text,points:z.array(point).min(2).max(200),targetWidthM:z.number().finite().positive().max(100),assumedSpeedMps:z.number().finite().positive().max(20).nullable()}).strict()).max(50),
  pointsOfInterest:z.array(z.object({id,name:text,position:point,zoneId:id.nullable(),objectId:sceneObjectId.nullable(),kind:z.enum(['arrival','interaction','display','exit']),assumedDwellSeconds:duration}).strict()).max(200),
  equipment:z.array(z.object({id,objectId:sceneObjectId,zoneId:id.nullable(),kind:z.enum(['graphics','projection','led-screen','audio','av','installation']),ratedWatts:z.number().finite().nonnegative().max(1000000).nullable(),powerSource:z.enum(['manufacturer','owner-estimate','unknown']),notes:z.string().max(2000)}).strict()).max(500),
  sequence:z.array(z.object({zoneId:id,assumedDurationSeconds:duration}).strict()).max(200),
}).strict();
export type ExperiencePlan=z.infer<typeof experiencePlanSchema>;
export function validateExperiencePlan(raw:unknown,scene:Pick<Scene,'objects'|'bounds'>) {
  const plan=experiencePlanSchema.parse(raw),allIds=new Set<string>(),objects=new Map(scene.objects.map(o=>[o.id,o]));
  const zones=new Map(plan.zones.map(z=>[z.id,z]));
  for(const entity of [...plan.zones,...plan.routes,...plan.pointsOfInterest,...plan.equipment]) {
    if(allIds.has(entity.id))throw new Error(`Duplicate planning ID: ${entity.id}`);allIds.add(entity.id);
  }
  const within=(p:{x:number;z:number})=>p.x>=-scene.bounds.width/2&&p.x<=scene.bounds.width/2&&p.z>=-scene.bounds.depth/2&&p.z<=scene.bounds.depth/2;
  for(const p of [...plan.zones.flatMap(z=>z.outline),...plan.routes.flatMap(r=>r.points),...plan.pointsOfInterest.map(p=>p.position)])if(!within(p))throw new Error('Planning geometry is outside scene XZ bounds');
  for(const zone of plan.zones)for(const objectId of zone.objectIds)if(!objects.has(objectId))throw new Error(`Missing scene object: ${objectId}`);
  for(const item of [...plan.pointsOfInterest,...plan.equipment]) {
    if(item.zoneId&&!zones.has(item.zoneId))throw new Error(`Missing zone: ${item.zoneId}`);
    if(item.objectId&&!objects.has(item.objectId))throw new Error(`Missing scene object: ${item.objectId}`);
  }
  const equipmentObjects=new Set<string>();
  for(const item of plan.equipment) {
    if(equipmentObjects.has(item.objectId))throw new Error('Equipment objects must not be counted twice');
    equipmentObjects.add(item.objectId);
    if((item.ratedWatts===null)!==(item.powerSource==='unknown'))throw new Error('Known power needs an explicit source; unknown power stays null');
  }
  for(const item of plan.sequence)if(!zones.has(item.zoneId))throw new Error(`Missing sequence zone: ${item.zoneId}`);
  return plan;
}
