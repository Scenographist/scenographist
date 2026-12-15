"""Replay the recorded migration bytes over synthetic pre-existing rows."""
import hashlib
import json
import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[3]
history = json.loads((root / "deployment/migration-history.json").read_text())
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")

for migration in history["d1"]:
    name = migration["name"]
    raw = (root / "migrations" / name).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == migration["sha256"], name
    if name.startswith("0024"):
        db.executescript("""
            INSERT INTO users(id, stripe_customer_id, subscription_tier, subscription_event_at)
            VALUES ('owner', 'synthetic-customer', 'studio', 60);
            INSERT INTO stripe_events(id,type,created,processed_at)
            VALUES ('receipt','customer.subscription.updated',60,'2026-12-14');
            INSERT INTO projects(id,user_id,title,category,chat_type)
            VALUES ('project','owner','Fixture','stage-design','concept');
            INSERT INTO scenes(id,user_id,project_id,title,discipline,bounds,graph,created_at,updated_at)
            VALUES ('scene','owner','project','Fixture','stage','{}','{}','2026-12-14','2026-12-14');
            INSERT INTO export_packages(id,user_id,scene_id,kind,snapshot,status,r2_prefix)
            VALUES ('package','owner','scene','engine','{}','succeeded','synthetic');
        """)
    if name.startswith("0026"):
        db.executescript("""
            INSERT INTO export_dispatches(package_id,user_id,request_id,state,total,sent)
            VALUES ('package','owner','old-dispatch','dispatched',2,2);
            INSERT INTO export_repairs(id,package_id,target,reason,detail,attempts)
            VALUES ('repair','package','old-file','lost_file','original diagnostic',2);
        """)
    db.executescript(raw.decode())

assert db.execute("SELECT subscription_tier, subscription_event_at FROM users").fetchall() == [("studio", 60)]
assert db.execute("SELECT id,created,claim FROM stripe_events").fetchall() == [("receipt", 60, None)]
assert db.execute("SELECT count(*) FROM stripe_pending_events").fetchone() == (0,)
assert db.execute("SELECT status,take_source FROM export_packages").fetchall() == [("succeeded", None)]
assert db.execute("SELECT request_id,state,total,sent FROM export_dispatches").fetchall() == [("old-dispatch", "dispatched", 2, 2)]
assert db.execute("SELECT reason,detail,attempts FROM export_repairs").fetchall() == [("lost_file", "original diagnostic", 2)]
db.execute("INSERT INTO export_repairs(id,package_id,target,reason) VALUES ('cleanup','package','cleanup:missing','cleanup')")
assert db.execute("PRAGMA foreign_key_check").fetchall() == []
print("Recorded D1 history passes: pre-existing subscription, Stripe receipt, completed export, dispatch and repair retained. Cleanup accepted.")
