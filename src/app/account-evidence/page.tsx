import Link from "next/link";
import {evidencePlatform,evidenceHandle,evidenceId,listAccountObservations,listAccountAnalyses,getStrategyEvidence,type EvidenceRecord,type EvidencePage} from "@/lib/services/d1-account-evidence";

export const dynamic="force-dynamic";
const labels:Record<string,string>={facts:"観測事実",findings:"分析結果",hypotheses:"仮説",recommendations:"改善案",counterevidence:"反証・代替説明",next_test:"次の検証"};
function RecordCard({r}:{r:EvidenceRecord}){
 const groups=[["facts",r.facts],["findings",r.findings],["hypotheses",r.hypotheses],["recommendations",r.recommendations],["counterevidence",r.counterevidence],["next_test",r.next_test]] as const;
 return <article className="space-y-3 rounded-xl border border-border bg-surface p-4">
  <header><p className="text-xs text-muted-foreground">{r.platform} · @{r.handle} · {r.quality==="reported"?"外部報告・未独立検証":"分析・推論"}</p><h3 className="mt-1 font-semibold">{r.source} / {r.window_label??"分析記録"}</h3><p className="text-xs text-muted-foreground">{r.observed_at} · {r.account_id??"未登録アカウント"}</p></header>
  {r.period_start&&r.period_end&&<p className="text-xs">対象期間: {r.period_start} — {r.period_end}</p>}
  {!!r.metrics?.length&&<div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-border"><th className="py-2">指標</th><th>値</th><th>範囲</th></tr></thead><tbody>{r.metrics.map((m,i)=><tr key={i} className="border-b border-border"><td className="py-2">{m.name}</td><td className="tabular-nums">{m.value.toLocaleString("ja-JP")} {m.unit}</td><td>{m.scope}</td></tr>)}</tbody></table></div>}
  {groups.map(([k,items])=>!!items?.length&&<section key={k}><h4 className="text-sm font-medium">{labels[k]}</h4><ul className="mt-1 list-disc space-y-1 pl-5 text-sm">{items.map((v,i)=><li key={i} className="whitespace-pre-wrap">{v}</li>)}</ul></section>)}
  <details className="text-xs text-muted-foreground"><summary>出典・限界・参照ID</summary><p className="mt-2 break-all">出典: {r.source_ref}</p><p className="mt-1 whitespace-pre-wrap">限界: {r.limitations}</p><p className="mt-1 break-all">ID: {r.id}</p>{r.observation_ids?.map(id=><p key={id} className="break-all">根拠: {id}</p>)}</details>
 </article>;
}
export default async function AccountEvidencePage({searchParams}:{searchParams:{platform?:string;handle?:string;accountId?:string;kind?:string;cursor?:string}}){
 const platformResult=evidencePlatform.safeParse(searchParams.platform);
 const handleResult=evidenceHandle.safeParse(searchParams.handle);
 const cursorResult=evidenceId.safeParse(searchParams.cursor);
 const accountId=typeof searchParams.accountId==="string"&&searchParams.accountId.length<=256?searchParams.accountId:undefined;
 const kind=searchParams.kind==="analysis"?"analysis":"observation";
 let platform=platformResult.success?platformResult.data:undefined,handle=handleResult.success?handleResult.data:undefined;
 const cursor=cursorResult.success?cursorResult.data:undefined;
 let page:EvidencePage={items:[],nextCursor:null},error=false,accountLabel="";
 try{
  if(accountId){const evidence=await getStrategyEvidence(accountId,20);platform=evidence.account.platform as typeof platform;handle=evidence.account.handle;accountLabel=evidence.account.id+" · v"+evidence.account.character_version;page=kind==="analysis"?evidence.analyses:evidence.observations;}
  const filter={platform,handle,limit:20,cursor};
  if(!accountId||cursor)page=kind==="analysis"?await listAccountAnalyses(filter):await listAccountObservations(filter);
 }catch{error=true;}
 const href=(k:string,c?:string)=>{const p=new URLSearchParams();if(accountId)p.set("accountId",accountId);else{if(platform)p.set("platform",platform);if(handle)p.set("handle",handle);}p.set("kind",k);if(c)p.set("cursor",c);return "/account-evidence?"+p.toString();};
 return <main className="mx-auto max-w-5xl space-y-5">
  <header className="space-y-2"><Link href="/strategy-preparation" className="text-sm text-primary">改善準備プールへ</Link><p className="text-xs font-semibold tracking-widest text-primary">RESEARCH / EVIDENCE</p><h1 className="text-2xl font-bold">アカウント観測・分析</h1><p className="text-sm text-muted-foreground">Museなどから取得した実績と解釈を分離して保存します。研究の根拠であり、戦略採用や投稿の許可ではありません。</p>{accountLabel&&<p className="text-sm">{accountLabel}</p>}</header>
  <form action="/account-evidence" className="flex flex-wrap items-end gap-3 rounded-xl border border-border p-4"><label className="space-y-1 text-sm">プラットフォーム<select name="platform" defaultValue={platform??""} className="block rounded-md border border-border bg-surface p-2"><option value="">全て</option>{evidencePlatform.options.map(p=><option key={p}>{p}</option>)}</select></label><label className="space-y-1 text-sm">ハンドル<input name="handle" defaultValue={handle??""} placeholder="@handle" className="block rounded-md border border-border bg-surface p-2"/></label><input type="hidden" name="kind" value={kind}/><button type="submit" className="rounded-md border border-border px-4 py-2 text-sm">検索</button><Link href="/account-evidence" className="px-2 py-2 text-sm text-primary">解除</Link></form>
  <nav className="flex gap-3 text-sm">{[["observation","観測データ"],["analysis","分析・仮説"]].map(([k,label])=><Link key={k} href={href(k)} className={kind===k?"rounded-md border border-primary px-3 py-2 font-semibold":"rounded-md border border-border px-3 py-2 text-muted-foreground"}>{label}</Link>)}</nav>
  {error?<p role="alert" className="rounded-lg border border-border p-4">観測DBを取得できませんでした。空データとして扱わず、接続状態を確認してください。</p>:page.items.length?<section className="grid gap-3">{page.items.map(r=><RecordCard key={r.id} r={r}/>)}</section>:<p className="rounded-lg border border-border p-6 text-sm text-muted-foreground">該当する記録はまだありません。MCPから観測・分析を登録できます。</p>}
  <nav className="flex gap-4 text-sm text-primary">{cursor&&<Link href={href(kind)}>先頭へ</Link>}{page.nextCursor&&<Link href={href(kind,page.nextCursor)}>次の20件</Link>}</nav>
 </main>;
}
