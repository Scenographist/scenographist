// #386: the playback score is a scene setting, so the existing scene ops API
// (`set scene setting`, revision-checked) and take snapshots carry it.
import { registerSceneSetting } from "../scene";
import { PLAYBACK_SETTINGS_KEY, scoreSchema } from "./score";
registerSceneSetting(PLAYBACK_SETTINGS_KEY, scoreSchema.nullable());
