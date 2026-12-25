"""The service's Postgres migrations, under the platform's rules (kaldera.service.migrate)."""

from __future__ import annotations

from pathlib import Path

from kaldera.service.migrate import Migrations

MIGRATIONS = Migrations("asl", Path(__file__).parent / "migrations", lock_key=0xA51_0122)
