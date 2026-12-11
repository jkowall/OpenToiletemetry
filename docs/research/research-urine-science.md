# Urine science brief: derived metrics from Throne fields

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

**Provenance:** equations and numbers below were checked in-session unless a row says otherwise. Links marked (m) are DOIs cited from memory and were not opened. Not retrieved: Liverpool Qavg equations and centile SDs (Haylen 1989 is paywalled), Siroky quartic coefficients, and the ICS primary wording of the 150 mL rule.

## Derived metric table

| Metric | Formula | Inputs | Confidence | Source |
|---|---|---|---|---|
| Computed flow time | $T_Q = V/Q_{avg}$ (ICS: Qavg is volume over flow time) | V, Qavg | Established | [ICS GUP 2016](https://doi.org/10.1002/nau.23124) (m) |
| Intermittency proxy | $1 - T_Q/T_{active}$; above 0 implies pauses or straining | V, Qavg, active-time.pee | Heuristic (depends on how Throne defines active time) | same |
| Curve shape factor | $S = Q_{avg}/Q_{max}$. Rectangle or plateau 1.0, sine 0.64, triangle 0.5, spiky below 0.4 | Qmax, Qavg | Heuristic | derived |
| Plateau flag | $Q_{max} - Q_{avg} \le 10$ mL/s flagged 83% of stricture recurrences vs 41% for Qmax ≤ 15 | Qmax, Qavg | Heuristic (post-urethroplasty men only) | [Tam 2016](https://pubmed.ncbi.nlm.nih.gov/26873640/) |
| Liverpool expected Qmax, male | $\sqrt{Q_{max}} = 2.37 + 0.18\sqrt{V} - 0.014\,age$ (300 mL, age 45: 23.6 mL/s) | V, age | Established | [Haylen 1989](https://doi.org/10.1111/j.1464-410X.1989.tb05518.x), quoted in [Bray 2016](https://doi.org/10.1111/iju.13099) |
| Liverpool expected Qmax, female | $\ln Q_{max} = 0.511 + 0.505\ln V$, no age term (200 mL: 24 mL/s) | V | Established | quoted in [Mueller 2014](https://doi.org/10.1002/nau.22625) |
| Siroky nomogram | Quartic in bladder volume (voided plus residual), 80 men | needs residual volume | Not usable (no residual from a toilet) | [Gammie & Abrams](https://www.ics.org/Abstracts/Publish/180/000631.pdf) |
| Volume-corrected Qmax | von Garrelts $cQ = Q_{max}/\sqrt{V}$; cube-root variant exists | V, Qmax | Heuristic | secondary citations only |
| Personal Qmax@300 | Fit $\sqrt{Q_{max}} = \beta_1\sqrt{V} + \beta_2$ per person, evaluate at 300 mL; needs at least 21 voids | all voids | Established (home uroflow) | [Bray 2016](https://doi.org/10.1111/iju.13099) |
| Validity flag | V below 150 mL: do not compare Qmax to nomograms | V | Established convention | quoted in Bray 2016 |
| Exit velocity | $v = Q/A_{eff}$, $A_{eff} = \alpha\pi D^2/4$, $\alpha \approx 0.2$ (0.17 per Wheeler), $D = 2.0M^{0.39}$ mm | Q, body mass | Heuristic for men, speculative for women | [Yang 2014](https://doi.org/10.1073/pnas.1402289111) |
| Void duration benchmark | 21 ± 13 s for mammals above 3 kg; $T \sim M^{0.13}$ | active time | Established (fun comparator) | Yang 2014 |
| Jet breakup length | Rayleigh: $\lambda \approx 4.5d$, drops $\approx 1.9d$, $L_b \approx C\,d\sqrt{We}$, $We = \rho v^2 d/\sigma$ | v, d | Heuristic | [Eggers & Villermaux 2008](https://doi.org/10.1088/0034-4885/71/3/036601) (m), [Hurd/Truscott 2013](https://meetings-archive.aps.org/dfd/2013/e9/3) |
| 24 h volume, void count, max and median voided volume | Sums and order statistics per day; ICS prefers "maximum voided volume" over functional capacity | V, timestamps | Established | [ICS 2002](https://doi.org/10.1002/nau.10052) (m) |
| Nocturia count, nocturnal polyuria index | Voids in the main sleep period; NPi = nocturnal volume (incl. first morning void) / 24 h volume, above 0.33 flags polyuria (0.20 in young adults, from memory) | V, timestamps, sleep window | Established | [Hashim 2019](https://doi.org/10.1002/nau.23917) |
| Diuresis rate | $V_i/(t_i - t_{i-1})$ mL/h; above 90 mL/h at night is an alternative polyuria criterion | V, timestamps | Heuristic (off-device voids break it) | Hashim 2019 |
| USG estimate | $USG \approx 1 + U_{osm}/35000$ (multiplier 30000 to 40000) | osmolality | Heuristic | [Imran 2010](https://pmc.ncbi.nlm.nih.gov/articles/PMC6647580) |
| Hydration class | Above 700 to 800 mOsm/kg (USG 1.020 or more) hypohydrated; 500 or less is the adequate-intake target | osmolality | Established cutoffs applied to an optical estimate | [Armstrong 1994](https://doi.org/10.1123/ijsn.4.3.265) (m) |
| Colour to hydration | Hex to sRGB to CIELAB; track b*. $U_{osm} \approx 74.7 + 0.517L^* - 19.87a^* + 19.95b^*$ ($R^2$ 0.74, n = 151) | color hex | Speculative on bowl-diluted colour | [Belasco 2020](https://doi.org/10.3389/fnut.2020.576974), [Feng 2022](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9399725/) |
| Armstrong 1 to 8 score | Nearest chart swatch in Lab, or a monotone map of b* | color hex | Speculative | Armstrong 1994 |
| Solute load | $U_{osm} \times V$ per void, summed per day | osmolality, V | Speculative | [Manz & Wentz 2003](https://doi.org/10.1038/sj.ejcn.1601896) (m) |

## Flow curve reconstruction (label it "reconstructed, not measured")

Constraints: $\int_0^T Q\,dt = V$, $\max Q = Q_{max}$, $T = V/Q_{avg}$. One free parameter remains: peak position $p = t_{peak}/T$. Default to 0.3; the "peak within the first third" rule is textbook, not sourced here.

- **Scaled beta (recommended):** $Q(s) = Q_{max}(s/p)^{kp}\,((1-s)/(1-p))^{k(1-p)}$, with $s = t/T$. Solve $k$ so that $B(kp+1, k(1-p)+1)/(p^{kp}(1-p)^{k(1-p)}) = S$. At $p = 0.3$: k = 0.5, 1, 2, 3, 4, 6 gives S = 0.85, 0.75, 0.63, 0.55, 0.50, 0.42.
- **Power sine (symmetric):** $Q = Q_{max}\sin^n(\pi t/T)$, with $S = \Gamma((n+1)/2)/(\sqrt{\pi}\,\Gamma(n/2+1))$. n = 0.5, 1, 2, 3 gives 0.76, 0.64, 0.50, 0.42.
- **Gamma:** $Q = Q_{max}(t/t_p)^a e^{a(1-t/t_p)}$, with $V = Q_{max}t_p e^a\Gamma(a+1)/a^{a+1}$. The tail is infinite, so truncate.
- **Intermittent:** if active time exceeds $T_Q$, split into lobes with gaps summing to the difference.
- **Physiological alternative:** the VBN micturition model (Valentini, Neurourol Urodyn 2000;19:153, not opened).

## Stream physics numbers (my calculations from Yang's scalings)

- An 80 kg adult gives D ≈ 11 mm, effective diameter ≈ 4.9 mm, area ≈ 19 mm². The Hurd/Truscott urethra model was an 8 × 3 mm slit, which is about the same area.
- Exit speed is 0.5, 1.0 and 1.6 m/s at 10, 20 and 30 mL/s. Re is about 7,000 and We about 120.
- Classical Rayleigh breakup (C = 12 to 19.5) predicts 0.6 to 1.0 m. Press coverage of Hurd reports 15 to 18 cm, so calibrate C to about 3 to 4.
- Wheeler 2012: the meatus is elliptical, the stream forms a chain-like wave about 30 times the minimum exit dimension, and wavelength scales with flow rate. This is the detail that makes the animation look right. [Wheeler 2012](https://doi.org/10.1371/journal.pone.0047133)
- Trajectory is ballistic, with gravity thinning $d(z) = d_0(1 + 2gz/v_0^2)^{-1/4}$.

## Caveats

- **Device coverage:** every diary metric counts only voids on this toilet. Flag gaps (interval above 6 h awake, or implied diuresis below 20 mL/h) as probable missed voids, and report coverage per day.
- **Per-void resolution:** whether a session with several voids yields several `urine.volume` rows is still unknown. Uroflow metrics assume one row per void.
- **Osmolality and colour:** both are optical estimates from a diluted bowl. Treat them as within-person trends, never as lab values. The Belasco coefficients were assembled from a garbled table; verify against the PDF before shipping.
- **Nomograms:** Liverpool covers ages 16 to 64 and volumes 15 to 600 mL. Show centile context, not a diagnosis.

## n-of-1 statistics

- **Baselines:** rolling 14 and 28 day median with MAD; robust $z = 0.6745(x - \tilde{x})/MAD$.
- **Volume confounding:** z-score the residual from the personal $\sqrt{Q_{max}}$ vs $\sqrt{V}$ fit, or compare Qmax within volume bins (150 to 250, 250 to 400, above 400 mL). Never trend raw Qmax.
- **Change points:** PELT ([Killick 2012](https://doi.org/10.1080/01621459.2012.737745), m) offline; CUSUM or EWMA for alerts.
- **Circadian:** cosinor $y = M + A\cos(2\pi t/24 + \phi)$ on osmolality, diuresis and volume ([Cornelissen 2014](https://doi.org/10.1186/1742-4682-11-16), m). Expect concentrated morning urine ([Perrier 2013](https://doi.org/10.1007/s00421-013-2649-0), m).
- **Recomputed scores:** sessions carry `updated`, so re-fetch and version derived values.