# Repository Guidelines

## Project Structure

- `index.html` is the entry point for the Korean-language planet viewer.
- `style.css` defines the game screen and responsive layout.
- `src/main.mjs` connects planet selection, viewer controls, and UI updates.
- `src/planets.mjs` holds the fictional planet catalog and zoom limits.
- `src/globe.mjs` generates the textures and renders the globes.
- `src/atmosphere.mjs` calculates how sunlight scatters through each rendered globe's atmosphere.
- `assets/noto-sans-kr.woff2` contains a self-hosted subset of Noto Sans KR covering the current Korean UI and planet catalog. Its license is at `assets/OFL-NotoSansKR.txt`.

## Build, Test, and Development Commands

Run `python3 -m http.server 8000 --bind 127.0.0.1` from the repository root with Python 3, then open `http://127.0.0.1:8000/` in a modern browser. No dependency installation or build is needed.

With Node.js installed, run `node --check src/main.mjs`, `node --check src/planets.mjs`, `node --check src/globe.mjs`, and `node --check src/atmosphere.mjs` from the repository root to check JavaScript syntax.

## Coding Style and Naming

Follow the conventions in neighboring files once source code exists. If you introduce a formatter or linter, check in its configuration and record the formatting command. Name modules and tests after the behavior they cover, and follow the chosen language's conventions for file names and indentation.

## Testing

For a manual smoke check, choose each planet and check that its globe, name, and details update together. Drag or use the arrow keys on the focused globe to rotate it. Check the zoom buttons, wheel, two-finger pinch, automatic rotation toggle, and reset. At a narrow viewport, verify that all four planet cards fit and that the planet information dialog opens from the bottom and can be dismissed. There is currently no automated test runner.

## Commits and Pull Requests

There is no local Git history to establish a commit convention. Use short, descriptive commit subjects such as `Add configuration loader`. In a pull request, explain the change and how you verified it. Link a related issue when one exists, and include screenshots for visible interface changes.
