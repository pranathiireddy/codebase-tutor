import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  type Node,
  type Edge,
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
  Route,
  GripVertical,
  Info,
  Download,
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
  onSelectGraphNode: (node: DiagramVisualNode) => void;
  onOpenCodeLocation: (filePath: string, startLine?: number, endLine?: number, symbolId?: string) => void;
  onAskAboutDiagramItem: (question: string, node?: DiagramVisualNode, edge?: DiagramVisualEdge) => void;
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
      className={`min-w-[200px] max-w-[240px] rounded-lg border px-3 py-2.5 transition-all ${
        isSelected
          ? 'border-sky-500 bg-[#141820] shadow-sm ring-1 ring-sky-500/40 dark:border-white/70 dark:ring-white/30'
          : isPathHighlighted
            ? 'border-sky-500/70 bg-[#131B26]'
            : 'border-[#262C38] bg-[#141820] hover:border-[#3A4354]'
      } ${isDimmed ? 'opacity-35' : 'opacity-100'}`}
    >
      <Handle type="target" position={Position.Top} className="!h-2 !w-2 !border-[#B8D3E0] !bg-[#A9D7EA]" />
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
    </div>
  );
}

const nodeTypes = {
  archNode: ArchitectureNode,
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
  const nodeWidth = 220;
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

    const sourcePosition = offsetNode(source);
    const targetPosition = offsetNode(target);
    const startX = sourcePosition.x + nodeWidth / 2;
    const startY = sourcePosition.y + nodeHeight;
    const endX = targetPosition.x + nodeWidth / 2;
    const endY = targetPosition.y;
    const middleY = (startY + endY) / 2;
    const color = edgeColors[edge.confidence] ?? edgeColors.verified;
    addSvgElement(svg, 'path', {
      d: `M ${startX} ${startY} L ${startX} ${middleY} L ${endX} ${middleY} L ${endX} ${endY}`,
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
}: DiagramExplorerPanelProps) {
  const { appTheme } = useApp();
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
  const defaultViewModeFor = (type: DiagramType): 'interactive' | 'mermaid' =>
    type === 'sequence' || type === 'class_diagram' ? 'mermaid' : 'interactive';
  const [viewMode, setViewMode] = useState<'interactive' | 'mermaid'>(() => defaultViewModeFor(activeDiagramType));
  const [activeScenarioIdx, setActiveScenarioIdx] = useState(0);
  const [showGraphHelp, setShowGraphHelp] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [drilldownModule, setDrilldownModule] = useState<{ id: string; label: string } | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const rfInstanceRef = useRef<ReactFlowInstance<Node<CustomNodeData>, Edge> | null>(null);
  const rfWrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setViewMode(defaultViewModeFor(activeDiagramType));
  }, [activeDiagramType]);

  useEffect(() => {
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
  }, [diagram?.id, viewMode, activeDiagramType, loading]);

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
      viewMode === 'mermaid' && diagram.mermaidCode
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
      setLoading(true);
      setError(null);
      setExportError(null);
      setSelectedEdge(null);
      setSelectedNode(null);
      setExpandedNodeDetails(null);
      setActiveScenarioIdx(0);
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
    if (!diagram) return;
    const match = selectedGraphNodeId
      ? diagram.nodes.find((node) => node.graphNodeId === selectedGraphNodeId || node.id === selectedGraphNodeId)
      : null;
    setSelectedNode((prev) => {
      if (prev?.id !== (match?.id ?? null)) {
        setExpandedNodeDetails(null);
      }
      return match ?? null;
    });
  }, [diagram, selectedGraphNodeId]);

  const handleSelectNode = useCallback(async (visualNode: DiagramVisualNode) => {
    setSelectedNode(visualNode);
    setSelectedEdge(null);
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
  }, [repositoryId, activeDiagramType, onSelectGraphNode]);

  const handleChangeDiagramType = (type: DiagramType) => {
    setSelectedNode(null);
    setSelectedEdge(null);
    setExpandedNodeDetails(null);
    onChangeDiagramType(type);
  };

  // Compute connected path node IDs automatically when any node is selected
  const connectedNodeIds = useMemo(() => {
    if (!selectedNode || !diagram) return null;
    const set = new Set<string>([selectedNode.id]);
    for (const e of diagram.edges) {
      if (e.source === selectedNode.id) set.add(e.target);
      if (e.target === selectedNode.id) set.add(e.source);
    }
    return set;
  }, [selectedNode, diagram]);

  const rfNodes: Node<CustomNodeData>[] = useMemo(() => {
    if (!diagram) return [];
    const q = diagramSearch.trim().toLowerCase();
    return diagram.nodes.map((n) => {
      const isSelected = selectedNode?.id === n.id || (selectedGraphNodeId !== null && n.graphNodeId === selectedGraphNodeId);
      const matchesSearch = !q || n.label.toLowerCase().includes(q) || (n.file_path ?? '').toLowerCase().includes(q);
      const inPath = !connectedNodeIds || connectedNodeIds.has(n.id);
      return {
        id: n.id,
        type: 'archNode',
        position: { x: n.x, y: n.y },
        data: {
          visual: n,
          isSelected,
          isPathHighlighted: Boolean(connectedNodeIds && connectedNodeIds.has(n.id)),
          isDimmed: !matchesSearch || (connectedNodeIds !== null && !connectedNodeIds.has(n.id)),
        },
      };
    });
  }, [diagram, selectedNode, selectedGraphNodeId, diagramSearch, connectedNodeIds]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!diagram) return [];
    const nodeMap = new Map(diagram.nodes.map((n) => [n.id, n]));
    const pairCounts = new Map<string, number>();

    return diagram.edges.map((e) => {
      const src = nodeMap.get(e.source);
      const tgt = nodeMap.get(e.target);

      // Custom collision detection: check if other nodes lie between source and target
      let collisionExtra = 0;
      if (src && tgt) {
        const minX = Math.min(src.x, tgt.x);
        const maxX = Math.max(src.x, tgt.x) + 220;
        const minY = Math.min(src.y, tgt.y);
        const maxY = Math.max(src.y, tgt.y) + 80;

        for (const n of diagram.nodes) {
          if (n.id === e.source || n.id === e.target) continue;
          if (n.x + 110 >= minX && n.x <= maxX && n.y + 40 >= minY && n.y <= maxY) {
            collisionExtra += 32;
          }
        }
      }

      const pairKey = [e.source, e.target].sort().join('::');
      const idx = pairCounts.get(pairKey) ?? 0;
      pairCounts.set(pairKey, idx + 1);

      const isSelected = selectedEdge?.id === e.id;
      const isConnectedToSelected = selectedNode && (e.source === selectedNode.id || e.target === selectedNode.id);
      const inPath = !connectedNodeIds || (connectedNodeIds.has(e.source) && connectedNodeIds.has(e.target));
      const popUp = isSelected || isConnectedToSelected;
      const routeOffset = 24 + collisionExtra + idx * 22;

      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'smoothstep',
        pathOptions: { borderRadius: 20, offset: routeOffset },
        animated: Boolean(popUp),
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: popUp ? '#429DC7' : e.confidence === 'inferred' ? '#F59E0B' : '#64748B',
        },
        style: {
          stroke: popUp ? '#429DC7' : e.confidence === 'inferred' ? '#D97706' : '#475569',
          strokeWidth: popUp ? 3 : 1.5,
          strokeDasharray: e.confidence === 'inferred' && !popUp ? '5 4' : undefined,
          opacity: inPath ? 1 : 0.15,
        },
      };
    });
  }, [diagram, selectedEdge, selectedNode, connectedNodeIds]);

  const activeScenario = diagram?.scenarios?.[activeScenarioIdx];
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
      <div className="border-b border-[#232832] bg-[#111419] px-4 py-2">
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



            {diagram?.mermaidCode && (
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
                    className="absolute right-0 top-full mt-1 w-48 rounded-lg border border-[#232832] bg-[#111419] p-1 shadow-xl z-50 space-y-1"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleExportPng}
                      className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-[#D1D5DB] hover:bg-[#1A1F28] hover:text-[#F3F4F6] cursor-pointer"
                    >
                      <span>PNG Image (.png)</span>
                      <span className="font-mono text-[10px] text-[#6B7280]">Raster</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleExportSvg}
                      className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-[#D1D5DB] hover:bg-[#1A1F28] hover:text-[#F3F4F6] cursor-pointer"
                    >
                      <span>SVG Vector (.svg)</span>
                      <span className="font-mono text-[10px] text-[#6B7280]">Vector</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleExportJson}
                      className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-[#D1D5DB] hover:bg-[#1A1F28] hover:text-[#F3F4F6] cursor-pointer"
                    >
                      <span>Graph Data (.json)</span>
                      <span className="font-mono text-[10px] text-[#6B7280]">Schema</span>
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

      {/* Main Diagram Area + Inspector Drawer */}
      <div className="relative flex flex-1 min-h-0">
        {/* Visual Layer */}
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

                  {viewMode === 'mermaid' ? (
                    <MermaidDiagram code={activeScenario.mermaidCode} />
                  ) : (
                    <div className="space-y-2">
                      {activeScenario.steps.map((step) => (
                        <div
                          key={step.id}
                          onClick={() => {
                            if (step.file_path) {
                              onOpenCodeLocation(step.file_path, step.start_line, step.end_line);
                            }
                          }}
                          className="flex items-center justify-between gap-3 rounded-lg border border-[#232832] bg-[#111419] px-3.5 py-2.5 hover:border-sky-500/50 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="font-mono text-xs tabular-nums text-[#6B7280] w-5 shrink-0">
                              {step.order}.
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-medium text-[#E6E9EF]">
                                <span className="font-mono text-sky-300">{step.from}</span>
                                <ChevronRight className="h-3.5 w-3.5 text-[#6B7280]" />
                                <span className="font-mono text-indigo-300">{step.to}</span>
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-[#9CA3AF] truncate">
                                {step.message}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <ConfidenceLabel level={step.confidence} />
                            {step.file_path && (
                              <span className="font-mono text-[11px] text-sky-400">
                                {step.file_path}:{step.start_line ?? 1}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : viewMode === 'mermaid' && diagram.mermaidCode ? (
            <div className="h-full overflow-auto p-4">
              <MermaidDiagram code={diagram.mermaidCode} />
            </div>
          ) : (
            <div ref={rfWrapperRef} className="h-full w-full">
            <ReactFlow
              onInit={(inst) => {
                rfInstanceRef.current = inst;
              }}
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.25 }}
              panOnScroll={true}
              panOnScrollSpeed={1.6}
              panOnDrag={[1, 2, 0]}
              selectionOnDrag={false}
              zoomOnScroll={true}
              zoomOnPinch={true}
              minZoom={0.15}
              maxZoom={2.5}
              preventScrolling={false}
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
                  const sourceVisual = diagram.nodes.find((n) => n.id === ve.source);
                  if (sourceVisual) {
                    void handleSelectNode(sourceVisual);
                  }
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

        {/* Explanation & Code Layer Inspector Drawer */}
        {(selectedNode || selectedEdge || (diagram?.available && !loading && !error)) && (
          <aside className="w-80 shrink-0 overflow-y-auto border-l border-[#232832] bg-[#111419] p-4">
            {!selectedNode && !selectedEdge && diagram?.available && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-[#F3F4F6]">Nodes</h3>
                {diagram.nodes.length > 0 ? (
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
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
