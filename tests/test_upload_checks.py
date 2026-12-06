"""Uploads are accepted by real content, never by file name alone."""
import io
import sys
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))
from upload_checks import document_matches, recording_matches  # noqa: E402

SERVER = (ROOT / "church_backend" / "server.py").read_text(encoding="utf-8")


def docx_bytes(word=True):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as package:
        package.writestr("[Content_Types].xml", "<Types/>")
        if word:
            package.writestr("word/document.xml", "<w:document/>")
    return buffer.getvalue()


class DocumentTests(unittest.TestCase):
    def test_real_files_pass(self):
        self.assertTrue(document_matches(".pdf", b"%PDF-1.7\n"))
        self.assertTrue(document_matches(".JPG", b"\xff\xd8\xff\xe0"))
        self.assertTrue(document_matches(".png", b"\x89PNG\r\n\x1a\n...."))
        self.assertTrue(document_matches(".doc", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"))
        data = docx_bytes()
        self.assertTrue(document_matches(".docx", data[:16], data))

    def test_renamed_scripts_and_wrong_types_fail(self):
        php = b"<?php system($_GET['c']); ?>"
        for ext in (".pdf", ".jpg", ".png", ".doc", ".docx"):
            self.assertFalse(document_matches(ext, php[:16], php), ext)
        self.assertFalse(document_matches(".pdf", b"\x89PNG\r\n\x1a\n"))  # PNG named .pdf
        self.assertFalse(document_matches(".php", b"%PDF-1.7"))
        not_word = docx_bytes(word=False)  # any ZIP renamed .docx
        self.assertFalse(document_matches(".docx", not_word[:16], not_word))
        self.assertFalse(document_matches(".svg", b"<svg onload=alert(1)>"))


class RecordingTests(unittest.TestCase):
    def test_real_recordings(self):
        self.assertTrue(recording_matches(".mp4", b"\x00\x00\x00\x18ftypmp42"))
        self.assertTrue(recording_matches(".m4a", b"\x00\x00\x00\x20ftypM4A "))
        self.assertTrue(recording_matches(".mp3", b"ID3\x04\x00"))
        self.assertTrue(recording_matches(".mp3", b"\xff\xfb\x90\x64"))
        self.assertTrue(recording_matches(".wav", b"RIFF\x24\x08\x00\x00WAVEfmt "))

    def test_fakes(self):
        self.assertFalse(recording_matches(".mp4", b"<html><script>"))
        self.assertFalse(recording_matches(".mp3", b"MZ\x90\x00"))  # Windows program
        self.assertFalse(recording_matches(".wav", b"RIFF\x00\x00\x00\x00AVI "))


class WiringTests(unittest.TestCase):
    def test_cemetery_and_homily_uploads_check_content(self):
        self.assertIn("if not document_matches(extension, data[:16], data):", SERVER)
        self.assertIn("if not recording_matches(os.path.splitext(secure_filename(file.filename or \"\"))[1], head):", SERVER)


if __name__ == "__main__":
    unittest.main()
