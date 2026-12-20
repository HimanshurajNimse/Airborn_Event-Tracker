from __future__ import annotations

from datetime import datetime, timezone

import httpx
import pytest

from airborn_crawler.connectors import (
    extract_events_from_web_page,
    extract_html_event,
    extract_rss_events,
    extract_sitemap_event_urls,
)
from airborn_crawler.dedupe import deduplicate_events
from airborn_crawler.governance import PoliteCrawlerClient, SourceConfig
from airborn_crawler.normalise import (
    normalise_raw_event,
    parse_india_datetime_to_utc_iso,
    parse_india_datetime_with_precision,
)
from airborn_crawler.pipeline import _build_demo_fixture_crawl, run_discovery_crawl
from airborn_crawler.verifier_agent import verify_events_on_internet

CITIES = ["Nashik", "Mumbai", "Pune"]
CATEGORIES = [
    "Running",
    "Trail running",
    "Functional fitness",
    "Fitness",
    "Cycling",
    "Endurance",
    "Community",
    "Other",
]


def test_india_dmy_and_ist_date_normalisation():
    # 05/02/2027 in India DD/MM must parse to 5 Feb 2027 (06:00 IST -> 00:30 UTC), NOT May 2
    assert parse_india_datetime_to_utc_iso("05/02/2027") == "2027-02-05T00:30:00.000Z"
    # ISO-8601 with explicit +05:30 offset must preserve exact month/day/time
    assert parse_india_datetime_to_utc_iso("2027-03-14T05:30:00+05:30") == "2027-03-14T00:00:00.000Z"
    # Never fabricate on unknown/empty dates
    assert parse_india_datetime_to_utc_iso(None) is None
    assert parse_india_datetime_to_utc_iso("") is None


def test_sitemap_jsonld_html_and_strict_sponsorship_extraction():
    sitemap_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://nashikrunners.example.org/about</loc></url>
      <url><loc>https://nashikrunners.example.org/events/trimbak-trail-half-2027</loc></url>
    </urlset>"""
    urls = extract_sitemap_event_urls(sitemap_xml)
    assert urls == ["https://nashikrunners.example.org/events/trimbak-trail-half-2027"]

    # JSON-LD + open sponsorship callout + business & personal email mix
    jsonld_page = """
    <html>
      <head>
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "SportsEvent",
          "name": "3rd Annual Trimbak Trail Half Marathon 2027",
          "description": "21.1K Sahyadri ridge trail race near Nashik.",
          "startDate": "2027-02-28T06:00:00+05:30",
          "location": {
            "@type": "Place",
            "name": "Trimbakeshwar Foothills Basecamp",
            "address": {"@type": "PostalAddress", "addressLocality": "Nashik"}
          },
          "organizer": {
            "@type": "Organization",
            "name": "Nashik Trail Collective",
            "url": "https://nashikrunners.example.org"
          }
        }
        </script>
      </head>
      <body>
        <section>
          <p>Become a Sponsor: Inviting partners for Official Apparel Partner, Finisher Tee, and Hydration Sampling packages for 2027.</p>
          <p>Contact personal runner blog rahul.personal99@gmail.com or official desk partnerships@nashikrunners.example.org</p>
          <a href="https://wa.me/919822334455">WhatsApp Sponsorship Desk</a>
        </section>
        <footer><p>Copyright sponsor word in footer should not trigger false evidence.</p></footer>
      </body>
    </html>
    """
    items = extract_events_from_web_page(
        jsonld_page,
        page_url="https://nashikrunners.example.org/events/trimbak-trail-half-2027",
        source_registry_id="src_nashik_runners_club",
        source_priority_tier="high",
        content_hash="sha256_test_jsonld",
    )
    assert len(items) == 1
    ev = items[0]
    assert ev.retrieval_method == "json_ld"
    # Personal email ignored; business partnership email & official wa.me captured
    assert ev.organizer_email == "partnerships@nashikrunners.example.org"
    assert ev.organizer_phone == "+919822334455"
    assert ev.phone_permitted_whatsapp is True
    assert any(
        s["opportunity_type"] == "apparel_partner" and s["evidence_class"] == "confirmed_availability"
        for s in ev.sponsorship_snippets
    )

    norm = normalise_raw_event(ev, configured_cities=CITIES, configured_categories=CATEGORIES)
    assert norm is not None
    assert norm.city == "Nashik"
    assert norm.normalized_stem == "trimbak trail half marathon"
    assert norm.categories[0]["category"] == "Trail running"


def test_blocking_rapidfuzz_deduplication_and_venue_conflict():
    rss_xml_a = """<?xml version="1.0"?>
    <rss version="2.0">
      <channel>
        <title>Pune Endurance Club</title>
        <item>
          <title>Pune Sahyadri Gravel Cycling &amp; Duathlon 2027</title>
          <link>https://punetrailrunners.example.org/events/gravel-2027</link>
          <description>Date: 14/03/2027 | Venue: Balewadi Stadium Velodrome | City: Pune</description>
        </item>
      </channel>
    </rss>"""

    rss_xml_b = """<?xml version="1.0"?>
    <rss version="2.0">
      <channel>
        <title>Pune Endurance Club</title>
        <item>
          <title>2027 Pune Sahyadri Gravel Cycling and Duathlon Edition</title>
          <link>https://mhcycling.example.org/events/sahyadri-gravel-2027</link>
          <description>Date: 14/03/2027 | Venue: Mulshi Lake Dam Start Gate | City: Pune</description>
        </item>
      </channel>
    </rss>"""

    raw_a = extract_rss_events(
        rss_xml_a,
        source_registry_id="src_pune_running_clubs",
        source_priority_tier="high",
        feed_url="https://punetrailrunners.example.org/events.xml",
        content_hash="sha256_rss_a",
    )
    raw_b = extract_rss_events(
        rss_xml_b,
        source_registry_id="src_maharashtra_cycling",
        source_priority_tier="low",
        feed_url="https://mhcycling.example.org/rss.xml",
        content_hash="sha256_rss_b",
    )

    norm_list = [
        normalise_raw_event(r, configured_cities=CITIES, configured_categories=CATEGORIES)
        for r in [*raw_a, *raw_b]
    ]
    valid = [n for n in norm_list if n is not None]
    assert len(valid) == 2

    deduped = deduplicate_events(valid)
    assert len(deduped.canonical_events) == 1
    assert deduped.duplicates_merged == 1
    assert deduped.duplicate_rate == 0.5

    merged = deduped.canonical_events[0]
    assert merged.duplicate_count == 2
    assert merged.is_conflicting is True
    assert "venue_name" in merged.conflict_fields
    assert len(merged.conflict_fields["venue_name"]) == 2
    assert len(merged.additional_sources) == 1


@pytest.mark.asyncio
async def test_governance_robots_antibot_and_fault_tolerant_pipeline():
    async def mock_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/robots.txt"):
            return httpx.Response(200, text="User-agent: *\nDisallow: /members-only/\nCrawl-delay: 2\n")
        if "/members-only/" in url:
            return httpx.Response(200, text="<html><h1>Secret Event</h1></html>")
        if "/captcha-gate" in url:
            return httpx.Response(
                403,
                text="<html><title>Just a moment...</title><div class='cf-turnstile'>Verify you are human</div></html>",
            )
        if "/broken-feed" in url:
            return httpx.Response(503, text="Upstream unavailable")
        if "/mumbai-feed.xml" in url:
            if request.headers.get("If-None-Match") == '"v1-etag"':
                return httpx.Response(304)
            return httpx.Response(
                200,
                headers={"ETag": '"v1-etag"'},
                text="""<?xml version="1.0"?>
                <rss version="2.0"><channel><title>Mumbai Runners</title>
                  <item>
                    <title>Mumbai BKC Functional Fitness HYROX Throwdown 2027</title>
                    <link>https://mumbairoadrunners.example.org/events/bkc-hyrox-2027</link>
                    <description>Date: 18/04/2027 | Venue: MMRDA Grounds BKC | City: Mumbai</description>
                  </item>
                </channel></rss>""",
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(mock_handler)
    client = PoliteCrawlerClient(transport=transport, min_domain_delay_sec=2.0, max_retries=0)
    # Use instant async sleep in unit tests while verifying politeness logic executes
    async def fast_sleep(_sec: float) -> None:
        return None

    client.set_sleep_fn_for_testing(fast_sleep)

    candidate_src = SourceConfig(
        id="src_cand_bookmyshow",
        name="BookMyShow",
        base_url="https://in.bookmyshow.com",
        url_pattern="https://in.bookmyshow.com/*",
        discovery_method="html",
        permission_status="candidate_only",
        is_enabled=False,
    )
    gov_block = await client.fetch_url(candidate_src, "https://in.bookmyshow.com/explore/sports")
    assert gov_block.status == "blocked_governance"

    approved_src = SourceConfig(
        id="src_mumbai_road_runners",
        name="Mumbai Runners",
        base_url="https://mumbairoadrunners.example.org",
        url_pattern="https://mumbairoadrunners.example.org/*",
        discovery_method="rss",
        permission_status="approved",
        is_enabled=True,
        cities=["Mumbai"],
    )

    # SSRF rejected
    ssrf_block = await client.fetch_url(approved_src, "https://127.0.0.1/mumbai-feed.xml")
    assert ssrf_block.status == "blocked_ssrf"

    # robots.txt respected
    robots_block = await client.fetch_url(
        approved_src, "https://mumbairoadrunners.example.org/members-only/race"
    )
    assert robots_block.status == "blocked_robots"

    # Anti-bot / challenge stopped immediately without bypass
    challenge_stop = await client.fetch_url(
        approved_src, "https://mumbairoadrunners.example.org/captcha-gate"
    )
    assert challenge_stop.status == "challenge_stopped"

    # Fault-tolerant pipeline: 1 failing source + 1 healthy source -> run completes with partial errors + 1 event
    failing_src = SourceConfig(
        id="src_afi_calendar",
        name="Failing Feed",
        base_url="https://mumbairoadrunners.example.org",
        url_pattern="https://mumbairoadrunners.example.org/*",
        discovery_method="html",
        permission_status="approved",
        is_enabled=True,
        cities=["Mumbai"],
    )

    pipeline_out = await run_discovery_crawl(
        [
            (failing_src, ["https://mumbairoadrunners.example.org/broken-feed"]),
            (approved_src, ["https://mumbairoadrunners.example.org/mumbai-feed.xml"]),
        ],
        client=client,
    )
    assert len(pipeline_out.source_errors) == 1
    assert pipeline_out.source_errors[0]["source_registry_id"] == "src_afi_calendar"
    assert len(pipeline_out.payload["events"]) == 1
    assert pipeline_out.payload["events"][0]["city"] == "Mumbai"
    assert pipeline_out.payload["events"][0]["categories"][0]["category"] == "Functional fitness"

    # Second fetch of same URL uses ETag conditional request and receives 304 Not Modified
    cond_res = await client.fetch_url(approved_src, "https://mumbairoadrunners.example.org/mumbai-feed.xml")
    assert cond_res.status == "not_modified"

    # Demo fixture runner produces 2 normalised Nashik & Mumbai events ready for signed /ingest
    demo_client, demo_sources = _build_demo_fixture_crawl()
    demo_out = await run_discovery_crawl(demo_sources, client=demo_client)
    assert len(demo_out.payload["events"]) == 2
    assert {e["city"] for e in demo_out.payload["events"]} == {"Nashik", "Mumbai"}


def test_never_assume_partial_tbc_or_script_dates_and_scrape_official_html():
    # Partial, relative, distance-ratio, or TBC/audit dates must NEVER assume a date
    for ambiguous in [
        "February 2027",
        "14 Feb",
        "Sunday",
        "2027",
        "in 2 weeks",
        "5/10/21",
        "TBC — Last checked 6 Oct 2026",
        "Date to be announced",
        "Next edition date not announced. Last edition 8 March 2026.",
    ]:
        assert parse_india_datetime_to_utc_iso(ambiguous) is None, f"Should not assume date for: {ambiguous}"

    # Spaced ordinal official Indian date ("17 th January 2027") parses day/month/year with explicit_time=False
    utc_iso, has_time = parse_india_datetime_with_precision("17 th January 2027")
    assert utc_iso == "2027-01-17T00:30:00.000Z"
    assert has_time is False

    # Official Next.js page with embedded __NEXT_DATA__ createdAt timestamps must NOT leak script timestamps
    official_tmm_like_html = """
    <html>
      <head>
        <title>Welcome to Tata Mumbai Marathon.</title>
        <script id="__NEXT_DATA__" type="application/json">
          {"props":{"createdAt":"2026-10-08T06:35:22.123Z","updatedAt":"2026-12-09T06:39:52.985Z"}}
        </script>
      </head>
      <body>
        <header>Tata Mumbai Marathon | 17 th January 2027</header>
        <footer>Copyright 2026 © Tata Mumbai Marathon</footer>
      </body>
    </html>
    """
    tmm_raw = extract_html_event(
        official_tmm_like_html,
        page_url="https://tatamumbaimarathon.procam.in/",
        source_registry_id="src_procam_tata_mumbai",
        source_priority_tier="high",
        content_hash="sha256_tmm",
        default_city_hint="Mumbai",
    )
    assert len(tmm_raw) == 1
    assert tmm_raw[0].raw_title == "Tata Mumbai Marathon"
    assert tmm_raw[0].raw_start_date == "17 th January 2027"

    # Multi-city flipcard HTML extracts exact official chapter dates from registration slug + span
    flipcard_html = """
    <html><body><ul>
      <li class="chhatrapati flipcard">
        <div class="flipcard-front"><img src="css/assets/images/pune.png" /></div>
        <div class="flipcard-back">
          <span>14th February 2027</span>
          <a href="https://registration.eventforce.ai/event/45/lokmat-mahamarathon-season-10-pune">Register Now</a>
        </div>
      </li>
      <li class="mumbai flipcard">
        <div class="flipcard-front"><img src="css/assets/images/nasik.png" /></div>
        <div class="flipcard-back">
          <span>28th February 2027</span>
          <a href="https://registration.eventforce.ai/event/47/lokmat-mahamarathon-season-10-nashik">Register Now</a>
        </div>
      </li>
    </ul></body></html>
    """
    flips = extract_html_event(
        flipcard_html,
        page_url="https://www.mahamarathon.com/",
        source_registry_id="src_lokmat_mahamarathon",
        source_priority_tier="high",
        content_hash="sha256_flips",
    )
    by_city = {e.raw_city: e.raw_start_date for e in flips}
    assert by_city["Pune"] == "14th February 2027"
    assert by_city["Nashik"] == "28th February 2027"

    # Directory card marked TBC with "Last checked 6 Oct 2026" must keep raw_start_date = None
    tbc_directory_html = """
    <html><body><ul>
      <li>
        <span>TBC</span>
        <h3>NDA Marathon and Half Marathon (opens in a new tab)</h3>
        <p>Pune, Maharashtra · Next edition date not announced · Date to be announced · Last checked 6 Oct 2026</p>
        <a href="https://racemart.in/events/nda-marathon">Official site</a>
      </li>
    </ul></body></html>
    """
    tbc_items = extract_html_event(
        tbc_directory_html,
        page_url="https://punerunners.com/races/",
        source_registry_id="src_pune_runners_races",
        source_priority_tier="high",
        content_hash="sha256_tbc",
        default_city_hint="Pune",
    )
    assert len(tbc_items) == 1
    assert tbc_items[0].raw_title == "NDA Marathon and Half Marathon"
    assert tbc_items[0].raw_start_date is None
    assert tbc_items[0].field_provenance["start_at_utc"] == "not_announced_on_source"


@pytest.mark.asyncio
async def test_internet_verifier_agent_marks_2026_past_completed_and_cross_verifies_official_dates():
    async def verifier_mock(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/robots.txt"):
            return httpx.Response(200, text="User-agent: *\nAllow: /\n")
        if "official-trimbak.org/race" in url:
            return httpx.Response(
                200,
                text="<html><body><h1>The Trimbak Ultra</h1><p>27-28 NOVEMBER 2027 • TRIMBAK, NASHIK</p></body></html>",
            )
        if "official-burj.org/burj100" in url:
            return httpx.Response(
                200,
                text="<html><body><h1>BURJ 100 Mountain Trail Run</h1><p>22–24 JANUARY 2027 • PUNE</p></body></html>",
            )
        return httpx.Response(404)

    client = PoliteCrawlerClient(transport=httpx.MockTransport(verifier_mock), min_domain_delay_sec=0.0)

    async def fast_sleep(_s: float) -> None:
        return None

    client.set_sleep_fn_for_testing(fast_sleep)

    from airborn_crawler.connectors.models import RawDiscoveredEvent

    past_2026 = normalise_raw_event(
        RawDiscoveredEvent(
            source_registry_id="src_nashik_mvp_marathon",
            source_priority_tier="high",
            source_url="https://official-mvp.org/",
            retrieval_method="html",
            content_hash="h_past",
            raw_title="Nashik MVP Marathon 2026",
            raw_start_date="7 January 2026",
            raw_city="Nashik",
            primary_url="https://official-mvp.org/",
        ),
        configured_cities=CITIES,
        configured_categories=CATEGORIES,
    )
    tbc_now_announced = normalise_raw_event(
        RawDiscoveredEvent(
            source_registry_id="src_pune_runners_races",
            source_priority_tier="high",
            source_url="https://calendar-source.org/races/",
            retrieval_method="html",
            content_hash="h_tbc",
            raw_title="The Trimbak Ultra",
            raw_start_date=None,
            raw_city="Nashik",
            primary_url="https://official-trimbak.org/race",
        ),
        configured_cities=CITIES,
        configured_categories=CATEGORIES,
    )
    matching_range = normalise_raw_event(
        RawDiscoveredEvent(
            source_registry_id="src_pune_runners_club",
            source_priority_tier="high",
            source_url="https://calendar-source.org/",
            retrieval_method="html",
            content_hash="h_burj",
            raw_title="BURJ 100 Mountain Trail Run",
            raw_start_date="22 Jan 2027",
            raw_city="Pune",
            primary_url="https://official-burj.org/burj100",
        ),
        configured_cities=CITIES,
        configured_categories=CATEGORIES,
    )

    assert past_2026 is not None and tbc_now_announced is not None and matching_range is not None
    events = [past_2026, tbc_now_announced, matching_range]

    ref_now = datetime(2026, 12, 20, 8, 0, tzinfo=timezone.utc)
    report = await verify_events_on_internet(events, client=client, now_utc=ref_now)

    assert report.checked_count == 3
    assert report.marked_completed_past_count == 1
    assert past_2026.status == "completed"

    assert tbc_now_announced.start_at_utc == "2027-11-27T00:30:00.000Z"
    assert tbc_now_announced.verification_status == "verified"
    assert tbc_now_announced.status == "confirmed"

    assert matching_range.verification_status == "verified"
    assert "verified_match" in matching_range.field_provenance["internet_verification"]


@pytest.mark.asyncio
async def test_stateless_conditional_cache_seeding_and_quota_preflight_filtering():
    from airborn_crawler.pipeline import filter_sources_for_quota_gate
    import hashlib

    feed_url = "https://pune-club.example.org/calendar"
    html_body = "<html><body><h1>Pune Hill Half Marathon 2027</h1><p>14 February 2027 • Pune</p></body></html>"
    known_digest = f"sha256_{hashlib.sha256(html_body.encode('utf-8')).hexdigest()[:24]}"

    seen_if_none_match: list[str | None] = []

    async def cached_mock(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/robots.txt"):
            return httpx.Response(200, text="User-agent: *\nAllow: /\n")
        seen_if_none_match.append(request.headers.get("If-None-Match"))
        return httpx.Response(200, text=html_body, headers={"ETag": '"v1-pune"'})

    client = PoliteCrawlerClient(transport=httpx.MockTransport(cached_mock), min_domain_delay_sec=2.0)

    async def instant_sleep(_s: float) -> None:
        return None

    client.set_sleep_fn_for_testing(instant_sleep)

    # Pre-seed conditional HTTP cache from Worker preflight (simulating stateless GitHub Actions runner)
    seeded = client.seed_conditional_cache(
        [{"url": feed_url, "etag": '"v1-pune"', "last_modified": None, "content_hash": known_digest}]
    )
    assert seeded == 1

    high_src = SourceConfig(
        id="src_pune_high",
        name="Pune High",
        base_url="https://pune-club.example.org",
        url_pattern="https://pune-club.example.org/*",
        discovery_method="html",
        permission_status="approved",
        is_enabled=True,
        priority_tier="high",
        cities=["Pune"],
    )
    low_src = SourceConfig(
        id="src_pune_low",
        name="Pune Low",
        base_url="https://pune-club.example.org",
        url_pattern="https://pune-club.example.org/*",
        discovery_method="html",
        permission_status="approved",
        is_enabled=True,
        priority_tier="low",
        cities=["Pune"],
    )

    # Quota preflight: 60-80% defers low priority; >80% stops all crawler fetches immediately
    filtered_defer, mode_defer = filter_sources_for_quota_gate(
        [(high_src, [feed_url]), (low_src, [feed_url])],
        {"allowed": True, "defer_low_priority_only": True},
    )
    assert mode_defer == "deferred_low_priority"
    assert [s.id for s, _ in filtered_defer] == ["src_pune_high"]

    filtered_stop, mode_stop = filter_sources_for_quota_gate(
        [(high_src, [feed_url]), (low_src, [feed_url])],
        {"allowed": False, "defer_low_priority_only": False},
    )
    assert mode_stop == "stopped_quota"
    assert filtered_stop == []

    # Pipeline crawl with seeded conditional cache skips unchanged hash -> 0 redundant events emitted
    out = await run_discovery_crawl(filtered_defer, client=client)
    assert seen_if_none_match == ['"v1-pune"']
    assert out.skipped_unchanged_urls == 1
    assert out.payload["events"] == []




