"""Training/inference configuration. Saved inside every artifact so runs are reproducible."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path


@dataclass
class Config:
    model_version: str = "behaviour-v0"
    encoder: str = "FacebookAI/xlm-roberta-base"  # or "tiny" (random, tests only)
    encoder_revision: str | None = None
    max_length: int = 128
    max_turns: int = 6
    proj_dim: int = 256
    dropout: float = 0.1
    batch_size: int = 16
    epochs: int = 40
    patience: int = 6
    head_lr: float = 1e-3
    encoder_lr: float = 2e-5
    weight_decay: float = 0.01
    unfreeze_top_layers: int = 0  # 0 = frozen-encoder baseline
    seed: int = 13
    split: tuple[float, float, float] = (0.8, 0.1, 0.1)
    loss_weights: dict[str, float] = field(default_factory=dict)
    emotion_threshold: float = 0.5
    intent_threshold: float = 0.5
    confidence_threshold: float = 0.35
    # Heads with no training labels output this constant instead of an untrained guess.
    untrained_head_defaults: dict[str, float] = field(default_factory=lambda: {"diversity": 0.3})
    training_mode: str = "research"  # or "commercial" (enforces the licence manifest strictly)

    @classmethod
    def load(cls, path: str | Path) -> "Config":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        if "split" in raw:
            raw["split"] = tuple(raw["split"])
        return cls(**raw)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["split"] = list(self.split)
        return d
