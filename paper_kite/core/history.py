"""Version history: compressed snapshots of each note in a local SQLite file.

The database lives in the user's data folder, not in the vault, because SQLite locking is not
reliable on NFS. Snapshots are saved from Tier 1 on; the screen to browse them is Tier 2.
"""

from __future__ import annotations

import hashlib
import sqlite3
import time
import zlib
from dataclasses import dataclass
from pathlib import Path

BURST_SECONDS = 300  # saves closer together than this update one snapshot instead of adding
KEEP_PER_NOTE = 200


@dataclass
class Snapshot:
    id: int
    rel: str
    ts: float
    size: int


class History:
    def __init__(self, db_path: Path) -> None:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(db_path), timeout=5)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS snapshots ("
            " id INTEGER PRIMARY KEY, rel TEXT NOT NULL, ts REAL NOT NULL,"
            " sha TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, data BLOB NOT NULL)"
        )
        self.db.execute("CREATE INDEX IF NOT EXISTS snap_rel ON snapshots(rel, ts)")
        self.db.commit()

    def close(self) -> None:
        self.db.close()

    def add(self, rel: str, text: str, *, pin: bool = False, now: float | None = None) -> bool:
        """Record text for rel. Returns False if it equals the latest snapshot.

        A pinned snapshot (the version before an overwrite, or the first one seen) is never
        merged into by the next save.
        """
        now = time.time() if now is None else now
        sha = hashlib.sha1(text.encode("utf-8")).hexdigest()
        row = self.db.execute(
            "SELECT id, ts, sha, pinned FROM snapshots WHERE rel=? ORDER BY ts DESC, id DESC LIMIT 1",
            (rel,),
        ).fetchone()
        if row and row[2] == sha:
            return False
        data = zlib.compress(text.encode("utf-8"), 6)
        if row and not pin and not row[3] and now - row[1] < BURST_SECONDS:
            self.db.execute("UPDATE snapshots SET sha=?, data=? WHERE id=?", (sha, data, row[0]))
        else:
            self.db.execute(
                "INSERT INTO snapshots(rel, ts, sha, pinned, data) VALUES (?,?,?,?,?)",
                (rel, now, sha, 1 if pin else 0, data),
            )
            self.db.execute(
                "DELETE FROM snapshots WHERE rel=? AND id NOT IN"
                " (SELECT id FROM snapshots WHERE rel=? ORDER BY ts DESC, id DESC LIMIT ?)",
                (rel, rel, KEEP_PER_NOTE),
            )
        self.db.commit()
        return True

    def list(self, rel: str) -> list[Snapshot]:
        rows = self.db.execute(
            "SELECT id, rel, ts, length(data) FROM snapshots WHERE rel=? ORDER BY ts DESC, id DESC",
            (rel,),
        ).fetchall()
        return [Snapshot(*r) for r in rows]

    def text(self, snap_id: int) -> str | None:
        row = self.db.execute("SELECT data FROM snapshots WHERE id=?", (snap_id,)).fetchone()
        return zlib.decompress(row[0]).decode("utf-8") if row else None

    def rename(self, old_rel: str, new_rel: str) -> None:
        """Follow a renamed note or folder."""
        self.db.execute("UPDATE snapshots SET rel=? WHERE rel=?", (new_rel, old_rel))
        self.db.execute(
            "UPDATE snapshots SET rel=? || substr(rel, ?) WHERE rel LIKE ? ESCAPE '\\'",
            (new_rel, len(old_rel) + 1, _like_prefix(old_rel + "/")),
        )
        self.db.commit()


def _like_prefix(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
