import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auroraSimulation, auroraWidth, auroraCurtainCount, auroraHistorySteps } from '../../src/aurora-field.ts';

for (const hydrogen of [false, true]) {
  test(`aurora atlas repeats every longitude tile (${hydrogen ? 'hydrogen' : 'terrestrial'})`, () => {
    const rows = 2 * auroraCurtainCount;
    const tileBytes = auroraWidth * 4;
    const widths = [auroraWidth, 512, 1024];
    const models = widths.map(width => auroraSimulation(77, hydrogen, width));

    for (let tick = 1 - auroraHistorySteps; tick <= 0; tick++) {
      for (const model of models) model.step(tick);
    }

    for (const [tick, blend] of [[0, 1], [1, .37]]) {
      if (tick) for (const model of models) model.step(tick);
      const native = new Uint8Array(tileBytes * rows);
      models[0].write(native, 0, blend);
      assert.ok(native.some(value => value !== 0));

      for (const [index, width] of widths.entries()) {
        const rowBytes = width * 4;
        const offset = 2 * rowBytes;
        const end = offset + rows * rowBytes;
        const data = new Uint8Array(end + rowBytes).fill(0xa5);
        models[index].write(data, offset, blend);

        for (let row = 0; row < rows; row++) {
          const expected = native.subarray(row * tileBytes, (row + 1) * tileBytes);
          for (let column = 0; column < width; column += auroraWidth) {
            const start = offset + row * rowBytes + column * 4;
            assert.deepEqual(data.subarray(start, start + tileBytes), expected,
              `width ${width}, row ${row}, column ${column}, tick ${tick}`);
          }
        }
        assert.ok(data.subarray(0, offset).every(value => value === 0xa5));
        assert.ok(data.subarray(end).every(value => value === 0xa5));
      }
    }
  });
}
