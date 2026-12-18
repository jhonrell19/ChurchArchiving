"""YouTube Data API v3 for Homily videos: videos live on YouTube, not our storage.

Two parts:
* Link details (YOUTUBE_API_KEY): read a pasted video's title, channel,
  thumbnail, length and privacy, so only playable videos are saved.
* Upload (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN for
  the parish channel): send a recording straight to YouTube. YouTube locks
  videos from an API project that has not passed Google's audit to Private.
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
API = "https://www.googleapis.com/youtube/v3"
UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos"
TOKEN = "https://oauth2.googleapis.com/token"

_token_cache = {"value": None, "expires": 0.0}


class YouTubeError(RuntimeError):
    """YouTube is unavailable or refused the request. Safe to show to staff."""


def lookup_enabled():
    return bool(os.getenv("YOUTUBE_API_KEY", "").strip())


def upload_enabled():
    return all(os.getenv(k, "").strip() for k in ("YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"))


def video_id_from_url(url):
    """Accept watch, youtu.be, shorts, live and embed links; return the 11-character ID or None."""
    try:
        parsed = urllib.parse.urlsplit((url or "").strip())
    except ValueError:
        return None
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or parsed.username or parsed.password or parsed.port:
        return None
    if host in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
        if parsed.path == "/watch":
            candidate = urllib.parse.parse_qs(parsed.query).get("v", [""])[0]
        else:
            match = re.fullmatch(r"/(?:live|shorts|embed)/([A-Za-z0-9_-]{11})/?", parsed.path)
            candidate = match.group(1) if match else ""
    elif host == "youtu.be":
        candidate = parsed.path.strip("/")
    else:
        return None
    return candidate if VIDEO_ID.fullmatch(candidate or "") else None


def iso_duration(value):
    """'PT1H2M3S' -> '1:02:03'; 'PT4M5S' -> '4:05'."""
    match = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", value or "")
    if not match:
        return ""
    days, hours, minutes, seconds = (int(x or 0) for x in match.groups())
    hours += days * 24
    return f"{hours}:{minutes:02d}:{seconds:02d}" if hours else f"{minutes}:{seconds:02d}"


def _json(req, opener=None, timeout=20):
    try:
        with (opener or urllib.request.urlopen)(req, timeout=timeout) as res:
            return json.loads(res.read().decode() or "{}"), res.headers
    except urllib.error.HTTPError as ex:
        reason = ""
        try:
            error = json.loads(ex.read().decode()).get("error", {})
            reason = (error.get("errors") or [{}])[0].get("reason") or error.get("status") or ""
        except Exception:
            pass
        if reason in {"quotaExceeded", "uploadLimitExceeded"}:
            raise YouTubeError("YouTube's daily limit was reached. Try again tomorrow or paste a link.") from ex
        raise YouTubeError(f"YouTube refused the request (HTTP {ex.code}{' ' + reason if reason else ''}).") from ex
    except (urllib.error.URLError, TimeoutError) as ex:
        raise YouTubeError("YouTube could not be reached. Please try again.") from ex


def lookup(video_id, opener=None):
    """Return the video's details, or None when YouTube has no such video."""
    if not VIDEO_ID.fullmatch(video_id or ""):
        raise YouTubeError("Invalid YouTube video ID.")
    key = os.getenv("YOUTUBE_API_KEY", "").strip()
    if not key:
        raise YouTubeError("YOUTUBE_API_KEY is not set.")
    query = urllib.parse.urlencode({"part": "snippet,contentDetails,status", "id": video_id, "key": key})
    data, _ = _json(urllib.request.Request(f"{API}/videos?{query}"), opener)
    items = data.get("items") or []
    if not items:
        return None
    item = items[0]
    snippet, status = item.get("snippet") or {}, item.get("status") or {}
    thumbs = snippet.get("thumbnails") or {}
    thumb = (thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url", "")
    privacy = status.get("privacyStatus") or "unknown"
    return {
        "id": video_id,
        "url": "https://www.youtube.com/watch?v=" + video_id,
        "title": (snippet.get("title") or "")[:200],
        "channel": (snippet.get("channelTitle") or "")[:120],
        "publishedAt": snippet.get("publishedAt") or "",
        "thumbnail": thumb if thumb.startswith("https://i.ytimg.com/") else "",
        "duration": iso_duration((item.get("contentDetails") or {}).get("duration")),
        "privacyStatus": privacy,
        "embeddable": bool(status.get("embeddable", True)),
        "playable": privacy in {"public", "unlisted"} and bool(status.get("embeddable", True)),
    }


def access_token(opener=None):
    now = time.time()
    if _token_cache["value"] and _token_cache["expires"] > now + 60:
        return _token_cache["value"]
    if not upload_enabled():
        raise YouTubeError("YouTube upload keys are not set.")
    body = urllib.parse.urlencode({
        "client_id": os.getenv("YOUTUBE_CLIENT_ID", "").strip(),
        "client_secret": os.getenv("YOUTUBE_CLIENT_SECRET", "").strip(),
        "refresh_token": os.getenv("YOUTUBE_REFRESH_TOKEN", "").strip(),
        "grant_type": "refresh_token",
    }).encode()
    data, _ = _json(urllib.request.Request(TOKEN, data=body, method="POST",
                                           headers={"Content-Type": "application/x-www-form-urlencoded"}), opener)
    token = data.get("access_token")
    if not token:
        raise YouTubeError("Google did not return an access token. Check the YouTube keys.")
    _token_cache.update(value=token, expires=now + int(data.get("expires_in", 3000)))
    return token


def upload(stream, size, mime, title, description="", privacy="unlisted", opener=None):
    """Upload a recording to the parish channel (resumable upload). Returns the video details.

    privacy is a request: YouTube keeps uploads from an unaudited API project Private.
    """
    if size <= 0:
        raise YouTubeError("The recording is empty.")
    token = access_token(opener)
    metadata = {
        "snippet": {"title": (title or "Homily")[:100], "description": (description or "")[:4900],
                    "categoryId": "29"},  # Nonprofits & Activism
        "status": {"privacyStatus": privacy if privacy in {"public", "unlisted", "private"} else "unlisted",
                   "selfDeclaredMadeForKids": False, "embeddable": True},
    }
    start = urllib.request.Request(
        UPLOAD + "?uploadType=resumable&part=snippet,status", method="POST",
        data=json.dumps(metadata).encode(),
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json; charset=UTF-8",
                 "X-Upload-Content-Length": str(size), "X-Upload-Content-Type": mime or "video/*"})
    _, headers = _json(start, opener)
    location = headers.get("Location") if headers else None
    if not location or not location.startswith("https://www.googleapis.com/upload/youtube/v3/videos"):
        raise YouTubeError("YouTube did not start the upload.")
    send = urllib.request.Request(location, data=stream, method="PUT",
                                  headers={"Authorization": "Bearer " + token, "Content-Length": str(size),
                                           "Content-Type": mime or "video/*"})
    video, _ = _json(send, opener, timeout=900)
    video_id = video.get("id") or ""
    if not VIDEO_ID.fullmatch(video_id):
        raise YouTubeError("YouTube did not return a video ID.")
    status = video.get("status") or {}
    return {
        "id": video_id,
        "url": "https://www.youtube.com/watch?v=" + video_id,
        "privacyStatus": status.get("privacyStatus") or "private",
        "uploadStatus": status.get("uploadStatus") or "uploaded",
    }
