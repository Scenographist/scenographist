import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useShortcut } from "@/lib/shortcuts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusDot } from "@/components/ui/status-dot";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { Scene } from "@shared/scene";

export interface ReviewLinkSummary {
  id: string;
  sceneId: string;
  takeName: string;
  access: "view" | "comment";
  expiresAt: string | null;
  passwordProtected: boolean;
  visitCount: number;
  lastOpenedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  state: "active" | "expired" | "revoked";
  latestDecision: "approved" | "changes_requested" | null;
  unresolvedComments: number;
}

const EXPIRY = { never: undefined, "24h": 24, "7d": 24 * 7, "30d": 24 * 30 } as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

/**
 * Share sheet (#19): create a link to one take with view or comment access, an
 * expiry and an optional password, and list existing links with visit counts,
 * last opened and revoke. Opened from the project page and from Studio.
 */
export function ShareSheet({
  open,
  onOpenChange,
  projectId,
  sceneId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  sceneId?: string;
}) {
  const client = useQueryClient();
  const scenes = useQuery<Scene[]>({
    queryKey: [`/api/projects/${projectId}/scenes`],
    enabled: open && !!projectId && !sceneId,
  });
  const [chosen, setChosen] = useState<string | undefined>(sceneId);
  useEffect(() => setChosen(sceneId ?? scenes.data?.[0]?.id), [sceneId, scenes.data]);
  const target = sceneId ?? chosen;
  const links = useQuery<ReviewLinkSummary[]>({
    queryKey: [`/api/scenes/${target}/review-links`],
    enabled: open && !!target,
  });
  const [access, setAccess] = useState<"view" | "comment">("comment");
  const [expiry, setExpiry] = useState<keyof typeof EXPIRY>("7d");
  const [password, setPassword] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "working" | "failed">("idle");
  const [error, setError] = useState("");
  const scene = sceneId ? undefined : scenes.data?.find((s) => s.id === target);

  async function create() {
    if (!target) return;
    setState("working");
    setError("");
    try {
      const res = await apiRequest("POST", `/api/scenes/${target}/review-links`, {
        access,
        ...(EXPIRY[expiry] ? { expiresInHours: EXPIRY[expiry] } : {}),
        ...(password ? { password } : {}),
      });
      const body = (await res.json()) as { path: string };
      const url = `${location.origin}${body.path}`;
      setCreated(url);
      setPassword("");
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      setState("idle");
      await client.invalidateQueries({ queryKey: [`/api/scenes/${target}/review-links`] });
    } catch (e) {
      setState("failed");
      setError(e instanceof Error ? e.message : "Could not create the link");
    }
  }
  async function revoke(id: string) {
    await apiRequest("DELETE", `/api/review-links/${id}`);
    await client.invalidateQueries({ queryKey: [`/api/scenes/${target}/review-links`] });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto" data-testid="share-sheet">
        <SheetHeader>
          <SheetTitle>Share for review</SheetTitle>
          <SheetDescription>
            A link to one take that opens without an account. Reviewers see the scene as it is now; later edits do not
            change what the link shows.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 py-4">
          {!sceneId && (
            <div className="space-y-1">
              <Label>Take</Label>
              {scenes.data && scenes.data.length === 0 ? (
                <p className="text-sm text-muted-foreground">This project has no scenes yet. Create one in Studio first.</p>
              ) : (
                <Select value={target} onValueChange={setChosen}>
                  <SelectTrigger data-testid="share-take">
                    <SelectValue placeholder="Choose a scene" />
                  </SelectTrigger>
                  <SelectContent>
                    {scenes.data?.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.title} · revision {s.revision}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {scene && <p className="text-xs text-muted-foreground">Take: revision {scene.revision}</p>}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Access</Label>
              <Select value={access} onValueChange={(v) => setAccess(v as "view" | "comment")}>
                <SelectTrigger data-testid="share-access">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="view">View</SelectItem>
                  <SelectItem value="comment">Comment and decide</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Expires</Label>
              <Select value={expiry} onValueChange={(v) => setExpiry(v as keyof typeof EXPIRY)}>
                <SelectTrigger data-testid="share-expiry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="24h">In 24 hours</SelectItem>
                  <SelectItem value="7d">In 7 days</SelectItem>
                  <SelectItem value="30d">In 30 days</SelectItem>
                  <SelectItem value="never">Never</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="share-password">Password (optional)</Label>
            <Input
              id="share-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 4 characters"
            />
          </div>
          <Button
            className="w-full"
            disabled={!target || state === "working" || (password.length > 0 && password.length < 4)}
            onClick={create}
            data-testid="share-create"
          >
            {state === "working" ? "Creating…" : "Create link"}
          </Button>
          {state === "failed" && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {created && (
            <div className="space-y-1 rounded border p-2">
              <p className="text-xs text-muted-foreground">Copied. This is the only time the link is shown.</p>
              <div className="flex gap-2">
                <Input readOnly value={created} data-testid="share-url" />
                <Button variant="outline" onClick={() => navigator.clipboard?.writeText(created)}>
                  Copy
                </Button>
              </div>
            </div>
          )}
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Links</h3>
          {links.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {links.data?.length === 0 && <p className="text-sm text-muted-foreground">No links yet.</p>}
          <ul className="divide-y border rounded">
            {links.data?.map((l) => (
              <li key={l.id} className="p-2 text-sm flex items-start justify-between gap-2" data-testid="share-link-row">
                <div className="space-y-0.5">
                  <p className="font-medium flex items-center gap-2">
                    <StatusDot status={l.state === "active" ? "final" : "blockout"} />
                    {l.takeName} · {l.access}
                    {l.passwordProtected && " · password"}
                  </p>
                  <p className="text-xs text-muted-foreground font-mono">
                    {l.visitCount} visits · last opened {when(l.lastOpenedAt)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {l.state === "active" ? `Expires ${when(l.expiresAt)}` : l.state}
                    {l.latestDecision && ` · ${l.latestDecision === "approved" ? "Approved" : "Changes requested"}`}
                    {l.unresolvedComments > 0 && ` · ${l.unresolvedComments} open comments`}
                  </p>
                </div>
                {l.state === "active" && (
                  <Button size="sm" variant="ghost" onClick={() => revoke(l.id)}>
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Registers "Share for review" in the shortcut registry and command palette. */
export function useShareShortcut(open: () => void) {
  useShortcut({ id: "review-share", label: "Share for review", key: "mod+shift+s", run: open });
}
