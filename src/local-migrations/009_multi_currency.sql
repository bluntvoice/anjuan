-- 多币种支持（方案 A）：案件主币种 + 律师费与案件费用逐笔币种
-- 全部存量记录无损默认回填 CNY，不改变上游 user_version = 32。

ALTER TABLE cases ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY'
  CHECK(currency IN ('CNY','USD','EUR','JPY','HKD','GBP','SGD','AUD','CHF','KRW','THB','VND'));

ALTER TABLE case_expenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY'
  CHECK(currency IN ('CNY','USD','EUR','JPY','HKD','GBP','SGD','AUD','CHF','KRW','THB','VND'));

ALTER TABLE fee_items ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY'
  CHECK(currency IN ('CNY','USD','EUR','JPY','HKD','GBP','SGD','AUD','CHF','KRW','THB','VND'));

CREATE INDEX idx_cases_currency ON cases(currency);
