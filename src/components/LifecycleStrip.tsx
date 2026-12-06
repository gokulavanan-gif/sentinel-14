import type { SentinelPhase } from "../types/sentinel";

interface LifecycleStripProps {
  currentStep: number;
  phase: SentinelPhase;
  onReset: () => void;
  busy: boolean;
}

const STEPS = [
  { step: 1, label: "01. Monitor", sub: "Live HTTP & OS probes" },
  { step: 2, label: "02. Fault", sub: "Controlled injection" },
  { step: 3, label: "03. Detect", sub: "Z-score & SLO alert" },
  { step: 4, label: "04. Investigate", sub: "Graph + Gemini RCA" },
  { step: 5, label: "05. Recover", sub: "Safeguard playbook" },
  { step: 6, label: "06. Verify", sub: "3-probe SLO check" },
  { step: 7, label: "07. Audit", sub: "Persisted to SQLite" },
];

export function LifecycleStrip({ currentStep, phase, onReset, busy }: LifecycleStripProps) {
  const isAlert = phase === "detected" || phase === "verification_failed" || phase === "awaiting_approval";

  const hintText = (() => {
    switch (phase) {
      case "healthy":
        return "Step 1 active: Monitored target routes and host telemetry are within normal SLO thresholds.";
      case "detected":
        return "Step 3 active: Real-time anomaly detected across target HTTP probes and telemetry.";
      case "investigating":
        return "Step 4 active: Traversing dependency graph and evaluating root-cause hypothesis.";
      case "awaiting_approval":
        return "Safeguard Gate active: Operator approval required before executing sensitive remediation.";
      case "recovering":
        return "Step 5 active: Executing controlled remediation playbook.";
      case "verifying":
        return "Step 6 active: Running 3 consecutive post-recovery verification probes.";
      case "verification_failed":
        return "Verification failed: Post-recovery probes did not pass SLO. Run alternative strategy or rollback.";
      case "recovered":
        return "Step 7 complete: Recovery verified and incident audit record committed to SQLite.";
    }
  })();

  return (
    <section className="rounded-xl border border-[#1e2a42] bg-[#0d131f] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold tracking-tight text-[#eef2ff]">
            Autonomous Operations Lifecycle
          </h2>
          <span className="text-xs text-[#64748b]">·</span>
          <span className="font-mono text-xs text-[#94a3b8]">7-Stage Verification Flow</span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-xs text-[#94a3b8]">{hintText}</span>
          <button
            type="button"
            onClick={onReset}
            disabled={busy}
            className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#131c2e] px-3 py-1.5 text-xs font-medium text-[#eef2ff] transition-colors hover:border-blue-500 hover:bg-[#182338] disabled:opacity-50"
          >
            Reset Baseline
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {STEPS.map((item) => {
          const isDone = item.step < currentStep || (phase === "recovered" && item.step === 7);
          const isCurrent = item.step === currentStep && !(phase === "recovered" && item.step === 7);

          let cardCls = "border-[#1e2a42] bg-[#131c2e]/70 text-[#94a3b8]";
          let labelCls = "text-[#94a3b8]";
          if (isDone) {
            cardCls = "border-emerald-500/40 bg-emerald-500/10 text-[#eef2ff]";
            labelCls = "text-emerald-400";
          } else if (isCurrent && isAlert) {
            cardCls = "border-red-500/70 bg-red-500/15 text-white";
            labelCls = "text-red-400";
          } else if (isCurrent) {
            cardCls = "border-blue-500/70 bg-blue-500/15 text-white";
            labelCls = "text-blue-400";
          }

          return (
            <div
              key={item.step}
              className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 transition-colors ${cardCls}`}
            >
              <span className={`font-mono text-xs font-semibold ${labelCls}`}>{item.label}</span>
              <span className="text-[11px] text-[#94a3b8]">{item.sub}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
