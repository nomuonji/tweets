import sqlite3,unittest,json,time,subprocess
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
  if self._testMethodName in ("test_indexed_guard_cost_and_equivalence","test_account_date_index_cost","test_relay_recent_posts_order_and_cost","test_recent_post_ordered_query_cost"):
   self.db.executemany("INSERT INTO document_shadow VALUES(?,?,?,?,?,?)",[("baseline_history",f"{i:05d}",json.dumps({"account_id":str(i%100),"created_at":f"2026-12-{i%28+1:02d}T00:00:00Z","character_version":i%3+1}),"a"*64,T,T) for i in range(14000)])
  if self._testMethodName=="test_live_recent_posts_branch_topn":
   self.db.executemany("INSERT INTO document_shadow VALUES(?,?,?,?,?,?)",[("posts",f"{i:05d}",json.dumps({"account_id":str(i%10),"created_at":f"2026-12-{i%28+1:02d}T{i%24:02d}:00:00Z","character_version":i%3+1}),"a"*64,T,T) for i in range(14000)])
   for id,body in (
    ("tie-a",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("tie-z",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("replaced-high",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("removed-high",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("overlay-wins",{"account_id":"7","created_at":"2026-12-30T23:59:59Z","character_version":2}),
    ("null-date",{"account_id":"7","created_at":None,"character_version":2}),
    ("numeric-date",{"account_id":"7","created_at":1234,"character_version":2}),
    ("missing-date",{"account_id":"7","character_version":2}),
    ("numeric-account",{"account_id":7,"created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("text-version",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":"2"}),
    ("small-A",{"account_id":"small","created_at":"2026-12-01T00:00:00Z"})):
    self.seed("posts",id,body)
  if self._testMethodName=="test_snapshot_date_range_cost":
   from datetime import datetime,timedelta,timezone
   start=datetime(2025,12,1,tzinfo=timezone.utc)
   self.db.executemany("INSERT INTO document_shadow VALUES(?,?,?,?,?,?)",[("posts",f"{i:05d}",json.dumps({"account_id":str(i%10),"created_at":(start+timedelta(minutes=37*i)).isoformat()}),"a"*64,T,T) for i in range(14000)])
   self.seed("posts","replaced",{"created_at":"2026-11-24T12:00:00+00:00"})
   self.seed("posts","removed",{"created_at":"2026-11-24T12:00:00+09:00"})
   self.seed("posts","wrong-type",{"created_at":123})
  if self._testMethodName=="test_sparse_attribution_query_cost":
   self.db.executemany("INSERT INTO document_shadow VALUES(?,?,?,?,?,?)",[("posts",f"{i:05d}",json.dumps({"account_id":str(i%100),"created_at":T,**({"owned_content_item_id":"item-"+str(i%4),"draft_provenance":{"batchId":"batch-"+str(i%3)}} if i%113==0 else {})}),"a"*64,T,T) for i in range(14000)])
   self.seed("posts","old-owned",{"account_id":"7","owned_content_item_id":"item-old","draft_provenance":{"batchId":"batch-target"}})
   self.seed("posts","deleted-owned",{"account_id":"7","owned_content_item_id":"item-deleted","draft_provenance":{"batchId":"batch-target"}})
   self.seed("posts","empty-owned",{"account_id":"7","owned_content_item_id":""})
  self.db.executescript((BASE/"0009_provisional_live_cutover.sql").read_text())
  self.db.execute("INSERT INTO data_cutover VALUES(1,?,(SELECT COUNT(*) FROM document_shadow),'pending')",(T,))
  if self._testMethodName!="test_indexed_guard_cost_and_equivalence":
   self.db.executescript((BASE/"0011_indexed_commit_guard.sql").read_text())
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
 def test_id_cursor_and_keyed_delete_cost(self):
  self.db.executemany("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",[("history",f"{i:05d}",'{}',"r",T,T) for i in range(14000)])
  self.db.commit()
  def measured(sql,args):
   steps=[0]
   def progress():steps[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:rows=self.db.execute(sql,args).fetchall()
   finally:self.db.set_progress_handler(None,0)
   return rows,steps[0]
  old,cost_old=measured("SELECT id FROM data_live_documents WHERE collection_path=? ORDER BY id LIMIT 200 OFFSET 12000",("history",))
  new,cost_new=measured("SELECT id FROM data_live_documents WHERE collection_path=? AND id>? ORDER BY id LIMIT 200 OFFSET 0",("history","11999"))
  self.assertEqual(old,new)
  self.assertLess(cost_new,cost_old/5,(cost_old,cost_new))
  print(f"SQLite VM progress ticks (100 ops): OFFSET={cost_old}, keyset={cost_new}")
  # Execute the actual worker SQL, not a separate equivalent implementation.
  worker=(BASE.parents[2]/"workers/d1-operational-shadow/data-store.mjs").read_text()
  import re
  sql=re.search(r"`(DELETE FROM data_documents WHERE \(collection_path,id\) IN .*?)`",worker).group(1)
  mutations=json.dumps([{"path":"history","id":"12000","op":"delete"},{"path":"history","id":"12001","op":"set"}])
  plan=self.db.execute("EXPLAIN QUERY PLAN "+sql,(mutations,)).fetchall()
  self.assertTrue(any("SEARCH data_documents USING PRIMARY KEY" in p[3] for p in plan),plan)
  self.db.execute(sql,(mutations,))
  self.assertIsNone(self.get("history","12000"))
  self.assertIsNotNone(self.get("history","12001"))
  self.assertEqual(self.db.execute("SELECT COUNT(*) FROM data_documents WHERE collection_path='history'").fetchone()[0],13999)
 def test_indexed_guard_cost_and_equivalence(self):
  # The production baseline is frozen and almost entirely in document_shadow.
  # Compare identical actual trigger transactions before/after the migration.
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("baseline_history","00001",'{}',"new",T,T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("baseline_history","00002","gone",T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("baseline_history","00001","older-tombstone",T))
  self.commit("draft-seed",[self.mutation("drafts","d",self.draft())])
  cases=[("baseline_history","00000"),("baseline_history","00001"),("baseline_history","00002"),("baseline_history","missing"),("accounts","a"),("accounts","missing"),("drafts","d"),("drafts","old")]
  checks=[{"path":p,"id":i,"revision":(self.get(p,i) or (None,None))[1]} for p,i in cases]
  checks.extend({"path":"baseline_history","id":f"{i:05d}","revision":T} for i in range(100,200))
  def probe(doc_checks, mutations=(), epoch=2, generations=()):
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.execute("SAVEPOINT guard_cost")
   self.db.set_progress_handler(progress,100)
   try:
    self.db.execute("INSERT INTO data_commit_guards VALUES(?,?,?,?)",("cost-probe",epoch,json.dumps({"documents":doc_checks,"collections":generations}),json.dumps(mutations)))
    return True,ticks[0]
   except sqlite3.IntegrityError:
    return False,ticks[0]
   finally:
    self.db.set_progress_handler(None,0)
    self.db.execute("ROLLBACK TO guard_cost")
    self.db.execute("RELEASE guard_cost")
  def decisions():
   result=[probe(checks)[0],probe([],epoch=1)[0],probe([],generations=[{"path":"drafts","generation":-1}])[0]]
   for row in checks[:len(cases)]:
    result.extend([probe([row])[0],probe([{**row,"revision":"wrong"}])[0]])
   for row in checks[:4]:
    m=self.mutation(row["path"],row["id"],{"v":1},row["revision"])
    result.extend([probe([], [m])[0],probe([], [{**m,"expectedRevision":"wrong"}])[0]])
   return result
  old_decisions=decisions()
  ok,old=probe(checks);self.assertTrue(ok)
  self.db.executescript((BASE/"0011_indexed_commit_guard.sql").read_text())
  self.assertEqual(decisions(),old_decisions)
  self.assertEqual(old_decisions,[True,False,False]+[True,False]*12)
  ok,new=probe(checks);self.assertTrue(ok)
  self.assertLess(new,old/5,(old,new))
  print(f"CAS trigger SQLite VM ticks (100 ops): before={old}, after={new}")
 def test_account_date_index_cost(self):
  # Use the exact filter/order shape observed in D1 Insights and real live view.
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("baseline_history","00001",json.dumps({"account_id":"7","created_at":"2026-12-20T00:00:00Z"}),"r",T,T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("baseline_history","00007","r",T))
  sql="""SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents
    WHERE collection_path=? AND (json_type(payload_json,'$.account_id')='text' AND json_extract(payload_json,'$.account_id')=?)
    AND (json_type(payload_json,'$.created_at')='text' AND json_extract(payload_json,'$.created_at')>=?)
    AND json_type(payload_json,'$.created_at') IS NOT NULL ORDER BY json_extract(payload_json,'$.created_at') ASC,id ASC LIMIT ? OFFSET ?"""
  args=("baseline_history","7","2026-12-01",200,0)
  def measure():
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:return self.db.execute(sql,args).fetchall(),ticks[0]
   finally:self.db.set_progress_handler(None,0)
  before,old=measure()
  self.db.executescript((BASE/"0012_account_created_query_index.sql").read_text())
  after,new=measure()
  self.assertEqual(before,after)
  self.assertIn("00001",[r[0] for r in after])
  self.assertNotIn("00007",[r[0] for r in after])
  plan=self.db.execute("EXPLAIN QUERY PLAN "+sql,args).fetchall()
  self.assertTrue(any("idx_shadow_account_created_text" in p[3] for p in plan),plan)
  self.assertLess(new,old/5,(old,new))
  print(f"Account/date SQLite VM ticks (100 ops): before={old}, after={new}")
 def test_read_only_validation_matches_guard(self):
  import re
  worker=(BASE.parents[2]/"workers/d1-operational-shadow/data-store.mjs").read_text()
  sql=re.search(r"READ_ONLY_CHECK_SQL=\x60([\s\S]*?)\x60",worker).group(1)
  self.commit("create-draft",[self.mutation("drafts","d",self.draft())])
  self.commit("overlay",[self.mutation("strategy_preparation","s",{"revision":2},T)])
  self.commit("tombstone",[self.mutation("strategy_preparation","s",None,"overlay")])
  for path,id in [("accounts","a"),("accounts","missing"),("drafts","d"),("drafts","missing"),("strategy_preparation","s"),("strategy_preparation","missing")]:
   revision=(self.get(path,id) or (None,None))[1]
   for value in [revision,"wrong"]:
    checks=json.dumps({"documents":[{"path":path,"id":id,"revision":value}],"collections":[]})
    before=self.db.total_changes
    ok=self.db.execute(sql,(2,checks,checks)).fetchone()[0]
    self.assertEqual(self.db.total_changes,before)
    self.assertEqual(ok,int(value==revision),(path,id,value))
  good=json.dumps({"documents":[],"collections":[]})
  self.assertEqual(self.db.execute(sql,(1,good,good)).fetchone()[0],0)
  stale=json.dumps({"documents":[],"collections":[{"path":"drafts","generation":-1}]})
  self.assertEqual(self.db.execute(sql,(2,stale,stale)).fetchone()[0],0)
 def test_budget_sql_with_real_sqlite(self):
  self.db.executescript((BASE/"0010_data_read_budget.sql").read_text())
  import re
  code=(BASE.parents[2]/"workers/d1-operational-shadow/read-budget.mjs").read_text()
  reserve=re.search(r"`(INSERT INTO data_read_budget[\s\S]*?)`",code).group(1)
  settle=re.search(r'"(UPDATE data_read_budget SET charged_rows=charged_rows\+\?.*?)"',code).group(1)
  day="2026-12-11"
  for _ in range(8):self.assertEqual(self.db.execute(reserve,(day,50000,400000)).rowcount,1)
  self.assertEqual(self.db.execute(reserve,(day,50000,400000)).rowcount,0)
  self.db.execute(settle,(-49800,day,50000))
  self.assertEqual(self.db.execute(reserve,(day,50000,400000)).rowcount,0)
  self.db.execute(settle,(-49000,day,50000))
  self.assertEqual(self.db.execute(reserve,(day,50000,400000)).rowcount,1)
  self.assertEqual(self.db.execute("SELECT charged_rows FROM data_read_budget WHERE quota_day=?",(day,)).fetchone()[0],351200)
  self.assertEqual(self.db.execute(reserve,("2026-12-12",50000,400000)).rowcount,1)
  priority_day="2027-01-05"
  for _ in range(5):self.assertEqual(self.db.execute(reserve,(priority_day,50000,250000)).rowcount,1)
  self.assertEqual(self.db.execute(reserve,(priority_day,50000,250000)).rowcount,0)
  for _ in range(3):self.assertEqual(self.db.execute(reserve,(priority_day,50000,400000)).rowcount,1)
  self.assertEqual(self.db.execute(reserve,(priority_day,50000,400000)).rowcount,0)
  self.assertEqual(self.db.execute("SELECT charged_rows FROM data_read_budget WHERE quota_day=?",(priority_day,)).fetchone()[0],400000)

 def test_relay_recent_posts_order_and_cost(self):
  # Inverted IDs deliberately put the newest overlay record beyond the old ID limit.
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("baseline_history","zz-new",json.dumps({"account_id":"7","created_at":"2026-12-31T00:00:00Z"}),"r",T,T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("baseline_history","00007","gone",T))
  self.db.executescript((BASE/"0012_account_created_query_index.sql").read_text())
  old_sql="""SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents WHERE collection_path=? AND (json_type(payload_json,'$.account_id')='text' AND json_extract(payload_json,'$.account_id')=?) ORDER BY id ASC LIMIT 100"""
  new_sql="""SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents WHERE collection_path=? AND (json_type(payload_json,'$.account_id')='text' AND json_extract(payload_json,'$.account_id')=?) AND (json_type(payload_json,'$.created_at')='text' AND json_extract(payload_json,'$.created_at')>=?) AND json_type(payload_json,'$.created_at') IS NOT NULL ORDER BY json_extract(payload_json,'$.created_at') DESC,id DESC LIMIT 100"""
  def measure(sql,args):
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:return self.db.execute(sql,args).fetchall(),ticks[0]
   finally:self.db.set_progress_handler(None,0)
  old,old_ticks=measure(old_sql,("baseline_history","7"))
  new,new_ticks=measure(new_sql,("baseline_history","7","1970-01-01T00:00:00Z"))
  self.assertEqual(len(new),100)
  self.assertNotIn("zz-new",[r[0] for r in old])
  self.assertEqual(new[0][0],"zz-new")
  self.assertNotIn("00007",[r[0] for r in new])
  dates=[json.loads(r[1])["created_at"] for r in new]
  self.assertEqual(dates,sorted(dates,reverse=True))
  plan=self.db.execute("EXPLAIN QUERY PLAN "+new_sql,("baseline_history","7","1970-01-01T00:00:00Z")).fetchall()
  self.assertTrue(any("idx_shadow_account_created_text" in p[3] for p in plan),plan)
  self.assertLess(new_ticks,old_ticks/5,(old_ticks,new_ticks))
  print(f"Relay recent posts SQLite VM ticks (100 ops): before={old_ticks}, after={new_ticks}")

 def test_recent_post_ordered_query_cost(self):
  self.db.executescript((BASE/"0012_account_created_query_index.sql").read_text())
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("baseline_history","zz-new",json.dumps({"account_id":"7","created_at":"2026-12-31T00:00:00Z","character_version":2}),"r",T,T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("baseline_history","00007","gone",T))
  base="SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents WHERE collection_path=? AND (json_type(payload_json,'$.account_id')='text' AND json_extract(payload_json,'$.account_id')=?)"
  date=" AND (json_type(payload_json,'$.created_at')='text' AND json_extract(payload_json,'$.created_at')>=?)"
  order=" AND json_type(payload_json,'$.created_at') IS NOT NULL ORDER BY json_extract(payload_json,'$.created_at') DESC,id DESC LIMIT ? OFFSET ?"
  def measure(sql,args):
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:return self.db.execute(sql,args).fetchall(),ticks[0]
   finally:self.db.set_progress_handler(None,0)
  for version in (None,2):
   version_sql="" if version is None else " AND (json_type(payload_json,'$.character_version') IN ('integer','real') AND json_extract(payload_json,'$.character_version')=?)"
   args=("baseline_history","7")+(() if version is None else (version,))
   old,old_ticks=measure(base+version_sql+order,args+(50,0))
   sql=base+version_sql+date+order
   new_args=args+("1970-01-01T00:00:00Z",50,0)
   new,new_ticks=measure(sql,new_args)
   self.assertEqual(old,new)
   self.assertEqual(new[0][0],"zz-new")
   self.assertNotIn("00007",[r[0] for r in new])
   if version is not None:self.assertTrue(all(json.loads(r[1])["character_version"]==version for r in new))
   plan=self.db.execute("EXPLAIN QUERY PLAN "+sql,new_args).fetchall()
   self.assertTrue(any("idx_shadow_account_created_text" in p[3] for p in plan),plan)
   self.assertLess(new_ticks,old_ticks/5,(old_ticks,new_ticks))
   print(f"Recent ordered posts version={version} SQLite VM ticks (100 ops): before={old_ticks}, after={new_ticks}")

 def test_live_recent_posts_branch_topn(self):
  self.db.executescript((BASE/"0012_account_created_query_index.sql").read_text())
  for id,body in (
    ("replaced-high",{"account_id":"other","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("overlay-wins",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("tie-m",{"account_id":"7","created_at":"2026-12-31T23:59:59Z","character_version":2}),
    ("small-B",{"account_id":"small","created_at":"2026-12-01T00:00:00Z"})):
   self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("posts",id,json.dumps(body),"overlay-"+id,T,T))
  for id in ("removed-high","overlay-wins"):
   self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("posts",id,"tombstone",T))
  # Use actual production compiler. A different ordinary collection compiles
  # the previous generic SQL; only its bound collection is replaced with posts.
  shapes=[]
  for account,version,minimum,limit in (
    ("7",None,"1970-01-01T00:00:00Z",100),("7",2,"1970-01-01T00:00:00Z",100),
    ("7",2,"2026-12-31T23:59:59Z",200),("small",None,"1970-01-01T00:00:00Z",100),
    ("missing",None,"1970-01-01T00:00:00Z",100)):
   filters=[{"field":"account_id","op":"==","value":account},{"field":"created_at","op":">=","value":minimum}]
   if version is not None:filters.insert(1,{"field":"character_version","op":"==","value":version})
   shapes.append({"collectionPath":"posts","filters":filters,"orders":[{"field":"created_at","direction":"desc"}],"limit":limit})
  js="""import fs from 'node:fs';import {compileDocumentQuery as c} from './workers/d1-operational-shadow/document-query.mjs';
  const shapes=JSON.parse(fs.readFileSync(0,'utf8'));
  console.log(JSON.stringify(shapes.map(q=>{const old=c({...q,collectionPath:'baseline_history'},'data_live_documents'); old.params[0]='posts';return [old,c(q,'data_live_documents')];})));"""
  compiled=json.loads(subprocess.run(["node","--input-type=module","-e",js],input=json.dumps(shapes),text=True,check=True,capture_output=True,cwd=BASE.parents[2]).stdout)
  def measure(q):
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:return self.db.execute(q["sql"],q["params"]).fetchall(),ticks[0]
   finally:self.db.set_progress_handler(None,0)
  for i,((old,new),shape) in enumerate(zip(compiled,shapes)):
   previous,old_ticks=measure(old);current,new_ticks=measure(new)
   self.assertEqual(previous,current)
   ids=[row[0] for row in current]
   self.assertEqual(len(ids),len(set(ids)))
   if i<3:
    self.assertNotIn("replaced-high",ids);self.assertNotIn("removed-high",ids)
    self.assertNotIn("numeric-account",ids);self.assertNotIn("numeric-date",ids);self.assertNotIn("null-date",ids);self.assertNotIn("missing-date",ids)
    tie_order=[id for id in ids if id in ("tie-z","tie-m","tie-a")]
    self.assertEqual(tie_order,["tie-z","tie-m","tie-a"])
    self.assertEqual([r[2] for r in current if r[0]=="overlay-wins"],["overlay-overlay-wins"])
    if i in (1,2):self.assertTrue(all(json.loads(r[1])["character_version"]==2 for r in current))
   if i==3:self.assertEqual(ids,["small-B","small-A"])
   if i==4:self.assertEqual(ids,[])
   self.assertEqual(old["order"],new["order"])
   plan=self.db.execute("EXPLAIN QUERY PLAN "+new["sql"],new["params"]).fetchall()
   self.assertTrue(any("idx_shadow_account_created_text" in row[3] for row in plan),plan)
   self.assertTrue(any("idx_overlay_account_created_text" in row[3] for row in plan),plan)
   if i<2:
    # Count candidates fed into the final sort separately from SQLite VM work.
    # These are local candidate rows, not Cloudflare's measured billing rows.
    order_limit=" ORDER BY json_extract(payload_json,'$.created_at') DESC,id DESC LIMIT ? OFFSET ?"
    self.assertTrue(old["sql"].endswith(order_limit));self.assertTrue(new["sql"].endswith(order_limit))
    old_sort=self.db.execute("SELECT COUNT(*) FROM ("+old["sql"][:-len(order_limit)]+")",old["params"][:-2]).fetchone()[0]
    new_sort=self.db.execute("SELECT COUNT(*) FROM ("+new["sql"][:-len(order_limit)]+")",new["params"][:-2]).fetchone()[0]
    self.assertLessEqual(new_sort,2*shape["limit"])
    self.assertLess(new_sort,old_sort)
    self.assertLess(new_ticks,old_ticks/2,(old_ticks,new_ticks))
    print(f"Live recent posts top-N shape={i}: sort candidates {old_sort}->{new_sort}; SQLite VM ticks(100 ops) {old_ticks}->{new_ticks} (not D1 billing rows)")
 def test_sparse_attribution_query_cost(self):
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("posts","old-owned",json.dumps({"account_id":"7","created_at":T}),"r",T,T))
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("posts","new-owned",json.dumps({"account_id":"7","owned_content_item_id":"item-new","draft_provenance":{"batchId":"batch-target"}}),"r",T,T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("posts","deleted-owned","gone",T))
  base="SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents WHERE collection_path=?"
  account=" AND (json_type(payload_json,'$.account_id')='text' AND json_extract(payload_json,'$.account_id')=?)"
  f="json_extract(payload_json,'$.owned_content_item_id')"
  t="json_type(payload_json,'$.owned_content_item_id')"
  order=f" AND {t} IS NOT NULL ORDER BY {f} ASC,id ASC LIMIT ? OFFSET ?"
  old_owned=base+account+f" AND ({t} IS NOT NULL AND NOT ({t}='text' AND {f}=?))"+order
  new_owned=base+account+f" AND ({t}='text' AND {f}>?)"+order
  batch=base+" AND (json_type(payload_json,'$.draft_provenance.batchId')='text' AND json_extract(payload_json,'$.draft_provenance.batchId')=?) ORDER BY id ASC LIMIT ? OFFSET ?"
  def measure(sql,args):
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:return self.db.execute(sql,args).fetchall(),ticks[0]
   finally:self.db.set_progress_handler(None,0)
  batch_indexed=batch.replace("ORDER BY id ASC","AND (json_type(payload_json,'$.draft_provenance.batchId')='text' AND json_extract(payload_json,'$.draft_provenance.batchId')>=?) AND json_type(payload_json,'$.draft_provenance.batchId') IS NOT NULL ORDER BY json_extract(payload_json,'$.draft_provenance.batchId') ASC,id ASC")
  cases=[("owned",old_owned,new_owned,("posts","7","",500,0)),("empty",old_owned,new_owned,("posts","99-missing","",500,0)),("batch",batch,batch_indexed,("posts","batch-target",500,0))]
  old=[measure(q,a) for _,q,_,a in cases]
  self.db.executescript((BASE/"0014_sparse_post_attribution_indexes.sql").read_text())
  for (name,_,q,a),(before,old_ticks) in zip(cases,old):
   if name=="batch":a=a[:2]+(a[1],)+a[2:]
   after,new_ticks=measure(q,a)
   self.assertEqual(before,after)
   self.assertNotIn("old-owned",[r[0] for r in after])
   self.assertNotIn("deleted-owned",[r[0] for r in after])
   if name=="batch":self.assertEqual([r[0] for r in after],["new-owned"])
   if name=="empty":self.assertEqual(after,[])
   plan=self.db.execute("EXPLAIN QUERY PLAN "+q,a).fetchall()
   index="idx_shadow_experiment_batch" if name=="batch" else "idx_shadow_owned_post"
   self.assertTrue(any(index in p[3] for p in plan),plan)
   self.assertLess(new_ticks,old_ticks/5,(name,old_ticks,new_ticks))
   print(f"Sparse attribution {name} SQLite VM ticks (100 ops): before={old_ticks}, after={new_ticks}")
  # A sparse index must include only eligible attribution entries, not all 14k posts.
  total=self.db.execute("SELECT count(*) FROM document_shadow WHERE collection_path='posts'").fetchone()[0]
  owned=self.db.execute("SELECT count(*) FROM document_shadow WHERE collection_path='posts' AND json_type(payload_json,'$.account_id')='text' AND json_type(payload_json,'$.owned_content_item_id')='text'").fetchone()[0]
  batches=self.db.execute("SELECT count(*) FROM document_shadow WHERE collection_path='posts' AND json_type(payload_json,'$.draft_provenance.batchId')='text'").fetchone()[0]
  self.assertLess(owned,total/50)
  self.assertLess(batches,total/50)
  print(f"Sparse index fixture entries: posts={total}, owned={owned}, batch={batches}")


 def test_snapshot_date_range_cost(self):
  self.db.executescript((BASE/"0012_account_created_query_index.sql").read_text())
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("posts","replaced",json.dumps({"created_at":"2026-12-31T00:00:00Z"}),"r",T,T))
  self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",("posts","new",json.dumps({"created_at":"2026-11-24T12:00:00Z"}),"r",T,T))
  self.db.execute("INSERT INTO data_deleted_documents VALUES(?,?,?,?)",("posts","removed","gone",T))
  q="SELECT id,payload_json,revision,created_at,updated_at FROM data_live_documents WHERE collection_path=? AND (json_type(payload_json,'$.created_at')='text' AND json_extract(payload_json,'$.created_at')>=?) AND (json_type(payload_json,'$.created_at')='text' AND json_extract(payload_json,'$.created_at')<?) AND json_type(payload_json,'$.created_at') IS NOT NULL ORDER BY json_extract(payload_json,'$.created_at') ASC,id ASC LIMIT ? OFFSET ?"
  args=("posts","2026-11-24T00:00:00.000Z","2026-11-25T10:00:00.000Z",200,0)
  def measure():
   ticks=[0]
   def progress():ticks[0]+=1;return 0
   self.db.set_progress_handler(progress,100)
   try:return self.db.execute(q,args).fetchall(),ticks[0]
   finally:self.db.set_progress_handler(None,0)
  before,old_ticks=measure()
  self.db.executescript((BASE/"0015_shadow_post_created_range_index.sql").read_text())
  after,new_ticks=measure()
  self.assertEqual(before,after)
  ids=[r[0] for r in after]
  self.assertIn("new",ids)
  self.assertNotIn("replaced",ids)
  self.assertNotIn("removed",ids)
  self.assertNotIn("wrong-type",ids)
  plan=self.db.execute("EXPLAIN QUERY PLAN "+q,args).fetchall()
  self.assertTrue(any("idx_shadow_post_created_text" in p[3] for p in plan),plan)
  self.assertLess(new_ticks,old_ticks/5,(old_ticks,new_ticks))
  print(f"Snapshot date range SQLite VM ticks (100 ops): before={old_ticks}, after={new_ticks}, results={len(after)}")

if __name__=="__main__":unittest.main()
