/** Decode the Price API's integer minor units; never set or convert a price.
 * https://docs.stripe.com/api/prices/object#price_object-unit_amount
 * https://docs.stripe.com/currencies#special-cases
 */
export function formatStripeUnitAmount(
  amount: unknown,
  currency: unknown,
): string | null {
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    typeof currency !== "string" ||
    !/^[a-z]{3}$/i.test(currency)
  )
    return null;
  const code = currency.toUpperCase();
  try {
    if (
      !new Intl.DisplayNames(["en"], { type: "currency", fallback: "none" }).of(
        code,
      )
    )
      return null;
    const isoDigits = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).resolvedOptions().maximumFractionDigits;
    if (isoDigits === undefined) return null;
    // Stripe differs from ISO/ICU for these API representations. HUF/TWD
    // payout-only restrictions do not change the units of a recurring Price.
    const digits =
      code === "MGA"
        ? 0
        : ["ISK", "UGX", "HUF", "TWD"].includes(code)
          ? 2
          : isoDigits;
    const divisor = BigInt(10 ** digits),
      minor = BigInt(amount);
    const fraction = minor % divisor;
    const formatter = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: fraction === BigInt(0) ? 0 : digits,
      maximumFractionDigits: digits,
    });
    // Keep the supplied integer exact, including at the safe-integer boundary;
    // floating-point division can discard a minor unit before Intl formats it.
    return formatter
      .formatToParts(minor / divisor)
      .map((part) =>
        part.type === "fraction"
          ? fraction.toString().padStart(digits, "0")
          : part.value,
      )
      .join("");
  } catch {
    return null;
  }
}
