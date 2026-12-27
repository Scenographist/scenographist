import { QueryClient, QueryFunction } from "@tanstack/react-query";

export class ApiResponseError extends Error {
  constructor(message: string, readonly status: number, readonly correlationId: string | null) {
    super(message);
  }
}

/**
 * Whether paid work may have started although the request failed: no answer
 * reached the page, the server broke off, or it says that it already has this
 * press. Any other refusal is final, and the next press is a new one.
 */
export const mayHaveStarted = (error: unknown) =>
  !(error instanceof ApiResponseError) || error.status >= 500 || (error.status === 409 && error.message.includes('"already_submitted"'));

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new ApiResponseError(`${res.status}: ${text}`, res.status, res.headers.get("x-correlation-id"));
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  headers: Record<string, string> = {},
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: data ? { "Content-Type": "application/json", ...headers } : headers,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
  /** Sees each successful answer, for what its headers say. */
  onResponse?: (response: Response) => void;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior, onResponse }) =>
  async ({ queryKey, signal }) => {
    const res = await fetch(queryKey.join("/") as string, {
      credentials: "include",
      signal,
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    onResponse?.(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
