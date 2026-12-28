"""HTTP service for the Behaviour Controller (the server's BEHAVIOUR_SERVICE_URL).

Standard library only (http.server) on top of BehaviourPredictor:

    POST /predict  {"context": [{"role": "user"|"assistant", "content": "..."}], "stage": "friends"|null}
                   -> behaviour-output-v1 (ml/schemas/behaviour_output.v1.json)
    GET  /health   -> {"status": "ok", "model_version": ..., "labels_version": ...}

- Requests are validated: at most 20 turns, 2,000 characters per turn, 64 KB body, last turn from the user,
  a known stage.
- Every response is checked against the output schema before it is sent. A model that produces something
  off-contract answers 500, and the server then falls back to its rules.
- If SF_BEHAVIOUR_TOKEN is set, requests need "Authorization: Bearer <token>".
- Logs carry labels and latency only, never message text.
- Inference runs one request at a time (a lock), which is safe for torch and enough for one small instance.
"""

from __future__ import annotations

import hmac
import json
import logging
import math
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Protocol

from jsonschema import Draft202012Validator

from .labels import LABELS_VERSION, RELATIONSHIP_STAGES
from .pipeline import ML_ROOT

log = logging.getLogger("sf_behaviour.serve")

MAX_BODY = 64 * 1024
MAX_TURNS = 20
MAX_CHARS = 2000
OUTPUT_VALIDATOR = Draft202012Validator(json.loads((ML_ROOT / "schemas/behaviour_output.v1.json").read_text()))


class Predictor(Protocol):
    def predict(self, context: list[dict], stage: str | None = None) -> dict: ...


class BadRequest(ValueError):
    pass


def parse_request(body: bytes) -> tuple[list[dict], str | None]:
    """Validates a /predict body. Error messages name the field, never echo the content."""
    try:
        data = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise BadRequest("body must be JSON") from None
    if not isinstance(data, dict):
        raise BadRequest("body must be an object")
    if set(data) - {"context", "stage"}:
        raise BadRequest("unknown fields")
    ctx = data.get("context")
    if not isinstance(ctx, list) or not 1 <= len(ctx) <= MAX_TURNS:
        raise BadRequest(f"context must be a list of 1-{MAX_TURNS} turns")
    turns = []
    for i, t in enumerate(ctx):
        if not isinstance(t, dict) or t.get("role") not in ("user", "assistant") or not isinstance(t.get("content"), str):
            raise BadRequest(f"context[{i}] must be {{role: user|assistant, content: string}}")
        if not t["content"].strip() or len(t["content"]) > MAX_CHARS:
            raise BadRequest(f"context[{i}].content must be 1-{MAX_CHARS} characters")
        turns.append({"role": t["role"], "content": t["content"]})
    if turns[-1]["role"] != "user":
        raise BadRequest("the last turn must be from the user")
    stage = data.get("stage")
    if stage is not None and stage not in RELATIONSHIP_STAGES:
        raise BadRequest(f"stage must be one of {RELATIONSHIP_STAGES} or null")
    return turns, stage


def make_handler(predictor: Predictor, *, model_version: str, token: str | None = None) -> type[BaseHTTPRequestHandler]:
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        server_version = "sf-behaviour/1"

        def _send(self, status: int, payload: dict) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _error(self, status: int, code: str, message: str) -> None:
            self._send(status, {"error": {"code": code, "message": message}})

        def _authorized(self) -> bool:
            if not token:
                return True
            given = self.headers.get("Authorization", "")
            return hmac.compare_digest(given.encode(), f"Bearer {token}".encode())

        def log_message(self, fmt: str, *args) -> None:  # default access log goes to stderr; keep it quiet
            pass

        def do_GET(self) -> None:
            if self.path == "/health":
                return self._send(200, {"status": "ok", "model_version": model_version, "labels_version": LABELS_VERSION})
            self._error(404, "not_found", "Route not found")

        def do_POST(self) -> None:
            if self.path != "/predict":
                return self._error(404, "not_found", "Route not found")
            if not self._authorized():
                return self._error(401, "unauthorized", "Bad token")
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = -1
            if length < 0 or length > MAX_BODY:
                return self._error(413, "too_large", f"body must be at most {MAX_BODY} bytes")
            try:
                context, stage = parse_request(self.rfile.read(length))
            except BadRequest as e:
                return self._error(400, "validation_error", str(e))

            started = time.perf_counter()
            try:
                with lock:
                    out = predictor.predict(context, stage)
            except Exception as e:  # noqa: BLE001 - report the kind only
                log.error("predict failed: %s", type(e).__name__)
                return self._error(500, "predict_failed", "prediction failed")
            # JSON Schema ranges let NaN through, and NaN isn't valid JSON.
            bad = [k for k, v in out.items() if isinstance(v, float) and not math.isfinite(v)] if isinstance(out, dict) else []
            if bad:
                log.error("output is not a finite number at %s", bad[0])
                return self._error(500, "contract_violation", "model output failed validation")
            errors = sorted(OUTPUT_VALIDATOR.iter_errors(out), key=lambda e: list(e.path))
            if errors:
                log.error("output violates contract at %s", "/".join(map(str, errors[0].path)))
                return self._error(500, "contract_violation", "model output failed validation")
            ms = (time.perf_counter() - started) * 1000
            log.info("predict intent=%s confidence=%.2f fallback=%s turns=%d ms=%.0f",
                     out["response_intent"], out["confidence"], out["fallback"], len(context), ms)
            self._send(200, out)

    return Handler


def serve(predictor: Predictor, *, host: str, port: int, model_version: str, token: str | None = None,
          ready: Callable[[ThreadingHTTPServer], None] | None = None) -> None:
    httpd = ThreadingHTTPServer((host, port), make_handler(predictor, model_version=model_version, token=token))
    log.info("listening on http://%s:%d model=%s auth=%s", host, httpd.server_port, model_version, "on" if token else "off")
    if ready:
        ready(httpd)
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()
