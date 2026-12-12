"""Saving and loading a trained controller. The baseline checkpoint holds only the heads (the encoder is
frozen and pinned by name + revision), so it is small enough to version in git."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from safetensors.torch import load_file, save_file

from .config import Config
from .labels import EMOTIONS, LABELS_VERSION, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS
from .model import BehaviourController, load_encoder, tiny_encoder
from .tokenizers import HashTokenizer


def build_model(cfg: Config):
    """(model, tokenizer, resolved encoder revision). The heads are initialised right after seeding, so their
    starting weights don't depend on how much randomness encoder loading consumed (download vs cache)."""
    from .train import set_seed

    if cfg.encoder == "tiny":
        enc, tok, rev = tiny_encoder(seed=cfg.seed), HashTokenizer(), "tiny"
    else:
        enc, tok, rev = load_encoder(cfg.encoder, cfg.encoder_revision)
    set_seed(cfg.seed)
    return BehaviourController(enc, cfg.proj_dim, cfg.dropout), tok, rev


def save_artifact(path: str | Path, model: BehaviourController, cfg: Config, temperature: float, extra: dict | None = None) -> None:
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    heads = {k: v.detach().contiguous() for k, v in model.heads.state_dict().items()}
    save_file(heads, str(path / "heads.safetensors"))
    if cfg.unfreeze_top_layers > 0:
        # Fine-tuned encoders are large: written next to the heads, never committed (see .gitignore).
        save_file({k: v.contiguous() for k, v in model.encoder.state_dict().items()}, str(path / "encoder.safetensors"))
    digest = hashlib.sha256((path / "heads.safetensors").read_bytes()).hexdigest()
    meta = {
        "config": cfg.to_dict(),
        "labels_version": LABELS_VERSION,
        "labels": {"user_emotion": EMOTIONS, "user_intent": USER_INTENTS, "response_intent": RESPONSE_INTENTS, "urgency": URGENCY, "regression": REGRESSION},
        "temperature": temperature,
        "heads_sha256": digest,
        **(extra or {}),
    }
    (path / "artifact.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def load_artifact(path: str | Path):
    """(model, tokenizer, config, metadata). Refuses an artifact whose label lists differ from this code."""
    path = Path(path)
    meta = json.loads((path / "artifact.json").read_text(encoding="utf-8"))
    if meta["labels_version"] != LABELS_VERSION:
        raise ValueError(f"artifact labels {meta['labels_version']} != code {LABELS_VERSION}")
    if hashlib.sha256((path / "heads.safetensors").read_bytes()).hexdigest() != meta["heads_sha256"]:
        raise ValueError("heads.safetensors does not match its recorded checksum")
    raw = dict(meta["config"])
    raw["split"] = tuple(raw["split"])
    cfg = Config(**raw)
    model, tok, _ = build_model(cfg)
    model.heads.load_state_dict(load_file(str(path / "heads.safetensors")))
    if (path / "encoder.safetensors").exists():
        model.encoder.load_state_dict(load_file(str(path / "encoder.safetensors")))
    model.eval()
    return model, tok, cfg, meta
