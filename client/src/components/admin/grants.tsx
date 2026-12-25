// Operator grants (#129, #130): the list from GET /api/admin/grants, a form to
// grant access by user id, and a per-row revoke. Both actions need a reason,
// and the server decides whether they are allowed.
import { useEffect, useId, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusLabel } from "@/components/ui/status-label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { queryClient } from "@/lib/queryClient";
import { AdminActionError, adminGet, adminPost, isDenied, safeText, type Grant, type GrantList } from "./api";
import { cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

const none = <span className="text-muted-foreground">none</span>;

function refreshAfterChange() {
  void queryClient.invalidateQueries({ queryKey: ["/api/admin/grants"] });
  void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/admin/audit") });
}

/** A refused action, with the server's reason and correlation id. */
export function ActionFailed({ error, testId }: { error: unknown; testId: string }) {
  const known = error instanceof AdminActionError ? error : null;
  return (
    <div role="alert" className="text-xs text-destructive" data-testid={testId}>
      <p>
        {known ? known.message : "The request failed."}
        {known?.status ? ` (HTTP ${known.status})` : ""}
      </p>
      {known?.correlationId && (
        <p className="text-muted-foreground">
          Correlation id <code className="break-all">{safeText(known.correlationId)}</code>
        </p>
      )}
    </div>
  );
}

function GrantForm({ onDenied }: { onDenied: () => void }) {
  const id = useId();
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const grant = useMutation({
    mutationFn: (body: { userId: string; reason: string }) => adminPost<{ grant: Grant }>("/api/admin/grants", body),
    onSuccess: (_data, body) => {
      setDone(body.userId);
      setUserId("");
      setReason("");
      refreshAfterChange();
    },
    onError: (error) => {
      if (error instanceof AdminActionError && error.status === 401) onDenied();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setDone(null);
    grant.mutate({ userId: userId.trim(), reason: reason.trim() });
  };
  return (
    <form onSubmit={submit} aria-labelledby={`${id}-title`} className="max-w-2xl space-y-3 rounded-md border p-4" data-testid="admin-grant-form">
      <h3 id={`${id}-title`} className="font-serif text-lg">
        Grant operator access
      </h3>
      <p className="text-xs text-muted-foreground">
        The user must already have signed in with Google. Access is bound to that Google identity.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${id}-user`} className="text-xs">
            User id
          </label>
          <Input id={`${id}-user`} value={userId} onChange={(e) => setUserId(e.target.value)} required maxLength={100} autoComplete="off" />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-reason`} className="text-xs">
            Reason
          </label>
          <Input id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} autoComplete="off" />
        </div>
      </div>
      <Button type="submit" size="sm" disabled={grant.isPending || !userId.trim() || !reason.trim()}>
        {grant.isPending ? "Granting…" : "Grant access"}
      </Button>
      {grant.isError && <ActionFailed error={grant.error} testId="admin-grant-error" />}
      {done && !grant.isError && (
        <p role="status" className="text-xs" data-testid="admin-grant-done">
          Access granted to {safeText(done)}.
        </p>
      )}
    </form>
  );
}

interface EndedAccess { userId: string; sessionsEnded: number; appsEnded: number }

/** Offboarding (#580): two steps, because it interrupts the person's work at once. */
function EndAccessForm({ onDenied }: { onDenied: () => void }) {
  const id = useId();
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const end = useMutation({
    mutationFn: (body: { userId: string; reason: string }) =>
      adminPost<{ ended: EndedAccess }>(`/api/admin/users/${encodeURIComponent(body.userId)}/end-access`, { reason: body.reason }),
    onSuccess: () => {
      setUserId("");
      setReason("");
      refreshAfterChange();
    },
    onError: (error) => {
      if (error instanceof AdminActionError && error.status === 401) onDenied();
    },
    onSettled: () => setConfirming(false),
  });
  const ended = end.data?.ended;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (confirming) end.mutate({ userId: userId.trim(), reason: reason.trim() });
        else {
          end.reset();
          setConfirming(true);
        }
      }}
      aria-labelledby={`${id}-title`}
      className="max-w-2xl space-y-3 rounded-md border p-4"
      data-testid="admin-end-access-form"
    >
      <h3 id={`${id}-title`} className="font-serif text-lg">
        End a person&apos;s access
      </h3>
      <p className="text-xs text-muted-foreground">
        Signs them out everywhere and disconnects their apps. It does not remove operator access or close the account:
        they can sign in again.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${id}-user`} className="text-xs">
            Person&apos;s user id
          </label>
          <Input id={`${id}-user`} value={userId} onChange={(e) => { setUserId(e.target.value); setConfirming(false); }} required maxLength={100} autoComplete="off" />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-reason`} className="text-xs">
            Reason for ending access
          </label>
          <Input id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} autoComplete="off" />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant={confirming ? "destructive" : "outline"} disabled={end.isPending || !userId.trim() || !reason.trim()}>
          {end.isPending ? "Ending…" : confirming ? "Confirm end access" : "End access"}
        </Button>
        {confirming && !end.isPending && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        )}
      </div>
      {end.isError && <ActionFailed error={end.error} testId="admin-end-access-error" />}
      {ended && (
        <p role="status" className="text-xs" data-testid="admin-end-access-done">
          Access ended for {safeText(ended.userId)}: {ended.sessionsEnded} sign-ins and {ended.appsEnded} connected apps.
        </p>
      )}
    </form>
  );
}

function RevokeCell({ userId, onDenied }: { userId: string; onDenied: () => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const revoke = useMutation({
    mutationFn: (body: { reason: string }) =>
      adminPost<{ grant: Grant }>(`/api/admin/grants/${encodeURIComponent(userId)}/revoke`, body),
    onSuccess: () => {
      setOpen(false);
      setReason("");
      refreshAfterChange();
    },
    onError: (error) => {
      if (error instanceof AdminActionError && error.status === 401) onDenied();
    },
  });
  if (!open)
    return (
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} aria-label={`Revoke access for ${safeText(userId)}`}>
        Revoke
      </Button>
    );
  return (
    <form
      className="flex min-w-56 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        revoke.mutate({ reason: reason.trim() });
      }}
    >
      <label htmlFor={`${id}-reason`} className="text-xs">
        Reason for revoking {safeText(userId)}
      </label>
      <p className="text-xs text-muted-foreground" data-testid="admin-revoke-effect">
        This also signs them out everywhere and revokes all their connector and API tokens. Their account stays.
      </p>
      <Input id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} autoComplete="off" />
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="destructive" disabled={revoke.isPending || !reason.trim()}>
          {revoke.isPending ? "Revoking…" : "Confirm revoke"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); revoke.reset(); }}>
          Cancel
        </Button>
      </div>
      {revoke.isError && <ActionFailed error={revoke.error} testId="admin-revoke-error" />}
    </form>
  );
}

export function GrantsView({ onDenied }: { onDenied: () => void }) {
  const query = useQuery<GrantList>({
    queryKey: ["/api/admin/grants"],
    queryFn: ({ signal }) => adminGet<GrantList>("/api/admin/grants", { signal }),
    staleTime: 0,
  });
  const { isFetching, refetch } = query;
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(["/api/admin/grants"], query);
  const denied = isDenied(error);
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  if (denied) return null;
  const grants = data && Array.isArray(data.grants) ? data.grants : null;
  return (
    <div className="space-y-4">
      <h2 className="font-serif text-xl">Operator grants</h2>
      <p className="max-w-2xl text-xs text-muted-foreground" data-testid="admin-grants-note">
        Operators are listed by user id. Granting and revoking access each need a reason and are recorded in the
        audit history. The last usable grant cannot be revoked.
      </p>
      <GrantForm onDenied={onDenied} />
      <EndAccessForm onDenied={onDenied} />
      {error ? (
        <RequestFailed what="The operator grants" error={error} onRetry={() => void refetch()} retrying={isFetching} />
      ) : !data ? (
        <LoadingState label="Loading operator grants" />
      ) : grants === null ? (
        <p className="rounded-md border p-4 text-xs text-muted-foreground">The server did not report a list of grants.</p>
      ) : grants.length === 0 ? (
        <p className="rounded-md border p-4 text-xs text-muted-foreground" data-testid="admin-grants-empty">
          No operator grants are recorded.
        </p>
      ) : (
        <ScrollRegion label="Operator grants">
          <Table>
            <caption className="sr-only">Operator grants</caption>
            <TableHeader>
              <TableRow>
                {["User id", "State", "Granted at", "Granted by", "Revoked at", "Revoked by", "Reason", "Action"].map((c) => (
                  <TableHead key={c} scope="col" className={head}>
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {grants.map((grant, i) => (
                <TableRow key={`${grant.userId}-${grant.grantedAt}-${i}`} data-testid="admin-grant-row">
                  <TableCell className={cell}>{safeText(grant.userId)}</TableCell>
                  <TableCell className={cell}>
                    <StatusLabel>{grant.revokedAt ? "revoked" : "active"}</StatusLabel>
                  </TableCell>
                  <TableCell className={cell}>
                    <Timestamp iso={grant.grantedAt} />
                  </TableCell>
                  <TableCell className={cell}>{safeText(grant.grantedBy) || none}</TableCell>
                  <TableCell className={cell}>{grant.revokedAt ? <Timestamp iso={grant.revokedAt} /> : none}</TableCell>
                  <TableCell className={cell}>{safeText(grant.revokedBy) || none}</TableCell>
                  <TableCell className="min-w-48 px-2 py-1.5 text-xs">{safeText(grant.reason) || none}</TableCell>
                  <TableCell className="px-2 py-1.5 text-xs">
                    {grant.revokedAt || typeof grant.userId !== "string" ? none : <RevokeCell userId={grant.userId} onDenied={onDenied} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollRegion>
      )}
    </div>
  );
}
