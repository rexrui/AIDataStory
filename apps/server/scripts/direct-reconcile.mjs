import { reconcile } from '../dist/assets/direct-maintenance.js';
const mode = process.argv[2];
if (!['audit', 'collect'].includes(mode)) throw Error('Expected audit or collect');
const summary = await reconcile(mode === 'collect');
console.log(JSON.stringify(summary));
if (summary.unknown || summary.failed || summary.damaged) process.exitCode = 1;
