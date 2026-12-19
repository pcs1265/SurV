# Solid surface history

## Design

The simulation uses a subdivided icosahedron independent of render LOD. A
latitude grid needs short polar time steps, and a cubed sphere needs edge
rotations and has four preferred axial neighbours (or eight with diagonals).
At 10,242 nodes the triangular grid has 30,720 undirected links, versus
20,172 axial links for six 41² faces. Twelve nodes have five neighbours,
the rest six. We pay for extra links to improve angular sampling and avoid
special boundary logic. Each spherical triangle contributes a third of its
solid angle to each vertex (mass lumping). Distances are great-circle arcs.
Only changes to the continuous crust and crater field are interpolated.
This preserves details below a cell and avoids changing geography on zoom.

The transport design draws on [Landlab's soil-depth flux](https://landlab.readthedocs.io/en/latest/generated/api/landlab.components.depth_dependent_taylor_soil_creep.hillslope_depth_dependent_taylor_flux.html),
[FLOWGO](https://www.soest.hawaii.edu/earthsciences_archive/FACULTY/ROWLAND/pdfs/FLOWGO.pdf)
and [Collins et al.](https://research.dynamicpatterns.com/wp-content/uploads/2011/04/Earth-Impact-Effects-Program-Collins-2005.pdf).
These motivate the dependence on available sediment, thermal state and
impact energy. The reduced equations below have independent coefficients.

Observational checks motivating the terms include [lunar peaks and rings](https://science.nasa.gov/moon/lunar-craters/),
[Mercury's cratered plains](https://science.nasa.gov/mercury/facts/),
[buried Martian craters](https://science.nasa.gov/photojournal/buried-craters-of-utopia/),
[Callisto's old ice](https://science.nasa.gov/jupiter/jupiter-moons/callisto/facts/),
[Io's volcanic resurfacing](https://science.nasa.gov/jupiter/jupiter-moons/io/)
and [Europa's relaxed ice](https://science.nasa.gov/jupiter/jupiter-moons/europa/europa-facts/).
No catalogue identity enters the solver.

## Units, state and budgets

Call `simulateGeology(seed, inputs, bedrock)` with a dimensionless crust
function on unit directions. Supply radius in km, gravity in m/s², pressure
in bar, dimensionless activity, ice fraction, relief scale and optional age
in years (default 4.5 billion, matching the spin calculation). Interior
temperature in K and iron fraction come from formation. A sample returns
height in km, loose depth in m, and dimensionless basalt and ejecta weights.
The optional fourth sample argument is the already evaluated crust in km.

The default level 5 has 10,242 control volumes, 30,720 links, mean angular
spacing about 2 degrees. Adjacent levels multiply cell count by roughly four.
The reusable unit grid holds coordinates, solid angles, face hierarchy,
link endpoints, arc lengths and incident links. The body owns SI arrays
for rock elevation, soil depth, basalt coverage, areas and lengths.
Effective bulk density is the harmonic mixture of 2800 and 920 kg/m³.
Sediment mass is depth times area times density. Link slope is a difference
of total elevations divided by distance. Both are derived on demand.
The state uses one density for all phases, ignoring porosity and expansion.
New reservoirs can share the grid and scratch flux arrays. No per-cell
water, glacier, climate or exposure clock is allocated.

The budget in m³ compares final and initial signed volumes above the datum
after subtracting external volcanic supply. Excavation measures cumulative
redistribution. Transported volume sums positive net changes per epoch
during relaxation. The budget covers the resolved grid. Analytical
subcell relief, display interpolation, liquid flattening and clipping
do not enter that integral.

## Reduced physics

* The crust is a kinematic initial condition. Height per normalized unit
  is min(13 times relief scale, 0.032 times radius) in km. Coordinates
  and random streams use the original seed. Eight equal age intervals
  use event quantiles t/T = q² to favour early bombardment. Exposure
  scales count by sqrt(T/4.5 Gyr), capped at three reference populations.
  Internal activity decays exponentially on 5 Gyr, normalized by the
  formation model's reference interior temperature. This is a cooling
  proxy. The inventory and chronology are illustrative.
* Projectiles follow a truncated size distribution relative to the body,
  density 3000 kg/m³, speed 7–20 km/s. Solve r³(Y + ρgr) = 0.08 E for
  kinetic energy E in J by bisection. Y is 2 MPa times (1 − 0.92 ice).
  A chord-radius cap of 0.32 R excludes disruption. The existing empirical
  pressure filter suppresses small events. Gravity and radius set the
  transition from bowls to central peaks and double rings. Annular
  relaxation, target irregularity and exponential age attenuation describe
  unresolved modification. Larger events remove loose material before
  cutting rock, then allocate the removed volume across positive profile
  cells, capping rim amplification at two. Subsequent events encounter
  earlier deposits. Profiles smaller than the mean cell spacing or lacking
  both donor and receiver samples remain analytical. These small craters
  have no resolved ejecta transport or individual lava routing.
* Regolith production is 10⁻⁸ m/year times (1 + heat), attenuated by
  exp(−soil/25 m). Loose failure head is the positive excess of vertical
  drop above L tan(34° − 11° ice) + c/(ρg), with c = 80 + 300 ice Pa.
  Rock uses 1.35 times the friction term and Y in place of c. Only
  fracture can draw below available soil. Subcritical creep uses effective
  diffusivity (0.01 + 0.12 ice) g/1.6 m²/year and a bounded D Δt/L²
  multiplier. These are coarse proxies for weathering and slope failure.
  Each simultaneous link transfer is at most 0.15 times the available
  head divided by (1/A + 1/B), below 1/6 of pair equilibration. All
  outgoing fluxes share a supply limiter. Relaxation stops below 1 µm
  maximum change or the caller's iteration budget (four per epoch).
  Finite histories may retain unstable slopes.
* Each vent injects a finite volume based on 0.0012 R², the relief scale,
  heat and a seeded thickness factor. A daily pulse step uses the
  dimensionless lubrication factor ρ g h³ Δt/(3 μ L²), limited to one,
  with effective channel thickness capped at 20 m. Viscosity in Pa s
  is 100 exp[23000 (1/T − 1/1500) + 5 s], with s = 1 − iron fraction
  as a rough compositional proxy. Temperature relaxes toward 300 K
  with 55-day time constant until 1150 K or the 24-step horizon.
  The remaining pulse freezes in place. Only downhill free-surface
  differences along connected links carry lava. Subgrid barriers cannot
  be resolved. There is no independent heat advection or latent heat solve.
* The continuous crust and radial impacts receive a barycentric correction
  for resolved transport, burial and excavation. Sediment affects albedo.
  Climate surveys still see the regional crust. RGBA16F height, horizon
  sampling, Float32 preview heights and spherical silhouettes remain.
  No displaced mesh, hydrology, wind, glacial flow or coupled climate
  evolution is calculated.

## Runtime and review

The startup worker generates an initial target when requested and serves
missing base surfaces for the active system. The detail worker follows
screen demand. A single sampler per worker survives resolution changes,
with independently versioned IndexedDB textures and a bounded detail store.
Separate workers can rebuild a history on different cold misses. Preview
rendering retains the existing main-thread fallback without OffscreenCanvas.
Dispose terminates workers and rejects pending requests.

Run `npm test` and `npm run test:coverage`. With the Vite dev server at port
5173 and CHROME_BIN set, run `node tests/browser/geology-review.mjs`.
It captures the production system layer using review optical tables and
1024-width textures. Sheets under test-results/geology-1024 show frontal,
side and back light above close, distant and polar views. Review is visual,
without a cross-revision pixel gate.

## Validation notes

On the development Linux host (Node 24.21, concurrent software WebGL
review), eight bodies in alternating order of solver variants, four timed
passes after warmup, gave 239 ms mean per history scanning all edges for
lava versus 150 ms with incident links only. The same resolved volume
integrals agreed to 1e-11 relative tolerance. Maximum absolute budget
residual divided by cumulative excavation plus injected volume was
1.57e-12. Cold 64 and subsequent 256, 512 and 1024 width cube generation
for Selene I took 0.21, 0.45, 1.44 and 6.20 s in one sequence. This includes
surface material evaluation and packing, excluding IndexedDB and GPU upload.
These timings depend on host load and do not predict phone performance.
The incident list costs 24 bytes per cell plus a lazily allocated 4 bytes
per edge for the active set. The sparse traversal uses the same link law.

The degree-one creep test checks the projected response under rotation
and refinement, from 0.20829 at level 1 to 0.22488 at level 5 against
the uniform six-link limit 0.225. This tests smooth transport. Stochastic
impact populations and individual lava paths have no such convergence
guarantee. Soil albedo interpolates saturated cell coverage to avoid
painting a whole triangular fan around one thick deposit.
