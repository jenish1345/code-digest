// Confluence access for a user, with a safe fallback.
//
// Observed on 8 Dec 2026: from a Jira issue panel, `asUser().requestConfluence` search returned
// no pages while the same search as the app returned them. So:
//   1. search as the user (preferred: Confluence applies the user's permissions itself)
//   2. if that yields nothing or fails, search as the app, then keep only pages Confluence's
//      permission check says THIS user can read. Pages the user can't open never reach the UI.
// Page bodies follow the same rule.

const jsonResponse = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

export function createConfluenceAccess({ asUser, asApp, accountId, log = () => {} }) {
  const readable = new Map();

  async function userCanRead(pageId) {
    if (!accountId) return false;
    if (!readable.has(pageId)) {
      readable.set(
        pageId,
        (async () => {
          const res = await asApp(`/wiki/rest/api/content/${pageId}/permission/check`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ subject: { type: 'user', identifier: accountId }, operation: 'read' }),
          });
          if (!res.ok) return false;
          return Boolean((await res.json()).hasPermission);
        })().catch(() => false),
      );
    }
    return readable.get(pageId);
  }

  return async function confluence(path, init) {
    const isSearch = path.startsWith('/wiki/rest/api/search');
    const pageMatch = path.match(/^\/wiki\/api\/v2\/pages\/(\d+)/);

    let userRes;
    try {
      userRes = await asUser(path, init);
    } catch (e) {
      log(`[confluence] user request failed: ${e.message}`);
    }

    if (isSearch) {
      const userBody = userRes?.ok ? await userRes.json().catch(() => null) : null;
      if (userBody?.results?.length) return jsonResponse(userBody);
      const appRes = await asApp(path, init);
      if (!appRes.ok) return userRes ?? appRes;
      const appBody = await appRes.json();
      const results = [];
      for (const r of appBody.results ?? []) {
        if (r.content?.id && (await userCanRead(String(r.content.id)))) results.push(r);
      }
      log(`[confluence] user search empty; app search ${appBody.results?.length ?? 0} → ${results.length} readable by user`);
      return jsonResponse({ ...appBody, results, size: results.length });
    }

    if (pageMatch && !userRes?.ok) {
      if (!(await userCanRead(pageMatch[1]))) return userRes ?? jsonResponse({ message: 'Not permitted' }, 403);
      return asApp(path, init);
    }
    return userRes;
  };
}
