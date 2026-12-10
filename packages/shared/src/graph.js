// Teamwork Graph client.
//
// Why a wrapper: the Teamwork Graph API fails in ways a plain `res.ok` check misses:
//  - a bad operation name returns HTTP 200 with `errors` and no data
//  - a rate-limited query or a missing scope can return an EMPTY list instead of an error
//  - curated queries return at most 25 rows per page; `hasNextPage` can be true on a short page
// So: success = data present AND no errors; retry with backoff on rate limits/5xx;
// optionally retry once on "suspiciously empty" results; always return `notes` so callers
// (and Rovo agents) can say "results may be incomplete".
//
// The Forge call itself is injected (`request`) so this file has no Forge imports and can be
// unit-tested with plain Node. In app code:
//   createGraphClient({ request: (q, v, op) => api.asUser().requestTeamworkGraph(q, v, op) })
// From UI Kit frontends, pass the bridge's requestTeamworkGraph instead (it returns {data, errors}).

// Operation names must look like `company_operation` (company >= 3 chars, operation >= 4).
export const OPERATION_NAME = /^[A-Za-z][A-Za-z0-9]{2,}_[A-Za-z][A-Za-z0-9]{3,}$/;

const RETRYABLE_CODE = /RATE_LIMIT|TOO_MANY|THROTTL|TIMEOUT|UNAVAILABLE|INTERNAL_SERVER/i;
// Seen live: DataFetchingException "Permission checks are temporarily unavailable. Please retry after a short delay."
const RETRYABLE_MESSAGE = /temporarily unavailable|retry after|try again/i;

export class GraphError extends Error {
  constructor(message, { status = 0, errors = [], operationName } = {}) {
    super(message);
    this.name = 'GraphError';
    this.status = status;
    this.errors = errors;
    this.operationName = operationName;
  }
}

function errorCode(e) {
  const ext = e?.extensions ?? {};
  return String(ext.errorType ?? ext.classification ?? ext.code ?? e?.message ?? '');
}

// Accepts either a fetch-style Response (backend @forge/api) or a {data, errors} object (bridge).
async function readResponse(res) {
  if (res && typeof res.json === 'function') {
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status ?? 0, body };
  }
  return { status: 200, body: res ?? null };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createGraphClient({
  request,
  sleep = defaultSleep,
  maxRetries = 4,
  baseDelayMs = 400,
  log = () => {},
} = {}) {
  if (typeof request !== 'function') throw new Error('createGraphClient needs a request function');
  const delay = (attempt) => baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 100);

  /**
   * Run one named GraphQL operation.
   * @param {string} query            must contain `query <operationName>`
   * @param {object} variables
   * @param {string} operationName    e.g. 'alreadydone_teamMembers'
   * @param {{ isEmpty?: (data) => boolean }} opts  isEmpty → retry once, then add a note
   * @returns {Promise<{ data: object, notes: string[] }>}
   */
  async function query(queryText, variables = {}, operationName, { isEmpty } = {}) {
    if (!OPERATION_NAME.test(operationName ?? '')) {
      throw new GraphError(
        `Operation name "${operationName}" must look like company_operation (3+ and 4+ letters).`,
        { operationName },
      );
    }
    if (!new RegExp(`\\b(query|mutation)\\s+${operationName}\\b`).test(queryText)) {
      throw new GraphError(`Query text must declare "query ${operationName}".`, { operationName });
    }

    const notes = [];
    let emptyRetried = false;
    for (let attempt = 0; ; attempt++) {
      let status = 0;
      let body = null;
      let thrown = null;
      try {
        ({ status, body } = await readResponse(await request(queryText, variables, operationName)));
      } catch (e) {
        thrown = e;
      }
      const errors = Array.isArray(body?.errors) ? body.errors : [];
      const data = body?.data ?? null;

      if (!thrown && status < 400 && data && errors.length === 0) {
        if (isEmpty && isEmpty(data)) {
          if (!emptyRetried && attempt < maxRetries) {
            emptyRetried = true;
            log(`[graph] ${operationName}: empty result, retrying once`);
            await sleep(delay(attempt));
            continue;
          }
          notes.push(
            `${operationName} returned no rows. Results may be incomplete (rate limit or a scope the admin has not granted).`,
          );
        }
        return { data, notes };
      }

      const retryable =
        Boolean(thrown) ||
        status === 429 ||
        status >= 500 ||
        errors.some((e) => RETRYABLE_CODE.test(errorCode(e)) || RETRYABLE_MESSAGE.test(e?.message ?? ''));
      if (retryable && attempt < maxRetries) {
        log(`[graph] ${operationName}: attempt ${attempt + 1} failed (status ${status}), backing off`);
        await sleep(delay(attempt));
        continue;
      }
      const why = thrown
        ? thrown.message
        : errors.length
          ? errors.map((e) => `${errorCode(e)}: ${e.message ?? ''}`.trim()).join('; ')
          : `HTTP ${status} with no data`;
      throw new GraphError(`${operationName} failed: ${why}`, { status, errors, operationName });
    }
  }

  /**
   * Follow a Relay-style connection until hasNextPage is false (or maxPages).
   * The query must accept `$after: String` (and usually `$first: Int`, max 25).
   * getConnection(data) → { edges:[{node}] | nodes:[], pageInfo:{ hasNextPage, endCursor } }
   */
  async function paginate(queryText, variables, operationName, { getConnection, maxPages = 8 }) {
    const items = [];
    const notes = [];
    let after = null;
    for (let page = 0; page < maxPages; page++) {
      const res = await query(queryText, { first: 25, ...variables, after }, operationName);
      notes.push(...res.notes);
      const conn = getConnection(res.data) ?? {};
      const pageItems = conn.nodes ?? (conn.edges ?? []).map((e) => e?.node);
      items.push(...pageItems.filter(Boolean));
      const info = conn.pageInfo ?? {};
      if (!info.hasNextPage || !info.endCursor) return { items, notes };
      after = info.endCursor;
    }
    notes.push(`${operationName}: stopped after ${maxPages} pages; there may be more results.`);
    return { items, notes };
  }

  return { query, paginate };
}
