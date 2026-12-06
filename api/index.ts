import "dotenv/config";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GoogleGenAI, Type } from "@google/genai";

// ==============================================================================
// TYPES
// ==============================================================================
export type FaultKey =
  | "db_lock"
  | "memory_pressure"
  | "auth_crash"
  | "rate_limit_misconfig"
  | "latency_spike";

export type PlaybookKey =
  | "recycle_db_pool"
  | "drain_worker_buffer"
  | "restart_auth_service"
  | "rollback_rate_limit"
  | "shed_latency_load";

export type SentinelPhase =
  | "healthy"
  | "detected"
  | "investigating"
  | "awaiting_approval"
  | "recovering"
  | "verifying"
  | "verification_failed"
  | "recovered";

export interface EndpointProbe {
  path: string;
  desc: string;
  code: number;
  latency: number;
  state: "healthy" | "degraded" | "down";
}

export interface CustomTargetStatus {
  url: string;
  code: number;
  latency_ms: number;
  healthy: boolean;
  checked_at: string;
  error: string | null;
}

export interface TargetOrder {
  id: number;
  item: string;
  status: string;
  created_at: string;
}

export interface IncidentRecord {
  id: string;
  created_at: string;
  fault_type: string;
  priority: string;
  service: string;
  symptom: string;
  diagnosis: string;
  ai_model: string;
  ai_eval_score: number;
  action_executed: string;
  verification: string;
  mttr_seconds: number;
}

export interface VerificationProbe {
  probe: number;
  ok: boolean;
  avg_ms: number;
}

export interface ActiveIncident {
  id: string;
  started_at: number;
  created_at: string;
  fault_type: FaultKey;
  priority: string;
  root_node: string;
  impacted_nodes: string[];
  symptom: string;
  evidence: string[];
  past_match: {
    id: string;
    diagnosis: string;
    action_executed: string;
    verification: string;
    mttr_seconds: number;
  } | null;
  recovery_attempts: number;
  verification_probes: VerificationProbe[];
  ai_model: string;
  ai_status: "live" | "no_key" | "error";
  ai_error: string | null;
  diagnosis: string;
  confidence: number;
  eval_score: number;
  playbook_key: PlaybookKey;
  playbook_cmd: string;
  risk_tier: "LOW_RISK" | "SENSITIVE";
  action_summary: string;
  alt_cmd: string;
  alt_summary: string;
}

export interface LogEntry {
  ts: string;
  level: "INFO" | "WARN" | "ERROR" | "AI" | "OK";
  msg: string;
}

interface PersistedSnapshot {
  orders: TargetOrder[];
  incidents: IncidentRecord[];
  phase: SentinelPhase;
  step: number;
  phaseUpdatedAt: number;
  policy: "auto" | "hitl";
  simulateFailedRecovery: boolean;
  dbLocked: boolean;
  authDown: boolean;
  rateLimitRpm: number;
  simulatedMemExtraMb: number;
  artificialDelaySec: number;
  recentTargetHits: number[];
  customTargetUrl: string;
  customTargetStatus: CustomTargetStatus | null;
  lastCustomProbeAt: number;
  activeIncident: ActiveIncident | null;
  previousSnapshot: {
    dbLocked: boolean;
    authDown: boolean;
    rateLimitRpm: number;
    artificialDelaySec: number;
    simulatedMemExtraMb: number;
  } | null;
  incidentCounter: number;
  latWindow: number[];
  memWindow: number[];
  endpoints: EndpointProbe[];
  logs: LogEntry[];
  latestMetrics: {
    cpu_pct: number;
    mem_used_mb: number;
    mem_total_mb: number;
    mem_pct: number;
    disk_pct: number;
    latency_ms: number;
    err_rate: number;
    z_score_latency: number;
    z_score_memory: number;
    anomaly_status: "NORMAL_VARIATION" | "WARNING_DRIFT" | "CRITICAL_INCIDENT";
    telemetry_source: string;
  };
}

const IS_VERCEL = Boolean(process.env.VERCEL);
const STORE_PATH = IS_VERCEL
  ? "/tmp/sentinel-store.json"
  : path.join(process.cwd(), "sentinel-store.json");

function nowStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function nowTime(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ==============================================================================
// 1. REAL HOST TELEMETRY COLLECTOR
// ==============================================================================
class HostMetricsCollector {
  private prevIdle = 0;
  private prevTotal = 0;

  private sampleCpuPercent(): number {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      const t = cpu.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    if (this.prevTotal === 0) {
      this.prevIdle = idle;
      this.prevTotal = total;
      const load = os.loadavg()[0] || 0.2;
      return Number(Math.min(100, Math.max(2, (load / Math.max(1, cpus.length)) * 100)).toFixed(1));
    }
    const deltaTotal = total - this.prevTotal;
    const deltaIdle = idle - this.prevIdle;
    this.prevIdle = idle;
    this.prevTotal = total;
    if (deltaTotal <= 0) {
      const load = os.loadavg()[0] || 0.15;
      return Number(Math.min(100, Math.max(1.5, (load / Math.max(1, cpus.length)) * 100)).toFixed(1));
    }
    const busy = Math.max(0, Math.min(100, ((deltaTotal - deltaIdle) / deltaTotal) * 100));
    return Number(busy.toFixed(1));
  }

  private sampleDiskPercent(): number {
    try {
      const targetDir = IS_VERCEL ? "/tmp" : process.cwd();
      const stat = fs.statfsSync(targetDir);
      const total = stat.blocks * stat.bsize;
      const free = stat.bfree * stat.bsize;
      if (total <= 0) return 0;
      return Number((((total - free) / total) * 100).toFixed(1));
    } catch {
      return 0;
    }
  }

  sample(simulatedMemExtraMb = 0) {
    const cpuPct = this.sampleCpuPercent();
    const totalMb = os.totalmem() / (1024 * 1024);
    const freeMb = os.freemem() / (1024 * 1024);
    const usedMb = Math.max(0, totalMb - freeMb) + simulatedMemExtraMb;
    const memPct = Math.min(99.9, (usedMb / Math.max(1, totalMb)) * 100);

    return {
      cpu_pct: cpuPct,
      mem_used_mb: Number(usedMb.toFixed(1)),
      mem_total_mb: Number(totalMb.toFixed(1)),
      mem_pct: Number(memPct.toFixed(1)),
      disk_pct: this.sampleDiskPercent(),
      telemetry_source: IS_VERCEL ? "vercel-node-os" : "node-os-statfs",
    };
  }
}

// ==============================================================================
// 2. DIRECTED DEPENDENCY GRAPH
// ==============================================================================
class ServiceDependencyGraph {
  readonly nodes = ["gateway", "auth", "orders", "worker", "db"];
  readonly edges: Array<[string, string]> = [
    ["gateway", "auth"],
    ["gateway", "orders"],
    ["orders", "db"],
    ["auth", "db"],
    ["orders", "worker"],
  ];
  readonly engine = "ts-digraph";

  upstreamDependents(rootNode: string): string[] {
    const rev = new Map<string, string[]>();
    for (const n of this.nodes) rev.set(n, []);
    for (const [u, v] of this.edges) {
      rev.get(v)?.push(u);
    }
    const visited = new Set<string>();
    const queue = [...(rev.get(rootNode) ?? [])];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (!visited.has(cur)) {
        visited.add(cur);
        for (const nxt of rev.get(cur) ?? []) {
          queue.push(nxt);
        }
      }
    }
    return [...visited].sort();
  }
}

// ==============================================================================
// 3. AUTHORIZED PLAYBOOKS & GEMINI AI INVESTIGATOR
// ==============================================================================
const AUTHORIZED_PLAYBOOKS: Record<
  PlaybookKey,
  {
    cmd: string;
    risk: "LOW_RISK" | "SENSITIVE";
    summary: string;
    alt_cmd: string;
    alt_summary: string;
  }
> = {
  recycle_db_pool: {
    cmd: "sentinel_recover --target=db --action=recycle_db_pool --wal-checkpoint",
    risk: "LOW_RISK",
    summary: "Recycled DB pool & executed PRAGMA wal_checkpoint(TRUNCATE)",
    alt_cmd: "sentinel_recover --target=db --action=failover_readonly_replica",
    alt_summary: "Switched Orders API to read-only fallback pool & cleared stuck locks",
  },
  drain_worker_buffer: {
    cmd: "sentinel_recover --target=worker --action=drain_buffer_and_gc",
    risk: "LOW_RISK",
    summary: "Drained stuck async worker buffer & reclaimed leaked memory",
    alt_cmd: "sentinel_recover --target=worker --action=graceful_worker_restart",
    alt_summary: "Performed graceful worker process recycle with zero dropped jobs",
  },
  restart_auth_service: {
    cmd: "sentinel_recover --target=auth --action=restart_auth_container",
    risk: "SENSITIVE",
    summary: "Restarted Auth Service & re-warmed JWT verification keys",
    alt_cmd: "sentinel_recover --target=auth --action=enable_cached_jwks_bypass",
    alt_summary: "Activated signed local JWKS cache while Auth Service finishes warmup",
  },
  rollback_rate_limit: {
    cmd: "sentinel_recover --target=gateway --action=rollback_rate_limit --rpm=5000",
    risk: "SENSITIVE",
    summary: "Rolled back Gateway RATE_LIMIT_RPM from 2 to last-known-good 5000",
    alt_cmd: "sentinel_recover --target=gateway --action=enable_adaptive_token_bucket",
    alt_summary: "Enabled adaptive burst token bucket on FastAPI Gateway",
  },
  shed_latency_load: {
    cmd: "sentinel_recover --target=orders --action=clear_slow_query_cache",
    risk: "LOW_RISK",
    summary: "Cleared slow-path contention & restored normal endpoint response times",
    alt_cmd: "sentinel_recover --target=orders --action=scale_worker_concurrency --workers=4",
    alt_summary: "Scaled Orders API worker concurrency from 2 to 4 threads",
  },
};

const DETERMINISTIC_TEMPLATES: Record<
  FaultKey,
  { playbook_key: PlaybookKey; diagnosis: string; confidence: number }
> = {
  db_lock: {
    playbook_key: "recycle_db_pool",
    diagnosis:
      "Correlated HTTP 503 timeouts on /target/api/orders with DB lock contention. Dependency graph isolates 'db' as the root cause; Gateway and Orders API failures are cascading.",
    confidence: 96,
  },
  memory_pressure: {
    playbook_key: "drain_worker_buffer",
    diagnosis:
      "Host memory surged significantly above rolling baseline (Z-score anomaly) due to an unbounded buffer held by the Async Worker, degrading job dispatch latency.",
    confidence: 94,
  },
  auth_crash: {
    playbook_key: "restart_auth_service",
    diagnosis:
      "Auth Service stopped responding to health and token probes (HTTP 503). Dependency graph confirms Gateway auth checks are failing upstream while DB remains healthy.",
    confidence: 97,
  },
  rate_limit_misconfig: {
    playbook_key: "rollback_rate_limit",
    diagnosis:
      "Gateway is returning HTTP 429 Too Many Requests while downstream DB and Worker CPU stay idle, indicating an overly restrictive rate-limit configuration regression.",
    confidence: 95,
  },
  latency_spike: {
    playbook_key: "shed_latency_load",
    diagnosis:
      "Statistical Z-score detector flagged a severe p95 latency spike (>700ms vs baseline) on Orders API without downstream DB lock errors.",
    confidence: 91,
  },
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

async function runAiInvestigation(
  faultKey: FaultKey,
  context: {
    incident_id: string;
    root_node: string;
    impacted: string[];
    evidence: string[];
  },
  pastMatch: ActiveIncident["past_match"]
) {
  const tpl = DETERMINISTIC_TEMPLATES[faultKey];
  let aiModel = "deterministic-rca";
  let aiStatus: "live" | "no_key" | "error" = "no_key";
  let aiError: string | null = null;
  let diagnosis = tpl.diagnosis;
  let confidence = tpl.confidence;
  let playbookKey: PlaybookKey = tpl.playbook_key;

  const ai = getGeminiClient();
  if (ai) {
    try {
      const prompt = `You are Project SENTINEL, an autonomous SRE investigator.
Analyze this live incident telemetry and respond strictly in JSON.
Available playbook_key values: ${Object.keys(AUTHORIZED_PLAYBOOKS).join(", ")}.
Incident context:
${JSON.stringify(context, null, 2)}`;

      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: prompt,
        config: {
          systemInstruction:
            "Provide concise, grounded root-cause analysis in at most 2 sentences and select the single safest authorized playbook_key.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              diagnosis: {
                type: Type.STRING,
                description: "Root-cause diagnosis in at most 2 sentences.",
              },
              confidence: {
                type: Type.INTEGER,
                description: "Confidence score from 50 to 99.",
              },
              playbook_key: {
                type: Type.STRING,
                description: "One of the authorized playbook keys.",
              },
            },
            required: ["diagnosis", "confidence", "playbook_key"],
          },
        },
      });

      const rawText = (response.text ?? "").trim();
      const parsed = JSON.parse(rawText) as {
        diagnosis?: string;
        confidence?: number;
        playbook_key?: string;
      };

      if (
        typeof parsed.diagnosis === "string" &&
        parsed.diagnosis.trim().length > 0 &&
        typeof parsed.playbook_key === "string" &&
        parsed.playbook_key in AUTHORIZED_PLAYBOOKS
      ) {
        diagnosis = parsed.diagnosis.trim();
        confidence = Math.max(50, Math.min(99, Number(parsed.confidence ?? confidence)));
        playbookKey = parsed.playbook_key as PlaybookKey;
        aiModel = "gemini-4-hydrogen";
        aiStatus = "live";
      } else {
        aiStatus = "error";
        aiError = "Gemini response did not match authorized playbook schema; used deterministic RCA.";
      }
    } catch (err) {
      aiStatus = "error";
      aiError = err instanceof Error ? err.message : String(err);
    }
  } else {
    aiError = "GEMINI_API_KEY not set in environment; running deterministic dependency-graph RCA.";
  }

  const pb = AUTHORIZED_PLAYBOOKS[playbookKey];
  const evalChecks = [
    playbookKey in AUTHORIZED_PLAYBOOKS,
    context.evidence.length >= 2,
    diagnosis.trim().length > 0,
    pb.risk === "LOW_RISK" || pb.risk === "SENSITIVE",
  ];
  const evalScore = Math.round((evalChecks.filter(Boolean).length / evalChecks.length) * 100);

  if (pastMatch) {
    diagnosis += ` [Knowledge Base match: ${pastMatch.id} resolved via '${pastMatch.action_executed}' in ${pastMatch.mttr_seconds}s.]`;
  }

  return {
    ai_model: aiModel,
    ai_status: aiStatus,
    ai_error: aiError,
    diagnosis,
    confidence,
    eval_score: evalScore,
    playbook_key: playbookKey,
    playbook_cmd: pb.cmd,
    risk_tier: pb.risk,
    action_summary: pb.summary,
    alt_cmd: pb.alt_cmd,
    alt_summary: pb.alt_summary,
  };
}

function normalizeFaultKey(input: string): FaultKey | null {
  const map: Record<string, FaultKey> = {
    db_lock: "db_lock",
    db_pool: "db_lock",
    memory_pressure: "memory_pressure",
    memory_leak: "memory_pressure",
    auth_crash: "auth_crash",
    worker_crash: "auth_crash",
    rate_limit_misconfig: "rate_limit_misconfig",
    bad_rate_limit: "rate_limit_misconfig",
    latency_spike: "latency_spike",
  };
  return map[input] ?? null;
}

// ==============================================================================
// 4. VERCEL-COMPATIBLE SENTINEL ENGINE + PERSISTENT STATE STORE
// ==============================================================================
class SentinelEngine {
  readonly host = new HostMetricsCollector();
  readonly graph = new ServiceDependencyGraph();
  private state: PersistedSnapshot;

  constructor() {
    this.state = this.loadOrSeed();
  }

  private createDefaultState(): PersistedSnapshot {
    const now = nowStamp();
    const hostSample = this.host.sample(0);
    return {
      orders: [
        { id: 1, item: "Cloud GPU Node A1", status: "FULFILLED", created_at: now },
        { id: 2, item: "Managed PostgreSQL Pool", status: "ACTIVE", created_at: now },
        { id: 3, item: "Edge API Gateway Route", status: "VERIFIED", created_at: now },
      ],
      incidents: [
        {
          id: "INC-1002",
          created_at: "Baseline Seed",
          fault_type: "memory_pressure",
          priority: "P2 HIGH",
          service: "worker",
          symptom: "Worker heap grew +160 MB above rolling baseline (Z=3.4)",
          diagnosis: "Unbounded async buffer retained processed job payloads.",
          ai_model: "deterministic-rca",
          ai_eval_score: 92,
          action_executed: "drain_worker_buffer + GC sweep",
          verification: "PASSED (memory restored)",
          mttr_seconds: 7.4,
        },
        {
          id: "INC-1001",
          created_at: "Baseline Seed",
          fault_type: "db_lock",
          priority: "P1 CRITICAL",
          service: "db",
          symptom: "HTTP 503 on /target/api/orders (p95 > 1200ms)",
          diagnosis: "SQLite write-lock contention starved connection pool.",
          ai_model: "deterministic-rca",
          ai_eval_score: 94,
          action_executed: "recycle_db_pool + WAL checkpoint",
          verification: "PASSED (3/3 probes 200 OK)",
          mttr_seconds: 6.8,
        },
      ],
      phase: "healthy",
      step: 1,
      phaseUpdatedAt: Date.now(),
      policy: "auto",
      simulateFailedRecovery: false,
      dbLocked: false,
      authDown: false,
      rateLimitRpm: 5000,
      simulatedMemExtraMb: 0,
      artificialDelaySec: 0,
      recentTargetHits: [],
      customTargetUrl: "",
      customTargetStatus: null,
      lastCustomProbeAt: 0,
      activeIncident: null,
      previousSnapshot: null,
      incidentCounter: 1002,
      latWindow: [],
      memWindow: [hostSample.mem_used_mb],
      endpoints: [
        { path: "GET /target/health", desc: "Liveness & dependency readiness", code: 200, latency: 1.5, state: "healthy" },
        { path: "GET /target/api/orders", desc: "Reads target_orders table", code: 200, latency: 1.8, state: "healthy" },
        { path: "POST /target/api/auth", desc: "Validates JWT via Auth module", code: 200, latency: 1.4, state: "healthy" },
        { path: "POST /target/api/jobs", desc: "Dispatches task to Async Worker", code: 200, latency: 1.6, state: "healthy" },
      ],
      logs: [
        {
          ts: nowTime(),
          level: "INFO",
          msg: `SENTINEL engine initialized (${this.graph.engine} graph, ${IS_VERCEL ? "Vercel serverless" : "Node server"} mode).`,
        },
      ],
      latestMetrics: {
        ...hostSample,
        latency_ms: 1.6,
        err_rate: 0,
        z_score_latency: 0,
        z_score_memory: 0,
        anomaly_status: "NORMAL_VARIATION",
      },
    };
  }

  private loadOrSeed(): PersistedSnapshot {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, "utf-8");
        if (raw.trim()) {
          return JSON.parse(raw) as PersistedSnapshot;
        }
      }
    } catch {
      // Fallback to fresh seed if store is corrupted
    }
    const seeded = this.createDefaultState();
    this.persist(seeded);
    return seeded;
  }

  private syncFromStore(): void {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, "utf-8");
        if (raw.trim()) {
          this.state = JSON.parse(raw) as PersistedSnapshot;
        }
      }
    } catch {
      // Keep current in-memory state if read fails
    }
  }

  private persist(target: PersistedSnapshot = this.state): void {
    try {
      fs.writeFileSync(STORE_PATH, JSON.stringify(target), "utf-8");
    } catch {
      // Ignore write issues on constrained filesystems
    }
  }

  private addLog(level: LogEntry["level"], msg: string): void {
    this.state.logs.push({ ts: nowTime(), level, msg });
    if (this.state.logs.length > 100) {
      this.state.logs.shift();
    }
  }

  private zScore(series: number[], value: number): number {
    if (series.length < 4) return 0;
    const mean = series.reduce((a, b) => a + b, 0) / series.length;
    const variance = series.reduce((a, x) => a + (x - mean) ** 2, 0) / series.length;
    let std = Math.sqrt(variance);
    if (std < 1) std = Math.max(1, mean * 0.15);
    return Number(((value - mean) / std).toFixed(2));
  }

  private findSimilar(faultType: string) {
    const match = this.state.incidents.find(
      (inc) => inc.fault_type === faultType && inc.verification.startsWith("PASSED")
    );
    if (!match) return null;
    return {
      id: match.id,
      diagnosis: match.diagnosis,
      action_executed: match.action_executed,
      verification: match.verification,
      mttr_seconds: match.mttr_seconds,
    };
  }

  checkGatewayRateLimit(): boolean {
    this.syncFromStore();
    const now = Date.now() / 1000;
    this.state.recentTargetHits.push(now);
    this.state.recentTargetHits = this.state.recentTargetHits.filter((t) => now - t < 60);
    if (this.state.recentTargetHits.length > 200) {
      this.state.recentTargetHits = this.state.recentTargetHits.slice(-200);
    }
    const exceeded = this.state.recentTargetHits.length > this.state.rateLimitRpm;
    this.persist();
    return exceeded;
  }

  private checkRateLimitInMemory(): boolean {
    const now = Date.now() / 1000;
    this.state.recentTargetHits.push(now);
    this.state.recentTargetHits = this.state.recentTargetHits.filter((t) => now - t < 60);
    if (this.state.recentTargetHits.length > 200) {
      this.state.recentTargetHits = this.state.recentTargetHits.slice(-200);
    }
    return this.state.recentTargetHits.length > this.state.rateLimitRpm;
  }

  async probeLocalTarget(): Promise<EndpointProbe[]> {
    const routes = [
      {
        path: "GET /target/health",
        desc: "Liveness & dependency readiness",
        run: async () => {
          if (this.checkRateLimitInMemory()) return 429;
          if (this.state.authDown || this.state.dbLocked) return 503;
          return 200;
        },
      },
      {
        path: "GET /target/api/orders",
        desc: "Reads target_orders table",
        run: async () => {
          if (this.checkRateLimitInMemory()) return 429;
          if (this.state.artificialDelaySec > 0) {
            await new Promise((r) => setTimeout(r, Math.min(350, this.state.artificialDelaySec * 400)));
          }
          if (this.state.dbLocked) {
            await new Promise((r) => setTimeout(r, 120));
            return 503;
          }
          return 200;
        },
      },
      {
        path: "POST /target/api/auth",
        desc: "Validates JWT via Auth module",
        run: async () => {
          if (this.checkRateLimitInMemory()) return 429;
          if (this.state.authDown) return 503;
          return 200;
        },
      },
      {
        path: "POST /target/api/jobs",
        desc: "Dispatches task to Async Worker",
        run: async () => {
          if (this.checkRateLimitInMemory()) return 429;
          if (this.state.artificialDelaySec > 0) {
            await new Promise((r) => setTimeout(r, Math.min(350, this.state.artificialDelaySec * 400)));
          }
          if (this.state.simulatedMemExtraMb > 0) return 503;
          return 200;
        },
      },
    ];

    const results: EndpointProbe[] = [];
    for (const r of routes) {
      const t0 = performance.now();
      const code = await r.run();
      const rawMs = performance.now() - t0;
      const reportedMs =
        this.state.artificialDelaySec > 0 && (r.path.includes("orders") || r.path.includes("jobs"))
          ? Number((rawMs + this.state.artificialDelaySec * 600).toFixed(1))
          : Number(Math.max(1.1, rawMs).toFixed(1));
      results.push({
        path: r.path,
        desc: r.desc,
        code,
        latency: reportedMs,
        state: code === 200 ? "healthy" : code === 429 ? "degraded" : "down",
      });
    }
    return results;
  }

  async probeCustomUrl(force = false): Promise<void> {
    const urlStr = this.state.customTargetUrl.trim();
    if (!urlStr) {
      this.state.customTargetStatus = null;
      return;
    }
    if (!force && Date.now() - this.state.lastCustomProbeAt < 5000 && this.state.customTargetStatus) {
      return;
    }
    this.state.lastCustomProbeAt = Date.now();

    let parsed: URL;
    try {
      parsed = new URL(urlStr);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Only http:// and https:// URLs are supported");
      }
    } catch (err) {
      this.state.customTargetStatus = {
        url: urlStr,
        code: 0,
        latency_ms: 0,
        healthy: false,
        checked_at: nowTime(),
        error: err instanceof Error ? err.message : "Invalid URL",
      };
      return;
    }

    const t0 = performance.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const resp = await fetch(parsed.toString(), {
        headers: { "User-Agent": "Project-SENTINEL/1.0" },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const ms = Number((performance.now() - t0).toFixed(1));
      this.state.customTargetStatus = {
        url: parsed.toString(),
        code: resp.status,
        latency_ms: ms,
        healthy: resp.status >= 200 && resp.status < 400,
        checked_at: nowTime(),
        error: resp.status >= 400 ? `HTTP ${resp.status}` : null,
      };
    } catch (err) {
      const ms = Number((performance.now() - t0).toFixed(1));
      this.state.customTargetStatus = {
        url: parsed.toString(),
        code: 0,
        latency_ms: ms,
        healthy: false,
        checked_at: nowTime(),
        error: (err instanceof Error ? err.message : String(err)).slice(0, 80),
      };
    }
  }

  private async runProbeSample(logManual = false): Promise<void> {
    const eps = await this.probeLocalTarget();
    await this.probeCustomUrl(logManual);

    const hostSample = this.host.sample(this.state.simulatedMemExtraMb);
    const avgLat = Number((eps.reduce((s, e) => s + e.latency, 0) / Math.max(1, eps.length)).toFixed(1));
    const failed = eps.filter((e) => e.code !== 200).length;
    const errRate = Number(((failed / Math.max(1, eps.length)) * 100).toFixed(1));

    if (this.state.latWindow.length === 0 && errRate === 0) {
      this.state.latWindow = Array(8).fill(avgLat);
    }
    if (this.state.memWindow.length === 0) {
      this.state.memWindow = Array(8).fill(hostSample.mem_used_mb);
    }
    const zLat = this.zScore(this.state.latWindow, avgLat);
    const zMem = this.zScore(this.state.memWindow, hostSample.mem_used_mb);

    if ((this.state.phase === "healthy" || this.state.phase === "recovered") && errRate === 0 && Math.abs(zLat) < 2.5) {
      this.state.latWindow.push(avgLat);
      if (this.state.latWindow.length > 30) this.state.latWindow.shift();
      this.state.memWindow.push(hostSample.mem_used_mb);
      if (this.state.memWindow.length > 30) this.state.memWindow.shift();
    }

    let anomalyStatus: "NORMAL_VARIATION" | "WARNING_DRIFT" | "CRITICAL_INCIDENT" = "NORMAL_VARIATION";
    if (errRate > 0 || zLat >= 3.0 || zMem >= 3.0 || this.state.simulatedMemExtraMb > 120) {
      anomalyStatus = "CRITICAL_INCIDENT";
    } else if (zLat >= 2.0 || zMem >= 2.0) {
      anomalyStatus = "WARNING_DRIFT";
    }

    this.state.endpoints = eps;
    this.state.latestMetrics = {
      ...hostSample,
      latency_ms: avgLat,
      err_rate: errRate,
      z_score_latency: zLat,
      z_score_memory: zMem,
      anomaly_status: anomalyStatus,
    };

    if (logManual) {
      if (errRate > 0) {
        this.addLog("WARN", `Manual probe: ${failed}/${eps.length} target routes degraded (avg ${avgLat}ms).`);
      } else {
        this.addLog("INFO", `Manual probe completed: all 4 target routes returned 200 OK (avg ${avgLat}ms).`);
      }
    }
  }

  private async advanceLifecycleIfReady(): Promise<void> {
    const inc = this.state.activeIncident;
    if (!inc) return;

    if (
      this.state.phase === "investigating" &&
      this.state.policy === "auto" &&
      inc.risk_tier !== "SENSITIVE" &&
      Date.now() - this.state.phaseUpdatedAt >= 1200
    ) {
      await this.executeRecoveryInternal(false);
      return;
    }

    if (this.state.phase === "recovering") {
      this.state.phase = "verifying";
      this.state.step = 6;
      this.state.phaseUpdatedAt = Date.now();
    }

    if (this.state.phase === "verifying") {
      await this.runSingleVerificationProbe();
    }
  }

  private async runSingleVerificationProbe(): Promise<void> {
    const inc = this.state.activeIncident;
    if (!inc) return;
    if (inc.verification_probes.length >= 3) return;

    const idx = inc.verification_probes.length + 1;
    const eps = await this.probeLocalTarget();
    this.state.endpoints = eps;
    const all200 = eps.every((e) => e.code === 200);
    const avgMs = Number((eps.reduce((s, e) => s + e.latency, 0) / Math.max(1, eps.length)).toFixed(1));
    const ok = all200 && avgMs < 250;

    inc.verification_probes.push({ probe: idx, ok, avg_ms: avgMs });
    this.addLog(
      ok ? "OK" : "ERROR",
      `[${inc.id}] Verification Probe ${idx}/3: ${ok ? "200 OK" : "FAILED"} (avg ${avgMs}ms)`
    );

    if (inc.verification_probes.length >= 3) {
      if (inc.verification_probes.every((p) => p.ok)) {
        const mttr = Number(Math.max(1.2, Date.now() / 1000 - inc.started_at).toFixed(1));
        this.state.step = 7;
        this.state.phase = "recovered";
        this.state.phaseUpdatedAt = Date.now();

        const actionUsed = inc.recovery_attempts > 1 ? inc.alt_summary : inc.action_summary;
        this.state.incidents.unshift({
          id: inc.id,
          created_at: inc.created_at,
          fault_type: inc.fault_type,
          priority: inc.priority,
          service: inc.root_node,
          symptom: inc.symptom,
          diagnosis: inc.diagnosis,
          ai_model: inc.ai_model,
          ai_eval_score: inc.eval_score,
          action_executed: actionUsed,
          verification: `PASSED (3/3 probes OK, ${avgMs}ms)`,
          mttr_seconds: mttr,
        });
        if (this.state.incidents.length > 30) {
          this.state.incidents = this.state.incidents.slice(0, 30);
        }
        this.addLog("OK", `[${inc.id}] Recovery VERIFIED! Incident saved (MTTR ${mttr}s).`);
        this.state.activeIncident = null;
      } else {
        this.state.phase = "verification_failed";
        this.state.phaseUpdatedAt = Date.now();
        this.addLog(
          "ERROR",
          `[${inc.id}] Post-recovery verification FAILED! Alternative strategy recommended: ${inc.alt_cmd}`
        );
      }
    }
  }

  async injectFault(rawFaultType: string) {
    this.syncFromStore();
    const faultType = normalizeFaultKey(rawFaultType);
    if (!faultType) {
      return { ok: false, error: `Unknown fault_type: ${rawFaultType}` };
    }

    this.state.previousSnapshot = {
      dbLocked: this.state.dbLocked,
      authDown: this.state.authDown,
      rateLimitRpm: this.state.rateLimitRpm,
      artificialDelaySec: this.state.artificialDelaySec,
      simulatedMemExtraMb: this.state.simulatedMemExtraMb,
    };

    if (faultType === "db_lock") {
      this.state.dbLocked = true;
      this.addLog("WARN", "Fault injected: DB pool write-lock enabled on /target/api/orders.");
    } else if (faultType === "memory_pressure") {
      this.state.simulatedMemExtraMb = 160;
      this.state.artificialDelaySec = 0.25;
      this.addLog("WARN", "Fault injected: Async Worker allocated 160 MB unreleased buffer.");
    } else if (faultType === "auth_crash") {
      this.state.authDown = true;
      this.addLog("WARN", "Fault injected: Auth Service process stopped (HTTP 503).");
    } else if (faultType === "rate_limit_misconfig") {
      this.state.rateLimitRpm = 2;
      this.state.recentTargetHits = [];
      this.addLog("WARN", "Fault injected: Gateway rate limit misconfigured to 2 RPM (429 storm).");
    } else if (faultType === "latency_spike") {
      this.state.artificialDelaySec = 0.75;
      this.addLog("WARN", "Fault injected: +750ms latency degradation on /target/api/orders.");
    }

    await this.runProbeSample(false);
    await this.startIncident(faultType);
    this.persist();
    return { ok: true, incident: this.state.activeIncident };
  }

  private async startIncident(faultType: FaultKey): Promise<void> {
    this.state.incidentCounter += 1;
    const incId = `INC-${this.state.incidentCounter}`;

    const rootMap: Record<FaultKey, [string, string, string]> = {
      db_lock: ["db", "P1 CRITICAL", "Orders API returning HTTP 503 due to DB lock"],
      memory_pressure: ["worker", "P2 HIGH", "Memory spike (+160 MB) above rolling baseline"],
      auth_crash: ["auth", "P1 CRITICAL", "Auth Service unreachable (HTTP 503)"],
      rate_limit_misconfig: ["gateway", "P1 CRITICAL", "Gateway rejecting legitimate traffic with HTTP 429"],
      latency_spike: ["orders", "P2 HIGH", "Latency Z-score exceeded threshold (>700ms)"],
    };

    const [rootNode, priority, symptom] = rootMap[faultType];
    const impacted = this.graph.upstreamDependents(rootNode);

    this.state.phase = "detected";
    this.state.step = 3;
    this.state.phaseUpdatedAt = Date.now();
    this.addLog("ERROR", `[${incId}] Anomaly detected (${priority}): ${symptom}`);

    const evidence = [
      `Root node isolated via ${this.graph.engine}: '${rootNode}' -> cascading impact on [${impacted.join(", ") || "none"}]`,
      `Metrics: CPU ${this.state.latestMetrics.cpu_pct}% | Mem ${this.state.latestMetrics.mem_used_mb} MB | Latency Z=${this.state.latestMetrics.z_score_latency}`,
      `Correlated alerts grouped into ${incId}: ${symptom}`,
    ];

    const pastMatch = this.findSimilar(faultType);
    const aiResult = await runAiInvestigation(
      faultType,
      { incident_id: incId, root_node: rootNode, impacted, evidence },
      pastMatch
    );

    this.state.phase = "investigating";
    this.state.step = 4;
    this.state.phaseUpdatedAt = Date.now();
    this.addLog(
      "AI",
      `[${incId}] ${aiResult.ai_model} RCA (Eval ${aiResult.eval_score}/100): ${aiResult.diagnosis}`
    );
    if (aiResult.ai_status === "error" && aiResult.ai_error) {
      this.addLog("WARN", `[${incId}] Gemini API notice: ${aiResult.ai_error}`);
    }

    this.state.activeIncident = {
      id: incId,
      started_at: Date.now() / 1000,
      created_at: nowStamp(),
      fault_type: faultType,
      priority,
      root_node: rootNode,
      impacted_nodes: impacted,
      symptom,
      evidence,
      past_match: pastMatch,
      recovery_attempts: 0,
      verification_probes: [],
      ...aiResult,
    };

    const requiresApproval = this.state.policy === "hitl" || aiResult.risk_tier === "SENSITIVE";
    if (requiresApproval) {
      this.state.phase = "awaiting_approval";
      this.state.phaseUpdatedAt = Date.now();
      const reason =
        aiResult.risk_tier === "SENSITIVE"
          ? "SENSITIVE operation safeguard"
          : "Human-in-the-Loop policy";
      this.addLog(
        "WARN",
        `[${incId}] Safeguard Gate (${reason}): waiting for operator approval to execute '${aiResult.playbook_key}'.`
      );
    }
  }

  private applyRemediation(faultType: FaultKey): void {
    if (faultType === "db_lock") {
      this.state.dbLocked = false;
    } else if (faultType === "memory_pressure") {
      this.state.simulatedMemExtraMb = 0;
      this.state.artificialDelaySec = 0;
    } else if (faultType === "auth_crash") {
      this.state.authDown = false;
    } else if (faultType === "rate_limit_misconfig") {
      this.state.rateLimitRpm = 5000;
      this.state.recentTargetHits = [];
    } else if (faultType === "latency_spike") {
      this.state.artificialDelaySec = 0;
    }
  }

  private async executeRecoveryInternal(useAlternative: boolean) {
    const inc = this.state.activeIncident;
    if (!inc) {
      return { ok: false, error: "No active incident" };
    }

    inc.recovery_attempts += 1;
    inc.verification_probes = [];
    this.state.phase = "recovering";
    this.state.step = 5;
    this.state.phaseUpdatedAt = Date.now();

    const cmdLabel = useAlternative ? inc.alt_cmd : inc.playbook_cmd;
    this.addLog(
      "INFO",
      `[${inc.id}] Executing controlled recovery (Attempt #${inc.recovery_attempts}): ${cmdLabel}`
    );

    if (this.state.simulateFailedRecovery && !useAlternative && inc.recovery_attempts === 1) {
      this.addLog("WARN", `[${inc.id}] Recovery action completed, starting 3-probe verification...`);
    } else {
      this.applyRemediation(inc.fault_type);
    }

    this.state.phase = "verifying";
    this.state.step = 6;
    await this.runSingleVerificationProbe();
    return { ok: true, incident_id: inc.id };
  }

  async executeRecovery(useAlternative = false) {
    this.syncFromStore();
    const res = await this.executeRecoveryInternal(useAlternative);
    await this.runProbeSample(false);
    this.persist();
    return res;
  }

  async rollback() {
    this.syncFromStore();
    if (!this.state.previousSnapshot) {
      return { ok: false, error: "No pre-remediation snapshot available" };
    }
    const snap = this.state.previousSnapshot;
    this.state.dbLocked = snap.dbLocked;
    this.state.authDown = snap.authDown;
    this.state.rateLimitRpm = snap.rateLimitRpm;
    this.state.artificialDelaySec = snap.artificialDelaySec;
    this.state.simulatedMemExtraMb = snap.simulatedMemExtraMb;
    this.addLog("WARN", "Operator triggered controlled rollback to pre-remediation snapshot.");
    await this.runProbeSample(false);
    this.persist();
    return { ok: true };
  }

  async resetHealthy() {
    this.syncFromStore();
    this.state.dbLocked = false;
    this.state.authDown = false;
    this.state.rateLimitRpm = 5000;
    this.state.simulatedMemExtraMb = 0;
    this.state.artificialDelaySec = 0;
    this.state.recentTargetHits = [];
    this.state.activeIncident = null;
    this.state.latWindow = [];
    this.state.memWindow = [];
    this.state.phase = "healthy";
    this.state.step = 1;
    this.state.phaseUpdatedAt = Date.now();
    this.addLog("INFO", "System reset to clean healthy baseline.");
    await this.runProbeSample(false);
    this.persist();
    return { ok: true };
  }

  async updateConfig(body: {
    policy?: string;
    simulate_failed_recovery?: unknown;
    custom_target_url?: unknown;
  }) {
    this.syncFromStore();
    if (body.policy === "auto" || body.policy === "hitl") {
      this.state.policy = body.policy;
      this.addLog("INFO", `Safeguard policy set to ${this.state.policy}.`);
    }
    if (typeof body.simulate_failed_recovery === "boolean") {
      this.state.simulateFailedRecovery = body.simulate_failed_recovery;
      this.addLog("INFO", `Simulate Failed Recovery = ${this.state.simulateFailedRecovery}.`);
    }
    if (typeof body.custom_target_url === "string") {
      this.state.customTargetUrl = body.custom_target_url.trim();
      await this.probeCustomUrl(true);
      this.addLog(
        "INFO",
        `External website monitor set to: ${this.state.customTargetUrl || "disabled"}.`
      );
    }
    this.persist();
  }

  async tickAndGetState(logManual = false) {
    this.syncFromStore();
    await this.advanceLifecycleIfReady();
    await this.runProbeSample(logManual);
    this.persist();
    return this.getStateView();
  }

  listOrders(): TargetOrder[] {
    this.syncFromStore();
    return this.state.orders;
  }

  isDbLocked(): boolean {
    this.syncFromStore();
    return this.state.dbLocked;
  }

  isAuthDown(): boolean {
    this.syncFromStore();
    return this.state.authDown;
  }

  getRateLimitRpm(): number {
    this.syncFromStore();
    return this.state.rateLimitRpm;
  }

  getArtificialDelaySec(): number {
    this.syncFromStore();
    return this.state.artificialDelaySec;
  }

  hasMemoryPressure(): boolean {
    this.syncFromStore();
    return this.state.simulatedMemExtraMb > 0;
  }

  private computeCostInsight() {
    const cpu = this.state.latestMetrics.cpu_pct;
    const mem = this.state.latestMetrics.mem_pct;
    if (mem > 80) {
      return {
        status: "SCALE_UP_WATCH" as const,
        message: `Memory at ${mem}% — monitor worker buffer allocation before scaling container RAM.`,
      };
    }
    if (cpu < 25 && mem < 55) {
      return {
        status: "OPTIMIZABLE" as const,
        message: `Avg host CPU is ${cpu}% — safe candidate for right-sizing dev/staging worker replicas (-25% compute cost).`,
      };
    }
    return {
      status: "BALANCED" as const,
      message: `Resource utilization balanced (CPU ${cpu}%, Mem ${mem}%).`,
    };
  }

  getStateView() {
    const incidents = this.state.incidents;
    const avgMttr = Number(
      (incidents.reduce((sum, i) => sum + i.mttr_seconds, 0) / Math.max(1, incidents.length)).toFixed(1)
    );
    return {
      phase: this.state.phase,
      step: this.state.step,
      policy: this.state.policy,
      simulate_failed_recovery: this.state.simulateFailedRecovery,
      graph_engine: this.graph.engine,
      graph: {
        nodes: this.graph.nodes,
        edges: this.graph.edges,
      },
      custom_target_url: this.state.customTargetUrl,
      metrics: this.state.latestMetrics,
      endpoints: this.state.endpoints,
      custom_target: this.state.customTargetStatus,
      active_incident: this.state.activeIncident,
      incidents,
      avg_mttr: avgMttr,
      cost_insight: this.computeCostInsight(),
      logs: [...this.state.logs],
      gemini_configured: Boolean(getGeminiClient()),
      deployment_target: IS_VERCEL ? "vercel" : "node-server",
    };
  }
}

// ==============================================================================
// 5. EXPRESS APP (VERCEL SERVERLESS + LOCAL SERVER)
// ==============================================================================
const ENGINE = new SentinelEngine();
const app = express();
app.use(express.json());

// SENTINEL API ROUTES
app.get("/api/sentinel/state", async (_req, res) => {
  const state = await ENGINE.tickAndGetState(false);
  res.json(state);
});

app.post("/api/sentinel/probe", async (_req, res) => {
  const state = await ENGINE.tickAndGetState(true);
  res.json({ ok: true, state });
});

app.post("/api/sentinel/fault", async (req, res) => {
  const faultType = String(req.body?.fault_type ?? "db_lock");
  const result = await ENGINE.injectFault(faultType);
  res.status(result.ok ? 200 : 400).json({ ...result, state: ENGINE.getStateView() });
});

app.post("/api/sentinel/recover", async (req, res) => {
  const useAlt = Boolean(req.body?.use_alternative);
  const result = await ENGINE.executeRecovery(useAlt);
  res.status(result.ok ? 200 : 400).json({ ...result, state: ENGINE.getStateView() });
});

app.post("/api/sentinel/rollback", async (_req, res) => {
  const result = await ENGINE.rollback();
  res.status(result.ok ? 200 : 400).json({ ...result, state: ENGINE.getStateView() });
});

app.post("/api/sentinel/reset", async (_req, res) => {
  const result = await ENGINE.resetHealthy();
  res.json({ ...result, state: ENGINE.getStateView() });
});

app.post("/api/sentinel/config", async (req, res) => {
  await ENGINE.updateConfig(req.body ?? {});
  res.json({ ok: true, state: ENGINE.getStateView() });
});

// LIVE MONITORED TARGET WEB APP ROUTES (/target/*)
app.get(["/target", "/target/"], (_req, res) => {
  const orders = ENGINE.listOrders();
  const dbLocked = ENGINE.isDbLocked();
  const authDown = ENGINE.isAuthDown();
  const rpm = ENGINE.getRateLimitRpm();
  const degraded = dbLocked || authDown || rpm < 50;
  const statusText = degraded ? "DEGRADED" : "HEALTHY";
  const rows = orders
    .map(
      (o) =>
        `<li style="padding:8px 0;border-bottom:1px solid #1e2a42;">#${o.id} — <strong>${o.item}</strong> (${o.status}) <span style="color:#64748b;font-size:12px;">${o.created_at}</span></li>`
    )
    .join("");
  res.type("html").send(`<!doctype html>
<html>
  <head><title>SentinelShop — Live Monitored Web Application</title></head>
  <body style="font-family:system-ui,sans-serif;background:#070b12;color:#e2e8f0;padding:32px;max-width:760px;margin:0 auto;">
    <h1 style="margin-bottom:8px;">SentinelShop — Live Monitored Web Application</h1>
    <p style="color:#94a3b8;margin-bottom:20px;">
      Status: <strong style="color:${degraded ? "#f87171" : "#34d399"};">${statusText}</strong>
      &nbsp;·&nbsp; Rate Limit: ${rpm} RPM
      &nbsp;·&nbsp; DB Lock: ${dbLocked ? "LOCKED" : "OK"}
      &nbsp;·&nbsp; Auth Service: ${authDown ? "DOWN" : "OK"}
    </p>
    <h3 style="margin-bottom:8px;">Live Orders Store</h3>
    <ul style="list-style:none;padding:0;margin:0 0 24px 0;">${rows}</ul>
    <p><a href="/" style="color:#60a5fa;text-decoration:none;">&larr; Return to Project SENTINEL Console</a></p>
  </body>
</html>`);
});

app.get("/target/health", (_req, res) => {
  if (ENGINE.checkGatewayRateLimit()) {
    res.status(429).json({ detail: "Rate limit exceeded at API Gateway" });
    return;
  }
  if (ENGINE.isAuthDown() || ENGINE.isDbLocked()) {
    res.status(503).json({
      status: "unhealthy",
      auth_down: ENGINE.isAuthDown(),
      db_locked: ENGINE.isDbLocked(),
    });
    return;
  }
  res.json({ status: "ok", service: "SentinelShop" });
});

app.get("/target/api/orders", async (_req, res) => {
  if (ENGINE.checkGatewayRateLimit()) {
    res.status(429).json({ detail: "Gateway rate limit exceeded (429)" });
    return;
  }
  const delay = ENGINE.getArtificialDelaySec();
  if (delay > 0) {
    await new Promise((r) => setTimeout(r, delay * 1000));
  }
  if (ENGINE.isDbLocked()) {
    await new Promise((r) => setTimeout(r, 350));
    res.status(503).json({ error: "Database write-lock contention (pool exhausted)" });
    return;
  }
  res.json({ orders: ENGINE.listOrders() });
});

app.post("/target/api/auth", (_req, res) => {
  if (ENGINE.checkGatewayRateLimit()) {
    res.status(429).json({ detail: "Gateway rate limit exceeded" });
    return;
  }
  if (ENGINE.isAuthDown()) {
    res.status(503).json({ error: "Auth Service container unavailable" });
    return;
  }
  res.json({ authenticated: true, role: "operator" });
});

app.post("/target/api/jobs", async (_req, res) => {
  if (ENGINE.checkGatewayRateLimit()) {
    res.status(429).json({ detail: "Gateway rate limit exceeded" });
    return;
  }
  const delay = ENGINE.getArtificialDelaySec();
  if (delay > 0) {
    await new Promise((r) => setTimeout(r, delay * 1000));
  }
  if (ENGINE.hasMemoryPressure()) {
    res.status(503).json({ error: "Async Worker memory pressure threshold exceeded" });
    return;
  }
  res.json({ queued: true, worker: "healthy" });
});

export default app;
