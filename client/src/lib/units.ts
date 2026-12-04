export function formatLength(value: number) {
  return `${value.toFixed(1)} m`;
}
/** Workshop lengths: stored in metres, shown in whole millimetres (0.1 mm when fractional). */
export function formatMillimetres(metres: number) {
  const mm = Math.round(metres * 10000) / 10;
  return `${Number.isInteger(mm) ? mm.toFixed(0) : mm.toFixed(1)} mm`;
}
