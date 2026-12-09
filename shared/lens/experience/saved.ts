/** Opt-in preset contract (#133). No new discipline, graph or database schema. */
import type { Scene, SceneOp } from '../../scene';
import {z} from 'zod';
import { experiencePlanSchema, experiencePolygonSchema, validateExperiencePlan, type ExperiencePlan } from './schema';
import { distance } from './geometry';
import { PLAN_EPSILON_M, pointLocation, segmentZones } from './planar';
export const EXPERIENCE_KEY = 'lens-experience';
const portableRoute=experiencePlanSchema.shape.routes.element;
export const savedExperienceSchema = experiencePlanSchema.extend({
    venue:experiencePolygonSchema,
    routes:z.array(portableRoute.extend({
        waypointIds:portableRoute.shape.waypointIds.unwrap(),
        segmentIds:portableRoute.shape.segmentIds.unwrap(),
        zoneIds:portableRoute.shape.zoneIds.unwrap(),
        stopIds:portableRoute.shape.stopIds.unwrap(),
    })).max(50),
}).superRefine((plan, ctx) => {
    plan.routes.forEach((route, i) => {
        if (route.waypointIds?.length !== route.points.length || route.segmentIds?.length !== route.points.length - 1 || !route.zoneIds)
            ctx.addIssue({ code: 'custom', message: 'Saved routes need waypointIds, segmentIds and ordered zoneIds', path: ['routes', i] });
        if(route.stopIds.length!==route.zoneIds.length)
            ctx.addIssue({code:'custom',message:'Every ordered visit needs a stable stop ID',path:['routes',i,'stopIds']});
    });
});
export type SavedExperiencePlan=z.infer<typeof savedExperienceSchema>;
export function experienceOf(scene: Pick<Scene, 'settings'>): SavedExperiencePlan | null {
    const value = scene.settings[EXPERIENCE_KEY];
    return value == null ? null : savedExperienceSchema.parse(value);
}
export function newExperience(scene: Pick<Scene, 'bounds'>, profile: ExperiencePlan['profile']): SavedExperiencePlan {
    const w = scene.bounds.width / 2, d = scene.bounds.depth / 2;
    return { version: 1, units: 'm', profile, venue: [{ x: -w, z: -d }, { x: w, z: -d }, { x: w, z: d }, { x: -w, z: d }], grid: { origin: { x: 0, z: 0 }, spacing: 1 }, zones: [], routes: [], pointsOfInterest: [], equipment: [], sequence: [] };
}
export function experienceOp(plan: ExperiencePlan | null): SceneOp {
    return { type: 'set scene setting', key: EXPERIENCE_KEY, value: plan };
}
/** Permute visits by identity, retaining the zone paired with each revisit. */
export function reorderExperienceStops(plan:SavedExperiencePlan,routeId:string,order:string[]):SavedExperiencePlan {
    const next=structuredClone(plan),route=next.routes.find(route=>route.id===routeId);
    if(!route||order.length!==route.stopIds.length||new Set(order).size!==order.length)throw new Error('Invalid stop ordering');
    const zones=new Map(route.stopIds.map((id,i)=>[id,route.zoneIds[i]]));
    if(order.some(id=>!zones.has(id)))throw new Error('Invalid stop ordering');
    route.stopIds=[...order];route.zoneIds=order.map(id=>zones.get(id)!);return next;
}
/** Concave containment uses the same interval geometry as exhibition analysis. */
export function routeVenueViolations(plan: ExperiencePlan) {
    const venue = plan.venue;
    if (!venue)
        return [];
    return plan.routes.flatMap(route => route.points.slice(1).flatMap((b, index) => {
        const a = route.points[index], length = distance(a, b);
        const outside = length === 0 ? pointLocation(a, venue) === 'outside' :
            length - segmentZones(a, b, venue).reduce((n, s) => n + (s.end - s.start) * length, 0) > PLAN_EPSILON_M;
        return outside ? [{ routeId: route.id, segmentId: route.segmentIds?.[index] ?? null, segmentIndex: index }] : [];
    }));
}
export function validateSavedExperience(raw: unknown, scene: Pick<Scene, 'objects' | 'bounds'>) {
    const plan=savedExperienceSchema.parse(raw);validateExperiencePlan(plan,scene);return plan;
}
