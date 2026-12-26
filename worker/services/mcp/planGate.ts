/**
 * The one place a connector tool is checked against the account's plan
 * (#1277, PAY6). server.ts calls it once for every tool call, after the
 * connection's own permission is checked and before anything runs.
 *
 * No plan rule for connectors is decided yet, so it allows every tool. The
 * checks the app already makes, such as the plan a project type needs, run in
 * the shared services and so apply here too. When PAY6 lands, throw its
 * refusal from this function; nothing else needs to change.
 */
import type { Caller } from "./access";

export async function assertPlanAllowsTool(_caller: Caller, _tool: string): Promise<void> {}
