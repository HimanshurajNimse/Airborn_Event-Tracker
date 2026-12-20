"""Connector 4: Public HTML Extractor via selectolax (strict official-site date scraping; zero date assumptions)."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urljoin

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .models import RawDiscoveredEvent

_BUSINESS_EMAIL_PREFIXES = (
    "sponsor",
    "sponsors",
    "sponsorship",
    "partner",
    "partners",
    "partnerships",
    "alliances",
    "info",
    "events",
    "race",
    "raceoffice",
    "marathon",
    "director",
    "contact",
    "team",
    "hello",
)

_EMAIL_RE = re.compile(r"\b([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})\b")

# Evidence patterns — PRD Section 9: "A keyword is never proof."
_CONFIRMED_SPONSOR_CALLOUT_RE = re.compile(
    r"(become\s+a\s+sponsor|sponsorship\s+(?:open|opportunities|packages|prospectus|brochure|deck|inquir)|"
    r"inviting\s+(?:sponsors|partners)|partner\s+with\s+us|open\s+for\s+.*?(?:partner|sponsor))",
    re.IGNORECASE,
)
_HISTORICAL_SPONSOR_RE = re.compile(
    r"(past\s+sponsors|previous\s+(?:sponsors|partners)|\b202[3-6]\s+(?:sponsors|partners)|"
    r"powered\s+by|joint\s+title\s+sponsor|title\s+sponsor(?:\s*[:\-])?)",
    re.IGNORECASE,
)

_OPPORTUNITY_TYPE_HINTS: list[tuple[str, re.Pattern[str]]] = [
    ("apparel_partner", re.compile(r"\b(?:apparel|race\s+tee|finisher\s+tee|jersey|kit\s+partner|athleisure)\b", re.I)),
    ("volunteer_apparel", re.compile(r"\b(?:volunteer\s+(?:tee|apparel|kit|shirt)|crew\s+(?:kit|tee|shirt))\b", re.I)),
    ("merchandise_partner", re.compile(r"\b(?:merchandise|goodie\s+bag|race\s+kit\s+bag)\b", re.I)),
    ("fitness_partner", re.compile(r"\b(?:fitness\s+partner|warm[\-\s]?up\s+partner|gym\s+partner|recovery\s+zone)\b", re.I)),
    ("title_sponsor", re.compile(r"\b(?:title\s+sponsor|presenting\s+sponsor)\b", re.I)),
    ("community_partner", re.compile(r"\b(?:community\s+partner|club\s+partner)\b", re.I)),
    ("associate_sponsor", re.compile(r"\b(?:associate\s+sponsor|co[\-\s]?sponsor)\b", re.I)),
    ("expo_stall", re.compile(r"\b(?:expo\s+(?:stall|booth|space)|bib\s+expo)\b", re.I)),
    ("product_sampling", re.compile(r"\b(?:product\s+sampling|hydration\s+station\s+sampling)\b", re.I)),
    ("brand_activation", re.compile(r"\b(?:brand\s+activation|experiential\s+zone)\b", re.I)),
    ("giveaways", re.compile(r"\b(?:giveaway|voucher\s+partner)\b", re.I)),
    ("prize_partnerships", re.compile(r"\b(?:prize\s+partner|podium\s+hamper)\b", re.I)),
]

_MONTH_NAMES = r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
_EXPLICIT_FULL_DATE_PATTERN = (
    rf"(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)[a-z]*,\s+)?"
    rf"(?:\b\d{{1,2}}\s*(?:st|nd|rd|th)?\s+{_MONTH_NAMES}[,\s]+20[2-3]\d\b"
    rf"|\b{_MONTH_NAMES}\s+\d{{1,2}}\s*(?:st|nd|rd|th)?[,\s]+20[2-3]\d\b"
    rf"|\b\d{{1,2}}[/\-\.]\d{{1,2}}[/\-\.]20[2-3]\d\b)"
)
_EXPLICIT_FULL_DATE_RE = re.compile(_EXPLICIT_FULL_DATE_PATTERN, re.IGNORECASE)
_DISQUALIFYING_PREFIX_RE = re.compile(
    r"(?:checked|last\s+checked|updated|published|posted|last\s+edition|previous\s+edition|copyright|©|since)\s*[:\-]?\s*$",
    re.IGNORECASE,
)
_TBC_CARD_RE = re.compile(
    r"(?:^\s*tbc\b|\bdate\s+not\s+announced\b|\bdate\s+to\s+be\s+announced\b|\bnext\s+edition\s+date\s+not\s+announced\b)",
    re.IGNORECASE,
)
_GENERIC_HEADING_RE = re.compile(
    r"^(?:event\s*overview|overview|welcome|home|about(?:\s+us|\s+event)?|race\s+categories|register\s+now|not\s+an\s+ultra.*)$",
    re.IGNORECASE,
)
_EVENT_TITLE_NOUN_RE = re.compile(
    r"\b(?:marathon|ultra|trail|run|running|race|challenge|cyclothon|cycling|brevet|duathlon|triathlon|hyrox|throwdown|fitness|10k|21k|42k|50k|100k)\b",
    re.IGNORECASE,
)
_OTHER_INDIAN_CITIES_RE = re.compile(
    r"\b(?:bengaluru|bangalore|chennai|kolkata|hyderabad|new\s+delhi|delhi|goa|vasco|"
    r"gurugram|gurgaon|noida|jaipur|ahmedabad|kochi|chandigarh|sikkim|mukteshwar|uttarakhand|rajasthan)\b",
    re.IGNORECASE,
)
_LEADING_CARD_DATE_RE = re.compile(
    rf"^\s*(\d{{1,2}}\s*(?:st|nd|rd|th)?\s+{_MONTH_NAMES}\s+20[2-3]\d)\s+(.+)$",
    re.IGNORECASE,
)


def _visible_tree_and_text(html_text: str) -> tuple[HTMLParser, str]:
    """Parse HTML and strip non-visible script/style/footer nodes so CMS JSON timestamps never leak into dates."""
    clean_tree = HTMLParser(html_text)
    for junk in clean_tree.css("script, style, noscript, template, svg, footer"):
        junk.decompose()
    raw_lines = clean_tree.text(separator="\n", strip=True)
    return clean_tree, raw_lines


def extract_sponsorship_evidence_from_html(html_text: str, page_url: str) -> list[dict[str, Any]]:
    """Extract verbatim sponsorship evidence snippets with strict evidence-class classification.

    Never fabricates and never treats a bare word like 'sponsor' in a footer as confirmed availability.
    """
    clean_tree, _ = _visible_tree_and_text(html_text)
    snippets: list[dict[str, Any]] = []
    seen_texts: set[str] = set()

    for node in clean_tree.css("section, article, div, p, li, a"):
        txt = re.sub(r"\s+", " ", node.text(separator=" ", strip=True)).strip()
        if len(txt) < 28 or len(txt) > 550:
            continue
        if txt in seen_texts:
            continue

        evidence_class: str | None = None
        confidence = 60
        if _CONFIRMED_SPONSOR_CALLOUT_RE.search(txt):
            evidence_class = "confirmed_availability"
            confidence = 88
        elif _HISTORICAL_SPONSOR_RE.search(txt):
            evidence_class = "historical_sponsorship_evidence"
            confidence = 75

        if not evidence_class:
            continue

        matched_types = [otype for otype, pat in _OPPORTUNITY_TYPE_HINTS if pat.search(txt)]
        if not matched_types:
            matched_types = ["associate_sponsor"]
            if evidence_class == "confirmed_availability":
                confidence = 78

        seen_texts.add(txt)
        for otype in matched_types[:3]:
            snippets.append(
                {
                    "opportunity_type": otype,
                    "evidence_class": evidence_class,
                    "evidence_text": txt,
                    "source_url": page_url,
                    "historical_sponsors": [],
                    "confidence": confidence,
                }
            )
        if len(snippets) >= 6:
            break

    return snippets


def extract_business_contacts_from_html(html_text: str) -> tuple[str | None, str | None, bool]:
    """DPDP Act 2023 rule: collect only public business inquiry emails & explicit business/WhatsApp numbers."""
    clean_tree, visible_lines = _visible_tree_and_text(html_text)
    full_text = re.sub(r"\s+", " ", visible_lines)

    business_email: str | None = None
    for match in _EMAIL_RE.finditer(full_text):
        candidate = match.group(1).lower()
        local_part = candidate.split("@", 1)[0]
        if any(local_part.startswith(prefix) for prefix in _BUSINESS_EMAIL_PREFIXES):
            business_email = candidate
            break

    business_phone: str | None = None
    whatsapp_permitted = False

    for a_node in clean_tree.css("a[href]"):
        href = (a_node.attributes.get("href") or "").strip()
        if "wa.me/" in href or "api.whatsapp.com/send" in href:
            digits = re.sub(r"[^\d+]", "", href)
            if len(digits) >= 10:
                business_phone = digits if digits.startswith("+") else f"+{digits}"
                whatsapp_permitted = True
                break

    if not business_phone:
        contact_context_re = re.compile(
            r"(?:sponsorship|partnership|race\s+office|organiser|organizer|whatsapp\s+inquir)[^.]{0,90}?((?:\+91[\-\s]?)?[6-9]\d{9})",
            re.IGNORECASE,
        )
        if m := contact_context_re.search(full_text):
            raw_num = re.sub(r"[\s\-]", "", m.group(1))
            business_phone = raw_num if raw_num.startswith("+91") else f"+91{raw_num}"
            if "whatsapp" in m.group(0).lower():
                whatsapp_permitted = True

    return business_email, business_phone, whatsapp_permitted


def _extract_flipcard_chapter_events(
    tree: HTMLParser,
    *,
    page_url: str,
    source_registry_id: str,
    source_priority_tier: str,
    content_hash: str,
    etag: str | None,
    last_modified: str | None,
    b_email: str | None,
    b_phone: str | None,
    wa_ok: bool,
    sponsorships: list[dict[str, Any]],
) -> list[RawDiscoveredEvent]:
    """Extract multi-city official marathon circuit flipcards (e.g. Lokmat MahaMarathon chapter cards)."""
    cards = tree.css("li.flipcard")
    if not cards:
        return []

    slug_to_city = {
        "mumbai": "Mumbai",
        "pune": "Pune",
        "nashik": "Nashik",
        "nasik": "Nashik",
        "nagpur": "Nagpur",
        "kolhapur": "Kolhapur",
        "csn": "Chhatrapati Sambhajinagar",
        "chhatrapati": "Chhatrapati Sambhajinagar",
    }
    discovered: list[RawDiscoveredEvent] = []
    for li in cards:
        span_el = li.css_first("span")
        a_el = li.css_first("a[href]")
        img_el = li.css_first("img[src]")
        raw_date = span_el.text(strip=True) if span_el else None
        raw_href = (a_el.attributes.get("href") or "").strip() if a_el else ""
        reg_url = urljoin(page_url, raw_href) if raw_href else None
        if reg_url and not reg_url.startswith("https://"):
            reg_url = None

        img_src = (img_el.attributes.get("src") or "").lower() if img_el else ""
        slug_source = f"{raw_href.lower()} {img_src}"
        chapter_city: str | None = None
        for token, canonical in slug_to_city.items():
            if re.search(rf"(?:[-_/]|^){re.escape(token)}(?:\.[a-z]+|$)", slug_source):
                chapter_city = canonical
                break

        if not chapter_city:
            continue

        provenance: dict[str, str] = {
            "title": "html.flipcard.chapter",
            "city": "html.flipcard.registration_slug",
            "primary_url": "page_url",
        }
        if raw_date and _EXPLICIT_FULL_DATE_RE.search(raw_date):
            provenance["start_at_utc"] = "html.flipcard.span"
        else:
            raw_date = None
            provenance["start_at_utc"] = "not_published_on_source"

        if reg_url:
            provenance["registration_url"] = "html.flipcard.register_link"

        discovered.append(
            RawDiscoveredEvent(
                source_registry_id=source_registry_id,
                source_priority_tier=source_priority_tier,
                source_url=page_url,
                retrieval_method="html",
                content_hash=content_hash,
                etag=etag,
                last_modified=last_modified,
                raw_title=f"Lokmat MahaMarathon — {chapter_city} Edition",
                raw_description=f"Official Lokmat MahaMarathon {chapter_city} chapter scraped from official circuit calendar.",
                raw_start_date=raw_date,
                raw_city=chapter_city,
                primary_url=reg_url or page_url,
                registration_url=reg_url,
                organizer_name="Lokmat MahaMarathon",
                organizer_website=page_url if page_url.startswith("https://") else None,
                organizer_email=b_email,
                organizer_phone=b_phone,
                phone_permitted_whatsapp=wa_ok,
                sponsorship_snippets=sponsorships,
                field_provenance=provenance,
            )
        )
    return discovered


def _extract_calendar_list_events(
    tree: HTMLParser,
    *,
    page_url: str,
    source_registry_id: str,
    source_priority_tier: str,
    content_hash: str,
    etag: str | None,
    last_modified: str | None,
    default_city_hint: str | None,
    b_email: str | None,
    b_phone: str | None,
    wa_ok: bool,
    sponsorships: list[dict[str, Any]],
) -> list[RawDiscoveredEvent]:
    """Extract structured race calendar cards (e.g. PuneRunners upcoming race links & /races/ directory cards)."""
    discovered: list[RawDiscoveredEvent] = []
    seen_titles: set[str] = set()

    # Pattern A: Anchor cards starting directly with an explicit date ("3 Jan 2027 EKAL Run Pune Marathon...")
    for a_el in tree.css("a[href]"):
        href = (a_el.attributes.get("href") or "").strip()
        if not href:
            continue
        txt = re.sub(r"\s+", " ", a_el.text(separator=" ", strip=True)).strip()
        m_lead = _LEADING_CARD_DATE_RE.match(txt)
        if not m_lead:
            continue
        scraped_date = m_lead.group(1).strip()
        remainder = re.sub(r"\s*\(opens in a new tab\)\s*", " ", m_lead.group(2), flags=re.I).strip()
        # Split title from distance list ("Full, Half, 10K..." or "10K, 25K..." or "21K, 10K...")
        m_dist = re.search(r"\b(?:Full|Half|\d+\s*(?:K|KM|mile))\b", remainder, re.I)
        if m_dist and m_dist.start() >= 6:
            card_title = remainder[: m_dist.start()].strip(" ,-|·")
            card_desc = f"Distances published on source: {remainder[m_dist.start():].strip()}"
        else:
            card_title = remainder[:140].strip(" ,-|·")
            card_desc = remainder

        if len(card_title) < 4 or card_title.lower() in seen_titles:
            continue
        seen_titles.add(card_title.lower())

        target_url = urljoin(page_url, href)
        if not target_url.startswith("https://"):
            target_url = page_url

        card_city = None if _OTHER_INDIAN_CITIES_RE.search(txt) else default_city_hint
        provenance = {
            "title": "html.calendar_card.title",
            "start_at_utc": "html.calendar_card.date",
            "primary_url": "html.calendar_card.href",
            "city": "source_registry.city_scope" if card_city else "html.calendar_card.text",
        }
        discovered.append(
            RawDiscoveredEvent(
                source_registry_id=source_registry_id,
                source_priority_tier=source_priority_tier,
                source_url=page_url,
                retrieval_method="html",
                content_hash=content_hash,
                etag=etag,
                last_modified=last_modified,
                raw_title=card_title,
                raw_description=card_desc,
                raw_start_date=scraped_date,
                raw_city=card_city,
                primary_url=target_url,
                registration_url=target_url if target_url != page_url else None,
                organizer_email=b_email,
                organizer_phone=b_phone,
                phone_permitted_whatsapp=wa_ok,
                sponsorship_snippets=sponsorships,
                field_provenance=provenance,
            )
        )

    # Pattern B: Race directory <li> / <article> cards (including explicit TBC / unannounced races)
    for item_el in tree.css("li, article"):
        if len(item_el.css("li, article")) > 1:
            # Skip outer wrapper elements containing nested list items
            continue
        txt = re.sub(r"\s+", " ", item_el.text(separator=" ", strip=True)).strip()
        if len(txt) < 25 or len(txt) > 360:
            continue
        if "Past race" in txt:
            continue

        heading_el = item_el.css_first("h2, h3, h4")
        link_el = item_el.css_first("a[href]")
        if not link_el:
            continue

        raw_title_cand = ""
        if heading_el:
            raw_title_cand = heading_el.text(separator=" ", strip=True)
        else:
            link_label = link_el.text(separator=" ", strip=True)
            if link_label.lower() not in ("official site", "read the race guide", "register", "details"):
                raw_title_cand = link_label

        card_title = re.sub(r"\s*\(opens in a new tab\)\s*", "", raw_title_cand, flags=re.I).strip(" :")
        card_title = re.sub(rf"^\d{{1,2}}\s*(?:st|nd|rd|th)?\s+{_MONTH_NAMES}\s+20[2-3]\d\s+", "", card_title, flags=re.I).strip()
        if len(card_title) < 4 or card_title.lower() in seen_titles or _GENERIC_HEADING_RE.match(card_title):
            continue

        raw_href = (link_el.attributes.get("href") or "").strip()
        if not raw_href or raw_href in ("/", "/races/", "/events/", "/journal/", "/pune/"):
            continue
        target_url = urljoin(page_url, raw_href)
        if not target_url.startswith("https://"):
            target_url = page_url

        is_tbc = bool(_TBC_CARD_RE.search(txt))
        scraped_date: str | None = None
        date_prov = "not_announced_on_source"

        if not is_tbc:
            # Strip trailing "Checked DD Mon YYYY" / "Last checked DD Mon YYYY" audit notes before scanning for race date
            without_audit_tail = re.sub(
                r"\b(?:Last\s+checked|Checked|Last\s+edition)\s+\d{1,2}\s+[A-Za-z]+\s+20[2-3]\d.*$",
                "",
                txt,
                flags=re.I,
            )
            m_dt = _EXPLICIT_FULL_DATE_RE.search(without_audit_tail)
            if m_dt:
                prefix = without_audit_tail[max(0, m_dt.start() - 28) : m_dt.start()]
                if not _DISQUALIFYING_PREFIX_RE.search(prefix):
                    scraped_date = m_dt.group(0).strip()
                    date_prov = "html.race_directory.date"

        # Require either an explicit race date or an explicit TBC / Official site marker so nav items aren't ingested
        if scraped_date is None and not is_tbc:
            continue

        # Do not force default_city_hint onto cards explicitly located in non-configured Indian cities
        card_city = None if _OTHER_INDIAN_CITIES_RE.search(txt) else default_city_hint
        seen_titles.add(card_title.lower())
        provenance = {
            "title": "html.race_directory.heading",
            "start_at_utc": date_prov,
            "primary_url": "html.race_directory.href",
            "city": "source_registry.city_scope" if card_city else "html.race_directory.text",
        }
        discovered.append(
            RawDiscoveredEvent(
                source_registry_id=source_registry_id,
                source_priority_tier=source_priority_tier,
                source_url=page_url,
                retrieval_method="html",
                content_hash=content_hash,
                etag=etag,
                last_modified=last_modified,
                raw_title=card_title,
                raw_description=txt[:400],
                raw_start_date=scraped_date,
                raw_city=card_city,
                primary_url=target_url,
                organizer_email=b_email,
                organizer_phone=b_phone,
                phone_permitted_whatsapp=wa_ok,
                sponsorship_snippets=sponsorships,
                field_provenance=provenance,
            )
        )

    return discovered


_DATE_RANGE_RE = re.compile(
    rf"\b(\d{{1,2}})\s*(?:st|nd|rd|th)?\s*[–—\-]\s*(\d{{1,2}})\s*(?:st|nd|rd|th)?\s+({_MONTH_NAMES})[,\s]+(20[2-3]\d)\b",
    re.IGNORECASE,
)


def _find_unambiguous_date_or_range(visible_text: str) -> tuple[str | None, str | None]:
    """Return (start_date_str, end_date_str) from visible text, supporting multi-day '22–24 January 2027' ranges."""
    if _TBC_CARD_RE.search(visible_text[:400]):
        return None, None
    for rm in _DATE_RANGE_RE.finditer(visible_text):
        prefix = visible_text[max(0, rm.start() - 35) : rm.start()]
        if _DISQUALIFYING_PREFIX_RE.search(prefix):
            continue
        d1, d2, mon, yr = rm.group(1), rm.group(2), rm.group(3), rm.group(4)
        return f"{d1} {mon} {yr}", f"{d2} {mon} {yr}"
    for match in _EXPLICIT_FULL_DATE_RE.finditer(visible_text):
        start_idx = match.start()
        prefix = visible_text[max(0, start_idx - 35) : start_idx]
        if _DISQUALIFYING_PREFIX_RE.search(prefix):
            continue
        return match.group(0).strip(), None
    return None, None


def extract_html_event(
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
    full_tree = HTMLParser(html_text)
    clean_tree, visible_lines = _visible_tree_and_text(html_text)
    b_email, b_phone, wa_ok = extract_business_contacts_from_html(html_text)
    sponsorships = extract_sponsorship_evidence_from_html(html_text, page_url)

    # 1. Structured multi-city flipcard circuits (e.g. Lokmat MahaMarathon)
    flipcard_events = _extract_flipcard_chapter_events(
        clean_tree,
        page_url=page_url,
        source_registry_id=source_registry_id,
        source_priority_tier=source_priority_tier,
        content_hash=content_hash,
        etag=etag,
        last_modified=last_modified,
        b_email=b_email,
        b_phone=b_phone,
        wa_ok=wa_ok,
        sponsorships=sponsorships,
    )
    if flipcard_events:
        return flipcard_events

    # 2. Structured multi-event race calendar pages (e.g. PuneRunners upcoming & /races/)
    calendar_events = _extract_calendar_list_events(
        clean_tree,
        page_url=page_url,
        source_registry_id=source_registry_id,
        source_priority_tier=source_priority_tier,
        content_hash=content_hash,
        etag=etag,
        last_modified=last_modified,
        default_city_hint=default_city_hint,
        b_email=b_email,
        b_phone=b_phone,
        wa_ok=wa_ok,
        sponsorships=sponsorships,
    )
    if calendar_events:
        return calendar_events

    # 3. Single-event official landing page extraction
    provenance: dict[str, str] = {"primary_url": "page_url"}

    title = ""
    if h1 := clean_tree.css_first("h1"):
        cand_h1 = re.sub(r"\s+", " ", h1.text(separator=" ", strip=True)).strip()
        if (
            len(cand_h1) >= 4
            and not _GENERIC_HEADING_RE.match(cand_h1)
            and _EVENT_TITLE_NOUN_RE.search(cand_h1)
        ):
            if cand_h1.isupper():
                cand_h1 = cand_h1.title()
            title = cand_h1
            provenance["title"] = "html.h1"
    if not title:
        if og_title := full_tree.css_first('meta[property="og:title"]'):
            title = (og_title.attributes.get("content") or "").strip()
            provenance["title"] = "html.meta.og_title"
    if not title and (title_tag := full_tree.css_first("title")):
        title = title_tag.text(separator=" ", strip=True)
        provenance["title"] = "html.title"

    title = re.sub(r"^Welcome\s+to\s+", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*[–—|\-]\s*(?:The\s+)?Jumping\s+Gorilla.*$", "", title, flags=re.IGNORECASE)
    title = title.strip(" .|-")
    if len(title) < 3:
        return []

    desc: str | None = None
    if og_desc := full_tree.css_first('meta[property="og:description"], meta[name="description"]'):
        raw_d = (og_desc.attributes.get("content") or "").strip()
        if raw_d:
            desc = raw_d[:1500]
            provenance["description_extract"] = "html.meta.description"
    if not desc:
        paragraphs = [p.text(strip=True) for p in clean_tree.css("main p, article p, p") if len(p.text(strip=True)) > 40]
        if paragraphs:
            desc = " ".join(paragraphs[:2])[:1500]
            provenance["description_extract"] = "html.body.paragraph"

    raw_start: str | None = None
    raw_end: str | None = None
    if time_el := clean_tree.css_first("time[datetime]"):
        dt_attr = (time_el.attributes.get("datetime") or "").strip()
        if dt_attr:
            raw_start = dt_attr
            provenance["start_at_utc"] = "html.time.datetime"

    if not raw_start:
        if meta_dt := full_tree.css_first('meta[property="event:start_time"], meta[name="event:start_time"], meta[name="event:date"]'):
            m_content = (meta_dt.attributes.get("content") or "").strip()
            if m_content:
                raw_start = m_content
                provenance["start_at_utc"] = "html.meta.event_start_time"

    body_text = re.sub(r"\s+", " ", visible_lines).strip()
    if not raw_start:
        if m_range := re.search(
            rf"(?:Event\s+Dates?|Race\s+Dates?|Dates?)\s*[:\-|]?\s*(\d{{1,2}})\s*[–—\-]\s*(\d{{1,2}})\s+({_MONTH_NAMES})[,\s]+(20[2-3]\d)",
            body_text,
            re.IGNORECASE,
        ):
            raw_start = f"{m_range.group(1)} {m_range.group(3)} {m_range.group(4)}"
            raw_end = f"{m_range.group(2)} {m_range.group(3)} {m_range.group(4)}"
            provenance["start_at_utc"] = "html.label.date_range"
            provenance["end_at_utc"] = "html.label.date_range"

    if not raw_start:
        if m_date := re.search(
            rf"(?:Event\s+Date|Race\s+Date|Date)\s*[:\-|]\s*({_EXPLICIT_FULL_DATE_PATTERN}(?:\s+[0-9:APMapm\. ]{{2,10}})?)",
            body_text,
            re.IGNORECASE,
        ):
            raw_start = m_date.group(1).strip()
            provenance["start_at_utc"] = "html.label.date"

    if not raw_start:
        hero_start, hero_end = _find_unambiguous_date_or_range(body_text[:2500])
        if hero_start:
            raw_start = hero_start
            raw_end = hero_end
            provenance["start_at_utc"] = "html.visible_date_range" if hero_end else "html.visible_date"
            if hero_end:
                provenance["end_at_utc"] = "html.visible_date_range"

    raw_deadline: str | None = None
    if m_dl := re.search(
        rf"(?:Registration\s+(?:Deadline|Closes)|Last\s+Date\s+to\s+Register)\s*[:\-]\s*({_EXPLICIT_FULL_DATE_PATTERN})",
        body_text,
        re.IGNORECASE,
    ):
        raw_deadline = m_dl.group(1).strip()
        provenance["registration_deadline_utc"] = "html.label.registration_deadline"

    raw_venue: str | None = None
    if m_venue := re.search(r"(?:Venue|Start\s+Point|Location)\s*[:\-]\s*([^\n|]{4,100})", visible_lines):
        raw_venue = m_venue.group(1).strip()
        provenance["venue_name"] = "html.label.venue"

    raw_city: str | None = default_city_hint
    if m_city := re.search(r"(?:City)\s*[:\-]\s*([A-Za-z ]{3,40})", visible_lines):
        raw_city = m_city.group(1).strip()
        provenance["city"] = "html.label.city"
    elif default_city_hint:
        provenance["city"] = "source_registry.city_scope"

    organizer_name: str | None = None
    if m_org := re.search(r"(?:Organi[sz]ed\s+by|Organi[sz]er)\s*[:\-]\s*([^\n|]{3,100})", visible_lines, re.I):
        organizer_name = m_org.group(1).strip()
        provenance["organizer"] = "html.label.organizer"

    reg_url: str | None = None
    for a_el in clean_tree.css("a[href]"):
        link_txt = a_el.text(strip=True).lower()
        href = (a_el.attributes.get("href") or "").strip()
        if any(w in link_txt for w in ("register now", "athlete registration", "book slot", "registration")) and href:
            candidate_reg = urljoin(page_url, href)
            if candidate_reg.startswith("https://"):
                reg_url = candidate_reg
                provenance["registration_url"] = "html.anchor.register"
                break

    # If page <title> still carries last year's 2026 label while body announces 2027 race dates, align edition year to scraped date
    if raw_start and "2027" in raw_start and "2026" in title:
        title = title.replace("2026", "2027")

    return [
        RawDiscoveredEvent(
            source_registry_id=source_registry_id,
            source_priority_tier=source_priority_tier,
            source_url=page_url,
            retrieval_method="html",
            content_hash=content_hash,
            etag=etag,
            last_modified=last_modified,
            raw_title=title,
            raw_description=desc,
            raw_start_date=raw_start,
            raw_end_date=raw_end,
            raw_registration_deadline=raw_deadline,
            raw_city=raw_city,
            raw_venue=raw_venue,
            primary_url=page_url,
            registration_url=reg_url,
            organizer_name=organizer_name,
            organizer_email=b_email,
            organizer_phone=b_phone,
            phone_permitted_whatsapp=wa_ok,
            sponsorship_snippets=sponsorships,
            field_provenance=provenance,
        )
    ]
