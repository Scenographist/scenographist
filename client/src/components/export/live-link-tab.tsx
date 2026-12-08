import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";

export type LinkState = "not installed" | "waiting" | "connected" | "out of sync";
export interface LiveLinkClient {
  kind: "blender" | "unreal" | "unity";
  state: LinkState;
  sceneId: string | null;
  sceneTitle: string | null;
  pendingIn: number;
  pendingOut: number;
  conflicts: { objectId: string; objectName: string }[];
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
const DOT: Record<LinkState, string> = {
  "not installed": "bg-gray-500",
  waiting: "bg-amber-400",
  connected: "bg-primary",
  "out of sync": "bg-red-400",
};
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
 * Push and pull need a tool-side
 * add-on, which no issue builds yet, so they stay disabled with that reason.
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
  const reason = "Push and pull need the tool add-on, which is not available yet.";
  return (
    <div className="space-y-2" data-testid="live-link-tab">
      <p className="text-xs text-muted-foreground">Connection states reflect token activity. Configure a supported MCP client to read this scene.</p>
      {isError && <p role="alert" className="text-xs text-destructive">Could not refresh connections. Showing last known state.</p>}
      {clients.map((c) => (
        <div key={c.kind} className="rounded-md border p-3 space-y-2" data-testid={`live-link-${c.kind}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden
              className={`inline-block h-1.5 w-1.5 rounded-full ${DOT[c.state]}`}
            />
            <span className="font-medium">{LABELS[c.kind]}</span>
            <span className="text-xs text-muted-foreground font-mono">{STATE_LABELS[c.state]}</span>
            <span className="ml-auto text-xs text-muted-foreground truncate">
              {c.sceneTitle ?? "No linked scene"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled title={reason}>
              Push changes ({c.pendingOut})
            </Button>
            <Button size="sm" variant="outline" disabled title={reason}>
              Pull changes ({c.pendingIn})
            </Button>
          </div>
          {c.conflicts.map((conflict) => (
            <p key={conflict.objectId} className="text-xs text-amber-500" role="alert">
              Conflict: {conflict.objectName} moved on both sides. Neither change was applied.
            </p>
          ))}
        </div>
      ))}
      <p className="text-xs text-muted-foreground">{reason}</p>
    </div>
  );
}
