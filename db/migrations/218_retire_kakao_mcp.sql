-- Retire the bundled Kakao Map/Search stdio connector. Keep archived server rows for history.
UPDATE mcp_servers
   SET status = 'archived', enabled = false, auto_spawn = false, updated_at = NOW()
 WHERE transport_type = 'stdio'
   AND (catalog_template_id = 'mcp-kakao'
        OR id = 'mcp-kakao'
        OR args ? '/home/node/kakao-mcp/dist/index.js')
   AND (status <> 'archived' OR enabled OR auto_spawn);

-- Applies to both databases seeded by 063 and existing installations.
DELETE FROM mcp_server_catalog WHERE id = 'mcp-kakao';
