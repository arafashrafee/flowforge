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

import "@xyflow/react/dist/style.css";

import { ScheduleTriggerStatus, WebhookTriggerPanel } from "@/components/workflows/trigger-panels";
import { WorkflowPublishing } from "@/components/workflows/workflow-publishing";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { validateWorkflowGraph, wouldCreateCycle } from "@/lib/workflows/validate-workflow-graph";
import type {
  WorkflowDraftContent,
  WorkflowNodeConfig,
} from "@/lib/workflows/draft-schema";

export type WorkflowNodeType =
  | "manualTrigger"
  | "webhookTrigger"
  | "scheduleTrigger"
  | "httpRequest"
  | "condition"
  | "delay";

const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const conditionOperators = ["equals", "not_equals", "greater_than", "less_than", "contains"] as const;
const delayUnits = ["seconds", "minutes", "hours"] as const;
const scheduleUnits = ["minutes", "hours", "days"] as const;
const TRIGGER_KINDS: readonly WorkflowNodeType[] = ["manualTrigger", "webhookTrigger", "scheduleTrigger"];
const isTriggerKind = (kind: WorkflowNodeType): boolean => TRIGGER_KINDS.includes(kind);

export type WorkflowEditorNodeData = Record<string, unknown> & {
  kind: WorkflowNodeType;
  label: string;
  description: string;
  config: WorkflowNodeConfig;
};

const NODE_TYPES: readonly WorkflowNodeType[] = [
  "manualTrigger",
  "webhookTrigger",
  "scheduleTrigger",
  "httpRequest",
  "condition",
  "delay",
];

const DEFAULT_CONFIGURATION: Record<WorkflowNodeType, WorkflowNodeConfig> = {
  manualTrigger: { kind: "manualTrigger", label: "Manual Trigger", description: "Visual node definition" },
  webhookTrigger: { kind: "webhookTrigger", label: "Webhook Trigger", description: "Visual node definition" },
  scheduleTrigger: { kind: "scheduleTrigger", label: "Schedule Trigger", description: "Visual node definition", every: 1, unit: "hours" },
  httpRequest: { kind: "httpRequest", method: "GET", url: "", headers: [], body: "" },
  condition: { kind: "condition", field: "", operator: "equals", value: "" },
  delay: { kind: "delay", amount: 30, unit: "seconds" },
};

const NODE_METADATA: Record<WorkflowNodeType, { label: string; description: string }> = {
  manualTrigger: { label: "Manual Trigger", description: "Start a run from the FlowForge app." },
  webhookTrigger: { label: "Webhook Trigger", description: "Start a run from an authenticated HTTP POST." },
  scheduleTrigger: { label: "Schedule Trigger", description: "Start a run on a fixed interval." },
  httpRequest: { label: "HTTP Request", description: "Send a request to an endpoint." },
  condition: { label: "Condition", description: "Branch a run based on a rule." },
  delay: { label: "Delay", description: "Wait before continuing." },
};

function defaultNodeConfig(kind: WorkflowNodeType): WorkflowNodeConfig {
  return structuredClone(DEFAULT_CONFIGURATION[kind]);
}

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
      config: structuredClone(node.data.config),
    } as WorkflowEditorNodeData,
  };
}

function cloneEdge(edge: Edge): Edge {
  return { ...edge, selected: false };
}

function cloneGraph(nodes: Node<WorkflowEditorNodeData>[], edges: Edge[]): GraphState {
  return { nodes: nodes.map(cloneNode), edges: edges.map(cloneEdge) };
}

function sameGraph(a: GraphState, b: GraphState): boolean {
  if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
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

function hydrateDraft(draft: WorkflowDraftContent | null | undefined): GraphState {
  if (!draft || !Array.isArray(draft.nodes) || draft.nodes.length === 0) {
    return initialGraph();
  }

  const nodes = draft.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: node.position,
    data: {
      kind: node.data.kind,
      label: node.data.label,
      description: node.data.description,
      config: node.data.config,
    } as WorkflowEditorNodeData,
  }));
  const edges = (draft.edges ?? []).map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? null,
    animated: true,
  }));
  return { nodes, edges };
}

function WorkflowCard({ data, selected, validationSeverity }: { data: WorkflowEditorNodeData; selected?: boolean; validationSeverity?: "error" | "warning"; }) {
  return (
    <div
      className={cn(
        "min-w-[190px] rounded-2xl border bg-card/95 p-3 text-card-foreground shadow-panel transition-colors",
        "border-border hover:border-accent/70",
        validationSeverity === "error" && "border-destructive/80 bg-destructive/5",
        validationSeverity === "warning" && "border-amber-500/70 bg-amber-500/5",
        selected && "ring-2 ring-accent border-accent",
      )}
    >
      {!isTriggerKind(data.kind) ? <Handle type="target" position={Position.Left} className="!size-3 !border !border-border !bg-card" /> : null}
      {isTriggerKind(data.kind) ? <Handle type="source" position={Position.Right} className="!size-3 !border !border-border !bg-card" /> : null}
      {data.kind === "httpRequest" || data.kind === "delay" ? <Handle type="source" position={Position.Right} className="!size-3 !border !border-border !bg-accent" /> : null}
      {data.kind === "condition" ? (
        <>
          <Handle type="source" position={Position.Right} id="true" style={{ top: "32%" }} className="!size-3 !border !border-border !bg-emerald-500" />
          <Handle type="source" position={Position.Right} id="false" style={{ top: "68%" }} className="!size-3 !border !border-border !bg-rose-500" />
        </>
      ) : null}
      <div className="mb-2 flex items-center gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{data.label}</div>
          <div className="truncate text-[11px] text-muted-foreground">{data.description}</div>
        </div>
      </div>
      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
        {isTriggerKind(data.kind) ? "Trigger" : "Step"}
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
  webhookTrigger: WorkflowNode,
  scheduleTrigger: WorkflowNode,
  httpRequest: WorkflowNode,
  condition: WorkflowNode,
  delay: WorkflowNode,
};

function createNodeId(kind: WorkflowNodeType): string {
  const unique = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${kind}-${unique}`;
}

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

export type WorkflowEditorProps = {
  canPublish?: boolean;
  canWrite?: boolean;
  workflowId?: string | null;
  workflowName?: string | null;
  initialDraft?: WorkflowDraftContent | null;
  initialRevision?: number | null;
  /** Tenant credential ids + names only (Phase 6B); never secrets. */
  credentialOptions?: CredentialOption[];
};

type CredentialOption = { id: string; name: string };

function normalizeWorkflowDraft(input: unknown): GraphState {
  if (!input || typeof input !== "object" || Array.isArray(input)) return initialGraph();
  const draft = input as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(draft.nodes)) return initialGraph();
  const nodes = draft.nodes.filter(Boolean).map((node, index) => {
    const value = node as { id?: string; type?: string; position?: { x?: number; y?: number }; data?: { kind?: WorkflowNodeType; label?: string; description?: string; config?: WorkflowNodeConfig } };
    const kind = (NODE_TYPES.includes(value.data?.kind as WorkflowNodeType) ? value.data?.kind : "manualTrigger") as WorkflowNodeType;
    return {
      id: value.id ?? createNodeId(kind),
      type: kind,
      position: { x: value.position?.x ?? 120 + (index % 4) * 220, y: value.position?.y ?? 96 + Math.floor(index / 4) * 160 },
      data: {
        kind,
        label: value.data?.label ?? kind,
        description: value.data?.description ?? "",
        config: (value.data?.config ?? DEFAULT_CONFIGURATION[kind]) as WorkflowNodeConfig,
      },
    };
  });
  const edges = Array.isArray(draft.edges)
    ? draft.edges.flatMap((edge) => {
        const value = edge as { id?: string; source?: string; target?: string; sourceHandle?: string | null; targetHandle?: string | null };
        if (typeof value.source !== "string" || typeof value.target !== "string") return [];
        return [{
          id: value.id ?? createEdgeId(),
          source: value.source,
          target: value.target,
          sourceHandle: value.sourceHandle ?? null,
          targetHandle: value.targetHandle ?? null,
          animated: true,
        }];
      })
    : [];
  return { nodes, edges };
}

function WorkflowEditorInner({
  workflowId: initialWorkflowId = null,
  workflowName: initialWorkflowName = null,
  initialDraft = null,
  initialRevision = null,
  canPublish = false,
  canWrite = false,
  credentialOptions = [],
}: WorkflowEditorProps) {
  const initialGraph = useMemo(() => hydrateDraft(initialDraft), [initialDraft]);
  const [history, setHistory] = useState<{ past: GraphState[]; present: GraphState; future: GraphState[] }>({
    past: [],
    present: cloneGraph(initialGraph.nodes, initialGraph.edges),
    future: [],
  });
  const historyRef = useRef(history);
  const baselineRef = useRef(cloneGraph(initialGraph.nodes, initialGraph.edges));
  const dragStartRef = useRef<GraphState | null>(null);
  const [hasChanges, setHasChanges] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [workflowId, setWorkflowId] = useState<string | null>(initialWorkflowId ?? null);
  const [workflowName, setWorkflowName] = useState(initialWorkflowName ?? "Untitled workflow");
  const [savedName, setSavedName] = useState(initialWorkflowName ?? "Untitled workflow");
  const [revision, setRevision] = useState<number | null>(initialRevision ?? null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ currentRevision?: number } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const { screenToFlowPosition } = useReactFlow();

  useEffect(() => {
    historyRef.current = history;
  });

  const nodes = history.present.nodes;
  const edges = history.present.edges;

  const commitGraph = useCallback((nextNodes: Node<WorkflowEditorNodeData>[], nextEdges: Edge[]) => {
    const next = cloneGraph(nextNodes, nextEdges);
    setHistory((current) => (sameGraph(next, current.present) ? current : {
      past: [current.present, ...current.past].slice(0, MAX_HISTORY),
      present: next,
      future: [],
    }));
    setHasChanges(!sameGraph(next, baselineRef.current));
  }, []);

  const undo = useCallback(() => {
    const current = historyRef.current;
    if (current.past.length === 0) return;
    const previous = current.past[0];
    setHistory({
      past: current.past.slice(1),
      present: previous,
      future: [current.present, ...current.future].slice(0, MAX_HISTORY),
    });
    setHasChanges(!sameGraph(previous, baselineRef.current));
  }, []);

  const redo = useCallback(() => {
    const current = historyRef.current;
    if (current.future.length === 0) return;
    const next = current.future[0];
    setHistory({
      past: [current.present, ...current.past].slice(0, MAX_HISTORY),
      present: next,
      future: current.future.slice(1),
    });
    setHasChanges(!sameGraph(next, baselineRef.current));
  }, []);

  const handleNodeDragStart = useCallback(() => {
    const current = historyRef.current.present;
    dragStartRef.current = cloneGraph(current.nodes, current.edges);
  }, []);

  const handleNodesChange = useCallback((changes: Parameters<typeof applyNodeChanges>[0]) => {
    const completesDrag = changes.some((change) => change.type === "position" && change.dragging === false);
    const dragStart = completesDrag ? dragStartRef.current : null;
    if (completesDrag) dragStartRef.current = null;
    const meaningful = changes.some((change) => change.type === "add" || change.type === "remove") || completesDrag;

    const current = historyRef.current.present;
    const nextNodes = applyNodeChanges(changes, current.nodes) as Node<WorkflowEditorNodeData>[];
    const next = cloneGraph(nextNodes, current.edges);
    setHistory((state) => {
      const latestNodes = applyNodeChanges(changes, state.present.nodes) as Node<WorkflowEditorNodeData>[];
      const latest = cloneGraph(latestNodes, state.present.edges);
      const previous = dragStart ?? state.present;
      if (!meaningful || sameGraph(latest, previous)) return { ...state, present: latest };
      return {
        past: [previous, ...state.past].slice(0, MAX_HISTORY),
        present: latest,
        future: [],
      };
    });
    setHasChanges(!sameGraph(next, baselineRef.current));
  }, []);

  const handleEdgesChange = useCallback((changes: Parameters<typeof applyEdgeChanges>[0]) => {
    const nextEdges = applyEdgeChanges(changes, edges);
    const meaningful = changes.some((change) => change.type === "remove");
    if (meaningful) {
      commitGraph(nodes, nextEdges);
    } else {
      setHistory((current) => ({ ...current, present: cloneGraph(nodes, nextEdges) }));
      setHasChanges(!sameGraph(cloneGraph(nodes, nextEdges), baselineRef.current));
    }
  }, [commitGraph, edges, nodes]);

  const onConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target) return;
    if (connection.source === connection.target) return;
    if (isDuplicateEdge(edges, connection)) return;
    if (wouldCreateCycle(edges, connection.source, connection.target)) return;
    commitGraph(nodes, [...edges, { id: createEdgeId(), ...connection, animated: true }]);
  }, [commitGraph, edges, nodes]);

  const addNode = useCallback((kind: WorkflowNodeType) => {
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
            description: "Visual node definition",
            config: defaultNodeConfig(kind),
          },
        },
      ],
      edges,
    );
  }, [commitGraph, edges, nodes]);

  const onDragStart = useCallback((event: React.DragEvent<HTMLButtonElement>, kind: WorkflowNodeType) => {
    event.dataTransfer.setData("application/reactflow", kind);
    event.dataTransfer.effectAllowed = "move";
  }, []);

  const onDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const rawKind = event.dataTransfer.getData("application/reactflow");
    if (!NODE_TYPES.includes(rawKind as WorkflowNodeType)) return;
    const kind = rawKind as WorkflowNodeType;
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const node = {
      id: createNodeId(kind),
      type: kind,
      position,
      data: {
        kind,
        label: NODE_METADATA[kind].label,
        description: "Visual node definition",
        config: defaultNodeConfig(kind),
      },
    };
    commitGraph([...nodes, node], edges);
    setSelectedNodeId(node.id);
  }, [commitGraph, edges, nodes, screenToFlowPosition]);

  const updateNodeData = useCallback((nodeId: string, patch: Partial<WorkflowEditorNodeData>) => {
    const nextNodes = nodes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, ...patch } as WorkflowEditorNodeData } : node,
    );
    commitGraph(nextNodes, edges);
  }, [commitGraph, edges, nodes]);

  const updateNodeConfig = useCallback((nodeId: string, config: WorkflowNodeConfig) => {
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) return;
    const labelPatch = "label" in config ? { label: config.label } : {};
    const descriptionPatch = "description" in config ? { description: config.description } : {};
    updateNodeData(nodeId, {
      ...(labelPatch as Partial<WorkflowEditorNodeData>),
      ...(descriptionPatch as Partial<WorkflowEditorNodeData>),
      config,
    });
  }, [nodes, updateNodeData]);


  async function saveWorkflow() {
    const trimmedName = workflowName.trim();
    if (!trimmedName) {
      setSaveError("Workflow name is required.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);

    const graph: WorkflowDraftContent = {
      schemaVersion: 1,
      nodes: nodes.map(({ id, position, data }) => ({
        id,
        type: data.kind,
        position: { x: position.x, y: position.y },
        data: { kind: data.kind, label: data.label, description: data.description, config: data.config },
      })),
      edges: edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({
        id, source, target, sourceHandle, targetHandle,
      })),
    };

    try {
      let workflowIdToUse = workflowId;
      if (!workflowIdToUse) {
        const createResponse = await fetch("/api/workflows", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: trimmedName, description: undefined }),
        });
        if (createResponse.status !== 201) {
          const parsed = (await createResponse.json().catch(() => null)) as { error?: string } | null;
          throw new Error(parsed?.error ?? "Could not create workflow.");
        }
        const created = (await createResponse.json()) as { workflow: { id: string; name: string } };
        workflowIdToUse = created.workflow.id;
        setWorkflowId(created.workflow.id);
        setWorkflowName(created.workflow.name);

        const draftResponse = await fetch(`/api/workflows/${created.workflow.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: trimmedName,
            draft: graph,
          }),
        });
        if (!draftResponse.ok) {
          const parsed = await draftResponse.json().catch(() => null);
          setSaveError(
            `Workflow metadata was created, but the draft save failed. Save draft again to retry. Workflow ID: ${created.workflow.id}.`,
          );
          void parsed;
          setSaving(false);
          return;
        }
        const saved = (await draftResponse.json()) as { revision?: number; workflow?: { name?: string } };
        setRevision(typeof saved.revision === "number" ? saved.revision : null);
        baselineRef.current = cloneGraph(nodes, edges);
        setHasChanges(!sameGraph(historyRef.current.present, baselineRef.current));

        if (typeof window !== "undefined") {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(`/workflows/${created.workflow.id}/edit`);
        }
        setSaveNotice("Draft saved.");
      } else {
        const response = await fetch(`/api/workflows/${workflowId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: trimmedName,
            draft: graph,
            ...(revision !== null ? { revision } : {}),
          }),
        });
        const result = (await response.json().catch(() => ({}))) as {
          error?: string;
          currentRevision?: number;
          revision?: number;
          workflow?: { name?: string };
        };
        if (response.status === 409) {
          setConflict({ currentRevision: result.currentRevision });
              return;
        }
        if (!response.ok) {
          throw new Error(result.error ?? "Could not save workflow draft.");
        }
        setSavedName(result.workflow?.name ?? trimmedName);
        if (typeof result.revision === "number") setRevision(result.revision);
        baselineRef.current = cloneGraph(nodes, edges);
        setHasChanges(!sameGraph(historyRef.current.present, baselineRef.current));
          setSaveNotice("Draft saved.");
      }
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save workflow draft.");
    } finally {
      setSaving(false);
    }
  }

  const reloadServerVersion = async () => {
    if (!workflowId) return;
    if ((hasChanges || workflowName.trim() !== savedName) && !window.confirm("Reload the server version? Unsaved local changes will be lost.")) {
      return;
    }
    setSaveError(null);
    try {
      const response = await fetch(`/api/workflows/${workflowId}`);
      if (!response.ok) {
        setSaveError("Could not load the saved workflow.");
        return;
      }
      const result = (await response.json()) as {
        draft?: unknown;
        revision?: number | null;
        workflow?: { name?: string };
      };
      const parsed = normalizeWorkflowDraft(result.draft);
      setHistory({ past: [], present: cloneGraph(parsed.nodes, parsed.edges), future: [] });
      baselineRef.current = cloneGraph(parsed.nodes, parsed.edges);
      setSelectedNodeId(null);
      setWorkflowName(result.workflow?.name ?? workflowName);
      setSavedName(result.workflow?.name ?? workflowName);
      setRevision(result.revision ?? null);
      setHasChanges(false);
      setSaveNotice("Loaded from server.");
      setConflict(null);
    } catch {
      setSaveError("Could not load the saved workflow. Try again.");
    }
  };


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

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement) {
        if (event.target.closest('[role="dialog"]')) return;
        const tagName = event.target.tagName.toLowerCase();
        if (tagName === "input" || tagName === "textarea" || tagName === "select") return;
        if (event.target.isContentEditable) return;
      }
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

  return (
    <div className="grid min-h-[720px] grid-cols-1 gap-4 bg-background/30 p-4 md:grid-cols-[250px_minmax(0,1fr)_360px] md:p-5">
      <div className="col-span-1 flex flex-col gap-3 rounded-3xl border border-border bg-card/70 p-4 shadow-panel md:col-span-3">
        <div className="flex flex-col gap-3 md:flex-row">
          <div className="min-w-0 flex-1">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Workflow name</span>
              <Input value={workflowName} onChange={(event) => setWorkflowName(event.target.value)} />
            </label>
          </div>
          <div className="flex items-end gap-2">
            <button type="button" disabled={saving} onClick={() => { void saveWorkflow(); }} className="inline-flex h-9 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
              {saving ? "Saving..." : "Save draft"}
            </button>
          </div>
        </div>
        {workflowId ? <WorkflowPublishing
          key={workflowId}
          workflowId={workflowId}
          revision={revision}
          canPublish={canPublish}
          canWrite={canWrite}
          hasUnsavedChanges={hasChanges || workflowName.trim() !== savedName}
          onRestored={(content, nextRevision) => {
            const restored = normalizeWorkflowDraft(content);
            setHistory({ past: [], present: cloneGraph(restored.nodes, restored.edges), future: [] });
            baselineRef.current = cloneGraph(restored.nodes, restored.edges);
            setRevision(nextRevision);
            setHasChanges(false);
            setSelectedNodeId(null);
            setConflict(null);
            setSaveNotice("Draft restored from published history.");
          }}
          blockedReason={saving ? "Wait for the draft to finish saving." : conflict ? "Reload the server draft before publishing." : hasChanges || workflowName.trim() !== savedName ? "Save draft before publishing." : revision === null ? "Save draft before publishing." : nodes.length === 0 || validationIssues.length > 0 ? "Resolve validation issues before publishing." : null}
          onConflict={(currentRevision) => setConflict({ currentRevision })}
        /> : null}
        {conflict ? (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
            <p className="font-medium">The server version changed (revision {conflict.currentRevision}).</p>
            <p className="mt-1">Local changes were not overwritten.</p>
            <button type="button" className="mt-2 text-foreground underline" onClick={() => void reloadServerVersion()}>
              Reload server version and discard local changes
            </button>
          </div>
        ) : null}
        {saveError ? <p className="text-xs text-destructive" role="alert">{saveError}</p> : null}
        {saveNotice ? <p className="text-xs text-emerald-600" role="status">{saveNotice}</p> : null}
      </div>
      <aside className="flex flex-col gap-4 rounded-3xl border border-border bg-card/70 p-4 shadow-panel">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Node palette
          </p>
          <h2 className="mt-1 text-base font-semibold tracking-tight">Foundational nodes</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Start with one trigger, then save and publish. The published version runs manually, by webhook or on its schedule.
          </p>
        </div>

        <div className="grid gap-2">
          {NODE_TYPES.map((kind) => {
            const metadata = NODE_METADATA[kind];
            return (
              <button
                key={kind}
                type="button"
                draggable
                onDragStart={(event) => onDragStart(event, kind)}
                onClick={() => addNode(kind)}
                className="group flex items-center gap-3 rounded-2xl border border-border bg-card px-3 py-3 text-left transition-colors hover:border-accent hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{metadata.label}</span>
                  <span className="block text-xs text-muted-foreground">{metadata.description}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="rounded-2xl border border-border/70 bg-card/70 px-3 py-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Drafts and published versions</p>
          <p className="mt-1">
            Save draft preserves your changes. Publishing creates an immutable snapshot; later edits stay in your draft.
          </p>
        </div>

        <section className="rounded-2xl border border-border/70 bg-card/70 p-3 text-xs">
          <details open>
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
            onSelectionChange={({ nodes: selectedNodes }: { nodes: Node<WorkflowEditorNodeData>[] }) =>
              setSelectedNodeId(selectedNodes[0]?.id ?? null)
            }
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
            <MiniMap className="!rounded-xl !border !border-border !bg-card" nodeColor="var(--accent)" maskColor="var(--muted)" />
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
            credentialOptions={credentialOptions}
            workflowId={workflowId}
            canPublish={canPublish}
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
  workflowId: string | null;
  canPublish: boolean;
  onFieldFocusChange?: (value: boolean) => void;
  onPatchData: (patch: Partial<WorkflowEditorNodeData>) => void;
  onPatchConfig: (config: WorkflowNodeConfig) => void;
  credentialOptions?: CredentialOption[];
};

function ConfigPanel({
  node,
  credentialOptions = [],
  workflowId,
  canPublish,
  onFieldFocusChange,
  onPatchData,
  onPatchConfig,
}: ConfigPanelProps) {
  const config = node.data.config;
  const onFocus = () => onFieldFocusChange?.(true);
  const onBlur = () => onFieldFocusChange?.(false);

  return (
    <div className="space-y-4">
      <section className="grid gap-3">
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Node type</span>
          <Input value={config.kind} disabled />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Node ID</span>
          <Input value={node.id} disabled />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Label</span>
          <Input
            value={node.data.label}
            onChange={(event) => onPatchData({ label: event.target.value })}
            onFocus={onFocus}
            onBlur={onBlur}
          />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Description</span>
          <Input
            value={node.data.description}
            onChange={(event) => onPatchData({ description: event.target.value })}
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
            onChange={(event) =>
              onPatchConfig({ ...config, label: event.target.value } as WorkflowNodeConfig)
            }
            onFocus={onFocus}
            onBlur={onBlur}
          />
          <p className="text-xs text-muted-foreground">Starts this workflow when an admin runs its published version.</p>
        </label>
      ) : null}

      {config.kind === "webhookTrigger" ? (
        <WebhookTriggerPanel workflowId={workflowId} canPublish={canPublish} />
      ) : null}

      {config.kind === "scheduleTrigger" ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Run every</span>
              <Input
                type="number"
                min="1"
                step="1"
                value={config.every}
                onChange={(event) => {
                  const every = Number(event.target.value);
                  onPatchConfig({ ...config, every: Number.isFinite(every) ? Math.trunc(every) : 0 } as WorkflowNodeConfig);
                }}
                onFocus={onFocus}
                onBlur={onBlur}
              />
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Unit</span>
              <select
                value={config.unit}
                onChange={(event) =>
                  onPatchConfig({ ...config, unit: event.target.value as (typeof scheduleUnits)[number] } as WorkflowNodeConfig)
                }
                onFocus={onFocus}
                onBlur={onBlur}
                className="h-9 rounded-lg border border-border bg-card px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-accent"
              >
                {scheduleUnits.map((unit) => (
                  <option key={unit} value={unit}>{unit}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="text-xs text-muted-foreground">Between 1 minute and 30 days.</p>
          <ScheduleTriggerStatus workflowId={workflowId} />
        </>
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
            />
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Credential</span>
            <select
              value={config.credentialId ?? ""}
              onChange={(event) => {
                const { credentialId: _previous, ...rest } = config;
                void _previous;
                onPatchConfig((event.target.value ? { ...rest, credentialId: event.target.value } : rest) as WorkflowNodeConfig);
              }}
              onFocus={onFocus}
              onBlur={onBlur}
              className="h-9 rounded-lg border border-border bg-card px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-accent"
            >
              <option value="">No credential</option>
              {config.credentialId && !credentialOptions.some((option) => option.id === config.credentialId) ? (
                <option value={config.credentialId}>Unavailable credential</option>
              ) : null}
              {credentialOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-muted-foreground">Stored as an ID only. Admins manage secrets under Integrations.</span>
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
              min="1"
              value={config.amount}
              onChange={(event) => {
                const amount = Number(event.target.value);
                onPatchConfig({
                  ...config,
                  amount: Number.isFinite(amount) ? amount : 0,
                } as WorkflowNodeConfig);
              }}
              onFocus={onFocus}
              onBlur={onBlur}
            />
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

export function WorkflowEditor(props: WorkflowEditorProps) {
  return (
    <ReactFlowProvider>
      <WorkflowEditorInner
        workflowId={props.workflowId}
        workflowName={props.workflowName}
        initialDraft={props.initialDraft}
        initialRevision={props.initialRevision}
        canPublish={props.canPublish}
        canWrite={props.canWrite}
        credentialOptions={props.credentialOptions}
      />
    </ReactFlowProvider>
  );
}
