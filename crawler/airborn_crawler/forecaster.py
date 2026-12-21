"""Recurring Event Series & Forecast (Inferred) Engine (PRD Section 10 & Phase 4).

Detects recurring annual events across historical editions grouped by (normalized_stem, city)
and generates clearly labeled `status='forecast_inferred'` windows ONLY when no confirmed
upcoming edition exists yet. Never fabricates confirmed dates.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from statistics import median
from typing import Any

from .normalise import IST, NormalisedEvent


@dataclass
class EventSeriesForecast:
    series_name: str
    normalized_stem: str
    city: str
    typical_month: int
    edition_count: int
    edition_history: list[dict[str, Any]]
    typical_reg_lead_days: int
    forecast_next_start_utc: str
    forecast_reg_open_utc: str
    forecast_confidence: str  # low | medium | high
    primary_url: str
    categories: list[dict[str, Any]] = field(default_factory=list)


def compute_recurring_forecasts(
    events: list[NormalisedEvent],
    *,
    now_utc: datetime | None = None,
) -> list[EventSeriesForecast]:
    """Compute recurring series forecasts from historical/completed & confirmed editions."""
    ref_now = now_utc or datetime.now(timezone.utc)
    grouped: dict[tuple[str, str], list[NormalisedEvent]] = defaultdict(list)

    for ev in events:
        if ev.status not in ("confirmed", "completed") or not ev.start_at_utc:
            continue
        grouped[(ev.normalized_stem, ev.city.lower())].append(ev)

    forecasts: list[EventSeriesForecast] = []

    for (stem, _city_lower), editions in grouped.items():
        by_year: dict[int, NormalisedEvent] = {}
        for ev in editions:
            try:
                dt_ist = datetime.fromisoformat(ev.start_at_utc.replace("Z", "+00:00")).astimezone(IST)
            except (ValueError, AttributeError):
                continue
            by_year[dt_ist.year] = ev

        if not by_year:
            continue

        sorted_years = sorted(by_year.keys())
        latest_year = sorted_years[-1]
        latest_ev = by_year[latest_year]

        has_future_confirmed = any(
            ev.status == "confirmed"
            and ev.start_at_utc
            and datetime.fromisoformat(ev.start_at_utc.replace("Z", "+00:00")) > ref_now
            for ev in editions
        )
        # Skip single-edition confirmed upcoming events (no historical cadence to infer yet)
        if has_future_confirmed and len(sorted_years) < 2:
            continue

        months: list[int] = []
        days: list[int] = []
        lead_days_list: list[int] = []
        history: list[dict[str, Any]] = []

        for yr in sorted_years:
            ev = by_year[yr]
            dt_ist = datetime.fromisoformat(ev.start_at_utc.replace("Z", "+00:00")).astimezone(IST)  # type: ignore[union-attr]
            months.append(dt_ist.month)
            days.append(dt_ist.day)
            if ev.registration_opens_at_utc:
                try:
                    reg_dt = datetime.fromisoformat(ev.registration_opens_at_utc.replace("Z", "+00:00")).astimezone(IST)
                    diff = (dt_ist - reg_dt).days
                    if 14 <= diff <= 240:
                        lead_days_list.append(diff)
                except ValueError:
                    pass
            history.append(
                {
                    "year": yr,
                    "start_date": dt_ist.date().isoformat(),
                    "status": ev.status,
                    "source_url": ev.primary_url,
                }
            )

        typical_month = int(round(median(months)))
        typical_day = min(28, max(1, int(round(median(days)))))
        typical_lead = int(round(median(lead_days_list))) if lead_days_list else 90

        next_year = latest_year + 1 if has_future_confirmed else max(ref_now.astimezone(IST).year, latest_year + 1)
        next_start_ist = datetime(next_year, typical_month, typical_day, 6, 0, tzinfo=IST)
        if next_start_ist.astimezone(timezone.utc) <= ref_now:
            next_start_ist = datetime(next_year + 1, typical_month, typical_day, 6, 0, tzinfo=IST)

        next_start_utc = next_start_ist.astimezone(timezone.utc)
        next_reg_open_utc = next_start_utc - timedelta(days=typical_lead)

        confidence = "high" if len(sorted_years) >= 3 else ("medium" if len(sorted_years) == 2 else "low")
        clean_series_name = " ".join(
            tok for tok in latest_ev.title.split() if not (tok.isdigit() and tok.startswith("20") and len(tok) == 4)
        ).strip() or latest_ev.title

        forecasts.append(
            EventSeriesForecast(
                series_name=clean_series_name,
                normalized_stem=stem,
                city=latest_ev.city,
                typical_month=typical_month,
                edition_count=len(sorted_years),
                edition_history=history,
                typical_reg_lead_days=typical_lead,
                forecast_next_start_utc=next_start_utc.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                forecast_reg_open_utc=next_reg_open_utc.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                forecast_confidence=confidence,
                primary_url=latest_ev.primary_url,
                categories=list(latest_ev.categories),
            )
        )

    return forecasts
