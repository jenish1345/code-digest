// Append-only. These tables NEVER hold personal data values — only token names and counts.
// Real values live only in the encrypted KVS secret store (kvs.setSecret).
export const migrations = [
  {
    name: 'v001_scans',
    ddl: `CREATE TABLE IF NOT EXISTS scans (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      issue_key VARCHAR(32) NOT NULL,
      fields VARCHAR(100) NOT NULL,
      preset ENUM('healthcare','finance') NOT NULL,
      counts JSON NOT NULL,
      llm_used BOOLEAN NOT NULL DEFAULT FALSE,
      trigger_source ENUM('event','mcp','action','panel') NOT NULL,
      at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_scans_issue (issue_key, at)
    )`,
  },
  {
    name: 'v002_unmask_events',
    ddl: `CREATE TABLE IF NOT EXISTS unmask_events (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      issue_key VARCHAR(32) NOT NULL,
      tokens JSON NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      reason VARCHAR(500) NOT NULL,
      channel ENUM('panel','mcp','rovo') NOT NULL,
      allowed BOOLEAN NOT NULL,
      at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_unmask_issue (issue_key, at),
      INDEX idx_unmask_account (account_id, at)
    )`,
  },
  {
    name: 'v003_scans_source_bulk',
    ddl: "ALTER TABLE scans MODIFY COLUMN trigger_source ENUM('event','mcp','action','panel','bulk','rovo') NOT NULL",
  },
  { name: 'v004_scans_changed', ddl: 'ALTER TABLE scans ADD COLUMN changed BOOLEAN NOT NULL DEFAULT FALSE' },
  {
    // Atomic token numbering: the primary key stops two values getting the same token, the unique
    // rev key stops one value getting two tokens. rev is an HMAC (never the value itself).
    name: 'v005_token_alloc',
    ddl: `CREATE TABLE IF NOT EXISTS token_alloc (
      scope VARCHAR(64) NOT NULL,
      type VARCHAR(32) NOT NULL,
      n INT NOT NULL,
      rev CHAR(40) NOT NULL,
      at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (scope, type, n),
      UNIQUE KEY uq_token_rev (scope, rev)
    )`,
  },
];
