// npm test: builds the template test database once, then runs every test file
// (each in its own process, each on its own copy of the database) with Node's
// built-in test runner and coverage gate.
//
//   node tests/run.js                 all tests, coverage gate on
//   node tests/run.js <files...>      only those files, no coverage gate
//   UPDATE_SNAPSHOTS=1 node tests/run.js <files...>   rewrite snapshot files

const { spawnSync } = require('child_process');
const { buildTemplate } = require('./helpers/db');

(async () => {
  const started = Date.now();
  const files = await buildTemplate();
  console.log(`Test database template ready (${files.length} migrations + fixture) in ${Date.now() - started} ms`);

  const picked = process.argv.slice(2);
  const args = ['--test', '--test-concurrency=4'];
  if (!picked.length) {
    args.push(
      '--experimental-test-coverage',
      '--test-coverage-include=lib/ai/**',
      '--test-coverage-include=routes/ai.js',
      '--test-coverage-include=routes/demo.js',
      '--test-coverage-lines=85',
    );
    args.push('tests/unit/**/*.test.js', 'tests/integration/**/*.test.js');
  } else {
    args.push(...picked);
  }
  const r = spawnSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } });
  process.exit(r.status == null ? 1 : r.status);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
