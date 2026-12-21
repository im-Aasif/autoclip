"""Run from the repo root after building Vue. No existing jobs, keys or models used."""

import gc
import os
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import uvicorn
from autoclip import app, config, db, paths
from autoclip.api.clips import _crop_key
from autoclip.db import store
from autoclip.db.models import Clip, Job, Source
from autoclip.pipeline import cache, prepare
from autoclip.pipeline.reframe.croppath import centre_crop
from autoclip.pipeline.runner import JobWorkspace
from autoclip.pipeline.transcript import Transcript, Word

HERE = Path(__file__).resolve().parent


def seed(root: Path) -> None:
    paths.ensure_layout()
    db.init()
    settings = config.load()
    settings.export.prefer_hardware_encoder = False
    settings.export.write_srt = True
    config.save(settings)
    media = root / "sample.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=blue:s=640x360:r=24:d=4,drawbox=x=0:y=0:w=240:h=360:c=red:t=fill",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(media),
        ],
        check=True,
    )
    source = store.create_source(
        Source(
            id="source",
            type="upload",
            path=str(media),
            title="Sample",
            duration_s=4.0,
            width=640,
            height=360,
            fps=24,
        )
    )
    job = store.create_job(
        Job(
            id="sample",
            source_id=source.id,
            status="done",
            progress=1,
            settings={
                "export": {"centre_crop": True},
                "clips": {"min_duration_s": 0.5, "max_duration_s": 4},
            },
        )
    )
    clip = Clip(
        id="moment",
        job_id=job.id,
        rank=1,
        start_s=1.0,
        end_s=3.0,
        start_word=0,
        end_word=0,
        title="Sample clip",
        score=90,
    )
    store.replace_clips(
        job.id,
        [clip],
        alternative_cuts={
            clip.id: [{"start_s": 0.5, "end_s": 3.5, "start_word": 0, "end_word": 0}]
        },
    )
    workspace = JobWorkspace(job.id)
    Transcript(words=[Word("Sample", 1.5, 2.4)]).save(workspace.transcript)
    prepare.extract_audio(media, workspace.audio, duration_s=4)
    cache.record(
        workspace.transcript,
        cache.fingerprint(
            [
                "transcript-v1",
                cache.source_key(source),
                cache.file_digest(workspace.audio),
                config.Settings.model_validate(job.settings).whisper.model_dump(),
            ]
        ),
    )
    # Deliberately off-centre: the default centre crop would show blue.
    crop = centre_crop(640, 360, 2)
    crop.segments[0].keyframes[0].x = 0
    crop.source_start_s, crop.source_end_s, crop.ratio = 1, 3, "9:16"
    target = workspace.crop_path(clip.id)
    crop.save(target)
    cache.record(target, _crop_key(workspace, clip, source, "9:16"))


def main() -> None:
    with tempfile.TemporaryDirectory() as home, socket.socket() as sock:
        os.environ.update(AUTOCLIP_HOME=home, AUTOCLIP_NO_WORKER="0")
        config.get_secret = lambda *_args, **_kwargs: None
        seed(Path(home))
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(app.create_app(), log_level="warning"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.1)
            if not server.started:
                raise RuntimeError("Test server did not start")
            subprocess.run(
                ["node", str(HERE / "media.mjs"), f"http://127.0.0.1:{sock.getsockname()[1]}"],
                check=True,
                timeout=120,
            )
        finally:
            server.should_exit = True
            thread.join(10)
            db.reset_connections()
            # Release cyclic SQLite connections left by finished executor threads on Windows.
            gc.collect()


if __name__ == "__main__":
    main()
