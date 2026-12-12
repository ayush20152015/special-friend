"""Inference: model outputs → the versioned output contract (schemas/behaviour_output.v1.json).

Confidence is the temperature-calibrated probability of the chosen response intent. Below the configured
threshold the controller falls back to conservative style signals (brief §12-B): no teasing, no romance,
moderate empathy, a plain casual reply. Hard policy (distress, anger, requests for space) is applied by
the application after this, regardless of the scores."""

from __future__ import annotations

import torch

from .config import Config
from .data import build_input
from .labels import EMOTIONS, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS
from .model import BehaviourController

OUTPUT_SCHEMA_VERSION = "behaviour-output-v1"

CONSERVATIVE = {
    "response_intent": "casual_chat",
    "empathy": 0.6,
    "playfulness": 0.15,
    "romance": 0.0,
    "teasing": 0.0,
    "curiosity": 0.3,
    "expressiveness": 0.4,
    "diversity": 0.3,
}


def decode_multilabel(probs: torch.Tensor, threshold: float) -> torch.Tensor:
    """Every label above threshold; if none is, the single most likely one. [B, C] probs → [B, C] bool.
    Used by both inference and evaluation, so the metrics measure exactly what ships."""
    chosen = probs >= threshold
    top = torch.zeros_like(chosen)
    top[torch.arange(len(probs)), probs.argmax(-1)] = True
    return torch.where(chosen.any(-1, keepdim=True), chosen, top)


def _r(x: float) -> float:
    return round(min(max(float(x), 0.0), 1.0), 4)


def to_contract(out: dict[str, torch.Tensor], i: int, cfg: Config, temperature: float) -> dict:
    """One row of raw model outputs → contract dict."""
    emo_p = torch.sigmoid(out["emotion_logits"][i])
    int_p = torch.sigmoid(out["intent_logits"][i])
    resp_p = torch.softmax(out["response_logits"][i] / temperature, -1)
    urg_p = torch.softmax(out["urgency_logits"][i], -1)
    reg = out["regression"][i]

    # Multi-label: everything above threshold; if nothing is, the single most likely label.
    emo = decode_multilabel(emo_p[None], cfg.emotion_threshold)[0]
    inte = decode_multilabel(int_p[None], cfg.intent_threshold)[0]
    emotions = [EMOTIONS[j] for j in range(len(EMOTIONS)) if emo[j]]
    intents = [USER_INTENTS[j] for j in range(len(USER_INTENTS)) if inte[j]]
    confidence = float(resp_p.max())

    scores = {name: _r(reg[j]) for j, name in enumerate(REGRESSION)}
    scores.update({k: _r(v) for k, v in cfg.untrained_head_defaults.items()})
    result = {
        "schema_version": OUTPUT_SCHEMA_VERSION,
        "user_emotion": emotions,
        "emotion_intensity": scores["emotion_intensity"],
        "user_intent": intents,
        "response_intent": RESPONSE_INTENTS[int(resp_p.argmax())],
        **{k: scores[k] for k in REGRESSION if k != "emotion_intensity"},
        "urgency": URGENCY[int(urg_p.argmax())],
        "confidence": _r(confidence),
        "fallback": False,
        "model_version": cfg.model_version,
    }
    if confidence < cfg.confidence_threshold:
        result.update(CONSERVATIVE)
        result["fallback"] = True
    return result


class BehaviourPredictor:
    def __init__(self, model: BehaviourController, tokenizer, cfg: Config, temperature: float = 1.0):
        self.model, self.tokenizer, self.cfg, self.temperature = model.eval(), tokenizer, cfg, temperature

    @classmethod
    def from_artifact(cls, path) -> "BehaviourPredictor":
        from .artifact import load_artifact

        model, tok, cfg, meta = load_artifact(path)
        return cls(model, tok, cfg, meta["temperature"])

    @torch.no_grad()
    def raw(self, items: list[tuple[list[dict], str | None]]) -> dict[str, torch.Tensor]:
        pairs = [build_input(ctx, stage, self.cfg.max_turns) for ctx, stage in items]
        enc = self.tokenizer([a for a, _ in pairs], [b or "" for _, b in pairs], truncation=True,
                             max_length=self.cfg.max_length, padding=True, return_tensors="pt")
        return self.model(enc["input_ids"], enc["attention_mask"])

    def predict_batch(self, items: list[tuple[list[dict], str | None]]) -> list[dict]:
        out = self.raw(items)
        return [to_contract(out, i, self.cfg, self.temperature) for i in range(len(items))]

    def predict(self, context: list[dict], stage: str | None = None) -> dict:
        return self.predict_batch([(context, stage)])[0]
