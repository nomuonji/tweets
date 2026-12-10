import sqlite3,unittest,json
from pathlib import Path
SQL=(Path(__file__).resolve().parents[1]/"db/d1/operational/0007_data_transaction_engine.sql").read_text()
class Test(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        self.db.executescript(SQL)
        self.db.executescript(SQL)
    def tearDown(self): self.db.close()
    def active(self): self.db.execute("UPDATE data_store_control SET mode='active'")
    def doc(self,p,id,rev): self.db.execute("INSERT INTO data_documents VALUES(?,?,?,?,?,?)",(p,id,'{}',rev,'now','now'))
    def guard(self,id,checks,mutations,epoch=1):
        self.db.execute("INSERT INTO data_commit_guards VALUES(?,?,?,?)",(id,epoch,json.dumps(checks),json.dumps(mutations)))
    def test_inactive_and_epoch(self):
        with self.assertRaises(sqlite3.IntegrityError): self.guard('a',{},[])
        self.active()
        with self.assertRaises(sqlite3.IntegrityError): self.guard('a',{},[],2)
    def test_empty_query_phantom(self):
        self.active(); self.doc('test','new','r1')
        with self.assertRaises(sqlite3.IntegrityError): self.guard('a',{'collections':[{'path':'test','generation':0}]},[])
        self.guard('a',{'collections':[{'path':'test','generation':1}]},[])
    def test_document_conflict_and_missing(self):
        self.active(); self.doc('test','one','r1')
        with self.assertRaises(sqlite3.IntegrityError): self.guard('a',{'documents':[{'path':'test','id':'one','revision':'r0'}]},[])
        with self.assertRaises(sqlite3.IntegrityError): self.guard('a',{},[{'path':'test','id':'one','expectedRevision':None}])
        self.guard('a',{'documents':[{'path':'test','id':'missing','revision':None}]},[{'path':'test','id':'one','expectedRevision':'r1'}])
    def test_operational_projection_fails_closed(self):
        self.active()
        with self.assertRaises(sqlite3.IntegrityError): self.guard('a',{},[{'path':'drafts','id':'one','expectedRevision':None}])
    def test_version_changes_on_delete_and_update(self):
        self.active(); self.doc('test','one','r1')
        self.db.execute("UPDATE data_documents SET revision='r2'")
        self.db.execute("DELETE FROM data_documents")
        self.assertEqual(self.db.execute("SELECT generation FROM data_collection_versions").fetchone()[0],3)
if __name__=='__main__': unittest.main()
