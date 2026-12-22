"""Durable render requests. State transitions and result publication are atomic."""

from __future__ import annotations

import json
from pathlib import Path

from . import connection
from .models import utcnow


def _task(row):
    if row is None:
        return None
    result = dict(row)
    result["snapshot"] = json.loads(result.pop("snapshot_json"))
    return result


def get(task_id: str) -> dict | None:
    with connection() as conn:
        return _task(conn.execute("SELECT * FROM export_tasks WHERE id = ?", (task_id,)).fetchone())


def by_request(key: str) -> dict | None:
    with connection() as conn:
        return _task(
            conn.execute("SELECT * FROM export_tasks WHERE request_key = ?", (key,)).fetchone()
        )


def list_for_job(job_id: str) -> list[dict]:
    with connection() as conn:
        return [
            _task(row)
            for row in conn.execute(
                "SELECT * FROM export_tasks WHERE job_id = ? ORDER BY created_at, rowid", (job_id,)
            )
        ]


def enqueue(task_id: str, clip_id: str, job_id: str, snapshot: dict, key: str | None) -> dict:
    now = utcnow()
    with connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if key:
            existing = conn.execute(
                "SELECT * FROM export_tasks WHERE request_key = ?", (key,)
            ).fetchone()
            if existing:
                return _task(existing)
        conn.execute(
            "INSERT INTO export_tasks (id, clip_id, job_id, request_key, snapshot_json, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (task_id, clip_id, job_id, key, json.dumps(snapshot), now, now),
        )
    task = get(task_id)
    if task is None:
        raise RuntimeError("New export task not found after insert")
    return task


def recover() -> None:
    with connection() as conn:
        conn.execute(
            "UPDATE export_tasks SET status = CASE WHEN cancel_requested THEN 'cancelled' "
            "ELSE 'queued' END, stage = CASE WHEN cancel_requested THEN 'cancelled' "
            "ELSE 'queued' END, "
            "progress = 0, updated_at = ? WHERE status = 'running'",
            (utcnow(),),
        )


def claim() -> dict | None:
    with connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM export_tasks WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1"
        ).fetchone()
        if row is None:
            return None
        conn.execute(
            "UPDATE export_tasks SET status = 'running', stage = 'waiting', "
            "attempts = attempts + 1, updated_at = ? WHERE id = ?",
            (utcnow(), row["id"]),
        )
    return get(row["id"])


def progress(task_id: str, fraction: float, stage: str) -> None:
    with connection() as conn:
        conn.execute(
            "UPDATE export_tasks SET progress = ?, stage = ?, updated_at = ? "
            "WHERE id = ? AND status = 'running'",
            (max(0, min(0.99, fraction)), stage, utcnow(), task_id),
        )


def should_cancel(task_id: str) -> bool:
    """Cheap cooperative checks must not deserialize a whole transcript per frame."""
    with connection() as conn:
        row = conn.execute(
            "SELECT cancel_requested, status FROM export_tasks WHERE id = ?", (task_id,)
        ).fetchone()
    return row is None or bool(row[0]) or row[1] != "running"


def cancel(task_id: str) -> None:
    with connection() as conn:
        conn.execute(
            "UPDATE export_tasks SET cancel_requested = 1, updated_at = ?, "
            "status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END, "
            "stage = CASE WHEN status = 'queued' THEN 'cancelled' ELSE stage END "
            "WHERE id = ? AND status IN ('queued', 'running')",
            (utcnow(), task_id),
        )


def retry(task_id: str) -> None:
    with connection() as conn:
        conn.execute(
            "UPDATE export_tasks SET status = 'queued', stage = 'queued', progress = 0, "
            "cancel_requested = 0, error = NULL, updated_at = ? "
            "WHERE id = ? AND status IN ('failed', 'cancelled')",
            (utcnow(), task_id),
        )


def interrupt(task_id: str, *, error: str | None = None, stopping: bool = False) -> None:
    with connection() as conn:
        conn.execute(
            "UPDATE export_tasks SET status = CASE WHEN cancel_requested THEN 'cancelled' "
            "WHEN ? THEN 'queued' ELSE 'failed' END, stage = 'stopped', error = ?, "
            "updated_at = ? WHERE id = ? AND status = 'running'",
            (stopping, error, utcnow(), task_id),
        )


def finish(task_id: str, path: Path) -> bool:
    """Publish the file once; never label a newer clip revision as exported."""
    with connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        task = _task(conn.execute("SELECT * FROM export_tasks WHERE id = ?", (task_id,)).fetchone())
        if not task or task["status"] != "running" or task["cancel_requested"]:
            return False
        snapshot = task["snapshot"]
        conn.execute(
            "INSERT INTO exports (id, clip_id, path, ratio, style, size_bytes, "
            "created_at, snapshot_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                task_id,
                task["clip_id"],
                str(path),
                snapshot["ratio"],
                snapshot["style"]["key"],
                path.stat().st_size,
                utcnow(),
                json.dumps(snapshot),
            ),
        )
        conn.execute(
            "UPDATE clips SET status = 'exported' WHERE id = ? AND revision = ?",
            (task["clip_id"], snapshot["clip"]["revision"]),
        )
        conn.execute(
            "UPDATE export_tasks SET status = 'done', stage = 'done', progress = 1, "
            "export_id = ?, updated_at = ? WHERE id = ?",
            (task_id, utcnow(), task_id),
        )
    return True
