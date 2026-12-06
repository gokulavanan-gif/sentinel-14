export type SentinelPhase =
  | "healthy"
  | "detected"
  | "investigating"
  | "awaiting_approval"
  | "recovering"
  | "verifying"
  | "verification_failed"
  | "recovered";

export type FaultType =
  | "db_lock"
  | "memory_pressure"
  | "auth_crash"
  | "rate_limit_misconfig"
  | "latency_spike";

export interface SentinelMetrics {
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
}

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

export interface VerificationProbe {
  probe: number;
  ok: boolean;
  avg_ms: number;
}

export interface ActiveIncident {
  id: string;
  started_at: number;
  created_at: string;
  fault_type: FaultType;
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
  playbook_key: string;
  playbook_cmd: string;
  risk_tier: "LOW_RISK" | "SENSITIVE";
  action_summary: string;
  alt_cmd: string;
  alt_summary: string;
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

export interface LogEntry {
  ts: string;
  level: "INFO" | "WARN" | "ERROR" | "AI" | "OK";
  msg: string;
}

export interface CostInsight {
  status: "SCALE_UP_WATCH" | "OPTIMIZABLE" | "BALANCED";
  message: string;
}

export interface SentinelState {
  phase: SentinelPhase;
  step: number;
  policy: "auto" | "hitl";
  simulate_failed_recovery: boolean;
  graph_engine: string;
  graph: {
    nodes: string[];
    edges: Array<[string, string]>;
  };
  custom_target_url: string;
  metrics: SentinelMetrics;
  endpoints: EndpointProbe[];
  custom_target: CustomTargetStatus | null;
  active_incident: ActiveIncident | null;
  incidents: IncidentRecord[];
  avg_mttr: number;
  cost_insight: CostInsight;
  logs: LogEntry[];
  gemini_configured: boolean;
  deployment_target?: "vercel" | "node-server";
}
