/**
 * Org chart drawn as a top-down tree: each person is a card, lines run from a
 * manager down to their reports. Built from GET /hr/employees/org-chart (the
 * Employee.managerId hierarchy). Anyone without a manager is a root.
 *
 * - Click the "N reports" pill under a card to fold or unfold that branch.
 * - Click a card to open the person's record.
 * - Opens fitted to the view (whole tree visible). Zoom with the buttons (or Ctrl +
 *   mouse wheel); "Fit to screen" goes back to the fitted view. Drag the background to move.
 * - "Find a person" opens the branches above them, highlights and scrolls to them.
 *
 * The connector lines are plain CSS (.org-tree in index.css), so the layout
 * needs no measuring and stays correct as branches open and close.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize2, ChevronDown, ChevronUp, Search, UnfoldVertical, FoldVertical } from 'lucide-react';
import { Avatar, Button, IconButton, Input } from '../../shared/components';
import type { OrgChartNode } from '../../api/people';

/* One colour per department, picked by name so it stays the same everywhere. */
const DEPT_COLOURS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#ef4444', '#84cc16', '#f97316'];
const deptColour = (name?: string | null) => {
  if (!name) return '#94a3b8';
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return DEPT_COLOURS[h % DEPT_COLOURS.length];
};

const countAll = (n: OrgChartNode): number => n.reports.reduce((a, r) => a + 1 + countAll(r), 0);

/** Path of ids from a root down to the node with this id (inclusive), or null. */
function pathTo(nodes: OrgChartNode[], id: string): string[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n.id];
    const below = pathTo(n.reports, id);
    if (below) return [n.id, ...below];
  }
  return null;
}

function flatten(nodes: OrgChartNode[], out: OrgChartNode[] = []) {
  for (const n of nodes) { out.push(n); flatten(n.reports, out); }
  return out;
}

function PersonCard({ node, highlighted, onOpen }: { node: OrgChartNode; highlighted: boolean; onOpen?: (id: string) => void }) {
  const colour = deptColour(node.department?.name);
  return (
    <button
      type="button"
      id={`org-node-${node.id}`}
      onClick={() => onOpen?.(node.id)}
      className={`org-card relative w-[210px] text-left rounded-card bg-surface border shadow-ui-sm px-3.5 pt-3 pb-3 transition hover:shadow-ui-md hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${highlighted ? 'border-accent ring-2 ring-accent/50' : 'border-line'}`}
      style={{ borderTop: `3px solid ${colour}` }}
      title={`Open ${node.displayName}`}
    >
      <div className="flex items-center gap-2.5">
        <Avatar name={node.displayName} src={node.photoUrl ?? undefined} size="md" />
        <div className="min-w-0">
          <p className="text-[13.5px] font-semibold text-fg leading-tight truncate">{node.displayName}</p>
          <p className="text-[11.5px] text-fg-muted leading-tight mt-0.5 truncate">{node.designation || node.employeeCode}</p>
        </div>
      </div>
      {node.department && (
        <span className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium truncate"
          style={{ background: `${colour}1f`, color: colour }}>
          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: colour }} /> {node.department.name}
        </span>
      )}
    </button>
  );
}

function Branch({ node, collapsed, toggle, highlight, onOpen }: {
  node: OrgChartNode; collapsed: Set<string>; toggle: (id: string) => void; highlight: Set<string>; onOpen?: (id: string) => void;
}) {
  const open = !collapsed.has(node.id);
  const n = node.reports.length;
  return (
    <li>
      <div className="org-node flex flex-col items-center">
        <PersonCard node={node} highlighted={highlight.has(node.id)} onOpen={onOpen} />
        {n > 0 && (
          <button
            type="button"
            onClick={() => toggle(node.id)}
            className="org-toggle relative z-[1] -mt-2.5 inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[10.5px] font-medium text-fg-muted hover:text-fg hover:border-accent shadow-ui-sm"
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'Show'} ${node.displayName}'s ${n} report${n > 1 ? 's' : ''}`}
          >
            {open ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            {n} report{n > 1 ? 's' : ''}{!open && countAll(node) > n ? ` · ${countAll(node)} in team` : ''}
          </button>
        )}
      </div>
      {n > 0 && open && (
        // 3+ reports with no team of their own: a column, not a long row.
        <ul className={n >= 3 && node.reports.every(r => r.reports.length === 0) ? 'org-stack' : undefined}>
          {node.reports.map(r => (
            <Branch key={r.id} node={r} collapsed={collapsed} toggle={toggle} highlight={highlight} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function OrgTree({ roots, total, onOpen }: { roots: OrgChartNode[]; total: number; onOpen?: (id: string) => void }) {
  const all = useMemo(() => flatten(roots), [roots]);
  // Big organisations start folded below the second level so the page isn't a wall of cards.
  const initialCollapsed = useMemo(() => {
    if (all.length <= 40) return new Set<string>();
    const s = new Set<string>();
    const walk = (ns: OrgChartNode[], depth: number) => ns.forEach(n => { if (depth >= 1 && n.reports.length) s.add(n.id); walk(n.reports, depth + 1); });
    walk(roots, 0);
    return s;
  }, [all.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [collapsed, setCollapsed] = useState<Set<string>>(initialCollapsed);
  const [zoom, setZoomState] = useState(1);
  // Fit the whole tree in view until the person zooms by hand.
  const [autoFit, setAutoFit] = useState(true);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const setZoom = (z: number | ((prev: number) => number)) => { setAutoFit(false); setZoomState(z); };
  const [query, setQuery] = useState('');
  const scroller = useRef<HTMLDivElement>(null);

  const toggle = (id: string) => setCollapsed(prev => { const s = new Set(prev); if (s.has(id)) s.delete(id); else s.add(id); return s; });
  const managers = all.filter(n => n.reports.length > 0).map(n => n.id);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [] as OrgChartNode[];
    return all.filter(n => [n.displayName, n.designation, n.employeeCode, n.department?.name].some(v => v?.toLowerCase().includes(q)));
  }, [all, query]);
  const highlight = useMemo(() => new Set(matches.map(m => m.id)), [matches]);

  const focus = (id: string) => {
    setAutoFit(false);
    const path = pathTo(roots, id);
    if (path) setCollapsed(prev => { const s = new Set(prev); path.slice(0, -1).forEach(p => s.delete(p)); return s; });
    // Wait for the branch to render, then bring the card into view.
    setTimeout(() => document.getElementById(`org-node-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }), 60);
  };

  /** Zoom so the whole tree fits the canvas (never above 100%), then centre it. */
  const fit = () => {
    const el = scroller.current;
    const tree = el?.querySelector('.org-tree') as HTMLElement | null;
    if (!el || !tree) return;
    // The tree's natural size is its size at the current zoom divided by that zoom.
    const w = tree.scrollWidth / zoomRef.current;
    const h = tree.scrollHeight / zoomRef.current;
    const z = Math.max(0.25, Math.min(1, +Math.min((el.clientWidth - 72) / w, (el.clientHeight - 72) / h).toFixed(2)));
    setZoomState(z);
    requestAnimationFrame(() => { el.scrollTop = 0; el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2; });
  };

  // Fit on open, after a branch opens or closes, and when the window changes size.
  useEffect(() => {
    if (!autoFit) return;
    const id = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(id);
  }, [autoFit, collapsed, roots]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!autoFit) return;
    const onResize = () => fit();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [autoFit]); // eslint-disable-line react-hooks/exhaustive-deps

  // Drag the empty background to pan.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button,input')) return;
    const el = scroller.current!;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    el.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const el = scroller.current!;
    el.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
    el.scrollTop = drag.current.top - (e.clientY - drag.current.y);
  };
  const onPointerUp = () => { drag.current = null; };
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(z => Math.min(1.5, Math.max(0.25, +(z - Math.sign(e.deltaY) * 0.1).toFixed(2))));
  };

  return (
    <div>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle pointer-events-none" />
          <Input
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && matches[0]) focus(matches[0].id); }}
            placeholder="Find a person…"
            aria-label="Find a person in the org chart"
            className="pl-8 w-56"
          />
        </div>
        {query.trim() && (
          <span className="text-[12px] text-fg-muted">
            {matches.length === 0 ? 'No match' : (
              <>
                {matches.length} match{matches.length > 1 ? 'es' : ''}:{' '}
                {matches.slice(0, 4).map((m, i) => (
                  <button key={m.id} type="button" onClick={() => focus(m.id)} className="text-accent hover:underline">
                    {m.displayName}{i < Math.min(matches.length, 4) - 1 ? ', ' : ''}
                  </button>
                ))}
                {matches.length > 4 ? '…' : ''}
              </>
            )}
          </span>
        )}
        <div className="flex-1" />
        <span className="text-[12px] text-fg-subtle mr-1">{total} people</span>
        <Button size="sm" variant="secondary" icon={<UnfoldVertical size={13} />} onClick={() => setCollapsed(new Set())}>Expand all</Button>
        <Button size="sm" variant="secondary" icon={<FoldVertical size={13} />} onClick={() => setCollapsed(new Set(managers.filter(id => !roots.some(r => r.id === id))))}>Collapse</Button>
        <div className="inline-flex items-center rounded-btn border border-line bg-surface">
          <IconButton size="sm" label="Zoom out" icon={<ZoomOut size={14} />} onClick={() => setZoom(z => Math.max(0.25, +(z - 0.1).toFixed(2)))} />
          <button type="button" onClick={() => setZoom(1)} className="px-1.5 text-[12px] tabular-nums text-fg-muted hover:text-fg w-12" title="Reset zoom">{Math.round(zoom * 100)}%</button>
          <IconButton size="sm" label="Zoom in" icon={<ZoomIn size={14} />} onClick={() => setZoom(z => Math.min(1.5, +(z + 0.1).toFixed(2)))} />
          <IconButton size="sm" label="Fit to screen" icon={<Maximize2 size={13} />} onClick={() => { setAutoFit(true); fit(); }} />
        </div>
      </div>

      {/* Canvas */}
      <div
        ref={scroller}
        className="org-canvas relative overflow-auto rounded-card border border-line-subtle cursor-grab active:cursor-grabbing select-none"
        style={{ height: 'min(72vh, 760px)' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <div className="inline-block min-w-full p-8" style={{ zoom }}>
          <ul className="org-tree org-roots">
            {roots.map(r => (
              <Branch key={r.id} node={r} collapsed={collapsed} toggle={toggle} highlight={highlight} onOpen={onOpen} />
            ))}
          </ul>
        </div>
      </div>
      <p className="mt-2 text-[11.5px] text-fg-subtle">
        Click a card to open the person. Drag the background to move around; Ctrl + scroll to zoom. People with no manager set start their own tree.
      </p>
    </div>
  );
}
