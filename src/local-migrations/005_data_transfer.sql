CREATE TABLE data_transfer_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  request_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('backup','restore')),
  state TEXT NOT NULL CHECK(state IN ('running','succeeded','failed','unknown')),
  phase TEXT NOT NULL,
  failure TEXT,
  result_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(actor_user_id,request_key)
);
CREATE UNIQUE INDEX data_transfer_one_running ON data_transfer_jobs(state) WHERE state='running';
