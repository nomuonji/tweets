import type { PostDoc } from "@/lib/types";

// Preserve the existing manual-publish lock. A future manual publisher must
// use the same native D1 claim/checkpoint/finalize protocol as scheduled posts.
// There is no legacy sender and no alternate database authority.
export async function publishExistingDraft(_draftId:string,_expectedUpdatedAt:string):Promise<PostDoc>{
  void _draftId; void _expectedUpdatedAt;
  throw Error("Manual publication is locked; scheduled D1 publishing remains active.");
}
