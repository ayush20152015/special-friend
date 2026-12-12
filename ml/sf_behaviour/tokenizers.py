"""An offline, deterministic tokenizer with the subset of the Hugging Face call signature we use.
Only for tests and tiny smoke runs (no downloads); real runs use the encoder's own tokenizer."""

from __future__ import annotations

import hashlib
import re

import torch

_TOKEN = re.compile(r"\w+|[^\w\s]", re.UNICODE)


class HashTokenizer:
    pad_token_id = 0
    cls_token_id = 1
    sep_token_id = 2
    unk_token_id = 3

    def __init__(self, vocab_size: int = 512):
        self.vocab_size = vocab_size

    def tokenize(self, text: str) -> list[str]:
        return _TOKEN.findall(text.lower())

    def _id(self, tok: str) -> int:
        return 4 + int(hashlib.md5(tok.encode("utf-8")).hexdigest(), 16) % (self.vocab_size - 4)

    def __call__(self, text, text_pair=None, truncation=True, max_length=64, padding=True, return_tensors="pt", **_):
        texts = [text] if isinstance(text, str) else list(text)
        pairs = [text_pair] if isinstance(text_pair, str) else (list(text_pair) if text_pair is not None else [None] * len(texts))
        rows = []
        for a, b in zip(texts, pairs):
            ids = [self.cls_token_id] + [self._id(t) for t in self.tokenize(a)][: max_length - 2] + [self.sep_token_id]
            if b:
                room = max_length - len(ids) - 1
                if room > 0:
                    ids += [self._id(t) for t in self.tokenize(b)][:room] + [self.sep_token_id]
            rows.append(ids[:max_length])
        width = max(len(r) for r in rows)
        input_ids = torch.tensor([r + [0] * (width - len(r)) for r in rows])
        attention = torch.tensor([[1] * len(r) + [0] * (width - len(r)) for r in rows])
        return {"input_ids": input_ids, "attention_mask": attention}
