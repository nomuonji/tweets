import { D1PublisherError } from "@/lib/services/d1-runtime-client";

// A D1 admission rejection is shared by both discovery and preparation.
// Do not confuse RapidAPI's independent quota or arbitrary 429 text with D1.
export function isDiscoveryD1AdmissionBlocked(error: unknown): boolean {
  return error instanceof D1PublisherError && error.status === 429 &&
    (error.kind === "data_read_budget_exhausted" || error.kind === "data_provider_quota_exhausted");
}
export function shouldPrepareResearch(cancelled: boolean, d1AdmissionBlocked: string | undefined): boolean {
  return !cancelled && d1AdmissionBlocked !== "true";
}
