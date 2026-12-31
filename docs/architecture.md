# 架構

`#` 後面的內容不會送到伺服器，所以 token 不會進 access log 或 Referer。代價是伺服器看不到它，必須先回一個小頁面，由瀏覽器端 JS 讀出 token、換成 HttpOnly cookie。整個設計都繞著這件事。

## L1 Context

```mermaid
flowchart LR
  owner["[Person] 站長<br/>設定 token、分享連結"]
  visitor["[Person] 訪客<br/>持有 domain/#/TOKEN 連結"]
  site["[System] 受保護的網站<br/>內含 fragment-gate"]
  platform["[External] Serverless 平台<br/>CF Workers / Vercel，提供 env 與 HTTPS"]
  store["[External，選用] KV / DB<br/>verify 鉤子自行查詢"]
  owner -->|分享連結| visitor
  visitor -->|HTTPS| site
  owner -->|設定 AUTH_TOKEN| platform
  platform -->|執行| site
  site -.->|verify| store
```

## L2 Container

```mermaid
flowchart LR
  subgraph browser["瀏覽器"]
    page["[Container] 驗證頁 + client script<br/>讀 location.hash"]
    jar["[Container] Cookie jar<br/>__Host-fragment-gate"]
  end
  subgraph runtime["Serverless runtime"]
    gate["[Container] fragment-gate<br/>TypeScript, Web Crypto"]
    app["[Container] 你的 app<br/>Hono / Next / 靜態檔"]
  end
  page -->|"POST /api/auth, Bearer"| gate
  gate -->|Set-Cookie| jar
  jar -->|每個請求帶上| gate
  gate -->|通過才放行| app
```

## L3 Component

```mermaid
flowchart TB
  hono["hono.ts<br/>Hono middleware"] --> core["index.ts<br/>createGate：設定、流程、fail closed"]
  core --> routes["routes.ts<br/>public / protect 判定"]
  core --> session["session.ts<br/>cookie 簽發、驗證、token 比對"]
  core --> client["client.ts<br/>驗證頁 HTML 與瀏覽器 JS"]
```

## L4 Code：公開介面

```ts
// fragment-gate
export interface GateOptions<Env = unknown> {
  token?: string; //            env AUTH_TOKEN
  verify?: (token: string, ctx: { request: Request; env: Env }) => boolean | Promise<boolean>;
  secret?: string; //           env AUTH_SESSION_SECRET，未設則用 token；只用 verify 時必填
  maxAge?: number; //           秒，env AUTH_MAX_AGE，預設 604800
  path?: string; //             預設 '/api/auth'
  public?: string[]; //         白名單：不用驗證
  protect?: string[]; //        黑名單：一定要驗證
}

/** 回傳 undefined 代表放行；回傳 Response 代表已攔下 */
export type Gate<Env = unknown> = (request: Request, env?: Env) => Promise<Response | undefined>;
export function createGate<Env = unknown>(options?: GateOptions<Env>): Gate<Env>;

// fragment-gate/hono（只 import type，沒有 runtime 依賴；hono 列為 optional peer）
export function fragmentGate(options?: GateOptions): MiddlewareHandler;
```

設定優先序：程式碼 > 傳入的 `env` > `process.env` > 預設值，逐項判斷。
session 密鑰的 env 不叫 `AUTH_SECRET`，因為 Auth.js 已使用該名稱，誤讀會讓「換 token 即登出」失效。

```ts
// 原生 Worker
const gate = createGate({ public: ['/blog/*'], protect: ['/blog/admin/*'] });
export default { fetch: async (req, env) => (await gate(req, env)) ?? app(req) };
// Hono
app.use(fragmentGate());
// Vercel middleware
export default (req: Request) => gate(req);
```

## HTTP 介面

| 請求                                                     | 回應                            |
| -------------------------------------------------------- | ------------------------------- |
| `GET {path}`                                             | 200，client script              |
| `POST {path}` + `Authorization: Bearer <片段中的 token>` | 204 + `Set-Cookie`，或 401      |
| 其他方法 `{path}`                                        | 405                             |
| 公開路徑，或 cookie 有效                                 | 放行（`undefined`）             |
| 未驗證，`Accept` 含 `text/html` 的 GET/HEAD              | 401，驗證頁                     |
| 未驗證，其他                                             | 401 純文字                      |
| 設定錯誤或 `verify` 拋錯                                 | 500 + `console.error`，絕不放行 |

所有回應都帶 `Cache-Control: no-store`。
Cookie：`__Host-fragment-gate=<exp>.<hmac>; Path=/; Max-Age=…; HttpOnly; Secure; SameSite=Lax`。用 Lax 而非 Strict，否則從外部連結點進來會被當成未登入。

## 主要流程

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant G as fragment-gate
  participant A as App
  B->>G: GET /（#/TOKEN/pathname?p=a 不會送出）
  G-->>B: 401 驗證頁
  B->>G: GET /api/auth（script）
  B->>G: POST /api/auth, Bearer TOKEN
  G-->>B: 204 + Set-Cookie
  Note over B: replaceState('/pathname?p=a') 後 reload
  B->>G: GET /pathname?p=a + cookie
  G->>A: 放行
```

## 安全性決策

- **繞過黑名單**：`/%61dmin/x` 不會命中 `/admin/*`，但 Hono 會解碼後照樣路由。做法是原始與解碼正規化後的路徑都比對：任一命中 protect 就鎖，兩者都命中 public 才放行，解碼失敗就鎖。
- **`/admin/*` 也要涵蓋 `/admin`**：結尾 `/*` 轉成 `{/*}?`；`/administrator` 不受影響。
- **漏寫開頭的 `/`**：`admin/*` 永遠不會命中，等於沒保護，所以建立 gate 時就拋錯。
- **結尾斜線**：`protect: ['/admin']` 也會鎖 `/admin/`，因為不少框架把兩者視為同一頁。
- **`verify` 只認 `true`**：沒有型別檢查的呼叫端若回傳其他 truthy 值，不會開門。
- **Open redirect**：`#/TOKEN//evil.com` 交給 `history.replaceState`，跨網域會直接拋錯，此時退回 `/`。
- **比對**：token 與簽章都用 `crypto.subtle.verify` 的定時比對，不自己寫。
- **弱 token**：session 密鑰少於 16 字元視為設定錯誤。README 建議 `openssl rand -hex 32`。
- **`hashchange`**：停在驗證頁時才貼上 token 連結不會重新載入頁面，script 必須監聽此事件。
- **client script 用字串常數**：不用 `fn.toString()`，因為打包器可能注入只存在於伺服器端的輔助函式。
