CREATE TABLE cad_operations (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  scene_revision INTEGER NOT NULL,
  request_digest TEXT NOT NULL,
  receipt TEXT NOT NULL,
  PRIMARY KEY (scene_id, operation_id),
  UNIQUE (scene_id, scene_revision)
);
CREATE INDEX cad_operations_object ON cad_operations (scene_id, object_id, scene_revision DESC);
