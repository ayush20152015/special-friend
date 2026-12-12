"""Writes a readable evaluation report (report.md) next to an artifact's metrics.json."""

from __future__ import annotations

import json
from pathlib import Path


def _fmt(v) -> str:
    return "–" if v is None else (f"{v:.3f}" if isinstance(v, float) else str(v))


def write_report(art_dir: Path) -> Path:
    m = json.loads((art_dir / "metrics.json").read_text(encoding="utf-8"))
    lines = [
        f"# Evaluation report: {m['model_version']}",
        "",
        f"- Encoder: `{m['encoder']}` @ `{m['encoder_revision']}` (frozen)" if m["encoder"] != "tiny" else "- Encoder: tiny random (test only)",
        f"- Training mode: **{m['training_mode']}**; best epoch {m['best_epoch']} of {m['epochs_run']}; temperature {m['temperature']}; {m['seconds']} s on CPU",
        f"- Data: {m['data']['splits']['train']['records']} train / {m['data']['splits']['validation']['records']} validation / "
        f"{m['data']['splits']['test']['records']} test records; held-out Hinglish/Hindi set: {m['data']['heldout']['records']} records (never trained on)",
    ]
    if m["data"]["licence_warnings"]:
        lines += ["", "**Licence/annotation warnings (this artifact is research-only):**", *[f"- {w}" for w in m["data"]["licence_warnings"]]]
    cols = ["n", "emotion_macro_f1", "intent_macro_f1", "response_intent_accuracy", "response_intent_macro_f1", "urgency_accuracy", "regression_mean_mae", "ece_after_calibration", "fallback_rate"]
    lines += ["", "## Headline", "", "| split | " + " | ".join(cols) + " |", "|---" * (len(cols) + 1) + "|"]
    for split, h in m["headline"].items():
        lines.append(f"| {split} | " + " | ".join(_fmt(h.get(c)) for c in cols) + " |")

    held = m["evaluations"].get("heldout_hinglish", {})
    if held.get("n"):
        lines += ["", "## Held-out Hinglish/Hindi: response intent per class", "", "| class | precision | recall | f1 | support |", "|---|---|---|---|---|"]
        for name, v in held["response_intent"]["per_class"].items():
            lines.append(f"| {name} | {_fmt(v['precision'])} | {_fmt(v['recall'])} | {_fmt(v['f1'])} | {v['support']} |")
        lines += ["", "## Held-out: emotions per class", "", "| emotion | precision | recall | f1 | support |", "|---|---|---|---|---|"]
        for name, v in held["user_emotion"]["per_class"].items():
            lines.append(f"| {name} | {_fmt(v['precision'])} | {_fmt(v['recall'])} | {_fmt(v['f1'])} | {v['support']} |")
        lines += ["", "## Held-out: regression heads (MAE vs predicting the label mean)", "", "| head | n | MAE | constant-baseline MAE | label mean/std | pred mean/std |", "|---|---|---|---|---|---|"]
        for name, v in held["regression"].items():
            if v["n"]:
                lines.append(f"| {name} | {v['n']} | {_fmt(v['mae'])} | {_fmt(v['mae_constant_baseline'])} | {_fmt(v['label_mean'])}/{_fmt(v['label_std'])} | {_fmt(v['pred_mean'])}/{_fmt(v['pred_std'])} |")
            else:
                lines.append(f"| {name} | 0 | – | – | – | – (no labels: outputs a fixed default) |")
        cal = held["calibration"]
        fb = held["fallback"]
        lines += [
            "", "## Held-out: confidence",
            "", f"- Expected calibration error: {_fmt(cal['before']['ece'])} before, {_fmt(cal['after']['ece'])} after temperature scaling (T = {cal['temperature']}).",
            f"- Fallback threshold {fb['threshold']}: {_fmt(fb['rate'])} of messages fall back to conservative signals; response-intent accuracy {_fmt(fb['accuracy_when_confident'])} when confident vs {_fmt(fb['accuracy_when_fallback'])} when falling back.",
        ]
    lines += ["", "## Task loss share (training)", "", "| task | share |", "|---|---|"]
    lines += [f"| {k} | {v:.3f} |" for k, v in sorted(m["task_loss_share"].items(), key=lambda kv: -kv[1])]
    lines += ["", "Full numbers, confusion matrices and reliability tables are in `metrics.json`."]
    path = art_dir / "report.md"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path
