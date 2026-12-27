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
 * the app (Live link tokens panel), and the tool can only read its status.
 */
import type { Env } from "../../env";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { liveScene } from "../../db/deleted";
import { id as prefixedId, now } from "../../lib/ids";
import type { ShownPrice } from "../job-credits";
import { applyCommand, type AppliedCommand, type ApplyOptions, type OperationRow } from "../sceneCommands";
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

/** The prices a proposal was made with, for a caller that was shown exactly those. One from before providers were stored matches none. */
export const proposalPrices = (proposal: Proposal, indexes?: number[]): ShownPrice[] =>
  proposal.rows
    .filter((r) => !r.free && (!indexes || indexes.includes(r.index)))
    .map(({ credits, provider }) => ({ credits, provider: provider ?? "" }));

export interface AppliedProposal extends AppliedCommand {
  /** A new proposal with only the paid calls that did not start; it needs an approval of its own. */
  restProposalId: string | null;
}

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
  { rows, prices, admit }: { rows?: number[]; prices?: ShownPrice[]; admit?: ApplyOptions["admit"] } = {},
): Promise<AppliedProposal> {
  const proposal = await getProposal(env, userId, proposalId);
  if (proposal.status !== "pending")
    throw new ApiError(409, `Proposal was already ${proposal.status}`);
  const indexes = rows ?? proposal.calls.map((_, i) => i);
  if (!indexes.length || indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= proposal.calls.length))
    throw badRequest("rows must name calls of this proposal by index");
  const chosen = [...new Set(indexes)].sort((a, b) => a - b);
  const calls = chosen.map((i) => proposal.calls[i]);
  const claim = await env.DB.prepare(
    "UPDATE mcp_proposals SET status = 'applied', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
  )
    .bind(now(), proposalId, userId)
    .run();
  if (!claim.meta.changes) throw new ApiError(409, "Proposal was already decided");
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
    await env.DB.prepare("UPDATE mcp_proposals SET status = 'pending', decided_at = NULL WHERE id = ?")
      .bind(proposalId)
      .run();
    throw error;
  }
  await env.DB.prepare("UPDATE mcp_proposals SET command_id = ? WHERE id = ?")
    .bind(result.command.id, proposalId)
    .run();
  // One whose outcome is unknown may have started, so it is never offered again.
  const rest = result.notStarted.filter((n) => !n.unknown).map((n) => chosen[n.index]);
  if (!rest.length) return { ...result, restProposalId: null };
  const next = await createProposal(env, {
    userId,
    sceneId: proposal.sceneId,
    tokenId: proposal.tokenId,
    clientKind: proposal.clientKind,
    calls: rest.map((i) => proposal.calls[i]),
    rows: rest.flatMap((i, index) => proposal.rows.filter((r) => r.index === i).map((r) => ({ ...r, index }))),
    revision: result.restRevision ?? proposal.revision,
  });
  return { ...result, restProposalId: next.id };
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
  const row = await env.DB.prepare("SELECT allow_spending FROM api_tokens WHERE id = ?")
    .bind(tokenId)
    .first<{ allow_spending: number }>();
  return row?.allow_spending === 1;
}
