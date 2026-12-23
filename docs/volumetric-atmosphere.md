# Volumetric planetary atmosphere — foundation, reduced circulation and GPU review (phases 1–4)

Status: experimental reference implementation, not enabled in the production renderer.

The existing cloud layers, weather replay, Bruneton LUT and WebGL atmosphere
passes are unchanged. This parallel implementation is intended to establish
a numerical oracle before replacing those paths, not to add another cloud shell.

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
