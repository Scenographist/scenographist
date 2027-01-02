import { CREDIT_LOTS_LISTED, type FundedCredits } from "@shared/credit-account";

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

/** A refund takes its credits back even while a request has them reserved. */
export const isShort = ({ lots, reserved }: FundedCredits) =>
  !!lots && lots.length < CREDIT_LOTS_LISTED && lots.reduce((sum, lot) => sum + lot.remaining, 0) < reserved;

/** Why paid work waits. More than one of these can be true at once. */
export const DISPUTED = "A payment on this account is disputed. New paid work is paused until the dispute is decided.";
export const OWED = "A payment was taken back after its credits were used. New credits cover what is owed first, and new paid work is paused until then.";
/** Why nothing is available, when nothing is owed. */
export const noneLeft = (account: FundedCredits) =>
  isShort(account) ? "More credits are reserved than are left, because credits were taken back."
    : account.reserved > 0 ? "Every credit left is reserved for requests that are not settled yet." : "No credits are left.";
