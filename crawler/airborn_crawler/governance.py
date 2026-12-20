"""PRD Section 7 & 15 Source Governance, SSRF Guard, robots.txt & Polite HTTP Fetcher."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import socket
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser

import httpx

IDENTIFYING_USER_AGENT = (
    "AirbornEventBot/1.1 (+https://airborn-event-intelligence.workers.dev/legal; "
    "public-sports-calendar-indexer)"
)

# Phrases indicating anti-bot gates, paywalls, or login walls — NEVER bypass (PRD Sec 7)
CHALLENGE_OR_LOGIN_MARKERS = (
    "cf-turnstile",
    "g-recaptcha",
    "h-captcha",
    "verify you are human",
    "enable javascript and cookies to continue",
    "sign in to continue",
    "log in to view",
)


@dataclass
class SourceConfig:
    id: str
    name: str
    base_url: str
    url_pattern: str
    discovery_method: str  # rss | sitemap | json_ld | html | playwright_whitelisted
    permission_status: str  # approved | candidate_only | restricted | disabled
    is_enabled: bool
    priority_tier: str = "high"
    rate_limit_seconds: float = 3.0
    cities: list[str] = field(default_factory=list)
    etag_cache: dict[str, str] = field(default_factory=dict)
    last_modified_cache: dict[str, str] = field(default_factory=dict)
    content_hash_cache: dict[str, str] = field(default_factory=dict)


@dataclass
class FetchOutcome:
    url: str
    status: str  # ok | not_modified | unchanged_hash | blocked_governance | blocked_robots | blocked_ssrf | challenge_stopped | error
    http_status: int | None = None
    text: str | None = None
    content_type: str | None = None
    content_hash: str | None = None
    etag: str | None = None
    last_modified: str | None = None
    error_message: str | None = None


def is_safe_public_https_url(url: str) -> tuple[bool, str | None]:
    """SSRF guard: allow only public HTTPS URLs (reject localhost, link-local, RFC1918)."""
    try:
        parsed = urlparse(url)
    except Exception:
        return False, "Malformed URL"

    if parsed.scheme.lower() != "https":
        return False, "Only HTTPS URLs are permitted"

    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "Missing hostname"

    if host in {"localhost", "0.0.0.0", "::1"} or host.endswith((".local", ".internal")):
        return False, f"Blocked local/internal host: {host}"

    # Direct IP literal check
    try:
        ip_obj = ipaddress.ip_address(host)
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
        ):
            return False, f"Blocked non-public IP literal: {host}"
    except ValueError:
        pass

    return True, None


def verify_source_governance(source: SourceConfig) -> tuple[bool, str | None]:
    """Fail-closed governance gate before any connector touches the network."""
    if source.permission_status != "approved":
        return (
            False,
            f"Source '{source.id}' blocked by governance gate (permission_status='{source.permission_status}')",
        )
    if not source.is_enabled:
        return False, f"Source '{source.id}' is disabled"
    return True, None


def detect_login_or_challenge_wall(html_text: str, http_status: int) -> bool:
    """Detect login walls, paywalls, or CAPTCHA challenges so we stop immediately without bypassing."""
    if http_status in (401, 402, 403, 407):
        return True
    lower = html_text[:8000].lower()
    if "<title>just a moment..." in lower or "attention required! | cloudflare" in lower:
        return True
    for marker in CHALLENGE_OR_LOGIN_MARKERS:
        if marker in lower and len(html_text) < 25_000:
            return True
    return False


class PoliteCrawlerClient:
    """Enforces robots.txt, 2–5s per-domain delays, ETag/Last-Modified, and exponential backoff."""

    def __init__(
        self,
        transport: httpx.AsyncBaseTransport | None = None,
        min_domain_delay_sec: float = 2.0,
        max_retries: int = 2,
        timeout_sec: float = 15.0,
        resolve_dns_ssrf: bool = False,
    ) -> None:
        self._transport = transport
        self._min_domain_delay_sec = max(2.0, min_domain_delay_sec)
        self._max_retries = max_retries
        self._timeout_sec = max(3.0, timeout_sec)
        self._resolve_dns_ssrf = resolve_dns_ssrf
        self._last_domain_request_at: dict[str, float] = {}
        self._robots_cache: dict[str, RobotFileParser | None] = {}
        self._etag_cache: dict[str, str] = {}
        self._last_modified_cache: dict[str, str] = {}
        self._content_hash_cache: dict[str, str] = {}
        self._sleep_fn = asyncio.sleep

    def seed_conditional_cache(self, entries: list[dict[str, Any]]) -> int:
        """Pre-populate conditional HTTP state from Worker D1 event_sources so ephemeral CI runners skip unchanged pages."""
        seeded = 0
        for item in entries:
            url = str(item.get("url") or item.get("source_url") or "").strip()
            if not url.startswith("https://"):
                continue
            if etag := item.get("etag"):
                self._etag_cache[url] = str(etag)
            if last_mod := item.get("last_modified"):
                self._last_modified_cache[url] = str(last_mod)
            if content_hash := item.get("content_hash"):
                self._content_hash_cache[url] = str(content_hash)
            seeded += 1
        return seeded

    def set_sleep_fn_for_testing(self, fn: Any) -> None:
        self._sleep_fn = fn

    async def _enforce_domain_politeness(self, domain: str, source_delay_sec: float) -> None:
        required_delay = max(self._min_domain_delay_sec, source_delay_sec)
        last_ts = self._last_domain_request_at.get(domain)
        now = time.monotonic()
        if last_ts is not None:
            elapsed = now - last_ts
            if elapsed < required_delay:
                await self._sleep_fn(required_delay - elapsed)
        self._last_domain_request_at[domain] = time.monotonic()

    async def _is_allowed_by_robots(self, client: httpx.AsyncClient, url: str) -> tuple[bool, float]:
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if origin not in self._robots_cache:
            robots_url = f"{origin}/robots.txt"
            rp = RobotFileParser()
            try:
                resp = await client.get(robots_url, timeout=10.0)
                if resp.status_code == 200:
                    rp.parse(resp.text.splitlines())
                    self._robots_cache[origin] = rp
                elif resp.status_code in (401, 403):
                    # Conservative: treat forbidden robots.txt as disallow all
                    rp.parse(["User-agent: *", "Disallow: /"])
                    self._robots_cache[origin] = rp
                else:
                    # 404 robots.txt means no robot exclusions published
                    self._robots_cache[origin] = None
            except Exception:
                self._robots_cache[origin] = None

        rp = self._robots_cache.get(origin)
        if rp is None:
            return True, self._min_domain_delay_sec

        allowed = rp.can_fetch(IDENTIFYING_USER_AGENT, url) and rp.can_fetch("*", url)
        crawl_delay = rp.crawl_delay(IDENTIFYING_USER_AGENT) or rp.crawl_delay("*")
        delay_sec = float(crawl_delay) if crawl_delay is not None else self._min_domain_delay_sec
        return allowed, max(self._min_domain_delay_sec, delay_sec)

    async def fetch_url(self, source: SourceConfig, url: str) -> FetchOutcome:
        ok_gov, gov_reason = verify_source_governance(source)
        if not ok_gov:
            return FetchOutcome(url=url, status="blocked_governance", error_message=gov_reason)

        ok_url, url_reason = is_safe_public_https_url(url)
        if not ok_url:
            return FetchOutcome(url=url, status="blocked_ssrf", error_message=url_reason)

        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()

        if self._resolve_dns_ssrf:
            try:
                infos = socket.getaddrinfo(host, 443)
                for info in infos:
                    ip_obj = ipaddress.ip_address(info[4][0])
                    if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local:
                        return FetchOutcome(
                            url=url,
                            status="blocked_ssrf",
                            error_message=f"DNS resolved to non-public IP {ip_obj}",
                        )
            except Exception as exc:
                return FetchOutcome(url=url, status="error", error_message=f"DNS resolution failed: {exc}")

        headers: dict[str, str] = {
            "User-Agent": IDENTIFYING_USER_AGENT,
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/html;q=0.9, */*;q=0.5",
            "Accept-Language": "en-IN,en;q=0.9",
        }
        if prev_etag := (source.etag_cache.get(url) or self._etag_cache.get(url)):
            headers["If-None-Match"] = prev_etag
        if prev_lm := (source.last_modified_cache.get(url) or self._last_modified_cache.get(url)):
            headers["If-Modified-Since"] = prev_lm

        async with httpx.AsyncClient(
            transport=self._transport,
            follow_redirects=True,
            max_redirects=3,
            headers={"User-Agent": IDENTIFYING_USER_AGENT},
        ) as client:
            allowed_robots, robots_delay = await self._is_allowed_by_robots(client, url)
            if not allowed_robots:
                return FetchOutcome(
                    url=url,
                    status="blocked_robots",
                    error_message=f"Disallowed by {parsed.netloc}/robots.txt",
                )

            effective_delay = max(source.rate_limit_seconds, robots_delay)

            last_err = "Unknown fetch failure"
            for attempt in range(self._max_retries + 1):
                await self._enforce_domain_politeness(host, effective_delay)
                try:
                    resp = await client.get(url, headers=headers, timeout=self._timeout_sec)
                except Exception as exc:
                    last_err = str(exc)
                    if attempt < self._max_retries:
                        await self._sleep_fn(2.0 * (2**attempt))
                        continue
                    return FetchOutcome(url=url, status="error", error_message=last_err)

                # Verify redirect target didn't land on internal/non-HTTPS URL
                ok_final, final_reason = is_safe_public_https_url(str(resp.url))
                if not ok_final:
                    return FetchOutcome(url=url, status="blocked_ssrf", error_message=final_reason)

                if resp.status_code == 304:
                    return FetchOutcome(url=url, status="not_modified", http_status=304)

                if resp.status_code in (429, 500, 502, 503, 504):
                    last_err = f"HTTP {resp.status_code}"
                    if attempt < self._max_retries:
                        await self._sleep_fn(2.0 * (2**attempt))
                        continue
                    return FetchOutcome(
                        url=url,
                        status="error",
                        http_status=resp.status_code,
                        error_message=last_err,
                    )

                body_text = resp.text
                if detect_login_or_challenge_wall(body_text, resp.status_code):
                    return FetchOutcome(
                        url=url,
                        status="challenge_stopped",
                        http_status=resp.status_code,
                        error_message="Stopped at login/paywall/anti-bot gate (never bypassed)",
                    )

                if resp.status_code >= 400:
                    return FetchOutcome(
                        url=url,
                        status="error",
                        http_status=resp.status_code,
                        error_message=f"HTTP {resp.status_code}",
                    )

                digest = f"sha256_{hashlib.sha256(body_text.encode('utf-8')).hexdigest()[:24]}"
                etag = resp.headers.get("ETag")
                last_mod = resp.headers.get("Last-Modified")

                if etag:
                    source.etag_cache[url] = etag
                    self._etag_cache[url] = etag
                if last_mod:
                    source.last_modified_cache[url] = last_mod
                    self._last_modified_cache[url] = last_mod

                prev_hash = source.content_hash_cache.get(url) or self._content_hash_cache.get(url)
                if prev_hash == digest:
                    return FetchOutcome(
                        url=url,
                        status="unchanged_hash",
                        http_status=resp.status_code,
                        content_hash=digest,
                        etag=etag,
                        last_modified=last_mod,
                    )

                source.content_hash_cache[url] = digest
                self._content_hash_cache[url] = digest
                return FetchOutcome(
                    url=url,
                    status="ok",
                    http_status=resp.status_code,
                    text=body_text,
                    content_type=resp.headers.get("Content-Type", ""),
                    content_hash=digest,
                    etag=etag,
                    last_modified=last_mod,
                )

            return FetchOutcome(url=url, status="error", error_message=last_err)
