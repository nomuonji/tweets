// Server/runner only. A GitHub OIDC token is issued to this exact workflow.
const BASE="https://tweets-operational-shadow.youfree731.workers.dev";
let cached:{value:string;until:number}|undefined;
async function githubToken(){
  if(cached&&cached.until>Date.now())return cached.value;
  const requestUrl=process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken=process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if(!requestUrl||!requestToken)throw Error("D1 workload identity unavailable");
  const url=new URL(requestUrl);
  url.searchParams.set("audience",BASE);
  const r=await fetch(url,{headers:{Authorization:"Bearer "+requestToken},redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error("D1 workload identity issuance failed");
  const data=await r.json() as {value?:string};
  if(typeof data.value!=="string")throw Error("D1 workload identity missing");
  cached={value:data.value,until:Date.now()+180000};
  return data.value;
}
type D1BudgetDenial={quotaDay:string;resetAt:string;reservationRows:number;writerPriority:boolean;providerQuotaVerified:false};
function parseBudgetDenial(status:number,kind:string,value:unknown):D1BudgetDenial|undefined{
  if(status!==429||kind!=="data_read_budget_exhausted"||!value||typeof value!=="object")return;
  const b=value as Record<string,unknown>;
  if(typeof b.quotaDay!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(b.quotaDay)||
     typeof b.resetAt!=="string"||typeof b.reservationRows!=="number"||
     ![5000,10000,50000].includes(b.reservationRows)||
     typeof b.writerPriority!=="boolean"||b.providerQuotaVerified!==false)return;
  const day=Date.parse(b.quotaDay+"T00:00:00.000Z");
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==b.quotaDay||
     b.resetAt!==new Date(day+86400000).toISOString())return;
  return {quotaDay:b.quotaDay,resetAt:b.resetAt,reservationRows:b.reservationRows,
    writerPriority:b.writerPriority,providerQuotaVerified:false};
}
export class D1PublisherError extends Error {
  readonly budget?:D1BudgetDenial;
  constructor(readonly status:number,readonly kind:string,detail?:unknown){
    const budget=parseBudgetDenial(status,kind,detail);
    // MCP transports Error.message, so expose only validated recovery fields.
    super("D1 publisher "+kind+" ("+status+")"+(budget?
      " [internal admission; quotaDay="+budget.quotaDay+"; resetAt="+budget.resetAt+
      "; reservationRows="+budget.reservationRows+"; writerPriority="+budget.writerPriority+
      "; providerQuotaVerified=false]":""));
    this.budget=budget;
  }
}
export async function d1Request<T>(path:string,body?:unknown,sourceToken?:string):Promise<T>{
  const token=sourceToken??await githubToken();
  const r=await fetch(BASE+"/v1/publisher/"+path,{method:body===undefined?"GET":"POST",
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},cache:"no-store",redirect:"error",
    ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30000)});
  if(!r.ok){
    const error:unknown=await r.json().catch(()=>({}));
    const kind=error&&typeof error==="object"&&"error" in error&&typeof error.error==="string"&&
      /^[a-z0-9_]{1,80}$/.test(error.error)?error.error:"request_failed";
    throw new D1PublisherError(r.status,kind,error);
  }
  return await r.json() as T;
}
export type PublisherControl={mode:"shadow"|"active"|"paused";epoch:number;source_fence_verified:number};
export type PublisherState={control:PublisherControl;source:{generation:number;open_mutations:number}};
