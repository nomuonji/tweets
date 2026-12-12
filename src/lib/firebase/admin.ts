// Normal runtime has exactly one database authority. No environment flag can
// silently reactivate Firestore. Historical reconciliation imports legacy-source.
import { D1Store } from "@/lib/d1/firestore-compat";
export const usesD1Runtime=true;
export const adminDb=new D1Store() as unknown as FirebaseFirestore.Firestore;
