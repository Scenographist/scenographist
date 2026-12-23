/** These same portable entrypoints must also bundle and execute in the client. */
import { describe, it, expect } from "vitest";
import exhibition from "../../../tests/fixtures/experience/exhibition.json";
import festival from "../../../tests/fixtures/experience/festival.json";
import { sceneSchema } from "../../../shared/scene";
import { analyzeJourneys } from "../../../shared/lens/experience/journeys";
import { analyzeExhibition } from "../../../shared/lens/experience/exhibition";
import {
  projectionGeometry,
  viewingAnalysis,
} from "../../../shared/lens/experience/audiovisual";

describe("portable experience analysis in the client", () => {
  it("loads the Boolean library through the client bundler and keeps concave containment explicit", () => {
    const scene = sceneSchema.parse(exhibition.scene),
      before = JSON.stringify(scene);
    const a = analyzeExhibition(exhibition.plan, scene, exhibition.options);
    expect(a.stands[0].withinVenue).toBe(false);
    expect(a.utilization.allocatedAreaM2).toBe(20);
    expect(a.routes[0].withinVenue).toBe(false);
    expect(JSON.stringify(scene)).toBe(before);
  });
  it("reports finite-width circulation conflicts without inventing an obstruction or capacity judgment", () => {
    const a = analyzeJourneys(festival.plan, sceneSchema.parse(festival.scene));
    expect(a.intersectionCount).toBe(0);
    expect(a.routePairs[0]).toMatchObject({
      centrelineGapM: 1,
      corridorRelationship: "overlap",
    });
    expect(a.notice).toContain("no time");
    expect(a.notice).toContain("capacity");
  });
  it("leaves off-axis lens compatibility and coplanar angular spans unknown", () => {
    const surface = exhibition.av.surface;
    expect(
      viewingAnalysis(surface.position, surface).horizontalSpanDegrees,
    ).toBeNull();
    const a = projectionGeometry({
      surface,
      throwRatio: {
        min: 1,
        max: 2,
        evidence: { kind: "explicit-input", reference: "Test assumption only" },
      },
      lensPosition: { x: 2, y: 2, z: 6 },
    });
    expect(a.onAxis).toBe(false);
    expect(a.withinInputRatioRange).toBeNull();
  });
});
