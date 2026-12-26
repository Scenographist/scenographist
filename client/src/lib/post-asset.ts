import type { User } from "@shared/models/auth";
import { queryClient } from "./queryClient";
import { shownAccount } from "./shown-account";

/** Store a file for the account this page shows. If another tab has signed the
 * browser in to a different one, the Worker answers 401 and stores nothing. */
export function postAsset(body: Blob, type: string, signal?: AbortSignal): Promise<Response> {
  const user = queryClient.getQueryData<User | null>(["/api/auth/user"]);
  return fetch("/api/assets", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": type, ...shownAccount(user?.id) },
    body,
    signal,
  });
}
