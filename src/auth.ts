// AI の身元と許可（rel-2）。as は名乗り（表示名）で、許可は合言葉で決まる。
import type { Env, Identity, Role } from './types.ts';
import { nowIso, safeEqual } from './util.ts';
import { isMain } from './plan.ts';

export const ROLES: Record<Role, string> = { main: 'メイン（すべて書ける）', worker: '作業スレッド（メインの名前では書けない）', read: '読むだけ' };
/** 読むだけの合言葉で使える action（書き込みも、「見た」印も付けないもの） */
export const READ_ACTIONS = new Set(['help', 'fields', 'read', 'next', 'mine', 'today', 'impact', 'research', 'research_read', 'questions', 'log', 'sync']);

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const hashToken = async (t: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));

/** コネクタの合言葉から身元を引く。今までの共有の合言葉（MCP_TOKEN）はメインとして扱う（出し直すまでの移行用） */
export async function resolveToken(env: Env, token: string): Promise<Identity | null> {
  if (env.MCP_TOKEN && safeEqual(token, env.MCP_TOKEN)) return { label: '共有の合言葉', role: 'main', repos: null, legacy: true };
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const h = await hashToken(token);
  const r = await env.DB.prepare('SELECT label, role, repos, last_used_at FROM agent_tokens WHERE hash = ? AND revoked_at IS NULL').bind(h).first<{ label: string; role: Role; repos: string | null; last_used_at: string | null }>();
  if (!r) return null;
  // 使った時刻は 1 時間に 1 度だけ書く（読むたびに書かない）
  if (!r.last_used_at || Date.now() - Date.parse(r.last_used_at) > 3600e3) await env.DB.prepare('UPDATE agent_tokens SET last_used_at = ? WHERE hash = ?').bind(nowIso(), h).run();
  return { label: r.label, role: r.role, repos: r.repos ? JSON.parse(r.repos) : null };
}

/** この身元で、この action を、この名乗りで、このリポジトリに使えるか。使えなければ理由 */
export function denied(who: Identity | undefined, action: string, as: string, repo: string): string | null {
  if (!who) return null;
  if (who.repos && !who.repos.includes(repo)) return `この合言葉（${who.label}）は ${repo} に使えません（使えるのは ${who.repos.join('・')}）`;
  if (who.role === 'read' && !READ_ACTIONS.has(action)) return `この合言葉（${who.label}）は読むだけです。「${action}」はできません`;
  if (who.role === 'worker' && as && isMain(as) && !READ_ACTIONS.has(action)) return `この合言葉（${who.label}）は作業スレッド用です。「${as.trim()}」（メイン）としては書けません。自分のスレッドの名前で書いてください`;
  return null;
}

/** 合言葉を出す（渡辺さんが画面から）。合言葉そのものは、この返事で一度だけ見せる */
export async function issueToken(env: Env, by: string, a: { label?: unknown; role?: unknown; repos?: unknown }) {
  const label = String(a.label ?? '').trim();
  if (!label || label.length > 60) throw new Error('名前（label）は 1〜60 字');
  const role = String(a.role ?? '') as Role;
  if (!ROLES[role]) throw new Error(`役割（role）は ${Object.entries(ROLES).map(([k, v]) => `${k}＝${v}`).join('・')}`);
  const repos = a.repos == null || (Array.isArray(a.repos) && !a.repos.length) ? null : a.repos;
  if (repos && (!Array.isArray(repos) || repos.some(r => !/^[\w.-]+\/[\w.-]+$/.test(String(r))))) throw new Error('repos は owner/name の配列');
  const raw = new Uint8Array(32); crypto.getRandomValues(raw);
  const token = btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await env.DB.prepare('INSERT INTO agent_tokens (hash, label, role, repos, created_at, created_by) VALUES (?,?,?,?,?,?)').bind(await hashToken(token), label, role, repos ? JSON.stringify(repos) : null, nowIso(), by).run();
  return { token, label, role, repos };
}

/** 出した合言葉の一覧（合言葉そのものは返さない。取り消しに使う短い印だけ） */
export async function listTokens(env: Env) {
  const rs = (await env.DB.prepare('SELECT hash, label, role, repos, created_at, created_by, revoked_at, last_used_at FROM agent_tokens ORDER BY created_at DESC').all<Record<string, string | null>>()).results;
  return rs.map(r => ({ id: String(r.hash).slice(0, 12), label: r.label, role: r.role, repos: r.repos ? JSON.parse(r.repos) : null, created_at: r.created_at, created_by: r.created_by, revoked_at: r.revoked_at, last_used_at: r.last_used_at }));
}

/** 取り消す（行は消さずに印を付ける） */
export async function revokeToken(env: Env, id: string) {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error('id は一覧の 12 桁');
  const r = await env.DB.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE substr(hash, 1, 12) = ? AND revoked_at IS NULL').bind(nowIso(), id).run();
  if (!r.meta.changes) throw new Error(`合言葉 ${id} はないか、もう取り消しています`);
  return { revoked: id };
}
