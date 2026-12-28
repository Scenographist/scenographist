// Side-effect module: every kind, scene setting and validation rule outside
// shared/scene.ts registers here. Imported by the Worker (worker/index.ts) and
// the client (client/src/main.tsx) so both validate the same document.
// Blockout (#7) and other lenses add one import line each.
import "./lens/film/schema";
import "./lens/stage/schema";
import "./native-cad/registration";
import "./lens/games/schema";
import "./lens/games/play-start";
import "./lens/arch/schema";
import "./lens/experience/registration";
import "./playback/registration";
import "./native/registration";
import "./sound/registration";
import "./equipment/schema";
// Stays registered when Speckle import is off, or a scene holding an import could not be edited (#1124).
import "./speckle-mapping";
