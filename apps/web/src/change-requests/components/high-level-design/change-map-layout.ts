// The change map's layout: its components grouped by functional area (a
// component's first area, none under "Other"), laid out by ELK's layered
// algorithm left to right. ELK is loaded with `import()` the first time a map
// is drawn, never with the page. If ELK fails, a plain grid stands in, so the
// map always draws.

import type { HighLevelDesignViewOf } from '@rogo/api-schemas';
import type { ElkNode } from 'elkjs/lib/elk-api';

import type { HldComponent } from './view-model';

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 60;
const GROUP_HEADER = 28;
const GROUP_PAD = 12;
const GAP = 24;

export interface MapNode {
  readonly key: string;
  /** Null when the parent has no component under this key. */
  readonly component: HldComponent | null;
  readonly change: string;
}

export interface MapGroup {
  readonly id: string;
  readonly label: string;
  readonly nodes: readonly MapNode[];
}

export interface MapLink {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly change: string;
}

export interface MapGraph {
  readonly groups: readonly MapGroup[];
  readonly links: readonly MapLink[];
}

export interface Placed {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MapLayout {
  /** Each group's box, in the canvas's coordinates. */
  readonly groups: ReadonlyMap<string, Placed>;
  /** Each component's box, relative to its group's. */
  readonly nodes: ReadonlyMap<string, Placed>;
  readonly width: number;
  readonly height: number;
}

/** The view's components and links, grouped by area in the order first met. */
export function changeMapGraph(
  view: HighLevelDesignViewOf<'change_map'>,
  components: ReadonlyMap<string, HldComponent>,
): MapGraph {
  const changeOf = new Map(view.components.map((c) => [c.key, c.change]));
  // A link may name a key the view's list leaves out: it is drawn too, unchanged.
  const keys: string[] = [];
  for (const key of [
    ...view.components.map((c) => c.key),
    ...view.links.flatMap((l) => [l.from, l.to]),
  ]) {
    if (!keys.includes(key)) keys.push(key);
  }
  const byArea = new Map<string, MapNode[]>();
  for (const key of keys) {
    const component = components.get(key) ?? null;
    const area = component?.area ?? 'Other';
    const node: MapNode = { key, component, change: changeOf.get(key) ?? 'unchanged' };
    byArea.set(area, [...(byArea.get(area) ?? []), node]);
  }
  return {
    groups: [...byArea].map(([label, nodes], index) => ({
      id: `area-${String(index)}`,
      label,
      nodes,
    })),
    links: view.links.map((link, index) => ({
      id: `link-${String(index)}`,
      from: link.from,
      to: link.to,
      label: link.label,
      change: link.change,
    })),
  };
}

// ── ELK ─────────────────────────────────────────────────────────────────────

interface ElkApi {
  layout(graph: ElkNode): Promise<ElkNode>;
}

let elk: Promise<ElkApi> | null = null;

function loadElk(): Promise<ElkApi> {
  elk ??= import('elkjs/lib/elk.bundled.js').then(({ default: Elk }) => new Elk());
  return elk;
}

function elkGraph(graph: MapGraph): ElkNode {
  return {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.spacing.nodeNode': String(GAP),
      'elk.layered.spacing.nodeNodeBetweenLayers': '64',
      'elk.spacing.edgeLabel': '6',
      'elk.padding': `[top=${String(GROUP_PAD)},left=${String(GROUP_PAD)},bottom=${String(GROUP_PAD)},right=${String(GROUP_PAD)}]`,
    },
    children: graph.groups.map((group) => ({
      id: group.id,
      layoutOptions: {
        'elk.padding': `[top=${String(GROUP_HEADER + GROUP_PAD)},left=${String(GROUP_PAD)},bottom=${String(GROUP_PAD)},right=${String(GROUP_PAD)}]`,
      },
      children: group.nodes.map((node) => ({
        id: node.key,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      })),
    })),
    edges: graph.links.map((link) => ({
      id: link.id,
      sources: [link.from],
      targets: [link.to],
      labels: [{ text: link.label, width: Math.min(link.label.length * 6.5, 200), height: 16 }],
    })),
  };
}

function box(shape: { x?: number; y?: number; width?: number; height?: number }): Placed {
  return { x: shape.x ?? 0, y: shape.y ?? 0, width: shape.width ?? 0, height: shape.height ?? 0 };
}

/** ELK's layered layout of the graph; the grid when ELK cannot. */
export async function layoutChangeMap(graph: MapGraph): Promise<MapLayout> {
  try {
    const elkApi = await loadElk();
    const laid = await elkApi.layout(elkGraph(graph));
    const groups = new Map<string, Placed>();
    const nodes = new Map<string, Placed>();
    for (const group of laid.children ?? []) {
      groups.set(group.id, box(group));
      for (const node of group.children ?? []) nodes.set(node.id, box(node));
    }
    return { groups, nodes, width: laid.width ?? 0, height: laid.height ?? 0 };
  } catch {
    return gridLayout(graph);
  }
}

/** Groups side by side, each a column of its components: the stand-in for ELK. */
export function gridLayout(graph: MapGraph): MapLayout {
  const groups = new Map<string, Placed>();
  const nodes = new Map<string, Placed>();
  let x = GROUP_PAD;
  let height = 0;
  for (const group of graph.groups) {
    const groupHeight =
      GROUP_HEADER + GROUP_PAD * 2 + group.nodes.length * (NODE_HEIGHT + GAP) - GAP;
    groups.set(group.id, {
      x,
      y: GROUP_PAD,
      width: NODE_WIDTH + GROUP_PAD * 2,
      height: groupHeight,
    });
    group.nodes.forEach((node, index) => {
      nodes.set(node.key, {
        x: GROUP_PAD,
        y: GROUP_HEADER + GROUP_PAD + index * (NODE_HEIGHT + GAP),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      });
    });
    x += NODE_WIDTH + GROUP_PAD * 2 + GAP * 2;
    height = Math.max(height, groupHeight);
  }
  return { groups, nodes, width: x, height: height + GROUP_PAD * 2 };
}
