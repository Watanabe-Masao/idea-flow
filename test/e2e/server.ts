// 画面のテスト用のサーバー：API は本物（src/api.ts）、D1 は test/fakeenv.ts、GitHub は test/fixture.ts の作り物で答える。
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fakeEnv } from '../fakeenv.ts';
import { handleApi } from '../../src/api.ts';
import { addComment, ask, importPlan } from '../../src/plan.ts';
import { REPO, SEED, fakeGitHub } from '../fixture.ts';

export async function start(port = 8788): Promise<Server> {
  fakeGitHub();
  const env = fakeEnv() as any;
  await importPlan(env, REPO, 'メイン', SEED as never);
  // ブラウザごとに同じサーバーで答えるので、答え待ちが残るよう多めに置く
  for (const q of ['見本の B 案でよいか', '#651 をマージしてよいか', '色は緑でよいか', '字幕を大きくするか']) await ask(env, REPO, 'メイン', q, { options: ['はい', 'あとで'] });
  const pub = new URL('../../public/', import.meta.url);
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    // 試験だけの入口：メインから質問を1つ足す（既読は D1 で共有されるので、ブラウザごとの回に新しい未読を置く）
    if (req.url!.startsWith('/__test/')) {
      const u = new URL(req.url!, 'http://x'), item = u.searchParams.get('item') || undefined;
      if (u.pathname === '/__test/ask') await ask(env, REPO, 'メイン', `試験の質問 ${Date.now()}`, { options: ['はい', 'あとで'], item });
      if (u.pathname === '/__test/reply') await addComment(env, REPO, item!, 'メイン', '見ました。直しておきます');
      res.writeHead(200); res.end('ok'); return;
    }
    if (req.url!.startsWith('/api/')) {
      const r = new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers as HeadersInit, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
      const out = await handleApi(r, env);
      res.writeHead(out.status, { 'content-type': 'application/json' }); res.end(Buffer.from(await out.arrayBuffer())); return;
    }
    const f = req.url!.split('?')[0].match(/^\/([\w.-]+\.(js|webmanifest|png))$/);
    if (f) { res.writeHead(200, { 'content-type': { js: 'text/javascript', webmanifest: 'application/manifest+json', png: 'image/png' }[f[2]]! }); res.end(readFileSync(new URL(f[1], pub))); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(readFileSync(new URL('index.html', pub)));
  });
  await new Promise<void>(r => srv.listen(port, r));
  return srv;
}
