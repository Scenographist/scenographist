// Pause switches (#1329): what is paused, for whom, and the form that changes it.
import { useEffect, useId, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { queryClient } from "@/lib/queryClient";
import { PLAN_IDS } from "@shared/plans";
import { EVERYONE_ONLY, SWITCHES, SWITCH_REASON_MAX, type ServiceSwitch, type SwitchName } from "@shared/service-switch";
import { AdminActionError, adminGet, adminPost, isDenied, safeText } from "./api";
import { ActionFailed } from "./grants";
import { cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

const KEY = ["/api/admin/switches"] as const;
const EFFECT: Record<SwitchName, string> = {
  generation: "Nobody can start a breakdown, image or 3D job. Accepted jobs finish.",
  sign_ups: "No new account can be made. Existing accounts sign in as before.",
  checkout: "No new payment can be started. Plans already paid for keep working.",
  changes: "Read-only: people can open their work, and everything that would save is refused.",
};
const select = "h-9 w-full rounded-md border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60";
const nameLabel = (name: string) => SWITCHES[name as SwitchName] ?? `Generator ${safeText(name.replace("generation.", ""))}`;
const scopeLabel = (scope: string) => scope === "all" ? "Everyone" : safeText(scope.replace("plan:", "Plan ").replace("account:", "Account "));

interface Change { name: string; scope: string; paused: boolean | null; reason?: string }

function useSetSwitch(onDenied: () => void, done?: () => void) {
  return useMutation({
    mutationFn: (change: Change) => adminPost<{ switches: ServiceSwitch[] }>("/api/admin/switches", change),
    onSuccess: done,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: KEY });
      void queryClient.invalidateQueries({ queryKey: ["/api/notices"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/capabilities"] });
      void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/admin/audit") });
    },
    onError: (error) => {
      if (error instanceof AdminActionError && error.status === 401) onDenied();
    },
  });
}

function SwitchForm({ onDenied }: { onDenied: () => void }) {
  const id = useId();
  const [name, setName] = useState<SwitchName>("generation");
  const [who, setWho] = useState("all");
  const [account, setAccount] = useState("");
  const [paused, setPaused] = useState(true);
  const [reason, setReason] = useState("");
  const set = useSetSwitch(onDenied, () => setReason(""));
  const everyoneOnly = EVERYONE_ONLY.includes(name);
  const scope = everyoneOnly ? "all" : who === "account" ? `account:${account.trim()}` : who;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!set.isPending) set.mutate({ name, scope, paused, ...(reason.trim() && { reason: reason.trim() }) });
  };
  return (
    <form onSubmit={submit} aria-labelledby={`${id}-title`} className="max-w-2xl space-y-3 rounded-md border p-4" data-testid="admin-switch-form">
      <h3 id={`${id}-title`} className="font-serif text-lg">Pause or resume</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${id}-name`} className="text-xs">What</label>
          <select id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value as SwitchName)} aria-describedby={`${id}-effect`} className={select}>
            {Object.entries(SWITCHES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-who`} className="text-xs">For whom</label>
          <select id={`${id}-who`} value={everyoneOnly ? "all" : who} disabled={everyoneOnly} onChange={(e) => setWho(e.target.value)} className={select}>
            <option value="all">Everyone</option>
            {PLAN_IDS.map((plan) => <option key={plan} value={`plan:${plan}`}>Plan {plan}</option>)}
            <option value="account">One account</option>
          </select>
        </div>
        {!everyoneOnly && who === "account" && (
          <div className="space-y-1">
            <label htmlFor={`${id}-account`} className="text-xs">Account id</label>
            <Input id={`${id}-account`} value={account} onChange={(e) => setAccount(e.target.value)} required maxLength={64} autoComplete="off" />
          </div>
        )}
        <div className="space-y-1">
          <label htmlFor={`${id}-state`} className="text-xs">Set to</label>
          <select id={`${id}-state`} value={paused ? "paused" : "on"} onChange={(e) => setPaused(e.target.value === "paused")} className={select}>
            <option value="paused">Paused</option>
            <option value="on">On</option>
          </select>
        </div>
      </div>
      <p id={`${id}-effect`} className="text-xs text-muted-foreground">
        {paused ? EFFECT[name] : "On, even where a wider pause applies."}
      </p>
      <div className="space-y-1">
        <label htmlFor={`${id}-reason`} className="text-xs">Reason, shown to whoever is refused (optional)</label>
        <Input id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={SWITCH_REASON_MAX} autoComplete="off" />
      </div>
      <Button type="submit" size="sm" disabled={set.isPending || scope === "account:"}>
        {set.isPending ? "Saving…" : paused ? "Pause" : "Set to on"}
      </Button>
      {set.isError && <ActionFailed error={set.error} testId="admin-switch-error" />}
      {set.isSuccess && <p role="status" className="text-xs">Saved. It applies to the next request.</p>}
    </form>
  );
}

export function SwitchesView({ onDenied }: { onDenied: () => void }) {
  const query = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => adminGet<{ switches: ServiceSwitch[] }>("/api/admin/switches", { signal }),
    retry: false,
  });
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(KEY, query);
  const denied = isDenied(error);
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  const remove = useSetSwitch(onDenied);
  if (denied) return null;
  return (
    <div className="space-y-4">
      <h2 className="font-serif text-xl">Switches</h2>
      <SwitchForm onDenied={onDenied} />
      {error && <RequestFailed what="The switches" error={error} onRetry={() => void query.refetch()} retrying={query.isFetching} />}
      {!data && !error && <LoadingState label="Loading switches" />}
      {remove.isError && <ActionFailed error={remove.error} testId="admin-switch-remove-error" />}
      {data && (data.switches.length === 0 ? <p className="text-xs text-muted-foreground">Nothing is paused.</p> : (
        <ScrollRegion label="Switches">
          <Table>
            <TableHeader>
              <TableRow>
                {["State", "What", "For whom", "Reason", "Since", "Action"].map((c) => <TableHead key={c} className={head}>{c}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.switches.map((s) => (
                <TableRow key={`${s.name} ${s.scope}`} data-testid="admin-switch-row">
                  <TableCell className={cell}>{s.paused ? "paused" : "on"}</TableCell>
                  <TableCell className={cell}>{nameLabel(s.name)}</TableCell>
                  <TableCell className={cell}>{scopeLabel(s.scope)}</TableCell>
                  <TableCell className={`${cell} min-w-48 whitespace-normal`}>{s.reason ? safeText(s.reason) : "none"}</TableCell>
                  <TableCell className={cell}><Timestamp iso={s.changedAt} /></TableCell>
                  <TableCell className={cell}>
                    <Button type="button" size="sm" variant="outline" disabled={remove.isPending}
                      onClick={() => remove.mutate({ name: s.name, scope: s.scope, paused: null })}
                      aria-label={`Remove: ${nameLabel(s.name)}, ${scopeLabel(s.scope)}`}>
                      Remove
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollRegion>
      ))}
    </div>
  );
}
