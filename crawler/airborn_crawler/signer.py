"""HMAC-SHA256 batch signing for POST /api/v1/ingest."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any


def sign_ingest_payload(
    payload: dict[str, Any],
    secret: str,
    timestamp_sec: int | None = None,
) -> tuple[bytes, dict[str, str]]:
    """Serialise and sign an ingest batch using HMAC-SHA256.

    Signature canonical input: ``f"{timestamp}.{raw_body_utf8}"``
    matching the Cloudflare Worker Web Crypto verifier byte-for-byte.
    """
    ts = str(timestamp_sec if timestamp_sec is not None else int(time.time()))
    body_str = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    signing_input = f"{ts}.{body_str}".encode("utf-8")
    digest = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).hexdigest()

    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "X-Airborn-Timestamp": ts,
        "X-Airborn-Signature": f"sha256={digest}",
        "Idempotency-Key": str(payload["idempotency_key"]),
    }
    return body_str.encode("utf-8"), headers
