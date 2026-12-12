"""The committed baseline checkpoints are consistent with this code (no encoder download needed)."""

import hashlib
import json
import re

import pytest
from safetensors.torch import load_file

from sf_behaviour.labels import EMOTIONS, LABELS_VERSION, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS
from sf_behaviour.model import BehaviourHeads
from sf_behaviour.pipeline import ML_ROOT

ARTIFACTS = sorted(p.parent for p in (ML_ROOT / "artifacts").glob("*/artifact.json"))


def test_baseline_checkpoints_and_benchmark_are_committed():
    assert len(ARTIFACTS) >= 2
    bench = json.loads((ML_ROOT / "artifacts/encoder-benchmark.json").read_text())
    assert (ML_ROOT / "artifacts" / bench["selected"] / "artifact.json").exists()


@pytest.mark.parametrize("art", ARTIFACTS, ids=lambda p: p.name)
def test_checkpoint_matches_code_labels_checksum_and_pinned_encoder(art):
    meta = json.loads((art / "artifact.json").read_text())
    assert meta["labels_version"] == LABELS_VERSION
    assert meta["labels"] == {"user_emotion": EMOTIONS, "user_intent": USER_INTENTS, "response_intent": RESPONSE_INTENTS, "urgency": URGENCY, "regression": REGRESSION}
    assert hashlib.sha256((art / "heads.safetensors").read_bytes()).hexdigest() == meta["heads_sha256"]
    assert re.fullmatch(r"[0-9a-f]{40}", meta["config"]["encoder_revision"])
    heads = BehaviourHeads(hidden_size=768, proj_dim=meta["config"]["proj_dim"])
    heads.load_state_dict(load_file(str(art / "heads.safetensors")))  # strict: shapes must match

    # Trained on unreviewed LLM-drafted labels, so it must say it is research-only.
    assert meta["config"]["training_mode"] == "research"
    assert any("research-only" in w for w in meta["licence_warnings"])
    metrics = json.loads((art / "metrics.json").read_text())
    assert metrics["headline"]["heldout_hinglish"]["n"] == 62
    assert (art / "report.md").exists()
