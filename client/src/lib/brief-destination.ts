// #514: the dashboard Brief starts only into a known destination. Typing stays
// open while the project list loads; Start (button and ⌘/Ctrl+Enter) waits for
// one of two known answers: a project from the loaded list, or, only after the
// server confirms there are none, a new project the user has named.

export type BriefDestination =
  | { state: "loading" }
  | { state: "failed"; message: string }
  /** The list resolved, but the project the user chose is not in it. */
  | { state: "reselect" }
  | { state: "chosen"; projectId: string; title: string; explicit: boolean }
  /** Confirmed empty list, or a new project was named: the brief starts in a new project of this name. */
  | { state: "new"; name: string };

export interface ProjectList {
  data?: { id: string; title: string }[];
  error?: Error | null;
  /** True while a (re)load is in flight. */
  fetching: boolean;
}

/** Name offered for a new project before the user edits it. */
export const suggestedProjectName = (brief: string) => brief.trim().slice(0, 50);

/**
 * The Brief's destination. `chosenId` is the user's explicit pick (empty when
 * they have not picked); `newName` is the new project they named, here or in
 * New scene, or null to follow the brief.
 */
export function briefDestination(list: ProjectList, chosenId: string, newName: string | null, brief: string): BriefDestination {
  const projects = list.data;
  if (!projects) {
    // No project is assumed before the list is known, or after it failed.
    if (list.error && !list.fetching) return { state: "failed", message: list.error.message };
    return { state: "loading" };
  }
  // With none left there is nothing to choose again: the brief starts in a new one.
  if (chosenId && projects.length) {
    const chosen = projects.find((p) => p.id === chosenId);
    // An explicit pick survives the list resolving; a removed or inaccessible
    // one is never swapped for another project silently.
    return chosen ? { state: "chosen", projectId: chosen.id, title: chosen.title, explicit: true } : { state: "reselect" };
  }
  if (projects.length && newName === null) return { state: "chosen", projectId: projects[0].id, title: projects[0].title, explicit: false };
  return { state: "new", name: newName ?? suggestedProjectName(brief) };
}

/** True when the brief can go somewhere definite. */
export const destinationKnown = (d: BriefDestination) => d.state === "chosen" || (d.state === "new" && !!d.name.trim());

/** Why the review cannot open yet because of the destination, or null when it is known. */
export function destinationReason(d: BriefDestination): string | null {
  switch (d.state) {
    case "loading":
      return "The review opens once the project list loads and a project is chosen.";
    case "failed":
      return "The review needs a project. Retry, then choose one.";
    case "reselect":
      return "The project you chose is no longer available. Choose again.";
    case "new":
      return d.name.trim() ? null : "Name the new project first.";
    case "chosen":
      return null;
  }
}
