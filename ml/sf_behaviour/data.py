"""Turns records into model inputs and (target, mask) tensors. A missing label is MASKED, never zero."""

from __future__ import annotations

from dataclasses import dataclass

import torch

from .labels import EMOTIONS, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS


def build_input(context: list[dict], stage: str | None = None, max_turns: int = 6) -> tuple[str, str]:
    """(latest user message, history) for a text-pair encoder. The latest message goes first so truncation
    only ever cuts old history. History is newest-first with role markers; the stage is a plain-text hint."""
    latest = context[-1]["content"]
    history = context[:-1][-max_turns:][::-1]
    parts = [f"[stage: {stage}]"] if stage else []
    parts += [f"{'user' if t['role'] == 'user' else 'her'}: {t['content']}" for t in history]
    return latest, " | ".join(parts)


def label_available(record: dict, task: str) -> bool:
    """A label counts only if present AND not explicitly masked out."""
    return task in record.get("labels", {}) and record.get("label_mask", {}).get(task, True) is not False


@dataclass
class Targets:
    emotion: torch.Tensor  # [B, E] multi-hot
    emotion_mask: torch.Tensor  # [B]
    intent: torch.Tensor  # [B, I] multi-hot
    intent_mask: torch.Tensor  # [B]
    response: torch.Tensor  # [B] class index (0 where masked)
    response_mask: torch.Tensor  # [B]
    urgency: torch.Tensor  # [B]
    urgency_mask: torch.Tensor  # [B]
    regression: torch.Tensor  # [B, R] (0 where masked)
    regression_mask: torch.Tensor  # [B, R]

    def to(self, device) -> "Targets":
        return Targets(**{k: v.to(device) for k, v in self.__dict__.items()})

    def index(self, idx) -> "Targets":
        return Targets(**{k: v[idx] for k, v in self.__dict__.items()})


def build_targets(records: list[dict]) -> Targets:
    B = len(records)
    t = Targets(
        emotion=torch.zeros(B, len(EMOTIONS)), emotion_mask=torch.zeros(B),
        intent=torch.zeros(B, len(USER_INTENTS)), intent_mask=torch.zeros(B),
        response=torch.zeros(B, dtype=torch.long), response_mask=torch.zeros(B),
        urgency=torch.zeros(B, dtype=torch.long), urgency_mask=torch.zeros(B),
        regression=torch.zeros(B, len(REGRESSION)), regression_mask=torch.zeros(B, len(REGRESSION)),
    )
    for i, r in enumerate(records):
        labels = r.get("labels", {})
        if label_available(r, "user_emotion"):
            for e in labels["user_emotion"]:
                t.emotion[i, EMOTIONS.index(e)] = 1
            t.emotion_mask[i] = 1
        if label_available(r, "user_intent"):
            for x in labels["user_intent"]:
                t.intent[i, USER_INTENTS.index(x)] = 1
            t.intent_mask[i] = 1
        if label_available(r, "response_intent"):
            t.response[i] = RESPONSE_INTENTS.index(labels["response_intent"])
            t.response_mask[i] = 1
        if label_available(r, "urgency"):
            t.urgency[i] = URGENCY.index(labels["urgency"])
            t.urgency_mask[i] = 1
        for j, name in enumerate(REGRESSION):
            if label_available(r, name):
                t.regression[i, j] = float(labels[name])
                t.regression_mask[i, j] = 1
    return t


def label_coverage(records: list[dict]) -> dict[str, int]:
    """How many records carry each task's label (reported so empty heads are visible)."""
    from .labels import ALL_TASKS

    return {task: sum(label_available(r, task) for r in records) for task in ALL_TASKS}
