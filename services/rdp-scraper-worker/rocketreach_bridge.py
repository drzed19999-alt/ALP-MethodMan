"""
ALP OutLaws — Zero-Touch RocketReach Bridge (Runs on Windows RDP)

Dynamically imports `rocketreach_scraper.py` from `C:\\Outlawz\\Scrapers\\rocketreach.co`
WITHOUT modifying any file in that repository (keeping `git pull` / `update.bat` 100% clean).

Features:
  - Live telemetry reader (`status.json`, masked `proxy.txt`, `output/` cache count)
  - Remote proxy configuration & 4-target reachability test (RocketReach + Google reCAPTCHA)
  - Non-blocking interactive `--login` watcher (auto-detects sign-in on RDP Chromium window)
  - 2-step Company Search preview (`COMPANY_JS`) so admins can select exact company in ALP UI
  - Full People & Company+Employees scraping with cooperative Stop-and-Save, auto-resume on
    human-check/login challenges, local `output/` preservation (`load_revealed()` free cache),
    and incremental per-page HTTPS sync to the ALP VPS panel.
"""

import base64
import contextlib
import importlib
import io
import json
import os
import random
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", str(text or ""))


class StreamLogCapture(io.TextIOBase):
    """Tees stdout lines from rocketreach_scraper (e.g. Unlocker backoff messages) to ALP live logs."""

    def __init__(self, real_stream, emit_log):
        self._real = real_stream
        self._emit = emit_log
        self._buf = ""

    def write(self, s):
        if self._real:
            try:
                self._real.write(s)
                self._real.flush()
            except Exception:
                pass
        self._buf += str(s or "")
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            clean = strip_ansi(line).rstrip("\r").strip()
            if clean:
                lvl = "warn" if ("grey" in clean.lower() or "stopped" in clean.lower() or "error" in clean.lower()) else "info"
                self._emit(clean, lvl)
        return len(s)

    def flush(self):
        if self._real:
            try:
                self._real.flush()
            except Exception:
                pass


def load_rr_module(scraper_dir: str):
    """Import `rocketreach_scraper` dynamically from `scraper_dir`."""
    p = Path(scraper_dir).resolve()
    script = p / "rocketreach_scraper.py"
    if not script.exists():
        raise FileNotFoundError(f"rocketreach_scraper.py not found in {p}")
    p_str = str(p)
    if p_str not in sys.path:
        sys.path.insert(0, p_str)
    mod = importlib.import_module("rocketreach_scraper")
    return mod


def mask_proxy_display(proxy_file: Path):
    """Return `(mode, safe_display)` without exposing proxy credentials."""
    if not proxy_file.exists():
        return "system", "Windows Default"
    raw = proxy_file.read_text(encoding="utf-8-sig").strip()
    if not raw:
        return "system", "Windows Default"
    if raw.lower() == "direct":
        return "direct", "Direct (No Proxy)"
    scheme, _, rest = raw.rpartition("://")
    parts = rest.split(":")
    if len(parts) == 4:
        return "custom", f"{parts[0]}:***@{parts[2]}:{parts[3]}"
    if len(parts) == 2:
        return "custom", f"{parts[0]}:{parts[1]}"
    return "invalid", "Invalid proxy.txt format"


def get_telemetry(scraper_dir: str) -> dict:
    p = Path(scraper_dir)
    exists = (p / "rocketreach_scraper.py").exists()
    status = {}
    status_file = p / "status.json"
    if status_file.exists():
        try:
            data = json.loads(status_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                status = data
        except Exception:
            pass

    proxy_mode, proxy_display = mask_proxy_display(p / "proxy.txt")
    output_dir = p / "output"
    cached_outputs = len(list(output_dir.glob("*.json"))) if output_dir.exists() else 0

    return {
        "scraperReady": exists,
        "rocketreach": {
            "signed_in": status.get("signed_in"),
            "proxy_mode": proxy_mode,
            "proxy_display": proxy_display,
            "last_keyword": status.get("last_keyword", ""),
            "last_count": status.get("last_count", 0),
            "last_time": status.get("last_time", ""),
            "cached_outputs": cached_outputs,
        },
    }


def wait_interruptible(page, seconds: float, stop_event):
    """Sleep in 250ms slices on the Playwright page so `stop_event` cancels promptly."""
    end_at = time.time() + max(0.0, float(seconds))
    while time.time() < end_at:
        if stop_event and stop_event.is_set():
            return False
        slice_ms = int(min(0.25, max(0.05, end_at - time.time())) * 1000)
        page.wait_for_timeout(slice_ms)
    return True


def _drain_input_queue(input_queue):
    """Clear any stale remote-browser inputs before entering an interactive wait."""
    if not input_queue:
        return
    while True:
        try:
            input_queue.get_nowait()
        except Exception:
            break


def _pump_remote_browser(page, input_queue, emit_frame, last_shot_at: float) -> float:
    """Apply queued mouse/keyboard actions from the ALP Panel and emit periodic JPEG frames."""
    had_input = False
    if input_queue:
        while True:
            try:
                act = input_queue.get_nowait()
            except Exception:
                break
            if not isinstance(act, dict):
                continue
            had_input = True
            kind = act.get("type")
            try:
                if kind == "click":
                    page.mouse.click(float(act.get("x", 0)), float(act.get("y", 0)))
                elif kind == "insert_text":
                    txt = str(act.get("text") or "")
                    if txt:
                        page.keyboard.insert_text(txt)
                elif kind == "key":
                    key = str(act.get("key") or "Enter")
                    page.keyboard.press(key)
                elif kind == "wheel":
                    page.mouse.wheel(0, float(act.get("deltaY", 0)))
                elif kind == "reload":
                    page.reload(wait_until="domcontentloaded", timeout=30_000)
            except Exception:
                pass

    now = time.time()
    if emit_frame and (had_input or (now - last_shot_at) >= 0.75):
        if had_input:
            try:
                page.wait_for_timeout(120)
            except Exception:
                pass
        try:
            raw = page.screenshot(type="jpeg", quality=52)
            b64 = base64.b64encode(raw).decode("ascii")
            emit_frame({
                "image": b64,
                "url": page.url,
                "width": 1440,
                "height": 900,
                "ts": int(time.time() * 1000),
            })
            return time.time()
        except Exception:
            pass
    return last_shot_at


def wait_until_signed_in_or_solved(
    rr, page, stop_event, emit_log, emit_challenge, kind="challenge", timeout_sec=600,
    emit_frame=None, input_queue=None
):
    """
    Non-blocking replacement for `ask()` / `wait_for_login()` when RocketReach presents
    a Cloudflare challenge or login wall, streaming live interactive frames to ALP Panel.
    """
    msg = (
        "Sign in to RocketReach in the In-Panel Browser (or on your RDP screen). The worker will continue automatically."
        if kind == "login"
        else "RocketReach requested a human verification check. Complete it in the In-Panel Browser to auto-resume."
    )
    _drain_input_queue(input_queue)
    emit_challenge(True, kind, msg)
    deadline = time.time() + timeout_sec
    last_shot_at = 0.0
    try:
        while time.time() < deadline:
            if stop_event and stop_event.is_set():
                raise rr.ScrapeStop("Stopped by operator.")
            last_shot_at = _pump_remote_browser(page, input_queue, emit_frame, last_shot_at)
            page.wait_for_timeout(200)
            where = urlparse(page.url)
            host = where.hostname or ""
            if host.endswith("rocketreach.co") and not where.path.startswith(("/login", "/signup", "/complete")):
                try:
                    st = page.evaluate(rr.STATE_JS)
                    if st not in ("login", "challenge", None):
                        emit_log("✓ Browser verification / sign-in confirmed on RDP!", "ok")
                        return st
                    # On dashboard/account pages after login, STATE_JS may return None (no search cards yet)
                    if kind == "login" and st is None and where.path not in ("/", ""):
                        return "authenticated"
                except Exception:
                    if page.is_closed():
                        raise rr.ScrapeStop("The Chromium window on the RDP was closed.")
        raise rr.ScrapeStop("Timed out waiting for sign-in / human check on the RDP browser.")
    finally:
        emit_challenge(False, kind, "")


def open_results_bridged(
    rr, page, url, stem, stop_event, emit_log, emit_challenge, emit_frame=None, input_queue=None
):
    """Non-interactive port of `rr.open_results()` that alerts ALP UI instead of blocking on `input()`."""
    def _load():
        page.goto(url, wait_until="domcontentloaded", timeout=60_000)
        return rr.page_state(page)

    state = _load()
    if state == "challenge":
        wait_until_signed_in_or_solved(
            rr, page, stop_event, emit_log, emit_challenge, kind="challenge", timeout_sec=420,
            emit_frame=emit_frame, input_queue=input_queue
        )
        state = rr.page_state(page)

    if state == "login":
        emit_log("⚠ RocketReach session is signed out — waiting for sign-in via In-Panel Browser / RDP…", "warn")
        wait_until_signed_in_or_solved(
            rr, page, stop_event, emit_log, emit_challenge, kind="login", timeout_sec=600,
            emit_frame=emit_frame, input_queue=input_queue
        )
        state = _load()

    if state == "login":
        rr.remember(signed_in=False)
        raise rr.ScrapeStop("Not signed in to RocketReach. Click 'Sign In to RocketReach (In-Panel)' first.")

    if state not in ("results", "empty"):
        rr.OUTPUT_DIR.mkdir(exist_ok=True)
        shot = rr.OUTPUT_DIR / f"{stem}_problem.png"
        try:
            page.screenshot(path=str(shot))
        except Exception:
            pass
        raise rr.ScrapeStop(f"RocketReach page did not load ({state}). Screenshot saved on RDP: {shot}")

    rr.remember(signed_in=True)
    page.wait_for_timeout(1500)
    return state == "results"


def run_login_flow(scraper_dir: str, stop_event, emit_log, emit_challenge, emit_step, emit_frame=None, input_queue=None):
    """Open Chromium on the RDP desktop at `rocketreach.co/login` and stream it into ALP Panel."""
    rr = load_rr_module(scraper_dir)
    from playwright.sync_api import sync_playwright

    emit_step("browser", "Launch Chromium on RDP", "running")
    emit_log("── Opening Chromium with persistent profile & streaming to ALP Panel ──", "cmd")

    with sync_playwright() as pw:
        ctx = rr.open_browser(pw, None)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto(f"{rr.BASE}/login", wait_until="domcontentloaded", timeout=60_000)
            emit_step("browser", "Chromium streaming to panel", "done")

            emit_step("auth", "Wait for RocketReach sign-in", "running")
            # Check if already logged in (RocketReach redirects /login -> /person or /dashboard)
            page.wait_for_timeout(1500)
            where = urlparse(page.url)
            if where.path.startswith(("/login", "/signup")):
                wait_until_signed_in_or_solved(
                    rr, page, stop_event, emit_log, emit_challenge, kind="login", timeout_sec=600,
                    emit_frame=emit_frame, input_queue=input_queue
                )

            emit_log("Verifying RocketReach search session…", "info")
            page.goto(rr.search_url("person", "manager", 10), wait_until="domcontentloaded", timeout=60_000)
            state = rr.page_state(page)
            if state == "challenge":
                wait_until_signed_in_or_solved(
                    rr, page, stop_event, emit_log, emit_challenge, kind="challenge", timeout_sec=300,
                    emit_frame=emit_frame, input_queue=input_queue
                )
                state = rr.page_state(page)

            if state in ("results", "empty"):
                rr.remember(signed_in=True)
                emit_step("auth", "Signed in & verified", "done")
                emit_log("✓ RocketReach account is signed in and session cookies are saved!", "ok")
                return {"ok": True, "signed_in": True}
            elif state == "login":
                rr.remember(signed_in=False)
                emit_step("auth", "Still signed out", "error")
                raise RuntimeError("RocketReach still shows signed out. Please try signing in again.")
            else:
                emit_step("auth", f"Session state: {state}", "warn")
                emit_log(f"⚠ Could not verify results page ({state}), but browser profile was saved.", "warn")
                return {"ok": True, "signed_in": rr.load_status().get("signed_in")}
        finally:
            ctx.close()


def run_proxy_flow(scraper_dir: str, action: str, proxy_value: str, emit_log, emit_step):
    """Update `proxy.txt` and run RocketReach + Google reCAPTCHA reachability diagnostics."""
    rr = load_rr_module(scraper_dir)
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import sync_playwright

    emit_step("config", f"Proxy action: {action}", "running")
    if action == "clear":
        rr.PROXY_FILE.unlink(missing_ok=True)
        emit_log("✓ Cleared proxy.txt — browser will use Windows system proxy settings.", "ok")
    elif action == "direct":
        rr.PROXY_FILE.write_text("direct", encoding="utf-8")
        emit_log("✓ Saved 'direct' — browser will connect directly without any proxy.", "ok")
    elif action == "set":
        if not proxy_value:
            raise ValueError("Proxy string cannot be empty (expected USER:PASS:HOST:PORT or HOST:PORT).")
        parsed = rr.parse_proxy(proxy_value)
        rr.PROXY_FILE.write_text(proxy_value.strip(), encoding="utf-8")
        emit_log(f"✓ Saved proxy server: {parsed['server']}", "ok")
    emit_step("config", "Proxy configuration updated", "done")

    proxy = rr.load_proxy()
    if proxy is None:
        emit_log("ℹ Windows system proxy mode active (select Direct or set a custom proxy to run Playwright network probe).", "info")
        return get_telemetry(scraper_dir)

    emit_step("probe", "Test RocketReach & reCAPTCHA endpoints", "running")
    blocked = []
    with sync_playwright() as pw:
        web = pw.request.new_context(proxy=None if proxy == "direct" else proxy)
        try:
            for name, url in rr.CHECKS:
                started = time.time()
                try:
                    try:
                        status = web.get(url, timeout=15_000).status
                    except PlaywrightError as e:
                        if "ECONNRESET" not in str(e):
                            raise
                        status = web.get(url, timeout=15_000, max_retries=3).status
                    took = time.time() - started
                    good = status < 400 or (status == 403 and "RocketReach" in name)
                    lvl = "ok" if good else "error"
                    mark = "✓" if good else "✗"
                    emit_log(f"{mark} {name:<18} HTTP {status} ({took:.1f}s)", lvl)
                except PlaywrightError as e:
                    good = False
                    reason = "timeout (15s)" if "imeout" in str(e) else ("proxy auth rejected (407)" if "407" in str(e) else "blocked or refused")
                    emit_log(f"✗ {name:<18} {reason}", "error")
                if not good:
                    blocked.append(name)
        finally:
            web.dispose()

    if blocked:
        emit_step("probe", f"Failed: {', '.join(blocked)}", "error")
        emit_log(f"⚠ Unreachable targets: {', '.join(blocked)}. Try another proxy or 'Direct'.", "warn")
    else:
        emit_step("probe", "All 4 endpoints reachable", "done")
        emit_log("✓ RocketReach and Google reCAPTCHA are fully reachable from the RDP!", "ok")

    return get_telemetry(scraper_dir)


def preview_companies(scraper_dir: str, query: str, stop_event, emit_log, emit_challenge, emit_frame=None, input_queue=None):
    """Fetch matching company cards on RocketReach so the user can choose the exact company in ALP UI."""
    rr = load_rr_module(scraper_dir)
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        ctx = rr.open_browser(pw, None)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            has_results = open_results_bridged(
                rr, page, rr.search_url("company", query, 10), "company_preview",
                stop_event, emit_log, emit_challenge, emit_frame=emit_frame, input_queue=input_queue
            )
            if not has_results:
                return []
            cards = page.locator(rr.COMPANY_CARD)
            count = cards.count()
            found = []
            for i in range(count):
                c = cards.nth(i).evaluate(rr.COMPANY_JS)
                found.append({
                    "pick": i + 1,
                    "name": c.get("name") or "",
                    "category": c.get("category") or "",
                    "website": c.get("website") or "",
                    "location": c.get("location") or "",
                    "employees": c.get("employees") or "",
                    "revenue": c.get("revenue") or "",
                    "profile_url": c.get("profile_url") or "",
                })
            return found
        finally:
            ctx.close()


def run_scrape_job(
    scraper_dir: str,
    mode: str,
    query: str,
    params: dict,
    stop_event,
    emit_log,
    emit_step,
    emit_challenge,
    sync_progress,
    emit_frame=None,
    input_queue=None,
):
    """
    Execute a full People or Company+Employees scrape run with live streaming,
    cooperative stop-and-save, local output deduplication, and cloud sync.
    """
    rr = load_rr_module(scraper_dir)
    from playwright.sync_api import sync_playwright

    raw_pages = str(params.get("pages", 3)).strip().lower()
    pages = rr.ALL_PAGES if raw_pages == "all" else max(1, int(raw_pages))
    page_size = int(params.get("pageSize", 50))
    if page_size not in (10, 25, 50):
        page_size = 50
    delay = max(3.0, float(params.get("delay", 3)))

    raw_unlock = str(params.get("unlock", 0)).strip().lower()
    unlock_limit = rr.UNLOCK_ALL if raw_unlock == "all" else max(0, int(raw_unlock))
    pick_index = max(1, int(params.get("pick") or 1))

    slug = re.sub(r"[^\w-]+", "_", query).strip("_") or "search"
    stem = f"{slug}_{time.strftime('%Y%m%d_%H%M%S')}"

    rows = []
    company = None
    pages_done = 0

    def compute_stats(unlocked_count=0):
        with_email = sum(1 for r in rows if r.get("emails"))
        with_phone = sum(1 for r in rows if r.get("phones"))
        return {
            "total_contacts": len(rows),
            "with_email": with_email,
            "with_phone": with_phone,
            "unlocked_count": unlocked_count,
            "pages_done": pages_done,
        }

    emit_step("init", "Open Chromium & RocketReach session", "running")
    emit_log(f"── Starting RocketReach {mode.upper()} scrape for '{query}' ──", "cmd")
    emit_log(
        f"Config: pages={'all' if pages >= rr.ALL_PAGES else pages} · page_size={page_size} · "
        f"unlock={'all' if unlock_limit >= rr.UNLOCK_ALL else unlock_limit} · delay={delay}s",
        "info",
    )

    real_stdout = sys.stdout
    capture = StreamLogCapture(real_stdout, emit_log)

    with contextlib.redirect_stdout(capture):
        with sync_playwright() as pw:
            ctx = rr.open_browser(pw, None)
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                emit_step("init", "Browser session ready", "done")

                if mode == "company":
                    emit_step("company", f"Locate company '{query}' (#{pick_index})", "running")
                    if not open_results_bridged(
                        rr, page, rr.search_url("company", query, 10), stem,
                        stop_event, emit_log, emit_challenge, emit_frame=emit_frame, input_queue=input_queue
                    ):
                        emit_step("company", "No matching companies", "warn")
                        emit_log(f"⚠ No company results found for '{query}'.", "warn")
                        return {"company": None, "contacts": [], "stats": compute_stats(0), "summary": "No companies found"}

                    cards = page.locator(rr.COMPANY_CARD)
                    total_cards = cards.count()
                    if total_cards == 0:
                        raise rr.ScrapeStop(f"No company cards found for '{query}'.")
                    if pick_index > total_cards:
                        emit_log(f"⚠ Requested pick #{pick_index}, only {total_cards} found — using #1.", "warn")
                        pick_index = 1

                    card = cards.nth(pick_index - 1)
                    company = rr.read_company(card)
                    rr.save(rows, stem, company)
                    sync_progress(company, rows, compute_stats(0))
                    emit_log(
                        f"✓ Company saved: {company.get('name')} "
                        f"({company.get('website') or 'no website'} · {company.get('employees') or 'size n/a'})",
                        "ok",
                    )
                    emit_step("company", f"Company: {company.get('name')}", "done")

                    people_url = rr.employees_search(page, card, company)
                    effective_keyword = company.get("name") or query
                else:
                    people_url = rr.search_url("person", query, page_size)
                    effective_keyword = query

                # Collect people pages
                emit_step("people", "Scrape contacts & pages", "running")
                seen = set()
                revealed = rr.load_revealed()
                unlocker = rr.Unlocker(unlock_limit)
                page.on("response", unlocker.note)

                for page_no in range(1, pages + 1):
                    if stop_event and stop_event.is_set():
                        emit_log("⚠ Stop requested — saving all collected pages…", "warn")
                        break

                    page_url = rr.at_page(people_url, page_no, page_size)
                    total_lbl = "" if pages >= rr.ALL_PAGES else f" of {pages}"
                    emit_log(f"── Page {page_no}{total_lbl} ──", "cmd")

                    if not open_results_bridged(
                        rr, page, page_url, stem, stop_event, emit_log, emit_challenge,
                        emit_frame=emit_frame, input_queue=input_queue
                    ):
                        emit_log(f"Page {page_no}: no more results.", "info")
                        break

                    before = len(rows)
                    copied = 0
                    started_page = time.time()

                    ids = page.locator("[data-profile-card-id]").evaluate_all(
                        "cards => cards.map(c => c.getAttribute('data-profile-card-id'))"
                    )

                    for person_id in ids:
                        if stop_event and stop_event.is_set():
                            emit_log("⚠ Stop requested mid-page — preserving unlocked & read contacts…", "warn")
                            break
                        if not person_id or person_id in seen:
                            continue
                        if person_id in revealed:
                            seen.add(person_id)
                            rows.append({**revealed[person_id], "keyword": effective_keyword, "page": page_no})
                            copied += 1
                            continue

                        card = page.locator(f'[data-profile-card-id="{person_id}"]').first
                        result = unlocker.unlock(page, card)
                        while result == "limited":
                            rr.save(rows, stem, company)
                            sync_progress(company, rows, compute_stats(unlocker.unlocked))
                            if stop_event and stop_event.is_set():
                                break
                            if not unlocker.wait(page):
                                break
                            open_results_bridged(
                                rr, page, page_url, stem, stop_event, emit_log, emit_challenge,
                                emit_frame=emit_frame, input_queue=input_queue
                            )
                            result = unlocker.unlock(page, card)

                        if result == "limited" or (stop_event and stop_event.is_set()):
                            break

                        row = rr.read_person(card) if card.count() else None
                        if not row:
                            continue

                        seen.add(person_id)
                        row.update(keyword=effective_keyword, page=page_no)
                        rows.append(row)

                        contact_bits = (row.get("emails") or []) + (row.get("phones") or [])
                        contact_tag = f" → {', '.join(contact_bits[:2])}" if contact_bits else " (locked teaser)"
                        emit_log(
                            f"  [{len(rows)}] {row.get('name')} · {row.get('title') or row.get('past_title') or ''} @ {row.get('company') or ''}{contact_tag}",
                            "ok" if contact_bits else "info",
                        )

                        if result == "unlocked":
                            # Paid contact: immediately persist locally and sync to VPS DB
                            rr.save(rows, stem, company)
                            sync_progress(company, rows, compute_stats(unlocker.unlocked))

                        if unlocker.stopped:
                            break

                    pages_done = page_no
                    rr.save(rows, stem, company)
                    sync_progress(company, rows, compute_stats(unlocker.unlocked))

                    if stop_event and stop_event.is_set():
                        break
                    if unlocker.stopped:
                        emit_log("⚠ Unlocking rate-limit stopped this run early; all collected contacts are saved.", "warn")
                        break
                    if len(rows) == before:
                        emit_log("End of results (or plan page limit reached).", "info")
                        break

                    newly_read = len(rows) - before - copied
                    if copied:
                        emit_log(f"  ↺ {copied} previously unlocked contacts reused for free from local cache.", "info")
                    elapsed = max(0.1, time.time() - started_page)
                    rate = f" ({newly_read / elapsed * 60:.0f}/min)" if newly_read else ""
                    emit_log(f"✓ Page {page_no} saved: +{newly_read} new{rate} · Total: {len(rows)} contacts", "ok")

                    if page_no < pages:
                        gap = delay if newly_read else 1.0
                        wait_sec = gap + random.uniform(0, gap / 2.0)
                        if not wait_interruptible(page, wait_sec, stop_event):
                            break

                # Final local save & status update
                if rows or company:
                    rr.save(rows, stem, company)
                    rr.remember(
                        signed_in=True,
                        last_keyword=query,
                        last_count=len(rows),
                        last_time=time.strftime("%d %b %H:%M"),
                    )

                final_stats = compute_stats(unlocker.unlocked)
                sync_progress(company, rows, final_stats)
                emit_step("people", f"Saved {len(rows)} contacts", "done")

                stopped_note = " (stopped early by operator)" if (stop_event and stop_event.is_set()) else ""
                summary = (
                    f"Saved {len(rows)} contacts ({final_stats['with_email']} email, "
                    f"{final_stats['with_phone']} phone, {unlocker.unlocked} unlocked){stopped_note}"
                )
                emit_log(f"✓ {summary}", "ok")
                return {
                    "company": company,
                    "contacts": rows,
                    "stats": final_stats,
                    "summary": summary,
                }
            finally:
                ctx.close()
