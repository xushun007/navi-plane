-- A verified mismatch may authorize at most one directly linked correction.
ALTER TABLE task_runs ADD COLUMN correction_of uuid UNIQUE REFERENCES task_runs(run_id)
 CHECK (correction_of IS NULL OR (scheduled AND correction_of <> run_id));
