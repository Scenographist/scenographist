/**
 * #417 bounded two-room approximation (31–79), against the local fixture in
 * two-room.ts. Every expected value is derived by hand in the comments.
 * Synthetic impulses only. Fixture results, not acceptance: the approximation
 * stays gated until #417's prerequisites are recorded.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PortalRehearsal } from "@/components/sound/portal-rehearsal";
import { canonicalJson, sha256Hex } from "@shared/export/take-publication";
import { onset } from "@shared/sound/offline";
import {
  EDGE_TOLERANCE_M,
  GAIN_TOLERANCE_DB,
  PORTAL_ALGORITHM,
  PortalCache,
  checkPortalInput,
  freshness,
  portalGate,
  portalTransition,
  predict,
  predictionIdentity,
  relativeDb,
  renderPortalImpulse,
  transitionGain,
  type PortalInput,
} from "@shared/sound/portal";
import { CueTransport } from "@shared/sound/timing";
import { MATERIALS, ROOMS, SURFACES, twoRoom, withPortal } from "./two-room";

afterEach(cleanup);
const RATE = 48000;
const near = (a: number, b: number, eps = 1e-12) => Math.abs(a - b) <= eps;

describe("two-room fixture (31–40)", () => {
  it("is local, with stable surface IDs, a doorway bounded by the true opening, and source and listener across it (32–35)", () => {
    const f = twoRoom();
    expect(Object.values(SURFACES)).toEqual([
      "wall-ab",
      "door-ab",
      "floor-a",
      "floor-b",
    ]);
    expect(f.portal).toMatchObject({
      id: "door-ab",
      wallId: "wall-ab",
      z0: -0.5,
      z1: 0.5,
      y0: 0,
      y1: 2.1,
    });
    expect(f.source.x).toBeLessThan(f.wall.x);
    expect(f.listener.x).toBeGreaterThan(f.wall.x);
    expect(
      ROOMS.a.outline.every((p) => p.x <= 0) &&
        ROOMS.b.outline.every((p) => p.x >= 0),
    ).toBe(true);
    expect(checkPortalInput(f)).toEqual([]);
  });

  it("pins the comparison distance and keeps authored coefficients, with units, apart from measured ones (36–38)", async () => {
    const p = await predict(twoRoom());
    expect(p.distanceM).toBe(6);
    for (const m of Object.values(MATERIALS))
      expect(m).toMatchObject({
        units: "dB transmission loss",
        status: "authored",
      });
    const closed = await predict(withPortal(twoRoom(), { open: false }));
    expect(closed.basis.coefficient).toBe("authored");
    expect(closed.basis.note).toMatch(
      /20 dB authored transmission loss for mat-door-leaf/,
    );
    const claimed = twoRoom({
      materials: {
        ...MATERIALS,
        "mat-door-leaf": { ...MATERIALS["mat-door-leaf"], status: "measured" },
      },
    });
    expect(checkPortalInput(claimed)).toEqual([
      {
        field: "materials.mat-door-leaf",
        message: "A measured coefficient needs its measurement reference.",
      },
    ]);
  });

  it("records the input revision, algorithm and basis with each prediction, and stays gated (39, 40, 50)", async () => {
    const p = await predict(twoRoom());
    expect(p).toMatchObject({
      algorithm: PORTAL_ALGORITHM,
      geometryRevision: 12,
      projectId: "proj_sound",
    });
    expect(PORTAL_ALGORITHM).toBe("direct-portal/1");
    expect(
      portalGate({ takeIntegrationRef: null, listeningEvidenceRef: null }),
    ).toEqual({
      open: false,
      message:
        "Doorway acoustics preview is not available yet. Needs S1/T1 connected to a real frozen take and the first listening evidence (#417).",
    });
    expect(
      portalGate({ takeIntegrationRef: "take", listeningEvidenceRef: null })
        .open,
    ).toBe(false);
  });
});

describe("path calculation (41–50)", () => {
  it("crosses the centre of the opening, and misses a translated opening (41–43)", async () => {
    const p = await predict(twoRoom());
    expect(p.path).toBe("through_opening");
    expect(p.crossing).toEqual({ y: 1.5, z: 0 });
    const moved = await predict(withPortal(twoRoom(), { z0: 1.5, z1: 2.5 }));
    expect(moved.path).toBe("through_wall");
    expect(moved.basis.surfaceId).toBe("wall-ab");
  });

  it("treats a ray on the edge within the declared tolerance as inside, and just beyond it as outside (44)", async () => {
    expect(EDGE_TOLERANCE_M).toBe(1e-6);
    // Listener z = 2·edge: the path crosses x = 0 half-way, at z = edge.
    const at = (z: number) =>
      predict(twoRoom({ listener: { x: 3, y: 1.5, z: 2 * z } }));
    expect((await at(0.5)).path).toBe("through_opening");
    expect((await at(0.5 + 0.5e-6)).path).toBe("through_opening");
    expect((await at(0.5 + 2e-6)).path).toBe("through_wall");
  });

  it("handles one room, a listener crossing between ticks, and a missing doorway (45–47, 69)", async () => {
    const same = await predict(twoRoom({ listener: { x: -1, y: 1.5, z: 0 } }));
    // 2 m apart: 1/(1 + (2 − 1)) = 0.5; onset 2·48000/343 = 279.88 → 280.
    expect(same).toMatchObject({
      path: "same_room",
      gain: 0.5,
      onsetSamples: 280,
      crossing: null,
    });
    const ticks = [
      { x: 3, y: 1.5, z: 0 },
      { x: 0.2, y: 1.5, z: 0 },
      { x: -0.2, y: 1.5, z: 0 },
    ];
    const paths = await Promise.all(
      ticks.map((l) => predict(twoRoom({ listener: l }))),
    );
    expect(paths.map((p) => p.path)).toEqual([
      "through_opening",
      "through_opening",
      "same_room",
    ]);
    const none = await predict(twoRoom({ portal: null }));
    expect(none).toMatchObject({
      state: "distance_only",
      path: "unknown",
      gain: 1 / 6,
      transmissionLossDb: 0,
    });
    expect(none.missing[0].action).toMatch(/keep the distance-only preview/);
  });

  it("tracks the open state without changing the stable doorway ID, and never invents a coefficient (48, 49)", async () => {
    const open = await predict(twoRoom());
    const closed = await predict(withPortal(twoRoom(), { open: false }));
    expect([open.basis.surfaceId, closed.basis.surfaceId]).toEqual([
      "door-ab",
      "door-ab",
    ]);
    const unknown = await predict(
      withPortal(twoRoom(), { open: false, leafMaterialId: "mat-unlisted" }),
    );
    expect(unknown).toMatchObject({
      state: "distance_only",
      gain: 1 / 6,
      transmissionLossDb: 0,
      basis: { coefficient: "none" },
    });
    expect(unknown.missing).toEqual([
      {
        what: "No coefficient for material mat-unlisted",
        action:
          "Author a transmission loss for mat-unlisted, with its basis, before comparing.",
      },
    ]);
    expect(
      checkPortalInput(
        twoRoom({
          materials: {
            ...MATERIALS,
            "mat-door-leaf": {
              ...MATERIALS["mat-door-leaf"],
              transmissionLossDb: Number.NaN,
            },
          },
        }),
      ),
    ).toHaveLength(1);
  });
});

describe("gain and onset (51–60)", () => {
  it("open versus closed is −20 dB by hand, and the offline impulse shows it in the same channel (51–53, 55, 60)", async () => {
    // Open: inverse distance 1/(1 + 1·(6 − 1)) = 1/6. Closed: 1/6 · 10^(−20/20) = 1/60. Relative: 20·log10(0.1) = −20 dB.
    // Onset: 6 m · 48000 / 343 m/s = 839.65 → 840 samples after the cue.
    const open = await predict(twoRoom());
    const closed = await predict(withPortal(twoRoom(), { open: false }));
    expect(open.gain).toBe(1 / 6);
    expect(near(closed.gain, 1 / 60)).toBe(true);
    expect(near(relativeDb(open.gain, closed.gain), -20, 1e-9)).toBe(true);
    expect([open.onsetSamples, closed.onsetSamples]).toEqual([840, 840]);
    const cueSample = 4800;
    const render1 = (g: number, o: number) =>
      renderPortalImpulse({
        length: 9600,
        cueSample,
        gainAt: () => g,
        onsetSamples: o,
      });
    const a = render1(open.gain, open.onsetSamples);
    const b = render1(closed.gain, closed.onsetSamples);
    const record = {
      predictedRelativeDb: relativeDb(open.gain, closed.gain),
      observedRelativeDb: relativeDb(a[onset(a, 1e-6)!], b[onset(b, 1e-6)!]),
      predictedOnset: cueSample + 840,
      observedOnset: [onset(a, 1e-6), onset(b, 1e-6)],
      toleranceDb: GAIN_TOLERANCE_DB,
    };
    expect(record.observedOnset).toEqual([5640, 5640]);
    // Float32 storage: the observed ratio is within the declared 0.01 dB.
    expect(
      Math.abs(record.observedRelativeDb - record.predictedRelativeDb),
    ).toBeLessThan(record.toleranceDb);
  });

  it("keeps gain in [0, 1] for extreme inputs and refuses impossible ones (54)", async () => {
    const far = await predict(twoRoom({ listener: { x: 9000, y: 1.5, z: 0 } }));
    expect(far.gain).toBeGreaterThan(0);
    const touching = await predict(
      twoRoom({ listener: { x: -3, y: 1.5, z: 0 } }),
    );
    expect(touching.gain).toBe(1);
    const loud = twoRoom({
      materials: {
        ...MATERIALS,
        "mat-stud-wall": {
          ...MATERIALS["mat-stud-wall"],
          transmissionLossDb: 500,
        },
      },
    });
    expect(checkPortalInput(loud)[0].message).toBe(
      "Transmission loss must be 0–120 dB.",
    );
    await expect(
      predict(twoRoom({ source: { x: Number.POSITIVE_INFINITY, y: 0, z: 0 } })),
    ).rejects.toThrow(/source/);
    const wall = await predict(withPortal(twoRoom(), { z0: 1.5, z1: 2.5 }));
    // 1/6 · 10^(−45/20) ≈ 9.37e−4.
    expect(near(wall.gain, (1 / 6) * Math.pow(10, -45 / 20))).toBe(true);
  });

  it("a seek never duplicates the onset; opening mid-cue ramps over 10 ms; undo returns the initial output (56–58)", async () => {
    const t = new CueTransport([
      { id: "impulse", emitterId: "src", tick: 100, kind: "one_shot" },
    ]);
    t.play();
    const fired = [...t.advance(150)];
    t.seek(120);
    fired.push(...t.advance(500));
    t.seek(400);
    fired.push(...t.advance(500));
    expect(fired.map((f) => f.cueId)).toEqual(["impulse"]);

    const open = await predict(twoRoom());
    const closed = await predict(withPortal(twoRoom(), { open: false }));
    const ramp = portalTransition(closed.gain, open.gain, 5000, RATE);
    expect(ramp).toMatchObject({ startSample: 5000, endSample: 5480 });
    expect(transitionGain(ramp, 5000)).toBe(closed.gain);
    expect(
      near(transitionGain(ramp, 5240), (closed.gain + open.gain) / 2),
    ).toBe(true);
    expect(transitionGain(ramp, 5480)).toBe(open.gain);

    const initial = renderPortalImpulse({
      length: 9600,
      cueSample: 4800,
      gainAt: () => closed.gain,
      onsetSamples: 840,
    });
    const states = [false, true, false];
    const afterUndo = await predict(
      withPortal(twoRoom(), { open: states[states.length - 1] }),
    );
    const undone = renderPortalImpulse({
      length: 9600,
      cueSample: 4800,
      gainAt: () => afterUndo.gain,
      onsetSamples: afterUndo.onsetSamples,
    });
    expect(Array.from(undone)).toEqual(Array.from(initial));
  });

  it("two listener poses give distinct expected results (59)", async () => {
    // Listener 2: (2, 1.5, 0.2). Crossing at t = 3/5: z = 0.12, inside. Distance √(25 + 0.04).
    const a = await predict(twoRoom());
    const b = await predict(twoRoom({ listener: { x: 2, y: 1.5, z: 0.2 } }));
    expect(b.path).toBe("through_opening");
    expect(b.crossing!.z).toBeCloseTo(0.12, 12);
    expect(b.gain).toBeCloseTo(1 / Math.sqrt(25.04), 12);
    expect(b.onsetSamples).toBe(Math.round((Math.sqrt(25.04) * RATE) / 343));
    expect([a.gain, a.onsetSamples]).not.toEqual([b.gain, b.onsetSamples]);
  });
});

describe("cache and state (61–70)", () => {
  it("keys by geometry revision, materials, opening state, position and algorithm (61–65)", async () => {
    const base = twoRoom();
    const identity = predictionIdentity(base, RATE);
    expect(identity.algorithm).toBe(PORTAL_ALGORITHM);
    const p = await predict(base);
    expect(p.key).toBe(await sha256Hex(canonicalJson(identity)));
    const variants: PortalInput[] = [
      twoRoom({ geometryRevision: 13 }),
      withPortal(base, { open: false }),
      withPortal(base, { z0: -0.4, z1: 0.6 }),
      twoRoom({
        materials: {
          ...MATERIALS,
          "mat-door-leaf": {
            ...MATERIALS["mat-door-leaf"],
            transmissionLossDb: 21,
          },
        },
      }),
    ];
    const keys = await Promise.all(
      variants.map(async (v) => (await predict(v)).key),
    );
    expect(new Set([p.key, ...keys]).size).toBe(5);
    const cache = new PortalCache();
    await cache.get(base);
    await cache.get(base);
    expect(cache.computed).toBe(1);
    const changed = await cache.get(variants[3]);
    expect(cache.computed).toBe(2);
    // A material nobody uses does not invalidate.
    await cache.get(
      twoRoom({
        materials: {
          ...MATERIALS,
          "mat-carpet": { ...MATERIALS["mat-door-leaf"], id: "mat-carpet" },
        },
      }),
    );
    expect(cache.computed).toBe(2);
    expect(changed.key).not.toBe(p.key);
  });

  it("frozen A survives live changes, and its prediction is labelled stale against them (66, 68)", async () => {
    const takeA = Object.freeze(twoRoom());
    const cache = new PortalCache();
    const a1 = await cache.get(takeA);
    const live = withPortal(twoRoom({ geometryRevision: 13 }), {
      z0: 1.5,
      z1: 2.5,
    });
    const l = await cache.get(live);
    expect(l.path).toBe("through_wall");
    const a2 = await cache.get(takeA);
    expect(a2).toEqual(a1);
    expect(await freshness(a1, takeA)).toEqual({ label: "current" });
    expect(await freshness(a1, live)).toEqual({
      label: "stale",
      message: "Made from geometry revision 12; the inputs have changed since.",
    });
  });

  it("never answers one project's lookup with another's result (67)", async () => {
    const cache = new PortalCache();
    const mine = await cache.get(twoRoom());
    const theirs = await cache.get(twoRoom({ projectId: "proj_other" }));
    expect(cache.computed).toBe(2);
    expect([mine.projectId, theirs.projectId]).toEqual([
      "proj_sound",
      "proj_other",
    ]);
    expect(mine.key).not.toBe(theirs.key);
  });

  it("invalidating the cache changes gain by a ramp and never restarts a scheduled cue (70)", async () => {
    const t = new CueTransport([
      { id: "impulse", emitterId: "src", tick: 1000, kind: "one_shot" },
    ]);
    t.play();
    const fires = [...t.advance(1500)];
    const cache = new PortalCache();
    const before = await cache.get(twoRoom());
    const after = await cache.get(withPortal(twoRoom(), { open: false }));
    expect(cache.computed).toBe(2);
    const ramp = portalTransition(before.gain, after.gain, 1500, RATE);
    fires.push(...t.advance(5000));
    expect(fires.map((f) => f.cueId)).toEqual(["impulse"]);
    expect(transitionGain(ramp, 1500)).toBe(before.gain);
  });
});

describe("accessible rehearsal (71–79)", () => {
  const OPEN_GATE = {
    takeIntegrationRef: "fixture-only",
    listeningEvidenceRef: "fixture-only",
  };

  it("shows only the gate message until the prerequisites are recorded (40)", () => {
    render(
      <PortalRehearsal
        input={twoRoom()}
        evidence={{ takeIntegrationRef: null, listeningEvidenceRef: null }}
        muted={false}
      />,
    );
    expect(screen.getByLabelText("Doorway acoustics").textContent).toMatch(
      /not available yet/,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the path, the predicted change and its basis; the toggle is a keyboard-reachable button (71, 72, 75)", async () => {
    render(
      <PortalRehearsal input={twoRoom()} evidence={OPEN_GATE} muted={false} />,
    );
    expect((await screen.findByTestId("portal-change")).textContent).toBe(
      "−20.0 dB",
    );
    expect(screen.getByTestId("portal-path").textContent).toBe(
      "Direct path open: it passes through the doorway.",
    );
    expect(screen.getByTestId("portal-basis").textContent).toMatch(
      /20 dB authored transmission loss.*Geometry revision 12; direct-portal\/1; onset 840 samples at 48000 Hz\. Predicted, not heard\./,
    );
    const toggle = screen.getByRole("button", { name: "Doorway open" });
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.getAttribute("tabindex")).toBeNull();
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(
      (
        await screen.findByRole("button", { name: "Doorway closed" })
      ).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      (await screen.findByText("Direct path blocked by the closed doorway."))
        .textContent,
    ).toBeTruthy();
  });

  it("surfaces missing data with a next action (73)", async () => {
    render(
      <PortalRehearsal
        input={withPortal(twoRoom(), {
          open: false,
          leafMaterialId: "mat-unlisted",
        })}
        evidence={OPEN_GATE}
        muted={false}
      />,
    );
    const list = await screen.findByLabelText("Missing data");
    expect(list.textContent).toBe(
      "No coefficient for material mat-unlisted. Next: Author a transmission loss for mat-unlisted, with its basis, before comparing.",
    );
  });

  it("muted shows the same change; one announcement per toggle with no cue text; focus stays on undo (74, 76, 77, 78)", async () => {
    const seen: Record<string, boolean[]> = { muted: [], audible: [] };
    const texts: Record<string, string> = {};
    for (const muted of [true, false]) {
      const key = muted ? "muted" : "audible";
      const u = render(
        <PortalRehearsal
          input={twoRoom()}
          evidence={OPEN_GATE}
          muted={muted}
          onOpenChange={(o) => seen[key].push(o)}
        />,
      );
      texts[key] = (await screen.findByTestId("portal-change")).textContent!;
      fireEvent.click(screen.getByRole("button", { name: "Doorway open" }));
      expect(screen.getByTestId("portal-announcement").textContent).toBe(
        "Doorway closed.",
      );
      const undo = screen.getByRole("button", { name: "Undo doorway change" });
      undo.focus();
      fireEvent.click(undo);
      expect(document.activeElement).toBe(undo);
      expect(screen.getByTestId("portal-announcement").textContent).toBe(
        "Doorway open.",
      );
      if (muted)
        expect(
          screen.getByText(
            /Sound is muted\. The doorway's effect is shown here instead\./,
          ),
        ).toBeTruthy();
      u.unmount();
    }
    expect(texts.muted).toBe(texts.audible);
    expect(seen.muted).toEqual(seen.audible);
    expect(seen.muted).toEqual([false, true]);
  });

  it("keeps its important labels as text, so a narrow layout cannot reduce them to icons (79)", async () => {
    render(
      <PortalRehearsal input={twoRoom()} evidence={OPEN_GATE} muted={false} />,
    );
    await screen.findByTestId("portal-change");
    const text = screen.getByTestId("portal-rehearsal").textContent!;
    for (const label of [
      "Doorway door-ab",
      "Direct path open",
      "Predicted change if the doorway is closed",
      "Basis",
      "Undo doorway change",
    ])
      expect(text).toContain(label);
  });
});
