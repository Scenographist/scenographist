import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { VersionedConnections } from "./versioned-connections";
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

type ConnectProject = { id: string; title: string };

function ConnectorCard({ connector, showLink }: { connector: Connector; showLink: boolean }) {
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
      {showLink && connector.availability === "available" && connector.href && (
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
export function ConnectDirectory({ project, connectors = CONNECTORS }: { project?: ConnectProject; connectors?: readonly Connector[] }) {
  const client = useQueryClient();
  const tokens = useQuery<TokenConnection[]>({ queryKey: ["/api/tokens"], staleTime: 0 });
  const projects = useQuery<ConnectProject[]>({ queryKey: ["/api/projects"], enabled: !project });
  const active = (tokens.data ?? []).filter((token) => !token.revokedAt);
  const needsScenes = !!project && active.some((token) => token.sceneId && !token.projectId);
  const scenes = useQuery<{ id: string }[]>({
    queryKey: ["/api/projects", project?.id, "scenes"],
    enabled: needsScenes,
    staleTime: 0,
  });
  const live = project
    ? active.filter((token) => token.projectId
      ? token.projectId === project.id
      : scenes.isSuccess && scenes.data.some((scene) => scene.id === token.sceneId))
    : active;
  function scopeText(token: TokenConnection, projectNames: ConnectProject[]) {
    if (token.sceneId) return "One scene";
    if (token.projectId) {
      if (project?.id === token.projectId) return project.title;
      return projectNames.find((entry) => entry.id === token.projectId)?.title ?? "One project";
    }
    return "All my scenes";
  }
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/tokens/${id}`),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["/api/tokens"] });
      void client.invalidateQueries({ queryKey: ["/api/live-links"] });
    },
  });
  return (
    <section
      aria-labelledby={project ? undefined : "connect-heading"}
      aria-label={project ? "Connector directory" : undefined}
      className="space-y-6"
      data-testid="connect-directory"
    >
      {!project && (
        <div className="space-y-1">
          <h2 id="connect-heading" tabIndex={-1} className="text-xl font-semibold focus:outline-none focus-visible:ring-1 focus-visible:ring-ring">
            Connect
          </h2>
          <p className="text-sm text-muted-foreground">
            Live sync keeps a tool and a scene in step. A file export creates a copy that never updates.
          </p>
        </div>
      )}
      {/* A search leaves out groups without a match, but never the connections
          themselves: a token stays visible and revocable (#843). */}
      {GROUPS.map((group) => ({ ...group, shown: connectors.filter((c) => c.group === group.id) })).filter((group) => group.shown.length > 0 || group.id === "automation").map((group) => (
        <div key={group.id} className="space-y-2" data-testid={`group-${group.id}`}>
          {group.shown.length > 0 && (
            <>
              <h3 className="font-medium">{group.title}</h3>
              <p className="text-sm text-muted-foreground">{group.description}</p>
              <ul className="grid gap-2 md:grid-cols-2">
                {group.shown.map((c) => (
                  <ConnectorCard key={c.id} connector={c} showLink={!project} />
                ))}
              </ul>
            </>
          )}
          {/* Its routes answer 503 until the connector is switched on, so nothing is asked before then (#1124). */}
          {group.id === "venue" && connectors.some((c) => c.id === "speckle" && c.availability === "available") && (
            <VersionedConnections project={project} />
          )}
          {group.id === "automation" && (
            <div className="space-y-2" data-testid="connections">
              <h3 className="text-sm font-medium">{project ? "Project connections" : "Your connections"}</h3>
              {tokens.isLoading && <p className="text-sm">Loading connections…</p>}
              {tokens.error && (
                <p className="text-sm text-destructive" role="alert">
                  Could not load connections: {(tokens.error as Error).message}
                </p>
              )}
              {needsScenes && scenes.isPending && <p role="status" className="text-sm">Checking scene connections…</p>}
              {needsScenes && scenes.isError && (
                <div className="flex flex-wrap items-center gap-2">
                  <p role="alert" className="text-sm text-destructive">Could not load scene-only connections.</p>
                  <Button size="sm" variant="outline" disabled={scenes.isFetching} onClick={() => void scenes.refetch()}>
                    Retry scene connections
                  </Button>
                </div>
              )}
              {tokens.isSuccess && (!needsScenes || scenes.isSuccess) && live.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {project ? "No connections scoped to this project." : (
                    <>No connections. Create a Live link token in <Link href="/settings" className="underline">Settings</Link>.</>
                  )}
                </p>
              )}
              <ul className="divide-y rounded-md border">
                {live.map((t) => {
                  const state = connectionState(t);
                  return (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-3" data-testid={`connection-${t.id}`}>
                      <div className="min-w-0 break-words space-y-0.5">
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
