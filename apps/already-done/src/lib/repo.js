// All Forge SQL access for Already Done. `db` comes from shared/db.js (createDb).

const parse = (v) => {
  if (v == null) return null;
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

/** JS date-ish → 'YYYY-MM-DD HH:MM:SS' (UTC) for DATETIME columns, or null. */
export function sqlDate(d) {
  if (!d) return null;
  const t = new Date(d);
  return Number.isFinite(t.getTime()) ? t.toISOString().slice(0, 19).replace('T', ' ') : null;
}

const toMatch = (r) => ({
  matchId: Number(r.id),
  runId: Number(r.run_id),
  type: r.target_type,
  id: r.target_id,
  key: r.target_key,
  url: r.target_url,
  title: r.title,
  authorAccountId: r.author_account_id,
  authorName: r.author_name,
  teamId: r.team_id,
  teamName: r.team_name,
  teamUrl: r.team_url,
  verdict: r.verdict,
  score: Number(r.score),
  reason: r.reason,
  updatedAt: r.target_updated_at,
  stale: Boolean(Number(r.is_stale)),
  rank: Number(r.rank_no),
  extra: parse(r.extra) ?? {},
});

export function createRepo(db) {
  return {
    async createRun({ sourceType, sourceId, sourceTitle, requestedBy = null, candidates = null, notes = null, status = 'scored' }) {
      if (String(sourceId).length > 64) throw new Error(`source id too long for match_runs.source_id: ${String(sourceId).slice(0, 20)}…`);
      const res = await db.exec(
        'INSERT INTO match_runs (source_type, source_id, source_title, requested_by, status, candidates, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
        sourceType,
        String(sourceId),
        String(sourceTitle).slice(0, 512),
        requestedBy,
        status,
        candidates ? JSON.stringify(candidates) : null,
        notes ? JSON.stringify(notes) : null,
      );
      return Number(res.insertId);
    },

    async saveMatches(runId, matches) {
      for (const [i, m] of matches.entries()) {
        await db.exec(
          `INSERT INTO matches (run_id, target_type, target_id, target_key, target_url, title, author_account_id, author_name,
             team_id, team_name, team_url, verdict, score, reason, target_updated_at, is_stale, rank_no, extra)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          runId,
          m.type,
          String(m.id),
          m.key ?? null,
          m.url ?? null,
          String(m.title).slice(0, 512),
          m.authorAccountId ?? null,
          m.authorName ?? null,
          m.teamId ?? null,
          m.teamName ?? null,
          m.teamUrl ?? null,
          m.verdict,
          Math.max(0, Math.min(100, Math.round(m.score))),
          String(m.reason ?? '').slice(0, 280),
          sqlDate(m.reviewedAt ?? m.updatedAt),
          m.stale ? 1 : 0,
          i + 1,
          JSON.stringify(m.extra ?? {}),
        );
      }
    },

    async latestRun(sourceType, sourceId) {
      const rows = await db.rows(
        'SELECT * FROM match_runs WHERE source_type = ? AND source_id = ? ORDER BY id DESC LIMIT 1',
        sourceType,
        String(sourceId),
      );
      const r = rows[0];
      return r ? { ...r, id: Number(r.id), enriched: Boolean(Number(r.enriched)), notes: parse(r.notes) ?? {} } : null;
    },

    async matchesForRun(runId) {
      return (await db.rows('SELECT * FROM matches WHERE run_id = ? ORDER BY rank_no', runId)).map(toMatch);
    },

    async getMatch(matchId) {
      const rows = await db.rows(
        `SELECT m.*, r.source_type, r.source_id, r.source_title FROM matches m
         JOIN match_runs r ON r.id = m.run_id WHERE m.id = ?`,
        matchId,
      );
      const r = rows[0];
      return r ? { ...toMatch(r), source: { type: r.source_type, id: r.source_id, title: r.source_title } } : null;
    },

    async saveEnrichment(m) {
      await db.exec(
        'UPDATE matches SET author_account_id = ?, author_name = ?, team_name = ?, team_url = ?, extra = ? WHERE id = ?',
        m.authorAccountId ?? null,
        m.authorName ?? null,
        m.teamName ?? null,
        m.teamUrl ?? null,
        JSON.stringify(m.extra ?? {}),
        m.matchId,
      );
    },

    async markEnriched(runId, notes) {
      await db.exec('UPDATE match_runs SET enriched = TRUE, notes = ? WHERE id = ?', JSON.stringify(notes), runId);
    },

    /** Targets someone marked "Not the same" for this source → Set('page:123', 'issue:456'). */
    async rejectedTargets(sourceType, sourceId) {
      const rows = await db.rows(
        `SELECT DISTINCT m.target_type, m.target_id FROM feedback f
         JOIN matches m ON m.id = f.match_id JOIN match_runs r ON r.id = m.run_id
         WHERE f.action = 'not_same' AND r.source_type = ? AND r.source_id = ?`,
        sourceType,
        String(sourceId),
      );
      return new Set(rows.map((r) => `${r.target_type}:${r.target_id}`));
    },

    /** Actions already taken on targets of this source → Map('page:123' → Set('reuse', ...)). */
    async actionsForSource(sourceType, sourceId) {
      const rows = await db.rows(
        `SELECT m.target_type, m.target_id, f.action FROM feedback f
         JOIN matches m ON m.id = f.match_id JOIN match_runs r ON r.id = m.run_id
         WHERE r.source_type = ? AND r.source_id = ?`,
        sourceType,
        String(sourceId),
      );
      const map = new Map();
      for (const r of rows) {
        const k = `${r.target_type}:${r.target_id}`;
        if (!map.has(k)) map.set(k, new Set());
        map.get(k).add(r.action);
      }
      return map;
    },

    async addFeedback({ matchId, accountId, action, hoursSaved = 0 }) {
      await db.exec(
        'INSERT INTO feedback (match_id, account_id, action, hours_saved) VALUES (?, ?, ?, ?)',
        matchId,
        accountId,
        action,
        hoursSaved,
      );
    },
  };
}
