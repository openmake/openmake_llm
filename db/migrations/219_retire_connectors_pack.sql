-- Remove these built-in templates from the install and admin catalogs.
-- Keep retired rows for existing servers' env schemas, tool allowlists and OAuth clients
-- (the latter are deleted by cascade if the catalog row is deleted).
-- Preserve registered servers. Rolling code back does not republish retired entries.
-- Match the installer lock order (history before catalog) during rolling deployment.
LOCK TABLE addon_installed_items IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE mcp_server_catalog ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;

-- Record even those not previously seeded so an older process cannot reinsert them.
WITH retired(id) AS (VALUES
    ('mcp-atlassian-remote'),
    ('mcp-circleci'),
    ('mcp-context7'),
    ('mcp-context7-remote'),
    ('mcp-datago-fsc'),
    ('mcp-datago-nps'),
    ('mcp-datago-nts'),
    ('mcp-datago-pps'),
    ('mcp-filesystem'),
    ('mcp-github-remote'),
    ('mcp-google-calendar-remote'),
    ('mcp-google-drive-remote'),
    ('mcp-google-gmail-remote'),
    ('mcp-hubspot'),
    ('mcp-linear-remote'),
    ('mcp-mongodb'),
    ('mcp-notion'),
    ('mcp-opendart'),
    ('mcp-slack'),
    ('mcp-tavily'),
    ('open-design')
), record_retirement AS (
    INSERT INTO addon_installed_items (kind, item_id, addon_id)
    SELECT 'mcp-catalog', id, 'connectors-pack' FROM retired
    ON CONFLICT (kind, item_id) DO NOTHING
)
UPDATE mcp_server_catalog AS catalog
   SET retired_at = COALESCE(catalog.retired_at, NOW()), is_enabled = FALSE
  FROM retired
 WHERE catalog.id = retired.id
   AND (catalog.retired_at IS NULL OR catalog.is_enabled);
