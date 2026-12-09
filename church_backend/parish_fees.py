"""Parish-approved fee catalog. Do not charge unpriced services online."""
import json
from pathlib import Path

_FEE_FILE = Path(__file__).resolve().parent.parent / "config" / "parish_fees.json"
with _FEE_FILE.open("r", encoding="utf-8") as source:
    PARISH_FEES = json.load(source)

CERTIFICATE_COPY_FEES = {key: (int(value) if value is not None else 0)
                         for key, value in PARISH_FEES["certificateCopies"].items()}
