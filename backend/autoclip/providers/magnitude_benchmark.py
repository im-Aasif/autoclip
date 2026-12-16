"""Loopback-only Magnitude comparison adapter. Not a saved app provider."""

from __future__ import annotations

import httpx

from .base import ClipCandidates, DetectionConfig, IncompleteResponse, LLMProvider, ProviderStatus

API = "http://127.0.0.1:10100/inference/v1"


def local_models() -> list[dict]:
    # Magnitude can also proxy cloud endpoints. Select only on-device model IDs.
    with httpx.Client(trust_env=False, timeout=5) as client:
        response = client.get(f"{API}/models")
        response.raise_for_status()
        return [
            model
            for model in response.json()["data"]
            if model["id"].startswith(("local:", "hf:"))
            and model.get("owned_by") in {"magnitude", "lm-studio"}
        ]


class MagnitudeBenchmark(LLMProvider):
    name = "magnitude"
    requires_key = False

    def __init__(self, model: str):
        if not model.startswith(("local:", "hf:")):
            raise ValueError("Use a local Magnitude model ID.")
        super().__init__(model, base_url=API)
        self.client = httpx.AsyncClient(trust_env=False, timeout=120, follow_redirects=False)
        self.requests = 0
        self.usage: list[dict] = []

    async def health_check(self) -> ProviderStatus:
        response = await self.client.get(f"{API}/models")
        response.raise_for_status()
        return ProviderStatus(
            self.name, any(m["id"] == self.model for m in response.json()["data"])
        )

    async def _complete(self, system: str, user: str, config: DetectionConfig) -> str:
        self.requests += 1
        response = await self.client.post(
            f"{API}/chat/completions",
            json={
                "model": self.model,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
                "temperature": config.temperature,
                "max_tokens": 1024,
                "reasoning_effort": "none",
                "response_format": {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "highlights",
                        "schema": ClipCandidates.model_json_schema(),
                    },
                },
            },
        )
        response.raise_for_status()
        data = response.json()
        if data.get("usage"):
            self.usage.append(data["usage"])
        choice = (data.get("choices") or [{}])[0]
        content = (choice.get("message") or {}).get("content")
        if choice.get("finish_reason") == "length" or not content:
            raise IncompleteResponse("Return fewer, shorter items.", provider=self.name)
        return content

    async def release(self) -> None:
        # The desktop service owns the model lifecycle.
        await self.client.aclose()
