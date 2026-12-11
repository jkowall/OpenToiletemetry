# Red-team review: scientific validity and honesty

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

Nothing was run; this is a review of the briefs and proposals as written.

## Weak metrics: verdicts

| Metric | Problem | Verdict |
|---|---|---|
| Stool mass / mL from S/M/L | Three bins with unpublished edges presented as grams | **Fix:** show the class plus a range band, never a point value |
| Daily output vs 128 g, peak stool flow $\pi D^2U/4$, log length as a metric | Products of two guessed categoricals; at most 9 distinct values | **Drop** as metrics; keep as sim parameters. "Lifetime log metres" survives only as a labeled joke |
| Extrusion velocity, water fraction | Pure lookups of `bss`; trending them is trending Bristol twice. Hu's fits overshoot human volume 2.5x | **Drop** as metrics, sim only |
| Urine exit velocity, breakup length | $Q$ times an assumed anatomy constant; $C$ tuned to press coverage; speculative for women | **Drop** from trends, sim only |
| Reconstructed $Q(t)$ | Two scalars plus an unsourced $p = 0.3$ | **Keep with label**, always drawn as an envelope over $p$, never as a single trace |
| Shape factor, intermittency | Depend on Throne's undocumented Qavg and active-time definitions; intermittency can go negative | **Keep with label** after the probe, else drop |
| Liverpool centiles, Tam plateau flag | Clinic flowmeter norms applied to an unvalidated acoustic estimate; Tam is post-urethroplasty men | **Drop**, including the opt-in toggle |
| Personal Qmax@300, $Q_{max}/\sqrt{V}$ | Bray used a real flowmeter; redundant pair | **Keep one** (personal fit), with fit interval and a volume-coverage guard |
| USG, Belasco osmolality, Armstrong score, solute load | Relabels of one optical signal. Throne's osmolality is itself colour-derived, so this is circular; Belasco coefficients are unverified | **Drop**; keep b* trend, labeled |
| NPi, 24 h volume, diuresis rate, "nocturia" | Clinical terms that need complete capture from one toilet | **Fix:** rename "device-captured", compute only on days passing coverage; drop NPi |
| Rome flags, transit class, "hesitancy", dwell aOR, "methane proxy" | Clinical names or disease associations | **Fix:** keep the descriptive percentages and raw timings, drop names and claims |
| Fragmentation vs 2.1 ± 0.9 | Field semantics unknown; cross-mammal norm | Keep the raw count, **drop** the norm |
| Splash jet height | $K$ unpublished and tuned | Sim gag only, never tabulated |
| Monte Carlo "uncertainty" | Intervals over invented priors look like measurement error | **Fix:** call them assumption-sensitivity bands |
| Robust z on Bristol, PELT, lagged correlations | MAD is often 0 on ordinals; forking paths on about 1k autocorrelated points | **Fix:** ordinal handling; correlations exploratory only |

## (a) Scores (value / feasibility / honesty)

- **mvp-first: 7 / 9 / 7.** Ships fast, excludes nomograms, labels modeled values; still carries gram, USG, and daily-output numerology.
- **science-first: 7 / 5 / 6.** Best registry and guards, but 45 metrics with Monte Carlo intervals over guesses is the most convincing form of false precision.
- **spectacle-first: 8 / 5 / 7.** Leanest metric list and the most viral potential; "Bristol-accurate" and "physically plausible" overclaim, and it is MPM-gated.

## (b) Base and grafts

**Base: mvp-first.** Graft:
- From science-first: the metric registry (kind, guard, citation, generated METHODS.md) and the ghosted ensemble.
- From spectacle-first: the flush-script compiler with golden-frame tests, the Phase 0 MPM spike as a gate, the hosted Bristol slider and drop-height demo, and the timestamp-stripped share card.

## (c) Missed by all three

- **No ground truth.** A jug-and-stopwatch calibration over 15 to 20 voids is the only way to learn the device's bias and repeatability. Without a noise floor, z-scores and change points are uninterpretable.
- **Algorithm drift.** `updated` recomputes and model releases will create artificial change points. Log recompute epochs and annotate the trends.
- **Correlated inputs.** Volume, Qavg, and Qmax come from one acoustic model; hydration score, osmolality, and colour come from one image. Ratios and "agreement" between them are not independent evidence.
- **Missing not at random.** Flow exists only for standing voids; APP_IMAGE and MANUAL sessions differ in kind. Stratify by type and posture.
- **Labels do not survive sharing.** Burn "reconstructed from N scalars" into exported frames, since viral clips lose the HUD.
- **Travel and DST** break the sleep-window and circadian metrics.

## (d) Owner-only questions

1. What share of a day's voids and stools does a single device capture, what share of urination sessions carry flow series (a proxy for standing use), and can sessions from other users be told apart? Field coverage answers this; it decides whether the diary and uroflow features exist.
2. Will you run a private jug calibration, accepting that publishing the results may breach ToS 4.2(g)?
3. Is the project scoped to curiosity plus spectacle, or to a specific question? A specific question would change the metric set and the claims posture.
4. Will you contact Throne (trademark consent, the flow curve), and will public clips ever use your real data?