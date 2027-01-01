/**
 * Paid MCP calls are two-step (#21), like the rail's proposal.
 *
 * The first call plans the calls with the #11 planner, prices regenerate with
 * the #9 price table (candidatePrice through planContext) and stores the
 * calls here; nothing in the scene changes and no job starts. The second step
 * applies the rows it names through applyCommand with source "mcp", which
 * starts the #9 jobs, writes the batch, creates the take and records the
 * command the Console can undo.
 *
 * Who may make the second step: the token itself only when it was created
 * with "allow spending"; otherwise the signed-in user approves the proposal in
 * the app (Live link tokens panel), and the tool can only read its status. A
 * sign-in connection never can, whatever its row says (#1288).
 *
 * The price is the server's price when the proposal is applied. When that is
 * not what the person was shown, nothing is applied and the refusal names the new
 * price, which needs an approval of its own. Nobody pays more than they saw.
 */
import type { Env } from "../../env";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { liveScene } from "../../db/deleted";
import { id as prefixedId, now } from "../../lib/ids";
import { tellOwners } from "../scene";
import type { ShownPrice } from "../job-credits";
import { appliedCommand, applyCommand, type AppliedCommand, type ApplyOptions, type OperationRow } from "../sceneCommands";
import type { ConnectorCall } from "../../../shared/scene-tools";

type StoredStatus = "pending" | "applied" | "rejected";
export type ProposalStatus = StoredStatus | "expired";
export type ProposalRow = Omit<OperationRow, "op" | "kind">;

/** A proposal nobody answered in this many days can no longer be approved (#1094). */
export const PROPOSAL_DAYS = 7;
/**
 * Why a pending proposal is no longer good, or NULL. It is worked out when read,
 * so nothing has to run on time for an old one to be refused.
 */
export const expiredWhy = (p: string) => `CASE
  WHEN ${p}.status <> 'pending' THEN NULL
  WHEN NOT EXISTS (SELECT 1 FROM api_tokens t WHERE t.id = ${p}.token_id AND t.revoked_at IS NULL) THEN 'disconnected'
  WHEN unixepoch(${p}.created_at) <= unixepoch('now', '-${PROPOSAL_DAYS} days') THEN 'old' END`;
const EXPIRED = {
  old: `This proposal expired. It waited more than ${PROPOSAL_DAYS} days. Ask the app to propose it again.`,
  disconnected: "This proposal expired. The app that made it is no longer connected.",
};
const FIELDS = `mcp_proposals.*, ${expiredWhy("mcp_proposals")} AS expired`;

export interface Proposal {
  id: string;
  sceneId: string;
  tokenId: string;
  clientKind: string;
  calls: ConnectorCall[];
  rows: ProposalRow[];
  credits: number;
  revision: number;
  status: ProposalStatus;
  /** Why it expired, in words to show; null otherwise. */
  expiredReason: string | null;
  commandId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

interface Row {
  id: string;
  scene_id: string;
  token_id: string;
  client_kind: string;
  calls: string;
  rows: string;
  credits: number;
  revision: number;
  status: StoredStatus;
  command_id: string | null;
  created_at: string;
  decided_at: string | null;
  expired?: keyof typeof EXPIRED | null;
}
const toProposal = (r: Row): Proposal => ({
  id: r.id,
  sceneId: r.scene_id,
  tokenId: r.token_id,
  clientKind: r.client_kind,
  calls: JSON.parse(r.calls),
  rows: JSON.parse(r.rows),
  credits: r.credits,
  revision: r.revision,
  status: r.expired ? "expired" : r.status,
  expiredReason: r.expired ? EXPIRED[r.expired] : null,
  commandId: r.command_id,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
});

export const mcpInstruction = (clientKind: string, calls: ConnectorCall[]) =>
  `MCP (${clientKind}): ${calls.map((c) => c.tool).join(", ")}`.slice(0, 2000);

export async function createProposal(
  env: Env,
  input: {
    userId: string;
    sceneId: string;
    tokenId: string;
    clientKind: string;
    calls: ConnectorCall[];
    rows: ProposalRow[];
    revision: number;
    id?: string;
  },
): Promise<Proposal> {
  const row: Row = {
    id: input.id ?? prefixedId("prop"),
    scene_id: input.sceneId,
    token_id: input.tokenId,
    client_kind: input.clientKind,
    calls: JSON.stringify(input.calls),
    rows: JSON.stringify(input.rows),
    credits: input.rows.reduce((s, r) => s + r.credits, 0),
    revision: input.revision,
    status: "pending",
    command_id: null,
    created_at: now(),
    decided_at: null,
  };
  await env.DB.prepare(
    `INSERT INTO mcp_proposals (id, user_id, scene_id, token_id, client_kind, calls, rows, credits, revision, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  )
    .bind(
      row.id,
      input.userId,
      row.scene_id,
      row.token_id,
      row.client_kind,
      row.calls,
      row.rows,
      row.credits,
      row.revision,
      row.created_at,
    )
    .run();
  await tellOwners(env, input.userId, input.sceneId, { type: "proposal" });
  return toProposal(row);
}

export async function getProposal(env: Env, userId: string, proposalId: string) {
  const row = await env.DB.prepare(`SELECT ${FIELDS} FROM mcp_proposals WHERE id = ? AND user_id = ? AND ${liveScene("mcp_proposals.scene_id")}`)
    .bind(proposalId, userId)
    .first<Row>();
  if (!row) throw notFound("Proposal not found");
  return toProposal(row);
}

/** What `listProposals` shows of the account bound first. */
export const LISTED = `user_id = ? AND status = 'pending' AND ${liveScene("mcp_proposals.scene_id")}
        AND unixepoch(created_at) > unixepoch('now', '-${2 * PROPOSAL_DAYS} days')`;
/** Proposals waiting for an answer, and for a while those that expired without one, with the reason. */
export async function listProposals(env: Env, userId: string, sceneId: string | null) {
  const { results } = await env.DB.prepare(
    `SELECT ${FIELDS} FROM mcp_proposals WHERE ${LISTED} ${sceneId ? "AND scene_id = ?" : ""}
      ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(...[userId, ...(sceneId ? [sceneId] : [])])
    .all<Row>();
  return results.map(toProposal);
}

/** The prices a proposal was made with, for a caller that was shown exactly those. One from before providers were stored matches none. */
export const proposalPrices = (proposal: Proposal, indexes?: number[]): ShownPrice[] =>
  proposal.rows
    .filter((r) => !r.free && (!indexes || indexes.includes(r.index)))
    .map(({ credits, provider }) => ({ credits, provider: provider ?? "" }));

export interface AppliedProposal extends AppliedCommand {
  /** A new proposal with only the paid calls that did not start; it needs an approval of its own. Null when nothing is left or it could not be saved. */
  restProposalId: string | null;
}

/** What did not start of a proposal waits under an id that follows from it, so that asking again finds it. */
const restId = (proposalId: string) => `${proposalId}-rest`;

/** What an applied proposal did, for whoever asks again. Null while nothing about it is recorded. */
export async function appliedProposal(env: Env, userId: string, proposal: Proposal) {
  const earlier = proposal.commandId && (await appliedCommand(env, userId, proposal.commandId, proposal.calls, true));
  if (!earlier) return null;
  const rest = await env.DB.prepare("SELECT id FROM mcp_proposals WHERE id = ? AND user_id = ?")
    .bind(restId(proposal.id), userId)
    .first<{ id: string }>();
  return { ...earlier, restProposalId: rest?.id ?? null };
}

/** The refusal of a second approval says what the first one did. */
async function alreadyApplied(env: Env, userId: string, proposal: Proposal) {
  const earlier = await appliedProposal(env, userId, proposal);
  if (!earlier) return "This proposal was already approved, but its result is not known yet. Look at the scene and its jobs. It is not started again.";
  const missing = new Map(earlier.notStarted.map((n) => [n.index, n]));
  const started = proposal.rows.filter((r) => !r.free && !missing.has(r.index)).map((r) => r.objectName);
  return [
    "Proposal was already applied.",
    started.length ? `Started: ${started.join(", ")}.` : "",
    missing.size ? `Not started: ${earlier.notStarted.map((n) => n.objectName).join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

/**
 * Credits the token `t` has confirmed itself, as SQL. What did not start waits as
 * a proposal of its own, so it counts only when the token confirms that one.
 */
export const spentByToken = (and = "") =>
  `(SELECT COALESCE(SUM(s.credits - COALESCE((SELECT r.credits FROM mcp_proposals r WHERE r.id = s.id || '-rest' AND r.user_id = s.user_id), 0)), 0)
    FROM mcp_proposals s WHERE s.token_id = t.id AND s.by_token = 1${and})`;
/**
 * What the token has confirmed itself, plus this proposal, stays within its own
 * limits (#1264). The price of the whole proposal counts, also when only some rows
 * are applied. Checked in the statement that claims it, so two at once cannot pass.
 */
const spentSince = (since: string) =>
  spentByToken(` AND s.id <> mcp_proposals.id${since}`);
const WITHIN_LIMITS = `(t.spend_limit_total IS NULL OR ${spentSince("")} + mcp_proposals.credits <= t.spend_limit_total)
  AND (t.spend_limit_day IS NULL OR ${spentSince(" AND s.decided_at >= substr(?1, 1, 10)")} + mcp_proposals.credits <= t.spend_limit_day)`;

/** The token is in use and may spend. A connection made by signing in never may, whatever its row says. */
const MAY_SPEND = "t.allow_spending = 1 AND t.oauth_client_id IS NULL AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

/**
 * Apply the named rows (indexes into the proposal's calls; all when omitted)
 * through the #11 apply service with source "mcp". The proposal is claimed
 * first so it applies once. It returns to pending only when a refusal came
 * before anything started. Once something did, this proposal is over, and what
 * did not start waits as a new one.
 */
export async function applyProposal(
  env: Env,
  userId: string,
  proposalId: string,
  { rows, prices, admit, tokenId }: {
    rows?: number[]; prices?: ShownPrice[]; admit?: ApplyOptions["admit"];
    /** The token that confirms it, when that is not the person in the app. */
    tokenId?: string;
  } = {},
): Promise<AppliedProposal> {
  const proposal = await getProposal(env, userId, proposalId);
  const tokenEnded = () => new ApiError(403, "This connection has ended or may no longer spend credits. Nothing was started.", { reason: "token_ended" });
  // A token that ended hears that, also when its proposal ended with it.
  if (tokenId && proposal.expiredReason && !(await tokenMaySpend(env, tokenId))) throw tokenEnded();
  if (proposal.expiredReason) throw new ApiError(409, proposal.expiredReason);
  if (proposal.status !== "pending")
    throw new ApiError(409, proposal.status === "applied" ? await alreadyApplied(env, userId, proposal) : `Proposal was already ${proposal.status}`);
  const indexes = rows ?? proposal.calls.map((_, i) => i);
  if (!indexes.length || indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= proposal.calls.length))
    throw badRequest("rows must name calls of this proposal by index");
  const chosen = [...new Set(indexes)].sort((a, b) => a - b);
  const calls = chosen.map((i) => proposal.calls[i]);
  const claim = await env.DB.prepare(
    `UPDATE mcp_proposals SET status = 'applied', decided_at = ?1, by_token = MAX(by_token, ?4) WHERE id = ?2 AND user_id = ?3 AND status = 'pending' AND ${expiredWhy("mcp_proposals")} IS NULL
       AND (?4 = 0 OR EXISTS (SELECT 1 FROM api_tokens t WHERE t.id = ?5 AND ${MAY_SPEND} AND ${WITHIN_LIMITS}))`,
  )
    .bind(now(), proposalId, userId, tokenId ? 1 : 0, tokenId ?? null)
    .run();
  if (!claim.meta.changes) {
    if (tokenId && ["pending", "expired"].includes((await getProposal(env, userId, proposalId)).status)) {
      if (!(await tokenMaySpend(env, tokenId))) throw tokenEnded();
      throw new ApiError(403, "This is more than this token may spend. The user can approve it in Scenographist, or raise the limit with a new token.", { reason: "token_spend_limit", credits: proposal.credits });
    }
    throw new ApiError(409, "Proposal was already decided or has expired");
  }
  const progress = { started: false };
  let result: AppliedCommand;
  try {
    result = await applyCommand(
      env,
      userId,
      proposal.sceneId,
      { instruction: mcpInstruction(proposal.clientKind, calls), calls, prices },
      { source: "mcp", admit, progress },
    );
  } catch (error) {
    if (progress.started) {
      console.error(`Proposal ${proposalId} was started, but its result was not recorded:`, error);
      throw new ApiError(503, "This approval was started, but its result could not be saved. Look at the scene and its jobs. It is not started again.", { reason: "started" });
    }
    await env.DB.prepare("UPDATE mcp_proposals SET status = 'pending', decided_at = NULL, by_token = 0 WHERE id = ? AND user_id = ?")
      .bind(proposalId, userId)
      .run();
    throw error;
  }
  // Work has started: from here a write that fails must not hide what did.
  const unsaved = (what: string) => (error: unknown) => {
    console.error(`Proposal ${proposalId} was applied, but ${what} was not saved:`, error);
    return null;
  };
  await env.DB.prepare("UPDATE mcp_proposals SET command_id = ? WHERE id = ?")
    .bind(result.command.id, proposalId)
    .run()
    .catch(unsaved("its command"));
  // One whose outcome is unknown may have started, so it is never offered again.
  const rest = result.notStarted.filter((n) => !n.unknown).map((n) => chosen[n.index]);
  const next = !rest.length ? null : await createProposal(env, {
    id: restId(proposalId),
    userId,
    sceneId: proposal.sceneId,
    tokenId: proposal.tokenId,
    clientKind: proposal.clientKind,
    calls: rest.map((i) => proposal.calls[i]),
    rows: rest.flatMap((i, index) => proposal.rows.filter((r) => r.index === i).map((r) => ({ ...r, index }))),
    revision: result.restRevision ?? proposal.revision,
  }).catch(unsaved("the rest of it"));
  await tellOwners(env, userId, proposal.sceneId, { type: "proposal" });
  return { ...result, restProposalId: next?.id ?? null };
}

export async function rejectProposal(env: Env, userId: string, proposalId: string) {
  await getProposal(env, userId, proposalId);
  const result = await env.DB.prepare(
    "UPDATE mcp_proposals SET status = 'rejected', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
  )
    .bind(now(), proposalId, userId)
    .run();
  if (!result.meta.changes) throw new ApiError(409, "Proposal was already decided");
  const proposal = await getProposal(env, userId, proposalId);
  await tellOwners(env, userId, proposal.sceneId, { type: "proposal" });
  return proposal;
}

export async function tokenMaySpend(env: Env, tokenId: string) {
  const row = await env.DB.prepare(`SELECT ${MAY_SPEND} AS ok FROM api_tokens t WHERE t.id = ?`)
    .bind(tokenId)
    .first<{ ok: number }>();
  return row?.ok === 1;
}
