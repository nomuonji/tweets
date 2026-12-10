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
export class D1PublisherError extends Error {
  constructor(readonly status:number,readonly kind:string){super("D1 publisher "+kind+" ("+status+")");}
}
export async function d1Request<T>(path:string,body?:unknown,sourceToken?:string):Promise<T>{
  const token=sourceToken??await githubToken();
  const r=await fetch(BASE+"/v1/publisher/"+path,{method:body===undefined?"GET":"POST",
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},cache:"no-store",redirect:"error",
    ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30000)});
  if(!r.ok){
    const error=await r.json().catch(()=>({})) as {error?:string};
    throw new D1PublisherError(r.status,typeof error.error==="string"?error.error:"request_failed");
  }
  return await r.json() as T;
}
export type PublisherControl={mode:"shadow"|"active"|"paused";epoch:number;source_fence_verified:number};
export type PublisherState={control:PublisherControl;source:{generation:number;open_mutations:number}};
