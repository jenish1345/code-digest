// PII Shield UI: the compliance panel on each ticket, and the admin page.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Link,
  Lozenge,
  Select,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
  Toggle,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const LABELS = {
  PATIENT: 'Patient name',
  CUSTOMER: 'Customer name',
  PERSON: 'Name',
  PHONE: 'Phone',
  EMAIL: 'Email',
  ADDRESS: 'Address',
  DOB: 'Date of birth',
  MRN: 'Medical record no.',
  INSURANCE_ID: 'Insurance ID',
  CARD: 'Card number',
  IBAN: 'IBAN',
  SSN: 'SSN',
  ACCOUNT: 'Account no.',
  SORT_CODE: 'Sort code',
  ID: 'Other ID',
};

const box = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.150',
});

function Counts({ counts }) {
  const entries = Object.entries(counts ?? {});
  if (!entries.length) return <Text size="small">No personal data found.</Text>;
  return (
    <Inline space="space.075" shouldWrap>
      {entries.map(([type, n]) => (
        <Lozenge key={type} appearance="moved">
          {LABELS[type] ?? type}: {n}
        </Lozenge>
      ))}
    </Inline>
  );
}

function TicketPanel() {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);
  const [reason, setReason] = useState('');
  const [values, setValues] = useState(null);

  const load = useCallback(async () => setS(await invoke('getStatus').catch((e) => ({ ok: false, message: e.message }))), []);
  useEffect(() => {
    load();
  }, [load]);

  if (!s) return <Spinner size="small" label="Loading" />;
  if (!s.ok) return <SectionMessage appearance="error"><Text>{s.message}</Text></SectionMessage>;

  const scan = async () => {
    setBusy(true);
    const res = await invoke('scanNow').catch((e) => ({ ok: false, message: e.message }));
    setFlash(res.ok ? { ok: true, message: res.written ? 'Personal data found and replaced with tokens.' : 'Checked: nothing new to mask.' } : res);
    setBusy(false);
    await load();
  };

  const reveal = async () => {
    setBusy(true);
    const res = await invoke('reveal', { reason }).catch((e) => ({ ok: false, message: e.message }));
    setBusy(false);
    if (!res.ok) return setFlash(res);
    if (!res.allowed) return setFlash({ ok: false, message: `Not revealed: only members of "${res.group}" can unmask. Your request was logged.` });
    setValues(res.values);
    await load();
  };

  return (
    <Stack space="space.150">
      {flash && <SectionMessage appearance={flash.ok ? 'success' : 'error'}><Text>{flash.message}</Text></SectionMessage>}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={s.tokens.length ? 'success' : 'default'} isBold>
          {s.tokens.length ? 'Protected' : 'Not scanned yet'}
        </Lozenge>
        <Text size="small">
          {s.tokens.length} item{s.tokens.length === 1 ? '' : 's'} tokenized
          {s.lastScan ? ` · ${s.presetLabel} · last check ${s.lastScan.at} UTC (${s.lastScan.source})` : ''}
        </Text>
      </Inline>
      {s.lastScan && <Counts counts={s.lastScan.counts} />}
      <Text size="small" color="color.text.subtle">
        AI agents and MCP clients that read this ticket through PII Shield only see tokens like [PATIENT_1].
      </Text>
      <Button spacing="compact" isDisabled={busy} onClick={scan}>
        {busy ? 'Working…' : 'Scan now'}
      </Button>

      {s.tokens.length > 0 && (
        <Box xcss={box}>
          <Stack space="space.100">
            <Text weight="bold">Reveal real values</Text>
            {s.canUnmask ? (
              <>
                <Textfield name="reason" placeholder="Why do you need the real values? (logged)" onChange={(e) => setReason(e.target.value)} />
                <Button appearance="warning" isDisabled={busy || reason.trim().length < 5} onClick={reveal}>
                  Reveal for me (audited)
                </Button>
              </>
            ) : (
              <Text size="small">Only members of "{s.group}" can reveal values. Everyone else sees tokens.</Text>
            )}
            {values &&
              Object.entries(values).map(([t, v]) => (
                <Text key={t} size="small">
                  <Strong>{t}</Strong> = {v}
                </Text>
              ))}
            {values && <Text size="small" color="color.text.subtle">Shown only to you, not saved back to the ticket.</Text>}
          </Stack>
        </Box>
      )}

      {s.reveals.length > 0 && (
        <Stack space="space.050">
          <Text weight="bold" size="small">Unmask history</Text>
          {s.reveals.map((e, i) => (
            <Text key={i} size="small">
              {e.at} · {e.who} · {e.channel} · {e.allowed ? 'revealed' : 'denied'} · "{e.reason}"
            </Text>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

const PRESET_OPTIONS = [
  { label: 'Healthcare (HIPAA-style)', value: 'healthcare' },
  { label: 'Finance (PCI / banking)', value: 'finance' },
];

function AdminPage() {
  const [d, setD] = useState(null);
  const [flash, setFlash] = useState(null);
  const [group, setGroup] = useState('');
  const [spaceKey, setSpaceKey] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await invoke('getAdmin').catch((e) => ({ ok: false, message: e.message }));
    setD(res);
    if (res.ok) setGroup(res.settings.permittedGroup);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (!d) return <Spinner size="medium" label="Loading" />;
  if (!d.ok) return <SectionMessage appearance="error"><Text>{d.message}</Text></SectionMessage>;

  const save = async (patch) => {
    const res = await invoke('saveSettings', patch);
    setFlash(res.ok ? { ok: true, message: 'Settings saved.' } : res);
    await load();
  };
  const scanProject = async (projectKey) => {
    setBusy(true);
    const res = await invoke('scanProject', { projectKey });
    setFlash(res.ok ? { ok: true, message: `Queued ${res.queued} tickets in ${projectKey}. They are masked in the background within a minute or two.` } : res);
    setBusy(false);
  };
  const exportAudit = async () => {
    setBusy(true);
    const res = await invoke('exportAudit', { spaceKey });
    setFlash(res.ok ? { ok: true, message: 'Audit exported to Confluence.', url: res.url } : res);
    setBusy(false);
  };

  return (
    <Stack space="space.300">
      <Stack space="space.050">
        <Heading size="large">PII Shield</Heading>
        <Text color="color.text.subtle">
          Personal data in service tickets is replaced with tokens. Real values stay in Forge's encrypted storage; only the
          permitted group can reveal them, with a reason, and every reveal is logged.
        </Text>
      </Stack>
      {flash && (
        <SectionMessage appearance={flash.ok ? 'success' : 'error'}>
          <Text>{flash.message}</Text>
          {flash.url && <Link href={flash.url} openNewTab>Open the export</Link>}
        </SectionMessage>
      )}

      <Inline space="space.200" shouldWrap>
        <Box xcss={box}><Stack><Text size="small">Tickets protected</Text><Heading size="large">{String(d.ticketsProtected)}</Heading></Stack></Box>
        <Box xcss={box}><Stack><Text size="small">Tickets checked</Text><Heading size="large">{String(d.ticketsScanned)}</Heading></Stack></Box>
        <Box xcss={box}><Stack><Text size="small">Unmask requests</Text><Heading size="large">{String(d.unmasks.length)}</Heading></Stack></Box>
      </Inline>
      <Stack space="space.100">
        <Heading size="medium">Personal data masked, by type</Heading>
        <Counts counts={d.itemsMasked} />
      </Stack>

      <Stack space="space.150">
        <Heading size="medium">Service projects</Heading>
        {d.projects.length === 0 && <Text>No service projects found.</Text>}
        {d.projects.map((p) => (
          <Inline key={p.key} space="space.150" alignBlock="center" shouldWrap>
            <Text>
              <Strong>{p.key}</Strong> {p.name}
            </Text>
            <Box xcss={xcss({ width: '260px' })}>
              <Select
                appearance="default"
                options={PRESET_OPTIONS}
                value={PRESET_OPTIONS.find((o) => o.value === p.preset)}
                onChange={(o) => save({ projects: { [p.key]: o.value } })}
              />
            </Box>
            <Button spacing="compact" isDisabled={busy} onClick={() => scanProject(p.key)}>
              Scan all tickets
            </Button>
          </Inline>
        ))}
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Who can reveal values</Heading>
        <Inline space="space.100" alignBlock="center">
          <Box xcss={xcss({ width: '260px' })}>
            <Textfield name="group" defaultValue={d.settings.permittedGroup} onChange={(e) => setGroup(e.target.value)} />
          </Box>
          <Button spacing="compact" onClick={() => save({ permittedGroup: group })}>Save group</Button>
        </Inline>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="ai" isChecked={d.settings.aiPass} onChange={() => save({ aiPass: !d.settings.aiPass })} />
          <Text size="small">
            AI pass with Forge LLM for names and addresses the patterns miss. It only ever sees text that is already tokenized.
          </Text>
        </Inline>
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Unmask audit log</Heading>
        {d.unmasks.length === 0 && <Text>No unmask requests yet.</Text>}
        {d.unmasks.map((e, i) => (
          <Text key={i} size="small">
            {e.at} UTC · {e.who} · {e.issue_key} · {e.channel} · {e.allowed ? 'revealed' : 'denied'} · "{e.reason}"
          </Text>
        ))}
        <Inline space="space.100" alignBlock="center">
          <Box xcss={xcss({ width: '160px' })}>
            <Textfield name="space" placeholder="Space key" onChange={(e) => setSpaceKey(e.target.value)} />
          </Box>
          <Button spacing="compact" isDisabled={busy || !spaceKey.trim()} onClick={exportAudit}>
            Export audit to Confluence
          </Button>
        </Inline>
      </Stack>
    </Stack>
  );
}

function App() {
  const ctx = useProductContext();
  if (!ctx) return <Spinner size="small" label="Loading" />;
  return ctx.moduleKey === 'pii-shield-admin' ? <AdminPage /> : <TicketPanel />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
