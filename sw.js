// 圏外でも開けるようにする係(Service Worker = ページの裏で動く、通信の受付)
// ・ページとファイルは、端末に覚えた分(キャッシュ)から出す。電波が弱くてもすぐ開く
// ・ページが開くたびに、裏で新しい版が無いか確かめる(js/offline.js が 'check' を送る)
// ・覚えるファイルは index.html の <script> と <link> から拾うので、ファイルを足してもここは直さなくてよい
// ・1つでも取れなかったら入れ替えない。新旧のファイルが混ざると動かなくなるため

const PREFIX = 'netsim-files-'; // 同じ github.io のほかのサイトと分けるための名前
const READY = '__ready'; // 全部そろった印。最後に書く
const ROOT = new URL('./', self.location).href;

let running = null;
let checkedAt = 0;

async function currentCache() {
  const names = (await caches.keys()).filter((n) => n.startsWith(PREFIX)).sort().reverse();
  for (const n of names) {
    const c = await caches.open(n);
    if (await c.match(ROOT + READY)) return c;
  }
  return null;
}

// 弱い電波では途中で切れることがあるので、3回まで取り直す
async function download(url, mode, tries = 3) {
  let res;
  let body;
  try {
    res = await fetch(url, { cache: mode });
    body = await res.arrayBuffer();
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((r) => setTimeout(r, 1000));
    return download(url, mode, tries - 1);
  }
  if (!res.ok || res.redirected) throw new Error(`${res.status} ${url}`);
  return { url, type: res.headers.get('content-type') || '', body };
}

const sameBytes = (a, b) => {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  return x.every((v, i) => v === y[i]);
};

// 返り値: true = 新しい版に入れ替えた / false = 変わっていない(または、初めて覚えた)
async function update() {
  const old = await currentCache();
  // 初めて覚えるとき: ページを開いたときに取ったばかりのものを使い回す(default)。遅い回線で二重に取らない
  // 2回目から: 変わっていないかをサーバーに毎回聞く(no-cache)
  const mode = old ? 'no-cache' : 'default';
  const page = await download(ROOT, mode);
  const html = new TextDecoder().decode(page.body);
  const refs = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)].map((m) => new URL(m[1], ROOT).href);
  if (!refs.some((u) => u.endsWith('/js/app.js'))) throw new Error('別のページが返ってきました'); // Wi-Fi のログイン画面など
  const files = [page, ...await Promise.all([...new Set(refs)].filter((u) => u.startsWith(ROOT)).map((u) => download(u, mode)))];

  if (old) {
    const kept = await Promise.all(files.map(async (f) => {
      const r = await old.match(f.url);
      return !!r && sameBytes(await r.arrayBuffer(), f.body);
    }));
    if (kept.every(Boolean)) return false;
  }
  const name = PREFIX + Date.now();
  const next = await caches.open(name);
  await Promise.all(files.map((f) => next.put(f.url, new Response(f.body, { headers: { 'content-type': f.type } }))));
  await next.put(ROOT + READY, new Response('ok'));
  // 消すのは自分より古いものだけ。sw.js を更新したときは新旧2つの係が同時に動くので、相手の新しい分を消さない
  await Promise.all((await caches.keys()).filter((n) => n.startsWith(PREFIX) && n < name).map((n) => caches.delete(n)));
  return !!old;
}

function check() {
  if (!running) {
    running = update().then((changed) => {
      checkedAt = Date.now();
      return changed;
    }).finally(() => { running = null; });
  }
  return running;
}

self.addEventListener('install', (e) => {
  e.waitUntil(check().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('message', (e) => {
  if (e.data !== 'check' || !e.ports[0]) return;
  e.waitUntil((async () => {
    let updated = false;
    let online = true;
    // 覚えた直後(初めて開いたとき)は、同じものをもう一度取りに行かない
    if (running || Date.now() - checkedAt > 30000) {
      try {
        updated = await check();
      } catch (err) {
        online = false;
      }
    }
    e.ports[0].postMessage({ ready: !!(await currentCache()), updated, online });
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(ROOT)) return;
  url.search = '';
  url.hash = '';
  const key = url.href === `${ROOT}index.html` ? ROOT : url.href;
  e.respondWith((async () => {
    const c = await currentCache();
    return (c && await c.match(key)) || fetch(e.request);
  })());
});
