"""Dataset licence manifest (brief §6, §12-A): every source must be recorded, and unverified sources are
blocked from commercial training."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Literal

REQUIRED_FIELDS = ["id", "name", "origin", "version", "license", "attribution", "commercial_use", "verified", "role"]
COMMERCIAL_OK_PROVENANCE = {"original", "human_reviewed"}

Mode = Literal["research", "commercial"]


class LicenceError(ValueError):
    pass


@dataclass(frozen=True)
class Source:
    id: str
    name: str
    origin: str
    version: str
    license: str
    attribution: str
    commercial_use: str
    verified: bool
    role: str
    label_provenance: str | None = None
    verified_by: str | None = None
    notes: str = ""

    @property
    def commercial_ok(self) -> bool:
        return self.verified and self.commercial_use == "allowed" and "UNVERIFIED" not in (self.license, self.version)


def load_manifest(path: str | Path) -> dict[str, Source]:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    out: dict[str, Source] = {}
    for entry in raw["sources"]:
        missing = [f for f in REQUIRED_FIELDS if f not in entry or entry[f] in ("", None)]
        if missing:
            raise LicenceError(f"source {entry.get('id', '?')}: missing {missing}")
        if entry["commercial_use"] not in ("allowed", "prohibited", "unknown"):
            raise LicenceError(f"source {entry['id']}: commercial_use must be allowed|prohibited|unknown")
        if entry["role"] not in ("train", "eval_only"):
            raise LicenceError(f"source {entry['id']}: role must be train|eval_only")
        if entry["verified"] and "UNVERIFIED" in (entry["license"], entry["version"]):
            raise LicenceError(f"source {entry['id']}: verified=true but licence/version is UNVERIFIED")
        if entry["id"] in out:
            raise LicenceError(f"duplicate source id {entry['id']}")
        known = {k: entry.get(k) for k in Source.__dataclass_fields__}
        known["notes"] = known.get("notes") or ""
        out[entry["id"]] = Source(**known)
    return out


def check_training_records(records: Iterable[dict], manifest: dict[str, Source], mode: Mode) -> list[str]:
    """Raises if any record may not be trained on in this mode. Returns warnings for research mode."""
    warnings: set[str] = set()
    for r in records:
        src = manifest.get(r["source"])
        if src is None:
            raise LicenceError(f"record {r['id']}: source {r['source']!r} is not in the licence manifest")
        if src.role == "eval_only":
            raise LicenceError(f"record {r['id']}: source {src.id} is evaluation-only and must never be trained on")
        provenance = r.get("label_provenance") or src.label_provenance
        if mode == "commercial":
            if not src.commercial_ok:
                raise LicenceError(f"source {src.id}: licence not verified for commercial training")
            if provenance not in COMMERCIAL_OK_PROVENANCE:
                raise LicenceError(f"record {r['id']}: labels are {provenance!r}; commercial training needs human review")
        else:
            if not src.commercial_ok:
                warnings.add(f"{src.id}: licence unverified (research use only)")
            if provenance not in COMMERCIAL_OK_PROVENANCE:
                warnings.add(f"{src.id}: labels are {provenance} (not human-reviewed); model is research-only")
    return sorted(warnings)
