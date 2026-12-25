import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import history from "../../deployment/migration-history.json";
import { schemaState } from "../services/schema-version";
import { request } from "./helpers";

const names = history.d1.map(m => m.name);
const applied = (rows: string[]) => ({ prepare: () => ({ all: async () => ({ results: rows.map(name => ({ name })) }) }) }) as unknown as D1Database;

it("health reports a migrated database as current, without naming a migration", async () => {
  const body = await (await request("/api/health")).text();
  expect(JSON.parse(body)).toMatchObject({ status: "ok", schema: "current" });
  expect(body).not.toMatch(/\.sql/);
});

it("one missing migration is behind, wherever it is in the list", async () => {
  for (const missing of [names[0], names[20], names[names.length - 1]])
    expect(await schemaState(applied(names.filter(n => n !== missing)))).toBe("behind");
  expect(await schemaState(applied([]))).toBe("behind");
});

it("a database that is ahead of an earlier Worker is current, and no answer is unknown", async () => {
  expect(await schemaState(env.DB, names.slice(0, -1))).toBe("current");
  expect(await schemaState({ prepare: () => { throw new Error("down"); } } as unknown as D1Database)).toBe("unknown");
});
