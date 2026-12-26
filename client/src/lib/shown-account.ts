import { SHOWN_ACCOUNT_HEADER } from "@shared/scene-creation";

/** Names the account this page shows. If another tab has signed the browser in to
 * a different one, the Worker refuses instead of storing this one's work there. */
export const shownAccount = (id?: string): Record<string, string> => (id ? { [SHOWN_ACCOUNT_HEADER]: id } : {});
