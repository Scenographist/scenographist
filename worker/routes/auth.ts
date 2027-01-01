import { PAID_PLANS } from "../../shared/plans";
import { Hono, type Context } from "hono";
import { newAccountsPaused } from "../services/switches";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../env";
import { isCommonPassword } from "../lib/common-passwords";
import { hashPassword, verifyPassword } from "../lib/password";
import { createSession, destroySession, getSession, SESSION_COOKIE } from "../auth/session";
import { randomToken, codeChallenge, storeOAuthState, takeOAuthState } from "../auth/oauth";
import { PRIVILEGED_COLUMN, redactPrivileged, toSessionUser, type UserRow } from "../db/rows";
import { rateLimit } from "../middleware/rateLimit";
import { beginSignIn, signInSucceeded } from "../services/sign-in-guard";
import { badRequest, unauthorized, capabilityRefused, ApiError } from "../lib/errors";
import { secureId, now } from "../lib/ids";
import { recordAuthEvent } from "../middleware/telemetry";
import { linkGoogle } from "../services/google-link";
import { waiting } from "../services/notifications";
import { bootstrapSuperAdmin, isSuperAdminSession } from "../services/admin/grants";
import { deleteCookie, getCookie } from "hono/cookie";
import { OAUTH_RESUME_COOKIE } from "../services/oauth";
import { recoveryOrigin, resetPassword, sendGoogleLinkedNotice, sendPasswordChangedNotice, sendRecoveryLink } from "../services/password-recovery";
import { isAppPage } from "../../shared/sign-in-return";
import type { SignInError } from "../../shared/sign-in-errors";

const auth = new Hono<AppEnv>();

/** bcrypt hash of a throwaway string; see the login handler for why. */
const DUMMY_HASH = "$2b$10$n9hkPdAq38uh/I79cvIlcO2oDkRB9Vy1URUqarQ71RSoPvaZpC6QG";

/** A new password. Existing ones keep working. */
const newPassword = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .refine((password) => !isCommonPassword(password), "This password is one of the first that attackers try. Choose another one.");

const registerSchema = z
  .object({
    email: z.string().email("Invalid email address"),
    password: newPassword,
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().email("Invalid email address"),
    password: z.string().min(1, "Password is required"),
  })
  .strict();

const forgotSchema = z
  .object({
    email: z.string().email("Invalid email address").max(320),
    returnTo: z
      .discriminatedUnion("next", [
        z.object({ next: z.literal("oauth") }).strict(),
        z.object({ next: z.literal("checkout"), tier: z.enum(PAID_PLANS) }).strict(),
        z.object({ next: z.literal("page"), path: z.string().refine(isAppPage, "Unknown page") }).strict(),
      ])
      .optional(),
  })
  .strict();

const resetSchema = z
  .object({
    token: z.string().min(1).max(200),
    password: registerSchema.shape.password,
  })
  .strict();

/** Both auth entry points are throttled — the Express build throttled neither. */
auth.use("/api/auth/login", rateLimit("RL_AUTH"));
auth.use("/api/auth/register", rateLimit("RL_AUTH"));
auth.use("/api/auth/password/*", rateLimit("RL_AUTH"));

auth.post("/api/auth/register", async (c) => {
  const parsed = registerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  }
  const { email, password, firstName, lastName } = parsed.data;
  const normalizedEmail = email.toLowerCase();

  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?")
    .bind(normalizedEmail)
    .first<{ id: string }>();
  if (existing) {
    throw new ApiError(409, "Email already registered");
  }

  const userId = secureId();
  const passwordHash = await hashPassword(password);
  const timestamp = now();

  const row = await c.env.DB.prepare(
    `INSERT INTO users (id, email, password_hash, first_name, last_name,
                        auth_provider, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'email', ?, ?)
     ON CONFLICT (email) DO NOTHING RETURNING *`,
  )
    .bind(
      userId,
      normalizedEmail,
      passwordHash,
      firstName ?? null,
      lastName ?? null,
      timestamp,
      timestamp,
    )
    .first<UserRow>();

  // Another request registered the address while this one hashed its password.
  if (!row) throw new ApiError(409, "Email already registered");

  // Someone may have linked Google to this address since the row was written (#1259).
  if (!(await createSession(c, row.id, "password", undefined, passwordHash)))
    throw new ApiError(409, "Email already registered");
  recordAuthEvent(c, "signin.success.password");
  return c.json(toSessionUser(row), 201);
});

auth.post("/api/auth/login", async (c) => {
  const parsed = loginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  }
  const { email, password } = parsed.data;

  const wait = await beginSignIn(c.env.DB, email);
  if (wait) {
    recordAuthEvent(c, "signin.failure.password");
    c.header("Retry-After", String(wait));
    throw new ApiError(429, "Too many wrong passwords for this account. Wait a little, then try again.", { reason: "sign_in_wait", retryAfter: wait });
  }

  const row = await c.env.DB.prepare(`SELECT u.*, ${PRIVILEGED_COLUMN} FROM users u WHERE u.email = ?`)
    .bind(email.toLowerCase())
    .first<UserRow & { privileged: number }>();

  // Same message whether the account is missing or the password is wrong, so
  // the endpoint cannot be used to enumerate registered emails.
  const invalid = unauthorized("Invalid email or password");
  const failed = (error: ApiError) => {
    recordAuthEvent(c, "signin.failure.password");
    return error;
  };

  if (!row) {
    // Compare against a real hash so a missing account doesn't return
    // measurably faster than a wrong password. It must be well-formed —
    // bcrypt rejects a malformed hash in ~1ms instead of the ~80ms a genuine
    // comparison takes, which would leak exactly the signal this hides.
    await verifyPassword(password, DUMMY_HASH);
    throw failed(invalid);
  }

  if (!row.password_hash) {
    throw failed(unauthorized("Please sign in with your social account"));
  }

  if (!(await verifyPassword(password, row.password_hash))) {
    throw failed(invalid);
  }

  // A password reset that finished since the row was read must not leave this session behind.
  if (!(await createSession(c, row.id, "password", undefined, row.password_hash))) throw failed(invalid);
  await signInSucceeded(c.env.DB, email);
  recordAuthEvent(c, "signin.success.password");
  return c.json(redactPrivileged(toSessionUser(row), row.privileged));
});

/** Ask for a recovery link. The answer is the same whether or not one is sent. */
auth.post("/api/auth/password/forgot", async (c) => {
  const parsed = forgotSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  }
  const origin = recoveryOrigin(c.env);
  if (!origin) {
    throw capabilityRefused("Password recovery by email is not set up here yet", "sign-in.recovery", c.env.AUTH_EMAIL ? "setting_missing" : "binding_missing");
  }
  c.executionCtx.waitUntil(
    sendRecoveryLink(c.env, origin, parsed.data.email, parsed.data.returnTo).catch(() => {
      console.error("Password recovery request failed");
    }),
  );
  return c.json({ message: "If this address has an account with a password, a link is on its way." }, 202);
});

/** Set a new password with a link. Signs nobody in: the person signs in with it next. */
auth.post("/api/auth/password/reset", async (c) => {
  const parsed = resetSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  }
  const email = await resetPassword(c.env, parsed.data.token, parsed.data.password);
  if (!email) {
    throw new ApiError(410, "This link has expired or was already used. Ask for a new one.");
  }
  c.executionCtx.waitUntil(sendPasswordChangedNotice(c.env, email));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ message: "Password changed" });
});

/**
 * Current user. Returns 401 rather than throwing so the client's auth probe
 * can treat "not logged in" as an ordinary state.
 */
auth.get("/api/auth/user", async (c) => {
  const session = await getSession(c, { leaving: true });
  if (!session) return c.json({ message: "Not authenticated" }, 401);
  // True only for this session, not for the account: see services/admin/grants.ts.
  // requireSuperAdmin refuses any request carrying an Authorization header
  // (bearer tokens never reach the console), so the flag does too: otherwise
  // it would advertise a console the same request cannot open.
  const isSuperAdmin =
    !c.req.header("Authorization") && (await isSuperAdminSession(c.env, session.user.id, session.auth));
  // Set while the account waits to be deleted: every other route then refuses, and the app offers to cancel.
  return c.json({ ...session.user, isSuperAdmin, waiting: await waiting(c.env, session.user.id), ...(session.deleteAfter ? { deleteAfter: session.deleteAfter } : {}) });
});

auth.post("/api/logout", async (c) => {
  await destroySession(c);
  return c.json({ message: "Logged out successfully" });
});

/** Google and X sign-in are page visits: whatever goes wrong, the person lands on the form, not on JSON (#1120). */
const backToLogin = (c: Context<AppEnv>, error: SignInError) => c.redirect(`/login?error=${error}`);

/** An unexpected error is logged as usual by the app's error handler; only the answer changes. */
const failsToLogin = (provider: "google" | "twitter") => createMiddleware<AppEnv>(async (c, next) => {
  await next();
  if (!c.error) return;
  recordAuthEvent(c, `signin.failure.${provider}`);
  c.res = backToLogin(c, `${provider}_failed`);
  c.res.headers.delete("Content-Type");
});
for (const provider of ["google", "twitter"] as const) {
  auth.use(`/api/auth/${provider}`, failsToLogin(provider));
  auth.use(`/api/auth/${provider}/callback`, failsToLogin(provider));
}

/* ---------------------------------------------------------------------------
 * Google OAuth 2.0
 * ------------------------------------------------------------------------ */

function googleRedirectUri(c: { req: { url: string } }): string {
  return new URL("/api/auth/google/callback", c.req.url).toString();
}

auth.get("/api/auth/google", async (c) => {
  const clientId = c.env.GOOGLE_CLIENT_ID;
  if (!clientId || !c.env.GOOGLE_CLIENT_SECRET) {
    return backToLogin(c, "google_unavailable");
  }

  // Random state, echoed back by Google and compared on return: without it an
  // attacker can complete an OAuth flow against a victim's session.
  const state = randomToken();
  storeOAuthState(c, state);

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", googleRedirectUri(c));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);

  return c.redirect(url.toString());
});

/**
 * Google's userinfo answer, validated rather than cast (ported from #165).
 * `sub` is the stable identity every grant binds to, so it must be a
 * non-empty printable-ASCII string within the column's 255-character limit.
 * `email_verified` is read as verified only when it is the boolean `true`; a
 * string "true" or any other value counts as unverified.
 */
const googleProfileSchema = z.object({
  sub: z.string().min(1).max(255).regex(/^[\x21-\x7e]+$/),
  email: z.string().optional(),
  email_verified: z.unknown().optional(),
  given_name: z.string().optional(),
  family_name: z.string().optional(),
  picture: z.string().optional(),
});

auth.get("/api/auth/google/callback", async (c) => {
  const clientId = c.env.GOOGLE_CLIENT_ID;
  const clientSecret = c.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return backToLogin(c, "google_unavailable");
  }

  const code = c.req.query("code");
  const { ok } = takeOAuthState(c, c.req.query("state"));

  const failed = (why: SignInError = "google_failed") => {
    recordAuthEvent(c, "signin.failure.google");
    return backToLogin(c, why);
  };

  if (ok && c.req.query("error") === "access_denied") return failed("google_cancelled");

  if (!code || !ok) return failed();

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: googleRedirectUri(c),
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) {
    console.error("Google token exchange failed:", tokenRes.status);
    return failed();
  }

  const { access_token } = (await tokenRes.json()) as { access_token?: string };
  if (!access_token) return failed();

  const profileRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  if (!profileRes.ok) return failed();

  const parsedProfile = googleProfileSchema.safeParse(await profileRes.json().catch(() => null));
  if (!parsedProfile.success) return failed();
  const profile = parsedProfile.data;
  const verified = profile.email_verified === true;
  // Only link by email when Google says it verified it; otherwise an
  // unverified address could be used to claim an existing account.
  const email = verified ? profile.email?.toLowerCase() ?? null : null;

  let user = await c.env.DB.prepare("SELECT * FROM users WHERE google_id = ?")
    .bind(profile.sub)
    .first<UserRow>();

  if (!user && email) {
    user = await c.env.DB.prepare("SELECT * FROM users WHERE email = ?")
      .bind(email)
      .first<UserRow>();
    if (user) {
      // Link only an account that has no Google identity yet. An account
      // already bound to a different Google subject is never re-bound by
      // address: that would hand it (and any grant bound to its identity) to
      // whoever now holds the address at Google. The condition is part of the
      // UPDATE so a concurrent link cannot slip between check and write.
      const linked = await linkGoogle(c.env.DB, user.id, profile.sub, profile.picture ?? null);
      if (!linked) return failed();
      if (user.password_hash && c.env.AUTH_EMAIL) c.executionCtx.waitUntil(sendGoogleLinkedNotice(c.env, email));
    }
  }

  if (!user) {
    if (await newAccountsPaused(c.env)) return failed("sign_ups_paused");
    user = await c.env.DB.prepare(
      `INSERT INTO users (id, email, first_name, last_name, profile_image_url,
                          google_id, auth_provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'google', ?, ?)
       RETURNING *`,
    )
      .bind(
        secureId(),
        email,
        profile.given_name ?? null,
        profile.family_name ?? null,
        profile.picture ?? null,
        profile.sub,
        now(),
        now(),
      )
      .first<UserRow>();
  }

  if (!user) return failed();

  // First-operator bootstrap (#126): this callback is the only place it can
  // happen, and only for an address Google reports as verified. A failure
  // here must not block the sign-in, and nothing about the address is logged.
  if (verified && profile.email) {
    try {
      await bootstrapSuperAdmin(c.env, {
        userId: user.id,
        googleSub: profile.sub,
        verifiedEmail: profile.email,
        correlationId: c.get("correlationId"),
      });
    } catch {
      console.error("Super admin bootstrap check failed");
    }
  }

  await createSession(c, user.id, "google", profile.sub);
  recordAuthEvent(c, "signin.success.google");
  return c.redirect(getCookie(c, OAUTH_RESUME_COOKIE) ? "/api/oauth/resume" : "/dashboard");
});

/* ---------------------------------------------------------------------------
 * X (Twitter) OAuth 2.0 with PKCE
 *
 * The Express build used passport-twitter, which speaks OAuth 1.0a, is
 * unmaintained, and pulled in xmldom — the only critical advisory in the
 * dependency tree, unfixable without removing the library. X supports OAuth 2.0
 * with PKCE, so the feature is preserved without that dependency.
 * ------------------------------------------------------------------------ */

function xRedirectUri(c: { req: { url: string } }): string {
  return new URL("/api/auth/twitter/callback", c.req.url).toString();
}

auth.get("/api/auth/twitter", async (c) => {
  const clientId = c.env.X_CLIENT_ID;
  if (!clientId || !c.env.X_CLIENT_SECRET) {
    return backToLogin(c, "twitter_unavailable");
  }

  const state = randomToken();
  const verifier = randomToken();
  storeOAuthState(c, state, verifier);

  const url = new URL("https://twitter.com/i/oauth2/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", xRedirectUri(c));
  url.searchParams.set("scope", "tweet.read users.read offline.access");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", await codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");

  return c.redirect(url.toString());
});

auth.get("/api/auth/twitter/callback", async (c) => {
  const clientId = c.env.X_CLIENT_ID;
  const clientSecret = c.env.X_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return backToLogin(c, "twitter_unavailable");
  }

  const code = c.req.query("code");
  const { ok, verifier } = takeOAuthState(c, c.req.query("state"));
  const failed = (why: SignInError = "twitter_failed") => {
    recordAuthEvent(c, "signin.failure.twitter");
    return backToLogin(c, why);
  };

  if (ok && c.req.query("error") === "access_denied") return failed("twitter_cancelled");

  if (!code || !ok || !verifier) return failed();

  const tokenRes = await fetch("https://api.twitter.com/2/oauth2/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      // X requires confidential clients to authenticate with Basic here, not
      // with client_secret in the body.
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
    },
    body: new URLSearchParams({
      code,
      grant_type: "authorization_code",
      redirect_uri: xRedirectUri(c),
      code_verifier: verifier,
    }),
  });

  if (!tokenRes.ok) {
    console.error("X token exchange failed:", tokenRes.status);
    return failed();
  }

  const { access_token } = (await tokenRes.json()) as { access_token?: string };
  if (!access_token) return failed();

  const profileRes = await fetch(
    "https://api.twitter.com/2/users/me?user.fields=profile_image_url,name",
    { headers: { Authorization: `Bearer ${access_token}` } },
  );
  if (!profileRes.ok) return failed();

  const profile = (await profileRes.json()) as {
    data?: { id: string; name?: string; profile_image_url?: string };
  };
  if (!profile.data?.id) return failed();

  const twitterId = profile.data.id;

  let user = await c.env.DB.prepare("SELECT * FROM users WHERE twitter_id = ?")
    .bind(twitterId)
    .first<UserRow>();

  if (!user) {
    if (await newAccountsPaused(c.env)) return failed("sign_ups_paused");
    // X's OAuth 2.0 user endpoint does not return an email address, so there is
    // nothing to link an existing account by. A new account is created instead
    // of guessing, which also avoids the account-takeover risk that linking on
    // an unverified address would carry.
    const [firstName, ...rest] = (profile.data.name ?? "").split(" ");
    user = await c.env.DB.prepare(
      `INSERT INTO users (id, email, first_name, last_name, profile_image_url,
                          twitter_id, auth_provider, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, ?, 'twitter', ?, ?)
       RETURNING *`,
    )
      .bind(
        secureId(),
        firstName || null,
        rest.join(" ") || null,
        profile.data.profile_image_url?.replace("_normal", "") ?? null,
        twitterId,
        now(),
        now(),
      )
      .first<UserRow>();
  }

  if (!user) return failed();

  await createSession(c, user.id, "twitter", twitterId);
  recordAuthEvent(c, "signin.success.twitter");
  return c.redirect(getCookie(c, OAUTH_RESUME_COOKIE) ? "/api/oauth/resume" : "/dashboard");
});

export default auth;
