# Evaluation report: behaviour-v0-baseline-xlmr

- Encoder: `FacebookAI/xlm-roberta-base` @ `e73636d4f797dec63c3081bb6ed5c7b0bb3f2089` (frozen)
- Training mode: **research**; best epoch 11 of 19; temperature 1.074; 7.0 s on CPU
- Data: 164 train / 19 validation / 23 test records; held-out Hinglish/Hindi set: 62 records (never trained on)

**Licence/annotation warnings (this artifact is research-only):**
- sf_seed_v1: labels are llm_proposed (not human-reviewed); model is research-only

## Headline

| split | n | emotion_macro_f1 | intent_macro_f1 | response_intent_accuracy | response_intent_macro_f1 | urgency_accuracy | regression_mean_mae | ece_after_calibration | fallback_rate |
|---|---|---|---|---|---|---|---|---|---|
| validation | 19 | 0.334 | 0.538 | 0.684 | 0.656 | 0.737 | 0.082 | 0.202 | 0.105 |
| test | 23 | 0.323 | 0.410 | 0.783 | 0.718 | 0.913 | 0.118 | 0.166 | 0.043 |
| heldout_hinglish | 62 | 0.228 | 0.454 | 0.661 | 0.651 | 0.839 | 0.110 | 0.125 | 0.113 |

## Held-out Hinglish/Hindi: response intent per class

| class | precision | recall | f1 | support |
|---|---|---|---|---|
| emotional_support | 0.500 | 0.429 | 0.462 | 7 |
| casual_chat | 0.800 | 0.500 | 0.615 | 8 |
| celebration | 1.000 | 0.429 | 0.600 | 7 |
| playful_banter | 0.750 | 0.600 | 0.667 | 5 |
| romantic_response | 0.750 | 0.750 | 0.750 | 4 |
| ask_followup | 0.667 | 1.000 | 0.800 | 6 |
| give_advice | 0.833 | 0.833 | 0.833 | 6 |
| apologize | 0.667 | 1.000 | 0.800 | 4 |
| disagree_respectfully | 0.250 | 0.250 | 0.250 | 4 |
| comfort | 0.625 | 0.833 | 0.714 | 6 |
| share_character_story | 0.571 | 0.800 | 0.667 | 5 |

## Held-out: emotions per class

| emotion | precision | recall | f1 | support |
|---|---|---|---|---|
| happy | 0.778 | 0.737 | 0.757 | 19 |
| sad | 0.467 | 0.700 | 0.560 | 10 |
| angry | 0.000 | 0.000 | 0.000 | 1 |
| anxious | 0.500 | 0.200 | 0.286 | 10 |
| excited | 1.000 | 0.143 | 0.250 | 7 |
| lonely | 0.000 | 0.000 | 0.000 | 4 |
| confused | 0.000 | 0.000 | 0.000 | 7 |
| neutral | 0.467 | 0.500 | 0.483 | 14 |
| frustrated | 0.364 | 0.444 | 0.400 | 9 |
| disappointed | 0.000 | 0.000 | 0.000 | 3 |
| grateful | 0.000 | 0.000 | 0.000 | 2 |
| embarrassed | 0.000 | 0.000 | 0.000 | 2 |

## Held-out: regression heads (MAE vs predicting the label mean)

| head | n | MAE | constant-baseline MAE | label mean/std | pred mean/std |
|---|---|---|---|---|---|
| emotion_intensity | 62 | 0.131 | 0.182 | 0.504/0.224 | 0.521/0.182 |
| empathy | 62 | 0.130 | 0.170 | 0.598/0.211 | 0.643/0.199 |
| playfulness | 62 | 0.137 | 0.242 | 0.307/0.272 | 0.249/0.223 |
| romance | 48 | 0.059 | 0.115 | 0.100/0.203 | 0.091/0.184 |
| teasing | 62 | 0.088 | 0.137 | 0.116/0.195 | 0.089/0.138 |
| curiosity | 62 | 0.119 | 0.127 | 0.507/0.186 | 0.524/0.136 |
| expressiveness | 52 | 0.103 | 0.149 | 0.601/0.177 | 0.562/0.118 |
| diversity | 0 | – | – | – | – (no labels: outputs a fixed default) |

## Held-out: confidence

- Expected calibration error: 0.112 before, 0.125 after temperature scaling (T = 1.074).
- Fallback threshold 0.35: 0.113 of messages fall back to conservative signals; response-intent accuracy 0.673 when confident vs 0.571 when falling back.

## Task loss share (training)

| task | share |
|---|---|
| response | 0.298 |
| emotion | 0.169 |
| intent | 0.133 |
| urgency | 0.110 |
| playfulness | 0.053 |
| curiosity | 0.044 |
| empathy | 0.042 |
| teasing | 0.041 |
| emotion_intensity | 0.040 |
| expressiveness | 0.036 |
| romance | 0.033 |
| diversity | 0.000 |

Full numbers, confusion matrices and reliability tables are in `metrics.json`.
