export async function optionalOwnedContext<T>(neededCount: number, load: () => Promise<T>, isResearchBudgetError: (error: unknown) => boolean) {
  if (neededCount <= 0) return { status: "not_needed" as const, data: null };
  try {
    return { status: "available" as const, data: await load() };
  } catch (error) {
    if (!isResearchBudgetError(error)) throw error;
    return { status: "research_budget_exhausted" as const, data: null };
  }
}
