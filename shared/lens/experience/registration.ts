import { registerSceneRule, registerSceneSetting } from '../../scene';
import { EXPERIENCE_KEY, savedExperienceSchema, validateSavedExperience } from './saved';
registerSceneSetting(EXPERIENCE_KEY, savedExperienceSchema.nullable());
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
