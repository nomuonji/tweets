-- UTC-day admission budget for generic D1 data requests. Scheduled publisher
-- and refresh endpoints are not charged here. No changes to publication state.
CREATE TABLE IF NOT EXISTS data_read_budget (
 quota_day TEXT PRIMARY KEY,
 charged_rows INTEGER NOT NULL CHECK(charged_rows>=0),
 admitted_requests INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
