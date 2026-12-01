// 画面の API（読むだけ。書くのはコネクタから）。合言葉（ADMIN_TOKEN）が要る。
import type { Env } from './types.ts';
import { errorJson, json, safeEqual } from './util.ts';
import { DEFAULT_REPO, history, planView, syncGh } from './plan.ts';
import { REPO_RE } from './gh.ts';

const isAdmin = (req: Request, env: Env) => {
  const h = req.headers.get('authorization') ?? '';
  return !!env.ADMIN_TOKEN && h.startsWith('Bearer ') && safeEqual(h.slice(7), env.ADMIN_TOKEN);
};

export async function handleApi(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  if (!isAdmin(req, env)) return errorJson('合言葉が必要です', 401);
  const repo = url.searchParams.get('repo') || DEFAULT_REPO;
  if (!REPO_RE.test(repo)) return errorJson('repo は owner/name', 400);
  try {
    if (req.method === 'GET' && p === '/api/repos') return json((await env.DB.prepare('SELECT DISTINCT repo FROM plan_projects ORDER BY repo').all<{ repo: string }>()).results.map(r => r.repo));
    if (req.method === 'GET' && p === '/api/plan') return json(await planView(env, repo));
    if (req.method === 'GET' && p === '/api/log') return json(await history(env, repo, url.searchParams.get('target') || undefined, Math.min(100, Number(url.searchParams.get('limit')) || 30)));
    if (req.method === 'POST' && p === '/api/sync') return json(await syncGh(env, repo, true));
    return errorJson('見つかりません', 404);
  } catch (e) {
    console.error(e);
    return errorJson(e instanceof Error ? e.message : String(e), 500);
  }
}
