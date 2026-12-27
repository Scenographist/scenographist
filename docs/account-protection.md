# Protecting accounts

**Status: built, not deployed.**

## Wrong passwords (#1265)

Ten attempts are free. After that each wrong password starts a wait: 30 seconds, then twice as long each
time, up to 15 minutes. It counts per account, from any address. A right password clears it, and so does a day.

- During a wait nothing is checked, so the right password has to wait too. Someone who knows an address can
  make its owner wait, for up to 15 minutes at a time. Open sessions and Google sign-in keep working.
- An address without an account gets the same answer. Only a hash of the address is stored, for a day or two.
- The answer is 429 with `Retry-After`, `details.reason: "sign_in_wait"` and `details.retryAfter` in seconds.

## Spending limits for tokens (#1264)

A token that may spend can have two limits of its own, chosen when it is made: `spendLimitTotal` and
`spendLimitDay`, in credits. A day is a UTC day. Without them it works as before.

- Only what the token confirms itself counts, at the price of the whole proposal. What the person approves
  in the app does not.
- Past the limit the answer is 403 with `reason: "token_spend_limit"`. The proposal keeps waiting for the person.
- `GET /api/tokens` has both limits and `spentByToken`.

A default limit, and whether tokens may spend at all, is the owner's decision (#1310).

## Review links (#1267)

`shared/review-policy.ts` has four values. All are undecided (#1315), and links work as before.

| Value | When set |
| --- | --- |
| `defaultHours` | How long a link works when nothing was chosen |
| `longestHours` | A longer link, or one without an end, is refused: 400, `link_too_long` |
| `commentsPerLink`, `commentsPerLinkPerDay` | The next comment is refused: 429, `comment_limit` |

`expiresInHours: null` now means "no end". **Before a default is set,** the share window has to send that
for "No expiry". Today it leaves the field out, which would then mean the default.

## Not built, because the owner has to decide first

- Email verification and a check against scripts at sign-up (#1305).
- Restricting or suspending an account (#1308).
- Recording which terms were accepted (#1306).
