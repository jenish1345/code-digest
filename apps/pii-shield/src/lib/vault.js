// Token ↔ value vault in Forge KVS.
//   vault:<scope>:<TYPE_n>   → the real value, via kvs.setSecret (encrypted, not queryable)
//   rev:<scope>:<hmac>       → "[TYPE_n]" so the same value always gets the same token in a ticket
//   ctr:<scope>              → { TYPE: n } counters
//   idx:<scope>              → [{ token, type }] token names only (never values)
// <scope> is the Jira issue id. The HMAC uses a per-installation secret salt, so the reverse
// index can't be used to guess values. `kvs` and `hmac` are injected for testing.

export function normalize(type, value) {
  const v = String(value).trim();
  if (['CARD', 'IBAN', 'PHONE', 'SSN', 'ACCOUNT', 'SORT_CODE', 'MRN'].includes(type)) return v.replace(/[\s().+-]/g, '').toUpperCase();
  return v.replace(/\s+/g, ' ').toLowerCase();
}

// `alloc` (optional) hands out token numbers atomically, e.g. from a SQL table with unique keys, so two
// scans of the same ticket running at once can never give two different values the same token.
//   alloc.allocate(scope, type, rev, floor) → { token: '[TYPE_n]', created } with n > floor
//   alloc.list(scope)                → [{ token, type }]
export function createVault({ kvs, hmac, alloc = null }) {
  async function tokenFor(scope, type, value) {
    const rev = hmac(`${type}|${normalize(type, value)}`).slice(0, 40);
    const revKey = `rev:${scope}:${rev}`;
    const existing = await kvs.get(revKey);
    if (existing) return existing;
    if (alloc) {
      // Tickets masked before atomic numbering kept their counters in KVS: continue after them.
      const legacy = ((await kvs.get(`ctr:${scope}`)) ?? {})[type] ?? 0;
      const { token } = await alloc.allocate(scope, type, rev, legacy);
      const name = token.replace(/^\[|\]$/g, '');
      // Same rev ⇒ same value, so writing it again from a concurrent scan is harmless.
      await kvs.setSecret(`vault:${scope}:${name}`, String(value));
      await kvs.set(revKey, token);
      return token;
    }
    const ctrKey = `ctr:${scope}`;
    const counters = (await kvs.get(ctrKey)) ?? {};
    const n = (counters[type] ?? 0) + 1;
    counters[type] = n;
    const name = `${type}_${n}`;
    const token = `[${name}]`;
    await kvs.setSecret(`vault:${scope}:${name}`, String(value));
    await kvs.set(ctrKey, counters);
    await kvs.set(revKey, token);
    const idx = (await kvs.get(`idx:${scope}`)) ?? [];
    idx.push({ token, type });
    await kvs.set(`idx:${scope}`, idx);
    return token;
  }

  /** token list for a ticket (names and types only). */
  async function index(scope) {
    if (alloc) {
      const legacy = (await kvs.get(`idx:${scope}`)) ?? [];
      const fresh = await alloc.list(scope);
      const seen = new Set(legacy.map((t) => t.token));
      return [...legacy, ...fresh.filter((t) => !seen.has(t.token))];
    }
    return (await kvs.get(`idx:${scope}`)) ?? [];
  }

  /** Real values for the given tokens. Callers MUST check permission and audit first. */
  async function reveal(scope, tokens) {
    const out = {};
    for (const token of tokens) {
      const name = token.replace(/^\[|\]$/g, '');
      if (!/^[A-Z_]+_\d+$/.test(name)) continue;
      const v = await kvs.getSecret(`vault:${scope}:${name}`);
      if (v != null) out[`[${name}]`] = v;
    }
    return out;
  }

  return { tokenFor, index, reveal };
}

/** Ephemeral tokens for text that isn't tied to a ticket (nothing stored, can't be restored). */
export function localTokens() {
  const seen = new Map();
  const n = {};
  return async (type, value) => {
    const key = `${type}|${normalize(type, value)}`;
    if (!seen.has(key)) seen.set(key, `[${type}_${(n[type] = (n[type] ?? 0) + 1)}]`);
    return seen.get(key);
  };
}

/** Replace tokens in text with revealed values. */
export function restore(text, values) {
  return String(text).replace(/\[[A-Z_]+_\d+\]/g, (t) => values[t] ?? t);
}
