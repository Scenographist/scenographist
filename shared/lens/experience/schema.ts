/** Portable metre planning data; saved presets add stable route references. */
import {z} from 'zod';
import { journeyBeatSchema } from './journey-views';
import {validPolygon} from './geometry';
import type {Scene} from '../../scene';
// IDs are opaque saved keys: never silently normalize a reference on reload.
const id=z.string().min(1).max(100).refine(value=>value.trim().length>0,'Planning IDs must not be empty');
// Existing scene object IDs are opaque; validate presence without normalizing keys.
const sceneObjectId=z.string().min(1).max(100).refine(value=>value.trim().length>0,'Scene object IDs must not be empty');
const text=z.string().min(1).max(200).refine(value=>value.trim().length>0,'Names must not be empty');
const coordinate=z.number().finite().min(-10000).max(10000);
const point=z.object({x:coordinate,z:coordinate}).strict();
const duration=z.number().finite().min(0).max(86400).nullable();
export const experiencePolygonSchema=z.array(point).min(3).max(64).refine(validPolygon,'A zone needs a simple, non-zero-area polygon');
const polygon=experiencePolygonSchema;
export const experiencePlanSchema=z.object({
  version:z.literal(1),units:z.literal('m'),profile:z.enum(['experiential','exhibition-event']),
  grid:z.object({origin:point,spacing:z.number().finite().positive().max(100)}).strict(),
  // Optional, with no default: pre-preset portable plans serialize unchanged.
  venue:polygon.optional(),
  zones:z.array(z.object({id,name:text,kind:z.enum(['experience','exhibitor','booth','dwell','interaction','sound']),outline:polygon,objectIds:z.array(sceneObjectId).max(500),notes:z.string().max(2000)}).strict()).max(100),
  routes:z.array(z.object({id,name:text,points:z.array(point).min(2).max(200),targetWidthM:z.number().finite().positive().max(100),assumedSpeedMps:z.number().finite().positive().max(20).nullable(),
    waypointIds:z.array(id).min(2).max(200).optional(),segmentIds:z.array(id).min(1).max(199).optional(),zoneIds:z.array(id).max(200).optional(),stopIds:z.array(id).max(200).optional(),
    beats:z.array(journeyBeatSchema).max(200).optional(),
  }).strict()).max(50),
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
  for(const route of plan.routes) {
    if(route.waypointIds && route.waypointIds.length!==route.points.length)throw new Error('Every waypoint needs a stable ID');
    if(route.segmentIds && route.segmentIds.length!==route.points.length-1)throw new Error('Every route segment needs a stable ID');
    if(route.stopIds && route.stopIds.length!==(route.zoneIds?.length??0))throw new Error('Every ordered zone visit needs a stable stop ID');
    for(const key of [...route.waypointIds??[],...route.segmentIds??[],...route.stopIds??[]]) {
      if(allIds.has(key))throw new Error(`Duplicate planning ID: ${key}`);allIds.add(key);
    }
    const stops = new Set(route.stopIds);
    const beats = new Set<string>();
    for (const beat of route.beats ?? []) {
      if (!stops.has(beat.stopId) || beats.has(beat.stopId)) throw new Error(`Invalid or duplicate journey beat: ${beat.stopId}`);
      if (beat.skipToStopId && (beat.skipToStopId === beat.stopId || !stops.has(beat.skipToStopId)))
        throw new Error(`Branch target must be another visit on the same route: ${beat.skipToStopId}`);
      beats.add(beat.stopId);
    }
    for(const zoneId of route.zoneIds??[])if(!zones.has(zoneId))throw new Error(`Missing route zone: ${zoneId}`);
  }
  const within=(p:{x:number;z:number})=>p.x>=-scene.bounds.width/2&&p.x<=scene.bounds.width/2&&p.z>=-scene.bounds.depth/2&&p.z<=scene.bounds.depth/2;
  for(const p of [...plan.venue??[],...plan.zones.flatMap(z=>z.outline),...plan.routes.flatMap(r=>r.points),...plan.pointsOfInterest.map(p=>p.position)])if(!within(p))throw new Error('Planning geometry is outside scene XZ bounds');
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
