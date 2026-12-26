import { createHash, randomUUID } from "node:crypto";
import { ProxyActionError, type ProxyHistoryQuery } from "./proxy-action-contracts.ts";
import { z } from "zod";
import {
  ByteCountSchema,
  EpochMillisecondsSchema,
  MillisecondsSchema,
  PrioritySchema,
  ProxyIdSchema,
  SAFE_ERROR_CODES,
  VALIDATION_STAGES,
  isEvidenceStale,
  type ProxyId,
  type SafeErrorCode,
  type SafeProxyView,
  type StageEvidence,
  type ValidationStage,
  type ProxyProtocol,
} from "./proxy-operations.ts";
import type { ProxyDatabase, ProxyQueryExecutor } from "./user-proxy-repository-db.server.ts";
import {
  decryptSecret,
  encryptSecret,
  fingerprintSecret,
  ProxySecretDecryptError,
  ProxyVaultKeyError,
} from "./vault-crypto.ts";

const LOCK_ID = 8_613_024;
const StoredRowSchema = z.object({
  id: ProxyIdSchema,
  url_encrypted: z.string().min(1),
  protocol: z.enum(["http", "socks5"]),
  credential_fingerprint: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  priority: PrioritySchema,
  enabled: z.boolean(),
  eligible: z.boolean(),
  verdict: z.enum(["unknown", "checking", "healthy", "degraded", "blocked", "unreachable", "unsafe_tls", "misconfigured"]),
  last_checked_at: z.coerce.date().nullable(),
});
type StoredRow = z.infer<typeof StoredRowSchema>;

const ProxyInputSchema = z.string().url().transform((value, context) => {
  const url = new URL(value);
  if (!["http:", "https:", "socks5:"].includes(url.protocol)) {
    context.addIssue({ code: "custom", message: "Unsupported proxy protocol" });
    return z.NEVER;
  }
  return url.toString();
});

export type AddProxyResult =
  | { readonly kind: "added"; readonly id: ProxyId }
  | { readonly kind: "duplicate"; readonly id: ProxyId };
export type ProxyHistory = {
  readonly id: string;
  readonly proxyId: string | null;
  readonly routeRef: string;
  readonly maskedLabel: string;
  readonly eventType: "added" | "updated" | "enabled" | "disabled" | "reordered" | "validated" | "deleted";
  readonly verdict: string | null;
  readonly errorCode: string | null;
  readonly protocol: ProxyProtocol;
  readonly createdAt: number;
};
export type ProxyVerdictInput = { readonly ok: boolean; readonly exitIp: string | null };

export class ProxyReorderError extends Error {
  readonly code = "invalid_proxy_reorder";

  constructor(message: string) {
    super(message);
    this.name = "ProxyReorderError";
  }
}

export interface UserProxyRepository {
  add(normalizedUrl: string): Promise<AddProxyResult>;
  list(): Promise<readonly SafeProxyView[]>;
  withSecret<Result>(id: ProxyId, consume: (url: string) => Promise<Result>): Promise<Result | null>;
  /** An enabled but unreadable route returns null. A disabled or removed one is skipped. */
  withSecretForValidation<Result>(
    id: ProxyId, consume: (url: string) => Promise<Result>, onVersion?: (version: string) => void,
  ): Promise<Result | null | undefined>;
  delete(id: ProxyId): Promise<void>;
  reorder(ids: readonly ProxyId[]): Promise<void>;
  setEnabled(id: ProxyId, enabled: boolean): Promise<void>;
  rememberVerdict(id: ProxyId, verdict: ProxyVerdictInput): Promise<void>;
  backfillLegacyFingerprints(): Promise<void>;
  /** Drop the TTL'd `list()` snapshot — mutators already call this internally. */
  invalidateListCache(): void;
  history(): Promise<readonly ProxyHistory[]>;
  clearHistory(): Promise<void>;
}

function protocolOf(url: string): ProxyProtocol {
  return new URL(url).protocol === "socks5:" ? "socks5" : "http";
}

function maskedLabel(protocol: ProxyProtocol, fingerprint: string, url: string): string {
  const port = new URL(url).port || (new URL(url).protocol === "https:" ? "443" : "80");
  return `${protocol.toUpperCase()} ${fingerprint.slice(0, 8)} ••••:${port}`;
}

function fallbackRef(id: string): string {
  return createHash("sha256").update(id, "utf8").digest("hex");
}

/**
 * The audit label a row contributes to history events. Configuration
 * operations (enable/disable, verdicts, delete) must not depend on the
 * credential being readable: after a vault-key rotation a list() already
 * downgrades the row to `misconfigured`, and exactly those rows still need
 * to be disabled — so the decrypt failing yields the same fallback label
 * list() shows instead of failing the whole write.
 */
function tryProxyLabel(
  row: { protocol: ProxyProtocol; url_encrypted: string; credential_fingerprint?: string | null },
  rowId: string,
): string {
  const storedRef = row.credential_fingerprint ?? null;
  const fallback = `${row.protocol.toUpperCase()} ${(storedRef ?? fallbackRef(rowId)).slice(0, 8)} ••••:0`;
  try {
    const decrypted = decryptSecret(row.url_encrypted);
    const ref = storedRef ?? fingerprintSecret(decrypted.plaintext);
    return maskedLabel(row.protocol, ref, decrypted.plaintext);
  } catch (error) {
    if (isProxyConfigurationError(error)) return fallback;
    throw error;
  }
}

async function lease(transaction: ProxyQueryExecutor): Promise<void> {
  await transaction.query("select pg_advisory_xact_lock($1)", [LOCK_ID]);
}

/**
 * Identifies what a check tested: the stored credential and the last time the
 * route was switched on or off. Health and priority writes don't change it.
 */
export const proxyConfigVersion = `md5(url_encrypted) || ':' || coalesce((
  select e.id from velo_proxy_event e
  where e.proxy_id=velo_proxy.id and e.event_type in ('enabled','disabled')
  order by e.created_at desc, e.id desc limit 1), '')`;

export async function insertEvent(
  transaction: ProxyQueryExecutor,
  input: { readonly proxyId: ProxyId | null; readonly ref: string; readonly label: string; readonly type: ProxyHistory["eventType"]; readonly verdict?: string; readonly code?: string },
): Promise<void> {
  await transaction.query(
    "insert into velo_proxy_event (id,proxy_id,route_ref,masked_label,event_type,verdict,error_code) values ($1,$2,$3,$4,$5,$6,$7)",
    [randomUUID(), input.proxyId, input.ref, input.label, input.type, input.verdict ?? null, input.code ?? null],
  );
}

function parseRows(rows: readonly unknown[]): readonly StoredRow[] {
  return z.array(StoredRowSchema).parse(rows);
}

function isProxyConfigurationError(error: unknown): boolean {
  return error instanceof ProxySecretDecryptError || error instanceof ProxyVaultKeyError;
}

const EvidenceQuerySchema = z.object({
  result_id: z.string(),
  proxy_id: z.string(),
  stage: z.string(),
  outcome: z.string(),
  code: z.string().nullable(),
  http_status: z.number().int().nullable(),
  duration_ms: z.number().int().nullable(),
  bytes_read: z.number().int().nullable(),
});

function stageEvidence(row: z.infer<typeof EvidenceQuerySchema>): StageEvidence | null {
  if (!(VALIDATION_STAGES as readonly string[]).includes(row.stage)) return null;
  const stage = row.stage as ValidationStage;
  const durationParsed = row.duration_ms === null ? null : MillisecondsSchema.safeParse(row.duration_ms);
  if (durationParsed && !durationParsed.success) return null;
  const bytesParsed = row.bytes_read === null ? null : ByteCountSchema.safeParse(row.bytes_read);
  if (bytesParsed && !bytesParsed.success) return null;
  const httpStatus = row.http_status;
  if (httpStatus !== null && (httpStatus < 100 || httpStatus > 599)) return null;
  const durationMs = durationParsed?.success ? durationParsed.data : null;
  const bytesRead = bytesParsed?.success ? bytesParsed.data : null;
  if (row.outcome === "passed" || row.outcome === "skipped") {
    if (row.code !== null) return null;
    return { stage, outcome: row.outcome, durationMs, code: null, httpStatus, bytesRead };
  }
  if (row.outcome !== "failed" || row.code === null) return null;
  if (!(SAFE_ERROR_CODES as readonly string[]).includes(row.code)) return null;
  return { stage, outcome: "failed", durationMs, code: row.code as SafeErrorCode, httpStatus, bytesRead };
}

/** Latest validation result's stages for each proxy. No secrets, no exit address. */
async function latestEvidence(
  database: ProxyDatabase,
  ids: readonly string[],
): Promise<Map<string, StageEvidence[]>> {
  const grouped = new Map<string, StageEvidence[]>();
  if (ids.length === 0) return grouped;
  // Pick the last completed check per route before reading stages. A new
  // check with no stages supersedes older evidence, including on timestamp ties.
  const result = await database.query(
    `select r.id as result_id, routes.proxy_id, e.stage, e.outcome, e.code, e.http_status, e.duration_ms, e.bytes_read
     from unnest($1::text[]) as routes(proxy_id)
     cross join lateral (
       select id from velo_proxy_validation_result
       where proxy_id = routes.proxy_id and completed_at is not null
       order by completed_at desc, id desc limit 1
     ) r
     join velo_proxy_validation_evidence e on e.result_id = r.id
     order by routes.proxy_id, array_position($2::text[], e.stage)`,
    [ids, VALIDATION_STAGES],
  );
  for (const raw of result.rows) {
    const parsed = EvidenceQuerySchema.safeParse(raw);
    if (!parsed.success) continue;
    const row = parsed.data;
    const item = stageEvidence(row);
    if (!item) continue;
    const list = grouped.get(row.proxy_id) ?? [];
    list.push(item);
    grouped.set(row.proxy_id, list);
  }
  return grouped;
}

export async function proxyHistoryPage(database: ProxyDatabase, query: ProxyHistoryQuery) {
  const { cursor, limit } = query;
  // JS Dates truncate microseconds. Recover the exact timestamp in SQL, using
  // the wire milliseconds only to reject a stale or mismatched cursor.
  let anchor: string | null = null;
  if (cursor) {
    const { rows } = await database.query<{ exact_time: string }>(
      `select created_at::text as exact_time from velo_proxy_event
       where id=$1 and date_trunc('milliseconds',created_at)=to_timestamp($2::double precision/1000)`,
      [cursor.id, cursor.createdAt],
    );
    if (!rows.length) throw new ProxyActionError("invalid_cursor", "History cursor is stale.");
    anchor = rows[0].exact_time;
  }
  const { rows } = await database.query<{
    id: string; proxy_id: string | null; route_ref: string; masked_label: string;
    event_type: ProxyHistory["eventType"]; verdict: string | null; error_code: string | null; created_at: Date;
  }>(
    `select id,proxy_id,route_ref,masked_label,event_type,verdict,error_code,created_at from velo_proxy_event
     where ($1::text is null or verdict=$1)
       and ($2::text is null or masked_label like $2)
       and ($3::double precision is null or created_at>=to_timestamp($3/1000))
       and ($4::double precision is null or created_at<to_timestamp(($4+1)/1000))
       and ($5::timestamptz is null or (created_at,id)<($5::timestamptz,$6::text))
       and ($7::text is null or event_type=$7)
     order by created_at desc,id desc limit $8`,
    [query.status ?? null, query.protocol ? query.protocol.toUpperCase() + " %" : null,
      query.from ?? null, query.to ?? null, anchor, cursor?.id ?? null, query.event ?? null, limit + 1],
  );
  const items: ProxyHistory[] = rows.slice(0, limit).map((row) => ({
    id: row.id, proxyId: row.proxy_id, routeRef: row.route_ref, maskedLabel: row.masked_label,
    eventType: row.event_type, verdict: row.verdict, errorCode: row.error_code,
    protocol: row.masked_label.startsWith("SOCKS5 ") ? "socks5" : "http", createdAt: row.created_at.getTime(),
  }));
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null };
}

/**
 * `list()` output, keyed on the (process-shared) ProxyDatabase. Route rows only
 * change through this module's mutators or the run store's verdict write, both
 * of which invalidate — so a 30s snapshot is safe, and it removes the
 * advisory-lock backfill transaction + full-table decrypt every proxiedFetch
 * used to pay. Keyed on `database` so test fixtures (a fresh fake/PGlite per
 * case) never share entries.
 */
const LIST_TTL_MS = 30_000;
const listCache = new WeakMap<ProxyDatabase, { at: number; rows: readonly SafeProxyView[] }>();

const listGeneration = new WeakMap<ProxyDatabase, number>();

export function invalidateProxyListCache(database: ProxyDatabase): void {
  listGeneration.set(database, (listGeneration.get(database) ?? 0) + 1);
  listCache.delete(database);
}

export function createUserProxyRepository(database: ProxyDatabase): UserProxyRepository {
  const backfillLegacyFingerprints = async (): Promise<void> => {
    await database.transaction(async (transaction) => {
      await lease(transaction);
      const result = await transaction.query("select * from velo_proxy order by created_at,id");
      const legacy = parseRows(result.rows);
      const claimed = new Set<string>();
      const prepared: Array<{ readonly row: StoredRow; readonly plaintext: string; readonly fingerprint: string; readonly previous: boolean; readonly winner: boolean }> = [];
      for (const row of legacy) {
        try {
          const decrypted = decryptSecret(row.url_encrypted);
          const fingerprint = fingerprintSecret(decrypted.plaintext);
          const winner = !claimed.has(fingerprint);
          if (winner) claimed.add(fingerprint);
          prepared.push({ row, plaintext: decrypted.plaintext, fingerprint, previous: decrypted.key === "previous", winner });
        } catch (error) {
          if (!isProxyConfigurationError(error)) throw error;
          // A missing/unstable vault key is temporary operator state. The safe
          // list view already masks and withholds the row while it cannot be
          // decrypted, but writing enabled=false here would strand the route
          // after the key is restored.
        }
      }
      const changes = prepared.some(({ row, fingerprint, previous, winner }) => previous || !winner || row.credential_fingerprint !== fingerprint);
      if (!changes) return;
      for (const item of prepared) await transaction.query("update velo_proxy set credential_fingerprint=null where id=$1", [item.row.id]);
      for (const item of prepared) {
        if (item.winner) {
          if (item.previous) await transaction.query("update velo_proxy set url_encrypted=$1,credential_fingerprint=$2 where id=$3", [encryptSecret(item.plaintext), item.fingerprint, item.row.id]);
          else await transaction.query("update velo_proxy set credential_fingerprint=$1 where id=$2", [item.fingerprint, item.row.id]);
        } else {
          await transaction.query("update velo_proxy set enabled=false,eligible=false,verdict='misconfigured',last_error_code='credential_missing' where id=$1", [item.row.id]);
          await insertEvent(transaction, { proxyId: item.row.id, ref: item.fingerprint, label: maskedLabel(item.row.protocol, item.fingerprint, item.plaintext), type: "disabled", verdict: "misconfigured", code: "credential_missing" });
        }
      }
    });
  };

  const list = async (): Promise<readonly SafeProxyView[]> => {
    const generation = listGeneration.get(database);
    const cached = listCache.get(database);
    if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.rows;
    await backfillLegacyFingerprints();
    const result = await database.query("select * from velo_proxy order by priority,id");
    const stored = parseRows(result.rows);
    const evidenceByProxy = await latestEvidence(database, stored.map((row) => row.id));
    const clock = { now: () => EpochMillisecondsSchema.parse(Date.now()) };
    const rows = stored.map((row) => {
      const evidence = evidenceByProxy.get(row.id) ?? [];
      const lastCheckedAt = row.last_checked_at === null ? null : EpochMillisecondsSchema.parse(row.last_checked_at.getTime());
      const stale = isEvidenceStale(lastCheckedAt, clock);
      try {
        const decrypted = decryptSecret(row.url_encrypted);
        const ref = row.credential_fingerprint ?? fingerprintSecret(decrypted.plaintext);
        return {
          id: row.id, routeRef: ref, maskedLabel: maskedLabel(row.protocol, ref, decrypted.plaintext), protocol: row.protocol,
          priority: row.priority, enabled: row.enabled, eligible: row.eligible, verdict: row.verdict,
          stale, lastCheckedAt, evidence,
        } satisfies SafeProxyView;
      } catch (error) {
        if (!isProxyConfigurationError(error)) throw error;
        const ref = fallbackRef(row.id);
        return { id: row.id, routeRef: ref, maskedLabel: `${row.protocol.toUpperCase()} ${ref.slice(0, 8)} ••••:0`, protocol: row.protocol, priority: row.priority, enabled: false, eligible: false, verdict: "misconfigured", stale, lastCheckedAt, evidence } satisfies SafeProxyView;
      }
    });
    if (listGeneration.get(database) === generation) listCache.set(database, { at: Date.now(), rows });
    return rows;
  };

  return {
    add: async (input) => {
      const normalized = ProxyInputSchema.parse(input);
      const result: AddProxyResult = await database.transaction(async (transaction) => {
        await lease(transaction);
        const fingerprint = fingerprintSecret(normalized);
        const duplicate = await transaction.query<{ id: string }>("select id from velo_proxy where credential_fingerprint=$1", [fingerprint]);
        const duplicateId = duplicate.rows[0]?.id;
        if (duplicateId !== undefined) return { kind: "duplicate", id: ProxyIdSchema.parse(duplicateId) };
        const id = ProxyIdSchema.parse(randomUUID());
        const protocol = protocolOf(normalized);
        const priorityRows = await transaction.query<{ priority: number }>("select coalesce(max(priority),0)+1 as priority from velo_proxy");
        const priority = PrioritySchema.parse(priorityRows.rows[0]?.priority);
        await transaction.query("insert into velo_proxy (id,url_encrypted,protocol,credential_fingerprint,priority) values ($1,$2,$3,$4,$5)", [id, encryptSecret(normalized), protocol, fingerprint, priority]);
        await insertEvent(transaction, { proxyId: id, ref: fingerprint, label: maskedLabel(protocol, fingerprint, normalized), type: "added" });
        return { kind: "added", id };
      });
      invalidateProxyListCache(database);
      return result;
    },
    list,
    withSecret: async (id, consume) => {
      // No fingerprint backfill here: a lease id only exists because a list()
      // already ran it, and this query never consults fingerprints — skipping
      // it keeps a proxied fetch to one row read.
      const result = await database.query<{ url_encrypted: string }>("select url_encrypted from velo_proxy where id=$1 and enabled and eligible", [id]);
      const stored = result.rows[0]?.url_encrypted;
      if (stored === undefined) return null;
      let plaintext: string;
      try { plaintext = decryptSecret(stored).plaintext; } catch (error) { if (isProxyConfigurationError(error)) return null; throw error; }
      return consume(plaintext);
    },
    withSecretForValidation: async (id, consume, onVersion) => {
      const { rows: [row] } = await database.query<{ url_encrypted: string; version: string }>(
        `select url_encrypted, ${proxyConfigVersion} as version from velo_proxy where id=$1 and enabled`, [id],
      );
      if (!row) return undefined;
      onVersion?.(row.version);
      const stored = row.url_encrypted;
      let plaintext: string;
      try { plaintext = decryptSecret(stored).plaintext; } catch (error) { if (isProxyConfigurationError(error)) return null; throw error; }
      return consume(plaintext);
    },
    delete: async (id) => {
      await database.transaction(async (transaction) => {
      await lease(transaction);
      const found = await transaction.query<{ credential_fingerprint: string | null; protocol: ProxyProtocol; url_encrypted: string }>("select credential_fingerprint,protocol,url_encrypted from velo_proxy where id=$1", [id]);
      const row = found.rows[0];
      if (row === undefined) return;
      const label = tryProxyLabel(row, id);
      const ref = row.credential_fingerprint ?? fallbackRef(id);
      await insertEvent(transaction, { proxyId: id, ref, label, type: "deleted" });
      await transaction.query("delete from velo_proxy where id=$1", [id]);
      });
      invalidateProxyListCache(database);
    },
    reorder: async (ids) => {
      await database.transaction(async (transaction) => {
      await lease(transaction);
      const { rows } = await transaction.query<{ id: string; priority: number }>("select id,priority from velo_proxy");
      if (rows.length !== ids.length || new Set(ids).size !== ids.length) throw new ProxyReorderError("Reorder must contain every proxy exactly once.");
      const current = new Set(rows.map((row) => row.id));
      if (ids.some((id) => !current.has(id))) throw new ProxyReorderError("Reorder contains an unknown proxy.");
      // Reserve temporary slots disjoint from both old and final positions.
      // Sparse priorities, even INT_MAX, cannot collide or overflow.
      const occupied = new Set(rows.map((row) => row.priority));
      let slot = ids.length;
      const temporary = ids.map(() => {
        do { slot++; } while (occupied.has(slot));
        return slot;
      });
      await transaction.query(
        "update velo_proxy p set priority=t.pos from unnest($1::text[], $2::integer[]) t(id,pos) where p.id=t.id",
        [ids, temporary],
      );
      for (const [index, id] of ids.entries()) await transaction.query("update velo_proxy set priority=$1 where id=$2", [index + 1, id]);
      });
      invalidateProxyListCache(database);
    },
    setEnabled: async (id, enabled) => {
      await database.transaction(async (transaction) => {
      await lease(transaction);
      const found = await transaction.query<{ credential_fingerprint: string; protocol: ProxyProtocol; url_encrypted: string }>("select credential_fingerprint,protocol,url_encrypted from velo_proxy where id=$1", [id]);
      const row = found.rows[0];
      if (row === undefined) return;
      await transaction.query("update velo_proxy set enabled=$1 where id=$2", [enabled, id]);
      await insertEvent(transaction, { proxyId: id, ref: row.credential_fingerprint, label: tryProxyLabel(row, id), type: enabled ? "enabled" : "disabled" });
      });
      invalidateProxyListCache(database);
    },
    rememberVerdict: async (id, verdict) => {
      await database.transaction(async (transaction) => {
      await lease(transaction);
      const next = verdict.ok ? "healthy" : "unreachable";
      await transaction.query("update velo_proxy set verdict=$1,last_checked_at=now(),hard_failures=case when $2 then 0 else hard_failures+1 end,full_passes=case when $2 then full_passes+1 else 0 end,eligible=case when $2 then eligible else hard_failures+1<2 end,last_error_code=case when $2 then null else 'connect_failed' end where id=$3", [next, verdict.ok, id]);
      const found = await transaction.query<{ credential_fingerprint: string; protocol: ProxyProtocol; url_encrypted: string }>("select credential_fingerprint,protocol,url_encrypted from velo_proxy where id=$1", [id]);
      const row = found.rows[0];
      if (row !== undefined) {
        const label = tryProxyLabel(row, id);
        if (verdict.ok) {
          await insertEvent(transaction, { proxyId: id, ref: row.credential_fingerprint, label, type: "validated", verdict: next });
        } else {
          await insertEvent(transaction, { proxyId: id, ref: row.credential_fingerprint, label, type: "validated", verdict: next, code: "connect_failed" });
        }
      }
      });
      invalidateProxyListCache(database);
    },
    backfillLegacyFingerprints: async () => {
      await backfillLegacyFingerprints();
      invalidateProxyListCache(database);
    },
    invalidateListCache: () => invalidateProxyListCache(database),
    history: async () => (await proxyHistoryPage(database, { limit: 200 })).items,
    clearHistory: async () => {
      await database.transaction(async (transaction) => {
        await lease(transaction);
        // Keep only the cancellation keys until normal retention expires. An
        // acknowledged cancellation must still fence a late start after clear.
        await transaction.query("delete from velo_proxy_validation_run where not cancel_requested");
        await transaction.query(`delete from velo_proxy_validation_result
          where run_id in (select id from velo_proxy_validation_run where cancel_requested)`);
        await transaction.query(`update velo_proxy_validation_run
          set route_ids='{}',next_cursor=0,total_count=0,completed_count=0,failed_count=0
          where cancel_requested`);
        await transaction.query("delete from velo_proxy_event where event_type='validated'");
      });
      invalidateProxyListCache(database);
    },
  };
}
