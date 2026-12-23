"""
ALP OutLaws — Windows RDP Scraper Worker Daemon

Connects outbound over WebSocket / Socket.IO (`/scraper-worker`) + HTTPS REST to the
ALP VPS Admin Panel so zero inbound firewall ports are needed on the Windows RDP.
"""

import json
import os
import platform
import queue
import socket
import sys
import threading
import time
import traceback
from pathlib import Path

import requests
import socketio

import rocketreach_bridge as bridge

HERE = Path(__file__).resolve().parent
CONFIG_FILE = HERE / "config.json"


def load_config() -> dict:
    cfg = {}
    if CONFIG_FILE.exists():
        try:
            cfg = json.loads(CONFIG_FILE.read_text(encoding="utf-8-sig"))
        except Exception as e:
            print(f"[!] Could not parse {CONFIG_FILE}: {e}")

    panel_url = (os.environ.get("ALP_PANEL_URL") or cfg.get("panel_url") or "").strip().rstrip("/")
    worker_token = (os.environ.get("ALP_WORKER_TOKEN") or cfg.get("worker_token") or "").strip()
    scraper_dir = (
        os.environ.get("ALP_SCRAPER_DIR")
        or cfg.get("scraper_dir")
        or r"C:\Outlawz\Scrapers\rocketreach.co"
    ).strip()

    if not panel_url or not worker_token:
        print("============================================================")
        print("  [$] OUTLAWS ALP — RDP Worker Missing Configuration")
        print("============================================================")
        print(f"  Expected config at: {CONFIG_FILE}")
        print("  Required keys: panel_url, worker_token, scraper_dir")
        sys.exit(2)

    return {
        "panel_url": panel_url,
        "worker_token": worker_token,
        "scraper_dir": scraper_dir,
    }


class AlpRdpWorker:
    def __init__(self, cfg: dict):
        self.panel_url = cfg["panel_url"]
        self.worker_token = cfg["worker_token"]
        self.scraper_dir = cfg["scraper_dir"]

        self._lock = threading.Lock()
        self.busy = False
        self.busy_action = None
        self.active_run_id = None
        self.stop_event = threading.Event()
        self.browser_input_queue = queue.Queue(maxsize=100)

        self.sio = socketio.Client(
            reconnection=True,
            reconnection_attempts=0,
            reconnection_delay=2,
            reconnection_delay_max=15,
            logger=False,
            engineio_logger=False,
        )
        self._register_handlers()

    def build_status_payload(self) -> dict:
        telem = bridge.get_telemetry(self.scraper_dir)
        return {
            "hostname": socket.gethostname(),
            "platform": f"{platform.system()} {platform.release()}",
            "pythonVersion": platform.python_version(),
            "scraperDir": self.scraper_dir,
            "scraperReady": telem["scraperReady"],
            "busy": self.busy,
            "busyAction": self.busy_action,
            "activeRunId": self.active_run_id,
            "rocketreach": telem["rocketreach"],
        }

    def emit_safe(self, event: str, data: dict):
        try:
            if self.sio.connected:
                self.sio.emit(event, data, namespace="/scraper-worker")
        except Exception:
            pass

    def push_status(self):
        self.emit_safe("worker:status", self.build_status_payload())

    def sync_run_http(self, run_id: str, company, contacts, stats, status=None, error_message=None):
        url = f"{self.panel_url}/api/scrapers/worker/sync-run"
        payload = {
            "runId": run_id,
            "company": company,
            "contacts": contacts,
            "stats": stats,
        }
        if status:
            payload["status"] = status
        if error_message:
            payload["errorMessage"] = error_message

        for attempt in range(3):
            try:
                resp = requests.post(
                    url,
                    json=payload,
                    headers={"X-Worker-Token": self.worker_token},
                    timeout=30,
                )
                if resp.status_code < 300:
                    return True
                print(f"  [!] Sync HTTP {resp.status_code}: {resp.text[:180]}")
            except Exception as e:
                if attempt == 2:
                    print(f"  [!] Sync failed after 3 attempts: {e}")
                time.sleep(1.5 * (attempt + 1))
        return False

    def _try_acquire(self, action_name: str, run_id=None) -> bool:
        with self._lock:
            if self.busy:
                return False
            self.busy = True
            self.busy_action = action_name
            self.active_run_id = run_id
            self.stop_event.clear()
            return True

    def _release(self):
        with self._lock:
            self.busy = False
            self.busy_action = None
            self.active_run_id = None
            self.stop_event.clear()
        self.push_status()

    def _register_handlers(self):
        ns = "/scraper-worker"

        @self.sio.event(namespace=ns)
        def connect():
            print(f"  [OK] Connected to ALP Panel ({self.panel_url})")
            self.emit_safe("worker:hello", self.build_status_payload())

        @self.sio.event(namespace=ns)
        def connect_error(data):
            print(f"  [!] Connection error: {data}")

        @self.sio.event(namespace=ns)
        def disconnect():
            print("  [!] Disconnected from ALP Panel — auto-reconnecting...")

        @self.sio.on("worker:login", namespace=ns)
        def on_login(data):
            session_id = (data or {}).get("sessionId")
            if not self._try_acquire("login"):
                return {"error": f"Worker is currently busy ({self.busy_action})"}
            self.push_status()

            def _run():
                emit_log = lambda line, lvl="info": self.emit_safe(
                    "worker:log", {"sessionId": session_id, "line": line, "level": lvl}
                )
                emit_step = lambda sid, lbl, st: self.emit_safe(
                    "worker:step", {"sessionId": session_id, "id": sid, "label": lbl, "state": st}
                )
                emit_chal = lambda active, kind, msg: self.emit_safe(
                    "worker:challenge", {"sessionId": session_id, "active": active, "kind": kind, "message": msg}
                )
                emit_frame = lambda payload: self.emit_safe("worker:browser-frame", payload)
                try:
                    bridge.run_login_flow(
                        self.scraper_dir,
                        self.stop_event,
                        emit_log,
                        emit_chal,
                        emit_step,
                        emit_frame=emit_frame,
                        input_queue=self.browser_input_queue,
                    )
                    telem = bridge.get_telemetry(self.scraper_dir)
                    self.emit_safe(
                        "worker:job-done",
                        {
                            "sessionId": session_id,
                            "status": "completed",
                            "summary": "RocketReach sign-in verified",
                            "rocketreach": telem["rocketreach"],
                        },
                    )
                except Exception as e:
                    self.emit_safe(
                        "worker:job-done",
                        {
                            "sessionId": session_id,
                            "status": "failed",
                            "errorMessage": str(e),
                        },
                    )
                finally:
                    self._release()

            threading.Thread(target=_run, daemon=True).start()
            return {"ok": True}

        @self.sio.on("worker:proxy", namespace=ns)
        def on_proxy(data):
            payload = data or {}
            session_id = payload.get("sessionId")
            action = payload.get("action", "check")
            proxy_val = payload.get("proxy", "")

            if not self._try_acquire("proxy-check"):
                return {"error": f"Worker is currently busy ({self.busy_action})"}
            self.push_status()

            def _run():
                emit_log = lambda line, lvl="info": self.emit_safe(
                    "worker:log", {"sessionId": session_id, "line": line, "level": lvl}
                )
                emit_step = lambda sid, lbl, st: self.emit_safe(
                    "worker:step", {"sessionId": session_id, "id": sid, "label": lbl, "state": st}
                )
                try:
                    telem = bridge.run_proxy_flow(self.scraper_dir, action, proxy_val, emit_log, emit_step)
                    self.emit_safe(
                        "worker:job-done",
                        {
                            "sessionId": session_id,
                            "status": "completed",
                            "summary": "Proxy configuration & connection check complete",
                            "rocketreach": telem["rocketreach"],
                        },
                    )
                except Exception as e:
                    self.emit_safe(
                        "worker:job-done",
                        {
                            "sessionId": session_id,
                            "status": "failed",
                            "errorMessage": str(e),
                        },
                    )
                finally:
                    self._release()

            threading.Thread(target=_run, daemon=True).start()
            return {"ok": True}

        @self.sio.on("worker:company-preview", namespace=ns)
        def on_company_preview(data):
            query = str((data or {}).get("query") or "").strip()
            if not query:
                return {"error": "Company query is empty"}
            if not self._try_acquire("company-preview"):
                return {"error": f"Worker is currently busy ({self.busy_action})"}
            self.push_status()
            try:
                emit_log = lambda line, lvl="info": print(f"  [Preview] {line}")
                emit_chal = lambda active, kind, msg: self.emit_safe(
                    "worker:challenge", {"active": active, "kind": kind, "message": msg}
                )
                emit_frame = lambda payload: self.emit_safe("worker:browser-frame", payload)
                companies = bridge.preview_companies(
                    self.scraper_dir,
                    query,
                    self.stop_event,
                    emit_log,
                    emit_chal,
                    emit_frame=emit_frame,
                    input_queue=self.browser_input_queue,
                )
                return {"ok": True, "companies": companies}
            except Exception as e:
                return {"error": str(e)}
            finally:
                self._release()

        @self.sio.on("worker:job-start", namespace=ns)
        def on_job_start(data):
            payload = data or {}
            run_id = payload.get("runId")
            session_id = payload.get("sessionId")
            mode = payload.get("mode", "people")
            query = payload.get("query", "")
            params = payload.get("params") or {}

            if not self._try_acquire(f"scrape:{mode}", run_id=run_id):
                return {"error": f"Worker is already running ({self.busy_action})"}
            self.push_status()

            def _run():
                print(f"\n  [>] Starting Run {run_id}: [{mode}] {query}")
                emit_log = lambda line, lvl="info": (
                    print(f"      {line}"),
                    self.emit_safe(
                        "worker:log",
                        {"runId": run_id, "sessionId": session_id, "line": line, "level": lvl},
                    ),
                )
                emit_step = lambda sid, lbl, st: self.emit_safe(
                    "worker:step", {"sessionId": session_id, "id": sid, "label": lbl, "state": st}
                )
                emit_chal = lambda active, kind, msg: self.emit_safe(
                    "worker:challenge",
                    {"runId": run_id, "sessionId": session_id, "active": active, "kind": kind, "message": msg},
                )
                emit_frame = lambda payload: self.emit_safe("worker:browser-frame", payload)

                def sync_cb(company_obj, rows_list, stats_obj):
                    self.emit_safe("worker:progress", {"runId": run_id, "stats": stats_obj})
                    self.sync_run_http(run_id, company_obj, rows_list, stats_obj)

                try:
                    res = bridge.run_scrape_job(
                        scraper_dir=self.scraper_dir,
                        mode=mode,
                        query=query,
                        params=params,
                        stop_event=self.stop_event,
                        emit_log=emit_log,
                        emit_step=emit_step,
                        emit_challenge=emit_chal,
                        sync_progress=sync_cb,
                        emit_frame=emit_frame,
                        input_queue=self.browser_input_queue,
                    )
                    self.sync_run_http(
                        run_id,
                        res["company"],
                        res["contacts"],
                        res["stats"],
                        status="completed",
                    )
                    telem = bridge.get_telemetry(self.scraper_dir)
                    self.emit_safe(
                        "worker:job-done",
                        {
                            "runId": run_id,
                            "sessionId": session_id,
                            "status": "completed",
                            "summary": res["summary"],
                            "stats": res["stats"],
                            "rocketreach": telem["rocketreach"],
                        },
                    )
                    print(f"  [OK] Finished Run {run_id}: {res['summary']}")
                except Exception as e:
                    err_msg = str(e)
                    print(f"  [ERR] Run {run_id} failed: {err_msg}")
                    traceback.print_exc()
                    self.sync_run_http(run_id, None, None, {}, status="failed", error_message=err_msg)
                    telem = bridge.get_telemetry(self.scraper_dir)
                    self.emit_safe(
                        "worker:job-done",
                        {
                            "runId": run_id,
                            "sessionId": session_id,
                            "status": "failed",
                            "errorMessage": err_msg,
                            "rocketreach": telem["rocketreach"],
                        },
                    )
                finally:
                    self._release()

            threading.Thread(target=_run, daemon=True).start()
            return {"ok": True}

        @self.sio.on("worker:job-stop", namespace=ns)
        def on_job_stop(data):
            print("  [!] Stop signal received from ALP Panel — gracefully saving...")
            self.stop_event.set()
            return {"ok": True}

        @self.sio.on("worker:browser-input", namespace=ns)
        def on_browser_input(data):
            if isinstance(data, dict):
                try:
                    self.browser_input_queue.put_nowait(data)
                except queue.Full:
                    pass
            return {"ok": True}

    def start(self):
        os.system("")
        print("────────────────────────────────────────────────────────────")
        print("  $  OUTLAWS ALP  ·  Windows RDP Scraper Worker")
        print("────────────────────────────────────────────────────────────")
        print(f"  Panel URL   : {self.panel_url}")
        print(f"  Scraper Dir : {self.scraper_dir}")
        print(f"  Machine     : {socket.gethostname()} ({platform.system()} {platform.release()})")
        print("────────────────────────────────────────────────────────────")

        # Heartbeat loop
        def _heartbeat():
            while True:
                time.sleep(25)
                if self.sio.connected:
                    self.push_status()

        threading.Thread(target=_heartbeat, daemon=True).start()

        while True:
            try:
                self.sio.connect(
                    self.panel_url,
                    namespaces=["/scraper-worker"],
                    auth={"token": self.worker_token},
                    headers={"X-Worker-Token": self.worker_token},
                    transports=["websocket", "polling"],
                    wait_timeout=20,
                )
                self.sio.wait()
            except KeyboardInterrupt:
                print("\n  Shutting down worker...")
                try:
                    self.sio.disconnect()
                except Exception:
                    pass
                break
            except Exception as e:
                print(f"  [!] Connection attempt failed ({e}). Retrying in 5s...")
                time.sleep(5)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except Exception:
            pass
    worker = AlpRdpWorker(load_config())
    worker.start()
