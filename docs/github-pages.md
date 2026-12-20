# GitHub Pages deployment

Public project URL: https://pcs1265.github.io/SurV/

The GitHub Pages workflow builds main, validates the static output and deploys
the dist directory. Pull requests validate the same subpath build without
publishing. The existing root web host and Tauri builds are unaffected.

One-time repository setup (owner or maintainer):
1. Open https://github.com/pcs1265/SurV/settings/pages.
2. Under Build and deployment, set Source to GitHub Actions.
3. Open the GitHub Pages workflow in Actions and run it on main if a previous
   deployment failed before Pages was enabled.

The Pages build sets SURV_BASE_PATH=/SurV/. Vite rewrites imported assets,
worker URLs and BASE_URL references. Hash routes, the manifest and the service
worker stay within the project scope. The browser runs WASM and dedicated
worker threads locally; no server-side Rust or SharedArrayBuffer is needed.

The performance PR is separate from this deployment change. After it is
reviewed and merged, npm run build will also compile its scalar and SIMD WASM
assets through the prebuild hook, and subsequent pushes deploy them.

The GitHub Pages workflow does not deploy to the separate Sites hosting
project; continue to follow AGENTS.md for that host.
