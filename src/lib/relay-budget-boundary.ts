import { D1PublisherError } from "@/lib/services/d1-runtime-client";
// Only explicit pre-admission rejection is safe to defer. Unknown outcomes,
// timeouts, validation failures and other 429s are not silently reclassified.
export function isRelayReadBudgetRejected(error:unknown):boolean{
  return error instanceof D1PublisherError&&error.status===429&&error.kind==="data_read_budget_exhausted";
}
