ALTER TABLE facts ADD COLUMN fact_type TEXT NOT NULL DEFAULT 'other';
ALTER TABLE facts ADD COLUMN fact_state TEXT NOT NULL DEFAULT 'occ' CHECK(fact_state IN ('occ','agr','est'));
ALTER TABLE facts ADD COLUMN fact_kind TEXT NOT NULL DEFAULT 'point' CHECK(fact_kind IN ('point','range'));
ALTER TABLE facts ADD COLUMN thread_title TEXT NOT NULL DEFAULT '';
ALTER TABLE facts ADD COLUMN actors_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE case_materials (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  kind TEXT NOT NULL DEFAULT 'record' CHECK(kind IN ('record','edata','statement','testimony')),
  evno TEXT NOT NULL DEFAULT '',
  stage INTEGER NOT NULL DEFAULT 0 CHECK(stage BETWEEN 0 AND 5),
  confirm_status TEXT NOT NULL DEFAULT '未提交',
  medium TEXT NOT NULL DEFAULT 'text' CHECK(medium IN ('text','pdf','image')),
  rel_path TEXT NOT NULL DEFAULT '',
  lines_json TEXT NOT NULL DEFAULT '[]',
  background INTEGER NOT NULL DEFAULT 0 CHECK(background IN (0,1)),
  note TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  UNIQUE(case_id, code)
);
CREATE INDEX idx_case_materials_case ON case_materials(case_id, id);

CREATE TABLE fact_sources (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  material_id INTEGER NOT NULL REFERENCES case_materials(id) ON DELETE CASCADE,
  quote TEXT NOT NULL CHECK(length(trim(quote)) > 0),
  extra_quotes_json TEXT NOT NULL DEFAULT '[]',
  location TEXT NOT NULL DEFAULT '',
  line_no INTEGER,
  raw_date TEXT NOT NULL DEFAULT '',
  date_start TEXT NOT NULL DEFAULT '',
  date_end TEXT NOT NULL DEFAULT '',
  date_precision TEXT NOT NULL DEFAULT 'none' CHECK(date_precision IN ('day','month','range','approx','arange','none')),
  amount_fen INTEGER CHECK(amount_fen IS NULL OR (typeof(amount_fen)='integer' AND amount_fen BETWEEN 0 AND 9007199254740991)),
  is_statement INTEGER CHECK(is_statement IS NULL OR is_statement IN (0,1)),
  is_suspicious INTEGER NOT NULL DEFAULT 0 CHECK(is_suspicious IN (0,1)),
  suspicious_reason TEXT NOT NULL DEFAULT '',
  provenance_level TEXT NOT NULL DEFAULT 'pass' CHECK(provenance_level IN ('pass','review','block')),
  omission_flags_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_fact_sources_fact ON fact_sources(case_id, fact_id, id);

CREATE TABLE fact_decisions (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  fact_id INTEGER NOT NULL UNIQUE REFERENCES facts(id) ON DELETE CASCADE,
  adopted_source_id INTEGER REFERENCES fact_sources(id) ON DELETE SET NULL,
  conflict_resolution TEXT NOT NULL DEFAULT '' CHECK(conflict_resolution IN ('','planned','split')),
  review_status TEXT NOT NULL DEFAULT 'todo' CHECK(review_status IN ('todo','reviewed','disputed')),
  dispute_status TEXT NOT NULL DEFAULT '待定',
  is_key INTEGER NOT NULL DEFAULT 0 CHECK(is_key IN (0,1)),
  adverse_note TEXT NOT NULL DEFAULT '',
  decision_note TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
