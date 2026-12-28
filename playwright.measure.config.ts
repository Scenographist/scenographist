import base from './playwright.config';

// Scripts that record numbers and check nothing. They are no tests, so no CI run and no lane holds them.
//   npx playwright test -c playwright.measure.config.ts --trace off
export default { ...base, testDir: './tests/measurements', testMatch: '**/*.measure.ts', testIgnore: [] };
