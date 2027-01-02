/** In its own file, so a page that only shows a date does not load the export history with it. */
export const packageDate = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
