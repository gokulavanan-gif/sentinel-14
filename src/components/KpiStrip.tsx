import type { CostInsight, SentinelMetrics } from "../types/sentinel";

interface KpiStripProps {
  metrics: SentinelMetrics;
  avgMttr: number;
  incidentCount: number;
  costInsight: CostInsight;
  cpuHistory: number[];
  memHistory: number[];
  latHistory: number[];
  errHistory: number[];
}

function Sparkline({ data, color }: { data: number[]; color: string }) {
  const series = data.length >= 2 ? data : [0, 0];
  const min = Math.min(...series);
  const max = Math.max(...series);
  const range = max - min || 1;
  const pts = series
    .map((v, i) => {
      const x = (i / (series.length - 1)) * 88 + 1;
      const y = 21 - ((v - min) / range) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg className="h-6 w-[90px] shrink-0" viewBox="0 0 90 24" aria-hidden="true">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

export function KpiStrip({
  metrics,
  avgMttr,
  incidentCount,
  costInsight,
  cpuHistory,
  memHistory,
  latHistory,
  errHistory,
}: KpiStripProps) {
  const cpuColor =
    metrics.cpu_pct > 75 ? "text-red-400" : metrics.cpu_pct > 50 ? "text-amber-400" : "text-[#eef2ff]";
  const memColor = metrics.mem_pct > 85 ? "text-red-400" : "text-[#eef2ff]";
  const latColor =
    metrics.latency_ms > 250
      ? "text-red-400"
      : metrics.latency_ms > 150
        ? "text-amber-400"
        : "text-[#eef2ff]";
  const errColor = metrics.err_rate > 0 ? "text-red-400" : "text-emerald-400";

  return (
    <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-5">
      <div className="flex flex-col justify-between gap-2 rounded-xl border border-[#1e2a42] bg-[#0d131f] p-4">
        <div className="flex items-center justify-between text-xs text-[#94a3b8]">
          <span>Host CPU Load</span>
          <span className="font-mono text-[11px] text-[#64748b]">{metrics.telemetry_source}</span>
        </div>
        <div className={`font-mono text-2xl font-bold tabular-nums ${cpuColor}`}>
          {metrics.cpu_pct.toFixed(1)}%
        </div>
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748b]">
          <span>Disk {metrics.disk_pct.toFixed(1)}% used</span>
          <Sparkline data={cpuHistory} color={metrics.cpu_pct > 75 ? "#f87171" : "#3b82f6"} />
        </div>
      </div>

      <div className="flex flex-col justify-between gap-2 rounded-xl border border-[#1e2a42] bg-[#0d131f] p-4">
        <div className="flex items-center justify-between text-xs text-[#94a3b8]">
          <span>Memory Utilization</span>
          <span className="font-mono text-[11px] tabular-nums text-[#64748b]">
            Z={metrics.z_score_memory.toFixed(2)}
          </span>
        </div>
        <div className={`font-mono text-2xl font-bold tabular-nums ${memColor}`}>
          {Math.round(metrics.mem_used_mb)} MB
        </div>
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748b]">
          <span className="tabular-nums">
            {metrics.mem_pct.toFixed(1)}% of {Math.round(metrics.mem_total_mb)} MB
          </span>
          <Sparkline data={memHistory} color={metrics.mem_pct > 85 ? "#f87171" : "#8b5cf6"} />
        </div>
      </div>

      <div className="flex flex-col justify-between gap-2 rounded-xl border border-[#1e2a42] bg-[#0d131f] p-4">
        <div className="flex items-center justify-between text-xs text-[#94a3b8]">
          <span>Probe Latency (Avg)</span>
          <span className="font-mono text-[11px] tabular-nums text-[#64748b]">
            Z={metrics.z_score_latency.toFixed(2)}
          </span>
        </div>
        <div className={`font-mono text-2xl font-bold tabular-nums ${latColor}`}>
          {metrics.latency_ms.toFixed(1)} ms
        </div>
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748b]">
          <span>{metrics.anomaly_status}</span>
          <Sparkline data={latHistory} color={metrics.latency_ms > 250 ? "#f87171" : "#06b6d4"} />
        </div>
      </div>

      <div className="flex flex-col justify-between gap-2 rounded-xl border border-[#1e2a42] bg-[#0d131f] p-4">
        <div className="flex items-center justify-between text-xs text-[#94a3b8]">
          <span>HTTP Error Rate</span>
          <span className="font-mono text-[11px] text-[#64748b]">/target/*</span>
        </div>
        <div className={`font-mono text-2xl font-bold tabular-nums ${errColor}`}>
          {metrics.err_rate.toFixed(1)}%
        </div>
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748b]">
          <span>{metrics.err_rate > 0 ? "Active 5xx/429 errors" : "All probes 200 OK"}</span>
          <Sparkline data={errHistory} color={metrics.err_rate > 0 ? "#f87171" : "#10b981"} />
        </div>
      </div>

      <div className="flex flex-col justify-between gap-2 rounded-xl border border-[#1e2a42] bg-[#0d131f] p-4">
        <div className="flex items-center justify-between text-xs text-[#94a3b8]">
          <span>Mean Time to Recover</span>
          <span className="font-mono text-[11px] text-[#64748b]">SQLite KB</span>
        </div>
        <div className="font-mono text-2xl font-bold tabular-nums text-[#eef2ff]">
          {avgMttr.toFixed(1)} s
        </div>
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748b]">
          <span className="tabular-nums">{incidentCount} incidents recorded</span>
          <span
            className={`font-mono text-[11px] font-semibold ${
              costInsight.status === "SCALE_UP_WATCH"
                ? "text-amber-400"
                : costInsight.status === "OPTIMIZABLE"
                  ? "text-cyan-400"
                  : "text-emerald-400"
            }`}
          >
            {costInsight.status}
          </span>
        </div>
      </div>
    </section>
  );
}
