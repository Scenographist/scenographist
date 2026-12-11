/** #393 effects contracts (71–100). Fixture results only; no node, model, price or job is real. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@shared/export/take-publication";
import {
  CLIP_LEVEL,
  LOOP_SEAM_LIMIT,
  StoredEffects,
  clipping,
  loopSeam,
  missingEvidence,
  validateEffect,
  type EffectResult,
} from "@shared/sound-effects/acceptance";
import {
  CompletionRecords,
  IdempotencyConflict,
  LocalEffectJobs,
  compareSettlement,
  decide,
  prepareEffect,
  requestIdentity,
  submitConfirmed,
  type Draft,
} from "@shared/sound-effects/quote-retry";
import {
  checkRecipe,
  effectsAvailability,
  ownedTarget,
  supports,
} from "@shared/sound-effects/request";
import {
  AMBIENCE,
  MODEL,
  ONE_SHOT,
  TICKS_PER_SECOND,
  ports,
  quotes,
} from "./fixtures";

const fetchSpy = vi.fn();
beforeEach(() => {
  fetchSpy.mockReset();
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => vi.unstubAllGlobals());

async function draftFor(
  recipe = AMBIENCE,
  actorId = "user_a",
  projectId = "proj_a",
) {
  const availability = await effectsAvailability(ports().ports, recipe);
  const d = await prepareEffect({
    actorId,
    projectId,
    recipe,
    availability,
    nodeId: "node-owned-a",
    quotes: quotes().port,
  });
  if (d.state !== "needs_confirmation") throw new Error(JSON.stringify(d));
  return d;
}

describe("request boundary (71–80)", () => {
  it("is off by default and makes no port call while off; manual placement stays available (71, 79)", async () => {
    const { ports: p, calls } = ports({ enabled: false });
    const a = await effectsAvailability(p, AMBIENCE);
    expect(a).toMatchObject({
      state: "unavailable",
      blockers: ["disabled"],
      manual: "available",
    });
    expect(calls).toEqual([]);
  });

  it("represents loops and one-shots explicitly and bounds their duration (72–73)", () => {
    expect(checkRecipe(AMBIENCE)).toMatchObject({ ok: true });
    expect(checkRecipe(ONE_SHOT)).toMatchObject({ ok: true });
    expect(checkRecipe({ ...AMBIENCE, durationFrames: 48000 })).toMatchObject({
      ok: false,
      message: "An ambience loop must last 2–60 s",
    });
    expect(
      checkRecipe({ ...ONE_SHOT, durationFrames: 48000 * 11 }),
    ).toMatchObject({ ok: false, message: "A one-shot must last 0.05–10 s" });
    expect(checkRecipe({ ...ONE_SHOT, alignTick: null })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/alignment tick/),
    });
    expect(checkRecipe({ ...AMBIENCE, alignTick: 0 })).toMatchObject({
      ok: false,
    });
    expect(checkRecipe({ ...AMBIENCE, kind: "music" })).toMatchObject({
      ok: false,
    });
    expect(checkRecipe({ ...AMBIENCE, url: "x" })).toMatchObject({ ok: false });
  });

  it("keeps the chosen seed across retries: identity and recipe digest are stable (74)", async () => {
    const a = await requestIdentity("user_a", "proj_a", AMBIENCE);
    const b = await requestIdentity(
      "user_a",
      "proj_a",
      structuredClone(AMBIENCE),
    );
    expect(a).toEqual(b);
    expect(
      (await requestIdentity("user_a", "proj_a", { ...AMBIENCE, seed: 1235 }))
        .recipeDigest,
    ).not.toBe(a.recipeDigest);
    expect(checkRecipe({ ...AMBIENCE, seed: -1 })).toMatchObject({ ok: false });
    expect(checkRecipe({ ...AMBIENCE, seed: 2 ** 32 })).toMatchObject({
      ok: false,
    });
  });

  it("checks channel layout and rate against the model's recorded capabilities (75)", async () => {
    const monoOnly = {
      ...MODEL,
      capabilities: {
        ...MODEL.capabilities,
        channelLayouts: ["mono" as const],
      },
    };
    expect(supports(monoOnly, AMBIENCE)).toEqual(["channel layout stereo"]);
    expect(supports(MODEL, { ...AMBIENCE, sampleRate: 44100 })).toEqual([
      "sample rate 44100",
    ]);
    const a = await effectsAvailability(
      ports({ model: monoOnly }).ports,
      AMBIENCE,
    );
    expect(a.blockers).toEqual(["unsupported_by_model"]);
  });

  it("requires an approved model with a weights digest and an approved provenance record (76–77)", async () => {
    expect(
      (await effectsAvailability(ports({ model: null }).ports)).blockers,
    ).toEqual(["no_approved_model"]);
    const noDigest = { ...MODEL, weightsSha256: "" };
    expect(
      (await effectsAvailability(ports({ model: noDigest }).ports)).blockers,
    ).toEqual(["no_weights_digest"]);
    expect(
      (await effectsAvailability(ports({ provenance: null }).ports)).blockers,
    ).toEqual(["no_provenance_record"]);
  });

  it("shows unavailable for missing or unknown owned capacity (78)", async () => {
    const none = await effectsAvailability(
      ports({ capacity: { state: "none" } }).ports,
    );
    expect(none).toMatchObject({
      state: "unavailable",
      blockers: ["no_owned_capacity"],
      manual: "available",
    });
    expect(none.message).toMatch(/No owned sound node is free/);
    const unknown = await effectsAvailability(
      ports({ capacity: { state: "unknown" } }).ports,
    );
    expect(unknown.blockers).toEqual(["capacity_unknown"]);
  });

  it("can only target an owned node and never makes a network request (80)", async () => {
    const a = await effectsAvailability(ports().ports, AMBIENCE);
    expect(ownedTarget(a, "node-owned-a")).toEqual({ nodeId: "node-owned-a" });
    expect(() => ownedTarget(a, "api.thirdparty.example")).toThrow(
      /Not an owned node/,
    );
    const d = await draftFor();
    const jobs = new LocalEffectJobs();
    await submitConfirmed(d, jobs);
    expect(JSON.stringify([d, ...jobs.jobs.values()])).not.toMatch(
      /https?:|\burl\b|host|provider/i,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("quote and retry (81–90)", () => {
  it("reads a versioned quote and blocks when pricing is unavailable instead of assuming free (81–82)", async () => {
    const d = await draftFor();
    expect(d.quote).toMatchObject({
      quoteId: "q-1",
      catalogueVersion: 3,
      credits: 12,
    });
    const availability = await effectsAvailability(ports().ports, AMBIENCE);
    const q = quotes({
      state: "unavailable",
      reason: "no price row for owned GPU time",
    });
    const blocked = await prepareEffect({
      actorId: "u",
      projectId: "p",
      recipe: AMBIENCE,
      availability,
      nodeId: "node-owned-a",
      quotes: q.port,
    });
    expect(blocked).toEqual({
      state: "blocked",
      reasons: [
        "Pricing is unavailable (no price row for owned GPU time); generation is not assumed to be free.",
      ],
    });
    const zeroUnknown = await prepareEffect({
      actorId: "u",
      projectId: "p",
      recipe: AMBIENCE,
      availability,
      nodeId: "node-owned-a",
      quotes: quotes({
        state: "quoted",
        quoteId: "q",
        catalogueVersion: 1,
        credits: Number.NaN,
        gpuSecondsEstimate: null,
        expiresAt: "",
      }).port,
    });
    expect(zeroUnknown.state).toBe("blocked");
  });

  it("cancelling before confirmation creates no job (83)", async () => {
    const jobs = new LocalEffectJobs();
    const d = await draftFor();
    expect(await decide(d, "cancel", jobs)).toEqual({
      state: "cancelled",
      requestId: d.requestId,
    });
    expect(jobs.submissions).toBe(0);
    expect(jobs.jobs.size).toBe(0);
    const confirmed = await decide(d, "confirm", jobs);
    expect(confirmed.state).toBe("submitted");
    expect(jobs.jobs.size).toBe(1);
  });

  it("binds the request identity to actor and project (84)", async () => {
    const a = await requestIdentity("user_a", "proj_a", AMBIENCE);
    expect(
      (await requestIdentity("user_b", "proj_a", AMBIENCE)).idempotencyKey,
    ).not.toBe(a.idempotencyKey);
    expect(
      (await requestIdentity("user_a", "proj_b", AMBIENCE)).idempotencyKey,
    ).not.toBe(a.idempotencyKey);
    await expect(requestIdentity(" ", "proj_a", AMBIENCE)).rejects.toThrow();
  });

  it("an accepted job whose response is lost is reused on retry, with one job (85–86)", async () => {
    const jobs = new LocalEffectJobs();
    jobs.loseResponses(2);
    const d = await draftFor();
    const job = await submitConfirmed(d, jobs, 3);
    expect(jobs.submissions).toBe(3);
    expect(jobs.jobs.size).toBe(1);
    expect(job.idempotencyKey).toBe(d.idempotencyKey);
    const again = await submitConfirmed(d, jobs);
    expect(again.jobId).toBe(job.jobId);
    expect(jobs.jobs.size).toBe(1);
  });

  it("rejects a changed recipe under the same idempotency key (87)", async () => {
    const jobs = new LocalEffectJobs();
    const d = await draftFor();
    await submitConfirmed(d, jobs);
    const changed: Draft = {
      ...d,
      recipeDigest: (
        await requestIdentity("user_a", "proj_a", { ...AMBIENCE, seed: 7 })
      ).recipeDigest,
    };
    await expect(submitConfirmed(changed, jobs)).rejects.toBeInstanceOf(
      IdempotencyConflict,
    );
    expect(jobs.jobs.size).toBe(1);
  });

  it("a duplicate completion yields one asset reference, interrupted yields none (88, 90)", async () => {
    const records = new CompletionRecords();
    const digest = "3".repeat(64);
    const first = records.record(
      { jobId: "fxj_1", state: "completed" },
      { jobId: "fxj_1", resultSha256: digest, gpuSeconds: null },
    );
    const again = records.record(
      { jobId: "fxj_1", state: "completed" },
      { jobId: "fxj_1", resultSha256: digest, gpuSeconds: null },
    );
    expect(first.state).toBe("recorded");
    expect(again).toEqual({ state: "duplicate", asset: first.asset });
    expect(first.asset).toMatchObject({ state: "pending_release" });
    expect(records.count).toBe(1);
    expect(
      records.record(
        { jobId: "fxj_1", state: "completed" },
        { jobId: "fxj_1", resultSha256: "4".repeat(64), gpuSeconds: null },
      ).state,
    ).toBe("conflicting_completion");
    expect(
      records.record(
        { jobId: "fxj_2", state: "interrupted" },
        { jobId: "fxj_2", resultSha256: digest, gpuSeconds: 5 },
      ),
    ).toEqual({ state: "interrupted", asset: null });
    expect(records.count).toBe(1);
  });

  it("compares one settlement with a fixture without writing anything (89)", () => {
    const fixture = Object.freeze({
      jobId: "fxj_1",
      quoteId: "q-1",
      credits: 12,
      gpuSeconds: null,
    });
    expect(compareSettlement({ ...fixture }, fixture)).toEqual({
      matches: true,
      differences: [],
      gpuSeconds: "unknown",
    });
    expect(
      compareSettlement({ ...fixture, credits: 13 }, fixture),
    ).toMatchObject({
      matches: false,
      differences: [{ field: "credits", observed: 13, fixture: 12 }],
    });
  });
});

describe("acceptance (91–100)", () => {
  async function result(
    over: Partial<EffectResult> = {},
    recipe = AMBIENCE,
  ): Promise<EffectResult> {
    const channels = recipe.channelLayout === "mono" ? 1 : 2;
    const samples =
      over.samples ??
      Array.from(
        { length: channels },
        () => new Float32Array(recipe.durationFrames),
      );
    const bytes = over.bytes ?? new Uint8Array(samples[0].buffer.slice(0));
    return {
      modelId: MODEL.modelId,
      buildId: MODEL.buildId,
      weightsSha256: MODEL.weightsSha256,
      seed: recipe.seed,
      nodeId: "node-owned-a",
      sampleRate: recipe.sampleRate,
      samples,
      bytes,
      reportedSha256: await sha256Hex(bytes),
      preRollFrames: 0,
      gpuSeconds: null,
      ...over,
    };
  }
  const check = async (r: EffectResult, recipe = AMBIENCE) =>
    validateEffect({
      recipe,
      model: MODEL,
      nodeId: "node-owned-a",
      ticksPerSecond: TICKS_PER_SECOND,
      result: r,
    });
  const failing = (v: Awaited<ReturnType<typeof check>>) =>
    v.checks.filter((c) => !c.ok).map((c) => c.name);

  it("accepts a silent synthetic result as pending release, never released (91)", async () => {
    const v = await check(await result());
    expect(v.state).toBe("pending_release");
    expect(failing(await check(await result({ buildId: "other" })))).toEqual([
      "model",
    ]);
    expect(failing(await check(await result({ seed: 1 })))).toEqual(["seed"]);
  });

  it("compares duration and sample rate before release (92–93)", async () => {
    const short = [
      new Float32Array(AMBIENCE.durationFrames - 1),
      new Float32Array(AMBIENCE.durationFrames - 1),
    ];
    expect(failing(await check(await result({ samples: short })))).toEqual([
      "duration",
    ]);
    expect(failing(await check(await result({ sampleRate: 44100 })))).toEqual([
      "sample rate",
    ]);
    expect(
      failing(
        await check(
          await result({
            samples: [new Float32Array(AMBIENCE.durationFrames)],
          }),
        ),
      ),
    ).toEqual(["channels"]);
  });

  it("detects clipping and non-finite samples in a bounded array (94)", () => {
    const arr = Float32Array.from([
      0,
      0.5,
      -0.999,
      CLIP_LEVEL,
      -1.25,
      Number.NaN,
    ]);
    expect(clipping([arr])).toEqual({ clipped: 2, nonFinite: 1, peak: 1.25 });
    expect(clipping([Float32Array.from([0.1, -0.2])])).toEqual({
      clipped: 0,
      nonFinite: 0,
      peak: Math.fround(0.2),
    });
  });

  it("measures the loop seam on a synthetic buffer (95)", async () => {
    const smooth = Float32Array.from(
      { length: 1000 },
      (_, i) => 0.25 * Math.sin((2 * Math.PI * i) / 1000),
    );
    expect(loopSeam([smooth])).toBeLessThan(LOOP_SEAM_LIMIT);
    const stepped = smooth.slice();
    stepped[999] = 0.3;
    expect(loopSeam([stepped])).toBeGreaterThan(LOOP_SEAM_LIMIT);
    const frames = AMBIENCE.durationFrames;
    const ramp = Float32Array.from(
      { length: frames },
      (_, i) => (0.5 * i) / frames,
    );
    expect(
      failing(await check(await result({ samples: [ramp, ramp] }))),
    ).toEqual(["loop seam"]);
  });

  it("checks one-shot alignment against the intended tick (96)", async () => {
    const at = (onset: number) => {
      const s = new Float32Array(ONE_SHOT.durationFrames);
      s[onset] = 0.5;
      return [s];
    };
    expect(
      failing(
        await check(
          await result({ samples: at(240), preRollFrames: 240 }, ONE_SHOT),
          ONE_SHOT,
        ),
      ),
    ).toEqual([]);
    expect(
      failing(
        await check(
          await result({ samples: at(300), preRollFrames: 240 }, ONE_SHOT),
          ONE_SHOT,
        ),
      ),
    ).toEqual(["alignment"]);
    expect(
      failing(
        await check(
          await result(
            { samples: [new Float32Array(ONE_SHOT.durationFrames)] },
            ONE_SHOT,
          ),
          ONE_SHOT,
        ),
      ),
    ).toEqual(["alignment"]);
  });

  it("reports missing GPU seconds as unknown, not zero (97)", async () => {
    expect((await check(await result())).gpuSeconds).toBe("unknown");
    expect((await check(await result({ gpuSeconds: 12.5 }))).gpuSeconds).toBe(
      12.5,
    );
  });

  it("rejects a result whose bytes do not match the reported digest (98)", async () => {
    const r = await result();
    const v = await check({ ...r, reportedSha256: "5".repeat(64) });
    expect(v.state).toBe("rejected");
    expect(failing(v)).toEqual(["digest"]);
  });

  it("replays a stored result without a second job (99)", async () => {
    const store = new StoredEffects();
    const bytes = new Uint8Array([1, 2, 3]);
    const run = vi.fn(async () => ({
      assetRef: "fxa_1",
      sha256: await sha256Hex(bytes),
      bytes,
    }));
    const first = await store.getOrRun("key", run);
    const second = await store.getOrRun("key", run);
    expect([first.from, second.from]).toEqual(["job", "store"]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.generated).toBe(1);
    bytes[0] = 9;
    await expect(store.getOrRun("key", run)).rejects.toThrow(
      /no longer matches/,
    );
  });

  it("returns owned-node evidence and prerequisites separately for both effect types (100)", () => {
    for (const kind of ["ambience_loop", "one_shot"] as const) {
      const m = missingEvidence(kind);
      expect(m.kind).toBe(kind);
      expect(m.ownedNodeEvidence.length).toBeGreaterThan(0);
      expect(m.prerequisites.map((p) => p.owner)).toEqual([
        "S11 #394",
        "S11 #375",
        "S06 #376 / #381",
        "S12 #361",
        "S05 #363 / #374",
        "S10 #387",
      ]);
      expect(
        [...m.ownedNodeEvidence, ...m.prerequisites].every(
          (e) => e.state !== ("done" as string),
        ),
      ).toBe(true);
    }
    expect(
      missingEvidence("ambience_loop").ownedNodeEvidence.map((e) => e.item),
    ).toContain("Loop boundary measured on a real output");
    expect(
      missingEvidence("one_shot").ownedNodeEvidence.map((e) => e.item),
    ).toContain("Onset alignment to the intended tick on a real output");
  });
});
