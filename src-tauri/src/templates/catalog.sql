-- Keep the gallery independent of potentially large snapshots and never send
-- bodies to the renderer. Version 2 includes placement art and organization.
CREATE TABLE IF NOT EXISTS board_templates (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    name TEXT NOT NULL,
    preview TEXT NOT NULL CHECK(length(CAST(preview AS BLOB)) <= 16384),
    body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) <= 2097152),
    version INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS template_names ON board_templates(workspace,name COLLATE NOCASE,id);
