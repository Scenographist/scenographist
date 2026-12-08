// Operator grants (#129): read-only list of GET /api/admin/grants. Granting and
// revoking are remediation actions and arrive with issue #130.
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { StatusLabel } from "@/components/ui/status-label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminGet, isDenied, safeText, type GrantList } from "./api";
import { cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp } from "./parts";

const none = <span className="text-muted-foreground">none</span>;

export function GrantsView({ onDenied }: { onDenied: () => void }) {
  const { data, error, isFetching, refetch } = useQuery<GrantList>({
    queryKey: ["/api/admin/grants"],
    queryFn: ({ signal }) => adminGet<GrantList>("/api/admin/grants", { signal }),
    staleTime: 0,
  });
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
        Read-only. Operators are listed by user id. Granting and revoking access is a remediation action tracked in
        issue #130.
      </p>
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
                {["User id", "State", "Granted at", "Granted by", "Revoked at", "Revoked by", "Reason"].map((c) => (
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
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollRegion>
      )}
    </div>
  );
}
