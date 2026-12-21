from datetime import datetime, timezone

from airborn_crawler.forecaster import compute_recurring_forecasts
from airborn_crawler.normalise import NormalisedEvent


def _make_edition(year: int, month: int, day: int, status: str = "completed") -> NormalisedEvent:
    return NormalisedEvent(
        external_key=f"nashik-monsoon-10k-{year}",
        source_registry_id="src_nashik_runners_club",
        source_priority_tier="high",
        source_url=f"https://nashikrunners.org/monsoon-{year}",
        retrieval_method="html",
        content_hash=f"sha256_{year}",
        etag=None,
        last_modified=None,
        title=f"Nashik Monsoon 10K {year}",
        normalized_stem="nashik monsoon 10k",
        description_extract=None,
        city="Nashik",
        venue_name="Gangapur Road",
        address=None,
        start_at_utc=f"{year}-{month:02d}-{day:02d}T00:30:00.000Z",
        end_at_utc=None,
        registration_opens_at_utc=f"{year}-04-15T04:30:00.000Z",
        registration_deadline_utc=None,
        primary_url=f"https://nashikrunners.org/monsoon-{year}",
        registration_url=None,
        categories=[{"category": "Running", "is_primary": True, "confidence": 92}],
        field_provenance={},
        organizer=None,
        opportunities=[],
        status=status,
    )


def test_recurring_forecaster_computes_high_confidence_window_from_3_editions():
    editions = [
        _make_edition(2024, 7, 21, status="completed"),
        _make_edition(2025, 7, 20, status="completed"),
        _make_edition(2026, 7, 19, status="completed"),
    ]
    ref_now = datetime(2026, 12, 21, 7, 0, tzinfo=timezone.utc)
    forecasts = compute_recurring_forecasts(editions, now_utc=ref_now)

    assert len(forecasts) == 1
    fc = forecasts[0]
    assert fc.city == "Nashik"
    assert fc.edition_count == 3
    assert fc.typical_month == 7
    assert fc.forecast_confidence == "high"
    assert fc.forecast_next_start_utc.startswith("2027-07-")
    assert 85 <= fc.typical_reg_lead_days <= 105
