# Encoder benchmark: XLM-R Base vs MuRIL (frozen encoder, head-only baseline)

Same split for every run; seeds [13, 14, 15]; values are mean ± std across seeds.
Selection rule (fixed in advance): highest mean of held-out response-intent macro F1 and emotion macro F1.

**Selected: `behaviour-v0-baseline-muril`**

## validation

| metric | behaviour-v0-baseline-xlmr | behaviour-v0-baseline-muril |
|---|---|---|
| emotion_macro_f1 | 0.355 ± 0.017 | 0.239 ± 0.034 |
| intent_macro_f1 | 0.556 ± 0.044 | 0.562 ± 0.028 |
| response_intent_accuracy | 0.684 ± 0.000 | 0.632 ± 0.043 |
| response_intent_macro_f1 | 0.643 ± 0.018 | 0.585 ± 0.047 |
| urgency_accuracy | 0.807 ± 0.066 | 0.842 ± 0.000 |
| regression_mean_mae | 0.084 ± 0.001 | 0.092 ± 0.004 |
| ece_after_calibration | 0.204 ± 0.039 | 0.204 ± 0.001 |
| fallback_rate | 0.105 ± 0.000 | 0.070 ± 0.025 |

## test

| metric | behaviour-v0-baseline-xlmr | behaviour-v0-baseline-muril |
|---|---|---|
| emotion_macro_f1 | 0.310 ± 0.013 | 0.324 ± 0.051 |
| intent_macro_f1 | 0.369 ± 0.086 | 0.413 ± 0.030 |
| response_intent_accuracy | 0.696 ± 0.071 | 0.725 ± 0.074 |
| response_intent_macro_f1 | 0.604 ± 0.081 | 0.616 ± 0.057 |
| urgency_accuracy | 0.898 ± 0.021 | 0.898 ± 0.021 |
| regression_mean_mae | 0.111 ± 0.005 | 0.113 ± 0.004 |
| ece_after_calibration | 0.214 ± 0.064 | 0.166 ± 0.024 |
| fallback_rate | 0.058 ± 0.021 | 0.029 ± 0.021 |

## heldout_hinglish

| metric | behaviour-v0-baseline-xlmr | behaviour-v0-baseline-muril |
|---|---|---|
| emotion_macro_f1 | 0.239 ± 0.008 | 0.271 ± 0.038 |
| intent_macro_f1 | 0.494 ± 0.028 | 0.433 ± 0.016 |
| response_intent_accuracy | 0.672 ± 0.008 | 0.737 ± 0.033 |
| response_intent_macro_f1 | 0.659 ± 0.006 | 0.744 ± 0.022 |
| urgency_accuracy | 0.860 ± 0.015 | 0.855 ± 0.013 |
| regression_mean_mae | 0.106 ± 0.003 | 0.100 ± 0.003 |
| ece_after_calibration | 0.121 ± 0.004 | 0.093 ± 0.009 |
| fallback_rate | 0.097 ± 0.035 | 0.054 ± 0.008 |

## Tokenization of the held-out set (latest message)

| encoder | language | tokens per word | unknown-token rate |
|---|---|---|---|
| behaviour-v0-baseline-xlmr | hi | 1.31 | 0.00% |
| behaviour-v0-baseline-xlmr | hinglish | 1.5 | 0.16% |
| behaviour-v0-baseline-muril | hi | 1.21 | 0.54% |
| behaviour-v0-baseline-muril | hinglish | 1.31 | 2.66% |
