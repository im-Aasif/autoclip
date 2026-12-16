"""Local-only evaluation must not use a saved provider key or a hosted endpoint."""

import json
import sys

import httpx
import pytest
from autoclip import evaluation
from autoclip.providers import DetectionConfig, TranscriptWindow
from autoclip.providers.magnitude_benchmark import API, MagnitudeBenchmark


async def test_schema_benchmark_retries_malformed_content_without_cloud_auth(monkeypatch):
    calls = []

    async def send(self, request, **kwargs):
        assert str(request.url) == f"{API}/chat/completions"
        assert "authorization" not in request.headers
        calls.append(json.loads(request.content))
        content = "not JSON" if len(calls) == 1 else '{"clips":[]}'
        return httpx.Response(
            200,
            request=request,
            json={
                "choices": [{"message": {"content": content}, "finish_reason": "stop"}],
                "usage": {"completion_tokens": 5},
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "send", send)
    provider = MagnitudeBenchmark("local:test")
    try:
        result = await provider.detect_highlights(
            TranscriptWindow(text="[0]hello [1]world", first_word=0, last_word=1),
            DetectionConfig(schema_output=True),
        )
        assert not result.clips
        assert provider.requests == len(provider.usage) == 2
        assert calls[0]["reasoning_effort"] == "none"
        assert calls[0]["response_format"]["type"] == "json_schema"
        assert calls[0]["max_tokens"] == 1024
    finally:
        await provider.release()
    assert provider.client.is_closed


def test_only_confirmed_local_models_are_listed(monkeypatch):
    def get(self, url):
        assert url == f"{API}/models"
        return httpx.Response(
            200,
            request=httpx.Request("GET", url),
            json={
                "data": [
                    {"id": "hf:local", "owned_by": "magnitude"},
                    {"id": "local:desktop", "owned_by": "lm-studio"},
                    {"id": "hf:proxied", "owned_by": "cloud"},
                    {"id": "remote:model", "owned_by": "magnitude"},
                ]
            },
        )

    monkeypatch.setattr(httpx.Client, "get", get)
    assert [m["id"] for m in evaluation.local_models()] == ["hf:local", "local:desktop"]


def test_magnitude_refuses_nonlocal_model():
    with pytest.raises(ValueError):
        MagnitudeBenchmark("remote:model")


def test_magnitude_cli_requires_listed_model_and_skips_ollama(monkeypatch, tmp_path):
    from pathlib import Path

    fixture = Path(__file__).parent / "fixtures" / "jwst_editorial.json"
    output = tmp_path / "report.json"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "evaluation",
            "--engine",
            "magnitude",
            "--model",
            "local:missing",
            "--transcript",
            str(fixture),
            "--output",
            str(output),
            "--run",
        ],
    )

    def get(url, **kwargs):
        assert url == "http://127.0.0.1:8000/api/health"
        return httpx.Response(200, json={})

    monkeypatch.setattr(httpx, "get", get)
    monkeypatch.setattr(evaluation, "local_models", lambda: [{"id": "local:other"}])
    with pytest.raises(SystemExit) as exc:
        evaluation.main()
    assert exc.value.code == 2
    assert not output.exists()
