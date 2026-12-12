# Phase 3 report: Behaviour Controller ML pipeline

**Status:** implemented in `ml/` (Python 3.13 locally, 3.12 in CI; PyTorch 2.15, Transformers 4.57). It
includes one reproducible baseline checkpoint per encoder and an encoder benchmark. **The baseline is
research-only:** its training labels are LLM-drafted and not human-reviewed. Integration with the server
is Phase 4.

## What was built

| Area | Files | Notes |
|---|---|---|
| Label taxonomy | `ml/sf_behaviour/labels.py` | Brief §5 labels (`labels-v1`). See label types below |
| Schemas | `ml/schemas/record.v1.json`, `ml/schemas/behaviour_output.v1.json` | Training record schema (brief §6) and output contract (brief §5, plus `schema_version` and `fallback`) |
| Licence manifest | `ml/data/sources.json`, `ml/sf_behaviour/manifest.py` | Every dataset and encoder is recorded. See dataset rules below |
| Data | `ml/data/seed/seed_v1.jsonl`, `ml/data/heldout/hinglish_heldout_v1.jsonl` | Seed: 206 records / 194 conversations (en 63, hinglish 73, hi 27, mixed 1 in train). Held-out: 62 Hinglish/Hindi records written separately |
| Preprocessing | `ml/sf_behaviour/preprocess.py` | Schema plus rule validation with file:line errors, and NFC-only normalization. See preprocessing details below |
| Model | `ml/sf_behaviour/model.py` | Pretrained encoder → masked mean pooling → per-dimension feature standardisation (fitted on train) → shared projection (dropout, linear, GELU) → 5 heads |
| Loss | `ml/sf_behaviour/losses.py` | Masked BCE, masked CE and masked Smooth L1. See loss details below |
| Training | `ml/sf_behaviour/train.py` | Frozen-encoder baseline with features cached once. See training details below |
| Evaluation | `ml/sf_behaviour/metrics.py`, `evaluate.py`, `report.py` | Macro/micro F1, per-class P/R/F1, confusion matrices, MAE against a constant-mean baseline, distribution checks, ECE before and after calibration, fallback rate |
| Inference | `ml/sf_behaviour/predict.py` | Output contract. Multi-label decoding uses labels above the threshold, else the top-1 label; evaluation uses the same decoding |
| Artifacts | `ml/sf_behaviour/artifact.py`, `ml/artifacts/` | Heads-only safetensors (≈0.9 MB), with config, label lists, temperature and a SHA-256 checksum. Loading refuses mismatched labels or checksums |
| CLIs | `ml/scripts/{prepare,train,predict,benchmark_encoders}.py` | |
| CI | `.github/workflows/test.yml` job `ml` | CPU torch; downloads tokenizers only; `SF_REQUIRE_TOKENIZERS=1` so the tokenizer tests can't silently skip |

**Label types**

- Emotions and user intents are **multi-label**, because several can apply at once.
- Response intent and urgency are **single-label**, so each reply has one primary job.
- There are 8 regression scores in [0, 1].

**Dataset rules**

- `prepare` refuses any source that isn't in the manifest, and any `eval_only` source in training.
- `--mode commercial` also refuses unverified licences and labels that are not human-reviewed.
- PersonaChat, Blended Skill Talk and SODA are listed as **UNVERIFIED**, and were not downloaded or imported.

**Preprocessing**

- Normalization is NFC only: emojis, ZWJ/ZWNJ, casing and code-switching are kept, and nothing is translated.
- Exact duplicates are removed, plus near-duplicate conversations (5-gram Jaccard ≥ 0.9 after casefolding and squeezing letter repeats).
- Splits are by conversation and checked for leakage.
- The held-out set is checked against training data for overlap.

**Loss**

- Masked BCE for emotions and intents, masked cross-entropy for response intent and urgency, masked Smooth L1 for each score.
- A task with no labels in a batch contributes 0, not NaN.
- Per-task loss shares are logged.

**Training**

- Frozen-encoder baseline, with encoder features cached once.
- Optional fine-tuning of the top layers (encoder learning rate 2e-5).
- AdamW, gradient clipping, early stopping on validation loss.
- Temperature scaling for the response-intent confidence.
- Deterministic seeding.

**Labels and masks.** All seed and held-out labels are `llm_proposed`: drafted by Claude, not reviewed.

- **`diversity` has no labels:** it describes replies, not user messages. Its head outputs a declared default of 0.3.
- **Some labels are missing:** romance is missing on ~18% of records and expressiveness on ~15%, as an annotator would leave them. The masks handle this.

**Encoders.** Both are pinned to exact Hugging Face revisions:

- XLM-R Base `e73636d…`, MIT, safetensors.
- MuRIL `afd9f36…`, Apache-2.0, per the model card. MuRIL publishes only `pytorch_model.bin`, which is loaded with `weights_only=True` (torch ≥ 2.6) so it can't execute code.

## Encoder benchmark (brief §5)

- **Setup:** frozen encoder and head-only baseline, on one fixed split, with 3 seeds each.
- **Selection rule:** chosen before running: mean of held-out response-intent macro F1 and emotion macro F1.
- **Full tables:** `ml/artifacts/encoder-benchmark.md`.

| Held-out Hinglish/Hindi (n = 62), mean ± std | XLM-R Base | MuRIL |
|---|---|---|
| Response-intent macro F1 | 0.659 ± 0.006 | **0.744 ± 0.022** |
| Response-intent accuracy | 0.672 ± 0.008 | **0.737 ± 0.033** |
| Emotion macro F1 | 0.239 ± 0.008 | **0.271 ± 0.038** |
| User-intent macro F1 | **0.494 ± 0.028** | 0.433 ± 0.016 |
| Urgency accuracy | 0.860 ± 0.015 | 0.855 ± 0.013 |
| Score MAE (mean of 7 heads) | 0.106 ± 0.003 | **0.100 ± 0.003** |
| ECE after calibration | 0.121 ± 0.004 | **0.093 ± 0.009** |

**Selected: MuRIL** (`ml/artifacts/behaviour-v0-baseline-muril`, seed 13).

This is weak evidence. Validation has 19 records and test 23. XLM-R is better on validation emotions and
held-out user intents. The ranking should be re-checked on a larger, human-reviewed held-out set.

Tokenization of the held-out messages:

| | Tokens per word, Hindi | Tokens per word, Hinglish | Unknown-token rate, Hindi | Unknown-token rate, Hinglish |
|---|---|---|---|---|
| MuRIL | 1.21 | 1.31 | 0.54% | 2.66% |
| XLM-R | 1.31 | 1.50 | 0.00% | 0.16% |

MuRIL's unknown tokens are mostly emojis.

Selected baseline on the held-out set:

| Metric | Value |
|---|---|
| Response-intent accuracy | 0.694 |
| Response-intent macro F1 | 0.714 |
| Emotion macro F1 | 0.217 |
| User-intent macro F1 | 0.420 |
| Urgency accuracy | 0.839 |
| Fallback rate | 6.5%: accuracy 0.71 when confident, 0.50 when it falls back |

Every regression head beats predicting the label mean. Two examples: teasing MAE 0.066 vs 0.137, and
romance 0.049 vs 0.115. Curiosity only barely: 0.119 vs 0.127.

## Problems found and fixed during the phase

1. **Evaluation didn't match inference.** Evaluation counted only labels above 0.5, but the predictor always returns at least the top label. The first benchmark therefore under-reported emotion F1 (0.14). Both now share `decode_multilabel`. The run was stopped and repeated.
2. **Results didn't reproduce across processes.** Heads were initialised before seeding, so their starting weights depended on how much randomness encoder loading had consumed (fresh download vs cache). The model is now seeded right before the heads are built, and a regression test covers it. Verified: retraining MuRIL seed 13 in a new process gives byte-identical heads and identical metrics.
3. **MuRIL collapsed in the first complete benchmark.** It predicted one class, with 100% fallback on seed 13. Its weights did load correctly (no missing keys). The cause is its mean-pooled features: tiny and almost parallel (cosine 0.989 between unrelated messages, per-dimension std 0.002). The fix is per-dimension feature standardisation fitted on training data, applied to both encoders and saved with the heads. That first, unusable MuRIL result is reported here, not hidden.
4. **A Phase 2 test was flaky (found by this PR's CI).** Suggested memories were listed by `createdAt` only, so two created in the same millisecond could swap order between `/suggestions` and `/keep 1`. The list now has a stable tiebreak (`id`), and the test uses explicit timestamps. Server suite: 176 passed locally after the fix.

## Commands executed and results

| Command | Result |
|---|---|
| `python -m pytest -m "not tokenizers"` (during development) | 51 passed |
| `SF_REQUIRE_TOKENIZERS=1 python -m pytest -ra` (full ML suite, after the final benchmark) | **64 passed**, 0 failed, 0 skipped |
| `python scripts/prepare.py` | 206 → 206 kept, 0 duplicates; 164/19/23 records; held-out 62; licence warning: research-only |
| `python scripts/prepare.py --mode commercial` | Refused, as intended: `labels are 'llm_proposed'; commercial training needs human review` |
| `python scripts/benchmark_encoders.py` | Completed (≈2 GB of encoder weights downloaded once; each run takes seconds on CPU once features are cached) |
| `python scripts/train.py configs/baseline-muril.json <tmp>` | Byte-identical to the committed checkpoint |

Brief §12-A/§12-B coverage (`ml/tests/`):

| Requirement | Tests |
|---|---|
| Schema | `test_every_committed_record_validates`, `test_invalid_records_are_rejected` (6 cases), `test_jsonl_errors_name_file_and_line` |
| Missing labels | `test_missing_labels_are_masked_not_zero`, `test_seed_data_really_has_missing_labels` |
| Role/order | `test_roles_and_turn_order_are_preserved`, `test_model_input_puts_latest_message_first…` |
| Deduplication | `test_exact_and_near_duplicates_are_flagged`, `test_committed_seed_data_has_no_duplicates` |
| Leakage | `test_split_is_by_conversation_with_no_leakage`, `test_leak_detector_catches_a_leak`, `test_prepared_data_keeps_heldout_out_of_training`, `test_prepare_refuses_heldout_*` (2) |
| Tokenizer | `test_encoder_tokenizers_keep_every_language`: XLM-R and MuRIL × Hindi, Romanized Hindi, English, emoji, mixed (10) |
| Licence manifest | `test_every_source_records_*`, `test_unverified_sources_are_blocked…`, `test_unreviewed_llm_labels_are_blocked…`, `test_unknown_source_and_bad_manifest…` |
| Shape | `test_every_head_has_the_documented_shape_and_range`, `test_mean_pooling_ignores_padding` |
| Masking | `test_masked_labels_contribute_zero_loss…` (12 tasks), `test_partially_masked_task_only_uses_unmasked_rows` |
| Backprop | `test_one_batch_backprops_with_finite_loss_and_gradients` |
| Multi-task | `test_all_heads_receive_gradients_and_can_train` (every task's loss decreases) |
| Inference contract | `test_inference_output_matches_the_versioned_contract`, `test_artifact_roundtrip…` |
| Confidence fallback | `test_low_confidence_falls_back_to_conservative_signals` |
| Reproducibility | `test_fixed_seed_and_config_reproduce_the_evaluation`, `test_head_initialisation_ignores_earlier_randomness` |

The server suite (Node) is unchanged by this phase. It runs in the same CI workflow.

## Not run / not verified

- **Fine-tuning encoder layers: NOT RUN.** It's implemented and unit-tested with the tiny encoder (selective unfreezing), but needs a GPU for the real encoders.
- **Human review of labels: NOT DONE.** Every number above measures agreement with LLM-drafted labels, not with people.
- **PersonaChat / Blended Skill Talk / SODA: NOT IMPORTED.** Their licences aren't verified, and I didn't write importers for formats I haven't inspected.
- **Brief §12-C scenario suite: Phase 4.** It needs the server integration and policy layer.

## Known limitations

- **Small data:** 164 training records. The metrics are a pipeline check and a rough encoder comparison, not product-quality evidence.
- **Emotion detection is weak:** macro F1 ≈ 0.2–0.3 over 12 labels with few examples each.
- **A request for space was missed in a spot check:** the baseline read "mujhe kuch din akela chhod do please" as `sharing`, not `requesting_space`, though its teasing and romance scores stayed low. The Phase 4 server policy must detect requests for space, distress and anger with its own rules and not rely on this model.
- **Calibration:** temperature scaling on 19 validation records didn't improve it (held-out ECE 0.082 → 0.083).
- **One task dominates training:** response intent accounts for 30% of the training loss. Task weights are configurable but not tuned.
- **Serving:** MuRIL (≈240M parameters) can't run on the 512 MB free Render instance. The plan's approach stands: a TypeScript contract with a rules implementation in the server, and this model as an optional separate service.

## Next: Phase 4 (integration)

- **TypeScript side:** `BehaviourSignals` contract in `packages/shared`, mirroring `behaviour_output.v1.json`, with a test that keeps the label lists in sync.
- **Rules controller and policy:** a rules-based `behaviour-rules-v1` controller, then a post-prediction policy for distress, anger, space and boundaries, plus the low-confidence fallback.
- **Prompt and caching:** behaviour signals and the user's behaviour profile go into the prompt builder, with the Redis `user:{id}:behaviour` cache.
- **Feedback and tests:** feedback events, and the brief's §12-C scenario tests and §12-G tests with a mocked LLM.
