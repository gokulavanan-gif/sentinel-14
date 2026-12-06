import { useState } from "react";
import type { ActiveIncident, SentinelPhase } from "../types/sentinel";

interface DependencyTopologyProps {
  graphEngine: string;
  edges: Array<[string, string]>;
  activeIncident: ActiveIncident | null;
  phase: SentinelPhase;
}

const NODE_META: Record<
  string,
  { title: string; subtitle: string; x: number; y: number }
> = {
  gateway: { title: "FastAPI Gateway", subtitle: "Edge · Rate Limit", x: 30, y: 102 },
  auth: { title: "Auth Service", subtitle: "JWT · Session", x: 260, y: 32 },
  orders: { title: "Orders API", subtitle: "REST · SQLite", x: 260, y: 168 },
  worker: { title: "Async Worker", subtitle: "Queue · Memory", x: 485, y: 32 },
  db: { title: "SQLite / Pool", subtitle: "Storage · WAL", x: 485, y: 168 },
};

const EDGE_COORDS: Record<string, { x1: number; y1: number; x2: number; y2: number; dash?: boolean }> = {
  "gateway-auth": { x1: 165, y1: 135, x2: 260, y2: 65 },
  "gateway-orders": { x1: 165, y1: 135, x2: 260, y2: 200 },
  "orders-db": { x1: 395, y1: 200, x2: 485, y2: 200 },
  "auth-db": { x1: 395, y1: 75, x2: 485, y2: 180, dash: true },
  "orders-worker": { x1: 395, y1: 185, x2: 485, y2: 75 },
};

export function DependencyTopology({
  graphEngine,
  edges,
  activeIncident,
  phase,
}: DependencyTopologyProps) {
  const [selectedNode, setSelectedNode] = useState<string>("gateway");

  const rootNode = activeIncident?.root_node ?? null;
  const impacted = activeIncident?.impacted_nodes ?? [];
  const isRecovering = phase === "recovering" || phase === "verifying";

  const getNodeStyle = (id: string) => {
    if (id === rootNode) {
      return isRecovering
        ? { stroke: "#3b82f6", text: "#60a5fa", label: "RECOVERING" }
        : { stroke: "#ef4444", text: "#f87171", label: "ROOT CAUSE" };
    }
    if (impacted.includes(id)) {
      return isRecovering
        ? { stroke: "#3b82f6", text: "#60a5fa", label: "RE-PROBING" }
        : { stroke: "#f59e0b", text: "#fbbf24", label: "IMPACTED" };
    }
    return { stroke: "#10b981", text: "#34d399", label: "HEALTHY" };
  };

  const affectedCount = (rootNode ? 1 : 0) + impacted.length;
  const healthyCount = 5 - affectedCount;

  const downstream = edges
    .filter(([u]) => u === selectedNode)
    .map(([, v]) => v);
  const upstream = edges
    .filter(([, v]) => v === selectedNode)
    .map(([u]) => u);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[#1e2a42] bg-[#0d131f]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e2a42] bg-[#131c2e]/50 px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#eef2ff]">
            <span>Service Dependency Map</span>
            <span className="text-[#64748b]">·</span>
            <span className="font-mono text-xs font-normal text-purple-300">{graphEngine}</span>
          </div>
          <p className="text-xs text-[#94a3b8]">
            Blast-radius traversal and root-cause isolation across service nodes
          </p>
        </div>
        <span
          className={`font-mono text-xs font-medium ${
            affectedCount === 0
              ? "text-emerald-400"
              : isRecovering
                ? "text-blue-400"
                : "text-red-400"
          }`}
        >
          {healthyCount}/5 healthy{affectedCount > 0 ? ` · ${affectedCount} affected` : ""}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="rounded-lg border border-[#1e2a42] bg-[#070b12] p-2.5">
          <svg className="block h-[260px] w-full" viewBox="0 0 640 270" role="img" aria-label="Service Dependency Topology">
            <defs>
              <marker id="arrowNominal" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#3b82f6" opacity="0.7" />
              </marker>
              <marker id="arrowAlert" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,1 L7,4 L0,7 Z" fill="#ef4444" />
              </marker>
            </defs>

            <g>
              {edges.map(([u, v]) => {
                const key = `${u}-${v}`;
                const coords = EDGE_COORDS[key];
                if (!coords) return null;
                const isAffectedEdge =
                  rootNode !== null &&
                  (u === rootNode || v === rootNode || impacted.includes(u) || impacted.includes(v));
                const stroke = isAffectedEdge
                  ? isRecovering
                    ? "#3b82f6"
                    : "#ef4444"
                  : "#2d3f63";
                return (
                  <line
                    key={key}
                    x1={coords.x1}
                    y1={coords.y1}
                    x2={coords.x2}
                    y2={coords.y2}
                    stroke={stroke}
                    strokeWidth={coords.dash ? 1.8 : 2.2}
                    strokeDasharray={coords.dash ? "4 4" : undefined}
                    markerEnd={isAffectedEdge ? "url(#arrowAlert)" : "url(#arrowNominal)"}
                  />
                );
              })}
            </g>

            {Object.entries(NODE_META).map(([id, meta]) => {
              const st = getNodeStyle(id);
              const isSelected = selectedNode === id;
              return (
                <g
                  key={id}
                  transform={`translate(${meta.x}, ${meta.y})`}
                  onClick={() => setSelectedNode(id)}
                  className="cursor-pointer"
                >
                  <rect
                    width="135"
                    height="66"
                    rx="10"
                    fill={isSelected ? "#182338" : "#131c2e"}
                    stroke={st.stroke}
                    strokeWidth={isSelected ? 2.6 : 1.8}
                  />
                  <text x="12" y="23" fill="#eef2ff" fontSize="12" fontWeight="700">
                    {meta.title}
                  </text>
                  <text x="12" y="40" fill="#94a3b8" fontSize="10.5" fontFamily="monospace">
                    {meta.subtitle}
                  </text>
                  <text x="12" y="56" fill={st.text} fontSize="10" fontFamily="monospace" fontWeight="600">
                    {st.label}
                  </text>
                </g>
              );
            })}
          </svg>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#1e2a42] pt-2.5 text-[11px] text-[#94a3b8]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-emerald-400">Healthy</span>
              <span className="text-amber-400">Impacted (Cascade)</span>
              <span className="text-red-400">Root Cause Isolated</span>
              <span className="text-blue-400">Recovering / Verifying</span>
            </div>
            <div className="font-mono text-[11px] text-[#cbd5e1]">
              Node <span className="text-cyan-300">{selectedNode}</span> · upstream:{" "}
              {upstream.length ? upstream.join(", ") : "none"} · depends on:{" "}
              {downstream.length ? downstream.join(", ") : "none"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
