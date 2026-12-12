"""Training: baseline = frozen encoder + trained heads (pooled features cached once); optional stage 2
unfreezes the top encoder layers with a lower learning rate. AdamW, early stopping on validation loss,
temperature calibration of the response-intent confidence on the validation split."""

from __future__ import annotations

import copy
import os
import random
from dataclasses import dataclass, field

import numpy as np
import torch

from .config import Config
from .data import Targets, build_input, build_targets
from .losses import multitask_loss
from .model import BehaviourController


def set_seed(seed: int) -> None:
    os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.use_deterministic_algorithms(True, warn_only=True)


def tokenize(tokenizer, records: list[dict], cfg: Config) -> dict[str, torch.Tensor]:
    pairs = [build_input(r["context"], r.get("relationship_stage"), cfg.max_turns) for r in records]
    enc = tokenizer(
        [a for a, _ in pairs], [b or "" for _, b in pairs],
        truncation="only_second" if not _is_hash(tokenizer) else True,
        max_length=cfg.max_length, padding=True, return_tensors="pt",
    )
    return {"input_ids": enc["input_ids"], "attention_mask": enc["attention_mask"]}


def _is_hash(tokenizer) -> bool:
    return type(tokenizer).__name__ == "HashTokenizer"


@torch.no_grad()
def pooled_features(model: BehaviourController, tokenizer, records: list[dict], cfg: Config, batch_size: int = 32) -> torch.Tensor:
    """Frozen-encoder features, computed once (eval mode: no dropout, deterministic)."""
    model.encoder.eval()
    feats = []
    for i in range(0, len(records), batch_size):
        enc = tokenize(tokenizer, records[i : i + batch_size], cfg)
        feats.append(model.encode(enc["input_ids"], enc["attention_mask"]))
    return torch.cat(feats) if feats else torch.zeros(0, model.encoder.config.hidden_size)


@dataclass
class TrainResult:
    model: BehaviourController
    temperature: float
    history: list[dict] = field(default_factory=list)
    best_epoch: int = 0
    task_loss_share: dict[str, float] = field(default_factory=dict)


def fit_temperature(logits: torch.Tensor, labels: torch.Tensor) -> float:
    """Single-parameter temperature scaling (Guo et al. 2017) on held-out logits."""
    if len(labels) < 2:
        return 1.0
    log_t = torch.zeros(1, requires_grad=True)
    opt = torch.optim.LBFGS([log_t], lr=0.1, max_iter=100)

    def closure():
        opt.zero_grad()
        loss = torch.nn.functional.cross_entropy(logits / log_t.exp(), labels)
        loss.backward()
        return loss

    opt.step(closure)
    return float(log_t.exp().clamp(0.05, 20.0))


def train(cfg: Config, model: BehaviourController, tokenizer, train_records: list[dict], val_records: list[dict]) -> TrainResult:
    set_seed(cfg.seed)
    frozen = cfg.unfreeze_top_layers == 0
    if frozen:
        model.freeze_encoder()
    else:
        model.unfreeze_top_layers(cfg.unfreeze_top_layers)

    y_train, y_val = build_targets(train_records), build_targets(val_records)
    if frozen:
        x_train = pooled_features(model, tokenizer, train_records, cfg)
        x_val = pooled_features(model, tokenizer, val_records, cfg)
        model.heads.fit_normalizer(x_train)
        forward = lambda x: model.heads(x)  # noqa: E731
    else:
        model.heads.fit_normalizer(pooled_features(model, tokenizer, train_records, cfg))
        x_train, x_val = tokenize(tokenizer, train_records, cfg), tokenize(tokenizer, val_records, cfg)
        forward = lambda x: model(x["input_ids"], x["attention_mask"])  # noqa: E731

    groups = [{"params": list(model.heads.parameters()), "lr": cfg.head_lr}]
    enc_params = [p for p in model.encoder.parameters() if p.requires_grad]
    if enc_params:
        groups.append({"params": enc_params, "lr": cfg.encoder_lr})
    opt = torch.optim.AdamW(groups, weight_decay=cfg.weight_decay)

    def take(x, idx):
        return x[idx] if isinstance(x, torch.Tensor) else {k: v[idx] for k, v in x.items()}

    n = len(train_records)
    gen = torch.Generator().manual_seed(cfg.seed)
    best, best_loss, bad = None, float("inf"), 0
    history: list[dict] = []
    share_sum: dict[str, float] = {}
    for epoch in range(1, cfg.epochs + 1):
        model.train()
        if frozen:
            model.encoder.eval()
        perm = torch.randperm(n, generator=gen)
        epoch_loss = 0.0
        for i in range(0, n, cfg.batch_size):
            idx = perm[i : i + cfg.batch_size]
            out = forward(take(x_train, idx))
            loss, parts = multitask_loss(out, y_train.index(idx), cfg.loss_weights)
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_([p for g in groups for p in g["params"]], 1.0)
            opt.step()
            epoch_loss += float(loss.detach()) * len(idx)
            for k, v in parts.items():
                share_sum[k] = share_sum.get(k, 0.0) + float(v.detach())
        val_loss, val_parts = evaluate_loss(model, forward, x_val, y_val, cfg)
        history.append({"epoch": epoch, "train_loss": epoch_loss / max(n, 1), "val_loss": val_loss, "val_parts": val_parts})
        if val_loss < best_loss - 1e-4:
            best_loss, bad = val_loss, 0
            best = (epoch, copy.deepcopy(model.heads.state_dict()), None if frozen else copy.deepcopy(model.encoder.state_dict()))
        else:
            bad += 1
            if bad >= cfg.patience:
                break

    if best is not None:
        model.heads.load_state_dict(best[1])
        if best[2] is not None:
            model.encoder.load_state_dict(best[2])
    model.eval()

    with torch.no_grad():
        out = forward(x_val) if len(val_records) else None
    temperature = 1.0
    if out is not None and y_val.response_mask.sum() >= 2:
        sel = y_val.response_mask.bool()
        temperature = fit_temperature(out["response_logits"][sel], y_val.response[sel])

    total = sum(share_sum.values()) or 1.0
    return TrainResult(
        model=model, temperature=temperature, history=history,
        best_epoch=best[0] if best else 0,
        task_loss_share={k: round(v / total, 4) for k, v in share_sum.items()},
    )


@torch.no_grad()
def evaluate_loss(model, forward, x, y: Targets, cfg: Config) -> tuple[float, dict[str, float]]:
    if (isinstance(x, torch.Tensor) and len(x) == 0) or (isinstance(x, dict) and len(x["input_ids"]) == 0):
        return float("inf"), {}
    model.eval()
    loss, parts = multitask_loss(forward(x), y, cfg.loss_weights)
    return float(loss), {k: round(float(v), 4) for k, v in parts.items()}
