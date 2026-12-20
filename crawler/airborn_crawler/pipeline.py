"""End-to-end Crawl Pipeline Orchestrator & Signed Ingest Poster (PRD Section 7 & 18)."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import json
import os
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from .connectors import (
    RawDiscoveredEvent,
    extract_events_from_web_page,
    extract_rss_events,
    extract_sitemap_event_urls,
)
from .dedupe import DedupeResult, deduplicate_events, serialise_event_for_ingest
from .governance import PoliteCrawlerClient, SourceConfig
from .normalise import NormalisedEvent, normalise_raw_event, normalize_stem
from .signer import sign_ingest_payload
from .verifier_agent import VerificationRunReport, verify_events_on_internet

DEFAULT_CITIES = ["Nashik", "Mumbai", "Pune"]
DEFAULT_CATEGORIES = [
    "Running",
    "Trail running",
    "Functional fitness",
    "Fitness",
    "Cycling",
    "Endurance",
    "Community",
    "Other",
]


@dataclass
class CrawlPipelineOutput:
    payload: dict[str, Any]
    dedupe: DedupeResult
    source_errors: list[dict[str, str]] = field(default_factory=list)
    verification: VerificationRunReport | None = None
    skipped_unchanged_urls: int = 0


@dataclass
class WorkerCrawlerPreflight:
    sources: list[tuple[SourceConfig, list[str]]]
    configured_cities: list[str]
    configured_categories: list[str]
    quota_gate: dict[str, Any] = field(default_factory=dict)
    conditional_cache: list[dict[str, Any]] = field(default_factory=list)
    events_to_verify: list[dict[str, Any]] = field(default_factory=list)


def filter_sources_for_quota_gate(
    sources: list[tuple[SourceConfig, list[str]]],
    quota_gate: dict[str, Any],
) -> tuple[list[tuple[SourceConfig, list[str]]], str]:
    """Enforce Worker Quota Governor preflight before touching external domains (saves GitHub Actions mins & D1 writes)."""
    if quota_gate and quota_gate.get("allowed") is False:
        return [], "stopped_quota"
    if quota_gate and quota_gate.get("defer_low_priority_only") is True:
        high_only = [(src, urls) for src, urls in sources if src.priority_tier != "low"]
        return high_only, "deferred_low_priority"
    return list(sources), "normal"


def _hydrate_candidate_events_for_verification(candidates: list[dict[str, Any]]) -> list[NormalisedEvent]:
    hydrated: list[NormalisedEvent] = []
    for row in candidates:
        primary_url = str(row.get("primary_url") or "").strip()
        if not primary_url.startswith("https://"):
            continue
        title = str(row.get("title") or "").strip()
        ext_key = str(row.get("external_key") or "").strip()
        city = str(row.get("city") or "Mumbai").strip()
        cat = str(row.get("primary_category") or "Running").strip()
        if not title or not ext_key:
            continue
        hydrated.append(
            NormalisedEvent(
                external_key=ext_key,
                source_registry_id="src_inbound_submissions",
                source_priority_tier="high",
                source_url=primary_url,
                retrieval_method="html",
                content_hash=f"verify_{hashlib.sha256(primary_url.encode('utf-8')).hexdigest()[:20]}",
                etag=None,
                last_modified=None,
                title=title,
                normalized_stem=normalize_stem(title) or title.lower(),
                description_extract=row.get("description_extract"),
                city=city,
                venue_name=row.get("venue_name"),
                address=None,
                start_at_utc=row.get("start_at_utc"),
                end_at_utc=row.get("end_at_utc"),
                registration_opens_at_utc=None,
                registration_deadline_utc=None,
                primary_url=primary_url,
                registration_url=row.get("registration_url"),
                categories=[{"category": cat, "is_primary": True, "confidence": 85}],
                field_provenance={"verification_refresh": "worker_candidate"},
                organizer=None,
                opportunities=[],
                status="confirmed",
                verification_status=str(row.get("verification_status") or "unverified"),
            )
        )
    return hydrated


async def run_discovery_crawl(
    sources: list[tuple[SourceConfig, list[str]]],
    *,
    client: PoliteCrawlerClient | None = None,
    configured_cities: list[str] | None = None,
    configured_categories: list[str] | None = None,
    run_type: str = "crawl_daily",
    idempotency_key: str | None = None,
    verify_internet: bool = False,
    existing_verify_candidates: list[dict[str, Any]] | None = None,
) -> CrawlPipelineOutput:
    """Crawl approved sources without letting any single failing source abort the run."""
    crawler = client or PoliteCrawlerClient()
    cities = configured_cities or list(DEFAULT_CITIES)
    categories = configured_categories or list(DEFAULT_CATEGORIES)

    raw_discovered: list[RawDiscoveredEvent] = []
    source_errors: list[dict[str, str]] = []
    skipped_unchanged_urls = 0

    if run_type != "verify_only":
        for source, entry_urls in sources:
            default_city = source.cities[0] if len(source.cities) == 1 else None
            for entry_url in entry_urls:
                try:
                    outcome = await crawler.fetch_url(source, entry_url)
                except Exception as exc:
                    source_errors.append(
                        {"source_registry_id": source.id, "error_message": f"Unexpected exception: {exc}"}
                    )
                    continue

                if outcome.status in ("not_modified", "unchanged_hash"):
                    skipped_unchanged_urls += 1
                    continue

                if outcome.status == "blocked_governance":
                    continue

                if outcome.status != "ok" or not outcome.text or not outcome.content_hash:
                    source_errors.append(
                        {
                            "source_registry_id": source.id,
                            "error_message": f"{outcome.status}: {outcome.error_message or entry_url}",
                        }
                    )
                    continue

                if source.discovery_method == "rss":
                    raw_discovered.extend(
                        extract_rss_events(
                            outcome.text,
                            source_registry_id=source.id,
                            source_priority_tier=source.priority_tier,
                            feed_url=entry_url,
                            content_hash=outcome.content_hash,
                            etag=outcome.etag,
                            last_modified=outcome.last_modified,
                            default_city_hint=default_city,
                        )
                    )
                elif source.discovery_method == "sitemap":
                    child_urls = extract_sitemap_event_urls(outcome.text, max_urls=15)
                    for child_url in child_urls:
                        child_outcome = await crawler.fetch_url(source, child_url)
                        if child_outcome.status in ("not_modified", "unchanged_hash"):
                            skipped_unchanged_urls += 1
                            continue
                        if child_outcome.status == "ok" and child_outcome.text and child_outcome.content_hash:
                            raw_discovered.extend(
                                extract_events_from_web_page(
                                    child_outcome.text,
                                    page_url=child_url,
                                    source_registry_id=source.id,
                                    source_priority_tier=source.priority_tier,
                                    content_hash=child_outcome.content_hash,
                                    etag=child_outcome.etag,
                                    last_modified=child_outcome.last_modified,
                                    default_city_hint=default_city,
                                )
                            )
                else:
                    raw_discovered.extend(
                        extract_events_from_web_page(
                            outcome.text,
                            page_url=entry_url,
                            source_registry_id=source.id,
                            source_priority_tier=source.priority_tier,
                            content_hash=outcome.content_hash,
                            etag=outcome.etag,
                            last_modified=outcome.last_modified,
                            default_city_hint=default_city,
                        )
                    )

    normalised = []
    for raw_ev in raw_discovered:
        norm_ev = normalise_raw_event(
            raw_ev,
            configured_cities=cities,
            configured_categories=categories,
        )
        if norm_ev is not None:
            normalised.append(norm_ev)

    dedupe_res = deduplicate_events(normalised)

    # On verify_only or refresh_48h/deadline_check runs, also re-verify existing upcoming/TBC D1 events
    if existing_verify_candidates and run_type in ("verify_only", "refresh_48h", "deadline_check"):
        seen_keys = {ev.external_key for ev in dedupe_res.canonical_events}
        for candidate_ev in _hydrate_candidate_events_for_verification(existing_verify_candidates):
            if candidate_ev.external_key not in seen_keys:
                dedupe_res.canonical_events.append(candidate_ev)
                seen_keys.add(candidate_ev.external_key)

    verification_report: VerificationRunReport | None = None
    if verify_internet and dedupe_res.canonical_events:
        verification_report = await verify_events_on_internet(
            dedupe_res.canonical_events,
            client=crawler,
            recheck_same_source_url=(run_type in ("verify_only", "refresh_48h", "deadline_check")),
        )

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    idem = idempotency_key or f"idem_{run_type}_{now_iso[:10]}_{uuid.uuid4().hex[:10]}"

    payload: dict[str, Any] = {
        "idempotency_key": idem,
        "run_type": run_type,
        "crawler_version": "1.1.0",
        "sent_at_utc": now_iso,
        "duplicate_rate": dedupe_res.duplicate_rate,
        "source_errors": source_errors[:50],
        "events": [serialise_event_for_ingest(ev) for ev in dedupe_res.canonical_events[:100]],
    }

    return CrawlPipelineOutput(
        payload=payload,
        dedupe=dedupe_res,
        source_errors=source_errors,
        verification=verification_report,
        skipped_unchanged_urls=skipped_unchanged_urls,
    )


def _is_loopback_worker(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return host in ("127.0.0.1", "localhost", "::1")


def _resolve_local_hmac_secret() -> str:
    if env_secret := os.environ.get("INGEST_HMAC_SECRET"):
        return env_secret
    dev_vars = Path(__file__).resolve().parents[2] / "apps" / "worker" / ".dev.vars"
    if dev_vars.is_file():
        for line in dev_vars.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped.startswith("INGEST_HMAC_SECRET="):
                return stripped.split("=", 1)[1].strip().strip('"').strip("'")
    return "dev-local-hmac-secret-airborn-v1-0123456789abcdef"


async def fetch_crawler_preflight_from_worker(
    worker_base_url: str,
    hmac_secret: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> WorkerCrawlerPreflight:
    """Fetch approved sources, Quota Governor gate, conditional HTTP cache, and verification candidates from Worker."""
    ts = str(int(time.time()))
    digest = hmac.new(hmac_secret.encode("utf-8"), f"{ts}.".encode("utf-8"), hashlib.sha256).hexdigest()
    headers = {
        "X-Airborn-Timestamp": ts,
        "X-Airborn-Signature": f"sha256={digest}",
    }
    endpoint = f"{worker_base_url.rstrip('/')}/api/v1/crawler/sources"
    use_env_proxy = not _is_loopback_worker(worker_base_url)
    async with httpx.AsyncClient(transport=transport, timeout=20.0, trust_env=use_env_proxy) as client:
        resp = await client.get(endpoint, headers=headers)
        resp.raise_for_status()
        body = resp.json()

    sources_out: list[tuple[SourceConfig, list[str]]] = []
    for item in body.get("sources", []):
        pattern = str(item.get("url_pattern") or "").strip()
        base_url = str(item.get("base_url") or "").strip()
        entry_url = pattern if (pattern.startswith("https://") and "*" not in pattern) else base_url
        if not entry_url.startswith("https://"):
            continue
        cfg = SourceConfig(
            id=str(item["id"]),
            name=str(item["name"]),
            base_url=base_url,
            url_pattern=pattern or f"{base_url.rstrip('/')}/*",
            discovery_method=str(item["discovery_method"]),
            permission_status=str(item["permission_status"]),
            is_enabled=bool(item.get("is_enabled", False)),
            priority_tier=str(item.get("priority_tier", "high")),
            rate_limit_seconds=int(item.get("rate_limit_seconds", 3)),
            cities=[str(c) for c in item.get("cities", [])],
        )
        sources_out.append((cfg, [entry_url]))

    cities = [str(c) for c in body.get("configured_cities", DEFAULT_CITIES)]
    categories = [str(cat) for cat in body.get("configured_categories", DEFAULT_CATEGORIES)]
    return WorkerCrawlerPreflight(
        sources=sources_out,
        configured_cities=cities,
        configured_categories=categories,
        quota_gate=dict(body.get("quota_gate") or {}),
        conditional_cache=list(body.get("conditional_cache") or []),
        events_to_verify=list(body.get("events_to_verify") or []),
    )


async def fetch_approved_sources_from_worker(
    worker_base_url: str,
    hmac_secret: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[list[tuple[SourceConfig, list[str]]], list[str], list[str]]:
    """Backward-compatible wrapper returning (sources, configured_cities, configured_categories)."""
    preflight = await fetch_crawler_preflight_from_worker(worker_base_url, hmac_secret, transport=transport)
    return preflight.sources, preflight.configured_cities, preflight.configured_categories


async def post_signed_ingest_batch(
    worker_base_url: str,
    hmac_secret: str,
    payload: dict[str, Any],
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[int, dict[str, Any]]:
    body_bytes, headers = sign_ingest_payload(payload, hmac_secret)
    endpoint = f"{worker_base_url.rstrip('/')}/api/v1/ingest"
    use_env_proxy = not _is_loopback_worker(worker_base_url)
    async with httpx.AsyncClient(transport=transport, timeout=25.0, trust_env=use_env_proxy) as client:
        resp = await client.post(endpoint, content=body_bytes, headers=headers)
        try:
            data = resp.json()
        except Exception:
            data = {"raw": resp.text}
        return resp.status_code, data


def _build_demo_fixture_crawl() -> tuple[PoliteCrawlerClient, list[tuple[SourceConfig, list[str]]]]:
    """Build deterministic multi-connector fixture feeds (JSON-LD + RSS + duplicate merge) for local E2E testing."""

    async def demo_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/robots.txt"):
            return httpx.Response(200, text="User-agent: *\nAllow: /\nCrawl-delay: 2\n")
        if "nashikrunners.example.org/events/trimbak-skyrun-2027" in url:
            return httpx.Response(
                200,
                text="""<html><head><script type="application/ld+json">
                {
                  "@context": "https://schema.org",
                  "@type": "SportsEvent",
                  "name": "Nashik Trimbak Ridge Skyrun 25K 2027",
                  "description": "High-altitude Sahyadri ridge trail run starting near Trimbakeshwar, Nashik.",
                  "startDate": "2027-03-28T05:45:00+05:30",
                  "location": {
                    "@type": "Place",
                    "name": "Trimbakeshwar Mountain Base",
                    "address": {"@type": "PostalAddress", "addressLocality": "Nashik"}
                  },
                  "organizer": {
                    "@type": "Organization",
                    "name": "Godavari Endurance & Trail Foundation",
                    "url": "https://nashikrunners.example.org"
                  }
                }
                </script></head><body>
                  <section>
                    <p>Sponsorship Opportunities Open: Inviting Official Apparel Partner, Finisher Jersey, and Volunteer Crew Kit partners for the March 2027 edition.</p>
                    <p>Inquiries: partnerships@nashikrunners.example.org</p>
                    <a href="https://wa.me/919822001122">WhatsApp Partnership Desk</a>
                  </section>
                </body></html>""",
            )
        if "mumbairoadrunners.example.org/feed/" in url:
            return httpx.Response(
                200,
                text="""<?xml version="1.0"?>
                <rss version="2.0"><channel><title>Mumbai Road Runners</title>
                  <item>
                    <title>Mumbai Marine Drive Sunrise 15K &amp; Club Challenge 2027</title>
                    <link>https://mumbairoadrunners.example.org/events/marine-drive-15k-2027</link>
                    <description>Date: 11/04/2027 | Venue: NCPA Nariman Point Promenade | City: Mumbai | Inviting Running Club &amp; Hydration Sampling inquiries.</description>
                  </item>
                </channel></rss>""",
            )
        return httpx.Response(404)

    client = PoliteCrawlerClient(transport=httpx.MockTransport(demo_handler), min_domain_delay_sec=2.0)

    async def instant_sleep(_s: float) -> None:
        return None

    client.set_sleep_fn_for_testing(instant_sleep)

    sources = [
        (
            SourceConfig(
                id="src_nashik_runners_club",
                name="Nashik Runners",
                base_url="https://nashikrunners.example.org",
                url_pattern="https://nashikrunners.example.org/events/*",
                discovery_method="json_ld",
                permission_status="approved",
                is_enabled=True,
                cities=["Nashik"],
            ),
            ["https://nashikrunners.example.org/events/trimbak-skyrun-2027"],
        ),
        (
            SourceConfig(
                id="src_mumbai_road_runners",
                name="Mumbai Road Runners",
                base_url="https://mumbairoadrunners.example.org",
                url_pattern="https://mumbairoadrunners.example.org/feed/",
                discovery_method="rss",
                permission_status="approved",
                is_enabled=True,
                cities=["Mumbai"],
            ),
            ["https://mumbairoadrunners.example.org/feed/"],
        ),
    ]
    return client, sources


def _cli() -> None:
    parser = argparse.ArgumentParser(description="Airborn Event Intelligence Python 3.12 Crawler")
    parser.add_argument("--worker-url", default=os.environ.get("AIRBORN_WORKER_URL", "http://127.0.0.1:8787"))
    parser.add_argument(
        "--run-type",
        default="crawl_daily",
        choices=["crawl_daily", "refresh_48h", "deadline_check", "sponsorship_weekly", "verify_only", "manual"],
    )
    parser.add_argument("--idempotency-key", default=None)
    parser.add_argument(
        "--demo-fixtures",
        action="store_true",
        help="Run full multi-connector fixture discovery & post signed batch to Worker /api/v1/ingest",
    )
    parser.add_argument(
        "--skip-internet-verify",
        action="store_true",
        help="Skip live official-URL cross-verification pass",
    )
    parser.add_argument(
        "--ignore-conditional-cache",
        action="store_true",
        help="Force full parse even if ETag/Last-Modified/SHA-256 hash matches D1 event_sources",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print signed payload summary without HTTP POST")
    args = parser.parse_args()

    secret = _resolve_local_hmac_secret()
    quota_mode = "normal"
    seeded_cache_entries = 0

    if args.demo_fixtures:
        demo_client, demo_sources = _build_demo_fixture_crawl()
        out = asyncio.run(
            run_discovery_crawl(
                demo_sources,
                client=demo_client,
                run_type=args.run_type,
                idempotency_key=args.idempotency_key,
                verify_internet=False,
            )
        )
    else:
        preflight = asyncio.run(fetch_crawler_preflight_from_worker(args.worker_url, secret))
        filtered_sources, quota_mode = filter_sources_for_quota_gate(preflight.sources, preflight.quota_gate)
        if quota_mode == "stopped_quota":
            print(
                json.dumps(
                    {
                        "quota_preflight": "stopped_quota",
                        "quota_gate": preflight.quota_gate,
                        "message": "Exited cleanly before crawling to protect 20% D1 write reserve.",
                    },
                    indent=2,
                )
            )
            return

        live_client = PoliteCrawlerClient()
        if not args.ignore_conditional_cache and args.run_type not in ("sponsorship_weekly", "verify_only", "manual"):
            seeded_cache_entries = live_client.seed_conditional_cache(preflight.conditional_cache)

        out = asyncio.run(
            run_discovery_crawl(
                filtered_sources,
                client=live_client,
                configured_cities=preflight.configured_cities,
                configured_categories=preflight.configured_categories,
                run_type=args.run_type,
                idempotency_key=args.idempotency_key,
                verify_internet=not args.skip_internet_verify,
                existing_verify_candidates=preflight.events_to_verify,
            )
        )

    if args.dry_run:
        print(json.dumps(out.payload, indent=2))
        return

    status, resp = asyncio.run(post_signed_ingest_batch(args.worker_url, secret, out.payload))
    print(
        json.dumps(
            {
                "http_status": status,
                "quota_mode": quota_mode,
                "seeded_conditional_cache_entries": seeded_cache_entries,
                "skipped_unchanged_urls": out.skipped_unchanged_urls,
                "verification_agent": out.verification.__dict__ if out.verification else None,
                "response": resp,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    _cli()
