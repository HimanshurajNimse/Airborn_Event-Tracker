from airborn_crawler.signer import sign_ingest_payload


def test_sign_ingest_payload_deterministic():
    payload = {
        "idempotency_key": "idem_py_test_001",
        "run_type": "crawl_daily",
        "sent_at_utc": "2026-12-12T08:00:00Z",
        "events": [],
    }
    body_bytes, headers = sign_ingest_payload(
        payload,
        secret="test-hmac-secret-airborn-v1-0123456789abcdef",
        timestamp_sec=1797062400,
    )
    assert body_bytes.startswith(b'{"idempotency_key":"idem_py_test_001"')
    assert headers["X-Airborn-Timestamp"] == "1797062400"
    assert headers["Idempotency-Key"] == "idem_py_test_001"
    assert headers["X-Airborn-Signature"].startswith("sha256=")
    assert len(headers["X-Airborn-Signature"]) == len("sha256=") + 64
