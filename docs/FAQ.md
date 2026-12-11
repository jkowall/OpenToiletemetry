# FAQ

## Is this medical advice?

No. It is general wellness information about your own trends. It does not diagnose, screen for or treat anything, it does not say what is normal, and it has no clinical thresholds. It compares you with your own recent baseline and nothing else. If something worries you, talk to a clinician; do not use a dashboard for that conversation.

## Why do modeled values have bands?

Because a modeled value is an estimate built on assumed constants, and a single number would claim precision nobody has. Urine exit velocity, for example, is flow divided by an exit area that is itself scaled from body mass ([Yang et al. 2014](https://doi.org/10.1073/pnas.1402289111)); the area has a plausible range, so the speed does too. Stool mass comes from a size class (small, medium or large), so the honest output is a range per class, not a weight.

The rules that follow from that:

- Every modeled metric in the registry shows `lo` to `hi` and is labelled modeled. The replay also draws single reconstruction values (the drawn peak, the drawn flow time, a default flow, piece counts); those are labelled modeled and say "no band available" with the reason.
- Modeled values are never trended. A line chart of an assumed constant times a noisy input would look like a finding and would not be one.
- Changing the posture, body mass or drop height settings changes modeled values and nothing measured.

## Why is there no flow curve?

The Personal API gives average and peak flow per void. It does not give flow over time, so there is no curve to plot. The replay needs a shape to animate, so the compiler reconstructs a plausible envelope that integrates to the measured volume at the measured average and aims to peak near the measured peak. The drawn peak is itself modeled: the replay clamps unusual average-to-peak ratios and samples the curve on a finite grid, so it can differ from the measured peak (the Flow Lab shows the drawn peak next to the measured one when the ratio is clamped). That reconstruction is modeled, drawn as modeled, and never used to compute a metric. If the API ever exposes the waveform, the reconstruction can be replaced by the real thing without touching anything else.

## Why do some voids have no flow?

Three reasons, each with its own stated reason in the dataset.

- **A visit that also contains stool.** On the one real account checked so far, the device reports flow and volume only on urination-only visits. A urination in a visit with stool has colour, an osmolality estimate and active time, but no volume and no flow. Posture is not reported, so its role is unknown. The session view says so ("The device does not report flow or volume for urination in sessions with stool"), and a day with such a visit has no volume total.
- **An average without a peak.** On the one real account checked so far, about 18% of flow voids carry `urine.flow.avg` without `urine.flow.max`. The average stays measured and usable: flow time, the intermittency proxy and the mean exit velocity use it. Only the metrics that need the peak (shape factor, peak exit velocity, the personal peak-flow fit) are left out, with the reason "urine.flow.max not present".
- **Inconsistent values.** A void counts as having a usable pair only when average flow is above zero, peak flow is above zero and average does not exceed peak. An average alone counts when it is above zero. Anything else is treated as not available.

Voids without flow still count toward the void count and timing metrics, and toward volume when they have one. The `probe` command shows how common each case is in your own data, and the derived dataset records the overall flow coverage; the overview also shows it over visits without stool.

## Why are daily totals sometimes withheld?

A daily urine total is only meaningful if the day was observed. This device only sees visits that happen on it, so a day with two sessions is not a day with two voids. A day gets daily totals (volume, void count, night void count) only when it passes a coverage check:

- at least 3 voids, and
- no gap longer than 6 hours between the start of your awake window, each void and the end of your awake window, and
- it is not the final day in the dataset, which may be incomplete.

When the check fails, the value is `null` with the reason, not a smaller number. See also the next entry for totals that are withheld on a covered day. The check is about timing only, so the dashboard does not call such a day complete: Overview shows "Days meeting timing coverage" (at least 3 voids, no gap over 6 h while awake) and, separately, "Of those, days with a volume for every void (k of n)". Timeline and the 14-day chart mark a day "Timing coverage met" or "Timing coverage not met". The session count, the stool count and time on the toilet do not use the coverage check; each has its own rule, listed in [METRICS.md](METRICS.md).

A run of two or more consecutive days without any session is an observed gap (often travel), never an anomaly and never proof of absence. On those days every day total and count (sessions, time on the toilet, volume, voids, night voids, stools) is `null` with the reason "no sessions recorded (observed gap)", not 0: no device use is not the same as zero use. A single empty day between days with sessions is not a gap; its session count and time on the toilet are 0.

## Why is a daily total sometimes missing?

Four independent reasons, each shown as text where the number would be.

- **The day was not covered.** The coverage check above failed (fewer than 3 voids, a gap of more than 6 hours in the awake window, or the final day of the dataset).
- **A void on that day has no volume.** The day's urine volume is withheld with a reason such as "1 of 8 voids have no volume". Adding up the voids that do have a volume would be a partial sum that looks like a total, so it is not shown. The lifetime volume is different: it is a subtotal of the captured volumes and says so ("1250 of 1253 voids have a volume").
- **A session has no known duration.** The day's time on the toilet is withheld with a reason such as "n of m sessions have no known duration". A missing duration is "not measured", never 0. A photo or manual entry logged in the app was not timed by the device, so its duration is "not measured" and the day's time on the toilet leaves it out (the value says "1 photo or manual entry is left out"); a day whose only records are such entries has no time on the toilet. A single empty day outside an observed gap has 0; a day inside an observed gap has no total at all (see above).
- **The day is inside an observed gap.** Every day total and count is withheld with "no sessions recorded (observed gap)".

The trend line leaves a gap on such days instead of dropping to zero.

## Why does the Bristol trend have no band?

The Bristol type is an ordinal scale (1 to 7), not a quantity. A median plus or minus MAD band assumes that the distance between 3 and 4 means the same as between 6 and 7, and it can land between two types (a daily median of 3.5 is not a type). So the trend shows the daily median, labelled "Daily median of Bristol type" and marked derived, with the **range of types seen in the 28 days before** (lowest to highest observed) instead of a statistical band. The range is clipped to 1 to 7 by construction. The same rule applies in the MCP server, which returns counts per type and no median or difference for it. Its `get_daily` lists every day in the range: `n` 0 means sessions were recorded but no stool with a type, and a day in an observed gap has `n` and counts `null`, `inGap` true and a reason. The period summary reports `gapDays`.

## Why does a replay say timing was placed to fit the session?

The replay needs each void on a timeline. When the API's void row has a timestamp, it is used as the start (the HUD shows nothing special). Otherwise the compiler marks the placement as modeled:

- **no timestamp:** "not measured (modeled placement)";
- **timestamp read as the end of the void:** the API does not document whether a void row's timestamp marks the start or the end of the void. The one real account checked so far stamps every row except colour at the session start, so the start reading fits real data; if reading it as a start would still run past the end of the session but reading it as an end fits, the compiler takes the end reading;
- **placed to fit the session:** neither reading fits (or the void would overlap the previous one), so it was moved to fit inside the session.

None of these changes a measured value (volume, flows); only where the void sits on the replay clock. The `probe` command reports which reading the real data fits (answer f); on the account checked so far it is the start. If the session length itself is unknown the replay clock says "not measured" and the events alone set the replay's length.

## What does the replay show when something was not measured?

- **A urination in a visit with stool.** There is no volume and no flow (see above), so the stream is modeled: a default flow of 12 mL/s over the measured active time less the device's usual onset and tail time (about 91% of it), or over 20 s when there is no active time (shortened to the recorded session when that is shorter), drawn in the void's measured colour. The caption reads "Urination detected; volume and flow not measured, stream modeled". The readouts say "Void volume: not measured (stream modeled)", "Average flow: not measured" and "Peak flow: not measured"; the active time stays measured, and the flow curve item says the stream is modeled. The modeled volume is never shown as a number. A volume the device sent but derive rejected is drawn the same way; if the device did measure the flow of that void, the readouts show the average and peak flow as measured, the stream does not draw them (without a volume they cannot be checked), and the caption reads "Urination detected; volume not measured, stream modeled". Only values so extreme that no curve can carry them fall back to the caption "Urination detected, volume not measured" with no stream.
- **A void with an average flow and no peak.** "Average flow" is shown as measured. The peak reads "not measured (default shape)", and the drawn curve uses a default shape factor, labelled modeled.
- **A void without device flow.** The readouts say "Average flow: not measured" and "Flow time: not measured". The rate the drawing uses is listed only in the event list, as "Drawn flow rate (replay input: volume / active time; not the average flow)", never under the average flow metric. When the replay also shortens a long void, that rate and the drawn duration are labelled as a capped model instead.
- **A stool session without a recorded wrap-up, time to first or active evacuation.** The caption reads "<quantity> not measured; replay interval N s (time compressed) (modeled)", and the readout row is labelled "Replay interval", never "Wrap-up". It is a drawing choice with no band, so it never appears on a share card.
- **The event list.** "In the water" follows the reported buoyancy class ("some float, some sink" for mixed). For Bristol type 1 the length is labelled "all pieces combined"; with several evacuations each one says "Length of this evacuation's pieces combined (1 of N evacuations)".

## Why does a trend have a marker where nothing happened to me?

Throne appears to update older sessions in batches, seen as `updated` timestamps well after `created`. A score recompute is one possible cause; the tool cannot tell. When three or more records were updated late on the same day, that day is marked as an update epoch so a step in a score trend is not read as a change in you. The detection is a heuristic (an update more than an hour after creation), described as "records updated late (possible score recompute)", never as a confirmed recompute.

## Why not show a percentile or a normal range?

Peak flow and voided volume are clinical measurements elsewhere, and a percentile against a population reads as a verdict. This project deliberately shows your volume-corrected peak flow against your own history (a personal fit on the square-root scale, squared back to mL/s, so it sits near the median peak flow at 300 mL rather than the mean; its band is the 95% confidence interval of the square-root-scale fitted value, both ends squared) and nothing against a population. Nomogram centiles, hydration verdicts from colour, and stool-pattern flags are on the list of things not built; see the end of [METRIC_SPEC.md](METRIC_SPEC.md).

## Why does the fit need so much data?

The personal peak-flow fit is adapted from [Bray et al. 2016](https://doi.org/10.1111/iju.13099), not their method: it uses measured voids only and leaves the intercept free, where the paper adds an observation at the origin, and the 150 mL cutoff is this project's own rule (see [METRIC_SPEC.md](METRIC_SPEC.md)). It needs at least 21 eligible voids (flow available and a volume of at least 150 mL), non-zero spread in volume, and the evaluation point (300 mL) inside the range you actually voided. Extrapolating a fit past its data is how a tidy line turns into a confident wrong number, so the metric is withheld instead.

## Can the browser talk to the Throne API directly?

No. The API does not allow cross-origin browser requests, and a browser would also have to hold your token. A local command-line sync is the design, which is also why the dashboard never sees the token.

## Is the replay a recording of what happened?

No. Reconstruction from summary values, not a recording. It is a deterministic animation driven by the numbers: measured timing where the device reported it, models only where it did not. The HUD labels the source of each quantity, and every exported frame carries the reconstruction note. Session replay uses the same timeline in the 3D stage and in the 2D cutaway it shows when WebGL2 is unavailable.

## Whose sessions are these?

Anyone who uses the toilet can appear under your account if automatic activation is on. See the household caveat in [PRIVACY.md](PRIVACY.md) and the `exclude` command.

## Is this affiliated with Throne or OpenTelemetry?

No. See the Unofficial section of the [README](../README.md).
