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
  ["W900 x H2100", ["900 ?", "2100 ?"]],
  ["W900xH2100xD45", ["900 ?", "2100 ?"]],
  ["H2400mm", ["2400 mm"]],
  ["L=2400", ["2400 ?"]],
  ["1.00 m 3 pieces", ["1.00 m"]],
])("reads the sizes of “%s”", (text, sizes) => expect(read(text)).toEqual(sizes));

it.each([
  ["6' 6\"", ["6' 6\" ft"]],
  ["6′-6 1/2″ clear", ["6'-6 1/2\" ft"]],
  ["Wall 12’ long, 5½” thick", ["12 ft", "5 1/2 in"]],
  ["3'-0\" x 6'-8\"", ["3'-0\" ft", "6'-8\" ft"]],
  ["5 ft. 6 in. high", ["5 ft 6 in ft"]],
  ["30 in wide, 12 feet", ["30 in", "12 ft"]],
  ["Put 3 in the corner", []],
  ["N 45°30'15\" E 120.55'", ["120.55 ft"]],
  ["45° 6'-0\" long", ["6'-0\" ft"]],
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
  "Sheet 1.02", "Room 1.01", "3.2.1 Walls", "24.50 m²", "24.50 m2", "24.50 sq m", "24.50 m sq", "100 ft sq", "100' sq", "24.50 m 2", "24.50 square metres", "N 45°30'15\" E", "52° 30' N", "30°15'", "N 45°-30'-15\" E", "3.50 kPa", "0.25 MPa", "2.40¹",
  "D101", "L2.40", "W900", "1.50 kN/m", "€ 12.50", "12.50 kg", "50.00 %", "0.00", "-0.15 m", "3", "020 7946 0958", "3 chairs", "",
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

/** What a page says and offers, from texts as pdfjs gives them in Helvetica. */
const page = (...runs: [string, number, number, number, number][]) =>
  linesOf(runs.map(([str, size, x, y, width]) => run(str, x, y, width, size)), { width: 600, height: 400, convertToViewportPoint: (x: number, y: number) => [x, 400 - y] })
    .map(({ text }) => [text, ...read(text)]);

it("keeps two small lines beside a larger title apart", () => {
  const small = [["Opening width", 10, 230, 214, 63], ["2.00 m", 10, 300, 214, 31], ["Opening height", 10, 230, 201, 66], ["2.10 m", 10, 304, 201, 31]] as [string, number, number, number, number][];
  for (const title of [["DETAIL 7", 36, 40, 215, 160], ["7", 40, 200, 207.5, 22]] as [string, number, number, number, number][]) {
    const lines = page(title, ...small);
    expect(lines).toContainEqual(["Opening width 2.00 m", "2.00 m"]);
    expect(lines).toContainEqual(["Opening height 2.10 m", "2.10 m"]);
  }
  // A number in its own piece stays with its small line.
  expect(page(["PLAN", 24, 40, 200, 66], ["2", 10, 108, 209, 6], ["doors", 10, 117, 209, 27])).toContainEqual(["2 doors"]);
});

it.each<[string, [string, number, number, number, number][], string[]]>([
  ["with a slash", [["6'-5", 10, 50, 200, 16.4], ["1", 6, 68.5, 204, 3.3], ["/", 8, 72, 202, 2.2], ["2", 6, 74.5, 200, 3.3], ["\"", 10, 78, 200, 3.6]], ["6'-5 1/2\"", "6'-5 1/2\" ft"]],
  ["after one digit", [["5", 10, 50, 200, 5.6], ["1", 6, 56, 204, 3.3], ["/", 8, 59.5, 202, 2.2], ["2", 6, 62, 200, 3.3], ["\"", 10, 65.5, 200, 3.6]], ["5 1/2\"", "5 1/2 in"]],
  ["with nothing before it", [["1", 6, 56, 204, 3.3], ["/", 6, 59.5, 202, 1.7], ["2\"", 6, 61.5, 200, 5.5]], ["1/2\"", "1/2 in"]],
  ["one above the other", [["6'-5", 10, 50, 200, 16.4], ["3", 6, 70, 204, 3.3], ["16", 6, 68.4, 197, 6.7], ["\"", 10, 76, 200, 3.6]], ["6'-5 3/16\"", "6'-5 3/16\" ft"]],
  ["as large as the rest", [["6'-5", 10, 50, 200, 16.4], ["1", 10, 68, 205.5, 5.6], ["2", 10, 68, 194.5, 5.6], ["\"", 10, 74.5, 200, 3.6]], ["6'-5 1/2\"", "6'-5 1/2\" ft"]],
  ["small on the same line", [["6'-5", 10, 50, 200, 16.4], ["1/2", 6, 67, 200, 8.3], ["\"", 10, 76, 200, 3.6]], ["6'-5 1/2\"", "6'-5 1/2\" ft"]],
])("reads a drawn fraction %s", (_, runs, line) => expect(page(...runs)).toEqual([line]));

it("does not take a raised digit for a digit of the number or for a length", () => {
  expect(page(["24.50 m", 10, 50, 200, 36.1], ["2", 5, 88.5, 204, 2.8])).toEqual([["24.50 m2"]]);
  expect(page(["2.40", 10, 50, 200, 19.5], ["5", 6, 70, 204, 3.3])).toEqual([["2.40⁵"]]);
});

it("is quick on a page that writes every character on its own", () => {
  const runs = Array.from({ length: 5_000 }, (_, n) => run("0123456789 m"[n % 12], (n % 100) * 6, Math.floor(n / 100) * 12, 5.6));
  const start = performance.now();
  linesOf(runs, flat);
  expect(performance.now() - start).toBeLessThan(1500);
});
