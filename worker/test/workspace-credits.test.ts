import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { registerUser } from './helpers';
import { reserveWorkspaceCredits, settleWorkspaceCredits, workspaceCreditBalance } from '../services/workspace-credits';

const unit = 1_000_000;
const quote = { id: 'quote', version: 'rates-v1', capMicrocredits: 5 * unit };

async function wallet(email: string, amount: number) {
  const account = await registerUser(email);
  await env.DB.prepare('INSERT INTO workspace_credit_wallets(user_id, funded_microcredits) VALUES (?, ?)')
    .bind(account.id, amount).run();
  return account.id;
}

it('denies unfunded accounts and a workspace one whole credit short', async () => {
  const account = await registerUser('unfunded-f7@example.test');
  expect(await reserveWorkspaceCredits(env.DB, account.id, 'job', quote)).toBe('unfunded');
  expect(await workspaceCreditBalance(env.DB, account.id)).toBeNull();

  const userId = await wallet('short-f7@example.test', 4 * unit);
  expect(await reserveWorkspaceCredits(env.DB, userId, 'job', quote)).toBe('insufficient');
  expect(await workspaceCreditBalance(env.DB, userId)).toEqual({ available: 4 * unit, reserved: 0, spent: 0 });
});

it('admits exactly one request when two different jobs compete for the full balance', async () => {
  const userId = await wallet('competing-f7@example.test', 5 * unit);
  const statuses = await Promise.all([
    reserveWorkspaceCredits(env.DB, userId, 'job-first-project', quote),
    reserveWorkspaceCredits(env.DB, userId, 'job-second-project', quote),
  ]);
  expect(statuses.sort()).toEqual(['insufficient', 'reserved']);
  expect(await workspaceCreditBalance(env.DB, userId)).toEqual({ available: 0, reserved: 5 * unit, spent: 0 });
});

it('replays one quote, settles at most once and returns the unused cap', async () => {
  const userId = await wallet('replay-f7@example.test', 5 * unit);
  const attempts = await Promise.all([
    reserveWorkspaceCredits(env.DB, userId, 'job', quote),
    reserveWorkspaceCredits(env.DB, userId, 'job', quote),
  ]);
  expect(attempts.sort()).toEqual(['reserved', 'unchanged']);
  expect(await reserveWorkspaceCredits(env.DB, userId, 'job', { ...quote, version: 'rates-v2' })).toBe('conflict');
  expect(await settleWorkspaceCredits(env.DB, userId, 'job', 'completion', 6 * unit)).toBe('conflict');
  const charges = await Promise.all([
    settleWorkspaceCredits(env.DB, userId, 'job', 'completion', 2 * unit + 1),
    settleWorkspaceCredits(env.DB, userId, 'job', 'completion', 2 * unit + 1),
  ]);
  expect(charges.sort()).toEqual(['settled', 'unchanged']);
  expect(await settleWorkspaceCredits(env.DB, userId, 'job', 'completion', 1)).toBe('conflict');
  expect(await reserveWorkspaceCredits(env.DB, userId, 'job', quote)).toBe('finalized');
  expect(await workspaceCreditBalance(env.DB, userId)).toEqual({ available: 3 * unit - 1, reserved: 0, spent: 2 * unit + 1 });
});

it('releases a cancelled reservation and prevents another job from reusing its receipt', async () => {
  const userId = await wallet('cancel-f7@example.test', 5 * unit);
  const other = await wallet('other-f7@example.test', 5 * unit);
  expect(await reserveWorkspaceCredits(env.DB, userId, 'job', quote)).toBe('reserved');
  expect(await settleWorkspaceCredits(env.DB, other, 'job', 'cancel', 0)).toBe('missing');
  expect(await settleWorkspaceCredits(env.DB, userId, 'job', 'cancel', 0)).toBe('settled');
  expect(await reserveWorkspaceCredits(env.DB, userId, 'replacement', { ...quote, id: 'another-quote' })).toBe('reserved');
  expect(await settleWorkspaceCredits(env.DB, userId, 'replacement', 'cancel', 0)).toBe('conflict');
  expect(await workspaceCreditBalance(env.DB, userId)).toEqual({ available: 0, reserved: 5 * unit, spent: 0 });
  expect(await workspaceCreditBalance(env.DB, other)).toEqual({ available: 5 * unit, reserved: 0, spent: 0 });
});
