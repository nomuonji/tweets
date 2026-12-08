import { isGeminiReviewAvailabilityFailure } from "@/lib/gemini/client";

// A review outage permits only a bounded retry of the exact same immutable
// packet. A malformed response or editorial verdict is never retry-eligible.
export function canRetryBlindReview(
  run: Record<string, unknown>,
  args: { retryAvailabilityFailure?: boolean; expectedPacketHash?: string },
): boolean {
  return args.retryAvailabilityFailure === true &&
    run.status === "review_failed" &&
    isGeminiReviewAvailabilityFailure(run.reviewFailure) &&
    Number(run.transportReviewRetries ?? 0) < 3 &&
    run.reviewAvailabilityGroup !== 1 &&
    !!args.expectedPacketHash && args.expectedPacketHash === run.packetHash &&
    !run.approvalHash &&
    Array.isArray(run.consumedAccountIds) && run.consumedAccountIds.length === 0;
}

/** Legacy MCP clients know only runId/reportHash. A repeated explicit call
 * with that exact report hash can recover an availability failure: reportHash
 * binds packetHash, account receipts, and source receipts. Never infer a retry
 * if the caller explicitly opted out or supplied either override argument. */
export function canRecoverBlindReview(
  run:Record<string,unknown>,
  args:{reportHash:string;retryAvailabilityFailure?:boolean;expectedPacketHash?:string},
):boolean {
  if(args.reportHash!==run.reportHash)return false;
  if(args.retryAvailabilityFailure!==undefined||args.expectedPacketHash!==undefined)return canRetryBlindReview(run,args);
  return typeof run.packetHash==="string"&&/^[a-f0-9]{64}$/.test(run.packetHash)&&
    canRetryBlindReview(run,{retryAvailabilityFailure:true,expectedPacketHash:run.packetHash});
}
