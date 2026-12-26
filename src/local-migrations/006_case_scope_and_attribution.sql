ALTER TABLE cases ADD COLUMN subsidiary TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN department TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN inhouse_lead TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN external_counsel TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_cases_subsidiary_department ON cases(subsidiary, department);
CREATE INDEX idx_cases_department ON cases(department);

ALTER TABLE users ADD COLUMN data_scope TEXT NOT NULL DEFAULT 'all' CHECK(data_scope IN ('all','scoped'));
ALTER TABLE users ADD COLUMN scope_subsidiary TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN scope_department TEXT NOT NULL DEFAULT '';

CREATE TABLE case_field_options (
  field_key TEXT NOT NULL CHECK(field_key IN ('subsidiary','department','inhouse_lead','external_counsel')),
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (field_key, value)
);
