# Predictive Maintenance & Condition Monitoring — Second Follow-up Review (December 2026)

> This document reports where the ten open questions of the October 2026
> follow-up review ([RESEARCH-pdm-cm-followup.md](RESEARCH-pdm-cm-followup.md))
> stand, which of its statements must be corrected, and what follows for this
> toolkit. It does not repeat that review; it answers, deepens and corrects.
>
> **Method:** six topic researchers on 21 December 2026, no separate adversarial
> vote. The coordinator spot-checked about a dozen key numbers against the
> downloaded primary texts (ISO foreword, PRONOSTIA condition 3, Brito,
> hydropower, Löwhagen, Tennessee Eastman LLM study, Paderborn test, ship
> motors, crane, IMS sets 2 and 3). Every finding carries a confidence and a
> verification tag: *primary* = the source itself was read, *secondary* =
> abstract, snippet or citing source. *Preprint* = not peer-reviewed,
> *self-eval* = authors test their own method, *own* = our calculation or
> inference. Toolkit statements were checked on the same day against the working
> tree (branch `fix/review-findings`, uncommitted changes on top of v0.4.2).
>
> Compiled 21 December 2026.

---

## TL;DR

1. **Nine of the ten questions are partly answered; the comparison of band
   selectors (question 2) is still open.** Settled are the second edition of ISO
   20816-3, PRONOSTIA condition 3 and the Löwhagen results.
2. **Envelope analysis has no general head start over a good RMS trend.**
   Against acceleration RMS with a baseline-relative limit its lead is zero to a
   few percent of life, sometimes negative. What it adds is the diagnosis.
3. **ISO 20816-3:2026 replaced the 2022 edition in October 2026.** It adds a
   Group 3 for machines up to 15 kW (values unread), drops the recommendations
   for TRIP limits and names no change to the Group 1 and 2 values.
4. **No detector ranking holds on vibration features,** and the choice of limit
   often matters more. A nominal 5 % limit gave 54 % false alarms on healthy
   bearings in one test (preprint).
5. **The RUL band is now calibrated on simulated data, not on real bearings:**
   91 % at a nominal 90 % on a linear trend with white noise. On public
   run-to-failure bearings, similar exponential fits cover 22 % and 45 % at a
   nominal 80 % (one unreviewed source).
6. **An LLM can lose correct findings.** On held-out process data a specialist
   model alone scored 83.3 %, the LLMs that interpreted it 77.4 % (preprint).
   Nobody has measured how often LLMs invent fault frequencies or ISO clauses.
7. **Explanations help when right and harm when wrong.** Misplaced highlights
   raised inspection errors from 29.3 to 54.1 %. No readable study has
   maintenance staff judging real alarms.
8. **Transfer between machines still needs healthy data from the target.** The
   multi-site studies work only after a local step, be it alignment, fine-tuning
   or a new limit. No vibration method has been validated in the field at
   several sites.
9. **For the toolkit:** the ISO edition is now named, TF.js weight paths are
   checked, and the Weibull model uses the real operating age. Next: set limits
   per operating state with persistence, and keep a second reference that a
   re-baseline never resets (§8).

### Status of the ten open questions

| # | Question | Status | Answer in one sentence | Section |
| --- | --- | --- | --- | --- |
| 1 | Envelope vs RMS/FFT lead time | Partly answered | Case numbers exist and show 0 to a few percent of life against baseline-relative RMS; no distribution at a matched false-alarm rate. | [1.1](#11-lead-time-of-the-envelope-question-1) |
| 2 | Fixed band vs kurtogram vs autogram vs validated scan; band widths in practice | Still open (comparison); partly answered (band widths) | Nobody has compared them together outside CWRU; vendors use decade-wide bands or a high-pass at 1–2 kHz. | [1.2](#12-band-selection-and-band-widths-question-2) |
| 3 | ISO 20816-3 Ed. 2, ISO 13381-1 "shall" items, re-baselining clauses | Partly answered | Ed. 2 is published with a new Group 3; the "shall" items are still open; ISO 17359 asks for wear-in time before a new baseline. | [2](#2-standards-question-3) |
| 4 | IF/EIF/kNN/Mahalanobis/PCA on vibration features; POT/GEV vs 3σ | Partly answered (detectors); still open (thresholds) | Several partial comparisons exist, without a consistent winner; no POT/GEV test on bearing indicators reports both false alarms and delay. | [3](#3-detectors-and-thresholds-question-4) |
| 5 | Weibull-PHM papers, realised savings, PRONOSTIA condition 3 | Partly answered; savings still open | Weibull-PHM papers exist but are weak; no audited savings were found; condition 3 is 1 500 rpm / 5 000 N. | [4](#4-prognostics-statistics-question-5) |
| 6 | Replication of LLM benchmarks, invented facts, Löwhagen et al. | Partly answered; rate of invented facts still open | No faithful replication; Löwhagen found better answers (+1.2 of 5 points) but no more tasks completed, with four controls. | [5.1](#51-replication-and-invented-facts-question-6) |
| 7 | Same-model latency on Pi 5, Orin Nano, N100; TF.js vs ORT; MLPerf Tiny | Partly answered | The N100 is about 1.8 to 2.6 times faster than the Pi 5 on vision models and has VNNI; no vibration model was run on all three boards. | [6](#6-edge-latency-question-7) |
| 8 | Drift-detector benchmark; benign shift vs fault; cost of a wrong re-baseline | Partly answered; benchmark still open | Separation works inside the healthy operating range and fails outside it; no study gives a cost in money or downtime. | [7.1](#71-drift-or-fault-question-8) |
| 9 | Multi-site field validation; independent model comparison; gearbox evidence | Partly answered; vibration field validation still open | Multi-site results exist for process and SCADA signals only; gearbox evidence is same-rig, across speeds. | [7.2](#72-transfer-between-machines-question-9) |
| 10 | Maintainers' decisions with vs without explanations | Partly answered | One controlled PdM experiment exists with unread results; neighbouring studies show benefit from correct and harm from wrong explanations. | [5.2](#52-explanations-for-an-alarm-question-10) |

---

## 1. Vibration lead time and band selection

### 1.1 Lead time of the envelope (question 1)

**Answer: partly answered.** Case-level numbers exist and do not support a
general large lead. It depends on what the envelope is compared with.

| Data | Compared | Result | Tag |
| --- | --- | --- | --- |
| IMS set 2, about 164–168 h | Envelope-type band indicator vs ISO 10816-3 velocity RMS | 89 h vs 165 h, but the envelope indicator also alarmed on all three other bearings ([Sensors 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11014231/)) | high · primary, self-eval |
| IMS set 3, 753 h | Same two | Only the ISO RMS found the right bearing, at 745 h; the envelope indicator alarmed on a wrong one (same source) | high · primary, self-eval |
| IMS set 1, inner race | Raw spectrogram / squared envelope spectrum / spectral coherence, visual onset | Day 33.8 / 32 / 29.2 ([Gousseau 2016](https://hal.science/hal-01715193)) | high · primary |
| IMS set 1, rolling element | Same three | Day 18 / 25 / 23: the raw spectrum was first (same source) | high · primary |
| XJTU-SY Bearing1_3, 158 min | Envelope line vs RMS threshold | Both at minute 59 ([Sensors 2023](https://pmc.ncbi.nlm.nih.gov/articles/PMC9919083/)) | high · primary |
| Five thrust-bearing tests at 250 rpm | Envelope line, limit 10 × reference | Alarm in 3 of 5 tests only ([wes-2026-81](https://wes.copernicus.org/preprints/wes-2026-81/)) | high · primary, preprint |

**Finding (confidence: medium · verified: primary for the parts, own for the
comparison).** The 76 h gap on IMS set 2 comes from the comparator. A plain
acceleration RMS with a limit relative to its own baseline also alarms at about
89 h ([WSEAS 2026](https://wseas.com/journals/computers/2026/a245105-012(2026).pdf), [Entropy 2022](https://pmc.ncbi.nlm.nih.gov/articles/PMC8947004/)). Visual onset in the envelope spectrum is
day 3.5, or 84 h, so the lead is 0 to 5 h; it turns negative with the 4.8 days
that the same, inconsistent paper gives for the kurtogram band. The undisputed
gain of the envelope is not detection but *diagnosis*: it names the component.

**Own calculation (confidence: low to medium).** We joined two XJTU-SY papers:
visual envelope onset for six bearings ([Applied Sciences 2024](https://www.mdpi.com/2076-3417/14/1/436)) and the RMS
elbow ([Applied Sciences 2023](https://www.mdpi.com/2076-3417/13/13/7424)). The median lead is 1 min. Both onsets were set
in hindsight, so this is a consistency check, not published evidence.

| Own join, minutes | 1_2 | 1_3 | 2_1 | 2_2 | 3_3 | 3_4 |
| --- | --- | --- | --- | --- | --- | --- |
| Life | 161 | 158 | 491 | 161 | 371 | 1 515 |
| Envelope onset | 35 | 59 | 446 | 47 | 327 | 1 418 |
| RMS elbow | 44 | 57 | 450 | 45 | 339 | 1 415 |
| Envelope lead | +9 (5.6 %) | −2 | +4 (0.8 %) | −2 | +12 (3.2 %) | −3 |

**Finding (confidence: high for the content · verified: primary; preprint,
self-eval).** The nearest thing to a distribution covers all 15 XJTU-SY
bearings, without comparing envelope and RMS. A chart calibrated on each
bearing's own run-in alarmed on 14 of 15 at a median of 70.8 % of life before
the end, against 39.0 % for the usual kurtosis rule ([arXiv 2612.06701](https://arxiv.org/pdf/2612.06701)).
Without a true onset, an alarm that early cannot be told from a false one (own
inference). No envelope-versus-RMS lead was found for PRONOSTIA or from the
field.

> **Implication for this toolkit.** Describe envelope analysis in
> `signal-analyzer` as the step that names the fault, not as the earlier alarm.
> For early detection, trend an acceleration RMS per device against its own
> baseline beside the ISO velocity rating, which reacted only near the end of
> life on IMS sets 2 and 3.

### 1.2 Band selection and band widths (question 2)

**Answer: the comparison is still open; practice is documented.** No study tests
fixed band, fast kurtogram, autogram, infogram and an envelope-validated scan
together on non-CWRU data with detection counts.

**Finding (confidence: high for the numbers · verified: primary; preprint, one
fault).** The closest work tests only *targeted* selectors, which score a band
by the expected fault lines, on a rail-mounted crane with 239 healthy records
and a false-alarm probability of 0.01 per record. The two proposed scores
alarmed on days 70 and 71, the log-cycligram on day 75, the PESOgram on day 78;
ICS2 and RCC never did ([arXiv 2612.17033](https://arxiv.org/abs/2612.17033)). The score decides.

**Finding (confidence: high · verified: primary; few cases).** Blind selectors
can lock onto the wrong component. On a damaged wind-turbine gearbox the
kurtogram followed the gear faults and missed a planet-carrier bearing that a
band tuned to the fault lines revealed ([Mauricio 2018](https://lirias.kuleuven.be/retrieve/515945)). Rankings also flip
with the data: the autogram came last on an Ottawa record and second on a CWRU
record ([Sensors 2026](https://pmc.ncbi.nlm.nih.gov/articles/PMC13074464/), self-eval, one record each).

**Finding (confidence: high · verified: primary).** Vendors use fixed bands
about a decade wide or a high-pass. SKF offers 50–1 000, 500–10 000 and
5 000–40 000 Hz ([CM3035](https://skftechnicalsupport.zendesk.com/hc/en-us/article_attachments/360043142473)); Emerson filters above 1 000 or 2 000 Hz before peak
detection ([PeakVue](https://emerson.com/documents/automation/white-paper-peakvue-analysis-for-antifriction-bearing-fault-detection-ams-en-39106.pdf)). Research papers search a band: 50–300 Hz wide around
200–800 Hz on the crane, 10–15 kHz on the wind gearbox. ISO 13373-3 is unread.

> **Implication for this toolkit.** The default envelope band of 500–5 000 Hz
> (`nodes/signal-analyzer.js` lines 85–86, configurable) lies within vendor
> practice, but misses the 6 830–10 240 Hz kurtogram band of IMS set 2 and the
> band of the wind gearbox. The code has no band scan, Hilbert envelope,
> cepstrum pre-whitening or order tracking. If a scan is added, score bands by
> the expected fault lines, derive the lower search limit from speed and
> sampling rate, and calibrate the alarm limit on healthy data *after* the scan,
> because taking the best of many bands raises healthy scores too.

---

## 2. Standards (question 3)

**Answer: partly answered.** ISO 20816-3:2026 is published and now covers small
machines; its Group 3 values are unread. The new "shall" items of ISO
13381-1:2025 are still open. ISO 17359:2018 asks for wear-in before a baseline.

**Finding (confidence: high · verified: primary for the foreword; unchanged
Group 1/2 values: inference).** The second edition of ISO 20816-3, dated October
2026, is "technically revised" and replaces ISO 20816-3:2022 ([BSI preview at a
reseller](https://www.normadoc.com/media/file/0f/6e/fa1e33943a04e10da5a955000695.pdf)). According to the foreword, in our words:

- The scope includes Group 3, machines with a rated power up to 15 kW, with
  severity zones in a new Table A.3 and an overview in Table A.4.
- The recommendations for TRIP limits in 6.5.3 were removed; the clause on
  setting TRIPs remains.
- No change to Tables A.1 and A.2 is listed. We infer from this that the Group 1
  and 2 limits are unchanged; nobody here read Annex A.

Beware of tables that give a "Group 3" with 2.3/4.5/7.1 mm/s: that is the old
pump group of ISO 10816-3 ([example](https://vibromera.eu/calculators/vibration-iso20816-3-industrial/)). For other standards see §9.

> **Source caveat.** The foreword was read in a BSI preview hosted by the
> reseller Normadoc. That site's robots.txt blocks Anthropic's crawlers by name.
> This was noticed only after the download, and nothing further was fetched
> there. Confirm the foreword in a browser before citing it.

**Finding (confidence: medium-high · verified: secondary).** ISO 17359:2018
clause 8.10, "Baseline data", asks for wear-in time before baselines are taken
or, on overhauled equipment, re-established ([iTeh page](https://standards.iteh.ai/catalog/standards/iso/c664dc56-e63a-41c3-a056-f39595d15752/iso-17359-2018)); the quoted text
gives no duration, sample count or acceptance test. ISO 13381-1:2025 is
technically revised ([ANSI preview, search summary only](https://webstore.ansi.org/preview-pages/ISO/preview_ISO+13381-1-2025.pdf)); which "shall" items
are new is **still open**. The front matter of ISO 13379-1:2025 does not mention
re-baselining, which proves nothing about the body ([FDIS sample](https://cdn.standards.iteh.ai/samples/iso/iso-fdis-13379-1/cb495a03fbfd4181b6c19d28ca1afb88/iso-fdis-13379-1.pdf), high ·
primary for the sample).

> **Implication for this toolkit.** `nodes/utils/vibration.js` holds the tables
> for Groups 1 and 2 of the 2022 edition. Since this review the result names it
> (`iso20816.edition`), and the editor says that machines up to 15 kW are served
> only by the legacy ISO 10816-1 class I (0.71/1.8/4.5 mm/s). Add Group 3 only
> once Table A.3 has been read. TRIP should be user input.

---

## 3. Detectors and thresholds (question 4)

**Answer: the detector comparison is partly answered, the threshold question is
still open.** No readable peer-reviewed study puts EIF, PCA T²/SPE or a Matrix
Profile next to Isolation Forest (IF) and Mahalanobis on handcrafted vibration
features; none reports VUS-PR.

| Study | How data were split | Result | Tag |
| --- | --- | --- | --- |
| Hydropower shaft vibration, one unit ([Sensors, 4 Dec 2026](https://doi.org/10.3390/s26237686)) | Healthy record groups kept intact | Detection / false alarms before the event in %, limits from fit and calibration data: OC-SVM 81.0 / 17.3, Mahalanobis 61.1 / 9.3, IF 43.0 / 4.2, authors' method 98.2 / 2.5 | high · primary, self-eval |
| Traction-motor bearing, field data, one abnormal position ([Sensors, Aug 2026](https://doi.org/10.3390/s26154891)) | Record and day | AUC: OC-SVM 0.731, IF 0.781, autoencoder 0.828, Deep SVDD 0.862, authors' method 0.909 | high for the numbers · primary, self-eval |
| E-transaxle end-of-line test ([arXiv 2609.22172](https://arxiv.org/abs/2609.22172)) | Production unit, 14 validated units | F1 with wavelet features: IF 0.750, OC-SVM 0.714, LOF 0.545; with an STFT feature: LOF 0.889, IF 0.750, OC-SVM 0.526 | medium · primary, preprint |
| Paderborn, real damage ([arXiv 2612.06701](https://arxiv.org/pdf/2612.06701)) | One healthy bearing left out in turn | AUROC: amplitude quantiles 0.971, proposed chart 0.969, autoencoder 0.964, Chronos-T5 + kNN 0.940, Deep SVDD 0.901 | high for the content · primary, preprint, self-eval |
| One bearing, run to failure ([Brito 2022](https://arxiv.org/abs/2102.11848)) | Chronological, one trajectory | F1 in %: robust covariance 99.5, IF 97.2, kNN 63.2, OC-SVM 60.8, LOF 57.9; PR-AUC 92.0 to 99.9 for all of these | high · primary |
| Induction motor ([Electronics, 11 Dec 2026](https://doi.org/10.3390/electronics15245820)) | 0.2 s blocks of 1 s recordings: leakage remains | ROC-AUC 1.00 for all three; false alarms: robust covariance 5.0 %, IF 11.7 %, OC-SVM 21.7 % | high · primary |

**Finding (confidence: high for the numbers · verified: primary; the reading is
ours).** Together with two further studies, the table supports three statements.

- **LOF is not consistently the weakest.** It trails the other common detectors
  in Brito, but is the best of four on another, saturated CWRU setup ([Baltoiu
  2025](https://doi.org/10.3390/app152010912)) and with one of two feature sets on the e-transaxle.
- **OC-SVM is not consistently at or above IF.** IF leads on the traction motor
  and in Brito; OC-SVM leads on Paderborn recordings ([Zaidi 2026](https://shura.shu.ac.uk/37786/1/processes-14-02452.pdf)) and in
  hydropower detection, but it raised the most false alarms of the classical
  detectors in four studies.
- **A robust or regularised Mahalanobis distance was never the worst option** on
  handcrafted features in the three papers that tested it (medium-low).

The limit separates detectors more than the score does: in Brito, detectors
within 8 points on PR-AUC differ by 42 points in F1. Only the Paderborn row is
split by bearing across several bearings, and it tests neither IF nor OC-SVM nor
Mahalanobis. The Paderborn study cited in October (Zaidi) splits by *recording*,
so the same bearing can sit in training and test (grouping: high · primary;
overlap: our inference).

**Finding (confidence: high for the numbers · verified: primary; the question
itself is still open).** No study on a bearing indicator compares POT or GEV
with sigma or percentile limits and reports both false-alarm rate and delay. In
what exists, the realised false-alarm rate usually exceeds the design value.

- On a healthy 3 MW wind turbine with a design rate of 0.01 %, a normal fit gave
  0.65 and 1.17 % on heavy-tailed band power, but 0.00 and 0.10 % on ISO RMS
  ([Marhadi & Skrimpas 2015](https://papers.phmsociety.org/index.php/ijphm/article/view/2291)).
- On Paderborn a nominal 5 % chi-square limit produced 54.1 %. Calibrating per
  unit gave 0 % at a detection rate of 92.1 % for the best variant ([arXiv
  2612.06701](https://arxiv.org/pdf/2612.06701), preprint).
- On the hydropower unit, 12 healthy packets from four record groups instead of
  one cut the rate of one branch from 23.9 to 2.8 %. Covering operating states
  counts for more than counting samples.
- On general time series, one preprint finds that POT "falls below 3 sigma on
  both benchmarks" ([arXiv 2612.04721](https://arxiv.org/abs/2612.04721), medium).

**Parameter defaults are mostly still open;** three single-study results are
usable (high for the numbers · primary). On a gearbox, 8 instead of 5 PCA
components shortened the average run to a false alarm from 85 to 36, with 100 as
ideal ([PLOS ONE 2026](https://doi.org/10.1371/journal.pone.0348497)). The first IF warning on IMS set 1 moved between
records 971 and 1 169 over ten random seeds ([Technologies 2026](https://doi.org/10.3390/technologies14120871)). On a cobot,
asking for 5 of 5 positive windows cut false positives from 231 to 2 of 384, for
about 40 s of delay ([Sensors, Oct 2026](https://doi.org/10.3390/s26216746)).

> **Implication for this toolkit.** Improve the healthy reference and the limit
> before swapping detectors; `pca-anomaly`, `isolation-forest-anomaly` and the
> Mahalanobis test in `multi-value-processor` are all defensible. A windowed kNN
> stays a candidate on the strength of one preprint ([arXiv 2606.04073](https://arxiv.org/abs/2606.04073), low).
> POT is an option once about 1 000 clean healthy scores exist (own arithmetic:
> a 95 % starting limit leaves 50 exceedances); a percentile with persistence is
> simpler and as well supported. Four defaults deserve a second look:
> `consecutiveCount` is 1 in `anomaly-detector`; `pca-anomaly` picks components
> by 95 % explained variance; IF trees use an unseeded `Math.random()`; and IF
> `contamination` 0.1 marks up to a tenth of its own healthy window as abnormal.

---

## 4. Prognostics statistics (question 5)

**Answer: partly answered.** Weibull-PHM papers from 2023 to 2026 exist, but
their evidence is weak. Realised savings are **still open**. PRONOSTIA condition
3 is settled. Interval calibration has new evidence.

**Finding (confidence: medium · verified: primary).** Recent Weibull-PHM work
rests on 3 to 17 real units, or on simulated or test-rig data. On 10 lathe
tools, vibration covariates cut the RMSE from 453 to 257 against a model without
them ([Zhang 2023](https://www.mdpi.com/2227-7390/11/8/1837)). On 17 transformers the output is an intervention
threshold, with no realised cost ([Godoy 2024](https://www.mdpi.com/2076-3417/14/13/5514)). On 8 IMS bearings with 3
failures, a hierarchical Bayesian Weibull predicted 543 to 689 h where 2.8 h
remained ([Gunasekara 2026](https://trepo.tuni.fi/handle/10024/238191), high · primary, Master's thesis): a population
model does not notice that one bearing is about to fail (own inference, medium).

**Finding (confidence: high for the numbers, low for causality · verified:
primary).** No controlled or audited monetary saving from cost-optimal or
prognostics-based replacement was found. The best measured case is one
reverse-osmosis line: failure-free days rose from 72.8 to 84.5 % (p = 0.025),
with no control group and no cost figures ([Embarki 2026](https://www.iieta.org/journals/jesa/paper/10.18280/jesa.590321)). In a bus-fleet
simulation, age replacement at its own optimum lowers the cost rate by at most
4.5 %; the value lies in the condition information, not in the timing rule
([Keno & Szpytko 2026](https://doi.org/10.20858/tp.2026.21.4.18), high · primary).

**Finding (confidence: high · verified: primary).** Small samples bias a Weibull
fit. For a true shape β of 3, the median maximum-likelihood estimate is 4.56,
3.73 and 3.31 with 3, 5 and 10 complete failures ([Olteanu & Freeman](https://www.stat.vt.edu/content/dam/stat_vt_edu/graphics-and-pdfs/research-papers/Technical_Reports/TechReport08-4.pdf)). NASA's
limits for bearings put the fitted slope at 0.52–1.70 with 5 failures, for a
true value of 1.11 (own calculation from [NASA/TM-2003-212186](https://ntrs.nasa.gov/api/citations/20030093532/downloads/20030093532.pdf)). Five failures
therefore cannot show whether β exceeds 1, that is, whether replacement by age
makes sense at all. Published bearing slopes lie at about 1.1 to 1.5;
Barringer's table gives 1.3 and warns "Do not apply the data blindly" ([archived
2015](https://web.archive.org/web/2015/http://www.barringer1.com/wdbase.htm), medium, expert judgement).

**Finding (confidence: high · verified: primary).** PRONOSTIA condition 3 is
**1 500 rpm and 5 000 N**, in the dataset paper ([Nectoux 2012](https://hal.science/hal-00719503/document)) and in the
official challenge document ([mirror copy](https://raw.githubusercontent.com/wkzs111/phm-ieee-2012-data-challenge-dataset/master/IEEEPHM2012-Challenge-Details.pdf)). The value of 1 300 rpm / 4 500 N
is an error in later papers. All three loads reach or exceed the bearing's
dynamic rating of 4 000 N, so these lives are no prior for normally loaded
bearings (own inference).

**Finding (confidence: medium · verified: primary for the archived tables; not
peer-reviewed, one author, 7 December 2026).** Exponential fits to a bearing's
own history are far from calibrated on real data. In the last 256 min of life,
nominal 80 % intervals covered the true life in **22 %** of checks on XJTU-SY
(15 bearings) and **45 %** on FEMTO/PRONOSTIA (17 bearings), despite Student-t
quantiles and parameter uncertainty. A naive random walk reached 71 and 75 %.
Conformal calibration across bearings raised coverage to 99–100 %, at widths
that say little ([Ajoy 2026](https://doi.org/10.5281/zenodo.24909209)). A neural study shows the same pattern: 48 % at a
nominal 95 % before conformal calibration, 94 % after, at 3.5 times the width
([Wang 2026](https://papers.phmsociety.org/index.php/phme/article/download/4902/2943), high · primary).

**Own simulation (confidence: high; not literature).** On a straight line with
white noise (60 000 runs per cell, nominal 90 %, delta intervals scored only
where the slope is significant), the interval for the mean crossing time covers
76–86 % with the toolkit's former formula, 85–91 % with the level–slope
covariance and 87–91 % with a t quantile as well. Fieller covers 90 %
throughout, but is unbounded in up to 13 % of runs at 10 samples and a weak
trend. The toolkit's own Monte-Carlo agrees: with the current formula in
`nodes/trend-predictor.js`, `tools/sim/sim-rul.js` covers **91 % at a nominal
90 % and 99 % at a nominal 99 %**, for both noise levels, with 1 000 seeds per
cell. The committed 60 seeds give 85–87 % and 97–98 %, which is within sampling
error, so 60 seeds are too few to judge calibration.

> **Implication for this toolkit.** The October correction to the band
> (covariance term, variance factor 1.25) is done. The code still uses a normal
> quantile and a symmetric delta-method interval, which matters only for very
> short windows; a slope within two standard errors of zero is returned as
> "stable" with infinite RUL. On a real bearing the trend itself changes, so
> label the band "valid only if the present trend continues" (done on
> 21 December 2026). The Weibull branch mapped level/threshold to F(t) and
> reported the distance to the *unconditional* age at R = 10 %; since the same
> day it takes the operating age (`msg.operatingHours`) and reports the
> conditional median and interval, while the status follows the measured trend.
> Its former default β of 2.0 lay above the published bearing values, and
> assuming β too high is the unsafe direction in
> reliability demonstration ([Nicholls & Lein 2009](https://doi.org/10.1109/rams.2009.4914646), medium · secondary).
> Cost-optimal timing moves down the list; a second model study puts its worth
> at 5 % on average ([van Staden 2022](https://doi.org/10.1016/j.ejor.2022.01.037), medium · secondary).

---

## 5. LLMs and explanations

### 5.1 Replication and invented facts (question 6)

**Answer: partly answered.** No faithful independent replication of PHMForge,
AssetOpsBench or Predictive Maintenance MCP was found. How often LLMs invent
fault frequencies, severity zones or ISO clauses is **still open**.

**Finding (confidence: high · verified: primary; preprints and repositories).**
All three benchmarks look different from October.

- **AssetOpsBench.** An outside group measured GPT-4.1 at 81.2 % (± 7.2) on 112
  tasks, against 65 % in the original paper. It also lists 29 of 141 tasks "that
  cannot be completed exactly as specified" ([arXiv 2610.05640](https://arxiv.org/abs/2610.05640)). The gap
  reflects task filter, judge and harness, not progress (own inference).
- **PHMForge.** The dataset card of 7 November 2026 flags known issues in 61 of
  99 scenarios, 28 of them errors to be fixed ([card](https://huggingface.co/datasets/ibm-research/PHMForge)). The 80.8 % headline is
  affected, the drop from 5/5 to 1/5 on battery RUL is not.
- **Predictive Maintenance MCP.** The labelled fault is now supported on 44 of
  44 records (October: 34), but another fault type as well on all 44 ([README](https://github.com/LGDiMaggio/predictive-maintenance-mcp#benchmark),
  self-eval). The benchmark "does not measure LLM orchestration"
  ([methodology](https://github.com/LGDiMaggio/predictive-maintenance-mcp/blob/HEAD/docs/benchmark-methodology.md)).

**Finding (confidence: high · verified: primary; preprint, single author).** An
LLM on top of a diagnostic model can make the result worse. On held-out
Tennessee Eastman process data, seven LLMs alone averaged 64.7 %. Given the
output of a specialist model they reached 77.4 %, but the specialist alone
scored 83.3 %. The LLMs ignored 140 of 295 specialist results that would have
corrected them. On CWRU, showing the envelope lines at the fault frequencies,
the theoretical values and the mapping from frequency to fault cut harmful
switching by 0.246 (95 % interval 0.105 to 0.405, post hoc; [arXiv
2610.05031](https://arxiv.org/abs/2610.05031)).

**Finding (confidence: high · verified: primary; preprints).** Standards
knowledge was the weakest skill of each of 17 models on 2 049 procurement
questions; the authors report no rate of fabricated standard numbers ([arXiv
2605.10267](https://arxiv.org/abs/2605.10267)). The October figure of about 18 % fabricated citations with GPT-4
is history: a re-test flagged about 1 % and 0 % for two current models, on
academic references, not on ISO clauses ([arXiv 2612.14811](https://arxiv.org/abs/2612.14811)). On 24 requests
that call for a human decision, one small model chose a state-changing tool in
18–25 % of cases, frontier models in 0–4 % ([SemanticDrift](https://github.com/Mukkandi-Sridhar/SemanticDrift), medium · primary).

**Finding (confidence: high · verified: primary; peer-reviewed self-eval).**
Löwhagen, Schwendener and Netland gave a GPT-3.5 retrieval chatbot to 15 of 19
professionals who commission trains. Written answers to troubleshooting
questions scored 2.69 of 5 with it and 1.43 without; the mixed-model effect is
**+1.23 points (95 % CI 0.75 to 1.71)**. The number of tasks completed did not
change (p = 0.339). The control group had four people, and random assignment is
not mentioned. The study measures answers, not repairs ([ETH copy](https://doi.org/10.3929/ethz-b-000745594)). The one
plant study with numbers, a 47 % shorter diagnosis time, covers one machine
without a control ([Chetnaphich 2026](https://ph02.tci-thaijo.org/index.php/ienj/article/view/264050), high · primary, self-eval).

> **Implication for this toolkit.** `llm-analyzer` keeps the LLM away from
> tools, and the new evidence supports that. Pass the matched fault frequencies,
> their theoretical values and the mapping into the prompt, and show the
> deterministic result next to the LLM text, because the model can drop a
> correct finding. The grounding check proposed in October stays justified, by
> an unmeasured risk rather than a measured rate.

### 5.2 Explanations for an alarm (question 10)

**Answer: partly answered.** A controlled experiment on predictive maintenance
now exists, but its results could not be read. Neighbouring experiments show
that correct explanations help and wrong ones do damage.

| Study | People and task | Result | Tag |
| --- | --- | --- | --- |
| Cummins 2026, dissertation ([record](https://scholarsjunction.msstate.edu/td/6882)) | Driving simulator with a PdM system; no, graphical, textual or combined explanation | Abstract gives neither sample size nor results; PDF refused | high for the design · secondary |
| Dutta 2025 ([doi](https://doi.org/10.1177/15553434251338433)) | 30 people, simulated spacecraft anomalies | Better performance and trust with explanations; agent accuracy did not change trust | high · secondary |
| Senoner 2024 ([published](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11681242/)) | 48 factory workers, visual inspection, preregistered and randomised | Balanced accuracy 96.3 vs 88.6 %, no change in time; correct AI output was overruled 3.6 times more often without explanations | high · primary, preprint text |
| Müller 2024 ([preprint text](https://arxiv.org/abs/2310.01220)) | 30 people from a university pool per experiment, mould inspection, AI right in 70 % | Correct highlights cut errors from 32.7 to 1.9 %; **misplaced ones raised them from 29.3 to 54.1 %** | high · primary |
| Schemmer 2023 ([arXiv](https://arxiv.org/abs/2302.03302)) | About 40 crowd workers, time-series anomalies, counterfactuals | 70.2 vs 55.1 % correct, no time gain | high · primary, preprint |

The net benefit depends on how often the explanation points to the right place,
which nobody has measured for vibration alarms. No study was found in which
maintenance technicians judge PdM alarms with and without explanations.

> **Implication for this toolkit.** Keep the matched frequency, its harmonics
> and the tolerance in the alarm message, since a user who can read a spectrum
> can check them. Mark a fault label from an ML model without a matching fault
> line as unconfirmed. "An alarm without a 'why' gets ignored" is a heuristic.

---

## 6. Edge latency (question 7)

**Answer: partly answered.** The boards are compared for vision models, and the
N100 has the VNNI path. One vibration model on all three boards, and `tfjs-node`
against WASM and ONNX Runtime on one model, are **still open**.

**Finding (confidence: medium-high · verified: primary, raw data; single author,
one unit per board, not peer-reviewed).** With identical models under ONNX
Runtime 1.30.0 (Python, CPU, 3 October 2026), the N100 is about 1.8 to 2.6 times
faster than the Pi 5 ([crtdrops](https://crtdrops.mx/datos/round1/)). Medians in ms, N100 / Pi 5: MobileNetV2 5.7
/ 14.6, in INT8 4.0 / 7.3, ResNet18 22.8 / 46.1, YOLO26n 57.6 / 126.4.

**Finding (confidence: medium · verified: primary; contributor-submitted,
December 2023).** Under ncnn, the GPU of the Orin Nano helps only larger
networks: MobileNetV2 takes 10.46 ms on the Pi 5 CPU and 3.61 ms on that GPU,
the very small BlazeFace 1.45 and 3.70 ms ([ncnn benchmark](https://github.com/Tencent/ncnn/blob/master/benchmark/README.md)). Two vibration
models were timed, on the Pi 5 only: a 1-D CNN with 12 591 parameters at
6.61 ms, framework not stated ([arXiv 2612.23637](https://arxiv.org/abs/2612.23637), preprint), and another at
"roughly 1 ms" ([Discover IoT 2026](https://doi.org/10.1007/s43926-026-00572-8)). A GPU gateway probably brings nothing for
models this small (own inference, medium-low).

**Finding (confidence: high · verified: primary, CPUID dumps and source code).**
The N100's processor family exposes AVX-VNNI, but not AVX-VNNI-INT8 or AVX-512;
the dumps are from its siblings N95, [i3-N305](https://github.com/InstLatx64/InstLatx64/blob/master/GenuineIntel/GenuineIntel00B06E0_AlderLakeN_03_CPUID.txt) and Core 3 N355. ONNX Runtime
selects its AVX-VNNI kernels from exactly that flag ([platform.cpp, v1.31.1](https://github.com/microsoft/onnxruntime/blob/v1.31.1/onnxruntime/core/mlas/lib/platform.cpp)).
Without dot-product instructions INT8 can be slower: one ResNet-50 ran 1.83
times faster in INT8 on a Pi 5, but 1.76 times slower on a Core i9 without VNNI
([arXiv 2609.16085](https://arxiv.org/abs/2609.16085), medium-high · primary, preprint).

**Finding (confidence: high · verified: primary, official result files).**
MLPerf Tiny v1.4 (July 2026) is the latest round. On its dense autoencoder for
machine sound, a Cortex-M4 at 120 MHz takes 4.79 ms and 153.8 µJ, a Cortex-M33
at 96 MHz 5.38 ms and 32.3 µJ, and a Cortex-M7 at 280 MHz 1.17 ms and 149.4 µJ.
A Cortex-M85 with an Ethos-U55 takes 0.132 ms, energy not submitted. All reach
an AUC of 0.86 to 0.87 ([results](https://github.com/mlcommons/tiny_results_v1.4/tree/main/closed); latency computed from throughput).

**Finding (confidence: high · verified: primary).** `onnxruntime-node` 1.31.1 of
26 October 2026 is the newest on npm and the version in the lockfile
([registry](https://registry.npmjs.org/onnxruntime-node)). `@tensorflow/tfjs-node` still stands at 4.22.0 of October 2024
([registry](https://registry.npmjs.org/@tensorflow/tfjs-node)), as does the WASM backend. Its TopK operator calls a function that
current Node versions have removed ([issue 8609](https://github.com/tensorflow/tfjs/issues/8609)). A fix for path traversal in
the loading of weight files was merged on 16 December 2026 but is unreleased
([PR 8768](https://github.com/tensorflow/tfjs/pull/8768)).

> **Implication for this toolkit.** Recommend static INT8 on the Pi 5 and
> N100-class gateways, and FP32 on CPUs without dot-product instructions such as
> the Pi 4. With `tfjs-node` 4.22.0, a local `model.json` can name weight files
> outside its own folder; we reproduced this. The risk was low, because a model
> must first be placed in an allowed folder. `ml-inference` now checks every
> path in the manifest before the runtime opens the model, for local models and
> mirrored downloads (`assertTfjsWeightPaths` in `nodes/ml-inference.js`).

---

## 7. Drift and transfer between machines

### 7.1 Drift or fault (question 8)

**Answer: partly answered.** A benchmark of unsupervised drift detectors on
vibration features is **still open**. The separation of benign shift from fault
is now measured, in the laboratory and on ship motors. The cost of a wrong
re-baseline is documented by cases, not in money or downtime.

**Finding (confidence: medium · verified: primary, partly read; preprints).**
Three 2026 benchmarks of drift detectors use no machine data ([arXiv
2609.27865](https://arxiv.org/pdf/2609.27865), [2611.33424](https://arxiv.org/pdf/2611.33424), [2606.20216](https://arxiv.org/pdf/2606.20216)). In the first, calibrated to zero
false alarms, Page–Hinkley missed all drifts on one stream type, ADWIN 60 %.

**Finding (confidence: high for the content · verified: primary; preprint,
self-eval).** Separation works inside the healthy operating range and fails
outside it. When the Paderborn test of §3 held out bearing and operating
condition together, AUROC was about 0.97 at 1 500 rpm but **0.66 for the only
condition at 900 rpm**. The paper also proves two limits: a fault that looks
like an unmeasured change of operating condition cannot be detected by any test,
and the false-alarm error on a new unit is bounded by the number of healthy
*units* seen, not of windows ([arXiv 2612.06701](https://arxiv.org/pdf/2612.06701)).

**Finding (confidence: high · verified: primary; preprint, self-eval; winding
temperature, simulated faults).** Data from 45 ship propulsion motors quantify
what adapting a baseline gains and costs, with 1 000 simulated faults per
scenario ([arXiv 2406.08030](https://arxiv.org/html/2406.08030v2)).

| Baseline after the drift | No adaptation: false alarms / missed faults | Slow adaptation (EWMA) |
| --- | --- | --- |
| Rises (real drift, sign reversed) | 189 / 58 | 4 / 95 |
| Does not change | 13 / 66 | 4 / 57 |
| Falls (real drift after maintenance) | 4 / 68 | 4 / 30 |

Adaptation works here only because a fault takes about 2 h and a drift at least
a day. Bearing and gear wear is as slow as the drift, so this does not carry
over (own inference, high).

**Finding (confidence: high for the content, medium as causal evidence ·
verified: primary; sponsor/vendor report).** A helicopter case shows how a
re-baseline hides a problem. A reset after a washer change in July 2006 "cleared
the IHUMS alerts, but had no effect on the data"; the gearbox module was
rejected in December. A second model with a fleet reference had been in alert
since May. No strip-down report confirms the damage ([CAA Paper 2011/01](https://caa.co.uk/publication/download/14298)).

**Finding (confidence: high · verified: primary; truck data, not vibration).**
With 6.35 instead of 1.67 % anomalies in the training data, PR-AUC fell by
21.0 % for an autoencoder, 12.4 % for a one-class SVM and 0.8 % for Isolation
Forest ([PHME 2026](https://papers.phmsociety.org/index.php/phme/article/download/4880/2954)). A moving reference has merits too: on the hydropower unit
of §3 it raised event detection by 50 points for one Isolation Forest. This
speaks for running both references (own inference).

> **Implication for this toolkit.** The October rule stands for wear, but "never
> automatic" was too absolute for faults much faster than the drift. A
> re-baseline should need a logged maintenance event, wear-in time, and proof
> that the data moved; if they did not, the repair probably missed the cause.
> Keep a second, frozen reference that the reset does not touch. Where an
> operating state was never seen healthy, report "unknown regime" instead of an
> alarm; today `regimeProperty` exists only in `anomaly-detector`.

### 7.2 Transfer between machines (question 9)

**Answer: partly answered.** Field validation of a vibration method at several
sites is **still open**; for process and SCADA signals such studies exist. No
neutral comparison of vibration foundation models was found.

**Finding (confidence: high · verified: primary; self-eval; not vibration).**
Every multi-site study that works includes a local step on the target machine.
On 12 faulty power plants, two months of a unit's own healthy data alone gave a
usable detector for 3; aligning them with another unit's data gave 9 ([Michau &
Fink 2019](https://arxiv.org/pdf/1907.09204), settings chosen for the best overall result). In two wind farms,
re-tuning only the *threshold* on one to three months of local data matched a
model trained on 12 months ([Roelofs 2024](https://arxiv.org/pdf/2404.03011)). The only field transfer on
vibration data covers two turbines of one farm, with possible leakage ([Jamil
2022](https://zenodo.org/records/7669308/files/A%20deep%20boosted%20transfer%20learning%20method%20for%20wind%20turbine%20gearbox%20fault%20detection.pdf), low for generality · primary).

**Finding (confidence: medium as evidence · verified: primary; preprints by
competing proposers).** Outside tests score vibration foundation models below
general ones. On 20 datasets with few labels, BearingFM reached an F1 of 40.1
and BearLLM 44.4, against 45.6 to 68.4 for four general time-series models;
neither was tested exactly as published ([arXiv 2612.24409](https://arxiv.org/pdf/2612.24409)). In a second
preprint RmGPT scored 81.5 % on CWRU, below a small CNN trained from scratch at
92.8 % ([arXiv 2609.20535](https://arxiv.org/pdf/2609.20535)). VibFM and UniFault have no outside test.

**Finding (confidence: high for the content · verified: primary; self-eval,
preprint where marked).** On gearboxes plain adaptation adds little. Over six
transfers between speeds on one rig, a CNN averages 82.6 % without adaptation,
83.6 % with MMD and 95.1 % for the proposed network (averages are our
calculation from [PHMAP 2025](https://papers.phmsociety.org/index.php/phmap/article/download/4519/phmap_25_4519), possibly leaky). Across *different* gearboxes a
foundation model without target labels reached 9.9 % ([arXiv 2609.20535](https://arxiv.org/pdf/2609.20535),
preprint). On Paderborn bearings across operating conditions, standardising the
target with its own mean and standard deviation lifted an unchanged model from
65.4 to 74.8 % macro-F1, or 38–46 % of the gain credited to four adaptation
methods ([arXiv 2612.03549](https://arxiv.org/pdf/2612.03549), high · primary, preprint, single author).

> **Implication for this toolkit.** Base detection on the target machine's own
> healthy data. Standardise input features per device and operating state before
> a bundled model runs. Do not bundle a vibration foundation model. For fault
> classes on a new machine, a few labelled local examples are the dependable
> route, which is the job of `training-data-collector`.

---

## 8. Implications for this toolkit

Ranked by the strength of the evidence and the effect on users. "Done" means
already in the working tree.

| # | Finding | Relevance to the toolkit | Status |
| --- | --- | --- | --- |
| 1 | ISO 20816-3:2026 is in force, with Group 3 and without TRIP recommendations (§2) | Edition in the result, code comment and editor: done. No invented Group 3 values; TRIP limits as user input | done / new gap |
| 2 | The formula of the RUL band was fixed; real bearings still break it (§4) | Covariance term and variance factor: done. Label the band as conditional on an unchanged trend; run `sim-rul.js` with 1 000 seeds to judge it (now an argument) | done / correction |
| 3 | A nominal false-alarm rate is not the realised one (§3) | Set limits from healthy data that cover all operating states; report the realised rate on held-out healthy data; use `consecutiveCount` above 1 | new gap |
| 4 | A re-baseline can hide a developing problem; in one case only a second reference stayed in alert (§7.1) | Reset only with a logged event, wear-in time and a check that the data moved; keep a frozen reference; add an "unknown regime" state | new gap |
| 5 | The Weibull mapping has no source; published bearing β is 1.1–1.5 (§4) | Replace level/threshold → F(t) with age plus survival conditioning; ask for β instead of defaulting to 2.0; show an interval (done) | correction |
| 6 | An LLM layer can drop correct results (§5.1) | No tool use: right as it is. Pass fault frequencies and values; show the deterministic result beside the text | confirmed-correct / new gap |
| 7 | `tfjs-node` 4.22.0 follows weight paths out of the model folder, and its TopK operator breaks on current Node (§6) | Check of the manifest paths: done. Prefer ONNX | done |
| 8 | The envelope diagnoses; it does not alarm much earlier (§1.1) | Trend acceleration RMS against its own baseline beside the ISO rating; correct the wording in the docs | correction |
| 9 | Detector rankings change with data and features (§3) | Keep the three multivariate detectors; treat windowed kNN as an experiment | correction |
| 10 | Standardising the target lifted macro-F1 from 65 to 75 % for free in one test (§7.2) | Per-device, per-regime standardisation before `ml-inference` | new gap |
| 11 | Targeted band scans beat blind ones in a few cases (§1.2) | Optional scan scored by fault lines, limit calibrated after the scan, lower edge from speed | new gap |
| 12 | More PCA components can worsen SPE monitoring; IF varies with its seed (§3) | Choose components by healthy false-alarm rate; add a seed to the forest | new gap |
| 13 | Wrong explanations can be worse than none (§5.2) | Show checkable evidence; mark ML labels without a matching line as unconfirmed | new gap |
| 14 | INT8 pays with dot-product or VNNI instructions only (§6) | Per-host advice: INT8 on Pi 5 and N100, FP32 on Pi 4 | correction |
| 15 | Optimising the timing rule alone is worth about 5 % in models (§4) | Lower the priority of cost-optimal replacement | correction |
| 16 | Vibration foundation models have no field test (§7.2) | Do not bundle one | confirmed-correct |

**Prioritised next steps.** (1) Small corrections, done on 21 December 2026: the
ISO edition; the manifest check for TF.js models; the outdated 75–80 % coverage
figure in `docs/API.md`, `tools/sim/README.md` and both older research
documents. (2) Rework the Weibull branch and label the RUL band, done the same
day. (3) Extend
regimes from `anomaly-detector` to the multivariate detectors and calibrate
limits on healthy data held out by operating state. (4) Build the re-baseline
action. (5) Pass fault frequencies and the deterministic result to
`llm-analyzer`. (6) Add the targeted band scan;
order tracking and cepstrum pre-whitening keep their October rank. (7) Measure
what the literature lacks: envelope against RMS lead time on XJTU-SY and IMS at
one false-alarm rate, and one 1-D CNN on Pi 5, N100 and Orin Nano.

---

## 9. Corrections to the October review

Lines refer to `docs/RESEARCH-pdm-cm-followup.md` as of commit `3784a27`; later
edits shift them. Its section 9b (lines 1158–1171) repeats the statements on
standards and needs the same changes. The landscape review also still names the
2022 edition as current.

| Line | Existing statement | Correction | Source and tag |
| --- | --- | --- | --- |
| 93 | Raw spectrum "uninformative early on" | Not always: on IMS set 1 a rolling-element fault showed in the raw spectrogram on day 18, before coherence (23) and envelope (25). | [Gousseau 2016](https://hal.science/hal-01715193), medium · primary |
| 129, 223 | Fast kurtogram as automated default; scan over [1 kHz, Nyquist] | It missed a gearbox bearing that a targeted band found. A fixed 1 kHz lower limit excludes slow machines. | [Mauricio 2018](https://lirias.kuleuven.be/retrieve/515945), high · primary; limit: own inference, medium |
| 175–178 | Wavelet method detects IMS set 2 at about 3.8 days | No gain over plain RMS, which alarms at about 89 h, or 3.7 days. | own comparison, §1.1 |
| 286, 289, 291 | ISO/CD 13379-2 under development; ISO 13373-9 (2017), part 8 at AWI; ISO 20816-1:2016 as current | 13379-2 revision cancelled; ISO 13373-9:2026 published, part 8 deleted; ISO 20816-1:2026 published. | [88028](https://www.iso.org/standard/88028.html), [86668](https://www.iso.org/standard/86668.html), [78145](https://www.iso.org/standard/78145.html), [SC 2 catalogue](https://www.iso.org/committee/51472/x/catalogue/); medium-high · secondary |
| 291, 325–330, 366–367 | ISO/FDIS 20816-3 Ed. 2 in approval, effect on zone values unknown; small machines not covered; ALARM/TRIP overrides "per 6.5" | Published in October 2026. No change to Group 1/2 values is listed (inference, Annex A unread). Machines up to 15 kW are covered as Group 3. TRIP limits are no longer recommended in 6.5.3. | [BSI preview](https://www.normadoc.com/media/file/0f/6e/fa1e33943a04e10da5a955000695.pdf), high · primary; see source caveat in §2 |
| 296 | OPC 40001-1 1.04.2 dated 7 October 2026 | The reference page says 1 November 2026. | [OPC](https://reference.opcfoundation.org/specs/OPC-40001-1), high · primary |
| 451 | Zaidi: "strict one-class protocol" on Paderborn | Folds are split by recording, not by bearing. | [Zaidi 2026](https://shura.shu.ac.uk/37786/1/processes-14-02452.pdf), high · primary |
| 465–467 | No head-to-head study on handcrafted features | Holds for the full set only. Brito 2022 compares IF, kNN, robust covariance, LOF and OC-SVM. | [Brito 2022](https://arxiv.org/abs/2102.11848), high · primary |
| 467–468, 1102 | "PCA/SPE and OC-SVM at or above IF, LOF consistently weakest" | Withdraw as a general ranking. The parts on OC-SVM and on LOF are each contradicted by at least two studies. | §3, high · primary |
| 524–525, 1108 | POT/SPOT is "the evidence-backed default" | An option when about 1 000 clean healthy scores exist; unproven on bearing indicators. | §3, own reading |
| 57–59, 694–698, 1103, 1118–1120 | 90 % RUL band covers about 75–80 % | Describes the older code. Now 91 % with 1 000 seeds, on a linear trend with white noise only. | own runs, §4 |
| 571–573, 1194 | PRONOSTIA condition 3 unresolved | 1 500 rpm / 5 000 N, as the landscape review says. | [Nectoux 2012](https://hal.science/hal-00719503/document), high · primary |
| 653–654 | Wheel motors: 20–30 % overhaul-cost savings | "Potential" savings identified by a model. | [Jardine 2001](https://doi.org/10.1108/EUM0000000006007), high · secondary |
| 654–655 | No 2023–2026 Weibull-PHM paper reached | Several exist, none with a leakage-free multi-unit field test and a realised cost. | §4, medium |
| 721 | PHMForge as a preprint with 80.8 % | Listed by its authors as a NeurIPS 2026 poster; 61 of 99 scenarios have known issues. | [dataset card](https://huggingface.co/datasets/ibm-research/PHMForge), high · primary (poster: medium) |
| 743–746 | PdM MCP: 34/44; 2 of 4 healthy baselines | Superseded: no single fault type singled out on any of 44 records; 3 of 4 healthy baselines list bearing candidates. It never tested an LLM. | [README](https://github.com/LGDiMaggio/predictive-maintenance-mcp#benchmark), high · primary, self-eval |
| 755–756, 1042–1043 | No independent evaluation of an LLM on real maintenance decisions; Shin et al. as the only controlled technician experiment | The first is still true. Löwhagen et al. (19 people, own tool, scenario tasks) is a second controlled experiment. | [ETH copy](https://doi.org/10.3929/ethz-b-000745594), high · primary |
| 761–762 | AssetOpsBench tops out at 65 % | True for the models in that paper. An outside run found up to 88.4 % on 112 filtered tasks; not comparable one to one. | [arXiv 2610.05640](https://arxiv.org/abs/2610.05640), high · primary, preprint |
| 784 | Fabricated citations about 18 % with GPT-4 | Historical; about 0–1 % for two current models. | [arXiv 2612.14811](https://arxiv.org/abs/2612.14811), high · primary, preprint |
| 862, 912–913 | `onnxruntime-node` 1.30.0 current; toolkit held at 1.24.3 | 1.31.1 is current, and the lockfile holds it. | [npm](https://registry.npmjs.org/onnxruntime-node), high · primary; code |
| 880–882 | WASM backend is "the maintained fallback"; 10.3 vs 893.5 ms | No release since October 2024 either. Those are Chrome figures; Node: 64.2 vs 1 404 ms. | [README](https://github.com/tensorflow/tfjs/blob/master/tfjs-backend-wasm/README.md), high · primary |
| 979–980 | No 2023–2026 test separates benign shift from degradation | One preprint offers one, given healthy data from several conditions and units, and proves when it is impossible. | [arXiv 2612.06701](https://arxiv.org/pdf/2612.06701), medium-high, one preprint |
| 1014 | Re-baselining "never automatic" | Holds for slow wear. For faults much faster than the drift, slow adaptation cut false alarms from 189 to 4, at more missed faults. | [arXiv 2406.08030](https://arxiv.org/html/2406.08030v2), medium |
| 1016 | "Domain adaptation often hurts" | Right for artificial to real damage. Across conditions of one rig it helps, and 38–46 % of the gain is plain standardisation. | [arXiv 2612.03549](https://arxiv.org/pdf/2612.03549), medium-high |
| 1028–1029 | Lab-to-field studies are emulated or single-site | True for vibration, not for process and SCADA signals. | §7.2, high · primary |
| 1029–1036 | Gains of vibration foundation models | These are self-evaluations; two outside re-runs score lower. | [arXiv 2612.24409](https://arxiv.org/pdf/2612.24409), medium, preprint |
| 1052–1057 | Ranking of explanation forms | Add: a wrong explanation can be worse than none. | [arXiv 2310.01220](https://arxiv.org/abs/2310.01220), high · primary |
| 1339–1340 | Lead time in hours: none found | Two exist for IMS ([Sensors 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11014231/), [Applied Sciences 2023](https://www.mdpi.com/2076-3417/13/10/5977)), without a matched false-alarm rate. | high and medium · primary |

---

## Caveats

1. **ISO 20816-3:2026 rests on a foreword from an awkward source.** It was read
   in a BSI preview hosted by the reseller Normadoc, whose robots.txt blocks
   Anthropic's crawlers by name. This was noticed only after the download, and
   nothing further was fetched there. Confirm it in a browser before citing it.
   The unchanged Group 1 and 2 values are an inference from the change list, not
   a reading of Annex A.
2. **iso.org was readable only through cached search summaries,** which can lag
   the live pages. ISO 17359 §8.10 and ISO 13381-1:2025 are quoted second-hand.
3. **Many key findings rest on preprints or self-evaluations,** tagged as such.
   Most weight lies on arXiv 2612.06701 (thresholds, regimes) and on the
   calibration archive for exponential fits, by one author and two weeks old.
4. **Many results have n = 1:** one crane fault, one hydropower unit, one
   abnormal traction-motor bearing; four controls in Löwhagen's study.
5. **Own derivations are not literature:** the joined XJTU-SY table, the
   averages for the gearbox paper, the coverage simulation, the slope range from
   NASA's limits and every sentence marked *own*. The 91 % and 99 % coverage of
   the RUL band holds for a linear trend with white noise only.
6. **Search and process.** IEEE Xplore, Scopus and Web of Science were not
   searched; "not found" means not found in what was searched. Refused downloads
   were not circumvented (Cummins, both Dutta papers). One researcher worked on
   each topic. Toolkit statements describe an uncommitted tree.

---

## Open questions

What remains, under the old numbers:

1. Envelope against RMS lead times over many bearings, at one false-alarm rate
   and with limits fixed beforehand, also on PRONOSTIA and in the field.
2. Fixed band, fast kurtogram, autogram, infogram and an envelope-validated scan
   on the same non-CWRU data, with detection counts.
3. Table A.3 of ISO 20816-3:2026; the new "shall" items of ISO 13381-1:2025;
   re-baselining in the body of ISO 13379-1:2025.
4. EIF, PCA T²/SPE and Matrix Profile against IF and Mahalanobis, split by
   bearing; POT/GEV against sigma and percentile limits.
5. Audited savings from cost-optimal replacement; a repeat of the 22 %/45 %
   coverage.
6. A measured rate of invented fault facts; a faithful replication of PHMForge.
7. One vibration model on all three boards; one model on `tfjs-node`, WASM, ORT.
8. Drift detectors on vibration features; the cost of a wrong re-baseline.
9. Field validation of a vibration method at several sites; a neutral test of
   vibration foundation models; transfer between different gearboxes.
10. Maintenance professionals judging real alarms; the results of Cummins 2026.

---

## Sources

Links stand next to the claims; these sources carry the conclusions.

**Peer-reviewed or official:**

- Vibration: Sensors 24(7):2138, 2024 — https://pmc.ncbi.nlm.nih.gov/articles/PMC11014231/ · Sensors 23(3):1110, 2023 — https://pmc.ncbi.nlm.nih.gov/articles/PMC9919083/ · Entropy 24(3):310, 2022 — https://pmc.ncbi.nlm.nih.gov/articles/PMC8947004/ · Gousseau et al., CM 2016 — https://hal.science/hal-01715193 · Sacerdoti et al., Applied Sciences 13(10):5977, 2023 — https://www.mdpi.com/2076-3417/13/10/5977 · Applied Sciences 14(1):436, 2024 — https://www.mdpi.com/2076-3417/14/1/436 · Applied Sciences 13(13):7424, 2023 — https://www.mdpi.com/2076-3417/13/13/7424 · Dahabiah, WSEAS Trans. Computers 25, 2026 (low-tier journal) — https://wseas.com/journals/computers/2026/a245105-012(2026).pdf
- Band selection: Mauricio et al., J. Eng. Gas Turbines Power, 2018 — https://lirias.kuleuven.be/retrieve/515945 · WLERgram, Sensors 26(7):2066, 2026 — https://pmc.ncbi.nlm.nih.gov/articles/PMC13074464/ · Unread: Smith et al., MSSP 134:106303 — https://doi.org/10.1016/j.ymssp.2019.106303 · Chen et al., ISA Trans. 127 — https://doi.org/10.1016/j.isatra.2021.08.025 · Fast Eserogram, MSSP 2026 — https://doi.org/10.1016/j.ymssp.2025.113632
- Standards: ISO 20816-3:2026 foreword (BSI preview, see Caveat 1) — https://www.normadoc.com/media/file/0f/6e/fa1e33943a04e10da5a955000695.pdf · ISO/TC 108/SC 2 catalogue — https://www.iso.org/committee/51472/x/catalogue/ · ISO 17359:2018 sample — https://cdn.standards.iteh.ai/samples/71194/c551f4c170654bb19be2ee017d144969/ISO-17359-2018.pdf · ISO/FDIS 13379-1 sample — https://cdn.standards.iteh.ai/samples/iso/iso-fdis-13379-1/cb495a03fbfd4181b6c19d28ca1afb88/iso-fdis-13379-1.pdf
- Detectors and thresholds: Brito, Susto, Brito & Duarte, MSSP, 2022 (arXiv text) — https://arxiv.org/abs/2102.11848 · Hydropower, Sensors 26(23):7686, 2026 — https://doi.org/10.3390/s26237686 · Traction motor, Sensors 26(15):4891, 2026 — https://doi.org/10.3390/s26154891 · Induction motor, Electronics 15(24):5820, 2026 — https://doi.org/10.3390/electronics15245820 · Technologies 14(12):871, 2026 — https://doi.org/10.3390/technologies14120871 · Baltoiu & Dumitrescu, Applied Sciences 15(20):10912, 2025 — https://doi.org/10.3390/app152010912 · Zaidi et al., Processes 14(15):2452, 2026 — https://shura.shu.ac.uk/37786/1/processes-14-02452.pdf · Marhadi & Skrimpas, IJPHM 6(4), 2015 — https://papers.phmsociety.org/index.php/ijphm/article/view/2291 · PCA on a gearbox, PLOS ONE 21(5):e0348497, 2026 — https://doi.org/10.1371/journal.pone.0348497 · Cobot, Sensors 26(21):6746, 2026 — https://doi.org/10.3390/s26216746
- Prognostics: Nectoux et al., PRONOSTIA, 2012 — https://hal.science/hal-00719503/document · Zhang et al., Mathematics 11(8):1837, 2023 — https://www.mdpi.com/2227-7390/11/8/1837 · Godoy et al., Applied Sciences 14(13):5514, 2024 — https://www.mdpi.com/2076-3417/14/13/5514 · Embarki et al., JESA, 2026 — https://www.iieta.org/journals/jesa/paper/10.18280/jesa.590321 · Keno & Szpytko, Transport Problems, 2026 — https://doi.org/10.20858/tp.2026.21.4.18 · Vlcek, Hendricks & Zaretsky, NASA/TM-2003-212186 — https://ntrs.nasa.gov/api/citations/20030093532/downloads/20030093532.pdf · Olteanu & Freeman, Virginia Tech TR 08-4 — https://www.stat.vt.edu/content/dam/stat_vt_edu/graphics-and-pdfs/research-papers/Technical_Reports/TechReport08-4.pdf · Wang, Vidal & Pozo, PHME 2026 — https://papers.phmsociety.org/index.php/phme/article/download/4902/2943
- LLMs and explanations: Löwhagen, Schwendener & Netland, IJPR, 2025 — https://doi.org/10.1080/00207543.2025.2527368 · Senoner et al., Scientific Reports, 2024 — https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11681242/ · Müller, Reindel & Stadtfeld, Human Factors and Ergonomics in Manufacturing & Service Industries 34(5), 2024 — https://arxiv.org/abs/2310.01220 · Dutta et al., J. Cognitive Engineering and Decision Making 19(4), 2025 — https://doi.org/10.1177/15553434251338433
- Edge: MLPerf Tiny v1.4 — https://mlcommons.org/2026/07/mlperf-tiny-v1-4-results/ · ONNX Runtime on npm — https://registry.npmjs.org/onnxruntime-node · tfjs-node on npm — https://registry.npmjs.org/@tensorflow/tfjs-node · CPUID dump N305 — https://github.com/InstLatx64/InstLatx64/blob/master/GenuineIntel/GenuineIntel00B06E0_AlderLakeN_03_CPUID.txt
- Drift and transfer: CAA Paper 2011/01, 2012 — https://caa.co.uk/publication/download/14298 · Donné et al., PHME 2026 — https://papers.phmsociety.org/index.php/phme/article/download/4880/2954 · Michau & Fink, 2019 — https://arxiv.org/pdf/1907.09204 · Roelofs, Gück & Faulstich, Energy and AI, 2024 — https://arxiv.org/pdf/2404.03011 · Ji et al., PHMAP 2025 — https://papers.phmsociety.org/index.php/phmap/article/download/4519/phmap_25_4519

**Not peer-reviewed (preprints, theses, archives, repositories):**

- Zschetzsche et al., crane band selection, 10 Dec 2026 — https://arxiv.org/abs/2612.17033 · Stammler et al., WES Discussions, 2026 — https://wes.copernicus.org/preprints/wes-2026-81/
- Chen, Zhang & Chen, 8 Dec 2026 — https://arxiv.org/pdf/2612.06701 · E-transaxle, 2026 — https://arxiv.org/abs/2609.22172 · TPA-AD, 2026 — https://arxiv.org/abs/2606.04073 · PVBoost, 2026 — https://arxiv.org/abs/2612.04721
- Ajoy, calibration archive, Zenodo, 7 Dec 2026 — https://doi.org/10.5281/zenodo.24909209 · Gunasekara, Tampere University, Master's thesis, 2026 — https://trepo.tuni.fi/handle/10024/238191
- Kim, "When LLMs Sit Above Diagnostic Tools", 2026 — https://arxiv.org/abs/2610.05031 · AssetOpsBench security study, 2026 — https://arxiv.org/abs/2610.05640 · IndustryBench, 2026 — https://arxiv.org/abs/2605.10267 · "The Shelf Life of LLM Findings", 2026 — https://arxiv.org/abs/2612.14811 · PHMForge dataset card — https://huggingface.co/datasets/ibm-research/PHMForge · Cummins, dissertation, 2026 — https://scholarsjunction.msstate.edu/td/6882
- crtdrops, Pi 5/N100 raw data, 2026 — https://crtdrops.mx/datos/round1/ · INT8 on edge CPUs, 2026 — https://arxiv.org/abs/2609.16085 · 1-D CNN on Pi 5, 2026 — https://arxiv.org/abs/2612.23637
- Tveten & Stakkeland, ship motors — https://arxiv.org/html/2406.08030v2 · PhysFD, 2026 — https://arxiv.org/pdf/2612.24409 · FreqCondNorm, 2026 — https://arxiv.org/pdf/2609.20535 · "The Hidden Adapter", 2026 — https://arxiv.org/pdf/2612.03549
