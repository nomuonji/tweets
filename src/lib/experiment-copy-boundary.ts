/** Only the dedicated Japanese native-copy experiment has this constraint.
 * Never silently strip source information from a reviewed/published text.
 * Reject material requiring an incompatible form of attribution instead. */
export function hasExperimentSourceLeak(accountId:string,text:string):boolean {
  if(accountId!=="threads_jellyfish.1619959")return false;
  const normalized=text.normalize("NFKC");
  return /https?:\/\/[^\s]*(?:chiebukuro\.yahoo\.co\.jp|chiebukuro\.yahoo\.com)(?:\/[^\s]*)?/i.test(normalized) ||
    /(?:^|\n)\s*(?:※\s*)?(?:知恵袋(?:の)?[^\n]{0,30}(?:再話|もとにした)|(?:引用元|出典|参照元|参考元|原典|source|reference)\s*[:：])/im.test(normalized);
}
