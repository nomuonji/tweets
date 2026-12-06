import assert from "node:assert/strict";
import { isFullStyleSample, isEditorialCandidate } from "../src/lib/reference-quality";

assert.equal(isFullStyleSample({text:"【内容要約・原文ではない】記事紹介",content_status:"summary_only"}),false);
assert.equal(isFullStyleSample({text:"普通の要約",content_status:"summary_only",explanation:"原文写し"}),false);
assert.equal(isFullStyleSample({text:"短い抜粋"}),false);
assert.equal(isFullStyleSample({text:"ここで切れた…",content_status:"truncated"}),false);
assert.equal(isFullStyleSample({text:"そういうこともある…",content_status:"full_text"}),true);
assert.equal(isFullStyleSample({text:"一行目\n\n二行目。",explanation:"hiruda原文写し"}),true);
assert.equal(isFullStyleSample({text:"一行目\n\n二行目。",content_status:"full_text"}),true);
assert.equal(isEditorialCandidate("【広告】デートの財布はこちら"),false);
assert.equal(isEditorialCandidate("無料相談 DMからのお問い合わせ https://t.co/example"),false);
assert.equal(isEditorialCandidate("動画シリーズ https://t.co/example @YouTubeより"),false);
assert.equal(isEditorialCandidate("https://t.co/example"),false);
assert.equal(isEditorialCandidate("広告の言葉がなぜ変なのか考えてみた。"),true);
assert.equal(isEditorialCandidate("資料を読んだ。 https://example.com/article"),true);
console.log("Reference quality regression tests passed.");
