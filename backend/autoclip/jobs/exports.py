"""Server-owned render worker; SQLite owns the queue, not the browser connection."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time

from .. import paths
from ..config import ExportSettings
from ..db import export_tasks as tasks
from ..pipeline import export, render_snapshot
from ..pipeline.resources import PipelineCancelled, resources

log = logging.getLogger(__name__)


class ExportQueue:
    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._wakeup: asyncio.Event | None = None
        self._stopping = False

    async def start(self):
        await asyncio.to_thread(tasks.recover)
        self._stopping = False
        self._wakeup = asyncio.Event()
        self._task = asyncio.create_task(self._worker(), name="autoclip-export-queue")
        self.notify()

    def notify(self):
        if self._wakeup is not None:
            self._wakeup.set()

    async def stop(self):
        self._stopping = True
        self.notify()
        if self._task:
            # Never cancel to_thread's awaiter: join the cooperative render first.
            await self._task
        self._task = None
        self._wakeup = None

    async def _worker(self):
        while not self._stopping:
            self._wakeup.clear()
            task = await asyncio.to_thread(tasks.claim)
            if task is None:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wakeup.wait(), timeout=1)
                continue
            await asyncio.to_thread(self._run_one, task)

    def _run_one(self, task):
        task_id = task["id"]
        snapshot = task["snapshot"]
        destination = (
            paths.exports_dir()
            / task["job_id"]
            / task["clip_id"]
            / task_id
            / export.output_filename(snapshot["clip"]["title"] or "clip", snapshot["ratio"])
        )
        work_dir = paths.job_work_dir(task["job_id"]) / "export-tasks" / task_id

        def cancelled():
            return self._stopping or tasks.should_cancel(task_id)

        last_progress = 0.0

        def progress(fraction):
            nonlocal last_progress
            now = time.monotonic()
            if now - last_progress >= 0.25:
                tasks.progress(task_id, 0.1 + 0.89 * fraction, "rendering")
                last_progress = now

        try:
            with resources(cancelled):
                tasks.progress(task_id, 0.02, "preparing")
                request = render_snapshot.prepare(snapshot, destination, work_dir, cancelled)
                if cancelled():
                    raise PipelineCancelled("Export cancelled.")
                settings = ExportSettings(**snapshot["settings"])
                fingerprint = export.request_fingerprint(request, settings)
                if not export.is_completed_export(destination, fingerprint):
                    export.export_clip(
                        request,
                        work_dir=work_dir,
                        settings=settings,
                        on_progress=progress,
                        cancelled=cancelled,
                    )
                if cancelled():
                    raise PipelineCancelled("Export cancelled.")
                if not tasks.finish(task_id, destination):
                    tasks.interrupt(task_id, stopping=self._stopping)
        except PipelineCancelled:
            tasks.interrupt(task_id, stopping=self._stopping)
        except Exception as exc:
            log.exception("Export task %s failed", task_id)
            tasks.interrupt(task_id, error=str(exc), stopping=self._stopping)


queue = ExportQueue()
