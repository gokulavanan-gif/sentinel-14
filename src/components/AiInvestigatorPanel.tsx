import type { ActiveIncident, CostInsight, SentinelPhase } from "../types/sentinel";

interface AiInvestigatorPanelProps {
  activeIncident: ActiveIncident | null;
  phase: SentinelPhase;
  policy: "auto" | "hitl";
  costInsight: CostInsight;
  geminiConfigured: boolean;
  onExecuteRecovery: (useAlternative: boolean) => void;
  onRollback: () => void;
  busy: boolean;
}

export function AiInvestigatorPanel({
  activeIncident,
  phase,
  policy,
  costInsight,
  geminiConfigured,
  onExecuteRecovery,
  onRollback,
  busy,
}: AiInvestigatorPanelProps) {
  const canApprove =
    activeIncident !== null &&
    (phase === "awaiting_approval" || phase === "investigating");
  const isVerificationFailed = activeIncident !== null && phase === "verification_failed";

  const statusText = (() => {
    if (!activeIncident) {
      return phase === "recovered" ? "Recovered · Verified" : "Idle · Watching";
    }
    if (phase === "awaiting_approval") return "Safeguard Gate · Awaiting Approval";
    if (phase === "verification_failed") return "Verification Failed · Fallback Ready";
    if (phase === "recovering" || phase === "verifying") return "Executing & Verifying";
    return `${activeIncident.confidence}% Confidence · Eval ${activeIncident.eval_score}/100`;
  })();

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[#1e2a42] bg-[#0d131f]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2a42] bg-[#131c2e]/50 px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef2ff]">
            <span>AI Incident Investigator &amp; Recovery Engine</span>
            <span className="text-[#64748b]">·</span>
            <span className="font-mono text-xs font-normal text-purple-300">
              {geminiConfigured ? "Gemini 4 Hydrogen" : "Deterministic RCA"}
            </span>
          </div>
          <p className="text-xs text-[#94a3b8]">
            Correlates metrics, topology, and historical SQLite incidents to propose verified remediation
          </p>
        </div>
        <span
          className={`font-mono text-xs font-medium ${
            !activeIncident
              ? "text-emerald-400"
              : phase === "verification_failed"
                ? "text-red-400"
                : phase === "awaiting_approval"
                  ? "text-amber-400"
                  : "text-purple-300"
          }`}
        >
          {statusText}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        {/* Root-Cause Analysis Box */}
        <div
          className={`rounded-lg border bg-[#070b12] p-3.5 ${
            phase === "verification_failed"
              ? "border-red-500/60"
              : activeIncident
                ? "border-purple-500/50"
                : phase === "recovered"
                  ? "border-emerald-500/50"
                  : "border-[#1e2a42]"
          }`}
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#64748b]">
            <span>ROOT-CAUSE ANALYSIS</span>
            <span>
              {activeIncident
                ? `${activeIncident.id} · ${activeIncident.priority} · ${activeIncident.root_node.toUpperCase()}`
                : "NO ACTIVE INCIDENT"}
            </span>
          </div>

          {activeIncident ? (
            <>
              <p className="text-sm leading-relaxed text-[#eef2ff]">{activeIncident.diagnosis}</p>

              {activeIncident.ai_status !== "live" && activeIncident.ai_error && (
                <div className="mt-2.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-[11px] text-amber-200">
                  AI Provider Notice ({activeIncident.ai_model}): {activeIncident.ai_error}
                </div>
              )}

              <ul className="mt-2.5 flex flex-col gap-1.5">
                {activeIncident.evidence.map((ev, idx) => (
                  <li
                    key={idx}
                    className="rounded-md border border-[#1e2a42] bg-[#0d131f] px-2.5 py-1.5 font-mono text-[11.5px] text-[#cbd5e1]"
                  >
                    <span className="mr-2 text-amber-400">!</span>
                    {ev}
                  </li>
                ))}
              </ul>

              {activeIncident.verification_probes.length > 0 && (
                <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-[#1e2a42] pt-2 font-mono text-[11px]">
                  <span className="text-[#94a3b8]">Verification Probes:</span>
                  {activeIncident.verification_probes.map((p) => (
                    <span key={p.probe} className={p.ok ? "text-emerald-400" : "text-red-400"}>
                      #{p.probe} {p.ok ? "200 OK" : "FAILED"} ({p.avg_ms}ms)
                    </span>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <p className="text-sm leading-relaxed text-[#cbd5e1]">
                All monitored routes under <code className="font-mono text-xs text-blue-300">/target/*</code> are
                operating within normal SLO thresholds. SENTINEL polls live endpoints every 2.5 seconds and computes
                rolling Z-scores on latency and host memory.
              </p>
              <ul className="mt-2.5 flex flex-col gap-1.5">
                <li className="rounded-md border border-[#1e2a42] bg-[#0d131f] px-2.5 py-1.5 font-mono text-[11.5px] text-[#94a3b8]">
                  <span className="mr-2 text-emerald-400">✓</span>
                  Gateway, Auth Service, Orders API, Async Worker, and SQLite Pool passing health checks
                </li>
                <li className="rounded-md border border-[#1e2a42] bg-[#0d131f] px-2.5 py-1.5 font-mono text-[11.5px] text-[#94a3b8]">
                  <span className="mr-2 text-emerald-400">✓</span>
                  Cost insight ({costInsight.status}): {costInsight.message}
                </li>
              </ul>
            </>
          )}
        </div>

        {/* Recovery Playbook & Controls */}
        <div className="flex flex-col gap-2.5 rounded-lg border border-[#2d3f63] bg-[#131c2e]/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
            <span className="text-[#94a3b8]">RECOMMENDED CONTROLLED RECOVERY PLAYBOOK</span>
            <span
              className={
                activeIncident?.risk_tier === "SENSITIVE" ? "text-amber-400" : "text-[#cbd5e1]"
              }
            >
              {activeIncident ? `Risk Tier: ${activeIncident.risk_tier}` : "Standby"}
            </span>
          </div>

          <div className="overflow-x-auto rounded-md border border-[#1e2a42] bg-[#070b12] px-3 py-2 font-mono text-xs text-sky-300">
            {activeIncident
              ? isVerificationFailed
                ? activeIncident.alt_cmd
                : activeIncident.playbook_cmd
              : "# Waiting for anomaly detection before selecting remediation playbook..."}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-xs text-[#94a3b8]">
              Policy:{" "}
              <strong className="text-[#eef2ff]">
                {policy === "auto" ? "Autonomous (gates SENSITIVE actions)" : "Human Approval Required"}
              </strong>
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canApprove || busy}
                onClick={() => onExecuteRecovery(false)}
                className="whitespace-nowrap shrink-0 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Execute Recovery Playbook
              </button>

              {isVerificationFailed && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onExecuteRecovery(true)}
                  className="whitespace-nowrap shrink-0 rounded-lg border border-amber-500/60 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/30 disabled:opacity-40"
                >
                  Run Alternative Strategy
                </button>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={onRollback}
                className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#0d131f] px-3 py-1.5 text-xs font-medium text-[#cbd5e1] transition-colors hover:border-blue-500 hover:text-white disabled:opacity-40"
              >
                Rollback Snapshot
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
