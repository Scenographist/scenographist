/**
 * Blockout mode (#7): plan and perspective over one scene and one selection,
 * a primitive tool strip, live dimensions while drawing, and a footer with
 * footprint area, tallest point, element count and the Structure locked switch.
 * Nothing here calls a model or spends credits.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import {
  blockoutKinds,
  blockoutSettings,
  type BlockoutKind,
  type Scene,
  type SceneOp,
} from "@shared/scene";
import {
  elementCount,
  footprintArea,
  primitiveDefaults,
  primitiveGroup,
  tallestPoint,
} from "@shared/blockout-geometry";
import { objectsToDress } from "@shared/dress";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Button } from "@/components/ui/button";
import { useWindowUnder } from "@/hooks/use-mobile";
import { Switch } from "@/components/ui/switch";
import { registerShortcut } from "@/lib/shortcuts";
import { formatArea, formatLength } from "@/lib/units";
import type { RefusedEdit } from "@/hooks/use-scene";
import { Viewport, type CameraPose, type PlanDraw, type ViewportExtras, type ViewportTool } from "./viewport";
import {useExperienceTools} from '@/components/experience/experience-tools';
import { hasNativeGeometry, NativeStarters } from "./native-starters";
import { AvInspector } from '@/components/experience/av-inspector';
import { experienceOf, reorderExperienceStops } from '@shared/lens/experience/saved';
import { avOf } from '@shared/lens/experience/av-scene';
import { cameraView } from '@shared/lens/film/optics';
import type { CameraParams } from '@shared/lens/film/schema';
import type { JourneyBeat, JourneyCue } from '@shared/lens/experience/journey-views';
import { JourneyRail } from '@/components/experience/journey-rail';
import { ExperienceHelp } from '@/components/experience/experience-help';
import { journeyLabels, journeyZoneAt, noJourneySelection, reconcileJourneySelection, selectJourneyStop, selectJourneyZone, type JourneySelection } from '@/components/experience/journey-selection';

const toolKeys: Record<BlockoutKind, string> = {
  wall: "shift+w",
  platform: "shift+p",
  stair: "shift+s",
  ramp: "shift+r",
  opening: "shift+o",
  column: "shift+c",
  volume: "shift+v",
  figure: "shift+f",
};

export function drawToOp(scene: Scene, draw: PlanDraw): SceneOp {
  const width = Math.abs(draw.x1 - draw.x0) || 0.5,
    depth = Math.abs(draw.z1 - draw.z0) || 0.3;
  const { size, params } = primitiveDefaults(draw.kind, width, depth);
  const count = scene.objects.filter((o) => o.kind === draw.kind).length + 1;
  const name = `${draw.kind[0].toUpperCase()}${draw.kind.slice(1)} ${count}`;
  return {
    type: "add",
    object: {
      id: `object-${crypto.randomUUID()}`,
      parentId: null,
      name,
      group: primitiveGroup(draw.kind),
      role: "",
      kind: draw.kind,
      params,
      position: {
        x: draw.kind === "figure" ? draw.x1 : (draw.x0 + draw.x1) / 2,
        y: size.height / 2,
        z: draw.kind === "figure" ? draw.z1 : (draw.z0 + draw.z1) / 2,
      },
      size,
      rotation: { x: 0, y: 0, z: 0 },
      status: "blockout",
      asset: null,
      material: null,
      notes: null,
      visible: true,
      locked: false,
    },
  };
}

/** The primitive a refused draw tried to add, when the refused batch is one add. */
export function rejectedPrimitive(refused: RefusedEdit | null | undefined) {
  const op = refused?.ops.length === 1 ? refused.ops[0] : undefined;
  return op?.type === "add" ? op.object : null;
}

/** A red outline where the refused primitive would have been. */
export function rejectedOutline(object: {
  position: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
}): ViewportExtras {
  return ({ world }) => {
    const geometry = new THREE.EdgesGeometry(
      new THREE.BoxGeometry(object.size.width, object.size.height, object.size.depth),
    );
    const outline = new THREE.LineSegments(
      geometry,
      new THREE.LineDashedMaterial({ color: 0xff6b6b, dashSize: 0.2, gapSize: 0.12 }),
    );
    outline.computeLineDistances();
    outline.position.set(object.position.x, object.position.y, object.position.z);
    outline.userData.rejected = true;
    world.add(outline);
    return () => {
      world.remove(outline);
      geometry.dispose();
    };
  };
}

const quickTools: BlockoutKind[] = ["platform", "wall", "volume"];
const emptyAction = "min-h-7 gap-1 px-1 text-[11px] [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11";

export function BlockoutWorkspace({
  scene,
  selected,
  tool,
  onSelect,
  onEdit,
  disabled,
  unsaved,
  unsavedReason,
  assetUrl,
  onDress,
  estimate,
  extras,
  refused,
  onDismissRefused,
  onNewScene,
  goTo,
  onCamera,
  view: sharedView,
  onView,
  onJourneyCue,
}: {
  scene: Scene;
  selected: string[];
  tool: ViewportTool;
  onSelect: (id: string, extend: boolean) => void;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
  /** A held edit is still on screen and is not a storage acknowledgement. */
  unsaved?: boolean;
  unsavedReason?: string | null;
  assetUrl: (key: string) => string;
  onDress: () => void;
  estimate?: ReactNode;
  /** Viewport overlays, e.g. the command rail's ghosts (#11). */
  extras?: ViewportExtras;
  /** The last edit the server refused; a refused draw shows "Not added". */
  refused?: RefusedEdit | null;
  onDismissRefused?: () => void;
  onNewScene?: () => void;
  /** Perspective camera to open at, and its reports: the camera carries over
   * between Guided and Advanced (#5). */
  goTo?: CameraPose & { key: string };
  onCamera?: (pose: CameraPose) => void;
  /** The one view shown where there is no room for both (#156). */
  view?: "plan" | "perspective";
  onView?: (view: "plan" | "perspective") => void;
  onJourneyCue?: (cue: JourneyCue) => void;
}) {
  const [drawKind, setDrawKind] = useState<BlockoutKind | null>(null);
  const [planDown, setPlanDown] = useState(false);
  const [journeyView, setJourneyView] = useState<'plan' | 'perspective'>('plan');
  const panelId = useId();
  // #156: below this width two canvases are slivers, so one shows at a time.
  const single = useWindowUnder("width", 1200);
  const ownView = useState<"plan" | "perspective">("plan");
  const view = sharedView ?? ownView[0], setView = onView ?? ownView[1];
  // A canvas that comes back opens at the camera it was left at, unless a
  // viewpoint was chosen meanwhile.
  const goToKey = goTo?.key;
  const shows3d = !single || view === "perspective";
  const left = useRef<{ pose: CameraPose; at?: string; scene: string }>();
  const reportCamera = (pose: CameraPose) => { left.current = { pose, at: goToKey, scene: scene.id }; onCamera?.(pose); };
  // Settled when the canvas appears: a camera reported later must not move it.
  const openAt = useMemo(() => {
    const last = left.current;
    return last && last.scene === scene.id && last.at === goToKey ? { ...last.pose, key: goToKey ?? "kept" } : goTo;
  }, [shows3d, scene.id, goToKey]);
  const seenGoTo = useRef(goToKey);
  useEffect(() => {
    if (seenGoTo.current === goToKey) return;
    seenGoTo.current = goToKey;
    if (goToKey && !goToKey.startsWith("layout-")) setView("perspective");
  }, [goToKey]);
  const objectToolsDetails = useRef<HTMLDetailsElement>(null);
  const plan = experienceOf(scene);
  const [journey, setJourney] = useState<JourneySelection>(noJourneySelection);
  const [avRequest, setAvRequest] = useState<{ key: number; returnFocus: HTMLElement | null }>();
  const selectedJourney = plan ? reconcileJourneySelection(plan, journey) : noJourneySelection;
  const experience=useExperienceTools(scene,disabled, selectedJourney);
  useEffect(() => { setJourney(noJourneySelection); setJourneyView('plan'); setAvRequest(undefined); }, [scene.id]);
  const selectedRoute = plan?.routes.find(route => route.id === selectedJourney.routeId);
  const beat = selectedRoute?.beats?.find(beat => beat.stopId === selectedJourney.stopId);
  const camera = beat?.cameraId ? scene.objects.find(object => object.id === beat.cameraId && object.kind === 'camera') : undefined;
  const isDrawing = Boolean(drawKind || experience.drawing);
  const inPlan = journeyView === 'plan' || isDrawing;
  const visitView = !inPlan && camera ? cameraView(camera, camera.params as CameraParams, camera.name || camera.id) : null;
  const chooseZone = (id: string | null, routeId = selectedJourney.routeId) => { if (plan) setJourney(selectJourneyZone(plan, selectedJourney, id, routeId)); };
  const selectObject = (id: string, extend: boolean) => {
    onSelect(id, extend);
    const av = avOf(scene);
    const zone = plan?.zones.find(z => z.objectIds.includes(id))?.id ?? (av && [av.screenObjectId, av.lensObjectId, av.viewerObjectId].includes(id) ? av.zoneId : null);
    if (zone) chooseZone(zone);
  };
  const moveStop = (stopId: string, delta: number) => {
    const route = plan?.routes.find(r => r.stopIds.includes(stopId)); if (!route || !plan || experience.blocked) return;
    const order = [...route.stopIds], i = order.indexOf(stopId), to = i + delta;
    if (to < 0 || to >= order.length) return;
    [order[i], order[to]] = [order[to], order[i]];
    setJourney(selectJourneyStop(plan, stopId));
    void experience.save(reorderExperienceStops(plan, route.id, order));
  };
  const saveBeat = async (beat: JourneyBeat) => {
    if (!plan || experience.blocked) return;
    const next = structuredClone(plan);
    const route = next.routes.find(candidate => candidate.stopIds.includes(beat.stopId));
    if (!route) return;
    route.beats = [...(route.beats ?? []).filter(existing => existing.stopId !== beat.stopId), beat];
    await experience.save(next);
  };
  const viewNow = useRef(view);
  viewNow.current = view;
  // Like the 3D button: not while drawing, which leaving the plan would discard.
  const drawingNow = useRef(false);
  drawingNow.current = !!drawKind || experience.drawing;
  useEffect(() => {
    if (!single || plan) return; // a scene with an experience plan shows no Plan / 3D switch
    return registerShortcut({ id: "blockout-view", label: "Blockout: switch Plan / 3D", key: "shift+x", enabled: () => !drawingNow.current,
      run: () => setView(viewNow.current === "plan" ? "perspective" : "plan") });
  }, [single, !!plan, setView]);
  useEffect(() => { if (drawKind) setView("plan"); }, [drawKind]); // drawing happens in the plan
  useEffect(() => { if (drawKind && objectToolsDetails.current) objectToolsDetails.current.open = true; }, [drawKind, !!plan]);
  const cancelPlanning=useRef(experience.cancelDrawing);cancelPlanning.current=experience.cancelDrawing;
  useEffect(()=>{if(experience.drawing){setDrawKind(null);setView("plan");}},[experience.drawing]);
  const settings = blockoutSettings(scene);
  const rejected = rejectedPrimitive(refused);
  const planExtras = useMemo<ViewportExtras | undefined>(() => {
    if (!rejected) return extras;
    const outline = rejectedOutline(rejected);
    if (!extras) return outline;
    return (context) => {
      const a = extras(context),
        b = outline(context);
      return () => {
        a?.();
        b?.();
      };
    };
    // Keyed by the refused edit, so a re-render does not rebuild the viewport.
  }, [extras, rejected?.id, refused?.time]);
  useEffect(() => {
    const off = [
      ...blockoutKinds.map((kind) =>
        registerShortcut({
          id: `blockout-tool-${kind}`,
          label: `Blockout: draw ${kind}`,
          key: toolKeys[kind],
          run: () => {cancelPlanning.current();setDrawKind((k) => (k === kind ? null : kind));},
        }),
      ),
      registerShortcut({ id: "blockout-object-tools", label: "Blockout: open object drawing tools", key: "", enabled: () => !!objectToolsDetails.current,
        run: () => { if (objectToolsDetails.current) { objectToolsDetails.current.open = true; requestAnimationFrame(() => objectToolsDetails.current?.querySelector('button')?.focus()); } } }),
      registerShortcut({
        id: "blockout-tool-none",
        label: "Blockout: stop drawing",
        key: "escape",
        run: () => {cancelPlanning.current();setDrawKind(null);},
      }),
    ];
    return () => off.forEach((fn) => fn());
  }, []);
  const toDress = objectsToDress(scene).length;
  const shared = {
    scene,
    selected,
    onSelect: selectObject,
    onEdit,
    disabled,
    assetUrl,
    transformLocked: settings.structureLocked,
    extras: planExtras,
    planZoom: "keys" as const,
  };
  const objectTools = (
        <div
          role="toolbar"
          aria-orientation="vertical"
          aria-label="Blockout tools"
          className="flex min-h-0 min-w-0 flex-col gap-1 overflow-y-auto border-r p-1 max-sm:flex-row max-sm:overflow-x-auto max-sm:border-b max-sm:border-r-0 max-sm:[&>*]:shrink-0"
        >
          {blockoutKinds.map((kind) => (
            <Button
              key={kind}
              size="sm"
              variant={drawKind === kind ? "secondary" : "ghost"}
              aria-pressed={drawKind === kind}
              disabled={disabled||experience.drawing}
              className="justify-start capitalize text-xs"
              onClick={() => setDrawKind((k) => (k === kind ? null : kind))}
            >
              {kind}
              <kbd className="ml-auto pl-2 text-[10px]">
                ⇧{toolKeys[kind].slice(-1).toUpperCase()}
              </kbd>
            </Button>
          ))}
          <NativeStarters scene={scene} disabled={disabled || experience.drawing} onEdit={onEdit} refused={refused} />
          {drawKind && (
            // #137: a keyboard route to the pointer drag. It places the tool's
            // default size at the plan centre and selects it for the inspector.
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              className="justify-start text-xs mt-1"
              onClick={() => {
                const op = drawToOp(scene, { kind: drawKind, x0: 0, z0: 0, x1: 0, z1: 0 });
                onDismissRefused?.();
                onEdit([op]);
                if (op.type === "add") onSelect(op.object.id, false);
              }}
            >
              Place {drawKind}
            </Button>
          )}
        </div>
  );
  const viewSwitch = (
    <div role="group" aria-label="Scene view" className="flex shrink-0 gap-1 border-b border-r p-1 max-sm:border-r-0">
      {([["plan", "Plan"], ["perspective", "3D"]] as const).map(([value, label]) => (
        <Button key={value} size="sm" aria-keyshortcuts="Shift+X" className="flex-1 text-xs" variant={view === value ? "secondary" : "ghost"} aria-pressed={view === value}
          disabled={value === "perspective" && (!!drawKind || experience.drawing)} onClick={() => setView(value)}>
          {label}
        </Button>
      ))}
    </div>
  );
  // The plan's north arrow takes a corner: the empty card's title row ends
  // before it, and its tools start below it.
  const northArrow = scene.discipline === "architecture";
  const empty = elementCount(scene.objects) === 0 && !hasNativeGeometry(scene);
  return (
    // Always scrolls: content taller than this box (a wrapped footer at narrow
    // widths, the experience panel) must not spill under the command rail,
    // which floats over the padding the studio keeps below this area.
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Closed, the planning and help disclosures share one row wherever both
          summaries fit, so help takes no height from the Plan view (at 1280×800
          the view has only a few dozen px, and a second row left it none: #368).
          An open disclosure takes the full width; a narrow column wraps them. */}
      <div className="flex shrink-0 flex-wrap [&>details]:min-w-0 [&>details]:grow [&>details[open]]:basis-full">
        {experience.panel}
        <ExperienceHelp plan={plan} zoneId={selectedJourney.zoneId} stopId={selectedJourney.stopId} avSaved={!!avOf(scene)} canEdit />
      </div>
      <AvInspector scene={scene} selected={selected} onSelect={id => selectObject(id, false)} onEdit={onEdit} disabled={disabled} unsaved={unsaved} unsavedReason={unsavedReason} refused={refused} journey={plan ? selectedJourney : undefined} onJourneyZone={chooseZone} requestOpen={avRequest} />
      <div className={`flex ${experience.active ? 'flex-none min-h-[360px] lg:flex-1' : `min-h-52 flex-1 max-sm:flex-col max-sm:min-h-[19rem] ${empty ? 'sm:[@media(pointer:coarse)]:min-h-56' : ''}`}`}>
        {!plan && (single ? <div className="flex min-h-0 flex-col max-sm:flex-row max-sm:items-stretch">{viewSwitch}{objectTools}</div> : objectTools)}
        {plan ? <div className="flex min-w-0 flex-1 flex-col lg:flex-row" data-testid="experience-workspace" role="region" aria-label="Experience plan workspace">
          <div className="flex min-w-0 flex-1 flex-col lg:order-last">
            <div className="flex min-w-0 items-center gap-1 border-b">
            <p role="status" data-testid="journey-selection" className="line-clamp-2 min-w-0 flex-1 break-words px-3 text-xs font-mono">
              {drawKind && `Drawing ${drawKind} · Escape returns to zone selection. `}
              {selectedJourney.stopId && selectedRoute ? `Stop ${selectedRoute.stopIds.indexOf(selectedJourney.stopId) + 1} · ` : ''}
              {selectedJourney.zoneId ? `${journeyLabels(plan).zones.get(selectedJourney.zoneId)} selected${inPlan ? ' · dashed outline and diagonals' : ''}` : selectedJourney.segmentId ? `Selected segment ${selectedJourney.segmentId} · no stop selected` : `${inPlan ? 'Plan' : '3D'} · select a zone or a numbered stop`}
            </p>
            <div role="group" aria-label="Journey view" className="flex shrink-0 gap-1 p-1">
              <Button type="button" size="sm" variant={inPlan ? 'secondary' : 'ghost'} aria-pressed={inPlan} onClick={() => setJourneyView('plan')}>Plan</Button>
              <Button type="button" size="sm" variant={inPlan ? 'ghost' : 'secondary'} aria-pressed={!inPlan} disabled={isDrawing} onClick={() => setJourneyView('perspective')}>3D</Button>
            </div>
            </div>
            <div className="relative min-h-[300px] flex-1">
              <Viewport {...shared} key={inPlan ? 'plan' : visitView ? 'camera' : 'orbit'} view={inPlan ? 'plan' : 'perspective'}
                viewOverride={visitView} goTo={!inPlan && !visitView ? goTo : undefined} onCamera={!inPlan && !visitView ? onCamera : undefined}
                tool={isDrawing ? 'select' : tool} transformLocked={settings.structureLocked || experience.drawing} onPlanPoint={experience.onPlanPoint}
                onPlanSelect={point => { const zone = journeyZoneAt(plan, point, selectedJourney.zoneId); if (zone) chooseZone(zone); }} drawKind={drawKind}
                onDraw={draw => { onDismissRefused?.(); onEdit([drawToOp(scene, draw)]); }} />
            </div>
          </div>
          <JourneyRail plan={plan} scene={scene} onBeat={saveBeat} onCue={onJourneyCue} selection={selectedJourney} onStop={id => setJourney(selectJourneyStop(plan, id))} onZone={chooseZone}
            onRoute={id => setJourney({ ...noJourneySelection, routeId: id })}
            onSegment={(routeId, segmentId) => setJourney({ ...noJourneySelection, routeId, segmentId })}
            onMove={moveStop} onInspect={returnFocus => setAvRequest(r => ({ key: (r?.key ?? 0) + 1, returnFocus }))}
            busy={experience.busy} blocked={experience.blocked} status={experience.status} error={experience.error} undo={experience.undo} redo={experience.redo} />
        </div> : <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1">
          {(!single || view === "plan") && <ResizablePanel id={`${panelId}-plan`} order={1} defaultSize={50} minSize={20}>
            <div className="relative h-full">
            <Viewport
              {...shared}
              view="plan"
              tool={drawKind||experience.drawing ? "select" : tool}
              transformLocked={settings.structureLocked||experience.drawing}
              onPlanPoint={experience.onPlanPoint}
              onUnavailable={setPlanDown}
              drawKind={drawKind}
              onDraw={(draw) => {
                onDismissRefused?.();
                onEdit([drawToOp(scene, draw)]);
              }}
            />
            {/* Over the top of the plan only: the grid, the scale bar and the
                other readouts stay in view. A refused draw or a lost canvas has
                this place first; the tool strip still offers every tool. */}
            {empty && !drawKind && !experience.active && !(rejected && refused) && !planDown && (
              <div className="pointer-events-none absolute inset-x-1 top-1 [container-type:inline-size]">
                <div data-testid="blockout-empty" className="w-fit max-w-full font-mono text-[11px] [&>*]:pointer-events-auto">
                  <div className={`flex items-center justify-between gap-2 rounded-t-[4px] border bg-background/90 px-1 py-0.5 ${northArrow ? "min-h-14 max-w-[calc(100cqw-2.75rem)]" : ""}`}>
                    <h3 className="font-serif text-base leading-tight">Nothing drawn yet</h3>
                    {onNewScene && (
                      <Button size="sm" variant="ghost" className={`shrink-0 ${emptyAction}`} onClick={onNewScene}>
                        New scene…
                      </Button>
                    )}
                  </div>
                  <div className="-mt-px space-y-1 rounded-b-[4px] border bg-background/90 px-1 py-1">
                    <p className="text-muted-foreground">Grey, true scale, 0 credits.</p>
                    <div className="flex flex-wrap gap-1">
                      {quickTools.map((kind) => (
                        <Button
                          key={kind}
                          size="sm"
                          variant="outline"
                          className={`capitalize ${emptyAction}`}
                          aria-keyshortcuts={`Shift+${toolKeys[kind].slice(-1).toUpperCase()}`}
                          disabled={disabled}
                          onClick={() => setDrawKind(kind)}
                        >
                          {kind}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
            {rejected && refused && (
              <div
                role="alert"
                className="absolute left-3 right-3 top-3 z-10 space-y-1 border border-destructive/60 bg-background/95 p-3 text-xs font-mono rounded-[4px]"
              >
                <p className="text-destructive">Not added · {refused.message}</p>
                <p className="text-muted-foreground">
                  <span className="capitalize">{rejected.kind}</span>{" "}
                  {formatLength(rejected.size.width)} ×{" "}
                  {formatLength(rejected.size.depth)} at{" "}
                  {formatLength(rejected.position.x)},{" "}
                  {formatLength(rejected.position.z)} · outlined in the plan
                </p>
                <Button size="sm" variant="ghost" onClick={onDismissRefused}>
                  Dismiss
                </Button>
              </div>
            )}
            </div>
          </ResizablePanel>}
          {!single && <ResizableHandle withHandle aria-label="Resize plan and perspective" />}
          {shows3d && <ResizablePanel id={`${panelId}-perspective`} order={2} defaultSize={50} minSize={20}>
            <Viewport {...shared} tool={tool} goTo={openAt} onCamera={reportCamera} />
          </ResizablePanel>}
        </ResizablePanelGroup>}
      </div>
      {plan && <details ref={objectToolsDetails} className="shrink-0 border-t px-3 py-2 text-xs font-mono">
        <summary className="cursor-pointer focus-visible:outline focus-visible:outline-2">Object drawing tools{drawKind && ` · ${drawKind}`}</summary>
        <div className="max-h-64 overflow-y-auto">{objectTools}</div>
      </details>}
      <BlockoutFooter
        scene={scene}
        disabled={disabled}
        onEdit={onEdit}
        toDress={toDress}
        onDress={onDress}
        estimate={estimate}
      />
    </div>
  );
}

export function BlockoutFooter({
  scene,
  disabled,
  onEdit,
  toDress,
  onDress,
  estimate,
}: {
  scene: Scene;
  disabled: boolean;
  onEdit: (ops: SceneOp[]) => void;
  toDress: number;
  onDress: () => void;
  estimate?: ReactNode;
}) {
  const settings = blockoutSettings(scene);
  return (
    <footer
      aria-label="Blockout summary"
      className="flex shrink-0 flex-wrap items-center gap-4 border-t px-3 py-2 text-xs font-mono"
    >
      <span>
        Footprint{" "}
        <strong>{formatArea(footprintArea(scene.objects))}</strong>
      </span>
      <span>
        Tallest <strong>{formatLength(tallestPoint(scene.objects))}</strong>
      </span>
      <span>
        <strong>{elementCount(scene.objects)}</strong>{" "}
        {elementCount(scene.objects) === 1 ? "element" : "elements"}
      </span>
      <label className="flex items-center gap-2">
        <Switch
          aria-label="Structure locked"
          checked={settings.structureLocked}
          disabled={disabled}
          onCheckedChange={(structureLocked) =>
            onEdit([
              {
                type: "set scene setting",
                key: "blockout",
                value: { ...settings, structureLocked },
              },
            ])
          }
        />
        Structure locked
      </label>
      {settings.structureLocked && (
        <span className="text-muted-foreground">
          Position and size are fixed; surface and detail can still change.
        </span>
      )}
      <span className="ml-auto flex items-center gap-3">
        <span role="status">
          {toDress} {toDress === 1 ? "object" : "objects"} to generate
          {estimate}
        </span>
        <Button size="sm" onClick={onDress} disabled={!toDress}>
          Dress this blockout
        </Button>
      </span>
    </footer>
  );
}
