// 画面の API。合言葉（ADMIN_TOKEN）が要る。書くのは基本コネクタから、画面からは差し込みと答えだけ。
import type { Env } from './types.ts';
import { issueToken, listSessions, listTokens, login, logout, revokeSession, revokeToken, ROLES, sessionOf, updateToken } from './auth.ts';
import { errorJson, json, safeEqual } from './util.ts';
import { addComment, answer, AnswerConflict, Blocked, pinProject, TooLong, closeThread, confirmRequest, DEFAULT_REPO, history, holdQuestion, interrupt, listTalkSeen, markTalkSeen, planView, reopenThread, syncGh } from './plan.ts';
import { proposalStates } from './propose.ts';
import { ADDABLE_ROLES, addRef, BODY_FIELDS, branch, CARD_KINDS, COMMON_FIELDS, createCompare, createDecision, createMap, listMaps, OUTCOMES, readCardRev, readMap, REF_ROLES, RequestConflict, RevConflict, setStance, setState, STANCE_KINDS, STANCE_ORDER, STANCES, updateCard, VERDICTS, WORKS } from './research.ts';
import { REPO_RE } from './gh.ts';

const isAdmin = (req: Request, env: Env) => {
  const h = req.headers.get('authorization') ?? '';
  return !!env.ADMIN_TOKEN && h.startsWith('Bearer ') && safeEqual(h.slice(7), env.ADMIN_TOKEN);
};

export async function handleApi(req: Request, env0: Env): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  // 入る・出る（管理の合言葉は入るときに一度だけ送る。あとは端末ごとのセッションの cookie）
  if (req.method === 'POST' && p === '/api/session') {
    const b = await req.json().catch(() => ({})) as { token?: unknown };
    const c = await login(env0, req, String(b.token ?? ''));
    return c ? new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json', 'set-cookie': c } }) : errorJson('合言葉が違います', 401);
  }
  if (req.method === 'POST' && p === '/api/session/logout') return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json', 'set-cookie': await logout(env0, req) } });
  const ses = isAdmin(req, env0) ? null : await sessionOf(env0, req);
  if (!ses && !isAdmin(req, env0)) return errorJson('合言葉が必要です', 401);
  const env: Env = { ...env0, AUTH: { label: ses ? `画面（${ses.label}）` : '画面（管理の合言葉）', role: 'main', repos: null } };
  const repo = url.searchParams.get('repo') || DEFAULT_REPO;
  if (!REPO_RE.test(repo)) return errorJson('repo は owner/name', 400);
  try {
    // コネクタの合言葉（rel-2）：役割つきで出す・一覧・取り消す。出したときだけ合言葉そのものを返す
    if (req.method === 'GET' && p === '/api/sessions') return json({ sessions: await listSessions(env), me: ses?.id ?? null });
    if (req.method === 'POST' && p === '/api/sessions/revoke') { try { return json(await revokeSession(env, String(((await req.json().catch(() => ({}))) as { id?: unknown }).id ?? ''))); } catch (e) { return errorJson((e as Error).message, 400); } }
    if (req.method === 'GET' && p === '/api/tokens') return json({ tokens: await listTokens(env), roles: ROLES, legacy: !!env.MCP_TOKEN });
    if (req.method === 'POST' && p === '/api/tokens') { try { return json(await issueToken(env, '渡辺さん（画面）', await req.json().catch(() => ({})) as never)); } catch (e) { return errorJson((e as Error).message, 400); } }
    if (req.method === 'POST' && p === '/api/tokens/update') { try { const b = await req.json().catch(() => ({})) as { id?: unknown; role?: unknown; repos?: unknown }; return json(await updateToken(env, '渡辺さん（画面）', String(b.id ?? ''), b)); } catch (e) { return errorJson((e as Error).message, 400); } }
    if (req.method === 'POST' && p === '/api/tokens/revoke') { try { return json(await revokeToken(env, String(((await req.json().catch(() => ({}))) as { id?: unknown }).id ?? ''))); } catch (e) { return errorJson((e as Error).message, 400); } }
    if (req.method === 'GET' && p === '/api/repos') return json((await env.DB.prepare('SELECT DISTINCT repo FROM plan_projects ORDER BY repo').all<{ repo: string }>()).results.map(r => r.repo));
    // 研究マップ（段階1）：読む・枝を立てる・根拠と工程へのリンク。書く人は「渡辺さん（画面）」
    if (req.method === 'GET' && p === '/api/research') return json({ maps: await listMaps(env, repo) });
    if (req.method === 'GET' && p === '/api/research/map') return json({ ...(await readMap(env, repo, String(url.searchParams.get('id') ?? ''))), kinds: CARD_KINDS, fields: BODY_FIELDS, common: COMMON_FIELDS, roles: REF_ROLES, addable: ADDABLE_ROLES, outcomes: OUTCOMES, works: WORKS, verdicts: VERDICTS, stances: STANCES, stance_order: STANCE_ORDER, stance_kinds: STANCE_KINDS });
    if (req.method === 'GET' && p === '/api/research/card') return json(await readCardRev(env, repo, String(url.searchParams.get('id') ?? ''), Number(url.searchParams.get('rev'))));
    // 1行で始める：その1行がマップの名前と起点（既定は「案」。問いから始めるときは kind=question）
    if (req.method === 'POST' && p === '/api/research/new') {
      const b = await req.json().catch(() => ({})) as Record<string, unknown>;
      const line = String(b.line ?? '').trim();
      try {
        return json(await createMap(env, repo, '渡辺さん（画面）', { project: String(b.project ?? ''), title: line, root: { title: line, kind: String(b.kind ?? 'idea') }, request_id: b.request_id ? String(b.request_id) : undefined }));
      } catch (e) { if (e instanceof RequestConflict) return json({ error: e.message }, 409); throw e; }
    }
    const RW: Record<string, (env: Env, repo: string, by: string, b: never) => Promise<unknown>> = { branch, ref: addRef, update: updateCard, state: setState, stance: setStance, compare: createCompare, decide: createDecision };
    const rw = p.match(/^\/api\/research\/(branch|ref|update|state|stance|compare|decide)$/);
    if (req.method === 'POST' && rw) {
      const b = await req.json().catch(() => ({})) as Record<string, unknown>;
      try { return json(await RW[rw[1]](env, repo, '渡辺さん（画面）', b as never)); }
      catch (e) {
        if (e instanceof RevConflict) return json({ error: e.message, current: e.current }, 409);
        if (e instanceof RequestConflict) return json({ error: e.message }, 409);
        throw e;
      }
    }
    if (req.method === 'GET' && p === '/api/plan') { const v = await planView(env, repo); return json({ ...v, proposals: await proposalStates(env, repo), research: await listMaps(env, repo) }); }
    if (req.method === 'GET' && p === '/api/log') return json(await history(env, repo, url.searchParams.get('target') || undefined, Math.min(100, Number(url.searchParams.get('limit')) || 30)));
    // 既読（端末をまたいで共有。読み手は今は渡辺さん一人）
    if (req.method === 'GET' && p === '/api/seen') return json(await listTalkSeen(env));
    if (req.method === 'POST' && p === '/api/seen') { const b = await req.json().catch(() => ({})) as Record<string, unknown>; await markTalkSeen(env, repo, String(b.thread ?? ''), String(b.upto ?? '')); return json({ ok: true }); }
    // ②：スレッドの閉じる・再開（閉じるのは残りが無いときだけ。サーバーで確かめる）、依頼の確認、質問の保留
    if (req.method === 'POST' && (p === '/api/thread' || p === '/api/confirm' || p === '/api/hold')) {
      const b = await req.json().catch(() => ({})) as Record<string, unknown>;
      if (p === '/api/confirm') { await confirmRequest(env, repo, Number(b.id)); return json({ ok: true }); }
      if (p === '/api/hold') { await holdQuestion(env, repo, Number(b.id), b.until == null || b.until === '' ? null : String(b.until)); return json({ ok: true }); }
      const th = String(b.thread ?? '');
      if (b.action === 'reopen') { await reopenThread(env, repo, th, '渡辺さん（画面）', b.memo ? String(b.memo) : undefined); return json({ ok: true }); }
      if (b.action !== 'close') return errorJson('action は close か reopen', 400);
      try { await closeThread(env, repo, th, '渡辺さん（画面）', b.memo ? String(b.memo) : undefined); } catch (e) { if (e instanceof Blocked) return json({ error: e.message, blockers: e.blockers }, 409); throw e; }
      return json({ ok: true });
    }
    // ピン（主要・止める）：決めるのは渡辺さん。主要は1つだけ（サーバーで外す）
    if (req.method === 'POST' && p === '/api/pin') {
      const b = await req.json().catch(() => ({})) as Record<string, unknown>;
      await pinProject(env, repo, '渡辺さん（画面）', String(b.project ?? ''), b.pin ? String(b.pin) as 'main' | 'stop' : null, b.why ? String(b.why) : undefined);
      return json({ ok: true });
    }
    if (req.method === 'POST' && p === '/api/sync') return json(await syncGh(env, repo, true));
    // 画面から書けるのは3つだけ：差し込み（スマホからすぐ残す）・質問への答え・項目への書き込み
    if (req.method === 'POST' && (p === '/api/inbox' || p === '/api/answer' || p === '/api/comment')) {
      const b = await req.json().catch(() => ({})) as Record<string, unknown>;
      if (p === '/api/comment') { await addComment(env, repo, String(b.item ?? ''), '渡辺さん', String(b.text ?? '')); return json({ ok: true }); }
      if (p === '/api/inbox') return json(await interrupt(env, repo, '渡辺さん（画面）', String(b.t ?? ''), { note: b.note ? String(b.note) : undefined }));
      await answer(env, repo, Number(b.id), String(b.answer ?? ''), '渡辺さん', { replace: b.replace === true });
      return json({ ok: true });
    }
    return errorJson('見つかりません', 404);
  } catch (e) {
    if (e instanceof TooLong) return errorJson(e.message, 413);
    if (e instanceof AnswerConflict) return json({ error: e.message, current: e.current }, 409);
    console.error(e);
    return errorJson(e instanceof Error ? e.message : String(e), 500);
  }
}
