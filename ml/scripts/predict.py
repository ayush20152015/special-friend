"""Predict behaviour signals for one message with a saved artifact.

    python scripts/predict.py artifacts/behaviour-v0-baseline "aaj interview mein reject ho gaya" [stage]
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from sf_behaviour.predict import BehaviourPredictor  # noqa: E402

art, message = sys.argv[1], sys.argv[2]
stage = sys.argv[3] if len(sys.argv) > 3 else None
print(json.dumps(BehaviourPredictor.from_artifact(art).predict([{"role": "user", "content": message}], stage), indent=2, ensure_ascii=False))
