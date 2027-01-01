import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { APPLICATION_NAMES, type ConnectionKind } from "@shared/connector-applications";
import { EXTRA_SCOPES, extraScopes, type ExtraScope } from "@shared/connector-scopes";
import { McpProposalsList } from "./mcp-proposals";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface ApiToken {
  id: string;
  label: string;
  clientKind: ConnectionKind;
  sceneId: string | null;
  /** #142: limited to one project's scenes. */
  projectId?: string | null;
  /** #142: "read" lists and reads scenes only. */
  access?: "read" | "write";
  /** #1287: permissions beyond scenes. */
  scopes?: ExtraScope[];
  /** The token may confirm calls that spend credits itself (#21). */
  allowSpending: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt?: string | null;
}

export const CLIENT_LABELS: Record<ApiToken["clientKind"], string> = {
  other: "Other MCP client",
  ...APPLICATION_NAMES,
};

/**
 * Create, list and revoke the API tokens an MCP client uses to reach /api/mcp (#21). The secret is
 * shown once, right after creation.
 */
export function ApiTokensPanel({ sceneId }: { sceneId?: string }) {
  const client = useQueryClient();
  const { data: tokens = [], isLoading, error } = useQuery<ApiToken[]>({
    queryKey: ["/api/tokens"],
  });
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<ApiToken["clientKind"]>("other");
  const [secret, setSecret] = useState<string | null>(null);
  const [allowSpending, setAllowSpending] = useState(false);
  const [access, setAccess] = useState<"read" | "write">("write");
  const [asked, setAsked] = useState<ExtraScope[]>([]);
  const [projectId, setProjectId] = useState<string>("all");
  // A scene-limited panel already has its scope; otherwise offer projects.
  const projects = useQuery<{ id: string; title: string }[]>({
    queryKey: ["/api/projects"],
    enabled: !sceneId,
  });
  const projectTitle = (id: string | null | undefined) =>
    projects.data?.find((p) => p.id === id)?.title ?? "one project";
  const endpoint = `${location.origin}/api/mcp`;
  const create = useMutation({
    mutationFn: async () =>
      (await (
        await apiRequest("POST", "/api/tokens", {
          label: label.trim() || CLIENT_LABELS[kind],
          clientKind: kind,
          access,
          scopes: extraScopes(asked, access),
          allowSpending: access === "write" && allowSpending,
          ...(sceneId ? { sceneId } : {}),
          ...(!sceneId && projectId !== "all" ? { projectId } : {}),
        })
      ).json()) as ApiToken & { token: string },
    onSuccess: (token) => {
      setSecret(token.token);
      setLabel("");
      setAllowSpending(false);
      setAccess("write");
      setAsked([]);
      setProjectId("all");
      void client.invalidateQueries({ queryKey: ["/api/tokens"] });
      void client.invalidateQueries({ queryKey: ["/api/live-links"] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/tokens/${id}`),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["/api/tokens"] });
      void client.invalidateQueries({ queryKey: ["/api/live-links"] });
    },
  });
  const live = tokens.filter((t) => !t.revokedAt);
  return (
    <div className="rounded-lg border p-4 space-y-4" data-testid="api-tokens-panel">
      <div className="flex items-center gap-3">
        <KeyRound className="h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="font-medium">Live link tokens</p>
          <p className="text-sm text-muted-foreground">
            Lets Claude, ChatGPT or another MCP client read and edit
            your scenes through <code className="font-mono text-xs">{endpoint}</code>. New tokens expire after 30 days.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 max-w-full space-y-1">
          <Label htmlFor="token-kind">Client</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as ApiToken["clientKind"])}>
            <SelectTrigger id="token-kind" className="h-11 w-44 max-w-full sm:h-9" data-testid="select-token-kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(CLIENT_LABELS).map(([value, text]) => (
                <SelectItem key={value} value={value}>
                  {text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 max-w-full space-y-1">
          <Label htmlFor="token-access">Access</Label>
          <Select value={access} onValueChange={(v) => setAccess(v as "read" | "write")}>
            <SelectTrigger id="token-access" className="h-11 w-40 max-w-full sm:h-9" data-testid="select-token-access">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="write">Read and edit</SelectItem>
              <SelectItem value="read">Read only</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {!sceneId && (
          <div className="min-w-0 max-w-full space-y-1">
            <Label htmlFor="token-project">Scenes</Label>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger id="token-project" className="h-11 w-48 max-w-full sm:h-9" data-testid="select-token-project">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All my scenes</SelectItem>
                {(projects.data ?? []).map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="min-w-0 flex-1 basis-40 space-y-1">
          <Label htmlFor="token-label">Label</Label>
          <Input
            id="token-label"
            className="h-11 sm:h-9"
            value={label}
            maxLength={100}
            placeholder={CLIENT_LABELS[kind]}
            onChange={(e) => setLabel(e.target.value)}
            data-testid="input-token-label"
          />
        </div>
        <Button
          className="min-h-11 sm:min-h-9"
          onClick={() => create.mutate()}
          disabled={create.isPending}
          data-testid="button-create-token"
        >
          {create.isPending ? "Creating…" : "Create token"}
        </Button>
      </div>
      <div className="flex items-start gap-2">
        <Switch
          id="token-allow-spending"
          checked={access === "write" && allowSpending}
          disabled={access === "read"}
          onCheckedChange={setAllowSpending}
          data-testid="switch-token-allow-spending"
        />
        <Label htmlFor="token-allow-spending" className="text-sm font-normal leading-snug">
          Allow this token to spend credits. Off: a tool asking to regenerate gets the cost
          and the request waits below for you to approve it.
        </Label>
      </div>
      {EXTRA_SCOPES.map((scope) => {
        const blocked = access === "read" && scope.needsWrite;
        const id = `token-scope-${scope.id.replace(":", "-")}`;
        return (
          <div key={scope.id} className="flex items-start gap-2">
            <Switch
              id={id}
              checked={!blocked && asked.includes(scope.id)}
              disabled={blocked}
              onCheckedChange={(on) => setAsked((now) => (on ? [...now, scope.id] : now.filter((s) => s !== scope.id)))}
              data-testid={`switch-${id}`}
            />
            <Label htmlFor={id} className="text-sm font-normal leading-snug">
              {scope.label}
            </Label>
          </div>
        );
      })}
      {create.isError && (
        <p className="text-sm text-destructive" role="alert">
          Could not create the token: {(create.error as Error).message}
        </p>
      )}
      {secret && (
        <div className="rounded-md border border-amber-500/40 p-3 space-y-2" role="status">
          <p className="text-sm">
            Copy this token now. It is shown once and only its hash is stored.
          </p>
          <div className="flex gap-2">
            <Input readOnly value={secret} className="h-11 font-mono text-xs sm:h-9" data-testid="text-token-secret" />
            <Button
              variant="outline"
              size="icon"
              className="h-11 w-11 shrink-0 sm:h-9 sm:w-9"
              aria-label="Copy token"
              onClick={() => void navigator.clipboard?.writeText(secret)}
            >
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground font-mono break-all">
            Header: Authorization: Bearer {secret.slice(0, 8)}…
          </p>
          <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-8" onClick={() => setSecret(null)}>
            Done
          </Button>
        </div>
      )}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading tokens…</p>
      ) : error ? (
        <p className="text-sm text-destructive">Could not load tokens.</p>
      ) : live.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tokens yet. Assistants that signed in are listed here too.</p>
      ) : (
        <ul className="divide-y text-sm">
          {live.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 py-2" data-testid={`row-token-${t.id}`}>
              <div>
                <p className="font-medium">{t.label}</p>
                <p className="text-xs text-muted-foreground">
                  {CLIENT_LABELS[t.clientKind]} ·{" "}
                  {t.lastUsedAt
                    ? `last used ${new Date(t.lastUsedAt).toLocaleString()}`
                    : "never used"}
                  {t.access === "read" ? " · read only" : ""}
                  {t.sceneId ? " · one scene" : t.projectId ? ` · ${projectTitle(t.projectId)}` : ""}
                  {t.allowSpending ? " · may spend credits" : ""}
                  {EXTRA_SCOPES.filter((s) => t.scopes?.includes(s.id)).map((s) => ` · ${s.label.toLowerCase()}`)}
                  {t.expiresAt && <> · expires <time dateTime={t.expiresAt}>{new Date(t.expiresAt).toLocaleDateString()}</time></>}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 sm:min-h-8"
                onClick={() => revoke.mutate(t.id)}
                disabled={revoke.isPending}
                data-testid={`button-revoke-${t.id}`}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <McpProposalsList sceneId={sceneId} />
    </div>
  );
}
