"""Benchmark XLM-R Base vs MuRIL as frozen encoders (brief §5): tokenization of the held-out Hinglish/Hindi
set, then the same head-only baseline trained with several seeds on the same split. Saves one checkpoint per
encoder (seed 13) and writes artifacts/encoder-benchmark.{md,json}.

    python scripts/benchmark_encoders.py [--seeds 13,14,15]
"""
import argparse
import json
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from sf_behaviour.config import Config  # noqa: E402
from sf_behaviour.pipeline import ML_ROOT, prepare, run  # noqa: E402
from sf_behaviour.report import write_report  # noqa: E402

p = argparse.ArgumentParser()
p.add_argument("--seeds", default="13,14,15")
p.add_argument("--configs", default="configs/baseline-xlmr.json,configs/baseline-muril.json")
a = p.parse_args()
seeds = [int(s) for s in a.seeds.split(",")]
data = prepare(mode="research", seed=13)  # one fixed split for every run


def tokenization_stats(tok, records):
    by_lang: dict = {}
    for r in records:
        text = r["context"][-1]["content"]
        words = [w for w in text.split() if w]
        ids = tok(text, add_special_tokens=False)["input_ids"]
        s = by_lang.setdefault(r.get("language", "?"), {"words": 0, "tokens": 0, "unk": 0})
        s["words"] += len(words)
        s["tokens"] += len(ids)
        s["unk"] += sum(1 for i in ids if i == tok.unk_token_id)
    return {k: {"tokens_per_word": round(v["tokens"] / max(v["words"], 1), 2), "unk_rate": round(v["unk"] / max(v["tokens"], 1), 4)} for k, v in sorted(by_lang.items())}


KEYS = ["emotion_macro_f1", "intent_macro_f1", "response_intent_accuracy", "response_intent_macro_f1", "urgency_accuracy", "regression_mean_mae", "ece_after_calibration", "fallback_rate"]
results = {}
for cfg_path in a.configs.split(","):
    base = Config.load(ML_ROOT / cfg_path)
    from transformers import AutoTokenizer

    tok = AutoTokenizer.from_pretrained(base.encoder, revision=base.encoder_revision)
    runs = []
    for seed in seeds:
        cfg = Config.load(ML_ROOT / cfg_path)
        cfg.seed = seed
        out = ML_ROOT / "artifacts" / cfg.model_version if seed == 13 else None
        m = run(cfg, out, prepared=data)
        if out:
            write_report(out)
        runs.append(m["headline"])
        print(cfg.model_version, seed, json.dumps(m["headline"]["heldout_hinglish"]), flush=True)
    summary = {}
    for split in runs[0]:
        summary[split] = {}
        for k in KEYS:
            vals = [r[split][k] for r in runs if r[split].get(k) is not None]
            if vals:
                summary[split][k] = {"mean": round(statistics.mean(vals), 4), "std": round(statistics.pstdev(vals), 4)}
    results[base.model_version] = {
        "encoder": base.encoder, "revision": base.encoder_revision, "seeds": seeds,
        "tokenization_heldout": tokenization_stats(tok, data["heldout"]),
        "summary": summary,
    }


def score(r):  # selection rule, decided before looking at results: held-out response-intent + emotion macro F1
    h = r["summary"]["heldout_hinglish"]
    return (h["response_intent_macro_f1"]["mean"] + h["emotion_macro_f1"]["mean"]) / 2


selected = max(results, key=lambda k: score(results[k]))
(ML_ROOT / "artifacts/encoder-benchmark.json").write_text(json.dumps({"selected": selected, "results": results}, indent=2) + "\n")

lines = ["# Encoder benchmark: XLM-R Base vs MuRIL (frozen encoder, head-only baseline)", "",
         f"Same split for every run; seeds {seeds}; values are mean ± std across seeds.",
         "Selection rule (fixed in advance): highest mean of held-out response-intent macro F1 and emotion macro F1.", "",
         f"**Selected: `{selected}`**", ""]
for split in ["validation", "test", "heldout_hinglish"]:
    lines += [f"## {split}", "", "| metric | " + " | ".join(results) + " |", "|---" * (len(results) + 1) + "|"]
    for k in KEYS:
        cells = []
        for r in results.values():
            v = r["summary"][split].get(k)
            cells.append(f"{v['mean']:.3f} ± {v['std']:.3f}" if v else "–")
        lines.append(f"| {k} | " + " | ".join(cells) + " |")
    lines.append("")
lines += ["## Tokenization of the held-out set (latest message)", "", "| encoder | language | tokens per word | unknown-token rate |", "|---|---|---|---|"]
for name, r in results.items():
    for lang, s in r["tokenization_heldout"].items():
        lines.append(f"| {name} | {lang} | {s['tokens_per_word']} | {s['unk_rate']:.2%} |")
(ML_ROOT / "artifacts/encoder-benchmark.md").write_text("\n".join(lines) + "\n")
print("selected:", selected)
