"""Runs a trained controller over records and computes the brief §7 metrics."""

from __future__ import annotations

import numpy as np
import torch

from .config import Config
from .data import build_targets
from .labels import EMOTIONS, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS
from .metrics import expected_calibration_error, multilabel_report, regression_report, singlelabel_report
from .model import BehaviourController
from .predict import decode_multilabel
from .train import tokenize


@torch.no_grad()
def model_outputs(model: BehaviourController, tokenizer, records: list[dict], cfg: Config, batch_size: int = 32) -> dict[str, torch.Tensor]:
    model.eval()
    chunks: list[dict[str, torch.Tensor]] = []
    for i in range(0, len(records), batch_size):
        enc = tokenize(tokenizer, records[i : i + batch_size], cfg)
        chunks.append(model(enc["input_ids"], enc["attention_mask"]))
    return {k: torch.cat([c[k] for c in chunks]) for k in chunks[0]} if chunks else {}


def evaluate(model: BehaviourController, tokenizer, records: list[dict], cfg: Config, temperature: float) -> dict:
    if not records:
        return {"n": 0}
    out = model_outputs(model, tokenizer, records, cfg)
    t = build_targets(records)
    report: dict = {"n": len(records)}

    em = t.emotion_mask.bool().numpy()
    emo_pred = decode_multilabel(torch.sigmoid(out["emotion_logits"]), cfg.emotion_threshold).numpy()
    report["user_emotion"] = multilabel_report(t.emotion.numpy()[em], emo_pred[em], EMOTIONS)
    im = t.intent_mask.bool().numpy()
    int_pred = decode_multilabel(torch.sigmoid(out["intent_logits"]), cfg.intent_threshold).numpy()
    report["user_intent"] = multilabel_report(t.intent.numpy()[im], int_pred[im], USER_INTENTS)

    rm = t.response_mask.bool().numpy()
    probs_raw = torch.softmax(out["response_logits"], -1).numpy()
    probs_cal = torch.softmax(out["response_logits"] / temperature, -1).numpy()
    pred = probs_cal.argmax(1)
    true = t.response.numpy()
    report["response_intent"] = singlelabel_report(true[rm], pred[rm], RESPONSE_INTENTS)
    um = t.urgency_mask.bool().numpy()
    report["urgency"] = singlelabel_report(t.urgency.numpy()[um], out["urgency_logits"].argmax(1).numpy()[um], URGENCY)
    report["regression"] = regression_report(t.regression.numpy(), out["regression"].numpy(), t.regression_mask.numpy(), REGRESSION)

    correct = (pred == true)[rm]
    conf = probs_cal.max(1)[rm]
    report["calibration"] = {
        "temperature": round(temperature, 4),
        "before": expected_calibration_error(probs_raw.max(1)[rm], (probs_raw.argmax(1) == true)[rm]),
        "after": expected_calibration_error(conf, correct),
    }
    fb = conf < cfg.confidence_threshold
    report["fallback"] = {
        "threshold": cfg.confidence_threshold,
        "rate": round(float(fb.mean()), 4) if len(fb) else None,
        "accuracy_when_confident": round(float(correct[~fb].mean()), 4) if (~fb).any() else None,
        "accuracy_when_fallback": round(float(correct[fb].mean()), 4) if fb.any() else None,
    }
    return report


def headline(report: dict) -> dict:
    """The few numbers worth comparing across runs."""
    if not report.get("n"):
        return {}
    reg = [v["mae"] for v in report["regression"].values() if v.get("mae") is not None]
    return {
        "n": report["n"],
        "emotion_macro_f1": report["user_emotion"]["macro_f1"],
        "intent_macro_f1": report["user_intent"]["macro_f1"],
        "response_intent_accuracy": report["response_intent"]["accuracy"],
        "response_intent_macro_f1": report["response_intent"]["macro_f1"],
        "urgency_accuracy": report["urgency"]["accuracy"],
        "regression_mean_mae": round(float(np.mean(reg)), 4) if reg else None,
        "ece_after_calibration": report["calibration"]["after"]["ece"],
        "fallback_rate": report["fallback"]["rate"],
    }
