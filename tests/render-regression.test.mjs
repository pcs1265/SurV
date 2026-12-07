// Preserve the high-volume numerical regressions as independent named
// tests. Sequential execution bounds CPU/memory pressure, but a failure
// does not prevent the remaining scripts from reporting their results.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const scripts = [
  "scripts/test-render-work.mjs",
  "scripts/test-galaxy-integral.mjs",
  "scripts/test-galaxy-cell-ranges.mjs",
  "scripts/test-galaxy-column-cache.mjs",
  "scripts/test-galaxy-reprojection.mjs",
  "scripts/test-galaxy-noise-lut.mjs",
  "scripts/test-marker-layout.mjs",
  "scripts/test-shared-optics.mjs",
  "scripts/test-galaxy-checkerboard.mjs",
  "scripts/test-exposure-work.mjs",
  "scripts/test-galaxy-support-upscale.mjs",
  "scripts/test-galaxy-star-culling.mjs"
];
const root = fileURLToPath(new URL('../', import.meta.url));
for (const script of scripts) {
  test(script, {timeout: 180000}, () => {
    const result = spawnSync(process.execPath, [script], {
      cwd: root, stdio: 'inherit', timeout: 170000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${script} failed (${result.signal ?? result.status})`);
  });
}
