import { headers } from "next/headers";
import type { DraftDoc } from "@/lib/types";
import { d1Request } from "./d1-runtime-client";
export type OperationalInventoryItem={accountId:string;platform:string;handle:string;autoPostEnabled:boolean;discoveryEnabled:boolean;postSchedule:string[];lastPostExecutedAt:string|null;characterVersion:number;usableDrafts:number;lockedDrafts:number;dirty:boolean};
function token(){
  if(process.env.ACTIONS_ID_TOKEN_REQUEST_URL)return undefined;
  const t=headers().get("x-vercel-oidc-token");if(!t)throw Error("D1 operational identity unavailable");return t;
}
export async function getD1OperationalInventory(){
  return (await d1Request<{authority:"d1";items:OperationalInventoryItem[]}>("operational-inventory",undefined,token())).items;
}
export async function getD1OperationalDrafts(accountId:string){
  return (await d1Request<{authority:"d1";items:DraftDoc[]}>("operational-drafts?accountId="+encodeURIComponent(accountId),undefined,token())).items;
}

export type DataReadBudget={quotaDay:string;chargedRows:number;admittedRequests:number;limit:number;reservationRows:number;smallReservationRows?:number;writerStageReservationRows?:number;remainingRows:number;canAdmit:boolean;smallCanAdmit?:boolean;writerStageCanAdmit?:boolean;generalLimit?:number;generalRemainingRows?:number;writerCanAdmit?:boolean;resetAt:string;providerQuotaVerified:false};
export async function getD1ReadBudget(){
  return (await d1Request<{budget:DataReadBudget}>("data/budget-status",undefined,token())).budget;
}
