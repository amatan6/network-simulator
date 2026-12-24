// 「サブネット」のダイアログと、サブネット計算の練習の画面。問題と答え合わせは js/subnet.js、IP 計算機のタブは js/ipcalc-ui.js
// 練習: 間違えたらヒントを出して、もう一度考えられる / テスト: 10問を時間を計って解き、最後にまとめて答え合わせ

const SUBNET_STORE = 'netsim-subnet-v1';
const SUBNET_TEST_SIZE = 10;

// step: 'ask'(解いている) / 'retry'(1回間違えた) / 'done'(答えを見せた) / 'result'(テストの結果)
const subnetNow = { q: null, step: 'ask', values: {}, marks: null, counted: false, test: null, streak: 0 };

// 記録 { tab(開いていたタブ), level, kind, stats: { 種類: { ok, ng } }, best: { レベル: { score, sec } } }
function subnetStore() {
  let s = {};
  try {
    s = JSON.parse(localStorage.getItem(SUBNET_STORE)) || {};
  } catch (e) {
    // 読めない記録は使わない
  }
  return { level: 1, kind: '', ...s, stats: s.stats || {}, best: s.best || {} };
}

function subnetSave(patch) {
  try {
    localStorage.setItem(SUBNET_STORE, JSON.stringify({ ...subnetStore(), ...patch }));
  } catch (e) {
    // localStorage が使えない環境では、記録しないだけ
  }
}

function subnetCount(kind, ok) {
  const { stats } = subnetStore();
  const s = stats[kind] || { ok: 0, ng: 0 };
  s[ok ? 'ok' : 'ng'] += 1;
  subnetSave({ stats: { ...stats, [kind]: s } });
}

const subnetKindName = (id) => window.SubnetQuiz.KINDS.find((k) => k.id === id).name;
const subnetTime = (sec) => `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, '0')}秒`;

// テストは、どの種類も同じ割合で出す
function subnetNext() {
  const S = window.SubnetQuiz;
  const { level, kind, stats } = subnetStore();
  const last = subnetNow.q && subnetNow.q.kind;
  Object.assign(subnetNow, { q: S.make(subnetNow.test || !kind ? S.pickKind(level, subnetNow.test ? {} : stats, last) : kind, level), step: 'ask', values: {}, marks: null, counted: false });
}

// ---- 描画 ----

// 2進数で見る。ネットワーク部とホスト部で色を分ける
function subnetBits(bits) {
  const cell = (n) => {
    let html = '';
    for (let i = 0; i < 32; i++) {
      if (i && i % 8 === 0) html += '<i>.</i>';
      html += `<span class="${i < bits.prefix ? 'net' : 'host'}">${Math.floor(n / 2 ** (31 - i)) % 2}</span>`;
    }
    return html;
  };
  return `<div class="sq-bits"><table>${bits.rows.map(([name, n]) => `<tr><th>${name}</th><td class="sq-bin">${cell(n)}</td><td>${window.SubnetQuiz.ip(n)}</td></tr>`).join('')}</table>
    <p class="cfg-note"><span class="net">青 = ネットワーク部(前から ${bits.prefix} 個)</span> / <span class="host">オレンジ = ホスト部(残り ${32 - bits.prefix} 個)</span></p></div>`;
}

function subnetExplain(q) {
  return `<ol class="sq-steps">${q.steps.map((s) => `<li>${s}</li>`).join('')}</ol>${q.bits ? `<details><summary>2進数で見る</summary>${subnetBits(q.bits)}</details>` : ''}`;
}

function subnetAnswerText(q) {
  return q.fields.map((f) => `${f.label}: <b>${f.type === 'prefix' ? '/' : ''}${f.type === 'num' ? Number(f.answer).toLocaleString('en-US') : f.answer}</b>`).join(' / ');
}

const SUBNET_PLACE = { ip: '例: 192.168.1.0', net: '例: 192.168.1.0', cidr: '例: 192.168.1.0/26', prefix: '例: 26', num: '数字' };

function subnetField(f, i) {
  const { values, marks, step } = subnetNow;
  const m = marks && marks[i];
  const off = step === 'done' ? ' disabled' : '';
  const v = values[f.key] || '';
  const mark = !m ? '' : m.ok ? '<span class="sq-ok">○</span>' : `<span class="sq-ng">${m.bad ? '' : '× '}${escapeHtml(m.note || (m.bad ? '' : '違います'))}</span>`;
  const input = f.type === 'choice'
    ? f.choices.map((c) => `<label class="sq-choice"><input type="radio" name="sq-${f.key}" data-key="${f.key}" value="${c}"${v === c ? ' checked' : ''}${off}> ${c}</label>`).join('')
    : `<input type="text" data-key="${f.key}" value="${escapeHtml(v)}" placeholder="${SUBNET_PLACE[f.type]}" autocomplete="off" spellcheck="false" aria-label="${f.label}"${off}>`;
  return `<div class="sq-field"><span class="sq-label">${f.label}</span><span class="sq-input">${input}${mark}</span></div>`;
}

function subnetTable() {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => {
    const size = 2 ** (8 - n);
    return `<tr><td>${n}</td><td><b>${256 - size}</b></td><td>${size}</td><td>/${8 + n}</td><td>/${16 + n}</td><td>/${24 + n}</td><td>${size > 2 ? size - 2 : '-'}</td></tr>`;
  }).join('');
  return `<details class="sq-table"><summary>早見表を見る</summary><table><tr><th>1 の数</th><th>マスクの数字</th><th>区切りの幅</th><th>2番目</th><th>3番目</th><th>4番目</th><th>使える台数<br>(4番目のとき)</th></tr>${rows}</table>
    <p class="cfg-note">覚えるのは「区切りの幅 = 256 − マスクの数字」だけ。何番目の数字でも同じです。</p></details>`;
}

function subnetStatsHtml() {
  const S = window.SubnetQuiz;
  const { stats } = subnetStore();
  const rows = S.KINDS.map((k) => {
    const s = stats[k.id];
    if (!s) return `<tr class="muted"><td>${k.name}</td><td>まだ</td><td></td></tr>`;
    const rate = Math.round((s.ok / (s.ok + s.ng)) * 100);
    return `<tr><td>${k.name}</td><td>${s.ok} / ${s.ok + s.ng}</td><td><span class="sq-bar"><span style="width:${rate}%"></span></span> ${rate}%</td></tr>`;
  }).join('');
  return `<details class="sq-stats"><summary>種類ごとの正解率</summary><table>${rows}</table><p class="cfg-note">「おまかせ」は、まだの種類と正解率の低い種類を多めに出します。1回目で合ったものだけ正解に数えます。</p></details>`;
}

function subnetResultHtml(test) {
  const good = test.list.filter((x) => x.ok).length;
  const best = subnetStore().best[test.level];
  const head = good === SUBNET_TEST_SIZE ? '🎉 全問正解!' : '結果';
  return `<p class="sq-score">${head} <b>${good} / ${SUBNET_TEST_SIZE}</b>(${subnetTime(test.sec)}、1問あたり ${Math.round(test.sec / SUBNET_TEST_SIZE)} 秒)${test.record ? ' <span class="sq-ok">自己ベスト!</span>' : best ? ` <span class="muted">自己ベスト ${best.score} / ${SUBNET_TEST_SIZE}(${subnetTime(best.sec)})</span>` : ''}</p>
    <div class="sq-review">${test.list.map((x, i) => `<details${x.ok ? '' : ' class="ng"'}><summary><span class="${x.ok ? 'sq-ok' : 'sq-ng'}">${x.ok ? '○' : '×'}</span> ${i + 1}. ${subnetKindName(x.q.kind)}</summary>
      <div class="sq-q">${x.q.text}</div><p>${x.ok ? '' : `あなたの答え: ${x.q.fields.map((f) => escapeHtml(x.values[f.key] || '(空欄)')).join(' / ')}<br>`}${subnetAnswerText(x.q)}</p>${subnetExplain(x.q)}</details>`).join('')}</div>`;
}

function renderSubnet(focus = true) {
  const S = window.SubnetQuiz;
  const { q, step, test, marks, streak } = subnetNow;
  const { level, kind, best } = subnetStore();
  const box = document.querySelector('#subnet-modal [data-pane="quiz"]');
  const lock = test && step !== 'result' ? ' disabled' : '';
  let html = `<div class="sq-top">
    <label>難しさ <select id="sq-level"${lock}>${S.LEVELS.map((l) => `<option value="${l.id}"${l.id === level ? ' selected' : ''}>${l.name}(${l.note})</option>`).join('')}</select></label>
    ${test ? '' : `<label>種類 <select id="sq-kind"><option value="">おまかせ(苦手を多めに)</option>${S.kindsFor(level).map((k) => `<option value="${k.id}"${k.id === kind ? ' selected' : ''}>${k.name}</option>`).join('')}</select></label>`}
    ${test ? `<span class="sq-count">${step === 'result' ? 'テスト終了' : `テスト ${test.list.length + 1} / ${SUBNET_TEST_SIZE} <span id="sq-clock"></span>`}</span>`
    : `<button type="button" id="sq-test" title="時間を計って10問解く${best[level] ? `。自己ベスト ${best[level].score} / ${SUBNET_TEST_SIZE}(${subnetTime(best[level].sec)})` : ''}">⏱ 10問テスト</button>`}
  </div>`;
  if (step === 'result') {
    html += subnetResultHtml(test);
    html += '<div class="modal-actions sq-actions"><button type="button" id="sq-end">練習に戻る</button><button type="button" id="sq-again" class="primary">もう一度テスト</button></div>';
  } else {
    html += `<form id="sq-form"><div class="sq-kind-name">${subnetKindName(q.kind)}${!test && streak > 1 ? ` <span class="sq-ok">${streak} 問連続で正解中</span>` : ''}</div><div class="sq-q">${q.text}</div>${q.fields.map(subnetField).join('')}`;
    if (step === 'done') {
      const clean = marks && marks.every((m) => m && m.ok);
      html += `<p class="sq-verdict ${clean ? 'sq-ok' : ''}">${clean ? '正解! ' : ''}${subnetAnswerText(q)}</p><div class="sq-explain">${subnetExplain(q)}</div>`;
    }
    const buttons = test
      ? '<button type="button" id="sq-quit">やめる</button><button type="button" id="sq-skip">わからない(次へ)</button><button type="submit" class="primary">次へ</button>'
      : step === 'done' ? '<button type="submit" class="primary">次の問題</button>'
        : `<button type="button" id="sq-show">答えと解き方を見る</button><button type="submit" class="primary">${step === 'retry' ? 'もう一度、答え合わせ' : '答え合わせ'}</button>`;
    html += `<div class="modal-actions sq-actions">${buttons}</div></form>`;
    if (!test) html += subnetTable() + subnetStatsHtml();
  }
  const open = [...box.querySelectorAll('.sq-table[open], .sq-stats[open]')].map((d) => d.classList[0]);
  box.innerHTML = html;
  open.forEach((c) => { const d = box.querySelector(`.${c}`); if (d) d.open = true; });
  bindSubnet(box);
  subnetClock();
  if (!focus) return;
  const bad = marks ? q.fields.find((f, i) => marks[i] && !marks[i].ok) : null;
  const el = step === 'done' || step === 'result' ? box.querySelector('.sq-actions .primary') : box.querySelector(`[data-key="${(bad || q.fields[0]).key}"]`);
  if (el) el.focus();
  if (el && el.select && step === 'retry') el.select();
}

// ---- 操作 ----

function bindSubnet(box) {
  const on = (sel, ev, fn) => { const el = box.querySelector(sel); if (el) el.addEventListener(ev, fn); };
  on('#sq-level', 'change', (e) => {
    const level = Number(e.target.value);
    const { kind } = subnetStore();
    subnetSave({ level, kind: window.SubnetQuiz.kindsFor(level).some((k) => k.id === kind) ? kind : '' });
    subnetNow.test = null;
    subnetNext();
    renderSubnet(false);
  });
  on('#sq-kind', 'change', (e) => {
    subnetSave({ kind: e.target.value });
    subnetNext();
    renderSubnet(false);
  });
  on('#sq-test', 'click', startSubnetTest);
  on('#sq-again', 'click', startSubnetTest);
  ['#sq-quit', '#sq-end'].forEach((sel) => on(sel, 'click', () => {
    subnetNow.test = null;
    subnetNext();
    renderSubnet();
  }));
  on('#sq-skip', 'click', () => subnetTestAnswer(false));
  on('#sq-show', 'click', () => {
    if (!subnetNow.counted) subnetCount(subnetNow.q.kind, false);
    Object.assign(subnetNow, { step: 'done', counted: true, streak: 0, marks: null });
    renderSubnet();
  });
  on('#sq-form', 'submit', (e) => {
    e.preventDefault();
    submitSubnet();
  });
  box.querySelectorAll('#sq-form [data-key]').forEach((el) => el.addEventListener('input', () => {
    subnetNow.values[el.dataset.key] = el.value;
  }));
}

function submitSubnet() {
  const { q, step, test } = subnetNow;
  if (step === 'done') {
    subnetNext();
    renderSubnet();
    return;
  }
  const marks = window.SubnetQuiz.check(q, subnetNow.values);
  // 読めない答えは、間違いに数えずに書き直してもらう(テスト中は、合っているかは見せない)
  if (marks.some((m) => m.bad)) {
    subnetNow.marks = marks.map((m) => (m.bad ? m : null));
    renderSubnet();
    return;
  }
  const ok = marks.every((m) => m.ok);
  if (test) {
    subnetTestAnswer(ok);
    return;
  }
  if (!subnetNow.counted) {
    subnetCount(q.kind, ok);
    subnetNow.streak = ok ? subnetNow.streak + 1 : 0;
  }
  Object.assign(subnetNow, { marks, counted: true, step: ok ? 'done' : 'retry' });
  renderSubnet();
}

function startSubnetTest() {
  subnetNow.test = { level: subnetStore().level, list: [], start: Date.now() };
  subnetNext();
  renderSubnet();
}

function subnetTestAnswer(ok) {
  const { q, values, test } = subnetNow;
  test.list.push({ q, values, ok });
  subnetCount(q.kind, ok);
  if (test.list.length < SUBNET_TEST_SIZE) {
    subnetNext();
    renderSubnet();
    return;
  }
  test.sec = Math.round((Date.now() - test.start) / 1000);
  const score = test.list.filter((x) => x.ok).length;
  const { best } = subnetStore();
  const old = best[test.level];
  test.record = score > 0 && (!old || score > old.score || (score === old.score && test.sec < old.sec));
  if (test.record) subnetSave({ best: { ...best, [test.level]: { score, sec: test.sec } } });
  subnetNow.step = 'result';
  renderSubnet();
}

function subnetClock() {
  const el = document.getElementById('sq-clock');
  if (el && subnetNow.test) el.textContent = subnetTime(Math.floor((Date.now() - subnetNow.test.start) / 1000));
}

function openSubnet(tab) {
  document.getElementById('subnet-modal').classList.remove('hidden');
  const want = tab || subnetStore().tab;
  icShowTab(IC_TABS.some((t) => t.id === want) ? want : 'calc');
}

function initSubnet() {
  const modal = document.createElement('div');
  modal.id = 'subnet-modal';
  modal.className = 'modal hidden';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'subnet-title');
  modal.innerHTML = `<div class="modal-box sq-box"><div class="sq-head"><b id="subnet-title">🧮 サブネット</b><div class="ic-tabs" role="tablist"></div><button type="button" class="sq-close" title="閉じる(続きから再開できます)">×</button></div>${IC_TABS.map((t) => `<div class="sq-body" data-pane="${t.id}" hidden></div>`).join('')}<p id="off-note"></p></div>`;
  document.body.appendChild(modal);
  const close = () => {
    modal.classList.add('hidden');
    document.getElementById('btn-subnet').focus();
  };
  modal.querySelector('.sq-close').addEventListener('click', close);
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
  });
  document.getElementById('btn-subnet').addEventListener('click', () => openSubnet());
  initIpCalc(); // js/ipcalc-ui.js
  // 〜/#calc のように開くと、最初から計算機を出す(スマホのホーム画面やブックマーク用)
  const fromUrl = () => {
    const tab = window.location.hash.slice(1);
    if (IC_TABS.some((t) => t.id === tab)) openSubnet(tab);
  };
  window.addEventListener('hashchange', fromUrl);
  fromUrl();
  setInterval(subnetClock, 500);
}

document.addEventListener('DOMContentLoaded', initSubnet);
