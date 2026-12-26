# Password recovery by email (#844)

**Status: built and tested locally, switched off.** The repository has no email
sender. Until the owner sets one up, the login page says recovery is not available
and the API answers 503 to everyone.

## How it works

1. **Email sign-in → Forgot your password?** sends the address to
   `POST /api/auth/password/forgot`. The answer (202) comes before the account is
   looked up, so neither its text nor its timing shows whether the account exists.
2. **The email** has one link: `/login…#reset=<token>`. The token sits after the `#`,
   so it is not sent to a server or in a Referer header. The page removes it from the
   address bar.
3. **The new password** goes to `POST /api/auth/password/reset`. It signs the account
   out everywhere, disconnects its connected apps and cancels its other links. The person then signs in as usual. A sign-in
   that had already checked the old password is refused, and a notice of the change is emailed.

## Rules

| Rule | Value |
| --- | --- |
| Link lifetime | 30 minutes, one use |
| Links per account | 3 usable at a time; more requests get the same answer and no email. If someone else asks for all three, their links reach the mailbox too, and more can be sent once those expire, at most 30 minutes later |
| Requests per network address | the sign-in limit, 10 a minute, shared with sign-in and registration |
| Stored | a hash of the token, never the token |
| Link address | `PUBLIC_ORIGIN` only, never the request's own host |
| Return page | OAuth consent, a Studio or Production checkout, or an app page from a fixed list; anything else is refused |
| Google-only and X-only accounts | no email is sent; they sign in with Google or X |

## Turning it on (owner)

Each step is a separate owner decision; nothing here has been done.

1. Choose a sender. The code expects a Cloudflare `send_email` binding named
   `AUTH_EMAIL`, with a verified sending domain.
2. Set `AUTH_EMAIL_FROM` to the sending address. `PUBLIC_ORIGIN` must also be set.
3. Apply migration `0037_password_resets.sql` before the new Worker.
4. Check one real delivery with a test account. No live email has been sent, so the
   binding's behaviour is **not verified**.

The admin overview lists this as "not configured" until then.

## Limits to know about

- **Connected apps must be connected again.** A reset ends every API token and MCP
  connection, because someone who had the old password could have created one. This
  is the owner's decision of 24 December 2026.
- **Registration does not verify email.** Whoever registers an address may not own it. So
  the first Google sign-in with that address (#1259) removes the password, signs the
  account out everywhere and disconnects its apps. From then on it signs in with Google,
  and no recovery email is sent for it. Projects, scenes and review links stay as they are.
- **After a database restore**, all recovery links are deleted and everyone signs in
  again, but a password changed or removed after the backup goes back to the old one. Affected
  people need to reset it again.

## Tests

```bash
npx vitest run worker/test/password-recovery.test.ts
npx vitest run --config vitest.client.config.ts client/src/pages/login.test.tsx
npx playwright test tests/e2e/password-recovery.spec.ts --trace off
```

They use synthetic accounts and a mail stub.

## Rollback

Unset `AUTH_EMAIL` to switch it off. Reverting the code leaves an unused
`password_resets` table, which is harmless.
