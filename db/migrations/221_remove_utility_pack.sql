-- Remove the bundled skills and their versioned prompts. Foreign keys remove
-- assignments, revisions, assets and manifest bindings. Audit records remain.
WITH removed_skills AS (
    DELETE FROM agent_skills
     WHERE created_by IS NULL
       AND extension_id IS NULL
       AND (
           addon_id = 'utility-pack'
           OR (addon_id IS NULL AND id LIKE 'utility-skill-%' AND source_path LIKE 'agents/utility-skills/%')
       )
    RETURNING id
)
DELETE FROM skill_manifests AS manifest
 WHERE manifest.id IN (SELECT id FROM removed_skills)
    OR (
        manifest.id LIKE 'utility-skill-%'
        AND manifest.created_by IS NULL
        AND NOT EXISTS (SELECT 1 FROM agent_skills AS skill WHERE skill.id = manifest.id)
    );

DELETE FROM addon_installations WHERE addon_id = 'utility-pack' AND source = 'builtin';
