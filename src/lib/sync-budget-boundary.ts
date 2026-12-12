// Stop a sequential sync pass when the shared D1 storage admission rejects it.
export async function runBudgetBoundedAccounts<A,R extends {d1AdmissionBlocked?:boolean}>(
  accounts: readonly A[], run: (account:A)=>Promise<R>, defer: (account:A)=>R
):Promise<R[]> {
  const results:R[]=[];
  let blocked=false;
  for(const account of accounts) {
    const result=blocked?defer(account):await run(account);
    results.push(result);
    if(result.d1AdmissionBlocked)blocked=true;
  }
  return results;
}
