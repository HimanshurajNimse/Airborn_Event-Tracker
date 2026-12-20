"""Internet Event Verification Agent.

Follows each discovered event's official organizer/registration URL on the open web
(respecting robots.txt, SSRF rules, domain politeness, and anti-bot challenge stops),
cross-verifies published dates, enriches missing official dates/contacts, and marks
past editions (before today in IST) as status='completed' so stale races never pollute
active upcoming sponsorship discovery.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from urllib.parse import urlparse

from .connectors import extract_events_from_web_page
from .governance import PoliteCrawlerClient, SourceConfig
from .normalise import IST, NormalisedEvent, is_past_event_date, parse_india_datetime_with_precision

RESTRICTED_COMMERCIAL_DOMAINS = (
    "bookmyshow.com",
    "allevents.in",
    "townscript.com",
    "district.in",
)


@dataclass
class VerificationRunReport:
    checked_count: int = 0
    verified_upcoming_count: int = 0
    marked_completed_past_count: int = 0
    dates_discovered_from_official_count: int = 0
    conflicts_flagged_count: int = 0
    unreachable_or_blocked_count: int = 0
    notes: list[str] = field(default_factory=list)


def _is_restricted_domain(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    if not host or host.endswith((".example.org", ".example.com", ".example.net")):
        return True
    return any(host == d or host.endswith(f".{d}") for d in RESTRICTED_COMMERCIAL_DOMAINS)


def _same_ist_calendar_day(iso_a: str, iso_b: str) -> bool:
    try:
        dt_a = datetime.fromisoformat(iso_a.replace("Z", "+00:00")).astimezone(IST)
        dt_b = datetime.fromisoformat(iso_b.replace("Z", "+00:00")).astimezone(IST)
        return dt_a.date() == dt_b.date()
    except ValueError:
        return False


async def verify_events_on_internet(
    events: list[NormalisedEvent],
    *,
    client: PoliteCrawlerClient | None = None,
    now_utc: datetime | None = None,
    max_external_fetches: int = 18,
    recheck_same_source_url: bool = False,
) -> VerificationRunReport:
    """Verify every NormalisedEvent against its live official URL and current IST calendar date."""
    verifier_client = client or PoliteCrawlerClient(min_domain_delay_sec=2.0, timeout_sec=10.0, max_retries=1)
    ref_now = now_utc or datetime.now(timezone.utc)
    now_iso = ref_now.strftime("%Y-%m-%dT%H:%M:%S.000Z")
    report = VerificationRunReport()
    external_fetches = 0

    for ev in events:
        report.checked_count += 1
        target_url = ev.primary_url or ev.registration_url or ev.source_url

        # 1. Cross-verify external official page when distinct from calendar source_url (or on forced verify_only runs)
        if (
            target_url
            and target_url.startswith("https://")
            and (recheck_same_source_url or target_url != ev.source_url)
            and not _is_restricted_domain(target_url)
            and external_fetches < max_external_fetches
        ):
            external_fetches += 1
            parsed = urlparse(target_url)
            base_origin = f"https://{parsed.netloc}"
            adhoc_source = SourceConfig(
                id=f"verify_{parsed.netloc.replace('.', '_')[:48]}",
                name=f"Official Page Verifier ({parsed.netloc})",
                base_url=base_origin,
                url_pattern=f"{base_origin}/*",
                discovery_method="html",
                permission_status="approved",
                is_enabled=True,
                rate_limit_seconds=2,
                cities=[ev.city],
            )
            outcome = await verifier_client.fetch_url(adhoc_source, target_url)
            ev.field_provenance["internet_verified_at"] = now_iso

            if outcome.status == "ok" and outcome.text and outcome.content_hash:
                extracted = extract_events_from_web_page(
                    outcome.text,
                    page_url=target_url,
                    source_registry_id=ev.source_registry_id,
                    source_priority_tier=ev.source_priority_tier,
                    content_hash=outcome.content_hash,
                    default_city_hint=ev.city,
                )
                official_item = extracted[0] if extracted else None
                official_utc: str | None = None
                official_has_time = False
                if official_item and official_item.raw_start_date:
                    official_utc, official_has_time = parse_india_datetime_with_precision(
                        official_item.raw_start_date, default_hour_ist=6
                    )

                if official_utc:
                    if ev.start_at_utc is None:
                        ev.start_at_utc = official_utc
                        ev.field_provenance["start_at_utc"] = "verifier_agent.official_page"
                        ev.field_provenance["start_time_explicit"] = "true" if official_has_time else "false"
                        ev.field_provenance["internet_verification"] = f"date_discovered_on_official:{target_url}"
                        ev.verification_status = "verified"
                        report.dates_discovered_from_official_count += 1
                    elif _same_ist_calendar_day(ev.start_at_utc, official_utc):
                        ev.verification_status = "verified"
                        ev.field_provenance["internet_verification"] = f"verified_match:{target_url}"
                    else:
                        # If the calendar had an old 2026 date and the official site now announces a 2027 date, adopt the newer official date!
                        old_is_past = is_past_event_date(ev.start_at_utc, ev.end_at_utc, now_utc=ref_now)
                        new_is_past = is_past_event_date(official_utc, None, now_utc=ref_now)
                        if old_is_past and not new_is_past:
                            ev.start_at_utc = official_utc
                            ev.status = "confirmed"
                            ev.verification_status = "verified"
                            ev.field_provenance["start_at_utc"] = "verifier_agent.upgraded_to_next_edition"
                            ev.field_provenance["start_time_explicit"] = "true" if official_has_time else "false"
                            ev.field_provenance["internet_verification"] = f"upgraded_to_upcoming_official:{target_url}"
                            report.dates_discovered_from_official_count += 1
                        else:
                            ev.is_conflicting = True
                            ev.verification_status = "needs_verification"
                            conflicts = ev.conflict_fields.setdefault(
                                "start_at_utc",
                                [f"{ev.start_at_utc} ({ev.source_registry_id})"],
                            )
                            off_label = f"{official_utc} (official:{parsed.netloc})"
                            if off_label not in conflicts:
                                conflicts.append(off_label)
                            ev.field_provenance["internet_verification"] = f"date_conflict_with_official:{target_url}"
                            report.conflicts_flagged_count += 1
                else:
                    ev.field_provenance["internet_verification"] = f"checked_official_no_date:{target_url}"
                    if ev.start_at_utc is None:
                        ev.verification_status = "needs_verification"

                # Enrich missing business contacts or sponsorship callouts from official page
                if official_item:
                    if official_item.sponsorship_snippets and not ev.opportunities:
                        ev.opportunities = list(official_item.sponsorship_snippets)
                    if official_item.organizer_email and ev.organizer and not ev.organizer.get("public_business_email"):
                        ev.organizer["public_business_email"] = official_item.organizer_email
            else:
                ev.field_provenance["internet_verification"] = f"official_{outcome.status}:{target_url}"
                report.unreachable_or_blocked_count += 1
        elif target_url and target_url == ev.source_url and not _is_restricted_domain(target_url):
            ev.field_provenance["internet_verified_at"] = now_iso
            ev.field_provenance["internet_verification"] = f"verified_direct_official:{ev.source_url}"
            if ev.start_at_utc and not ev.is_conflicting:
                ev.verification_status = "verified"

        # 2. Enforce strict past-edition lifecycle classification against today's IST date
        if is_past_event_date(ev.start_at_utc, ev.end_at_utc, now_utc=ref_now):
            ev.status = "completed"
            ev.field_provenance["lifecycle_status"] = "completed_past_edition"
            report.marked_completed_past_count += 1
        else:
            if ev.status == "completed":
                ev.status = "confirmed"
            if ev.verification_status == "verified":
                report.verified_upcoming_count += 1

    return report
