"""Validation, normalization, de-duplication and leakage-safe splitting (brief §6, §12-A)."""

from __future__ import annotations

import hashlib
import json
import random
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Iterable

from jsonschema import Draft202012Validator

SCHEMA_PATH = Path(__file__).resolve().parent.parent / "schemas" / "record.v1.json"
_validator = Draft202012Validator(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))


class RecordError(ValueError):
    pass


def validate_record(record: dict, where: str = "") -> None:
    """Schema check plus rules the schema can't express."""
    errors = sorted(_validator.iter_errors(record), key=lambda e: list(e.path))
    if errors:
        e = errors[0]
        raise RecordError(f"{where}{'/'.join(map(str, e.path)) or '<root>'}: {e.message}")
    if record["context"][-1]["role"] != "user":
        raise RecordError(f"{where}context must end with the user's latest message")


def load_jsonl(path: str | Path) -> list[dict]:
    """Parses and validates every line; errors name the file and line."""
    out = []
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError as e:
                raise RecordError(f"{path}:{n}: invalid JSON ({e.msg})") from None
            validate_record(rec, f"{path}:{n}: ")
            out.append(rec)
    return out


def write_jsonl(path: str | Path, records: Iterable[dict]) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


# --- normalization -------------------------------------------------------------------------------

_CONTROL = re.compile(r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]")
_SPACES = re.compile(r"[ \t ]+")


def normalize_text(text: str) -> str:
    """Careful normalization: NFC only (NFKC would rewrite some characters), CRLF→LF, control chars removed,
    runs of spaces collapsed. Emojis, ZWJ/ZWNJ (needed by emoji sequences and Devanagari conjuncts),
    punctuation, casing and code-switching are preserved. No translation."""
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    text = _CONTROL.sub("", text)
    lines = [_SPACES.sub(" ", line).strip() for line in text.split("\n")]
    return "\n".join(line for line in lines if line)


def normalize_record(record: dict) -> dict:
    """Returns a copy with normalized turn text; roles, order, ids and labels are untouched."""
    out = dict(record)
    out["context"] = [{"role": t["role"], "content": normalize_text(t["content"])} for t in record["context"]]
    return out


# --- de-duplication ------------------------------------------------------------------------------

_NON_WORD = re.compile(r"[^\w]+", re.UNICODE)
_REPEATS = re.compile(r"(.)\1{2,}")


def _fingerprint_text(text: str) -> str:
    """Aggressive form used only for near-duplicate detection: casefold, drop punctuation/emojis,
    squeeze letter repeats ("yaaaar" → "yaar")."""
    t = _REPEATS.sub(r"\1\1", unicodedata.normalize("NFKC", text).casefold())
    return " ".join(_NON_WORD.sub(" ", t).split())


def _shingles(text: str, k: int = 5) -> set[str]:
    t = _fingerprint_text(text)
    return {t[i : i + k] for i in range(max(1, len(t) - k + 1))} if t else set()


def _jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def conversation_text(records: list[dict]) -> str:
    """All turns of a conversation (from its longest record), with roles."""
    longest = max(records, key=lambda r: len(r["context"]))
    return "\n".join(f"{t['role']}: {t['content']}" for t in longest["context"])


def deduplicate(records: list[dict], near_threshold: float = 0.9) -> tuple[list[dict], list[dict]]:
    """Removes exact duplicate records, then near-duplicate conversations (keeping the first seen).
    Returns (kept, flagged) where each flagged item says what it duplicated."""
    flagged: list[dict] = []
    seen: dict[str, str] = {}
    unique: list[dict] = []
    for r in records:
        key = hashlib.sha256(
            json.dumps([[t["role"], normalize_text(t["content"])] for t in r["context"]], ensure_ascii=False).encode()
        ).hexdigest()
        if key in seen:
            flagged.append({"id": r["id"], "reason": "exact_duplicate", "duplicate_of": seen[key]})
            continue
        seen[key] = r["id"]
        unique.append(r)

    by_conv: dict[str, list[dict]] = defaultdict(list)
    for r in unique:
        by_conv[r["conversation_id"]].append(r)
    kept_convs: list[tuple[str, set[str], str]] = []  # (conversation_id, shingles, fingerprint)
    dropped: set[str] = set()
    for conv_id, recs in by_conv.items():
        text = conversation_text(recs)
        fp, sh = _fingerprint_text(text), _shingles(text)
        match = next(
            (c for c, s, f in kept_convs if f == fp or (min(len(s), len(sh)) / max(len(s), len(sh), 1) >= near_threshold and _jaccard(s, sh) >= near_threshold)),
            None,
        )
        if match:
            dropped.add(conv_id)
            flagged.extend({"id": r["id"], "reason": "near_duplicate_conversation", "duplicate_of": match} for r in recs)
        else:
            kept_convs.append((conv_id, sh, fp))
    return [r for r in unique if r["conversation_id"] not in dropped], flagged


def cross_set_duplicates(train: list[dict], other: list[dict], threshold: float = 0.9) -> list[tuple[str, str]]:
    """Pairs (train conversation, other conversation) that are near-duplicates: used to prove the held-out set
    doesn't overlap the training data."""
    def convs(rs):
        g: dict[str, list[dict]] = defaultdict(list)
        for r in rs:
            g[r["conversation_id"]].append(r)
        return {c: _shingles(conversation_text(v)) for c, v in g.items()}

    a, b = convs(train), convs(other)
    return [(x, y) for x, sx in a.items() for y, sy in b.items() if _jaccard(sx, sy) >= threshold]


# --- splitting -----------------------------------------------------------------------------------

def split_by_conversation(
    records: list[dict], ratios: tuple[float, float, float] = (0.8, 0.1, 0.1), seed: int = 13
) -> dict[str, list[dict]]:
    """Assigns whole conversations to train/validation/test so no conversation leaks across splits."""
    if abs(sum(ratios) - 1) > 1e-6:
        raise ValueError("ratios must sum to 1")
    convs = sorted({r["conversation_id"] for r in records})
    random.Random(seed).shuffle(convs)
    n = len(convs)
    n_train = round(n * ratios[0])
    n_val = round(n * ratios[1])
    assign = {c: "train" for c in convs[:n_train]}
    assign.update({c: "validation" for c in convs[n_train : n_train + n_val]})
    assign.update({c: "test" for c in convs[n_train + n_val :]})
    out: dict[str, list[dict]] = {"train": [], "validation": [], "test": []}
    for r in records:
        out[assign[r["conversation_id"]]].append(r)
    return out


def leaked_conversations(splits: dict[str, list[dict]]) -> set[str]:
    """conversation_ids that appear in more than one split (must be empty)."""
    owner: dict[str, str] = {}
    leaked: set[str] = set()
    for name, recs in splits.items():
        for r in recs:
            prev = owner.setdefault(r["conversation_id"], name)
            if prev != name:
                leaked.add(r["conversation_id"])
    return leaked
