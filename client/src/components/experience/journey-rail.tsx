import { useId, useLayoutEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, Check } from 'lucide-react';
import type { SavedExperiencePlan } from '@shared/lens/experience/saved';
import { routeVenueViolations } from '@shared/lens/experience/saved';
import { Button } from '@/components/ui/button';
import { useShortcut } from '@/lib/shortcuts';
import type { JourneySelection } from './journey-selection';

export function JourneyRail({ plan, selection, onStop, onZone, onRoute, onSegment, onMove, onInspect, busy, blocked, status, error, undo, redo }: {
  plan: SavedExperiencePlan; selection: JourneySelection;
  onStop: (id: string) => void; onZone: (id: string) => void; onRoute: (id: string) => void;
  onSegment: (routeId: string, segmentId: string) => void; onMove: (stopId: string, delta: number) => void;
  onInspect: (target: HTMLElement | null) => void; busy: boolean; blocked: boolean; status: string; error: string;
  undo?: () => void; redo?: () => void;
}) {
  const title = useId(), hint = useId(), root = useRef<HTMLElement>(null);
  const route = plan.routes.find(r => r.id === selection.routeId) ?? plan.routes[0];
  const index = route?.stopIds.indexOf(selection.stopId ?? '') ?? -1;
  const focusedStop = useRef<string | null>(null), order = route?.stopIds.join('\0') ?? '';
  useLayoutEffect(() => {
    const target = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-journey-stop]') ?? []).find(button => button.dataset.journeyStop === focusedStop.current);
    if (!target) focusedStop.current = null;
    // React may move this same DOM row on reorder/undo. Native Chromium loses
    // focus when a focused node moves; do not steal it from another control.
    else if (document.activeElement === document.body) target.focus();
  }, [order]);
  const move = (delta: number) => { if (selection.stopId && !blocked && index + delta >= 0 && index + delta < (route?.stopIds.length ?? 0)) { focusedStop.current = selection.stopId; onMove(selection.stopId, delta); } };
  const focusStop = (at: number) => {
    const id = route?.stopIds[at]; if (!id) return;
    onStop(id); root.current?.querySelectorAll<HTMLButtonElement>('[data-journey-stop]')[at]?.focus();
  };
  useShortcut({ id: 'studio-journey-next', group: 'Journey', label: 'Journey: select next stop', key: '', enabled: () => !!route?.stopIds.length, run: () => requestAnimationFrame(() => focusStop(Math.min(index + 1, route!.stopIds.length - 1))) });
  useShortcut({ id: 'studio-journey-previous', group: 'Journey', label: 'Journey: select previous stop', key: '', enabled: () => !!route?.stopIds.length, run: () => requestAnimationFrame(() => focusStop(Math.max(index - 1, 0))) });
  useShortcut({ id: 'studio-journey-earlier', group: 'Journey', label: 'Journey: move selected stop earlier', key: '', enabled: () => !blocked && index > 0, run: () => move(-1) });
  useShortcut({ id: 'studio-journey-later', group: 'Journey', label: 'Journey: move selected stop later', key: '', enabled: () => !blocked && index >= 0 && index < (route?.stopIds.length ?? 0) - 1, run: () => move(1) });
  useShortcut({ id: 'studio-journey-undo', group: 'Journey', label: 'Journey: undo planning edit', key: '', enabled: () => !!undo, run: () => undo?.() });
  useShortcut({ id: 'studio-journey-redo', group: 'Journey', label: 'Journey: redo planning edit', key: '', enabled: () => !!redo, run: () => redo?.() });
  useShortcut({ id: 'studio-journey-inspect', group: 'Journey', label: 'Journey: inspect selected zone AV', key: '', enabled: () => !!selection.zoneId, run: () => onInspect(document.activeElement as HTMLElement) });
  return <section ref={root} aria-labelledby={title} data-testid="journey-rail" className="min-w-0 shrink-0 border-b bg-card p-3 text-xs font-mono lg:w-60 lg:border-b-0 lg:border-r lg:overflow-y-auto">
    <h2 id={title} className="font-serif text-xl">Visitor journey</h2>
    <label className="mt-2 flex flex-wrap items-center gap-2">Route
      <select aria-label="Journey route" className="min-w-0 max-w-full rounded border bg-background p-1" value={route?.id ?? ''} onChange={e => onRoute(e.target.value)}>
        {!route && <option value="">No routes</option>}{plan.routes.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
    </label>
    <p id={hint} className="my-2 text-muted-foreground">Arrows select stops. Alt + Up/Down moves a stop. Undo/Redo restores planning edits.</p>
    <ol aria-label="Numbered journey stops" aria-describedby={hint} className="max-h-48 overflow-y-auto lg:max-h-none space-y-1">
      {route?.stopIds.map((id, i) => {
        const zone = plan.zones.find(z => z.id === route.zoneIds[i]), active = selection.stopId === id;
        return <li key={id} data-stop-id={id} className={`rounded border p-1 ${active ? 'border-current bg-primary/10' : 'border-transparent'}`}>
          <Button variant="ghost" size="sm" data-journey-stop={id} aria-roledescription="sortable" aria-describedby={hint} aria-pressed={active} onFocus={() => { focusedStop.current = id; }} onBlur={e => { if (e.relatedTarget) focusedStop.current = null; }} className="h-auto min-h-9 w-full justify-start whitespace-normal text-left" onClick={() => onStop(id)} onKeyDown={e => {
            // Native sortable-widget keys stay local; app commands use the shared registry.
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); (e.shiftKey ? redo : undo)?.(); return; }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); if (e.altKey) { onStop(id); if (!blocked && i + (e.key === 'ArrowUp' ? -1 : 1) >= 0 && i + (e.key === 'ArrowUp' ? -1 : 1) < route.stopIds.length) onMove(id, e.key === 'ArrowUp' ? -1 : 1); } else focusStop(Math.max(0, Math.min(route.stopIds.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1)))); }
            if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); e.stopPropagation(); focusStop(e.key === 'Home' ? 0 : route.stopIds.length - 1); }
          }}><span className="mr-2 tabular-nums">{i + 1}.</span><span>{zone?.name ?? 'Missing zone'}{active && <span className="block text-[11px]">Selected</span>}</span>{active && <Check aria-hidden="true" className="ml-auto h-3 w-3 shrink-0" />}</Button>
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" aria-label={`Move stop ${i + 1} earlier`} disabled={blocked || i === 0} onClick={() => onMove(id, -1)}><ArrowUp aria-hidden="true" className="h-3 w-3" /></Button>
            <Button size="sm" variant="ghost" aria-label={`Move stop ${i + 1} later`} disabled={blocked || i === route.stopIds.length - 1} onClick={() => onMove(id, 1)}><ArrowDown aria-hidden="true" className="h-3 w-3" /></Button>
          </div>
        </li>;
      })}
    </ol>
    {!route?.stopIds.length && <p className="py-2">No journey stops yet. Open Experience / Exhibition planning to draw a zone and route, then append zones to the route.</p>}
    <div className="mt-2 flex flex-wrap gap-1"><Button variant="outline" size="sm" disabled={!undo} onClick={undo}>Undo journey edit</Button><Button variant="outline" size="sm" disabled={!redo} onClick={redo}>Redo journey edit</Button></div>
    <p role="status" className="mt-2" data-testid="journey-save-status">{busy ? 'Saving planning edit…' : status}</p>
    {error && <p role="alert">{error}</p>}
    <details className="mt-3"><summary className="cursor-pointer">Zones and venue checks</summary>
      <ul aria-label="Journey zones" className="mt-2 space-y-1">{plan.zones.map(z => <li key={z.id}><Button variant="ghost" size="sm" className="h-auto min-h-9 whitespace-normal text-left" aria-pressed={selection.zoneId === z.id} onClick={() => onZone(z.id)}>{z.name}{selection.zoneId === z.id && ' · Selected zone'}</Button></li>)}</ul>
      {selection.zoneId && !selection.stopId && <p role="status">Selected zone has no visit on a route.</p>}
      {routeVenueViolations(plan).map(v => <Button key={`${v.routeId}-${v.segmentId}`} variant="ghost" size="sm" className="h-auto min-h-9 w-full whitespace-normal text-left justify-start" aria-pressed={selection.segmentId === v.segmentId && selection.routeId === v.routeId} onClick={() => onSegment(v.routeId, v.segmentId!)}>Outside venue: {plan.routes.find(r => r.id === v.routeId)?.name}, segment {v.segmentId}. {selection.segmentId === v.segmentId && 'Selected segment.'}</Button>)}
    </details>
    <Button variant="outline" size="sm" className="mt-3 h-auto min-h-9 w-full whitespace-normal" disabled={!selection.zoneId} onClick={e => onInspect(e.currentTarget)}>Inspect selected zone AV</Button>
  </section>;
}
