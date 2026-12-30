import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ReactFlow,
  BaseEdge,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  getSmoothStepPath,
  type Node,
  type Edge,
  type EdgeProps,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  Search,
  Code2,
  MessageSquarePlus,
  GitBranch,
  AlertCircle,
  CheckCircle2,
  HelpCircle,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  Info,
  Download,
  Eye,
  EyeOff,
  PanelLeft,
} from 'lucide-react';
import mermaid from 'mermaid';
import type {
  AnalyzedFileMeta,
  DiagramPayload,
  DiagramType,
  DiagramVisualEdge,
  DiagramVisualNode,
  ExtractedSymbol,
} from '../types/codebase';
import { apiFetch, safeJson } from '../utils/api';
import { useApp } from '../context/AppContext';
import { MermaidDiagram } from './MermaidDiagram';

interface DiagramExplorerPanelProps {
  repositoryId: string;
  filesMeta: AnalyzedFileMeta[];
  showMinimap: boolean;
  activeDiagramType: DiagramType;
  onChangeDiagramType: (type: DiagramType) => void;
  selectedGraphNodeId: string | null;
  onSelectGraphNode: (node: DiagramVisualNode | null) => void;
  onOpenCodeLocation: (filePath: string, startLine?: number, endLine?: number, symbolId?: string) => void;
  onAskAboutDiagramItem: (question: string, node?: DiagramVisualNode, edge?: DiagramVisualEdge) => void;
  displayMode?: 'diagrams' | 'code' | 'overview';
  codePanel?: ReactNode;
  nodesCollapsed?: boolean;
  onToggleNodes?: () => void;
  onOpenNodes?: () => void;
  hideAskTutor?: boolean;
}

const DIAGRAM_TABS: { id: DiagramType; label: string }[] = [
  { id: 'system_architecture', label: 'System Architecture' },
  { id: 'data_flow', label: 'Data Flow' },
  { id: 'sequence', label: 'Sequence Diagrams' },
  { id: 'cicd_pipeline', label: 'CI/CD Pipeline' },
  { id: 'deployment', label: 'Deployment' },
  { id: 'class_diagram', label: 'Class Diagrams' },
];

interface CustomNodeData extends Record<string, unknown> {
  visual: DiagramVisualNode;
  isSelected: boolean;
  isPathHighlighted: boolean;
  isDimmed: boolean;
}

interface RoutedEdgeData extends Record<string, unknown> {
  waypoints?: Array<{ x: number; y: number }>;
}

function buildRoundedOrthogonalPath(
  rawPoints: Array<{ x: number; y: number }>,
  radius = 10
): string {
  const points: Array<{ x: number; y: number }> = [];
  for (const pt of rawPoints) {
    const prev = points[points.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.5) {
      points.push(pt);
    }
  }
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;
    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function RoutedOrthogonalEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  data,
}: EdgeProps<Edge<RoutedEdgeData>>) {
  const waypoints = data?.waypoints;
  let edgePath: string;
  if (waypoints && waypoints.length >= 2) {
    edgePath = buildRoundedOrthogonalPath(waypoints, 10);
  } else {
    [edgePath] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 12,
      offset: 24,
    });
  }
  return <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />;
}

function ArchitectureNode({ data }: NodeProps<Node<CustomNodeData>>) {
  const { visual, isSelected, isPathHighlighted, isDimmed } = data;

  const categoryColor =
    visual.category === 'file'
      ? 'text-sky-400'
      : visual.category === 'module'
        ? 'text-indigo-300'
        : visual.category === 'api'
          ? 'text-emerald-400'
          : visual.category === 'workflow'
            ? 'text-amber-400'
            : visual.category === 'class'
              ? 'text-violet-300'
              : 'text-[#9CA3AF]';

  return (
    <div
      title={visual.description}
      data-selected={isSelected ? 'true' : 'false'}
      data-connected={isPathHighlighted ? 'true' : 'false'}
      data-dimmed={isDimmed ? 'true' : 'false'}
      className={`w-[240px] h-[84px] overflow-hidden rounded-lg border px-3 py-2.5 transition-all ${
        isSelected
          ? 'ct-node-selected border-2'
          : isPathHighlighted
            ? 'ct-node-connected border-[1.5px]'
            : isDimmed
              ? 'ct-node-dimmed border-[#262C38] bg-[#141820]'
              : 'border-[#262C38] bg-[#141820] hover:border-[#3A4354]'
      }`}
    >
      <Handle type="target" position={Position.Top} className="!h-2 !w-2 !border-[#B8D3E0] !bg-[#A9D7EA]" />
      <Handle type="target" id="left" position={Position.Left} className="!h-1.5 !w-1.5 !opacity-0" />
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className={`text-[10px] font-medium uppercase tracking-wider ${categoryColor}`}>
          {visual.category}
        </span>
        {visual.confidence !== 'verified' && (
          <span className="text-[10px] text-amber-400">{visual.confidence}</span>
        )}
      </div>
      <div className="truncate text-xs font-semibold text-[#F3F4F6]">{visual.label}</div>
      {visual.sublabel && (
        <div className="mt-0.5 truncate text-[11px] text-[#9CA3AF]">{visual.sublabel}</div>
      )}
      <Handle type="source" position={Position.Bottom} className="!h-2 !w-2 !border-[#B8D3E0] !bg-[#A9D7EA]" />
      <Handle type="source" id="right" position={Position.Right} className="!h-1.5 !w-1.5 !opacity-0" />
    </div>
  );
}

const nodeTypes = {
  archNode: ArchitectureNode,
};

const edgeTypes = {
  routed: RoutedOrthogonalEdge,
};

let exportRenderId = 0;

function getSvgDimensions(svgMarkup: string) {
  const parsedSvg = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  const root = parsedSvg.documentElement;
  if (root.tagName.toLowerCase() !== 'svg' || parsedSvg.querySelector('parsererror')) {
    throw new Error('The rendered diagram is not valid SVG.');
  }

  const viewBox = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const getDimension = (attribute: string, fallback: number) => {
    const value = root.getAttribute(attribute) ?? '';
    return /^\s*\d+(?:\.\d+)?(?:px)?\s*$/.test(value) ? Number.parseFloat(value) : fallback;
  };
  const width = Math.max(1, viewBox?.[2] || getDimension('width', 1200));
  const height = Math.max(1, viewBox?.[3] || getDimension('height', 800));

  root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));

  return {
    svg: new XMLSerializer().serializeToString(root),
    width,
    height,
  };
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function addSvgElement(
  parent: SVGElement,
  name: string,
  attributes: Record<string, string>,
  text?: string
) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
  if (text !== undefined) element.textContent = text;
  parent.appendChild(element);
  return element;
}

function createGraphSvg(diagram: DiagramPayload) {
  const nodeWidth = 240;
  const nodeHeight = 84;
  const padding = 48;
  if (diagram.nodes.length === 0) {
    const width = 960;
    const height = 280;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    addSvgElement(svg, 'rect', { width: String(width), height: String(height), fill: '#E5F1F7' });
    addSvgElement(svg, 'text', {
      x: String(width / 2),
      y: '104',
      fill: '#172D3A',
      'font-family': 'Onest, sans-serif',
      'font-size': '20',
      'font-weight': '600',
      'text-anchor': 'middle',
    }, diagram.title);

    const message = diagram.availabilityNote || diagram.summary;
    const words = message.split(/\s+/);
    const lines: string[] = [];
    let line = '';
    words.forEach((word) => {
      if (line && `${line} ${word}`.length > 96) {
        lines.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    });
    if (line) lines.push(line);
    lines.forEach((text, index) => {
      addSvgElement(svg, 'text', {
        x: String(width / 2),
        y: String(145 + index * 24),
        fill: '#526D7C',
        'font-family': 'Onest, sans-serif',
        'font-size': '14',
        'text-anchor': 'middle',
      }, text);
    });
    return { svg: new XMLSerializer().serializeToString(svg), width, height };
  }

  const minX = Math.min(...diagram.nodes.map((node) => node.x));
  const minY = Math.min(...diagram.nodes.map((node) => node.y));
  const maxX = Math.max(...diagram.nodes.map((node) => node.x + nodeWidth));
  const maxY = Math.max(...diagram.nodes.map((node) => node.y + nodeHeight));
  const width = Math.ceil(maxX - minX + padding * 2);
  const height = Math.ceil(maxY - minY + padding * 2);
  const offsetNode = (node: DiagramVisualNode) => ({
    x: node.x - minX + padding,
    y: node.y - minY + padding,
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  addSvgElement(svg, 'rect', { width: String(width), height: String(height), fill: '#E5F1F7' });

  const defs = addSvgElement(svg, 'defs', {});
  const edgeColors = { verified: '#7898A8', inferred: '#C08A2E', uncertain: '#A0B2BC' };
  Object.entries(edgeColors).forEach(([confidence, color]) => {
    const marker = addSvgElement(defs, 'marker', {
      id: `arrow-${confidence}`,
      markerWidth: '8',
      markerHeight: '8',
      refX: '7',
      refY: '4',
      orient: 'auto',
      markerUnits: 'strokeWidth',
    });
    addSvgElement(marker, 'path', { d: 'M 0 0 L 8 4 L 0 8 z', fill: color });
  });

  const nodeMap = new Map(diagram.nodes.map((node) => [node.id, node]));
  diagram.edges.forEach((edge) => {
    const source = nodeMap.get(edge.source);
    const target = nodeMap.get(edge.target);
    if (!source || !target) return;

    const color = edgeColors[edge.confidence] ?? edgeColors.verified;
    let d: string;
    if (edge.waypoints && edge.waypoints.length >= 2) {
      const shifted = edge.waypoints.map((pt) => ({
        x: pt.x - minX + padding,
        y: pt.y - minY + padding,
      }));
      d = buildRoundedOrthogonalPath(shifted, 10);
    } else {
      const sourcePosition = offsetNode(source);
      const targetPosition = offsetNode(target);
      const startX = sourcePosition.x + nodeWidth / 2;
      const startY = sourcePosition.y + nodeHeight;
      const endX = targetPosition.x + nodeWidth / 2;
      const endY = targetPosition.y;
      const middleY = (startY + endY) / 2;
      d = `M ${startX} ${startY} L ${startX} ${middleY} L ${endX} ${middleY} L ${endX} ${endY}`;
    }
    addSvgElement(svg, 'path', {
      d,
      fill: 'none',
      stroke: color,
      'stroke-width': '1.5',
      ...(edge.confidence === 'inferred' ? { 'stroke-dasharray': '5 4' } : {}),
      'marker-end': `url(#arrow-${edge.confidence in edgeColors ? edge.confidence : 'verified'})`,
    });
  });

  diagram.nodes.forEach((node) => {
    const position = offsetNode(node);
    const categoryColor =
      node.category === 'file'
        ? '#429DC7'
        : node.category === 'module'
          ? '#A5B4FC'
          : node.category === 'api'
            ? '#34D399'
            : node.category === 'workflow'
              ? '#FBBF24'
              : node.category === 'class'
                ? '#C4B5FD'
                : '#9CA3AF';
    const group = addSvgElement(svg, 'g', {});
    addSvgElement(group, 'rect', {
      x: String(position.x),
      y: String(position.y),
      width: String(nodeWidth),
      height: String(nodeHeight),
      rx: '8',
      fill: '#E4F1F7',
      stroke: '#B8D3E0',
      'stroke-width': '1.5',
    });
    addSvgElement(group, 'circle', {
      cx: String(position.x + nodeWidth / 2),
      cy: String(position.y),
      r: '4',
      fill: '#559DBE',
    });
    addSvgElement(group, 'circle', {
      cx: String(position.x + nodeWidth / 2),
      cy: String(position.y + nodeHeight),
      r: '4',
      fill: '#559DBE',
    });
    addSvgElement(group, 'text', {
      x: String(position.x + 12),
      y: String(position.y + 20),
      fill: categoryColor,
      'font-family': 'Onest, sans-serif',
      'font-size': '10',
      'font-weight': '600',
    }, node.category.toUpperCase());
    if (node.confidence !== 'verified') {
      addSvgElement(group, 'text', {
        x: String(position.x + nodeWidth - 12),
        y: String(position.y + 20),
        fill: '#FBBF24',
        'font-family': 'Onest, sans-serif',
        'font-size': '10',
        'text-anchor': 'end',
      }, node.confidence);
    }
    addSvgElement(group, 'text', {
      x: String(position.x + 12),
      y: String(position.y + 44),
      fill: '#172D3A',
      'font-family': 'Onest, sans-serif',
      'font-size': '13',
      'font-weight': '600',
    }, node.label.length > 28 ? `${node.label.slice(0, 25)}...` : node.label);
    if (node.sublabel) {
      addSvgElement(group, 'text', {
        x: String(position.x + 12),
        y: String(position.y + 64),
        fill: '#526D7C',
        'font-family': 'Onest, sans-serif',
        'font-size': '11',
      }, node.sublabel.length > 30 ? `${node.sublabel.slice(0, 27)}...` : node.sublabel);
    }
  });

  return { svg: new XMLSerializer().serializeToString(svg), width, height };
}

function ConfidenceLabel({ level }: { level: 'verified' | 'inferred' | 'uncertain' }) {
  if (level === 'verified') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
        <CheckCircle2 className="h-3 w-3" /> Verified
      </span>
    );
  }
  if (level === 'inferred') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-amber-400">
        <HelpCircle className="h-3 w-3" /> Inferred
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-[#9CA3AF]">
      <AlertCircle className="h-3 w-3" /> Uncertain
    </span>
  );
}

export function DiagramExplorerPanel({
  repositoryId,
  filesMeta,
  showMinimap,
  activeDiagramType,
  onChangeDiagramType,
  selectedGraphNodeId,
  onSelectGraphNode,
  onOpenCodeLocation,
  onAskAboutDiagramItem,
  displayMode = 'diagrams',
  codePanel,
  nodesCollapsed,
  onToggleNodes,
  onOpenNodes,
  hideAskTutor = false,
}: DiagramExplorerPanelProps) {
  const { appTheme } = useApp();
  const [localNodesCollapsed, setLocalNodesCollapsed] = useState(false);
  const isNodesCollapsed = nodesCollapsed ?? localNodesCollapsed;
  const handleToggleNodes = onToggleNodes ?? (() => setLocalNodesCollapsed((collapsed) => !collapsed));
  const openNodesPanel = useCallback(() => {
    if (onOpenNodes) {
      onOpenNodes();
    } else if (onToggleNodes) {
      if (isNodesCollapsed) onToggleNodes();
    } else {
      setLocalNodesCollapsed(false);
    }
  }, [onOpenNodes, onToggleNodes, isNodesCollapsed]);
  const [diagram, setDiagram] = useState<DiagramPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedNode, setSelectedNode] = useState<DiagramVisualNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<DiagramVisualEdge | null>(null);
  const [expandedNodeDetails, setExpandedNodeDetails] = useState<{
    symbols: ExtractedSymbol[];
    incoming: DiagramVisualEdge[];
    outgoing: DiagramVisualEdge[];
  } | null>(null);
  const [diagramSearch, setDiagramSearch] = useState('');
  const isMermaidOnly = activeDiagramType === 'sequence' || activeDiagramType === 'class_diagram';
  const defaultViewModeFor = (type: DiagramType): 'interactive' | 'mermaid' =>
    type === 'sequence' || type === 'class_diagram' ? 'mermaid' : 'interactive';
  const [viewMode, setViewMode] = useState<'interactive' | 'mermaid'>(() => defaultViewModeFor(activeDiagramType));
  const [activeScenarioIdx, setActiveScenarioIdx] = useState(0);
  const [showGraphHelp, setShowGraphHelp] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [drilldownModule, setDrilldownModule] = useState<{ id: string; label: string } | null>(null);
  const [showExternalNodes, setShowExternalNodes] = useState(true);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const rfInstanceRef = useRef<ReactFlowInstance<Node<CustomNodeData>, Edge> | null>(null);
  const rfWrapperRef = useRef<HTMLDivElement | null>(null);
  const diagramCacheRef = useRef<Map<string, DiagramPayload>>(new Map());

  useEffect(() => {
    setViewMode(defaultViewModeFor(activeDiagramType));
  }, [activeDiagramType]);

  useEffect(() => {
    if (displayMode !== 'diagrams') return;
    const el = rfWrapperRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const inst = rfInstanceRef.current;
      if (!inst) return;
      e.preventDefault();
      e.stopPropagation();
      const box = el.getBoundingClientRect();
      const vp = inst.getViewport();
      const scaleFactor = Math.exp(-e.deltaY * 0.0085);
      const nextZoom = Math.min(2.5, Math.max(0.15, vp.zoom * scaleFactor));
      const cursorX = e.clientX - box.left;
      const cursorY = e.clientY - box.top;
      const ratio = nextZoom / vp.zoom;
      inst.setViewport({
        x: cursorX - (cursorX - vp.x) * ratio,
        y: cursorY - (cursorY - vp.y) * ratio,
        zoom: nextZoom,
      });
    };
    el.addEventListener('wheel', handleWheel, { passive: false, capture: true });
    return () => {
      el.removeEventListener('wheel', handleWheel, { capture: true });
    };
  }, [diagram?.id, viewMode, activeDiagramType, loading, displayMode]);

  useEffect(() => {
    if (!showExportMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as globalThis.Node)) {
        setShowExportMenu(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowExportMenu(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showExportMenu]);

  const renderExportSvg = async () => {
    if (!diagram) {
      throw new Error('The diagram is not available for export.');
    }
    const code =
      (isMermaidOnly || viewMode === 'mermaid') && diagram.mermaidCode
        ? activeDiagramType === 'sequence'
          ? activeScenario?.mermaidCode ?? diagram.mermaidCode
          : diagram.mermaidCode
        : undefined;
    if (code) {
      const { svg } = await mermaid.render(`diagram-export-${++exportRenderId}`, code);
      if (svg.includes('aria-roledescription="error"') || svg.includes('Syntax error in text')) {
        throw new Error('Diagram syntax could not be rendered cleanly.');
      }
      return getSvgDimensions(svg);
    }
    return createGraphSvg(diagram);
  };

  const getExportFilename = (extension: string) => {
    const safeRepositoryId = repositoryId.replace(/[^a-z0-9._-]+/gi, '-');
    return `${activeDiagramType}-${safeRepositoryId}.${extension}`;
  };

  const handleExportPng = async () => {
    setShowExportMenu(false);
    setExportError(null);
    try {
      const { svg, width, height } = await renderExportSvg();
      const imageUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
      const image = new Image();
      image.onerror = () => {
        URL.revokeObjectURL(imageUrl);
        setExportError('Unable to render the diagram image for export.');
      };
      image.onload = () => {
        try {
          const scale = 2;
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(width * scale);
          canvas.height = Math.ceil(height * scale);
          const context = canvas.getContext('2d');
          if (!context) {
            throw new Error('Your browser could not create an image canvas.');
          }
          context.fillStyle = '#E5F1F7';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            if (blob) {
              downloadBlob(blob, getExportFilename('png'));
            } else {
              setExportError('Your browser could not create a PNG image from this diagram.');
            }
          }, 'image/png');
        } catch (err) {
          setExportError(err instanceof Error ? err.message : 'Unable to export the diagram as PNG.');
        } finally {
          URL.revokeObjectURL(imageUrl);
        }
      };
      image.src = imageUrl;
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to export the diagram as PNG.');
    }
  };

  const handleExportSvg = async () => {
    setShowExportMenu(false);
    setExportError(null);
    try {
      const { svg } = await renderExportSvg();
      downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), getExportFilename('svg'));
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to export the diagram as SVG.');
    }
  };

  const handleExportJson = () => {
    setShowExportMenu(false);
    setExportError(null);
    if (!diagram) return;
    const blob = new Blob([JSON.stringify(diagram, null, 2)], { type: 'application/json;charset=utf-8' });
    downloadBlob(blob, getExportFilename('json'));
  };

  useEffect(() => {
    setDrilldownModule(null);
  }, [repositoryId, activeDiagramType]);

  useEffect(() => {
    let cancelled = false;
    async function loadDiagram() {
      const cacheKey = `${repositoryId}:${activeDiagramType}:${drilldownModule?.id ?? ''}`;
      const cached = diagramCacheRef.current.get(cacheKey);
      setError(null);
      setExportError(null);
      setSelectedEdge(null);
      setSelectedNode(null);
      setHoveredNodeId(null);
      setExpandedNodeDetails(null);
      setActiveScenarioIdx(0);
      if (cached) {
        setDiagram(cached);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const endpoint =
          drilldownModule && activeDiagramType === 'system_architecture'
            ? `/api/repositories/${encodeURIComponent(repositoryId)}/diagrams/system_architecture/modules/${encodeURIComponent(drilldownModule.id)}`
            : `/api/repositories/${encodeURIComponent(repositoryId)}/diagrams/${activeDiagramType}`;
        const res = await apiFetch(endpoint);
        const json = await safeJson<{ diagram?: DiagramPayload; error?: string }>(res);
        if (!res.ok || !json.diagram) {
          throw new Error(json.error || 'Failed to load diagram.');
        }
        diagramCacheRef.current.set(cacheKey, json.diagram);
        if (!cancelled) {
          setDiagram(json.diagram);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load diagram.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadDiagram();
    return () => {
      cancelled = true;
    };
  }, [repositoryId, activeDiagramType, drilldownModule]);

  useEffect(() => {
    if (!diagram || !selectedGraphNodeId) return;
    const match = diagram.nodes.find(
      (node) => node.graphNodeId === selectedGraphNodeId || node.id === selectedGraphNodeId
    );
    if (!match) return;
    setSelectedNode((prev) => {
      if (prev?.id === match.id) return prev;
      setExpandedNodeDetails(null);
      return match;
    });
  }, [diagram, selectedGraphNodeId]);

  const handleSelectNode = useCallback(async (visualNode: DiagramVisualNode) => {
    openNodesPanel();
    setSelectedNode(visualNode);
    setSelectedEdge(null);
    setHoveredNodeId(null);
    setExpandedNodeDetails(null);
    onSelectGraphNode(visualNode);

    try {
      const res = await apiFetch(
        `/api/repositories/${encodeURIComponent(repositoryId)}/diagrams/${activeDiagramType}/nodes/${encodeURIComponent(visualNode.id)}`,
      );
      if (res.ok) {
        const details = await safeJson<{
          symbols: ExtractedSymbol[];
          incoming: DiagramVisualEdge[];
          outgoing: DiagramVisualEdge[];
        }>(res);
        setExpandedNodeDetails(details);
      }
    } catch {
      // ignore inspector fetch error
    }
  }, [repositoryId, activeDiagramType, onSelectGraphNode, openNodesPanel]);

  const handleChangeDiagramType = (type: DiagramType) => {
    setSelectedNode(null);
    setSelectedEdge(null);
    setHoveredNodeId(null);
    setExpandedNodeDetails(null);
    onChangeDiagramType(type);
  };

  const externalNodeCount = useMemo(
    () => (diagram?.nodes.filter((n) => n.category === 'external').length ?? 0),
    [diagram]
  );

  const visibleNodes = useMemo(() => {
    if (!diagram) return [];
    if (showExternalNodes || externalNodeCount === 0) return diagram.nodes;
    return diagram.nodes.filter((n) => n.category !== 'external');
  }, [diagram, showExternalNodes, externalNodeCount]);

  const visibleNodeIdSet = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const visibleEdges = useMemo(() => {
    if (!diagram) return [];
    return diagram.edges.filter((e) => visibleNodeIdSet.has(e.source) && visibleNodeIdSet.has(e.target));
  }, [diagram, visibleNodeIdSet]);

  // Locked selection always wins over hover so moving the cursor never dims the selected node or its neighbors
  const effectiveSelectedNodeId = useMemo(() => {
    if (selectedNode && visibleNodeIdSet.has(selectedNode.id)) return selectedNode.id;
    if (selectedGraphNodeId) {
      const match = visibleNodes.find(
        (n) => n.graphNodeId === selectedGraphNodeId || n.id === selectedGraphNodeId
      );
      if (match) return match.id;
    }
    return null;
  }, [selectedNode, selectedGraphNodeId, visibleNodeIdSet, visibleNodes]);

  const activeFocusEdgeId =
    selectedEdge && visibleEdges.some((e) => e.id === selectedEdge.id) ? selectedEdge.id : null;
  const activeFocusNodeId = activeFocusEdgeId
    ? null
    : effectiveSelectedNodeId ?? (hoveredNodeId && visibleNodeIdSet.has(hoveredNodeId) ? hoveredNodeId : null);

  const connectedNodeIds = useMemo(() => {
    if (!diagram) return null;
    if (activeFocusEdgeId) {
      const targetEdge = visibleEdges.find((e) => e.id === activeFocusEdgeId);
      if (targetEdge) return new Set<string>([targetEdge.source, targetEdge.target]);
    }
    if (!activeFocusNodeId) return null;
    const set = new Set<string>([activeFocusNodeId]);
    for (const e of visibleEdges) {
      if (e.source === activeFocusNodeId) set.add(e.target);
      if (e.target === activeFocusNodeId) set.add(e.source);
    }
    return set;
  }, [activeFocusNodeId, activeFocusEdgeId, diagram, visibleEdges]);

  const rfNodes: Node<CustomNodeData>[] = useMemo(() => {
    if (!diagram) return [];
    const q = diagramSearch.trim().toLowerCase();
    return visibleNodes.map((n) => {
      const isSelected = effectiveSelectedNodeId === n.id;
      const isConnected = Boolean(connectedNodeIds && connectedNodeIds.has(n.id));
      const matchesSearch = !q || n.label.toLowerCase().includes(q) || (n.file_path ?? '').toLowerCase().includes(q);
      const isDimmed = !isSelected && !isConnected && (!matchesSearch || connectedNodeIds !== null);
      return {
        id: n.id,
        type: 'archNode',
        position: { x: n.x, y: n.y },
        // Explicit dimensions prevent React Flow v12 from dropping measured state and hiding nodes/edges on selection updates
        initialWidth: 240,
        initialHeight: 84,
        measured: { width: 240, height: 84 },
        zIndex: isSelected ? 30 : isConnected ? 20 : 1,
        data: {
          visual: n,
          isSelected,
          isPathHighlighted: isConnected && !isSelected,
          isDimmed,
        },
      };
    });
  }, [diagram, visibleNodes, effectiveSelectedNodeId, diagramSearch, connectedNodeIds]);

  const translateExtent = useMemo<[[number, number], [number, number]] | undefined>(() => {
    if (visibleNodes.length === 0) return undefined;
    const minX = Math.min(...visibleNodes.map((n) => n.x)) - 500;
    const minY = Math.min(...visibleNodes.map((n) => n.y)) - 400;
    const maxX = Math.max(...visibleNodes.map((n) => n.x + 240)) + 500;
    const maxY = Math.max(...visibleNodes.map((n) => n.y + 84)) + 400;
    return [
      [minX, minY],
      [maxX, maxY],
    ];
  }, [visibleNodes]);

  useEffect(() => {
    if (displayMode !== 'diagrams' || !diagram?.available || isMermaidOnly || viewMode !== 'interactive') return;
    const raf = window.requestAnimationFrame(() => {
      rfInstanceRef.current?.fitView({ padding: 0.22, duration: 120 });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [diagram?.id, diagram?.available, isMermaidOnly, viewMode, showExternalNodes, displayMode]);

  const rfEdges: Edge<RoutedEdgeData>[] = useMemo(() => {
    if (!diagram) return [];
    const nodeMap = new Map(visibleNodes.map((n) => [n.id, n]));

    return visibleEdges.map((e) => {
      const srcNode = nodeMap.get(e.source);
      const tgtNode = nodeMap.get(e.target);
      const involvesExternal = srcNode?.category === 'external' || tgtNode?.category === 'external';
      const isFocusedEdge = activeFocusEdgeId === e.id;
      const isConnectedToFocus =
        Boolean(activeFocusNodeId) && (e.source === activeFocusNodeId || e.target === activeFocusNodeId);
      const popUp = isFocusedEdge || isConnectedToFocus;
      const hasAnyFocus = Boolean(activeFocusNodeId || activeFocusEdgeId);

      const baseColor =
        e.confidence === 'inferred'
          ? '#D97706'
          : involvesExternal
            ? '#64748B'
            : appTheme === 'dark'
              ? '#94A3B8'
              : '#334155';
      const activeColor = e.confidence === 'inferred' ? '#F59E0B' : appTheme === 'dark' ? '#38BDF8' : '#0284C7';
      const restingOpacity = involvesExternal ? 0.48 : 0.78;

      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'routed',
        data: { waypoints: e.waypoints },
        zIndex: popUp ? 25 : involvesExternal ? 1 : 5,
        animated: Boolean(popUp),
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: popUp ? activeColor : baseColor,
        },
        style: {
          stroke: popUp ? activeColor : baseColor,
          strokeWidth: popUp ? 2.6 : 1.6,
          strokeDasharray: e.confidence === 'inferred' && !popUp ? '5 4' : undefined,
          opacity: popUp ? 1 : hasAnyFocus ? 0.14 : restingOpacity,
          transition: 'opacity 150ms ease, stroke-width 150ms ease',
        },
      };
    });
  }, [diagram, visibleNodes, visibleEdges, activeFocusNodeId, activeFocusEdgeId, appTheme]);

  const activeScenario = diagram?.scenarios?.[activeScenarioIdx];

  const handleMermaidNodeClick = useCallback(
    ({ id, text }: { id: string; text: string }) => {
      if (!diagram) return;
      const safeId = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_');

      // 1. Flowchart buildMermaidFromDiagram IDs: flowchart-N<idx>-...
      const flowIdxMatch = id.match(/(?:^|-)N(\d+)(?:-|$)/);
      if (flowIdxMatch) {
        const candidate = diagram.nodes[Number(flowIdxMatch[1])];
        if (candidate) {
          void handleSelectNode(candidate);
          return;
        }
      }

      // 2. Flowchart sanitized node IDs (e.g. CI/CD) or Class Diagram classId-<ClassName>-...
      const classIdMatch = id.match(/^classId-(.+?)-\d+$/);
      const flowCustomMatch = id.match(/^flowchart-(.+?)-\d+$/);
      const extractedId = classIdMatch?.[1] ?? flowCustomMatch?.[1] ?? id;
      if (extractedId) {
        const byId = diagram.nodes.find(
          (n) =>
            n.id === extractedId ||
            safeId(n.id) === extractedId ||
            safeId(n.label) === extractedId
        );
        if (byId) {
          void handleSelectNode(byId);
          return;
        }
      }

      // 3. Sequence diagram participant_<idx> or participant text
      const partMatch = id.match(/participant_(\d+)/);
      const seqParticipant =
        (partMatch && activeScenario?.participants[Number(partMatch[1])]) ||
        activeScenario?.participants.find((p) => p === text.trim());
      if (seqParticipant) {
        const existing = diagram.nodes.find(
          (n) => n.id === `seq_p:${seqParticipant}` || n.label === seqParticipant
        );
        if (existing) {
          void handleSelectNode(existing);
          return;
        }
        const stepWithFile = activeScenario?.steps.find(
          (st) => (st.from === seqParticipant || st.to === seqParticipant) && st.file_path
        );
        void handleSelectNode({
          id: `seq_p:${seqParticipant}`,
          graphNodeId: `seq_p:${seqParticipant}`,
          label: seqParticipant,
          sublabel: stepWithFile?.file_path
            ? `${stepWithFile.file_path}:${stepWithFile.start_line ?? 1}`
            : 'Sequence Participant',
          category: stepWithFile?.file_path ? 'function' : 'external',
          layer: 0,
          x: 0,
          y: 0,
          file_path: stepWithFile?.file_path,
          start_line: stepWithFile?.start_line,
          end_line: stepWithFile?.end_line,
          description: `Participant in ${activeScenario?.title ?? 'sequence trace'}.`,
          confidence: stepWithFile?.file_path ? 'verified' : 'inferred',
        });
        return;
      }

      // 4. Label / first-line text match fallback
      const cleanText = text.split(/[\r\n]/)[0]?.trim() ?? '';
      if (cleanText) {
        const byLabel =
          diagram.nodes.find((n) => n.label === cleanText) ||
          diagram.nodes.find(
            (n) => cleanText.startsWith(n.label) || safeId(n.label) === safeId(cleanText)
          );
        if (byLabel) {
          void handleSelectNode(byLabel);
        }
      }
    },
    [diagram, activeScenario, handleSelectNode]
  );
  const selectedNodeIndex =
    diagram && selectedNode ? diagram.nodes.findIndex((node) => node.id === selectedNode.id) : -1;
  const selectedFileMeta = useMemo(
    () => (selectedNode?.file_path ? filesMeta.find((file) => file.path === selectedNode.file_path) : undefined),
    [filesMeta, selectedNode?.file_path]
  );
  const selectedFileDetails = useMemo(() => {
    if (!selectedFileMeta) return '';
    if (selectedFileMeta.exports.length > 0) {
      const visibleExports = selectedFileMeta.exports.slice(0, 3);
      const remainingCount = selectedFileMeta.exports.length - visibleExports.length;
      return `Exports ${visibleExports.join(', ')}${remainingCount > 0 ? `, plus ${remainingCount} more` : ''}.`;
    }
    if (selectedFileMeta.entryPointReason) {
      return `Entry point: ${selectedFileMeta.entryPointReason}.`;
    }
    const importLabel = selectedFileMeta.imports.length === 1 ? 'import' : 'imports';
    return `Contains ${selectedFileMeta.symbolIds.length} analyzed symbols and uses ${selectedFileMeta.imports.length} ${importLabel}.`;
  }, [selectedFileMeta]);
  const nodeRelationshipSummary = useMemo(() => {
    if (!diagram || !selectedNode) return '';

    const connections = diagram.edges.filter(
      (edge) => edge.source === selectedNode.id || edge.target === selectedNode.id
    );
    if (connections.length === 0) {
      return 'No direct connections are recorded for this node, so this diagram does not specify shared data.';
    }

    const edge = connections[0];
    const isOutgoing = edge.source === selectedNode.id;
    const otherNodeId = isOutgoing ? edge.target : edge.source;
    const otherNode = diagram.nodes.find((node) => node.id === otherNodeId);
    if (!otherNode) {
      return 'A direct connection is recorded, but the related node details are unavailable.';
    }

    const relationship = edge.label || edge.relationship.replace(/_/g, ' ');
    let sharedInformation = edge.explanation;
    if (!sharedInformation && edge.relationship === 'inherits') {
      sharedInformation = isOutgoing
        ? `It inherits methods and fields from ${otherNode.label}.`
        : `${otherNode.label} inherits methods and fields from this node.`;
    } else if (!sharedInformation && edge.relationship === 'implements') {
      sharedInformation = isOutgoing
        ? `It fulfills the contract defined by ${otherNode.label}.`
        : `${otherNode.label} fulfills this node's contract.`;
    } else if (!sharedInformation) {
      sharedInformation =
        edge.relationship === 'sends_data_to'
          ? `This flow passes ${relationship}; the exact payload is not listed.`
          : `This shows a ${relationship} relationship; no specific data payload is recorded.`;
    }

    const moreConnections =
      connections.length > 1 ? ` ${connections.length - 1} additional direct connection(s) are listed below.` : '';
    return (
      `${isOutgoing ? 'Outgoing' : 'Incoming'} relationship with ${otherNode.label}: ${relationship}. ` +
      `Shared/context: ${sharedInformation}${moreConnections}`
    );
  }, [diagram, selectedNode]);
  const navigateSelectedNode = useCallback((direction: -1 | 1) => {
    if (!diagram || selectedNodeIndex < 0) return;
    const nextNode = diagram.nodes[selectedNodeIndex + direction];
    if (nextNode) void handleSelectNode(nextNode);
  }, [diagram, selectedNodeIndex, handleSelectNode]);

  useEffect(() => {
    if (!selectedNode || selectedNodeIndex < 0) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"]'))
      ) {
        return;
      }

      if (event.key === 'ArrowLeft' && selectedNodeIndex > 0) {
        event.preventDefault();
        navigateSelectedNode(-1);
      } else if (event.key === 'ArrowRight' && diagram && selectedNodeIndex < diagram.nodes.length - 1) {
        event.preventDefault();
        navigateSelectedNode(1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [diagram, navigateSelectedNode, selectedNode, selectedNodeIndex]);

  return (
    <div className="flex h-full flex-col bg-[#0B0D10]">
      {/* Diagram Category Switcher + Controls */}
      {displayMode === 'diagrams' && (
        <>
          <div className="relative z-30 border-b border-[#232832] bg-[#111419] px-4 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 overflow-x-auto">
                {DIAGRAM_TABS.map((tab) => {
                  const active = activeDiagramType === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => handleChangeDiagramType(tab.id)}
                      className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        active
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-[#E6E9EF]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="relative w-44">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]" />
                  <input
                    type="text"
                    value={diagramSearch}
                    onChange={(e) => setDiagramSearch(e.target.value)}
                    placeholder="Find node or file..."
                    className="w-full rounded border border-[#232832] bg-[#0B0D10] py-1 pl-7 pr-2 text-[11px] text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500/60 focus:outline-none"
                  />
                </div>

                {diagram?.mermaidCode && !isMermaidOnly && (
                  <div className="flex items-center rounded border border-[#232832] bg-[#0B0D10] p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode('interactive')}
                      className={`rounded px-2 py-0.5 text-[11px] cursor-pointer ${
                        viewMode === 'interactive' ? 'bg-[#1A1F28] text-[#E6E9EF]' : 'text-[#6B7280]'
                      }`}
                    >
                      Interactive
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('mermaid')}
                      className={`rounded px-2 py-0.5 text-[11px] cursor-pointer ${
                        viewMode === 'mermaid' ? 'bg-[#1A1F28] text-[#E6E9EF]' : 'text-[#6B7280]'
                      }`}
                    >
                      Mermaid
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowGraphHelp((p) => !p)}
                  className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    showGraphHelp
                      ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                      : 'border-[#232832] text-[#9CA3AF] hover:text-[#E6E9EF]'
                  }`}
                  title="Learn what lines, nodes, and confidence levels mean"
                >
                  <Info className="h-3 w-3" />
                  <span>How to Read Graphs</span>
                </button>

                {diagram && (
                  <div ref={exportMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setShowExportMenu((p) => !p)}
                      aria-expanded={showExportMenu}
                      aria-haspopup="menu"
                      className="flex items-center gap-1 rounded border border-[#232832] bg-[#141820] px-2.5 py-1 text-[11px] font-medium text-[#E6E9EF] hover:border-sky-500/50 cursor-pointer"
                      title="Export diagram data or mermaid markup"
                    >
                      <Download className="h-3 w-3 text-sky-400" />
                      <span>Export</span>
                    </button>

                    {showExportMenu && (
                      <div
                        role="menu"
                        className="absolute right-0 top-full mt-1 w-48 rounded-lg border border-[#9ec6dc] bg-[#eef7fc] p-1 shadow-2xl z-50 space-y-1 dark:border-white/15 dark:bg-[#141417]"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleExportPng}
                          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-[#132834] hover:bg-[#cde7f5] dark:text-zinc-200 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
                        >
                          <span>PNG Image (.png)</span>
                          <span className="font-mono text-[10px] text-[#466373] dark:text-zinc-400">Raster</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleExportSvg}
                          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-[#132834] hover:bg-[#cde7f5] dark:text-zinc-200 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
                        >
                          <span>SVG Vector (.svg)</span>
                          <span className="font-mono text-[10px] text-[#466373] dark:text-zinc-400">Vector</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleExportJson}
                          className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-[#132834] hover:bg-[#cde7f5] dark:text-zinc-200 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
                        >
                          <span>Graph Data (.json)</span>
                          <span className="font-mono text-[10px] text-[#466373] dark:text-zinc-400">Schema</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {diagram && (
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9CA3AF]">
                <span>{diagram.subtitle}</span>
                <span className="font-mono tabular-nums text-[#6B7280]">
                  {diagram.nodes.length} nodes · {diagram.edges.length} edges
                </span>
              </div>
            )}
          </div>

          {exportError && (
            <div
              role="alert"
              className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 shrink-0"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{exportError}</span>
              </div>
              <button
                type="button"
                onClick={() => setExportError(null)}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium hover:bg-rose-500/20 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {showGraphHelp && (
            <div className="border-b border-[#232832] bg-[#0D1015] px-4 py-3 text-xs text-[#D1D5DB] space-y-2 shrink-0">
              <div className="flex items-center justify-between font-semibold text-[#F3F4F6]">
                <span>Knowledge Graph & Diagram Legend Guide</span>
                <button
                  type="button"
                  onClick={() => setShowGraphHelp(false)}
                  className="text-[11px] text-[#9CA3AF] hover:text-[#E6E9EF] cursor-pointer"
                >
                  Close Guide
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                <div className="space-y-1.5 rounded border border-[#232832] bg-[#111419] p-2.5">
                  <div className="font-medium text-sky-300">Edge Lines (Connections)</div>
                  <ul className="space-y-1 text-[11px] text-[#9CA3AF] list-disc list-inside">
                    <li><strong className="text-[#E6E9EF]">Solid Lines:</strong> Direct, verified dependencies, imports, or direct function calls parsed from AST.</li>
                    <li><strong className="text-[#E6E9EF]">Dotted Lines:</strong> Inferred relationships, indirect data flows, asynchronous triggers, or heuristic connections.</li>
                  </ul>
                </div>
                <div className="space-y-1.5 rounded border border-[#232832] bg-[#111419] p-2.5">
                  <div className="font-medium text-sky-300">Confidence & Interaction</div>
                  <ul className="space-y-1 text-[11px] text-[#9CA3AF] list-disc list-inside">
                    <li><strong className="text-emerald-400">Verified (Green):</strong> Extracted directly from code AST / config.</li>
                    <li><strong className="text-amber-400">Inferred (Amber):</strong> Deduced via naming conventions or data patterns.</li>
                    <li><strong className="text-[#E6E9EF]">Actions:</strong> Click any node for details & functions; double-click to jump to source code.</li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Main Diagram / Source Code Area + Persistent Nodes / Explanation Drawer */}
      <div className="relative flex flex-1 min-h-0">
        {/* Visual or Source Code Layer */}
        {displayMode !== 'diagrams' ? (
          <div className="flex-1 min-w-0 h-full overflow-hidden">{codePanel}</div>
        ) : (
        <div className="flex flex-col flex-1 min-w-0 h-full overflow-hidden">
          {drilldownModule && activeDiagramType === 'system_architecture' && (
            <div className="flex items-center justify-between gap-2 border-b border-[#232832] bg-[#0D1015] px-4 py-1.5 text-xs shrink-0">
              <div className="flex items-center gap-1.5 text-[#9CA3AF]">
                <button
                  type="button"
                  onClick={() => setDrilldownModule(null)}
                  className="text-sky-400 hover:text-sky-300 font-medium cursor-pointer"
                >
                  System Architecture
                </button>
                <span>/</span>
                <span className="font-semibold text-[#F3F4F6]">{drilldownModule.label}</span>
              </div>
              <button
                type="button"
                onClick={() => setDrilldownModule(null)}
                className="flex items-center gap-1 rounded border border-[#232832] px-2 py-0.5 text-[11px] text-[#D1D5DB] hover:border-sky-500/50 cursor-pointer"
              >
                <ChevronLeft className="h-3 w-3" />
                <span>Back to Overview</span>
              </button>
            </div>
          )}
          <div className="flex-1 min-h-0 overflow-hidden">
          {loading ? (
            <div className="flex h-full items-center justify-center text-xs text-[#9CA3AF]">
              Generating {activeDiagramType.replace(/_/g, ' ')} view from repository knowledge graph...
            </div>
          ) : error ? (
            <div className="flex h-full items-center justify-center p-6 text-xs text-rose-400">
              {error}
            </div>
          ) : !diagram?.available ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <GitBranch className="h-8 w-8 text-[#4B5563] mb-3" />
              <h3 className="text-sm font-semibold text-[#E6E9EF] mb-1">
                {diagram?.title ?? 'Diagram'} not present in repository
              </h3>
              <p className="max-w-md text-xs leading-relaxed text-[#9CA3AF] mb-4">
                {diagram?.availabilityNote || 'No supporting files or symbols were detected for this diagram category.'}
              </p>
              <button
                type="button"
                onClick={() => handleChangeDiagramType('system_architecture')}
                className="rounded-md border border-[#232832] bg-[#141820] px-3 py-1.5 text-xs font-medium text-[#E6E9EF] hover:border-sky-500/50 cursor-pointer"
              >
                Return to System Architecture
              </button>
            </div>
          ) : activeDiagramType === 'sequence' && diagram.scenarios && diagram.scenarios.length > 0 ? (
            <div className="flex h-full flex-col overflow-y-auto p-4 space-y-4">
              {/* Scenario selector */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {diagram.scenarios.map((sc, idx) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => setActiveScenarioIdx(idx)}
                      className={`rounded-md border px-2.5 py-1 text-xs transition-colors cursor-pointer ${
                        activeScenarioIdx === idx
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                          : 'border-[#232832] bg-[#111419] text-[#9CA3AF] hover:text-[#E6E9EF]'
                      }`}
                    >
                      {sc.title}
                    </button>
                  ))}
                </div>
              </div>

              {activeScenario && (
                <>
                  <div className="rounded-lg border border-[#232832] bg-[#111419] p-3 text-xs text-[#9CA3AF]">
                    {activeScenario.description}
                  </div>
                  <MermaidDiagram code={activeScenario.mermaidCode} onNodeClick={handleMermaidNodeClick} />
                </>
              )}
            </div>
          ) : (isMermaidOnly || viewMode === 'mermaid') && diagram.mermaidCode ? (
            <div className="h-full overflow-auto p-4">
              <MermaidDiagram code={diagram.mermaidCode} onNodeClick={handleMermaidNodeClick} />
            </div>
          ) : (
            <div ref={rfWrapperRef} className="relative h-full w-full">
            {externalNodeCount > 0 && (
              <div className="absolute right-3 top-3 z-20 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowExternalNodes((prev) => !prev)}
                  aria-pressed={showExternalNodes}
                  title={showExternalNodes ? 'Hide external packages from side column' : 'Show external packages on side column'}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium backdrop-blur-md transition-colors cursor-pointer ${
                    showExternalNodes
                      ? 'border-sky-500/50 bg-[#141820] text-sky-400'
                      : 'border-[#232832] bg-[#111419] text-[#9CA3AF] hover:text-[#E6E9EF]'
                  }`}
                >
                  {showExternalNodes ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  <span>Externals ({externalNodeCount})</span>
                </button>
              </div>
            )}
            <ReactFlow
              onInit={(inst) => {
                rfInstanceRef.current = inst;
                inst.fitView({ padding: 0.22 });
              }}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              fitView
              fitViewOptions={{ padding: 0.22 }}
              translateExtent={translateExtent}
              nodesDraggable={false}
              panOnScroll={true}
              panOnScrollSpeed={0.9}
              panOnDrag={[1, 2, 0]}
              selectionOnDrag={false}
              zoomOnScroll={true}
              zoomOnPinch={true}
              minZoom={0.18}
              maxZoom={2.5}
              preventScrolling={false}
              onNodeMouseEnter={(_evt, node) => {
                if (!effectiveSelectedNodeId && !activeFocusEdgeId) {
                  setHoveredNodeId(node.id);
                }
              }}
              onNodeMouseLeave={() => setHoveredNodeId(null)}
              onPaneClick={() => {
                setSelectedNode(null);
                setSelectedEdge(null);
                setHoveredNodeId(null);
                onSelectGraphNode(null);
              }}
              onNodeClick={(_evt, node) => {
                const visual = (node.data as CustomNodeData).visual;
                void handleSelectNode(visual);
              }}
              onNodeDoubleClick={(_evt, node) => {
                const visual = (node.data as CustomNodeData).visual;
                if (visual.file_path) {
                  onOpenCodeLocation(visual.file_path, visual.start_line, visual.end_line);
                }
              }}
              onEdgeClick={(_evt, edge) => {
                const ve = diagram.edges.find((de) => de.id === edge.id);
                if (ve) {
                  openNodesPanel();
                  setSelectedNode(null);
                  setHoveredNodeId(null);
                  onSelectGraphNode(null);
                  setSelectedEdge(ve);
                }
              }}
              proOptions={{ hideAttribution: true }}
            >
              <Controls />
              {showMinimap && (
                <MiniMap
                  nodeColor={appTheme === 'dark' ? '#3f3f46' : '#B6D7E6'}
                  maskColor={appTheme === 'dark' ? 'rgba(9, 9, 11, 0.72)' : 'rgba(244, 247, 249, 0.75)'}
                />
              )}
            </ReactFlow>
            </div>
          )}
          </div>
        </div>
        )}

        {/* Explanation & Code Layer Inspector Drawer */}
        {!isNodesCollapsed && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-[#232832] bg-[#111419]">
            <div className="flex items-center justify-between gap-2 border-b border-[#232832] px-3.5 py-2.5 select-none shrink-0">
              <h2 className="text-xs font-semibold text-[#E6E9EF]">
                {selectedNode ? 'Node Explanation' : selectedEdge ? 'Connection Details' : 'Nodes'}
              </h2>
              <div className="flex items-center gap-2">
                {selectedNode || selectedEdge ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedNode(null);
                      setSelectedEdge(null);
                      setHoveredNodeId(null);
                      onSelectGraphNode(null);
                    }}
                    className="rounded px-1.5 py-0.5 text-[11px] text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300 transition-colors cursor-pointer"
                  >
                    All Nodes
                  </button>
                ) : diagram ? (
                  <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                    {diagram.nodes.length} nodes
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={handleToggleNodes}
                  title="Collapse Nodes Panel"
                  aria-label="Collapse Nodes Panel"
                  className="rounded p-1 text-[#6B7280] hover:bg-[#1A1F28] hover:text-[#E6E9EF] cursor-pointer"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
            {!selectedNode && !selectedEdge && (
              <div className="space-y-2">
                {loading ? (
                  <p className="text-xs text-[#9CA3AF]">Loading nodes...</p>
                ) : diagram?.available && diagram.nodes.length > 0 ? (
                  <div className="space-y-2">
                    {diagram.nodes.map((node) => (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => void handleSelectNode(node)}
                        aria-label={`Select ${node.label}`}
                        className="block w-full rounded-md border border-[#232832] bg-[#0D1015] p-2.5 text-left hover:border-sky-500/50 transition-colors"
                      >
                        <span className="block truncate text-xs font-medium text-[#E6E9EF]">
                          {node.label}
                        </span>
                        <span className="mt-1 line-clamp-2 block text-[11px] leading-relaxed text-[#9CA3AF]">
                          {node.description || 'No description available.'}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[#9CA3AF]">No nodes are available in this diagram.</p>
                )}
              </div>
            )}
            {selectedNode && (
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-sky-400">
                      {selectedNode.category}
                    </span>
                    <ConfidenceLabel level={selectedNode.confidence} />
                  </div>
                  <h3 className="text-sm font-semibold text-[#F3F4F6] break-words">
                    {selectedNode.label}
                  </h3>
                  {selectedNode.sublabel && (
                    <p className="text-xs text-[#9CA3AF] mt-0.5">{selectedNode.sublabel}</p>
                  )}
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => navigateSelectedNode(-1)}
                      disabled={selectedNodeIndex <= 0}
                      aria-label="Previous node"
                      className="flex items-center gap-1 rounded border border-[#232832] px-2 py-1 text-[11px] text-[#D1D5DB] hover:border-sky-500/50 hover:text-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3 w-3" />
                      Previous
                    </button>
                    <span className="text-[10px] tabular-nums text-[#6B7280]">
                      {selectedNodeIndex + 1} / {diagram?.nodes.length ?? 0}
                    </span>
                    <button
                      type="button"
                      onClick={() => navigateSelectedNode(1)}
                      disabled={!diagram || selectedNodeIndex < 0 || selectedNodeIndex >= diagram.nodes.length - 1}
                      aria-label="Next node"
                      className="flex items-center gap-1 rounded border border-[#232832] px-2 py-1 text-[11px] text-[#D1D5DB] hover:border-sky-500/50 hover:text-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Next
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  {selectedNode.description}
                </p>

                <div className="rounded-md border border-[#232832] bg-[#0D1015] p-2.5">
                  <h4 className="mb-1 text-[11px] font-semibold text-sky-300">
                    Relationship & shared data
                  </h4>
                  <p className="text-xs leading-relaxed text-[#9CA3AF]">{nodeRelationshipSummary}</p>
                </div>

                {selectedNode.file_path && (
                  <div className="rounded-md border border-[#232832] bg-[#0D1015] p-2.5">
                    <h4 className="mb-1 text-[11px] font-semibold text-sky-300">File overview</h4>
                    {selectedFileMeta ? (
                      <>
                        <p className="text-xs leading-relaxed text-[#9CA3AF]">
                          {selectedFileMeta.summary || 'No file summary is available.'}
                        </p>
                        <p className="mt-1 text-xs leading-relaxed text-[#9CA3AF]">
                          {selectedFileDetails}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs leading-relaxed text-[#9CA3AF]">
                        File overview is unavailable for this node.
                      </p>
                    )}
                  </div>
                )}

                {/* Primary Actions */}
                <div className="flex flex-col gap-2">
                  {selectedNode.category === 'module' &&
                    activeDiagramType === 'system_architecture' &&
                    !drilldownModule && (
                      <button
                        type="button"
                        onClick={() =>
                          setDrilldownModule({ id: selectedNode.graphNodeId, label: selectedNode.label })
                        }
                        className="flex items-center justify-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 transition-colors cursor-pointer"
                      >
                        <GitBranch className="h-3.5 w-3.5" />
                        <span>Expand Module Internals</span>
                      </button>
                    )}
                  {selectedNode.file_path && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenCodeLocation(
                          selectedNode.file_path!,
                          selectedNode.start_line,
                          selectedNode.end_line
                        )
                      }
                      className="flex items-center justify-center gap-1.5 rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 transition-colors cursor-pointer"
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>Open Source Code</span>
                    </button>
                  )}
                  {!hideAskTutor && (
                    <button
                      type="button"
                      onClick={() =>
                        onAskAboutDiagramItem(
                          `Explain the "${selectedNode.label}" ${selectedNode.category} in this diagram, its role, and its connections.`,
                          selectedNode
                        )
                      }
                      className="flex items-center justify-center gap-1.5 rounded-md border border-[#232832] bg-[#161A21] px-3 py-1.5 text-xs font-medium text-[#E6E9EF] hover:border-sky-500/50 transition-colors cursor-pointer"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5 text-sky-400" />
                      <span>Ask Tutor about this node</span>
                    </button>
                  )}
                </div>

                {/* Associated Files */}
                {selectedNode.associatedFiles && selectedNode.associatedFiles.length > 0 && (
                  <div className="border-t border-[#232832] pt-3">
                    <h4 className="text-[11px] font-semibold text-[#9CA3AF] mb-1.5">
                      Associated Files ({selectedNode.associatedFiles.length})
                    </h4>
                    <div className="space-y-1">
                      {selectedNode.associatedFiles.map((fp) => (
                        <button
                          key={fp}
                          type="button"
                          onClick={() => onOpenCodeLocation(fp, 1, 30)}
                          className="block w-full truncate text-left font-mono text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                        >
                          {fp}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Extracted Functions & Classes */}
                {expandedNodeDetails && expandedNodeDetails.symbols.length > 0 && (
                  <div className="border-t border-[#232832] pt-3">
                    <h4 className="text-[11px] font-semibold text-[#9CA3AF] mb-1.5">
                      Functions & Classes ({expandedNodeDetails.symbols.length})
                    </h4>
                    <div className="space-y-1">
                      {expandedNodeDetails.symbols.map((sym) => (
                        <div
                          key={sym.id}
                          role="button"
                          tabIndex={0}
                          draggable
                          onClick={() =>
                            onOpenCodeLocation(sym.file_path, sym.start_line, sym.end_line, sym.id)
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onOpenCodeLocation(sym.file_path, sym.start_line, sym.end_line, sym.id);
                            }
                          }}
                          onDragStart={(e) => {
                            const att = {
                              file_path: sym.file_path,
                              start_line: sym.start_line,
                              end_line: sym.end_line,
                              code: sym.description || `${sym.kind} ${sym.name}`,
                              symbol_name: sym.name,
                            };
                            e.dataTransfer.setData('application/x-codebase-tutor-snippet', JSON.stringify(att));
                            e.dataTransfer.setData(
                              'text/plain',
                              `${sym.name} (${sym.file_path}:L${sym.start_line}-${sym.end_line})`
                            );
                            e.dataTransfer.effectAllowed = 'copy';
                          }}
                          title="Click to inspect source, or drag into Tutor Chat"
                          className="group flex w-full items-center justify-between gap-2 rounded border border-[#232832] bg-[#0B0D10] px-2 py-1 text-left hover:border-sky-500/50 cursor-grab active:cursor-grabbing select-none"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <GripVertical className="h-3 w-3 text-[#6B7280] group-hover:text-sky-400 shrink-0" />
                            <span className="truncate font-mono text-[11px] text-[#E6E9EF]">
                              {sym.name}
                            </span>
                          </div>
                          <span className="font-mono text-[10px] tabular-nums text-[#6B7280] shrink-0">
                            L{sym.start_line}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Incoming / Outgoing Edges */}
                {expandedNodeDetails &&
                  (expandedNodeDetails.incoming.length > 0 || expandedNodeDetails.outgoing.length > 0) && (
                    <div className="border-t border-[#232832] pt-3 space-y-2.5 text-[11px]">
                      {expandedNodeDetails.incoming.length > 0 && (
                        <div>
                          <h4 className="font-semibold text-[#9CA3AF] mb-1">
                            Incoming Connections ({expandedNodeDetails.incoming.length})
                          </h4>
                          {expandedNodeDetails.incoming.map((e) => (
                            <div key={e.id} className="truncate text-[#D1D5DB]">
                              {e.source.replace(/^(mod:|sys_ep:|ext:|file:)/, '')} · {e.label}
                            </div>
                          ))}
                        </div>
                      )}
                      {expandedNodeDetails.outgoing.length > 0 && (
                        <div>
                          <h4 className="font-semibold text-[#9CA3AF] mb-1">
                            Outgoing Connections ({expandedNodeDetails.outgoing.length})
                          </h4>
                          {expandedNodeDetails.outgoing.map((e) => (
                            <div key={e.id} className="truncate text-[#D1D5DB]">
                              {e.label} → {e.target.replace(/^(mod:|sys_ep:|ext:|file:)/, '')}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
              </div>
            )}

            {selectedEdge && (
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-sky-400">
                      Relationship
                    </span>
                    <ConfidenceLabel level={selectedEdge.confidence} />
                  </div>
                  <h3 className="text-sm font-semibold text-[#F3F4F6]">{selectedEdge.label}</h3>
                  <p className="mt-1 font-mono text-[11px] text-[#9CA3AF] break-all">
                    {selectedEdge.source} → {selectedEdge.target}
                  </p>
                </div>

                {selectedEdge.explanation && (
                  <p className="text-xs leading-relaxed text-[#D1D5DB]">
                    {selectedEdge.explanation}
                  </p>
                )}

                {selectedEdge.evidence && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCodeLocation(
                        selectedEdge.evidence!.file_path,
                        selectedEdge.evidence!.start_line,
                        selectedEdge.evidence!.end_line
                      )
                    }
                    className="flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 transition-colors cursor-pointer"
                  >
                    <Code2 className="h-3.5 w-3.5" />
                    <span>
                      Inspect Evidence ({selectedEdge.evidence.file_path}:L{selectedEdge.evidence.start_line})
                    </span>
                  </button>
                )}

                {!hideAskTutor && (
                  <button
                    type="button"
                    onClick={() =>
                      onAskAboutDiagramItem(
                        `Why does ${selectedEdge.source} have a "${selectedEdge.relationship}" relationship to ${selectedEdge.target}?`,
                        undefined,
                        selectedEdge
                      )
                    }
                    className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[#232832] bg-[#161A21] px-3 py-1.5 text-xs font-medium text-[#E6E9EF] hover:border-sky-500/50 cursor-pointer"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5 text-sky-400" />
                    <span>Ask Tutor about connection</span>
                  </button>
                )}
              </div>
            )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
