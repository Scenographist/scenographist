import { apiRequest } from "./queryClient";
import { outcomeUnknown, refusalDetails } from "./request-reason";
import type { ShownPrice } from "./run-outcome";

/** Presses nobody knows the outcome of. Kept outside the panels, which close when another object is selected. */
const unanswered = new Map<string, string>();

/** The price on the button no longer holds: read it again before the next press. */
export const priceChanged = (error: unknown) => ["price_changed", "confirmation_required"].includes(String(refusalDetails(error)?.reason));

/** A breakdown that failed says which one it is: it ran, and another try is a new one. */
const unknown = (error: unknown) => {
  const details = refusalDetails(error);
  return details?.reason === "in_progress" || (outcomeUnknown(error) && !details?.breakdownId);
};

/**
 * Sends paid work with the price the person saw and one id per press
 * (docs/credit-lifecycle.md, "The price a person confirms"). A press whose
 * outcome is unknown keeps its id, so pressing again cannot start or charge the
 * work twice. Without a price nothing is agreed, and the server decides.
 */
export async function paidRequest(path: string, body: Record<string, unknown>, price: ShownPrice | null | undefined, headers?: Record<string, string>): Promise<Response> {
  const key = JSON.stringify([path, body, price]);
  const operationId = unanswered.get(key) ?? crypto.randomUUID();
  unanswered.set(key, operationId);
  try {
    const res = await apiRequest("POST", path, { ...body, ...(price ? { prices: [{ credits: price.credits, provider: price.provider }] } : {}), operationId }, headers);
    unanswered.delete(key);
    return res;
  } catch (error) {
    if (!unknown(error)) unanswered.delete(key);
    throw error;
  }
}
