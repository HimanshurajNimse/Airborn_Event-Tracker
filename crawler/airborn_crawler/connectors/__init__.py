"""PRD Section 7 Discovery Connectors in Strict Priority Order:
RSS/Atom -> Sitemaps -> Schema.org Event JSON-LD -> Public HTML -> Whitelisted Playwright.
"""

from __future__ import annotations

from .html import (
    extract_business_contacts_from_html,
    extract_html_event,
    extract_sponsorship_evidence_from_html,
)
from .jsonld import extract_jsonld_events
from .models import RawDiscoveredEvent
from .playwright_opt import fetch_whitelisted_js_html
from .rss import extract_rss_events
from .sitemap import extract_sitemap_event_urls


def extract_events_from_web_page(
    html_text: str,
    *,
    page_url: str,
    source_registry_id: str,
    source_priority_tier: str,
    content_hash: str,
    etag: str | None = None,
    last_modified: str | None = None,
    default_city_hint: str | None = None,
) -> list[RawDiscoveredEvent]:
    """Follow PRD priority order on an HTML document:
    1. Prefer Schema.org Event JSON-LD if present, enriched with public sponsorship & business contact sections.
    2. Fall back to selectolax public HTML extraction when JSON-LD is absent.
    """
    jsonld_items = extract_jsonld_events(
        html_text,
        page_url=page_url,
        source_registry_id=source_registry_id,
        source_priority_tier=source_priority_tier,
        content_hash=content_hash,
        etag=etag,
        last_modified=last_modified,
        default_city_hint=default_city_hint,
    )
    if jsonld_items:
        sponsorships = extract_sponsorship_evidence_from_html(html_text, page_url)
        b_email, b_phone, wa_ok = extract_business_contacts_from_html(html_text)
        for ev in jsonld_items:
            if sponsorships and not ev.sponsorship_snippets:
                ev.sponsorship_snippets = sponsorships
            if not ev.organizer_email and b_email:
                ev.organizer_email = b_email
            if not ev.organizer_phone and b_phone:
                ev.organizer_phone = b_phone
                ev.phone_permitted_whatsapp = wa_ok
        return jsonld_items

    return extract_html_event(
        html_text,
        page_url=page_url,
        source_registry_id=source_registry_id,
        source_priority_tier=source_priority_tier,
        content_hash=content_hash,
        etag=etag,
        last_modified=last_modified,
        default_city_hint=default_city_hint,
    )


__all__ = [
    "RawDiscoveredEvent",
    "extract_business_contacts_from_html",
    "extract_events_from_web_page",
    "extract_html_event",
    "extract_jsonld_events",
    "extract_rss_events",
    "extract_sitemap_event_urls",
    "extract_sponsorship_evidence_from_html",
    "fetch_whitelisted_js_html",
]
