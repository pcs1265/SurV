# Volumetric planetary atmospheres

Catalog planets and moons with positive surface pressure use the physical
atmosphere renderer on ordinary routes, including generated systems.
There is no URL selector. A direct observation loads its atmosphere first.
After startup, a single worker prepares the current focus and visible disks
at least one pixel across, largest first. During preparation the lower
boundary is visible. The renderer keeps visible volumes and up to three
total when the camera moves away. A scene change cancels outstanding work.

Cloud-bearing volumes use the same spherical vortices on rocky and
deep-atmosphere bodies. A worker samples absolute simulation time at
one-minute intervals and coalesces requests. It always reconstructs
from the initial fields so seeking and replay do not accumulate blur.
Vortex footprints grow and contract over each storm lifetime. A reduced
zonal flow varies with height in reference scale heights. Differential
displacement is bounded by a periodic shear term.

Nearby storm centers advect each other over two turnover times scaled
by boundary coupling. The symmetric pair update rotates both centers
around their circulation-weighted axis, preserving separation and angular
impulse for each pair. Tracks are reconstructed from absolute time. Storm
birth and decay remain prescribed and the model does not merge or split
cores. The replay includes the full parcel rotation because it starts
from the initial atmosphere. Only the unresolved fraction is applied
to fields already transported by the finite-volume wind solver.

A cloudy gas body's reference pressure surface samples the same flow
at zero height. Its 512 × 257 RGBA16F map stores unit departure vectors
so linear filtering crosses the longitude seam continuously. The map
takes about 1 MiB and updates together with the volume texture.

At every radial sample the worker transports each gas density, sensible
energy density, heat capacity per volume, grey cloud scattering and trace
absorption along the same parcel paths. It normalizes the spherical
integral of each field separately before reactions. Temperature is the
ratio of transported energy to heat capacity. Species-specific coefficients
reconstruct molecular scattering and absorption. The fine texture follows
the mean cloud altitude with a global cross-section correction. This last
correction does not enforce conservation at each altitude. The renderer
rebuilds vertical columns and invalidates lighting when a frame arrives.
Each retained scalar field on the 96 × 49 × 33 grid costs about 0.59 MiB
in addition to the 2 MiB fine reference and worker copies.

The initial pigment inventory requires methane and ammonia condensate.
Overhead shielding and dilution by fresh particles limit its abundance.
A reduced mixing model suppresses dilution by a factor of 1/(1+θ²),
where θ is the net signed rotation in radians over tracer memory.
Counter-rotating cores can cancel locally. The undiluted yield bounds
the enhancement for each initial replacement rate.
An illustrative first-order reaction changes the colored fraction with
exposure and thermal loss. Exposure uses the annual latitude profile or
the fixed stellar direction for a locked body. The solution holds the
destination exposure and parcel temperature constant over the elapsed
time. It does not integrate the parcel's illumination history or consume
bulk gas. The one-day timescale and activation temperature are uncalibrated.
After horizontal transport, replay computes pressure from gas densities
and temperature. Differences in hypsometric thickness between neighboring
columns drive closed, equal-mass loops with drag and Coriolis damping.
Superadiabatic layers also exchange parcels vertically. Each pass exports
at most 9% of a cell per loop or exchange, with at most ten contributions.
Volume-weighted totals are conserved across the whole grid before reactions.
The renderer refreshes the mean cloud altitude with each frame.

Two passes share a response interval that saturates at six hours. The
second evaluates the adjusted pressure and temperature. This approximates
local overturning for arbitrary seeks. The background jets remain prescribed.
Continuous momentum evolution and latent heat exchange remain in the
numerical solver.

The volume omits the former aurora and airglow layers. If the hydrostatic model
cannot represent a body or GPU preparation fails, the renderer logs a
warning and retains the earlier optical model. The standalone visual
review fixture can still compare the two implementations.

## Development history

The following notes describe earlier stages and their then-current limits.

## Implemented

- `src/engine/atmosphere/volume.ts`: log-pressure interfaces, analytic isothermal or non-isothermal
  hydrostatic pressure in inverse-square gravity, cubed-sphere horizontal mesh,
  exact spherical cell volumes, quadrature of gas mass, and per-cell particle
  populations stored as extensive SI masses. Horizontal interpolation reuses
  the existing cubed-sphere sampler; vertical interpolation uses cell centers.
- `volumeFromAtmosphere` adapts the existing physical atmosphere composition
  and pressure. It does not read any cloud-layer altitude, opacity or preset.
  The caller must explicitly provide the finite top pressure.
- Mass-specific molecular Rayleigh and illustrative gas absorption coefficients
  reuse the catalog coefficients. Particle extinction is 3 Q rho_c / (4 rho_p r_e).
  Extinction and scattering are evaluated from the same medium in units of 1/m.
- `reference-renderer.ts`: CPU ray clipping against the atmosphere and opaque
  reference sphere, front-to-back Beer–Lambert transfer, and direct stellar
  transmission in the same medium. Single scattering currently uses an
  isotropic phase function. Radiance is linear and is composited with the
  supplied background using RGB transmittance.
- `tests/unit/atmosphere-volume.test.mjs`: hydrostatics, exact geometry,
  gas mass, wavelength dependence, particle density, radial interpolation,
  analytic homogeneous transfer, limb/ground clipping and stellar extinction.

## Boundary and numerical contracts

The isothermal reference has P(r) = P0 exp[-GM/(Rs T) (1/R - 1/r)].
It does not asymptotically approach vacuum at infinity. Requests that reach
or exceed the finite gravitational potential difference are rejected instead
of manufacturing an atmosphere. Even for a mathematically admissible top,
a real exobase/escape check remains necessary. The top-pressure boundary is
a finite modeling domain, not a prediction of the physical exobase.

The initial carrier composition is spatially constant. The reference temperature
can now vary radially; the isothermal profile remains the default.
The lower radius is an opaque spherical reference, not terrain or a resolved
gas-giant photosphere. No atmosphere is created for a zero-pressure body.
The phase-1 volume initializes empty particle fields. The phase-2 state
owns chemical gas and condensate masses and supplies the optical sampler. Interpolated optical
density is not a conservative remapping of cell averages. The current
catalog absorption coefficients are illustrative, not a spectral database.
Existing aerosol, airglow and aurora optics are not yet mapped to the volume.
The gas adapter is therefore a partial adapter, not a replacement for
`atmosphereOptics`. No visual or performance improvement is claimed yet.

## Integration sequence

1. Validate the numerical reference on catalog bodies (including Nereid I);
   compare vertical and grazing optical depths and test finite atmosphere tops.
2. Add a non-isothermal reference profile, species-resolved energy/mass,
   conservative vertical fluxes and coupled phase transfer. Establish boundary
   reservoirs and diagnostics before enabling prognostic weather.
3. Export the volume to a GPU optical atlas with face gutters and vertical
   interpolation. Include species phase functions, direct shadow volume and
   an error-bounded multiple-scattering approximation. Keep the CPU reference.
4. Connect an opt-in visual review path to the live atmosphere renderer;
   compare against the existing clear-atmosphere LUT, and validate both
   orbit and in-atmosphere camera paths.
5. Only after visual, numerical and mobile performance gates pass, migrate
   legacy cloud-layer consumers. No camera-dependent physical state changes.

## Validation commands

Run the focused suite using the repository's existing TypeScript loader:

```sh
node --experimental-strip-types --import ./tests/register-typescript.mjs --test tests/unit/atmosphere-volume.test.mjs
node --experimental-strip-types --import ./tests/register-typescript.mjs --test tests/unit/atmosphere-dynamics.test.mjs
node --experimental-strip-types --import ./tests/register-typescript.mjs --test tests/unit/atmosphere-circulation.test.mjs
node --experimental-strip-types --import ./tests/register-typescript.mjs --test tests/unit/atmosphere-optical-atlas.test.mjs
node --experimental-strip-types --import ./tests/register-typescript.mjs --test tests/unit/atmosphere-phase-functions.test.mjs
node --experimental-strip-types --import ./tests/register-typescript.mjs --test tests/unit/atmosphere-lighting-volume.test.mjs
npm run check
npm run test:unit
npm run test:render
```

The reference implementation is deliberately unoptimized and should not be
called per display pixel in production. Neither browser GPU integration nor
performance benchmarking is part of this phase.

## Phase 2: reduced conservative dynamics

`dynamics.ts` partitions initialized gas mass into species by mole fraction
and molar mass. Each condensable species owns suspended particles and a lower
boundary deposition reservoir. Optical gas coefficients are computed per
species and follow the actual vapor remaining after condensation.

Cell pressure follows the sum of partial pressures, P = R T sum(m_i/M_i)/V.
A common constant effective specific heat (reference gas cv) and one constant
reference latent energy per volatile define the reduced energy budget:
sensible energy + latent energy of vapor + deposited sensible energy. A
bracketed local phase solve uses partial pressure and saturation pressure
with latent temperature feedback. A relaxation time is optional. Multiple
species are split sequentially; a single pass is not a fully coupled
multicomponent equilibrium. The model does not claim a full thermodynamic
energy budget (pressure work, kinetic and potential energies, temperature-
dependent latent heat and phase-dependent heat capacities are not included).

Horizontal shared-edge advection and radial interface advection accept
prescribed velocities in m/s. Radial face area is solid angle times radius
squared; lateral area is edge arc angle times (r_outer²-r_inner²)/2. Donor
volume fractions are limited through explicit CFL substeps; all gas species,
suspended condensates and sensible energy use the same donor flux. Radial
boundaries are closed to carrier flow. Sedimentation uses a separately
specified settling speed and transports sensible energy with condensates.
Deposited mass and energy are retained in an explicit lower reservoir.
There is no surface evaporation/resupply or atmospheric escape yet.

The pressure-coordinate initialization is a fixed spherical geometry at
runtime, not a moving pressure coordinate solver. Local density and
temperature can change; hydrostatic balance is not re-established after
transport. Phase 2 has no momentum equation or thermal forcing. Phase 3 adds a reduced
pressure/buoyancy wind model and prescribed thermal relaxation, but not
momentum advection, a convection closure, radiative transfer heating or pressure work. The particle size, extinction
efficiency and settling speed are currently illustrative fixed properties.
Phase 3 implements non-isothermal initialization and a reduced circulation
with a balanced reference state; boundary exchange remains open. The GPU atlas and opt-in visual review remain separate milestones.

The new dynamics tests exercise species budgets, latent warming, evaporation,
horizontal and radial advection, CFL substeps, sedimentation, composition-
dependent optical coefficients, deterministic integration and the dry limit.

## Phase 3: non-isothermal reference and reduced autonomous circulation

The optional reference temperature is T(x)=max(Tmin,T0 exp(-kappa x)),
where x=log(P0/P). Integrating dPhi=Rs T(x) dx analytically determines
the radial interfaces in inverse-square gravity. If the required potential
exceeds GM/R, the domain is rejected. Cell temperatures are mass-weighted
by the same quadrature as gas mass, so the initial sensible energy agrees
with the reference profile. The default kappa=0 preserves the phase-1
isothermal behavior. This prescribed lapse and isothermal cap are not a
self-consistent radiative-convective equilibrium or exobase model.

`circulation.ts` advances horizontal velocity using the existing analytic
linear Coriolis/drag solver driven by the local horizontal pressure gradient.
The radial interface velocities respond to the pressure-gradient anomaly
and gravitational density-loading anomaly relative to the hydrostatic
reference. Vertical drag and speed caps are explicit reduced-model
parameters. The reference discrete pressure and density are subtracted
so an unforced dry initial state stays at rest. All face velocities feed
the existing conservative multi-species transport; no visual masks are
introduced. A heuristic acoustic-scale outer substep and the inner donor
CFL limit control the step size.

Optional Newtonian relaxation to a caller-provided temperature target
tracks signed externally supplied heat. This is a prescribed thermal
forcing, not actual radiative heating. Horizontal momentum advection,
vertical convective turbulence, kinetic/potential energy, pressure work,
surface resupply and full compressible or primitive-equation dynamics
are not yet implemented. Hydrostatic balance is exact for the reference
profile only; evolved states are not hydrostatically reconstructed.
The wind equations omit nontraditional Coriolis and metric terms.
Speed limits are numerical closures, not a prediction of actual wind speed.
No validation against planetary observations or climate simulations is
claimed.

The phase-3 tests check the analytic non-isothermal reference, hydrostatic
gradient, initial heat, rest balance, pressure-forced winds, rotation
response, external heat accounting and deterministic reduced circulation.
The browser review fixtures also now provide the existing trimSurfaces
startup-assets contract, fixing the missing-method error seen in phase 1/2
CI; successful GPU review still requires the subsequent CI run.

Phase 4 adds an independent GPU optical atlas and opt-in volume review.
Keep live rendering unchanged until numerical and visual validation is complete.

## Phase 4: GPU volume and opt-in review

`optical-atlas.ts` reconstructs the existing physical optical field at each
radial interface and cell center onto periodic longitude/latitude samples.
The two RGBA32F texture arrays carry RGB extinction and scattering per
reference radius, not cloud opacity. The separate R32F altitude table
preserves nonuniform radial spacing. Horizontal interpolation wraps the
longitude seam, and radial interpolation brackets actual altitude. This is
an optical reconstruction rather than a conservative mass remap. The
default 96 x 49 x 49 atlas pair is about 7.03 MiB (two four-channel float
arrays, excluding the altitude table and driver overhead).

`gpu-renderer.ts` uses a standalone WebGL2 context and manual trilinear
texture interpolation (no float-linear extension required). A full-screen
triangle reconstructs perspective rays, clips against the finite atmosphere
and opaque reference sphere, and integrates RGB extinction and isotropic
single-scattered radiance front-to-back. Each ray is split at its closest
approach and sampled more densely there. Stellar transmission is evaluated
through the same extinction field, with solid-body shadowing. This supports
outside, limb and inside viewpoints, and a diagnostic linear transmission
or radiance output. The review output applies an illustrative exposure curve
and diffuse reference-sphere illumination.

This is a bounded quadrature review path, not the production adaptive
renderer. The sample count is user-configurable through the renderer API,
with a finite cap; no error-controlled adaptive marcher, cached stellar
light volume, multiple scattering, species-specific phase functions, real
terrain depth, gas-giant photosphere, existing aerosol/aurora integration,
HDR production pipeline or temporal reprojection is included. Thin
atmospheres below the explicit float precision guard are rejected rather
than inflated. The radial texture depth must fit the device's layer limit.
The render context is owned by this review path, not shared with Three.js.
No mobile performance claim is made.

Run `npm run dev` and open:

- `/scripts/atmosphere-volume-review.html?planet=nereid-moon-1`
  for the catalog body review, with selectable finite top pressure,
  prescribed temperature perturbation, illumination phase, physical
  advancement and orbit/limb/interior views.
- `/scripts/atmosphere-volume-smoke.html` for actual GPU vs CPU numerical
  regression of homogeneous and variable optical fields. This is registered
  in the existing browser CI matrix. The smoke reads actual WebGL pixels,
  not a CPU-only shader approximation. Its linear outputs are RGBA8, so
  tolerances include quantization.

The catalog review initializes from actual body gravity, radius, temperature,
and gas composition. The lapse profile, temperature contrast, particle
parameters and pressure cutoff are explicit experimental choices, not
calibrated predictions. A requested unbound domain fails visibly. No
legacy cloud shell is read. The page is a Vite development fixture, not a
deployed observation route. The existing main renderer is not replaced.

Next: validate actual GPU captures, improve particle phase functions and
light integration, map terrain and gas-deck boundary conditions, integrate
an opt-in production renderer, and establish performance and convergence
gates before removing the legacy clouds.

## Phase 5: directional scattering and Three.js HDR bridge

The medium now retains molecular scattering and the particle-scattering
weighted first angular moment separately from total extinction and total
scattering. Rayleigh uses the normalized 3(1+mu^2)/(16 pi) phase function;
particles use a normalized Henyey–Greenstein phase function with the
scattering-weighted RGB mean cosine. Both CPU and GPU use mu = dot(viewRay,
sampleToStar), because both vectors point opposite to the corresponding
outgoing/incoming photon directions. This preserves total scattering and
the particle first moment, but is not the exact sum of different HG lobes.
The default generated condensate uses an illustrative g=0.75, not measured
wavelength-, size- or species-specific Mie data. Particle populations with
no declared asymmetry remain isotropic. Extinction and energy transport
are independent of this directional redistribution.

Two additional FP32 texture arrays carry molecular scattering and particle
moments. The default four-array atlas occupies about 14.07 MiB, excluding
driver overhead, radial table and CPU state. Shader samples with no
scattering bypass the stellar ray integral. The light-ray quadrature
otherwise remains the phase-4 implementation; no light-volume cache or
adaptive error estimator is claimed.

`three-volume-pass.ts` shares the GPU shader with the standalone renderer,
but publishes linear, scaled radiance to the caller's bound HDR capture
target through Three.js. It can use the production terrain cubemap with
the same body-to-texture direction and sRGB decoding convention. The
review fixture defaults to the existing SurV HDR pipeline and terrain
cubemap for solid bodies; append `&backend=raw` for the phase-4 standalone
display path. The HDR bridge is explicitly a full-screen single-body
review pass, not a general overlay: it cannot yet compose multiple bodies,
foreground terrain, stellar background, rings, or local meshes by depth.
The boundary is spherical Lambertian color only, not displaced terrain,
liquid BRDF, thermal emission, or a gas-giant photosphere.

The phase-function unit tests integrate angular probabilities and compare
physical versus texture moment reconstruction. The GPU smoke now exercises
directional scattering against the CPU reference, a Three.js linear capture
target, and actual cubemap sampling. The new tests must pass CI before
adopting the pass in the main scene. Phase-4 GPU smoke previously passed
with maximum absolute RGB error 0.00196; this is not a measurement of the
new phase-5 path.

Next: validate catalog review on Nereid I, design depth-aware body
transport composition and real boundary lighting, add cached direct light
and physically justified multiple scattering, then profile mobile GPU
cost before switching any production cloud path.

## Phase 6: cached stellar transmission and finite scattering orders

The optional `LightingVolume` is built from one immutable optical atlas
snapshot and one body-fixed unit light direction. It stores two RGB fields:
direct stellar transmission and the sum of higher-order diffuse emission
sources per reference radius and unit incident irradiance. The fields share
the nonuniform radial grid with the optical atlas, but have independently
configurable horizontal resolution. The default 24 x 13 x 49 pair of
RGBA32F arrays occupies about 0.47 MiB, excluding temporary CPU arrays and
the underlying optical atlas. The review uses 16 x 9 angular samples.
Camera changes do not invalidate this lighting snapshot; changed optical
mass fields or a different star direction require a rebuild. A snapshot
must not be mutated in place. Renderer creation checks snapshot identity,
and rendering checks direction agreement.

Direct transmission is integrated with the same extinction atlas along
stellar rays using closest-approach split quadrature. Both cache lookup and
GPU retain geometric opaque-body shadow testing so interpolation cannot
light through the reference sphere. Coarse angular sampling can still
underestimate daylight near the terminator or blur cloud shadow boundaries.
The existing direct per-view-sample light integration remains selectable.

For scattering order 2, twelve equal-weight icosahedral directions
estimate the mean incident single-scattered radiance at each lighting
node. The first scattering event uses the directional Rayleigh/HG mixture
from Phase 5. The source at order 2 is local scattering coefficient times
that mean intensity, assuming isotropic redistribution. Order 3 repeats
the mean-intensity integration using the previous-order source. Each
order integrates extinction, clips the ray against the opaque body and
uses nonnegative source contributions. The GPU adds the resulting source
to the direct first-order term during view-ray integration, with the
same view-path extinction. There is no arbitrary ambient light term.
This is a truncated discrete-angle iteration with isotropic subsequent
scattering, not a converged multiple-scattering or energy-conservation
solver. Optically thick or strongly anisotropic media can require more
orders and angular resolution. Surface-reflected light, thermal emission,
multiple stars and full climate radiative heating remain outside this cache.

Both the standalone WebGL2 and Three.js HDR paths support the optional
cache. The review selector offers direct integration, cached single
scattering, second order, and third order. It reports elapsed CPU cache
construction and draw + GPU finish wall time on the local device; these
are diagnostic timings, not isolated GPU benchmarks. The cache build is
synchronous in this experimental page; worker publication and progressive
GPU upload are required for production/mobile use. The general scene
renderer and old clouds remain unchanged.

Tests cover analytic constant-medium radial transmission, exact ground
shadow, nonnegative higher-order contributions, zero scattering in an
absorbing medium, stale cache rejection, and GPU-vs-CPU view integration
with the same cached diffuse field. This GPU check validates transport
of the approximated field, not the physical accuracy of the angular
closure. The Phase-5 unit and GPU smoke passed (max absolute RGB error
0.00196), but TypeScript rejected the Three context union. Phase 6 fixes
that type annotation; the new complete CI run remains the merge gate.

Next: convergence checks and independent multiple-scattering reference,
worker cache generation, depth-aware scene composition, and actual
catalog-body/mobile visual review before replacing production layers.

## Phase 7: opt-in system-layer integration

The initial implementation selected one body and supplied its
physical atmosphere, radius, gravity, temperature and rotation period,
not a legacy cloud-layer description. The adapter creates one frozen
8 x 8 x 6 x 16 physical grid and a 48 x 25 x 33 RGB optical texture set
(about 2.42 MiB for four RGBA32F arrays). It uses explicit experimental
temperature contrast, lapse and finite pressure ratio as in the review.
It does not reconstruct the existing weather timeline or advance that
snapshot when the simulation clock changes.

When the requested domain is valid and supported, the system layer
installs the shared GPU volume kernel as an alternative to the legacy
transport bake. Existing disk/limb atlas coordinates, planet geometry,
proxy depth, surface shading and HDR compositing are retained. The
volume produces RGB view transmittance and stellar radiance for the
existing atlas; surface illumination samples direct transmission through
that same volume. Legacy cloud layers and clear-air LUT contributions
are disabled for the selected body; no duplicate cloud or gas rendering.
The legacy surface ambient/sky reflection approximation is suppressed,
while direct liquid reflection and surface thermal terms remain.
Production sunlight follows the existing Lambert-normalized convention,
so the physical source uses pi times that value. Existing eclipse
modulation still applies at composition time.

This opt-in supports solid ringless bodies with a single stellar light
and no local meshes or black-hole scene. Invalid or unsupported domains
fall back to the existing renderer (invalid-domain diagnostic in console).
The new path uses bounded direct light quadrature (24 view and 12 light
steps per half interval), not the optional Phase-6 lighting cache, since
body-fixed star direction can change each frame. It does not implement
interior camera-specific atlas reparameterization, depth-ordered multiple
atmospheres, RGB background attenuation beyond the legacy scalar-alpha
limb blend, surface diffuse illumination, aerosols/aurora, gas photospheres
or displaced terrain transport. Frame-time and accuracy are unmeasured.
This is a frozen-scene opt-in, not final weather integration.

For isolated validation on the development server:
`/scripts/planet-visual-review.html?planet=nereid-moon-1&system=오리온&geology=1&volume=1&optics=review`.
The fixture asserts that the real volume shader and extinction texture
were submitted without legacy cloud layers or a legacy scattering LUT.
A Selene version is registered as the new atmosphere-scene browser job.
Phase-6 build, unit and GPU numerical smoke passed; its general WebGL
and production GPU E2E jobs were canceled during follow-on work. Phase-7
CI has not yet completed. Do not merge before actual captures, regression
and mobile performance validation.

Next: integrate asynchronous evolving snapshots and lighting caches,
then validate low-gravity body domains and visual comparison, full depth
composition and mobile performance. Keep the opt-in until those gates pass.

## Default catalog migration

Catalog planets and moons now supply their actual atmosphere, mass-derived
gravity, radius and temperature to the physical volume renderer without a
URL selector. The gas giant's catalog pressure radius
is treated as an opaque approximate lower boundary with its existing deep
colour map as albedo, not as a resolved photosphere. The upper volume uses
the same species and condensate solver as solid bodies. Rings retain the
existing shadow/composition path; the two stellar contributions are
integrated separately before existing eclipse/ring composition.

The requested finite top pressure is shortened when the hydrostatic
potential would otherwise place the outer radius beyond twice the
reference radius. This explicit computational cap is not an exobase
prediction. A surface binding parameter below 3 is not modeled as a
hydrostatic continuum; invalid/airless domains omit the atmosphere rather
than reverting to the old cloud shell. Escaping atmospheres are not
implemented. The default optical resolution is 32 x 17 x 33 (about
1.1 MiB for four float arrays per body); frozen state, direct single
scattering and approximate boundaries remain. Aurora/aerosol migration,
runtime evolution, cached multiple scattering in the scene, local mesh
transport, and mobile performance are still incomplete. Noncatalog scene
fixtures without physical inputs retain their legacy rendering.

## Recovery: rainout and GPU direct-light prepass

The default catalog renderer was restored after visible opaque-cloud and
mobile performance regressions. This branch does not change the default.
The Selene unit comparison measured mean radial condensate optical depth
3508.283 before rainout and 26.657 after rainout (prescribed reference
thermal profile). The latter remains optically thick: a reduction is not
a visual acceptance criterion. Spatially varying updraft coverage and
particle size/residence need independent validation. The reduced rainout
initializer preserves species inventories including deposits; thermal
initialization is prescribed, not a closed latent-energy evolution.

The experimental system-layer now bakes direct stellar transmission into
a packed 2D GPU target, with one latitude/radial stack per star. Disk
transport and surface lighting interpolate this target instead of marching
each stellar ray inside every view step. Geometric solid-body shadow is
still evaluated at the actual point. The prepass is invalidated by the
optical snapshot or body-fixed stellar direction (quantized at 1e-5
for cache identity), not by camera motion. The target is about 0.27 MiB
for two stars at 32 x 17 x 33 in RGBA16F; RGBA8 fallback is less precise.
This cache can still blur terminator and cloud shadows; no convergence
or mobile speedup has been measured. No worker migration, higher-order
scattering integration, or default switch is included. The scene smoke
requires actual cache submission and reuse across a camera move.


## Sedimentation and grazing rays

Both column models estimate settling from Stokes and Epstein drag, bounded
by free fall across one scale height. The steady residence approximation
assumes a mixing speed of 1% of the local isothermal sound speed. This is
an illustrative closure. Suspended material removed in the volume enters
the deposit and sensible energy budgets. The uniform Selene test column
now gives mean condensate optical depth 15.123. Check the spatial test too,
since a mean alone cannot establish visible terrain coverage.

The Selene I tests integrate grazing chords through the 3D atlas and check
the final HDR image at impact parameters 1.15–1.22. Both the day and
crescent views require lit terrain and a dark annulus. Single-star scenes
allocate one packed layer stack per lighting target. Binary systems keep
two. SwiftShader validates these draws without measuring mobile GPU cost.
