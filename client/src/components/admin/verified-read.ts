import { useEffect, useState } from "react";

/** An earlier view's refusal is not the new session's authorization result. */
export const currentAdminError = <T,>(query: { error: T; isFetchedAfterMount: boolean }): T | null =>
  query.isFetchedAfterMount ? query.error : null;

/** Cached admin data is not permission to render a new view. Wait for a
 * successful server read in this mounted view/key before showing records.
 * After that, a transient refresh failure may retain explicitly dated data;
 * callers still hide everything immediately on an authorization refusal. */
export function useVerifiedAdminData<T>(key: readonly unknown[], query: {
  data: T | undefined; isSuccess: boolean; isFetchedAfterMount: boolean;
}): T | undefined {
  const scope = JSON.stringify(key);
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);
  const fresh = query.isSuccess && query.isFetchedAfterMount;
  useEffect(() => { setVerifiedScope(null); }, [scope]);
  useEffect(() => { if (fresh) setVerifiedScope(scope); }, [scope, fresh]);
  return fresh || verifiedScope === scope ? query.data : undefined;
}
