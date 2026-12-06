import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { TOOL_IDS, type ToolId, type ToolRow } from "@/lib/tool-versions";

export type { ToolRow, ToolId, ToolStatus } from "@/lib/tool-versions";
export type { UpdateResult } from "@/lib/tool-updates.server";

/**
 * Tools tab server functions. This file is dual client/server (the client
 * imports the server-fn handles), so every node-side module is imported
 * inside the handlers.
 */

export type ToolCheck = {
  rows: ToolRow[];
  /** Whether the caller may press Update. */
  canUpdate: boolean;
  /** Why not, when `canUpdate` is false. */
  reason: string | null;
  /** An install is running right now (from this or another tab). */
  busy: boolean;
  checkedAt: number;
};

export const checkToolUpdates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ force: z.boolean().optional() }).optional().parse(input))
  .handler(async ({ data, context }): Promise<ToolCheck> => {
    const { toolRows, updateInProgress } = await import("@/lib/tool-updates.server");
    const [{ operatorGate }, rows] = await Promise.all([
      import("@/lib/operator-gate.server"),
      toolRows(data?.force === true),
    ]);
    const gate = await operatorGate(context.userId);
    return {
      rows,
      canUpdate: gate.allowed,
      reason: gate.reason,
      busy: updateInProgress(),
      checkedAt: Date.now(),
    };
  });

export const updateTool = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.enum(TOOL_IDS) }).parse(input))
  .handler(async ({ data, context }) => {
    const { operatorGate } = await import("@/lib/operator-gate.server");
    const gate = await operatorGate(context.userId);
    if (!gate.allowed) throw new Error(gate.reason ?? "Not allowed.");
    const { installTool } = await import("@/lib/tool-updates.server");
    return installTool(data.id as ToolId);
  });
