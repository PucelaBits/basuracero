CREATE TABLE IF NOT EXISTS notification_municipal_acknowledgments (
 incidencia_id INTEGER PRIMARY KEY REFERENCES incidencias(id) ON DELETE CASCADE,
 confirmed_at INTEGER NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('owner_code','mailbox'))
);
