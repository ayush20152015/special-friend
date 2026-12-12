"""Multi-task Behaviour Controller: pretrained multilingual encoder + masked mean pooling + shared
projection + one head per task (brief §5)."""

from __future__ import annotations

import torch
from torch import nn

from .labels import EMOTIONS, REGRESSION, RESPONSE_INTENTS, URGENCY, USER_INTENTS

HEAD_SIZES = {
    "emotion": len(EMOTIONS),
    "intent": len(USER_INTENTS),
    "response": len(RESPONSE_INTENTS),
    "urgency": len(URGENCY),
    "regression": len(REGRESSION),
}


def masked_mean_pool(hidden: torch.Tensor, attention_mask: torch.Tensor) -> torch.Tensor:
    """Mean of token vectors, ignoring padding."""
    m = attention_mask.unsqueeze(-1).to(hidden.dtype)
    return (hidden * m).sum(1) / m.sum(1).clamp(min=1.0)


class BehaviourHeads(nn.Module):
    """Everything after the encoder. Small enough to ship as the baseline checkpoint."""

    def __init__(self, hidden_size: int, proj_dim: int = 256, dropout: float = 0.1):
        super().__init__()
        # Per-dimension standardisation of pooled features, fitted on the training set. Some encoders (MuRIL)
        # produce tiny, nearly parallel mean-pooled vectors that the heads can't separate otherwise.
        self.register_buffer("feat_mean", torch.zeros(hidden_size))
        self.register_buffer("feat_std", torch.ones(hidden_size))
        self.project = nn.Sequential(nn.Dropout(dropout), nn.Linear(hidden_size, proj_dim), nn.GELU(), nn.Dropout(dropout))
        self.heads = nn.ModuleDict({name: nn.Linear(proj_dim, n) for name, n in HEAD_SIZES.items()})

    @torch.no_grad()
    def fit_normalizer(self, features: torch.Tensor) -> None:
        if len(features) < 2:
            return
        self.feat_mean.copy_(features.mean(0))
        self.feat_std.copy_(features.std(0).clamp(min=1e-6))

    def forward(self, pooled: torch.Tensor) -> dict[str, torch.Tensor]:
        z = self.project((pooled - self.feat_mean) / self.feat_std)
        out = {f"{name}_logits": head(z) for name, head in self.heads.items() if name != "regression"}
        out["regression"] = torch.sigmoid(self.heads["regression"](z))  # each score in (0, 1)
        return out


class BehaviourController(nn.Module):
    def __init__(self, encoder: nn.Module, proj_dim: int = 256, dropout: float = 0.1):
        super().__init__()
        self.encoder = encoder
        self.heads = BehaviourHeads(encoder.config.hidden_size, proj_dim, dropout)

    def encode(self, input_ids: torch.Tensor, attention_mask: torch.Tensor) -> torch.Tensor:
        hidden = self.encoder(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        return masked_mean_pool(hidden, attention_mask)

    def forward(self, input_ids: torch.Tensor, attention_mask: torch.Tensor) -> dict[str, torch.Tensor]:
        return self.heads(self.encode(input_ids, attention_mask))

    def freeze_encoder(self) -> None:
        for p in self.encoder.parameters():
            p.requires_grad = False

    def unfreeze_top_layers(self, k: int) -> None:
        """Baseline = frozen encoder; stage 2 unfreezes the top k transformer layers."""
        self.freeze_encoder()
        layers = self.encoder.encoder.layer
        for layer in layers[len(layers) - k :] if k > 0 else []:
            for p in layer.parameters():
                p.requires_grad = True


def tiny_encoder(vocab_size: int = 512, hidden: int = 32, layers: int = 2, seed: int = 0) -> nn.Module:
    """A randomly initialised XLM-R-shaped encoder for tests: same code path, no download."""
    from transformers import XLMRobertaConfig, XLMRobertaModel

    torch.manual_seed(seed)
    cfg = XLMRobertaConfig(
        vocab_size=vocab_size, hidden_size=hidden, num_hidden_layers=layers, num_attention_heads=2,
        intermediate_size=hidden * 2, max_position_embeddings=130, pad_token_id=0, bos_token_id=1, eos_token_id=2,
    )
    return XLMRobertaModel(cfg, add_pooling_layer=False)


def load_encoder(name: str, revision: str | None = None):
    """(encoder, tokenizer, resolved revision) for a Hugging Face encoder.

    Prefers safetensors. Some encoders (MuRIL) only publish pytorch_model.bin; that is accepted only with
    torch >= 2.6, where Transformers loads it with weights_only=True (no arbitrary code execution)."""
    from transformers import AutoModel, AutoTokenizer

    tok = AutoTokenizer.from_pretrained(name, revision=revision)
    try:
        enc = AutoModel.from_pretrained(name, revision=revision, add_pooling_layer=False, use_safetensors=True)
    except OSError:
        major, minor = (int(x) for x in torch.__version__.split(".")[:2])
        if (major, minor) < (2, 6):
            raise RuntimeError(f"{name} has no safetensors weights; loading .bin needs torch >= 2.6") from None
        enc = AutoModel.from_pretrained(name, revision=revision, add_pooling_layer=False, use_safetensors=False)
    resolved = getattr(enc.config, "_commit_hash", None) or revision
    return enc, tok, resolved
