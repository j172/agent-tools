import { dispatch } from './core.ts';

export default {
  async scheduled(controller: { cron: string }, env: { GITHUB_DISPATCH_TOKEN?: string }): Promise<void> {
    const { ok, line } = await dispatch(controller.cron, env.GITHUB_DISPATCH_TOKEN, (url, init) => fetch(url, init), (ms) => new Promise((r) => setTimeout(r, ms)));
    console.log(line);
    // A failed run shows as failed in the Cron Trigger history.
    if (!ok) throw new Error(line);
  },
};
