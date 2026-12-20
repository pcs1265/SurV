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


Phase 2: immutable surface geometry is retained in the WASM workspace and
only changed wet vertices are copied back for sparse pulses. The cubed-sphere
carrier and chemical tracers share a batched conservative advection/diffusion
kernel. Mesh and mixing coefficients are uploaded only on geometry changes;
wind fluxes are uploaded only after a wind revision. Separate workspaces
prevent surface and cloud operations from invalidating each other's cache.
The cloud parity test compares all three channels with the independent
reference passes and exercises changed winds and alternating meshes.


Phase 2 also uses an exact Cartesian broad-phase for resolved impacts. Each
surface vertex has one spatial bin. The query includes a conservative box,
checks the original squared distance, and restores ascending vertex order
before mass reductions. A full scan remains the efficient broad-query
strategy. A standalone benchmark compares this query with the full scan.


Phase 3 moves cold optical-column atlas generation into Rust/WASM while
preserving the 576x768 atlas, two-point Gauss-Legendre quadrature, tangent
limits, and split binary16 representation. Equal scale heights share
density evaluations. An independent production-reference parity test decodes
the atlas channels, including split precision. The benchmark includes the
complete atlas allocation and return copy. WASM asset initialization has a
bounded fetch and uses the original CPU equations if initialization fails.

The preceding revision passed compilation, numerical regressions, unit and
WASM parity tests but failed several browser timeouts. Windows WebView2 smoke
tests also failed on the original main revision. These failures are not waived;
the latest full browser regression and desktop smoke must be examined before
merging. The 100x target remains unverified.


Phase 4 builds scalar and SIMD128 WASM binaries. Runtime feature validation
selects SIMD on compatible WebAssembly engines; scalar WASM and then the
reference CPU path remain initialization fallbacks. The cloud transport
kernel uses f64x2 vector arithmetic across two independent tracer channels
while retaining per-edge reduction order. Optical quadrature vectorizes
paired radii and four normalized channels; exponential evaluation remains
scalar and uses the same physical equation.

Cold optical tables are partitioned by independent x columns and computed
by up to four dedicated workers, each with its own Rust/WASM instance.
The worker count is bounded by half the reported logical CPUs (maximum
four); small devices and failed workers use the same single-worker
integrator. Workers return transferable row strips, which are assembled
without changing atlas dimensions or reduction order. No cross-origin
isolation or shared memory is needed. The pool serializes atlas requests
and terminates idle workers. The parity test exercises actual Node worker
threads and verifies identical scalar/SIMD and merged atlas values.

Run `npm run bench:parallel` outside CI for a direct comparison of JavaScript,
scalar WASM, SIMD WASM and the warm parallel SIMD worker pool. The report
includes worker initialization time separately and includes output copies
and row-strip merging in the per-atlas times. It checks all atlas bytes
before timing. Neither SIMD nor worker parallelism guarantees a speedup
on every device; no 100x performance claim is made without measurements.
