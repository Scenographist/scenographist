-- Local development seed data.
--
-- Ported from the MemStorage.seedData() block in the old server/storage.ts,
-- with one difference that is the whole point of the migration: every row is
-- owned by an explicit user. The demo login is dev@scenographist.test /
-- "devpassword" (bcrypt hash below, cost 10).
--
-- Apply with:  npm run db:seed
--
-- Deliberately kept OUT of migrations/ so `db:migrate:remote` can never apply
-- it to production: it opens with DELETE statements.

DELETE FROM breakdowns;
DELETE FROM scene_commands;
DELETE FROM takes;
DELETE FROM scene_operations;
DELETE FROM scenes;
DELETE FROM generation_jobs;
DELETE FROM chat_messages;
DELETE FROM project_versions;
DELETE FROM project_chats;
DELETE FROM tasks;
DELETE FROM sprints;
DELETE FROM projects;
DELETE FROM sessions;
DELETE FROM users WHERE id = 'user-dev';

INSERT INTO users (
  id, email, password_hash, first_name, last_name,
  auth_provider, subscription_tier, subscription_status, created_at, updated_at
) VALUES (
  'user-dev',
  'dev@scenographist.test',
  '$2b$10$/f.WLs4LJVvq.W4TmTQRU.HIX5YqloSA7pZSKDRiHZtFVfLYzWNWi',
  'Dev',
  'User',
  'email',
  'production',
  'active',
  '2026-01-01T00:00:00Z',
  '2026-01-01T00:00:00Z'
);

INSERT INTO projects (id, user_id, title, category, chat_type, status, design_intent, spatial_constraints, created_at, updated_at) VALUES
  ('proj-1', 'user-dev', 'Hamlet Stage Design', 'stage-design', 'studio', 'active',
   '{"styles":["minimalist","dramatic"],"mood":"Dark, introspective, timeless","colorPalette":"Deep blacks, muted grays, gold accents","budgetLevel":"high"}',
   '{"width":15,"depth":12,"height":8,"audienceCapacity":500}',
   '2026-01-15T10:30:00Z', '2026-01-18T14:22:00Z'),

  ('proj-2', 'user-dev', 'Modern Loft Interior', 'interior-design', 'concept', 'draft',
   '{"styles":["industrial","contemporary"],"mood":"Open, airy, urban sophistication","colorPalette":"Concrete grays, warm woods, copper","budgetLevel":"medium"}',
   '{"width":8,"depth":12,"height":4}',
   '2026-01-10T09:00:00Z', '2026-01-16T11:45:00Z'),

  ('proj-3', 'user-dev', 'Sci-Fi Film Set', 'film-scenography', 'production', 'active',
   '{"styles":["futuristic","cyberpunk"],"mood":"High-tech dystopia, neon-lit","colorPalette":"Neon blues, purples, chrome","budgetLevel":"unlimited"}',
   '{"width":25,"depth":30,"height":12}',
   '2026-01-05T15:20:00Z', '2026-01-18T09:15:00Z'),

  ('proj-4', 'user-dev', 'Sustainable Pavilion', 'architecture-concept', 'studio', 'completed',
   '{"styles":["organic","sustainable"],"mood":"Natural harmony, eco-conscious","colorPalette":"Earth tones, living green, natural wood","budgetLevel":"high"}',
   '{"width":20,"depth":20,"height":6,"audienceCapacity":200}',
   '2025-12-20T08:00:00Z', '2026-01-12T16:30:00Z'),

  ('proj-5', 'user-dev', 'Concert Stage Concept', 'set-design', 'concept', 'active',
   '{"styles":["dynamic","immersive"],"mood":"Energetic, festival atmosphere","colorPalette":"Vibrant gradients, LED displays","budgetLevel":"medium"}',
   '{"width":40,"depth":20,"height":15,"audienceCapacity":10000}',
   '2026-01-08T12:00:00Z', '2026-01-17T18:00:00Z');

INSERT INTO project_chats (id, project_id, user_id, title, created_at, updated_at) VALUES
  ('chat-1', 'proj-1', 'user-dev', 'Initial Stage Concepts', '2026-01-15T10:30:00Z', '2026-01-15T10:35:00Z'),
  ('chat-2', 'proj-1', 'user-dev', 'Lighting Design Ideas',  '2026-01-16T09:00:00Z', '2026-01-16T11:30:00Z'),
  ('chat-3', 'proj-1', 'user-dev', 'Props and Furniture',    '2026-01-17T14:00:00Z', '2026-01-17T15:45:00Z'),
  ('chat-4', 'proj-2', 'user-dev', 'Loft Layout Discussion', '2026-01-10T09:00:00Z', '2026-01-10T10:30:00Z'),
  ('chat-5', 'proj-3', 'user-dev', 'Chase Scene Environment','2026-01-05T15:20:00Z', '2026-01-05T15:28:00Z'),
  ('chat-6', 'proj-3', 'user-dev', 'Neon Signage Designs',   '2026-01-12T10:00:00Z', '2026-01-12T12:00:00Z');

INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, outputs, created_at) VALUES
  ('msg-1', 'chat-1', 'proj-1', 'user-dev', 'user',
   'Generate a minimal stage design for Hamlet with strong vertical elements and dramatic lighting.',
   NULL, '2026-01-15T10:32:00Z'),

  ('msg-2', 'chat-1', 'proj-1', 'user-dev', 'assistant',
   'I''ve generated several concept renders for your Hamlet stage design. The designs feature tall monolithic structures that create a sense of isolation and psychological depth. The lighting scheme uses sharp contrasts with pools of light against deep shadows.',
   '[{"id":"out-1","type":"image","url":"https://images.unsplash.com/photo-1507924538820-ede94a04019d?w=800&q=80","prompt":"Minimalist stage design, Hamlet, vertical monoliths, dramatic side lighting, dark atmosphere","resolution":"2048x2048"},{"id":"out-2","type":"image","url":"https://images.unsplash.com/photo-1503095396549-807759245b35?w=800&q=80","prompt":"Theatre stage, abstract geometric forms, chiaroscuro lighting, theatrical drama","resolution":"2048x2048"}]',
   '2026-01-15T10:35:00Z'),

  ('msg-5', 'chat-5', 'proj-3', 'user-dev', 'user',
   'Create a cyberpunk cityscape interior for a chase scene. Needs multiple levels and escape routes.',
   NULL, '2026-01-05T15:22:00Z'),

  ('msg-6', 'chat-5', 'proj-3', 'user-dev', 'assistant',
   'Here are the initial concepts for your cyberpunk chase scene set. I''ve incorporated multi-level platforms, neon signage, and various escape routes including fire escapes and maintenance tunnels.',
   '[{"id":"out-4","type":"image","url":"https://images.unsplash.com/photo-1545486332-9e0999c535b2?w=800&q=80","prompt":"Cyberpunk interior, neon lights, multi-level platforms, futuristic marketplace","resolution":"4096x2160"}]',
   '2026-01-05T15:28:00Z');

INSERT INTO project_versions (id, project_id, user_id, version, model_version, description, timestamp) VALUES
  ('ver-1', 'proj-1', 'user-dev', 1, 'Scenographist v2.1', 'Initial concept renders',        '2026-01-15T10:35:00Z'),
  ('ver-2', 'proj-1', 'user-dev', 2, 'Scenographist v2.1', 'Added 3D CAD model with throne', '2026-01-15T11:05:00Z'),
  ('ver-3', 'proj-1', 'user-dev', 3, 'Scenographist v2.2', 'Refined lighting and materials', '2026-01-18T14:22:00Z'),
  ('ver-4', 'proj-3', 'user-dev', 1, 'Scenographist v2.0', 'Initial cyberpunk concepts',     '2026-01-05T15:28:00Z'),
  ('ver-5', 'proj-3', 'user-dev', 2, 'Scenographist v2.1', 'Added walkthrough video',        '2026-01-18T09:15:00Z');

INSERT INTO sprints (id, user_id, name, goal, start_date, end_date, status) VALUES
  ('sprint-1', 'user-dev', 'Sprint 1 - Foundation', 'Complete initial design concepts for all active projects', '2026-01-13T00:00:00Z', '2026-01-27T00:00:00Z', 'active'),
  ('sprint-2', 'user-dev', 'Sprint 2 - Refinement', 'Finalize CAD exports and high-fidelity renders',           '2026-01-27T00:00:00Z', '2026-02-10T00:00:00Z', 'planning');

INSERT INTO tasks (id, user_id, project_id, sprint_id, title, description, status, priority, assignee, due_date, tags, story_points, created_at, updated_at) VALUES
  ('task-1', 'user-dev', 'proj-1', 'sprint-1', 'Review Hamlet lighting concepts', 'Review the initial lighting concepts and provide feedback on dramatic shadows', 'in-progress', 'high', 'Alex Chen', '2026-01-20T00:00:00Z', '["lighting","review"]', 3, '2026-01-15T10:00:00Z', '2026-01-18T14:00:00Z'),
  ('task-2', 'user-dev', 'proj-1', 'sprint-1', 'Export CAD files for stage model', 'Generate DXF and OBJ exports for the Hamlet stage model', 'todo', 'medium', 'Alex Chen', '2026-01-22T00:00:00Z', '["cad","export"]', 2, '2026-01-16T09:00:00Z', '2026-01-16T09:00:00Z'),
  ('task-3', 'user-dev', 'proj-3', 'sprint-1', 'Finalize cyberpunk neon palette', 'Select final neon color palette for the chase scene set', 'review', 'high', 'Jordan Lee', '2026-01-19T00:00:00Z', '["color","design"]', 2, '2026-01-14T11:00:00Z', '2026-01-18T16:00:00Z'),
  ('task-4', 'user-dev', 'proj-3', 'sprint-1', 'Create walkthrough animation', 'Generate a 60-second walkthrough animation for client presentation', 'todo', 'urgent', 'Jordan Lee', '2026-01-21T00:00:00Z', '["animation","video"]', 5, '2026-01-17T08:00:00Z', '2026-01-17T08:00:00Z'),
  ('task-5', 'user-dev', 'proj-4', 'sprint-1', 'Research sustainable materials', 'Research eco-friendly materials for the sustainable pavilion project', 'done', 'medium', 'Sam Rivera', NULL, '["research","materials"]', 3, '2026-01-10T10:00:00Z', '2026-01-15T12:00:00Z'),
  ('task-6', 'user-dev', 'proj-2', NULL, 'Update loft interior mood board', 'Add new industrial inspiration images to the mood board', 'backlog', 'low', NULL, NULL, '["mood-board","inspiration"]', 1, '2026-01-12T14:00:00Z', '2026-01-12T14:00:00Z'),
  ('task-7', 'user-dev', 'proj-5', 'sprint-1', 'Client meeting preparation', 'Prepare presentation materials for the concert stage concept review', 'todo', 'high', 'Alex Chen', '2026-01-23T00:00:00Z', '["meeting","presentation"]', 2, '2026-01-18T09:00:00Z', '2026-01-18T09:00:00Z'),
  ('task-8', 'user-dev', 'proj-1', 'sprint-1', 'Fix 3D model texture mapping', 'Resolve texture stretching issues on curved surfaces', 'in-progress', 'medium', 'Sam Rivera', NULL, '["3d","bug-fix"]', 3, '2026-01-17T15:00:00Z', '2026-01-18T11:00:00Z');

-- Scene-workspace sample: measured boxes, not finished asset geometry.
INSERT INTO projects(id,user_id,title,category,chat_type,status,spatial_constraints,created_at,updated_at) VALUES ('proj-orbital-opera','user-dev','Orbital Opera','stage-design','concept','active','{"width":24,"depth":18,"height":12}',datetime('now'),datetime('now'));
INSERT INTO scenes(id,user_id,project_id,title,discipline,bounds,graph,revision,created_at,updated_at) VALUES ('scene-orbital-opera','user-dev','proj-orbital-opera','Orbital Opera, main stage','stage','{"width": 24, "depth": 18, "height": 12}','{"id": "scene-orbital-opera", "projectId": "proj-orbital-opera", "title": "Orbital Opera, main stage", "discipline": "stage", "bounds": {"width": 24, "depth": 18, "height": 12}, "revision": 0, "settings": {}, "objects": [{"id": "opera-object-1", "parentId": null, "name": "Ring truss", "group": "set", "role": "Ring truss", "kind": "box", "params": {}, "position": {"x": -8, "y": 0.5, "z": -5}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-2", "parentId": null, "name": "Stepped platform A", "group": "set", "role": "Stepped platform A", "kind": "box", "params": {}, "position": {"x": -4, "y": 0.5, "z": -5}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-3", "parentId": null, "name": "Stepped platform B", "group": "set", "role": "Stepped platform B", "kind": "box", "params": {}, "position": {"x": 0, "y": 0.5, "z": -5}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-4", "parentId": null, "name": "Proscenium frame", "group": "set", "role": "Proscenium frame", "kind": "box", "params": {}, "position": {"x": 4, "y": 0.5, "z": -5}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-5", "parentId": null, "name": "Orchestra pit", "group": "set", "role": "Orchestra pit", "kind": "box", "params": {}, "position": {"x": 8, "y": 0.5, "z": -5}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-6", "parentId": null, "name": "Chorus riser", "group": "set", "role": "Chorus riser", "kind": "box", "params": {}, "position": {"x": -8, "y": 0.5, "z": -1}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-7", "parentId": null, "name": "Entrance left", "group": "set", "role": "Entrance left", "kind": "box", "params": {}, "position": {"x": -4, "y": 0.5, "z": -1}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-8", "parentId": null, "name": "Entrance right", "group": "set", "role": "Entrance right", "kind": "box", "params": {}, "position": {"x": 0, "y": 0.5, "z": -1}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-9", "parentId": null, "name": "Steel portal", "group": "set", "role": "Steel portal", "kind": "box", "params": {}, "position": {"x": 4, "y": 0.5, "z": -1}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-10", "parentId": null, "name": "Lighting tower left", "group": "lights", "role": "Lighting tower left", "kind": "box", "params": {}, "position": {"x": 8, "y": 0.5, "z": -1}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-11", "parentId": null, "name": "Lighting tower right", "group": "lights", "role": "Lighting tower right", "kind": "box", "params": {}, "position": {"x": -8, "y": 0.5, "z": 3}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-12", "parentId": null, "name": "Figure 1.75 m", "group": "people", "role": "Figure 1.75 m", "kind": "box", "params": {}, "position": {"x": -4, "y": 0.875, "z": 3}, "size": {"width": 1, "depth": 1, "height": 1.75}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-13", "parentId": null, "name": "Camera position", "group": "cameras", "role": "Camera position", "kind": "box", "params": {}, "position": {"x": 0, "y": 0.5, "z": 3}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}, {"id": "opera-object-14", "parentId": null, "name": "World marker", "group": "world", "role": "World marker", "kind": "box", "params": {}, "position": {"x": 4, "y": 0.5, "z": 3}, "size": {"width": 1, "depth": 1, "height": 1}, "rotation": {"x": 0, "y": 0, "z": 0}, "status": "blockout", "provenance": "exact", "asset": null, "material": "grey blockout", "notes": "Measured placeholder box, not a generated mesh", "visible": true, "locked": false}]}',0,datetime('now'),datetime('now'));
