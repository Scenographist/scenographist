/** Signed synthetic livemode:false fixtures. No owner Stripe account/API calls. */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import app from '../index';
import { json, registerUser, request, resetDatabase } from './helpers';

beforeEach(resetDatabase);
afterEach(async () => {
  vi.restoreAllMocks(); vi.useRealTimers();
  await env.DB.exec('DROP TRIGGER IF EXISTS stripe_ledger_probe_failure; DROP TRIGGER IF EXISTS subscription_plan_probe_failure; DROP TRIGGER IF EXISTS subscription_write_probe; DROP TABLE IF EXISTS subscription_write_count');
});
function payload(id: string, userId: string, type = 'customer.subscription.updated') {
  const metadata = { userId };
  const object = type === 'checkout.session.completed'
    ? { id: 'cs_synthetic', object: 'checkout.session', customer: 'cus_synthetic', subscription: 'sub_synthetic', metadata }
    : { id: 'sub_synthetic', object: 'subscription', customer: 'cus_synthetic', status: 'active', metadata, items: { data: [{ price: { lookup_key: 'studio' } }] } };
  return JSON.stringify({ id, object: 'event', livemode: false, created: 1_800_000_100, type, data: { object } });
}
async function send(body: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('whsec_test_secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${body}`));
  const signature = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
  return request('/api/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}` }, body });
}
async function plan(id: string) {
  return env.DB.prepare('SELECT subscription_tier, subscription_status, subscription_event_at, stripe_customer_id, updated_at FROM users WHERE id = ?').bind(id).first();
}
async function ledgerCount() { return (await env.DB.prepare('SELECT COUNT(*) AS n FROM stripe_events').first<{ n: number }>())!.n; }

it('rolls the plan back if the processed-event ledger cannot commit, then retries once', async () => {
  const user = await registerUser('atomic-ledger@example.test'), body = payload('evt_atomic_failure', user.id);
  const before = await plan(user.id);
  await env.DB.exec("CREATE TRIGGER stripe_ledger_probe_failure BEFORE INSERT ON stripe_events BEGIN SELECT RAISE(ABORT, 'synthetic ledger failure'); END");
  expect((await send(body)).status).toBe(500);
  expect(await ledgerCount()).toBe(0);
  expect(await plan(user.id)).toEqual(before);
  await env.DB.exec('DROP TRIGGER stripe_ledger_probe_failure');
  expect((await send(body)).status).toBe(200);
  expect(await plan(user.id)).toMatchObject({ subscription_tier: 'studio', subscription_status: 'active' });
  const saved = await plan(user.id);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 1000);
  expect(await (await send(body)).json()).toEqual({ received: true, duplicate: true });
  expect(await plan(user.id)).toEqual(saved); expect(await ledgerCount()).toBe(1);
});

it.each(['customer.subscription.updated', 'checkout.session.completed'])('overlapping %s deliveries commit one receipt and perform one account write', async type => {
  const user = await registerUser('atomic-duplicate@example.test'), body = payload('evt_atomic_duplicate', user.id, type);
  await env.DB.exec(`CREATE TABLE subscription_write_count (n INTEGER NOT NULL); INSERT INTO subscription_write_count VALUES (0);
    CREATE TRIGGER subscription_write_probe AFTER UPDATE OF subscription_tier, stripe_customer_id ON users BEGIN UPDATE subscription_write_count SET n = n + 1; END`);
  const batch = env.DB.batch.bind(env.DB);
  let entered = 0, release!: () => void;
  const both = new Promise<void>(resolve => { release = resolve; });
  // Both handlers have observed no ledger row before either transaction starts.
  vi.spyOn(env.DB, 'batch').mockImplementation(async statements => {
    if (++entered === 2) release();
    await both; return batch(statements);
  });
  const results = await Promise.all([send(body), send(body)]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  expect(await ledgerCount()).toBe(1);
  expect((await env.DB.prepare('SELECT n FROM subscription_write_count').first<{ n: number }>())!.n).toBe(1);
  const responses = await Promise.all(results.map(r => r.json()));
  expect(responses.filter(r => (r as { duplicate?: boolean }).duplicate)).toHaveLength(1);
});

it('unconfigured billing refuses every entry point before an outbound Stripe call', async () => {
  const user = await registerUser('unconfigured-checkout@example.test');
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected outbound call'));
  const disabled = { ...env, STRIPE_SECRET_KEY: undefined };
  for (const [path, method] of [['products', 'GET'], ['checkout', 'POST'], ['portal', 'POST']] as const) {
    const init = method === 'POST' ? json('POST', { priceId: 'price_synthetic' }) : { method };
    const headers = new Headers(init.headers); headers.set('Cookie', user.cookie);
    const response = await app.fetch(new Request(`https://example.com/api/stripe/${path}`, { ...init, headers }), disabled);
    expect(response.status).toBe(503);
  }
  expect(outbound).not.toHaveBeenCalled();
});

it('rolls the event receipt back if the account update fails', async () => {
  const user = await registerUser('atomic-plan-failure@example.test'), body = payload('evt_plan_failure', user.id);
  const before = await plan(user.id);
  await env.DB.exec("CREATE TRIGGER subscription_plan_probe_failure BEFORE UPDATE OF subscription_tier ON users BEGIN SELECT RAISE(ABORT, 'synthetic account failure'); END");
  expect((await send(body)).status).toBe(500);
  expect(await ledgerCount()).toBe(0); expect(await plan(user.id)).toEqual(before);
  await env.DB.exec('DROP TRIGGER subscription_plan_probe_failure');
  expect((await send(body)).status).toBe(200);
  expect(await ledgerCount()).toBe(1);
  expect(await plan(user.id)).toMatchObject({ subscription_tier: 'studio' });
});
