from autoclip.app import ENV_NO_WORKER, create_app
from autoclip.db import store
from autoclip.db.models import Source, new_id
from fastapi.testclient import TestClient


def test_campaign_flag_settings_and_job_snapshots(monkeypatch, tmp_path):
    monkeypatch.setenv(ENV_NO_WORKER, "1")
    with TestClient(create_app()) as client:
        source = store.create_source(Source(id=new_id(), type="upload", path=str(tmp_path / "v")))
        payload = {"source_id": source.id, "campaign_id": "foltyn-gta6"}
        assert client.get("/api/settings").json()["campaign_features_enabled"] is True
        enabled = client.post("/api/jobs", json=payload)
        assert enabled.status_code == 201
        enabled_job = store.get_job(enabled.json()["id"])
        assert enabled_job.campaign

        response = client.put("/api/settings", json={"campaign_features_enabled": False})
        assert response.status_code == 200
        assert response.json()["campaign_features_enabled"] is False
        assert client.get("/api/settings").json()["campaign_features_enabled"] is False
        disabled = client.post("/api/jobs", json=payload)
        assert disabled.status_code == 201
        disabled_job = store.get_job(disabled.json()["id"])
        assert disabled_job.campaign is None
        assert disabled_job.settings["campaign_features_enabled"] is False
        assert store.get_job(enabled_job.id).campaign == enabled_job.campaign
        assert (
            client.put("/api/settings", json={"campaign_features_enabled": True}).json()[
                "campaign_features_enabled"
            ]
            is True
        )
        assert store.get_job(disabled_job.id).campaign is None
