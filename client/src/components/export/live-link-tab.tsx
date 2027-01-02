import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LiveLinkChanges } from "./live-link-changes";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";

export type LinkState = "not installed" | "waiting" | "connected" | "out of sync";
interface ReceiverRecord {
  offeredRevision: number | null;
  offeredAt: string | null;
  /** The tool has read the revision that was pushed. */
  read: boolean;
  application: string | null;
  applicationVersion: string | null;
  reportedRevision: number | null;
  /** The tool's own word; nothing here checks it. */
  reportedResult: "applied" | "partly" | "failed" | null;
  reportedAt: string | null;
}
export interface LiveLinkClient {
  kind: "blender" | "unreal" | "unity";
  state: LinkState;
  sceneId: string | null;
  sceneTitle: string | null;
  pendingIn: number;
  pendingOut: number;
  resync?: boolean;
  conflicts: { objectId: string; objectName: string; fields?: { field: string; scene: unknown; tool: unknown }[] }[];
  receiver?: ReceiverRecord | null;
}
const LABELS: Record<LiveLinkClient["kind"], string> = {
  blender: "Blender",
  unreal: "Unreal Engine",
  unity: "Unity",
};
const STATE_LABELS: Record<LinkState, string> = {
  "not installed": "No token",
  waiting: "Waiting for scene read",
  connected: "Scene read recently",
  "out of sync": "Needs synchronization",
};
const STATE_INTENT = {
  "not installed": "neutral",
  waiting: "working",
  connected: "neutral",
  "out of sync": "warning",
} as const;
export const NOT_INSTALLED: LiveLinkClient[] = (["blender", "unreal", "unity"] as const).map((kind) => ({
  kind,
  state: "not installed",
  sceneId: null,
  sceneTitle: null,
  pendingIn: 0,
  pendingOut: 0,
  conflicts: [],
}));

/**
 * Live link tab (#20). State comes from GET /api/live-links (#21), scoped to
 * the scene when one is given. Legacy API states describe token activity, not software installation. Loading and failures stay explicit.
 * Push tells the tool that changes are waiting; the tool collects them itself.
 * Pull shows what the tool returned; the scene changes only on accept (#1126).
 */
export function LiveLinkTab({ sceneId }: { sceneId?: string } = {}) {
  const { data, isError, isLoading, refetch } = useQuery<{ clients: LiveLinkClient[] }>({
    queryKey: [sceneId ? `/api/live-links?sceneId=${encodeURIComponent(sceneId)}` : "/api/live-links"],
    retry: false,
    // External clients change activity independently of this browser session.
    staleTime: 0,
    refetchInterval: 5_000,
  });
  if (isLoading) return <p role="status" className="text-xs text-muted-foreground">Checking connections…</p>;
  if (isError && !data) return (
    <div role="alert" className="space-y-2 text-xs">
      <p>Connection status unavailable. Try again to check token activity.</p>
      <Button variant="outline" size="sm" onClick={() => void refetch()}>Retry connections</Button>
    </div>
  );
  const clients = data?.clients?.length ? data.clients : NOT_INSTALLED;
  return (
    <div className="space-y-2" data-testid="live-link-tab">
      <p className="text-xs text-muted-foreground">Connection states reflect token activity. Configure a supported MCP client to read this scene.</p>
      {isError && <p role="alert" className="text-xs text-destructive">Could not refresh connections. Showing last known state.</p>}
      {clients.map((c) => <ClientRow key={c.kind} client={c} sceneId={c.sceneId ?? sceneId ?? null} />)}
      <p className="text-xs text-muted-foreground">
        Push does not reach into the tool. The tool collects the changes when it next reads the scene. There is no Scenographist
        add-on for these tools yet, so this works only with an MCP client you configure.
      </p>
    </div>
  );
}

const RESULT = { applied: "applied it", partly: "applied part of it", failed: "could not apply it" } as const;

/** A value as the scene stores it, for a person to compare. */
function plain(value: unknown): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value && typeof value === "object")
    return Object.entries(value).map(([k, v]) => `${k} ${typeof v === "number" ? Number(v.toPrecision(9)) : String(v)}`).join(", ");
  return value === null || value === undefined ? "none" : String(value);
}

function ClientRow({ client: c, sceneId }: { client: LiveLinkClient; sceneId: string | null }) {
  const queries = useQueryClient();
  const [reviewing, setReviewing] = useState(false);
  const push = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", `/api/live-links/${c.kind}/push`, { sceneId })).json() as Promise<{ status: "waiting" | "up_to_date"; pending: number; resync: boolean }>,
    onSettled: () => void queries.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/live-links") }),
  });
  const name = LABELS[c.kind], r = c.receiver;
  const canPush = !!c.sceneId && c.state !== "not installed" && c.pendingOut > 0;
  const canPull = !!sceneId && c.pendingIn > 0;
  return (
    <div className="rounded-md border p-3 space-y-2" data-testid={`live-link-${c.kind}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{name}</span>
        <StatusLabel intent={STATE_INTENT[c.state]}>{STATE_LABELS[c.state]}</StatusLabel>
        <span className="ml-auto text-xs text-muted-foreground truncate">
          {c.sceneTitle ?? "No linked scene"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={!canPush || push.isPending} onClick={() => push.mutate()}
          title={canPush ? `Tell ${name} that changes are waiting` : "Nothing for this tool to collect"}>
          Push changes ({c.pendingOut})
        </Button>
        <Button size="sm" variant="outline" disabled={!canPull && !reviewing} aria-expanded={reviewing} onClick={() => setReviewing((on) => !on)}
          title={canPull ? `Compare what ${name} returned with this scene` : c.pendingIn ? "Open the scene to see what was returned" : "This tool has returned nothing"}>
          Pull changes ({c.pendingIn})
        </Button>
      </div>
      {push.isError && <p role="alert" className="text-xs text-destructive">{serverReason((push.error as Error).message)}</p>}
      {r && r.offeredRevision !== null && (
        <p role="status" className="text-xs text-muted-foreground">
          {r.read
            ? `${name} has read the changes you pushed (scene revision ${r.offeredRevision}).`
            : `Pushed up to scene revision ${r.offeredRevision}. ${name} has not collected it yet.`}
          {!r.read && c.resync && " It has to read the whole scene again."}
        </p>
      )}
      {r?.reportedResult && (
        <p className="text-xs text-muted-foreground">
          {r.application} {r.applicationVersion} reported that it {RESULT[r.reportedResult]} (scene revision {r.reportedRevision}). Scenographist has not checked this.
        </p>
      )}
      {c.conflicts.map((conflict) => (
        <div key={conflict.objectId} className="text-xs text-amber-500" role="alert">
          <p>Conflict: {conflict.objectName} changed on both sides. {name}'s change was not applied.</p>
          {!!conflict.fields?.length && (
            <ul className="mt-1 text-foreground">
              {conflict.fields.map((f) => (
                <li key={f.field} className="break-words">{f.field}: scene {plain(f.scene)} · {name} {plain(f.tool)}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {reviewing && sceneId && <LiveLinkChanges kind={c.kind} name={name} sceneId={sceneId} />}
    </div>
  );
}
