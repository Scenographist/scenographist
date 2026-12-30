import type { Discipline } from "@shared/scene";
import type { ProjectCategory } from "@shared/schema";

/** The project category a new project gets from the kind of its first scene. */
export const categoryFor: Record<Discipline, ProjectCategory> = {
  stage: "stage-design",
  film: "film-scenography",
  game: "set-design",
  architecture: "architecture-concept",
  interior: "interior-design",
};
