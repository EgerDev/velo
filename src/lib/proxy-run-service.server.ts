import { randomUUID } from "node:crypto";
import { ProxyActionError } from "./proxy-action-contracts.ts";
import type { Classification, ProxyId, SafeErrorCode, SafeProxyView, StageEvidence } from "./proxy-operations.ts";
import type { ProxyDatabase } from "./user-proxy-repository-db.server.ts";
import { insertEvent, proxyConfigVersion, type UserProxyRepository } from "./user-proxy-repository.server.ts";
import type { ProxyValidation } from "./proxy-validator.server.ts";

export type RunRecord = { readonly proxyId: ProxyId; readonly routeRef: string; readonly maskedLabel: string; readonly classification: Classification; readonly errorCode: SafeErrorCode | null; readonly evidence: readonly StageEvidence[] };
export interface ProxyRunStore {
  secret<Result>(id: ProxyId, use: (url: string) => Promise<Result>): Promise<Result | null | undefined>;
  commit(record: RunRecord, runId: string): Promise<void | false>;
  finish(runId: string, status: "completed" | "partial" | "failed"): Promise<void>;
  cancelled?(runId: string): Promise<boolean>;
}
export type RunProgress = { readonly runId: string; readonly total: number; readonly completed: number; readonly failed: number; readonly nextCursor: number; readonly done: boolean };
type Validate = (url: string, signal?: AbortSignal) => Promise<ProxyValidation>;
const BATCH_SIZE = 8;
const activeRunControllers = new Map<string, Set<AbortController>>();

export function abortProxyValidationRun(runId: string): void {
  for (const controller of activeRunControllers.get(runId) ?? []) controller.abort();
}

export async function runAllProxyChecks(
  runId: string, routes: readonly SafeProxyView[], store: ProxyRunStore,
  validate: Validate, concurrency: number,
): Promise<RunProgress> {
  const cap = Math.max(1, Math.min(2, Math.floor(concurrency)));
  const records: RunRecord[] = [];
  let wasCancelled = false;
  let skipped = 0;
  try {
    if (await store.cancelled?.(runId)) wasCancelled = true;
    const batch = wasCancelled ? [] : routes.slice(0, BATCH_SIZE);
    for (let start = 0; start < batch.length; start += cap) {
      if (start > 0 && await store.cancelled?.(runId)) {
        wasCancelled = true;
        break;
      }
      const controller = new AbortController(); let polling = false;
      controller.signal.addEventListener("abort", () => { wasCancelled = true; }, { once: true });
      const activeControllers = activeRunControllers.get(runId) ?? new Set<AbortController>();
      activeControllers.add(controller); activeRunControllers.set(runId, activeControllers);
      const cancellationPoll = store.cancelled === undefined ? undefined : setInterval(() => {
        if (polling || controller.signal.aborted) return;
        polling = true;
        void store.cancelled?.(runId).then((cancelled) => {
          if (cancelled) { wasCancelled = true; controller.abort(); }
        }).catch(() => {
          // A transient poll failure can retry. The database still fences every write.
        }).finally(() => { polling = false; });
      }, 250);
      let completed: (RunRecord | undefined)[];
      try {
        completed = await Promise.all(batch.slice(start, start + cap).map(async (route): Promise<RunRecord | undefined> => {
          if (!route.enabled) return undefined;
          const validation = await store.secret(route.id, (url) => validate(url, controller.signal));
          // An unavailable route is not evidence of a bad credential, even
          // if it is re-enabled before the other checks in this wave complete.
          if (validation === undefined) return undefined;
          const safe = validation ?? { classification: { attribution: "configuration", verdict: "misconfigured" } as const, errorCode: "credential_undecryptable" as const, evidence: [] };
          return { proxyId: route.id, routeRef: route.routeRef, maskedLabel: route.maskedLabel, ...safe };
        }));
      } finally {
        if (cancellationPoll !== undefined) clearInterval(cancellationPoll);
        activeControllers.delete(controller);
        if (activeControllers.size === 0) activeRunControllers.delete(runId);
      }
      if (wasCancelled) break;
      for (const record of completed) {
        if (!record) {
          skipped++;
          continue;
        }
        if (await store.commit(record, runId) === false) {
          wasCancelled = true;
          break;
        }
        records.push(record);
      }
      if (wasCancelled) break;
    }
    const failed = records.filter((record) => record?.classification.verdict !== "healthy").length;
    if (!wasCancelled) await store.finish(runId, failed > 0 ? "partial" : "completed");
    const nextCursor = records.length + skipped;
    return { runId, total: routes.length, completed: records.length, failed, nextCursor, done: nextCursor >= routes.length };
  } catch (error: unknown) {
    await store.finish(runId, "failed");
    throw error;
  }
}

type RunRow = {
  readonly status: string;
  readonly total_count: number;
  readonly completed_count: number;
  readonly failed_count: number;
  readonly next_cursor: number;
  readonly cancel_requested: boolean;
  readonly finalized: boolean;
};
type RunView = RunProgress & { readonly status: string; readonly cancelRequested: boolean };

export function createDatabaseRunStore(database: ProxyDatabase, repository: UserProxyRepository) {
  // Use the same fence for committing results, finishing, and detecting loss of ownership.
  const ownsLease = "id=$1 and lease_token=$2 and lease_expires_at>clock_timestamp() and status='running' and not cancel_requested";

  async function get(runId: string): Promise<RunView | undefined> {
    const { rows: [row] } = await database.query<RunRow>(`
      select case when status='running' and (lease_expires_at is null or lease_expires_at<=clock_timestamp())
        then 'partial' else status end as status, total_count,completed_count,failed_count,next_cursor,cancel_requested,
        completed_at is not null as finalized
      from velo_proxy_validation_run where id=$1`, [runId]);
    if (row === undefined) return undefined;
    return {
      runId, status: row.status, cancelRequested: row.cancel_requested,
      total: row.total_count, completed: row.completed_count, failed: row.failed_count,
      nextCursor: row.next_cursor,
      done: row.finalized && row.status !== "cancelled" && row.next_cursor >= row.total_count,
    };
  }

  async function progress(runId: string): Promise<RunProgress> {
    const view = await get(runId);
    if (view === undefined) throw new ProxyActionError("not_found", "Run was not found.");
    const { total, completed, failed, nextCursor, done } = view;
    return { runId, total, completed, failed, nextCursor, done };
  }

  async function execute(
    runId: string, token: string, routeIds: readonly string[], routes: readonly SafeProxyView[],
    validate: Validate, concurrency: number,
  ): Promise<RunProgress> {
    const { rows: previous } = await database.query<{ proxy_id: string | null; route_ref: string }>(
      "select proxy_id,route_ref from velo_proxy_validation_result where run_id=$1", [runId],
    );
    const recordedIds = new Set(previous.map((row) => row.proxy_id));
    const recordedRefs = new Set(previous.map((row) => row.route_ref));
    const routeById = new Map<string, SafeProxyView>(routes.map((route) => [route.id, route]));
    // Rebuild the remaining work from the saved snapshot and committed results.
    // Older workers could advance the cursor past a route without recording it.
    const pending = routeIds.map((id) => {
      const route = routeById.get(id);
      return route?.enabled && !recordedIds.has(id) && !recordedRefs.has(route.routeRef) ? route : undefined;
    });
    const firstPending = pending.findIndex((route) => route !== undefined);
    const start = firstPending === -1 ? routeIds.length : firstPending;
    const batchEnd = Math.min(start + BATCH_SIZE, routeIds.length);
    const batch = pending.slice(start, batchEnd).filter((route) => route !== undefined);
    const positions = new Map(routeIds.map((id, index) => [id, index + 1]));
    const lease = [runId, token] as const;
    const versions = new Map<ProxyId, string>();
    const observedAt = new Map<ProxyId, string>();
    await runAllProxyChecks(runId, batch, {
      secret: async (id, use) => {
        const result = await repository.withSecretForValidation(id, use, (version) => versions.set(id, version));
        // A wave commits only when its slowest route is done, so note when this one was seen.
        const { rows: [clock] } = await database.query<{ at: string }>("select clock_timestamp()::text as at");
        observedAt.set(id, clock.at);
        return result;
      },
      commit: async (record) => {
        const accepted = await database.transaction(async (transaction) => {
          // Lock the run before writing any dependent rows. Cancellation and lease
          // takeover serialize with this transaction on the same run row.
          // Only finish marks the last slot done so an interrupted finish can resume.
          const claimed = await transaction.query(`
            update velo_proxy_validation_run set next_cursor=least($3,total_count-1),lease_expires_at=clock_timestamp()+interval '120 seconds'
            where ${ownsLease} returning id`, [...lease, positions.get(record.proxyId)]);
          if (claimed.rows.length === 0) return false;
          // A disable/re-enable cycle can leave enabled=true while the old
          // verdict is still in flight. Only commit against the row we checked.
          // Lock first: a separate read then sees any toggle we waited behind.
          await transaction.query("select id from velo_proxy where id=$1 for update", [record.proxyId]);
          const current = await transaction.query(
            `select id from velo_proxy where id=$1 and enabled and ${proxyConfigVersion}=$2`,
            [record.proxyId, versions.get(record.proxyId)],
          );
          if (current.rows.length === 0) return true;

          const id = randomUUID();
          const verdict = record.classification.verdict ?? "unknown";
          const checkedAt = observedAt.get(record.proxyId);
          const inserted = await transaction.query(`
            insert into velo_proxy_validation_result (id,run_id,proxy_id,route_ref,masked_label,verdict,error_code,completed_at)
            values ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz) on conflict (run_id,route_ref) do nothing returning id`,
          [id, runId, record.proxyId, record.routeRef, record.maskedLabel, verdict, record.errorCode, checkedAt]);
          if (inserted.rows.length === 0) return true;
          await insertEvent(transaction, {
            proxyId: record.proxyId, ref: record.routeRef, label: record.maskedLabel,
            type: "validated", verdict, code: record.errorCode ?? undefined,
          });
          for (const item of record.evidence) {
            await transaction.query("insert into velo_proxy_validation_evidence (id,result_id,stage,outcome,code,http_status,duration_ms,bytes_read) values ($1,$2,$3,$4,$5,$6,$7,$8)", [randomUUID(), id, item.stage, item.outcome, item.code, item.httpStatus, item.durationMs, item.bytesRead]);
          }
          // A newer check of this route keeps its health. This run still records its own result.
          await transaction.query("update velo_proxy set verdict=$1,last_checked_at=$4::timestamptz,last_evidence_at=$4::timestamptz,last_error_code=$2,hard_failures=case when $1 = 'misconfigured' then 0 when $1 in ('blocked','unreachable','unsafe_tls') then hard_failures+1 when $1 in ('healthy','degraded') then 0 else hard_failures end,full_passes=case when $1='healthy' then full_passes+1 else 0 end,eligible=case when $1 = 'misconfigured' then false when $1 in ('blocked','unreachable','unsafe_tls') then hard_failures+1<2 when $1='healthy' and full_passes+1>=2 then true else eligible end where id=$3 and (last_checked_at is null or last_checked_at<=$4::timestamptz)", [verdict, record.errorCode, record.proxyId, checkedAt]);
          await transaction.query("update velo_proxy_validation_run set completed_count=completed_count+1,failed_count=failed_count+$2 where id=$1", [runId, verdict === "healthy" ? 0 : 1]);
          return true;
        });
        if (!accepted) return false;
        repository.invalidateListCache();
      },
      finish: async (_id, status) => {
        if (status === "failed") {
          await database.query(`
            update velo_proxy_validation_run set status='failed',lease_token=null,lease_expires_at=null
            where ${ownsLease}`, lease);
          return;
        }
        await database.query(`
          update velo_proxy_validation_run set next_cursor=$3,
            status=case when $3>=total_count and failed_count=0 and completed_count=total_count then 'completed' else 'partial' end,
            completed_at=case when $3>=total_count then now() else null end,lease_token=null,lease_expires_at=null
          where ${ownsLease}`, [...lease, batchEnd]);
      },
      cancelled: async () => {
        const result = await database.query(`select id from velo_proxy_validation_run where ${ownsLease}`, lease);
        return result.rows.length === 0;
      },
    }, validate, concurrency);
    return progress(runId);
  }

  return {
    get,
    start: async (routes: readonly SafeProxyView[], validate: Validate, concurrency: number, requestedId?: string) => {
      const runId = requestedId ?? randomUUID();
      const token = randomUUID();
      const ordered = routes.filter((route) => route.enabled).sort((left, right) => left.priority - right.priority || left.id.localeCompare(right.id));
      const routeIds = ordered.map((route) => route.id);
      const created = await database.transaction(async (transaction) => {
        await transaction.query("delete from velo_proxy_validation_run where completed_at<now()-interval '30 days'");
        await transaction.query("delete from velo_proxy_event where created_at<now()-interval '180 days'");
        return transaction.query(`
          insert into velo_proxy_validation_run (id,status,route_ids,total_count,lease_token,lease_expires_at)
          values ($1,'running',$2,$3,$4,clock_timestamp()+interval '120 seconds')
          on conflict (id) do nothing returning id`, [runId, routeIds, routeIds.length, token]);
      });
      return created.rows.length === 0 ? progress(runId) : execute(runId, token, routeIds, ordered, validate, concurrency);
    },
    resume: async (runId: string, validate: Validate) => {
      const token = randomUUID();
      const { rows: [snapshot] } = await database.query<{ route_ids: string[] }>(`
        update velo_proxy_validation_run set status='running',lease_token=$2,lease_expires_at=clock_timestamp()+interval '120 seconds'
        where id=$1 and not cancel_requested and completed_at is null
          and status in ('pending','running','partial','failed')
          and (lease_expires_at is null or lease_expires_at<=clock_timestamp())
        returning route_ids`, [runId, token]);
      if (snapshot === undefined) return undefined;
      repository.invalidateListCache();
      return execute(runId, token, snapshot.route_ids, await repository.list(), validate, 2);
    },
    cancel: async (runId: string) => {
      // Cancel can arrive before the start request. Reserve that idempotency
      // key so the late request cannot launch work after acknowledgement.
      await database.query(`
        insert into velo_proxy_validation_run as r (id,status,cancel_requested,completed_at)
        values ($1,'cancelled',true,now())
        on conflict (id) do update set cancel_requested=true,status='cancelled',completed_at=now(),lease_token=null,lease_expires_at=null
        where r.status in ('pending','running','partial','failed') and not r.cancel_requested and r.completed_at is null`, [runId]);
      abortProxyValidationRun(runId);
    },
  };
}
