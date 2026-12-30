import type { FundedCredits } from "@shared/credit-account";

/** A credit amount as Settings and More show it, to the last microcredit. Balances arrive in microcredits. */
export function creditAmount(microcredits: number) {
  const digits = String(Math.abs(microcredits)).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return `${microcredits < 0 ? "−" : ""}${digits.slice(0, -6)}${fraction ? "." + fraction : ""}`;
}

/** The whole state of a balance in one line. A paused, owed or reserved balance never reads as a plain number. */
export function creditSummary({ available, reserved, debt = 0, frozen, held }: FundedCredits) {
  return [
    `Credits ${creditAmount(available)}`,
    frozen && "payment disputed",
    debt > 0 && `${creditAmount(debt)} owed`,
    !available && reserved > 0 && `${creditAmount(reserved)} reserved`,
    !!held?.count && `${held.count === 1 ? "1 request" : `${held.count} requests`} held for checking`,
  ].filter(Boolean).join(" · ");
}
