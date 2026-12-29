import { useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/models/auth";

/**
 * A signed-in session that the server no longer accepts (#149). The query
 * keeps the account it last loaded, so the shell and the open scene stay in
 * place and the status bar asks the user to sign in again instead.
 */
export class SessionExpiredError extends Error {
  constructor() {
    super("Session expired");
    this.name = "SessionExpiredError";
  }
}

async function fetchUser(signedIn: boolean): Promise<User | null> {
  const response = await fetch("/api/auth/user", {
    credentials: "include",
  });

  if (response.status === 401) {
    if (signedIn) throw new SessionExpiredError();
    return null;
  }

  if (!response.ok) {
    throw new Error(`${response.status}: ${response.statusText}`);
  }

  return response.json();
}

async function logout(): Promise<void> {
  const response = await fetch("/api/logout", { method: "POST", credentials: "include" });
  if (!response.ok) throw new Error(`${response.status}: ${response.statusText}`);
  // A full load, so nothing of this account stays in memory.
  window.location.href = "/";
}

export function useAuth() {
  const queryClient = useQueryClient();
  const { data: user, isLoading, error, refetch, isFetching, dataUpdatedAt, errorUpdateCount } = useQuery<User | null>({
    queryKey: ["/api/auth/user"],
    queryFn: () => fetchUser(!!queryClient.getQueryData(["/api/auth/user"])),
    retry: false,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });

  const recheck = useCallback(() => void refetch(), [refetch]);

  const logoutMutation = useMutation({ mutationFn: logout });

  return {
    user,
    isLoading,
    isAuthenticated: !!user,
    /** The session ended while signed in; the last account stays loaded. */
    expired: !!user && error instanceof SessionExpiredError,
    /** The account could not be refreshed; what is shown was loaded earlier. */
    stale: !!user && !!error && !(error instanceof SessionExpiredError),
    /** No account check has answered yet and one failed, which does not mean
     * nobody is signed in. It stays true during a retry, which clears `error`. */
    failed: !dataUpdatedAt && errorUpdateCount > 0,
    checking: isFetching,
    recheck,
    logout: logoutMutation.mutate,
    isLoggingOut: logoutMutation.isPending,
  };
}
