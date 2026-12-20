"""Raw extracted event structures with per-field provenance (never fabricated)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class RawDiscoveredEvent:
    source_registry_id: str
    source_priority_tier: str
    source_url: str
    retrieval_method: str  # rss | sitemap | json_ld | html | playwright_whitelisted
    content_hash: str
    raw_title: str
    primary_url: str
    etag: str | None = None
    last_modified: str | None = None
    raw_description: str | None = None
    raw_start_date: str | None = None
    raw_end_date: str | None = None
    raw_registration_opens: str | None = None
    raw_registration_deadline: str | None = None
    raw_city: str | None = None
    raw_venue: str | None = None
    raw_address: str | None = None
    registration_url: str | None = None
    organizer_name: str | None = None
    organizer_website: str | None = None
    organizer_email: str | None = None
    organizer_phone: str | None = None
    phone_permitted_whatsapp: bool = False
    category_hints: list[str] = field(default_factory=list)
    sponsorship_snippets: list[dict[str, Any]] = field(default_factory=list)
    field_provenance: dict[str, str] = field(default_factory=dict)
