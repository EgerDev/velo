import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { ProxyActionError, parseProxyHistoryQuery, proxyActionHandlers } from "./proxy-action-contracts";
import {
  maskProxyDisplay,
  normalizeUserProxy,
  redactProxyUrl,
  PROXY_INPUT_MAX,
  type ProxyProbe,
  type UserProxyRow,
} from "./user-proxy-parse";

export { maskProxyDisplay, normalizeUserProxy, redactProxyUrl } from "./user-proxy-parse";
export type { ProxyProtocol, ProxyProbe, UserProxyRow } from "./user-proxy-parse";

export type UserProxyList = {
  rows: UserProxyRow[];
  canManage: boolean;
  reason: string | null;
};

export type ProxyOperationsView = {
  readonly routes: readonly import("./proxy-operations").SafeProxyView[];
  readonly history: ProxyHistoryPage;
  readonly canManage: boolean;
  readonly reason: string | null;
};
export type ProxyHistoryPage = {
  readonly items: readonly import("./user-proxy-repository.server").ProxyHistory[];
  readonly nextCursor: { readonly createdAt: number; readonly id: string } | null;
};
export { ProxyActionError, parseProxyHistoryQuery } from "./proxy-action-contracts";

/**
 * Tools-tab server functions. Client/server split mirrors tool-updates.ts:
 * every node-side module is imported inside the handlers.
 */

const addSchema = z.object({
  proxy: z.string().min(1).max(PROXY_INPUT_MAX),
  protocol: z.enum(["http", "socks5"]),
});

/** Operator gate, shared with the tool-update actions. */
async function gateOrThrow(userId: string): Promise<void> {
  const { proxyManagementGate } = await import("@/lib/operator-gate.server");
  const gate = await proxyManagementGate(userId);
  if (!gate.allowed) throw new ProxyActionError("forbidden", gate.reason ?? "Not allowed.");
}

function maskRows(rows: Awaited<ReturnType<typeof loadProxyRows>>, canManage: boolean) {
  return rows.map((row) => ({
    ...row,
    display: canManage ? row.display : maskProxyDisplay(row.display),
  }));
}

async function loadProxyRows(): Promise<UserProxyRow[]> {
  const { getUserProxies } = await import("@/lib/user-proxy.server");
  const proxies = await getUserProxies();
  return proxies.map((row) => ({
    id: row.id,
    display: row.display,
    protocol: row.protocol,
    ok: row.ok,
    exitIp: row.exitIp,
    checkedAt: row.checkedAt ?? null,
  }));
}

export const listUserProxies = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<UserProxyList> => {
    return proxyActionHandlers.listUserProxies({ userId: context.userId, gate: async () => undefined, run: async () => {
      const { proxyManagementGate } = await import("@/lib/operator-gate.server");
      const gate = await proxyManagementGate(context.userId);
      // Non-operators get a masked display: for an unauthenticated proxy the
      // host:port is itself the credential.
      const rows = maskRows(await loadProxyRows(), gate.allowed);
      return { rows, canManage: gate.allowed, reason: gate.reason };
    } });
  });

export const addUserProxy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => addSchema.parse(input))
  .handler(async ({ data, context }): Promise<ProxyProbe> => {
    return proxyActionHandlers.addUserProxy({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const normalized = normalizeUserProxy(data.proxy, data.protocol);
      if (!normalized) throw new ProxyActionError("invalid_input", "Use IP:PORT or user:pass@IP:PORT.");
      const { saveUserProxy } = await import("@/lib/user-proxy.server");
      await saveUserProxy(normalized);
      const { probeProxy } = await import("@/lib/user-proxy.server");
      const probe = await probeProxy(normalized.url);
      await refreshRowStatus(normalized.url, probe);
      return redactProbe(probe);
    } });
  });

export const removeUserProxy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(64) }).parse(input))
  .handler(async ({ data, context }): Promise<{ ok: boolean }> => {
    return proxyActionHandlers.removeUserProxy({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const { deleteUserProxy } = await import("@/lib/user-proxy.server");
      await deleteUserProxy(data.id);
      return { ok: true };
    } });
  });

export const testUserProxy = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().min(1).max(64).optional(),
        proxy: z.string().max(PROXY_INPUT_MAX).optional(),
        protocol: z.enum(["http", "socks5"]).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<ProxyProbe> => {
    // Operator-gated: an unsaved-spec probe could otherwise be aimed at
    // internal addresses.
    return proxyActionHandlers.testUserProxy({ userId: context.userId, gate: gateOrThrow, run: async () => {
      let url: string | null = null;
    if (data.id) {
      const [{ ProxyIdSchema }, { userProxyById }] = await Promise.all([
        import("@/lib/proxy-operations"),
        import("@/lib/user-proxy.server"),
      ]);
      const lease = await userProxyById(ProxyIdSchema.parse(data.id));
      if (lease === null) throw new ProxyActionError("not_found", "That proxy is gone. Refresh and try again.");
      const savedProbe = await lease.run(async (savedUrl) => {
        const { probeProxy } = await import("@/lib/user-proxy.server");
        const probe = await probeProxy(savedUrl);
        await lease.mark({ ok: probe.ok, exitIp: probe.exitIp });
        return redactProbe(probe);
      });
      if (savedProbe === null) throw new ProxyActionError("unavailable", "That proxy is unavailable. Check its vault key.");
      return savedProbe;
    } else if (data.proxy && data.protocol) {
      const normalized = normalizeUserProxy(data.proxy, data.protocol);
      if (!normalized) throw new ProxyActionError("invalid_input", "Use IP:PORT or user:pass@IP:PORT.");
      url = normalized.url;
    }
    if (!url) throw new ProxyActionError("invalid_input", "Nothing to test.");
    const { probeProxy } = await import("@/lib/user-proxy.server");
    const probe = await probeProxy(url);
      return redactProbe(probe);
    } });
  });

function redactProbe(probe: ProxyProbe): ProxyProbe {
  return {
    ...probe,
    error: probe.error ? redactProxyUrl(probe.error).slice(0, 200) : null,
  };
}

async function refreshRowStatus(url: string, probe: ProxyProbe): Promise<void> {
  const { rememberProxyProbe } = await import("@/lib/user-proxy.server");
  await rememberProxyProbe(url, probe.ok, probe.exitIp);
}

export const listProxyOperations = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => parseProxyHistoryQuery(input ?? { limit: 50 }))
  .handler(async ({ data, context }): Promise<ProxyOperationsView> => {
    return proxyActionHandlers.listProxyOperations({ userId: context.userId, gate: async () => undefined, run: async () => {
      const [{ proxyManagementGate }, { getProxyDatabase }, { createUserProxyRepository, proxyHistoryPage }, { toSafeProxyView }] = await Promise.all([
        import("@/lib/operator-gate.server"), import("@/lib/user-proxy-repository-db.server"),
        import("@/lib/user-proxy-repository.server"), import("@/lib/proxy-operations"),
      ]);
      const gate = await proxyManagementGate(context.userId);
      if (!gate.allowed) return { routes: [], history: { items: [], nextCursor: null }, canManage: false, reason: gate.reason };
      const database = await getProxyDatabase();
      const repository = createUserProxyRepository(database);
      return { routes: (await repository.list()).map(toSafeProxyView), history: await proxyHistoryPage(database, data), canManage: true, reason: null };
    } });
  });

export const runAllProxyValidations = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).optional(), idempotencyKey: z.string().uuid().optional() }).parse(input))
  .handler(async ({ data, context }) => {
    return proxyActionHandlers.runAllProxyValidations({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const [{ getProxyDatabase }, { createUserProxyRepository }, { createDatabaseRunStore }, { validateProxyRoute }] = await Promise.all([
        import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"),
        import("@/lib/proxy-run-service.server"), import("@/lib/proxy-validator.server"),
      ]);
      const database = await getProxyDatabase();
      const repository = createUserProxyRepository(database);
      return createDatabaseRunStore(database, repository).start(
        await repository.list(), (url, signal) => validateProxyRoute(url, { videoId: data.videoId, signal }), 2, data.idempotencyKey,
      );
    } });
  });

export const clearProxyHistory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ confirm: z.literal(true) }).parse(input))
  .handler(async ({ context }): Promise<{ readonly ok: true }> => {
    return proxyActionHandlers.clearProxyHistory({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const [{ getProxyDatabase }, { createUserProxyRepository }] = await Promise.all([
        import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"),
      ]);
      await createUserProxyRepository(await getProxyDatabase()).clearHistory();
      return { ok: true };
    } });
  });

export const setProxyRouteEnabled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(64), enabled: z.boolean() }).parse(input))
  .handler(async ({ data, context }): Promise<{ readonly ok: true }> => {
    return proxyActionHandlers.setProxyRouteEnabled({ userId: context.userId, gate: gateOrThrow, run: async () => {
    const [{ ProxyIdSchema }, { getProxyDatabase }, { createUserProxyRepository }] = await Promise.all([
      import("@/lib/proxy-operations"), import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"),
    ]);
    await createUserProxyRepository(await getProxyDatabase()).setEnabled(ProxyIdSchema.parse(data.id), data.enabled);
      return { ok: true };
    } });
  });

export const reorderProxyRoutes = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ids: z.array(z.string().min(1).max(64)).max(100) }).parse(input))
  .handler(async ({ data, context }): Promise<{ readonly ok: true }> => {
    return proxyActionHandlers.reorderProxyRoutes({ userId: context.userId, gate: gateOrThrow, run: async () => {
    const [{ ProxyIdSchema }, { getProxyDatabase }, { createUserProxyRepository }] = await Promise.all([
      import("@/lib/proxy-operations"), import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"),
    ]);
    await createUserProxyRepository(await getProxyDatabase()).reorder(data.ids.map((id) => ProxyIdSchema.parse(id)));
      return { ok: true };
    } });
  });

export const testProxyValidation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(64), videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).optional() }).parse(input))
  .handler(async ({ data, context }) => {
    return proxyActionHandlers.testProxyValidation({ userId: context.userId, gate: gateOrThrow, run: async () => {
    const [{ ProxyIdSchema }, { getProxyDatabase }, { createUserProxyRepository }, { createDatabaseRunStore }, { validateProxyRoute }] = await Promise.all([
      import("@/lib/proxy-operations"), import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"),
      import("@/lib/proxy-run-service.server"), import("@/lib/proxy-validator.server"),
    ]);
    const database = await getProxyDatabase();
    const repository = createUserProxyRepository(database);
    const id = ProxyIdSchema.parse(data.id);
    const route = (await repository.list()).find((item) => item.id === id);
      return createDatabaseRunStore(database, repository).start(route === undefined ? [] : [route], (url, signal) => validateProxyRoute(url, { videoId: data.videoId, signal }), 1);
    } });
  });

const runIdSchema = z.string().uuid();

export const cancelProxyValidationRun = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ runId: runIdSchema }).parse(input))
  .handler(async ({ data, context }): Promise<{ readonly ok: true }> => {
    return proxyActionHandlers.cancelProxyValidationRun({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const [{ getProxyDatabase }, { createUserProxyRepository }, { createDatabaseRunStore }] = await Promise.all([
        import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"), import("@/lib/proxy-run-service.server"),
      ]);
      const database = await getProxyDatabase();
      await createDatabaseRunStore(database, createUserProxyRepository(database)).cancel(data.runId);
      return { ok: true };
    } });
  });

export const resumeProxyValidationRun = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ runId: runIdSchema }).parse(input))
  .handler(async ({ data, context }) => {
    return proxyActionHandlers.resumeProxyValidationRun({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const [{ getProxyDatabase }, { createUserProxyRepository }, { createDatabaseRunStore }, { validateProxyRoute }] = await Promise.all([
        import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"), import("@/lib/proxy-run-service.server"), import("@/lib/proxy-validator.server"),
      ]);
      const database = await getProxyDatabase();
      const progress = await createDatabaseRunStore(database, createUserProxyRepository(database))
        .resume(data.runId, (url, signal) => validateProxyRoute(url, { signal }));
      if (progress === undefined) throw new ProxyActionError("not_resumable", "Run is not resumable.");
      return progress;
    } });
  });

export const startProxyValidationRun = runAllProxyValidations;

export const getProxyValidationRun = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ runId: runIdSchema }).parse(input))
  .handler(async ({ data, context }) => {
    return proxyActionHandlers.getProxyValidationRun({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const [{ getProxyDatabase }, { createUserProxyRepository }, { createDatabaseRunStore }] = await Promise.all([
        import("@/lib/user-proxy-repository-db.server"), import("@/lib/user-proxy-repository.server"), import("@/lib/proxy-run-service.server"),
      ]);
      const database = await getProxyDatabase();
      const run = await createDatabaseRunStore(database, createUserProxyRepository(database)).get(data.runId);
      if (run === undefined) throw new ProxyActionError("not_found", "Run was not found.");
      return run;
    } });
  });

export const listProxyHistoryPage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(parseProxyHistoryQuery)
  .handler(async ({ data, context }): Promise<ProxyHistoryPage> => {
    return proxyActionHandlers.listProxyHistoryPage({ userId: context.userId, gate: gateOrThrow, run: async () => {
      const { getProxyDatabase } = await import("@/lib/user-proxy-repository-db.server");
      const { proxyHistoryPage } = await import("@/lib/user-proxy-repository.server");
      return proxyHistoryPage(await getProxyDatabase(), data);
    } });
  });
