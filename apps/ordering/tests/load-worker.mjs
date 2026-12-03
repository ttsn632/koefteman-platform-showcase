// The ordering Worker for a test: transpiled together with the workspace packages it imports
// (apps/admin/tests/load-module.mjs). No bundler, no network.
import {loadModule} from '../../admin/tests/load-module.mjs';

export const loadWorker=async()=>(await loadModule('../../ordering/src/worker.ts')).default;
