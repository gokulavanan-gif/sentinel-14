import { useEffect, useRef, useState } from "react";
import type { LogEntry } from "../types/sentinel";

interface LiveLogStreamProps {
  logs: LogEntry[];
}

export function LiveLogStream({ logs }: LiveLogStreamProps) {
  const [filter, setFilter] = useState<"ALL" | "ALERT" | "AI" | "OK">("ALL");
  const containerRef = useRef<HTMLDivElement | null>(null);

  const visibleLogs = logs.filter((entry) => {
    if (filter === "ALL") return true;
    if (filter === "ALERT") return entry.level === "WARN" || entry.level === "ERROR";
    return entry.level === filter;
  });

  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [visibleLogs.length]);

  const levelColor = (lvl: LogEntry["level"]) => {
    switch (lvl) {
      case "INFO":
        return "text-blue-400";
      case "WARN":
        return "text-amber-400";
      case "ERROR":
        return "text-red-400";
      case "AI":
        return "text-purple-400";
      case "OK":
        return "text-emerald-400";
    }
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[#1e2a42] bg-[#0d131f]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2a42] bg-[#131c2e]/50 px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef2ff]">
            <span>Live Detection &amp; Execution Telemetry</span>
            <span className="text-[#64748b]">·</span>
            <span className="font-mono text-xs font-normal text-blue-300 tabular-nums">
              {logs.length} events
            </span>
          </div>
          <p className="text-xs text-[#94a3b8]">
            Real-time probe events, threshold alerts, Gemini RCA logs, and recovery execution
          </p>
        </div>

        <div className="flex items-center rounded-lg border border-[#1e2a42] bg-[#070b12] p-0.5">
          {(["ALL", "ALERT", "AI", "OK"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                filter === tab
                  ? "bg-blue-600 text-white"
                  : "text-[#94a3b8] hover:text-[#eef2ff]"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 p-4">
        <div
          ref={containerRef}
          className="flex h-[270px] flex-col gap-1.5 overflow-y-auto rounded-lg border border-[#1e2a42] bg-[#05080e] p-3 font-mono text-[11.5px]"
        >
          {visibleLogs.length === 0 ? (
            <div className="py-10 text-center text-[#64748b]">No telemetry events match this filter.</div>
          ) : (
            visibleLogs.map((entry, idx) => (
              <div key={`${entry.ts}-${idx}`} className="flex gap-2.5 leading-relaxed">
                <span className="shrink-0 tabular-nums text-[#64748b]">[{entry.ts}]</span>
                <span className={`w-12 shrink-0 font-bold ${levelColor(entry.level)}`}>
                  {entry.level}
                </span>
                <span className="break-words text-[#cbd5e1]">{entry.msg}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
