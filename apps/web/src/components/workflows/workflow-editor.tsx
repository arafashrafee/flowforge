"use client";

import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type Node,
  useReactFlow,
} from "@xyflow/react";
import {
  GitBranch,
  Globe,
  Play,
  Redo2,
  Timer,
  Undo2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { z } from "@flowforge/validation";
import "@xyflow/react/dist/style.css";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { validateWorkflowGraph, wouldCreateCycle } from "@/lib/workflows/validate-workflow-graph";

export type WorkflowNodeType =
  | "manualTrigger"
  | "httpRequest"
  | "condition"
  | "delay";

const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const conditionOperators = ["equals", "not_equals", "greater_than", "less_than", "contains"] as const;
const delayUnits = ["seconds", "minutes", "hours"] as const;

export const workflowNodeConfigSchemas = {
  manualTrigger: z.object({
    kind: z.literal("manualTrigger"),
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().max(240),
  }),
  httpRequest: z.object({
    kind: z.literal("httpRequest"),
    method: z.enum(httpMethods),
    url: z.string().trim().min(1).max(2048)
      .url("Enter a valid HTTP(S) URL.")
      .regex(/^https?:\/\//i, "Enter a valid HTTP(S) URL."),
    headers: z.array(
      z.object({
        key: z.string().trim().max(120),
        value: z.string().trim().max(1000),
      }),
    ),
    body: z.string().max(8000),
  }),
  condition: z.object({
    kind: z.literal("condition"),
    field: z.string().trim().min(1).max(120),
    operator: z.enum(conditionOperators),
    value: z.string().trim().max(500),
  }),
  delay: z.object({
    kind: z.literal("delay"),
    amount: z.coerce.number().finite().gt(0).max(86400),
    unit: z.enum(delayUnits),
  }),
};

export type WorkflowNodeConfig = z.infer<
  (typeof workflowNodeConfigSchemas)[WorkflowNodeType]
>;

export type WorkflowEditorNodeData = Record<string, unknown> & {
  kind: WorkflowNodeType;
  label: string;
  description: string;
  config: WorkflowNodeConfig;
};

const NODE_METADATA: Record<
  WorkflowNodeType,
  { label: string; description: string; icon: LucideIcon; accent: string }
> = {
  manualTrigger: {
    label: "Manual Trigger",
    description: "Start a run from the FlowForge app.",
    icon: Play,
    accent: "text-emerald-600 dark:text-emerald-400",
  },
  httpRequest: {
    label: "HTTP Request",
    description: "Send a request to an endpoint.",
    icon: Globe,
    accent: "text-sky-600 dark:text-sky-400",
  },
  condition: {
    label: "Condition",
    description: "Branch a run based on a rule.",
    icon: GitBranch,
    accent: "text-amber-600 dark:text-amber-400",
  },
  delay: {
    label: "Delay",
    description: "Wait before continuing.",
    icon: Timer,
    accent: "text-violet-600 dark:text-violet-400",
  },
};

const NODE_TYPES: readonly WorkflowNodeType[] = [
  "manualTrigger",
  "httpRequest",
  "condition",
  "delay",
];

const createNodeId = (kind: WorkflowNodeType): string => {
  const unique = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${kind}-${unique}`;
};

const createEdgeId = (): string => {
  const unique = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `edge-${unique}`;
};

const isDuplicateEdge = (edges: Edge[], connection: Connection): boolean =>
  edges.some(
    (edge) =>
      edge.source === connection.source &&
      edge.target === connection.target &&
      edge.sourceHandle === connection.sourceHandle &&
      edge.targetHandle === connection.targetHandle,
  );

const DEFAULT_CONFIGURATION: Record<WorkflowNodeType, WorkflowNodeConfig> = {
  manualTrigger: {
    kind: "manualTrigger",
    label: "Manual Trigger",
    description: "Start this workflow manually.",
  },
  httpRequest: {
    kind: "httpRequest",
    method: "GET",
    url: "",
    headers: [],
    body: "",
  },
  condition: {
    kind: "condition",
    field: "",
    operator: "equals",
    value: "",
  },
  delay: {
    kind: "delay",
    amount: 30,
    unit: "seconds",
  },
};

const MAX_HISTORY = 50;

type GraphState = {
  nodes: Node<WorkflowEditorNodeData>[];
  edges: Edge[];
};

function cloneNode(node: Node<WorkflowEditorNodeData>): Node<WorkflowEditorNodeData> {
  return {
    ...node,
    data: {
      ...node.data,
      config: JSON.parse(JSON.stringify(node.data.config)) as WorkflowNodeConfig,
    } as WorkflowEditorNodeData,
  };
}

function cloneEdge(edge: Edge): Edge {
  return { ...edge };
}

function cloneGraph(nodes: Node<WorkflowEditorNodeData>[], edges: Edge[]): GraphState {
  return { nodes: nodes.map(cloneNode), edges: edges.map(cloneEdge) };
}

function sameGraph(a: GraphState, b: GraphState): boolean {
  if (a.nodes.length !== b.nodes.length) return false;
  if (a.edges.length !== b.edges.length) return false;
  return a.nodes.every((node, index) => {
    const other = b.nodes[index];
    if (!other) return false;
    return (
      node.id === other.id &&
      node.position.x === other.position.x &&
      node.position.y === other.position.y &&
      node.data.label === other.data.label &&
      node.data.description === other.data.description &&
      node.data.kind === other.data.kind &&
      JSON.stringify(node.data.config) === JSON.stringify(other.data.config)
    );
  }) && a.edges.every((edge, index) => {
    const other = b.edges[index];
    if (!other) return false;
    return (
      edge.id === other.id &&
      edge.source === other.source &&
      edge.target === other.target &&
      edge.sourceHandle === other.sourceHandle &&
      edge.targetHandle === other.targetHandle &&
      edge.animated === other.animated
    );
  });
}

function initialGraph(): GraphState {
  return { nodes: [], edges: [] };
}

function WorkflowCard({ data, selected, validationSeverity }: {
  data: WorkflowEditorNodeData;
  selected?: boolean;
  validationSeverity?: "error" | "warning";
}) {
  const metadata = NODE_METADATA[data.kind];
  const Icon = metadata.icon;

  return (
    <div
      className={cn(
        "w-[190px] rounded-2xl border bg-card/95 p-3 text-card-foreground shadow-panel transition-colors",
        "border-border hover:border-accent/70",
        validationSeverity === "error" && "border-destructive/80 bg-destructive/5",
        validationSeverity === "warning" && "border-amber-500/70 bg-amber-500/5",
        selected && "ring-2 ring-accent border-accent",
      )}
    >
      {data.kind !== "manualTrigger" ? (
        <Handle type="target" position={Position.Left} className="!size-3 !border !border-border !bg-card" />
      ) : null}
      {data.kind === "manualTrigger" ? (
        <Handle type="source" position={Position.Right} className="!size-3 !border !border-border !bg-card" />
      ) : null}
      {data.kind === "httpRequest" || data.kind === "delay" ? (
        <Handle type="source" position={Position.Right} className="!size-3 !border !border-border !bg-accent" />
      ) : null}
      {data.kind === "condition" ? (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="true"
            style={{ top: "32%" }}
            className="!size-3 !border !border-border !bg-emerald-500"
          />
          <Handle
            type="source"
            position={Position.Right}
            id="false"
            style={{ top: "68%" }}
            className="!size-3 !border !border-border !bg-rose-500"
          />
        </>
      ) : null}

      <div className="mb-2 flex items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted",
            metadata.accent,
          )}
        >
          <Icon className="size-4" strokeWidth={2} />
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{data.label}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {data.description}
          </div>
        </div>
      </div>
      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
        {data.kind === "manualTrigger" ? "Trigger" : "Step"}
      </div>
    </div>
  );
}

const ValidationSeverityContext = createContext<ReadonlyMap<string, "error" | "warning">>(new Map());

function WorkflowNode(props: { id: string; data: WorkflowEditorNodeData; selected?: boolean }) {
  const severities = useContext(ValidationSeverityContext);
  return <WorkflowCard {...props} validationSeverity={severities.get(props.id)} />;
}

const workflowNodeTypes = {
  manualTrigger: WorkflowNode,
  httpRequest: WorkflowNode,
  condition: WorkflowNode,
  delay: WorkflowNode,
};

function createNode(kind: WorkflowNodeType): Node<WorkflowEditorNodeData> {
  const metadata = NODE_METADATA[kind];
  const node: Node<WorkflowEditorNodeData> = {
    id: createNodeId(kind),
    type: kind,
    position: { x: 120, y: 120 },
    data: {
      kind,
      label: metadata.label,
      description: metadata.description,
      config: DEFAULT_CONFIGURATION[kind],
    },
  };
  return node;
}

function WorkflowEditorInner() {
  const [history, setHistory] = useState<{
    past: GraphState[];
    present: GraphState;
    future: GraphState[];
  }>({ past: [], present: initialGraph(), future: [] });
  const historyRef = useRef(history);
  const baselineRef = useRef(initialGraph());
  const dragStartRef = useRef<GraphState | null>(null);
  const [hasChanges, setHasChanges] = useState(false);
  const [isValidationOpen, setIsValidationOpen] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const { screenToFlowPosition } = useReactFlow();

  useEffect(() => {
    historyRef.current = history;
  });

  const nodes = history.present.nodes;
  const edges = history.present.edges;

  const updateDirty = useCallback((graph: GraphState) => {
    setHasChanges(!sameGraph(graph, baselineRef.current));
  }, []);

  const commitGraph = useCallback((rawNodes: Node<WorkflowEditorNodeData>[], rawEdges: Edge[]) => {
    const next = cloneGraph(rawNodes, rawEdges);
    setHistory((current) => {
      if (sameGraph(next, current.present)) {
        return current;
      }
      return {
        past: [current.present, ...current.past].slice(0, MAX_HISTORY),
        present: next,
        future: [],
      };
    });
    setHasChanges(true);
  }, [setHasChanges]);

  const undo = useCallback(() => {
    const current = historyRef.current;
    if (current.past.length === 0) return;
    const previous = current.past[0]!;
    setHistory({
      past: current.past.slice(1),
      present: previous,
      future: [current.present, ...current.future].slice(0, MAX_HISTORY),
    });
    updateDirty(previous);
  }, [updateDirty]);

  const redo = useCallback(() => {
    const current = historyRef.current;
    if (current.future.length === 0) return;
    const next = current.future[0]!;
    setHistory({
      past: [current.present, ...current.past].slice(0, MAX_HISTORY),
      present: next,
      future: current.future.slice(1),
    });
    updateDirty(next);
  }, [updateDirty]);

  const updateNodeData = (nodeId: string, patch: Partial<WorkflowEditorNodeData>) => {
    commitGraph(
      nodes.map((node) =>
        node.id === nodeId ? { ...node, data: { ...node.data, ...patch } as WorkflowEditorNodeData } : node,
      ),
      edges,
    );
  };

  const updateNodeConfig = (nodeId: string, config: WorkflowNodeConfig) => {
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) return;
    const labelPatch = config.kind === "manualTrigger" ? { label: config.label } : {};
    const descriptionPatch = config.kind === "manualTrigger" ? { description: config.description } : {};
    updateNodeData(nodeId, {
      ...(labelPatch as Partial<WorkflowEditorNodeData>),
      ...(descriptionPatch as Partial<WorkflowEditorNodeData>),
      config,
    });
  };

  const addNode = (kind: WorkflowNodeType) => {
    const index = nodes.length;
    commitGraph(
      [
        ...nodes,
        {
          id: createNodeId(kind),
          type: kind,
          position: { x: 120 + (index % 4) * 220, y: 96 + Math.floor(index / 4) * 160 },
          data: {
            kind,
            label: NODE_METADATA[kind].label,
            description: NODE_METADATA[kind].description,
            config: DEFAULT_CONFIGURATION[kind],
          },
        },
      ],
      edges as Edge[],
    );
    const nextNode = nodes[nodes.length]?.id;
    if (nextNode) setSelectedNodeId(nextNode);
  };

  const handleNodeDragStart = useCallback(() => {
    const current = historyRef.current.present;
    dragStartRef.current = cloneGraph(current.nodes, current.edges);
  }, []);

  const handleNodesChange = useCallback((changes: Parameters<typeof applyNodeChanges>[0]) => {
    const completesDrag = changes.some((change) => change.type === "position" && change.dragging === false);
    const dragStart = completesDrag ? dragStartRef.current : null;
    if (completesDrag) dragStartRef.current = null;
    const meaningful = changes.some((change) => change.type === "add" || change.type === "remove") || completesDrag;
    setHistory((current) => {
      const nextNodes = applyNodeChanges(changes, current.present.nodes) as Node<WorkflowEditorNodeData>[];
      const next = cloneGraph(nextNodes, current.present.edges);
      const previous = dragStart ?? current.present;
      if (!meaningful || sameGraph(next, previous)) {
        return { ...current, present: next };
      }
      return {
        past: [previous, ...current.past].slice(0, MAX_HISTORY),
        present: next,
        future: [],
      };
    });
    if (meaningful) setHasChanges(true);
  }, []);

  const handleEdgesChange = useCallback((changes: Parameters<typeof applyEdgeChanges>[0]) => {
    const nextEdges = applyEdgeChanges(changes, edges);
    const meaningful = changes.some((change) => change.type === "remove");
    if (meaningful) {
      commitGraph(nodes, nextEdges);
    } else {
      setHistory((current) => ({
        ...current,
        present: cloneGraph(nodes, nextEdges),
      }));
    }
  }, [commitGraph, nodes, edges]);

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) return;
      if (isDuplicateEdge(edges, connection)) return;
      if (wouldCreateCycle(edges, connection.source, connection.target)) return;
      commitGraph(nodes, [
        ...edges,
        { id: createEdgeId(), ...connection, animated: true },
      ]);
    },
    [commitGraph, edges, nodes],
  );

  const onDragStart = useCallback((event: React.DragEvent<HTMLButtonElement>, kind: WorkflowNodeType) => {
    event.dataTransfer.setData("application/reactflow", kind);
    event.dataTransfer.effectAllowed = "move";
  }, []);

  const onDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const rawKind = event.dataTransfer.getData("application/reactflow");
      if (!Object.hasOwn(NODE_METADATA, rawKind)) return;
      const kind = rawKind as WorkflowNodeType;
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const node = createNode(kind);
      node.position = position;
      commitGraph([...nodes, node], edges);
      setSelectedNodeId(node.id);
    },
    [commitGraph, edges, nodes, screenToFlowPosition],
  );


  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as EventTarget | null;
      const tagName =
        target instanceof HTMLElement ? target.tagName.toLowerCase() : "";
      if (tagName === "input" || tagName === "textarea" || tagName === "select") return;
      const element = target as HTMLElement | null;
      if (element?.isContentEditable) return;
      if (!event.ctrlKey && !event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === "z" && event.shiftKey) || (event.ctrlKey && key === "y")) {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [redo, undo]);

  const validationIssues = useMemo(() => validateWorkflowGraph(nodes, edges), [nodes, edges]);
  const selectedNode = useMemo(() => nodes.find((node) => node.id === selectedNodeId), [nodes, selectedNodeId]);

  const validationSeverityByNodeId = useMemo(() => {
    const map = new Map<string, "error" | "warning">();
    for (const issue of validationIssues) {
      for (const nodeId of issue.nodeIds ?? []) {
        const current = map.get(nodeId);
        if (issue.severity === "error") {
          map.set(nodeId, "error");
        } else if (current !== "error") {
          map.set(nodeId, "warning");
        }
      }
    }
    return map;
  }, [validationIssues]);

  const isEmpty = nodes.length === 0 && edges.length === 0;

  return (
    <div className="grid min-h-[720px] grid-cols-1 gap-4 bg-background/30 p-4 md:grid-cols-[250px_minmax(0,1fr)_360px] md:p-5">
      <aside className="flex flex-col gap-4 rounded-3xl border border-border bg-card/70 p-4 shadow-panel">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Node palette
          </p>
          <h2 className="mt-1 text-base font-semibold tracking-tight">Foundational nodes</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Visual definitions only. Execution and persistence are reserved for later phases.
          </p>
        </div>

        <div className="grid gap-2">
          {NODE_TYPES.map((kind) => {
            const metadata = NODE_METADATA[kind];
            const Icon = metadata.icon;
            return (
              <button
                key={kind}
                type="button"
                draggable
                onDragStart={(event) => onDragStart(event, kind)}
                onClick={() => addNode(kind)}
                className="group flex items-center gap-3 rounded-2xl border border-border bg-card px-3 py-3 text-left transition-colors hover:border-accent hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted",
                    metadata.accent,
                  )}
                >
                  <Icon className="size-4" strokeWidth={2} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{metadata.label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {metadata.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="rounded-2xl border border-border/70 bg-card/70 px-3 py-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Editor-only milestone</p>
          <p className="mt-1">
            Nodes and edges are local to this view. No save, run, execute, or draft persistence is available yet.
          </p>
        </div>

        <section className="rounded-2xl border border-border/70 bg-card/70 p-3 text-xs">
          <details open={isValidationOpen} onToggle={(event) => setIsValidationOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-medium text-foreground">
              Validation: {validationIssues.filter((issue) => issue.severity === "error").length} errors,{" "}
              {validationIssues.filter((issue) => issue.severity === "warning").length} warnings
            </summary>
            {validationIssues.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">Draft graph is valid.</p>
            ) : (
              <ul className="mt-2 space-y-1">
                {validationIssues.map((issue, index) => (
                  <li key={`${issue.code}-${index}`}>
                    <button
                      type="button"
                      disabled={!issue.nodeIds?.length}
                      onClick={() => setSelectedNodeId(issue.nodeIds?.[0] ?? null)}
                      className={cn(
                        "w-full rounded-lg px-2 py-1.5 text-left transition-colors disabled:opacity-50",
                        issue.severity === "error"
                          ? "text-destructive hover:bg-destructive/10"
                          : "text-amber-600 hover:bg-amber-500/10 dark:text-amber-400",
                      )}
                    >
                      {issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </section>

        <div className="mt-auto flex flex-col gap-3">
          <div className="flex gap-2">
            <button
              type="button"
              title="Undo (Ctrl+Z / Cmd+Z)"
              aria-label="Undo"
              disabled={history.past.length === 0}
              className="inline-flex h-9 flex-1 items-center justify-center rounded-xl border border-border bg-card text-sm font-medium hover:bg-muted disabled:opacity-40"
              onClick={undo}
            >
              <Undo2 className="mr-2 size-4" />
              Undo
            </button>
            <button
              type="button"
              title="Redo (Ctrl+Shift+Z / Cmd+Shift+Z, Ctrl+Y)"
              aria-label="Redo"
              disabled={history.future.length === 0}
              className="inline-flex h-9 flex-1 items-center justify-center rounded-xl border border-border bg-card text-sm font-medium hover:bg-muted disabled:opacity-40"
              onClick={redo}
            >
              <Redo2 className="mr-2 size-4" />
              Redo
            </button>
          </div>
          <Badge variant={hasChanges ? "success" : "neutral"}>
            {hasChanges ? "Unsaved local changes" : "Editor unchanged"} · Past {history.past.length}/50
          </Badge>
        </div>
      </aside>

      <section className="relative min-h-[640px] min-w-0 overflow-hidden rounded-3xl border border-border bg-background/40 shadow-panel">
        <div className="absolute inset-0">
          <ValidationSeverityContext.Provider value={validationSeverityByNodeId}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={workflowNodeTypes}
              onNodeDragStart={handleNodeDragStart}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onConnect={onConnect}
              onDragOver={onDragOver}
              onDrop={onDrop}
              onSelectionChange={useCallback(
                ({ nodes: selectedNodes }: { nodes: Node<WorkflowEditorNodeData>[] }) =>
                  setSelectedNodeId(selectedNodes[0]?.id ?? null),
                [],
              )}
              fitView
              deleteKeyCode={["Delete", "Backspace"]}
              minZoom={0.25}
              maxZoom={1.75}
              proOptions={{ hideAttribution: true }}
              nodesDraggable
              nodesConnectable
              nodesFocusable
              edgesFocusable
              aria-label="Visual workflow canvas"
            >
              <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--border)" />
              <Controls className="!rounded-xl !border !border-border !bg-card !shadow-panel" showInteractive={false} />
              <MiniMap
                className="!rounded-xl !border !border-border !bg-card"
                nodeColor="var(--accent)"
                maskColor="var(--muted)"
              />
            </ReactFlow>
          </ValidationSeverityContext.Provider>
        </div>

        {isEmpty ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="max-w-sm rounded-3xl border border-dashed border-border bg-card/90 px-6 py-5 text-center shadow-panel">
              <h3 className="text-sm font-semibold text-foreground">Add a node to begin</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Use the palette or drag a node onto the canvas. The graph remains local until persistence is added.
              </p>
            </div>
          </div>
        ) : null}
      </section>

      <aside className="rounded-3xl border border-border bg-card/70 p-4 shadow-panel">
        <header className="mb-4 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Node configuration
          </p>
          <h2 className="text-base font-semibold tracking-tight">Property inspector</h2>
          <p className="text-sm text-muted-foreground">
            Select a node to edit its structural metadata.
          </p>
        </header>

        {!selectedNode ? (
          <div className="rounded-2xl border border-dashed border-border p-4 text-sm text-muted-foreground">
            Select a node on the canvas to configure its settings.
          </div>
        ) : (
          <ConfigPanel
            node={selectedNode}
            onPatchData={(patch) => updateNodeData(selectedNode.id, patch)}
            onPatchConfig={(config) => updateNodeConfig(selectedNode.id, config)}
          />
        )}
      </aside>
    </div>
  );
}

type ConfigPanelProps = {
  node: Node<WorkflowEditorNodeData>;
  onPatchData: (patch: Partial<WorkflowEditorNodeData>) => void;
  onPatchConfig: (config: WorkflowNodeConfig) => void;
};

function ConfigPanel({
  node,
  onPatchData,
  onPatchConfig,
}: ConfigPanelProps) {
  const config = node.data.config;
  const parsedConfig = workflowNodeConfigSchemas[config.kind].safeParse(config);
  const errors = (
    parsedConfig.success ? {} : parsedConfig.error?.flatten().fieldErrors ?? {}
  ) as Record<string, string[] | undefined>;

  const errorFor = (field: string): string | undefined => {
    const issue = errors[field]?.[0];
    return issue;
  };

  const patchManual = (patch: Partial<{ label: string; description: string }>) => {
    onPatchConfig({ ...config, ...patch } as WorkflowNodeConfig);
  };

  const onFocus = () => undefined;
  const onBlur = () => undefined;

  return (
    <div className="space-y-4">
      <section className="grid gap-3">
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Node type</span>
          <Input value={NODE_METADATA[node.data.kind].label} disabled />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Node ID</span>
          <Input value={node.id} disabled />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Label</span>
          <Input
            value={node.data.label}
            onChange={(event) =>
              onPatchData({ label: event.target.value })
            }
            onFocus={onFocus}
            onBlur={onBlur}
          />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Description</span>
          <Input
            value={node.data.description}
            onChange={(event) =>
              onPatchData({ description: event.target.value })
            }
            onFocus={onFocus}
            onBlur={onBlur}
          />
        </label>
      </section>

      {config.kind === "manualTrigger" ? (
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Trigger name</span>
          <Input
            value={config.label}
            onChange={(event) => patchManual({ label: event.target.value })}
            onFocus={onFocus}
            onBlur={onBlur}
          />
          <p className="text-xs text-muted-foreground">
            Execution starts manually in a later phase.
          </p>
        </label>
      ) : null}

      {config.kind === "httpRequest" ? (
        <>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Method</span>
            <select
              value={config.method}
              onChange={(event) =>
                onPatchConfig({
                  ...config,
                  method: event.target.value as (typeof httpMethods)[number],
                } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
              className="h-9 rounded-lg border border-border bg-card px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-accent"
            >
              {httpMethods.map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">URL</span>
            <Input
              value={config.url}
              onChange={(event) =>
                onPatchConfig({ ...config, url: event.target.value } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
              aria-invalid={Boolean(errorFor("url"))}
            />
            {errorFor("url") ? (
              <p className="text-xs text-destructive" role="alert">
                {errorFor("url")}
              </p>
            ) : null}
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Request body</span>
            <Input
              value={config.body}
              onChange={(event) =>
                onPatchConfig({ ...config, body: event.target.value } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
            />
          </label>
        </>
      ) : null}

      {config.kind === "condition" ? (
        <>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Field / operand</span>
            <Input
              value={config.field}
              onChange={(event) =>
                onPatchConfig({ ...config, field: event.target.value } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
            />
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Operator</span>
            <select
              value={config.operator}
              onChange={(event) =>
                onPatchConfig({
                  ...config,
                  operator: event.target.value as (typeof conditionOperators)[number],
                } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
              className="h-9 rounded-lg border border-border bg-card px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-accent"
            >
              {conditionOperators.map((operator) => (
                <option key={operator} value={operator}>
                  {operator.replace("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Comparison value</span>
            <Input
              value={config.value}
              onChange={(event) =>
                onPatchConfig({ ...config, value: event.target.value } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
            />
          </label>
        </>
      ) : null}

      {config.kind === "delay" ? (
        <>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Duration</span>
            <Input
              type="number"
              min="0"
              value={config.amount}
              onChange={(event) => {
                const amount = Number(event.target.value);
                onPatchConfig({
                  ...config,
                  amount: Number.isFinite(amount) ? amount : Number.NaN,
                } as WorkflowNodeConfig);
              }}
              onFocus={onFocus}
              onBlur={onBlur}
              aria-invalid={Boolean(errorFor("amount"))}
            />
            {errorFor("amount") ? (
              <p className="text-xs text-destructive" role="alert">
                {errorFor("amount")}
              </p>
            ) : null}
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Unit</span>
            <select
              value={config.unit}
              onChange={(event) =>
                onPatchConfig({
                  ...config,
                  unit: event.target.value as (typeof delayUnits)[number],
                } as WorkflowNodeConfig)
              }
              onFocus={onFocus}
              onBlur={onBlur}
              className="h-9 rounded-lg border border-border bg-card px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-accent"
            >
              {delayUnits.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
    </div>
  );
}

export function WorkflowEditor() {
  return (
    <ReactFlowProvider>
      <WorkflowEditorInner />
    </ReactFlowProvider>
  );
}