import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { usesD1Runtime } from "@/lib/firebase/admin";
import { d1Request } from "./d1-runtime-client";
export const D1_SOURCE_FENCE_VERSION="publisher-source-fence-v1";
export async function withD1SourceMutation<T>(
  scope:{accountId?:string;draftId?:string},action:()=>Promise<T>,
):Promise<T>{
  if(usesD1Runtime)return action();
  // Production source writes must announce their mutation before touching
  // Firestore. Without identity or D1 acknowledgement, fail closed.
  const token=headers().get("x-vercel-oidc-token");
  if(!token)throw Error("D1 source mutation identity unavailable");
  const id=randomUUID();
  const result=await d1Request<{ok:boolean}>("mutation/begin",{id,accountId:scope.accountId??null,draftId:scope.draftId??null},token);
  if(!result.ok)throw Error("D1 source mutation conflict");
  try{return await action();}
  finally{
    // A failed acknowledgement leaves the durable mutation open and the
    // affected account dirty. The publisher never clears it by timeout.
    const done=await d1Request<{ok:boolean}>("mutation/finish",{id},token);
    if(!done.ok)throw Error("D1 source mutation acknowledgement failed");
  }
}
