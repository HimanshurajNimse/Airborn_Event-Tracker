"""Connector 5 (Lowest Priority, Strict Whitelist Only): Playwright JS Page Renderer."""

from __future__ import annotations

from ..governance import IDENTIFYING_USER_AGENT, SourceConfig, is_safe_public_https_url, verify_source_governance


async def fetch_whitelisted_js_html(
    source: SourceConfig,
    url: str,
    whitelisted_source_ids: set[str],
) -> tuple[str | None, str | None]:
    """Render a JS-only page ONLY if the source is approved, enabled, AND explicitly whitelisted."""
    ok_gov, gov_err = verify_source_governance(source)
    if not ok_gov:
        return None, gov_err

    if source.discovery_method != "playwright_whitelisted" or source.id not in whitelisted_source_ids:
        return None, f"Source '{source.id}' is not on the Playwright JS render whitelist"

    ok_url, url_err = is_safe_public_https_url(url)
    if not ok_url:
        return None, url_err

    try:
        from playwright.async_api import async_playwright  # type: ignore[import-not-found]
    except ImportError:
        return None, "Playwright optional extra is not installed (run `uv sync --extra playwright`)"

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            context = await browser.new_context(user_agent=IDENTIFYING_USER_AGENT)
            page = await context.new_page()
            await page.goto(url, wait_until="networkidle", timeout=20_000)
            html = await page.content()
            return html, None
        finally:
            await browser.close()
