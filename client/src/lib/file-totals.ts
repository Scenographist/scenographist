/** The sum of the file sizes, or null when any size is not a whole, non-negative number. */
export function measuredBytes(files: unknown): number | null {
  if (!Array.isArray(files)) return null;
  let total = 0;
  for (const file of files) {
    const size = (file as { size?: unknown } | null)?.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return null;
    total += size;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}
