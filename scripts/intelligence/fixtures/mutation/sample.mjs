// Fixture for mutation.test.mjs and coverage.test.mjs (SCENO-INT-26).
// Text that looks like operators but is not code: "a < b && c", 'x === y'.
/* block comment: true || false */
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const isAdult = (age) => age >= 18;
export function both(a, b) {
  return a && b;
}
export const pattern = /<=|&&/;
export const label = (n) => `count ${n === 1 ? 'one' : 'many'} <= ${n}`;
export const flag = { true: 1 }.true === 1;
export function unused(a) {
  return a !== 0;
}
