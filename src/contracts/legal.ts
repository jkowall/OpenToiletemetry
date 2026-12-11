/**
 * CONTRACT: the legal and wellness wording every surface repeats. One source so the CLI
 * help, the dashboard footer, the replay disclaimer, exported frames, the share card, the
 * probe report and the docs cannot drift apart.
 */

/** The full non-affiliation line. Use this wherever there is room for one sentence. */
export const NON_AFFILIATION =
  'Unofficial. Not affiliated with or endorsed by Throne Science, OpenTelemetry, the CNCF or the Linux Foundation.'

/** For tight spaces (burned-in frame labels, the share card): same parties, fewer words. */
export const NON_AFFILIATION_SHORT =
  'Unofficial; not affiliated with Throne Science, OpenTelemetry, the CNCF or the Linux Foundation.'

export const WELLNESS_NOTE = 'General wellness information, not medical advice.'

/** What a replay is, for the frame disclaimer and the caption under the stage. */
export const RECONSTRUCTION_NOTE = 'Reconstruction from summary values, not a recording.'
