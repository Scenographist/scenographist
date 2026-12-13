/**
 * #393 effects release rehearsal (81–90): the landed #402 request, quote,
 * job and acceptance helpers chained end to end with local fakes. Silent or
 * synthetic buffers only; no node, model, price or job is real. Fixture
 * results, not acceptance.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@shared/export/take-publication";
import {
  missingEvidence,
  selectableEffect,
  validateEffect,
  type EffectResult,
} from "@shared/sound-effects/acceptance";
import {
  CompletionRecords,
  LocalEffectJobs,
  decide,
  prepareEffect,
  type QuotePort,
} from "@shared/sound-effects/quote-retry";
import {
  effectsAvailability,
  type EffectRecipe,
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

async function prepare(
  quotePort: QuotePort,
  recipe: EffectRecipe = AMBIENCE,
  p = ports(),
) {
  const availability = await effectsAvailability(p.ports, recipe);
  return prepareEffect({
    actorId: "user_a",
    projectId: "proj_a",
    recipe,
    availability,
    nodeId: "node-owned-a",
    quotes: quotePort,
  });
}

async function output(
  recipe: EffectRecipe,
  over: Partial<EffectResult> = {},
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
const validate = (recipe: EffectRecipe, result: EffectResult) =>
  validateEffect({
    recipe,
    model: MODEL,
    nodeId: "node-owned-a",
    ticksPerSecond: TICKS_PER_SECOND,
    result,
  });

describe("effects release rehearsal (81–90)", () => {
  it("chains the landed helpers: quote, confirm, a lost receipt, one job, one reference, frame counts and seed checked (81, 83–85, 87)", async () => {
    const d = await prepare(quotes().port);
    if (d.state !== "needs_confirmation") throw new Error(JSON.stringify(d));
    const jobs = new LocalEffectJobs();
    jobs.loseResponses(1);
    const sent = await decide(d, "confirm", jobs);
    if (sent.state !== "submitted") throw new Error(sent.state);
    expect([jobs.submissions, jobs.jobs.size]).toEqual([2, 1]);

    const result = await output(AMBIENCE);
    const v = await validate(AMBIENCE, result);
    expect(v.state).toBe("pending_release");
    const frames = v.checks.find((c) => c.name === "duration")!;
    expect(frames).toMatchObject({ ok: true });
    expect(frames.detail).toContain(String(AMBIENCE.durationFrames));
    expect(v.checks.find((c) => c.name === "seed")).toEqual({
      name: "seed",
      ok: true,
      detail: "requested 1234, returned 1234",
    });
    const short = await validate(
      AMBIENCE,
      await output(AMBIENCE, {
        samples: [
          new Float32Array(AMBIENCE.durationFrames - 480),
          new Float32Array(AMBIENCE.durationFrames - 480),
        ],
      }),
    );
    expect(short.checks.find((c) => c.name === "duration")).toMatchObject({
      ok: false,
    });
    expect(
      (
        await validate(AMBIENCE, await output(AMBIENCE, { seed: 4321 }))
      ).checks.find((c) => c.name === "seed"),
    ).toEqual({
      name: "seed",
      ok: false,
      detail: "requested 1234, returned 4321",
    });

    const records = new CompletionRecords();
    const job = { ...sent.job, state: "completed" as const };
    const first = records.record(job, {
      jobId: job.jobId,
      resultSha256: v.sha256,
      gpuSeconds: null,
    });
    const dup = records.record(job, {
      jobId: job.jobId,
      resultSha256: v.sha256,
      gpuSeconds: null,
    });
    expect([first.state, dup.state, records.count]).toEqual([
      "recorded",
      "duplicate",
      1,
    ]);
    expect(dup.asset).toEqual(first.asset);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unavailable capacity blocks with the manual next step and makes no quote call (82)", async () => {
    const q = quotes();
    const p = ports({ capacity: { state: "none" } });
    const availability = await effectsAvailability(p.ports, AMBIENCE);
    expect(availability).toMatchObject({
      state: "unavailable",
      manual: "available",
    });
    expect(await prepare(q.port, AMBIENCE, p)).toEqual({
      state: "blocked",
      reasons: [availability.message],
    });
    expect(q.calls).toEqual([]);
  });

  it("a missing, failing or incomplete quote prevents any submission (88)", async () => {
    const failing: QuotePort = {
      quote: async () => Promise.reject(new Error("pricing service down")),
    };
    expect(await prepare(failing)).toEqual({
      state: "blocked",
      reasons: [
        "Pricing could not be read (pricing service down); nothing is submitted.",
      ],
    });
    const nothing = { quote: async () => undefined } as unknown as QuotePort;
    expect(await prepare(nothing)).toEqual({
      state: "blocked",
      reasons: ["No quote was returned; nothing is submitted."],
    });
    const anonymous = quotes({
      state: "quoted",
      quoteId: "",
      catalogueVersion: 3,
      credits: 12,
      gpuSecondsEstimate: 40,
      expiresAt: "",
    });
    const unversioned = quotes({
      state: "quoted",
      quoteId: "q-2",
      catalogueVersion: 0,
      credits: 12,
      gpuSecondsEstimate: 40,
      expiresAt: "",
    });
    for (const q of [anonymous, unversioned])
      expect(await prepare(q.port)).toEqual({
        state: "blocked",
        reasons: [
          "The quote has no quote ID or catalogue version, so it cannot be settled; nothing is submitted.",
        ],
      });
  });

  it("a negative-control effect file never becomes selectable (89)", async () => {
    const click = new Float32Array(ONE_SHOT.durationFrames);
    click[240] = 0.5;
    const good = await validate(
      ONE_SHOT,
      await output(ONE_SHOT, { samples: [click], preRollFrames: 240 }),
    );
    expect(good.state).toBe("pending_release");
    expect(selectableEffect({ validation: good, release: null })).toBe(false);
    expect(
      selectableEffect({
        validation: good,
        release: { assetRef: "fxa_1", sha256: good.sha256 },
      }),
    ).toBe(true);
    // Negative controls: a clipped buffer, bytes that do not match the reported digest, and a release naming other bytes.
    const clipped = new Float32Array(ONE_SHOT.durationFrames).fill(1);
    const loud = await validate(
      ONE_SHOT,
      await output(ONE_SHOT, { samples: [clipped] }),
    );
    const tampered = await validate(ONE_SHOT, {
      ...(await output(ONE_SHOT, { samples: [click], preRollFrames: 240 })),
      reportedSha256: "0".repeat(64),
    });
    expect([loud.state, tampered.state]).toEqual(["rejected", "rejected"]);
    for (const v of [loud, tampered])
      expect(
        selectableEffect({
          validation: v,
          release: { assetRef: "fxa_x", sha256: v.sha256 },
        }),
      ).toBe(false);
    expect(
      selectableEffect({
        validation: good,
        release: { assetRef: "fxa_1", sha256: "f".repeat(64) },
      }),
    ).toBe(false);
  });

  it("leaves real nonmusical execution at its approved prerequisites (90)", () => {
    for (const kind of ["ambience_loop", "one_shot"] as const) {
      const m = missingEvidence(kind);
      expect(m.prerequisites.length).toBeGreaterThan(0);
      expect(
        m.prerequisites.every((p) => p.state !== ("passed" as string)),
      ).toBe(true);
      expect(
        m.ownedNodeEvidence.every(
          (p) => p.state === "missing" || p.state === "fixture_only",
        ),
      ).toBe(true);
    }
  });
});
