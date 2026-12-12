"""End-to-end steps shared by the CLI scripts and the tests."""

from __future__ import annotations

import json
import time
from pathlib import Path

from .artifact import build_model, save_artifact
from .config import Config
from .data import label_coverage
from .evaluate import evaluate, headline
from .manifest import check_training_records, load_manifest
from .preprocess import (
    cross_set_duplicates, deduplicate, leaked_conversations, load_jsonl, normalize_record, split_by_conversation, write_jsonl,
)
from .train import train

ML_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TRAIN_FILES = [ML_ROOT / "data/seed/seed_v1.jsonl"]
DEFAULT_HELDOUT = ML_ROOT / "data/heldout/hinglish_heldout_v1.jsonl"
MANIFEST = ML_ROOT / "data/sources.json"


def prepare(train_files=None, heldout_file=DEFAULT_HELDOUT, out_dir: str | Path | None = None, mode: str = "research",
            split=(0.8, 0.1, 0.1), seed: int = 13) -> dict:
    """Validates, normalizes, de-duplicates, checks licences and splits by conversation.
    Returns {"splits": {...}, "heldout": [...], "report": {...}}; writes files when out_dir is given."""
    manifest = load_manifest(MANIFEST)
    records = [normalize_record(r) for f in (train_files or DEFAULT_TRAIN_FILES) for r in load_jsonl(f)]
    warnings = check_training_records(records, manifest, mode)  # raises on blocked sources
    kept, flagged = deduplicate(records)
    splits = split_by_conversation(kept, split, seed)
    if leaked := leaked_conversations(splits):
        raise AssertionError(f"conversation leakage across splits: {sorted(leaked)[:5]}")

    heldout = [normalize_record(r) for r in load_jsonl(heldout_file)] if heldout_file else []
    for r in heldout:
        if manifest[r["source"]].role != "eval_only":
            raise ValueError(f"held-out record {r['id']} must come from an eval_only source")
    train_ids = {r["conversation_id"] for r in kept}
    overlap = [r["conversation_id"] for r in heldout if r["conversation_id"] in train_ids]
    near = cross_set_duplicates(kept, heldout)
    if overlap or near:
        raise AssertionError(f"held-out set overlaps training data: ids={overlap[:5]} near={near[:5]}")

    report = {
        "mode": mode,
        "input_records": len(records),
        "kept_records": len(kept),
        "flagged_duplicates": flagged,
        "licence_warnings": warnings,
        "splits": {k: {"records": len(v), "conversations": len({r['conversation_id'] for r in v})} for k, v in splits.items()},
        "heldout": {"records": len(heldout), "conversations": len({r['conversation_id'] for r in heldout})},
        "label_coverage_train": label_coverage(splits["train"]),
        "languages_train": _count(r.get("language", "unknown") for r in splits["train"]),
    }
    if out_dir:
        out = Path(out_dir)
        for name, recs in splits.items():
            write_jsonl(out / f"{name}.jsonl", recs)
        (out / "splits.json").write_text(json.dumps(
            {k: sorted({r["conversation_id"] for r in v}) for k, v in splits.items()}, indent=1) + "\n", encoding="utf-8")
        (out / "prepare_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return {"splits": splits, "heldout": heldout, "report": report}


def _count(values) -> dict:
    out: dict = {}
    for v in values:
        out[v] = out.get(v, 0) + 1
    return dict(sorted(out.items()))


def run(cfg: Config, out_dir: str | Path | None = None, prepared: dict | None = None) -> dict:
    """Trains on the train split, early-stops/calibrates on validation, evaluates on test and the held-out
    Hinglish set, and saves the artifact. Returns the metrics."""
    started = time.time()
    data = prepared or prepare(mode=cfg.training_mode, split=cfg.split, seed=cfg.seed)
    model, tok, revision = build_model(cfg)
    if cfg.encoder != "tiny":
        cfg.encoder_revision = revision  # pin exactly what was used
    result = train(cfg, model, tok, data["splits"]["train"], data["splits"]["validation"])
    evals = {name: evaluate(model, tok, recs, cfg, result.temperature)
             for name, recs in [("validation", data["splits"]["validation"]), ("test", data["splits"]["test"]), ("heldout_hinglish", data["heldout"])]}
    metrics = {
        "model_version": cfg.model_version,
        "encoder": cfg.encoder,
        "encoder_revision": cfg.encoder_revision,
        "training_mode": cfg.training_mode,
        "best_epoch": result.best_epoch,
        "epochs_run": len(result.history),
        "temperature": round(result.temperature, 4),
        "task_loss_share": result.task_loss_share,
        "headline": {k: headline(v) for k, v in evals.items()},
        "evaluations": evals,
        "history": result.history,
        "data": data["report"],
        "seconds": round(time.time() - started, 1),
    }
    if out_dir:
        save_artifact(out_dir, model, cfg, result.temperature, {
            "trained_on": "train split of " + ", ".join(sorted({r["source"] for r in data["splits"]["train"]})),
            "licence_warnings": data["report"]["licence_warnings"],
            "headline": metrics["headline"],
        })
        Path(out_dir, "metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return metrics
