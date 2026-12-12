"""Train, calibrate, evaluate and save a Behaviour Controller.

    python scripts/train.py configs/baseline-xlmr.json artifacts/behaviour-v0-baseline
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from sf_behaviour.config import Config  # noqa: E402
from sf_behaviour.pipeline import run  # noqa: E402
from sf_behaviour.report import write_report  # noqa: E402

cfg_path, out = sys.argv[1], sys.argv[2]
metrics = run(Config.load(cfg_path), out)
write_report(Path(out))
print(json.dumps(metrics["headline"], indent=2))
