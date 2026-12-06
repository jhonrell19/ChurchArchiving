"""File-content checks for uploads that are stored and later served.

The file NAME is never trusted ("selfie.jpg.php"): the first bytes must match
the claimed type. Pure functions so they can be unit-tested.
"""
from __future__ import annotations

import zipfile
from io import BytesIO

OLE_COMPOUND = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # legacy .doc


def _is_mp4_family(head: bytes) -> bool:
    return len(head) >= 12 and head[4:8] == b"ftyp"


def document_matches(extension: str, head: bytes, data: bytes | None = None) -> bool:
    """PDF, JPEG, PNG, DOC, DOCX by signature. `data` (whole file) lets DOCX be
    checked as a real Word package, not just any ZIP."""
    ext = extension.lower()
    if ext == ".pdf":
        return head.startswith(b"%PDF-")
    if ext in {".jpg", ".jpeg"}:
        return head.startswith(b"\xff\xd8\xff")
    if ext == ".png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == ".doc":
        return head.startswith(OLE_COMPOUND)
    if ext == ".docx":
        if not head.startswith(b"PK\x03\x04") or data is None:
            return False
        try:
            with zipfile.ZipFile(BytesIO(data)) as package:
                names = set(package.namelist())
        except (zipfile.BadZipFile, ValueError):
            return False
        return "[Content_Types].xml" in names and "word/document.xml" in names
    return False


def recording_matches(extension: str, head: bytes) -> bool:
    """MP4, MOV, M4A (ISO media 'ftyp'), MP3 (ID3 tag or MPEG frame sync), WAV (RIFF/WAVE)."""
    ext = extension.lower()
    if ext in {".mp4", ".mov", ".m4a"}:
        return _is_mp4_family(head)
    if ext == ".mp3":
        return head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)
    if ext == ".wav":
        return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WAVE"
    return False
