# Evaluation report: behaviour-v0-baseline-muril

- Encoder: `google/muril-base-cased` @ `afd9f36c7923d54e97903922ff1b260d091d202f` (frozen)
- Training mode: **research**; best epoch 10 of 18; temperature 0.8199; 6.5 s on CPU
- Data: 164 train / 19 validation / 23 test records; held-out Hinglish/Hindi set: 62 records (never trained on)

**Licence/annotation warnings (this artifact is research-only):**
- sf_seed_v1: labels are llm_proposed (not human-reviewed); model is research-only

## Headline

| split | n | emotion_macro_f1 | intent_macro_f1 | response_intent_accuracy | response_intent_macro_f1 | urgency_accuracy | regression_mean_mae | ece_after_calibration | fallback_rate |
|---|---|---|---|---|---|---|---|---|---|
| validation | 19 | 0.264 | 0.584 | 0.684 | 0.647 | 0.842 | 0.098 | 0.204 | 0.053 |
| test | 23 | 0.263 | 0.385 | 0.652 | 0.575 | 0.913 | 0.119 | 0.146 | 0.043 |
| heldout_hinglish | 62 | 0.217 | 0.420 | 0.694 | 0.714 | 0.839 | 0.101 | 0.083 | 0.065 |

## Held-out Hinglish/Hindi: response intent per class

| class | precision | recall | f1 | support |
|---|---|---|---|---|
| emotional_support | 0.429 | 0.429 | 0.429 | 7 |
| casual_chat | 0.750 | 0.375 | 0.500 | 8 |
| celebration | 1.000 | 0.714 | 0.833 | 7 |
| playful_banter | 0.714 | 1.000 | 0.833 | 5 |
| romantic_response | 1.000 | 1.000 | 1.000 | 4 |
| ask_followup | 0.833 | 0.833 | 0.833 | 6 |
| give_advice | 0.833 | 0.833 | 0.833 | 6 |
| apologize | 1.000 | 0.750 | 0.857 | 4 |
| disagree_respectfully | 0.333 | 0.500 | 0.400 | 4 |
| comfort | 0.444 | 0.667 | 0.533 | 6 |
| share_character_story | 0.800 | 0.800 | 0.800 | 5 |

## Held-out: emotions per class

| emotion | precision | recall | f1 | support |
|---|---|---|---|---|
| happy | 0.818 | 0.947 | 0.878 | 19 |
| sad | 0.400 | 0.600 | 0.480 | 10 |
| angry | 0.000 | 0.000 | 0.000 | 1 |
| anxious | 0.333 | 0.100 | 0.154 | 10 |
| excited | 0.000 | 0.000 | 0.000 | 7 |
| lonely | 0.500 | 0.250 | 0.333 | 4 |
| confused | 0.000 | 0.000 | 0.000 | 7 |
| neutral | 0.583 | 0.500 | 0.538 | 14 |
| frustrated | 0.222 | 0.222 | 0.222 | 9 |
| disappointed | 0.000 | 0.000 | 0.000 | 3 |
| grateful | 0.000 | 0.000 | 0.000 | 2 |
| embarrassed | 0.000 | 0.000 | 0.000 | 2 |

## Held-out: regression heads (MAE vs predicting the label mean)

| head | n | MAE | constant-baseline MAE | label mean/std | pred mean/std |
|---|---|---|---|---|---|
| emotion_intensity | 62 | 0.124 | 0.182 | 0.504/0.224 | 0.510/0.155 |
| empathy | 62 | 0.118 | 0.170 | 0.598/0.211 | 0.634/0.189 |
| playfulness | 62 | 0.132 | 0.242 | 0.307/0.272 | 0.311/0.256 |
| romance | 48 | 0.049 | 0.115 | 0.100/0.203 | 0.114/0.194 |
| teasing | 62 | 0.066 | 0.137 | 0.116/0.195 | 0.124/0.164 |
| curiosity | 62 | 0.119 | 0.127 | 0.507/0.186 | 0.521/0.131 |
| expressiveness | 52 | 0.096 | 0.149 | 0.601/0.177 | 0.569/0.148 |
| diversity | 0 | – | – | – | – (no labels: outputs a fixed default) |

## Held-out: confidence

- Expected calibration error: 0.082 before, 0.083 after temperature scaling (T = 0.8199).
- Fallback threshold 0.35: 0.065 of messages fall back to conservative signals; response-intent accuracy 0.707 when confident vs 0.500 when falling back.

## Task loss share (training)

| task | share |
|---|---|
| response | 0.302 |
| emotion | 0.166 |
| intent | 0.135 |
| urgency | 0.106 |
| playfulness | 0.054 |
| curiosity | 0.045 |
| empathy | 0.043 |
| teasing | 0.042 |
| emotion_intensity | 0.040 |
| romance | 0.035 |
| expressiveness | 0.032 |
| diversity | 0.000 |

Full numbers, confusion matrices and reliability tables are in `metrics.json`.
