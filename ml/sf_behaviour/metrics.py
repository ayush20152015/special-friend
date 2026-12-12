"""Evaluation metrics without extra dependencies (brief §7): macro F1, per-class precision/recall,
confusion matrices, MAE and distribution checks, expected calibration error."""

from __future__ import annotations

import numpy as np


def _prf(tp: float, fp: float, fn: float) -> tuple[float, float, float]:
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f = 2 * p * r / (p + r) if p + r else 0.0
    return p, r, f


def multilabel_report(y_true: np.ndarray, y_pred: np.ndarray, names: list[str]) -> dict:
    per = {}
    for j, name in enumerate(names):
        t, p = y_true[:, j].astype(bool), y_pred[:, j].astype(bool)
        prec, rec, f1 = _prf((t & p).sum(), (~t & p).sum(), (t & ~p).sum())
        per[name] = {"precision": round(prec, 4), "recall": round(rec, 4), "f1": round(f1, 4), "support": int(t.sum())}
    supported = [v["f1"] for v in per.values() if v["support"] > 0]
    tp, fp, fn = (y_true.astype(bool) & y_pred.astype(bool)).sum(), (~y_true.astype(bool) & y_pred.astype(bool)).sum(), (y_true.astype(bool) & ~y_pred.astype(bool)).sum()
    return {
        "n": int(len(y_true)),
        "macro_f1": round(float(np.mean(supported)), 4) if supported else None,
        "macro_f1_classes": len(supported),
        "micro_f1": round(_prf(tp, fp, fn)[2], 4),
        "exact_match": round(float((y_true == y_pred).all(1).mean()), 4) if len(y_true) else None,
        "per_class": per,
    }


def singlelabel_report(y_true: np.ndarray, y_pred: np.ndarray, names: list[str]) -> dict:
    k = len(names)
    cm = np.zeros((k, k), dtype=int)
    for t, p in zip(y_true, y_pred):
        cm[t, p] += 1
    per = {}
    for j, name in enumerate(names):
        prec, rec, f1 = _prf(cm[j, j], cm[:, j].sum() - cm[j, j], cm[j, :].sum() - cm[j, j])
        per[name] = {"precision": round(prec, 4), "recall": round(rec, 4), "f1": round(f1, 4), "support": int(cm[j].sum())}
    supported = [v["f1"] for v in per.values() if v["support"] > 0]
    return {
        "n": int(len(y_true)),
        "accuracy": round(float((y_true == y_pred).mean()), 4) if len(y_true) else None,
        "macro_f1": round(float(np.mean(supported)), 4) if supported else None,
        "macro_f1_classes": len(supported),
        "per_class": per,
        "confusion_matrix": {"labels": names, "rows_true_cols_pred": cm.tolist()},
    }


def regression_report(y_true: np.ndarray, y_pred: np.ndarray, mask: np.ndarray, names: list[str]) -> dict:
    out = {}
    for j, name in enumerate(names):
        m = mask[:, j].astype(bool)
        if not m.any():
            out[name] = {"n": 0, "mae": None}
            continue
        t, p = y_true[m, j], y_pred[m, j]
        out[name] = {
            "n": int(m.sum()),
            "mae": round(float(np.abs(t - p).mean()), 4),
            "label_mean": round(float(t.mean()), 4), "label_std": round(float(t.std()), 4),
            "pred_mean": round(float(p.mean()), 4), "pred_std": round(float(p.std()), 4),
            # Predicting the label mean everywhere would score this; a useful head beats it.
            "mae_constant_baseline": round(float(np.abs(t - t.mean()).mean()), 4),
        }
    return out


def expected_calibration_error(confidence: np.ndarray, correct: np.ndarray, bins: int = 10) -> dict:
    edges = np.linspace(0, 1, bins + 1)
    ece, table = 0.0, []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (confidence > lo) & (confidence <= hi)
        if not m.any():
            continue
        acc, conf = float(correct[m].mean()), float(confidence[m].mean())
        ece += m.mean() * abs(acc - conf)
        table.append({"bin": f"{lo:.1f}-{hi:.1f}", "n": int(m.sum()), "accuracy": round(acc, 4), "confidence": round(conf, 4)})
    return {"ece": round(float(ece), 4), "reliability": table}
