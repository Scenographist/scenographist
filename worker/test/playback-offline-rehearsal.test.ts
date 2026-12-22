import { describe, expect, it } from "vitest";
import { emptyScore48 } from "../../shared/playback/score48";
import {
  emptyRehearsalJournal, OFFLINE_REHEARSAL, replayOfflineRehearsal, type RehearsalCommand, type RehearsalPlan,
} from "../../shared/playback/offline-rehearsal";

const ticks = (seconds: number) => Math.round(seconds * 48000);
function plan(): RehearsalPlan {
  return {
    format: OFFLINE_REHEARSAL, takeId: "saved-a", takeDigest: "a".repeat(64), authorities: ["primary", "standby"],
    branches: [{ id: "quiet", cueIds: ["quiet-4"] }, { id: "reveal", cueIds: ["reveal-4"] }],
    captions: { "arrival-2": "Arrival announced", "quiet-4": "Quiet route", "reveal-4": "Display revealed", "departure-6": "Departure" },
    score: { ...emptyScore48(), durationTicks: ticks(12), cues: [
      { id: "arrival-2", order: 0, changes: [], trigger: { type: "time", at: ticks(2) } },
      { id: "quiet-4", order: 1, changes: [], trigger: { type: "manual", at: ticks(4) } },
      { id: "reveal-4", order: 2, changes: [], trigger: { type: "manual", at: ticks(4) } },
      { id: "departure-6", order: 3, changes: [], trigger: { type: "time", at: ticks(6) } },
    ] },
  };
}
type OperatorInput = [number, RehearsalCommand];
async function journal(source: RehearsalPlan, inputs: OperatorInput[]) {
  return {
    ...await emptyRehearsalJournal(source),
    entries: inputs.map(([seconds, command], i) => ({ command, wallTick: ticks(seconds), id: `input-${i + 1}`, seq: i + 1 })),
  };
}
const start: OperatorInput[] = [
  [0, { kind: "source", source: "primary", online: true }],
  [0, { kind: "select-source", source: "primary" }],
  [0, { kind: "branch", branch: "quiet" }],
  [0, { kind: "resume" }],
];

describe("offline simulation with a 48 kHz clock", () => {
  it("keeps 2, 4 and 6 second cues from catching up after a seven second interruption", async () => {
    const source = plan();
    const inputs: OperatorInput[] = [...start, [1, { kind: "interrupt" }], [8, { kind: "go", source: "primary" }]];
    const paused = await replayOfflineRehearsal(source, await journal(source, inputs), ticks(8));
    expect(paused).toMatchObject({ paused: true, projectTick: 48000, ledger: [] });
    inputs.push([8, { kind: "resume" }], [10.01, { kind: "interrupt" }]);
    const resumed = await replayOfflineRehearsal(source, await journal(source, inputs), ticks(10.01));
    expect(resumed.ledger.map(row => [row.cue, row.projectTick, row.wallTick, row.caption])).toEqual([
      ["arrival-2", 96000, 9 * 48000, "Arrival announced"],
    ]);
    expect(resumed.held).toBeNull();
  });

  it("holds competing sources, retains unknown acknowledgements and explicitly switches branch", async () => {
    const source = plan();
    const inputs: OperatorInput[] = [
      ...start, [1, { kind: "source", source: "standby", online: true }],
      [2.5, { kind: "ack", source: "primary", occurrence: "cue-1", outcome: "unknown" }],
      [2.6, { kind: "source", source: "primary", online: false }],
      [3, { kind: "go", source: "standby" }],
      [3.5, { kind: "source", source: "primary", online: true }],
      [4, { kind: "branch", branch: "reveal" }],
      [4, { kind: "select-source", source: "standby" }],
      [4, { kind: "resume" }],
      [6, { kind: "go", source: "primary" }],
      [6.1, { kind: "go", source: "standby" }],
      [6.2, { kind: "ack", source: "primary", occurrence: "cue-1", outcome: "observed" }],
      [6.6, { kind: "ack", source: "standby", occurrence: "cue-2", outcome: "observed" }],
      [7, { kind: "display", frame: 48, sample: 100000 }],
    ];
    const log = await journal(source, inputs);
    const recovered = await replayOfflineRehearsal(source, JSON.parse(JSON.stringify(log)), ticks(9));
    expect(recovered.ledger.map(row => [row.id, row.cue, row.authority, row.status])).toEqual([
      ["cue-1", "arrival-2", "primary", "unknown"],
      ["cue-2", "reveal-4", "standby", "late"],
      ["cue-3", "departure-6", "standby", "planned"],
    ]);
    expect(recovered).toMatchObject({ authority: "standby", branch: "reveal", observations: [{ frame: 48, expectedSample: 96000, offsetSamples: 4000 }] });
    expect(recovered.notes.filter(n => n.status === "held").length).toBeGreaterThanOrEqual(3);
  });

  it("records monotonically numbered display frames across a planned loop seam", async () => {
    const source = plan();
    source.branches = [];
    source.score.cues = source.score.cues.filter(cue => cue.trigger.type === "time");
    delete source.captions["quiet-4"];
    delete source.captions["reveal-4"];
    source.score.loop = { start: 0, end: ticks(10) };
    const common = start.filter(([, action]) => action.kind !== "branch");
    const inputs: OperatorInput[] = [...common,
      [9.96, { kind: "display", frame: 239, sample: 478000 }],
      [10, { kind: "display", frame: 240, sample: 480000 }],
      [10.05, { kind: "display", frame: 241, sample: 486000 }],
    ];
    const receipt = await replayOfflineRehearsal(source, await journal(source, inputs), ticks(10.1));
    expect(receipt.pass).toBe(1);
    expect(receipt.observations.map(row => [row.frame, row.expectedSample, row.offsetSamples]))
      .toEqual([[239, 478000, 0], [240, 480000, 0], [241, 482000, 4000]]);
    expect(receipt.ledger.map(row => row.cue)).toEqual(["arrival-2", "departure-6"]);
  });

  it("replays 20 seeded restarts over ten simulated minutes against a hand-derived loop list", async () => {
    const source = plan();
    source.branches = [];
    source.score.loop = { start: 0, end: ticks(10) };
    source.score.cues = [source.score.cues[0], source.score.cues[3]];
    delete source.captions["quiet-4"];
    delete source.captions["reveal-4"];
    // Two time cues per complete ten-second pass, at samples 96,000 and 288,000.
    const expected = Array.from({ length: 60 }, (_, pass) => [
      ["arrival-2", pass, (pass * 10 + 2) * 48000],
      ["departure-6", pass, (pass * 10 + 6) * 48000],
    ]).flat();
    let seed = 17;
    for (let i = 0; i < 20; i++) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      const restartAt = 1 + seed % 599;
      const log = await journal(source, start.filter(([, action]) => action.kind !== "branch"));
      const earlier = await replayOfflineRehearsal(source, log, ticks(restartAt));
      expect(earlier.ledger.every(row => row.wallTick < restartAt * 48000)).toBe(true);
      const resumed = await replayOfflineRehearsal(source, JSON.parse(JSON.stringify(log)), ticks(600));
      expect(resumed.ledger.map(row => [row.cue, row.pass, row.wallTick])).toEqual(expected);
      expect(new Set(resumed.ledger.map(row => row.id)).size).toBe(120);
    }
  });

  it("seeks without delivery, checks the frozen score and refuses conflicting inputs", async () => {
    const source = plan();
    const log = await journal(source, [
      ...start, [1, { kind: "seek", to: ticks(7) }], [2, { kind: "go", source: "primary" }],
    ]);
    const seek = await replayOfflineRehearsal(source, log, ticks(3));
    expect(seek.ledger).toEqual([]);
    expect(seek.pendingCaptions).toEqual([]);
    await expect(replayOfflineRehearsal({ ...source, takeDigest: "b".repeat(64) }, log, ticks(3))).rejects.toThrow(/different frozen/);
    log.entries.push({ ...log.entries[0], seq: 30 });
    await expect(replayOfflineRehearsal(source, log, ticks(3))).rejects.toThrow(/Conflicting duplicate/);
  });
});
