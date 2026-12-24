/*
 * simulation.js
 * シミュレーションモードの画面。simcore.js が作ったイベントを1段ずつ再生する
 * app.js / console.js / ios.js からは simStart(jobs) を呼ぶ(モードが OFF なら何もしない)
 */

const SIM_COLORS = { ARP: '#0891b2', ICMP: '#7c3aed', TCP: '#2563eb', DNS: '#be185d', DHCP: '#15803d', NDP: '#0891b2', ICMPv6: '#7c3aed', EAPOL: '#b45309', RADIUS: '#9333ea', NTP: '#0f766e', SYSLOG: '#a16207', SNMP: '#4d7c0f', RTP: '#c026d3', TFTP: '#0369a1', CDP: '#0f766e', LLDP: '#7e22ce', FTP: '#c2410c', SSH: '#15803d', TELNET: '#b91c1c' };
const SIM_SPEEDS = { slow: 1800, normal: 1000, fast: 450 };

const sim = {
  on: false,
  events: [],
  steps: 0,
  step: 0, // 今見せている段(0 = まだ何も動いていない)
  selected: -1, // 詳細を出しているイベント
  title: '',
  message: '',
  success: false,
  arp: true,
  speed: 'normal',
  timer: null,
  jobs: null,
  onDone: null,
  devs: new Map(), // 再生中に機器が消えたり入れ替わったりしたかを見る
};

function simEl(id) {
  return document.getElementById(id);
}

function simSetMode(on) {
  sim.on = on;
  simEl('btn-sim').setAttribute('aria-pressed', String(on));
  simEl('sim-panel').classList.toggle('hidden', !on);
  simReset();
  log(on
    ? 'シミュレーションモードを ON にしました。Ping モードで2台をクリックするか、PC・ルーターのコマンド(ping など)を打つと、1段ずつ見られます'
    : 'シミュレーションモードを OFF にしました');
}

function simReset() {
  simStop();
  Object.assign(sim, { events: [], steps: 0, step: 0, selected: -1, title: '', message: '', jobs: null, onDone: null });
  sim.devs.clear();
  simRender();
}

function simJobTitle(job) {
  const from = getDevice(job.srcId);
  const to = job.dstId ? getDevice(job.dstId).name : job.dstIp;
  return {
    icmp: () => `${from.name} → ${to} に ping`,
    tcp: () => (job.login ? `${from.name} → ${to} に ${job.login.proto === 'ssh' ? 'SSH' : 'telnet'} でログイン` : `${from.name} → ${to} の TCP/${job.port} に接続`),
    dns: () => `${from.name} が ${job.name} を名前解決`,
    dhcp: () => `${from.name} が DHCP でアドレスを取得`,
    icmp6: () => `${from.name} → ${to} に ping(IPv6)`,
    dot1x: () => `${from.name} が 802.1X で認証`,
    ntp: () => `${from.name} が ${to} に時刻を聞く(NTP)`,
    syslog: () => `${from.name} が ${to} にログを送る(Syslog)`,
    flow: () => `${from.name} → ${to} の通信(QoS)`,
    call: () => `${from.name} → ${to} の通話(音声)`,
    disc: () => `${from.name} が隣の機器に自己紹介する(${job.proto.toUpperCase()})`,
    copy: () => `${from.name} ${job.op === 'put' ? '→' : '←'} ${to} 設定ファイルの${job.op === 'put' ? '保存' : '読み出し'}(${job.proto.toUpperCase()})`,
    snmp: () => (job.op === 'trap' ? `${from.name} が ${to} に知らせる(SNMP トラップ)` : `${from.name} が ${to} の状態を聞く(SNMP)`),
    slaac: () => `${from.name} が IPv6 アドレスを自動設定(SLAAC)`,
  }[job.type]();
}

/**
 * パケットの流れを読み込んで、最初の段の手前で止める
 * @returns 読み込んだら true(モードが OFF・流れが無いときは false)
 */
function simStart(jobs, onDone) {
  // ping などの通信のたびに呼ばれるので、restrict のポートの違反の数もここで増やす
  if (window.NetLogic.countPsecTraffic(state.devices, jobs.map((j) => ({ ...j, net: [state.devices, state.connections] })))) {
    const d = getDevice(selectedDeviceId);
    if (d && d.type === 'switch' && !document.getElementById('config-content').contains(document.activeElement)) renderConfigPanel();
  }
  if (!sim.on) return false;
  simStop();
  const r = simulatePackets(state.devices, state.connections, jobs, { arp: sim.arp });
  Object.assign(sim, {
    jobs, onDone: onDone || null, events: r.events, steps: r.steps, step: 0, selected: -1,
    title: jobs.map(simJobTitle).join('、続けて '), message: r.message, success: r.success,
  });
  sim.devs = new Map(r.events.flatMap((e) => [e.from.id, e.to.id]).map((id) => [id, getDevice(id)]));
  if (!r.events.length) simFinish();
  simRender();
  return r.events.length > 0;
}

function simFinish() {
  const done = sim.onDone;
  sim.onDone = null;
  if (done) done();
}

function simGo(step, animate) {
  sim.step = Math.max(0, Math.min(sim.steps, step));
  sim.selected = sim.events.findIndex((e) => e.step === sim.step && !e.discard);
  if (sim.selected < 0) sim.selected = sim.events.findIndex((e) => e.step === sim.step);
  simRender(animate);
  if (sim.step === sim.steps) {
    simStop();
    simFinish();
  }
}

function simStop() {
  if (sim.timer) clearInterval(sim.timer);
  sim.timer = null;
  simButtons();
}

function simTogglePlay() {
  if (sim.timer) {
    simStop();
    return;
  }
  if (!sim.events.length) return;
  if (sim.step >= sim.steps) sim.step = 0;
  sim.timer = setInterval(() => simGo(sim.step + 1, true), SIM_SPEEDS[sim.speed]);
  simGo(sim.step + 1, true);
}

// ---- 描画 ----

function simButtons() {
  const has = sim.events.length > 0;
  simEl('sim-first').disabled = !has || sim.step === 0;
  simEl('sim-prev').disabled = !has || sim.step === 0;
  simEl('sim-next').disabled = !has || sim.step >= sim.steps;
  simEl('sim-play').disabled = !has;
  simEl('sim-play').textContent = sim.timer ? '一時停止' : '自動再生';
  simEl('sim-count').textContent = has ? `${sim.step} / ${sim.steps}` : '';
}

function simRender(animate) {
  simEl('sim-title').textContent = sim.title || 'まだ何も流していません';
  simButtons();
  simRenderList();
  simRenderDetail();
  simRenderPackets(animate);
}

function simRenderList() {
  const box = simEl('sim-list');
  if (!sim.events.length) {
    box.innerHTML = `<div class="sim-empty">
      <p>パケットを1段ずつ見るには、次のどれかをします。</p>
      <ul>
        <li>上の「Ping」を押して、送信元と宛先を順にクリック</li>
        <li>PC のコマンド: <code>ping</code> / <code>nslookup</code> / <code>ipconfig /renew</code> / <code>tnc 宛先 -port 80</code></li>
        <li>ルーター・スイッチの <code>ping</code></li>
      </ul></div>`;
    return;
  }
  const rows = sim.events.map((e, i) => [e, i]).filter(([e]) => e.step <= sim.step);
  const row = ([e, i]) => {
    const cls = [i === sim.selected ? 'selected' : '', e.step === sim.step ? 'now' : '', e.drop ? 'drop' : '', e.discard ? 'discard' : ''].filter(Boolean).join(' ');
    const from = getDevice(e.from.id);
    const to = getDevice(e.to.id);
    const where = e.drop || e.from.id === e.to.id ? escapeHtml(to ? to.name : '') : `${escapeHtml(from ? from.name : '')} → ${escapeHtml(to ? to.name : '')}`;
    return `<tr class="${cls}" data-i="${i}" tabindex="0"><td class="sim-no">${e.step}</td><td>${where}</td><td><span class="sim-type" style="background:${SIM_COLORS[e.type]}">${e.type}</span></td><td>${escapeHtml(e.info)}</td></tr>`;
  };
  // 途中で止まったときの理由は、右の詳細に出る(同じ文を2回出さない)
  const last = sim.events[sim.events.length - 1];
  const stopped = last.drop ? getDevice(last.to.id) : null;
  const text = stopped ? `${stopped.name} で止まりました(赤い行の詳細に理由が出ます)` : sim.message;
  const end = sim.step === sim.steps
    ? `<p class="sim-result ${sim.success ? 'ok' : 'ng'}">${sim.success ? '成功' : '失敗'}: ${escapeHtml(text)}</p>`
    : '';
  box.innerHTML = rows.length
    ? `<table class="sim-table"><thead><tr><th>段</th><th>区間</th><th>種類</th><th>内容</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table>${end}`
    : '<p class="sim-empty">「次へ」で1段ずつ進みます。「自動再生」なら続けて動きます。</p>';
  box.querySelectorAll('tr[data-i]').forEach((tr) => {
    const pick = () => {
      simStop();
      sim.selected = Number(tr.dataset.i);
      sim.step = sim.events[sim.selected].step;
      simRender();
      const again = box.querySelector(`tr[data-i="${sim.selected}"]`);
      if (again) again.focus({ preventScroll: true });
    };
    tr.addEventListener('click', pick);
    tr.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        pick();
      }
    });
  });
  const cur = box.querySelector('tr.selected');
  if (sim.step === sim.steps) box.scrollTop = box.scrollHeight;
  else if (cur) box.scrollTop = Math.max(0, cur.offsetTop + cur.offsetHeight - box.clientHeight + 8);
}

// 同じ流れの1つ前の区間(どこが変わったかを出すため)
function simPrevOf(e) {
  const i = sim.events.indexOf(e);
  for (let k = i - 1; k >= 0; k--) {
    if (sim.events[k].flow === e.flow && sim.events[k].step < e.step) return sim.events[k];
  }
  return null;
}

function simRenderDetail() {
  const box = simEl('sim-detail');
  const e = sim.events[sim.selected];
  if (!e || sim.step === 0) {
    box.innerHTML = '<p class="sim-empty">一覧の行を選ぶと、パケットの中身(MAC・IP・TTL など)と、受け取った機器の動きが出ます。</p>';
    return;
  }
  const p = simPrevOf(e);
  const sec = (title, rows) => {
    const body = rows.map(([k, v, old]) => {
      const changed = old !== undefined && String(old) !== String(v);
      return `<tr${changed ? ' class="changed"' : ''}><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}${changed ? '<span class="sim-chg">変わった</span>' : ''}</td></tr>`;
    }).join('');
    return `<tr class="sim-layer"><th colspan="2">${title}</th></tr>${body}`;
  };
  const f = e.frame;
  const pf = p && p.frame;
  const mac = (m, n) => `${m}${n ? `  ${n}` : ''}`;
  const tag = (x) => (x.tag == null ? 'なし' : `VLAN ${x.tag}`);
  const out = e.inner ? '外側の' : ''; // CAPWAP で包まれている区間
  let html = '';
  if (e.inner) {
    const n = e.inner;
    const rows = [['中身', `${n.type}(802.11 フレームのまま包んである)`], ['送信元 MAC', mac(n.frame.src, n.frame.srcName)], ['宛先 MAC', mac(n.frame.dst, n.frame.dstName)]];
    if (n.ip) rows.push(['送信元 IP', n.ip.src], ['宛先 IP', n.ip.dst], ['TTL', n.ip.ttl]);
    html += sec('包まれている端末のパケット', rows) + sec('CAPWAP(AP と WLC の間のトンネル)', e.l4);
  } else if (e.l4.length) html += sec(e.type === 'ARP' ? 'ARP の中身' : e.type === 'NDP' ? 'NDP(ICMPv6)の中身' : e.type.startsWith('ICMP') ? e.type : ['CDP', 'LLDP', 'EAPOL'].includes(e.type) ? `${e.type} の中身` : 'トランスポート層から上(L4〜L7)', e.l4.map(([k, v]) => [k, v]));
  if (e.ip) {
    const pi = p && p.ip;
    const v = e.ip.v6 ? 'IPv6' : 'IP';
    html += sec(`${out}ネットワーク層(L3): ${v}`, [
      [`送信元 ${v}`, e.ip.src, pi ? pi.src : undefined],
      [`宛先 ${v}`, e.ip.dst, pi ? pi.dst : undefined],
      [e.ip.v6 ? 'Hop Limit(TTL にあたる)' : 'TTL', e.ip.ttl, pi ? pi.ttl : undefined],
      [e.ip.v6 ? 'Next Header' : 'プロトコル', e.ip.proto],
    ]);
  }
  if (f) {
    html += sec(`${out}データリンク層(L2): ${f.medium}`, [
      ['送信元 MAC', mac(f.src, f.srcName), pf ? mac(pf.src, pf.srcName) : undefined],
      ['宛先 MAC', mac(f.dst, f.dstName), pf ? mac(pf.dst, pf.dstName) : undefined],
      ['VLAN タグ', tag(f), pf ? tag(pf) : undefined],
    ]);
  } else if (e.sat) {
    html += sec('データリンク層(L2)', [['区間', '衛星・インターネット側(イーサネットではないので MAC は出しません)']]);
  }
  const from = getDevice(e.from.id);
  const to = getDevice(e.to.id);
  const head = e.drop
    ? `${escapeHtml(to ? to.name : '')} で止まりました`
    : e.from.key === e.to.key ? `${escapeHtml(to ? to.name : '')} ${escapeHtml(e.to.port)} の判断` : `${escapeHtml(from ? from.name : '')} ${escapeHtml(e.from.port)} → ${escapeHtml(to ? to.name : '')} ${escapeHtml(e.to.port)}`;
  box.innerHTML = `<h3>${head}</h3>
    ${e.note ? `<p class="sim-note${e.drop ? ' ng' : ''}"><b>${escapeHtml(to ? to.name : '')}:</b> ${escapeHtml(e.note)}</p>` : ''}
    <table class="sim-pdu"><tbody>${html}</tbody></table>`;
  box.scrollTop = 0;
}

// 図の上のパケット。今の段のものだけ出す
function simRenderPackets(animate) {
  canvasEl.querySelectorAll('.sim-pkt').forEach((el) => el.remove());
  if (!sim.on || sim.step === 0) return;
  const move = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cur = sim.events.filter((e) => e.step === sim.step);
  const perDev = new Map(); // 同じ機器に2つ以上着くときは横にずらす
  cur.forEach((e) => {
    const from = getDevice(e.from.id);
    const to = getDevice(e.to.id);
    if (!from || !to) return;
    const n = perDev.get(to.id) || 0;
    perDev.set(to.id, n + 1);
    const el = document.createElement('div');
    el.className = `sim-pkt${e.drop ? ' drop' : ''}${e.discard ? ' discard' : ''}`;
    el.style.setProperty('--c', SIM_COLORS[e.type]);
    el.innerHTML = `${uiIcon('envelope', 16)}<span>${e.type}</span>`;
    if (e.inner) el.classList.add('tunnel');
    el.title = e.info;
    const a = centerOf(from);
    const z = centerOf(to);
    const put = (pt, dx) => {
      el.style.left = `${pt.x + dx}px`;
      el.style.top = `${pt.y}px`;
    };
    if (move && !e.drop) {
      const sec = Math.min(0.7, (SIM_SPEEDS[sim.speed] / 1000) * 0.7);
      put(a, 0);
      canvasEl.appendChild(el);
      el.getBoundingClientRect(); // 開始位置を確定させてから動かす
      el.style.transition = `left ${sec}s linear, top ${sec}s linear`;
      put(z, n * 26);
    } else {
      put(z, n * 26);
      canvasEl.appendChild(el);
    }
  });
  const e = sim.events[sim.selected];
  if (animate !== undefined && e) simScrollTo(getDevice(e.to.id));
}

function simScrollTo(dev) {
  const wrap = simEl('canvas-wrap');
  if (!dev) return;
  const c = centerOf(dev);
  const m = 70;
  // 左上に練習問題の枠が出ているときは、その下に隠れないようにする
  const ex = simEl('ex-panel');
  const r = ex && ex.getBoundingClientRect();
  const w = wrap.getBoundingClientRect();
  const cover = r && c.y - wrap.scrollTop + w.top < r.bottom + 20 ? Math.max(0, r.right - w.left) : 0;
  const left = cover + m < wrap.clientWidth - m ? cover + m : m;
  let { scrollLeft: x, scrollTop: y } = wrap;
  if (c.x < x + left) x = c.x - left;
  else if (c.x > x + wrap.clientWidth - m) x = c.x - wrap.clientWidth + m;
  if (c.y < y + m) y = c.y - m;
  else if (c.y > y + wrap.clientHeight - m) y = c.y - wrap.clientHeight + m;
  if (x !== wrap.scrollLeft || y !== wrap.scrollTop) wrap.scrollTo(Math.max(0, x), Math.max(0, y));
}

// 機器を動かした・消した・別の構成を読み込んだときに合わせる(renderCables から呼ばれる)
function simSync() {
  if (!sim.on || !sim.events.length) return;
  const gone = [...sim.devs].some(([id, d]) => getDevice(id) !== d);
  if (gone) simReset();
  else if (!sim.timer) simRenderPackets();
}

function simInit() {
  simEl('btn-sim').addEventListener('click', () => simSetMode(!sim.on));
  simEl('sim-close').addEventListener('click', () => simSetMode(false));
  simEl('sim-first').addEventListener('click', () => { simStop(); simGo(0); });
  simEl('sim-prev').addEventListener('click', () => { simStop(); simGo(sim.step - 1); });
  simEl('sim-next').addEventListener('click', () => { simStop(); simGo(sim.step + 1, true); });
  simEl('sim-play').addEventListener('click', simTogglePlay);
  simEl('sim-speed').addEventListener('change', (e) => {
    sim.speed = e.target.value;
    if (sim.timer) {
      simStop();
      simTogglePlay();
    }
  });
  simEl('sim-arp').addEventListener('change', (e) => {
    sim.arp = e.target.checked;
    if (sim.jobs) simStart(sim.jobs, sim.onDone);
  });
}

document.addEventListener('DOMContentLoaded', simInit);
