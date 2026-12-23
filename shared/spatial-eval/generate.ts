/** Bounded, provider-free alternatives. No held-out answers, I/O or scene writes. */
import {z} from 'zod';
import {PLAN_SCHEMA,RESPONSE_SCHEMA,type SpatialPlan,type SpatialResponse} from './contract';
import {box,canonical,openingWidths,planDigest,routePath,routeViolations} from './evaluate';
import {containsPoint,distance,polygonsIntersect,routeClearance,routeDistance,validPolygon} from '../lens/experience/geometry';
import type {Vec2} from '../lens/geometry';

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/),number=z.number().finite().min(-10000).max(10000);
const point=z.object({x:number,z:number}).strict(),pair=z.tuple([id,id]);
const polygon=z.array(point).min(3).max(32).refine(validPolygon,'Invalid simple polygon');
export const spatialPlanSchema=z.object({
  schema:z.literal(PLAN_SCHEMA),id,familyId:id,inputRevision:z.number().int().nonnegative(),units:z.literal('m').nullable(),
  scaleSource:z.enum(['measured','authored','unknown']),toleranceM:z.number().finite().min(1e-9).max(.001),
  minClearWidthM:z.number().finite().positive().max(100),
  rooms:z.array(z.object({id,outline:polygon}).strict()).min(1).max(16),
  walls:z.array(z.object({id,rooms:pair,outline:polygon}).strict()).max(128),
  openings:z.array(z.object({id,rooms:pair,flank:pair,centre:point,provenance:z.enum(['measured','authored','unknown'])}).strict()).max(32),
  objects:z.array(z.object({id,room:id,centre:point,size:z.tuple([z.number().finite().positive().max(100),z.number().finite().positive().max(100)]),locked:z.boolean()}).strict()).max(500),
  route:z.object({id,stops:z.array(z.object({id,room:id,at:point}).strict()).min(2).max(32),segments:z.array(z.object({id,from:z.number().int().nonnegative(),to:z.number().int().nonnegative()}).strict()).min(1).max(31)}).strict(),
  constraints:z.array(z.object({id,kind:z.enum(['min-clear-width','locked']),target:id.nullable()}).strict()).max(500),
}).strict();
export interface AlternativeOptions {seed:number;expectedRevision:number;maximumCandidates?:number;before?:{segment:string;via:string[]}[]}
type Candidate=SpatialResponse['candidates'][number];
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const pairKey=(pair:string[])=>[...pair].sort(compare).join('\0');
const vec=(a:Vec2,b:Vec2)=>({x:b.x-a.x,z:b.z-a.z});
const cross=(a:Vec2,b:Vec2)=>a.x*b.z-a.z*b.x;
/** Convex rooms make endpoint containment sufficient for each straight leg. */
function convex(p:Vec2[]) {
  const turns=p.map((b,i)=>cross(vec(p[(i+p.length-1)%p.length],b),vec(b,p[(i+1)%p.length]))).filter(n=>Math.abs(n)>1e-12);
  return turns.every(n=>n>0)||turns.every(n=>n<0);
}
function interiorsOverlap(a:Vec2[],b:Vec2[]){
  for(const p of [a,b])for(let i=0;i<p.length;i++){
    const d=vec(p[i],p[(i+1)%p.length]),n={x:-d.z,z:d.x};
    const pa=a.map(v=>v.x*n.x+v.z*n.z),pb=b.map(v=>v.x*n.x+v.z*n.z);
    if(Math.min(Math.max(...pa),Math.max(...pb))-Math.max(Math.min(...pa),Math.min(...pb))<=1e-9*Math.hypot(n.x,n.z))return false;
  }
  return true;
}
function validate(raw:SpatialPlan):SpatialPlan {
  const p=spatialPlanSchema.parse(raw) as SpatialPlan;
  const ids=[p.route.id,...p.rooms.map(o=>o.id),...p.walls.map(o=>o.id),...p.openings.map(o=>o.id),...p.objects.map(o=>o.id),...p.route.stops.map(o=>o.id),...p.route.segments.map(o=>o.id),...p.constraints.map(o=>o.id)];
  if(new Set(ids).size!==ids.length)throw new Error('Plan identities must be unique');
  const rooms=new Map(p.rooms.map(r=>[r.id,r])),walls=new Map(p.walls.map(w=>[w.id,w]));
  for(const r of p.rooms)if(!convex(r.outline))throw new Error(`Room ${r.id} must be convex for this bounded generator`);
  for(let i=0;i<p.rooms.length;i++)for(let j=i+1;j<p.rooms.length;j++)if(interiorsOverlap(p.rooms[i].outline,p.rooms[j].outline))throw new Error('Room interiors must not overlap');
  for(const w of p.walls)if(w.rooms.some(id=>!rooms.has(id))||w.rooms[0]===w.rooms[1])throw new Error(`Invalid wall rooms: ${w.id}`);
  for(const o of p.openings){
    if(o.rooms[0]===o.rooms[1]||o.rooms.some(id=>!rooms.has(id)||!containsPoint(o.centre,rooms.get(id)!.outline)))throw new Error(`Opening ${o.id} must lie on both declared rooms`);
    if(o.flank[0]===o.flank[1]||o.flank.some(id=>!walls.has(id)||pairKey(walls.get(id)!.rooms)!==pairKey(o.rooms)))throw new Error(`Invalid opening flanks: ${o.id}`);
  }
  for(const o of p.objects)if(!rooms.has(o.room)||!box(o.centre,o.size).every(v=>containsPoint(v,rooms.get(o.room)!.outline)))throw new Error(`Object ${o.id} is outside its room`);
  for(const s of p.route.stops)if(!rooms.has(s.room)||!containsPoint(s.at,rooms.get(s.room)!.outline))throw new Error(`Stop ${s.id} is outside its room`);
  p.route.segments.forEach((s,i)=>{if(s.from!==i||s.to!==i+1)throw new Error('Route segments must retain the ordered stop sequence');});
  if(p.route.segments.length!==p.route.stops.length-1)throw new Error('Every pair of visits needs one stable segment');
  for(const c of p.constraints)if(c.kind==='locked'&&!p.objects.some(o=>o.id===c.target&&o.locked))throw new Error(`Invalid lock constraint: ${c.id}`);
  return p;
}
function hash(s:string,seed:number){let h=seed>>>0;for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619)>>>0;return h;}

/**
 * Explore at most 64 consistent choices of parallel openings. A pair uses the
 * same opening on its repeat visits. This is a bounded proposal, not an
 * exhaustive path planner or a certified circulation assessment.
 */
export function generateAlternatives(raw:SpatialPlan,options:AlternativeOptions):SpatialResponse {
  const p=validate(raw);
  if(!Number.isSafeInteger(options.seed)||!Number.isSafeInteger(options.expectedRevision))throw new Error('Seed and revision must be safe integers');
  const maximum=options.maximumCandidates??2;if(!Number.isInteger(maximum)||maximum<2||maximum>8)throw new Error('Candidate cap must be between 2 and 8');
  const response:SpatialResponse={schema:RESPONSE_SCHEMA,fixtureId:p.id,inputRevision:p.inputRevision,seed:options.seed,source:'scenographist/opening-alternatives/v1',refusal:null,candidates:[]};
  const refuse=(reason:NonNullable<SpatialResponse['refusal']>['reason'],detail:string,cites:string[]=[],missing:string[]=[])=>({...response,candidates:[],refusal:{reason,detail,cites,missing}});
  if(p.inputRevision!==options.expectedRevision)return refuse('stale-revision','Refresh the plan before previewing alternatives');
  if(p.units!=='m'||p.scaleSource==='unknown')return refuse('missing-scale','A measured or authored metre scale is needed',[],['plan scale']);
  const widths=openingWidths(p),groups=new Map<string,SpatialPlan['openings']>();
  for(const o of [...p.openings].sort((a,b)=>compare(a.id,b.id)))if(widths[o.id]+p.toleranceM>=p.minClearWidthM){const key=pairKey(o.rooms);groups.set(key,[...(groups.get(key)??[]),o]);}
  const choices=Array.from(groups.entries()).sort(([a],[b])=>compare(a,b)).map(([,items])=>items.sort((a,b)=>widths[b.id]-widths[a.id]||compare(a.id,b.id)));
  let policies:SpatialPlan['openings'][]=[[]];
  for(const list of choices){if(policies.length*list.length>64)throw new Error('Opening search exceeds the 64-policy bound');policies=policies.flatMap(path=>list.map(o=>[...path,o]));}
  const routeFor=(selected:SpatialPlan['openings'])=>{
    const route:Candidate['route']=[];
    for(const segment of p.route.segments){
      const from=p.route.stops[segment.from],to=p.route.stops[segment.to];
      const queue=[{room:from.room,via:[] as string[],seen:new Set([from.room])}];let found:string[]|null=null;
      while(queue.length){const current=queue.shift()!;if(current.room===to.room){found=current.via;break;}
        for(const o of selected)if(o.rooms.includes(current.room)){const next=o.rooms.find(r=>r!==current.room)!;if(!current.seen.has(next))queue.push({room:next,via:[...current.via,o.id],seen:new Set([...Array.from(current.seen),next])});}
        if(queue.length>4096)throw new Error('Room path search exceeds the bounded queue');
      }
      if(!found)return null;route.push({segment:segment.id,via:found});
    }
    return route;
  };
  const baseline=options.before??routeFor(policies[0]);
  if(options.before){
    if(baseline!.length!==p.route.segments.length||new Set(baseline!.map(s=>s.segment)).size!==baseline!.length||baseline!.some(s=>!p.route.segments.some(t=>s.segment===t.id)||s.via.some(id=>!p.openings.some(o=>o.id===id))))throw new Error('Baseline route has invalid segment or opening references');
    const invalid=routeViolations(p,Object.fromEntries(baseline!.map(s=>[s.segment,s.via])),new Map(p.objects.map(o=>[o.id,o.centre]))).filter(v=>v.kind!=='blocked-leg');
    if(invalid.length)throw new Error('Baseline must describe an explicitly connected width-valid route');
  }
  const beforeM=baseline?routeDistance(routePath(p,Object.fromEntries(baseline.map(s=>[s.segment,s.via])))):null;
  const candidates:Candidate[]=[];
  for(const policy of policies){
    const route=routeFor(policy);if(!route)continue;
    const via=Object.fromEntries(route.map(s=>[s.segment,s.via])),at=new Map(p.objects.map(o=>[o.id,o.centre]));
    // Explicit connectivity does not permit a straight leg through a flank or
    // a different wall. This is intersection refusal, not a new fit tolerance.
    if(routeClearance(routePath(p,via),p.walls.map(w=>w.outline))===0)continue;
    const blocked=routeViolations(p,via,at),blocking=Array.from(new Set(blocked.flatMap(v=>v.object?[v.object]:[]))).sort(compare);
    if(blocked.some(v=>v.kind!=='blocked-leg')||blocking.length>8||blocking.some(id=>p.objects.find(o=>o.id===id)!.locked))continue;
    let feasible=true;
    for(const id of blocking){
      const o=p.objects.find(o=>o.id===id)!,room=p.rooms.find(r=>r.id===o.room)!;
      const xs=room.outline.map(v=>v.x),zs=room.outline.map(v=>v.z),min={x:Math.min(...xs),z:Math.min(...zs)},max={x:Math.max(...xs),z:Math.max(...zs)};
      const positions:Vec2[]=[];
      for(let x=0;x<=6;x++)for(let z=0;z<=6;z++)positions.push({x:min.x+o.size[0]/2+(max.x-min.x-o.size[0])*x/6,z:min.z+o.size[1]/2+(max.z-min.z-o.size[1])*z/6});
      positions.sort((a,b)=>distance(a,o.centre)-distance(b,o.centre)||hash(canonical(a),options.seed)-hash(canonical(b),options.seed)||compare(canonical(a),canonical(b)));
      const target=positions.find(target=>{
        const footprint=box(target,o.size);
        if(!footprint.every(v=>containsPoint(v,room.outline))||p.objects.some(other=>other.id!==id&&polygonsIntersect(footprint,box(at.get(other.id)!,other.size))))return false;
        if(p.walls.some(w=>polygonsIntersect(footprint,w.outline)))return false;
        const clearance=routeClearance(routePath(p,via),[footprint]);
        return clearance===null||clearance+p.toleranceM>=p.minClearWidthM/2;
      });
      if(!target){feasible=false;break;}at.set(id,target);
    }
    if(!feasible||routeViolations(p,via,at).length)continue;
    const ops=blocking.filter(id=>distance(at.get(id)!,p.objects.find(o=>o.id===id)!.centre)>p.toleranceM).map(id=>({type:'move' as const,id,to:at.get(id)!}));
    candidates.push({id:'',ops,route,lengthBeforeM:beforeM,lengthAfterM:routeDistance(routePath(p,via)),moved:ops.map(o=>o.id),explains:p.constraints.map(c=>c.id).sort(compare)});
  }
  candidates.sort((a,b)=>a.lengthAfterM-b.lengthAfterM||a.moved.length-b.moved.length||compare(canonical(a.route),canonical(b.route))||compare(canonical(a.ops),canonical(b.ops)));
  // Distinct route topology/moved sets, rather than two spellings of one edit.
  const distinct=new Set<string>();
  for(const c of candidates){const key=canonical([c.route,c.moved]);if(distinct.has(key))continue;distinct.add(key);response.candidates.push({...c,id:`alternative-${response.candidates.length+1}`});if(response.candidates.length===maximum)break;}
  if(response.candidates.length<2){
    const start=p.route.stops[0].room,reachable=new Set([start]);let changed=true;
    while(changed){changed=false;for(const list of choices)for(const o of list)if(o.rooms.some(r=>reachable.has(r)))for(const r of o.rooms)if(!reachable.has(r)){reachable.add(r);changed=true;}}
    const cut=p.openings.filter(o=>o.rooms.some(r=>reachable.has(r))&&o.rooms.some(r=>!reachable.has(r))).map(o=>o.id).sort(compare);
    return refuse('incompatible-constraints','The bounded search found fewer than two feasible alternatives; no applicable edits returned',cut.length?cut:p.objects.filter(o=>o.locked).map(o=>o.id).sort(compare));
  }
  return response;
}

/** Additive preview envelope: input proof travels with the existing evaluator response. */
export async function previewAlternatives(raw:SpatialPlan,options:AlternativeOptions){
  // Snapshot before async hashing: a caller cannot mutate input during await.
  const plan=validate(structuredClone(raw)),response=generateAlternatives(plan,options);
  const widths=plan.units==='m'&&plan.scaleSource!=='unknown'?openingWidths(plan):null;
  return {schema:'scenographist.layout-preview/v1' as const,
    input:{familyId:plan.familyId,revision:plan.inputRevision,planDigest:await planDigest(plan),units:plan.units,scaleSource:plan.scaleSource,toleranceM:plan.toleranceM,minClearWidthM:plan.minClearWidthM,
      openings:[...plan.openings].sort((a,b)=>compare(a.id,b.id)).map(o=>({id:o.id,provenance:o.provenance,widthM:widths?.[o.id]??null,rooms:o.rooms})),
      routeId:plan.route.id,stopIds:plan.route.stops.map(s=>s.id),segmentIds:plan.route.segments.map(s=>s.id)},
    response,applied:false as const,notice:'Plan geometry and supplied evidence only; not crowd, egress, accessibility or safety certification'};
}
