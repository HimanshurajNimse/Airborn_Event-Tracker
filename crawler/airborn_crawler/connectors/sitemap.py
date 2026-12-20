"""Connector 2: XML Sitemap Event URL Discovery."""

from __future__ import annotations

import re
from urllib.parse import urlparse
import xml.etree.ElementTree as ET

DEFAULT_EVENT_URL_KEYWORDS = (
    "event",
    "events",
    "race",
    "marathon",
    "run",
    "10k",
    "half-marathon",
    "trail",
    "hyrox",
    "throwdown",
    "fitness",
    "cycling",
    "brevet",
    "triathlon",
    "duathlon",
    "endurance",
)


def extract_sitemap_event_urls(
    xml_text: str,
    *,
    max_urls: int = 40,
    keywords: tuple[str, ...] = DEFAULT_EVENT_URL_KEYWORDS,
) -> list[str]:
    """Parse standard XML <urlset> and return candidate public HTTPS event page URLs."""
    try:
        root = ET.fromstring(xml_text.strip())
    except ET.ParseError:
        return []

    kw_pattern = re.compile("|".join(re.escape(k) for k in keywords), re.IGNORECASE)
    discovered: list[str] = []
    seen: set[str] = set()

    for elem in root.iter():
        tag_local = elem.tag.rsplit("}", 1)[-1].lower()
        if tag_local != "loc" or not elem.text:
            continue
        loc = elem.text.strip()
        if not loc.startswith("https://"):
            continue
        if loc in seen:
            continue
        path = urlparse(loc).path.lower()
        if not path or path == "/":
            continue
        if any(skip in path for skip in ("/about", "/privacy", "/terms", "/login", "/signup", "/cart", "/wp-admin")):
            continue
        if kw_pattern.search(path):
            seen.add(loc)
            discovered.append(loc)
            if len(discovered) >= max_urls:
                break

    return discovered
