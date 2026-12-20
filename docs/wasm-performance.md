# Rust/WASM performance migration

The initial kernel replaces the repeated full-grid scans during a local volcanic
pulse with a sorted sparse wet frontier. It preserves frozen-state edge fluxes,
donor limits, cooling and burial. The CPU reference remains available for
synchronous Node tests and canvas fallback; workers load the WASM asset before
cold solid terrain generation. Dense slope relaxation and shaders are unchanged.

Install Rust with rustup before npm development/build commands. The build script
installs the standard WASM target and builds a dependency-free locked crate.

- npm run test:wasm: numerical parity at multiple grid resolutions.
- npm run bench:wasm: standalone median/p95 timing including transfer overhead.
- npm test, npm run test:coverage, npm run build: existing regression checks.

The 100x target is aspirational, not a measured result. Benchmark cold terrain,
cloud replay, atmosphere LUT generation, and frame CPU/GPU time separately before
claiming an end-to-end speedup. Do not lower model resolution or physical accuracy.
