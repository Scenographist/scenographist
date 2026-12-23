/**
 * Answer key for spatial meaning (#554). Expected values are typed by hand from
 * the stage conventions, not computed by the code under test. Written by the
 * same session as the code; a native reader and a stage practitioner have not
 * reviewed it.
 *
 * The subject starts at (1, 0.5, -2). The entrance is at (-3, 0.5, 2), turned 90 degrees.
 */
import type { LengthProblem, Quantity } from "../../shared/spatial-meaning";

export const START = { x: 1, y: 0.5, z: -2 };
export const ENTRANCE = { x: -3, y: 0.5, z: 2 };

/** Each row is one physical length written several ways. */
export const sameLength: { metres: number; written: Quantity[] }[] = [
  { metres: 1.2, written: [
    { text: "1.2 m", locale: "en" }, { text: "1.20 m", locale: "en" }, { text: "120 cm", locale: "en" }, { text: "1200 mm", locale: "en" }, { text: "1 m 20 cm", locale: "en" },
    { text: "1,20 m", locale: "fr" }, { text: "1,2 mètre", locale: "fr" }, { text: "1200 mm", locale: "fr" }, { text: "1,20\u00a0m", locale: "fr" },
    { text: "1,20 m", locale: "tr" }, { text: "1,2 metre", locale: "tr" }, { text: "120 santimetre", locale: "tr" }, { text: "120 SANTİM", locale: "tr" },
    { text: "١٫٢ م", locale: "ar" }, { text: "١٢٠ سم", locale: "ar" }, { text: "\u200f١٫٢٠ متر\u200f", locale: "ar" }, { text: "1.2 م", locale: "ar" }, { text: "١٢٠٠ مم", locale: "ar" },
  ] },
  { metres: 1.2192, written: [
    { text: "4 ft", locale: "en" }, { text: "48 in", locale: "en" }, { text: "3' 12\"", locale: "en" }, { text: "121.92 cm", locale: "en" },
    { text: "4 pieds", locale: "fr" }, { text: "48 pouces", locale: "fr" }, { text: "4 ayak", locale: "tr" }, { text: "48 inç", locale: "tr" }, { text: "٤ قدم", locale: "ar" }, { text: "٤٨ بوصة", locale: "ar" },
  ] },
  { metres: -0.75, written: [
    { text: "-0.75 m", locale: "en" }, { text: "−75 cm", locale: "en" }, { text: "-0,75 m", locale: "fr" }, { text: "−750 mm", locale: "tr" }, { text: "-٠٫٧٥ م", locale: "ar" },
  ] },
  { metres: 1.5048, written: [{ text: "1 m 1 ft 7.874015748 in", locale: "en" }, { text: "150,48 cm", locale: "fr" }] },
];

export const refused: { quantity: Quantity; reason: LengthProblem }[] = [
  { quantity: { text: "1.2", locale: "en" }, reason: "missing-unit" },
  { quantity: { text: "1,2", locale: "fr" }, reason: "missing-unit" },
  { quantity: { text: "١٫٢", locale: "ar" }, reason: "missing-unit" },
  { quantity: { text: "1,20 m", locale: "en" }, reason: "ambiguous-number" },
  { quantity: { text: "1,200 mm", locale: "en" }, reason: "ambiguous-number" },
  { quantity: { text: "1.200 mm", locale: "tr" }, reason: "ambiguous-number" },
  { quantity: { text: "1.200,5 mm", locale: "fr" }, reason: "ambiguous-number" },
  { quantity: { text: "١٬٢٠٠ مم", locale: "ar" }, reason: "ambiguous-number" },
  { quantity: { text: "about 1 m", locale: "en" }, reason: "unsupported-notation" },
  { quantity: { text: "1-2 m", locale: "en" }, reason: "unsupported-notation" },
  { quantity: { text: "3 cubits", locale: "en" }, reason: "unsupported-notation" },
  { quantity: { text: "1 200 mm", locale: "fr" }, reason: "unsupported-notation" },
];

/** Moving 1.2 m from where the subject is, or from the entrance, between centres. */
export const placed: { direction: string; observer: string | null; anchor: "entrance" | null; to: { x: number; y: number; z: number } }[] = [
  { direction: "left", observer: "audience", anchor: null, to: { x: -0.2, y: 0.5, z: -2 } },
  { direction: "right", observer: "audience", anchor: null, to: { x: 2.2, y: 0.5, z: -2 } },
  { direction: "left", observer: "performer", anchor: null, to: { x: 2.2, y: 0.5, z: -2 } },
  { direction: "right", observer: "performer", anchor: null, to: { x: -0.2, y: 0.5, z: -2 } },
  { direction: "upstage", observer: null, anchor: null, to: { x: 1, y: 0.5, z: -3.2 } },
  { direction: "downstage", observer: null, anchor: null, to: { x: 1, y: 0.5, z: -0.8 } },
  { direction: "above", observer: null, anchor: null, to: { x: 1, y: 1.7, z: -2 } },
  { direction: "left", observer: "audience", anchor: "entrance", to: { x: -4.2, y: 0.5, z: -2 } },
  { direction: "left", observer: "performer", anchor: "entrance", to: { x: -1.8, y: 0.5, z: -2 } },
  // The entrance is turned 90 degrees, so it faces +X and its own left is -Z (upstage).
  { direction: "front", observer: "object", anchor: "entrance", to: { x: -1.8, y: 0.5, z: -2 } },
  { direction: "behind", observer: "object", anchor: "entrance", to: { x: -4.2, y: 0.5, z: -2 } },
  { direction: "left", observer: "object", anchor: "entrance", to: { x: 1, y: 0.5, z: 0.8 } },
  { direction: "right", observer: "object", anchor: "entrance", to: { x: 1, y: 0.5, z: 3.2 } },
];
