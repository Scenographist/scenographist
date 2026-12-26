import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { CLIENT_LABELS } from "@/components/live-link/api-tokens-panel";
import type { ConnectionKind } from "@shared/connector-applications";

export type LinkState = "waiting" | "connected" | "out of sync";
export interface LiveLinkClient {
  id: string;
  kind: ConnectionKind;
  label: string;
  signIn: boolean;
  state: LinkState;
  sceneId: string | null;
  sceneTitle: string | null;
  pendingIn: number;
  pendingOut: number;
  conflicts: { objectId: string; objectName: string }[];
}
const STATE_LABELS: Record<LinkState, string> = {
  waiting: "Waiting for scene read",
  connected: "Scene read recently",
  "out of sync": "Needs synchronization",
};
const STATE_INTENT = {
  waiting: "working",
  connected: "neutral",
  "out of sync": "warning",
} as const;

/** Applications that would need an add-on to push and pull. */
const ADD_ON_KINDS = new Set<ConnectionKind>(["blender", "unreal", "unity", "godot"]);

/**
 * Live link tab (#20). State comes from GET /api/live-links (#21), scoped to
 * the scene when one is given: one row per real connection, app token or
 * sign-in (#1283), and none when there is none. States describe what the
 * connection last read, not what is installed. Push and pull need an add-on
 * inside a 3D application, which no issue builds yet, so they stay disabled.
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
  const clients = data?.clients ?? [];
  const addOnKinds = clients.some((c) => ADD_ON_KINDS.has(c.kind));
  const reason = "Push and pull need the tool add-on, which is not available yet.";
  return (
    <div className="space-y-2" data-testid="live-link-tab">
      <p className="text-xs text-muted-foreground">Connection states show what each connection last read.</p>
      {isError && <p role="alert" className="text-xs text-destructive">Could not refresh connections. Showing last known state.</p>}
      {clients.length === 0 && (
        <p className="text-sm">
          Nothing is connected to {sceneId ? "this scene" : "your scenes"} yet. Connect an assistant from Apps, or create a token in Settings.
        </p>
      )}
      {clients.map((c) => (
        <div key={c.id} className="rounded-md border p-3 space-y-2" data-testid={`live-link-${c.id}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words font-medium">{c.label}</span>
            <span className="text-xs text-muted-foreground">{CLIENT_LABELS[c.kind]} · {c.signIn ? "signed in" : "token"}</span>
            <StatusLabel intent={STATE_INTENT[c.state]}>{STATE_LABELS[c.state]}</StatusLabel>
            <span className="ml-auto text-xs text-muted-foreground truncate">
              {c.sceneTitle ?? "No linked scene"}
            </span>
          </div>
          {ADD_ON_KINDS.has(c.kind) && <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled title={reason}>
              Push changes ({c.pendingOut})
            </Button>
            <Button size="sm" variant="outline" disabled title={reason}>
              Pull changes ({c.pendingIn})
            </Button>
          </div>}
          {c.conflicts.map((conflict) => (
            <p key={conflict.objectId} className="text-xs text-amber-500" role="alert">
              Conflict: {conflict.objectName} moved on both sides. Neither change was applied.
            </p>
          ))}
        </div>
      ))}
      {addOnKinds && <p className="text-xs text-muted-foreground">{reason}</p>}
    </div>
  );
}
