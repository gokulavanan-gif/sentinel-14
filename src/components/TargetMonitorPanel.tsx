import { useState } from "react";
import type { CustomTargetStatus, EndpointProbe, FaultType } from "../types/sentinel";

interface TargetMonitorPanelProps {
  endpoints: EndpointProbe[];
  customTargetUrl: string;
  customTarget: CustomTargetStatus | null;
  faultDisabled: boolean;
  onProbeNow: () => void;
  onInjectFault: (faultType: FaultType) => void;
  onSaveCustomUrl: (url: string) => void;
  busy: boolean;
}

const FAULTS: Array<{ key: FaultType; title: string; desc: string }> = [
  {
    key: "db_lock",
    title: "1. Exhaust SQLite / DB Lock",
    desc: "Blocks /target/api/orders & /target/health with HTTP 503",
  },
  {
    key: "memory_pressure",
    title: "2. Trigger Memory Leak Spike",
    desc: "Allocates 160 MB buffer in Worker & blocks /target/api/jobs",
  },
  {
    key: "auth_crash",
    title: "3. Crash Auth Service",
    desc: "Stops Auth module (HTTP 503 on /target/api/auth & /health)",
  },
  {
    key: "rate_limit_misconfig",
    title: "4. Corrupt Gateway Rate Limit",
    desc: "Sets Gateway limit to 2 RPM causing HTTP 429 storm",
  },
  {
    key: "latency_spike",
    title: "5. Inject Latency Spike",
    desc: "Adds +750 ms delay to trigger Z-score anomaly detector",
  },
];

export function TargetMonitorPanel({
  endpoints,
  customTargetUrl,
  customTarget,
  faultDisabled,
  onProbeNow,
  onInjectFault,
  onSaveCustomUrl,
  busy,
}: TargetMonitorPanelProps) {
  const [viewMode, setViewMode] = useState<"endpoints" | "preview">("endpoints");
  const [urlDraft, setUrlDraft] = useState(customTargetUrl);

  const anyDown = endpoints.some((e) => e.code !== 200);
  const badCode = endpoints.find((e) => e.code !== 200)?.code ?? 200;

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[#1e2a42] bg-[#0d131f]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2a42] bg-[#131c2e]/50 px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef2ff]">
            <span>Monitored Web Application</span>
            <span className="text-[#64748b]">·</span>
            <span className="font-mono text-xs font-normal text-blue-300">SentinelShop (/target/)</span>
          </div>
          <p className="text-xs text-[#94a3b8]">
            Live HTTP probe results, external URL monitor, and controlled failure injection
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-[#1e2a42] bg-[#070b12] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("endpoints")}
              className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "endpoints"
                  ? "bg-blue-600 text-white"
                  : "text-[#94a3b8] hover:text-[#eef2ff]"
              }`}
            >
              Endpoint Probes
            </button>
            <button
              type="button"
              onClick={() => setViewMode("preview")}
              className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                viewMode === "preview"
                  ? "bg-blue-600 text-white"
                  : "text-[#94a3b8] hover:text-[#eef2ff]"
              }`}
            >
              Live /target/ App
            </button>
          </div>
          <button
            type="button"
            onClick={onProbeNow}
            disabled={busy}
            className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#131c2e] px-3 py-1.5 text-xs font-medium text-[#eef2ff] transition-colors hover:border-blue-500 hover:bg-[#182338] disabled:opacity-50"
          >
            Probe Now
          </button>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3.5 p-4">
        {/* Live Target App Box */}
        <div className="overflow-hidden rounded-lg border border-[#1e2a42] bg-[#070b12]">
          <div className="flex items-center justify-between gap-3 border-b border-[#1e2a42] bg-[#131c2e] px-3 py-2">
            <div className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#2d3f63]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#2d3f63]" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#2d3f63]" />
            </div>
            <div className="flex flex-1 items-center justify-between rounded-md border border-[#1e2a42] bg-[#070b12] px-2.5 py-1 font-mono text-[11.5px] text-[#94a3b8]">
              <span className="truncate">/target/ — SentinelShop Live Express Target</span>
              <span
                className={`ml-2 shrink-0 font-semibold ${
                  anyDown
                    ? badCode === 429
                      ? "text-amber-400"
                      : "text-red-400"
                    : "text-emerald-400"
                }`}
              >
                {anyDown ? `${badCode} DEGRADED` : "200 HEALTHY"}
              </span>
            </div>
          </div>

          {viewMode === "endpoints" ? (
            <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2">
              {endpoints.length === 0 ? (
                <div className="col-span-2 py-6 text-center font-mono text-xs text-[#64748b]">
                  Waiting for initial probe sweep...
                </div>
              ) : (
                endpoints.map((ep) => {
                  const tileBorder =
                    ep.state === "down"
                      ? "border-red-500/50 bg-red-500/10"
                      : ep.state === "degraded"
                        ? "border-amber-500/50 bg-amber-500/10"
                        : "border-[#1e2a42] bg-[#0d131f]";
                  const codeColor =
                    ep.code === 200
                      ? "text-emerald-400"
                      : ep.code === 429
                        ? "text-amber-400"
                        : "text-red-400";
                  return (
                    <div
                      key={ep.path}
                      className={`flex flex-col gap-1 rounded-lg border p-3 transition-colors ${tileBorder}`}
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-xs">
                        <span className="truncate font-semibold text-[#eef2ff]">{ep.path}</span>
                        <span className={`shrink-0 font-semibold tabular-nums ${codeColor}`}>
                          {ep.code} · {ep.latency} ms
                        </span>
                      </div>
                      <span className="text-[11px] text-[#94a3b8]">{ep.desc}</span>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="h-[220px] w-full bg-[#070b12]">
              <iframe
                title="SentinelShop Live Target"
                src="/target/"
                className="h-full w-full border-0"
              />
            </div>
          )}
        </div>

        {/* External Website Monitor */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSaveCustomUrl(urlDraft.trim());
          }}
          className="flex flex-col gap-2 rounded-lg border border-[#1e2a42] bg-[#131c2e]/40 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="customUrlInput" className="text-xs font-medium text-[#cbd5e1]">
              External Website Probe Target (Optional)
            </label>
            {customTarget ? (
              <span
                className={`font-mono text-[11px] ${
                  customTarget.healthy ? "text-emerald-400" : "text-red-400"
                }`}
              >
                {customTarget.healthy ? `HTTP ${customTarget.code}` : customTarget.error || `HTTP ${customTarget.code}`}
                {" · "}
                {customTarget.latency_ms} ms
                {" · "}
                checked {customTarget.checked_at}
              </span>
            ) : (
              <span className="font-mono text-[11px] text-[#64748b]">Not configured</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="customUrlInput"
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="https://example.com"
              className="min-w-[200px] flex-1 rounded-lg border border-[#2d3f63] bg-[#070b12] px-3 py-1.5 font-mono text-xs text-[#eef2ff] placeholder:text-[#475569] focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy}
              className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#131c2e] px-3 py-1.5 text-xs font-medium text-[#eef2ff] hover:border-blue-500 disabled:opacity-50"
            >
              Save Target
            </button>
            {customTargetUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setUrlDraft("");
                  onSaveCustomUrl("");
                }}
                className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-transparent px-2.5 py-1.5 text-xs text-[#94a3b8] hover:text-white"
              >
                Clear
              </button>
            )}
          </div>
        </form>

        {/* Fault Injection Grid */}
        <div className="rounded-lg border border-dashed border-[#2d3f63] bg-[#131c2e]/40 p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold tracking-wide text-[#cbd5e1]">
              Step 2 · Introduce Operational Failure
            </span>
            <span className="font-mono text-[11px] text-amber-400">
              Triggers live backend incident loop
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {FAULTS.map((f) => (
              <button
                key={f.key}
                type="button"
                disabled={faultDisabled || busy}
                onClick={() => onInjectFault(f.key)}
                className="rounded-lg border border-[#1e2a42] bg-[#131c2e] p-2.5 text-left transition-colors hover:border-red-500/70 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <div className="text-xs font-semibold text-[#eef2ff]">{f.title}</div>
                <div className="mt-0.5 text-[11px] text-[#94a3b8]">{f.desc}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
