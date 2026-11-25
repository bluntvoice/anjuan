CREATE TABLE case_expenses (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('litigation','preservation','preservation_bond','other')),
  name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 120 AND (kind = 'other' OR name = '')),
  amount_fen INTEGER NOT NULL CHECK (
    typeof(amount_fen) = 'integer' AND amount_fen BETWEEN 0 AND 9007199254740991
  ),
  status TEXT NOT NULL CHECK (status IN ('unpaid','paid')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 4000),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX case_expenses_case_id_idx ON case_expenses(case_id, id);

CREATE TRIGGER case_expenses_case_immutable
BEFORE UPDATE OF case_id ON case_expenses
WHEN NEW.case_id <> OLD.case_id
BEGIN
  SELECT RAISE(ABORT, 'expense_case_immutable');
END;
