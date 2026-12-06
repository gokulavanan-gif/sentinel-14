interface StackContractModalProps {
  open: boolean;
  onClose: () => void;
}

export function StackContractModal({ open, onClose }: StackContractModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#03060c]/80 p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stack-modal-title"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col gap-4 overflow-y-auto rounded-xl border border-[#2d3f63] bg-[#0d131f] p-6">
        <div className="flex items-start justify-between gap-4 border-b border-[#1e2a42] pb-3">
          <div>
            <h2 id="stack-modal-title" className="text-lg font-semibold text-[#eef2ff]">
              Project SENTINEL — Connected Architecture &amp; API Contract
            </h2>
            <p className="text-xs text-[#94a3b8]">
              Vercel Serverless (api/index.ts) + Express + Directed Dependency Graph + Gemini 4 Hydrogen RCA + React Console
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#131c2e] px-3 py-1.5 text-xs font-medium text-[#eef2ff] hover:border-blue-500"
          >
            Close
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            {
              title: "Vercel Serverless + Express",
              desc: "Serves /api/sentinel/* and /target/* via api/index.ts on Vercel and server.ts locally.",
            },
            {
              title: "OS Telemetry + Probes",
              desc: "Measures host CPU, memory, and disk usage plus HTTP probe latency & Z-scores.",
            },
            {
              title: "Dependency DiGraph",
              desc: "Computes cascading upstream blast radius and isolates root-cause nodes.",
            },
            {
              title: "Gemini 4 Hydrogen RCA",
              desc: "Server-side @google/genai structured analysis with safeguard evaluation scoring.",
            },
            {
              title: "Persistent Audit Store",
              desc: "Stores target orders, active incident state, and recovery history across invocations.",
            },
            {
              title: "Safeguard & Rollback",
              desc: "Gates SENSITIVE operations, verifies 3 consecutive probes, and supports snapshot rollback.",
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-lg border border-[#1e2a42] bg-[#131c2e] p-3"
            >
              <div className="text-xs font-semibold text-cyan-300">{item.title}</div>
              <div className="mt-1 text-[11.5px] leading-relaxed text-[#94a3b8]">{item.desc}</div>
            </div>
          ))}
        </div>

        <div className="rounded-lg border border-[#1e2a42] bg-[#070b12] p-3.5">
          <div className="mb-2 flex items-center justify-between font-mono text-[11px] text-[#64748b]">
            <span>CONNECTED REST ENDPOINTS</span>
            <span>SAME-ORIGIN HTTP / JSON</span>
          </div>
          <pre className="overflow-x-auto font-mono text-[11.5px] leading-relaxed text-[#cbd5e1]">{`GET  /api/sentinel/state     -> Full state (metrics, endpoints, graph, active_incident, incidents, logs)
POST /api/sentinel/probe     -> Trigger immediate HTTP & host telemetry probe sweep
POST /api/sentinel/fault     -> { "fault_type": "db_lock" | "memory_pressure" | "auth_crash" | "rate_limit_misconfig" | "latency_spike" }
POST /api/sentinel/recover   -> { "use_alternative": boolean }
POST /api/sentinel/rollback  -> Restore pre-remediation target snapshot
POST /api/sentinel/reset     -> Restore healthy baseline
POST /api/sentinel/config    -> { "policy": "auto" | "hitl", "simulate_failed_recovery": boolean, "custom_target_url": string }
GET  /target/ & /target/api/* -> Live monitored SentinelShop application routes`}</pre>
        </div>
      </div>
    </div>
  );
}
