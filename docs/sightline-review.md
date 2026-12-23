# Sightlines through a display opening

Open **Takes → Compare** with two takes, then **Sightlines through an opening** (#557). The panel appears for any wall or box with a window opening that exists in both takes. Doors are left out because they belong to the visitor route.

It checks straight lines from two named eye positions to a grid of target points, using the same points for both takes:

- a plan from above and the target grid as seen from the chosen eye, for take A or B;
- the targets whose result changed, with their positions in the scene;
- the first obstruction for every target;
- the saved visitor routes in each take, checked separately with the existing route analysis.

A visit can be marked as meant to conceal the view. The panel says so when targets are visible on that visit.

## Rules and limits

- Touching an edge counts as blocked. The calculation is `compareSightlines` in `shared/lens/experience/sightline-comparison.ts`.
- Eyes start 2 m in front of the opening at 1.2 m, and targets 2 m behind it. These are editable assumptions. They are not saved.
- Every visible object counts as an obstruction except lights, cameras, volumes, openings and world objects. Only authored boxes and walls can be reported as blocked. Other shapes are known by their bounds, so a line that meets one is unknown.
- A different wall with its own opening is also unknown, because its box includes the opening. A display wall with a second visible opening is refused.
- The panel reads the frozen takes and writes nothing.
- A finite set of points does not show what a whole audience can see. No venue or audience observation has been made.
