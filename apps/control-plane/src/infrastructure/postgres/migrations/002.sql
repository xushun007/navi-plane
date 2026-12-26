CREATE TABLE IF NOT EXISTS disabled_skills (
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 version text NOT NULL CHECK (version ~ '^[a-f0-9]{64}$'),
 PRIMARY KEY (tenant_id,owner_id,version)
);
