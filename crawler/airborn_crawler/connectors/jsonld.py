"""Connector 3: Schema.org Event / SportsEvent JSON-LD Extractor."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import urljoin

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .models import RawDiscoveredEvent

EVENT_SCHEMA_TYPES = {
    "Event",
    "SportsEvent",
    "SocialEvent",
    "Festival",
    "EducationEvent",
}


def _iter_jsonld_objects(node: Any) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    if isinstance(node, list):
        for item in node:
            results.extend(_iter_jsonld_objects(item))
    elif isinstance(node, dict):
        if "@graph" in node and isinstance(node["@graph"], list):
            results.extend(_iter_jsonld_objects(node["@graph"]))
        raw_type = node.get("@type")
        types = {raw_type} if isinstance(raw_type, str) else set(raw_type or [])
        if types & EVENT_SCHEMA_TYPES:
            results.append(node)
    return results


def extract_jsonld_events(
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
    tree = HTMLParser(html_text)
    events: list[RawDiscoveredEvent] = []

    for script in tree.css('script[type="application/ld+json"]'):
        raw_json = script.text(strip=True)
        if not raw_json:
            continue
        try:
            data = json.loads(raw_json)
        except json.JSONDecodeError:
            continue

        for obj in _iter_jsonld_objects(data):
            title = str(obj.get("name", "")).strip()
            if len(title) < 3:
                continue

            provenance: dict[str, str] = {"title": "json_ld.name"}
            desc = str(obj.get("description", "")).strip()[:1500] or None
            if desc:
                provenance["description_extract"] = "json_ld.description"

            start_date = str(obj.get("startDate", "")).strip() or None
            if start_date:
                provenance["start_at_utc"] = "json_ld.startDate"

            end_date = str(obj.get("endDate", "")).strip() or None
            if end_date:
                provenance["end_at_utc"] = "json_ld.endDate"

            ev_url_raw = str(obj.get("url", "")).strip()
            primary_url = urljoin(page_url, ev_url_raw) if ev_url_raw else page_url
            provenance["primary_url"] = "json_ld.url" if ev_url_raw else "page_url"

            # Location parsing
            raw_venue: str | None = None
            raw_city: str | None = default_city_hint
            raw_address: str | None = None
            loc = obj.get("location")
            if isinstance(loc, list) and loc:
                loc = loc[0]
            if isinstance(loc, dict):
                v_name = str(loc.get("name", "")).strip()
                if v_name:
                    raw_venue = v_name
                    provenance["venue_name"] = "json_ld.location.name"
                addr = loc.get("address")
                if isinstance(addr, dict):
                    locality = str(addr.get("addressLocality", "")).strip()
                    if locality:
                        raw_city = locality
                        provenance["city"] = "json_ld.location.address.addressLocality"
                    street = str(addr.get("streetAddress", "")).strip()
                    if street:
                        raw_address = street
                        provenance["address"] = "json_ld.location.address.streetAddress"
                elif isinstance(addr, str) and addr.strip():
                    raw_address = addr.strip()
                    provenance["address"] = "json_ld.location.address"

            # Organizer parsing (business contact details only)
            org_name: str | None = None
            org_url: str | None = None
            org_email: str | None = None
            org_phone: str | None = None
            org = obj.get("organizer")
            if isinstance(org, list) and org:
                org = org[0]
            if isinstance(org, dict):
                org_name = str(org.get("name", "")).strip() or None
                if org_name:
                    provenance["organizer"] = "json_ld.organizer.name"
                raw_org_url = str(org.get("url", "")).strip()
                if raw_org_url.startswith("https://"):
                    org_url = raw_org_url
                raw_email = str(org.get("email", "")).replace("mailto:", "").strip()
                if "@" in raw_email:
                    org_email = raw_email
                raw_tel = str(org.get("telephone", "")).strip()
                if raw_tel:
                    org_phone = raw_tel

            # Registration offer URL
            reg_url: str | None = None
            offers = obj.get("offers")
            if isinstance(offers, list) and offers:
                offers = offers[0]
            if isinstance(offers, dict):
                offer_url = str(offers.get("url", "")).strip()
                if offer_url:
                    reg_url = urljoin(page_url, offer_url)
                    provenance["registration_url"] = "json_ld.offers.url"

            sport_hint = str(obj.get("sport", "")).strip()
            cat_hints = [sport_hint] if sport_hint else []

            events.append(
                RawDiscoveredEvent(
                    source_registry_id=source_registry_id,
                    source_priority_tier=source_priority_tier,
                    source_url=page_url,
                    retrieval_method="json_ld",
                    content_hash=content_hash,
                    etag=etag,
                    last_modified=last_modified,
                    raw_title=title,
                    raw_description=desc,
                    raw_start_date=start_date,
                    raw_end_date=end_date,
                    raw_city=raw_city,
                    raw_venue=raw_venue,
                    raw_address=raw_address,
                    primary_url=primary_url,
                    registration_url=reg_url,
                    organizer_name=org_name,
                    organizer_website=org_url,
                    organizer_email=org_email,
                    organizer_phone=org_phone,
                    category_hints=cat_hints,
                    field_provenance=provenance,
                )
            )

    return events
