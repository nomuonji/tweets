import Link from "next/link";
import { listTacticalStudies } from "@/lib/services/tactical-study-service";
import { getStrategyPriorityAudit, listStrategyPreparations } from "@/lib/services/strategy-preparation-service";
import type { StrategyStage } from "@/lib/strategy-preparation";

export const dynamic = "force-dynamic";
const stages: Record<StrategyStage, string> = {
  researching: "研究中", hold: "保留", review_requested: "レビュー申請", rejected: "不採用",
};
const axes = { reach: "インプ", conversion: "CVR", both: "インプ × CVR" } as const;
const evidenceLabels = { own_baseline: "自アカウント", market_transaction: "市場取引", competitor_reach: "競合集客", competitor_monetization: "競合収益化", counterevidence: "反証", offer_permission: "掲載条件" } as const;

export default async function StrategyPreparationPage({ searchParams }: { searchParams: { cursor?: string } }) {
  const [{items,nextCursor}, priority] = await Promise.all([listStrategyPreparations({ limit:30, cursor:searchParams.cursor }),getStrategyPriorityAudit()]);
  const studiesById = new Map(await Promise.all(items.map(async item=>[item.id,(await listTacticalStudies(item.id,20)).items] as const)));
  const rankById = new Map(priority.rows.map(r=>[r.id,r]));
  return (
    <main className="mx-auto max-w-6xl space-y-6">
      <header className="space-y-2">
        <p className="text-xs font-semibold tracking-widest text-primary">RESEARCH / PREPARATION</p>
        <h1 className="text-2xl font-bold">改善準備プール</h1>
        <Link href="/account-evidence" className="inline-block text-sm text-primary underline">アカウント観測・分析DBを見る</Link>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">市場・読者・キャラクター・投稿・商材の戦略仮説を、勝機を判断できるまで蓄積する。ここから本番への自動反映は行わない。レビュー申請も採用・公開の許可ではない。</p>
        <p className="text-sm text-muted-foreground">研究中 {items.filter(x => x.stage === "researching").length} · 保留 {items.filter(x => x.stage === "hold").length} · レビュー申請 {items.filter(x => x.stage === "review_requested").length} · 不採用 {items.filter(x => x.stage === "rejected").length}（表示中）</p>
      </header>
      <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">施策の研究優先順位</h2>
          <p className="text-xs text-muted-foreground">{priority.updatedAt ? new Date(priority.updatedAt).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}) : "未更新"} · {priority.recordCount}候補</p>
        </div>
        <p className="text-sm text-muted-foreground">採用・実行順ではなく、次に研究する順番。利益は実測のみ。</p>
        {(!priority.current || !priority.active) && <div role="status" className="rounded-md border border-warning/40 p-3 text-sm">
          <strong>優先順位の再評価が必要</strong>
          <ul className="mt-1 list-disc pl-5">{priority.issues.map((issue,i)=><li key={i}>{issue}</li>)}{!priority.active&&<li>順位表が未設定または停止中</li>}</ul>
        </div>}
        <ol className="space-y-3">
          {priority.rows.map((r,i)=><li key={r.id+"-"+i} className="rounded-md border border-border p-3">
            <div className="flex gap-3">
              <span className="text-xl font-semibold tabular-nums">{r.rank}</span>
              <div className="min-w-0 flex-1">
                <h3 className="font-medium">{r.title}</h3>
                <p className="text-xs text-muted-foreground">{r.axis} · {r.priority} · {r.state==="current"?"研究版一致":r.state==="stale"?"旧研究版の順位":"候補不明"} · rev.{r.recordRevision}</p>
                <p className="mt-2 whitespace-pre-wrap text-sm">{r.why}</p>
                <dl className="mt-2 space-y-1 text-sm">
                  <div><dt className="inline font-medium">次の調査: </dt><dd className="inline">{r.next}</dd></div>
                  <div><dt className="inline font-medium">再評価条件: </dt><dd className="inline">{r.condition}</dd></div>
                  <div><dt className="inline font-medium">収益: </dt><dd className="inline">{r.revenue==="unknown"?"未確認":r.revenue}</dd></div>
                  <div><dt className="inline font-medium">証拠・費用: </dt><dd className="inline">{r.evidence} / {r.cost}</dd></div>
                </dl>
              </div>
            </div>
          </li>)}
        </ol>
        {priority.unranked.length>0&&<div className="text-sm"><h3 className="font-medium">未評価の候補</h3><ul className="mt-1 list-disc pl-5">{priority.unranked.map(r=><li key={r.id}>{r.title??r.id}</li>)}</ul></div>}
      </section>
      {items.length === 0 && <p className="rounded-lg border border-border p-6 text-sm text-muted-foreground">準備記録はまだありません。MCPの save_strategy_preparation で調査結果を登録できます。</p>}
      <section className="grid gap-4">
        {items.map(item => (
          <article key={item.id} className="space-y-4 rounded-xl border border-border bg-surface p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">{item.account_id} · 基準 v{item.baseline_character_version} · rev.{item.revision}</p>
                <Link href={"/account-evidence?accountId="+encodeURIComponent(item.account_id)} className="text-xs text-primary underline">アカウント観測・分析</Link>
                <h2 className="mt-1 text-lg font-semibold">{item.title}</h2>
                <p className="text-xs text-muted-foreground">{rankById.get(item.id)?.state==="current" ? "研究順位 "+rankById.get(item.id)?.rank : "優先順位の再評価待ち"}</p>
              </div>
              <span className="rounded-full border border-border px-3 py-1 text-xs">{stages[item.stage]} / {axes[item.axis]}</span>
            </div>
            <p className="whitespace-pre-wrap text-sm">{item.problem}</p>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-border p-3">
                <h3 className="text-sm font-medium">未解決の研究</h3>
                {item.open_questions.length ? <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{item.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul> : <p className="mt-2 text-sm text-muted-foreground">明示された未解決課題なし</p>}
                <p className="mt-3 text-sm font-medium">次の調査</p><p className="mt-1 whitespace-pre-wrap text-sm">{item.next_research}</p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <h3 className="text-sm font-medium">レビュー前の不足項目</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{item.review_gaps.join(" / ") || "形式上の不足なし。勝機・採用は別途判断。"}</p>
                <p className="mt-3 text-sm font-medium">判断根拠</p><p className="mt-1 whitespace-pre-wrap text-sm">{item.decision_reason || "未判定"}</p>
              </div>
            </div>
            <details className="border-t border-border pt-3">
              <summary className="cursor-pointer text-sm font-medium">戦略設計・代替案・採算・検証条件</summary>
              <dl className="mt-3 grid gap-3 text-sm md:grid-cols-2">
                {([["現行基準", item.baseline], ["市場", item.market], ["読者", item.audience], ["人格", item.persona], ["投稿", item.content], ["商材", item.offer], ["購買機序", item.purchase_mechanism], ["競争優位", item.edge], ["採算", item.economics], ["リスク", item.risk], ["試験変更", item.test.change], ["指標", item.test.metric], ["標本", item.test.sample], ["成功", item.test.success], ["失敗", item.test.failure], ["撤退", item.test.rollback]]).map(([label, value]) => <div key={label}><dt className="font-medium">{label}</dt><dd className="mt-1 whitespace-pre-wrap text-muted-foreground">{value || "未調査"}</dd></div>)}
              </dl>
              <ul className="mt-4 space-y-2 text-sm">{item.alternatives.map((alt, i) => <li key={i} className="rounded-md border border-border p-3"><strong>{alt.label}{alt.is_control ? "（対照）" : ""}</strong><p className="mt-1 whitespace-pre-wrap text-muted-foreground">{alt.comparison}</p></li>)}</ul>
            </details>
            <details className="border-t border-border pt-3" open>
              <summary className="cursor-pointer text-sm font-medium">戦術検証（{studiesById.get(item.id)?.length??0}件）</summary>
              <p className="mt-2 text-xs text-muted-foreground">過去観測と試験計画を区別。全標本の分類・固定齢の実数を保存し、因果効果や公開許可は主張しない。各戦略最新20件。</p>
              <div className="mt-3 space-y-3">{(studiesById.get(item.id)??[]).map(s=><div key={s.id} className="rounded-md border border-border p-3 text-sm space-y-2">
                <p className="text-xs text-muted-foreground">{s.mode==="retrospective"?"過去データ・探索":"未公開試験計画"} · 基準 v{s.character_version} / rev.{s.strategy_revision}{s.historical_revision?"（旧戦略版）":""}</p>
                <h4 className="font-semibold">{s.title}</h4><p>{s.hypothesis}</p>
                <dl className="grid gap-2 md:grid-cols-2"><div><dt className="font-medium">対照</dt><dd>{s.control}</dd></div><div><dt className="font-medium">変更案</dt><dd>{s.variant}</dd></div></dl>
                {s.result&&<div className="overflow-x-auto"><table className="w-full text-left text-xs">
                  <thead><tr><th className="py-1">期間</th><th>対照 中央値 / n</th><th>変更案 中央値 / n</th><th>中央値比</th><th>{s.threshold}以上率 (対照 / 変更)</th></tr></thead>
                  <tbody>{([["全体",s.result.overall],["前半",s.result.early],["後半",s.result.late]] as const).map(([label,a])=><tr key={label} className="border-t border-border"><th className="py-2">{label}</th><td>{a.control.median??"欠測"} / {a.control.n}</td><td>{a.variant.median??"欠測"} / {a.variant.n}</td><td>{a.ratio?.toFixed(2)??"—"}{!a.adequate?"（不足）":""}</td><td>{a.control.n?(100*a.control.atOrAbove/a.control.n).toFixed(0)+"%":"—"} / {a.variant.n?(100*a.variant.atOrAbove/a.variant.n).toFixed(0)+"%":"—"}</td></tr>)}</tbody>
                </table><p className="mt-2 text-xs text-muted-foreground">期間間の方向: {s.result.temporal==="insufficient"?"標本不足":s.result.temporal==="inconsistent"?"逆転・不一致":s.result.temporal==="same_direction"?"同方向（独立再現ではない）":"同率"}</p></div>}
                <p className="text-xs text-muted-foreground">分類条件: {s.classification_rule}</p>
                <p>棄却条件: {s.falsifier}</p><p className="text-muted-foreground">限界: {s.limitations}</p><p>次: {s.next_step}</p>
                {s.examples.length>0&&<details><summary className="cursor-pointer text-xs">比較用本文と評価（公開稿ではない）</summary>{s.examples.map((e,i)=><div key={i} className="mt-2 border-l border-border pl-3"><p className="text-xs text-muted-foreground">{e.arm==="control"?"対照":"変更案"}</p><p className="whitespace-pre-wrap">{e.text}</p><p className="text-xs text-muted-foreground">{e.assessment}</p></div>)}</details>}
                <details><summary className="cursor-pointer text-xs">原典・観測ID（{s.observations.length}件）</summary><p className="whitespace-pre-wrap break-all text-xs text-muted-foreground">{s.source_refs.join("\n")}</p><ul className="text-xs">{s.observations.map(o=><li key={o.post_id}>{o.post_id} · {o.arm} · {o.impressions} · {o.age_hours.toFixed(1)}h</li>)}</ul></details>
              </div>)}</div>
            </details>
            <details className="border-t border-border pt-3">
              <summary className="cursor-pointer text-sm font-medium">証拠と反証（{item.evidence.length}件）</summary>
              <ul className="mt-3 space-y-3">{item.evidence.map((ev, i) => <li key={i} className="rounded-md border border-border p-3 text-sm">
                <p className="text-xs font-medium text-muted-foreground">{evidenceLabels[ev.kind]} · {ev.quality} · {ev.verdict} · {ev.observed_at}</p>
                <p className="mt-1 whitespace-pre-wrap">{ev.observation}</p>
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">限界: {ev.limitation}</p>
                <p className="mt-1 break-all text-xs text-muted-foreground">{ev.ref}</p>
              </li>)}</ul>
            </details>
          </article>
        ))}
      </section>
      <nav className="flex gap-4 text-sm text-primary">{searchParams.cursor && <Link href="/strategy-preparation">先頭へ</Link>}{nextCursor && <Link href={`/strategy-preparation?cursor=${encodeURIComponent(nextCursor)}`}>次の30件</Link>}</nav>
    </main>
  );
}
