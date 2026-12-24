// IP 計算機の画面(「サブネット」のダイアログのタブ)。計算は js/ipcalc.js
// 入れた IP は、この画面を開いている間だけ覚える。localStorage にも書かない(現場の本物の IP を入れるため)

const IC_TABS = [
  { id: 'calc', name: 'IP 計算' },
  { id: 'check', name: 'つながらない' },
  { id: 'alloc', name: '割り振り' },
  { id: 'quiz', name: '練習' },
];

const icNow = { calc: '', calcP: '24', ip: '', ipP: '24', gw: '', peer: '', peerP: '', peerGw: '', base: '', baseP: '24', needs: '', extra: true, used: '' };

// ---- 部品 ----

function icMaskSelect(key, blank) {
  const cur = icNow[key];
  let html = blank ? `<option value="">${blank}</option>` : '';
  for (let p = 8; p <= 32; p++) html += `<option value="${p}">/${p} (${snIp(snMask(p))})</option>`;
  if (cur !== '' && Number(cur) < 8) html += `<option value="${cur}">/${cur} (${snIp(snMask(Number(cur)))})</option>`;
  return `<select data-ic="${key}" aria-label="マスク">${html}</select>`;
}

const icInput = (key, place) => `<input type="text" inputmode="decimal" data-ic="${key}" value="${escapeHtml(icNow[key])}" placeholder="${place}" autocomplete="off" autocapitalize="off" spellcheck="false">`;

const icRow = (label, body) => `<div class="ic-row"><span class="ic-label">${label}</span><span class="ic-input">${body}</span></div>`;

const icCopyBtn = (text) => `<button type="button" class="ic-copy" data-copy="${escapeHtml(text)}" title="押すとコピー">${escapeHtml(text)}</button>`;

async function icCopy(btn) {
  const text = btn.dataset.copy;
  let ok = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    // クリップボードを使えない開き方(file:// など)のとき
    const t = document.createElement('textarea');
    t.value = text;
    document.getElementById('subnet-modal').appendChild(t);
    t.select();
    ok = document.execCommand('copy');
    t.remove();
  }
  const old = btn.dataset.label || btn.textContent;
  btn.dataset.label = old;
  btn.textContent = ok ? '✓ コピーした' : 'コピーできませんでした';
  clearTimeout(btn.icTimer);
  btn.icTimer = setTimeout(() => { btn.textContent = old; }, 1200);
}

// IP の欄を読む。欄に /27 まで書いてあれば、マスクの選択もそれに合わせる
function icField(pane, key, maskKey) {
  const r = icRead(icNow[key]);
  if (r && r.p != null && maskKey && icNow[maskKey] !== String(r.p)) {
    icNow[maskKey] = String(r.p);
    const sel = pane.querySelector(`[data-ic="${maskKey}"]`);
    if (![...sel.options].some((o) => o.value === String(r.p))) sel.add(new Option(`/${r.p} (${snIp(snMask(r.p))})`, String(r.p)));
    sel.value = String(r.p);
  }
  return r;
}

const icError = (text) => `<p class="ic-item ng">⚠ ${escapeHtml(text)}</p>`;

// ---- 1. IP 計算 ----

function icCalcForm() {
  return `${icRow('IP アドレス', icInput('calc', '例: 192.168.10.77'))}
    ${icRow('マスク', `<button type="button" class="ic-step" data-step="-1" title="1つ広く">−</button>${icMaskSelect('calcP')}<button type="button" class="ic-step" data-step="1" title="1つせまく">+</button>`)}`;
}

function icCalcResult(pane) {
  const r = icField(pane, 'calc', 'calcP');
  if (!r) return '<p class="cfg-note">IP を入れると、すぐ下に結果が出ます。<code>192.168.10.77/27</code> や <code>192.168.10.77 255.255.255.224</code> を貼り付けても読めます。</p>';
  if (r.err) return icError(r.err);
  const x = icInfo(r.ip, Number(icNow.calcP));
  const all = [`${snIp(r.ip)}/${x.p}`, ...x.rows.map(([k, v]) => `${k}: ${v}`)].join('\n');
  return `<table class="ic-table">${x.rows.map(([k, v]) => `<tr><th>${k}</th><td>${icCopyBtn(v)}</td></tr>`).join('')}
    <tr><th>この IP は</th><td>${x.here}</td></tr><tr><th>種類</th><td>${x.kind}</td></tr></table>
    <div class="modal-actions sq-actions"><button type="button" class="ic-copy-all" data-copy="${escapeHtml(all)}">全部コピー</button></div>`;
}

// ---- 2. つながらないときのチェック ----

function icCheckForm() {
  return `<p class="ic-group">この機器(つながらない PC など)</p>
    ${icRow('IP アドレス', icInput('ip', '例: 192.168.10.77'))}${icRow('マスク', icMaskSelect('ipP'))}${icRow('ゲートウェイ', icInput('gw', '例: 192.168.10.1'))}
    <p class="ic-group">相手(分かるところだけでいい)</p>
    ${icRow('IP アドレス', icInput('peer', '例: 192.168.20.5'))}${icRow('マスク', icMaskSelect('peerP', '分からない'))}${icRow('ゲートウェイ', icInput('peerGw', ''))}`;
}

function icCheckResult(pane) {
  const a = icField(pane, 'ip', 'ipP');
  const b = icField(pane, 'peer', 'peerP');
  const gw = icRead(icNow.gw);
  const gw2 = icRead(icNow.peerGw);
  const errs = [['この機器の IP', a], ['この機器のゲートウェイ', gw], ['相手の IP', b], ['相手のゲートウェイ', gw2]].filter(([, r]) => r && r.err).map(([name, r]) => icError(`${name}: ${r.err}`));
  if (errs.length) return errs.join('');
  if (!a) return '<p class="cfg-note">この機器の IP とマスクを入れると、設定のおかしい所を探します。PC の設定は <code>ipconfig</code>(IP configuration = IP の設定を見る)、Cisco は <code>show ip interface brief</code> で見られます。</p>';
  const me = { ip: a.ip, p: Number(icNow.ipP), gw: gw ? gw.ip : null };
  const to = b ? { ip: b.ip, p: icNow.peerP === '' ? null : Number(icNow.peerP), gw: gw2 ? gw2.ip : null } : null;
  const { items, bad, route } = icCheck(me, to);
  const mark = { ng: '✕', warn: '⚠', ok: '○', info: '💡' };
  const order = ['ng', 'warn', 'ok', 'info'];
  let html = `<p class="ic-verdict ${bad ? 'ng' : 'ok'}">${bad ? 'おかしい所が見つかりました' : to ? 'アドレスの設定に、おかしい所はありません' : 'ここまでの設定に、おかしい所はありません'}</p>`;
  html += [...items].sort((x, y) => order.indexOf(x.level) - order.indexOf(y.level)).map((x) => `<div class="ic-item ${x.level}">${mark[x.level]} ${escapeHtml(x.text)}${x.fix ? `<span class="ic-fix">→ ${escapeHtml(x.fix)}</span>` : ''}</div>`).join('');
  if (!bad && to) html += icNextSteps(me, to, route);
  return html;
}

// アドレスが正しいのに通じないとき、次に見る所
function icNextSteps(me, to, route) {
  const first = route === 'gateway' && me.gw !== null ? me.gw : to.ip;
  const who = first === to.ip ? '相手' : 'ゲートウェイ';
  const L = [
    '線とランプ。スイッチのポートの <b>VLAN</b> が合っているか(Cisco は <code>show interfaces status</code>。status = 状態)',
    `<code>ping ${snIp(first)}</code> で${who}まで届くか`,
    `そのあと <code>arp -a</code>(ARP = IP から MAC を調べた記録、-a = all 全部)。${who}の MAC が出ていれば、線と VLAN は合っています`,
    ...(route === 'gateway' ? [`<code>tracert -d ${snIp(to.ip)}</code>(trace route = 道をたどる、-d = 名前を調べないので速い)で、どこで止まるか。ルーターには<b>行きと帰り、両方のルート</b>が要ります`] : []),
    '相手のファイアウォール。Windows は、初めは ping に答えない設定です(arp に出るのに ping だけ失敗するなら、これかも)',
    '同じ IP がほかの機器に付いていないか。相手の線を抜いても ping が返るなら、重複しています',
  ];
  return `<p class="ic-group">それでも通じないときは、上から順に</p><ol class="sq-steps">${L.map((x) => `<li>${x}</li>`).join('')}</ol>`;
}

// ---- 3. 割り振り ----

function icAllocForm() {
  return `${icRow('元のネットワーク', icInput('base', '例: 192.168.1.0'))}${icRow('マスク', icMaskSelect('baseP'))}
    ${icRow('要る台数<small>(1行に1つ)</small>', `<textarea data-ic="needs" rows="4" placeholder="営業 50&#10;総務 20&#10;カメラ 10" spellcheck="false">${escapeHtml(icNow.needs)}</textarea>`)}
    ${icRow('', `<label class="ic-check"><input type="checkbox" data-ic="extra"${icNow.extra ? ' checked' : ''}> ルーターの分を1つずつ足す</label>`)}
    ${icRow('使用中の範囲<small>(あれば)</small>', `<textarea data-ic="used" rows="2" placeholder="192.168.1.0/28&#10;192.168.1.100-120" spellcheck="false">${escapeHtml(icNow.used)}</textarea>`)}`;
}

function icAllocResult(pane) {
  const r = icField(pane, 'base', 'baseP');
  const needs = icNeeds(icNow.needs);
  const used = icUsed(icNow.used);
  const errs = [...(r && r.err ? [`元のネットワーク: ${r.err}`] : []), ...needs.errs, ...used.errs];
  if (errs.length) return errs.map(icError).join('');
  if (!r || !needs.list.length) return '<p class="cfg-note">元のネットワークと要る台数を入れると、重ならないように分けた表を出します。使用中の範囲は避けます。</p>';
  const p = Number(icNow.baseP);
  const x = icAllocate(r.ip, p, needs.list, used.list, icNow.extra ? 1 : 0);
  const lost = x.rows.filter((v) => v.net === null);
  const done = [...x.rows].filter((v) => v.net !== null).sort((a, b) => a.net - b.net);
  let html = lost.length
    ? `<p class="ic-verdict ng">入りきりません: ${lost.map((v) => `${escapeHtml(v.name)}(${v.n} 台 → /${v.p} が要る)`).join('、')}</p><p class="cfg-note">元のネットワークを広くする(/番号 を小さくする)か、台数を分けてください。</p>`
    : `<p class="ic-verdict ok">${snIp(snNet(r.ip, p))}/${p} に全部入りました</p>`;
  x.outside.forEach((u) => { html += `<div class="ic-item warn">⚠ 使用中の「${escapeHtml(u.text)}」は、元のネットワークの外なので関係ありません</div>`; });
  if (done.length) {
    html += `<div class="ic-scroll"><table class="ic-table ic-alloc"><tr><th>名前</th><th>台数</th><th>ネットワーク</th><th>使える範囲</th><th>マスク</th></tr>${done.map((v) => `<tr><td>${escapeHtml(v.name)}</td><td>${v.n}<small> / ${icUsable(v.p)}</small></td><td>${icCopyBtn(`${snIp(v.net)}/${v.p}`)}</td><td>${icRange(v.net, v.p)}</td><td>${snIp(snMask(v.p))}</td></tr>`).join('')}</table></div>`;
  }
  const free = x.free.slice(0, 12).map((f) => `${snIp(f.net)}/${f.p}`).join('、');
  html += `<p class="cfg-note">残り: ${x.left ? `${free}${x.free.length > 12 ? ` ほか ${x.free.length - 12} か所` : ''}(アドレス ${x.left.toLocaleString('en-US')} 個分)` : 'なし'}。台数の右の数字は、その大きさで使える台数です。</p>`;
  if (done.length) {
    const all = ['名前\t台数\tネットワーク\t使える範囲\tマスク', ...done.map((v) => [v.name, v.n, `${snIp(v.net)}/${v.p}`, icRange(v.net, v.p), snIp(snMask(v.p))].join('\t'))].join('\n');
    html += `<div class="modal-actions sq-actions"><button type="button" class="ic-copy-all" data-copy="${escapeHtml(all)}">表をコピー(Excel に貼れる)</button></div>`;
  }
  return html;
}

// ---- タブ ----

const IC_PANES = {
  calc: { form: icCalcForm, result: icCalcResult },
  check: { form: icCheckForm, result: icCheckResult },
  alloc: { form: icAllocForm, result: icAllocResult },
};

function icUpdate(tab) {
  const pane = document.querySelector(`#subnet-modal [data-pane="${tab}"]`);
  pane.querySelector('.ic-result').innerHTML = IC_PANES[tab].result(pane);
}

function icShowTab(tab, focus = true) {
  const modal = document.getElementById('subnet-modal');
  subnetSave({ tab });
  modal.querySelectorAll('.ic-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  modal.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
  if (tab === 'quiz') {
    if (!subnetNow.q) subnetNext();
    renderSubnet(focus);
    return;
  }
  icUpdate(tab);
  if (focus) modal.querySelector(`[data-pane="${tab}"] [data-ic]`).focus();
}

function icMaskKeyOf(key) {
  return { calc: 'calcP', ip: 'ipP', peer: 'peerP', base: 'baseP' }[key];
}

function initIpCalc() {
  const modal = document.getElementById('subnet-modal');
  modal.querySelector('.ic-tabs').innerHTML = IC_TABS.map((t) => `<button type="button" role="tab" class="ic-tab" data-tab="${t.id}">${t.name}</button>`).join('');
  modal.querySelectorAll('.ic-tab').forEach((b) => b.addEventListener('click', () => icShowTab(b.dataset.tab)));
  Object.keys(IC_PANES).forEach((tab) => {
    const pane = modal.querySelector(`[data-pane="${tab}"]`);
    pane.innerHTML = `<div class="ic-form">${IC_PANES[tab].form()}</div><div class="ic-result" aria-live="polite"></div>`;
    pane.querySelectorAll('select[data-ic]').forEach((s) => { s.value = icNow[s.dataset.ic]; });
    pane.addEventListener('input', (e) => {
      const key = e.target.dataset.ic;
      if (!key) return;
      icNow[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      // マスクを選び直したら、IP の欄に書いてあった /番号 は消す
      const ipKey = Object.keys(icNow).find((k) => icMaskKeyOf(k) === key);
      const r = ipKey && icRead(icNow[ipKey]);
      if (r && r.p != null) {
        icNow[ipKey] = snIp(r.ip);
        pane.querySelector(`[data-ic="${ipKey}"]`).value = icNow[ipKey];
      }
      icUpdate(tab);
    });
    pane.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.matches('input[type="text"]')) e.target.blur(); // スマホのキーボードを閉じて、結果を見せる
    });
    pane.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.copy !== undefined) icCopy(btn);
      if (btn.dataset.step) {
        const sel = pane.querySelector('[data-ic="calcP"]');
        sel.value = String(Math.min(32, Math.max(8, Number(sel.value) + Number(btn.dataset.step))));
        sel.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  });
}
