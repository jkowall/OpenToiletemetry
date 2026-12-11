# Stool/defecation derived-metrics brief (Throne Personal API)

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

Provenance: Hu paper read in full (PDF). Throne science page and press release fetched. Everything else is from abstracts or search summaries unless marked "recalled" (not re-verified this run).

## 1. Defecation hydrodynamics (Yang et al. 2017)
[PDF](https://hu.gatech.edu/wp-content/uploads/2017/05/Hu17-feces.pdf), [DOI](https://doi.org/10.1039/C6SM02795D)

- **Duration:** $T = 12 \pm 7$ s (N=23), fit $T = 15.13M^{-0.09}$ s. This is per continuous extrusion, not per session.
- **Allometric fits (M in kg):** $U = 0.62M^{0.28}$ cm/s, $L_{piece} = 4.65M^{0.25}$ cm, $D = 0.85M^{0.35}$ cm, total $L = 2.1L_{piece}$, mucus $h = 13.75M^{0.27}$ µm, $N_{piece} = 2.1 \pm 0.9$, aspect ratio about 5.
- **At 70 kg (my arithmetic):** U ≈ 2.0 cm/s, T ≈ 10 s, L_piece ≈ 13 cm, D ≈ 3.8 cm, L ≈ 28 cm, h ≈ 43 µm.
- **Caveat:** these fits imply about 310 mL per movement and 0.34 kg/day, roughly 2.5x measured human medians. Use U and T, not the volume.
- **Model:** stool is a rigid plug sliding on shear-thinning mucus. $U = h\,(DP_{min}/4LK_m)^{1/n_m}$, with $P_{min} = 0.64$ kPa, $n_m = 0.25$, $K_m = 5.06$ Pa·s^0.25. Error amplification is 8.7x, so it gives order of magnitude only.
- **Diarrhea (Bristol 6-7):** $T = L\sqrt{2\rho/P_{min}}$ ≈ 0.5 s. Implied exit speed $\sqrt{2P/\rho}$ ≈ 1.1 m/s, or about 3 m/s at $P_{max}$ = 4.7 kPa (my derivation).
- **Constipation (Bristol 1-2):** the no-mucus model diverges to hours. Treat U as 0.2 to 1 cm/s (heuristic).
- **Density:** sinkers about 1.4 g/mL (carnivores), floaters 0.83 ± 0.3 (herbivores).

## 2. Mass, volume, density
- **Daily output:** median 128 g/day wet, 29 g dry, 74.6% water, 1.1 motions/day, so about 116 g per motion ([Rose 2015](https://pmc.ncbi.nlm.nih.gov/articles/PMC4500995)).
- **Per stool:** range 35 to 796 g; maximum individual averages 250 g (men) and 111 g (women). Density 1.06 to 1.09 g/mL; below 1.0 in 10 to 15% of healthy people ([Eawag handbook, secondary](https://www.eawag.ch/fileadmin/Domain1/Abteilungen/sandec/publikationen/EWM/FS_Methods_Book/Ch07.pdf)).
- **Floating is gas, not fat:** every floater sank once its gas was compressed ([Levitt and Duane 1972](https://doi.org/10.1056/NEJM197205042861804)).
- **Water by consistency:** hard 68%, soft-formed 74%, loose 80%, liquid 85% ([PubMed 10711123](https://pubmed.ncbi.nlm.nih.gov/10711123)); Bristol 6-7 near 90% ([PMC7840686](https://pmc.ncbi.nlm.nih.gov/articles/PMC7840686)). No per-type table was found, so interpolate.
- **Proposed S/M/L mapping (speculative; Throne's bin edges are unpublished):**
  - Volume: S 50 g (20 to 80), M 120 g (80 to 180), L 250 g (180 to 400). mL = g / 1.07 for sinkers, g / 0.95 for floaters.
  - Diameter: S under 2 cm, M 2 to 3.5 cm, L over 3.5 cm.

## 3. Bristol relations
- **Transit time:** stool form vs whole-gut transit r = -0.54; change scores r = -0.65 ([Lewis and Heaton 1997](https://pubmed.ncbi.nlm.nih.gov/9299672/)).
- **Bristol below 3** predicts delayed whole-gut transit (sensitivity 85%, specificity 82%). No form-transit correlation in healthy adults, and frequency is a poor surrogate ([Saad 2010](https://www.pubmed.gov/19888202/)).
- **Water:** Bristol vs stool water rho = 0.49 ([Blake 2016](https://pubmed.ncbi.nlm.nih.gov/27492648/)).
- **Rome IV constipation:** two or more of: Bristol 1-2 in over 25% of stools, straining over 25%, incomplete evacuation over 25%, fewer than 3 spontaneous movements per week ([MDCalc](https://www.mdcalc.com/calc/10003/rome-iv-diagnostic-criteria-functional-constipation)). Functional diarrhea is Bristol 6-7 in over 25% (recalled).
- **Normal habits:** morning peak; a regular 24 h cycle in only 40% of men and 33% of women ([Heaton 1992](https://pmc.ncbi.nlm.nih.gov/articles/PMC1379343)). The 3/day to 3/week range is the conventional norm (recalled).

## 4. Derived metrics

| Metric | Formula | Inputs | Confidence | Source |
|---|---|---|---|---|
| Est. mass, volume | S/M/L lookup; V = m/ρ(buoyancy) | poo.volume, poo.buoyancy | Speculative mapping, established anchors | [Rose](https://pmc.ncbi.nlm.nih.gov/articles/PMC4500995) |
| Extrusion velocity | 2 cm/s × Bristol factor (B1-2: 0.1 to 0.5; B3-4: 1; B5: 2; B6-7: ballistic, about 1 m/s) | bss | Established at B3-4, heuristic elsewhere | [Hu](https://doi.org/10.1039/C6SM02795D) |
| Peak flow rate | $Q = \pi D^2U/4$, about 10 to 22 mL/s | poo.diameter, bss | Heuristic | [Hu](https://doi.org/10.1039/C6SM02795D) |
| Mean evacuation rate | V / activeEvacuationTimeS (lower bound, includes pauses) | volume, bathroomHabits | Heuristic | none |
| Est. log length | $L = 4V/\pi D^2$; sanity check L/D ≈ 5 per piece | volume, diameter | Heuristic | [Hu](https://doi.org/10.1039/C6SM02795D) |
| Water fraction | interpolate 65% (B1) to 90% (B7); dry mass = m(1-w) | bss | Established trend, heuristic values | [PubMed 10711123](https://pubmed.ncbi.nlm.nih.gov/10711123) |
| Transit-time class | B<3 slow, B>5 fast | bss, 7-day median | Established in constipated, weak in healthy | [Saad](https://www.pubmed.gov/19888202/) |
| Rome-style flags | % B1-2 and % B6-7 over 25%; under 3 per week | bss, session counts | Established (screening only) | [MDCalc](https://www.mdcalc.com/calc/10003/rome-iv-diagnostic-criteria-functional-constipation) |
| Hesitancy index | timeToFirstEvacuationS vs own baseline (z-score) | bathroomHabits | Heuristic, no seconds threshold | [Sikirov 2003](https://pubmed.ncbi.nlm.nih.gov/12870773/) |
| Fragmentation index | numberOfEvacuations vs mammal norm 2.1 ± 0.9 | bathroomHabits | Heuristic (field semantics unknown) | [Hu](https://doi.org/10.1039/C6SM02795D) |
| Dwell ratio, scroll time | 1 - active/total; flag sessions over 5 min | bathroomHabits | Established association (aOR 1.46, n=125, cross-sectional) | [PLOS One 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC12407481) |
| Regularity | CV of inter-defecation interval; entropy $-\sum p_h\log_2 p_h$ over 24 hourly bins | startTime | Heuristic stats on established rhythm | [Heaton](https://pmc.ncbi.nlm.nih.gov/articles/PMC1379343) |
| Daily output | sum of est. mass per day vs 128 g median | volume | Speculative | [Rose](https://pmc.ncbi.nlm.nih.gov/articles/PMC4500995) |
| Bristol variability | rolling SD or entropy of bss | bss | Heuristic | [Blake](https://pubmed.ncbi.nlm.nih.gov/27492648/) |
| Completeness proxy | second stool session within N hours | startTime, hasStool | Speculative | none |
| Wipe index | totalTpWads vs Bristol-specific own median | totalTpWads, bss | Speculative, no literature found | none |
| Floater rate | % sessions floating or mixed (gas, methane proxy) | poo.buoyancy | Established mechanism | [Levitt](https://doi.org/10.1056/NEJM197205042861804) |

## 5. Splash physics
- **Geometry:** rim to water is 14 to 15 cm (5.5 to 6 in) on TOTO, Kohler and Gerber spec sheets ([guide](https://toiletfound.com/water-surface-area)). Make drop height H a user setting (10 to 20 cm). Impact speed $v = \sqrt{2gH}$ ≈ 1.4 to 2.0 m/s.
- **Docking vs dropping (my inference):** a Bristol 3-4 log (L ≈ 20 to 28 cm) is longer than H, so its tip enters the water at about 2 cm/s while still attached. Only short pieces (Bristol 1, fragments) free-fall.
- **Cavity:** hydrophilic bodies form no air cavity below a threshold of about 7 m/s (number recalled), so a wet stool gives a "plop", not a cavity splash ([Duez 2007](https://arxiv.org/abs/cond-mat/0701093)).
- **Jet height:** $H_j/D = K\,\frac{\tilde\rho}{\tilde\rho+0.5}\,Fr^{1.125}We^{-0.375}Re^{0.5}$, with $Fr = 2H/D$. K is not published, so tune it. Jet height is proportional to H and independent of D; a droplet pinches off when $H_j > 1.5D$. Tested for spheres of 15 to 40 mm at 1.4 to 4.4 m/s, matching the toilet range ([arXiv 2412.16508](https://arxiv.org/abs/2412.16508)).
- **Splashback rule:** it reaches the user when $H_j \ge H$.
- **Toilet paper:** one floating layer amplifies the jet by creating a cavity; several layers suppress it ([Watson 2018](https://publishing.aip.org/publications/latest-content/a-penetrable-fabric-like-toilet-paper-affects-a-projectile-s-big-splash/)). This is a data-driven easter egg.
- **Cavity pinch-off** for the urine stream and ballistic cases: [Aristoff and Bush](https://thales.mit.edu/bush/wp-content/uploads/2012/09/Aristoff-PoF.pdf).

## 6. Throne sensing and trust
Sources: [science page](https://thronescience.com/pages/science), [press release](https://finance.yahoo.com/healthcare/articles/throne-announces-first-clinical-validation-130000673.html).

- **Bristol (medium-high trust):** image AI. 278 photos, 5 gastroenterologists; Bristol 4 exact match 89.6% vs 59.9% between doctors. Company-run conference abstract (ACG 2026); no kappa or per-type numbers.
- **Urine flow (low-medium trust):** acoustic ("listens to the stream"), stand-to-pee sessions only, no published validation. The site says a flow-rate curve is estimated, although the API exposes only average and max. Worth asking Throne for it.
- **Hydration (low-medium trust):** inferred from urine color in images; foods and vitamins confound it.
- **Stool volume (low trust):** image-estimated, unvalidated. Buoyancy and diameter methods are undocumented.
- **Timing fields (high trust):** direct presence measurement.
- **Status:** wellness device, not diagnostic.

## Gaps
- Per-Bristol water percentages (Blake full text is paywalled).
- Sikirov per-position times (recalled as about 130 s sitting vs 51 s squatting).
- The Duez threshold value.
- A human-specific extrusion speed by Bristol type; none exists in the literature.
- PMC and RSC blocked direct fetches, so Rose 2015 values come from search summaries.