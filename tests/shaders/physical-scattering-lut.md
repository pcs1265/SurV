# Physical-space scattering atlas (experimental)

Target: at least 90% reduction in **measured close-up frame time**, at unchanged framebuffer dimensions, compared with the current main renderer. This is not demonstrated by a theoretical reduction in integration operations. No performance benchmark is added to CI.

## Prototype

The current radial-column and solar-transmission tables do not store integrated source radiance. The prototype in `physical-scattering-lut.mjs` bakes the clear-medium source integral into a physical-coordinate atlas. The three continuous coordinates are impact radius, cosine of light direction relative to the viewing ray, and azimuth cosine relative to the ray's closest point. Split the opaque-body and full-limb chord domains to avoid interpolating across the silhouette discontinuity. This holds for both solid bodies and the pressure-defined gas deck.

The three RGB source integrals separate molecular and aerosol angular phase from the deck source weight; the fourth RGB group stores view transmission. Stellar color and intensity are runtime factors. The finite stellar disk radius is a bake parameter. The default 48×33×33 grid across two branches has 104,544 cells, about 4.79 MiB in float32 or 2.39 MiB in half-float, before texture padding. It is not a per-frame screen-space target. Numerical tests cover branch mapping, vacuum and nonnegative transport, and a small synthetic interpolation sample. They do not establish catalog-wide accuracy.

## Integration design and blockers

- Use filterable physical-coordinate textures (pack into a 3D texture or atlas with explicit interpolation along discrete slices). Bake/cache by optical profile and angular-radius policy, independent of viewport, zoom and camera orientation. Measure memory and creation latency on target devices. GPU bake or offline generation is needed to avoid main-thread CPU stalls.
- A full-chord static integral cannot be inserted unchanged into the current coupled cloud/aurora integrator: extinction must apply only to source contributions behind each layer. Extend to cumulative/segment transport or a validated layered approximation before replacing the live integrator. Avoid subtracting nearly equal cumulative radiances or dividing by vanishing transmission. Resolve dynamic clouds, aurora, airglow and spatially varying gas-deck source weights in the new shared transport model. Preserve independently computed RGB transmission.
- Preserve surface shadows, ocean reflection, HDR stellar occultation and the existing functional/numerical checks. No requirement for pixel-perfect output. Use the same physical algorithm for all media, with zero contributions naturally omitted; do not ship this prototype as a second permanent legacy/optimized path.
- The previously reverted screen-space MRT approach added bandwidth and fallback integrations; do not repeat it. The prototype is not wired into production, not a verified speedup, and not a replacement for physical GPU measurement. Profile full-frame cost before selecting a final atlas resolution and storage format. A 10× total speedup requires reducing all dominant costs, not only clear-medium integration.

The prototype and numerical tests deliberately do not start or time browser workloads in CI.
