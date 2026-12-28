// Levels the open rehearsal gives each lighting position, by object ID, for the 3D view. Null when nothing is playing.
let levels: ReadonlyMap<string, number> | null = null;
export const lightLevels = {
  get: () => levels,
  set(next: ReadonlyMap<string, number> | null) { levels = next; },
};
