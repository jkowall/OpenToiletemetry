# 0004. The three.js dashboard replaces the classic 2D dashboard

- Status: Accepted
- Date: 2026-12-10
- Deciders: @jkowall
- Supersedes: none
- Superseded by: none

## Context

The build plan called for a Svelte dashboard with a Canvas 2D replay (`src/ui`, three 2D skins).
A second frontend in `web/` (Svelte 5, Observable Plot and a three.js WebGL2 replay stage) became
the default for `serve`, `npm run dev`, `npm run build:ui`, the browser tests and the public demo.
Keeping both meant two view layers, two browser suites, two build outputs, a `--classic` flag on
`serve`, and shared folders that every change had to keep working for both.

## Decision

We will ship the three.js dashboard in `web/` as the only frontend, remove the classic 2D
dashboard before 0.1.0, and move the pure presentation logic both used (data loading, routes,
formatting, chart specs, replay compilation, solver choice) to `src/ui-core/`.

## Consequences

- One view layer, one browser suite (`e2e-web/`), one build (`dist/web`). The classic scripts,
  the `serve --classic` flag and the classic browser suite go away.
- Without WebGL2 the dashboard still draws the replay with the 2D cutaway skin from `src/skins`,
  so the Canvas path stays as a fallback, not as a second product.
- The classic suite was the one CI ran on Chromium, Firefox and WebKit. The 3D suite runs on
  Chromium with SwiftShader WebGL only, so cross-engine browser coverage is a release follow-up
  until WebGL works in headless Firefox and WebKit on CI.
- Reversibility: high cost. Restoring the classic dashboard would mean reviving a removed view
  layer and its tests; there is no plan to.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Keep both frontends | Doubles UI maintenance and review for no user-visible gain |
| Keep only the classic 2D dashboard | The 3D replay is the project's main differentiator and already the default |
| Keep the classic dashboard as an unsupported folder | Dead code that still has to pass typecheck and the privacy guard |

## References

- [docs/ARCHITECTURE.md](../ARCHITECTURE.md)
- [docs/BUILD_PLAN.md](../BUILD_PLAN.md), "Architecture"
- `playwright.web.config.ts` (Chromium project, SwiftShader launch flags)
