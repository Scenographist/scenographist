/** A credit amount as Settings and More show it. Balances arrive in microcredits. */
export function creditAmount(microcredits: number | null) {
  if (microcredits === null) return "Unavailable";
  const digits = String(microcredits).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return `${digits.slice(0, -6)}${fraction ? "." + fraction : ""}`;
}
