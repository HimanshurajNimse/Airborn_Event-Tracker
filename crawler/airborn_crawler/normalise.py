"""PRD Section 8 Normalisation: India date defaults (DD/MM, IST -> UTC), dynamic cities & categories."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

import dateparser

from .connectors.models import RawDiscoveredEvent

IST = ZoneInfo("Asia/Kolkata")

_ISO_DATE_START_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")
_FOUR_DIGIT_YEAR_RE = re.compile(r"\b(?:19|20)\d{2}\b")
_SPACED_ORDINAL_RE = re.compile(r"(\d{1,2})\s*(st|nd|rd|th)\b", re.IGNORECASE)
_UNCERTAIN_OR_META_DATE_RE = re.compile(
    r"(?:\b(?:tbc|tba|tbd|to\s+be\s+announced|date\s+not\s+announced|not\s+announced|"
    r"coming\s+soon|tentative|expected|last\s+checked|checked\s+\d|last\s+edition|"
    r"previous\s+edition|updated\s+on|copyright)\b|©)",
    re.IGNORECASE,
)
_EDITION_NOISE_RE = re.compile(
    r"\b(?:202[0-9]|203[0-9]|\d+(?:st|nd|rd|th)|edition|season|chapter|annual)\b",
    re.IGNORECASE,
)

DEFAULT_CITY_ALIASES: dict[str, list[str]] = {
    "Nashik": ["nashik", "nasik", "trimbak", "trimbakeshwar", "igatpuri", "gangapur", "sinnar"],
    "Mumbai": [
        "mumbai",
        "bombay",
        "navi mumbai",
        "bandra",
        "bkc",
        "worli",
        "powai",
        "thane",
        "borivali",
        "marine drive",
        "juhu",
    ],
    "Pune": [
        "pune",
        "poona",
        "pimpri",
        "chinchwad",
        "balewadi",
        "baner",
        "kharadi",
        "hinjewadi",
        "sinhagad",
        "lonavala",
        "mulshi",
    ],
}

CATEGORY_KEYWORD_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("Trail running", ("trail", "skyrun", "ghat run", "hill run", "mountain run", "ultra trail")),
    (
        "Functional fitness",
        ("hyrox", "functional fitness", "throwdown", "crossfit", "wod", "hybrid fitness", "kettlebell", "calisthenics"),
    ),
    ("Cycling", ("cycling", "cyclothon", "brevet", "audax", "criterium", "gravel ride", "gran fondo", "mtb")),
    (
        "Endurance",
        ("triathlon", "duathlon", "ironman", "aquathlon", "obstacle", "spartan", "endurance challenge", "ultra"),
    ),
    ("Running", ("marathon", "half marathon", "10k", "5k", "21k", "42k", "road run", "night run", "fun run", "relay")),
    ("Fitness", ("fitness fest", "bootcamp", "wellness", "strength", "gym", "workout")),
    ("Community", ("community", "club meet", "parkrun", "plogging", "charity walk", "walkathon")),
]


@dataclass
class NormalisedEvent:
    external_key: str
    source_registry_id: str
    source_priority_tier: str
    source_url: str
    retrieval_method: str
    content_hash: str
    etag: str | None
    last_modified: str | None
    title: str
    normalized_stem: str
    description_extract: str | None
    city: str
    venue_name: str | None
    address: str | None
    start_at_utc: str | None
    end_at_utc: str | None
    registration_opens_at_utc: str | None
    registration_deadline_utc: str | None
    primary_url: str
    registration_url: str | None
    categories: list[dict[str, Any]]
    field_provenance: dict[str, str]
    organizer: dict[str, Any] | None
    opportunities: list[dict[str, Any]]
    status: str = "confirmed"
    verification_status: str = "unverified"
    is_conflicting: bool = False
    conflict_fields: dict[str, list[str]] = field(default_factory=dict)
    additional_sources: list[dict[str, Any]] = field(default_factory=list)
    duplicate_count: int = 1
    match_confidence: float = 100.0


def parse_india_datetime_with_precision(
    raw_value: str | None, *, default_hour_ist: int = 6
) -> tuple[str | None, bool]:
    """Parse complete Indian date strings (Day + Month + 4-digit Year required) into UTC ISO-8601.

    STRICT ANTI-ASSUMPTION RULE:
    - Never guesses or extrapolates missing day, month, or year (e.g. 'February 2027', '14 Feb', 'Sunday' -> None).
    - Never parses relative phrases ('in 2 weeks', 'tomorrow') or TBC/audit strings ('Last checked 6 Oct 2026').
    - Returns (utc_iso, has_explicit_time) so UI never presents a date-only value as an assumed start clock time.
    """
    if not raw_value or not raw_value.strip():
        return None, False
    cleaned = re.sub(r"\s+", " ", raw_value).strip()

    if _UNCERTAIN_OR_META_DATE_RE.search(cleaned):
        return None, False

    if not _FOUR_DIGIT_YEAR_RE.search(cleaned):
        return None, False

    # 1. Unambiguous ISO-8601 YYYY-MM-DD... fast path (prevents DMY swapping month/day on ISO strings)
    if _ISO_DATE_START_RE.match(cleaned):
        iso_candidate = cleaned.replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(iso_candidate)
            has_iso_time = len(cleaned) > 10 and ("T" in cleaned.upper() or ":" in cleaned)
            if dt.tzinfo is None:
                if not has_iso_time:
                    dt = dt.replace(hour=default_hour_ist, minute=0, second=0, tzinfo=IST)
                else:
                    dt = dt.replace(tzinfo=IST)
            utc_dt = dt.astimezone(timezone.utc)
            return utc_dt.strftime("%Y-%m-%dT%H:%M:%S.000Z"), has_iso_time
        except ValueError:
            pass

    # Normalize spaced ordinals found on official Indian sites (e.g. "17 th January 2027" -> "17th January 2027")
    normalized_ordinals = _SPACED_ORDINAL_RE.sub(r"\1\2", cleaned)
    has_explicit_time = bool(re.search(r"\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b", normalized_ordinals, re.I))

    # 2. Strict absolute date parsing requiring explicit day, month, and year
    dt_parsed = dateparser.parse(
        normalized_ordinals,
        settings={
            "DATE_ORDER": "DMY",
            "TIMEZONE": "Asia/Kolkata",
            "TO_TIMEZONE": "UTC",
            "RETURN_AS_TIMEZONE_AWARE": True,
            "REQUIRE_PARTS": ["day", "month", "year"],
            "PARSERS": ["custom-formats", "absolute-time"],
        },
    )
    if dt_parsed is None:
        return None, False

    if not has_explicit_time:
        ist_local = dt_parsed.astimezone(IST).replace(
            hour=default_hour_ist, minute=0, second=0, microsecond=0
        )
        dt_parsed = ist_local.astimezone(timezone.utc)
    else:
        dt_parsed = dt_parsed.astimezone(timezone.utc)

    return dt_parsed.strftime("%Y-%m-%dT%H:%M:%S.000Z"), has_explicit_time


def parse_india_datetime_to_utc_iso(raw_value: str | None, *, default_hour_ist: int = 6) -> str | None:
    """Parse complete Indian date strings into UTC ISO-8601 ending in Z, or None if incomplete/unknown."""
    utc_iso, _ = parse_india_datetime_with_precision(raw_value, default_hour_ist=default_hour_ist)
    return utc_iso


def is_past_event_date(start_utc: str | None, end_utc: str | None, *, now_utc: datetime | None = None) -> bool:
    """Return True if the event's end date (or start date) in IST has already passed before today."""
    ref_iso = end_utc or start_utc
    if not ref_iso:
        return False
    try:
        ev_dt = datetime.fromisoformat(ref_iso.replace("Z", "+00:00")).astimezone(IST)
        current_ist = (now_utc or datetime.now(timezone.utc)).astimezone(IST)
        return ev_dt.date() < current_ist.date()
    except ValueError:
        return False


def normalize_stem(text: str) -> str:
    lowered = text.lower().replace("mahamarathon", "maha marathon")
    without_editions = _EDITION_NOISE_RE.sub(" ", lowered)
    without_distances = re.sub(r"\b\d+\s*(?:k|km|mile|miles)\b", " ", without_editions)
    alnum = re.sub(r"[^a-z0-9\s]", " ", without_distances)
    collapsed = re.sub(r"\s+", " ", alnum).strip()
    return collapsed or re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", lowered)).strip()


def resolve_configured_city(
    raw_city: str | None,
    haystack_text: str,
    configured_cities: list[str],
    city_aliases: dict[str, list[str]] | None = None,
) -> str | None:
    """Resolve raw locality/text to one of the dynamically configured target cities."""
    aliases = city_aliases or DEFAULT_CITY_ALIASES
    configured_lookup = {c.lower(): c for c in configured_cities}

    if raw_city:
        rc = raw_city.strip().lower()
        if rc in configured_lookup:
            return configured_lookup[rc]
        for canonical_city in configured_cities:
            for alias in aliases.get(canonical_city, [canonical_city.lower()]):
                if re.search(rf"\b{re.escape(alias)}\b", rc):
                    return canonical_city

    lower_haystack = haystack_text.lower()
    for canonical_city in configured_cities:
        for alias in aliases.get(canonical_city, [canonical_city.lower()]):
            if re.search(rf"\b{re.escape(alias)}\b", lower_haystack):
                return canonical_city

    return None


def classify_categories(
    title: str,
    description: str | None,
    hints: list[str],
    configured_categories: list[str],
) -> list[dict[str, Any]]:
    allowed = {c.lower(): c for c in configured_categories}
    combined = f"{title} {' '.join(hints)} {description or ''}".lower()
    matched: list[dict[str, Any]] = []

    for cat_name, keywords in CATEGORY_KEYWORD_RULES:
        canonical = allowed.get(cat_name.lower())
        if not canonical:
            continue
        if any(kw in combined for kw in keywords):
            matched.append(
                {
                    "category": canonical,
                    "is_primary": len(matched) == 0,
                    "confidence": 92 if len(matched) == 0 else 82,
                }
            )
        if len(matched) >= 3:
            break

    if not matched:
        fallback = allowed.get("other", configured_categories[-1] if configured_categories else "Other")
        matched.append({"category": fallback, "is_primary": True, "confidence": 60})

    return matched


def normalise_raw_event(
    raw: RawDiscoveredEvent,
    *,
    configured_cities: list[str],
    configured_categories: list[str],
) -> NormalisedEvent | None:
    """Normalise a RawDiscoveredEvent; returns None if outside configured cities or missing title."""
    title = re.sub(r"\s+", " ", raw.raw_title).strip()
    if len(title) < 3:
        return None

    haystack = f"{title} {raw.raw_venue or ''} {raw.raw_address or ''} {raw.raw_description or ''}"
    city = resolve_configured_city(raw.raw_city, haystack, configured_cities)
    if city is None:
        return None

    stem = normalize_stem(title)
    start_utc, start_has_time = parse_india_datetime_with_precision(raw.raw_start_date, default_hour_ist=6)
    end_utc, _ = parse_india_datetime_with_precision(raw.raw_end_date, default_hour_ist=12)
    reg_open_utc, _ = parse_india_datetime_with_precision(raw.raw_registration_opens, default_hour_ist=10)
    reg_deadline_utc, _ = parse_india_datetime_with_precision(raw.raw_registration_deadline, default_hour_ist=23)

    provenance = dict(raw.field_provenance)
    if start_utc is not None:
        provenance["start_time_explicit"] = "true" if start_has_time else "false"
    else:
        provenance.setdefault("start_at_utc", "not_published_on_source")

    lifecycle_status = "completed" if is_past_event_date(start_utc, end_utc) else "confirmed"
    if lifecycle_status == "completed":
        provenance["lifecycle_status"] = "completed_past_edition"

    date_part = start_utc[:10] if start_utc else "tbd"
    slug_seed = f"{city.lower()}-{stem[:48].replace(' ', '-')}-{date_part}"
    short_hash = hashlib.sha256(f"{city}:{stem}:{date_part}".encode("utf-8")).hexdigest()[:8]
    external_key = re.sub(r"-+", "-", f"{slug_seed}-{short_hash}")[:120]

    categories = classify_categories(title, raw.raw_description, raw.category_hints, configured_categories)

    organizer_dict: dict[str, Any] | None = None
    if raw.organizer_name and len(raw.organizer_name.strip()) >= 2:
        org_clean = re.sub(r"\s+", " ", raw.organizer_name).strip()
        org_norm = normalize_stem(org_clean)
        if len(org_norm) >= 2:
            organizer_dict = {
                "name": org_clean,
                "normalized_name": org_norm,
                "website_url": raw.organizer_website if (raw.organizer_website or "").startswith("https://") else None,
                "public_business_email": raw.organizer_email,
                "public_business_phone": raw.organizer_phone,
                "phone_source_url": raw.source_url if raw.organizer_phone else None,
                "phone_permitted_whatsapp": bool(raw.phone_permitted_whatsapp and raw.organizer_phone),
                "city": city,
                "credibility_score": None,
            }

    return NormalisedEvent(
        external_key=external_key,
        source_registry_id=raw.source_registry_id,
        source_priority_tier=raw.source_priority_tier,
        source_url=raw.source_url,
        retrieval_method=raw.retrieval_method,
        content_hash=raw.content_hash,
        etag=raw.etag,
        last_modified=raw.last_modified,
        title=title,
        normalized_stem=stem,
        description_extract=raw.raw_description,
        city=city,
        venue_name=raw.raw_venue,
        address=raw.raw_address,
        start_at_utc=start_utc,
        end_at_utc=end_utc,
        registration_opens_at_utc=reg_open_utc,
        registration_deadline_utc=reg_deadline_utc,
        primary_url=raw.primary_url,
        registration_url=raw.registration_url,
        categories=categories,
        field_provenance=provenance,
        organizer=organizer_dict,
        opportunities=list(raw.sponsorship_snippets),
        status=lifecycle_status,
    )
