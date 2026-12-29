CREATE TABLE case_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 1,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_case_claims_case_order ON case_claims(case_id, sort_order, id);

CREATE TABLE case_claim_amounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 1,
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD','EUR','JPY','HKD','GBP','SGD','AUD','CHF','KRW','THB','VND')),
  amount_fen INTEGER NOT NULL CHECK(typeof(amount_fen)='integer' AND amount_fen BETWEEN 0 AND 9007199254740991),
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_case_claim_amounts_case ON case_claim_amounts(case_id, sort_order, id);

INSERT INTO case_claim_amounts(case_id, sort_order, currency, amount_fen)
SELECT id, 1, currency, claim_amount_fen FROM cases WHERE claim_amount_fen IS NOT NULL;

ALTER TABLE cases ADD COLUMN attributed_at TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_cases_attributed_at ON cases(attributed_at);
