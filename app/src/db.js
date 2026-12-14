import pg from 'pg';
import { cfg } from './config.js';

// numeric volta como string por padrao; queremos numero
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// date volta como 'YYYY-MM-DD' (sem virar Date no fuso errado)
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 10 });

/** Executa fn dentro de uma transacao. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
