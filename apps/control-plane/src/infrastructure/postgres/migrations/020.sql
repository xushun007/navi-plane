-- A live preflight reserves a slot. The one-second retry delay does not.
ALTER TABLE runs ADD COLUMN probing boolean NOT NULL DEFAULT false;
CREATE SEQUENCE scheduler_turn;
CREATE TABLE scheduler_owners (
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 last_turn bigint NOT NULL,
 PRIMARY KEY (tenant_id, owner_id)
);
