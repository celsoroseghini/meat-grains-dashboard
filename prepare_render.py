from __future__ import annotations

import py_compile
import shutil
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
ARCHIVE = ROOT / "data" / "comexstat.sqlite.zip"
DATABASE = ROOT / "data" / "comexstat.sqlite"
PARTS_PATTERN = "comexstat.sqlite.zip.part*"


def rebuild_archive_from_parts() -> bool:
    parts = sorted(ARCHIVE.parent.glob(PARTS_PATTERN))
    if not parts:
        return False
    ARCHIVE.parent.mkdir(parents=True, exist_ok=True)
    with ARCHIVE.open("wb") as target:
        for part in parts:
            with part.open("rb") as source:
                shutil.copyfileobj(source, target)
    print(f"Rebuilt database archive from {len(parts)} parts")
    return True


def main() -> None:
    py_compile.compile(str(ROOT / "dashboard_server.py"), doraise=True)
    if DATABASE.exists():
        return
    rebuilt = False
    if not ARCHIVE.exists():
        rebuilt = rebuild_archive_from_parts()
    if not ARCHIVE.exists():
        raise SystemExit(f"Database archive not found: {ARCHIVE}")
    with zipfile.ZipFile(ARCHIVE) as archive:
        member = next((item for item in archive.infolist() if Path(item.filename).name == "comexstat.sqlite"), None)
        if member is None:
            raise SystemExit("comexstat.sqlite was not found inside the archive")
        DATABASE.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(member) as source, DATABASE.open("wb") as target:
            shutil.copyfileobj(source, target)
    print(f"Prepared database: {DATABASE} ({DATABASE.stat().st_size:,} bytes)")
    if rebuilt:
        ARCHIVE.unlink(missing_ok=True)
        for part in ARCHIVE.parent.glob(PARTS_PATTERN):
            part.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
