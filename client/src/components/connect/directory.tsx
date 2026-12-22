import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { CLIENT_LABELS, type ApiToken } from "@/components/live-link/api-tokens-panel";
import {
  AVAILABILITY_LABELS,
  CONNECTORS,
  DIRECTION_LABELS,
  GROUPS,
  MODE_LABELS,
  type Connector,
} from "./catalogue";

/** A Live link token as GET /api/tokens returns it, with its exchanges (#141). */
export interface TokenConnection extends ApiToken {
  lastExchangeAt?: string | null;
  conflictScenes?: number;
}

export type ConnectionState =
  | "revoked"
  | "expired"
  | "conflicting revision"
  | "read-only connection"
  | "connected"
  | "never used";

/** One state per token, most urgent first. */
export function connectionState(t: TokenConnection, now = Date.now()): ConnectionState {
  if (t.revokedAt) return "revoked";
  if (t.expiresAt && Date.parse(t.expiresAt) <= now) return "expired";
  if ((t.conflictScenes ?? 0) > 0) return "conflicting revision";
  if (t.access === "read") return "read-only connection";
  return t.lastExchangeAt ? "connected" : "never used";
}

const STATE_TEXT: Record<ConnectionState, string> = {
  revoked: "Revoked",
  expired: "Expired: connect again from the tool",
  "conflicting revision": "Conflicting revision: re-read the scene in the tool",
  "read-only connection": "Read-only connection",
  connected: "Connected",
  "never used": "Never used",
};

/** Client kinds with no verified bridge inside the application (the dcc-bridges catalogue entry). */
const UNVERIFIED_RECEIVERS = new Set<TokenConnection["clientKind"]>(["blender", "unreal", "unity"]);

function scopeText(t: TokenConnection, projects: { id: string; title: string }[]) {
  if (t.sceneId) return "One scene";
  if (t.projectId) return projects.find((p) => p.id === t.projectId)?.title ?? "One project";
  return "All my scenes";
}

function ConnectorCard({ connector }: { connector: Connector }) {
  return (
    <li className="rounded-md border p-3 space-y-1" data-testid={`connector-${connector.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{connector.name}</p>
        <Badge variant="outline" data-testid={`mode-${connector.id}`}>
          {MODE_LABELS[connector.mode]}
        </Badge>
        <Badge variant={connector.availability === "available" ? "secondary" : "outline"}>
          {AVAILABILITY_LABELS[connector.availability]}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {DIRECTION_LABELS[connector.direction]} · {connector.data}
      </p>
      {connector.note && <p className="text-xs text-muted-foreground">{connector.note}</p>}
      {connector.availability === "available" && connector.href && (
        <Link href={connector.href} className="text-xs underline">
          Open
        </Link>
      )}
      {connector.issue && connector.availability !== "available" && (
        <p className="text-xs text-muted-foreground">Tracked in issue #{connector.issue}.</p>
      )}
    </li>
  );
}

/**
 * Connect directory (#141): every connector grouped by venue input, scene
 * automation and handoff, with each Live link token as a connection showing
 * direction, scope, last exchange and state, and a Revoke action.
 */
export function ConnectDirectory() {
  const client = useQueryClient();
  const tokens = useQuery<TokenConnection[]>({ queryKey: ["/api/tokens"] });
  const projects = useQuery<{ id: string; title: string }[]>({ queryKey: ["/api/projects"] });
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/tokens/${id}`),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["/api/tokens"] });
      void client.invalidateQueries({ queryKey: ["/api/live-links"] });
    },
  });
  const live = (tokens.data ?? []).filter((t) => !t.revokedAt);
  return (
    <section aria-labelledby="connect-heading" className="space-y-6" data-testid="connect-directory">
      <div className="space-y-1">
        <h2 id="connect-heading" tabIndex={-1} className="text-xl font-semibold focus:outline-none focus-visible:ring-1 focus-visible:ring-ring">
          Connect
        </h2>
        <p className="text-sm text-muted-foreground">
          How data moves in and out of your projects. Live sync keeps a tool and a scene in step; a file
          export is a copy that never updates.
        </p>
      </div>
      {GROUPS.map((group) => (
        <div key={group.id} className="space-y-2" data-testid={`group-${group.id}`}>
          <h3 className="font-medium">{group.title}</h3>
          <p className="text-sm text-muted-foreground">{group.description}</p>
          <ul className="grid gap-2 md:grid-cols-2">
            {CONNECTORS.filter((c) => c.group === group.id).map((c) => (
              <ConnectorCard key={c.id} connector={c} />
            ))}
          </ul>
          {group.id === "automation" && (
            <div className="space-y-2" data-testid="connections">
              <h4 className="text-sm font-medium">Your connections</h4>
              {tokens.isLoading && <p className="text-sm">Loading connections…</p>}
              {tokens.error && (
                <p className="text-sm text-destructive" role="alert">
                  Could not load connections: {(tokens.error as Error).message}
                </p>
              )}
              {tokens.data && live.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No connections. Create a Live link token in <Link href="/settings" className="underline">Settings</Link>.
                </p>
              )}
              <ul className="divide-y rounded-md border">
                {live.map((t) => {
                  const state = connectionState(t);
                  return (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-3" data-testid={`connection-${t.id}`}>
                      <div className="space-y-0.5">
                        <p className="font-medium">{t.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {CLIENT_LABELS[t.clientKind]} · {t.access === "read" ? "Out of Scenographist (read only)" : "Two-way"} ·{" "}
                          {scopeText(t, projects.data ?? [])} ·{" "}
                          {t.expiresAt && <>expires <time dateTime={t.expiresAt}>{new Date(t.expiresAt).toLocaleDateString()}</time> · </>}
                          {t.lastExchangeAt
                            ? `last exchange ${new Date(t.lastExchangeAt).toLocaleString()}`
                            : "no exchange yet"}
                        </p>
                        <p className="text-xs" data-testid={`state-${t.id}`}>
                          {STATE_TEXT[state]}
                        </p>
                        {UNVERIFIED_RECEIVERS.has(t.clientKind) && (
                          <p className="text-xs text-muted-foreground" data-testid={`receiver-${t.id}`}>
                            Receiving application not verified: {CLIENT_LABELS[t.clientKind]} has no verified bridge, so
                            this token works only through an MCP client you configure.
                          </p>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={revoke.isPending}
                        onClick={() => revoke.mutate(t.id)}
                        data-testid={`revoke-${t.id}`}
                      >
                        Revoke
                      </Button>
                    </li>
                  );
                })}
              </ul>
              {revoke.isError && (
                <p className="text-sm text-destructive" role="alert">
                  Could not revoke: {(revoke.error as Error).message}
                </p>
              )}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
