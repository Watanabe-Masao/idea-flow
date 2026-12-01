// GitHub とのやり取り（読むだけ。Issue・PR の状態を写すのに使う）。読む用の鍵（GITHUB_TOKEN）で届かなければ、もう1つの鍵（GITHUB_WRITE_TOKEN）で読み直す。
import type { Env } from './types.ts';

export const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

export function ghHeaders(token: string | undefined, raw = false): Record<string, string> {
  const h: Record<string, string> = { accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'user-agent': 'idea-flow', 'x-github-api-version': '2022-11-28' };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

/** 読む。読む用の鍵で届かない（401・403・404）ときは、書き込み用の鍵で読み直す */
export async function gh<T>(env: Env, path: string, raw = false): Promise<T> {
  let res = await fetch('https://api.github.com' + path, { headers: ghHeaders(env.GITHUB_TOKEN, raw) });
  if ([401, 403, 404].includes(res.status) && env.GITHUB_WRITE_TOKEN && env.GITHUB_WRITE_TOKEN !== env.GITHUB_TOKEN)
    res = await fetch('https://api.github.com' + path, { headers: ghHeaders(env.GITHUB_WRITE_TOKEN, raw) });
  if (!res.ok) throw new Error(`GitHub: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (raw ? await res.text() : await res.json()) as T;
}
