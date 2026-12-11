/**
 * CONTRACT: every metric id, shared by derive (which produces them) and by the
 * compiler, UI, MCP server and OTLP exporter (which look them up by name).
 * The registry built by src/derive must contain exactly these ids; the full
 * definition of each is in docs/METRIC_SPEC.md.
 */
export const M = {
  // void scope (VoidRecord.metrics)
  urineVolume: 'urine.volume',
  urineFlowAvg: 'urine.flow.avg',
  urineFlowMax: 'urine.flow.max',
  urineActiveTime: 'urine.active_time',
  urineOsmolality: 'urine.osmolality',
  urineColorBStar: 'urine.color.b_star',
  urineFlowTime: 'urine.flow.time',
  urineShapeFactor: 'urine.flow.shape_factor',
  urineIntermittency: 'urine.flow.intermittency',
  urineFitEligible: 'urine.flow.fit_eligible',
  urineQmaxResidualZ: 'urine.flow.qmax_residual_z',
  urineExitVelocityPeak: 'urine.exit_velocity.peak',
  urineExitVelocityMean: 'urine.exit_velocity.mean',

  // session scope (DerivedSession.metrics)
  sessionDuration: 'session.duration',
  throneGutHealth: 'throne.gut_health.score',
  throneHydration: 'throne.hydration.score',
  throneBathroomHabits: 'throne.bathroom_habits.score',
  stoolBristol: 'stool.bristol',
  stoolBuoyancy: 'stool.buoyancy',
  stoolDiameterClass: 'stool.diameter.class',
  stoolVolumeClass: 'stool.volume.class',
  stoolTimeToFirst: 'stool.time_to_first',
  stoolActiveEvacuationTime: 'stool.active_evacuation_time',
  stoolWrapUpTime: 'stool.wrap_up_time',
  stoolEvacuations: 'stool.evacuations',
  stoolTpWads: 'stool.tp_wads',
  stoolActiveTime: 'stool.active_time',
  dwellRatio: 'toilet.dwell.ratio',
  stoolTimeToFirstZ: 'stool.time_to_first.z',
  stoolWipeIndex: 'stool.wipe.index',
  stoolMassBand: 'stool.mass.band',
  stoolExtrusionSpeed: 'stool.extrusion_speed',
  stoolLength: 'stool.length',

  // day scope (DerivedDay.metrics)
  daySessionCount: 'toilet.day.session_count',
  daySeatedTime: 'toilet.day.seated_time',
  dayUrineVolume: 'urine.day.volume',
  dayVoidCount: 'urine.day.void_count',
  dayMaxVoid: 'urine.day.max_void',
  dayMedianVoid: 'urine.day.median_void',
  dayNightVoidCount: 'urine.day.night_void_count',
  dayMedianInterval: 'urine.day.median_interval',
  dayOsmolalityMedian: 'urine.day.osmolality.median',
  dayColorBStarMedian: 'urine.day.color.b_star.median',
  dayQmaxAt300: 'urine.day.qmax_at_300',
  dayStoolCount: 'stool.day.session_count',
  rollingBristolEntropy: 'stool.rolling.bristol_entropy',
  rollingShareHard: 'stool.rolling.share_hard',
  rollingShareLoose: 'stool.rolling.share_loose',
  rollingIntervalCv: 'stool.rolling.interval_cv',
  rollingHourEntropy: 'stool.rolling.hour_entropy',
  rollingFloaterRate: 'stool.rolling.floater_rate',

  // lifetime (DerivedDataset.lifetime)
  lifetimeUrineVolume: 'urine.lifetime.volume',
  lifetimeVoidCount: 'urine.lifetime.void_count',
  lifetimeStoolCount: 'stool.lifetime.session_count',
  lifetimeTpWads: 'stool.lifetime.tp_wads',
  lifetimeSeatedTime: 'toilet.lifetime.seated_time',
  lifetimeStoolLength: 'stool.lifetime.length',
} as const

export type MetricId = (typeof M)[keyof typeof M]
export const ALL_METRIC_IDS: readonly MetricId[] = Object.values(M)
