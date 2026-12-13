// Single production entrypoint; the old CLI name imports this same runner.
import { runD1PublisherCycle } from "@/lib/services/d1-publisher-service";
runD1PublisherCycle(process.argv.slice(2)).then(code=>{if(code!==0)process.exitCode=code;}).catch(e=>{
  console.error("D1 publisher failed:",e instanceof Error&&e.message.startsWith("D1 publisher")?e.message:"runtime_or_precondition_failure");
  process.exitCode=1;
});
