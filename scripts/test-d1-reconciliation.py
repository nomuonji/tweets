import sqlite3,json,re,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/"db/d1/operational"
WORKER=(ROOT/"workers/d1-operational-shadow/reconciliation.mjs").read_text()
def sql(name):return re.search(r"export const "+name+r"=`([\s\S]*?)`;",WORKER).group(1)
class Reconciliation(unittest.TestCase):
 def setUp(self):
  self.db=sqlite3.connect(":memory:")
  for n in ("0002_publisher.sql","0003_source_fence.sql","0004_checkpoint_guard.sql","0006_document_shadow.sql","0007_data_transaction_engine.sql","0009_provisional_live_cutover.sql","0013_reconciliation_stage.sql"):
   self.db.executescript((BASE/n).read_text())
  self.t="2026-12-11T00:00:00.000000000Z";self.h="a"*64
  for i in ("same","changed","deleted","absent"):
   self.db.execute("INSERT INTO document_shadow VALUES(?,?,?,?,?,?)",("history",i,'{}',self.h,self.t,self.t))
  self.db.execute("INSERT INTO publisher_accounts VALUES(?,?,?,?,?,?,?,?)",("a",json.dumps({"platform":"threads","handle":"example","created_at":self.t}),"encrypted","r1",1,2,None,0))
  self.db.execute("UPDATE publisher_control SET mode='active',source_fence_verified=1")
  self.db.execute("INSERT INTO data_cutover VALUES(1,?,4,'pending')",(self.t,))
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("history","changed",'{"live":1}',"live",self.t,self.t))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("history","deleted","tombstone",self.t))
  self.db.execute("INSERT INTO reconciliation_init VALUES(1)")
  self.db.commit()
 def stage(self,rows):
  self.db.execute(sql("STAGE_SQL"),("history","history","history","history",self.t,json.dumps(rows),"history","history","history"))
 def row(self,i,h=None):
  return {"id":i,"revision":self.t,"created":self.t,"hash":h or self.h}
 def test_stage_readback_and_no_live_mutation(self):
  self.stage([self.row("same"),self.row("changed","b"*64),self.row("deleted"),self.row("missing"),{"id":"orphan","revision":None,"created":None,"hash":None}])
  rows=self.db.execute("SELECT id,source_sha256,baseline_sha256,overlay_revision,tombstone_revision FROM reconciliation_source ORDER BY id").fetchall()
  self.assertEqual(rows,[("changed","b"*64,self.h,"live",None),("deleted",self.h,self.h,None,"tombstone"),("missing",self.h,None,None,None),("orphan",None,None,None,None),("same",self.h,self.h,None,None)])
  self.db.execute(sql("ABSENT_SQL"),(self.t,"history","","zzzz"))
  self.assertEqual(self.db.execute("SELECT id FROM reconciliation_absent").fetchall(),[("absent",)])
  self.assertEqual(self.db.execute("SELECT payload_json FROM data_documents WHERE id='changed'").fetchone()[0],'{"live":1}')
  self.assertEqual(self.db.execute("SELECT revision FROM data_deleted_documents WHERE id='deleted'").fetchone()[0],"tombstone")
  self.assertIsNone(self.db.execute("SELECT id FROM data_live_documents WHERE id='missing'").fetchone())
  self.assertEqual(self.db.execute("SELECT count(*) FROM document_shadow").fetchone()[0],4)
  self.assertEqual(self.db.execute("SELECT parity_status FROM data_cutover").fetchone()[0],"pending")
 def test_overlap_conflict(self):
  self.stage([self.row("same")]);self.stage([self.row("same")])
  with self.assertRaises(sqlite3.IntegrityError):self.stage([self.row("same","b"*64)])
  self.assertEqual(self.db.execute("SELECT source_sha256 FROM reconciliation_source").fetchone()[0],self.h)
 def test_atomic_cursor_guard(self):
  p=("page","run","collection","history","","token",0,self.t,1)
  self.db.execute("INSERT INTO reconciliation_pages VALUES(?,?,?,?,?,?,?,?,?)",p)
  self.db.execute("UPDATE reconciliation_tasks SET cursor='token' WHERE kind='collection' AND path='history'")
  with self.assertRaises(sqlite3.IntegrityError):self.db.execute("INSERT INTO reconciliation_pages VALUES(?,?,?,?,?,?,?,?,?)",("other",*p[1:]))
  self.assertEqual(self.db.execute("SELECT count(*) FROM reconciliation_pages").fetchone()[0],1)
  self.assertEqual(self.db.execute("SELECT count(*) FROM reconciliation_tasks WHERE kind='parent' AND path=''").fetchone()[0],1)
if __name__=="__main__":unittest.main()
