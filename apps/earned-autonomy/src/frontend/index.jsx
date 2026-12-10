// Day 1 placeholder UI: proves the app is installed and Forge SQL works on this site.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { SectionMessage, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

function App() {
  const [health, setHealth] = useState(null);
  useEffect(() => {
    invoke('health').then(setHealth).catch((e) => setHealth({ ok: false, message: e.message }));
  }, []);
  if (!health) return <Text>Checking…</Text>;
  return (
    <SectionMessage appearance={health.ok ? 'success' : 'error'}>
      <Text>{health.message}</Text>
    </SectionMessage>
  );
}

ForgeReconciler.render(<App />);
