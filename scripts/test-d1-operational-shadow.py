import sqlite3
import json
from pathlib import Path
import unittest

SCHEMA = Path(__file__).resolve().parents[1] / "db/d1/operational/0001_shadow.sql"

class OperationalShadowTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(SCHEMA.read_text())
        self.db.executescript(SCHEMA.read_text())  # idempotent schema
    def tearDown(self):
        self.db.close()
    def add(self, id, payload, update):
        self.db.execute("""INSERT INTO drafts_shadow(id,payload_json,source_update_time,source_create_time)
          VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,
          source_update_time=excluded.source_update_time WHERE excluded.source_update_time>drafts_shadow.source_update_time""",
          (id,json.dumps(payload,ensure_ascii=False),update,update))
    def test_current_version_and_status(self):
        for id,status,v in [("current","scheduled",2),("old","scheduled",1),("locked","publishing",2),("failed","failed",2)]:
            self.add(id,dict(target_account_id="a",status=status,character_version=v,text="原文"),"2026-12-10T01:00:00.000001Z")
        self.db.execute("INSERT INTO schedule_accounts_shadow VALUES(?,?,?)",("a",'{"character_version":2}',"now"))
        rows=self.db.execute("""SELECT d.id FROM drafts_shadow d JOIN schedule_accounts_shadow a ON a.id=d.account_id
          WHERE d.status IN ('scheduled','draft') AND coalesce(d.character_version,1)=json_extract(a.payload_json,'$.character_version')""").fetchall()
        self.assertEqual(rows,[("current",)])
    def test_stale_snapshot_does_not_overwrite(self):
        self.add("a",{"text":"new","nested":{"null":None,"empty":[]}},"2026-12-10T01:00:00.000002Z")
        self.add("a",{"text":"old"},"2026-12-10T01:00:00.000001Z")
        row=self.db.execute("SELECT payload_json FROM drafts_shadow WHERE id='a'").fetchone()
        self.assertEqual(json.loads(row[0]),{"text":"new","nested":{"null":None,"empty":[]}})
    def test_receipt_overlap_detectable(self):
        self.add("draft-1",{"status":"scheduled"},"now")
        self.db.execute("INSERT INTO publish_receipts_shadow VALUES(?,?,?,?,?,?,?)",("post-1","a","draft-1","p","now","text","now"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM drafts_shadow d JOIN publish_receipts_shadow p ON p.source_draft_id=d.id").fetchone()[0],1)
    def test_reject_invalid_json(self):
        with self.assertRaises((sqlite3.IntegrityError, sqlite3.OperationalError)):
            # Generated JSON index evaluation can reject malformed JSON before the CHECK.
            self.db.execute("INSERT INTO drafts_shadow(id,payload_json,source_update_time,source_create_time) VALUES('a','not-json','now','now')")
        self.assertEqual(self.db.execute("SELECT count(*) FROM drafts_shadow").fetchone()[0],0)
if __name__=="__main__": unittest.main()
