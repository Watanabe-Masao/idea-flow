export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** 読むだけのトークン（公開リポジトリなら無くてよい） */
  GITHUB_TOKEN?: string;
  /** 読む用で届かないときに使う、もう1つのトークン */
  GITHUB_WRITE_TOKEN?: string;
  ADMIN_TOKEN: string;
  /** Claude のコネクタ（MCP）用の合言葉。URL の /mcp/<MCP_TOKEN> に入れる */
  MCP_TOKEN?: string;
  /** 認証された身元（入口で決める。履歴の actor に残る） */
  AUTH?: Identity;
}

export type Role = 'main' | 'worker' | 'read';
/** 認証された身元：どの合言葉で入ったか（label）と許可（role・repos） */
export interface Identity { label: string; role: Role; repos: string[] | null; legacy?: boolean }
