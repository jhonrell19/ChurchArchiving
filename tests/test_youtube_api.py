"""YouTube Data API: link details and upload to the parish channel."""
import io
import json
import pathlib
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))
import youtube_api as yt  # noqa: E402


class Reply(io.BytesIO):
    def __init__(self, body, headers=None):
        super().__init__(json.dumps(body).encode())
        self.headers = headers or {}


class FakeGoogle:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def __call__(self, req, timeout=0):
        self.calls.append((req.get_method(), req.full_url))
        return self.replies.pop(0)


@pytest.fixture(autouse=True)
def keys(monkeypatch):
    monkeypatch.setenv("YOUTUBE_API_KEY", "fictional-key")
    for name in ("YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"):
        monkeypatch.setenv(name, "fictional-" + name.lower())
    yt._token_cache.update(value=None, expires=0.0)


def test_link_formats():
    for url in ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ",
                "https://www.youtube.com/live/dQw4w9WgXcQ", "https://m.youtube.com/shorts/dQw4w9WgXcQ"):
        assert yt.video_id_from_url(url) == "dQw4w9WgXcQ"
    for bad in ("http://youtu.be/dQw4w9WgXcQ", "https://evil.example/watch?v=dQw4w9WgXcQ", "https://youtu.be/short"):
        assert yt.video_id_from_url(bad) is None


def test_duration():
    assert yt.iso_duration("PT1H2M3S") == "1:02:03"
    assert yt.iso_duration("PT4M5S") == "4:05"
    assert yt.iso_duration("PT45S") == "0:45"


def test_lookup_reads_privacy_and_details():
    fake = FakeGoogle([Reply({"items": [{"snippet": {"title": "Sunday Homily", "channelTitle": "IFI Maragondon",
        "thumbnails": {"high": {"url": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"}}},
        "contentDetails": {"duration": "PT25M10S"}, "status": {"privacyStatus": "unlisted", "embeddable": True}}]})])
    video = yt.lookup("dQw4w9WgXcQ", opener=fake)
    assert video["title"] == "Sunday Homily" and video["duration"] == "25:10" and video["playable"] is True
    private = FakeGoogle([Reply({"items": [{"snippet": {}, "status": {"privacyStatus": "private"}}]})])
    assert yt.lookup("dQw4w9WgXcQ", opener=private)["playable"] is False
    assert yt.lookup("dQw4w9WgXcQ", opener=FakeGoogle([Reply({"items": []})])) is None


def test_upload_is_resumable_and_returns_video():
    fake = FakeGoogle([
        Reply({"access_token": "tok", "expires_in": 3000}),
        Reply({}, {"Location": "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc"}),
        Reply({"id": "dQw4w9WgXcQ", "status": {"privacyStatus": "private", "uploadStatus": "uploaded"}}),
    ])
    video = yt.upload(io.BytesIO(b"x" * 10), 10, "video/mp4", "Sunday Homily", opener=fake)
    assert video["url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert video["privacyStatus"] == "private"
    assert [m for m, _ in fake.calls] == ["POST", "POST", "PUT"]


def test_server_uses_youtube():
    server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
    assert "youtube_api.lookup(video_id)" in server
    assert "youtube_upload = youtube_api.upload(" in server
    assert '@app.route("/api/youtube/lookup"' in server
