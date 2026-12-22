import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Scene, SceneOp } from '@shared/scene';
import type { ExperiencePlan } from '@shared/lens/experience/schema';
import { experienceOf, experienceOp, newExperience, reorderExperienceStops, routeVenueViolations, savedExperienceSchema, validateSavedExperience } from '@shared/lens/experience/saved';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/queryClient';
import { viewportBridge } from '@/components/studio/viewport-bridge';
import { serverReason } from '@/hooks/use-scene';
import { segmentZones } from '@shared/lens/experience/planar';
import type { JourneySelection } from './journey-selection';
import { SavedAlternatives } from './saved-alternatives';
type Point = {
    x: number;
    z: number;
};
type Draft = {
    kind: 'zone' | 'route' | 'venue';
    points: Point[];
    zoneId?: string;
    routeId?: string;
    targetSnapshot?: string;
};
type Move = Extract<SceneOp, { type: 'move' }>;
type PlanningSnapshot = { plan: ExperiencePlan | null; moves: Move[] };
type History = {
    revision: number;
    past: PlanningSnapshot[];
    future: PlanningSnapshot[];
};
const copy = <T,>(value: T): T => structuredClone(value);
/** Pending/outcome of planning writes per scene. It outlives the Blockout
 * workspace: leaving for Dress and returning mid-save must keep the rail
 * blocked (one revision-checked write at a time) and still show the outcome. */
type WriteState = { busy: boolean; status: string; error: string };
const idleWrite: WriteState = { busy: false, status: '', error: '' };
const planningWrites = new Map<string, WriteState>(), writeListeners = new Set<() => void>();
const writeOf = (sceneId: string) => planningWrites.get(sceneId) ?? idleWrite;
function setWrite(sceneId: string, patch: Partial<WriteState>) {
    planningWrites.set(sceneId, { ...writeOf(sceneId), ...patch });
    writeListeners.forEach(listener => listener());
}
const subscribeWrites = (listener: () => void) => { writeListeners.add(listener); return () => { writeListeners.delete(listener); }; };
const field = 'rounded border bg-background px-2 py-1 text-xs min-w-0';
/** Same revision-checked scene operation as other lenses. History restores only
 * this setting and refuses to overwrite an intervening edit/take/socket change. */
export function useExperienceTools(scene: Scene, disabled: boolean, selection?: JourneySelection) {
    const client = useQueryClient(), sceneId = scene.id;
    const { busy, status, error } = useSyncExternalStore(subscribeWrites, () => writeOf(sceneId));
    const activeId = useRef(scene.id);
    activeId.current = scene.id;
    const setError = (value: string) => setWrite(sceneId, { error: value });
    const [draft, setDraft] = useState<Draft | null>(null);
    const [history, setHistory] = useState<History>({ revision: scene.revision, past: [], future: [] });
    const [name, setName] = useState(''), [width, setWidth] = useState('1');
    const [x, setX] = useState('0'), [z, setZ] = useState('0');
    const plan = experienceOf(scene), blocked = disabled || busy;
    // No error reset here: this also runs on remount, and an outcome that arrived
    // while Blockout was closed must still be shown. Write state is per scene.
    useEffect(() => { setDraft(null); setHistory({ revision: scene.revision, past: [], future: [] }); }, [scene.id]);
    async function save(next: ExperiencePlan | null, direction?: 'undo' | 'redo', moves: Move[] = [], reconcileAlternative = false) {
        if (blocked || writeOf(scene.id).busy)
            return;
        if (direction && history.revision !== scene.revision) {
            setError('Scene changed; this planning history cannot overwrite newer edits.');
            return;
        }
        const id = scene.id;
        const previous: PlanningSnapshot = { plan: copy(plan), moves: moves.map(move => ({
            type: 'move', id: move.id, position: copy(scene.objects.find(object => object.id === move.id)!.position),
        })) };
        function remember(after: Scene) {
            if (activeId.current !== id) return;
            setHistory(h => direction === 'undo' ? { revision: after.revision, past: h.past.slice(0, -1), future: [...h.future, previous].slice(-20) } :
                direction === 'redo' ? { revision: after.revision, past: [...h.past, previous].slice(-20), future: h.future.slice(0, -1) } :
                    { revision: after.revision, past: [...(h.revision === scene.revision ? h.past : []), previous].slice(-20), future: [] });
        }
        setWrite(id, { busy: true, status: '', error: '' });
        try {
            if (next)
                validateSavedExperience(next, scene);
            const response = await apiRequest('POST', `/api/scenes/${scene.id}/ops`, { baseRevision: scene.revision, ops: [...moves, experienceOp(next)] });
            const after: Scene = await response.json();
            remember(after);
            client.setQueryData<Scene>(['/api/scenes', scene.id], current => current && current.revision > after.revision ? current : after);
            setWrite(id, { status: 'Planning edit saved' });
            if (activeId.current === scene.id) {
                setDraft(null);
                setName('');
            }
        }
        catch (e) {
            const reason = e instanceof Error ? serverReason(e.message) : 'Planning edit failed. Try again.';
            await client.invalidateQueries({ queryKey: ['/api/scenes', scene.id] });
            // Check both parts of a mixed edit before accepting a lost response.
            const stored = client.getQueryData<Scene>(['/api/scenes', id]);
            const attempted = next === null ? { success: true as const, data: null } : savedExperienceSchema.safeParse(next);
            const confirmed = !!stored && attempted.success && stored.revision > scene.revision &&
                JSON.stringify(experienceOf(stored)) === JSON.stringify(attempted.data) &&
                moves.every(move => {
                    const p = stored.objects.find(object => object.id === move.id)?.position;
                    return p?.x === move.position.x && p.y === move.position.y && p.z === move.position.z;
                });
            if (confirmed && stored.revision === scene.revision + 1 && reconcileAlternative) remember(stored);
            setWrite(id, confirmed ? { status: 'Planning edit saved', error: '' } : { error: reason, status: 'Planning edit not saved' });
        }
        finally {
            setWrite(id, { busy: false });
        }
    }
    function travel(direction: 'undo' | 'redo') {
        const snapshot = (direction === 'undo' ? history.past : history.future).at(-1);
        if (snapshot) void save(copy(snapshot.plan), direction, copy(snapshot.moves));
    }
    const addPoint = (p: Point) => {
        if (blocked || !draft)
            return;
        const limit = draft.kind === 'route' ? 200 : 64;
        if (draft.points.length >= limit) {
            setError(`At most ${limit} points are supported.`);
            return;
        }
        if (!Number.isFinite(p.x) || !Number.isFinite(p.z) || Math.abs(p.x) > scene.bounds.width / 2 || Math.abs(p.z) > scene.bounds.depth / 2) {
            setError('Point must be inside the scene bounds.');
            return;
        }
        setError('');
        setDraft({ ...draft, points: [...draft.points, p] });
    };
    const finish = () => {
        if (!plan || !draft)
            return;
        const target=draft.zoneId?plan.zones.find(zone=>zone.id===draft.zoneId):draft.routeId?plan.routes.find(route=>route.id===draft.routeId):draft.kind==='venue'?plan.venue:undefined;
        if(draft.targetSnapshot!==undefined&&JSON.stringify(target)!==draft.targetSnapshot) {
            setError('Planning target changed while drawing. Cancel and redraw against the current scene.');
            return;
        }
        const next = copy(plan), id = () => crypto.randomUUID();
        if (draft.kind === 'venue')
            next.venue = draft.points;
        else if (draft.kind === 'zone') {
            if (draft.zoneId)
                next.zones = next.zones.map(zone => zone.id === draft.zoneId ? { ...zone, outline: draft.points } : zone);
            else
                next.zones.push({ id: id(), name: name.trim() || `Zone ${next.zones.length + 1}`, kind: plan.profile === 'experiential' ? 'experience' : 'booth', outline: draft.points, objectIds: [], notes: '' });
        }
        else {
            const existing=next.routes.find(route=>route.id===draft.routeId);
            if(existing) {
                existing.points=draft.points;
                existing.waypointIds=draft.points.map((_,i)=>existing.waypointIds?.[i]??id());
                existing.segmentIds=draft.points.slice(1).map((_,i)=>existing.segmentIds?.[i]??id());
                existing.targetWidthM=Number(width);
            } else next.routes.push({ id: id(), name: name.trim() || `Route ${next.routes.length + 1}`, points: draft.points, waypointIds: draft.points.map(id), segmentIds: draft.points.slice(1).map(id), zoneIds: next.zones.map(zone => zone.id),stopIds:next.zones.map(id), targetWidthM: Number(width), assumedSpeedMps: null });
        }
        void save(next);
    };
    useEffect(() => {
        if (!plan && !draft) {
            viewportBridge.setOverlay('experience', null);
            return;
        }
        viewportBridge.setOverlay('experience', three => {
            const group = new three.Group();
            const line = (points: Point[], closed: boolean, color: number, active = false) => {
                if (!points.length)
                    return;
                const vertices = (closed ? [...points, points[0]] : points).map(p => new three.Vector3(p.x, .04, p.z));
                const geometry = new three.BufferGeometry().setFromPoints(vertices);
                const outline = new three.Line(geometry, active ? new three.LineDashedMaterial({ color, dashSize: .18, gapSize: .1, depthTest: false }) : new three.LineBasicMaterial({ color }));
                outline.computeLineDistances();
                group.add(outline);
                // Points remain visible when a draft has only one vertex.
                group.add(new three.Points(geometry, new three.PointsMaterial({ color, size: active ? 9 : 5, sizeAttenuation: false })));
            };
            if (plan) {
                line(plan.venue ?? [], true, 0x81938e);
                plan.zones.forEach(zone => {
                    const active = zone.id === selection?.zoneId;
                    line(zone.outline, true, active ? 0x53f7cc : 0x88e9bd, active);
                    if (active) {
                        // Diagonals and dashed edge distinguish selection without colour.
                        zone.outline.forEach((a, i) => {
                            const b = zone.outline[(i + 2) % zone.outline.length];
                            const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
                            segmentZones(a, b, zone.outline).forEach(({ start, end }) => line([at(start), at(end)], false, 0x53f7cc, true));
                        });
                    }
                });
                plan.routes.forEach(route => {
                    line(route.points, false, 0xe9c97c);
                    const index = route.segmentIds.indexOf(selection?.segmentId ?? '');
                    if (route.id === selection?.routeId && index >= 0) line(route.points.slice(index, index + 2), false, 0x53f7cc, true);
                });
            }
            if (draft)
                line(draft.points, draft.kind !== 'route', 0xffffff);
            return group;
        });
        return () => viewportBridge.setOverlay('experience', null);
    }, [scene.id, JSON.stringify(plan), JSON.stringify(draft), JSON.stringify(selection)]);
    const start = (kind: Draft['kind'], zoneId?: string,routeId?:string) => {
        const target=zoneId?plan?.zones.find(zone=>zone.id===zoneId):routeId?plan?.routes.find(route=>route.id===routeId):kind==='venue'?plan?.venue:undefined;
        setError('');setName('');setWidth(String(plan?.routes.find(r=>r.id===routeId)?.targetWidthM??1));
        setDraft({ kind, points: [], zoneId,routeId,targetSnapshot:JSON.stringify(target) });
    };
    const historyValid = history.revision === scene.revision;
    const panel = <details className="shrink-0 max-h-56 overflow-y-auto border-b px-3 py-2 text-xs font-mono" onKeyDown={e => { if (e.key === 'Escape' && draft) {
        setDraft(null);
        e.stopPropagation();
    } }}>
    <summary className="cursor-pointer focus-visible:outline focus-visible:outline-2">Experience / Exhibition planning</summary>
    <div className="space-y-2 pt-2" aria-busy={busy}>
      <label className="flex flex-wrap items-center gap-2">Preset
        <select className={field} aria-label="Planning preset" value={plan?.profile ?? ''} disabled={blocked || !!draft} onChange={e => void save(e.target.value ? plan ? { ...plan, profile: e.target.value as ExperiencePlan['profile'] } : newExperience(scene, e.target.value as ExperiencePlan['profile']) : null)}>
          <option value="">None</option><option value="experiential">Experience</option><option value="exhibition-event">Exhibition</option>
        </select>
      </label>
      {plan && <>
        <p className="text-muted-foreground">Metres · X/Z plan. Route width is a design target; clearances are geometry checks, not safety or accessibility approval.</p>
        <div className="flex flex-wrap gap-2" aria-label="Planning tools">
          {(['zone', 'route', 'venue'] as const).map(kind => <Button key={kind} size="sm" variant="outline" disabled={blocked} aria-pressed={draft?.kind === kind} onClick={() => start(kind)}>Draw {kind}</Button>)}
          <Button size="sm" variant="ghost" disabled={blocked || !historyValid || !history.past.length} onClick={() => travel('undo')}>Undo planning edit</Button>
          <Button size="sm" variant="ghost" disabled={blocked || !historyValid || !history.future.length} onClick={() => travel('redo')}>Redo planning edit</Button>
        </div>
        {draft && <div className="space-y-2 border p-2" aria-label="Planning draft">
          <p role="status">{draft.zoneId ? 'Redraw zone' : `Draw ${draft.kind}`} · {draft.points.length} points. Click the Plan viewport or add coordinates. Finish saves; Cancel discards the draft.</p>
          {draft.kind !== 'venue' && !draft.zoneId && !draft.routeId && <label>Name <input className={field} aria-label="Planning name" value={name} maxLength={200} onChange={e => setName(e.target.value)}/></label>}
          {draft.kind === 'route' && <label>Target width (m) <input className={field} aria-label="Route target width (m)" type="number" min="0.001" max="100" step="0.1" value={width} onChange={e => setWidth(e.target.value)}/></label>}
          <div className="flex flex-wrap items-center gap-2">
            <label>X (m) <input className={`${field} w-24`} aria-label="Planning X (m)" type="number" value={x} onChange={e => setX(e.target.value)}/></label>
            <label>Z (m) <input className={`${field} w-24`} aria-label="Planning Z (m)" type="number" value={z} onChange={e => setZ(e.target.value)}/></label>
            <Button size="sm" variant="outline" disabled={blocked} onClick={() => addPoint({ x: x === '' ? NaN : Number(x), z: z === '' ? NaN : Number(z) })}>Add point</Button>
            <Button size="sm" disabled={blocked || draft.points.length < (draft.kind === 'route' ? 2 : 3)} onClick={finish}>Finish {draft.kind}</Button>
            <Button size="sm" variant="ghost" disabled={blocked} onClick={() => setDraft(null)}>Cancel drawing</Button>
          </div>
        </div>}
        <ul className="flex flex-wrap gap-2" aria-label="Saved zones">{plan.zones.map(zone => <li key={zone.id} className="border p-2"><span>{zone.name}</span> <Button size="sm" variant="ghost" disabled={blocked} onClick={() => start('zone', zone.id)}>Edit {zone.name} outline</Button><span className="block text-muted-foreground">Zone ID {zone.id}</span></li>)}</ul>
        <div aria-label="Saved routes" className="space-y-2">{plan.routes.map(route => <div key={route.id} className="border p-2">
          <p>{route.name} · {route.points.length} waypoints</p>
          <Button size="sm" variant="ghost" disabled={blocked} onClick={()=>start('route',undefined,route.id)}>Edit {route.name} path</Button>
          <SavedAlternatives scene={scene} routeId={route.id} routeName={route.name} disabled={blocked || !!draft} onApply={({ plan, moves }) => void save(plan, undefined, moves, true)} />
          <ol aria-label={`${route.name} ordered zones`}>{route.zoneIds?.map((zoneId, index) => <li key={route.stopIds[index]} data-stop-id={route.stopIds[index]}>
            {index + 1}. {plan.zones.find(zone => zone.id === zoneId)?.name} <span className="text-muted-foreground">{zoneId}</span>
            <Button size="sm" variant="ghost" aria-label={`Move ${route.name} zone ${index + 1} earlier`} disabled={blocked || index === 0} onClick={() => {
                        const stops=[...route.stopIds];
                        [stops[index-1],stops[index]]=[stops[index],stops[index-1]];
                        void save(reorderExperienceStops(plan,route.id,stops));
                    }}>↑</Button>
          </li>)}</ol>
          <label>Append zone <select className={field} aria-label={`${route.name} append zone`} value="" disabled={blocked} onChange={e => { if (!e.target.value)
                return; const next = copy(plan),target=next.routes.find(r => r.id === route.id)!;target.zoneIds.push(e.target.value);target.stopIds.push(crypto.randomUUID());void save(next); }}><option value="">Choose…</option>{plan.zones.map(zone => <option key={zone.id} value={zone.id}>{zone.name}</option>)}</select></label>
        </div>)}</div>
        {routeVenueViolations(plan).map(v => <p key={`${v.routeId}-${v.segmentId}`} role="status">Outside venue: route {v.routeId}, segment {v.segmentId}.</p>)}
        {!plan.zones.length && !draft && <p role="status">No zones yet. Draw a zone in Plan to begin.</p>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
    return { panel, plan, save, busy, blocked, error, status,
        undo: !blocked && historyValid && history.past.length ? () => travel('undo') : undefined,
        redo: !blocked && historyValid && history.future.length ? () => travel('redo') : undefined,
        active: !!plan, drawing: !!draft, cancelDrawing:()=>setDraft(null), onPlanPoint: draft ? addPoint : undefined };
}
