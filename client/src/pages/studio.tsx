import { useIsMobile } from "@/hooks/use-mobile";
import { useCallback, useEffect, useState } from "react";
import { Link, useRoute } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useScene } from "@/hooks/use-scene";
import { Button } from "@/components/ui/button";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";
import { Outliner } from "@/components/studio/outliner";
import { Inspector } from "@/components/studio/inspector";
import { Viewport, type ViewportTool } from "@/components/studio/viewport";
import { modePanels, type StudioMode } from "@/components/studio/mode-panels";
import { StudioConsole } from "@/components/studio/console";
import { StudioOutputs, type OutputRow } from "@/components/studio/outputs";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { registerFromImagePanel } from "@/components/studio/from-image";
import { MaterialPalette } from "@/components/studio/material-palette";
import { ExplodeSlider } from "@/components/studio/part-view";
import { ShareSheet, useShareShortcut } from "@/components/review/share-sheet";
import { ExportDialog } from "@/components/export/ExportDialog";
import { BuildSheet } from "@/components/build-sheet/BuildSheet";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useShortcut } from "@/lib/shortcuts";
import type { Scene } from "@shared/scene";
import type { Project } from "@shared/schema";
// #22: the From image entry point lives in Blockout mode.
registerFromImagePanel();
const modes: StudioMode[] = ["Blockout", "Dress", "Light", "Shoot"];
const tools: ViewportTool[] = ["select", "move", "rotate", "scale", "measure"];
const resolveAsset = (key: string) =>
  `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}`;
export default function Studio() {
  const [, params] = useRoute("/studio/:id"),
    id = params?.id;
  const query = useScene(id),
    client = useQueryClient();
  const mobile = useIsMobile(),
    [mobilePanel, setMobilePanel] = useState("Viewport");
  const [selected, setSelected] = useState<string[]>([]),
    [mode, setMode] = useState<StudioMode>("Blockout"),
    [tool, setTool] = useState<ViewportTool>("select"),
    [dock, setDock] = useState("Scene"),
    [dockOpen, setDockOpen] = useState(true),
    [projectId, setProjectId] = useState(""),
    [isolated, setIsolated] = useState<string | null>(null),
    [hovered, setHovered] = useState<string | null>(null),
    [explode, setExplode] = useState(0),
    [shareOpen, setShareOpen] = useState(false),
    [exportOpen, setExportOpen] = useState(false),
    [buildSheetFor, setBuildSheetFor] = useState<string | null>(null);
  const openShare = useCallback(() => setShareOpen(true), []);
  const openExport = useCallback(() => setExportOpen(true), []);
  useShareShortcut(openShare);
  useShortcut({
    id: "studio-export",
    label: "Export handoff package",
    key: "mod+shift+e",
    run: openExport,
  });
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  useEffect(() => {
    if (!projectId && projects.data?.length) setProjectId(projects.data[0].id);
  }, [projects.data, projectId]);
  const scenes = useQuery<Scene[]>({
    queryKey: ["/api/projects", projectId, "scenes"],
    enabled: !!projectId && !id,
    staleTime: 0,
  });
  const jobs = useQuery<OutputRow[]>({
    queryKey: ["/api/generate/jobs"],
    enabled: dockOpen && dock === "Outputs",
  });
  const scene = query.data;
  useEffect(() => {
    setSelected([]);
    setIsolated(null);
    setHovered(null);
    setExplode(0);
  }, [id]);
  useEffect(() => {
    if (scene)
      void client.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey[0] === "string" &&
          q.queryKey[0].startsWith(`/api/scenes/${scene.id}/ops?`),
      });
  }, [scene?.revision, scene?.id, client]);
  const choose = useCallback(
    (objectId: string, extend: boolean) =>
      setSelected((ids) =>
        extend
          ? ids.includes(objectId)
            ? ids.filter((id) => id !== objectId)
            : [...ids, objectId]
          : [objectId],
      ),
    [],
  );
  useEffect(() => {
    const unregister = [
      ...["Outliner", "Inspector", "Viewport"].map((name, i) =>
        registerShortcut({
          id: `studio-panel-${name}`,
          label: `Studio panel: ${name}`,
          key: ["o", "i", "v"][i],
          run: () => setMobilePanel(name),
        }),
      ),
      ...modes.map((value, i) =>
        registerShortcut({
          id: `studio-mode-${value}`,
          label: `Studio: ${value}`,
          key: String(i + 1),
          run: () => setMode(value),
        }),
      ),
      ...tools.map((value, i) =>
        registerShortcut({
          id: `studio-tool-${value}`,
          label: `Studio: ${value}`,
          key: ["q", "w", "e", "r", "m"][i],
          run: () => setTool(value),
        }),
      ),
      registerShortcut({
        id: "studio-new-scene",
        label: "New scene",
        key: "n",
        run: () => openNewScene({ projectId: scene?.projectId ?? projectId }),
      }),
      registerShortcut({
        id: "studio-dock",
        label: "Toggle Studio dock",
        key: "`",
        run: () => setDockOpen((v) => !v),
      }),
    ];
    return () => unregister.forEach((fn) => fn());
  }, [scene?.projectId, projectId]);
  const header = (
    <header className="flex items-center justify-between border-b p-3 gap-3">
      <div>
        <h1 className="text-sm font-mono">{scene?.title ?? "Studio"}</h1>
        {scene && (
          <p className="text-[11px] text-muted-foreground font-mono">
            {scene.discipline} · {formatLength(scene.bounds.width)} ×{" "}
            {formatLength(scene.bounds.depth)} ×{" "}
            {formatLength(scene.bounds.height)} · revision {scene.revision}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {id && scene && (
          <>
            <Button size="sm" variant="outline" onClick={openShare}>
              Share
            </Button>
            <Button size="sm" variant="outline" onClick={openExport}>
              Export
            </Button>
          </>
        )}
        <Button
          size="sm"
          onClick={() =>
            openNewScene({ projectId: scene?.projectId ?? projectId })
          }
        >
          + New scene <kbd className="ml-2">N</kbd>
        </Button>
      </div>
    </header>
  );
  if (!id)
    return (
      <div className="flex-1 overflow-auto">
        {header}
        <div className="p-6 space-y-5">
          <label className="text-xs font-mono">
            Project
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="border bg-background p-2 ml-3"
            >
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          {projects.isLoading || scenes.isLoading ? (
            <p role="status">Loading scenes…</p>
          ) : projects.error || scenes.error ? (
            <p role="alert">
              {projects.error?.message ?? scenes.error?.message}
            </p>
          ) : scenes.data?.length ? (
            <div className="grid md:grid-cols-3 gap-4">
              {scenes.data.map((s) => (
                <Link href={`/studio/${s.id}`} key={s.id}>
                  <article className="border p-5 hover:border-primary">
                    <h2 className="font-serif text-xl mb-3">{s.title}</h2>
                    <p className="text-xs font-mono text-muted-foreground">
                      {s.discipline} · {s.objects.length} objects ·{" "}
                      {formatLength(s.bounds.width)} ×{" "}
                      {formatLength(s.bounds.depth)}
                    </p>
                  </article>
                </Link>
              ))}
            </div>
          ) : (
            <div className="border p-10 text-center space-y-3">
              <h2 className="font-serif text-2xl">No scenes yet</h2>
              <p className="text-muted-foreground text-sm">
                Create an empty scene or break down a brief into measured
                objects.
              </p>
              {!projects.data?.length && (
                <Link href="/projects/new" className="underline">
                  Create a project first
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    );
  if (query.isLoading)
    return (
      <div className="p-8" role="status">
        Loading scene…
      </div>
    );
  if (query.error || !scene)
    return (
      <div className="p-8 space-y-4" role="alert">
        <p>{query.error?.message ?? "Scene not found"}</p>
        <Button onClick={() => void query.refetch()}>Retry</Button>
        <Link href="/studio">All scenes</Link>
      </div>
    );
  const panels = modePanels(mode, scene.discipline);
  return (
    <div className="flex flex-col flex-1 min-h-0 font-mono">
      {header}
      <div className="flex flex-wrap items-center gap-1 border-b p-2">
        {modes.map((m, i) => (
          <Button
            key={m}
            size="sm"
            variant={mode === m ? "default" : "ghost"}
            onClick={() => setMode(m)}
          >
            {m} <kbd className="ml-2 text-[10px]">{i + 1}</kbd>
          </Button>
        ))}
        <span className="mx-2 border-l h-5" />
        {tools.map((t, i) => (
          <Button
            size="sm"
            key={t}
            variant={tool === t ? "secondary" : "ghost"}
            onClick={() => setTool(t)}
            className="capitalize"
          >
            {t}{" "}
            <kbd className="ml-2 text-[10px]">
              {["Q", "W", "E", "R", "M"][i]}
            </kbd>
          </Button>
        ))}
        {query.pending && (
          <span role="status" className="ml-auto text-xs">
            Saving…
          </span>
        )}
      </div>
      <div className="flex-1 min-h-0">
        {mobile ? (
          <div className="h-full min-h-0 flex flex-col">
            <div className="flex border-b p-1">
              {["Outliner", "Viewport", "Inspector"].map((name) => (
                <Button
                  size="sm"
                  variant={mobilePanel === name ? "secondary" : "ghost"}
                  key={name}
                  onClick={() => setMobilePanel(name)}
                >
                  {name}
                </Button>
              ))}
            </div>
            <div className="flex-1 min-h-0">
              {mobilePanel === "Outliner" ? (
                <Outliner
                  scene={scene}
                  selected={selected}
                  onSelect={choose}
                  onEdit={(ops) => void query.edit(ops)}
                  disabled={query.pending}
                  isolated={isolated}
                  onIsolate={setIsolated}
                  hovered={hovered}
                  onHover={setHovered}
                />
              ) : mobilePanel === "Inspector" ? (
                <Inspector
                  scene={scene}
                  object={scene.objects.find((o) => o.id === selected[0])}
                  onEdit={(ops) => void query.edit(ops)}
                  disabled={query.pending}
                />
              ) : (
                <div className="flex flex-col h-full">
                  <div className="flex-1 relative">
                    <Viewport
                      scene={scene}
                      selected={selected}
                      tool={tool}
                      onSelect={choose}
                      onEdit={(ops) => void query.edit(ops)}
                      disabled={query.pending}
                      assetUrl={resolveAsset}
                      isolatedId={isolated}
                      hoveredId={hovered}
                      explode={explode}
                      onDoubleSelect={setIsolated}
                    />
                    {scene.objects.length === 0 && (
                      <p className="absolute top-5 left-5 right-5 p-3 bg-background/90 text-xs pointer-events-none">
                        Empty scene · use + New scene to break down a brief.
                        Primitive drawing tools arrive with Blockout.
                      </p>
                    )}
                  </div>
                  <div className="p-2 border-t text-xs text-muted-foreground space-y-2">
                    {isolated && (
                      <div className="flex items-center gap-3">
                        <ExplodeSlider value={explode} onChange={setExplode} />
                        <Button size="sm" variant="ghost" onClick={() => setIsolated(null)}>
                          Exit part view
                        </Button>
                      </div>
                    )}
                    {selected.length === 1 &&
                      scene.objects.find((o) => o.id === selected[0])?.kind !== "part" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setBuildSheetFor(selected[0])}
                        >
                          Build sheet
                        </Button>
                      )}
                    {panels.length
                      ? panels.map((p) => (
                          <p.component key={p.id} scene={scene} />
                        ))
                      : `No ${mode.toLowerCase()} panel registered for ${scene.discipline}.`}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <ResizablePanelGroup direction="horizontal">
            <ResizablePanel defaultSize={20} minSize={12}>
              <Outliner
                scene={scene}
                selected={selected}
                onSelect={choose}
                onEdit={(ops) => void query.edit(ops)}
                disabled={query.pending}
                isolated={isolated}
                onIsolate={setIsolated}
                hovered={hovered}
                onHover={setHovered}
              />
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={55} minSize={25}>
              <div className="flex flex-col h-full">
                <div className="flex-1 relative">
                  <Viewport
                    scene={scene}
                    selected={selected}
                    tool={tool}
                    onSelect={choose}
                    onEdit={(ops) => void query.edit(ops)}
                    disabled={query.pending}
                    assetUrl={resolveAsset}
                    isolatedId={isolated}
                    hoveredId={hovered}
                    explode={explode}
                    onDoubleSelect={setIsolated}
                  />
                  {scene.objects.length === 0 && (
                    <p className="absolute top-5 left-5 right-5 p-3 bg-background/90 text-xs pointer-events-none">
                      Empty scene · use + New scene to break down a brief.
                      Primitive drawing tools arrive with Blockout.
                    </p>
                  )}
                </div>
                <div className="p-2 border-t text-xs text-muted-foreground space-y-2">
                  {isolated && (
                    <div className="flex items-center gap-3">
                      <ExplodeSlider value={explode} onChange={setExplode} />
                      <Button size="sm" variant="ghost" onClick={() => setIsolated(null)}>
                        Exit part view
                      </Button>
                    </div>
                  )}
                  {selected.length === 1 &&
                    scene.objects.find((o) => o.id === selected[0])?.kind !== "part" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setBuildSheetFor(selected[0])}
                      >
                        Build sheet
                      </Button>
                    )}
                  {panels.length
                    ? panels.map((p) => (
                        <p.component key={p.id} scene={scene} />
                      ))
                    : `No ${mode.toLowerCase()} panel registered for ${scene.discipline}.`}
                </div>
              </div>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={25} minSize={15}>
              <Inspector
                scene={scene}
                object={scene.objects.find((o) => o.id === selected[0])}
                onEdit={(ops) => void query.edit(ops)}
                disabled={query.pending}
              />
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </div>
      <div className="border-t">
        <div className="flex items-center gap-1 p-1">
          {["Console", "Outputs", "Materials", "Scene"].map((name) => (
            <Button
              size="sm"
              variant={dock === name && dockOpen ? "secondary" : "ghost"}
              key={name}
              onClick={() => {
                setDock(name);
                setDockOpen(true);
              }}
            >
              {name}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => setDockOpen((v) => !v)}
          >
            {dockOpen ? "Collapse" : "Expand"} dock{" "}
            <kbd className="ml-2">`</kbd>
          </Button>
        </div>
        {dockOpen && (
          <div className="max-h-44 overflow-auto border-t">
            {dock === "Console" ? (
              <StudioConsole rows={query.entries} />
            ) : dock === "Materials" ? (
              <MaterialPalette
                scene={scene}
                onEdit={(ops) => void query.edit(ops)}
                onSelect={setSelected}
                disabled={query.pending}
              />
            ) : dock === "Outputs" ? (
              jobs.error ? (
                <p role="alert">{jobs.error.message}</p>
              ) : (
                <StudioOutputs rows={jobs.data ?? []} />
              )
            ) : (
              <pre className="text-[11px] p-3">
                {JSON.stringify(scene, null, 2)}
              </pre>
            )}
          </div>
        )}
      </div>
      <ShareSheet
        open={shareOpen}
        onOpenChange={setShareOpen}
        projectId={scene.projectId}
        sceneId={scene.id}
      />
      <ExportDialog
        scene={scene}
        open={exportOpen}
        onOpenChange={setExportOpen}
      />
      <Sheet
        open={!!buildSheetFor}
        onOpenChange={(open) => !open && setBuildSheetFor(null)}
      >
        <SheetContent side="right" className="w-full sm:max-w-4xl overflow-auto">
          <SheetHeader>
            <SheetTitle>Build sheet</SheetTitle>
          </SheetHeader>
          {buildSheetFor && (
            <BuildSheet
              sceneId={scene.id}
              objectId={buildSheetFor}
              onSceneChanged={() =>
                void client.invalidateQueries({
                  queryKey: ["/api/scenes", scene.id],
                })
              }
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
