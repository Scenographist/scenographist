import { QueryClient, type QueryFilters, QueryFunction } from "@tanstack/react-query";

export class ApiResponseError extends Error {
  constructor(message: string, readonly status: number, readonly correlationId: string | null) {
    super(message);
  }
}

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
  signal?: AbortSignal,
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: data ? { "Content-Type": "application/json", ...headers } : headers,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
    signal,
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

/**
 * Read again after a change. A first read that is still under way may have
 * looked before the change was stored, and invalidating alone would wait for
 * that answer and keep it. So it is dropped first.
 */
export async function readAgain(filters: QueryFilters) {
  await queryClient.cancelQueries(filters);
  await queryClient.invalidateQueries(filters);
}
