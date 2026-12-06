import { useState } from "react";
import type { IncidentRecord } from "../types/sentinel";

interface IncidentHistoryTableProps {
  incidents: IncidentRecord[];
}

export function IncidentHistoryTable({ incidents }: IncidentHistoryTableProps) {
  const [query, setQuery] = useState("");

  const filtered = incidents.filter((inc) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      inc.id.toLowerCase().includes(q) ||
      inc.service.toLowerCase().includes(q) ||
      inc.fault_type.toLowerCase().includes(q) ||
      inc.diagnosis.toLowerCase().includes(q) ||
      inc.action_executed.toLowerCase().includes(q)
    );
  });

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(incidents, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sentinel_incidents.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="overflow-hidden rounded-xl border border-[#1e2a42] bg-[#0d131f]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1e2a42] bg-[#131c2e]/50 px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef2ff]">
            <span>Incident &amp; Recovery History</span>
            <span className="text-[#64748b]">·</span>
            <span className="font-mono text-xs font-normal text-amber-300">
              Persistent Incident Knowledge Base
            </span>
          </div>
          <p className="text-xs text-[#94a3b8]">
            Audit trail of detected failures, AI root-cause diagnosis, executed playbooks, and MTTR
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by ID, service, or diagnosis..."
            className="w-60 rounded-lg border border-[#2d3f63] bg-[#070b12] px-3 py-1.5 text-xs text-[#eef2ff] placeholder:text-[#64748b] focus:border-blue-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={exportJson}
            className="whitespace-nowrap shrink-0 rounded-lg border border-[#2d3f63] bg-[#131c2e] px-3 py-1.5 text-xs font-medium text-[#eef2ff] transition-colors hover:border-blue-500"
          >
            Export JSON
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#1e2a42] bg-[#131c2e]/40 text-[11px] uppercase tracking-wider text-[#64748b]">
              <th className="px-4 py-2.5">Incident ID</th>
              <th className="px-4 py-2.5">Timestamp</th>
              <th className="px-4 py-2.5">Priority · Service</th>
              <th className="px-4 py-2.5">Symptom &amp; Diagnosis</th>
              <th className="px-4 py-2.5">AI Model · Eval</th>
              <th className="px-4 py-2.5">Recovery Action</th>
              <th className="px-4 py-2.5">Verification</th>
              <th className="px-4 py-2.5 text-right">MTTR</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-[#64748b]">
                  No incidents match your filter.
                </td>
              </tr>
            ) : (
              filtered.map((inc) => (
                <tr key={inc.id} className="border-b border-[#1e2a42]/80 hover:bg-[#182338]/40">
                  <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-cyan-300">
                    {inc.id}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono tabular-nums text-[#94a3b8]">
                    {inc.created_at}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[#eef2ff]">
                    <span className="font-mono text-[11px] text-amber-300">{inc.priority}</span>
                    <span className="mx-1.5 text-[#64748b]">·</span>
                    <span className="font-semibold uppercase">{inc.service}</span>
                  </td>
                  <td className="max-w-md px-4 py-3 text-[#cbd5e1]">
                    <div className="font-medium text-[#eef2ff]">{inc.symptom}</div>
                    <div className="mt-0.5 text-[11.5px] text-[#94a3b8]">{inc.diagnosis}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-[#94a3b8]">
                    {inc.ai_model} · {inc.ai_eval_score}/100
                  </td>
                  <td className="px-4 py-3 font-mono text-[11.5px] text-sky-300">
                    {inc.action_executed}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-emerald-400">
                    {inc.verification}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-semibold tabular-nums text-emerald-400">
                    {inc.mttr_seconds.toFixed(1)} s
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
