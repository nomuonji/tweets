import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { D1Store } from "@/lib/d1/firestore-compat";
export const usesD1Runtime=process.env.TWEETS_D1_RUNTIME==="1" || (process.env.VERCEL_ENV==="production" && process.env.TWEETS_D1_RUNTIME!=="0");

function getServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) {
    return undefined;
  }

  try {
    const json =
      raw.trim().startsWith("{") && raw.trim().endsWith("}")
        ? raw
        : Buffer.from(raw, "base64").toString("utf-8");
    return JSON.parse(json);
  } catch {
    throw new Error("Failed to parse FIREBASE_SERVICE_ACCOUNT");
  }
}

const app =
  getApps()[0] ??
  initializeApp(
    getServiceAccount()
      ? {
          credential: cert(getServiceAccount()!),
        }
      : undefined,
  );

// Keep the legacy client exclusively for explicitly authorized migration/rollback jobs.
export const legacyAdminDb = getFirestore(app);
export const adminDb = usesD1Runtime ? new D1Store() as unknown as typeof legacyAdminDb : legacyAdminDb;
