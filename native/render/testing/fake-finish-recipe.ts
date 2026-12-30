/** Test entry point of `finish.image@1` with the fake model. Never in the agent's own list. */
import { runFinishRecipe } from '../finish-recipe';
import { fakeFinish } from './fake-finish';

await runFinishRecipe(process.argv[2], fakeFinish());
