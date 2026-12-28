import { useQuery } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import { takesSettings, type Take } from "@shared/takes";
import { displayUnitsFor, formatLengthIn, formatVolume } from "@shared/units";
import { serverReason } from "@/lib/request-reason";
import type { PackageSource } from "./types";

/**
 * What the next package is frozen from (#140, #543): the live scene, or one
 * saved take. A take's objects, bounds and units come from its own snapshot,
 * so the sheet never counts or excludes the live scene's objects for it.
 */
export function useExportSource(live: Scene, takeId: string | null, open: boolean) {
  const list = useQuery<{ takes: Take[] }>({ queryKey: [`/api/scenes/${live.id}/takes`], enabled: open, staleTime: 0 });
  const full = useQuery<Take>({ queryKey: [`/api/takes/${takeId}`], enabled: open && !!takeId });
  const takes = Array.isArray(list.data?.takes) ? list.data.takes : [];
  const take = takeId ? (takes.find((t) => t.id === takeId) ?? full.data ?? null) : null;
  return {
    takes,
    listFailed: list.isError,
    take,
    /** The frozen scene, or null while a take is still being read. */
    scene: takeId ? (full.data?.snapshot ?? null) : live,
    error: takeId && full.isError ? `the saved take could not be read (${serverReason((full.error as Error).message)})` : null,
    busy: full.isFetching,
    retry: () => void full.refetch(),
    /** The source in one line, as the sheet's heading names it. */
    label: takeId ? (take ? `${takeLabel(take)} · revision ${take.sceneRevision}` : "Saved take") : `revision ${live.revision}`,
  };
}
export type ExportSource = ReturnType<typeof useExportSource>;

/** "Take 7 “Low truss”"; a take still carrying its default name is not named twice. */
export function takeLabel(take: { number: number | null; name: string | null }) {
  const plain = `Take ${take.number ?? "?"}`;
  return !take.name || take.name === plain ? plain : `${plain} “${take.name}”`;
}

/** " · Current, Approved, Latest", as Takes marks them. A single take needs no Latest. */
function takeMarks(take: Take, takes: Take[], live: Scene) {
  // The live scene holds both pointers; the list can be older.
  const { currentTakeId, approvedTakeId } = takesSettings(live);
  const marks = [
    (currentTakeId ? take.id === currentTakeId : take.current) && "Current",
    (currentTakeId ? take.id === approvedTakeId : take.approved) && "Approved",
    takes.length > 1 && takes.every((t) => t.number <= take.number) && "Latest",
  ].filter(Boolean);
  return marks.length ? ` · ${marks.join(", ")}` : "";
}

/** The frozen source of a package that exists. */
export function frozenLabel(source: PackageSource) {
  const { take } = source;
  if (!take) return `Live scene, frozen at revision ${source.revision}`;
  return `${take.number === null ? "A deleted take" : takeLabel(take)}, frozen at revision ${take.revision}${
    !take.available && take.number !== null ? " (the take has since been deleted)" : ""
  }`;
}

export function SourcePicker({
  source,
  live,
  value,
  disabled,
  onChange,
}: {
  source: ExportSource;
  live: Scene;
  value: string | null;
  disabled: boolean;
  onChange: (takeId: string | null) => void;
}) {
  return (
    <div className="space-y-1 text-xs">
      <label className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-muted-foreground">Export from</span>
        <select
          className="min-h-11 w-0 min-w-[min(10rem,100%)] flex-1 rounded-sm border bg-background px-2 font-mono sm:min-h-9"
          value={value ?? ""}
          disabled={disabled}
          data-testid="export-source"
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">Live scene · revision {live.revision}</option>
          {value && !source.takes.some((t) => t.id === value) && <option value={value}>{source.label}</option>}
          {[...source.takes].reverse().map((t) => (
            <option key={t.id} value={t.id}>
              {takeLabel(t)} · revision {t.sceneRevision}{takeMarks(t, source.takes, live)}
            </option>
          ))}
        </select>
      </label>
      {source.listFailed && <p role="status" className="text-muted-foreground">Saved takes could not be listed. The live scene can still be exported.</p>}
    </div>
  );
}

/** The Take and Box lines for a saved take; the live scene's stay in the sheet. */
export function TakeSourceRows({ source }: { source: ExportSource }) {
  const { scene } = source;
  const units = scene && displayUnitsFor(scene);
  const m = (n: number) => formatLengthIn(n, units!);
  return (
    <>
      <dt className="text-muted-foreground">Take</dt>
      <dd data-testid="export-take">{source.label} · already frozen; later edits are not in it</dd>
      <dt className="text-muted-foreground">Box</dt>
      <dd data-testid="export-box">
        {scene
          ? `${m(scene.bounds.width)} × ${m(scene.bounds.depth)} × ${m(scene.bounds.height)} · box volume ${formatVolume(scene.bounds.width * scene.bounds.depth * scene.bounds.height, units!)} · exchange files keep their declared units`
          : source.error
            ? "Not read"
            : "Reading the take…"}
      </dd>
    </>
  );
}
