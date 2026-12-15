// Exercise state transitions with an in-memory transport double, never an enabled runner.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fakeResult } from '../../src/fake.mjs';

assert.ok(process.env.AUTOPUB_HOME && process.env.AUTOPUB_RUNNER?.startsWith('fake:'));
assert.equal(process.env.AUTOPUB_ALLOW_LIVE, undefined);
const { script, args, allow } = JSON.parse(readFileSync(0, 'utf8'));
const runner = new URL('../../bin/run-adapter.mjs', import.meta.url);
try {
  if (script === 'bin/run-adapter.mjs') {
    // Denial cases only: test the real runner with no environment grant.
    const { runAdapter } = await import(runner);
    const [platform, action, json] = args;
    const result = await runAdapter(platform, action, JSON.parse(json), { live: args.includes('--live') });
    if (!result.ok && result.status === 'refused') process.exitCode = 1;
  } else {
    if (allow) {
      if (process.env.FAKE_DENY_PATH) {
        const op = process.env.FAKE_DENY_STAT ? 'statSync' : 'openSync';
        const original = fs[op];
        fs[op] = (file, ...rest) => {
          if (file === process.env.FAKE_DENY_PATH) throw Object.assign(new Error('permission denied'), { code:'EPERM', path:file });
          return original(file, ...rest);
        };
        syncBuiltinESMExports();
      }
      // Allow a simulated comments read to cross a local scheduling boundary.
      let clock;
      if (process.env.FAKE_READ_MINUTES || process.env.FAKE_UPLOAD_MINUTES) {
        clock = Date.parse(process.env.AUTOPUB_FAKE_NOW);
        assert.ok(Number.isFinite(clock));
        delete process.env.AUTOPUB_FAKE_NOW;
        Date.now = () => clock;
      }
      // Replace the entire transport, not an individual check on a browser-capable runner.
      const transport = {
        requireLive(requested) { assert.equal(requested, true); },
        runAdapter(platform, action, params, options) {
          if (process.env.FAKE_PAUSE_DURING === action) fs.writeFileSync(process.env.AUTOPUB_HOME+'/data/paused-all','');
          if (process.env.FAKE_EXIT_BEFORE_READ && action === 'readback') process.exit(1);
          if (params.mode === 'live') assert.equal(options.live, true);
          if (clock && action === 'comments') clock += Number(process.env.FAKE_READ_MINUTES || 0) * 60000;
          if (clock && action === 'publish') clock += Number(process.env.FAKE_UPLOAD_MINUTES || 0) * 60000;
          if (clock) process.env.AUTOPUB_FAKE_NOW = new Date(clock).toISOString();
          return fakeResult({ ...params, platform, action });
        },
      };
      mock.module(runner, Number(process.versions.node.split('.')[0]) >= 26
        ? { exports: transport } : { namedExports: transport });
    }
    const { main } = await import('../../bin/autopub.mjs');
    await main(args);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
