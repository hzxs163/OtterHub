import { selfHealStep } from "@utils/webdav-index";

/**
 * Pages Cron Trigger 定时任务（需在 Cloudflare 后台
 * Pages -> Triggers -> Cron Triggers 配置调度，例如每天一次）。
 *
 * 每次触发推进若干页索引自愈，控制在免费版
 * 50 subrequest/请求 限制内。
 */
export async function onScheduledEvent(_controller: any, env: any, _ctx: any) {
  const kv = env?.oh_file_url;
  if (!kv) return;

  // 每次最多推进 5 页（约 200 个键）
  for (let i = 0; i < 5; i++) {
    const r = await selfHealStep(kv);
    if (!r.worked) break;
  }
}
