/** The project last chosen in Files or Knowledge. Tasks and Draw read it as their default. */
const LAST_PROJECT = "scenographist:files:project";

export function readLastProject(): string | null {
  try {
    return window.localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

export function writeLastProject(projectId: string): void {
  try {
    window.localStorage.setItem(LAST_PROJECT, projectId);
  } catch {
    // Private browsing: the choice just isn't remembered.
  }
}
