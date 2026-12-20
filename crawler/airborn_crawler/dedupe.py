"""PRD Section 8 Blocking + RapidFuzz Deduplication & Multi-Source Conflict Merging."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from rapidfuzz import fuzz

from .normalise import NormalisedEvent


@dataclass
class DedupeResult:
    canonical_events: list[NormalisedEvent]
    total_input: int
    duplicates_merged: int
    duplicate_rate: float


def _parse_utc(iso_str: str | None) -> datetime | None:
    if not iso_str:
        return None
    try:
        return datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
    except ValueError:
        return None


def shares_blocking_bucket(a: NormalisedEvent, b: NormalisedEvent, *, date_window_days: float = 3.5) -> bool:
    """Blocking step: candidates must share configured city and fall within date_window_days."""
    if a.city.lower() != b.city.lower():
        return False

    dt_a = _parse_utc(a.start_at_utc)
    dt_b = _parse_utc(b.start_at_utc)
    if dt_a is not None and dt_b is not None:
        diff_days = abs((dt_a - dt_b).total_seconds()) / 86_400.0
        return diff_days <= date_window_days

    # If one or both lack dates, block together by city and require higher title similarity
    return True


def compute_event_match_score(a: NormalisedEvent, b: NormalisedEvent) -> float:
    """Weighted fuzzy similarity across normalized name stem, venue, and organizer."""
    name_sim = float(fuzz.token_set_ratio(a.normalized_stem, b.normalized_stem))
    if name_sim < 62.0:
        return name_sim

    total_weight = 0.65
    weighted_sum = name_sim * 0.65

    if a.venue_name and b.venue_name:
        venue_sim = float(fuzz.token_set_ratio(a.venue_name.lower(), b.venue_name.lower()))
        # Note: even if venues conflict for the same race, strong name + organizer match still merges
        # and flags the venue conflict!
        weighted_sum += venue_sim * 0.15
        total_weight += 0.15

    org_a = (a.organizer or {}).get("normalized_name")
    org_b = (b.organizer or {}).get("normalized_name")
    if org_a and org_b:
        org_sim = float(fuzz.token_set_ratio(str(org_a), str(org_b)))
        weighted_sum += org_sim * 0.20
        total_weight += 0.20

    return round(weighted_sum / total_weight, 2)


def _merge_into_canonical(canonical: NormalisedEvent, incoming: NormalisedEvent, match_score: float) -> None:
    """Merge duplicate record into canonical event, enriching null fields and recording conflicts."""
    canonical.duplicate_count += 1
    canonical.match_confidence = min(canonical.match_confidence, match_score)

    canonical.additional_sources.append(
        {
            "source_registry_id": incoming.source_registry_id,
            "source_url": incoming.source_url,
            "retrieval_method": incoming.retrieval_method,
            "content_hash": incoming.content_hash,
            "etag": incoming.etag,
            "last_modified": incoming.last_modified,
            "field_provenance": incoming.field_provenance,
        }
    )

    # Conflict check 1: Venue disagreement
    if canonical.venue_name and incoming.venue_name:
        v_sim = fuzz.token_set_ratio(canonical.venue_name.lower(), incoming.venue_name.lower())
        if v_sim < 75.0:
            canonical.is_conflicting = True
            existing_conflicts = canonical.conflict_fields.setdefault(
                "venue_name",
                [f"{canonical.venue_name} ({canonical.source_registry_id})"],
            )
            candidate_label = f"{incoming.venue_name} ({incoming.source_registry_id})"
            if candidate_label not in existing_conflicts:
                existing_conflicts.append(candidate_label)
    elif not canonical.venue_name and incoming.venue_name:
        canonical.venue_name = incoming.venue_name
        canonical.field_provenance["venue_name"] = f"{incoming.source_registry_id}:{incoming.field_provenance.get('venue_name', 'merged')}"

    # Conflict check 2: Start time/day disagreement (> 6 hours apart within the 3.5-day window)
    dt_c = _parse_utc(canonical.start_at_utc)
    dt_i = _parse_utc(incoming.start_at_utc)
    if dt_c and dt_i:
        hours_apart = abs((dt_c - dt_i).total_seconds()) / 3600.0
        if hours_apart > 6.0:
            canonical.is_conflicting = True
            existing_dt_conflicts = canonical.conflict_fields.setdefault(
                "start_at_utc",
                [f"{canonical.start_at_utc} ({canonical.source_registry_id})"],
            )
            dt_label = f"{incoming.start_at_utc} ({incoming.source_registry_id})"
            if dt_label not in existing_dt_conflicts:
                existing_dt_conflicts.append(dt_label)
    elif not canonical.start_at_utc and incoming.start_at_utc:
        canonical.start_at_utc = incoming.start_at_utc
        canonical.status = incoming.status
        canonical.field_provenance["start_at_utc"] = f"{incoming.source_registry_id}:merged"

    if incoming.status == "completed" and canonical.start_at_utc == incoming.start_at_utc:
        canonical.status = "completed"

    # Enrich missing factual fields without overwriting existing verified fields
    if not canonical.description_extract and incoming.description_extract:
        canonical.description_extract = incoming.description_extract
    if not canonical.address and incoming.address:
        canonical.address = incoming.address
    if not canonical.registration_deadline_utc and incoming.registration_deadline_utc:
        canonical.registration_deadline_utc = incoming.registration_deadline_utc
    if not canonical.registration_url and incoming.registration_url:
        canonical.registration_url = incoming.registration_url
    if not canonical.organizer and incoming.organizer:
        canonical.organizer = incoming.organizer
    elif canonical.organizer and incoming.organizer:
        for contact_key in ("website_url", "public_business_email", "public_business_phone", "phone_source_url"):
            if not canonical.organizer.get(contact_key) and incoming.organizer.get(contact_key):
                canonical.organizer[contact_key] = incoming.organizer[contact_key]
        if incoming.organizer.get("phone_permitted_whatsapp"):
            canonical.organizer["phone_permitted_whatsapp"] = True

    # Merge unique categories & sponsorship opportunities
    existing_cats = {c["category"] for c in canonical.categories}
    for cat in incoming.categories:
        if cat["category"] not in existing_cats and len(canonical.categories) < 5:
            canonical.categories.append({**cat, "is_primary": False})
            existing_cats.add(cat["category"])

    existing_opps = {(o["opportunity_type"], o["source_url"]) for o in canonical.opportunities}
    for opp in incoming.opportunities:
        key = (opp["opportunity_type"], opp["source_url"])
        if key not in existing_opps and len(canonical.opportunities) < 12:
            canonical.opportunities.append(opp)
            existing_opps.add(key)


def deduplicate_events(
    events: list[NormalisedEvent],
    *,
    match_threshold: float = 78.0,
) -> DedupeResult:
    """Cluster duplicate events across sources using city+date-window blocking + RapidFuzz."""
    # Prefer structured json_ld sources as canonical anchors ahead of rss/html
    method_rank = {"json_ld": 0, "rss": 1, "sitemap": 2, "html": 3, "playwright_whitelisted": 4}
    ordered = sorted(events, key=lambda e: method_rank.get(e.retrieval_method, 5))

    canonicals: list[NormalisedEvent] = []
    merged_count = 0

    for candidate in ordered:
        best_target: NormalisedEvent | None = None
        best_score = 0.0

        for existing in canonicals:
            if not shares_blocking_bucket(existing, candidate):
                continue
            # Require higher similarity if either lacks a date
            effective_threshold = match_threshold if (existing.start_at_utc and candidate.start_at_utc) else 86.0
            score = compute_event_match_score(existing, candidate)
            if score >= effective_threshold and score > best_score:
                best_score = score
                best_target = existing

        if best_target is not None:
            _merge_into_canonical(best_target, candidate, best_score)
            merged_count += 1
        else:
            canonicals.append(candidate)

    total = len(events)
    dup_rate = round(merged_count / total, 4) if total > 0 else 0.0
    return DedupeResult(
        canonical_events=canonicals,
        total_input=total,
        duplicates_merged=merged_count,
        duplicate_rate=dup_rate,
    )


def serialise_event_for_ingest(ev: NormalisedEvent) -> dict[str, Any]:
    """Convert NormalisedEvent into exact Zod IngestEventItemSchema payload."""
    item: dict[str, Any] = {
        "external_key": ev.external_key,
        "source_registry_id": ev.source_registry_id,
        "source_priority_tier": ev.source_priority_tier,
        "source_url": ev.source_url,
        "retrieval_method": ev.retrieval_method,
        "content_hash": ev.content_hash,
        "etag": ev.etag,
        "last_modified": ev.last_modified,
        "title": ev.title,
        "normalized_stem": ev.normalized_stem,
        "description_extract": ev.description_extract,
        "city": ev.city,
        "venue_name": ev.venue_name,
        "address": ev.address,
        "start_at_utc": ev.start_at_utc,
        "end_at_utc": ev.end_at_utc,
        "registration_opens_at_utc": ev.registration_opens_at_utc,
        "registration_deadline_utc": ev.registration_deadline_utc,
        "status": ev.status,
        "verification_status": "needs_verification" if ev.is_conflicting else ev.verification_status,
        "is_conflicting": ev.is_conflicting,
        "conflict_fields": ev.conflict_fields,
        "primary_url": ev.primary_url,
        "registration_url": ev.registration_url,
        "categories": ev.categories,
        "field_provenance": ev.field_provenance,
        "organizer": ev.organizer,
        "opportunities": ev.opportunities,
        "duplicate_count": ev.duplicate_count,
        "match_confidence": ev.match_confidence,
        "additional_sources": ev.additional_sources,
    }
    return item
