/**
 * Paid MCP calls are two-step (#21), like the rail's proposal.
 *
 * The first call plans the calls with the #11 planner, prices regenerate with
 * the #9 price table (candidateCredits through planContext) and stores the
 * calls here; nothing in the scene changes and no job starts. The second step
 * applies the rows it names through applyCommand with source "mcp", which
 * starts the #9 jobs, writes the batch, creates the take and records the
 * command the Console can undo.
 *
 * Who may make the second step: the token itself only when it was created
 * with "allow spending"; otherwise the signed-in user approves the proposal in
 * the app (Live link tokens panel), and the tool can only read its status.
 */
import type { Env } from "../../env";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { liveScene } from "../../db/deleted";
import { id as prefixedId, now } from "../../lib/ids";
import { applyCommand, type AppliedCommand, type OperationRow } from "../sceneCommands";
import type { ToolCall } from "../../../shared/scene-tools";

export type ProposalStatus = "pending" | "applied" | "rejected";
export type ProposalRow = Omit<OperationRow, "op" | "kind">;

export interface Proposal {
  id: string;
  sceneId: string;
  tokenId: string;
  clientKind: string;
  calls: ToolCall[];
  rows: ProposalRow[];
  credits: number;
  revision: number;
  status: ProposalStatus;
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
  status: ProposalStatus;
  command_id: string | null;
  created_at: string;
  decided_at: string | null;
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
  status: r.status,
  commandId: r.command_id,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
});

export const mcpInstruction = (clientKind: string, calls: ToolCall[]) =>
  `MCP (${clientKind}): ${calls.map((c) => c.tool).join(", ")}`.slice(0, 2000);

export async function createProposal(
  env: Env,
  input: {
    userId: string;
    sceneId: string;
    tokenId: string;
    clientKind: string;
    calls: ToolCall[];
    rows: ProposalRow[];
    revision: number;
  },
): Promise<Proposal> {
  const row: Row = {
    id: prefixedId("prop"),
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
  return toProposal(row);
}

export async function getProposal(env: Env, userId: string, proposalId: string) {
  const row = await env.DB.prepare(`SELECT * FROM mcp_proposals WHERE id = ? AND user_id = ? AND ${liveScene("mcp_proposals.scene_id")}`)
    .bind(proposalId, userId)
    .first<Row>();
  if (!row) throw notFound("Proposal not found");
  return toProposal(row);
}

export async function listProposals(
  env: Env,
  userId: string,
  sceneId: string | null,
  status: ProposalStatus = "pending",
) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM mcp_proposals WHERE user_id = ? AND status = ? AND ${liveScene("mcp_proposals.scene_id")} ${sceneId ? "AND scene_id = ?" : ""}
      ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(...[userId, status, ...(sceneId ? [sceneId] : [])])
    .all<Row>();
  return results.map(toProposal);
}

/**
 * What the token has confirmed itself, plus this proposal, stays within its own
 * limits (#1264). The price of the whole proposal counts, also when only some rows
 * are applied. Checked in the statement that claims it, so two at once cannot pass.
 * A proposal that failed after its work began counts too, whatever its status is now.
 */
const spentSince = (since: string) =>
  `(SELECT COALESCE(SUM(s.credits), 0) FROM mcp_proposals s WHERE s.token_id = t.id AND s.by_token = 1 AND s.id <> mcp_proposals.id${since})`;
const WITHIN_LIMITS = `(t.spend_limit_total IS NULL OR ${spentSince("")} + mcp_proposals.credits <= t.spend_limit_total)
  AND (t.spend_limit_day IS NULL OR ${spentSince(" AND s.decided_at >= substr(?1, 1, 10)")} + mcp_proposals.credits <= t.spend_limit_day)`;

const BEGUN = "EXISTS (SELECT 1 FROM scene_commands c WHERE c.id = 'cmd-' || ?1)";
/** The token is in use and may spend. */
const MAY_SPEND = "t.allow_spending = 1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

/**
 * Apply the named rows (indexes into the proposal's calls; all when omitted)
 * through the #11 apply service with source "mcp". The proposal is claimed
 * first so it applies once; a refusal returns it to pending.
 */
export async function applyProposal(
  env: Env,
  userId: string,
  proposalId: string,
  rows?: number[],
  /** The token that confirms it, when that is not the person in the app. */
  tokenId?: string,
) {
  const proposal = await getProposal(env, userId, proposalId);
  if (proposal.status !== "pending")
    throw new ApiError(409, `Proposal was already ${proposal.status}`);
  const indexes = rows ?? proposal.calls.map((_, i) => i);
  if (!indexes.length || indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= proposal.calls.length))
    throw badRequest("rows must name calls of this proposal by index");
  const calls = [...new Set(indexes)].sort((a, b) => a - b).map((i) => proposal.calls[i]);
  const claim = await env.DB.prepare(
    `UPDATE mcp_proposals SET status = 'applied', decided_at = ?1, by_token = MAX(by_token, ?4) WHERE id = ?2 AND user_id = ?3 AND status = 'pending'
       AND (?4 = 0 OR EXISTS (SELECT 1 FROM api_tokens t WHERE t.id = ?5 AND ${MAY_SPEND} AND ${WITHIN_LIMITS}))`,
  )
    .bind(now(), proposalId, userId, tokenId ? 1 : 0, tokenId ?? null)
    .run();
  if (!claim.meta.changes) {
    if (tokenId && (await getProposal(env, userId, proposalId)).status === "pending") {
      if (!(await tokenMaySpend(env, tokenId))) throw new ApiError(403, "This connection has ended or may no longer spend credits. Nothing was started.", { reason: "token_ended" });
      throw new ApiError(403, "This is more than this token may spend. The user can approve it in Scenographist, or raise the limit with a new token.", { reason: "token_spend_limit", credits: proposal.credits });
    }
    throw new ApiError(409, "Proposal was already decided");
  }
  // One id for the proposal, whichever rows are named: a repeat after a failure
  // finds the work the first try started instead of starting it again.
  const credits = calls.reduce((sum, call) => sum + (proposal.rows[proposal.calls.indexOf(call)]?.credits ?? 0), 0);
  const guard = {
    commandId: `cmd-${proposalId}`, baseRevision: proposal.revision,
    ...(credits ? { credits } : {}),
  };
  // A try whose credits were all released started nothing, and a reservation is
  // used once. Only then does the next try count as a new one.
  const attempt = async (n: number): Promise<AppliedCommand> => {
    try {
      return await applyCommand(
        env,
        userId,
        proposal.sceneId,
        { instruction: mcpInstruction(proposal.clientKind, calls), calls, guard: { ...guard, operationId: `proposal:${proposalId}${n ? `:${n}` : ""}` } },
        "mcp",
      );
    } catch (error) {
      if (n < 50 && error instanceof ApiError && (error.details as { reason?: string } | undefined)?.reason === "already_finished") return attempt(n + 1);
      throw error;
    }
  };
  try {
    const result = await attempt(0);
    await env.DB.prepare("UPDATE mcp_proposals SET command_id = ? WHERE id = ?")
      .bind(result.command.id, proposalId)
      .run();
    return result;
  } catch (error) {
    // The command is written once its credits are reserved. With one, work may have
    // been paid for, so the proposal goes on counting towards the token's limits.
    await env.DB.prepare(
      `UPDATE mcp_proposals SET status = 'pending',
         decided_at = IIF(${BEGUN}, decided_at, NULL), by_token = IIF(${BEGUN}, by_token, 0) WHERE id = ?1 AND user_id = ?2`)
      .bind(proposalId, userId)
      .run();
    throw error;
  }
}

export async function rejectProposal(env: Env, userId: string, proposalId: string) {
  await getProposal(env, userId, proposalId);
  const result = await env.DB.prepare(
    "UPDATE mcp_proposals SET status = 'rejected', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
  )
    .bind(now(), proposalId, userId)
    .run();
  if (!result.meta.changes) throw new ApiError(409, "Proposal was already decided");
  return getProposal(env, userId, proposalId);
}

export async function tokenMaySpend(env: Env, tokenId: string) {
  const row = await env.DB.prepare(`SELECT ${MAY_SPEND} AS ok FROM api_tokens t WHERE t.id = ?`)
    .bind(tokenId)
    .first<{ ok: number }>();
  return row?.ok === 1;
}
