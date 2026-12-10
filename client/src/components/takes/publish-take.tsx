/**
 * Publish a frozen take to an editor as a file drop (#316). The sheet shows
 * what Publish would seal (the take, its frame, files, objects, proxies and
 * materials) before anything is written. Confirming calls
 * POST /api/takes/:id/publication, which seals the take's finished engine
 * package once; publishing again is reported as unchanged. A take with no
 * finished engine package can be exported from here first.
 *
 * No receiving application is named: the receipt's target stays null until
 * the owner approves a rule (owner decision, 10 December).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Take } from "@shared/takes";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { serverReason } from "./takes-panel";

export interface PublicationPreview {
  takeId: string;
  sceneId: string;
  takeNumber: number;
  takeName: string;
  sceneRevision: number;
  frozenAt: string;
  frame: {
    units: string;
    upAxis: string;
    handedness: string;
    rotation: { units: string; order: string };
  };
  paths: string[];
  objects: {
    id: string;
    name: string;
    kind: string;
    fidelity: "exact" | "visual_only";
  }[];
  materials: { id: string; name: string }[];
  package: { id: string; createdAt: string } | null;
  pendingPackage: { id: string; status: string } | null;
  published: {
    publicationId: string;
    digest: string;
    publishedAt: string;
  } | null;
  blocked: string | null;
}

interface PublishResult {
  status: "applied" | "unchanged";
  publicationId: string;
  archiveUrl: string;
}

const RUNNING = new Set(["queued", "running"]);

export const previewKey = (takeId: string) => [
  `/api/takes/${takeId}/publication/preview`,
];
export const archiveUrl = (takeId: string) =>
  `/api/takes/${takeId}/publication/archive`;

/** "metres, Y up, right-handed; rotations in degrees, XYZ order" */
export function frameText(frame: PublicationPreview["frame"]) {
  return `${frame.units}, ${frame.upAxis} up, ${frame.handedness}-handed; rotations in ${frame.rotation.units}, ${frame.rotation.order} order`;
}

export function PublishTake({
  take,
  onClose,
}: {
  take: Take;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const key = previewKey(take.id);
  const preview = useQuery<PublicationPreview>({
    queryKey: key,
    staleTime: 0,
    // While the take's engine export runs, check again so Publish turns on when it finishes.
    refetchInterval: (q) =>
      q.state.data?.pendingPackage &&
      RUNNING.has(q.state.data.pendingPackage.status)
        ? 2000
        : false,
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const exportTake = useMutation({
    mutationFn: async () =>
      (
        await apiRequest("POST", `/api/scenes/${take.sceneId}/exports`, {
          kind: "engine",
          options: { takeId: take.id },
        })
      ).json(),
    onSettled: () => void refresh(),
  });
  const publish = useMutation<PublishResult, Error>({
    mutationFn: async () =>
      (
        await apiRequest("POST", `/api/takes/${take.id}/publication`, {})
      ).json(),
    onSettled: () => void refresh(),
  });

  const p = preview.data;
  const busy = exportTake.isPending || publish.isPending;
  const proxies = p?.objects.filter((o) => o.fidelity === "visual_only") ?? [];
  const exporting = !!p?.pendingPackage && RUNNING.has(p.pendingPackage.status);
  const canExport =
    !!p && !p.published && !p.package && !exporting && p.objects.length > 0;
  const why = p?.blocked ?? "";
  const titleId = `publish-title-${take.id}`;

  return (
    <section
      aria-labelledby={titleId}
      className="border border-dashed p-3 mt-2 text-xs space-y-2"
    >
      <h3 id={titleId} className="font-bold">
        Publish Take {take.number} · {take.name} to an editor
      </h3>
      {preview.isLoading ? (
        <p role="status">Reading what Publish would seal…</p>
      ) : preview.error ? (
        <p role="alert">{serverReason(preview.error)}</p>
      ) : p ? (
        <>
          <p className="text-muted-foreground">
            Nothing is written until you confirm. Publish seals the files this
            take&apos;s engine export stored, once. The result is a file drop (a
            ZIP of publication.json, receipt.json and files/) for a local
            import.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">Source</dt>
            <dd>
              Take {p.takeNumber} · {p.takeName} · scene revision{" "}
              {p.sceneRevision} · frozen {new Date(p.frozenAt).toLocaleString()}
            </dd>
            <dt className="text-muted-foreground">Frame</dt>
            <dd>{frameText(p.frame)}</dd>
            <dt className="text-muted-foreground">Files</dt>
            <dd>{p.paths.join(", ")}</dd>
            <dt className="text-muted-foreground">Objects</dt>
            <dd>
              {p.objects.length} ({p.objects.length - proxies.length} exact,{" "}
              {proxies.length} proxies)
            </dd>
            <dt className="text-muted-foreground">Proxies</dt>
            <dd>
              {proxies.length ? (
                <>
                  Placed as labelled boxes:{" "}
                  <span aria-label="Proxy names">
                    {proxies.map((o) => o.name).join(", ")}
                  </span>
                </>
              ) : (
                "None"
              )}
            </dd>
            <dt className="text-muted-foreground">Materials</dt>
            <dd>
              {p.materials.length
                ? `${p.materials.length}: ${p.materials.map((m) => m.name).join(", ")}`
                : "None"}
            </dd>
            <dt className="text-muted-foreground">Receiving application</dt>
            <dd>None named. The receipt records no target.</dd>
          </dl>
          {p.published && (
            <p role="status">
              Published as {p.published.publicationId} on{" "}
              {new Date(p.published.publishedAt).toLocaleString()}. Publishing
              again changes nothing.
            </p>
          )}
          {why && (
            <p id={`publish-why-${take.id}`} role="status">
              {why}
            </p>
          )}
          {exportTake.error && (
            <p role="alert">Export failed: {serverReason(exportTake.error)}</p>
          )}
          {publish.error && (
            <p role="alert">Publish refused: {serverReason(publish.error)}</p>
          )}
          {publish.data && (
            <p role="status">
              {publish.data.status === "applied"
                ? `Published Take ${take.number} as ${publish.data.publicationId}.`
                : `Unchanged: Take ${take.number} was already published as ${publish.data.publicationId}.`}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1">
            {canExport && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => exportTake.mutate()}
              >
                Export Take {take.number} (engine)
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy || !!why}
              aria-describedby={why ? `publish-why-${take.id}` : undefined}
              onClick={() => publish.mutate()}
            >
              {publish.isPending
                ? "Publishing…"
                : `Publish Take ${take.number}`}
            </Button>
            {(p.published || publish.data) && (
              <Button size="sm" variant="ghost" asChild>
                <a href={archiveUrl(take.id)} download>
                  Download file drop
                </a>
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}
