-- Local fleet fixture only: limits a node cannot talk itself out of.
-- The kind of device an operator approved. A node may offer that kind or CPU, nothing else.
ALTER TABLE fleet_enrollment_grants ADD COLUMN device_class TEXT NOT NULL DEFAULT 'cpu' CHECK (device_class IN ('cpu','gpu-simulated','gpu'));
ALTER TABLE fleet_nodes ADD COLUMN device_class TEXT NOT NULL DEFAULT 'cpu' CHECK (device_class IN ('cpu','gpu-simulated','gpu'));

-- 1 for a job with a stored assignment. It ends only with checked outputs, also when that file is lost.
ALTER TABLE fleet_fixture_jobs ADD COLUMN has_assignment INTEGER NOT NULL DEFAULT 0 CHECK (has_assignment IN (0, 1));

-- The one digest an attempt sent for each output, so it cannot store more than its limits.
ALTER TABLE fleet_fixture_attempts ADD COLUMN uploads TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(uploads));
