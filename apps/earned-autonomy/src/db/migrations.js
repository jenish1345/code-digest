// Append-only. Never edit a deployed migration; add a new one.
export const migrations = [
  {
    name: 'v001_attempts',
    ddl: `CREATE TABLE IF NOT EXISTS attempts (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      issue_key VARCHAR(32) NOT NULL,
      task_type ENUM('bug_fix','ui','migration','docs') NOT NULL,
      agent_key VARCHAR(64) NOT NULL,
      level_at_attempt TINYINT UNSIGNED NOT NULL,
      plan_md MEDIUMTEXT NULL,
      patch MEDIUMTEXT NULL,
      pr_description MEDIUMTEXT NULL,
      grade_score TINYINT UNSIGNED NULL,
      grade_json JSON NULL,
      reviewers_required TINYINT UNSIGNED NOT NULL DEFAULT 2,
      status ENUM('suggested','drafted','graded','pending_review','approved','declined') NOT NULL,
      created_by VARCHAR(128) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      decided_by VARCHAR(128) NULL,
      decided_at DATETIME(3) NULL,
      INDEX idx_attempts_issue (issue_key),
      INDEX idx_attempts_type (agent_key, task_type)
    )`,
  },
  {
    name: 'v002_outcomes',
    ddl: `CREATE TABLE IF NOT EXISTS outcomes (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      attempt_id BIGINT NULL,
      agent_key VARCHAR(64) NOT NULL,
      task_type ENUM('bug_fix','ui','migration','docs') NOT NULL,
      outcome ENUM('merged','declined','reverted','incident') NOT NULL,
      source ENUM('human','seed','jira_link') NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_outcomes_type (agent_key, task_type, created_at)
    )`,
  },
  {
    name: 'v003_trust_scores',
    ddl: `CREATE TABLE IF NOT EXISTS trust_scores (
      agent_key VARCHAR(64) NOT NULL,
      task_type ENUM('bug_fix','ui','migration','docs') NOT NULL,
      score DECIMAL(4,3) NOT NULL,
      level TINYINT UNSIGNED NOT NULL,
      merged INT NOT NULL DEFAULT 0,
      declined INT NOT NULL DEFAULT 0,
      reverts INT NOT NULL DEFAULT 0,
      incidents INT NOT NULL DEFAULT 0,
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (agent_key, task_type)
    )`,
  },
];

migrations.push(
  { name: 'v004_outcomes_lastinc', ddl: 'ALTER TABLE trust_scores ADD COLUMN last_incident_at DATETIME NULL' },
  { name: 'v005_attempts_review', ddl: 'ALTER TABLE attempts ADD COLUMN review_note VARCHAR(300) NULL' },
  { name: 'v006_attempts_status', ddl: "ALTER TABLE attempts MODIFY COLUMN status ENUM('suggested','drafted','graded','pending_review','fast_tracked','approved','declined','reverted') NOT NULL" },
  { name: 'v007_attempts_approvals', ddl: 'ALTER TABLE attempts ADD COLUMN approvals JSON NULL' },
);
