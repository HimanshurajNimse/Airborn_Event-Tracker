"""Connector 1 (Highest Priority): RSS 2.0 & Atom Feed Extractor."""

from __future__ import annotations

import re
from urllib.parse import urljoin

import feedparser
from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .models import RawDiscoveredEvent

_DATE_LINE_RE = re.compile(
    r"(?:event\s*date|race\s*date|date)\s*[:\-]\s*([^\n|;]{4,50})",
    re.IGNORECASE,
)
_VENUE_LINE_RE = re.compile(r"(?:venue|location)\s*[:\-]\s*([^\n|;]{3,120})", re.IGNORECASE)
_CITY_LINE_RE = re.compile(r"(?:city)\s*[:\-]\s*([A-Za-z ]{3,40})", re.IGNORECASE)


def _strip_html(raw_html: str | None) -> str:
    if not raw_html:
        return ""
    tree = HTMLParser(raw_html)
    text = tree.text(separator=" ", strip=True)
    return re.sub(r"\s+", " ", text).strip()


def extract_rss_events(
    xml_text: str,
    *,
    source_registry_id: str,
    source_priority_tier: str,
    feed_url: str,
    content_hash: str,
    etag: str | None = None,
    last_modified: str | None = None,
    default_city_hint: str | None = None,
) -> list[RawDiscoveredEvent]:
    parsed = feedparser.parse(xml_text)
    feed_title = str(parsed.feed.get("title", "")).strip() or None
    out: list[RawDiscoveredEvent] = []

    for entry in parsed.entries:
        title = str(entry.get("title", "")).strip()
        if len(title) < 3:
            continue

        raw_link = str(entry.get("link", "")).strip()
        primary_url = urljoin(feed_url, raw_link) if raw_link else feed_url

        summary_raw = entry.get("summary") or entry.get("description") or ""
        clean_desc = _strip_html(str(summary_raw))[:1500] or None

        provenance: dict[str, str] = {
            "title": "rss.entry.title",
            "primary_url": "rss.entry.link",
        }

        raw_start: str | None = None
        if clean_desc and (m_date := _DATE_LINE_RE.search(clean_desc)):
            raw_start = m_date.group(1).strip()
            provenance["start_at_utc"] = "rss.entry.summary.date_label"
        elif entry.get("ev_startdate"):
            raw_start = str(entry.get("ev_startdate")).strip()
            provenance["start_at_utc"] = "rss.entry.ev_startdate"

        raw_venue: str | None = None
        if clean_desc and (m_venue := _VENUE_LINE_RE.search(clean_desc)):
            raw_venue = m_venue.group(1).strip()
            provenance["venue_name"] = "rss.entry.summary.venue_label"

        raw_city: str | None = default_city_hint
        if clean_desc and (m_city := _CITY_LINE_RE.search(clean_desc)):
            raw_city = m_city.group(1).strip()
            provenance["city"] = "rss.entry.summary.city_label"
        elif default_city_hint:
            provenance["city"] = "source_registry.city_scope"

        tags: list[str] = []
        for tag in entry.get("tags", []) or []:
            term = str(tag.get("term", "")).strip()
            if term:
                tags.append(term)

        author = str(entry.get("author", "")).strip() or feed_title
        if author:
            provenance["organizer"] = "rss.entry.author_or_feed_title"

        if clean_desc:
            provenance["description_extract"] = "rss.entry.summary"

        out.append(
            RawDiscoveredEvent(
                source_registry_id=source_registry_id,
                source_priority_tier=source_priority_tier,
                source_url=primary_url,
                retrieval_method="rss",
                content_hash=content_hash,
                etag=etag,
                last_modified=last_modified,
                raw_title=title,
                raw_description=clean_desc,
                raw_start_date=raw_start,
                raw_city=raw_city,
                raw_venue=raw_venue,
                primary_url=primary_url,
                organizer_name=author,
                category_hints=tags,
                field_provenance=provenance,
            )
        )

    return out
