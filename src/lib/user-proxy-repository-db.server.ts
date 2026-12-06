import type { Pool, PoolClient, QueryResultRow } from "pg";

export type ProxyQueryResult<Row> = { readonly rows: readonly Row[] };

export interface ProxyQueryExecutor {
  query<Row extends QueryResultRow = QueryResultRow>(text: string, params?: readonly unknown[]): Promise<ProxyQueryResult<Row>>;
}

export interface ProxyDatabase extends ProxyQueryExecutor {
  transaction<Result>(run: (transaction: ProxyQueryExecutor) => Promise<Result>): Promise<Result>;
}

type PgliteDatabase = Awaited<ReturnType<typeof import("@/lib/db")["getPglite"]>>;

function pgliteAdapter(database: PgliteDatabase): ProxyDatabase {
  return {
    query: async <Row extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => {
      const result = await database.query<Row>(text, [...params]);
      return { rows: result.rows };
    },
    transaction: (run) =>
      database.transaction(async (transaction) =>
        run({
          query: async <Row extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => {
            const result = await transaction.query<Row>(text, [...params]);
            return { rows: result.rows };
          },
        }),
      ),
  };
}

const poolGlobal = globalThis as typeof globalThis & { __veloProxyPool__?: Pool };

function poolExecutor(client: PoolClient): ProxyQueryExecutor {
  return {
    query: async <Row extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => {
      const result = await client.query<Row>(text, [...params]);
      return { rows: result.rows };
    },
  };
}

async function neonDatabase(databaseUrl: string): Promise<ProxyDatabase> {
  if (poolGlobal.__veloProxyPool__ === undefined) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: databaseUrl });
    // Neither Better Auth nor Kysely attaches an `error` listener to a pool
    // handed to them, and an idle client dropped by the provider emits one.
    // Unhandled, that is a process-level crash for what the pool would
    // otherwise replace on the next checkout — same guard as src/lib/db.ts.
    pool.on("error", (err) => {
      console.error("[proxy-db] idle client error", err);
    });
    poolGlobal.__veloProxyPool__ = pool;
  }
  const pool = poolGlobal.__veloProxyPool__;
  return {
    query: async <Row extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => {
      const result = await pool.query<Row>(text, [...params]);
      return { rows: result.rows };
    },
    transaction: async (run) => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await run(poolExecutor(client));
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

// One ProxyDatabase per process: the route-list cache in
// user-proxy-repository.server is keyed on this object's identity, and a fresh
// adapter per call would never hit it.
const dbGlobal = globalThis as typeof globalThis & { __veloProxyDb__?: Promise<ProxyDatabase> };

export function getProxyDatabase(): Promise<ProxyDatabase> {
  dbGlobal.__veloProxyDb__ ??= (async () => {
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (databaseUrl) return neonDatabase(databaseUrl);
    const { getPglite } = await import("@/lib/db");
    return pgliteAdapter(await getPglite());
  })().catch((err) => {
    dbGlobal.__veloProxyDb__ = undefined;
    throw err;
  });
  return dbGlobal.__veloProxyDb__;
}
