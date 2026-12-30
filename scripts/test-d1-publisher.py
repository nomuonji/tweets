import sqlite3
import time
import unittest
from pathlib import Path

SCHEMA=Path(__file__).resolve().parents[1]/"db/d1/operational/0002_publisher.sql"
NOW=int(time.time()*1000)
class PublisherTest(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys=ON")
        for _ in range(2):
            self.db.executescript(SCHEMA.read_text())
            self.db.executescript((SCHEMA.parent/"0003_source_fence.sql").read_text())
            self.db.executescript((SCHEMA.parent/"0004_checkpoint_guard.sql").read_text())
        self.db.execute("INSERT INTO publisher_accounts VALUES(?,?,?,?,?,?,?,?)",("a","{}","fixture-encrypted","r1",1,2,None,0))
        self.add("d1","one")
        self.add("d2","two")
    def tearDown(self): self.db.close()
    def add(self,id,text,version=2):
        self.db.execute("INSERT INTO publisher_drafts VALUES(?,?,?,?,?,?,?,?,?)",(id,"a","{}",text,"r1",version,"2026-12-10",0,"ready"))
    def activate(self): self.db.execute("UPDATE publisher_control SET source_fence_verified=1,mode='active' WHERE id=1")
    def claim(self,id,draft="d1",slot=NOW,epoch=1):
        self.db.execute("INSERT INTO publisher_attempts(id,epoch,account_id,slot_ms,draft_id,phase,lease_until_ms,started_at_ms) VALUES(?,?,?,?,?,'claimed',?,?)",(id,epoch,"a",slot,draft,NOW+600000,NOW))
    def checkpoint(self,id): self.db.execute("UPDATE publisher_attempts SET phase='publishing' WHERE id=?",(id,))
    def receipt(self,id,draft="d1",text="one"):
        self.db.execute("INSERT INTO publisher_receipts VALUES(?,?,?,?,?,?,?)",("threads_1","a",draft,id,text,NOW+1,'{"id":"threads_1"}'))
    def test_shadow_and_activation(self):
        with self.assertRaises(sqlite3.IntegrityError): self.claim("t")
        with self.assertRaises(sqlite3.IntegrityError): self.db.execute("UPDATE publisher_control SET mode='active'")
        self.db.execute("UPDATE publisher_accounts SET credential_box=NULL")
        with self.assertRaises(sqlite3.IntegrityError): self.activate()
    def test_claim_and_atomic_finalize(self):
        self.activate(); self.claim("t"); self.checkpoint("t"); self.receipt("t")
        self.assertEqual(self.db.execute("SELECT state FROM publisher_drafts WHERE id='d1'").fetchone()[0],"published")
        self.assertEqual(self.db.execute("SELECT last_slot_ms FROM publisher_accounts").fetchone()[0],NOW)
        self.assertEqual(self.db.execute("SELECT post_id FROM publisher_outbox").fetchone()[0],"threads_1")
        with self.assertRaises(sqlite3.IntegrityError): self.claim("next","d2")
    def test_single_inflight_and_ambiguous(self):
        self.activate(); self.claim("t")
        with self.assertRaises(sqlite3.IntegrityError): self.claim("t2","d2",NOW-1000)
        self.checkpoint("t"); self.db.execute("UPDATE publisher_attempts SET phase='ambiguous' WHERE id='t'")
        with self.assertRaises(sqlite3.IntegrityError): self.db.execute("UPDATE publisher_attempts SET phase='claimed' WHERE id='t'")
        with self.assertRaises(sqlite3.IntegrityError): self.claim("t2","d2",NOW-1000)
        self.receipt("t")
    def test_fence_old_version_duplicate_and_stale(self):
        self.activate(); self.add("old","old",1)
        for id,draft,slot,epoch in [("old","old",NOW,1),("epoch","d1",NOW,2),("late","d1",NOW-21600001,1),("future","d1",NOW+1,1)]:
            with self.assertRaises(sqlite3.IntegrityError): self.claim(id,draft,slot,epoch)
        self.db.execute("INSERT INTO publisher_receipts VALUES(?,?,?,?,?,?,?)",("prior","a",None,None,"one",NOW-1,None))
        with self.assertRaises(sqlite3.IntegrityError): self.claim("dupe")
        self.db.execute("UPDATE publisher_accounts SET dirty=1")
        with self.assertRaises(sqlite3.IntegrityError): self.claim("dirty","d2")
    def test_revocation_between_claim_and_post(self):
        self.activate(); self.claim("t"); self.db.execute("UPDATE publisher_accounts SET enabled=0")
        with self.assertRaises(sqlite3.IntegrityError): self.checkpoint("t")
        self.assertEqual(self.db.execute("SELECT phase FROM publisher_attempts").fetchone()[0],"claimed")
    def test_invalid_receipt_and_atomic_rollback(self):
        self.activate(); self.claim("t")
        with self.assertRaises(sqlite3.IntegrityError): self.receipt("t")
        self.checkpoint("t")
        with self.assertRaises(sqlite3.IntegrityError): self.receipt("t",text="wrong")
        self.assertEqual(self.db.execute("SELECT count(*) FROM publisher_outbox").fetchone()[0],0)
        self.assertEqual(self.db.execute("SELECT state FROM publisher_drafts WHERE id='d1'").fetchone()[0],"publishing")
    def test_source_mutation_blocks_claim_and_stale_snapshot(self):
        self.activate()
        self.db.execute("INSERT INTO publisher_source_mutations(id,account_id,draft_id,opened_at_ms) VALUES('m','a','d1',?)",(NOW,))
        self.assertEqual(self.db.execute("SELECT dirty FROM publisher_accounts").fetchone()[0],1)
        with self.assertRaises(sqlite3.IntegrityError): self.claim("t")
        with self.assertRaises(sqlite3.IntegrityError): self.db.execute("INSERT INTO publisher_snapshots VALUES('s',1,'now',1,2,0)")
        self.db.execute("UPDATE publisher_source_mutations SET closed_at_ms=?",(NOW,))
        with self.assertRaises(sqlite3.IntegrityError): self.db.execute("INSERT INTO publisher_snapshots VALUES('s',0,'now',1,2,0)")
        self.db.execute("INSERT INTO publisher_snapshots VALUES('s',1,'now',1,2,0)")
    def test_source_mutation_cannot_edit_claimed_draft(self):
        self.activate(); self.claim("t")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO publisher_source_mutations(id,account_id,draft_id,opened_at_ms) VALUES('m','a','d1',?)",(NOW,))
    def test_checkpoint_cannot_send_after_lease_expiry(self):
        self.activate();self.claim("t")
        self.db.execute("UPDATE publisher_attempts SET lease_until_ms=1 WHERE id='t'")
        with self.assertRaises(sqlite3.IntegrityError): self.checkpoint("t")
    def test_operational_inventory_uses_selective_queue_counts(self):
        # Execute the actual Worker query, not a duplicate optimized query.
        import re
        worker=(SCHEMA.parents[3]/"workers/d1-operational-shadow/publisher.mjs").read_text()
        query=re.search(r'const rows=await all\(db,`(SELECT a\.id,a\.account_json,a\.enabled,a\.dirty,a\.character_version,a\.last_slot_ms,[\s\S]*?ORDER BY a\.id)`\);',worker)
        self.assertIsNotNone(query)
        current=query.group(1)
        old="""SELECT a.id,a.account_json,a.enabled,a.dirty,a.character_version,a.last_slot_ms,
        COUNT(CASE WHEN d.state='ready' AND d.character_version=a.character_version THEN 1 END) AS usable,
        COUNT(CASE WHEN d.state IN ('claimed','publishing','ambiguous') THEN 1 END) AS locked
        FROM publisher_accounts a LEFT JOIN publisher_drafts d ON d.account_id=a.id GROUP BY a.id ORDER BY a.id"""
        plan="\n".join(row[3] for row in self.db.execute("EXPLAIN QUERY PLAN "+current))
        self.assertRegex(plan,r"USING COVERING INDEX idx_publisher_queue \(account_id=\? AND state=\? AND character_version=\?\)")
        self.assertRegex(plan,r"USING COVERING INDEX idx_publisher_queue \(account_id=\? AND state=\?\)")
        def measure(sql):
            steps=0
            def count_step():
                nonlocal steps
                steps+=1
                return 0
            self.db.set_progress_handler(count_step,1)
            try: return self.db.execute(sql).fetchall(),steps
            finally: self.db.set_progress_handler(None,0)
        # Normal 50-account bound, then retained disabled/historical accounts.
        # Include zero-draft accounts, terminal history, stale ready versions,
        # and all locked states even when their version differs from current.
        for accounts,history in [(50,500),(250,200),(250,0)]:
            with self.subTest(accounts=accounts,history=history):
                self.db.execute("DELETE FROM publisher_drafts")
                self.db.execute("DELETE FROM publisher_accounts")
                for i in range(accounts):
                    aid=f"a{i:03d}";version=2+i%3
                    self.db.execute("INSERT INTO publisher_accounts VALUES(?,?,?,?,?,?,?,?)",(aid,"{}",None,"r1",i%2,version,None,int(i%3==0)))
                    if i==0: continue
                    states=[("ready",version),("ready",version-1),("claimed",version),("publishing",version-1),("ambiguous",version-1),("published",version),("failed",version),("cancelled",version-1)]
                    states.extend((("published","cancelled","failed")[j%3],1+j%version) for j in range(history))
                    self.db.executemany("INSERT INTO publisher_drafts VALUES(?,?,?,?,?,?,?,?,?)",[(f"{aid}-{j}",aid,"{}","fixture","r1",v,"2026-12-10",0,state) for j,(state,v) in enumerate(states)])
                before,old_steps=measure(old);after,new_steps=measure(current)
                self.assertEqual(before,after)
                self.assertEqual(after[0][-2:],(0,0))
                self.assertTrue(all(row[-2:]==(1,3) for row in after[1:]))
                if history: self.assertLess(new_steps,old_steps/5)
                # VM instructions are a local SQLite measure, not D1 rows_read.
                print(f"Operational inventory fixture: {accounts} accounts x {history} old drafts: SQLite steps {old_steps} -> {new_steps}")
        self.db.execute("DELETE FROM publisher_drafts")
        before,old_steps=measure(old);after,new_steps=measure(current)
        self.assertEqual(before,after)
        self.assertTrue(all(row[-2:]==(0,0) for row in after))
if __name__=="__main__": unittest.main()
