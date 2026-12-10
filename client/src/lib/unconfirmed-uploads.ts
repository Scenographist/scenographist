/**
 * D8 (owner decision, #158): pending photos are retried in memory only. Their
 * bytes are never kept on the device. Only the names of files that were not
 * confirmed are kept for this tab, so a reload can say which ones to upload
 * again. A project the signed-in account does not own is never shown.
 */
export interface UnconfirmedUpload {
  projectId: string;
  name: string;
  size: number;
}

const KEY = "scenographist:files:unconfirmed";

export function readUnconfirmed(): UnconfirmedUpload[] {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is UnconfirmedUpload =>
      !!item && typeof item.projectId === "string" && typeof item.name === "string" && typeof item.size === "number");
  } catch {
    return [];
  }
}

export function writeUnconfirmed(items: UnconfirmedUpload[]): void {
  try {
    if (items.length) window.sessionStorage.setItem(KEY, JSON.stringify(items));
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage unavailable: the before-unload warning still applies.
  }
}
