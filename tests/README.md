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

The Rendering regression workflow runs unit coverage, numerical regressions, and build/type checks on PRs and main pushes. PRs and manual runs additionally exercise four independent browser smoke jobs and two production E2E jobs. Both E2E jobs reuse the single candidate production build artifact. An aggregate `build-and-test` check requires every applicable job to succeed. Main pushes do not repeat the browser suite already run on PRs; manually dispatch it after a direct push when needed. Superseded runs on the same PR or branch are cancelled. Dedicated shader performance benchmarks are not run by GitHub Actions, including manual workflow dispatches. The scripts under `tests/shaders/` remain available for separate developer-led experiments. Cross-revision image similarity and incidental E2E telemetry are diagnostic only. A failing browser case does not cancel the other browser cases. Logs, DOM reports, and the browser version are downloadable Actions artifacts for 14 days, including on failures. Unit coverage appears in the workflow summary. The workflow can also be launched manually.

The initial coverage floor applies **only** to the 14 modules listed in the `test:coverage` command: 85% lines, 85% functions and 75% branches, aggregated across those files. This is not whole-project coverage; expand the measured set as new subsystems acquire tests. Do not interpret software-rendered timings as hardware GPU benchmarks.

## Production browser tests

After `npm run build`, run `npm run preview -- --port 4173 --strictPort` in a separate terminal. Set `CHROME_BIN` to a Chromium executable and run `npm run test:e2e`. The test uses a temporary browser profile, real production assets and the actual app; it does not replace the renderer or mock the catalog. Set `SURV_TEST_MODE=no-webgl` to exercise the WebGL-unavailable screen on direct routes.

The default GPU run uses SwiftShader, a fixed 640×480 viewport, 75% initial render scale, fixed rendering detail, artistic HDR exposure, and reduced motion. It checks search, settings, navigation/history, all four reference planets, the orbit map, stellar observation, a reference binary, and black-hole observation. It captures scene screenshots and reports initial/reset galaxy image differences without imposing a pixel-similarity gate. Zoom must still visibly change the scene. The screenshot-only CSS temporarily hides the HUD, without changing the canvas dimensions. The actual rendered scene must not be blank. The app's performance overlay supplies structural counters and diagnostic timings. The full app startup is deliberately included, so this test is slower than the small shader smoke pages.

The two production E2E jobs contribute to the aggregate check for candidate functionality. Paired base/candidate comparison is a non-blocking diagnostic step; missing or incompatible baselines are reported rather than blocking the candidate. Their reports, screenshots, browser event logs and failure DOM are CI artifacts, not deployment assets. Fixed hardware performance budgets and long-duration leak tests still need independent baselines; do not treat SwiftShader timings as those guarantees.

## Paired pull request regression

The GPU E2E job builds the exact PR base SHA in a temporary Git worktree after testing the candidate. It reruns the same candidate-owned test driver against the base build on the same runner and Chromium version, using a fresh browser profile for each. Screenshots, revision IDs, per-file build manifests, and comparison data/difference PNGs are retained with the E2E artifact. This compares the PR merge candidate to the base, not historical screenshots from different browsers.

Visual comparison thresholds and diagnostic counter thresholds are in `tests/browser/regression-budgets.mjs`:
- Per scene: mean absolute RGB8 error ≤3, and at most 10% of pixels with any channel changing by more than 8. These are reporting thresholds, not merge requirements.
- Draw calls, triangles, points and resource counts: report growth warnings for review, never fail CI on these counters. Scene submission comparisons require matching fresh captures rather than cached-vs-fresh submissions. Resource counts are a coarse allocation proxy, not VRAM bytes or proof of no leaks.
- Deployment payload: report raw, estimated per-file gzip, and JavaScript gzip totals and changes without a size gate. All build files are included. These are estimates, not actual HTTP transfer metrics or first-load bytes. External hosting limits still apply.

CPU/GPU timing and cold startup duration are recorded but not hard-gated on noisy shared runners. The settings test checks 50%, 90% and 75% render scales on a desktop viewport. Device coverage is limited. Intentional visual changes (including UI and rendering algorithm changes) are allowed without an exception flag or baseline refresh; review the images and difference reports on their merits. Resource growth and deployment size are diagnostic, allowing deliberate changes such as precomputed data without relaxing physical correctness tests. If the baseline app cannot run the current scenarios after an intentional UI change, the comparison is reported as unavailable without failing candidate E2E. Added, removed, or incompatible checkpoints are explicitly reported. Keep candidate functional tests current and preserve numerical correctness and non-blank rendering checks. No fixtures or reports are shipped to users.

## Frame integration and local profiling

With a Vite **development** server running, set `CHROME_BIN` to Chromium and optionally set `SURV_TEST_URL` to its origin (default `http://127.0.0.1:5173/`). Run `node tests/browser/frame-contract.mjs` to verify idle scheduling, visible/occulted/offscreen stellar composition, bloom-only changes, DPR changes on a fixed CSS canvas and context loss/restoration. The test uses the WebGL lose-context extension. It saves screenshots under `test-results/frame/` by default.

For a local experiment outside CI, run the same driver against each revision in isolation. Use distinct output paths and a fresh browser for each process.

```sh
mkdir -p test-results
SURV_REPEATS=10 node scripts/measure-frame.mjs test-results/frame.log > test-results/frame.json
node scripts/summarize-frame.mjs test-results/frame.json
```

Each cycle discards 13 warm-up requests and records 64 camera steps followed by 16 identical requests. Each numeric time array contains P50, P95 and P99 in ms using nearest ranks. GPU timestamps are asynchronous. The summary joins unique query results to submission times and excludes queries from warm-up. See [rendering decisions and results](../docs/rendering.md).

### Surface texture LOD

`tests/unit/planet-texture-lod.test.mjs` exercises independent parent/moon allocation, staged upgrades, shared budgets, hysteresis, device caps, cache eviction and repeated mixed-terrain demand changes. `scripts/planet-texture-lod-smoke.html` uses the production system layer and real worker in WebGL; CI runs it alongside the existing proxy smoke. It checks an overlapping foreground moon with a larger projected parent, offscreen/re-entry retention, scene replacement during worker activity and recovery-mode budget. The policy budget is estimated texel storage, not measured driver VRAM. For visual inspection run the app on a physical GPU, observe a moon crossing its parent, pause and zoom around tier boundaries, then repeat on mobile.

The texture LOD smoke uses `tests/browser/planet-texture-lod.mjs` and the existing CDP harness in CI, because virtual time can expire before an actual Worker or IndexedDB operation completes. It starts with the parent already detailed and moves the foreground moon into view to reproduce the original starvation condition.
