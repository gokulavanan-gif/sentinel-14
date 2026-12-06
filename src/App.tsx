import { useCallback, useEffect, useRef, useState } from "react";
import { AiInvestigatorPanel } from "./components/AiInvestigatorPanel";
import { DependencyTopology } from "./components/DependencyTopology";
import { IncidentHistoryTable } from "./components/IncidentHistoryTable";
import { KpiStrip } from "./components/KpiStrip";
import { LifecycleStrip } from "./components/LifecycleStrip";
import { LiveLogStream } from "./components/LiveLogStream";
import { StackContractModal } from "./components/StackContractModal";
import { TargetMonitorPanel } from "./components/TargetMonitorPanel";
import type { FaultType, SentinelState } from "./types/sentinel";

export default function App() {
  const [data, setData] = useState<SentinelState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stackOpen, setStackOpen] = useState(false);

  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [memHistory, setMemHistory] = useState<number[]>([]);
  const [latHistory, setLatHistory] = useState<number[]>([]);
  const [errHistory, setErrHistory] = useState<number[]>([]);

  const phaseRef = useRef<string>("healthy");

  const applyState = useCallback((next: SentinelState) => {
    setData(next);
    setError(null);
    phaseRef.current = next.phase;

    setCpuHistory((prev) => [...prev.slice(-11), next.metrics.cpu_pct]);
    setMemHistory((prev) => [...prev.slice(-11), next.metrics.mem_used_mb]);
    setLatHistory((prev) => [...prev.slice(-11), next.metrics.latency_ms]);
    setErrHistory((prev) => [...prev.slice(-11), next.metrics.err_rate]);
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch("/api/sentinel/state");
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as SentinelState;
      applyState(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach SENTINEL backend");
    }
  }, [applyState]);

  useEffect(() => {
    void fetchState();
    const timer = setInterval(() => {
      void fetchState();
    }, 1500);
    return () => clearInterval(timer);
  }, [fetchState]);

  const postAction = async (url: string, body?: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; state?: SentinelState };
      if (!res.ok || json.ok === false) {
        setError(json.error || `Request failed (${res.status})`);
      } else {
        setError(null);
      }
      if (json.state) {
        applyState(json.state);
      } else {
        await fetchState();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  };

  const handleInjectFault = (faultType: FaultType) => {
    void postAction("/api/sentinel/fault", { fault_type: faultType });
  };

  const handleRecover = (useAlternative: boolean) => {
    void postAction("/api/sentinel/recover", { use_alternative: useAlternative });
  };

  const handleRollback = () => {
    void postAction("/api/sentinel/rollback");
  };

  const handleReset = () => {
    void postAction("/api/sentinel/reset");
  };

  const handleProbeNow = () => {
    void postAction("/api/sentinel/probe");
  };

  const handlePolicyChange = (policy: "auto" | "hitl") => {
    void postAction("/api/sentinel/config", { policy });
  };

  const handleToggleSimulatedFailure = (simulate: boolean) => {
    void postAction("/api/sentinel/config", { simulate_failed_recovery: simulate });
  };

  const handleSaveCustomUrl = (customTargetUrl: string) => {
    void postAction("/api/sentinel/config", { custom_target_url: customTargetUrl });
  };

  const statusMeta = (() => {
    if (!data) return { label: "CONNECTING", color: "text-amber-400", dot: "bg-amber-400" };
    switch (data.phase) {
      case "healthy":
      case "recovered":
        return { label: "SYSTEM HEALTHY", color: "text-emerald-400", dot: "bg-emerald-400" };
      case "detected":
      case "verification_failed":
        return { label: "INCIDENT ACTIVE", color: "text-red-400", dot: "bg-red-400" };
      case "awaiting_approval":
        return { label: "AWAITING APPROVAL", color: "text-amber-400", dot: "bg-amber-400" };
      default:
        return { label: data.phase.toUpperCase(), color: "text-blue-400", dot: "bg-blue-400" };
    }
  })();

  const faultDisabled =
    data !== null &&
    data.phase !== "healthy" &&
    data.phase !== "recovered";

  return (
    <div className="bg-tech-grid min-h-screen bg-[#070b12] text-[#eef2ff]">
      {/* 3-Zone Top Bar */}
      <header className="border-b border-[#1e2a42] bg-[#0d131f]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1520px] items-center justify-between gap-8 px-6 py-3.5">
          <a
            href="#top"
            className="whitespace-nowrap shrink-0 text-base font-bold tracking-tight text-[#eef2ff]"
          >
            Project SENTINEL
          </a>

          <nav className="hidden items-center gap-6 text-sm font-medium text-[#94a3b8] md:flex">
            <a href="#lifecycle" className="whitespace-nowrap shrink-0 transition-colors hover:text-white">
              Lifecycle
            </a>
            <a href="#telemetry" className="whitespace-nowrap shrink-0 transition-colors hover:text-white">
              Telemetry
            </a>
            <a href="#topology" className="whitespace-nowrap shrink-0 transition-colors hover:text-white">
              Topology
            </a>
            <a href="#investigator" className="whitespace-nowrap shrink-0 transition-colors hover:text-white">
              Investigator
            </a>
            <a href="#audit" className="whitespace-nowrap shrink-0 transition-colors hover:text-white">
              Audit
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setStackOpen(true)}
              className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#131c2e] px-4 py-2 text-xs font-semibold text-[#eef2ff] transition-colors hover:border-blue-500 hover:bg-[#182338]"
            >
              Stack &amp; API Contract
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto flex max-w-[1520px] flex-col gap-4.5 px-6 py-5 pb-12">
        {/* Workspace Control Strip */}
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#1e2a42] bg-[#0d131f] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <span className={`inline-flex items-center gap-2 font-mono text-xs font-semibold ${statusMeta.color}`}>
              <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
              {statusMeta.label}
            </span>
            <span className="text-[#64748b]">·</span>
            <span className="text-xs text-[#94a3b8]">
              Autonomous Operations, Dependency-Graph RCA &amp; Controlled Recovery
            </span>
            {data && (
              <>
                <span className="text-[#64748b]">·</span>
                <span className="font-mono text-xs text-[#94a3b8]">
                  {data.deployment_target === "vercel" ? "Vercel Serverless" : "Express"} +{" "}
                  {data.gemini_configured ? "Gemini 4 Hydrogen" : "Deterministic RCA"}
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Safeguard Policy Toggle */}
            <div className="flex items-center rounded-lg border border-[#1e2a42] bg-[#131c2e] p-0.5">
              <button
                type="button"
                disabled={!data || busy}
                onClick={() => handlePolicyChange("auto")}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  data?.policy !== "hitl"
                    ? "bg-blue-600 text-white"
                    : "text-[#94a3b8] hover:text-white"
                }`}
              >
                Autonomous Recovery
              </button>
              <button
                type="button"
                disabled={!data || busy}
                onClick={() => handlePolicyChange("hitl")}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  data?.policy === "hitl"
                    ? "bg-blue-600 text-white"
                    : "text-[#94a3b8] hover:text-white"
                }`}
              >
                Human Approval
              </button>
            </div>

            {/* Simulate Failed Recovery Toggle */}
            <button
              type="button"
              disabled={!data || busy}
              onClick={() => handleToggleSimulatedFailure(!(data?.simulate_failed_recovery ?? false))}
              className={`whitespace-nowrap shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                data?.simulate_failed_recovery
                  ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                  : "border-[#2d3f63] bg-[#131c2e] text-[#94a3b8] hover:text-white"
              }`}
            >
              Simulate Failed Verification: {data?.simulate_failed_recovery ? "ON" : "OFF"}
            </button>
          </div>
        </section>

        {error && (
          <div className="rounded-xl border border-red-500/50 bg-red-500/10 px-4 py-3 font-mono text-xs text-red-200">
            Backend notice: {error}
          </div>
        )}

        {!data ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-28 animate-pulse rounded-xl border border-[#1e2a42] bg-[#0d131f]"
              />
            ))}
          </div>
        ) : (
          <>
            <div id="lifecycle">
              <LifecycleStrip
                currentStep={data.step}
                phase={data.phase}
                onReset={handleReset}
                busy={busy}
              />
            </div>

            <div id="telemetry">
              <KpiStrip
                metrics={data.metrics}
                avgMttr={data.avg_mttr}
                incidentCount={data.incidents.length}
                costInsight={data.cost_insight}
                cpuHistory={cpuHistory}
                memHistory={memHistory}
                latHistory={latHistory}
                errHistory={errHistory}
              />
            </div>

            <section id="topology" className="grid grid-cols-1 gap-4.5 lg:grid-cols-[1.15fr_1fr]">
              <TargetMonitorPanel
                endpoints={data.endpoints}
                customTargetUrl={data.custom_target_url}
                customTarget={data.custom_target}
                faultDisabled={faultDisabled}
                onProbeNow={handleProbeNow}
                onInjectFault={handleInjectFault}
                onSaveCustomUrl={handleSaveCustomUrl}
                busy={busy}
              />

              <DependencyTopology
                graphEngine={data.graph_engine}
                edges={data.graph.edges}
                activeIncident={data.active_incident}
                phase={data.phase}
              />
            </section>

            <section id="investigator" className="grid grid-cols-1 gap-4.5 lg:grid-cols-[1.15fr_1fr]">
              <AiInvestigatorPanel
                activeIncident={data.active_incident}
                phase={data.phase}
                policy={data.policy}
                costInsight={data.cost_insight}
                geminiConfigured={data.gemini_configured}
                onExecuteRecovery={handleRecover}
                onRollback={handleRollback}
                busy={busy}
              />

              <LiveLogStream logs={data.logs} />
            </section>

            <div id="audit">
              <IncidentHistoryTable incidents={data.incidents} />
            </div>
          </>
        )}
      </main>

      <StackContractModal open={stackOpen} onClose={() => setStackOpen(false)} />
    </div>
  );
}
