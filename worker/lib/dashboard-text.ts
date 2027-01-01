/** Words and links shared by the dashboard's lists and the owner's notices. */
export function toIso(at: string) {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(at) ? `${at.replace(" ", "T")}Z` : at;
}
export const clip = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
export const reviewHref = (sceneId: string) => `/studio/${sceneId}?review=1`;
