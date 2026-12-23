// #387: the sound layout is a scene setting, so scene ops and take snapshots
// carry it. It stores stem references only (asset ID, version, digest), never
// storage keys; every read of a stem still asks the asset authority.
import { registerSceneSetting } from "../scene";
import { SOUND_KEY, soundLayoutSchema } from "./layout";
registerSceneSetting(SOUND_KEY, soundLayoutSchema.nullable());
