"""Brief §12-B: Behaviour Controller tests (tiny random encoder on CPU; no downloads)."""

import json
from pathlib import Path

import numpy as np
import pytest
import torch
from jsonschema import Draft202012Validator

from sf_behaviour.artifact import build_model, load_artifact, save_artifact
from sf_behaviour.config import Config
from sf_behaviour.data import build_targets
from sf_behaviour.labels import EMOTIONS, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS
from sf_behaviour.losses import multitask_loss
from sf_behaviour.metrics import expected_calibration_error, regression_report, singlelabel_report
from sf_behaviour.model import HEAD_SIZES, BehaviourController, masked_mean_pool, tiny_encoder
from sf_behaviour.pipeline import ML_ROOT, run
from sf_behaviour.predict import CONSERVATIVE, BehaviourPredictor
from sf_behaviour.tokenizers import HashTokenizer
from sf_behaviour.train import fit_temperature, set_seed, tokenize, train

CFG = Config.load(ML_ROOT / "configs/tiny-test.json")
OUTPUT_SCHEMA = Draft202012Validator(json.loads((ML_ROOT / "schemas/behaviour_output.v1.json").read_text()))


def full_record(i: int) -> dict:
    """A record with every label present, so every head gets a training signal."""
    return {
        "id": f"r{i}", "source": "sf_seed_v1", "conversation_id": f"c{i}",
        "context": [{"role": "user", "content": f"message number {i} aaj ka din {'accha' if i % 2 else 'bura'} tha"}],
        "labels": {
            "user_emotion": [EMOTIONS[i % len(EMOTIONS)]], "user_intent": [USER_INTENTS[i % len(USER_INTENTS)]],
            "response_intent": RESPONSE_INTENTS[i % len(RESPONSE_INTENTS)], "urgency": URGENCY[i % 3],
            **{name: ((i * 7 + j) % 10) / 10 for j, name in enumerate(REGRESSION)},
        },
        "annotation_version": "test",
    }


BATCH = [full_record(i) for i in range(12)]


def model_and_inputs(seed=0):
    set_seed(seed)
    model = BehaviourController(tiny_encoder(seed=seed), proj_dim=16, dropout=0.0)
    enc = tokenize(HashTokenizer(), BATCH, CFG)
    return model, enc


def test_every_head_has_the_documented_shape_and_range():
    model, enc = model_and_inputs()
    out = model(enc["input_ids"], enc["attention_mask"])
    B = len(BATCH)
    assert out["emotion_logits"].shape == (B, len(EMOTIONS))
    assert out["intent_logits"].shape == (B, len(USER_INTENTS))
    assert out["response_logits"].shape == (B, len(RESPONSE_INTENTS))
    assert out["urgency_logits"].shape == (B, len(URGENCY))
    assert out["regression"].shape == (B, len(REGRESSION))
    assert ((out["regression"] > 0) & (out["regression"] < 1)).all()
    assert all(torch.isfinite(v).all() for v in out.values())


def test_feature_normalizer_standardises_training_features_and_is_saved():
    from sf_behaviour.model import BehaviourHeads

    feats = torch.randn(50, 8) * 0.002 + 0.6  # tiny, nearly identical vectors like MuRIL's
    h = BehaviourHeads(8, 4)
    h.fit_normalizer(feats)
    z = (feats - h.feat_mean) / h.feat_std
    assert torch.allclose(z.mean(0), torch.zeros(8), atol=1e-3) and torch.allclose(z.std(0), torch.ones(8), atol=1e-3)
    assert {"feat_mean", "feat_std"} <= set(h.state_dict())


def test_mean_pooling_ignores_padding():
    hidden = torch.tensor([[[1.0], [3.0], [100.0]]])
    assert masked_mean_pool(hidden, torch.tensor([[1, 1, 0]])).item() == 2.0


@pytest.mark.parametrize("task", ["emotion", "intent", "response", "urgency", *REGRESSION])
def test_masked_labels_contribute_zero_loss_and_unmasked_contribute_loss(task):
    model, enc = model_and_inputs()
    out = model(enc["input_ids"], enc["attention_mask"])
    t = build_targets(BATCH)
    _, parts = multitask_loss(out, t)
    assert parts[task] > 0

    # Mask this task everywhere: its loss is exactly zero, and changing the hidden targets changes nothing.
    if task in REGRESSION:
        j = REGRESSION.index(task)
        t.regression_mask[:, j] = 0
        _, a = multitask_loss(out, t)
        t.regression[:, j] = 1 - t.regression[:, j]
        _, b = multitask_loss(out, t)
    else:
        setattr(t, f"{task}_mask", torch.zeros(len(BATCH)))
        _, a = multitask_loss(out, t)
        target = getattr(t, task)
        setattr(t, task, (1 - target) if target.dtype.is_floating_point else (target + 1) % 3)
        _, b = multitask_loss(out, t)
    assert a[task].item() == 0.0 and b[task].item() == 0.0
    assert not torch.isnan(a[task])


def test_partially_masked_task_only_uses_unmasked_rows():
    model, enc = model_and_inputs()
    out = model(enc["input_ids"], enc["attention_mask"])
    t = build_targets(BATCH)
    t.response_mask[6:] = 0
    _, masked = multitask_loss(out, t)
    sub = {k: v[:6] for k, v in out.items()}
    _, first_half = multitask_loss(sub, t.index(slice(0, 6)))
    assert torch.allclose(masked["response"], first_half["response"])


def test_one_batch_backprops_with_finite_loss_and_gradients():
    model, enc = model_and_inputs()
    loss, _ = multitask_loss(model(enc["input_ids"], enc["attention_mask"]), build_targets(BATCH))
    loss.backward()
    assert torch.isfinite(loss)
    grads = [p.grad for p in model.parameters() if p.grad is not None]
    assert grads and all(torch.isfinite(g).all() for g in grads)


def test_all_heads_receive_gradients_and_can_train():
    model, enc = model_and_inputs()
    t = build_targets(BATCH)
    opt = torch.optim.AdamW(model.parameters(), lr=3e-3)
    first = None
    for step in range(60):
        loss, parts = multitask_loss(model(enc["input_ids"], enc["attention_mask"]), t)
        opt.zero_grad()
        loss.backward()
        if step == 0:
            first = {k: float(v.detach()) for k, v in parts.items()}
            for name in HEAD_SIZES:
                g = model.heads.heads[name].weight.grad
                assert g is not None and g.abs().sum() > 0, f"head {name} got no gradient"
        opt.step()
    last = {k: float(v.detach()) for k, v in parts.items()}
    for task in first:
        assert last[task] < first[task], f"{task} did not improve ({first[task]:.4f} -> {last[task]:.4f})"


def test_frozen_baseline_leaves_the_encoder_untouched_and_unfreezing_is_selective():
    model, tok, _ = build_model(CFG)
    before = {k: v.clone() for k, v in model.encoder.state_dict().items()}
    train(CFG, model, tok, BATCH[:9], BATCH[9:])
    assert all(torch.equal(before[k], v) for k, v in model.encoder.state_dict().items())

    model.unfreeze_top_layers(1)
    trainable = {n.split(".")[2] for n, p in model.encoder.named_parameters() if p.requires_grad}
    assert trainable == {"1"}  # only the top of the 2 layers


def _predictor(threshold=0.0, temperature=1.0):
    model, enc = model_and_inputs()
    cfg = Config(**{**CFG.to_dict(), "split": tuple(CFG.split), "confidence_threshold": threshold})
    return BehaviourPredictor(model, HashTokenizer(), cfg, temperature)


def test_inference_output_matches_the_versioned_contract():
    p = _predictor()
    for ctx in ([{"role": "user", "content": "aaj interview mein fail ho gaya"}],
                [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hey!"}, {"role": "user", "content": "मुझे अकेला छोड़ दो"}]):
        out = p.predict(ctx, "friends")
        errors = list(OUTPUT_SCHEMA.iter_errors(out))
        assert not errors, errors[0].message
        assert out["model_version"] == "behaviour-tiny-test"
        assert out["diversity"] == 0.3  # untrained head outputs its declared default


def test_low_confidence_falls_back_to_conservative_signals():
    out = _predictor(threshold=1.01).predict([{"role": "user", "content": "hmm"}])
    assert out["fallback"] is True
    assert out["teasing"] == 0.0 and out["romance"] == 0.0
    assert {k: out[k] for k in CONSERVATIVE} == CONSERVATIVE
    assert not list(OUTPUT_SCHEMA.iter_errors(out))

    confident = _predictor(threshold=0.0).predict([{"role": "user", "content": "hmm"}])
    assert confident["fallback"] is False

    # A very high temperature flattens the distribution: confidence drops toward 1/11 and the controller falls back.
    flat = _predictor(threshold=0.2, temperature=1000.0).predict([{"role": "user", "content": "hmm"}])
    assert flat["confidence"] < 0.1 and flat["fallback"] is True


def test_artifact_roundtrip_gives_identical_predictions_and_detects_tampering(tmp_path):
    model, tok, _ = build_model(CFG)
    with torch.no_grad():  # make the heads differ from a fresh init so a silent non-load would show
        for prm in model.heads.parameters():
            prm.add_(0.05)
    p = BehaviourPredictor(model, tok, CFG, 1.3)
    save_artifact(tmp_path, model, CFG, 1.3)
    q = BehaviourPredictor.from_artifact(tmp_path)
    ctx = [{"role": "user", "content": "kal mera birthday hai 🎉"}]
    assert p.predict(ctx) == q.predict(ctx)
    assert q.temperature == 1.3
    meta = json.loads((tmp_path / "artifact.json").read_text())
    assert meta["labels"]["response_intent"] == RESPONSE_INTENTS
    blob = bytearray((tmp_path / "heads.safetensors").read_bytes())
    blob[-1] ^= 0xFF
    (tmp_path / "heads.safetensors").write_bytes(bytes(blob))
    with pytest.raises(ValueError, match="checksum"):
        load_artifact(tmp_path)


def test_fixed_seed_and_config_reproduce_the_evaluation(tmp_path):
    a = run(Config.load(ML_ROOT / "configs/tiny-test.json"), tmp_path / "a")
    b = run(Config.load(ML_ROOT / "configs/tiny-test.json"), tmp_path / "b")
    for split in a["headline"]:
        for k, v in a["headline"][split].items():
            assert v == pytest.approx(b["headline"][split][k], abs=1e-6), (split, k)
    assert (tmp_path / "a/heads.safetensors").read_bytes() == (tmp_path / "b/heads.safetensors").read_bytes()
    # The tiny run is a pipeline check, not a quality claim; the report still gets written.
    from sf_behaviour.report import write_report

    assert "Headline" in write_report(tmp_path / "a").read_text()


def test_head_initialisation_ignores_earlier_randomness():
    a, _, _ = build_model(CFG)
    torch.rand(1000)  # e.g. encoder loading that consumed random numbers
    b, _, _ = build_model(CFG)
    assert all(torch.equal(x, y) for x, y in zip(a.heads.state_dict().values(), b.heads.state_dict().values()))


def test_temperature_scaling_reduces_overconfidence():
    torch.manual_seed(0)
    labels = torch.randint(0, 4, (200,))
    logits = torch.randn(200, 4) * 0.5
    logits[torch.arange(200), labels] += 1.0
    logits *= 8  # overconfident
    t = fit_temperature(logits, labels)
    assert t > 1.5
    nll = lambda T: torch.nn.functional.cross_entropy(logits / T, labels).item()  # noqa: E731
    assert nll(t) < nll(1.0)


def test_multilabel_decoding_returns_above_threshold_labels_or_the_top_one():
    from sf_behaviour.predict import decode_multilabel

    probs = torch.tensor([[0.7, 0.6, 0.1], [0.2, 0.4, 0.1]])
    assert decode_multilabel(probs, 0.5).tolist() == [[True, True, False], [False, True, False]]


def test_metrics_on_known_values():
    rep = singlelabel_report(np.array([0, 0, 1, 2]), np.array([0, 1, 1, 2]), ["a", "b", "c"])
    assert rep["accuracy"] == 0.75
    assert rep["confusion_matrix"]["rows_true_cols_pred"] == [[1, 1, 0], [0, 1, 0], [0, 0, 1]]
    assert rep["per_class"]["a"] == {"precision": 1.0, "recall": 0.5, "f1": 0.6667, "support": 2}
    ece = expected_calibration_error(np.array([0.9, 0.9, 0.9, 0.9]), np.array([1, 1, 0, 0]))
    assert ece["ece"] == pytest.approx(0.4)
    reg = regression_report(np.array([[0.0], [1.0]]), np.array([[0.5], [0.5]]), np.array([[1], [0]]), ["x"])
    assert reg["x"]["n"] == 1 and reg["x"]["mae"] == 0.5
