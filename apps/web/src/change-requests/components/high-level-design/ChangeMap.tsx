'use client';

// `change_map`: the components that matter, grouped by functional area, and
// how they connect (React Flow, laid out by ELK). Hovering a component lights
// it and its neighbours and dims the rest; clicking one shows its detail
// under the canvas. The canvas has an explicit height (React Flow draws
// nothing in a box of height 0).

import {
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import '../flow-theme.css';
import type { HighLevelDesignViewOf } from '@rogo/api-schemas';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { changeState, changeStyle } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import {
  changeMapGraph,
  layoutChangeMap,
  type MapGraph,
  type MapLayout,
  type MapNode,
  NODE_HEIGHT,
  NODE_WIDTH,
} from './change-map-layout';
import { ChangePill, KindIcon } from './parts';
import type { HldComponent } from './view-model';

type View = HighLevelDesignViewOf<'change_map'>;

interface ComponentNodeData {
  readonly node: MapNode;
  readonly lit: boolean;
  readonly dim: boolean;
  readonly selected: boolean;
  [key: string]: unknown;
}

interface AreaNodeData {
  readonly label: string;
  [key: string]: unknown;
}

const hiddenHandle = { opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 'none' };

function ComponentNode({ data }: NodeProps<Node<ComponentNodeData>>) {
  const { node, lit, dim, selected } = data;
  const state = changeState(node.change);
  const name = node.component?.name ?? node.key;
  return (
    <div
      data-testid="map-node"
      data-key={node.key}
      data-change={state}
      data-dim={dim ? 'true' : undefined}
      className={cn(
        'flex flex-col justify-center gap-0.5 rounded-md border-[1.5px] px-2.5 text-left text-xs shadow-sm transition-opacity',
        changeStyle(state).border,
        state === 'unchanged' ? 'bg-card' : changeStyle(state).tint,
        dim && 'opacity-35',
        (lit || selected) && 'ring-2 ring-accent/60',
      )}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
    >
      <Handle type="target" position={Position.Left} style={hiddenHandle} isConnectable={false} />
      <span className="flex min-w-0 items-center gap-1.5">
        <KindIcon component={node.component} />
        <span
          className={cn(
            'min-w-0 truncate font-medium text-foreground',
            state === 'removed' && 'line-through',
          )}
          title={name}
        >
          {name}
        </span>
        <ChangePill change={node.change} className="ml-auto shrink-0" />
      </span>
      {node.component?.role == null ? null : (
        <span className="truncate text-muted-foreground" title={node.component.role}>
          {node.component.role}
        </span>
      )}
      <Handle type="source" position={Position.Right} style={hiddenHandle} isConnectable={false} />
    </div>
  );
}

function AreaNode({ data }: NodeProps<Node<AreaNodeData>>) {
  return (
    <div
      data-testid="map-area"
      className="size-full rounded-lg border border-dashed bg-muted/30 px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
    >
      {data.label}
    </div>
  );
}

const nodeTypes = { component: ComponentNode, area: AreaNode };

function neighbours(graph: MapGraph, key: string | null): ReadonlySet<string> {
  if (key === null) return new Set();
  const near = new Set([key]);
  for (const link of graph.links) {
    if (link.from === key) near.add(link.to);
    if (link.to === key) near.add(link.from);
  }
  return near;
}

function flowNodes(
  graph: MapGraph,
  layout: MapLayout,
  hovered: string | null,
  selected: string | null,
): Node[] {
  const near = neighbours(graph, hovered);
  return graph.groups.flatMap((group): Node[] => {
    const box = layout.groups.get(group.id) ?? { x: 0, y: 0, width: 0, height: 0 };
    return [
      {
        id: group.id,
        type: 'area',
        position: { x: box.x, y: box.y },
        data: { label: group.label } satisfies AreaNodeData,
        style: { width: box.width, height: box.height },
        width: box.width,
        height: box.height,
        draggable: false,
        selectable: false,
        focusable: false,
      },
      ...group.nodes.map((node): Node => {
        const placed = layout.nodes.get(node.key) ?? { x: 0, y: 0 };
        return {
          id: node.key,
          type: 'component',
          parentId: group.id,
          extent: 'parent',
          position: { x: placed.x, y: placed.y },
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          draggable: false,
          ariaLabel: node.component?.name ?? node.key,
          data: {
            node,
            lit: hovered !== null && near.has(node.key) && node.key !== hovered,
            dim: hovered !== null && !near.has(node.key),
            selected: node.key === selected,
          } satisfies ComponentNodeData,
        };
      }),
    ];
  });
}

function flowEdges(graph: MapGraph, hovered: string | null): Edge[] {
  return graph.links.map((link) => {
    const state = changeState(link.change);
    const touches = hovered === null || link.from === hovered || link.to === hovered;
    return {
      id: link.id,
      source: link.from,
      target: link.to,
      label: link.label,
      className: cn('hld-edge', `hld-edge-${state}`, !touches && 'hld-dim'),
      style: { stroke: changeStyle(state).stroke },
      markerEnd: { type: MarkerType.ArrowClosed, color: changeStyle(state).stroke },
      selectable: false,
    };
  });
}

function Detail({
  node,
  graph,
  components,
  onClose,
}: {
  readonly node: MapNode;
  readonly graph: MapGraph;
  readonly components: ReadonlyMap<string, HldComponent>;
  readonly onClose: () => void;
}) {
  const nameOf = (key: string) => components.get(key)?.name ?? key;
  const out = graph.links.filter((l) => l.from === node.key);
  const into = graph.links.filter((l) => l.to === node.key);
  const component = node.component;
  return (
    <section
      aria-label={`${component?.name ?? node.key} detail`}
      data-testid="map-detail"
      className="flex flex-col gap-1.5 rounded-md border bg-card p-3 text-[13px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <KindIcon component={component} />
        <span className="font-medium">{component?.name ?? node.key}</span>
        <ChangePill change={node.change} showUnchanged />
        {component?.kind == null ? null : (
          <span className="text-xs text-muted-foreground">{component.kind}</span>
        )}
        <Button variant="ghost" size="sm" className="ml-auto h-auto p-1" onClick={onClose}>
          Close
        </Button>
      </div>
      {component?.role == null ? null : <p>{component.role}</p>}
      {component === null || component.areas.length === 0 ? null : (
        <p className="text-xs text-muted-foreground">{component.areas.join(' · ')}</p>
      )}
      {out.length + into.length === 0 ? null : (
        <ul className="flex flex-col gap-0.5 text-xs">
          {out.map((l) => (
            <li key={l.id}>{`→ ${nameOf(l.to)}: ${l.label}`}</li>
          ))}
          {into.map((l) => (
            <li key={l.id} className="text-muted-foreground">
              {`← ${nameOf(l.from)}: ${l.label}`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ChangeMap({
  view,
  components,
}: {
  readonly view: View;
  readonly components: ReadonlyMap<string, HldComponent>;
}) {
  const graph = useMemo(() => changeMapGraph(view, components), [view, components]);
  // The layout belongs to the graph it was made for: a new graph reads as
  // "laying out" until its own arrives.
  const [laid, setLaid] = useState<{ graph: MapGraph; layout: MapLayout } | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void layoutChangeMap(graph).then((layout) => {
      if (live) setLaid({ graph, layout });
    });
    return () => {
      live = false;
    };
  }, [graph]);

  const layout = laid?.graph === graph ? laid.layout : null;
  const nodes = useMemo(
    () => (layout === null ? [] : flowNodes(graph, layout, hovered, selected)),
    [graph, layout, hovered, selected],
  );
  const edges = useMemo(() => flowEdges(graph, hovered), [graph, hovered]);
  const height = layout === null ? 320 : Math.min(Math.max(layout.height + 32, 240), 560);
  const picked = graph.groups.flatMap((g) => g.nodes).find((n) => n.key === selected) ?? null;

  return (
    <div className="flex flex-col gap-2">
      <div
        data-testid="change-map"
        className="hld-map overflow-hidden rounded-lg border bg-background"
        style={{ height }}
      >
        {layout === null ? (
          <p className="p-3 text-xs text-muted-foreground">Laying out the map…</p>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.08, maxZoom: 1 }}
            minZoom={0.3}
            nodesDraggable={false}
            nodesConnectable={false}
            zoomOnScroll={false}
            preventScrolling={false}
            onNodeMouseEnter={(_, node) => {
              if (node.type === 'component') setHovered(node.id);
            }}
            onNodeMouseLeave={() => {
              setHovered(null);
            }}
            onNodeClick={(_, node) => {
              if (node.type === 'component') {
                setSelected((current) => (current === node.id ? null : node.id));
              }
            }}
            onPaneClick={() => {
              setSelected(null);
            }}
          >
            <Controls showInteractive={false} />
          </ReactFlow>
        )}
      </div>
      {picked === null ? null : (
        <Detail
          node={picked}
          graph={graph}
          components={components}
          onClose={() => {
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}
