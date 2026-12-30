import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import mermaid from 'mermaid';
import { useApp } from '../context/AppContext';

function configureMermaidTheme(appTheme: 'light' | 'dark') {
  const isDark = appTheme === 'dark';
  mermaid.initialize({
    startOnLoad: false,
    theme: 'base',
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    flowchart: {
      curve: 'linear',
      padding: 16,
      nodeSpacing: 52,
      rankSpacing: 64,
      useMaxWidth: true,
    },
    themeVariables: isDark
      ? {
          darkMode: true,
          background: '#0b0b0d',
          primaryColor: '#18181c',
          primaryTextColor: '#fafafa',
          primaryBorderColor: '#3f3f46',
          lineColor: '#a1a1aa',
          secondaryColor: '#141417',
          tertiaryColor: '#27272a',
          actorBkg: '#18181c',
          actorBorder: '#52525b',
          actorTextColor: '#fafafa',
          noteBkgColor: '#18181c',
          noteTextColor: '#e4e4e7',
          noteBorderColor: '#3f3f46',
          fontFamily: 'Onest, sans-serif',
          fontSize: '12px',
        }
      : {
          darkMode: false,
          background: '#E5F1F7',
          primaryColor: '#D8EAF3',
          primaryTextColor: '#172D3A',
          primaryBorderColor: '#AFCFDF',
          lineColor: '#559DBE',
          secondaryColor: '#EAF4F8',
          tertiaryColor: '#CFE5F0',
          fontFamily: 'Onest, sans-serif',
          fontSize: '12px',
        },
  });
}

export function MermaidDiagram({
  code,
  onNodeClick,
}: {
  code: string;
  onNodeClick?: (target: { id: string; text: string }) => void;
}) {
  const { appTheme } = useApp();
  const reactId = useId().replace(/:/g, '_');
  const [svg, setSvg] = useState<string>('');
  const [svgNaturalWidth, setSvgNaturalWidth] = useState<number | null>(null);
  const [rendering, setRendering] = useState<boolean>(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragState = useRef<{
    active: boolean;
    moved: boolean;
    x: number;
    y: number;
    scrollLeft: number;
    scrollTop: number;
  }>({
    active: false,
    moved: false,
    x: 0,
    y: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  const clampZoom = (next: number) => Math.min(3, Math.max(0.5, Math.round(next * 1000) / 1000));

  useEffect(() => {
    setZoom(1);
  }, [code]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;
      const normalizedDelta =
        e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      // Proportional delta scaling with a gentle per-event cap prevents high-frequency touchpad pinch/scroll events from slamming min/max zoom.
      const step = Math.max(-0.1, Math.min(0.1, -normalizedDelta * 0.0022));
      setZoom((z) => clampZoom(z + step));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, [svg]);

  useEffect(() => {
    let cancelled = false;
    async function render() {
      if (!code.trim()) return;
      try {
        setRendering(true);
        setRenderError(null);
        configureMermaidTheme(appTheme);
        const { svg: rendered } = await mermaid.render(`mmd_${reactId}_${appTheme}`, code);
        if (rendered.includes('aria-roledescription="error"') || rendered.includes('Syntax error in text')) {
          throw new Error('Diagram syntax could not be rendered cleanly.');
        }
        const vbMatch = rendered.match(/viewBox="[\s-]*[\d.]+[\s,]+[\s-]*[\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/i);
        const parsedWidth = vbMatch ? Number(vbMatch[1]) : null;
        if (!cancelled) {
          setSvg(rendered);
          setSvgNaturalWidth(parsedWidth && Number.isFinite(parsedWidth) ? parsedWidth : null);
          setRendering(false);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg('');
          setSvgNaturalWidth(null);
          setRendering(false);
          setRenderError(err instanceof Error ? err.message : 'Unable to render Mermaid syntax.');
        }
      }
    }
    void render();
    return () => {
      cancelled = true;
    };
  }, [code, reactId, appTheme]);

  if (renderError) {
    return (
      <div className="rounded-lg border border-[#232832] bg-[#111419] p-4 text-xs text-[#9CA3AF]">
        <p className="mb-2 text-amber-400">Mermaid preview fallback:</p>
        <pre className="overflow-x-auto font-mono text-[11px] text-[#D1D5DB]">{code}</pre>
      </div>
    );
  }

  return (
    <div className="relative w-full rounded-lg border border-[#232832] bg-[#0F1217]">
      <div className="flex items-center justify-end gap-1 border-b border-[#232832] bg-[#111419] px-3 py-1.5 rounded-t-lg select-none">
        <button
          type="button"
          onClick={() => setZoom((z) => clampZoom(z - 0.2))}
          disabled={zoom <= 0.5}
          aria-label="Zoom out Mermaid diagram"
          title="Zoom out"
          className="inline-flex items-center justify-center rounded-md border border-[#232832] bg-[#161A21] p-1 text-[#9CA3AF] hover:border-sky-500/50 hover:text-[#E6E9EF] disabled:opacity-40 cursor-pointer"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <span className="min-w-[42px] text-center font-mono text-[11px] text-[#9CA3AF] tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => clampZoom(z + 0.2))}
          disabled={zoom >= 3}
          aria-label="Zoom in Mermaid diagram"
          title="Zoom in"
          className="inline-flex items-center justify-center rounded-md border border-[#232832] bg-[#161A21] p-1 text-[#9CA3AF] hover:border-sky-500/50 hover:text-[#E6E9EF] disabled:opacity-40 cursor-pointer"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          disabled={zoom === 1}
          aria-label="Reset Mermaid zoom"
          title="Reset zoom (100%)"
          className="ml-1 inline-flex items-center gap-1 rounded-md border border-[#232832] bg-[#161A21] px-2 py-1 text-[11px] text-[#9CA3AF] hover:border-sky-500/50 hover:text-[#E6E9EF] disabled:opacity-40 cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          <span>Reset</span>
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard?.writeText(code);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            } catch {
              // ignore clipboard errors
            }
          }}
          aria-label="Copy Mermaid source"
          title="Copy Mermaid syntax"
          className="ml-1 inline-flex items-center gap-1 rounded-md border border-[#232832] bg-[#161A21] px-2 py-1 text-[11px] text-[#9CA3AF] hover:border-sky-500/50 hover:text-[#E6E9EF] cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>

      <div
        ref={scrollRef}
        onMouseDown={(e) => {
          const el = scrollRef.current;
          dragState.current = {
            active: Boolean(el && zoom > 1),
            moved: false,
            x: e.clientX,
            y: e.clientY,
            scrollLeft: el?.scrollLeft ?? 0,
            scrollTop: el?.scrollTop ?? 0,
          };
        }}
        onMouseMove={(e) => {
          const el = scrollRef.current;
          if (!el || !dragState.current.active) return;
          const dx = e.clientX - dragState.current.x;
          const dy = e.clientY - dragState.current.y;
          if (Math.hypot(dx, dy) > 4) {
            dragState.current.moved = true;
          }
          el.scrollLeft = dragState.current.scrollLeft - dx;
          el.scrollTop = dragState.current.scrollTop - dy;
        }}
        onMouseUp={() => {
          dragState.current.active = false;
        }}
        onMouseLeave={() => {
          dragState.current.active = false;
        }}
        onClick={(e) => {
          if (!onNodeClick || dragState.current.moved) return;
          const rawTarget = e.target;
          if (!(rawTarget instanceof Element)) return;
          const nodeEl = rawTarget.closest(
            'g.node, g.classGroup, [id^="flowchart-"], [id^="classId-"], g.actor, rect.actor, text.actor, [name^="participant_"]'
          );
          if (!nodeEl) return;
          const attrId = nodeEl.getAttribute('id') || nodeEl.getAttribute('name') || '';
          let labelText =
            nodeEl.querySelector('.nodeLabel, .label text, text')?.textContent?.trim() ||
            nodeEl.textContent?.trim() ||
            '';
          if (!labelText && attrId) {
            const rootSvg = nodeEl.closest('svg');
            const siblingText = rootSvg
              ? Array.from(rootSvg.querySelectorAll('text.actor')).find(
                  (el) => el.getAttribute('name') === attrId
                )
              : undefined;
            labelText = siblingText?.textContent?.trim() || '';
          }
          if (attrId || labelText) {
            onNodeClick({ id: attrId, text: labelText });
          }
        }}
        className={`w-full min-h-[260px] overflow-auto p-4 ${zoom > 1 ? 'cursor-grab active:cursor-grabbing select-none' : ''} ${
          onNodeClick
            ? '[&_g.node]:cursor-pointer [&_g.classGroup]:cursor-pointer [&_[id^="classId-"]]:cursor-pointer [&_.actor]:cursor-pointer'
            : ''
        }`}
      >
        {rendering && !svg ? (
          <div className="flex min-h-[220px] items-center justify-center text-xs text-[#9CA3AF]">
            Rendering diagram...
          </div>
        ) : (
          <div
            style={{
              width: svgNaturalWidth
                ? `${Math.round(Math.min(Math.max(svgNaturalWidth, 560), 1100) * zoom)}px`
                : `${Math.round(zoom * 100)}%`,
            }}
            className="mx-auto [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:w-full [&_svg]:!max-w-none"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )}
      </div>
    </div>
  );
}
