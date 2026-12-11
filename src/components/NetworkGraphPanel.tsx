import { useState, useEffect, useRef, useMemo } from 'react';
import { useClaims } from '../context/ClaimsContext';
import {
  Network,
  User,
  MapPin,
  FileText,
  AlertTriangle,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Eye,
  Loader2,
  Image as ImageIcon,
  Pin as PinIcon,
  X,
} from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

type FarmerEvidenceImage = {
  claim_id: string | null;
  crop_type: string;
  image_url: string;
  source: 'uploaded_claim_image' | 'risk_banded_showcase_sample';
  status?: string;
  condition?: string;
  confidence?: number;
  risk_score?: number;
  risk_tier?: string;
};

/**
 * Deterministic string hash for position seeding (no Math.random)
 */
function hashNodeId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash << 5) - hash + id.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

/**
 * Formats risk score (accepts 0-1 or 0-100)
 */
function formatRiskPercent(value: any): string {
  if (typeof value !== 'number' || isNaN(value)) return 'N/A';
  if (value <= 1.0) return `${Math.round(value * 100)}%`;
  return `${Math.round(value)}%`;
}

/**
 * Formats entity kind into human readable label
 */
function formatNodeKind(kind: any): string {
  switch (kind) {
    case 'claim':
      return 'Claim Entity';
    case 'farmer':
      return 'Producer / Farmer';
    case 'assessor':
      return 'Loss Adjuster';
    case 'zone':
      return 'PMFBY Zone Cluster';
    case 'farmland':
      return 'PMFBY Farmland Parcel';
    default:
      return typeof kind === 'string' ? kind.charAt(0).toUpperCase() + kind.slice(1) : String(kind);
  }
}

/**
 * Formats edge relationship kind
 */
function formatEdgeKind(kind: any): string {
  switch (kind) {
    case 'filed_by':
      return 'Filed By';
    case 'assessed_by':
    case 'verified_by':
      return 'Verified By';
    case 'located_on':
      return 'Located On';
    case 'in_zone':
      return 'In Zone';
    case 'family_claim':
      return 'Family Claim';
    case 'owns':
      return 'Owns / Operates';
    case 'co_assessed':
      return 'Co-Assessed Claim';
    case 'adjacent_to':
      return 'Parcel Adjacency';
    default:
      return typeof kind === 'string' ? kind.replace(/_/g, ' ') : String(kind);
  }
}

export interface NetworkGraphPanelProps {
  claimId?: string;
  graph?: any;
  onSelectClaimNode?: (id: string) => void;
}

export function NetworkGraphPanel({
  claimId: propClaimId,
  graph: propGraph,
  onSelectClaimNode,
}: NetworkGraphPanelProps = {}) {
  const claimsContext = useClaims();

  const selectedClaim = claimsContext?.selectedClaim;
  const selectClaim = claimsContext?.selectClaim ?? onSelectClaimNode;
  const claimId = propClaimId ?? selectedClaim?.metadata?.claimId ?? claimsContext?.state?.selectedClaimId ?? null;

  // Graph state: retains previous graph while loading new graph
  const [networkGraph, setNetworkGraph] = useState<any>(propGraph ?? null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // Manual Drag overrides: reset on graph change
  const [draggedPositions, setDraggedPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });

  // Hover & selection
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<any>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedFarmerId, setSelectedFarmerId] = useState<string | null>(null);
  const [farmerTab, setFarmerTab] = useState<'overview' | 'images'>('overview');
  const [farmerImages, setFarmerImages] = useState<FarmerEvidenceImage[]>([]);
  const [farmerImagesLoading, setFarmerImagesLoading] = useState(false);
  const [farmerImagesError, setFarmerImagesError] = useState('');
  const [pinnedFarmerIds, setPinnedFarmerIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('agriguard-pinned-farmers') || '[]');
    } catch {
      return [];
    }
  });

  // Viewport zoom & pan
  const [showAnomalousOnly, setShowAnomalousOnly] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });

  const svgRef = useRef<SVGSVGElement | null>(null);

  // ── 1. FETCH /claims/{id}/network ONCE PER SELECTED CLAIM ID ───────────
  // Note: useEffect depends ONLY on claimId
  useEffect(() => {
    if (!claimId) return;

    let isMounted = true;
    setIsLoading(true);
    setNetworkGraph(null);

    fetch(`${API_BASE_URL}/claims/${claimId}/network`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP error ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (isMounted) {
          setNetworkGraph(data);
          setIsLoading(false);
          setDraggedPositions({});
        }
      })
      .catch((err) => {
        if (isMounted) {
          console.error('Failed to fetch claim network:', err);
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [claimId]);

  // ── 2. COMPUTE DETERMINISTIC LAYOUT ONCE PER FETCHED GRAPH WITH useMemo ──
  // Claim at the center, farmer/assessor/zone in an inner ring,
  // other claims in an outer ring, positions seeded from node IDs, NO Math.random.
  const activeGraph = propGraph ?? networkGraph;
  const portfolioClaims = claimsContext?.state?.claims ?? [];
  const selectedFarmerClaims = useMemo(
    () => portfolioClaims.filter((claim: any) => claim.metadata.farmerId === selectedFarmerId),
    [portfolioClaims, selectedFarmerId]
  );
  const selectedFarmer = selectedFarmerClaims[0]?.metadata;

  useEffect(() => {
    localStorage.setItem('agriguard-pinned-farmers', JSON.stringify(pinnedFarmerIds));
  }, [pinnedFarmerIds]);

  const toggleFarmerPin = (farmerId: string) => {
    setPinnedFarmerIds((current) => current.includes(farmerId)
      ? current.filter((id) => id !== farmerId)
      : [...current, farmerId]);
  };

  useEffect(() => {
    if (!selectedFarmerId) return;
    let cancelled = false;
    setFarmerImagesLoading(true);
    setFarmerImagesError('');
    setFarmerImages([]);
    fetch(`${API_BASE_URL}/farmers/${encodeURIComponent(selectedFarmerId)}/images`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.detail || `Could not load farmer images (${response.status}).`);
        return body as { images: FarmerEvidenceImage[]; showcase_image_assigned?: boolean };
      })
      .then((body) => {
        if (!cancelled) {
          setFarmerImages(body.images || []);
          if (body.showcase_image_assigned) {
            setPinnedFarmerIds((current) => current.includes(selectedFarmerId) ? current : [...current, selectedFarmerId]);
          }
        }
      })
      .catch((error) => { if (!cancelled) setFarmerImagesError(error instanceof Error ? error.message : 'Could not load farmer images.'); })
      .finally(() => { if (!cancelled) setFarmerImagesLoading(false); });
    return () => { cancelled = true; };
  }, [selectedFarmerId]);

  const { nodes, edges, nodePositions } = useMemo(() => {
    if (!activeGraph || !activeGraph.nodes || activeGraph.nodes.length === 0) {
      return { nodes: [], edges: [], nodePositions: {} };
    }

    const rawNodes = activeGraph.nodes.map((n: any) => ({
      id: String(n.id),
      label: String(n.label || n.id),
      kind: String(n.kind || n.type || 'claim'),
      type: String(n.type || n.kind || 'claim'),
      risk_score:
        typeof n.risk_score === 'number'
          ? n.risk_score
          : typeof n.riskScore === 'number'
          ? n.riskScore <= 1
            ? n.riskScore * 100
            : n.riskScore
          : null,
      riskScore:
        typeof n.riskScore === 'number'
          ? n.riskScore
          : typeof n.risk_score === 'number'
          ? n.risk_score / 100.0
          : null,
      riskTier: n.triage_tier || n.riskTier || null,
      communityClusterId: n.communityClusterId || null,
    }));

    const rawEdges = (activeGraph.edges || []).map((e: any) => ({
      source: String(e.source),
      target: String(e.target),
      kind: String(e.relationship || e.kind || 'connected_to'),
      relationship: String(e.relationship || e.kind || 'connected_to'),
      weight: typeof e.weight === 'number' ? e.weight : 1.0,
      isAnomalous: Boolean(e.is_anomalous ?? e.isAnomalous),
    }));

    const width = 800;
    const height = 500;
    const centerX = width / 2;
    const centerY = height / 2;

    const positions: Record<string, { x: number; y: number }> = {};

    // 1. Center node: the main claim
    const mainClaimNode =
      rawNodes.find((n: any) => n.id === claimId) ||
      rawNodes.find((n: any) => n.kind === 'claim' || n.type === 'claim') ||
      rawNodes[0];

    if (mainClaimNode) {
      positions[mainClaimNode.id] = { x: centerX, y: centerY };
    }

    // 2. Inner ring: farmer, assessor, zone / farmland
    const innerKinds = new Set(['farmer', 'assessor', 'zone', 'farmland']);
    const innerRingNodes = rawNodes.filter(
      (n: any) => n.id !== mainClaimNode?.id && (innerKinds.has(n.kind) || innerKinds.has(n.type))
    );

    innerRingNodes.sort((a: any, b: any) => a.id.localeCompare(b.id));
    const innerTotal = innerRingNodes.length;

    innerRingNodes.forEach((node: any, idx: number) => {
      const baseAngle = innerTotal > 0 ? (idx / innerTotal) * 2 * Math.PI - Math.PI / 2 : 0;
      const seed = hashNodeId(node.id);
      const radiusJitter = (seed % 21) - 10; // deterministic -10 to +10 px
      let baseRadius = 140;
      if (node.kind === 'assessor' || node.type === 'assessor') baseRadius = 135;
      if (node.kind === 'zone' || node.type === 'zone' || node.kind === 'farmland') baseRadius = 145;
      const radius = baseRadius + radiusJitter;

      positions[node.id] = {
        x: Math.round(centerX + radius * Math.cos(baseAngle)),
        y: Math.round(centerY + radius * Math.sin(baseAngle)),
      };
    });

    // 3. Outer ring: other claims
    const outerRingNodes = rawNodes.filter(
      (n: any) => n.id !== mainClaimNode?.id && !innerKinds.has(n.kind) && !innerKinds.has(n.type)
    );

    outerRingNodes.sort((a: any, b: any) => a.id.localeCompare(b.id));
    const outerTotal = outerRingNodes.length;

    outerRingNodes.forEach((node: any, idx: number) => {
      const baseAngle = outerTotal > 0 ? (idx / outerTotal) * 2 * Math.PI - Math.PI / 2 : 0;
      const seed = hashNodeId(node.id);
      const radiusJitter = (seed % 31) - 15; // deterministic -15 to +15 px
      const radius = 220 + radiusJitter;

      positions[node.id] = {
        x: Math.round(centerX + radius * Math.cos(baseAngle)),
        y: Math.round(centerY + radius * Math.sin(baseAngle)),
      };
    });

    return {
      nodes: rawNodes,
      edges: rawEdges,
      nodePositions: positions,
    };
  }, [activeGraph, claimId]);

  // Mouse drag handlers
  const handleMouseDownNode = (e: any, nodeId: string) => {
    e.stopPropagation();
    setDraggedNodeId(nodeId);

    if (!svgRef.current) return;
    const svgRect = svgRef.current.getBoundingClientRect();
    const clickX = (e.clientX - svgRect.left - panOffset.x) / zoomLevel;
    const clickY = (e.clientY - svgRect.top - panOffset.y) / zoomLevel;

    const currentPos = draggedPositions[nodeId] || nodePositions[nodeId] || { x: 400, y: 250 };
    setDragOffset({
      x: clickX - currentPos.x,
      y: clickY - currentPos.y,
    });
  };

  const handleMouseMoveCanvas = (e: any) => {
    if (draggedNodeId) {
      if (!svgRef.current) return;
      const svgRect = svgRef.current.getBoundingClientRect();
      const currentX = (e.clientX - svgRect.left - panOffset.x) / zoomLevel;
      const currentY = (e.clientY - svgRect.top - panOffset.y) / zoomLevel;

      setDraggedPositions((prev) => ({
        ...prev,
        [draggedNodeId]: {
          x: Math.max(40, Math.min(760, currentX - dragOffset.x)),
          y: Math.max(40, Math.min(460, currentY - dragOffset.y)),
        },
      }));
    } else if (isPanning) {
      setPanOffset({
        x: e.clientX - panStart.x,
        y: e.clientY - panStart.y,
      });
    }
  };

  const handleMouseUpCanvas = () => {
    setDraggedNodeId(null);
    setIsPanning(false);
  };

  const handleStartPan = (e: any) => {
    if (e.target === svgRef.current || e.target?.tagName === 'svg' || e.target?.tagName === 'rect') {
      setIsPanning(true);
      setPanStart({
        x: e.clientX - panOffset.x,
        y: e.clientY - panOffset.y,
      });
    }
  };

  const resetView = () => {
    setZoomLevel(1);
    setPanOffset({ x: 0, y: 0 });
    setDraggedPositions({});
  };

  // Filter edges if showAnomalousOnly is active
  const filteredEdges = useMemo(() => {
    if (!edges) return [];
    if (showAnomalousOnly) {
      return edges.filter((e: any) => e.isAnomalous);
    }
    return edges;
  }, [edges, showAnomalousOnly]);

  // ── 3. EMPTY & LOADING INITIAL STATES ─────────────────────────────────
  if (!activeGraph && isLoading) {
    return (
      <div className="flex h-full min-h-[500px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-app-line bg-app-canvas p-8 text-center shadow-inner">
        <div className="relative mb-5 flex h-20 w-20 items-center justify-center rounded-2xl border border-app-primary bg-app-primary-fill p-4">
          <Loader2 className="h-10 w-10 text-app-primary animate-spin" />
        </div>
        <h3 className="font-heading text-lg font-bold text-app-ink mb-2">
          Loading Network Topology...
        </h3>
        <p className="max-w-md text-sm text-app-muted font-sans leading-relaxed mb-4">
          Fetching claim relationship network from AgriGuard backend...
        </p>
      </div>
    );
  }

  if (!activeGraph || nodes.length === 0) {
    return (
      <div className="flex h-full min-h-[500px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-app-line bg-app-canvas p-8 text-center shadow-inner">
        <div className="relative mb-5 flex h-20 w-20 items-center justify-center rounded-2xl border border-app-primary bg-app-primary-fill p-4">
          <Network className="h-10 w-10 text-app-primary animate-pulse" />
        </div>
        <h3 className="font-heading text-lg font-bold text-app-ink mb-2">
          Network Topology Analyzer
        </h3>
        <p className="max-w-md text-sm text-app-muted font-sans leading-relaxed mb-4">
          Select a claim from the ledger to inspect graph topology, shared adjuster connections, and collusion subgraphs.
        </p>
        <div className="flex items-center gap-2 rounded-lg bg-app-panel px-3.5 py-2 text-xs font-mono text-app-muted border border-app-line shadow-sm">
          <span>Awaiting claim network data...</span>
        </div>
      </div>
    );
  }

  const hoveredNode = nodes.find((n: any) => n.id === hoveredNodeId);

  return (
    <div className="flex flex-col h-full w-full bg-app-canvas text-app-ink rounded-xl border border-app-line shadow-sm overflow-hidden font-sans select-none relative">
      
      {/* ── TOP GRAPH CONTROL BAR ─────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-app-line bg-app-panel px-4 py-3 z-10">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-app-primary-soft text-app-primary border border-app-primary">
            <Network className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-heading text-sm font-bold text-app-ink flex items-center gap-2">
              Graph Topology &amp; Collusion Network
              {isLoading && (
                <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-app-review-soft text-app-review border border-app-review text-[10px] font-mono animate-pulse">
                  <span className="h-1.5 w-1.5 rounded-full bg-app-review animate-ping inline-block" />
                  Loading...
                </span>
              )}
            </h3>
            <p className="text-[11px] text-app-muted font-mono">
              {nodes.length} Nodes • {edges.length} Edges • Claim: {claimId || 'N/A'}
            </p>
          </div>
        </div>

        {/* Action Toggles */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAnomalousOnly(!showAnomalousOnly)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium border transition-all ${
              showAnomalousOnly
                ? 'bg-app-investigate-soft text-app-investigate border-app-investigate shadow-sm'
                : 'bg-app-canvas text-app-muted border-app-line hover:text-app-ink'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>{showAnomalousOnly ? 'Showing Anomalies Only' : 'All Links'}</span>
          </button>

          <button
            onClick={() => setShowLabels(!showLabels)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-mono font-medium border transition-all ${
              showLabels
                ? 'bg-app-primary-soft text-app-primary border-app-primary'
                : 'bg-app-canvas text-app-muted border-app-line hover:text-app-ink'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Labels</span>
          </button>

          <div className="flex items-center border border-app-line rounded-lg bg-app-canvas p-0.5">
            <button
              onClick={() => setZoomLevel((z) => Math.min(2, z + 0.15))}
              className="p-1 text-app-muted hover:text-app-ink rounded transition-colors"
              title="Zoom In"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setZoomLevel((z) => Math.max(0.6, z - 0.15))}
              className="p-1 text-app-muted hover:text-app-ink rounded transition-colors"
              title="Zoom Out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={resetView}
              className="p-1 text-app-muted hover:text-app-ink rounded transition-colors border-l border-app-line"
              title="Reset View"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* ── CANVAS VIEWPORT & INTERACTIVE SVG TOPOLOGY ───────────────────── */}
      <div
        className="relative flex-1 w-full min-h-[460px] overflow-hidden cursor-grab active:cursor-grabbing"
        style={{ backgroundColor: 'var(--ag-page)' }}
        onMouseDown={handleStartPan}
        onMouseMove={handleMouseMoveCanvas}
        onMouseUp={handleMouseUpCanvas}
      >
        {/* Background Grid Pattern */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none opacity-30">
          <defs>
            <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="var(--ag-border)" strokeWidth="0.5" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#grid)" />
        </svg>

        {/* Main SVG Render Container */}
        <svg
          ref={svgRef}
          className="w-full h-full min-h-[460px]"
          viewBox="0 0 800 500"
          preserveAspectRatio="xMidYMid meet"
        >
          <g transform={`translate(${panOffset.x}, ${panOffset.y}) scale(${zoomLevel})`}>
            
            {/* ── EDGES LAYER ────────────────────────────────────────────── */}
            {filteredEdges.map((edge: any, idx: number) => {
              const sourcePos = draggedPositions[edge.source] || nodePositions[edge.source];
              const targetPos = draggedPositions[edge.target] || nodePositions[edge.target];
              if (!sourcePos || !targetPos) return null;

              const isHighlighted =
                hoveredNodeId === edge.source ||
                hoveredNodeId === edge.target ||
                hoveredEdge === edge;

              return (
                <g key={`edge-${idx}`}>
                  {/* Outer glow line for anomalous collusion edges */}
                  {edge.isAnomalous && (
                    <line
                      x1={sourcePos.x}
                      y1={sourcePos.y}
                      x2={targetPos.x}
                      y2={targetPos.y}
                      stroke="var(--ag-investigate)"
                      strokeWidth={isHighlighted ? 6 : 4}
                      strokeOpacity="0.3"
                    />
                  )}

                  {/* Main Line */}
                  <line
                    x1={sourcePos.x}
                    y1={sourcePos.y}
                    x2={targetPos.x}
                    y2={targetPos.y}
                    stroke={
                      edge.isAnomalous
                        ? 'var(--ag-investigate)'
                        : isHighlighted
                        ? 'var(--ag-primary)'
                        : 'var(--ag-border)'
                    }
                    strokeWidth={edge.isAnomalous ? 2.5 : isHighlighted ? 2.5 : 1.5}
                    strokeDasharray={edge.isAnomalous ? '6,4' : 'none'}
                    onMouseEnter={() => setHoveredEdge(edge)}
                    onMouseLeave={() => setHoveredEdge(null)}
                    className="transition-all duration-200 cursor-pointer"
                  />

                  {/* Midpoint Relationship Badge */}
                  {showLabels && (
                    <g
                      transform={`translate(${(sourcePos.x + targetPos.x) / 2}, ${
                        (sourcePos.y + targetPos.y) / 2
                      })`}
                    >
                      <rect
                        x="-32"
                        y="-10"
                        width="64"
                        height="18"
                        rx="4"
                        fill="var(--ag-panel)"
                        stroke={edge.isAnomalous ? 'var(--ag-investigate)' : 'var(--ag-border)'}
                        strokeWidth="1"
                      />
                      <text
                        x="0"
                        y="2"
                        textAnchor="middle"
                        fill={edge.isAnomalous ? 'var(--ag-investigate)' : 'var(--ag-muted)'}
                        fontSize="9"
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        {formatEdgeKind(edge.kind)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* ── NODES LAYER ────────────────────────────────────────────── */}
            {nodes.map((node: any) => {
              const pos = draggedPositions[node.id] || nodePositions[node.id] || { x: 400, y: 250 };
              const isSelected = selectedNodeId === node.id || claimId === node.id;
              const isHovered = hoveredNodeId === node.id;
              const isAssessorHub = node.kind === 'assessor' || node.type === 'assessor';

              // Theme palette matching entity type — warm editorial colors
              let fillBg = 'var(--ag-panel)';
              let strokeColor = 'var(--ag-border)';
              let iconColor = 'var(--ag-muted)';

              const nodeKind = node.kind || node.type;
              switch (nodeKind) {
                case 'claim':
                  const isHighRisk = node.riskTier === 'investigate' || (typeof node.risk_score === 'number' && node.risk_score >= 70);
                  fillBg = 'var(--ag-panel)';
                  strokeColor = isHighRisk ? 'var(--ag-investigate)' : 'var(--ag-safe)';
                  iconColor = isHighRisk ? 'var(--ag-investigate)' : 'var(--ag-safe)';
                  break;
                case 'farmer':
                  fillBg = 'var(--ag-panel-soft)';
                  strokeColor = 'var(--ag-safe)';
                  iconColor = 'var(--ag-safe)';
                  break;
                case 'assessor':
                  fillBg = 'var(--ag-panel-soft)';
                  strokeColor = 'var(--ag-review)';
                  iconColor = 'var(--ag-review)';
                  break;
                case 'zone':
                case 'farmland':
                  fillBg = 'var(--ag-panel-soft)';
                  strokeColor = 'var(--ag-safe)';
                  iconColor = 'var(--ag-safe)';
                  break;
              }

              return (
                <g
                  key={`node-${node.id}`}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  onMouseDown={(e) => handleMouseDownNode(e, node.id)}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId(null)}
                  onClick={() => {
                    setSelectedNodeId(node.id);
                    if ((node.kind === 'claim' || node.type === 'claim') && selectClaim) {
                      selectClaim(node.id);
                    }
                    if (node.kind === 'farmer' || node.type === 'farmer') {
                      setSelectedFarmerId(node.id);
                      setFarmerTab('overview');
                    }
                  }}
                  className="cursor-pointer"
                >
                  {/* Outer Pulsing Glow for High Risk / Assessor Hub */}
                  {(isAssessorHub || isSelected || isHovered) && (
                    <circle
                      r={isAssessorHub ? 32 : 28}
                      fill="none"
                      stroke={isAssessorHub ? 'var(--ag-review)' : strokeColor}
                      strokeWidth="2"
                      strokeOpacity="0.4"
                    />
                  )}

                  {/* Main Node Circle */}
                  <circle
                    r={isSelected ? 24 : 20}
                    fill={fillBg}
                    stroke={isHovered ? 'var(--ag-ink)' : strokeColor}
                    strokeWidth={isSelected ? 3 : 2}
                    className="shadow-lg transition-all"
                  />

                  {/* Center Entity Glyph */}
                  <g transform="translate(-8, -8)">
                    {(nodeKind === 'claim') && <FileText className="h-4 w-4" style={{ color: iconColor }} />}
                    {(nodeKind === 'farmer') && <User className="h-4 w-4" style={{ color: iconColor }} />}
                    {(nodeKind === 'assessor') && <AlertTriangle className="h-4 w-4" style={{ color: iconColor }} />}
                    {(nodeKind === 'zone' || nodeKind === 'farmland') && <MapPin className="h-4 w-4" style={{ color: iconColor }} />}
                  </g>
                  {nodeKind === 'farmer' && pinnedFarmerIds.includes(node.id) && (
                    <g transform="translate(13, -20)" className="pointer-events-none">
                      <circle r="8" fill="var(--ag-primary)" />
                      <PinIcon x={-4} y={-4} width={8} height={8} color="var(--ag-panel)" />
                    </g>
                  )}

                  {/* Node Label Below */}
                  {showLabels && (
                    <g transform="translate(0, 32)">
                      <rect
                        x="-48"
                        y="-10"
                        width="96"
                        height="18"
                        rx="4"
                        fill="var(--ag-panel)"
                        fillOpacity="0.95"
                        stroke="var(--ag-border)"
                        strokeWidth="0.8"
                      />
                      <text
                        x="0"
                        y="2"
                        textAnchor="middle"
                        fill="var(--ag-ink)"
                        fontSize="10"
                        fontFamily="sans-serif"
                        fontWeight="600"
                        className="pointer-events-none"
                      >
                        {node.label.length > 15 ? `${node.label.substring(0, 13)}…` : node.label}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* ── DYNAMIC HOVER TOOLTIP IN OVERLAY ──────────────────────────────── */}
        {hoveredNode && (
          <div className="absolute bottom-4 left-4 z-20 max-w-xs rounded-xl border border-app-line bg-app-panel p-3.5 text-xs text-app-ink shadow-lg space-y-2 pointer-events-none">
            <div className="flex items-center justify-between border-b border-app-line pb-2">
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-app-primary">
                {formatNodeKind(hoveredNode.kind || hoveredNode.type)}
              </span>
              {hoveredNode.riskTier && (
                <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${hoveredNode.riskTier === 'investigate' ? 'bg-app-investigate-soft text-app-investigate' : 'bg-app-safe-soft text-app-safe'}`}>
                  {hoveredNode.riskTier}
                </span>
              )}
            </div>

            <div className="font-semibold text-sm text-app-ink">
              {hoveredNode.label}
            </div>

            <div className="text-[11px] text-app-muted font-mono space-y-1">
              <div>ID: <span className="text-app-ink">{hoveredNode.id}</span></div>
              {hoveredNode.risk_score !== null && hoveredNode.risk_score !== undefined && (
                <div>Risk Score: <span className="text-app-review font-bold">{formatRiskPercent(hoveredNode.risk_score)}</span></div>
              )}
              {hoveredNode.communityClusterId && (
                <div>Community Cluster: <span className="text-app-safe">{hoveredNode.communityClusterId}</span></div>
              )}
            </div>
          </div>
        )}

        {selectedFarmerId && (
          <section className="absolute inset-3 z-30 flex flex-col overflow-hidden rounded-2xl border border-app-line bg-app-panel text-app-ink shadow-2xl" aria-label="Farmer profile">
            <header className="flex items-start justify-between gap-3 border-b border-app-line px-4 py-4">
              <div className="min-w-0">
                <p className="font-mono text-[10px] uppercase tracking-wider text-app-muted">Farmer profile</p>
                <h3 className="mt-1 truncate font-heading text-lg font-semibold">{selectedFarmer?.farmerName || selectedFarmerId}</h3>
                <p className="mt-0.5 truncate font-mono text-[10px] text-app-muted">{selectedFarmerId}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" onClick={() => toggleFarmerPin(selectedFarmerId)} className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] font-medium ${pinnedFarmerIds.includes(selectedFarmerId) ? 'border-app-primary bg-app-primary-soft text-app-primary' : 'border-app-line text-app-muted hover:bg-app-panel-soft hover:text-app-ink'}`} aria-label={pinnedFarmerIds.includes(selectedFarmerId) ? 'Unpin farmer' : 'Pin farmer'}>
                  <PinIcon size={13} />{pinnedFarmerIds.includes(selectedFarmerId) ? 'Pinned' : 'Pin farmer'}
                </button>
                <button type="button" onClick={() => setSelectedFarmerId(null)} className="rounded-lg border border-app-line p-2 text-app-muted hover:bg-app-panel-soft hover:text-app-ink" aria-label="Close farmer profile"><X size={16} /></button>
              </div>
            </header>
            <div className="flex border-b border-app-line px-4">
              {(['overview', 'images'] as const).map((tab) => (
                <button key={tab} type="button" onClick={() => setFarmerTab(tab)} className={`border-b-2 px-3 py-2.5 text-xs font-semibold capitalize ${farmerTab === tab ? 'border-app-primary text-app-primary' : 'border-transparent text-app-muted hover:text-app-ink'}`}>
                  {tab === 'images' ? `Uploaded images${farmerImages.length ? ` (${farmerImages.length})` : ''}` : 'Overview'}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {farmerTab === 'overview' ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-xl border border-app-line bg-app-canvas p-3"><p className="text-[10px] uppercase tracking-wide text-app-muted">District</p><p className="mt-1 text-sm font-medium">{selectedFarmer?.parcel?.district || '—'}</p></div>
                    <div className="rounded-xl border border-app-line bg-app-canvas p-3"><p className="text-[10px] uppercase tracking-wide text-app-muted">Land holding</p><p className="mt-1 text-sm font-medium">{selectedFarmer?.parcel?.insuredAcres ?? '—'} acres</p></div>
                    <div className="rounded-xl border border-app-line bg-app-canvas p-3"><p className="text-[10px] uppercase tracking-wide text-app-muted">Linked claims</p><p className="mt-1 text-sm font-medium">{selectedFarmerClaims.length}</p></div>
                    <div className="rounded-xl border border-app-line bg-app-canvas p-3"><p className="text-[10px] uppercase tracking-wide text-app-muted">Crops</p><p className="mt-1 truncate text-sm font-medium">{[...new Set(selectedFarmerClaims.map((claim: any) => claim.metadata.cropType))].join(', ') || '—'}</p></div>
                  </div>
                  <div className="rounded-xl border border-app-line bg-app-canvas p-3">
                    <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-app-muted">Related claims</p>
                    <div className="max-h-44 space-y-1 overflow-y-auto">
                      {selectedFarmerClaims.map((claim: any) => <button key={claim.metadata.claimId} type="button" onClick={() => selectClaim?.(claim.metadata.claimId)} className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-app-panel-soft"><span className="font-mono">{claim.metadata.claimId}</span><span className="truncate text-app-muted">{claim.metadata.cropType}</span></button>)}
                      {!selectedFarmerClaims.length && <p className="text-xs text-app-muted">No claims for this farmer in the current view.</p>}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 rounded-xl border border-app-line bg-app-canvas p-3 text-[11px] leading-4 text-app-muted"><ImageIcon size={15} className="mt-0.5 shrink-0 text-app-primary" /><p>Uploaded claim images are shown alongside an illustrative crop-health sample. The sample is assigned by fraud-risk band for this showcase, not inferred from that score or uploaded by the farmer.</p></div>
                  {farmerImagesLoading && <div className="flex items-center gap-2 py-6 text-xs text-app-muted"><Loader2 size={15} className="animate-spin" />Loading uploaded images…</div>}
                  {farmerImagesError && !farmerImagesLoading && <p className="rounded-lg bg-app-review-soft p-3 text-xs text-app-review">{farmerImagesError}</p>}
                  {!farmerImagesLoading && !farmerImagesError && farmerImages.length === 0 && <div className="rounded-xl border border-dashed border-app-line p-6 text-center"><ImageIcon size={22} className="mx-auto text-app-muted" /><p className="mt-2 text-sm font-medium">No images uploaded</p><p className="mt-1 text-xs text-app-muted">No claim images were included for this farmer in the active dataset.</p></div>}
                  <div className="grid grid-cols-2 gap-3">
                    {farmerImages.map((image) => {
                      const isShowcase = image.source === 'risk_banded_showcase_sample';
                      return <figure key={image.claim_id || image.image_url} className="overflow-hidden rounded-xl border border-app-line bg-app-canvas">
                        <img src={`${API_BASE_URL}${image.image_url}`} alt={isShowcase ? `${image.crop_type} showcase sample: ${image.status}, ${image.condition}` : `Evidence for claim ${image.claim_id}`} className="aspect-square w-full object-cover" loading="lazy" />
                        <figcaption className="space-y-1 p-2">
                          <p className="truncate text-[10px] font-semibold">{isShowcase ? 'Risk-banded showcase sample' : `Claim ${image.claim_id}`}</p>
                          <p className="truncate text-[10px] text-app-muted">{image.crop_type}{image.condition ? ` · ${image.condition}` : ''}</p>
                          {isShowcase && <p className={`text-[10px] font-medium ${image.status === 'Healthy' ? 'text-app-safe' : 'text-app-review'}`}>CV sample: {image.status} · {Math.round((image.confidence || 0) * 100)}% class confidence</p>}
                        </figcaption>
                      </figure>;
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      {/* ── BOTTOM LEGEND FOOTER ─────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-app-line bg-app-canvas px-4 py-2.5 text-xs font-mono text-app-muted">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-app-canvas border-2 border-app-safe" />
            <span>Producer</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-app-canvas border-2 border-app-review" />
            <span>Adjuster Hub</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-app-panel border-2 border-app-safe" />
            <span>Claim Entity</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-app-canvas border-2 border-app-safe" />
            <span>PMFBY Zone / Parcel</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-5 bg-app-investigate rounded animate-pulse" />
            <span className="text-app-investigate font-bold">Flagged Collusion Link</span>
          </div>
        </div>

        <div className="text-[11px] text-app-muted">
          Drag nodes to rearrange • Click claim node to inspect
        </div>
      </div>

    </div>
  );
}

export default NetworkGraphPanel;
