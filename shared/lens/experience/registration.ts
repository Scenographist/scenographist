import { registerSceneRule, registerSceneSetting } from '../../scene';
import { EXPERIENCE_KEY, savedExperienceSchema, validateSavedExperience } from './saved';
import { AV_COMPARISON_KEY, AV_KEY, savedAvSchema } from './av-scene';
import { VENUE_CALIBRATION_KEY, venueCalibrationSchema } from './venue-calibration';
registerSceneSetting(AV_KEY, savedAvSchema.nullable());
registerSceneSetting(AV_COMPARISON_KEY, savedAvSchema.nullable());
registerSceneSetting(EXPERIENCE_KEY, savedExperienceSchema.nullable());
registerSceneSetting(VENUE_CALIBRATION_KEY, venueCalibrationSchema);
registerSceneRule(EXPERIENCE_KEY, scene => {
    const value = scene.settings[EXPERIENCE_KEY];
    if (value == null)
        return [];
    try {
        validateSavedExperience(value, scene);
        return [];
    }
    catch (error) {
        return [{ code: 'invalid-reference', message: error instanceof Error ? error.message : 'Invalid experience plan' }];
    }
});
