import type { Confirmation } from "@shared/confirmation";
import { ApiResponseError, apiRequest } from "./queryClient";

/** Presses nobody knows the outcome of. Kept outside the panels, which close when another object is selected. */
const unanswered = new Map<string, string>();

/** Why the server refused paid work (docs/credit-lifecycle.md), if it said so. */
export function refusal(error: unknown): string | null {
  if (!(error instanceof ApiResponseError)) return null;
  try {
    return (JSON.parse(error.message.replace(/^\d{3}:\s*/, "")) as { details?: { reason?: string } }).details?.reason ?? null;
  } catch {
    return null;
  }
}

/** The price on the button no longer holds: read it again before the next press. */
export const priceChanged = (error: unknown) => ["price_changed", "confirmation_required"].includes(refusal(error) ?? "");

/** No reply, a server that broke off, or a first press still being started: the work may exist. */
const maybeStarted = (error: unknown) =>
  !(error instanceof ApiResponseError) || error.status >= 500 || refusal(error) === "already_submitted";

/**
 * Sends paid work with the price the person saw and one id per press
 * (docs/credit-lifecycle.md, "One press, one charge"). A press whose outcome is
 * unknown keeps its id, so pressing again cannot start or charge the work twice.
 */
export async function paidRequest(path: string, body: Record<string, unknown>, credits: number, init?: Parameters<typeof apiRequest>[3]): Promise<Response> {
  const key = JSON.stringify([path, body, credits]);
  const operationId = unanswered.get(key) ?? crypto.randomUUID();
  unanswered.set(key, operationId);
  const confirm: Confirmation = { credits, operationId };
  try {
    const res = await apiRequest("POST", path, { ...body, confirm }, init);
    unanswered.delete(key);
    return res;
  } catch (error) {
    if (!maybeStarted(error)) unanswered.delete(key);
    throw error;
  }
}
