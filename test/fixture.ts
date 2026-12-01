// 試験用の工程と GitHub の写し（小さな作り物）
export const REPO = 'Watanabe-Masao/weather-note-cf';
export const SEED = {
  projects: [
    { id: 'ui', name: '1日の画面', issue: '#646', ord: 0, goals: [['ひと目が入る', 'done'], ['実機の手直し', 'doing']], items: [
      { id: 'ui-1', t: 'ひと目のグラフ', s: 'done', from: '2026-12-01', ref: '#645', kind: 'feat', owner: 'メイン' },
      { id: 'ui-2', t: '気温の立ち位置', s: 'doing', from: '2026-12-01', to: '2026-12-02', ref: '#646・#649', kind: 'feat', owner: 'メイン', closes: [649], deps: ['ui-1'], qa: [['Q7', '未確認']] },
      { id: 'ui-3', t: '実機で見る：ひと目', s: 'wait', from: '2026-12-01', to: '2026-12-07', wait: ['device', '渡辺さん'], ball: 'any', ask: '気になる所をスクリーンショットで', kind: 'check', owner: '渡辺さん', deps: ['ui-2'] },
    ] },
    { id: 'moon', name: '満月の物語', ord: 1, goals: [['実機確認', 'todo']], items: [
      { id: 'moon-1', t: '払う試験を直す', s: 'doing', from: '2026-12-01', ref: '#652', kind: 'fix', owner: '満月の物語', prem: [{ t: '落ちるのは e2e だけ', moved: true }] },
      { id: 'moon-2', t: '予告', s: 'date', mile: '2026-12-22', kind: 'event' },
      { id: 'moon-3', t: '調査 R5b', s: 'date', mile: '2026-12-02', ref: '#601', kind: 'research', owner: '調査' },
    ] },
  ],
  qa: { Q7: { layer: 'all', scope: 'すべての PR', name: 'マージの前の CI', v: 1, cond: 'すべての PR', how: 'check と e2e', pass: 'すべて success', src: 'thread-rules', auto: 'ci' } },
  layers: [{ id: 'all', name: '全体', scope: 'すべて' }],
};
const t = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
/** GitHub の issues の一覧（REST）の答え */
export const GH_LIST = [
  { number: 652, title: '満月の物語：払う試験', state: 'open', draft: false, body: '- [x] 調べる\n- [ ] 直す', created_at: t(2), closed_at: null, updated_at: t(1), pull_request: { merged_at: null } },
  { number: 601, title: '調査：WPE 準備', state: 'open', draft: true, body: '', created_at: t(300), closed_at: null, updated_at: t(3), pull_request: { merged_at: null } },
  { number: 649, title: '気温の立ち位置', state: 'closed', body: '', created_at: t(30), closed_at: t(20), updated_at: t(20), pull_request: { merged_at: t(20) } },
  { number: 646, title: '今後のビュー：順位', state: 'open', body: '- [ ] 入れる', created_at: t(40), closed_at: null, updated_at: t(25) },
  { number: 645, title: 'ひと目のグラフ', state: 'closed', body: '', created_at: t(50), closed_at: t(45), updated_at: t(45), pull_request: { merged_at: t(45) } },
];
export function fakeGitHub() {
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL | Request, o?: RequestInit) => {
    const url = new URL(String(u));
    if (url.host !== 'api.github.com') return real(u, o);
    if (/\/issues$/.test(url.pathname)) return Response.json(url.searchParams.get('page') === '1' ? GH_LIST : []);
    const pr = url.pathname.match(/\/pulls\/(\d+)$/);
    if (pr) { const i = GH_LIST.find(x => x.number === +pr[1]); return Response.json({ head: { sha: 'sha' + pr[1] }, merged_at: i?.pull_request?.merged_at ?? null }); }
    if (/\/commits\/sha649\/check-runs$/.test(url.pathname)) return Response.json({ check_runs: [{ name: 'check', status: 'completed', conclusion: 'success' }, { name: 'e2e', status: 'completed', conclusion: 'success' }, { name: 'CodeRabbit', status: 'completed', conclusion: 'skipped' }] });
    return new Response('nf', { status: 404 });
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}
