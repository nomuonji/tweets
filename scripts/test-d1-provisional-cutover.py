import sqlite3,unittest,json,time
from pathlib import Path
BASE=Path(__file__).resolve().parents[1]/"db/d1/operational"
NOW=int(time.time()*1000)
T="2026-12-11T00:00:00.000Z"
class Cutover(unittest.TestCase):
 def setUp(self):
  self.db=sqlite3.connect(":memory:")
  self.db.execute("PRAGMA foreign_keys=ON")
  for n in ("0002_publisher.sql","0003_source_fence.sql","0004_checkpoint_guard.sql","0006_document_shadow.sql","0007_data_transaction_engine.sql"):
   self.db.executescript((BASE/n).read_text())
  self.db.execute("INSERT INTO publisher_accounts VALUES(?,?,?,?,?,?,?,?)",("a",json.dumps({"platform":"threads","handle":"example","created_at":T}),"encrypted","r1",1,2,None,0))
  self.db.execute("UPDATE publisher_control SET mode='active',source_fence_verified=1")
  self.seed("accounts","a",{"concept":"original","character_version":2})
  self.seed("strategy_preparation","s",{"revision":1})
  self.seed("drafts","old",{"status":"scheduled"})
  self.db.executescript((BASE/"0009_provisional_live_cutover.sql").read_text())
  self.db.execute("INSERT INTO data_cutover VALUES(1,?,3,'pending')",(T,))
  self.db.commit()
 def tearDown(self):self.db.close()
 def seed(self,p,id,v):self.db.execute("INSERT INTO document_shadow VALUES(?,?,?,?,?,?)",(p,id,json.dumps(v),"a"*64,T,T))
 def get(self,p,id):return self.db.execute("SELECT payload_json,revision FROM data_live_documents WHERE collection_path=? AND id=?",(p,id)).fetchone()
 def mutation(self,p,id,payload=None,revision=None):
  return {"path":p,"id":id,"op":"delete" if payload is None else "set","expectedRevision":revision,**({"payload":json.dumps(payload),"createdAt":T} if payload is not None else {})}
 def commit(self,id,mutations,checks=None):
  with self.db:
   self.db.execute("INSERT INTO data_commit_guards VALUES(?,?,?,?)",(id,2,json.dumps(checks or {}),json.dumps(mutations)))
   for m in mutations:
    if m["path"]=="drafts":continue
    if m["op"]=="delete":self.db.execute("DELETE FROM data_documents WHERE collection_path=? AND id=?",(m["path"],m["id"]))
    else:self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?) ON CONFLICT(collection_path,id) DO UPDATE SET payload_json=excluded.payload_json,revision=excluded.revision",(m["path"],m["id"],m["payload"],id,T,T))
   self.db.execute("DELETE FROM data_commit_guards WHERE id=?",(id,))
 def draft(self,id="d",version=2):return {"id":id,"target_account_id":"a","target_platform":"threads","text":"hello","hashtags":["one","#two"],"character_version":version,"status":"scheduled","created_at":T,"updated_at":T}
 def test_overlay_and_frozen_base(self):
  self.assertEqual(self.db.execute("SELECT mode FROM data_store_control").fetchone()[0],"active")
  self.assertEqual(json.loads(self.get("strategy_preparation","s")[0])["revision"],1)
  self.assertIsNone(self.get("drafts","old"))
  self.commit("c1",[self.mutation("strategy_preparation","s",{"revision":2},T)])
  self.assertEqual(json.loads(self.get("strategy_preparation","s")[0])["revision"],2)
  self.commit("c2",[self.mutation("strategy_preparation","s",None,"c1")])
  self.assertIsNone(self.get("strategy_preparation","s"))
  with self.assertRaises(sqlite3.IntegrityError):self.seed("strategy_preparation","new",{})
  with self.assertRaises(sqlite3.IntegrityError):self.db.execute("UPDATE document_shadow SET payload_json='{}'")
 def test_draft_atomicity_and_receipt(self):
  d=self.draft()
  self.commit("c1",[self.mutation("drafts","d",d),self.mutation("buzz_harness_runs","h",{"status":"consumed"})])
  self.assertEqual(self.db.execute("SELECT full_text,state FROM publisher_drafts").fetchone(),("hello #one #two","ready"))
  self.assertEqual(json.loads(self.get("buzz_harness_runs","h")[0])["status"],"consumed")
  with self.assertRaises(sqlite3.IntegrityError):self.commit("c2",[self.mutation("drafts","bad",self.draft("bad",1)),self.mutation("buzz_harness_runs","h",{"status":"bad"},"c1")])
  self.assertEqual(json.loads(self.get("buzz_harness_runs","h")[0])["status"],"consumed")
  self.db.execute("INSERT INTO publisher_attempts(id,epoch,account_id,slot_ms,draft_id,phase,lease_until_ms,started_at_ms) VALUES('t',1,'a',?,'d','claimed',?,?)",(NOW,NOW+600000,NOW))
  self.db.commit()
  self.assertEqual(json.loads(self.get("drafts","d")[0])["status"],"publishing")
  with self.assertRaises(sqlite3.IntegrityError):self.commit("c3",[self.mutation("drafts","d",None,"c1:claimed")])
  self.db.execute("UPDATE publisher_attempts SET phase='publishing' WHERE id='t'")
  self.db.execute("INSERT INTO publisher_receipts VALUES('post','a','d','t','hello #one #two',?,?)",(NOW,json.dumps({"id":"post","source_draft_id":"d","created_at":T})))
  self.assertIsNone(self.get("drafts","d"))
  self.assertEqual(json.loads(self.get("posts","post")[0])["source_draft_id"],"d")
  with self.assertRaises(sqlite3.IntegrityError):self.commit("c4",[self.mutation("drafts","d",d)])
 def test_account_read_and_legacy_fence(self):
  a=json.loads(self.get("accounts","a")[0]);self.assertEqual(a["concept"],"original");self.assertEqual(a["__d1_publisher_box"],"encrypted")
  with self.assertRaises(sqlite3.IntegrityError):self.commit("a",[self.mutation("accounts","a",a,T)])
  a.update({"__d1_account_credentials":{"ciphertext":"fixture"},"__d1_publisher_box":"encrypted-new","autoPostEnabled":True,"postSchedule":["12:00"],"character_version":3,"platform":"threads","handle":"example","connected":True,"concept":"changed"})
  self.commit("a2",[self.mutation("accounts","a",a,T)])
  self.assertEqual(self.db.execute("SELECT character_version,credential_box FROM publisher_accounts").fetchone(),(3,"encrypted-new"))
  self.assertEqual(json.loads(self.get("accounts","a")[0])["concept"],"changed")
  self.assertEqual(json.loads(self.get("accounts","a")[0])["character_version"],3)
  self.assertEqual(json.loads(self.get("accounts","a")[0])["__d1_publisher_box"],"encrypted-new")
  with self.assertRaises(sqlite3.IntegrityError):self.commit("a3",[self.mutation("accounts","a",{**a,"token_meta":{"access_token":"secret"}},"a2")])
  with self.assertRaises(sqlite3.IntegrityError):self.db.execute("INSERT INTO publisher_source_mutations(id,account_id,opened_at_ms) VALUES('m','a',?)",(NOW,))
  with self.assertRaises(sqlite3.IntegrityError):self.db.execute("INSERT INTO publisher_snapshots VALUES('s',0,'now',1,1,0)")
if __name__=="__main__":unittest.main()
