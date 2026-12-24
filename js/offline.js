// 圏外でも開けるようにする(覚える仕事は sw.js)。ここは登録と、画面への知らせだけ

const offNow = { ready: false, online: true };

// 計算機の下に出す1行
function offShow(text) {
  const el = document.getElementById('off-note');
  if (el) el.textContent = text;
}

function offRender() {
  if (!offNow.ready) offShow('圏外用の保存ができていません。電波のある所で開き直してください');
  else offShow(offNow.online ? '✓ 圏外でも使えます(端末に保存済み)' : '✓ 圏外でも使えます(今は端末に保存した版で動いています)');
}

function offBanner() {
  if (document.getElementById('off-banner')) return;
  const div = document.createElement('div');
  div.id = 'off-banner';
  div.setAttribute('role', 'status');
  div.innerHTML = '<span>新しい版があります。次に開いたときに切り替わります。<small>今すぐ切り替えると、保存していない構成は消えます</small></span><button type="button" class="primary">今すぐ</button><button type="button">あとで</button>';
  const [now, later] = div.querySelectorAll('button');
  now.addEventListener('click', () => window.location.reload());
  later.addEventListener('click', () => div.remove());
  document.body.appendChild(div);
}

// 裏の係に「新しい版が無いか見て」と頼む
function offCheck(worker) {
  const ch = new MessageChannel();
  ch.port1.onmessage = (e) => {
    offNow.ready = e.data.ready;
    offNow.online = e.data.online;
    offRender();
    if (e.data.updated) offBanner();
  };
  worker.postMessage('check', [ch.port2]);
}

// 係が動き出すまで待つ。途中で通信が切れると、係は捨てられる(redundant)
function offActive(reg) {
  const w = reg.installing || reg.waiting;
  if (reg.active || !w) return Promise.resolve(reg.active);
  return new Promise((resolve, reject) => {
    w.addEventListener('statechange', () => {
      if (w.state === 'activated') resolve(w);
      if (w.state === 'redundant') reject(new Error('保存の途中で失敗しました'));
    });
  });
}

// 失敗したら、10秒おきにやり直す
async function offRegister(tries) {
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    offCheck(await offActive(reg));
  } catch (e) {
    if (tries > 1) {
      setTimeout(offRegister, 10000, tries - 1);
      return;
    }
    offNow.ready = !!navigator.serviceWorker.controller;
    offNow.online = false;
    offRender();
  }
}

function initOffline() {
  // 計算機の URL(#calc など)で開いているときは、ホーム画面に「IP計算機」として追加できるようにする
  const manifest = document.querySelector('link[rel="manifest"]');
  const touchIcon = document.querySelector('link[rel="apple-touch-icon"]'); // iPhone 用
  const setManifest = () => {
    const calc = ['#calc', '#check', '#alloc'].includes(window.location.hash);
    manifest.setAttribute('href', calc ? 'calc.webmanifest' : 'manifest.webmanifest');
    touchIcon.setAttribute('href', calc ? 'icons/apple-touch-calc.png' : 'icons/apple-touch.png');
  };
  setManifest();
  window.addEventListener('hashchange', setManifest);

  // 手元で直しているとき(localhost)は、直した内容がすぐ出るように使わない。試すときは ?sw を付ける
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  if (!('serviceWorker' in navigator) || !window.location.protocol.startsWith('http') || (local && !window.location.search.includes('sw'))) return;
  if (navigator.serviceWorker.controller) { // もう覚えてある。新しい版の確認を待たずに知らせる
    offNow.ready = true;
    offRender();
  } else offShow('圏外用に保存しています… 終わるまで、このまま開いておいてください');
  offRegister(3);
  window.addEventListener('online', () => { if (!offNow.ready) offRegister(1); }); // 電波が戻ったとき
}

window.addEventListener('load', initOffline);
