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

function MatchCard({ m, onAction, busy }) {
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
      </Stack>
    </Box>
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
        </SectionMessage>
      )}
      {!view?.error && view?.matches?.length === 0 && (
        <SectionMessage appearance="information" title="Nothing like this has been done yet">
          <Text>Searched {view.searched} items across Jira and Confluence. Go ahead — this looks new.</Text>
        </SectionMessage>
      )}
      {view?.matches?.map((m) => (
        <MatchCard key={m.matchId} m={m} onAction={onAction} busy={busy} />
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

function App() {
  const context = useProductContext();
  if (!context) return <Spinner size="small" label="Loading" />;
  if (context.moduleKey === 'already-done-dashboard') {
    return (
      <SectionMessage appearance="information" title="Savings dashboard">
        <Text>Reuses, hours saved and most-reused authors arrive on Day 3.</Text>
      </SectionMessage>
    );
  }
  return <MatchesView />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
