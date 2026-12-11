# Console design

The application shell owns navigation, theme selection, the synthetic dataset notice and the affiliation and wellness footer. Each view owns its page heading and content. Use the system sans for labels and text. Readings, trace time, code and exported frames share the system monospace stack in `base.css` and `typography.ts`. The application ships no font assets. The studio stays dark in both themes.

## Tokens

| Variable | Use |
| --- | --- |
| `--bg`, `--rail`, `--surface`, `--raised` | Page, navigation, panel, control or table header |
| `--line`, `--line-soft` | Control outlines and quiet section dividers |
| `--text`, `--muted` | Primary and secondary text |
| `--accent`, `--accent-soft`, `--accent-ink` | Interactive state, tinted selection and text on solid accent |
| `--measured`, `--derived`, `--modeled` | Provenance, paired with a symbol and word |
| `--stage`, `--danger` | Dark studio surround and error state |
| `--sans`, `--mono`, `--space`, `--radius` | Font families, responsive panel spacing and panel corners |

Appearance follows the system preference until the reader selects Light or Dark. Only this appearance setting is stored in the browser.

## Components

Import the named file from `web/design/`. Components use Svelte 5 snippets. Page components receive `dataset`, optional session `id`, and hash `query`. Page routes and the navigation map live in `web/routes.ts`.

| Component | Interface |
| --- | --- |
| AppFrame, DemoBanner, Footer | App-level navigation, synthetic notice and disclaimer |
| Panel | Optional `title` plus `children` |
| Badge | `kind`, always displays a provenance marker and word |
| Value | `value`, optional registry `def`, `kind`, `unit`, `showSource`. Reads value overrides, ranges and reasons. Use for registry values. |
| Reason | Optional `reason` and `label`. Displays missing values without a measurement badge. |
| Button | Native button props, `children` and optional `primary` |
| Tabs | `label`, `options: {value, label}[]`, `bind:value`, and a children snippet receiving the active value |
| Segmented | `label`, `options`, `bind:value`. Native radio keyboard behavior |
| Slider | `label`, `bind:value`, optional `min`, `max`, `step`, `disabled` and value formatter `format` |
| DataTable | `caption`, column `headers`, `rows: TableCell[][]` and optional `regionLabel`. Cells take text, numbers or session links with `href` and `label`. |
| ChartFrame | `title`, `summary`, `headers`, `rows`, optional `caption`, `kind`, and either `build({width, palette})` returning a Plot element or a children snippet. Includes the data table. |
| EmptyState, ErrorState | `title` and `detail`. EmptyState accepts children. ErrorState accepts a retry callback. |

Use the existing chart specs, metric formatting and registry metadata in the `ui-core/lib/` directory under `src/`. Pass `src` through for partial lifetime totals. Daily medians use the provenance returned by `baselineSeriesInfo`. Keep ranges on modeled session values and give gaps their dataset reason in the table. A chart observation and a reconstructed event are different quantities. Label both where they appear together.

## Replay entry points

Use `Replay.svelte` from `web/replay` with `{ dataset, session, compact? }` for a device session. Overview opens the compact player on a still frame in the hero camera. Activating the preview reveals controls on the mounted stage. The playground uses `LabReplay.svelte` to update its existing stage as inputs change. A detached export Player uses a frozen view of the mounted stage and shares its WebGL context.

The clock adapter in `web/lib/replay-player.ts` uses the public Player engine because the default canvas binding has a fixed speed and uses the full device pixel ratio. `web/lib/replay-description.ts` reconciles drawn event quantities with capped recordings. `web/lib/dataset.ts` checks metric leaves after the existing schema validator so incomplete metric maps can still be compiled and described.
