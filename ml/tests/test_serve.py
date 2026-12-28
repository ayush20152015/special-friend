"""HTTP service contract: validation, auth, schema-checked output, no content in logs."""

import json
import re
import logging
import threading
import urllib.error
import urllib.request

import pytest

from sf_behaviour.labels import RELATIONSHIP_STAGES
from sf_behaviour.serve import MAX_TURNS, parse_request, serve, BadRequest

VALID = {
    "schema_version": "behaviour-output-v1",
    "user_emotion": ["happy"], "emotion_intensity": 0.7, "user_intent": ["sharing"],
    "response_intent": "celebration", "empathy": 0.6, "playfulness": 0.5, "romance": 0.1, "teasing": 0.1,
    "curiosity": 0.4, "expressiveness": 0.8, "diversity": 0.5, "urgency": "low", "confidence": 0.9,
    "fallback": False, "model_version": "behaviour-test",
}


class Fake:
    def __init__(self, out=None, boom=False):
        self.out, self.boom, self.calls = out or VALID, boom, []

    def predict(self, context, stage=None):
        self.calls.append((context, stage))
        if self.boom:
            raise RuntimeError("secret message text must not be logged")
        return self.out


@pytest.fixture
def server():
    started = []

    def start(predictor, token=None):
        ready = threading.Event()
        holder = {}

        def on_ready(httpd):
            holder["httpd"] = httpd
            ready.set()

        t = threading.Thread(target=serve, args=(predictor,), kwargs=dict(host="127.0.0.1", port=0, model_version="behaviour-test", token=token, ready=on_ready), daemon=True)
        t.start()
        assert ready.wait(5)
        started.append(holder["httpd"])
        return f"http://127.0.0.1:{holder['httpd'].server_port}"

    yield start
    for h in started:
        h.shutdown()


def call(url, path, body=None, headers=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(url + path, data=data, headers={"Content-Type": "application/json", **(headers or {})}, method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


ctx = [{"role": "assistant", "content": "kaisa raha?"}, {"role": "user", "content": "selection ho gaya!!"}]


def test_health_and_predict(server):
    fake = Fake()
    url = server(fake)
    assert call(url, "/health") == (200, {"status": "ok", "model_version": "behaviour-test", "labels_version": "labels-v1"})
    status, out = call(url, "/predict", {"context": ctx, "stage": "friends"})
    assert status == 200 and out == VALID
    assert fake.calls == [(ctx, "friends")]


@pytest.mark.parametrize("body,needle", [
    ({}, "context"),
    ({"context": []}, "context"),
    ({"context": [{"role": "user", "content": "x"}] * (MAX_TURNS + 1)}, "context"),
    ({"context": [{"role": "system", "content": "x"}]}, "context[0]"),
    ({"context": [{"role": "user", "content": "  "}]}, "content"),
    ({"context": [{"role": "user", "content": "x" * 2001}]}, "content"),
    ({"context": [{"role": "assistant", "content": "hi"}]}, "last turn"),
    ({"context": ctx, "stage": "married"}, "stage"),
    ({"context": ctx, "extra": 1}, "unknown"),
])
def test_rejects_bad_requests(body, needle):
    with pytest.raises(BadRequest, match=re.escape(needle)):
        parse_request(json.dumps(body).encode())


def test_accepts_every_known_stage_and_null():
    for s in [*RELATIONSHIP_STAGES, None]:
        assert parse_request(json.dumps({"context": ctx, "stage": s}).encode())[1] == s


def test_bad_json_and_oversized_bodies(server):
    url = server(Fake())
    assert call(url, "/predict", raw=b"{nope")[0] == 400
    assert call(url, "/predict", raw=b"x" * (64 * 1024 + 1))[0] == 413
    assert call(url, "/nope", {"context": ctx})[0] == 404


def test_token(server):
    url = server(Fake(), token="t0k3n-" + "x" * 20)
    assert call(url, "/predict", {"context": ctx})[0] == 401
    assert call(url, "/predict", {"context": ctx}, {"Authorization": "Bearer wrong"})[0] == 401
    assert call(url, "/predict", {"context": ctx}, {"Authorization": "Bearer t0k3n-" + "x" * 20})[0] == 200
    assert call(url, "/health")[0] == 200  # health needs no token


def test_off_contract_output_is_refused(server):
    url = server(Fake(out={**VALID, "response_intent": "flirt_hard"}))
    status, out = call(url, "/predict", {"context": ctx})
    assert status == 500 and out["error"]["code"] == "contract_violation"


def test_model_errors_and_logs_never_include_content(server, caplog):
    caplog.set_level(logging.INFO, logger="sf_behaviour.serve")
    url = server(Fake(boom=True))
    status, out = call(url, "/predict", {"context": ctx})
    assert status == 500 and out["error"]["code"] == "predict_failed"
    url2 = server(Fake())
    call(url2, "/predict", {"context": ctx})
    text = caplog.text
    assert "predict intent=celebration" in text
    assert "selection" not in text and "secret message" not in text and "kaisa" not in text


@pytest.mark.parametrize("body", [None, [], "x", {"context": None}, {"context": [None]}, {"context": [{"role": "user", "content": None}]},
                                  {"context": [{"role": None, "content": "hi"}]}, {"context": ctx, "stage": []}])
def test_null_and_wrong_types_are_bad_requests(server, body):
    assert call(server(Fake()), "/predict", body=body, raw=json.dumps(body).encode())[0] == 400


@pytest.mark.parametrize("out", [{**VALID, "empathy": float("nan")}, {**VALID, "confidence": None}, {**VALID, "user_emotion": None}])
def test_nan_or_null_output_is_a_contract_violation(server, out):
    status, body = call(server(Fake(out=out)), "/predict", {"context": ctx})
    assert status == 500 and body["error"]["code"] == "contract_violation"


def test_a_predictor_that_returns_nothing_is_refused(server):
    class Nothing(Fake):
        def predict(self, context, stage=None):
            return None

    status, body = call(server(Nothing()), "/predict", {"context": ctx})
    assert status == 500 and body["error"]["code"] == "contract_violation"
