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
    jar["[Container] Cookie jar<br/>__Host-fragment-gate-api-auth"]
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
  token?: string; //            env AUTH_TOKEN，至少 16 字元
  verify?: (token: string, ctx: { request: Request; env: Env }) => boolean | Promise<boolean>;
  secret?: string; //           env AUTH_SESSION_SECRET，未設則用 token；有 verify 時必填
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

路徑樣式只有三種寫法：固定文字、`:name`（一段）、結尾的 `/*`（自己與底下全部）。`*` 等於 `/*`，其他寫法在建立 gate 時拋錯。

設定優先序：程式碼 > 傳入的 `env` > `process.env` > 預設值，逐項判斷。
session 密鑰的 env 不叫 `AUTH_SECRET`，因為 Auth.js 已使用該名稱，誤讀會用到不相干的密鑰。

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
| `POST {path}`，沒有 `Authorization`                      | 204 有 session，401 沒有        |
| 其他方法 `{path}`                                        | 405                             |
| 公開路徑，或 cookie 有效                                 | 放行（`undefined`）             |
| 未驗證，`Accept` 含 `text/html` 的 GET/HEAD              | 401，驗證頁                     |
| 未驗證，其他                                             | 401 純文字                      |
| 設定錯誤或 `verify` 拋錯                                 | 500 + `console.error`，絕不放行 |

所有回應都帶 `Cache-Control: no-store`。
Cookie：`__Host-fragment-gate-api-auth=<exp>.<hmac>; Path=/; Max-Age=…; HttpOnly; Secure; SameSite=Lax`。用 Lax 而非 Strict，否則從外部連結點進來會被當成未登入。名稱結尾取自 `path`，同網域的兩個 gate 才不會互相蓋掉。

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
  B->>G: POST /api/auth（確認瀏覽器收下 cookie）
  G-->>B: 204
  Note over B: replaceState 清掉 token，再 location.replace('/pathname?p=a')
  B->>G: GET /pathname?p=a + cookie
  G->>A: 放行
```

## 安全性決策

- **路徑有歧義就鎖**：`/%61dmin/7%2Fx` 在不同框架會解讀成不同路徑（全部解碼、只解一部分、完全不解）。與其逐一模擬，不如規定：含編碼過的 `/`、`\`、`%` 或控制字元，或解碼失敗，一律需要 session。代價是 `/blog/100%25` 這類公開網址也會被鎖。
- **protect 與 public 用不同標準**：protect 比對解碼後的路徑，忽略多餘的 `/`；public 比對送來的原樣，因為不解碼的框架會把 `/%62log` 交給別的處理器。兩邊都往「多鎖」的方向走。
- **不用 `URLPattern`**：它的比對是正規表示式，`/admin/**/edit`、`/*/*/*/*/edit`、`/:a-:b-:c` 遇到長網址會卡死整個程序；也會接受 `/admin/[id]` 這類永遠不命中的寫法，等於沒保護。逐段比對沒有回溯。
- **區分大小寫**：與 URL 標準、Hono、Next.js 一致。Express 或不分大小寫的磁碟要改用 `public` 白名單。
- **網址未正規化就鎖**：Workers 可能把 `/admin/..` 或結尾帶 `?` 的 `Host` 原樣交進來。gate 解析後看到公開路徑，Hono 卻看到 `/admin`。網址裡有 `#` 也一樣：瀏覽器不會送出，但 4.11.9 以前的 Hono 會把它當成路徑的一部分。
- **Next.js 用 `nextUrl`**：`request.url` 含 basePath 與語系，照字面比對會讓 `protect` 完全失效。
- **Next.js 的別名網址就鎖**：同一頁也能從 `/admin.segments/…`、`/_next/data/…/admin.json` 取得，這些網址比對不到 `/admin`。舊版原始碼另有 `.prefetch.rsc` 和 `.action`，沒有重現出外洩，一併鎖住。不去還原成原本的頁面，一律需要 session。代價是公開頁面的這類網址也會被鎖，頁面本身不受影響。
- **`verify` 必須另設密鑰**：若用 token 簽章，知道舊 `AUTH_TOKEN` 的人能自己簽 session，猜 token 也能走 cookie 而繞過 `verify` 的限流。
- **session 綁定 `path` 與 token**：共用 `AUTH_SESSION_SECRET` 的測試站與正式站不會互通，換 token 也一定全員登出。`verify` 沒有固定 token 可綁，每個站要用不同的 secret。
- **調低 `maxAge` 只是暫停**：剩餘時間比新 session 還長的 cookie 會被拒絕，另留 60 秒給伺服器之間的時鐘誤差。等剩餘時間降到新上限內，或把 `maxAge` 調回去，它又會生效。要真正結束 session 得換 token 或 secret。
- **設定必須是文字**：忘記 `await` 的 Promise 會被轉成公開的 `[object Promise]` 當密鑰，所以型別不對就回 500。
- **`verify` 只認 `true`**：沒有型別檢查的呼叫端若回傳其他 truthy 值，不會開門。
- **Open redirect**：目標網址解析後若不是同一個 origin（例如 `#/TOKEN//evil.com`），退回 `/`。
- **比對**：token 與簽章都用 `crypto.subtle.verify` 的定時比對，不自己寫。
- **弱 token**：token 或 session 密鑰少於 16 字元視為設定錯誤，更短的只能透過 `verify` 接受。token 前後有空白（例如多一個換行）也算設定錯誤，否則照原樣貼上 token 的連結都無效（要寫成 `%0A` 才對得上），卻沒有任何 log。README 建議 `openssl rand -hex 32`。
- **`hashchange`**：停在驗證頁時才貼上 token 連結不會重新載入頁面，script 必須監聽此事件；連貼兩個時只認最後一個。
- **先清掉 token 再換頁**：`location.replace` 會載入新文件，「上一頁」與 `#part` 定位才正確。換頁前網址就先改成目標頁，載入慢時重新整理才不會跑錯頁；有 `#part` 時多帶一個空查詢（`/?#part`），否則瀏覽器只會捲動而不載入。所有網址都用絕對路徑，頁面上的 `<base>` 就無法把 token 導到別處。
- **client script 用字串常數**：不用 `fn.toString()`，因為打包器可能注入只存在於伺服器端的輔助函式。
