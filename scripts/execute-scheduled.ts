import { d1Request,type PublisherState } from "@/lib/services/d1-runtime-client";
import { DateTime } from "luxon";
import { executeDueSchedules } from "@/lib/services/scheduler-service";

async function main() {
  const authority=await d1Request<PublisherState>("state");
  if(authority.control.mode!=="shadow")throw Error("Legacy publishing disabled: D1 owner is active or paused.");
  const result = await executeDueSchedules(DateTime.utc().toISO());
  console.log("Schedule execution result", JSON.stringify(result, null, 2));

  const unhealthyAccounts = [
    ...result.noDraftAccountIds,
    ...result.failedAccountIds,
  ];
  if (unhealthyAccounts.length > 0) {
    console.error(
      `::error title=Auto-post accounts need attention::${unhealthyAccounts.join(", ")}`,
    );
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Schedule execution failed", error);
  process.exit(1);
});
