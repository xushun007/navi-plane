ALTER TABLE personal_skills ADD COLUMN assets jsonb;
DROP INDEX personal_skill_version;
CREATE UNIQUE INDEX personal_skill_version ON personal_skills
  (tenant_id,owner_id,name,(revision->>'commit'),(coalesce(revision->>'includeFiles','false')));
