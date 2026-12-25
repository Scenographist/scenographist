/** The token of an emailed recovery link, /login…#reset=…, if this is one. */
export function readResetToken(): string | null {
  if (typeof window === "undefined" || window.location.pathname !== "/login") return null;
  return /^#reset=([A-Za-z0-9_-]{1,200})$/.exec(window.location.hash)?.[1] ?? null;
}

/** Take the token out of the address bar, so it does not stay in history or a copied URL. */
export function hideResetToken() {
  if (readResetToken())
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}
