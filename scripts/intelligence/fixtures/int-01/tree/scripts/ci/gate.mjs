// Synthetic gate table for the check-inventory fixture tree.
/** Jobs that must succeed on every run. */
export const ALWAYS = ['changes', 'lint'];
/** Jobs that may be skipped when the route is prose. */
export const ROUTED = [
  // The sharded unit suite.
  'unit',
];
