CREATE TABLE case_amount_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('award','settled','exposure')),
  sort_order INTEGER NOT NULL DEFAULT 1,
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD','EUR','JPY','HKD','GBP','SGD','AUD','CHF','KRW','THB','VND')),
  amount_fen INTEGER NOT NULL CHECK(typeof(amount_fen)='integer' AND amount_fen BETWEEN 0 AND 9007199254740991),
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_case_amount_items_case_kind ON case_amount_items(case_id, kind, sort_order, id);

INSERT INTO case_amount_items(case_id, kind, sort_order, currency, amount_fen)
SELECT id, 'award', 1, currency, award_amount_fen FROM cases WHERE award_amount_fen IS NOT NULL
UNION ALL
SELECT id, 'settled', 1, currency, settled_amount_fen FROM cases WHERE settled_amount_fen IS NOT NULL
UNION ALL
SELECT id, 'exposure', 1, currency, exposure_amount_fen FROM cases WHERE exposure_amount_fen IS NOT NULL;
