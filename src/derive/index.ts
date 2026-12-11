/**
 * Public entry point of the derive stage.
 *
 *   derive            DeriveFn: raw sessions + settings to one DerivedDataset (pure)
 *   REGISTRY          MetricDef[] for exactly ALL_METRIC_IDS
 *   hexToLab          CIELAB (D65) of a hex colour, or null
 *   normaliseSession  one raw session to a DerivedSession, or null when excluded/unusable
 *   FIT_BACK_TRANSFORM_TEXT  what the personal peak flow at 300 mL is (sqrt-scale fit squared back)
 *   baselineSeriesInfo  what the points of a metric's baseline series are: the day value,
 *                     or the DERIVED daily median of void/session values, with a label
 *   effectiveKind     the kind that applies to one value (its own `kind`, else the registry kind)
 *   trendValueOf      the number a value contributes to a trend, baseline or context join;
 *                     null for a value whose effective kind is modeled
 */
export { derive } from './derive.ts'
export { REGISTRY } from './metrics/registry.ts'
export { hexToLab } from './color.ts'
export { normaliseSession } from './normalise.ts'
export { FIT_BACK_TRANSFORM_TEXT } from './fit.ts'
export { baselineSeriesInfo, effectiveKind, trendValueOf, type BaselineSeriesInfo } from './baselines.ts'
