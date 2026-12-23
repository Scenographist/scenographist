import { useEffect, useId, useRef, useState } from 'react';
import type { Scene, SceneOp } from '@shared/scene';
import { surfaceGeometry } from '@shared/lens/experience/audiovisual';
import { AV_INPUT_LABELS, INPUT_SOURCES, type AvInputId } from '@shared/lens/experience/av-inspector';
import { AV_KEY, avEvidenceHandoff, avOf, avOp, bindAvObject, emptyAv, resolveAvInput, savedAvSchema, type AvRole, type SavedAv } from '@shared/lens/experience/av-scene';
import { experienceOf } from '@shared/lens/experience/saved';
import { Button } from '@/components/ui/button';
import { formatLength, useDisplayUnits } from '@/lib/units';
import { registerShortcut } from '@/lib/shortcuts';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { journeyLabels, type JourneySelection } from './journey-selection';
import type { RefusedEdit } from '@/hooks/use-scene';

const field = 'rounded border bg-background px-2 py-1 text-xs min-w-0 max-w-full';
const roles = ['screen', 'lens', 'viewer'] as const;
const bindings = { screen: 'screenObjectId', lens: 'lensObjectId', viewer: 'viewerObjectId' } as const;
const labels = { screen: 'Screen', lens: 'Projector lens', viewer: 'Viewer eye' };
function valueText(value: unknown): string {
  if (value === null) return 'Unavailable';
  if (typeof value === 'number') return Number.isFinite(value) ? value.toFixed(3) : '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
/** Linked orthographic projections, without occlusion or equipment-fit inference. */
function AvDiagram({ scene, setup, selected, onSelect, elevation }: { scene: Scene; setup: SavedAv; selected: string[]; onSelect: (id: string) => void; elevation: boolean }) {
  const input = resolveAvInput(setup, scene), title = useId();
  const vertical = elevation ? scene.bounds.height : scene.bounds.depth;
  const scale = Math.min(280 / scene.bounds.width, 100 / vertical);
  const width = scene.bounds.width * scale, height = vertical * scale;
  // Equal pixels/metre on both axes; never stretch a plan into the SVG aspect.
  const project = (p: { x: number; y: number; z: number }) => [160 + p.x * scale, elevation ? 120 - p.y * scale : 70 + p.z * scale];
  const points = input.screenPlacement.state !== 'missing' && input.screenWidthM.state !== 'missing' && input.screenHeightM.state !== 'missing'
    ? surfaceGeometry({ widthM: input.screenWidthM.value, heightM: input.screenHeightM.value, ...input.screenPlacement.value }).corners.map(p => project(p).join(',')).join(' ') : '';
  return <svg viewBox="0 0 320 155" role="group" aria-labelledby={title} className="w-full min-w-0 border rounded">
    <title id={title}>{elevation ? 'AV elevation (X/Y)' : 'AV plan (X/Z)'} · metres</title>
    <rect x={160 - width / 2} y={elevation ? 120 - height : 70 - height / 2} width={width} height={height} fill="none" stroke="currentColor" opacity=".35" />
    {points && <polygon points={points} fill="none" stroke="currentColor" />}
    {roles.map((role, index) => {
      const object = scene.objects.find(o => o.id === setup[bindings[role]]);
      if (!object) return null;
      const [cx, cy] = project(object.position), active = selected.includes(object.id);
      // The visible role label sits outside the button: its "selected" suffix repeats aria-pressed and
      // must not become visible text that the accessible name lacks (WCAG 2.5.3). Clicks pass through it.
      return <g key={role}>
        <g role="button" tabIndex={0} aria-pressed={active} aria-label={`Select ${labels[role]} ${object.name} in ${elevation ? 'elevation' : 'plan'}`}
          className="cursor-pointer focus-visible:outline focus-visible:outline-2" onClick={() => onSelect(object.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelect(object.id); } }}>
          <circle cx={cx} cy={cy} r={active ? 8 : 6} fill="hsl(var(--background))" stroke="currentColor" strokeWidth={active ? 3 : 1} />
          <rect x={16 + index * 100} y="0" width="96" height="24" fill="transparent" />
          <line x1={cx} y1={cy} x2={40 + index * 100} y2="16" stroke="currentColor" opacity=".35" />
        </g>
        <text aria-hidden="true" pointerEvents="none" x={20 + index * 100} y="12" fill="currentColor" fontSize="10">{role}{active ? ' selected' : ''}</text>
      </g>;
    })}
    <text x="20" y="145" fontSize="10" fill="currentColor">X → · {elevation ? 'Y ↑ · floor y=0' : 'Z ↓'} · m</text>
  </svg>;
}

export function AvInspector({ scene, selected, onSelect, onEdit, disabled, unsaved, unsavedReason, refused, journey, onJourneyZone, requestOpen }: { scene: Scene; selected: string[]; onSelect: (id: string) => void; onEdit: (ops: SceneOp[]) => void; disabled: boolean; unsaved?: boolean; unsavedReason?: string | null; refused?: RefusedEdit | null; journey?: JourneySelection; onJourneyZone?: (zoneId: string | null, routeId?: string | null) => void; requestOpen?: { key: number; returnFocus: HTMLElement | null } }) {
  const stored = avOf(scene), signature = JSON.stringify(stored), plan = experienceOf(scene);
  const units = useDisplayUnits(), [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SavedAv>(() => stored ?? emptyAv()), [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const loaded = useRef({ sceneId: scene.id, signature });
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => { if (requestOpen) { returnFocus.current = requestOpen.returnFocus; setOpen(true); } }, [requestOpen]);
  const submission = useRef<{ value: SavedAv; startedAt: number; waited: boolean } | null>(null);
  useEffect(() => {
    if (loaded.current.sceneId !== scene.id) {
      submission.current = null; setSaving(false); setDraft(stored ?? emptyAv()); setError('');
      loaded.current = { sceneId: scene.id, signature }; return;
    }
    const attempt = submission.current;
    // useScene publishes an optimistic snapshot while disabled/pending, and
    // again while a 5xx hold keeps that snapshot on screen. Neither is a
    // storage acknowledgement and must not replace a staged draft.
    if (disabled) { if (attempt) attempt.waited = true; return; }
    if (attempt) {
      const acknowledged = !unsaved && signature === JSON.stringify(savedAvSchema.parse(attempt.value));
      const rejection = refused && Date.parse(refused.time) >= attempt.startedAt && refused.ops.some(op => op.type === 'set scene setting' && op.key === AV_KEY);
      // The form is open while a write is held: typing since then is a newer draft.
      const keep = JSON.stringify(draft) !== JSON.stringify(attempt.value);
      if (acknowledged) { if (!keep) setDraft(stored ?? emptyAv()); setError(''); }
      else if (unsaved) { setError(unsavedReason || 'AV setup was not saved. Review the scene and retry.'); setSaving(false); attempt.waited = true; return; }
      else if (attempt.waited || rejection) { if (!keep) setDraft(attempt.value); setError(rejection ? refused!.message : 'AV setup was not saved. Review the scene and retry.'); }
      else return;
      submission.current = null; setSaving(false);
      loaded.current = { sceneId: scene.id, signature }; return;
    }
    if (loaded.current.signature !== signature) {
      setDraft(stored ?? emptyAv()); setError(''); loaded.current = { sceneId: scene.id, signature };
    }
  }, [scene.id, signature, disabled, unsaved, unsavedReason, refused?.time]);
  useEffect(() => setOpen(false), [scene.id]);
  useEffect(() => plan ? registerShortcut({ id: 'studio-av-inspector', key: '', label: 'AV: open evidence inspector', run: () => {
    setOpen(true);
  } }) : undefined, [scene.id, !!plan]);
  if (!plan) return null;
  const parsed = savedAvSchema.safeParse(draft), report = parsed.success ? avEvidenceHandoff(scene, parsed.data) : null;
  const resolved = parsed.success ? resolveAvInput(parsed.data, scene) : null;
  // Compare validated values, not the property order of partially edited fields.
  // A successful identical server write need not change the setting signature.
  const canonical = parsed.success ? { ...parsed.data, input: resolved! } : null;
  const dirty = !!unsaved || JSON.stringify(canonical ?? draft) !== signature;
  const evidence = (id: AvInputId, patch: Record<string, unknown>) => setDraft(previous => {
    const next = structuredClone(previous), current = next.input[id];
    if (current.state !== 'missing') Reflect.set(next.input, id, { ...current, ...patch });
    return next;
  });
  const select = (role: AvRole, id: string) => { try { setDraft(bindAvObject(draft, scene, role, id || null)); setError(''); if (id) onSelect(id); } catch (e) { setError((e as Error).message); } };
  const number = (id: 'lensThrowRatio' | 'ceilingHeightM', value: string, end?: 'min' | 'max') => setDraft(previous => {
    const next = structuredClone(previous), before = next.input[id], range = next.input.lensThrowRatio;
    Reflect.set(next.input, id, value === '' && !end ? { state: 'missing' } : {
      ...(before.state === 'missing' ? { state: 'assumed', source: 'estimate', reference: 'User entry; verify on site or against the lens datasheet' } : before),
      ...(before.state === 'measured' ? { state: 'assumed', source: 'estimate', reference: `Edited number; reverify previous reference: ${before.reference}`.slice(0, 1000) } : {}),
      value: end ? { ...(range.state !== 'missing' ? range.value : { min: NaN, max: NaN }), [end]: value === '' ? NaN : Number(value) } : Number(value),
    });
    return next;
  });
  // A removed zone/route stays a visible stale reference (#135 missing question), never "None".
  const names = journeyLabels(plan), avZone = plan.zones.find(z => z.id === draft.zoneId), avRoute = plan.routes.find(r => r.id === draft.routeId);
  const numeric = (n: number | undefined) => n !== undefined && Number.isFinite(n) ? String(n) : '';
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="ghost" size="sm" className="shrink-0 justify-start border-b text-left h-auto whitespace-normal py-2">AV inspector · evidence and geometry</Button></DialogTrigger>
    <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto text-xs font-mono" data-testid="av-inspector" onCloseAutoFocus={e => { if (returnFocus.current?.isConnected) { e.preventDefault(); returnFocus.current.focus(); } returnFocus.current = null; }}>
    <DialogHeader><DialogTitle>AV inspector</DialogTitle><DialogDescription>Screen, lens and viewer · evidence and geometry</DialogDescription></DialogHeader>
    <div className="space-y-3 pt-2">
      {journey?.zoneId && <section aria-label="Journey AV context" className="border-b pb-2 space-y-2">
        <p>Selected journey zone: <strong>{names.zones.get(journey.zoneId)}</strong>{journey.stopId && ` · Stop ${plan.routes.find(r => r.id === journey.routeId)!.stopIds.indexOf(journey.stopId) + 1}`}.</p>
        <p>{draft.zoneId === journey.zoneId ? 'AV inputs below are associated with this zone.' : `AV inputs below belong to ${avZone ? names.zones.get(avZone.id) : draft.zoneId ? `a missing zone (${draft.zoneId}); its evidence is not moved to another zone` : 'no zone'}. Selecting a stop does not reassign or save AV evidence.`}</p>
        <Button size="sm" variant="outline" disabled={disabled || saving || (draft.zoneId === journey.zoneId && draft.routeId === journey.routeId)} onClick={() => setDraft({ ...draft, zoneId: journey.zoneId, routeId: journey.routeId })}>Use selected journey zone for AV</Button>
      </section>}
      <p className="text-muted-foreground">Inputs/projections: canonical metres, Y up, degrees. Result lengths follow scene display units. Assigned dimensions and centres are assumptions until supported by measurement. Viewer eye uses the selected position; no eye-height offset is added. No installation fit is certified.</p>
      <fieldset disabled={disabled || saving} className="space-y-2"><legend>AV source objects</legend>
        {roles.map(role => <div key={role} className="flex flex-wrap items-center gap-2">
          <label className="flex flex-wrap gap-2">{labels[role]} object <select aria-label={`${labels[role]} object`} className={field} value={draft[bindings[role]] ?? ''} onChange={e => select(role, e.target.value)}>
            <option value="">Missing</option>{scene.objects.map(o => <option key={o.id} value={o.id}>{o.name} · {o.provenance}</option>)}
          </select></label>
          <Button size="sm" variant="outline" disabled={selected.length !== 1} onClick={() => select(role, selected[0])}>Use selection as {labels[role]}</Button>
        </div>)}
        <label className="flex flex-wrap gap-2">Zone <select aria-label="AV zone" className={field} value={draft.zoneId ?? ''} onChange={e => { const id = e.target.value || null; setDraft({ ...draft, zoneId: id }); onJourneyZone?.(id, draft.routeId); }}><option value="">None</option>{draft.zoneId && !avZone && <option value={draft.zoneId} disabled>Missing zone · {draft.zoneId}</option>}{plan.zones.map(z => <option key={z.id} value={z.id}>{names.zones.get(z.id)}</option>)}</select></label>
        <label className="flex flex-wrap gap-2">Route <select aria-label="AV route" className={field} value={draft.routeId ?? ''} onChange={e => { const id = e.target.value || null; setDraft({ ...draft, routeId: id }); if (draft.zoneId) onJourneyZone?.(draft.zoneId, id); }}><option value="">None</option>{draft.routeId && !avRoute && <option value={draft.routeId} disabled>Missing route · {draft.routeId}</option>}{plan.routes.map(r => <option key={r.id} value={r.id}>{names.routes.get(r.id)}</option>)}</select></label>
        <div className="flex flex-wrap gap-2">
          <label>Lens minimum ratio <input aria-label="Lens minimum ratio" className={`${field} w-24`} type="number" step="any" disabled={!scene.objects.some(o => o.id === draft.lensObjectId)} value={numeric(draft.input.lensThrowRatio.state === 'missing' ? undefined : draft.input.lensThrowRatio.value.min)} onChange={e => number('lensThrowRatio', e.target.value, 'min')} /></label>
          <label>Lens maximum ratio <input aria-label="Lens maximum ratio" className={`${field} w-24`} type="number" step="any" disabled={!scene.objects.some(o => o.id === draft.lensObjectId)} value={numeric(draft.input.lensThrowRatio.state === 'missing' ? undefined : draft.input.lensThrowRatio.value.max)} onChange={e => number('lensThrowRatio', e.target.value, 'max')} /></label>
          <Button variant="ghost" size="sm" onClick={() => setDraft({ ...draft, input: { ...draft.input, lensThrowRatio: { state: 'missing' } } })}>Mark lens ratio missing</Button>
          <label>Ceiling height (m) <input aria-label="Ceiling height (m)" className={`${field} w-24`} type="number" step="any" value={numeric(draft.input.ceilingHeightM.state === 'missing' ? undefined : draft.input.ceilingHeightM.value)} onChange={e => number('ceilingHeightM', e.target.value)} /></label>
        </div>
        {(Object.keys(AV_INPUT_LABELS) as AvInputId[]).map(id => {
          const input = draft.input[id], actual = resolved?.[id] ?? input, title = AV_INPUT_LABELS[id].label;
          return <fieldset key={id} className="border p-2 space-y-1"><legend>{title} · {actual.state} · {AV_INPUT_LABELS[id].unit}</legend>
            <p className="break-all">{actual.state === 'missing' ? 'Missing input' : typeof actual.value === 'number' && AV_INPUT_LABELS[id].unit === 'm' ? formatLength(actual.value, 'metric', 3) : valueText(actual.value)}</p>
            {input.state !== 'missing' && actual.state !== 'missing' && <div className="flex flex-wrap gap-2">
              <label>Evidence <select className={field} aria-label={`${title} evidence`} value={actual.state} onChange={e => evidence(id, { state: e.target.value })}><option value="assumed">Assumed</option><option value="measured" disabled={actual.source === 'generated' || actual.source === 'estimate'}>Measured</option></select></label>
              <label>Source <select className={field} aria-label={`${title} source`} value={actual.source} disabled={actual.source === 'generated'} onChange={e => evidence(id, { source: e.target.value, ...(['generated', 'estimate'].includes(e.target.value) ? { state: 'assumed' } : {}) })}>{INPUT_SOURCES.map(source => <option key={source}>{source}</option>)}</select></label>
              <label className="min-w-0">Reference <input className={field} aria-label={`${title} reference`} maxLength={1000} value={input.reference} onChange={e => evidence(id, { reference: e.target.value })} /></label>
            </div>}
            {actual.state !== 'missing' && <p className="text-muted-foreground break-words">Resolved source: {actual.source} · {actual.reference}</p>}
          </fieldset>;
        })}
        <Button disabled={!dirty || !canonical || saving} onClick={() => { if (canonical && !disabled && !saving) {
          submission.current = { value: canonical, startedAt: Date.now(), waited: false };
          setSaving(true); setDraft(canonical); setError(''); onEdit([avOp(canonical)]);
        } }}>Save AV setup</Button>
        <Button variant="ghost" onClick={() => { setDraft(stored ?? emptyAv()); setError(''); }}>Discard AV changes</Button>
      </fieldset>
      <p role="status">{saving ? 'Saving AV setup…' : dirty ? 'AV changes are not saved' : 'AV setup saved'}</p>
      {(error || !parsed.success) && <p role="alert">{error || 'Enter finite positive dimensions and a valid ratio range with evidence references before saving or computing.'}</p>}
      {parsed.success && <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" aria-label="Linked AV views"><AvDiagram scene={scene} setup={parsed.data} selected={selected} onSelect={onSelect} elevation={false} /><AvDiagram scene={scene} setup={parsed.data} selected={selected} onSelect={onSelect} elevation /></div>}
      {report && <>
        <p>Evidence source: {saving || unsaved ? 'pending write' : report.source} · scene revision {report.revision}</p>
        <dl className="space-y-2" aria-label="AV results">{report.results.map(result => <div key={result.id} data-testid={`av-${result.id}`} className="border-b pb-1"><dt>{result.label} · {result.evidence}</dt><dd>{result.evidence === 'blocked' ? `Blocked: missing ${result.missing.map(id => AV_INPUT_LABELS[id].label).join(', ')}` : result.unit === 'm' && typeof result.value === 'number' ? formatLength(result.value, units, 3) : `${valueText(result.value)} ${result.unit}`}{result.notice && <p className="text-muted-foreground">{result.notice}</p>}</dd></div>)}</dl>
        <ul aria-label="Unresolved AV questions">{report.unresolved.map(question => <li key={question.input}>{question.question}</li>)}</ul>
        <p className="text-muted-foreground">{report.notice} Plan/elevation are orthographic projections, not visibility, brightness, lens compatibility or safety checks. Handoff retains source IDs, scene revision, metres/degrees and evidence references.</p>
      </>}
    </div>
    </DialogContent>
  </Dialog>;
}
