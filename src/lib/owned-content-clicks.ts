export type OwnedContentClickCoverage = { observedPosts: number; missingPosts: number; observedClicks: number; link_clicks: number | null };
export function emptyClickCoverage(): OwnedContentClickCoverage {
  return { observedPosts: 0, missingPosts: 0, observedClicks: 0, link_clicks: null };
}
export function addClickObservation(current: OwnedContentClickCoverage, clicks: unknown): OwnedContentClickCoverage {
  const known = typeof clicks === "number" && Number.isSafeInteger(clicks) && clicks >= 0;
  const observedPosts = current.observedPosts + (known ? 1 : 0);
  const missingPosts = current.missingPosts + (known ? 0 : 1);
  const observedClicks = current.observedClicks + (known ? clicks : 0);
  return { observedPosts, missingPosts, observedClicks, link_clicks: missingPosts === 0 && observedPosts > 0 ? observedClicks : null };
}
