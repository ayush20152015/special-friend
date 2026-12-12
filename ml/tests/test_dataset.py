"""Brief §12-A: dataset and preprocessing tests."""

import copy
import json
import os

import pytest

from sf_behaviour.data import build_input, build_targets, label_available
from sf_behaviour.labels import REGRESSION
from sf_behaviour.manifest import LicenceError, check_training_records, load_manifest
from sf_behaviour.pipeline import DEFAULT_HELDOUT, DEFAULT_TRAIN_FILES, MANIFEST, prepare
from sf_behaviour.preprocess import (
    RecordError, deduplicate, leaked_conversations, load_jsonl, normalize_record, normalize_text, split_by_conversation, validate_record,
)

SEED = load_jsonl(DEFAULT_TRAIN_FILES[0])
HELDOUT = load_jsonl(DEFAULT_HELDOUT)


def rec(**over):
    base = {
        "id": "t1", "source": "sf_seed_v1", "conversation_id": "c1",
        "context": [{"role": "user", "content": "hi"}],
        "labels": {"response_intent": "casual_chat"}, "annotation_version": "test",
    }
    base.update(over)
    return base


# --- schema -----------------------------------------------------------------------------------

def test_every_committed_record_validates():
    assert len(SEED) > 150 and len(HELDOUT) > 50
    ids = [r["id"] for r in SEED + HELDOUT]
    assert len(ids) == len(set(ids)), "record ids must be unique"


@pytest.mark.parametrize("bad, msg", [
    (rec(labels={"response_intent": "flirt"}), "response_intent"),
    (rec(labels={"empathy": 1.5}), "empathy"),
    (rec(labels={"user_emotion": []}), "user_emotion"),
    (rec(context=[{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hey"}]), "end with the user"),
    (rec(context=[{"role": "system", "content": "x"}]), "role"),
    (rec(extra_field=1), "Additional properties"),
])
def test_invalid_records_are_rejected(bad, msg):
    with pytest.raises(RecordError, match=msg):
        validate_record(bad)


def test_jsonl_errors_name_file_and_line(tmp_path):
    p = tmp_path / "x.jsonl"
    p.write_text(json.dumps(rec()) + "\n{not json\n", encoding="utf-8")
    with pytest.raises(RecordError, match=r"x\.jsonl:2"):
        load_jsonl(p)


# --- missing labels ---------------------------------------------------------------------------

def test_missing_labels_are_masked_not_zero():
    present_zero = rec(labels={"teasing": 0.0, "response_intent": "comfort"})
    absent = rec(labels={"response_intent": "comfort"})
    masked = rec(labels={"teasing": 0.9, "response_intent": "comfort"}, label_mask={"teasing": False})
    t = build_targets([present_zero, absent, masked])
    j = REGRESSION.index("teasing")
    assert t.regression_mask[:, j].tolist() == [1.0, 0.0, 0.0]  # a real 0 counts; missing/masked don't
    assert t.regression[0, j] == 0.0
    assert t.emotion_mask.tolist() == [0.0, 0.0, 0.0]  # no emotion label anywhere
    assert t.response_mask.tolist() == [1.0, 1.0, 1.0]
    assert not label_available(masked, "teasing")


def test_seed_data_really_has_missing_labels():
    """The masks are exercised by real data, not just unit tests (diversity is never labelled)."""
    t = build_targets(SEED)
    cov = t.regression_mask.sum(0).tolist()
    assert cov[REGRESSION.index("diversity")] == 0
    assert 0 < cov[REGRESSION.index("romance")] < len(SEED)


# --- roles and order --------------------------------------------------------------------------

def test_roles_and_turn_order_are_preserved():
    for r in SEED + HELDOUT:
        roles = [t["role"] for t in r["context"]]
        assert roles[-1] == "user"
        assert all(a != b for a, b in zip(roles, roles[1:])), f"{r['id']}: roles must alternate"
        n = normalize_record(r)
        assert [t["role"] for t in n["context"]] == roles
        assert len(n["context"]) == len(r["context"])


def test_model_input_puts_latest_message_first_and_history_newest_first():
    ctx = [{"role": "user", "content": "one"}, {"role": "assistant", "content": "two"}, {"role": "user", "content": "three"}]
    latest, history = build_input(ctx, "friends", max_turns=6)
    assert latest == "three"
    assert history == "[stage: friends] | her: two | user: one"
    assert build_input(ctx, None, max_turns=1) == ("three", "her: two")


# --- normalization ----------------------------------------------------------------------------

def test_normalization_preserves_scripts_emojis_casing_and_code_switching():
    zwj_emoji = "bhai 10k run 🏃‍♂️ DONE!!"
    assert normalize_text(zwj_emoji) == zwj_emoji
    devanagari = "क्‍ष और र‌त्न"  # ZWJ/ZWNJ change Devanagari rendering: must survive
    assert normalize_text(devanagari) == devanagari
    assert normalize_text("Yaar   aaj\tbahut  ACHHA  din tha 😄") == "Yaar aaj bahut ACHHA din tha 😄"
    assert normalize_text("é") == "é"  # NFC composes
    assert normalize_text("line1\r\nline2\x07") == "line1\nline2"
    assert normalize_text("मेरा breakup हो गया yaar") == "मेरा breakup हो गया yaar"  # no translation


# --- de-duplication ---------------------------------------------------------------------------

def test_exact_and_near_duplicates_are_flagged():
    a = rec(id="a", conversation_id="ca", context=[{"role": "user", "content": "yaar aaj bahut bura din tha"}])
    exact = rec(id="b", conversation_id="cb", context=[{"role": "user", "content": "yaar  aaj bahut bura din tha"}])
    near = rec(id="c", conversation_id="cc", context=[{"role": "user", "content": "Yaaaar, aaj bahut bura din tha!! 😭"}])
    other = rec(id="d", conversation_id="cd", context=[{"role": "user", "content": "aaj promotion mil gaya"}])
    kept, flagged = deduplicate([a, exact, near, other])
    assert [r["id"] for r in kept] == ["a", "d"]
    assert {(f["id"], f["reason"]) for f in flagged} == {("b", "exact_duplicate"), ("c", "near_duplicate_conversation")}


def test_committed_seed_data_has_no_duplicates():
    _, flagged = deduplicate(SEED)
    assert flagged == []


# --- leakage ----------------------------------------------------------------------------------

def test_split_is_by_conversation_with_no_leakage():
    splits = split_by_conversation(SEED, (0.8, 0.1, 0.1), seed=13)
    assert leaked_conversations(splits) == set()
    assert sum(len(v) for v in splits.values()) == len(SEED)
    multi = {r["conversation_id"] for r in SEED if r["id"].endswith("_2")}
    assert multi, "seed data should contain multi-record conversations"
    for conv in multi:
        homes = {name for name, recs in splits.items() for r in recs if r["conversation_id"] == conv}
        assert len(homes) == 1


def test_leak_detector_catches_a_leak():
    assert leaked_conversations({"train": [rec(conversation_id="x")], "test": [rec(conversation_id="x")]}) == {"x"}


def test_prepared_data_keeps_heldout_out_of_training(tmp_path):
    out = prepare(out_dir=tmp_path)
    train_convs = {r["conversation_id"] for s in out["splits"].values() for r in s}
    assert not train_convs & {r["conversation_id"] for r in out["heldout"]}
    assert all(r["source"] == "sf_seed_v1" for s in out["splits"].values() for r in s)
    assert (tmp_path / "splits.json").exists() and (tmp_path / "train.jsonl").exists()


def test_prepare_refuses_heldout_data_in_training(tmp_path):
    with pytest.raises(LicenceError, match="evaluation-only"):
        prepare(train_files=[DEFAULT_TRAIN_FILES[0], DEFAULT_HELDOUT])


def test_prepare_refuses_heldout_that_duplicates_training(tmp_path):
    leak = copy.deepcopy(HELDOUT[0])
    leak.update(id="leak", conversation_id="leak", context=SEED[0]["context"])
    p = tmp_path / "heldout.jsonl"
    p.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in HELDOUT + [leak]) + "\n", encoding="utf-8")
    with pytest.raises(AssertionError, match="overlaps training"):
        prepare(heldout_file=p)


# --- licence manifest -------------------------------------------------------------------------

def test_every_source_records_origin_version_licence_attribution_and_commercial_status():
    m = load_manifest(MANIFEST)
    assert {"persona_chat", "blended_skill_talk", "soda", "sf_seed_v1", "sf_hinglish_heldout_v1"} <= set(m)
    for s in m.values():
        assert s.origin and s.version and s.license and s.attribution
        assert s.commercial_use in ("allowed", "prohibited", "unknown")
    for name in ("persona_chat", "blended_skill_talk", "soda"):
        assert not m[name].verified and not m[name].commercial_ok


def test_unverified_sources_are_blocked_from_commercial_training():
    m = load_manifest(MANIFEST)
    pc = rec(source="persona_chat", label_provenance="original")
    with pytest.raises(LicenceError, match="not verified"):
        check_training_records([pc], m, "commercial")
    assert any("persona_chat" in w for w in check_training_records([pc], m, "research"))


def test_unreviewed_llm_labels_are_blocked_from_commercial_training():
    m = load_manifest(MANIFEST)
    with pytest.raises(LicenceError, match="human review"):
        check_training_records(SEED[:1], m, "commercial")
    reviewed = dict(SEED[0], label_provenance="human_reviewed")
    assert check_training_records([reviewed], m, "commercial") == []


def test_unknown_source_and_bad_manifest_are_rejected(tmp_path):
    m = load_manifest(MANIFEST)
    with pytest.raises(LicenceError, match="not in the licence manifest"):
        check_training_records([rec(source="random_scrape")], m, "research")
    bad = json.loads(MANIFEST.read_text())
    bad["sources"][2]["verified"] = True  # PersonaChat claimed verified while its licence says UNVERIFIED
    p = tmp_path / "m.json"
    p.write_text(json.dumps(bad))
    with pytest.raises(LicenceError, match="UNVERIFIED"):
        load_manifest(p)


# --- tokenizers -------------------------------------------------------------------------------

SAMPLES = {
    "hindi": "आज मेरा इंटरव्यू था और मैं बहुत घबराया हुआ था।",
    "romanized_hindi": "yaar aaj ka din bahut lamba tha, thak gaya hoon",
    "english": "I finally passed my driving test!",
    "emoji": "🎉🎉 🏃‍♂️ ❤️",
    "mixed": "मेरा breakup हो गया yaar 💔 samajh nahi aa raha",
}

ENCODERS = ["FacebookAI/xlm-roberta-base", "google/muril-base-cased"]


def _tokenizer(name):
    try:
        from transformers import AutoTokenizer

        return AutoTokenizer.from_pretrained(name)
    except Exception as e:  # offline
        if os.environ.get("SF_REQUIRE_TOKENIZERS"):
            raise
        pytest.skip(f"tokenizer {name} unavailable offline ({type(e).__name__}); set SF_REQUIRE_TOKENIZERS=1 to fail instead")


@pytest.mark.tokenizers
@pytest.mark.parametrize("encoder", ENCODERS)
@pytest.mark.parametrize("kind", list(SAMPLES))
def test_encoder_tokenizers_keep_every_language(encoder, kind):
    tok = _tokenizer(encoder)
    text = SAMPLES[kind]
    ids = tok(text, "her: hello | user: hi", truncation="only_second", max_length=64)["input_ids"]
    content = [i for i in ids if i not in tok.all_special_ids or i == tok.unk_token_id]
    assert content, "text must not vanish"
    words = [w for w in text.split() if any(ch.isalnum() for ch in w)]
    if words:  # real words must not collapse into unknown tokens
        unk = sum(1 for i in ids if i == tok.unk_token_id)
        assert unk < len(words) / 2, f"{encoder} lost too much of {kind!r}: {tok.convert_ids_to_tokens(ids)}"
