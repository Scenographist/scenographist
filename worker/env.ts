/**
 * Bindings available to every Worker request.
 *
 * Anything secret (SESSION_SECRET, GOOGLE_CLIENT_SECRET, STRIPE_*, MESHY_API_KEY,
 * TRIPO_API_KEY, WORLDLABS_API_KEY, SAM3D_API_KEY, SUPER_ADMIN_BOOTSTRAP_SHA256,
 * READINESS_SECRET, CONNECTOR_TOKEN_KEY)
 * is set via `wrangler secret put` and arrives here as a plain string; it is
 * never checked into wrangler.toml.
 */
import type { PlanId } from "../shared/plans";

/** Cloudflare's rate limiter binding shape (not yet in @cloudflare/workers-types). */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  CF_VERSION_METADATA?: {id:string;tag?:string;timestamp?:string};
  SCENE_GRAPH: DurableObjectNamespace;
  /** Deletions and revocations, one object per account, outside D1 (#548). */
  WITHDRAWAL_LOG: DurableObjectNamespace<import("./durable/WithdrawalLog").WithdrawalLog>;
  /** Live progress, one object per account (#1144). Absent until its release; pages then only poll. */
  USER_FEED?: DurableObjectNamespace<import("./durable/UserFeed").UserFeed>;
  /** The private part of each work session, and one object per account for the ids of deleted ones (#1405). */
  WORK_SESSION: DurableObjectNamespace<import("./durable/WorkSession").WorkSession>;
  DB: D1Database;
  BUCKET: R2Bucket;
  AI: Ai;
  ASSETS: Fetcher;

  GENERATION_QUEUE: Queue<import("./queue").QueueBody>;
  GENERATION_JOB: DurableObjectNamespace;

  RL_AUTH: RateLimiter;
  RL_GENERATION: RateLimiter;
  RL_DEFAULT: RateLimiter;
  /** Review links (#19): strict limit for password attempts and comment posts. */
  RL_REVIEW_STRICT: RateLimiter;
  /** Review links (#19): reads of the take and threads. */
  RL_REVIEW: RateLimiter;
  /** Review links (#19): token-scoped asset reads, a separate higher limit. */
  RL_REVIEW_ASSETS: RateLimiter;
  /** MCP tool traffic (#21), kept off the web app's RL_DEFAULT budget. */
  RL_MCP: RateLimiter;

  ENVIRONMENT: string;
  /** Local fleet fixture: seconds until a tenant counts as starving, a node's turn, and time to replace it. Unset: off. */
  FLEET_REBALANCE?: string;

  SESSION_SECRET: string;
  /**
   * The secret that SESSION_SECRET replaced, set only during a rotation.
   * Tokens signed with it are still accepted; nothing new is signed with it.
   */
  SESSION_SECRET_PREVIOUS?: string;

  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;

  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;

  /**
   * Sender for password recovery (#844): a Cloudflare `send_email` binding and
   * the address it sends from. Unset means recovery by email is not offered.
   */
  AUTH_EMAIL?: { send(message: { to: string; from: string; subject: string; text: string }): Promise<unknown> };
  AUTH_EMAIL_FROM?: string;

  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** "on" only after the owner approves real payments. A live key does nothing without it. */
  STRIPE_LIVE?: string;
  /** The billing portal configuration to use (bpc_...), so its rules cannot change by accident. Not a secret. */
  STRIPE_PORTAL_CONFIGURATION?: string;

  /** Third-party text/image-to-3D provider (Meshy). */
  MESHY_API_KEY?: string;
  /** Second mesh provider (Tripo v3, #9). Runs only once its register row is confirmed. */
  TRIPO_API_KEY?: string;
  /** World Labs World API (#12). Runs only once its register row is confirmed. */
  WORLDLABS_API_KEY?: string;

  /**
   * Self-hosted SAM 3D Objects worker for image to layout (#31): a RunPod
   * Serverless endpoint URL (https://api.runpod.ai/v2/<endpoint id>) and its
   * API key. Unset means image to layout is "not configured".
   */
  SAM3D_ENDPOINT?: string;
  SAM3D_API_KEY?: string;
  /**
   * The Worker's public origin (https://app.example.com), used to sign the
   * file URLs a GPU host reads and writes through (#31).
   */
  PUBLIC_ORIGIN?: string;

  /**
   * Lowercase hex SHA-256 of the first operator's lowercased, trimmed address
   * (#126). Read only by the Google callback, and only until the first admin
   * grant exists. Unset means nobody can be bootstrapped. See docs/super-admin.md.
   */
  SUPER_ADMIN_BOOTSTRAP_SHA256?: string;

  /**
   * Shared secret for the deep readiness check, GET /api/ready (PRD8). The
   * caller sends it in X-Readiness-Secret. Unset, or shorter than 32
   * characters, means the endpoint answers 404. See services/readiness.ts.
   */
  READINESS_SECRET?: string;

  /**
   * Where operator alerts are posted (#1123): an https address that takes
   * `{ "text": ... }`. A secret. Unset means no alerts. See services/admin/alerts.ts.
   */
  ALERT_WEBHOOK_URL?: string;

  /**
   * First-party execution policy (#372): "first-party-only" refuses every
   * hosted provider. Unset keeps today's behaviour. See services/executionPolicy.ts.
   */
  EXECUTION_POLICY?: string;

  /** Speckle import (#1124): "on" only after the owner gates in docs/speckle-import.md. */
  SPECKLE_IMPORT_ENABLED?: string;
  /** Speckle servers that may be read, by exact host name, separated by commas (#1125). Unset: none. */
  SPECKLE_ALLOWED_HOSTS?: string;
  /** Secret: 32 random bytes in base64. Encrypts connection tokens (#1125). Unset: no token can be stored. */
  CONNECTOR_TOKEN_KEY?: string;
  /** Hold uploads until a scanner passes them (#363). Unset or "off" means no scan. See services/file-scan.ts. */
  FILE_SCANNING?: string;
  /** The private scanner Worker, and the exact name it must answer with. None is approved yet. */
  FILE_SCANNER?: Fetcher;
  FILE_SCANNER_ID?: string;
  /** Days to keep refused and unchecked files in quarantine. Unset keeps them until their project is deleted. */
  QUARANTINE_RETENTION_DAYS?: string;
  /** Whole days before an uploaded reference image that nothing uses is removed (#1103). Unset keeps them. */
  ASSET_RETENTION_DAYS?: string;

  /** Most bytes one account may store (#580). Unset means no limit. See services/storage-limit.ts. */
  ACCOUNT_STORAGE_LIMIT_BYTES?: string;

  /** Whole days a new handoff package is kept (#1098). Unset means for ever. See services/export/lifetime.ts. */
  EXPORT_PACKAGE_LIFETIME_DAYS?: string;

  /**
   * Secret held by the one registered checker of handoff packages (#1099). Unset,
   * or shorter than 32 characters, means no result can be recorded (503).
   */
  EXPORT_VALIDATION_SECRET?: string;

  /**
   * "on" lets an owner make links that open a package without an account
   * (#1096). Unset until the owner decides whether that is allowed (#1136).
   */
  PACKAGE_SHARING?: string;
  /**
   * "on" also lets the holder of a package link record a check on its receipt
   * (#1097). Unset until the owner decides whether they may, and what they
   * must show about who they are.
   */
  PACKAGE_RECIPIENT_CLAIMS?: string;

  /** Storage the owner approved for keeping World API files (#1111), in bytes. Unset means none may be copied. See docs/world-copies.md. */
  WORLD_COPY_MAX_BYTES?: string;

  /** Kill switch (#127): "off" stops request telemetry writes without a deploy. */
  TELEMETRY?: string;

  /** "on" records deletions and revocations (#548). Anything else records nothing. See docs/withdrawal-record.md. */
  WITHDRAWAL_RECORD?: string;

  /** Optional AI Gateway id; when set, Workers AI calls are routed through it. */
  AI_GATEWAY_ID?: string;

  /** Test-only: D1 migrations, read from disk in vitest.config.ts. */
  TEST_MIGRATIONS?: import("@cloudflare/vitest-pool-workers").D1Migration[];
}

/** Values middleware attaches to the request context. */
export interface Variables {
  userId: string;
  user: SessionUser;
  /** Set by the review-link authenticator (#19) instead of userId. */
  review?: ReviewContext;
  /** Set by the bearer authenticator (#21) alongside user and userId. */
  apiToken?: {
    id: string;
    clientKind: string;
    sceneId: string | null;
    /** #142: client ID for a delegated OAuth grant, null for app tokens. */
    oauthClientId: string | null;
  };
  /**
   * Set only by the session-cookie branch of requireAuth: how this session
   * was authenticated. Bearer and review-link requests never carry it, so
   * they can never pass the super admin check (#126).
   */
  sessionAuth?: SessionAuth;
  /** Set by the telemetry middleware (#127) on every /api request. */
  correlationId?: string;
  /** The image model was asked during this request: whether it answered, or nobody knows (also whether the reply with the image was saved). Unset when it was never asked. */
  imageCall?: "answered" | "refused" | "unknown";
  /** Explicit server-derived incident context only. Never populate from raw path/body values. */
  incident?: { jobId?: string; exportId?: string };
}

export interface SessionAuth {
  method: string | null;
  subject: string | null;
}

/** A reviewer reached through a review link; never a signed-in user. */
export interface ReviewContext {
  /** Authenticated HTTP lease; null means an unprotected link with no expiry. */
  validUntil?: number | null;
  linkId: string;
  ownerId: string;
  sceneId: string;
  takeId: string | null;
  access: "view" | "comment";
}

export interface SessionUser {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
  subscriptionTier: PlanId;
  /** Stripe subscription status as last recorded by the webhook (null before any subscription). */
  subscriptionStatus: string | null;
  stripeCustomerId: string | null;
  /** When the account was created (UTC: ISO, or SQLite datetime for older rows). Lets the client tell
   * an account that predates a new default from a new one (#5 Guided). */
  createdAt?: string;
}

export type AppEnv = { Bindings: Env; Variables: Variables };
