"""Validate, normalize, de-duplicate, licence-check and split the training data.

    python scripts/prepare.py [--mode research|commercial] [--out data/processed]
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from sf_behaviour.pipeline import ML_ROOT, prepare  # noqa: E402

p = argparse.ArgumentParser()
p.add_argument("--mode", default="research", choices=["research", "commercial"])
p.add_argument("--out", default=str(ML_ROOT / "data/processed"))
a = p.parse_args()
rep = prepare(out_dir=a.out, mode=a.mode)["report"]
print(json.dumps({k: rep[k] for k in ("mode", "input_records", "kept_records", "splits", "heldout", "licence_warnings")}, indent=2))
print(f"flagged duplicates: {len(rep['flagged_duplicates'])}")
