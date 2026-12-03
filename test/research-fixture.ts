// 本番の黒球温度マップ（weather-note-cf の bg、2026-12-03 時点：18 枚・関係 31 本）と同じ親子と関係を、試験用に起こす。
// ID の番号・親・関係の向きは本番と同じ。工程の項目 ID だけ、試験の工程表にあるものへ読み替える
import { addRef, branch, createMap } from '../src/research.ts';

type Env = Parameters<typeof createMap>[0];
export const BK_CARDS: [n: number, parent: number, kind: string, title: string][] = [
  [2, 1, 'hypothesis', '照り返し'], [3, 1, 'hypothesis', '風'], [4, 1, 'survey', '観測条件'],
  [5, 1, 'fact', '太陽の高さの上の端で高めに出る（評価と調整の期間）'], [6, 1, 'fact', '2026年も太陽の高さ55°以上で高めに出る'],
  [7, 1, 'survey', '端と中心・式と実測の効き方の比べ'], [8, 7, 'fact', '同じ日射では、太陽が高いほど実測は冷えるのに式はあまり冷えない'],
  [9, 7, 'hypothesis', '直達の当たり方（直達の割合・球への当たり方）'], [10, 2, 'verify', '日射の項の試作 R1・R2・R3（調整の期間）'],
  [11, 2, 'verify', '2026年4〜10月で C0 と R3 を1回だけ比べる'], [12, 11, 'hypothesis', 'R3 の減りは別のずれの肩代わり'],
  [13, 2, 'fact', '照り返し 0.45 → 0.2 で晴れた昼の偏りが大きく動く'], [14, 3, 'fact', '風で冷える効きが、日射の強さで逆向きにずれる'],
  [15, 3, 'fact', '風速計の移設で風速が約 1.6 倍に'], [16, 3, 'verify', '風の項の試作 W1・W2（調整の期間）'],
  [17, 4, 'fact', '露場は芝、まわりに建物と木（航空写真での確かめ）'], [18, 4, 'fact', '品質コード 3 の年は黒球で測った値ではない'],
];
/** 支持・留保（このカード → 根拠のカード） */
export const BK_CARD_REFS: [card: number, role: string, target: number][] = [
  [2, 'support', 10], [2, 'reserve', 11], [2, 'reserve', 13], [2, 'reserve', 17], [2, 'reserve', 8],
  [3, 'reserve', 14], [3, 'reserve', 15], [3, 'reserve', 16], [9, 'reserve', 8], [9, 'reserve', 10], [12, 'reserve', 10], [12, 'reserve', 11],
];
export async function seedBlackGlobe(env: Env, repo: string, project: string, map: string, plan: [string, string, string, string]) {
  const id = (n: number) => `${map}-${n}`;
  await createMap(env, repo, 'メイン', { project, id: map, title: '黒球温度（本番の形）', root: { title: '高い太陽の下で、なぜ黒球温度を高めに推定する？', q: '太陽が高いときの偏りは、どの要因で説明できるか' }, request_id: `${map}-m` });
  for (const [n, p, kind, title] of BK_CARDS) {
    const r = await branch(env, repo, 'メイン', { parent: id(p), kind, title, request_id: `${map}-c${n}` });
    if (r.card !== id(n)) throw new Error(`番号がずれた：${r.card} ≠ ${id(n)}`);
  }
  for (const [c, role, t] of BK_CARD_REFS) await addRef(env, repo, 'メイン', { card: id(c), role, target: id(t), request_id: `${map}-r${c}-${role}-${t}` });
  // 工程：風 → 冬の自前観測、観測条件 → 座標の確かめ、露場 → 問い合わせ、2026年の比較 → 2027年の確かめ
  const [p24, p27, p23, p25] = plan;
  for (const [c, t] of [[3, p24], [4, p27], [17, p23], [11, p25]] as const) await addRef(env, repo, 'メイン', { card: id(c), role: 'plan', target: t, request_id: `${map}-p${c}` });
  // 出典：露場（人が航空写真で確かめた）以外の 13 枚に #725。移設と品質コードには #727 も
  for (const c of [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18]) await addRef(env, repo, 'メイン', { card: id(c), role: 'source', target: '#725', request_id: `${map}-s${c}` });
  for (const c of [15, 18]) await addRef(env, repo, 'メイン', { card: id(c), role: 'source', target: '#727', request_id: `${map}-t${c}` });
}

/** 負荷の確かめ用（段階4）：300 枚。照り返しの下に深さ 20 の一本道（起点から L21）、ほかの枝は幅広く（1 枚の下に 40 枚など） */
export async function seedBig(env: Env, repo: string, project: string, map: string) {
  await createMap(env, repo, 'メイン', { project, id: map, title: '負荷の確かめ（300枚）', root: { title: '300 枚・深さ 20 の負荷試験' }, request_id: `${map}-m` });
  let n = 1; const id = (k: number) => `${map}-${k}`;
  const add = async (parent: number, kind: string, title: string) => { n++; const r = await branch(env, repo, 'メイン', { parent: id(parent), kind, title, request_id: `${map}-c${n}` }); if (r.card !== id(n)) throw new Error(`番号がずれた ${r.card}`); return n; };
  const tops: number[] = [];
  for (let i = 0; i < 6; i++) tops.push(await add(1, i % 2 ? 'survey' : 'hypothesis', `枝 ${i + 1}`));
  // 深さ 20 の一本道（枝 1 の下）
  let p = tops[0];
  const deep: number[] = [];
  for (let d = 0; d < 19; d++) { p = await add(p, ['verify', 'hypothesis', 'survey', 'fact'][d % 4], `深い段 ${d + 3}`); deep.push(p); }
  // 幅広い枝（枝 2 の下に 40 枚、そのそれぞれの下に数枚）
  const wide: number[] = [];
  for (let i = 0; i < 40; i++) wide.push(await add(tops[1], 'idea', `横に並ぶ案 ${i + 1}`));
  while (n < 300) { const w = wide[(n * 7) % wide.length]; await add(n % 3 ? w : tops[2 + (n % 4)], 'fact', `記録 ${n + 1}`); }
  for (let k = 2; k <= 40; k += 3) await addRef(env, repo, 'メイン', { card: id(k), role: k % 2 ? 'support' : 'reserve', target: id(k + 50), request_id: `${map}-r${k}` });
  return { deepest: id(deep[deep.length - 1]), total: n };
}
