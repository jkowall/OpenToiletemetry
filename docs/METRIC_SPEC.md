# Metric specification

The specification of `src/derive`, describing the implemented behaviour. The registry (`MetricDef[]`) contains exactly the ids listed here. `docs/METRICS.md` is generated from the registry, so descriptions, formulas, guards and citations live in the registry entries; this file states the rules behind them. Every rule below is covered by a test in `src/derive` (`math-audit.test.ts` for the rules added after the first external math audit, `math-audit-2.test.ts` and `exact.test.ts` for the rules added after the second, `fixture.test.ts` for whole-dataset invariants and hand-recomputed golden numbers).

Kinds: **measured** (Throne value, unit-normalised and validated), **derived** (arithmetic on measured values, may be trended), **modeled** (assumed constants; never trended; band required). Constants come from `src/contracts/models.ts`. A failed guard yields `{ v: null, reason }`; a value is never guessed and a missing value is never reported as 0.

## Normalisation (raw session to `DerivedSession`)

### Timestamps

- A timestamp must be RFC 3339 with `Z` or an explicit offset (`YYYY-MM-DDTHH:MM:SS`, an optional `.` and fractional digits, then `Z`, `+hh:mm` or `-hh:mm`). Anything else is unusable, whatever the host time zone. Parsing uses integer calendar arithmetic, never the host clock or locale.
- **Ordering, equality and elapsed time use the full wire precision.** An instant is kept as whole milliseconds plus the string of fractional digits beyond the millisecond (trailing zeros removed), so no digit is lost however many the API sends. `10:00:00.000900Z` is later than `10:00:00.000100Z`; `10:00:00.1Z`, `10:00:00.100000Z` and `11:00:00.1+01:00` are the same instant. The original array index breaks ties only between genuinely equal instants. This applies to:
  - the "latest row wins" rule for repeated series;
  - the rank matching of per-void series;
  - the instant of a void (`VoidRecord.t` and the coverage gaps measured on it);
  - the choice between revisions of one session id (`updated`);
  - the one-hour late-update threshold;
  - the order of `sessions` (start, then id), and "end before start";
  - the session duration, the 6-hour gaps of the coverage predicate, the intervals between voids and the gaps between stool sessions (see "Elapsed time" below).
- Emitted timestamps (`start`, `end`, `updated`, `VoidRecord.t`) keep one fixed form, UTC with millisecond precision, so they sort as strings. Where two emitted strings are equal, the array order carries the full-precision order.
- **A leap second (`:60`) is the instant it denotes.** It is accepted, never rejected, and kept explicitly: it orders after every reading of second `:59` of that minute, however many nines that reading carries (`23:59:60Z` is later than `23:59:59.9999999999Z`), readings inside the leap second are ordered by their own fraction, and all of them come before the next minute. So "latest row wins" picks a `:60` row over any `:59.999...` row. For calendar placement and in emitted timestamps a leap-second reading is the last millisecond of second `:59` (`23:59:59.999Z`).
- **Elapsed time** (a difference of two instants) is computed exactly: the digit strings are aligned and subtracted as integers, the result is converted to its unit, and it is rounded once to the nearest double. Two timestamps 1e-21 s apart give a duration of 1e-21 s. A strict threshold ("more than one hour", "more than 6 hours") is decided on the exact difference, not on the rounded one. The millisecond scale has no room for a 61st second, so for subtraction a leap-second reading counts as the end of second `:59` (the start of the next minute) against an ordinary instant, and two readings inside the same leap second differ by the difference of their fractions; an elapsed time is never negative for instants in order.
- Calendar placement (local day, local hour), the trailing windows of the history metrics and the plausibility bounds work on the millisecond value. So does the night flag: every sleep-window boundary is a whole millisecond, so the digits below the millisecond cannot change which side an instant is on.

### Values

- A series `value` is always a string. Each series is parsed by its rule in `SERIES_PARSE` (`src/contracts/throne.ts`). A value that fails its rule is null in the normalised record, with a reason, and stays in `rawSeries`.
- **decimal:** a trimmed string matching `DECIMAL_RE` that converts to a finite number. An empty string is null, never 0. A JSON number where a string belongs is null.
- **Underflow is not zero.** A nonzero significand that converts to zero (`"1e-400"`, `"-1e-400"`) is null with the reason "value is too small to represent (a nonzero number that converts to zero)". The same holds when a positive duration becomes 0 in the conversion from microseconds (`"1e-320"`). A written zero (`"0"`, `"0.0"`, `"-0"`, `"0e5"`) stays 0.
- **Negative physical quantities are not measurements.** A negative `urine.volume`, `urine.flow.avg`, `urine.flow.max`, `urine.osmolality.max-estimate`, or any negative duration is null with the reason "value is negative", and is excluded from every total.
- **count:** a trimmed string of digits that is a safe integer. This one rule applies to the count series, to `numberOfEvacuations` and `totalTpWads` in the `bathroomHabits` object, and to both Bristol series (`bss`, `user-input.bss`). A JSON number in any of these places is a wire-type violation and is null, so it can never displace a valid string from a lower-priority source.
- **micros:** `active-time.*` is microseconds; divide by 1e6 for seconds. **seconds:** `bathroom-habits.*-s`, `bathroomHabits.*S` and `poo.time-to-first-evacuation`. The duration fields of the `bathroomHabits` object are documented as JSON numbers; a finite non-negative number or a valid decimal string is accepted there.
- **Timing source precedence:** the `bathroomHabits` object, then the matching `bathroom-habits.*` series. The first source with a VALID value wins; the winner is recorded in `MetricValue.src`. `poo.time-to-first-evacuation` is not a fallback for the time to first movement: on the real account it equals `bathroomHabits.timeToFirstEvacuationS` in only about 20% of the visits that carry both, so it measures something else. Its rows stay in `rawSeries`.
- When a series repeats within a session, the row with the latest (timestamp, index) wins. The per-void series are the exception: they are matched to the voids one-to-one by rank (see "Voids"), and the dwell ratio sums the voids' `active-time.pee` values (see `toilet.dwell.ratio`). `urine.color.avg` is a within-void series of samples, summarised per void (see "Voids").
- **text:** `user-input.stool-features`, `user-input.symptoms` and `user-input.poo-size`. The API sends these as JSON array strings, usually `'[]'`. A row whose trimmed value is a JSON array gives its non-blank string elements, trimmed, and any other non-null element as JSON text, so `'[]'` gives no entry. A blank row gives no entry. Any other row (a JSON object, free text, malformed JSON) is kept as one raw entry. The raw row is always kept in `rawSeries`.
- **Colour:** `#rrggbb`, `rrggbb` and `#rgb` in any case, output lowercase `#rrggbb`. A bare three-character value without `#` (`bad`, `123`) is not a colour and is null.
- **Categoricals:** lowercase and trim. `small|medium|large` and `sinking|floating|mixed`, plus the variants `s|sm`, `m|med`, `l|lg`, `sink|sinks`, `float|floats`, `mix`. Unknown is null. The lookup tables are Maps, so a token such as `constructor` or `__proto__` is simply unknown.

### Vendor scores

Scores are validated once, in normalisation, against their documented ranges:

| score | accepted |
|---|---|
| `scores.gutHealthScore` | a finite number, 0 to 100 |
| `scores.bathroomHabitsScore` | a finite number, 1 to 4 |
| `scores.bristolStoolScale` | a whole number, 1 to 7 |
| `scores.hydrationScore` | any finite number (the scale is undocumented) |

`DerivedSession.scores` (the score card) holds the validated value, or null when the wire value was not a number or was out of range; a key the API did not send stays absent. The matching score metric carries the same value, or null with the reason (for example "scores.gutHealthScore is outside the documented range 0 to 100"). No consumer can therefore show 8 on a 1 to 7 scale: the raw wire value is not stored.

### Bristol type

- The chosen type is the validated `scores.bristolStoolScale`, else the latest `user-input.bss` row, else the latest `bss` row. A numeric Bristol type is accepted on the numeric score field only; the two series follow the count rule (a string of digits, 1 to 7). An invalid higher-priority source is skipped, never used.
- `bristolSource` follows the rules on `StoolRecord` in `src/contracts/derived.ts`: it names the input that supplied the chosen type, read from the winning source itself and never inferred by matching values (`score` for `scores.bristolStoolScale`, `user` for `user-input.bss`, `device` for `bss`, null when there is no type). A type from `user-input.bss` is an entry the user made in the app: it is measured in the sense of reported by the API, and the UI titles it "Entered by you in the app".

### Stool presence (one rule)

A session **counts as a stool session** when it is flagged `hasStool`, or has a Bristol type, or carries positive stool-specific evidence: a valid `poo.volume`, `poo.diameter` or `poo.buoyancy` class. Timing rows, wad counts, free text and values that fail their parse rule are not evidence. This single rule (`isStoolSession`) is used by `DerivedDay.stoolCount`, `stool.day.session_count`, `stool.lifetime.session_count`, the rolling stool metrics, the trailing histories of the time-to-first z and the wipe index, and the dwell ratio.

The `StoolRecord` is a different thing: per the contract it exists when `hasStool` is true or the session carries positive stool input, so that the raw facts are visible even when the session does not count as a stool. Positive input is a valid Bristol type, a valid `poo.volume`, `poo.diameter` or `poo.buoyancy` class, a non-empty user entry (see the text rule), or a stool timing or count whose value is above 0 (`active-time.poo`, `poo.time-to-first-evacuation`, the timing and evacuation fields of `bathroomHabits` and their `bathroom-habits.*` series). A paper count above 0 (`totalTpWads`) also keeps the record, so the replay keeps the recorded paper events; paper alone never makes the session a stool. **Zero-valued activity, timing or count rows and empty user-input arrays are not stool input:** the API sends `active-time.pee`, `active-time.poo` and `active-time.total` on nearly every device visit, with `'0'` for an activity that did not happen. A record that holds only timing is still not a stool session, and no consumer draws or counts it as one.

### Voids

- Follow the normative VOID CONSTRUCTION rule on `VoidRecord` in `src/contracts/derived.ts` exactly: one record per `urine.volume` row in (timestamp, index) order; with no volume row, exactly one void with a null volume when `hasUrination` is true or the rows carry positive urine evidence: a documented `urine.*` row whose value passes its parse rule (a valid colour, or a number above 0), or an `active-time.pee` row above 0. A zero, empty or invalid row is not evidence of a void, because the API sends `active-time.pee = '0'` on stool-only visits and on visits with neither activity. A combined visit (stool and urination) carries colour and osmolality but no volume, so it still gets its one void. `urine.flow.avg`, `urine.flow.max`, `urine.osmolality.max-estimate` and `active-time.pee` are matched one-to-one by rank only when the counts agree, otherwise the field is null on every void of the session; a row is never shared.
- **Colour is a within-void series.** `urine.color.avg` arrives as up to about 490 `#rrggbb` samples strictly inside the visit, so it is never rank-matched. Its rows are assigned to voids by time: with one void, every row in (`startTime`, `endTime`] (when no row falls inside, every row is used and the provenance says so); with several voids, void k takes the rows in [instant of volume row k, instant of volume row k+1), and the last window runs to `endTime` inclusive. Rows outside every window are ignored and counted. When a volume instant is unparseable or two are equal, the rows cannot be split and the colour is null on every void. Each row is parsed by the colour rule and invalid rows are skipped; the void colour is null only when no valid sample remains ("urine.color.avg: 0 valid of N samples"). A window with no rows is null with "no urine.color.avg rows in this void window".
- **Colour summary.** Each valid sample is converted to CIELAB (D65) and the per-channel median of L*, a* and b* is taken. `VoidRecord.colorHex` is the medoid: the sample nearest that median (CIE76 distance; the earliest sample wins a tie). It is a colour the device reported, so it stays measured. `urine.color.b_star` is the b* of the median itself, computed directly with no hex round trip, so it is derived. Its `src` states how many samples were summarised, how many were valid and how many were outside the window. Every raw row stays in `rawSeries`.
- `VoidRecord.t` is the instant of the void's `urine.volume` row whenever that row has a usable timestamp, including one equal to `startTime`, else null. The real-account probe found the rows at the void **start**, usually at `startTime` itself, so a row at the start is measured timing and is not collapsed into "no timing". A void without a volume row (a combined visit, or a void built from other urine evidence) has a null `t`; consumers place it at the session start and label that placement as modeled.
- **Flow flags.** `flowAvailable` (the pair) requires `qAvg > 0`, `qMax > 0` and `qAvg <= qMax`; it gates the metrics that need the peak (shape factor, peak exit speed, fit eligibility, the residual, the personal fit). `avgFlowAvailable` (the average alone) requires `qAvg > 0` and, when `qMax` is present, `qAvg <= qMax`; it gates the metrics that need only the average (flow time, the intermittency proxy, the mean exit speed). About 18% of real flow voids carry `urine.flow.avg` without `urine.flow.max`: their average stays measured and usable, and the peak-dependent metrics say "urine.flow.max not present" rather than calling the average unusable. `flowAvailable` implies `avgFlowAvailable`.
- **No volume or flow when stool is present.** The device reports `urine.volume` and `urine.flow.*` only on pee-only visits, never when the visit also has stool (real-account probe). A void in a session flagged `hasStool` that has no volume row therefore gets the reason "urine.volume not present: the device does not report volume when stool is present". This is systematic device behaviour, not a failed measurement.

### Session fields

- `durationS` is end minus start in seconds: the exact difference of the two timestamps at full precision, rounded once (see "Elapsed time"). It is **null** when `endTime` is missing, unparseable or before `startTime`; it is never 0 for an unknown duration (an end equal to the start is a true 0). `end` then repeats `start`. An end that is later than the start by less than the smallest representable number of seconds is null as well, with the reason "the elapsed time is too small to represent (a nonzero duration that converts to zero)": like every underflow, it is not a measured zero.
- Local day and hour use `Settings.timezone` through `Intl.DateTimeFormat`, so DST comes from the platform time zone database, never from fixed offsets. A session belongs to the local day of its start.
- `night` is true when the start instant lies inside a **sleep interval**. This is THE sleep-membership rule (`src/derive/sleep.ts`, `isInSleepWindow`); the coverage predicate is built from the same rule (see "Coverage and away"), so the two never disagree about an instant.
  - A sleep interval is the half-open range of instants `[sleep start, sleep end)`: the end is exclusive. With a window ending 08:10, a session at exactly 08:10:00 is not night and one at 08:09:59.999 is.
  - Each boundary is a wall-clock time and resolves to one instant: a time that occurs once is that instant; a time inside a spring-forward gap is the clock change itself; a time that occurs twice (fall-back) is its EARLIER occurrence for a sleep start and its LATER occurrence for a sleep end, so the repeated hour counts as sleep.
  - On every ordinary day this is the same as "the local minute of the day (`60 * hour + minute`) lies in `[sleep start, sleep end)`, wrapping past midnight". It differs only inside a repeated hour, where the wall-clock reading alone cannot say which side of a boundary an instant is on. In America/New_York on 2026-11-01 with sleep 23:00 to 01:30, the sleep ends at the second 01:30 (06:30Z): a session at 05:45Z, which the wall clock shows as 01:45 (first pass), is night, and one at 06:45Z, also shown as 01:45, is not.
  - A window whose start and end are equal has no length: nothing is night.
- `lateUpdate` is `updated > created + 1 h`, strictly, decided on the exact difference of the two timestamps.
- Invalid settings fall back to `DEFAULT_SETTINGS` field by field: an unknown time zone, a malformed sleep window, and a `bodyMassKg` or `dropHeightCm` that is not finite and greater than 0. `dataset.settings` never carries NaN, Infinity, zero or a negative size.

### Which sessions enter the dataset

1. Among records with the same id, the one with the greatest `updated` wins (full precision; an unparseable `updated` is oldest; equal instants are decided by canonical JSON, so the input order never matters). Only the winner is considered: its `deletedAt`, when set, suppresses the id even if an older live version exists.
2. Ids listed in `excludedSessionIds` are dropped.
3. A session whose `startTime` is unparseable, or outside `[2015-01-01, generatedAt + 2 days]`, is dropped and counted in `coverage.sessionsDropped` as `unparseableStart` or `implausibleStart` (one count per id). The field is omitted when nothing was dropped. Excluded and deleted ids are not counted.

Every null `MetricValue` carries a `reason`. `lo` and `hi` always come as a pair with `lo <= hi`. `derived.json` contains no NaN or Infinity: a computation that produces one yields null with a reason.

## Void scope (`VoidRecord.metrics`)

| id | kind | unit | trend | formula | guard |
|---|---|---|---|---|---|
| `urine.volume` | measured | mL | yes | `urine.volume` | present and valid |
| `urine.flow.avg` | measured | mL/s | no | `urine.flow.avg` | present and valid |
| `urine.flow.max` | measured | mL/s | no | `urine.flow.max` | present and valid. Raw peak flow is not trended because it depends on volume |
| `urine.active_time` | measured | s | yes | `active-time.pee` / 1e6 | present and valid |
| `urine.osmolality` | measured | mosm/kg | yes | `urine.osmolality.max-estimate` | present and valid. Optical estimate, within-person trend only |
| `urine.color.b_star` | derived | 1 | yes | each valid `urine.color.avg` sample in the void window: hex to sRGB to linear to XYZ (D65) to CIELAB; per-channel median; take b* of the median | at least one valid colour sample in the void window |
| `urine.flow.time` | derived | s | yes | $T_Q = V / Q_{avg}$ | average flow available (`avgFlowAvailable`; the peak is not needed), V > 0, and a quotient that is a finite number greater than 0 |
| `urine.flow.shape_factor` | derived | 1 | yes | $S = Q_{avg} / Q_{max}$ | flow available (`flowAvailable`, average and peak) and $0 < S \le 1$; otherwise null with reason |
| `urine.flow.intermittency` | derived | 1 | yes | $1 - T_Q / T_{active}$, clipped to 0 when $T_{active} < T_Q \le 1.05\,T_{active}$ | flow time and active time available, active time > 0; null ("flow time exceeds active time") when $T_Q > 1.05\,T_{active}$ |
| `urine.flow.fit_eligible` | derived | 1 | no | 1 when `flowAvailable` (average and peak) and V >= 150 mL, else 0 | always |
| `urine.flow.qmax_residual_z` | derived | 1 | yes | $(\sqrt{Q_{max}} - (b_1\sqrt{V} + b_0)) / s$ from the personal fit | fit exists, residual SD > 0 (see the residual floor under "Dataset level"), and the void is eligible |
| `urine.exit_velocity.peak` | modeled | m/s | no | $Q_{max} / A_{eff}$, band over `URETHRA_ALPHA` | flow available (`flowAvailable`, average and peak) |
| `urine.exit_velocity.mean` | modeled | m/s | no | $Q_{avg} / A_{eff}$, band over `URETHRA_ALPHA` | average flow available (`avgFlowAvailable`; the peak is not needed) |

Notes:

- **`urine.flow.intermittency` is an intermittency proxy**, and the registry labels it so. It is the share of the detected urination time that the flow time does not account for. It is computed from three summary numbers, not from a flow curve, so it does not count interruptions. A flow time up to 5% longer than the detected time is within the timing tolerance of the inputs and is clipped to 0; a 0 therefore means "no pause time detectable", not a proven continuous stream. On the one real account checked so far, a continuous void reads about 0.09 (flow time is about 0.91 of active time), because the device's onset and tail detection adds that overhead; values near 0.09 are not pauses, and trends and baselines of this metric include that overhead. The replay subtracts the same expected overhead before it draws a pause.
- The 5% boundary is tested on the durations, $T_Q \le 1.05\,T_{active}$, with a relative floating-point tolerance of 1e-12 of the larger operand (scale-aware: it means the same at 0.2 s and at 2000 s). The subtraction $1 - T_Q / T_{active}$ is not used for the test, because it turns an exact 5% overrun into -0.050000000000000044. V = 210 mL, Qavg = 10 mL/s and 20 s of active time give a flow time of 21 s and an intermittency of 0.
- **The flow time is validated once, where it is computed.** $V / Q_{avg}$ can overflow (V = 1e308 mL at 1e-10 mL/s) or convert to zero. Either way there is no flow time: `urine.flow.time` is null with the reason "flow time is too large to represent (volume / average flow is not a finite number)" or "flow time is too small to represent (a nonzero volume / average flow that converts to zero)", and `urine.flow.intermittency` is null with the same reason. A non-finite intermediate never reaches a comparison or a clamp, where it would turn into a plausible 0. A shape factor whose quotient converts to zero is null for the same reason.
- `urine.flow.qmax_residual_z`: when the fit passes through every point as far as the arithmetic can tell (residual SD at or below the residual floor, see "Dataset level"), the residual SD is stored as 0 and every z is null with the reason "personal fit residual SD is zero". The fit itself stays valid.

Citations: Abrams et al. 2002, The standardisation of terminology of lower urinary tract function (International Continence Society), Neurourol Urodyn, doi:10.1002/nau.10052 (flow time: the time over which measurable flow occurs; average flow rate: voided volume divided by flow time). Adapted from Bray et al. 2016, Int J Urol, doi:10.1111/iju.13099 (personal fit, see "Dataset level"). Yang et al. 2014, PNAS, doi:10.1073/pnas.1402289111 (exit area).

## Session scope (`DerivedSession.metrics`)

| id | kind | unit | trend | formula | guard |
|---|---|---|---|---|---|
| `session.duration` | measured | s | yes | `totalSessionS` (value kind measured, `src` the vendor field), else end minus start (value `kind: 'derived'`, `src: 'endTime-startTime'`) | the vendor total, or a usable end time; otherwise null (unknown, never 0) |
| `throne.gut_health.score` | measured | 1 | yes | `scores.gutHealthScore` | present, a number, within 0 to 100 |
| `throne.hydration.score` | measured | 1 | yes | `scores.hydrationScore` | present and a finite number |
| `throne.bathroom_habits.score` | measured | 1 | yes | `scores.bathroomHabitsScore` | present, a number, within 1 to 4 |
| `stool.bristol` | measured | {type} | yes | chosen Bristol type | a source with a whole type 1 to 7 |
| `stool.buoyancy` | measured | {class} | no | string | present and recognised |
| `stool.diameter.class` | measured | {class} | no | string | present and recognised |
| `stool.volume.class` | measured | {class} | no | string | present and recognised |
| `stool.time_to_first` | measured | s | yes | time to first evacuation | present and valid |
| `stool.active_evacuation_time` | measured | s | yes | first to last movement | present and valid |
| `stool.wrap_up_time` | measured | s | yes | last movement to end | present and valid |
| `stool.evacuations` | measured | {evacuation} | yes | number of evacuations | present and a count string |
| `stool.tp_wads` | measured | {wad} | yes | toilet paper uses | present and a count string |
| `stool.active_time` | measured | s | yes | `active-time.poo` / 1e6 | present and valid, and the session is a stool session (`isStoolSession`); otherwise null with the reason "no stool in this session", since the device sends `active-time.poo = '0'` on visits without stool |
| `toilet.dwell.ratio` | derived | 1 | yes | $1 - T_{active} / T_{total}$, clamped to [0, 1] | see below |
| `stool.time_to_first.z` | derived | 1 | no | robust z vs the trailing 28 days of own stool sessions: $(x - \tilde{x}) / (1.4826 \cdot MAD)$ | at least 8 prior values and MAD > 0 |
| `stool.wipe.index` | derived | {wad} | yes | wads minus the trailing 90-day median for the same Bristol group (1-2, 3-4, 5, 6-7) | at least 5 prior sessions in the group |
| `stool.mass.band` | modeled | g | no | `v` = volume class string, `lo`/`hi` from `STOOL_MASS_G` | volume class present |
| `stool.extrusion_speed` | modeled | cm/s | no | `EXTRUSION_SPEED_CM_S[bristol]` with band. For Bristol 6 and 7 the value is null with the reason "not modeled for loose stool (Bristol 6 to 7)" | Bristol present and not 6 or 7 |
| `stool.length` | modeled | cm | no | $L = 4V / (\pi D^2)$ with V = mass mid / density (by buoyancy, mixed when unknown), D = diameter mid; band from the mass band. For Bristol 6 and 7 the value is null with the reason "not modeled for loose stool (Bristol 6 to 7)"; without a Bristol type it is null with the reason "not modeled without a Bristol type (needs type 1 to 5)" | volume and diameter class present and a known Bristol type 1 to 5 (loose stool has no length; an unclassified stool is not modeled) |

Notes:

- **`toilet.dwell.ratio`.** $T_{total}$ is the session duration (vendor total, else end minus start) and must be greater than 0. $T_{active}$ is `active-time.total` when that value is valid. Otherwise it is the sum of the active times of the voids plus `active-time.poo`, and it exists only when EVERY activity known to have occurred has a valid active time:
  - urination occurred when `hasUrination` is true or the session has a void. Every void then needs its own valid `active-time.pee` row, which is exactly the case in which the rows match the voids one-to-one by rank (see "Voids"), so the urination part is the sum of the voids' `urine.active_time` values:
    - every row must be valid. A sum that would skip an invalid row is incomplete and therefore unavailable ("1 of 2 active-time.pee rows are not valid, so their sum is incomplete");
    - the number of rows must equal the number of voids. With fewer rows the active time of a void is unknown and would count as zero ("1 active-time.pee rows for 2 voids: the active time of 1 of the voids is unknown, so the sum is incomplete"); with more rows the rows cannot be matched ("3 active-time.pee rows for 2 voids: ambiguous, not matched"). In both cases each void's own `urine.active_time` is null as well ("1 active-time.pee rows for 2 voids: ambiguous, not matched"). A 120 s visit with volumes of 100 and 150 mL and one 20 s row has no dwell ratio; the old behaviour (0.8333) counted the second void's time as zero;
  - a stool occurred by the stool-presence rule; it then needs a valid `active-time.poo`;
  - zero is used only for an activity that did not occur and has no row. A row that exists but is invalid makes the ratio unavailable.
  A 100 s visit with urine and stool, 20 s of urination and no stool active time has no dwell ratio; the old behaviour (0.8) counted the missing stool time as zero. An active time at or above the session duration clamps to 0 without forming a quotient; a non-finite active time or duration gives null, never a clamped 0.
- `stool.time_to_first.z` and `stool.wipe.index` compare a session with **prior** stool sessions: sessions earlier in the (start, id) order whose start lies within the trailing 28 (or 90) elapsed days. Two sessions with the same start instant are ordered by id, so the second sees the first.
- `stool.bristol` is an ordinal category. A daily median of types can fall between two types (3.5) and is not itself a type. Over MCP, `get_daily` returns counts per type and lists every day in the range: `n` 0 means sessions were recorded but no stool with a type; a day in an observed gap has `n` and counts null, `inGap` true and a reason. The period summary reports `gapDays`. OTLP exports it as per-day counts per type (`otm.stool.day.bristol.session_count`), never as a gauge.

Citations: Yang et al. 2017, Soft Matter, doi:10.1039/C6SM02795D (about 2 cm/s at Bristol 3 to 4; the speeds for the other types are a heuristic scaling of that value, a project assumption); Rose et al. 2015 (mass anchors: about 116 g per motion. The class edges of `STOOL_MASS_G` are project assumptions, because Throne's are unpublished); Levitt and Duane 1972 (buoyancy).

## Day scope (`DerivedDay.metrics`)

Rolling metrics use the stool sessions of the trailing 28 local days ending on that day (inclusive).

| id | kind | unit | trend | formula | guard |
|---|---|---|---|---|---|
| `toilet.day.session_count` | derived | {session} | yes | sessions that day | not inside an observed gap |
| `toilet.day.seated_time` | derived | s | yes | sum of `session.duration` | not inside an observed gap; every session of the day has a known duration; a single day without sessions is 0 |
| `urine.day.volume` | derived | mL | yes | sum of void volumes (device-captured) | not inside an observed gap; `coverageOk` and every void of the day has a volume |
| `urine.day.void_count` | derived | {void} | yes | voids that day | not inside an observed gap; `coverageOk` |
| `urine.day.max_void` | derived | mL | yes | max void volume, among voids with a volume | at least 1 void with volume |
| `urine.day.median_void` | derived | mL | yes | median void volume, among voids with a volume | at least 1 void with volume |
| `urine.day.night_void_count` | derived | {void} | yes | voids of sessions with `night` true (the sleep-membership rule) | not inside an observed gap; `coverageOk` |
| `urine.day.median_interval` | derived | h | yes | median gap between consecutive voids that day, each gap an exact elapsed time at full precision | at least 3 voids |
| `urine.day.osmolality.median` | derived | mosm/kg | yes | median over voids. Unit as delivered (believed mOsm/kg, unverified), as for the per-void `urine.osmolality`; over MCP both carry `unitVerified: false` and the same `unitNote` | at least 1 value |
| `urine.day.color.b_star.median` | derived | 1 | yes | median over voids of the per-void b* (each itself the b* of the CIELAB median of that void's samples) | at least 1 value |
| `urine.day.qmax_at_300` | derived | mL/s | yes | personal fit (same method as `qmaxFit`) over eligible voids in the trailing 90 local days ending on this day inclusive, evaluated at 300 mL: the square-root-scale fit squared back to mL/s (near the median peak flow at 300 mL, not the mean), with the 95% confidence interval of the square-root-scale fitted value, both ends squared, in `lo`/`hi` | the guards of the personal fit, see "Dataset level" |
| `stool.day.session_count` | derived | {session} | yes | stool sessions that day (stool-presence rule) | not inside an observed gap |
| `stool.rolling.bristol_entropy` | derived | bit | yes | Shannon entropy of the Bristol types of the classified stools | at least 10 classified stools in the window |
| `stool.rolling.share_hard` | derived | 1 | yes | stools of type 1 or 2 divided by the number of classified stools | at least 10 classified stools in the window |
| `stool.rolling.share_loose` | derived | 1 | yes | stools of type 6 or 7 divided by the number of classified stools | at least 10 classified stools in the window |
| `stool.rolling.interval_cv` | derived | 1 | yes | sample SD / mean of gaps between consecutive stool sessions | at least 8 gaps; gaps spanning an `inGap` run are dropped |
| `stool.rolling.hour_entropy` | derived | bit | yes | Shannon entropy of the 24-bin local hour histogram | at least 10 stool sessions in the window (classified or not) |
| `stool.rolling.floater_rate` | derived | 1 | yes | stools floating or mixed divided by the number of stools with a buoyancy class | at least 10 stools with a buoyancy class |

Notes:

- **Day totals are exact sums.** `urine.day.volume` and `toilet.day.seated_time` add their terms exactly and round once (see "Numerical rules"). A total beyond the largest number, or one that is not zero but converts to zero, is null with a reason.
- **Day totals are complete or absent.** `urine.day.volume` is null when any void of the day lacks a volume, and the reason is split by cause: "k of m voids are in sessions with stool (the device reports no volume there)" for voids in sessions flagged `hasStool` (systematic device behaviour: the device reports no volume when stool is present), and "n of m voids have no volume" for any other void whose volume is missing, invalid or negative. Both parts appear, joined by "; ", when both causes occur. A lower bound, if wanted, belongs under a new metric id, never under `urine.day.volume`. `toilet.day.seated_time` is null with the reason "n of m sessions have no known duration" when any session of the day has a null `session.duration`. A partial sum is never presented as the day total. A single empty day (not part of an observed gap) has a seated time, session count and stool count of 0, which are true zeros. Temporal coverage (`coverageOk`) is an independent flag: a covered day can still lack a volume total.
- **Observed gaps are not zeros.** On a day with `inGap` true (no sessions, inside a run of 2 or more empty days) every day total and count (`toilet.day.session_count`, `toilet.day.seated_time`, `urine.day.volume`, `urine.day.void_count`, `urine.day.night_void_count`, `stool.day.session_count`) is null with the reason "no sessions recorded (observed gap)": no recorded device use is not the same as zero use, so trends draw nothing there rather than a zero. Days that have sessions keep their true zeros (a day with sessions and no stool has a `stool.day.session_count` of 0). `DerivedDay.sessionCount`, `voidCount` and `stoolCount` stay plain counts of what was recorded.
- **Classified stools.** A classified stool is a stool session with a Bristol type. The three rolling Bristol metrics require ten classified stools in the window, and the denominator of the shares and of the entropy is the number of classified stools: an unclassified stool counts neither toward the minimum nor in the denominator. Ten stools of which nine are type 2 and one is unclassified give null, with the reason "fewer than 10 classified stools (stools with a Bristol type) in 28 days (n=9 of 10 stools)". `stool.rolling.floater_rate` works the same way on stools with a buoyancy class. `stool.rolling.hour_entropy` and `stool.rolling.interval_cv` use every stool session.

No clinical names anywhere: these are descriptive shares and counts.

### Coverage and away

- `inGap`: the day has no sessions and belongs to a run of 2 or more consecutive empty days. It is an observed gap, never called travel or an anomaly.
- A session, and each of its voids, belongs to the local day of the session start.
- `coverageOk` is an exact predicate in two independent parts:
  1. **Count.** At least 3 voids are assigned to the local day.
  2. **Gaps.** Every gap in the sequence [awake start, each void instant inside the awake interval in order, awake end] is 6 hours or less (exactly 6 hours passes). This part looks at void instants across the **whole awake interval**, whichever local day those voids are assigned to.
- **The gaps are measured on the instants at full wire precision**, not on the millisecond strings the dataset emits: the instant of a void is that of its `urine.volume` row, else the session start, with every digit the wire carried. A first void at 13:00:00.000100 after waking at 07:00 leaves a gap of 6 h and 100 microseconds, so the day is not covered, although the emitted start reads 13:00:00.000.
- The **awake interval** of a day runs from the sleep-window end on that day to the next sleep-window start: the same day when the window wraps midnight (23:00 to 07:00), otherwise the next day. For a daytime sleeper (sleep 10:00 to 12:00) the interval of Jan 1 runs from 12:00 on Jan 1 to 10:00 on Jan 2, so voids at 04:00 and 09:00 on Jan 2 count for the gap test of Jan 1, while the minimum of 3 still needs three voids assigned to Jan 1.
- **One rule for night and for coverage.** The awake interval is the time between two sleep intervals, built from the same two boundary functions as the `night` flag (`src/derive/sleep.ts`). It is the half-open range `[awake start, awake end)`: an instant is inside it exactly when the `night` rule says it is not night. The boundaries:
  - a boundary that exists once is that instant;
  - a boundary inside a spring-forward gap resolves to the clock change itself. In America/New_York on 2026-03-08 with sleep 23:00 to 02:30, the awake interval starts at 03:00 EDT (07:00Z), the first instant after 01:59:59 EST; it is not shifted to 03:30. Voids at 09:15, 15:00 and 21:00 therefore leave a first gap of 6 h 15 min and the day is not covered;
  - a sleep end that occurs twice (fall-back) is its later occurrence, and a sleep start that occurs twice is its earlier one: the repeated hour counts as sleep, for the `night` flag as well. In America/New_York on 2026-11-01 with sleep 23:00 to 01:30 the awake interval starts at 06:30Z; a void at 05:45Z (the first 01:45) is a night void, and with further voids at 11:30Z, 17:00Z, 22:30Z and 03:00Z the day is covered and reports 1 night void.
- Gaps are measured in elapsed time, so a 23-hour or 25-hour local day is handled by the instants themselves.
- The final day in the dataset is never `coverageOk` (it may be incomplete).
- **`coverageOk` is a temporal check only.** It says that enough voids were recorded across the awake interval; it says nothing about whether every field of the day is present. A day that passes can still lack a volume total ("1 of 7 voids is in a session with stool (the device reports no volume there)" on a covered day of the demo). Surfaces therefore call such a day one that "meets coverage" or "passes the coverage check", never "complete", and report a missing field total with its own reason.

## Dataset level

- **Baselines.** For every trendable metric there is one value per local day, and for each day in `days` a rolling window of the 28 local days BEFORE that day (the day itself excluded). `n` is the number of days in the window that have a value; `median` and `mad` (unscaled) are null when `n < 7`. `value` is the day's own value.
  - For a day-scope metric the daily value is the metric itself.
  - **For a void-scope or session-scope metric the daily value is the DAILY MEDIAN of that day's observations.** A daily median is arithmetic on measurements, so the series is **derived** even when the single observation is measured, and with an even number of observations it can be a value no observation has (two Bristol types 4 and 3 give 3.5). `BaselinePoint` has no field for a kind, so the marker is carried in two places: every affected registry entry ends its description with "Trends and baselines use the daily median of this value, which is derived ...", and `baselineSeriesInfo(def)` (exported from `src/derive/index.ts`) returns `{ aggregate: 'daily-median', kind: 'derived', label: 'daily median of <label>' }`. Consumers name such a series "daily median of ..., derived" and keep the kind measured for the individual observations only.
  - Ordinal metrics (the Bristol type) must not be drawn with a continuous median plus or minus MAD band; show the range of types or the distribution.
  - **A modeled value is never trended, whichever way it became modeled.** The kind that applies to one value is its own `kind` when it carries one, else the kind of its registry entry, and a kind outside the three contract values counts as modeled (`effectiveKind`). A value whose effective kind is modeled contributes nothing to a daily value, a daily median, a baseline window or a join with context data, exactly like a value of a registry-modeled metric (`trendValueOf`, exported from `src/derive/index.ts` for every consumer that builds a trend). A registry-modeled metric gets no baseline series at all.
- **`qmaxFit` (personal fit).** Ordinary least squares of $\sqrt{Q_{max}}$ on $\sqrt{V}$ with a free intercept, over all eligible voids (`flowAvailable` and V >= 150 mL). `qmaxAt300.v` is $(b_1\sqrt{300} + b_0)^2$: the fit on the square-root scale squared back to mL/s, so it estimates the median peak flow at 300 mL, not the mean of the peak flows in mL/s. Its band is the 95% confidence interval of the square-root-scale fitted value (not a prediction interval), with both endpoints squared: $\hat{y} \pm t_{0.975,\,n-2} \cdot s \cdot \sqrt{1/n + (x_0 - \bar{x})^2 / S_{xx}}$ on the square-root scale, endpoints squared (the lower endpoint floored at 0 before squaring). Its kind is derived, the kind of `urine.day.qmax_at_300`.
  - The fit is **adapted from** Bray et al. 2016, not their method. The paper adds an observation at the origin (0, 0) when it estimates the coefficients; this fit uses measured voids only and leaves the intercept free. The 150 mL cutoff is this project's eligibility rule. For 21 voids of 25 mL/s at 200, 210, ..., 400 mL this fit gives 25 mL/s at 300 mL; the same regression with an origin observation gives about 24.79 mL/s.
  - Guards, each with its own reason:
    1. at least 21 eligible voids: "fewer than 21 eligible voids (n=...)";
    2. finite, non-negative inputs, and finite sums and coefficients ("fit produced non-finite coefficients"): an overflowing sum of squares must not turn into a slope of 0;
    3. **minimum volume spread for a resolvable fit:** the population standard deviation of $\sqrt{V}$ must exceed 1e-6 of its mean. Otherwise "no variance in sqrt(volume): every eligible void has the same volume", or "the volume spread of the eligible voids is too small to resolve a slope (relative spread of sqrt(V) not above 1e-6)". Volumes of 299.99990 to 300.00010 mL are refused: the slope would be a ratio of rounding errors;
    4. 300 mL inside the observed volume range: "300 mL is outside the observed volume range (...)". The fit exists, `qmaxAt300.v` is null;
    5. **positive fitted response at 300 mL:** $b_1\sqrt{300} + b_0$ must be greater than 0. Otherwise `qmaxAt300.v` is null with the reason "the fitted sqrt(Qmax) at 300 mL is not positive (b1*sqrt(V)+b0 <= 0), so its square would not be a peak flow". The model is linear in $\sqrt{Q_{max}}$; squaring a negative fitted value would produce a plausible-looking positive number.
  - **Residual floor.** The residual SD $s$ is stored as 0 only when it cannot be told apart from rounding: when it is at or below $4\,\varepsilon\,m$, where $\varepsilon = 2^{-52}$ and $m$ is the largest $|\sqrt{Q_{max}}| + |b_1\sqrt{V}| + |b_0|$ among the fitted voids (the terms a residual is made of). The sums of the fit are compensated and the residuals are taken about the means, so the rounding noise of a fit through points that lie exactly on a line stays below $\varepsilon\,m$ whatever the number of voids (tested from 21 to 6000 voids at several scales). The floor scales with the data, so the same fit in other units makes the same decision, and it is a few parts in $10^{15}$ of the response: peaks alternating between 25 and 25.00000001 mL/s (or between 1e-18 and 4e-18) keep their residual SD and a band with a width, and so do differences in the 14th significant digit. With $s = 0$ the band has no width and no residual z is produced.
- **`lateUpdate` and `epochs`.** `lateUpdate` is the heuristic `updated > created + 1 h`. Sessions with `lateUpdate` true are grouped by the local day of `updated`; an `UpdateEpoch` is emitted when 3 or more share a day. It is described as "records updated late (possible score recompute)", never as a confirmed recompute.
- **`coverage.flowCoverage`:** share of voids with `flowAvailable` (average and peak). **`coverage.avgFlowCoverage`:** share of voids with `avgFlowAvailable` (a usable average, with or without a peak); always at least `flowCoverage`. Both are null when there are no voids. **`coverage.sessionsDropped`:** see "Which sessions enter the dataset".

### Lifetime (`DerivedDataset.lifetime`)

| id | kind | unit | formula | guard |
|---|---|---|---|---|
| `urine.lifetime.volume` | derived | L | (sum of the void volumes) / 1000, over the voids that have a volume. Label "Total captured void volume" | the total is representable (see below) |
| `urine.lifetime.void_count` | derived | {void} | count of voids | always |
| `stool.lifetime.session_count` | derived | {session} | count of stool sessions (stool-presence rule) | always |
| `stool.lifetime.tp_wads` | derived | {wad} | sum of `stool.tp_wads` over every session that has a count | the sum is an exactly representable integer |
| `toilet.lifetime.seated_time` | derived | h | (sum of `session.duration`) / 3600 | every session has a known duration |
| `stool.lifetime.length` | modeled | m | (sum of `stool.length` mid) / 100, band from the sums of lo and hi; covers only stool sessions with a known Bristol type 1 to 5 and a volume and diameter class (loose and unclassified stool contribute nothing). Labelled as a joke statistic | at least 1 session with a modeled stool length |

Notes:

- `toilet.lifetime.seated_time` is null with the reason "n of m sessions have no known duration" when any session has a null `session.duration`.
- **Subtotals are labelled.** A lifetime total built from incomplete inputs is a subtotal: its `src` says how many inputs contributed, and every consumer shows that text next to the number. `src` is absent when every input contributed.
  - **"k of n" names ONE population and counts each member once**, so k can never exceed n. For the two stool totals the population is the stool sessions under the single stool-presence rule: n is `stool.lifetime.session_count`, and k is the number of those sessions that have the input.
  - `urine.lifetime.volume` is, by definition, a running total of what the device captured, not an estimate of everything voided; its label says "captured". Voids without a volume contribute nothing; when there are any, `src` reads "1250 of 1253 voids have a volume".
  - `stool.lifetime.tp_wads`: the sum covers every recorded paper count, whichever visit carries it. Stool sessions without a count contribute nothing; when there are any, `src` reads "117 of 183 stool sessions have a toilet paper count" (the demo dataset, where about 29% of stool visits carry an all-null `bathroomHabits`, as on the real account). A count on a visit without stool adds to the sum but is not a stool session with a count; when the subtotal text is present and such visits exist, it continues "; the total also includes 1 visit without stool". One stool visit without a count and one visit without stool with 3 wads give a total of 3 with "0 of 1 stool sessions have a toilet paper count; the total also includes 1 visit without stool" (the old text said "1 of 2 stool sessions").
  - `stool.lifetime.length`: stool sessions without a modeled length (no volume or diameter class, loose stool, Bristol 6 to 7, or no Bristol type) contribute nothing; when there are any, `src` reads "154 of 183 stool sessions have a modeled stool length" (the demo dataset).
  - `urine.lifetime.void_count`, `stool.lifetime.session_count` and `toilet.lifetime.seated_time` are never subtotals: the counts see every void and session, and the seated time is null when any duration is unknown.
- `stool.lifetime.tp_wads` is checked after every addition: when the running total leaves the safe-integer range (above 9007199254740991) the value is null with a reason, because the sum could no longer be exact.
- **Totals are exact sums, converted once.** The terms are added exactly in their own unit, and the conversion to the output unit (litres, hours, metres) and the rounding happen once, at the end (see "Numerical rules"). A total that is representable in the output unit is therefore never lost to an overflow of an intermediate sum (two volumes of 1e308 mL total 2e305 L), and no term is lost to an underflow of its own conversion (ten voids of 1e-321 mL total 1e-323 L; each one alone converts to 0 L).
- A total beyond the largest number is null with the reason "the total is not a finite number". A total that is not zero but converts to zero is null with the reason "the total is too small to represent (a nonzero total that converts to zero)": one void of 1e-321 mL has no lifetime volume in litres. A total of nothing is a true 0.

## Numerical rules

- The median of an even count is the midpoint of the two middle values, **correctly rounded** (the exact $(a + b) / 2$, rounded once, ties to even) and never overflowing: $(a + b) / 2$ when both magnitudes are at most half the largest double (the sum cannot overflow, and either the sum or the halving is exact), otherwise $a / 2 + b / 2$ (halving the large operand is exact). `median([-1e308, 1e308])` is 0 and `median([-1, 1 + 2^-52])` is $2^{-53}$; the older form $a + (b - a) / 2$ rounded twice and gave 0 for the second.
- **Sums that are reported as totals are exact.** Every finite double is an integer multiple of $2^{-1074}$, so the terms are added as exact integers (`ExactSum`, `src/derive/exact.ts`), the unit conversion is one exact division, and the result is rounded once to the nearest double (ties to even). This applies to the day totals, the lifetime totals and the sum of the voids' active times. The total is the correctly rounded sum of the stored values, in any order of the terms. Stored values are doubles, so it can differ in the last place from the sum of their decimal spellings: seven volumes written 700, 160.6, 296.4, 116.1, 289.9, 115.8 and 182.1 are stored as the nearest doubles, whose exact sum rounds to 1860.8999999999999, the double just below 1860.9.
- **Underflow and overflow are never a number.** An intermediate or a result that is not finite, or that is not zero but converts to zero, yields null with a reason; it never reaches a comparison, a clamp or a clip, where it would turn into a plausible 0 or 1.
- **Elapsed time** is the exact difference of two instants, rounded once (see "Timestamps").
- MAD is the unscaled median absolute deviation; the factor 1.4826 is applied only where a formula says so.
- The t critical value $t_{0.975,\,df}$ comes from a series expansion (Abramowitz and Stegun 26.7.5). It is within 5e-7 of the exact value at df = 19, the smallest df a fit can have, and closer for larger df (within 1e-11 at df = 525).
- Any computation that produces NaN or Infinity yields null with a reason.

## Dropped on purpose

Liverpool and Siroky nomogram centiles, USG and colour-implied osmolality, a night-time share-of-volume index, symptom-criteria flags, transit-time class, daily stool grams versus population medians, splash height as a tabulated value. Do not add them.
