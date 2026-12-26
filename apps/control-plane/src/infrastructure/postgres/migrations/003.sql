CREATE TABLE personal_skills (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 name text NOT NULL,
 revision jsonb NOT NULL,
 content text NOT NULL CHECK (octet_length(content) <= 66000),
 active boolean NOT NULL DEFAULT false,
 installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX personal_skill_active ON personal_skills(tenant_id,owner_id,name) WHERE active;
CREATE UNIQUE INDEX personal_skill_version ON personal_skills(tenant_id,owner_id,name,(revision->>'commit'));
ALTER TABLE sessions ADD COLUMN personal_skills jsonb;
