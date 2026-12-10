// Forge SQL helpers: migrations, a thin query wrapper, and the shared audit log.
//
// Forge SQL (TiDB, MySQL dialect): one statement per call, no foreign keys.
// migrationRunner remembers which named migrations already ran on this installation,
// so ensureSchema() is safe to call on every invocation; we cache the promise per
// warm function instance so it only hits the API once.
//
// `sql` and `migrationRunner` come from '@forge/sql' and are injected for testability.

export const AUDIT_TABLE = `CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  actor VARCHAR(128) NOT NULL,
  action VARCHAR(64) NOT NULL,
  target VARCHAR(255) NULL,
  detail JSON NULL,
  INDEX idx_audit_at (at),
  INDEX idx_audit_target (target)
)`;

/**
 * @param {{ sql, migrationRunner, migrations: Array<{name: string, ddl: string}> }} deps
 * Migrations are append-only: never edit a released one, add a new name instead.
 */
export function createDb({ sql, migrationRunner, migrations }) {
  const all = [{ name: 'v000_audit_log', ddl: AUDIT_TABLE }, ...migrations];
  let ready = null;

  function ensureSchema() {
    if (!ready) {
      let runner = migrationRunner;
      for (const m of all) runner = runner.enqueue(m.name, m.ddl);
      ready = runner.run().catch((e) => {
        ready = null; // let the next call retry
        throw e;
      });
    }
    return ready;
  }

  /** SELECT → rows array. Use ? placeholders; never interpolate user input. */
  async function rows(text, ...params) {
    await ensureSchema();
    const res = await sql.prepare(text).bindParams(...params).execute();
    return res.rows;
  }

  /** INSERT/UPDATE/DELETE → { affectedRows, insertId } */
  async function exec(text, ...params) {
    await ensureSchema();
    const res = await sql.prepare(text).bindParams(...params).execute();
    return res.rows;
  }

  const MAX_DETAIL = 4000;
  const audit = {
    /** detail must never contain secrets or PII values (App 3 passes token names only). */
    async record({ actor, action, target = null, detail = null }) {
      let json = detail == null ? null : JSON.stringify(detail);
      if (json && json.length > MAX_DETAIL) json = JSON.stringify({ truncated: true, preview: json.slice(0, 500) });
      return exec(
        'INSERT INTO audit_log (actor, action, target, detail) VALUES (?, ?, ?, ?)',
        String(actor ?? 'unknown'),
        String(action),
        target,
        json,
      );
    },
    async list({ target = null, limit = 50 } = {}) {
      const n = Math.max(1, Math.min(500, Number(limit) || 50));
      const list = target
        ? await rows(`SELECT * FROM audit_log WHERE target = ? ORDER BY at DESC LIMIT ${n}`, target)
        : await rows(`SELECT * FROM audit_log ORDER BY at DESC LIMIT ${n}`);
      return list.map((r) => ({ ...r, detail: typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail }));
    },
  };

  return { ensureSchema, rows, exec, audit };
}
