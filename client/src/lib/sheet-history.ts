// Field sheets own one same-URL history entry while they are open, so the
// Android back button, the iOS back swipe and the browser's Back close the
// sheet instead of leaving Studio (#156). Closing by Escape, Close or an
// action removes that entry again; navigation that follows a close waits for
// the removal, or its URL would be overwritten by the restored entry.
// Only marks our history entry; crypto.randomUUID is missing on plain-http LAN origins.
let serial = 0;
let own: string | null = null;
let pending: Promise<void> | null = null;

const onTop = () => !!own && (history.state as { fieldSheet?: string } | null)?.fieldSheet === own;

/** Add the sheet's entry, once per open sheet. */
export function openSheetEntry() {
  if (onTop()) return;
  own = `${Date.now().toString(36)}-${++serial}`;
  history.pushState({ ...(history.state ?? {}), fieldSheet: own }, "");
}

/** True when a Back has just removed this sheet's entry. */
export function sheetEntryLeft() {
  if (!own || onTop()) return false;
  own = null;
  return true;
}

/** Remove the sheet's entry if it is still on top; resolves once it is gone. */
export function closeSheetEntry(): Promise<void> {
  if (pending) return pending;
  if (!onTop()) { own = null; return Promise.resolve(); }
  pending = new Promise<void>(resolve => {
    const done = () => { removeEventListener("popstate", done); own = null; pending = null; resolve(); };
    addEventListener("popstate", done);
    history.back();
  });
  return pending;
}

/** Forget the entry without moving history, e.g. when Studio unmounts. */
export function dropSheetEntry() { if (!pending) own = null; }

/** A sheet entry with no open sheet (reached by Forward, or left on top by a
 * reload) would make the next Back a no-op. Step back past it; it is the same
 * document and URL, so nothing reloads and no stale sheet reopens. */
export function skipStaleSheetEntry() {
  if (pending) return;
  const id = (history.state as { fieldSheet?: string } | null)?.fieldSheet;
  if (id && id !== own) history.back();
}
