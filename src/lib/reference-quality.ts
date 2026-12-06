/** Only full-text records are eligible as writing examples. Preserve the
 * original text; do not turn a summary, excerpt or ad into style evidence.
 * Legacy manually transcribed examples explicitly labelled 原文写し remain usable.
 * Unknown completeness is not evidence of full text.
 */
export function isFullStyleSample(post: {
  text?: string;
  explanation?: string;
  content_status?: string;
}): boolean {
  const text = post.text ?? "";
  if (!text.trim() || /【(?:内容要約|原文ではない|抜粋)|(?:…|\.\.\.)\s*$/.test(text)) return false;
  const status = post.content_status?.toLowerCase();
  return status === "full_text" || status === "full" || status === "verified_full_text" ||
    (!status && /原文写し|原文全文/.test(post.explanation ?? ""));
}

/** Conservative exclusion of unambiguous ads and URL-only material; semantic
 * account fit is still a separate judgement, not inferred from keywords. */
export function isEditorialCandidate(text: string): boolean {
  if (!text.replace(/https?:\/\/\S+/g, "").trim()) return false;
  if (/(?:【\s*(?:広告|PR|宣伝|アフィリエイト)(?:[】・：:\s])|(?:^|\s)#(?:PR|広告|アフィリエイト)(?:\s|$))/i.test(text)) return false;
  if (/https?:\/\/\S+/.test(text) && /(?:YouTubeより|DMからのお問い合わせ|ワンコイン占い|ご依頼はこちら|ご予約はこちら)/i.test(text)) return false;
  return true;
}
