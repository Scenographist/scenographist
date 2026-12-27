import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Candidate } from "@shared/xr/ar-flow";
import { observationPrefix, readArObservations } from "@/lib/ar-observations";
import { vec, type Vec3 } from "@shared/xr/space";
import { ArCalibrationPanel, type ArSensors } from "./ar-calibration-panel";
import { MockSession, MockXr } from "../../../../tests/fixtures/xr/mock-xr";

afterEach(() => { cleanup(); localStorage.clear(); });
const prov = { method: "total-station" as const, by: "fixture surveyor", at: "2026-12-11T09:00:00Z" };
const cand = (id: string, label: string, x: number, extra: Partial<Candidate> = {}): Candidate =>
  ({ id, label, take: vec(x, 0, 0), site: vec(x + 2, 0, 3), unit: "m", provenance: prov, verified: true, accuracy: 0.002, ...extra });
const CANDS = [cand("A", "Stage-left pin", 0), cand("B", "Stage-right pin", 6), cand("N", "Centre pin", 1), { id: "D", label: "Door jamb", take: vec(3, 0, 0) }];
const EXTENT = [vec(10, 0, 8)];
const sensors = (floor: Vec3 | null = vec(0, 1, 0)): ArSensors => {
  let t = 0, n = 0;
  return { floorNormal: () => floor, now: () => `2026-12-11T09:${String(10 + t++).padStart(2, "0")}:00Z`, newId: () => `cal-${++n}` };
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const pick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(name) }));
const button = (name: string) => screen.getByRole("button", { name });
const text = (id: string) => screen.getByTestId(id).textContent;

describe("#385 AR calibration panel (mocked XR and tracking; no camera)", () => {
  it("returns to the plan and removes both listeners when the runtime ends AR", async () => {
    const xr = new MockXr();
    render(<ArCalibrationPanel takeId="take-a" candidates={CANDS} sensors={sensors()} xr={xr} />);
    await act(async () => { fireEvent.click(button("Open AR")); });
    expect(xr.last.listenerCount).toBe(2);
    await act(async () => { await xr.last.end(); });
    expect(button("Open AR")).toBeTruthy();
    expect(text("ar-plan")).toMatch(/2D plan is available/);
    expect(xr.last.listenerCount).toBe(0);
  });

  it("ends a session granted after the frozen take was replaced", async () => {
    const session = new MockSession(["local-floor"]);
    let grant!: (session: MockSession) => void;
    const pending = new Promise<MockSession>(resolve => { grant = resolve; });
    const xr = { isSessionSupported: async () => true, requestSession: () => pending };
    const device = sensors();
    const view = render(<ArCalibrationPanel takeId="take-a" candidates={CANDS} sensors={device} xr={xr} />);
    fireEvent.click(button("Open AR"));
    await settle();
    view.rerender(<ArCalibrationPanel takeId="take-b" candidates={CANDS} sensors={device} xr={xr} />);
    await act(async () => { grant(session); await pending; });
    expect(session.ended).toBe(true);
    expect(session.listenerCount).toBe(0);
    expect(screen.getByRole("region", { name: "AR calibration · take take-b" })).toBeTruthy();
    expect(button("Open AR")).toBeTruthy();
  });

  it("asks for nothing on mount, falls back to the 2D plan when AR is denied, and keeps Calibrate unavailable", async () => {
    const xr = new MockXr({ refuse: true });
    render(<ArCalibrationPanel takeId="take-a" candidates={CANDS} sensors={sensors()} xr={xr} />);
    await settle();
    expect(xr.requests).toBe(0);
    expect(screen.getByRole("region", { name: "AR calibration · take take-a" })).toBeTruthy();
    await act(async () => { fireEvent.click(button("Open AR")); });
    expect(xr.requests).toBe(1);
    expect(text("ar-plan")).toBe("AR was not allowed or was cancelled; showing the 2D plan");
    expect(button("Calibrate").getAttribute("aria-disabled")).toBe("true");
    expect(text("ar-status")).toBe("Not aligned: the 2D plan and take are shown without site placement");
  });

  it("names a missing measurement basis and warns about close anchors before measuring", async () => {
    render(<ArCalibrationPanel takeId="take-a" candidates={CANDS} extent={EXTENT} sensors={sensors()} xr={new MockXr()} />);
    pick("Stage-left pin"); pick("Door jamb");
    expect(screen.getByRole("list", { name: "Before calibrating" }).textContent).toContain("Door jamb: no measurement accuracy declared, so its error cannot be bounded");
    pick("Door jamb"); pick("Centre pin");
    fireEvent.change(screen.getByRole("combobox", { name: /Intended use/ }), { target: { value: "setting-out" } });
    expect(text("ar-spacing")).toMatch(/^These references are 1\.000 m apart\. .* more than the 0\.01 m tolerance for setting-out\./);
  });

  it("calibrates, loses tracking (stale), asks to realign after recovery, and cancel/reset never touch the take", async () => {
    const props = { takeId: "take-a", candidates: CANDS, extent: EXTENT, sensors: sensors(), xr: new MockXr() };
    const { rerender } = render(<ArCalibrationPanel {...props} />);
    await act(async () => { fireEvent.click(button("Open AR")); });
    expect(text("ar-mode")).toBe("AR open");
    pick("Stage-left pin"); pick("Stage-right pin");
    fireEvent.change(screen.getByRole("combobox", { name: /Intended use/ }), { target: { value: "layout-check" } });
    expect(text("ar-floor")).toBe("Floor up direction 0.0° from vertical · site units m, shown in metres");
    fireEvent.click(button("Calibrate"));
    fireEvent.click(button("Use this alignment"));
    expect(text("ar-status")).toBe("Aligned to take take-a by calibration cal-1");
    expect(text("ar-confidence")).toBe("Accuracy unknown: measure a checkpoint before relying on positions");

    rerender(<ArCalibrationPanel {...props} tracking="lost" />);
    expect(text("ar-status")).toBe("Stale: Tracking was lost. Last alignment cal-1 is shown for reference only.");
    rerender(<ArCalibrationPanel {...props} tracking="tracking" />);
    expect(text("ar-status")).toBe("Stale: Tracking was lost. Tracking is back; realign before relying on positions (last alignment cal-1).");
    expect(screen.queryByRole("button", { name: "Use this alignment" })).toBeNull();
    fireEvent.click(button("Realign"));
    fireEvent.click(button("Cancel"));
    expect(text("ar-status")).toContain("Stale"); // cancelling the realignment draft keeps the stale state
    fireEvent.click(button("Realign"));
    fireEvent.click(button("Use this alignment"));
    expect(text("ar-status")).toBe("Aligned to take take-a by calibration cal-3");
    fireEvent.click(button("Reset alignment on this device"));
    expect(text("ar-status")).toBe("Not aligned: the 2D plan and take are shown without site placement");
    expect(screen.getByText(/Take take-a · frozen geometry/)).toBeTruthy();
  });

  it("archives committed records for one take without restoring a saved record as active alignment", async () => {
    const props = { takeId: "take-a", candidates: CANDS, sensors: sensors(), xr: new MockXr() };
    const { rerender, unmount } = render(<ArCalibrationPanel {...props} />);
    fireEvent.click(screen.getByText("Calibration observations"));
    await act(async () => { fireEvent.click(button("Open AR")); });
    pick("Stage-left pin"); pick("Stage-right pin");
    fireEvent.click(button("Calibrate"));
    expect((button("Save observation") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("Use this alignment"));
    fireEvent.click(button("Save observation"));
    fireEvent.click(button("Save observation"));
    expect(readArObservations(localStorage, "take-a").records).toMatchObject([{
      id: "cal-1", takeId: "take-a", mode: "1:1", frame: "site-floor/y-up/m",
      transform: { translation: { x: 2, y: 0, z: 3 } }, residuals: { baselineLengthM: 0 },
    }]);
    rerender(<ArCalibrationPanel {...props} tracking="lost" />);
    expect((button("Save observation") as HTMLButtonElement).disabled).toBe(true);
    unmount();

    const written = localStorage.getItem(`${observationPrefix("take-a")}cal-1`)!;
    expect(JSON.parse(written)).toMatchObject({ format: "scenographist.ar-observation/1", qualification: "reference-only" });
    localStorage.setItem(`${observationPrefix("take-b")}cal-1`, written);
    const view = render(<ArCalibrationPanel {...props} xr={new MockXr({ refuse: true })} />);
    fireEvent.click(screen.getByText("Calibration observations"));
    await act(async () => { fireEvent.click(button("Open AR")); });
    expect(text("ar-plan")).toMatch(/showing the 2D plan/);
    expect(text("ar-status")).toMatch(/^Not aligned/);
    expect(screen.getByRole("list", { name: "Saved calibration observations" }).textContent).toContain("cal-1 · 1:1 scale · Reference only");
    view.rerender(<ArCalibrationPanel {...props} takeId="take-b" />);
    expect(screen.queryByRole("list", { name: "Saved calibration observations" })).toBeNull();
    expect(screen.getByText("Some saved observations could not be read.")).toBeTruthy();
  });

  it("refuses a tilted floor with a retry instruction and returns focus to Calibrate", async () => {
    render(<ArCalibrationPanel takeId="take-a" candidates={CANDS} sensors={sensors(vec(0, 1, 0.5))} xr={new MockXr()} />);
    await act(async () => { fireEvent.click(button("Open AR")); });
    pick("Stage-left pin"); pick("Stage-right pin");
    fireEvent.click(button("Calibrate"));
    expect(screen.getByRole("alert").textContent).toBe("Floor up direction is 26.6° from vertical (limit 10°); find a level floor area · site units m, shown in metres");
    expect(document.activeElement).toBe(button("Calibrate"));
  });

  describe("placed over the camera", () => {
    const SITE = { A: vec(2, 0, 3), B: vec(8, 0, 3), N: vec(3, 0, 3) };
    /** The session's space is the site here, so a pointed position is a site position. */
    const open = async (overlay = true, candidates = CANDS) => {
      const at = { point: SITE.A as Vec3, normal: vec(0, 1, 0) as Vec3 }, shown: unknown[] = [], xr = new MockXr();
      const session = new MockSession(["local-floor"]);
      if (overlay) Object.assign(session, { domOverlayState: { type: "screen" } });
      xr.requestSession = async () => session;
      const openDevice = vi.fn(async () => ({ point: () => at.point, floorNormal: () => at.normal, show: (_: Vec3[], take: unknown) => { shown.push(take); } }));
      render(<ArCalibrationPanel takeId="take-a" candidates={candidates} sensors={sensors()} xr={xr} openDevice={openDevice} pointingM={0.002} />);
      await act(async () => { fireEvent.click(button("Open AR")); });
      return { at, session, openDevice, shown };
    };
    const use = (value: string) => fireEvent.change(screen.getByRole("combobox", { name: /Intended use/ }), { target: { value } });
    const mark = (at: { point: Vec3 }, first: Vec3, second: Vec3) => {
      at.point = first; fireEvent.click(button("Mark Stage-left pin"));
      at.point = second; fireEvent.click(button("Mark Stage-right pin"));
    };
    const align = () => { pick("Stage-left pin"); pick("Stage-right pin"); use("visual-review"); fireEvent.click(button("Calibrate")); fireEvent.click(button("Use this alignment")); };
    const record = async () => {
      let blob!: Blob;
      URL.createObjectURL = (b) => { blob = b as Blob; return "blob:record"; };
      URL.revokeObjectURL = () => undefined;
      fireEvent.click(button("Download record"));
      return JSON.parse(await new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(r.result as string); r.readAsText(blob); }));
    };

    it("ends AR when the controls can't be shown over the camera", async () => {
      const { session, openDevice } = await open(false);
      expect(session.ended).toBe(true);
      expect(openDevice).not.toHaveBeenCalled();
      expect(text("ar-plan")).toContain("can't show the controls over the camera");
    });

    it("drops the placement and its checks when the intended use changes", async () => {
      const { at, shown } = await open();
      align();
      mark(at, SITE.A, SITE.B);
      at.point = vec(3.05, 0, 3); fireEvent.click(button("Check Centre pin"));
      expect(text("ar-confidence")).toContain("within the 0.1 m tolerance");
      use("setting-out");
      expect(text("ar-confidence")).toContain("Accuracy unknown");
      expect(screen.queryByRole("button", { name: "Download record" })).toBeNull();
      expect(shown.at(-1)).toBeNull();
      mark(at, SITE.A, SITE.B);
      at.point = vec(3.05, 0, 3); fireEvent.click(button("Check Centre pin"));
      expect(text("ar-confidence")).toContain("outside the 0.01 m tolerance");
    });

    const typed = (id: string, site: Vec3) => CANDS.map((c) => c.id === id ? { ...c, site } : c);
    it.each([["further apart", vec(8.5, 0, 3), "6.500 m apart in the survey"], ["higher", vec(8, 0.4, 3), "0.400 m in the survey"]])("refuses a survey whose marks are %s than in the take", async (_, site, said) => {
      await open(true, typed("B", site));
      pick("Stage-left pin"); pick("Stage-right pin"); use("visual-review"); fireEvent.click(button("Calibrate"));
      expect(text("ar-error")).toContain(said);
      expect(screen.queryByRole("button", { name: "Use this alignment" })).toBeNull();
    });
    it("won't check with a mark surveyed away from its place in the take", async () => {
      const { at } = await open(true, typed("N", vec(4, 0, 3)));
      align(); mark(at, SITE.A, SITE.B);
      expect(text("ar-check-problem")).toContain("Centre pin is surveyed 1.000 m from its place");
      expect(screen.queryByRole("button", { name: "Check Centre pin" })).toBeNull();
    });
    it("shows a small difference between survey and take, and asks again for a tighter use", async () => {
      const { at } = await open(true, typed("B", vec(8, 0.05, 3)));
      align(); mark(at, SITE.A, vec(8, 0.05, 3));
      expect(text("ar-place")).toContain("0 mm in height. Between them the survey and the take differ by 0 mm, and by 50 mm in height");
      use("setting-out"); mark(at, SITE.A, vec(8, 0.05, 3));
      expect(text("ar-error")).toContain("0.050 m in the survey");
    });

    it("refuses a mark at the wrong height, and records height and floor tilt as read", async () => {
      const { at } = await open();
      at.normal = vec(Math.sin(8 * Math.PI / 180), Math.cos(8 * Math.PI / 180), 0);
      align();
      mark(at, SITE.A, vec(8, 0.75, 3));
      expect(text("ar-error")).toContain("differ in height by 0.75 m");
      mark(at, SITE.A, vec(8, 0.04, 3));
      expect(text("ar-place")).toContain("to 40 mm in height");
      at.point = SITE.N; fireEvent.click(button("Check Centre pin"));
      const saved = await record();
      expect(saved.floorTiltDeg).toBeCloseTo(8, 6);
      expect(saved.marks.heightErrorM).toBeCloseTo(0.04, 9);
      expect(saved).toMatchObject({ marks: { pointingM: 0.002 }, surveyFit: { distanceErrorM: 0, heightErrorM: 0 } });
      expect(saved.initialSurveyErrorM).toBeCloseTo(0.02, 9);
      expect(saved.initialHeightErrorM).toBeCloseTo(0.02, 9);
    });
  });

  it("selecting another take starts clean, without the previous calibration", async () => {
    const xr = new MockXr();
    const s = sensors();
    const { rerender } = render(<ArCalibrationPanel takeId="take-a" candidates={CANDS} sensors={s} xr={xr} />);
    await act(async () => { fireEvent.click(button("Open AR")); });
    pick("Stage-left pin"); pick("Stage-right pin");
    fireEvent.click(button("Calibrate"));
    fireEvent.click(button("Use this alignment"));
    const other = [cand("P", "Pillar", 0), cand("Q", "Wall corner", 5)];
    rerender(<ArCalibrationPanel takeId="take-b" candidates={other} sensors={s} xr={xr} />);
    expect(screen.getByRole("region", { name: "AR calibration · take take-b" })).toBeTruthy();
    expect(text("ar-status")).toBe("Not aligned: the 2D plan and take are shown without site placement");
    expect(screen.queryByRole("checkbox", { name: /Stage-left pin/ })).toBeNull();
  });
});
