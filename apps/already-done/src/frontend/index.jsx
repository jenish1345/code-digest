// Day 1 UI: a diagnostic card that proves the Teamwork Graph, Forge SQL and the user
// context work on this site. Day 2 replaces it with the match cards.
import React, { useState } from 'react';
import ForgeReconciler, { Button, Heading, List, ListItem, SectionMessage, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

function App() {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true);
    try {
      setResult(await invoke('graphCheck'));
    } catch (e) {
      setResult({ errors: [e.message], curatedFields: [], notes: [] });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Stack space="space.200">
      <Heading size="small">Already Done — connection check</Heading>
      <Button appearance="primary" onClick={run} isDisabled={loading}>
        {loading ? 'Checking…' : 'Run Teamwork Graph check'}
      </Button>
      {result && (
        <>
          {result.echo && <SectionMessage appearance="success"><Text>Graph says: {result.echo}</Text></SectionMessage>}
          {result.errors.map((e) => (
            <SectionMessage key={e} appearance="error"><Text>{e}</Text></SectionMessage>
          ))}
          {result.notes.map((n) => <Text key={n}>{n}</Text>)}
          <Text>Curated query fields found: {result.curatedFields.length}</Text>
          <List type="unordered">
            {result.curatedFields.slice(0, 60).map((f) => <ListItem key={f}><Text>{f}</Text></ListItem>)}
          </List>
        </>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
