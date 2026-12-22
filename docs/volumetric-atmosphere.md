# Volumetric planetary atmosphere — foundation (phase 1)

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
Particle fields are initially empty and may be populated for validation;
there is no phase transfer or source/sink budget yet. Interpolated optical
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
npm run check
npm run test:unit
npm run test:render
```

The reference implementation is deliberately unoptimized and should not be
called per display pixel in production. Neither browser GPU integration nor
performance benchmarking is part of this phase.
