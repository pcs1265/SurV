# Volumetric planetary atmosphere — foundation and reduced dynamics (phases 1–2)

Status: experimental reference implementation, not enabled in the production renderer.

The existing cloud layers, weather replay, Bruneton LUT and WebGL atmosphere
passes are unchanged. This parallel implementation is intended to establish
a numerical oracle before replacing those paths, not to add another cloud shell.

## Implemented

- `src/engine/atmosphere/volume.ts`: log-pressure interfaces, exact isothermal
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

The initial carrier composition and temperature are spatially constant.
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
transport. No momentum equation, convection closure, radiative heating
solver or pressure work is implemented. The particle size, extinction
efficiency and settling speed are currently illustrative fixed properties.
The next dynamics milestone is non-isothermal initialization and a
prognostic, hydrostatically balanced circulation with explicit boundary
exchange. The GPU atlas and opt-in visual review remain separate milestones.

The new dynamics tests exercise species budgets, latent warming, evaporation,
horizontal and radial advection, CFL substeps, sedimentation, composition-
dependent optical coefficients, deterministic integration and the dry limit.
