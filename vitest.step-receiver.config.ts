// The #148 build-sheet STEP drop (worker/receiver/*.step-drop.ts). Same local
// pool and bindings as the worker suite, which never includes it; kept out of
// vitest.receiver.config.ts so the publication-readback job is unchanged.
// Run through scripts/receiving/run_step_templates.sh.
import base from "./vitest.config";

export default { ...base, test: { ...base.test, include: ["worker/receiver/*.step-drop.ts"] } };
