// #386: the playback score is a scene setting, so the existing scene ops API
// (`set scene setting`, revision-checked) and take snapshots carry it.
import { registerSceneSetting } from "../scene";
import { PLAYBACK_SETTINGS_KEY } from "./score";
import { versionedScoreSchema } from "./score48";
registerSceneSetting(PLAYBACK_SETTINGS_KEY, versionedScoreSchema.nullable());
