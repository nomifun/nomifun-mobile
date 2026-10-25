import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('durable business hooks reconcile the initial HTTP-to-socket gap as well as later reconnects', () => {
  const fixture = fileURLToPath(new URL('./ws-snapshot-readiness.fixture.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [fixture], { encoding: 'utf8', timeout: 15_000 });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || String(result.error));
  expect(result.stdout).toContain('Verified first-ready and reconnect reconciliation');
});
