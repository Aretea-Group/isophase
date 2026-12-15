# Cross-Source Correlation Benchmark — Dataset Research

**Status:** Research note. Not a PRD. Checked 2026-12-11; no data imported and no benchmark run.
**Scope:** Roadmap §14 "Cross-Source Correlation Benchmark", and the incident-level evaluation §8
says it depends on.
**Would become:** a PRD for the pilot below, plus an ADR amending ADR 001 for telemetry from outside
the Training Lab.

## What to test

Start with one alert and a mixed pool of candidate alerts. Can Isophase link the right alerts across
sources, leave plausible but unrelated activity out, and support each link with the right records?
Keep the existing Microsoft Sentinel Training Lab and its 14 scored scenarios as a regression suite.

## Candidate datasets

| Dataset | Why it fits | Gap |
|---|---|---|
| [Microsoft ExCyTIn-Bench](https://github.com/microsoft/ACESEvals#excytin--incident-response) ([paper](https://arxiv.org/abs/2507.14201), [files](https://huggingface.co/datasets/anandmudgerikar/excytin-bench/tree/main)) | **First choice.** Eight simulated incidents, 57 tables from one controlled Azure tenant, with Sentinel/Defender alert metadata plus endpoint, identity, email and network events. The published examples have alert/entity paths; one connects mail, a risky sign-in and mailbox audit evidence. The ACESEvals CSV/SQL bundle is about 280 MB. | Eight incidents, not hundreds: the questions reuse them. The original evaluation isolates incidents and [alert-only beat alerts plus raw logs on its Q&A](https://arxiv.org/html/2507.14201v2#S4.SS3), so require source citations and mix in distractors for Isophase's test. SQL/CSV needs a narrow KQL fixture adapter. Existing incident grouping and public answer paths can leak answers; keep them on the scoring side. Hugging Face reports one file in the repository as unsafe without naming it, so inspect the bundle before extraction or use and don't execute bundled content blindly. There is also a 1.64 GB `data_anonymized.tar.gz`. **Licence is ambiguous:** the dataset card says CDLA-Permissive-2.0, while `TRANSPARENCY_DOC.md` says MIT and "research purposes only". Resolve this before using it. |
| [Microsoft GUIDE](https://www.kaggle.com/datasets/Microsoft/microsoft-security-incident-prediction) ([paper](https://arxiv.org/abs/2407.09017)) | **Scale and realism for Tier 1.** Production-derived evidence, alerts and existing incident groupings; includes true-positive, benign-positive and false-positive verdicts. Useful for sampling multi-alert incidents alongside same-organization distractors. | No raw telemetry for independent Tier 2 pivots. Published incident membership is a reference grouping, not independent proof of every relationship. Keep grouping and verdict fields hidden; review terms before reuse. |
| [Splunk BOTS v3](https://github.com/splunk/botsv3) | **Vendor diversity.** 320.1 MB pre-indexed dataset with Sysmon, Windows logs, AWS CloudTrail/GuardDuty, Azure AD, Office 365 and network sources; includes a separate Q&A archive. | Older telemetry; requires extraction from Splunk or a separate reader. Verify actual links case by case before scoring. A source list and CTF answers are not a complete alert-grouping answer key. |
| [WitFoo Precinct6 v2.1, small subset](https://huggingface.co/datasets/witfoo/precinct6-cybersecurity) | **Real mixed-stream stress test.** About 2.01M de-identified production events around 1,584 in-window incidents; includes Windows/AD, cloud, firewall and other security streams. The triggering signals can be matched to live rows, with normal traffic in the same time window. | [Vendor-engine labels](https://huggingface.co/datasets/witfoo/precinct6-cybersecurity-100m#ground-truth-and-disposition), not independent analyst truth; an unmatched event is not proved benign. Use for realism, or manually adjudicate a small scored sample. |
| [AIT alerts](https://zenodo.org/records/8263181) and [logs](https://zenodo.org/records/5789064) | Useful later for alert volume and false positives from routine activity across several detectors. | Not the priority: mostly Linux/network lab data, noncommercial terms on the raw logs, and less direct Defender/Sentinel coverage. |

## Smallest useful pilot

1. Select one ExCyTIn incident and retain a bounded window around it. Confirm stable joins across
   three streams (for example mail, identity and cloud audit) and validate a few overlapping
   distractors that share a user, host or IP but do not belong. Treat uncertain links as unscored
   rather than as negatives.
2. Keep the candidate alerts and source identifiers available, but remove precomputed incident
   membership, analyst outcomes, answer paths and evaluator-only data from everything the agent
   sees — the same one-way rule `fixtures/scenarios/` follows (`AGENTS.md`, "Ground truth flows one
   way"). Do not remove ordinary alert metadata and raw evidence that a SOC analyst could see.
   Isophase takes alerts from the primary source only, even though it can query other active
   sources (ADR 011 §4). Start by representing the candidate alerts in the primary mock feed with
   their source preserved; revisit native multi-source alert ingestion separately if needed.
3. **Tier 1:** score precision and recall on alert links (wrong merges and missed links). Compare
   with a cheap same-entity/time-window baseline.
4. **Tier 2:** score links supported by cited event records and correct entity/timestamp joins.
   Keep verdict accuracy and evidence quality separate. Run the same case slice against the current
   baseline and the self-hosted model (roadmap §7); report latency separately.
5. Split by whole incident, not by question. Before calling it a general benchmark, add unseen
   incidents and verify that neither external lookups nor available incident tables give away the
   answers.

First decision after the pilot: whether Isophase needs a better query/evidence workflow, a better
correlation scorer, or both. Do not replace the current suite based on one external incident.
