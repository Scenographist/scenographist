import type { ProjectFile } from "@shared/files";

export type FileSort = "modified" | "name" | "size";

/** The orders Files offers (#154). `hint` says which end comes first. */
export const FILE_SORTS: readonly { value: FileSort; label: string; hint: string }[] = [
  { value: "modified", label: "Modified", hint: "Modified, newest first" },
  { value: "name", label: "Name", hint: "Name, A to Z" },
  { value: "size", label: "Size", hint: "Size, largest first" },
];

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** An unreadable size or date goes last instead of upsetting the order. */
const known = (value: number) => (Number.isFinite(value) ? value : -1);

/** A sorted copy; equal files fall back to their names, so the order is stable. */
export function sortFiles<T extends Pick<ProjectFile, "name" | "size" | "createdAt">>(files: readonly T[], sort: FileSort): T[] {
  return [...files].sort((a, b) =>
    (sort === "modified" ? known(Date.parse(b.createdAt)) - known(Date.parse(a.createdAt))
      : sort === "size" ? known(b.size) - known(a.size)
      : 0) || names.compare(a.name, b.name));
}
