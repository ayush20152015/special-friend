"""Serve a behaviour artifact over HTTP for the server (BEHAVIOUR_SERVICE_URL).

    python scripts/serve.py artifacts/behaviour-v0-baseline-muril --port 8008

Options: --host (default 127.0.0.1), --port (default $PORT or 8008). Set SF_BEHAVIOUR_TOKEN to require a bearer
token. The first start downloads the pinned encoder from Hugging Face (MuRIL ~950 MB). Needs ~1.5 GB RAM.

The baseline artifacts are research-only (LLM-proposed labels); see ml/README.md before serving one to users.
"""
import argparse
import json
import logging
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from sf_behaviour.predict import BehaviourPredictor  # noqa: E402
from sf_behaviour.serve import serve  # noqa: E402

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument("artifact")
p.add_argument("--host", default="127.0.0.1")
p.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8008)))
a = p.parse_args()

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
meta = json.loads((Path(a.artifact) / "artifact.json").read_text())
predictor = BehaviourPredictor.from_artifact(a.artifact)
serve(predictor, host=a.host, port=a.port, model_version=meta["config"]["model_version"], token=os.environ.get("SF_BEHAVIOUR_TOKEN") or None)
