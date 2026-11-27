-- The upstream global rows have no trustworthy recipient. NULL retains their meaning.
ALTER TABLE reminder_deliveries ADD COLUMN user_id TEXT REFERENCES users(id);
ALTER TABLE reminder_deliveries ADD COLUMN planned_at TEXT;
ALTER TABLE reminder_deliveries ADD COLUMN case_id INTEGER REFERENCES cases(id);
ALTER TABLE reminder_deliveries ADD COLUMN title TEXT;
ALTER TABLE reminder_deliveries ADD COLUMN body TEXT;

CREATE UNIQUE INDEX account_delivery_identity ON reminder_deliveries(id, user_id);
CREATE UNIQUE INDEX account_delivery_plan ON reminder_deliveries(reminder_id, reminder_version, channel, user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX account_delivery_inbox ON reminder_deliveries(user_id, id DESC) WHERE user_id IS NOT NULL;

CREATE TABLE reminder_receipts (
  delivery_id INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  received_at TEXT NOT NULL,
  shown_at TEXT,
  read_at TEXT,
  PRIMARY KEY (delivery_id, user_id),
  FOREIGN KEY (delivery_id, user_id) REFERENCES reminder_deliveries(id, user_id)
);

CREATE TABLE reminder_checkpoint (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at TEXT NOT NULL
);
