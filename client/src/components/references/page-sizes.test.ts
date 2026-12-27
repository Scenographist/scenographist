import { expect, it } from "vitest";
import { linesOf, sizesIn } from "./page-sizes";

/** Each size as "what the form gets, unit", with ? for what the line leaves open. */
const read = (text: string) => sizesIn(text).map(({ size, unit }) => `${size || "?"} ${unit || "?"}`);

it.each([
  ["The opening is 2.00 m wide", ["2.00 m"]],
  ["Öffnung 2,40 m", ["2.40 m"]],
  ["Wall 2000mm x 350 mm", ["2000 mm", "350 mm"]],
  ["DOOR 900 MM", ["900 mm"]],
  ["Plinth 45 centimetres, 1.5 metres long", ["45 cm", "1.5 m"]],
  ["Width: 2.400 m", ["2.400 m"]],
  ["Level +0.150 m", ["0.150 m"]],
  // A unit written once is not lent to its neighbour: "2 x 3 m" may be two pieces.
  ["12.00 x 8.00 m", ["12.00 ?", "8.00 m"]],
  ["800x1200", ["800 ?", "1200 ?"]],
  ["Ø 300", ["300 ?"]],
  ["2.00", ["2.00 ?"]],
  ["2000", ["2000 ?"]],
  ["opening 2000 wide", ["2000 ?"]],
  ["clear height: 2400", ["2400 ?"]],
  ["1200-1500 mm", ["1500 mm"]],
])("reads the sizes of “%s”", (text, sizes) => expect(read(text)).toEqual(sizes));

it.each([
  ["6' 6\"", ["6' 6\" ft"]],
  ["6′-6 1/2″ clear", ["6'-6 1/2\" ft"]],
  ["Wall 12’ long, 5½” thick", ["12 ft", "5 1/2 in"]],
  ["3'-0\" x 6'-8\"", ["3'-0\" ft", "6'-8\" ft"]],
  ["5 ft. 6 in. high", ["5 ft 6 in ft"]],
  ["30 in wide, 12 feet", ["30 in", "12 ft"]],
  ["Put 3 in the corner", []],
  ["“Room 12”", []],
])("reads feet and inches of “%s”", (text, sizes) => expect(read(text)).toEqual(sizes));

it.each([
  ["1,250 mm", ["? mm"]],
  ["1.250 mm", ["? mm"]],
  ["2 400 mm", ["? mm"]],
  ["1’250 mm", ["? mm"]],
  ["2.400", ["? ?"]],
  ["1,250.50 mm", ["1250.50 mm"]],
  ["1.250,50 mm", ["1250.50 mm"]],
  ["0.250", ["0.250 ?"]],
])("does not choose between two ways to read “%s”", (text, sizes) => expect(read(text)).toEqual(sizes));

it.each([
  "Scale 1:50", "1 : 100 @ A1", "1/50", "1/4\" = 1'-0\"", "1 cm = 1 m", "12.03.2026", "2026-03-12", "12/03/26", "18 Dec 2026", "10:30", "A-101", "DR-A-0101", "E1.02 Section", "Rev. 2.00",
  "Sheet 1.02", "Room 1.01", "3.2.1 Walls", "24.50 m²", "24.50 m2", "24.50 sq m", "1.50 kN/m", "€ 12.50", "12.50 kg", "50.00 %", "0.00", "-0.15 m", "3", "020 7946 0958", "3 chairs", "",
])("finds no size in “%s”", (text) => expect(read(text)).toEqual([]));

it("keeps a size beside a scale, and one written in two units", () => {
  expect(read("Scale 1:50, opening 2.00 m")).toEqual(["2.00 m"]);
  expect(read("1.00 m = 3' 3 3/8\"")).toEqual(["1.00 m", "3' 3 3/8\" ft"]);
});

it("is quick on a long line made to be slow", () => {
  const start = performance.now();
  for (const text of ["1 ".repeat(1000), "1".repeat(2000), "1.".repeat(1000), "a-".repeat(1000), "1 1/".repeat(500), " ".repeat(2000)]) sizesIn(text);
  expect(performance.now() - start).toBeLessThan(1500);
});

const run = (str: string, x: number, y: number, width: number, size = 10, [a, b, c, d] = [1, 0, 0, 1]) => ({ str, transform: [a * size, b * size, c * size, d * size, x, y], width, height: size });
/** A page 200 wide and 100 high, not turned. */
const flat = { width: 200, height: 100, convertToViewportPoint: (x: number, y: number) => [x, 100 - y] };

it("joins a line written in pieces and in any order, and parts columns", () => {
  const lines = linesOf([run("00", 22, 50, 12), run("2.", 14, 50, 8), run("m", 37, 50, 8), run("2", 45.5, 53.5, 3, 5), run("8.00", 120, 50, 24), run("8.00", 120.3, 50, 24), run(" ", 60, 50, 3)], flat);
  expect(lines.map((line) => line.text)).toEqual(["2.00 m2", "8.00"]);
  expect(lines[1].region).toEqual({ left: 0.6, top: 0.4, right: 0.72, bottom: 0.525 });
});

it("places upright text and text of a turned page where it is seen", () => {
  const up = linesOf([run("2.", 50, 20, 8, 10, [0, 1, -1, 0]), run("00", 50, 28, 12, 10, [0, 1, -1, 0])], flat);
  expect(up).toEqual([{ text: "2.00", region: { left: 0.2, top: 0.6, right: 0.263, bottom: 0.8 } }]);
  // The same page turned by 90°: what was at the bottom left is at the top left.
  const turned = linesOf([run("2.00", 20, 10, 20)], { width: 100, height: 200, convertToViewportPoint: (x, y) => [y, x] });
  expect(turned[0].region).toEqual({ left: 0.075, top: 0.1, right: 0.2, bottom: 0.2 });
});

it("leaves out text outside the shown part of the page", () => {
  expect(linesOf([run("2.00 m", -80, 50, 30)], flat)).toEqual([]);
});
