// Earned Autonomy UI: the autonomy panel on each issue and the project audit page.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const LEVEL_LOOK = ['removed', 'moved', 'inprogress', 'success'];
const STATUS_LOOK = { suggested: 'default', drafted: 'new', graded: 'new', pending_review: 'moved', fast_tracked: 'success', approved: 'success', declined: 'removed', reverted: 'removed' };

const card = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
});

function TrustCard({ t, big }) {
  return (
    <Box xcss={card}>
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={LEVEL_LOOK[t.level]} isBold>
            {t.levelName}
          </Lozenge>
          <Text weight="bold">{t.taskLabel}</Text>
          <Text size="small">trust {t.trustPercent}%</Text>
        </Inline>
        <ProgressBar value={t.trustPercent / 100} ariaLabel={`Trust ${t.trustPercent}%`} />
        {t.reasons.map((r) => (
          <Text key={r} size="small" color="color.text.subtle">
            {r}
          </Text>
        ))}
        {big && (
          <>
            <Text size="small">
              <Strong>Allowed:</Strong> {t.allowed.join(' · ')}
            </Text>
            {t.blocked.length > 0 && (
              <Text size="small">
                <Strong>Blocked:</Strong> {t.blocked.join(' · ')}
              </Text>
            )}
          </>
        )}
      </Stack>
    </Box>
  );
}

function Panel() {
  const [p, setP] = useState(null);
  const [flash, setFlash] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => setP(await invoke('getPanel').catch((e) => ({ ok: false, message: e.message }))), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!p) return <Spinner size="small" label="Loading" />;
  if (!p.ok) return <SectionMessage appearance="error"><Text>{p.message}</Text></SectionMessage>;

  const act = async (name, payload) => {
    setBusy(true);
    const res = await invoke(name, payload).catch((e) => ({ ok: false, message: e.message }));
    setFlash(res);
    setBusy(false);
    await load();
  };

  return (
    <Stack space="space.150">
      {flash && <SectionMessage appearance={flash.ok ? 'success' : 'error'}><Text>{flash.message}</Text></SectionMessage>}
      <Text size="small" color="color.text.subtle">
        What the Earned Autonomy agent may do on {p.issueKey}, based on its record for this kind of task:
      </Text>
      <TrustCard t={p.current} big />
      {!p.hasHistory && (
        <Button spacing="compact" isDisabled={busy} onClick={() => act('loadDemo')}>
          Load demo history
        </Button>
      )}
      {p.attempts.length > 0 && (
        <Stack space="space.100">
          <Text weight="bold">Agent attempts on this issue</Text>
          {p.attempts.map((a) => (
            <Inline key={a.id} space="space.100" alignBlock="center" shouldWrap>
              <Text size="small">
                #{a.id} · L{a.level} · {a.grade == null ? 'not graded' : `grade ${a.grade}`}
                {a.status === 'pending_review' ? ` · needs ${a.reviewers} reviewer${a.reviewers === 1 ? '' : 's'}` : ''}
              </Text>
              <Lozenge appearance={STATUS_LOOK[a.status] ?? 'default'}>{a.status.replace('_', ' ')}</Lozenge>
              {['pending_review', 'graded', 'drafted', 'fast_tracked'].includes(a.status) && (
                <ButtonGroup label="Decide">
                  {a.status !== 'fast_tracked' && (
                    <Button spacing="compact" appearance="primary" isDisabled={busy} onClick={() => act('decide', { attemptId: a.id, decision: 'approve' })}>
                      Approve (merged)
                    </Button>
                  )}
                  {a.status !== 'fast_tracked' && (
                    <Button spacing="compact" isDisabled={busy} onClick={() => act('decide', { attemptId: a.id, decision: 'decline' })}>
                      Decline
                    </Button>
                  )}
                  {a.status === 'fast_tracked' && (
                    <Button spacing="compact" appearance="warning" isDisabled={busy} onClick={() => act('decide', { attemptId: a.id, decision: 'revert' })}>
                      Mark reverted
                    </Button>
                  )}
                </ButtonGroup>
              )}
              {a.status === 'approved' && (
                <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => act('decide', { attemptId: a.id, decision: 'revert' })}>
                  Mark reverted
                </Button>
              )}
            </Inline>
          ))}
        </Stack>
      )}
      <Stack space="space.075">
        <Text weight="bold" size="small">Other task types</Text>
        {p.others.map((t) => (
          <Inline key={t.taskType} space="space.100" alignBlock="center">
            <Lozenge appearance={LEVEL_LOOK[t.level]}>{`L${t.level}`}</Lozenge>
            <Text size="small">
              {t.taskLabel}: trust {t.trustPercent}% ({t.record.merged} merged, {t.record.declined} declined, {t.record.reverted} reverted, {t.record.incidents} incidents)
            </Text>
          </Inline>
        ))}
      </Stack>
    </Stack>
  );
}

const ACTION = {
  suggested_plan: 'Suggested a plan (L0, patch refused)',
  drafted_change: 'Drafted a change',
  graded: 'Graded an attempt',
  review_requested: 'Requested human review',
  fast_tracked: 'Fast-tracked',
  decision_approve: 'Human approved',
  decision_decline: 'Human declined',
  decision_revert: 'Marked reverted',
  demo_history_loaded: 'Loaded demo history',
};

function AuditPage() {
  const [d, setD] = useState(null);
  useEffect(() => {
    invoke('getAudit').then(setD).catch((e) => setD({ ok: false, message: e.message }));
  }, []);
  if (!d) return <Spinner size="medium" label="Loading" />;
  if (!d.ok) return <SectionMessage appearance="error"><Text>{d.message}</Text></SectionMessage>;
  return (
    <Stack space="space.300">
      <Heading size="large">Earned Autonomy: trust and audit log</Heading>
      <Inline space="space.200" shouldWrap>
        {d.trust.map((t) => (
          <Box key={t.taskType} xcss={xcss({ width: '320px' })}>
            <TrustCard t={t} />
          </Box>
        ))}
      </Inline>
      <Stack space="space.100">
        <Heading size="medium">Every agent action and human decision</Heading>
        {d.log.length === 0 && <Text>Nothing yet.</Text>}
        {d.log.map((l) => (
          <Text key={l.id} size="small">
            {l.at} UTC · {ACTION[l.action] ?? l.action} · {l.target ?? ''}
            {l.detail?.attemptId ? ` · attempt #${l.detail.attemptId}` : ''}
            {l.detail?.score != null ? ` · grade ${l.detail.score}` : ''}
            {l.detail?.levelBefore != null ? ` · L${l.detail.levelBefore} → L${l.detail.levelAfter}` : ''}
          </Text>
        ))}
      </Stack>
    </Stack>
  );
}

function App() {
  const ctx = useProductContext();
  if (!ctx) return <Spinner size="small" label="Loading" />;
  return ctx.moduleKey === 'audit-page' ? <AuditPage /> : <Panel />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
