# Behaviour Controller (ML)

A multi-task model that predicts **response-style signals** for Aanya's next reply: the user's emotions and
intents, the reply's primary intent, urgency, and style scores (empathy, playfulness, romance, teasing,
curiosity, expressiveness, diversity, emotion intensity). It does not write replies. The server applies hard
policy after prediction (for example no teasing or romance when the user is distressed, angry or asks for
space). That integration is Phase 4 of the v2 brief.

## Layout

| Path | What |
|---|---|
| `sf_behaviour/labels.py` | Label taxonomy (`labels-v1`). Emotions and user intents are **multi-label**; response intent and urgency are **single-label** |
| `schemas/record.v1.json` | Training record schema (brief §6). A label that is absent, or `false` in `label_mask`, is missing and never treated as 0 |
| `schemas/behaviour_output.v1.json` | Inference output contract (brief §5) plus `schema_version` and `fallback` |
| `data/sources.json` | Licence manifest for every dataset and encoder. PersonaChat, Blended Skill Talk and SODA are listed but **unverified** and not imported |
| `data/seed/seed_v1.jsonl` | 206 records / 194 conversations in English, Hinglish and Hindi, written for this project |
| `data/heldout/hinglish_heldout_v1.jsonl` | 62 Hinglish/Hindi records, written separately and **never trained on**; checked for overlap with training |
| `sf_behaviour/preprocess.py` | Validation, NFC-only normalization (emojis, ZWJ/ZWNJ, casing and code-switching preserved, no translation), exact and near-duplicate removal, conversation-level splits |
| `sf_behaviour/model.py` | Encoder → masked mean pooling → shared projection → heads |
| `sf_behaviour/losses.py` | Masked BCE (multi-label), masked cross-entropy (single-label), masked Smooth L1 (scores); per-task losses logged |
| `sf_behaviour/train.py` | Frozen-encoder baseline (features cached once), optional top-layer fine-tuning, AdamW, early stopping, temperature calibration |
| `sf_behaviour/predict.py` | Output contract with confidence and a conservative fallback below the threshold |
| `artifacts/` | Baseline head checkpoints, metrics, evaluation reports and the encoder benchmark |

## Data rules

- **Licences:** `prepare` refuses any record whose source is not in `data/sources.json`, and any `eval_only` source in training.
- **Commercial runs:** `--mode commercial` also refuses unverified licences and labels that are not `original` or `human_reviewed`.
- **Seed labels are unreviewed:** all seed labels were drafted by an LLM (`label_provenance: llm_proposed`) and are not human-reviewed. **Every model trained on them is research-only.** To make the seed set usable commercially, a person reviews a representative sample, fixes the labels and marks the records `human_reviewed`.
- **Diversity has no labels:** it is a property of replies, not of the user's message. Its head is trained by nothing and outputs a fixed default (`untrained_head_defaults`).
- **Other missing labels:** romance and expressiveness are missing on some records, and the losses mask them.

## Commands

```bash
cd ml
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest                       # §12-A/B tests (tokenizer tests download a few MB)
.venv/bin/python scripts/prepare.py              # validate, dedupe, licence-check, split → data/processed/
.venv/bin/python scripts/benchmark_encoders.py   # XLM-R vs MuRIL, 3 seeds, saves both baselines
.venv/bin/python scripts/train.py configs/baseline-xlmr.json artifacts/behaviour-v0-baseline-xlmr
.venv/bin/python scripts/predict.py artifacts/behaviour-v0-baseline-xlmr "aaj interview mein reject ho gaya"
```

The baseline trains on CPU in seconds once the encoder weights are downloaded, because the encoder is frozen and its features
are computed once. To fine-tune the top encoder layers (`"unfreeze_top_layers": 2`, encoder learning rate
2e-5), use a GPU. Fine-tuned encoder weights are written next to the heads and are git-ignored.

## Reproducibility

Each artifact's `artifact.json` holds:

- the full config, including the encoder's exact Hugging Face revision;
- the label lists and the calibration temperature;
- a SHA-256 of `heads.safetensors`.

Loading refuses mismatched label versions or checksums. A fixed seed and config reproduce the same
weights and metrics (tested).
