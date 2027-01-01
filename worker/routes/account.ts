/** What the signed-in account may do, and how much of it is used (#1272). */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { accountEntitlements } from "../services/entitlements";
import { exportFiles, exportParts, exportRecords } from "../services/account-export";
import { rateLimit } from "../middleware/rateLimit";
import { zipSize, zipStream } from "../lib/zip";
import { storageStatus } from "../services/storage-limit";

const account = new Hono<AppEnv>();

account.get("/api/account/entitlements", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await accountEntitlements(c.env, c.get("userId")));
});

account.get("/api/account/storage", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await storageStatus(c.env, c.get("userId")));
});

/** The links of an export (#1118). Nothing is made or stored until one is opened. */
account.get("/api/account/export", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const parts = await exportParts(c.env, c.get("userId"));
  return c.json({
    asOf: new Date().toISOString(),
    records: { url: "/api/account/export/records" },
    files: parts.map((part, i) => ({
      url: `/api/account/export/files?${new URLSearchParams({ part: String(i + 1), first: part.first, last: part.last })}`,
      files: part.files, bytes: part.bytes,
    })),
  });
});

const download = (name: string) => ({
  "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${name}"`,
  "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
});

account.get("/api/account/export/records", rateLimit("RL_GENERATION"), (c) =>
  new Response(exportRecords(c.env, c.get("userId")), { headers: download("scenographist-account.zip") }));

account.get("/api/account/export/files", rateLimit("RL_GENERATION"), async (c) => {
  const entries = await exportFiles(c.env, c.get("userId"), c.req.query("first") ?? "", c.req.query("last") ?? "");
  const part = /^\d{1,5}$/.test(c.req.query("part") ?? "") ? c.req.query("part") : "1";
  const length = zipSize(entries);
  const { readable, writable } = new FixedLengthStream(length);
  zipStream(entries, new Date()).pipeTo(writable).catch(() => console.error("An account export stopped before its end"));
  return new Response(readable, { headers: { ...download(`scenographist-files-${part}.zip`), "Content-Length": String(length) } });
});

export default account;
