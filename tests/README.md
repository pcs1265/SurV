# Testing SurV

Use Node.js 22.12+ and install the lockfile with `npm ci`. No extra test framework or production dependencies are required.

| Command | Scope |
| --- | --- |
| `npm run test:unit` | Named unit tests against actual production TypeScript modules |
| `npm run test:coverage` | Same unit suite plus targeted V8 coverage gate |
| `npm run test:render` | All twelve existing numerical regression programs, independently reported |
| `npm test` | Unit + numerical suites |
| `npm run build` | Type/theme checks and production build |

## Layout and contracts

- `tests/unit/`: deterministic tests for camera math, settings and persistence, optics and exposure, celestial mechanics, navigation across the catalog, and GPU frame scheduling. WebGL fences and timing queries use explicit doubles, not simulated GPU performance claims.
- `tests/register-typescript.mjs` and `tests/typescript-resolution.mjs`: use Node type stripping with a narrowly scoped extensionless-import resolver for src modules. No rewriting production formulas.
- `tests/render-regression.test.mjs`: wraps each existing numerical script as an independent test. Preserve its numerical thresholds and deterministic seeds. Run sequentially to bound memory; one failed script does not stop the others.
- `scripts/*-smoke.html`: real Chromium/WebGL2 execution, camera/DOM and settings checks. Run against the Vite dev server. These are component/integration smoke checks, not complete app E2E tests.

Add a named test near the matching subsystem. Exercise the actual exported function or state machine, including failure/reset paths and boundary values. Prefer deterministic fake clocks and explicitly seeded random input. Compare approximate floating-point results against a justified tolerance.

## CI

The Rendering regression workflow runs unit coverage, numerical regressions, build/type checks, and four independent browser jobs in parallel. An aggregate `build-and-test` check succeeds only if all jobs succeed. A failing browser case does not cancel the other browser cases. Logs, DOM reports, and the browser version are downloadable Actions artifacts for 14 days, including on failures. Unit coverage appears in the workflow summary. The workflow can also be launched manually.

The initial coverage floor applies **only** to the 13 modules listed in the `test:coverage` command: 85% lines, 85% functions and 75% branches, aggregated across those files. This is not whole-project coverage; expand the measured set as new subsystems acquire tests. Do not interpret software-rendered timings as hardware GPU benchmarks.

Future layers: full-app E2E flows, scene image baselines, structured performance counters, physical GPU runners and long-running resource-lifetime tests. Keep benchmark/report data out of the shipped site.
