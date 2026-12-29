ALTER TABLE task_advice ADD COLUMN included_logs boolean NOT NULL DEFAULT false
 CHECK (NOT included_logs OR purpose='assess');
