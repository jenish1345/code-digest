// Append-only. Never edit a migration that has been deployed; add a new one.
export const migrations = [
  {
    name: 'v001_match_runs',
    ddl: `CREATE TABLE IF NOT EXISTS match_runs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      source_type ENUM('jira_issue','confluence_page','agent') NOT NULL,
      source_id VARCHAR(64) NOT NULL,
      source_title VARCHAR(512) NOT NULL,
      requested_by VARCHAR(128) NULL,
      status ENUM('pending_enrich','scored','failed') NOT NULL DEFAULT 'pending_enrich',
      candidates JSON NULL,
      notes JSON NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_runs_source (source_type, source_id)
    )`,
  },
  {
    name: 'v002_matches',
    ddl: `CREATE TABLE IF NOT EXISTS matches (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT NOT NULL,
      target_type ENUM('page','issue','pull_request') NOT NULL,
      target_id VARCHAR(255) NOT NULL,
      target_url VARCHAR(1024) NULL,
      title VARCHAR(512) NOT NULL,
      author_account_id VARCHAR(128) NULL,
      author_name VARCHAR(255) NULL,
      team_id VARCHAR(255) NULL,
      team_name VARCHAR(255) NULL,
      verdict ENUM('same_goal','partial','related') NOT NULL,
      score TINYINT UNSIGNED NOT NULL,
      reason VARCHAR(280) NOT NULL,
      target_updated_at DATETIME NULL,
      is_stale BOOLEAN NOT NULL DEFAULT FALSE,
      rank_no TINYINT UNSIGNED NOT NULL,
      INDEX idx_matches_run (run_id),
      INDEX idx_matches_author (author_account_id)
    )`,
  },
  {
    name: 'v003_feedback',
    ddl: `CREATE TABLE IF NOT EXISTS feedback (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      match_id BIGINT NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      action ENUM('reuse','ask_author','not_same','refresh') NOT NULL,
      hours_saved DECIMAL(5,1) NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_feedback_match (match_id),
      INDEX idx_feedback_action (action, created_at)
    )`,
  },
  {
    name: 'v004_refreshes',
    ddl: `CREATE TABLE IF NOT EXISTS refreshes (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      match_id BIGINT NOT NULL,
      draft_md MEDIUMTEXT NOT NULL,
      status ENUM('draft','published','discarded') NOT NULL DEFAULT 'draft',
      new_page_id VARCHAR(64) NULL,
      author_notified BOOLEAN NOT NULL DEFAULT FALSE,
      created_by VARCHAR(128) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_refresh_match (match_id)
    )`,
  },
];

// Day 2: graph enrichment is stored on the match; runs remember whether it happened.
migrations.push(
  { name: 'v005_matches_extra', ddl: 'ALTER TABLE matches ADD COLUMN extra JSON NULL' },
  { name: 'v006_runs_enriched', ddl: 'ALTER TABLE match_runs ADD COLUMN enriched BOOLEAN NOT NULL DEFAULT FALSE' },
  { name: 'v007_matches_team_url', ddl: 'ALTER TABLE matches ADD COLUMN team_url VARCHAR(1024) NULL' },
  { name: 'v008_matches_target_key', ddl: 'ALTER TABLE matches ADD COLUMN target_key VARCHAR(64) NULL' },
);

// Day 3: refresh drafts are written by a background worker (UI calls are capped at 25 s).
migrations.push(
  { name: 'v009_refresh_status', ddl: "ALTER TABLE refreshes MODIFY COLUMN status ENUM('pending','draft','published','discarded','failed') NOT NULL DEFAULT 'pending'" },
  { name: 'v010_refresh_error', ddl: 'ALTER TABLE refreshes ADD COLUMN error VARCHAR(500) NULL' },
  { name: 'v011_refresh_changed', ddl: 'ALTER TABLE refreshes ADD COLUMN what_changed VARCHAR(1000) NULL' },
);
