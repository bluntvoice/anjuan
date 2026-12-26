ALTER TABLE events ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE deadlines ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE worklog ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Engine recalculation and condition reconciliation also invalidate open editors.
CREATE TRIGGER deadline_engine_version AFTER UPDATE ON deadlines
WHEN NEW.version = OLD.version BEGIN
  UPDATE deadlines SET version = OLD.version + 1 WHERE id = NEW.id;
END;

ALTER TABLE cases ADD COLUMN risk_level TEXT NOT NULL DEFAULT 'normal' CHECK(risk_level IN ('major','important','normal'));
ALTER TABLE cases ADD COLUMN claim_amount_fen INTEGER
  CHECK(claim_amount_fen IS NULL OR (typeof(claim_amount_fen)='integer' AND claim_amount_fen BETWEEN 0 AND 9007199254740991));
ALTER TABLE cases ADD COLUMN award_amount_fen INTEGER
  CHECK(award_amount_fen IS NULL OR (typeof(award_amount_fen)='integer' AND award_amount_fen BETWEEN 0 AND 9007199254740991));
ALTER TABLE cases ADD COLUMN settled_amount_fen INTEGER
  CHECK(settled_amount_fen IS NULL OR (typeof(settled_amount_fen)='integer' AND settled_amount_fen BETWEEN 0 AND 9007199254740991));
ALTER TABLE cases ADD COLUMN exposure_amount_fen INTEGER
  CHECK(exposure_amount_fen IS NULL OR (typeof(exposure_amount_fen)='integer' AND exposure_amount_fen BETWEEN 0 AND 9007199254740991));
ALTER TABLE cases ADD COLUMN closed_on TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN close_method TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN outcome_summary TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN law_firm TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN approval_no TEXT NOT NULL DEFAULT '';
ALTER TABLE cases ADD COLUMN parent_case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL;
CREATE INDEX idx_cases_risk_level ON cases(risk_level);
CREATE INDEX idx_cases_closed_on ON cases(closed_on);
CREATE INDEX idx_cases_parent_case_id ON cases(parent_case_id);

CREATE TABLE case_field_options_new (
  field_key TEXT NOT NULL CHECK(field_key IN ('subsidiary','department','inhouse_lead','external_counsel','law_firm')),
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (field_key, value)
);
INSERT INTO case_field_options_new(field_key,value,created_at)
  SELECT field_key,value,created_at FROM case_field_options;
DROP TABLE case_field_options;
ALTER TABLE case_field_options_new RENAME TO case_field_options;
