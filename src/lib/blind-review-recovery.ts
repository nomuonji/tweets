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
