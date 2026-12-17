// One UI for three modules: the Jira issue panel, the Confluence byline item and
// (Day 3) the savings dashboard. useProductContext().moduleKey says which one we're in.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
  Heading,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const VERDICT = {
  same_goal: { label: 'Same goal', appearance: 'success' },
  partial: { label: 'Partly done', appearance: 'inprogress' },
  related: { label: 'Related', appearance: 'default' },
};

const cardBase = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.raised',
};
const card = xcss({ ...cardBase, borderColor: 'color.border' });
const sameGoalCard = xcss({ ...cardBase, borderColor: 'color.border.success' });

function MatchCard({ m, onAction, busy, refreshUi }) {
  const v = VERDICT[m.verdict] ?? VERDICT.related;
  const reused = m.done.includes('reuse');
  const asked = m.done.includes('ask_author');
  const who = m.isMe ? 'you' : m.authorName ?? 'unknown author';
  return (
    <Box xcss={m.verdict === 'same_goal' ? sameGoalCard : card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={v.appearance} isBold={m.verdict === 'same_goal'}>
            {v.label}
          </Lozenge>
          <Text weight="bold">{m.score}% match</Text>
          {m.stale && <Lozenge appearance="moved">Stale{m.lastDate ? ` · ${m.lastDate}` : ''}</Lozenge>}
          {reused && <Lozenge appearance="success">Reused</Lozenge>}
          {m.teamRelation === 'other' && <Lozenge appearance="new">Done by another team</Lozenge>}
          {m.teamRelation === 'yours' && <Lozenge>Your team</Lozenge>}
        </Inline>
        <Text>
          Already done: <Link href={m.url} openNewTab>{m.title}</Link> by <Strong>{who}</Strong>
          {m.teamName ? (
            <>
              {' '}(
              {m.teamUrl ? <Link href={m.teamUrl} openNewTab>{m.teamName}</Link> : m.teamName})
            </>
          ) : null}
        </Text>
        <Text size="small" color="color.text.subtle">
          {m.reason}
        </Text>
        {m.prCount > 0 && (
          <Text size="small">
            {m.prCount} linked pull request{m.prCount > 1 ? 's' : ''}
            {m.prs[0]?.url ? (
              <>
                {': '}
                <Link href={m.prs[0].url} openNewTab>{m.prs[0].title ?? 'open'}</Link>
              </>
            ) : null}
          </Text>
        )}
        <ButtonGroup label="Match actions">
          <Button appearance="primary" isDisabled={busy || reused} onClick={() => onAction('reuse', m)}>
            {reused ? 'Reused' : 'Reuse'}
          </Button>
          <Button isDisabled={busy || asked || !m.authorAccountId} onClick={() => onAction('askAuthor', m)}>
            {asked ? 'Asked' : 'Ask author'}
          </Button>
          <Button appearance="subtle" isDisabled={busy} onClick={() => onAction('notSame', m)}>
            Not the same
          </Button>
        </ButtonGroup>
        {m.stale && m.type === 'page' && !m.done.includes('refresh') && (
          <Button appearance="warning" spacing="compact" isDisabled={busy} onClick={() => refreshUi.open(m)}>
            Refresh, don't redo
          </Button>
        )}
        {m.done.includes('refresh') && <Lozenge appearance="success">Refreshed</Lozenge>}
        {refreshUi.state?.matchId === m.matchId && <RefreshPanel ui={refreshUi} />}
      </Stack>
    </Box>
  );
}

function RefreshPanel({ ui }) {
  const st = ui.state;
  if (!st.draft) {
    return (
      <Stack space="space.100">
        <Text size="small">What has changed since this was written? (optional)</Text>
        <Textfield
          name="whatChanged"
          placeholder="e.g. new vendor is EU-based, finance now uses Coupa"
          onChange={(e) => ui.setWhatChanged(e.target.value)}
        />
        <ButtonGroup label="Refresh actions">
          <Button appearance="primary" isDisabled={st.busy} onClick={ui.draft}>
            {st.busy ? 'Drafting… (about 15-30 s)' : 'Draft only what changed'}
          </Button>
          <Button appearance="subtle" onClick={ui.close}>Cancel</Button>
        </ButtonGroup>
      </Stack>
    );
  }
  return (
    <Stack space="space.100">
      <Text weight="bold">Draft: {st.draft.title}</Text>
      {st.draft.preview.split('\n').map((line, i) => (
        <Text key={i} size="small">{line || ' '}</Text>
      ))}
      <ButtonGroup label="Publish refresh">
        <Button appearance="primary" isDisabled={st.busy} onClick={ui.publish}>
          {st.busy ? 'Publishing…' : 'Publish as new page + credit author'}
        </Button>
        <Button appearance="subtle" isDisabled={st.busy} onClick={ui.close}>Discard</Button>
      </ButtonGroup>
    </Stack>
  );
}

function Diagnostics({ view }) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setRes(await invoke('graphCheck').catch((e) => ({ errors: [e.message], notes: [] })));
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      {view?.terms?.length > 0 && <Text size="small">Searched for: {view.terms.join(', ')}</Text>}
      {view?.diagnostics?.map((d) => (
        <Text key={d} size="small" color="color.text.warning">
          {d}
        </Text>
      ))}
      {view?.candidates?.map((c) => (
        <Text key={`${c.type}${c.title}`} size="small" color="color.text.subtle">
          {c.score}% · {c.verdict} · {c.type === 'page' ? 'Page' : 'Issue'}: {c.title}
        </Text>
      ))}
      <Button appearance="subtle" spacing="compact" onClick={run} isDisabled={busy}>
        {busy ? 'Checking…' : 'Connection check'}
      </Button>
      {res?.echo && <Text size="small">✓ Teamwork Graph: {res.echo}</Text>}
      {res?.notes?.map((n) => <Text key={n} size="small">✓ {n}</Text>)}
      {res?.errors?.map((e) => <Text key={e} size="small" color="color.text.danger">✗ {e}</Text>)}
    </Stack>
  );
}

function MatchesView() {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);
  const [showDiag, setShowDiag] = useState(false);
  const [refresh, setRefresh] = useState(null);

  const refreshUi = {
    state: refresh,
    open: (m) => setRefresh({ matchId: m.matchId, whatChanged: '', draft: null, busy: false }),
    close: () => setRefresh(null),
    setWhatChanged: (v) => setRefresh((r) => ({ ...r, whatChanged: v })),
    draft: async () => {
      setRefresh((r) => ({ ...r, busy: true }));
      const req = await invoke('draftRefresh', { matchId: refresh.matchId, whatChanged: refresh.whatChanged }).catch((e) => ({ ok: false, message: e.message }));
      if (!req.ok) {
        setFlash(req);
        setRefresh((r) => ({ ...r, busy: false }));
        return;
      }
      // Drafting runs in the background (it can take longer than a UI call may); poll until ready.
      for (let i = 0; i < 45; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const st = await invoke('refreshStatus', { draftId: req.draftId }).catch(() => null);
        if (st?.ok && st.status === 'draft') {
          setRefresh((r) => ({ ...r, busy: false, draft: st }));
          return;
        }
        if (st?.ok && st.status === 'failed') {
          setFlash({ ok: false, message: `Drafting failed: ${st.error}` });
          setRefresh((r) => ({ ...r, busy: false }));
          return;
        }
      }
      setFlash({ ok: false, message: 'Drafting is taking unusually long. Try again in a minute.' });
      setRefresh((r) => ({ ...r, busy: false }));
    },
    publish: async () => {
      setRefresh((r) => ({ ...r, busy: true }));
      const res = await invoke('publishRefresh', { draftId: refresh.draft.draftId }).catch((e) => ({ ok: false, message: e.message }));
      setFlash(res);
      setRefresh(null);
      if (res.ok) await load(false);
    },
  };

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      setView(await invoke('getMatches', { refresh }));
    } catch (e) {
      setView({ error: e.message, matches: [], notes: [] });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  const onAction = async (action, m) => {
    setBusy(true);
    setFlash(null);
    const res = await invoke(action, { matchId: m.matchId }).catch((e) => ({ ok: false, message: e.message }));
    setFlash(res);
    setBusy(false);
    if (res.ok) await load(false);
  };

  if (loading && !view) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Searching" />
        <Text>Checking whether this was already done…</Text>
      </Inline>
    );
  }

  return (
    <Stack space="space.150">
      {view?.error && (
        <SectionMessage appearance="error" title="Couldn't check for prior work">
          <Text>{view.error}</Text>
        </SectionMessage>
      )}
      {flash && (
        <SectionMessage appearance={flash.ok ? 'success' : 'error'}>
          <Text>{flash.message}</Text>
          {flash.url && <Link href={flash.url} openNewTab>Open the refresh page</Link>}
        </SectionMessage>
      )}
      {!view?.error && view?.matches?.length === 0 && (
        <SectionMessage appearance="information" title="Nothing like this has been done yet">
          <Text>Searched {view.searched} items across Jira and Confluence. Go ahead — this looks new.</Text>
        </SectionMessage>
      )}
      {view?.matches?.map((m) => (
        <MatchCard key={m.matchId} m={m} onAction={onAction} busy={busy} refreshUi={refreshUi} />
      ))}
      {view?.notes?.length > 0 && (
        <SectionMessage appearance="warning" title="Results may be incomplete">
          {view.notes.slice(0, 4).map((n) => (
            <Text key={n} size="small">{n}</Text>
          ))}
        </SectionMessage>
      )}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text size="small" color="color.text.subtlest">
          {view?.searched ?? 0} items searched · {view?.usedLlm ? 'scored by Forge LLM' : 'keyword scoring'} · Teamwork Graph for people & teams
        </Text>
        <Button appearance="subtle" spacing="compact" isDisabled={loading || busy} onClick={() => load(true)}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </Button>
        <Button appearance="subtle" spacing="compact" onClick={() => setShowDiag(!showDiag)}>
          {showDiag ? 'Hide diagnostics' : 'Diagnostics'}
        </Button>
      </Inline>
      {showDiag && <Diagnostics view={view} />}
    </Stack>
  );
}

const tile = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
  backgroundColor: 'elevation.surface.raised',
  minWidth: '150px',
});

function Stat({ label, value, hint }) {
  return (
    <Box xcss={tile}>
      <Stack space="space.050">
        <Text size="small" color="color.text.subtle">{label}</Text>
        <Heading size="large">{String(value)}</Heading>
        {hint && <Text size="small" color="color.text.subtlest">{hint}</Text>}
      </Stack>
    </Box>
  );
}

const ACTION_LABEL = { reuse: 'Reused', refresh: 'Refreshed', ask_author: 'Asked author', not_same: 'Marked not the same' };

function Dashboard() {
  const [d, setD] = useState(null);
  useEffect(() => {
    invoke('getDashboard').then(setD).catch((e) => setD({ ok: false, message: e.message }));
  }, []);
  if (!d) return <Spinner size="medium" label="Loading savings" />;
  if (!d.ok) return <SectionMessage appearance="error"><Text>{d.message}</Text></SectionMessage>;
  return (
    <Stack space="space.300">
      <Stack space="space.050">
        <Heading size="large">Work not redone</Heading>
        <Text color="color.text.subtle">
          Every time someone reuses or refreshes existing work instead of starting over. Hours use {d.hoursPerReuse} h per full reuse
          (half for "partly done", a quarter for "related").
        </Text>
      </Stack>
      <Inline space="space.200" shouldWrap>
        <Stat label="Hours saved" value={d.hoursSaved} hint="estimated" />
        <Stat label="Reuses" value={d.reuses} />
        <Stat label="Refreshes" value={d.refreshes} hint="stale work updated, not redone" />
        <Stat label="Authors asked" value={d.asks} />
        <Stat label="Items checked" value={d.itemsChecked} hint={`${d.matchesShown} matches shown`} />
      </Inline>
      <Stack space="space.100">
        <Heading size="medium">Most-reused people</Heading>
        {d.topAuthors.length === 0 && <Text>No reuses yet. Open "Already done?" on an issue or page and press Reuse.</Text>}
        {d.topAuthors.map((a, i) => (
          <Text key={a.name}>
            {i + 1}. <Strong>{a.name}</Strong>{a.team ? ` (${a.team})` : ''}: {a.reuses} reuse{a.reuses === 1 ? '' : 's'}, {a.hours} h saved for others
          </Text>
        ))}
      </Stack>
      <Stack space="space.100">
        <Heading size="medium">Recent activity</Heading>
        {d.recent.length === 0 && <Text>Nothing yet.</Text>}
        {d.recent.map((x, i) => (
          <Text key={i} size="small">
            {x.at} · {ACTION_LABEL[x.action] ?? x.action}: {x.url ? <Link href={x.url} openNewTab>{x.title}</Link> : x.title}
            {x.author ? ` by ${x.author}` : ''} for "{x.sourceTitle}"{x.hours ? ` · ${x.hours} h` : ''}
          </Text>
        ))}
      </Stack>
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  if (!context) return <Spinner size="small" label="Loading" />;
  if (context.moduleKey === 'already-done-dashboard') return <Dashboard />;
  return <MatchesView />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
