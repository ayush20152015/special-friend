"""Masked multi-task loss (brief §7). Masked labels contribute exactly zero loss and zero gradient; a task
with no labels in the batch contributes zero instead of NaN."""

from __future__ import annotations

import torch
import torch.nn.functional as F

from .data import Targets
from .labels import REGRESSION

DEFAULT_WEIGHTS = {"emotion": 1.0, "intent": 1.0, "response": 1.0, "urgency": 0.5, **{r: 1.0 for r in REGRESSION}}


def _masked_mean(per_sample: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    denom = mask.sum()
    if denom == 0:
        return per_sample.sum() * 0.0  # keeps the graph, adds nothing
    return (per_sample * mask).sum() / denom


def masked_bce(logits: torch.Tensor, targets: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    per = F.binary_cross_entropy_with_logits(logits, targets, reduction="none").mean(-1)
    return _masked_mean(per, mask)


def masked_ce(logits: torch.Tensor, targets: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    per = F.cross_entropy(logits, targets, reduction="none")
    return _masked_mean(per, mask)


def masked_smooth_l1(pred: torch.Tensor, target: torch.Tensor, mask: torch.Tensor, beta: float = 0.1) -> torch.Tensor:
    per = F.smooth_l1_loss(pred, target, reduction="none", beta=beta)
    return _masked_mean(per, mask)


def multitask_loss(out: dict[str, torch.Tensor], t: Targets, weights: dict[str, float] | None = None):
    """(total, per-task losses). Per-task values are logged to spot one task dominating."""
    w = {**DEFAULT_WEIGHTS, **(weights or {})}
    parts = {
        "emotion": masked_bce(out["emotion_logits"], t.emotion, t.emotion_mask),
        "intent": masked_bce(out["intent_logits"], t.intent, t.intent_mask),
        "response": masked_ce(out["response_logits"], t.response, t.response_mask),
        "urgency": masked_ce(out["urgency_logits"], t.urgency, t.urgency_mask),
    }
    for j, name in enumerate(REGRESSION):
        parts[name] = masked_smooth_l1(out["regression"][:, j], t.regression[:, j], t.regression_mask[:, j])
    total = sum(w[k] * v for k, v in parts.items())
    return total, parts
