-- Remove the bundled NotebookLM template without disconnecting existing servers.
-- Keep the retired row for tool allowlists and existing credential editing.
INSERT INTO addon_installed_items (kind, item_id, addon_id)
VALUES ('mcp-catalog', 'mcp-notebooklm', 'notebooklm')
ON CONFLICT (kind, item_id) DO NOTHING;

UPDATE mcp_server_catalog
   SET retired_at = COALESCE(retired_at, NOW()), is_enabled = FALSE
 WHERE id = 'mcp-notebooklm'
   AND (retired_at IS NULL OR is_enabled);
