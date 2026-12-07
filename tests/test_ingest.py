"""Actionable YouTube extraction errors."""

import asyncio
import threading
from pathlib import Path

import pytest
from autoclip.api import sources
from autoclip.config import IngestSettings
from autoclip.db.models import Source
from autoclip.pipeline import ingest
from autoclip.pipeline.ingest import _translate_ytdlp_error


def test_missing_formats_explains_runtime_and_cookie_session() -> None:
    error = _translate_ytdlp_error(
        RuntimeError("\x1b[0;31mERROR:\x1b[0m Requested format is not available"),
        IngestSettings(cookies_from_browser="firefox"),
    )
    assert "Node.js" in error.hint
    assert "cookies" in error.hint
    assert "\x1b" not in str(error)


async def test_cancelled_upload_removes_real_staging_file(monkeypatch, tmp_path) -> None:
    original = sources.tempfile.NamedTemporaryFile
    staged = []

    def create(*args, **kwargs):
        handle = original(*args, dir=tmp_path, **kwargs)
        staged.append(Path(handle.name))
        return handle

    class Upload:
        filename = "input.mp4"
        calls = 0

        async def read(self, size):
            self.calls += 1
            if self.calls == 1:
                return b"partial"
            assert staged[0].exists()
            raise asyncio.CancelledError

    monkeypatch.setattr(sources.tempfile, "NamedTemporaryFile", create)
    with pytest.raises(asyncio.CancelledError):
        await sources.upload_source(Upload())
    assert len(staged) == 1
    assert not staged[0].exists()


async def test_cancelled_upload_joins_ingest_before_removing_staging(monkeypatch, tmp_path) -> None:
    entered = threading.Event()
    release = threading.Event()
    staged = []
    registered = []
    original = sources.tempfile.NamedTemporaryFile

    def create(*args, **kwargs):
        handle = original(*args, dir=tmp_path, **kwargs)
        staged.append(Path(handle.name))
        return handle

    class Upload:
        filename = "original.mp4"
        chunks = iter([b"video", b""])

        async def read(self, size):
            return next(self.chunks)

    def ingest_file(path, *, move, title):
        entered.set()
        if not release.wait(5):
            raise RuntimeError("test did not release ingest worker")
        assert path.read_bytes() == b"video"
        return Source(id="source", type="upload", path="stored.mp4", filename=path.name)

    monkeypatch.setattr(sources.tempfile, "NamedTemporaryFile", create)
    monkeypatch.setattr(sources.ingest, "ingest_file", ingest_file)
    monkeypatch.setattr(sources.store, "create_source", registered.append)
    task = asyncio.create_task(sources.upload_source(Upload()))
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel("request cancelled")
        # Let the cancellation reach the awaiter while the worker is still blocked.
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        task.cancel("repeated cancellation")
        await asyncio.sleep(0)
        assert not task.done()
        assert staged[0].read_bytes() == b"video"
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError, match="request cancelled"):
            await asyncio.wait_for(task, 2)
    assert not staged[0].exists()
    assert len(registered) == 1
    assert registered[0].id == "source"
    assert registered[0].filename == "original.mp4"


async def test_registration_failure_removes_only_new_source_directory(
    monkeypatch, tmp_path
) -> None:
    new_dir = tmp_path / "new"
    other_dir = tmp_path / "existing"
    new_dir.mkdir()
    other_dir.mkdir()
    (new_dir / "source.mp4").write_bytes(b"new")
    (other_dir / "source.mp4").write_bytes(b"existing")
    source = Source(id="new", type="upload", path=str(new_dir / "source.mp4"))
    monkeypatch.setattr(sources.paths, "source_media_dir", lambda source_id: tmp_path / source_id)

    def fail_registration(value):
        assert value is source
        raise RuntimeError("registration failed")

    monkeypatch.setattr(sources.store, "create_source", fail_registration)
    with pytest.raises(RuntimeError, match="registration failed"):
        await sources._import_and_register(lambda: source)
    assert not new_dir.exists()
    assert (other_dir / "source.mp4").read_bytes() == b"existing"


async def test_upload_reports_original_basename(monkeypatch) -> None:
    class Upload:
        filename = r"C:\videos\my original.mp4"
        chunks = iter([b"video", b""])

        async def read(self, size):
            return next(self.chunks)

    def ingest_file(path, *, move, title):
        assert path.read_bytes() == b"video"
        return Source(id="source", type="upload", path="stored.mp4", filename=path.name)

    async def register(callback):
        return callback()

    monkeypatch.setattr(sources.ingest, "ingest_file", ingest_file)
    monkeypatch.setattr(sources, "_import_and_register", register)
    result = await sources.upload_source(Upload())
    assert result.filename == "my original.mp4"


def test_youtube_probe_failure_removes_download_and_preserves_error(monkeypatch, tmp_path) -> None:
    import yt_dlp

    target = tmp_path / "source-dir"
    monkeypatch.setattr(ingest.paths, "source_media_dir", lambda _: target)

    class Download:
        def __init__(self, options):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def extract_info(self, url, download):
            (target / "source.mp4").write_bytes(b"downloaded")
            return {"title": "test"}

    def fail(path):
        assert path.exists()
        raise ingest.IngestError("unreadable media", hint="probe details")

    monkeypatch.setattr(yt_dlp, "YoutubeDL", Download)
    monkeypatch.setattr(ingest, "_probe_and_validate", fail)
    with pytest.raises(ingest.IngestError, match="unreadable media") as exc:
        ingest.ingest_youtube("https://youtube.com/watch?v=test")
    assert "probe details" in str(exc.value)
    assert not target.exists()
