// ES modules ignore NODE_PATH: point the tests' bare `import 'playwright'`
// at the copy installed in the runner's cache volume (/n).
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s, c, next) {
  if (s === 'playwright' || s.startsWith('playwright/')) return next(s, { ...c, parentURL: 'file:///n/index.js' });
  return next(s, c);
}`));
