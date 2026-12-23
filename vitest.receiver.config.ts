// The #145/#148 stored-retrieval drop (worker/receiver/*.drop.ts). Same local
// pool and bindings as the worker suite, which never includes these files.
// Run through scripts/receiving/run_stored_publication.sh.
import base from "./vitest.config";

export default { ...base, test: { ...base.test, include: ["worker/receiver/*.drop.ts"] } };
