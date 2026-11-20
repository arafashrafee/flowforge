import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { ReactFlow } from "@xyflow/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const flow = vi.hoisted(() => ({ current: null as unknown as ComponentProps<typeof ReactFlow> }));
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => children,
    useReactFlow: () => ({ screenToFlowPosition: (p: unknown) => p }),
    Handle: () => null, Background: () => null, Controls: () => null, MiniMap: () => null,
    ReactFlow: (props: ComponentProps<typeof ReactFlow>) => {
      flow.current = props;
      return <div>{props.nodes?.map(node => {
        const Card = props.nodeTypes![node.type!];
        return <div key={node.id} data-testid={node.id}><Card {...node} data={node.data} type={node.type!}
          dragging={node.dragging ?? false} selected={node.selected ?? false}
          draggable={node.draggable ?? true} selectable={node.selectable ?? true}
          deletable={node.deletable ?? true} zIndex={node.zIndex ?? 0}
          isConnectable positionAbsoluteX={node.position.x} positionAbsoluteY={node.position.y} /></div>;
      })}</div>;
    },
  };
});
import { WorkflowEditor } from "@/components/workflows/workflow-editor";
afterEach(cleanup);

async function addNode() {
  await userEvent.click(screen.getByRole("button", { name: /Manual Trigger/i }));
  return flow.current.nodes![0];
}
function startDrag() {
  act(() => flow.current.onNodeDragStart?.({} as never, flow.current.nodes![0], flow.current.nodes!));
}
function move(x: number, y: number, dragging: boolean) {
  act(() => flow.current.onNodesChange?.([{ id: flow.current.nodes![0].id, type: "position", position: { x, y }, dragging }]));
}

describe("existing node dragging", () => {
  it("keeps the node card mounted while pointer movement updates its position", async () => {
    render(<WorkflowEditor />);
    const node = await addNode();
    const card = screen.getByTestId(node.id).firstElementChild;
    startDrag();
    move(180, 160, true);
    expect(flow.current.nodes![0].position).toEqual({ x: 180, y: 160 });
    expect(screen.getByTestId(node.id).firstElementChild).toBe(card);
  });

  it("records a whole drag as one undoable action and preserves redo", async () => {
    render(<WorkflowEditor />);
    const original = (await addNode()).position;
    startDrag(); move(180, 160, true); move(220, 190, true); move(220, 190, false);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(flow.current.nodes).toHaveLength(1);
    expect(flow.current.nodes![0].position).toEqual(original);
    await userEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(flow.current.nodes![0].position).toEqual({ x: 220, y: 190 });
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(flow.current.nodes).toHaveLength(0);
  });

  it("does not add undo entries for selection or a drag returning to its start", async () => {
    render(<WorkflowEditor />);
    const node = await addNode();
    act(() => flow.current.onNodesChange?.([{ id: node.id, type: "select", selected: true }]));
    startDrag(); move(220, 190, true); move(node.position.x, node.position.y, false);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(flow.current.nodes).toHaveLength(0);
  });
});
