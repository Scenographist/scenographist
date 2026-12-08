# Stripe plan amount display

The public product endpoint retains Stripe's `currency` and integer
`unit_amount`. The landing page decodes those values in their supplied currency;
it does not configure prices, convert currencies or make payment requests.

[Stripe's Price contract](https://docs.stripe.com/api/prices/object#price_object-unit_amount)
defines integer minor units.
[Its currency rules](https://docs.stripe.com/currencies#special-cases) differ
from ISO/ICU defaults for MGA and the ISK/UGX API representations. HUF/TWD
payout restrictions do not make recurring Price values zero-decimal. Explicit
API overrides preserve these distinctions. Integer decomposition and Intl parts
retain the exact supplied amount without floating-point division losing a unit.

Malformed/unsafe amounts and unrecognized currencies remain unavailable.
An explicitly metered unit rate is not shown as a fixed monthly quote. Existing
annual/missing-price/loading/error behavior, layout and checkout redirects stay
intact. This does not add tiered/fractional pricing or account/currency
availability, nor infer live product prices or provider permissions.

Nineteen authored regression cases cover zero-decimal and special currencies,
ordinary cents, zero, large integer precision, invalid data and metered rates;
the existing thirteen landing cases remain. Eleven regressions failed before
correction. Two viewport browser cases intercept the public products request and
verify the rendered currency amounts without Stripe calls. Their numbers are
test data, not plan quotations.
