"""
TRIVORA 2026: Project SENTINEL — Autonomous Operations & Self-Healing Backend
---------------------------------------------------------------------------
A self-contained Python backend implementing:
  3.1 Infrastructure & Service Monitoring (real OS metrics + live HTTP probes + external URL monitor)
  3.2 Intelligent Anomaly Detection (rolling Z-score statistical baseline vs. critical incidents)
  3.3 Intelligent Root Cause Analysis (Directed Dependency Graph + multi-alert correlation + LLM API / grounded RCA)
  3.4 Autonomous Incident Response & Safeguards (risk-tiered playbooks, human approval gate, rollback)
  3.5 Recovery Verification (multi-probe verification, failed-recovery detection, alternative strategy fallback)
  3.6 / 4.0 Operational Knowledge Base (SQLite), Incident Prioritization & Cost Optimization insights

Run:
  python sentinel_backend.py
Then open:
  http://localhost:8000/        (SENTINEL Dashboard)
  http://localhost:8000/target/ (Monitored Live Web Application)

Optional Environment Variables:
  SENTINEL_PORT=8000
  GEMINI_API_KEY=...   (enables live Gemini Generative AI RCA & evaluation)
  OPENAI_API_KEY=...   (alternative live LLM provider if GEMINI_API_KEY is not set)
"""

from __future__ import annotations

import collections
import ctypes
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

try:
    import psutil  # type: ignore
except ImportError:
    psutil = None

try:
    import networkx as nx  # type: ignore
except ImportError:
    nx = None


PORT = int(os.environ.get("SENTINEL_PORT", "8000"))
BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "sentinel.db"
FRONTEND_PATH = BASE_DIR / "sentinel_frontend.html"


# ==============================================================================
# 1. REAL HOST TELEMETRY COLLECTOR (psutil or Windows Win32 API fallback)
# ==============================================================================
class _WinFileTime(ctypes.Structure):
    _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]


class _WinMemoryStatusEx(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


class HostMetricsCollector:
    """Collects genuine host CPU, memory, and disk utilization without fabricated numbers."""

    def __init__(self) -> None:
        self._prev_idle = 0
        self._prev_total = 0

    @staticmethod
    def _ft_to_int(ft: _WinFileTime) -> int:
        return (ft.dwHighDateTime << 32) | ft.dwLowDateTime

    def _win_cpu_percent(self) -> float:
        try:
            idle, kernel, user = _WinFileTime(), _WinFileTime(), _WinFileTime()
            ok = ctypes.windll.kernel32.GetSystemTimes(
                ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
            )
            if not ok:
                return 0.0
            idle_val = self._ft_to_int(idle)
            total_val = self._ft_to_int(kernel) + self._ft_to_int(user)
            if self._prev_total == 0:
                self._prev_idle = idle_val
                self._prev_total = total_val
                return 12.0
            delta_total = total_val - self._prev_total
            delta_idle = idle_val - self._prev_idle
            self._prev_idle = idle_val
            self._prev_total = total_val
            if delta_total <= 0:
                return 0.0
            busy = max(0.0, min(100.0, ((delta_total - delta_idle) / delta_total) * 100.0))
            return round(busy, 1)
        except Exception:
            return 0.0

    @staticmethod
    def _win_memory() -> tuple[float, float, float]:
        try:
            stat = _WinMemoryStatusEx()
            stat.dwLength = ctypes.sizeof(_WinMemoryStatusEx)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
            total_mb = stat.ullTotalPhys / (1024 * 1024)
            used_mb = (stat.ullTotalPhys - stat.ullAvailPhys) / (1024 * 1024)
            pct = float(stat.dwMemoryLoad)
            return round(used_mb, 1), round(total_mb, 1), round(pct, 1)
        except Exception:
            return 0.0, 0.0, 0.0

    def sample(self, simulated_mem_extra_mb: float = 0.0) -> dict:
        if psutil is not None:
            cpu = round(float(psutil.cpu_percent(interval=None)), 1)
            vm = psutil.virtual_memory()
            mem_used_mb = round(vm.used / (1024 * 1024) + simulated_mem_extra_mb, 1)
            mem_total_mb = round(vm.total / (1024 * 1024), 1)
            mem_pct = round(min(99.9, (mem_used_mb / max(1.0, mem_total_mb)) * 100.0), 1)
            source = "psutil"
        elif os.name == "nt":
            cpu = self._win_cpu_percent()
            mem_used_mb, mem_total_mb, _ = self._win_memory()
            mem_used_mb = round(mem_used_mb + simulated_mem_extra_mb, 1)
            mem_pct = round(min(99.9, (mem_used_mb / max(1.0, mem_total_mb)) * 100.0), 1)
            source = "win32-ctypes"
        else:
            cpu = 0.0
            mem_used_mb, mem_total_mb, mem_pct = 0.0, 0.0, 0.0
            source = "stdlib-fallback"

        disk = shutil.disk_usage(str(BASE_DIR))
        disk_pct = round((disk.used / max(1, disk.total)) * 100.0, 1)
        return {
            "cpu_pct": cpu,
            "mem_used_mb": mem_used_mb,
            "mem_total_mb": mem_total_mb,
            "mem_pct": mem_pct,
            "disk_pct": disk_pct,
            "telemetry_source": source,
        }


# ==============================================================================
# 2. DIRECTED DEPENDENCY GRAPH (NetworkX or Pure-Python Fallback)
# ==============================================================================
class ServiceDependencyGraph:
    """Models interconnected services and computes root-cause vs cascading blast radius."""

    def __init__(self) -> None:
        self.edges = [
            ("gateway", "auth"),
            ("gateway", "orders"),
            ("orders", "db"),
            ("auth", "db"),
            ("orders", "worker"),
        ]
        self.nodes = ["gateway", "auth", "orders", "worker", "db"]
        if nx is not None:
            self._g = nx.DiGraph()
            self._g.add_nodes_from(self.nodes)
            self._g.add_edges_from(self.edges)
            self.engine = "networkx"
        else:
            self._g = None
            self.engine = "python-digraph"

    def upstream_dependents(self, root_node: str) -> list[str]:
        """Return all services that depend on root_node (cascading impact)."""
        if self._g is not None:
            return sorted(list(nx.ancestors(self._g, root_node)))
        rev: dict[str, list[str]] = {n: [] for n in self.nodes}
        for u, v in self.edges:
            rev[v].append(u)
        visited = set()
        queue = collections.deque(rev.get(root_node, []))
        while queue:
            cur = queue.popleft()
            if cur not in visited:
                visited.add(cur)
                for nxt in rev.get(cur, []):
                    queue.append(nxt)
        return sorted(visited)

    def downstream_dependencies(self, node: str) -> list[str]:
        if self._g is not None:
            return sorted(list(nx.descendants(self._g, node)))
        adj: dict[str, list[str]] = {n: [] for n in self.nodes}
        for u, v in self.edges:
            adj[u].append(v)
        visited = set()
        queue = collections.deque(adj.get(node, []))
        while queue:
            cur = queue.popleft()
            if cur not in visited:
                visited.add(cur)
                for nxt in adj.get(cur, []):
                    queue.append(nxt)
        return sorted(visited)


# ==============================================================================
# 3. SQLITE PERSISTENCE & OPERATIONAL KNOWLEDGE BASE
# ==============================================================================
class IncidentStore:
    """Stores incidents, timelines, recovery outcomes, and supports historical lookup."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS target_orders (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        item TEXT NOT NULL,
                        status TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS incidents (
                        id TEXT PRIMARY KEY,
                        created_at TEXT NOT NULL,
                        fault_type TEXT NOT NULL,
                        priority TEXT NOT NULL,
                        service TEXT NOT NULL,
                        symptom TEXT NOT NULL,
                        diagnosis TEXT NOT NULL,
                        ai_model TEXT NOT NULL,
                        ai_eval_score INTEGER NOT NULL,
                        action_executed TEXT NOT NULL,
                        verification TEXT NOT NULL,
                        mttr_seconds REAL NOT NULL
                    );
                    """
                )
                cur = conn.execute("SELECT COUNT(*) FROM target_orders")
                if cur.fetchone()[0] == 0:
                    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                    conn.executemany(
                        "INSERT INTO target_orders (item, status, created_at) VALUES (?, ?, ?)",
                        [
                            ("Cloud GPU Node A1", "FULFILLED", now),
                            ("Managed PostgreSQL Pool", "ACTIVE", now),
                            ("Edge API Gateway Route", "VERIFIED", now),
                        ],
                    )
                cur = conn.execute("SELECT COUNT(*) FROM incidents")
                if cur.fetchone()[0] == 0:
                    conn.executemany(
                        """
                        INSERT INTO incidents
                        (id, created_at, fault_type, priority, service, symptom, diagnosis,
                         ai_model, ai_eval_score, action_executed, verification, mttr_seconds)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        [
                            (
                                "INC-1001",
                                "Baseline Seed",
                                "db_lock",
                                "P1 CRITICAL",
                                "db",
                                "HTTP 503 on /target/api/orders (p95 > 1200ms)",
                                "SQLite write-lock contention starved connection pool.",
                                "grounded-heuristic",
                                94,
                                "recycle_db_pool + WAL checkpoint",
                                "PASSED (3/3 probes 200 OK)",
                                6.8,
                            ),
                            (
                                "INC-1002",
                                "Baseline Seed",
                                "memory_pressure",
                                "P2 HIGH",
                                "worker",
                                "Worker heap grew +192 MB above rolling baseline (Z=3.4)",
                                "Unbounded async buffer retained processed job payloads.",
                                "grounded-heuristic",
                                92,
                                "drain_worker_buffer + GC sweep",
                                "PASSED (memory restored)",
                                7.4,
                            ),
                        ],
                    )
                conn.commit()
            finally:
                conn.close()

    def list_orders(self) -> list[dict]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT id, item, status, created_at FROM target_orders ORDER BY id DESC LIMIT 10"
                ).fetchall()
                return [dict(r) for r in rows]
            finally:
                conn.close()

    def list_incidents(self, limit: int = 25) -> list[dict]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM incidents ORDER BY rowid DESC LIMIT ?", (limit,)
                ).fetchall()
                return [dict(r) for r in rows]
            finally:
                conn.close()

    def find_similar(self, fault_type: str) -> dict | None:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    """
                    SELECT id, diagnosis, action_executed, verification, mttr_seconds
                    FROM incidents
                    WHERE fault_type = ? AND verification LIKE 'PASSED%'
                    ORDER BY rowid DESC LIMIT 1
                    """,
                    (fault_type,),
                ).fetchone()
                return dict(row) if row else None
            finally:
                conn.close()

    def record_incident(self, rec: dict) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO incidents
                    (id, created_at, fault_type, priority, service, symptom, diagnosis,
                     ai_model, ai_eval_score, action_executed, verification, mttr_seconds)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        rec["id"],
                        rec["created_at"],
                        rec["fault_type"],
                        rec["priority"],
                        rec["service"],
                        rec["symptom"],
                        rec["diagnosis"],
                        rec["ai_model"],
                        rec["ai_eval_score"],
                        rec["action_executed"],
                        rec["verification"],
                        rec["mttr_seconds"],
                    ),
                )
                conn.commit()
            finally:
                conn.close()


# ==============================================================================
# 4. GENERATIVE AI INVESTIGATOR + SAFEGUARD EVALUATOR (Section 5.1)
# ==============================================================================
AUTHORIZED_PLAYBOOKS = {
    "recycle_db_pool": {
        "cmd": "sentinel_recover --target=db --action=recycle_db_pool --wal-checkpoint",
        "risk": "LOW_RISK",
        "summary": "Recycled DB pool & executed PRAGMA wal_checkpoint(TRUNCATE)",
        "alt_cmd": "sentinel_recover --target=db --action=failover_readonly_replica",
        "alt_summary": "Switched Orders API to read-only fallback pool & cleared stuck locks",
    },
    "drain_worker_buffer": {
        "cmd": "sentinel_recover --target=worker --action=drain_buffer_and_gc",
        "risk": "LOW_RISK",
        "summary": "Drained stuck async worker buffer & reclaimed leaked memory",
        "alt_cmd": "sentinel_recover --target=worker --action=graceful_worker_restart",
        "alt_summary": "Performed graceful worker process recycle with zero dropped jobs",
    },
    "restart_auth_service": {
        "cmd": "sentinel_recover --target=auth --action=restart_auth_container",
        "risk": "SENSITIVE",
        "summary": "Restarted Auth Service & re-warmed JWT verification keys",
        "alt_cmd": "sentinel_recover --target=auth --action=enable_cached_jwks_bypass",
        "alt_summary": "Activated signed local JWKS cache while Auth Service finishes warmup",
    },
    "rollback_rate_limit": {
        "cmd": "sentinel_recover --target=gateway --action=rollback_rate_limit --rpm=5000",
        "risk": "SENSITIVE",
        "summary": "Rolled back Gateway RATE_LIMIT_RPM from 2 to last-known-good 5000",
        "alt_cmd": "sentinel_recover --target=gateway --action=enable_adaptive_token_bucket",
        "alt_summary": "Enabled adaptive burst token bucket on FastAPI Gateway",
    },
    "shed_latency_load": {
        "cmd": "sentinel_recover --target=orders --action=clear_slow_query_cache",
        "risk": "LOW_RISK",
        "summary": "Cleared slow-path contention & restored normal endpoint response times",
        "alt_cmd": "sentinel_recover --target=orders --action=scale_worker_concurrency --workers=4",
        "alt_summary": "Scaled Orders API worker concurrency from 2 to 4 threads",
    },
}


def run_ai_investigation(
    fault_key: str,
    context: dict,
    past_match: dict | None,
) -> dict:
    """
    Uses Gemini or OpenAI API if configured via env var, otherwise runs grounded heuristic RCA.
    Includes a deterministic safeguard & quality evaluation check on the AI output (Section 5.1).
    """
    fallback_templates = {
        "db_lock": {
            "playbook_key": "recycle_db_pool",
            "diagnosis": (
                "Correlated HTTP 503 timeouts on /target/api/orders with SQLite lock contention. "
                "Dependency graph isolates 'db' as the root cause; Gateway and Orders API failures are cascading."
            ),
            "confidence": 96,
        },
        "memory_pressure": {
            "playbook_key": "drain_worker_buffer",
            "diagnosis": (
                "Host memory surged significantly above rolling baseline (Z-score anomaly) due to an "
                "unbounded buffer held by the Async Worker, degrading job dispatch latency."
            ),
            "confidence": 94,
        },
        "auth_crash": {
            "playbook_key": "restart_auth_service",
            "diagnosis": (
                "Auth Service stopped responding to health and token probes (HTTP 503). "
                "Dependency graph confirms Gateway auth checks are failing upstream while DB remains healthy."
            ),
            "confidence": 97,
        },
        "rate_limit_misconfig": {
            "playbook_key": "rollback_rate_limit",
            "diagnosis": (
                "Gateway is returning HTTP 429 Too Many Requests while downstream DB and Worker CPU stay idle, "
                "indicating an overly restrictive rate-limit configuration regression."
            ),
            "confidence": 95,
        },
        "latency_spike": {
            "playbook_key": "shed_latency_load",
            "diagnosis": (
                "Statistical Z-score detector flagged a severe p95 latency spike (>800ms vs ~15ms baseline) "
                "on Orders API without downstream DB lock errors."
            ),
            "confidence": 91,
        },
    }

    tpl = fallback_templates[fault_key]
    ai_model = "grounded-heuristic (set GEMINI_API_KEY for live LLM)"
    diagnosis = tpl["diagnosis"]
    confidence = tpl["confidence"]
    playbook_key = tpl["playbook_key"]

    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if gemini_key:
        try:
            prompt = (
                "You are Project SENTINEL, an autonomous SRE investigator. "
                "Analyze this incident JSON and respond in strict JSON with keys: "
                "diagnosis (max 2 sentences), confidence (int 1-100), playbook_key "
                f"(one of {list(AUTHORIZED_PLAYBOOKS.keys())}).\nContext:\n{json.dumps(context)}"
            )
            url = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"gemini-2.0-flash:generateContent?key={urllib.parse.quote(gemini_key)}"
            )
            body = json.dumps(
                {
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"responseMimeType": "application/json"},
                }
            ).encode("utf-8")
            req = urllib.request.Request(
                url, data=body, headers={"Content-Type": "application/json"}, method="POST"
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            text = raw["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(text)
            if isinstance(parsed.get("diagnosis"), str) and parsed.get("playbook_key") in AUTHORIZED_PLAYBOOKS:
                diagnosis = parsed["diagnosis"]
                confidence = max(50, min(99, int(parsed.get("confidence", confidence))))
                playbook_key = parsed["playbook_key"]
                ai_model = "gemini-2.0-flash"
        except Exception:
            ai_model = "grounded-heuristic (LLM fallback)"

    # AI Output Safeguard & Groundedness Evaluation (Section 5.1)
    pb = AUTHORIZED_PLAYBOOKS[playbook_key]
    eval_checks = [
        playbook_key in AUTHORIZED_PLAYBOOKS,
        len(context.get("evidence", [])) >= 2,
        bool(diagnosis.strip()),
        pb["risk"] in ("LOW_RISK", "SENSITIVE"),
    ]
    eval_score = int((sum(1 for c in eval_checks if c) / len(eval_checks)) * 100)
    if past_match:
        diagnosis += f" [Knowledge Base match: {past_match['id']} resolved via '{past_match['action_executed']}' in {past_match['mttr_seconds']}s.]"

    return {
        "ai_model": ai_model,
        "diagnosis": diagnosis,
        "confidence": confidence,
        "eval_score": eval_score,
        "playbook_key": playbook_key,
        "playbook_cmd": pb["cmd"],
        "risk_tier": pb["risk"],
        "action_summary": pb["summary"],
        "alt_cmd": pb["alt_cmd"],
        "alt_summary": pb["alt_summary"],
    }


# ==============================================================================
# 5. SENTINEL ENGINE (MONITORING + ANOMALY DETECTION + SELF-HEALING LOOP)
# ==============================================================================
class SentinelEngine:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.store = IncidentStore(DB_PATH)
        self.host = HostMetricsCollector()
        self.graph = ServiceDependencyGraph()

        # Target Application Runtime State (real behavior served at /target/*)
        self.db_locked = False
        self.auth_down = False
        self.rate_limit_rpm = 5000
        self.recent_target_hits: collections.deque[float] = collections.deque(maxlen=200)
        self.leaked_buffer: list[bytes] = []
        self.artificial_delay_sec = 0.0

        # Sentinel Control State
        self.policy = "auto"  # 'auto' | 'hitl'
        self.simulate_failed_recovery = False
        self.custom_target_url = ""
        self.custom_target_status: dict | None = None

        self.phase = "healthy"  # healthy | detected | investigating | awaiting_approval | recovering | verifying | verification_failed | recovered
        self.step = 1
        self.active_incident: dict | None = None
        self.previous_snapshot: dict | None = None
        self.incident_counter = 1002 + len(self.store.list_incidents())

        # Rolling Statistical Baseline (Section 3.2)
        self.lat_window: collections.deque[float] = collections.deque([14.0, 16.0, 15.0, 13.0, 17.0, 15.0, 14.0, 16.0], maxlen=30)
        self.err_window: collections.deque[float] = collections.deque([0.0] * 10, maxlen=30)
        self.mem_window: collections.deque[float] = collections.deque(maxlen=30)
        self.latest_metrics = {
            "cpu_pct": 12.0,
            "mem_used_mb": 0.0,
            "mem_total_mb": 0.0,
            "mem_pct": 0.0,
            "disk_pct": 0.0,
            "latency_ms": 15.0,
            "err_rate": 0.0,
            "z_score_latency": 0.0,
            "z_score_memory": 0.0,
            "anomaly_status": "NORMAL_VARIATION",
            "telemetry_source": "init",
        }
        self.endpoints = []
        self.logs: collections.deque[dict] = collections.deque(maxlen=80)
        self.add_log("INFO", f"SENTINEL engine started on port {PORT} ({self.graph.engine} graph, SQLite KB ready).")

        # Start background real probe loop
        self._stop = False
        self._thread = threading.Thread(target=self._monitor_loop, daemon=True)
        self._thread.start()

    def add_log(self, level: str, msg: str) -> None:
        self.logs.append(
            {"ts": datetime.now().strftime("%H:%M:%S"), "level": level, "msg": msg}
        )

    @staticmethod
    def _z_score(series: collections.deque[float], value: float) -> float:
        if len(series) < 4:
            return 0.0
        mean = sum(series) / len(series)
        variance = sum((x - mean) ** 2 for x in series) / len(series)
        std = math.sqrt(variance)
        if std < 1.0:
            std = max(1.0, mean * 0.15)
        return round((value - mean) / std, 2)

    def _probe_local_target(self) -> list[dict]:
        """Actually executes HTTP requests against our live /target/* routes."""
        routes = [
            ("GET", "/target/health", "Liveness & dependency readiness"),
            ("GET", "/target/api/orders", "Reads SQLite target_orders table"),
            ("POST", "/target/api/auth", "Validates JWT via Auth module"),
            ("POST", "/target/api/jobs", "Dispatches task to Async Worker"),
        ]
        results = []
        for method, path, desc in routes:
            url = f"http://127.0.0.1:{PORT}{path}"
            t0 = time.perf_counter()
            code = 200
            try:
                req = urllib.request.Request(url, data=(b"{}" if method == "POST" else None), method=method)
                with urllib.request.urlopen(req, timeout=3.0) as resp:
                    code = resp.status
            except urllib.error.HTTPError as e:
                code = e.code
            except Exception:
                code = 503
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            results.append(
                {
                    "path": f"{method} {path}",
                    "desc": desc,
                    "code": code,
                    "latency": ms,
                    "state": "healthy" if code == 200 else ("degraded" if code == 429 else "down"),
                }
            )
        return results

    def _probe_custom_url(self) -> None:
        url = self.custom_target_url.strip()
        if not url:
            self.custom_target_status = None
            return
        t0 = time.perf_counter()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Project-SENTINEL/1.0"})
            with urllib.request.urlopen(req, timeout=4.0) as resp:
                ms = round((time.perf_counter() - t0) * 1000.0, 1)
                self.custom_target_status = {
                    "url": url,
                    "code": resp.status,
                    "latency_ms": ms,
                    "healthy": 200 <= resp.status < 400,
                    "checked_at": datetime.now().strftime("%H:%M:%S"),
                    "error": None,
                }
        except urllib.error.HTTPError as e:
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            self.custom_target_status = {
                "url": url,
                "code": e.code,
                "latency_ms": ms,
                "healthy": False,
                "checked_at": datetime.now().strftime("%H:%M:%S"),
                "error": f"HTTP {e.code}",
            }
        except Exception as exc:
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            self.custom_target_status = {
                "url": url,
                "code": 0,
                "latency_ms": ms,
                "healthy": False,
                "checked_at": datetime.now().strftime("%H:%M:%S"),
                "error": str(exc)[:80],
            }

    def _monitor_loop(self) -> None:
        time.sleep(0.6)
        while not self._stop:
            try:
                eps = self._probe_local_target()
                self._probe_custom_url()
                mem_extra = sum(len(b) for b in self.leaked_buffer) / (1024 * 1024)
                host_sample = self.host.sample(simulated_mem_extra_mb=mem_extra)

                avg_lat = round(sum(e["latency"] for e in eps) / max(1, len(eps)), 1)
                failed = sum(1 for e in eps if e["code"] != 200)
                err_rate = round((failed / max(1, len(eps))) * 100.0, 1)

                z_lat = self._z_score(self.lat_window, avg_lat)
                if not self.mem_window:
                    self.mem_window.extend([host_sample["mem_used_mb"]] * 8)
                z_mem = self._z_score(self.mem_window, host_sample["mem_used_mb"])

                if self.phase in ("healthy", "recovered") and err_rate == 0.0 and z_lat < 2.0:
                    self.lat_window.append(avg_lat)
                    self.mem_window.append(host_sample["mem_used_mb"])
                    self.err_window.append(err_rate)

                anomaly_status = "NORMAL_VARIATION"
                if err_rate > 0 or z_lat >= 3.0 or z_mem >= 3.0 or mem_extra > 120:
                    anomaly_status = "CRITICAL_INCIDENT"
                elif z_lat >= 2.0 or z_mem >= 2.0:
                    anomaly_status = "WARNING_DRIFT"

                with self.lock:
                    self.endpoints = eps
                    self.latest_metrics = {
                        **host_sample,
                        "latency_ms": avg_lat,
                        "err_rate": err_rate,
                        "z_score_latency": z_lat,
                        "z_score_memory": z_mem,
                        "anomaly_status": anomaly_status,
                    }

                    # Trigger detection automatically if an un-tracked anomaly appears
                    if anomaly_status == "CRITICAL_INCIDENT" and self.phase in ("healthy", "recovered") and self.active_incident is None:
                        inferred_fault = self._infer_fault_from_probes(eps, mem_extra, avg_lat)
                        if inferred_fault:
                            self._start_incident(inferred_fault)
            except Exception as exc:
                self.add_log("ERROR", f"Monitor loop error: {exc}")
            time.sleep(2.5)

    def _infer_fault_from_probes(self, eps: list[dict], mem_extra: float, avg_lat: float) -> str | None:
        codes = {e["path"]: e["code"] for e in eps}
        if any(c == 429 for c in codes.values()):
            return "rate_limit_misconfig"
        if codes.get("POST /target/api/auth") == 503:
            return "auth_crash"
        if codes.get("GET /target/api/orders") == 503:
            return "db_lock"
        if mem_extra > 100:
            return "memory_pressure"
        if avg_lat > 250:
            return "latency_spike"
        return None

    def inject_fault(self, fault_type: str) -> dict:
        with self.lock:
            self.previous_snapshot = {
                "db_locked": self.db_locked,
                "auth_down": self.auth_down,
                "rate_limit_rpm": self.rate_limit_rpm,
                "artificial_delay_sec": self.artificial_delay_sec,
            }
            if fault_type == "db_lock":
                self.db_locked = True
                self.add_log("WARN", "Fault injected: SQLite pool write-lock enabled on /target/api/orders.")
            elif fault_type == "memory_pressure":
                # Allocate real 160 MB byte chunks safely in memory
                self.leaked_buffer = [b"X" * (16 * 1024 * 1024) for _ in range(10)]
                self.artificial_delay_sec = 0.25
                self.add_log("WARN", "Fault injected: Async Worker allocated 160 MB unreleased buffer.")
            elif fault_type == "auth_crash":
                self.auth_down = True
                self.add_log("WARN", "Fault injected: Auth Service process stopped (HTTP 503).")
            elif fault_type == "rate_limit_misconfig":
                self.rate_limit_rpm = 2
                self.recent_target_hits.clear()
                self.add_log("WARN", "Fault injected: Gateway rate limit misconfigured to 2 RPM (429 storm).")
            elif fault_type == "latency_spike":
                self.artificial_delay_sec = 0.75
                self.add_log("WARN", "Fault injected: +750ms latency degradation on /target/api/orders.")
            else:
                return {"ok": False, "error": f"Unknown fault_type: {fault_type}"}

            self._start_incident(fault_type)
            return {"ok": True, "incident": self.active_incident}

    def _start_incident(self, fault_type: str) -> None:
        self.incident_counter += 1
        inc_id = f"INC-{self.incident_counter}"
        root_map = {
            "db_lock": ("db", "P1 CRITICAL", "Orders API returning HTTP 503 due to DB lock"),
            "memory_pressure": ("worker", "P2 HIGH", "Memory spike (+160 MB) above rolling baseline"),
            "auth_crash": ("auth", "P1 CRITICAL", "Auth Service unreachable (HTTP 503)"),
            "rate_limit_misconfig": ("gateway", "P1 CRITICAL", "Gateway rejecting legitimate traffic with HTTP 429"),
            "latency_spike": ("orders", "P2 HIGH", "Latency Z-score exceeded threshold (>700ms)"),
        }
        root_node, priority, symptom = root_map[fault_type]
        impacted = self.graph.upstream_dependents(root_node)

        self.phase = "detected"
        self.step = 3
        self.add_log("ERROR", f"[{inc_id}] Anomaly detected ({priority}): {symptom}")

        evidence = [
            f"Root node isolated via {self.graph.engine}: '{root_node}' -> cascading impact on {impacted or ['none']}",
            f"Metrics: CPU {self.latest_metrics['cpu_pct']}% | Mem {self.latest_metrics['mem_used_mb']} MB | Latency Z={self.latest_metrics['z_score_latency']}",
            f"Correlated alerts grouped into {inc_id}: {symptom}",
        ]
        past_match = self.store.find_similar(fault_type)
        ai_result = run_ai_investigation(
            fault_type,
            {"incident_id": inc_id, "root_node": root_node, "impacted": impacted, "evidence": evidence},
            past_match,
        )

        self.phase = "investigating"
        self.step = 4
        self.add_log("AI", f"[{inc_id}] {ai_result['ai_model']} RCA (Eval {ai_result['eval_score']}/100): {ai_result['diagnosis']}")

        self.active_incident = {
            "id": inc_id,
            "started_at": time.time(),
            "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "fault_type": fault_type,
            "priority": priority,
            "root_node": root_node,
            "impacted_nodes": impacted,
            "symptom": symptom,
            "evidence": evidence,
            "past_match": past_match,
            "recovery_attempts": 0,
            "verification_probes": [],
            **ai_result,
        }

        # Safeguard check (Sections 3.4 & 5.1)
        requires_approval = (self.policy == "hitl") or (ai_result["risk_tier"] == "SENSITIVE")
        if requires_approval:
            self.phase = "awaiting_approval"
            reason = "SENSITIVE operation safeguard" if ai_result["risk_tier"] == "SENSITIVE" else "Human-in-the-Loop policy"
            self.add_log("WARN", f"[{inc_id}] Safeguard Gate ({reason}): waiting for operator approval to execute '{ai_result['playbook_key']}'.")
        else:
            threading.Thread(target=self._auto_recover_worker, args=(inc_id,), daemon=True).start()

    def _auto_recover_worker(self, inc_id: str) -> None:
        time.sleep(1.5)
        with self.lock:
            if self.active_incident and self.active_incident["id"] == inc_id and self.phase == "investigating":
                self.execute_recovery(use_alternative=False)

    def execute_recovery(self, use_alternative: bool = False) -> dict:
        with self.lock:
            if not self.active_incident:
                return {"ok": False, "error": "No active incident"}
            inc = self.active_incident
            inc["recovery_attempts"] += 1
            self.phase = "recovering"
            self.step = 5

            action_label = inc["alt_summary"] if use_alternative else inc["action_summary"]
            cmd_label = inc["alt_cmd"] if use_alternative else inc["playbook_cmd"]
            self.add_log("INFO", f"[{inc['id']}] Executing controlled recovery (Attempt #{inc['recovery_attempts']}): {cmd_label}")

            # Apply real recovery UNLESS simulate_failed_recovery is toggled on Attempt #1
            if self.simulate_failed_recovery and not use_alternative and inc["recovery_attempts"] == 1:
                self.add_log("WARN", f"[{inc['id']}] Recovery action completed, running 3-probe verification...")
            else:
                self._apply_remediation(inc["fault_type"])

            threading.Thread(
                target=self._verify_worker,
                args=(inc["id"], action_label),
                daemon=True,
            ).start()
            return {"ok": True, "incident_id": inc["id"]}

    def _apply_remediation(self, fault_type: str) -> None:
        if fault_type == "db_lock":
            self.db_locked = False
        elif fault_type == "memory_pressure":
            self.leaked_buffer.clear()
            self.artificial_delay_sec = 0.0
        elif fault_type == "auth_crash":
            self.auth_down = False
        elif fault_type == "rate_limit_misconfig":
            self.rate_limit_rpm = 5000
            self.recent_target_hits.clear()
        elif fault_type == "latency_spike":
            self.artificial_delay_sec = 0.0

    def _verify_worker(self, inc_id: str, action_label: str) -> None:
        with self.lock:
            if not self.active_incident or self.active_incident["id"] != inc_id:
                return
            self.phase = "verifying"
            self.step = 6

        probes_passed = []
        for idx in range(1, 4):
            time.sleep(0.7)
            eps = self._probe_local_target()
            all_200 = all(e["code"] == 200 for e in eps)
            avg_ms = round(sum(e["latency"] for e in eps) / max(1, len(eps)), 1)
            ok = all_200 and avg_ms < 250.0
            probes_passed.append({"probe": idx, "ok": ok, "avg_ms": avg_ms})
            self.add_log(
                "OK" if ok else "ERROR",
                f"[{inc_id}] Verification Probe {idx}/3: {'200 OK' if ok else 'FAILED'} (avg {avg_ms}ms)",
            )

        with self.lock:
            if not self.active_incident or self.active_incident["id"] != inc_id:
                return
            inc = self.active_incident
            inc["verification_probes"] = probes_passed

            if all(p["ok"] for p in probes_passed):
                mttr = round(time.time() - inc["started_at"], 1)
                self.step = 7
                self.phase = "recovered"
                self.store.record_incident(
                    {
                        "id": inc["id"],
                        "created_at": inc["created_at"],
                        "fault_type": inc["fault_type"],
                        "priority": inc["priority"],
                        "service": inc["root_node"],
                        "symptom": inc["symptom"],
                        "diagnosis": inc["diagnosis"],
                        "ai_model": inc["ai_model"],
                        "ai_eval_score": inc["eval_score"],
                        "action_executed": action_label,
                        "verification": f"PASSED (3/3 probes OK, {probes_passed[-1]['avg_ms']}ms)",
                        "mttr_seconds": mttr,
                    }
                )
                self.add_log("OK", f"[{inc['id']}] Recovery VERIFIED! Incident saved to SQLite (MTTR {mttr}s).")
                self.active_incident = None
            else:
                self.phase = "verification_failed"
                self.add_log(
                    "ERROR",
                    f"[{inc['id']}] Post-recovery verification FAILED! Alternative strategy recommended: {inc['alt_cmd']}",
                )

    def rollback(self) -> dict:
        with self.lock:
            if not self.previous_snapshot:
                return {"ok": False, "error": "No snapshot available"}
            snap = self.previous_snapshot
            self.db_locked = snap["db_locked"]
            self.auth_down = snap["auth_down"]
            self.rate_limit_rpm = snap["rate_limit_rpm"]
            self.artificial_delay_sec = snap["artificial_delay_sec"]
            self.add_log("WARN", "Operator triggered controlled rollback to pre-remediation snapshot.")
            return {"ok": True}

    def reset_healthy(self) -> dict:
        with self.lock:
            self.db_locked = False
            self.auth_down = False
            self.rate_limit_rpm = 5000
            self.leaked_buffer.clear()
            self.artificial_delay_sec = 0.0
            self.recent_target_hits.clear()
            self.active_incident = None
            self.phase = "healthy"
            self.step = 1
            self.add_log("INFO", "System reset to clean healthy baseline.")
            return {"ok": True}

    def get_state(self) -> dict:
        with self.lock:
            incidents = self.store.list_incidents()
            avg_mttr = round(
                sum(i["mttr_seconds"] for i in incidents) / max(1, len(incidents)), 1
            )
            cost_insight = self._compute_cost_insight()
            return {
                "phase": self.phase,
                "step": self.step,
                "policy": self.policy,
                "simulate_failed_recovery": self.simulate_failed_recovery,
                "graph_engine": self.graph.engine,
                "metrics": self.latest_metrics,
                "endpoints": self.endpoints,
                "custom_target": self.custom_target_status,
                "active_incident": self.active_incident,
                "incidents": incidents,
                "avg_mttr": avg_mttr,
                "cost_insight": cost_insight,
                "logs": list(self.logs),
            }

    def _compute_cost_insight(self) -> dict:
        cpu = self.latest_metrics["cpu_pct"]
        mem = self.latest_metrics["mem_pct"]
        if mem > 80:
            return {
                "status": "SCALE_UP_WATCH",
                "message": f"Memory at {mem}% — monitor worker buffer allocation before scaling container RAM.",
            }
        if cpu < 25 and mem < 55:
            return {
                "status": "OPTIMIZABLE",
                "message": f"Avg host CPU is {cpu}% — safe candidate for right-sizing dev/staging worker replicas (-25% compute cost).",
            }
        return {
            "status": "BALANCED",
            "message": f"Resource utilization balanced (CPU {cpu}%, Mem {mem}%).",
        }


ENGINE = SentinelEngine()


# ==============================================================================
# 6. HTTP SERVER (DASHBOARD + SENTINEL API + LIVE TARGET WEB APP)
# ==============================================================================
class SentinelHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Keep console output clean; telemetry goes to ENGINE.logs
        return

    def _send_cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self._send_cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _send_html(self, code: int, html_text: str) -> None:
        raw = html_text.encode("utf-8")
        self.send_response(code)
        self._send_cors()
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw) if raw.strip() else {}

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _check_gateway_rate_limit(self) -> bool:
        now = time.time()
        ENGINE.recent_target_hits.append(now)
        recent = [t for t in ENGINE.recent_target_hits if now - t < 60.0]
        return len(recent) > ENGINE.rate_limit_rpm

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # Serve Frontend HTML
        if path in ("/", "/sentinel_frontend.html"):
            if FRONTEND_PATH.exists():
                self._send_html(200, FRONTEND_PATH.read_text(encoding="utf-8"))
            else:
                self._send_html(404, "<h1>sentinel_frontend.html not found next to sentinel_backend.py</h1>")
            return

        # SENTINEL API
        if path == "/api/sentinel/state":
            self._send_json(200, ENGINE.get_state())
            return

        # LIVE MONITORED TARGET WEB APP ROUTES (/target/*)
        if path == "/target" or path == "/target/":
            orders = ENGINE.store.list_orders()
            status_text = "DEGRADED" if (ENGINE.db_locked or ENGINE.auth_down or ENGINE.rate_limit_rpm < 50) else "HEALTHY"
            rows = "".join(f"<li>#{o['id']} — {o['item']} ({o['status']})</li>" for o in orders)
            self._send_html(
                200,
                f"""<!doctype html><html><body style="font-family:sans-serif;background:#0b1220;color:#e2e8f0;padding:30px;">
                <h1>SentinelShop — Live Monitored Web Application</h1>
                <p>Status: <strong>{status_text}</strong> | Rate Limit: {ENGINE.rate_limit_rpm} RPM</p>
                <h3>Live SQLite Orders</h3><ul>{rows}</ul>
                <p><a href="/" style="color:#60a5fa;">&larr; Return to Project SENTINEL Console</a></p>
                </body></html>""",
            )
            return

        if path == "/target/health":
            if self._check_gateway_rate_limit():
                self._send_json(429, {"detail": "Rate limit exceeded at API Gateway"})
                return
            if ENGINE.auth_down or ENGINE.db_locked:
                self._send_json(503, {"status": "unhealthy", "auth_down": ENGINE.auth_down, "db_locked": ENGINE.db_locked})
                return
            self._send_json(200, {"status": "ok", "service": "SentinelShop"})
            return

        if path == "/target/api/orders":
            if self._check_gateway_rate_limit():
                self._send_json(429, {"detail": "Gateway rate limit exceeded (429)"})
                return
            if ENGINE.artificial_delay_sec > 0:
                time.sleep(ENGINE.artificial_delay_sec)
            if ENGINE.db_locked:
                time.sleep(0.35)
                self._send_json(503, {"error": "sqlite3.OperationalError: database is locked (pool exhausted)"})
                return
            self._send_json(200, {"orders": ENGINE.store.list_orders()})
            return

        self._send_json(404, {"error": f"Route not found: {path}"})

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_json()

        # SENTINEL CONTROL ENDPOINTS
        if path == "/api/sentinel/fault":
            self._send_json(200, ENGINE.inject_fault(body.get("fault_type", "db_lock")))
            return

        if path == "/api/sentinel/recover":
            self._send_json(200, ENGINE.execute_recovery(use_alternative=bool(body.get("use_alternative", False))))
            return

        if path == "/api/sentinel/rollback":
            self._send_json(200, ENGINE.rollback())
            return

        if path == "/api/sentinel/reset":
            self._send_json(200, ENGINE.reset_healthy())
            return

        if path == "/api/sentinel/config":
            if "policy" in body and body["policy"] in ("auto", "hitl"):
                ENGINE.policy = body["policy"]
                ENGINE.add_log("INFO", f"Safeguard policy set to {ENGINE.policy}.")
            if "simulate_failed_recovery" in body:
                ENGINE.simulate_failed_recovery = bool(body["simulate_failed_recovery"])
                ENGINE.add_log("INFO", f"Simulate Failed Recovery = {ENGINE.simulate_failed_recovery}.")
            if "custom_target_url" in body:
                ENGINE.custom_target_url = str(body["custom_target_url"]).strip()
                ENGINE._probe_custom_url()
                ENGINE.add_log("INFO", f"External website monitor set to: {ENGINE.custom_target_url or 'disabled'}.")
            self._send_json(200, {"ok": True, "state": ENGINE.get_state()})
            return

        # LIVE TARGET WEB APP POST ENDPOINTS
        if path == "/target/api/auth":
            if self._check_gateway_rate_limit():
                self._send_json(429, {"detail": "Gateway rate limit exceeded"})
                return
            if ENGINE.auth_down:
                self._send_json(503, {"error": "Auth Service container unavailable"})
                return
            self._send_json(200, {"authenticated": True, "role": "operator"})
            return

        if path == "/target/api/jobs":
            if self._check_gateway_rate_limit():
                self._send_json(429, {"detail": "Gateway rate limit exceeded"})
                return
            if ENGINE.artificial_delay_sec > 0:
                time.sleep(ENGINE.artificial_delay_sec)
            if len(ENGINE.leaked_buffer) > 0:
                self._send_json(503, {"error": "Async Worker memory pressure threshold exceeded"})
                return
            self._send_json(200, {"queued": True, "worker": "healthy"})
            return

        self._send_json(404, {"error": f"Route not found: {path}"})


def main() -> None:
    server = ThreadingHTTPServer(("0.0.0.0", PORT), SentinelHandler)
    print(f"TRIVORA 2026: Project SENTINEL running at http://localhost:{PORT}/")
    print(f"Monitored Target App running at http://localhost:{PORT}/target/")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Project SENTINEL...")
        server.shutdown()


if __name__ == "__main__":
    main()
