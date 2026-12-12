// Undeployed candidate. No public dispatch endpoint, D1 binding or Threads
// credentials. Activation requires a separately approved trigger and secret.
export const SCHEDULER_CRON = "7,22,37,52 * * * *";
const DISPATCH_URL = "https://api.github.com/repos/nomuonji/tweets/actions/workflows/scheduler.yml/dispatches";
const MAX_DELAY_MS = 15 * 60 * 1000;

export async function wakeScheduler(controller, env, fetcher = fetch, now = Date.now()) {
  const scheduled = controller.scheduledTime;
  if (controller.cron !== SCHEDULER_CRON || !Number.isSafeInteger(scheduled) ||
      scheduled % 60000 !== 0 || ![7,22,37,52].includes(new Date(scheduled).getUTCMinutes())) {
    throw Error("scheduler_wake_unexpected_trigger");
  }
  if (scheduled > now || now - scheduled >= MAX_DELAY_MS) {
    // A late delivery must not stack dispatches from earlier intervals.
    throw Error("scheduler_wake_expired");
  }
  const token = env.GITHUB_SCHEDULER_TOKEN;
  if (typeof token !== "string" || !token || /\s/.test(token)) {
    throw Error("scheduler_wake_missing_credential");
  }
  let response;
  try {
    response = await fetcher(DISPATCH_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "tweets-scheduler-wake",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ref:"main"}),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    // A lost response may mean GitHub accepted the request. No immediate retry,
    // raw error, response body, credential or alternate dispatch target.
    throw Error("scheduler_wake_transport_unconfirmed");
  }
  if (response.status !== 204) {
    throw Error("scheduler_wake_http_" + response.status);
  }
  return {status:"accepted", scheduledTime:scheduled};
}

export default {
  async fetch() { return new Response("Not found", {status:404}); },
  async scheduled(controller, env) {
    const result = await wakeScheduler(controller, env);
    console.log(JSON.stringify({event:"scheduler_wake_accepted",scheduledTime:result.scheduledTime}));
  },
};
