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
 * the app (Live link tokens panel), and the tool can only read its status. A
 * sign-in connection never can, whatever its row says (#1288).
 *
 * The price is the server's price when the proposal is applied. When that is
 * more than the proposal shows, nothing is applied: the proposal takes the new
 * price and waits to be approved again, so nobody pays more than they saw.
 */
import type { Env } from "../../env";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { liveScene } from "../../db/deleted";
import { id as prefixedId, now } from "../../lib/ids";
import { readScene } from "../takes";
import { applyCommand, planCommands, planContext, type OperationRow } from "../sceneCommands";
import type { ConnectorCall } from "../../../shared/scene-tools";

export type ProposalStatus = "pending" | "applied" | "rejected";
export type ProposalRow = Omit<OperationRow, "op" | "kind">;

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

/** Refuse, and show the new price, when a named row now costs more than the proposal says. */
async function assertPriceShown(env: Env, userId: string, proposal: Proposal, indexes: number[]) {
  const scene = await readScene(env, userId, proposal.sceneId);
  const context = await planContext(env, userId, scene, proposal.calls, "mcp");
  const { rows: planned } = planCommands(scene, proposal.calls, null, context);
  const now = new Map(planned.flatMap((r) => (r.kind === "operation" ? [[r.index, r] as const] : [])));
  // A row the scene refuses today is left to the apply service, which says why.
  if (!proposal.rows.some((r) => indexes.includes(r.index) && (now.get(r.index)?.credits ?? 0) > r.credits)) return;
  const rows = proposal.rows.map((r) => {
    const next = now.get(r.index);
    return next ? { ...r, credits: next.credits, summary: next.summary } : r;
  });
  const credits = rows.reduce((sum, r) => sum + r.credits, 0);
  await env.DB.prepare("UPDATE mcp_proposals SET rows = ?, credits = ? WHERE id = ? AND user_id = ? AND status = 'pending'")
    .bind(JSON.stringify(rows), credits, proposal.id, userId)
    .run();
  throw new ApiError(409, `The price is now ${credits} credits. Nothing was applied or spent. Check the new price and approve it again.`, {
    proposalId: proposal.id,
    credits,
  });
}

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
) {
  const proposal = await getProposal(env, userId, proposalId);
  if (proposal.status !== "pending")
    throw new ApiError(409, `Proposal was already ${proposal.status}`);
  const indexes = rows ?? proposal.calls.map((_, i) => i);
  if (!indexes.length || indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= proposal.calls.length))
    throw badRequest("rows must name calls of this proposal by index");
  const calls = [...new Set(indexes)].sort((a, b) => a - b).map((i) => proposal.calls[i]);
  await assertPriceShown(env, userId, proposal, indexes);
  const claim = await env.DB.prepare(
    "UPDATE mcp_proposals SET status = 'applied', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
  )
    .bind(now(), proposalId, userId)
    .run();
  if (!claim.meta.changes) throw new ApiError(409, "Proposal was already decided");
  try {
    const result = await applyCommand(
      env,
      userId,
      proposal.sceneId,
      { instruction: mcpInstruction(proposal.clientKind, calls), calls },
      "mcp",
    );
    await env.DB.prepare("UPDATE mcp_proposals SET command_id = ? WHERE id = ?")
      .bind(result.command.id, proposalId)
      .run();
    return result;
  } catch (error) {
    await env.DB.prepare("UPDATE mcp_proposals SET status = 'pending', decided_at = NULL WHERE id = ?")
      .bind(proposalId)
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
  const row = await env.DB.prepare("SELECT allow_spending FROM api_tokens WHERE id = ? AND oauth_client_id IS NULL")
    .bind(tokenId)
    .first<{ allow_spending: number }>();
  return row?.allow_spending === 1;
}
