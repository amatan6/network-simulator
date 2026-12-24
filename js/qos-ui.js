/*
 * qos-ui.js
 * QoS の画面まわり: PC・サーバーの「通信を流す」、混んだ線の表示、IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)
 * 計算は qos.js
 */

function qosNow() {
  return window.NetLogic.qosRun(state.devices, state.connections);
}

// ---- 混み具合を線の上に出す(renderCables から呼ばれる)----

function qosCableTags(tag) {
  if (!state.devices.some((d) => (d.traffic || []).length)) return;
  const N = window.NetLogic;
  const { ports } = qosNow();
  ports.forEach((p) => {
    if (!Number.isFinite(p.cap) || (!p.cong && p.off < p.cap * 0.5)) return;
    const [devId, portId] = p.key.split('::');
    const over = Math.round((p.off / p.cap) * 100);
    tag(devId, portId, p.cong ? `混雑 ${over}%` : `${over}%`, p.cong ? 'cable-tag qos-over' : 'cable-tag qos-use',
      `${getDevice(devId).name} の出口: ${N.kbpsText(p.off)} が来て、出せるのは ${N.kbpsText(p.cap)}`);
  });
}

// ---- 結果が変わったら知らせる(refreshDhcp から呼ばれる)----

const qosSeen = new WeakMap(); // 機器 → { 行番号: 結果の文 }

function notifyQos() {
  if (!state.devices.some((d) => (d.traffic || []).length)) return;
  const { flows } = qosNow();
  const seen = new Map();
  flows.forEach((f) => {
    const host = getDevice(f.hostId);
    if (!seen.has(host)) seen.set(host, {});
    const id = `${f.index}|${f.row.kind}|${f.row.ip}`;
    seen.get(host)[id] = f.ok ? f.text : f.why;
    const before = (qosSeen.get(host) || {})[id];
    if (before === undefined || before === seen.get(host)[id]) return;
    log(`${f.good ? (f.slow ? '🐢' : '🎧') : '📉'} ${host.name} の${f.kind.short}(${f.row.ip} あて): ${f.ok ? f.text : `届かない — ${f.why}`}`);
  });
  seen.forEach((v, host) => qosSeen.set(host, v));
}

// ---- 設定パネル: PC・サーバー ----

function renderTraffic(device) {
  const N = window.NetLogic;
  let html = '<h4>通信を流す(QoS の確認用)</h4>';
  html += '<p class="cfg-note">ここに書いた通信を流し続けたら、途中の線が混むか、だれの分が捨てられるかを計算します。</p>';
  if (device.traffic.length) {
    const flows = qosNow().flows.filter((f) => f.hostId === device.id);
    device.traffic.forEach((row, i) => {
      const f = flows[i];
      const cls = !f.good ? 'bad' : f.slow ? 'slow' : 'ok';
      html += `<div class="traffic-row ${cls}" data-i="${i}">
        <div><select class="tf-kind">${Object.entries(N.TRAFFIC_KINDS).map(([k, v]) => `<option value="${k}"${row.kind === k ? ' selected' : ''}>${v.label}</option>`).join('')}</select><button class="row-delete tf-del" title="消す">×</button></div>
        <div><input class="tf-ip" value="${escapeHtml(row.ip)}" placeholder="宛先の IP"><input class="tf-kbps" value="${row.kbps}" inputmode="numeric"><span>kbps</span></div>
        <label class="check-label"><input type="checkbox" class="tf-mark"${row.mark ? ' checked' : ''}> この端末が優先度の印(DSCP ${N.dscpText(N.TRAFFIC_KINDS[row.kind].dscp)})を付ける</label>
        <p class="tf-result">${f.ok ? escapeHtml(f.text) : `⚠ 届きません: ${escapeHtml(f.why)}`} <button class="tf-sim">流れを見る</button></p>
      </div>`;
    });
  }
  return `${html}<button id="tf-add" class="add-btn">+ 流す通信を追加</button>`;
}

function bindTraffic(device) {
  const add = document.getElementById('tf-add');
  if (!add) return;
  const N = window.NetLogic;
  const done = () => {
    refreshDhcp();
    afterConfigChange(true);
  };
  add.addEventListener('click', () => {
    const k = device.traffic.length ? 'file' : 'voice';
    device.traffic.push({ kind: k, ip: (device.traffic[0] || {}).ip || '', kbps: N.TRAFFIC_KINDS[k].kbps, mark: N.TRAFFIC_KINDS[k].dscp > 0 });
    done();
  });
  document.querySelectorAll('.traffic-row').forEach((el) => {
    const i = Number(el.dataset.i);
    const row = device.traffic[i];
    const on = (sel, ev, fn) => el.querySelector(sel).addEventListener(ev, (e) => { if (fn(e.target) !== false) done(); });
    const bad = (t, msg) => {
      t.classList.add('invalid');
      log(`⚠ ${msg}`);
      return false;
    };
    on('.tf-kind', 'change', (t) => { Object.assign(row, { kind: t.value, kbps: N.TRAFFIC_KINDS[t.value].kbps, mark: N.TRAFFIC_KINDS[t.value].dscp > 0 }); });
    on('.tf-ip', 'change', (t) => {
      const v = t.value.trim();
      if (v && !N.isValidIp(v)) return bad(t, 'IPアドレスの形式が正しくありません(例: 10.0.0.10)');
      row.ip = v;
      return true;
    });
    on('.tf-kbps', 'change', (t) => {
      const v = Number(t.value);
      if (!(v >= 1 && v <= 1000000)) return bad(t, '量は 1〜1000000 kbps で入力してください(1 Mbps = 1000 kbps)');
      row.kbps = Math.round(v);
      return true;
    });
    on('.tf-mark', 'change', (t) => { row.mark = t.checked; });
    on('.tf-del', 'click', () => { device.traffic.splice(i, 1); });
    el.querySelector('.tf-sim').addEventListener('click', () => {
      if (!sim.on) {
        log('💡 「シミュレーション」を ON にしてから押すと、印(DSCP)と、出口での並び方を1段ずつ見られます');
        return;
      }
      simStart([{ type: 'flow', srcId: device.id, dstIp: row.ip, index: i }]);
    });
  });
}

// ---- 設定パネル: ルーター・スイッチ ----

function qosPortLines(device) {
  const N = window.NetLogic;
  const { ports } = qosNow();
  let html = '';
  ports.forEach((p) => {
    if (p.devId !== device.id) return;
    const port = device.ports.find((x) => x.id === p.key.split('::')[1]);
    if (!port || !Number.isFinite(p.cap)) return;
    html += `<div class="snmp-card${p.cong ? ' bad' : ''}"><b>${port.name}</b> ${p.cong ? '混雑' : '空きあり'}: ${N.kbpsText(p.off)} / ${N.kbpsText(p.cap)}`;
    p.queues.forEach((q) => { html += `<br><span>${escapeHtml(q.name)}${q.prio ? '(優先)' : ''}: ${N.kbpsText(q.off)} → ${N.kbpsText(q.got)}${q.got < q.off * 0.999 ? `(${Math.round((1 - q.got / q.off) * 100)}% 捨てる)` : ''}</span>`; });
    html += '</div>';
  });
  return html;
}

function renderQos(device) {
  const linked = device.ports.filter((p) => findConnectionByPort(device.id, p.id));
  let html = '<h4>QoS(急ぐ通信を優先する)</h4>';
  const speeds = (p) => [['', '自動'], ['10', '10 Mbps'], ['100', '100 Mbps'], ...(/^Gi/.test(p.name) ? [['1000', '1000 Mbps']] : [])]
    .map(([v, t]) => `<option value="${v}"${String(p.speed || '') === v ? ' selected' : ''}>${t}</option>`).join('');
  if (device.type === 'switch') {
    html += `<label class="check-label"><input type="checkbox" id="qos-mls"${device.mlsQos ? ' checked' : ''}> QoS を使う(mls qos)</label>`;
    html += '<p class="cfg-note">ON にすると、信じていないポートから来た印(DSCP)は 0 に消されます。印を付ける端末(IP 電話など)のポートは「信じる」にします。</p>';
  } else {
    const { policies } = device.qos;
    html += policies.length ? `<p class="cfg-note">ポリシー: ${escapeHtml(policies.map((p) => `${p.name}(${p.classes.map((c) => c.name).join(' / ')})`).join('、'))}</p>`
      : '<p class="cfg-note">ポリシーはまだありません。CLI の class-map(分ける)→ policy-map(どう扱うか)→ service-policy(ポートに付ける)で作ります。</p>';
  }
  if (!linked.length) return `${html}<p class="cfg-note">ケーブルをつないだポートが、ここに出ます。</p>`;
  html += '<table class="cfg-table qos-table"><tr><th>ポート</th><th>速さ</th>';
  html += device.type === 'switch' ? '<th>印を信じる</th><th>優先の出口</th></tr>' : '<th>出口のポリシー</th></tr>';
  linked.forEach((p) => {
    html += `<tr data-port="${p.id}"><td>${p.name}</td><td><select class="qos-speed">${speeds(p)}</select></td>`;
    if (device.type === 'switch') html += `<td><input type="checkbox" class="qos-trust"${p.qosTrust ? ' checked' : ''}></td><td><input type="checkbox" class="qos-prio"${p.prioOut ? ' checked' : ''}></td></tr>`;
    else html += `<td><select class="qos-out"><option value="">なし</option>${[...new Set([...device.qos.policies.map((x) => x.name), ...(p.qosOut ? [p.qosOut] : [])])].map((n) => `<option${p.qosOut === n ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select></td></tr>`;
  });
  html += '</table>';
  return html + qosPortLines(device);
}

function bindQos(device, refresh) {
  const mls = document.getElementById('qos-mls');
  const done = () => {
    refreshDhcp();
    refresh();
  };
  if (mls) mls.addEventListener('change', () => {
    device.mlsQos = mls.checked;
    iosLog(device, `${mls.checked ? '' : 'no '}mls qos`);
    done();
  });
  document.querySelectorAll('.qos-table tr[data-port]').forEach((tr) => {
    const p = device.ports.find((x) => x.id === tr.dataset.port);
    const on = (sel, fn) => {
      const el = tr.querySelector(sel);
      if (el) el.addEventListener('change', () => {
        const cmd = fn(el);
        if (cmd) iosLog(device, `interface ${fullIfName(p.name)}`, cmd);
        done();
      });
    };
    on('.qos-speed', (el) => {
      setPortSpeed(device, p, el.value);
      return `speed ${el.value || 'auto'}`;
    });
    on('.qos-trust', (el) => {
      p.qosTrust = el.checked;
      return `${el.checked ? '' : 'no '}mls qos trust dscp`;
    });
    on('.qos-prio', (el) => {
      p.prioOut = el.checked;
      return `${el.checked ? '' : 'no '}priority-queue out`;
    });
    on('.qos-out', (el) => {
      const why = el.value ? qosAttachError(device, p, el.value, 'out') : '';
      if (why) {
        log(`⚠ ${why}`);
        return '';
      }
      const old = p.qosOut;
      p.qosOut = el.value;
      return el.value ? `service-policy output ${el.value}` : `no service-policy output ${old}`;
    });
  });
}

// ---- 速さ ----

function setPortSpeed(device, port, v) {
  if (v) port.speed = Number(v);
  else delete port.speed;
  const conn = findConnectionByPort(device.id, port.id);
  if (!conn || !v) return;
  const [pd, pp] = conn.fromDevice === device.id && conn.fromPort === port.id ? [conn.toDevice, conn.toPort] : [conn.fromDevice, conn.fromPort];
  const peer = getDevice(pd).ports.find((x) => x.id === pp);
  if (peer && peer.speed && peer.speed !== port.speed) log(`⚠ ${device.name} ${port.name} は ${v}、${getDevice(pd).name} ${peer.name} は ${peer.speed} です。両側の speed が違うと、実機ではリンクが落ちます(ここでは遅いほうで計算します)`);
}

// ---- IOS: コマンドの木 ----

function iosQosConfigKeys(k, device) {
  if (device.type === 'switch') {
    k.mls = { h: 'スイッチの QoS', k: { qos: { h: 'QoS を使う(信じていないポートの印は 0 になる)', run: (c) => cfgMlsQos(c, true) } } };
    k.no.k.mls = { h: 'スイッチの QoS', k: { qos: { h: 'QoS をやめる(印はそのまま通す)', run: (c) => cfgMlsQos(c, false) } } };
    return;
  }
  k['class-map'] = { h: '通信を分ける(クラスを作る)', arg: '[match-all | match-any] <名前>', run: cfgClassMap };
  k['policy-map'] = { h: 'クラスごとの扱いを決める(ポリシーを作る)', arg: '<名前>', run: cfgPolicyMap };
  k.no.k['class-map'] = { h: 'クラスを消す', arg: '<名前>', run: (c) => cfgNoQos(c, 'classes') };
  k.no.k['policy-map'] = { h: 'ポリシーを消す', arg: '<名前>', run: (c) => cfgNoQos(c, 'policies') };
}

function iosQosIfKeys(k, device, mode) {
  const phys = mode === 'if' || mode === 'range';
  if (phys) {
    k.speed = { h: '速さ(自動 / 10 / 100 / 1000 Mbps)', arg: '<auto|10|100|1000>', run: (c) => ifSpeed(c, false) };
    k.no.k.speed = { h: '速さを自動に戻す', run: (c) => ifSpeed(c, true) };
  }
  if (device.type === 'router') {
    ['', 'no'].forEach((no) => {
      (no ? k.no.k : k)['service-policy'] = {
        h: no ? 'ポリシーを外す' : 'ポリシーをこのインターフェースに付ける',
        k: {
          input: { h: '入ってくる通信に', arg: '<ポリシーの名前>', run: (c) => ifServicePolicy(c, 'in', Boolean(no)) },
          output: { h: '出ていく通信に(優先や帯域はこちら)', arg: '<ポリシーの名前>', run: (c) => ifServicePolicy(c, 'out', Boolean(no)) },
        },
      };
    });
  } else if (phys) {
    [false, true].forEach((no) => {
      const at = no ? k.no.k : k;
      at.mls = {
        h: 'スイッチの QoS',
        k: { qos: { h: 'QoS', k: { trust: { h: no ? '印を信じない(既定)' : '来た印を信じる', ...(no ? { run: (c) => ifTrust(c, false) } : {}), k: { dscp: { h: 'DSCP(IP ヘッダーの印)', run: (c) => ifTrust(c, !no) }, device: { h: 'この機器がいるときだけ信じる', k: { 'cisco-phone': { h: 'IP 電話(CDP で見つける)', run: (c) => ifTrustPhone(c, !no) } } }, cos: { h: 'CoS(VLAN タグの印。この画面は未対応)', run: (c) => iosOut(c.device, '※ CoS は、このシミュレーターでは未対応です。mls qos trust dscp を使ってください') } } } } } },
      };
      at['priority-queue'] = { h: '優先の行列', k: { out: { h: no ? '優先の行列をやめる' : '音声など(DSCP 40〜47)を、いつも先に出す', run: (c) => ifPrioOut(c, !no) } } };
    });
  }
}

const QOS_MATCH_ARG = 'access-group <ACL> | dscp <ef|af41|…|0-63> | protocol <rtp|http|…> | any';

function iosClassMapTree() {
  const node = (no) => ({
    h: no ? '条件を消す' : 'このクラスに入る条件',
    k: {
      'access-group': { h: 'ACL が permit する通信', arg: '<番号> | name <名前>', run: (c) => cmapMatch(c, 'acl', no) },
      ip: { h: 'IP の印', k: { dscp: { h: 'DSCP', arg: '<ef | af41 | cs5 | 0-63>(8個まで)', run: (c) => cmapMatch(c, 'dscp', no) } } },
      dscp: { h: 'DSCP(優先度の印)', arg: '<ef | af41 | cs5 | 0-63>(8個まで)', run: (c) => cmapMatch(c, 'dscp', no) },
      protocol: { h: 'アプリの種類(NBAR)', arg: '<rtp | http | secure-http | ftp | cifs>', run: (c) => cmapMatch(c, 'proto', no) },
      any: { h: '全部', run: (c) => cmapMatch(c, 'any', no) },
    },
  });
  return { k: { match: node(false), no: { h: '設定を取り消す', k: { match: node(true) } }, ...iosCommonConfigKeys() } };
}

function iosPolicyTree(mode) {
  const k = {
    class: { h: 'クラスの扱いを決める', arg: '<クラスの名前 | class-default>', run: pmapClass },
    no: { h: '設定を取り消す', k: { class: { h: 'クラスをポリシーから外す', arg: '<名前>', run: pmapNoClass } } },
    ...iosCommonConfigKeys(),
  };
  if (mode === 'pmap') return { k };
  const rate = '<kbps> | percent <1-100>';
  Object.assign(k, {
    priority: { h: '最優先で出す(LLQ。音声用。混んだら、この速さまで)', arg: rate, run: (c) => pmapRate(c, 'priority') },
    bandwidth: { h: '混んだときに、最低これだけは出す(CBWFQ)', arg: `${rate} | remaining percent <1-100>`, run: (c) => pmapRate(c, 'bandwidth') },
    'fair-queue': { h: 'クラスの中で、通信どうしを公平に分ける', run: (c) => pmapSet(c, 'fair', true) },
    set: { h: '印を付け直す', k: { ip: { h: 'IP の印', k: { dscp: { h: 'DSCP', arg: '<ef | af41 | 0-63>', run: pmapDscp } } }, dscp: { h: 'DSCP', arg: '<ef | af41 | 0-63>', run: pmapDscp } } },
    police: { h: '決めた速さを超えた分を捨てる', arg: '[cir] <bps 8000〜>', run: (c) => pmapBps(c, 'police') },
    shape: { h: '決めた速さまでに抑える(超えた分は待たせる)', k: { average: { h: '平均の速さ', arg: '<bps 8000〜>', run: (c) => pmapBps(c, 'shape') } } },
  });
  Object.assign(k.no.k, {
    priority: { h: '優先をやめる', arg: '[kbps]', run: (c) => pmapSet(c, 'priority', undefined) },
    bandwidth: { h: '帯域の指定をやめる', arg: '[kbps]', run: (c) => pmapSet(c, 'bandwidth', undefined) },
    'fair-queue': { h: '公平に分けるのをやめる', run: (c) => pmapSet(c, 'fair', undefined) },
    set: { h: '印を付け直すのをやめる', arg: 'dscp [値]', run: (c) => pmapSet(c, 'set', undefined) },
    police: { h: '制限をやめる', arg: '[bps]', run: (c) => pmapSet(c, 'police', undefined) },
    shape: { h: '制限をやめる', arg: 'average [bps]', run: (c) => pmapSet(c, 'shape', undefined) },
  });
  return { k };
}

function iosQosShowKeys(k, device) {
  if (device.type === 'switch') {
    k.mls = { h: 'スイッチの QoS', k: { qos: { h: 'QoS を使っているか', run: showMlsQos, k: { interface: { h: 'ポートごとの状態', arg: '<インターフェース名>', run: showMlsQosIf } } } } };
    return;
  }
  k['class-map'] = { h: '通信の分け方', arg: '[名前]', run: showClassMap };
  k['policy-map'] = { h: 'クラスごとの扱い', arg: '[名前]', run: showPolicyMap, k: { interface: { h: 'ポートごとの結果(流れた量・捨てた量)', arg: '[インターフェース名]', run: showPolicyMapIf } } };
}

// ---- IOS: class-map ----

const QOS_NAME = /^[A-Za-z0-9][\w-]{0,39}$/;

async function cfgClassMap(c) {
  const { device, st, rest } = c;
  let any = null;
  let i = 0;
  if (rest.length > 1 && isWord(rest[0], 'match-any', 7)) any = true;
  else if (rest.length > 1 && isWord(rest[0], 'match-all', 7)) any = false;
  if (any !== null) i = 1;
  const name = rest[i];
  if (!name || /^match-a(ny|ll)$/i.test(name)) return iosOut(device, '% Incomplete command.');
  if (!QOS_NAME.test(name) || name === 'class-default') return iosBad(c, i);
  if (rest.length > i + 1) return iosBad(c, i + 1);
  let cm = device.qos.classes.find((x) => x.name === name);
  if (cm && any !== null && cm.any !== any) return iosOut(device, `Class-map ${name} is already defined as match-${cm.any ? 'any' : 'all'}`, '(変えるときは、no class-map で消してから作り直す)');
  if (!cm) {
    cm = { name, any: any === true, matches: [] };
    device.qos.classes.push(cm);
    iosApplied();
  }
  Object.assign(st, { mode: 'cmap', qosClass: name });
  return undefined;
}

async function cmapMatch(c, kind, no) {
  const { device, rest } = c;
  const cm = device.qos.classes.find((x) => x.name === c.st.qosClass);
  if (!cm) return iosOut(device, '% そのクラスは消されています。exit で戻ってください');
  let val = '';
  if (kind === 'acl') {
    const named = isWord(rest[0], 'name');
    val = rest[named ? 1 : 0];
    if (!val) return iosOut(device, '% Incomplete command.');
    if (!named && !/^\d+$/.test(val)) return iosBad(c, 0);
    if (rest.length > (named ? 2 : 1)) return iosBad(c, named ? 2 : 1);
  } else if (kind === 'dscp') {
    if (!rest.length) return iosOut(device, '% Incomplete command.');
    val = rest.map(window.NetLogic.dscpOf);
    if (val.includes(null) || val.length > 8) return iosBad(c, val.includes(null) ? val.indexOf(null) : 8);
  } else if (kind === 'proto') {
    val = (rest[0] || '').toLowerCase();
    if (!val) return iosOut(device, '% Incomplete command.');
    if (!(val in window.NetLogic.QOS_PROTOCOLS)) return iosOut(device, `※ match protocol で使えるのは ${Object.keys(window.NetLogic.QOS_PROTOCOLS).join(' / ')} だけです`);
  } else if (rest.length) return iosBad(c, 0);
  const same = (m) => m.kind === kind && String(m.val) === String(val);
  cm.matches = cm.matches.filter((m) => !same(m));
  if (!no) cm.matches.push({ kind, val });
  iosApplied();
  if (!no && kind === 'acl' && !window.NetLogic.findAcl(device, val)) log(`💡 ${device.name}: ACL ${val} はまだ作られていません。中身が無い間は、どの通信もこのクラスに入りません`);
  if (!no && !cm.any && cm.matches.filter((m) => m.kind === 'dscp').length > 1) log(`💡 ${device.name}: match-all は「全部に当てはまる」という意味です。どれか1つでよければ、class-map match-any で作るか、match ip dscp ef af41 のように1行に並べます`);
  return undefined;
}

// ---- IOS: policy-map ----

async function cfgPolicyMap(c) {
  const { device, st, rest } = c;
  const [name] = rest;
  if (!name) return iosOut(device, '% Incomplete command.');
  if (!QOS_NAME.test(name)) return iosBad(c, 0);
  if (rest.length > 1) return iosBad(c, 1);
  if (!device.qos.policies.some((p) => p.name === name)) {
    device.qos.policies.push({ name, classes: [] });
    iosApplied();
  }
  Object.assign(st, { mode: 'pmap', qosPolicy: name });
  return undefined;
}

async function cfgNoQos(c, key) {
  const { device, rest } = c;
  const name = /^match-a(ny|ll)$/i.test(rest[0] || '') ? rest[1] : rest[0];
  if (!name) return iosOut(device, '% Incomplete command.');
  const { qos } = device;
  if (!qos[key].some((x) => x.name === name)) return iosOut(device, `% ${key === 'classes' ? 'Class' : 'Policy'} map ${name} not configured`);
  if (key === 'classes') {
    const user = qos.policies.find((p) => p.classes.some((x) => x.name === name));
    if (user) return iosOut(device, `% Class-map ${name} is being used`, `(ポリシー ${user.name} で使っています。先に policy-map ${user.name} で no class ${name})`);
  } else device.ports.forEach((p) => ['qosIn', 'qosOut'].forEach((x) => { if (p[x] === name) delete p[x]; }));
  qos[key] = qos[key].filter((x) => x.name !== name);
  iosApplied();
  return undefined;
}

const curPolicy = (c) => c.device.qos.policies.find((p) => p.name === c.st.qosPolicy);
const curPolicyClass = (c) => (curPolicy(c) || { classes: [] }).classes.find((x) => x.name === c.st.qosClass);

async function pmapClass(c) {
  const { device, st, rest } = c;
  const [name] = rest;
  const pm = curPolicy(c);
  if (!name) return iosOut(device, '% Incomplete command.');
  if (rest.length > 1) return iosBad(c, 1);
  if (!pm) return iosOut(device, '% そのポリシーは消されています。exit で戻ってください');
  if (name !== 'class-default' && !device.qos.classes.some((x) => x.name === name)) {
    await iosOut(device, `% class map ${name} not configured`);
    log(`💡 ${device.name}: 先に class-map ${name} を作ります(大文字と小文字も区別します)`);
    return undefined;
  }
  if (!pm.classes.some((x) => x.name === name)) {
    pm.classes.push({ name });
    // class-default はいつも最後
    pm.classes.sort((a, b) => Number(a.name === 'class-default') - Number(b.name === 'class-default'));
    iosApplied();
  }
  Object.assign(st, { mode: 'pmap-c', qosClass: name });
  return undefined;
}

async function pmapNoClass(c) {
  const pm = curPolicy(c);
  const [name] = c.rest;
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (!pm || !pm.classes.some((x) => x.name === name)) return iosOut(c.device, `% class ${name} is not in this policy-map`);
  pm.classes = pm.classes.filter((x) => x.name !== name);
  c.st.mode = 'pmap';
  iosApplied();
  return undefined;
}

async function pmapSet(c, key, val) {
  const pc = curPolicyClass(c);
  if (!pc) return iosOut(c.device, '% そのクラスは消されています。exit で戻ってください');
  if (val === undefined) delete pc[key];
  else pc[key] = val;
  iosApplied();
  return undefined;
}

// 付けている出口の中で、いちばん遅い線の速さ
function policyCap(device, name) {
  const caps = device.ports.filter((p) => p.qosOut === name).map((p) => portCapNow(device, p)).filter(Number.isFinite);
  return caps.length ? Math.min(...caps) : null;
}

function portCapNow(device, port) {
  const conn = findConnectionByPort(device.id, port.id);
  if (!conn) return portMaxKbps(device, port);
  const me = `${device.id}::${port.id}`;
  const [a, b] = [`${conn.fromDevice}::${conn.fromPort}`, `${conn.toDevice}::${conn.toPort}`];
  return window.NetLogic.linkKbps(makeNet(state.devices, state.connections), me, a === me ? b : a);
}

const policyReserved = (pm, cap) => pm.classes.reduce((s, x) => s + window.NetLogic.qosRate(x.priority, cap) + (x.bandwidth && !x.bandwidth.remaining ? window.NetLogic.qosRate(x.bandwidth, cap) : 0), 0);

async function pmapRate(c, key) {
  const { device, rest } = c;
  const pc = curPolicyClass(c);
  if (!pc) return iosOut(device, '% そのクラスは消されています。exit で戻ってください');
  let i = 0;
  const remaining = key === 'bandwidth' && isWord(rest[0], 'remaining');
  if (remaining) i = 1;
  const percent = isWord(rest[i], 'percent');
  if (percent) i += 1;
  if (rest[i] === undefined) return iosOut(device, key === 'priority' && !rest.length ? '% Incomplete command.  (このシミュレーターでは、音声の量を priority <kbps> で書きます)' : '% Incomplete command.');
  const n = Number(rest[i]);
  if (!/^\d+$/.test(rest[i]) || n < 1 || n > (percent || remaining ? 100 : 10000000) || (remaining && !percent)) return iosBad(c, i);
  if (rest.length > i + 1 + (key === 'priority' ? 1 : 0)) return iosBad(c, i + 1); // priority の後ろのバーストの大きさは、受け取るだけ
  if (pc.name === 'class-default' && key === 'priority') return iosOut(device, '% priority は class-default には使えません(音声用のクラスを作ります)');
  const other = key === 'priority' ? 'bandwidth' : 'priority';
  if (pc[other]) return iosOut(device, `Must deconfigure ${other} from this class before issuing this command`, `(priority と bandwidth は、同じクラスに両方は入れられない。先に no ${other})`);
  const spec = remaining ? { remaining: n } : percent ? { percent: n } : { kbps: n };
  const pm = curPolicy(c);
  const old = pc[key];
  pc[key] = spec;
  const cap = policyCap(device, pm.name);
  if (cap && policyReserved(pm, cap) > cap) {
    const free = Math.max(0, cap - policyReserved({ classes: pm.classes.filter((x) => x !== pc) }, cap));
    if (old) pc[key] = old;
    else delete pc[key];
    return iosOut(device, `I/f ${fullIfName(device.ports.find((p) => p.qosOut === pm.name).name)} class ${pc.name} requested bandwidth ${window.NetLogic.qosRate(spec, cap)} (kbps), available only ${free} (kbps)`, `(線の速さ ${window.NetLogic.kbpsText(cap)} を超えて予約はできない)`);
  }
  iosApplied();
  return undefined;
}

async function pmapDscp(c) {
  const [w] = c.rest;
  if (!w) return iosOut(c.device, '% Incomplete command.');
  const n = window.NetLogic.dscpOf(w);
  if (n === null) return iosBad(c, 0);
  if (c.rest.length > 1) return iosBad(c, 1);
  return pmapSet(c, 'set', n);
}

async function pmapBps(c, key) {
  let i = 0;
  if (key === 'police' && isWord(c.rest[0], 'cir')) i = 1;
  const n = Number(c.rest[i]);
  if (c.rest[i] === undefined) return iosOut(c.device, '% Incomplete command.');
  if (!/^\d+$/.test(c.rest[i]) || n < 8000 || n > 10000000000) return iosBad(c, i);
  if (n < 100000) log(`💡 ${c.device.name}: ${key} の単位は bps です(1 Mbps = 1000000)。priority や bandwidth は kbps なので、まちがえやすい所です`);
  const more = c.rest.slice(i + 1).join(' ').toLowerCase();
  if (more && !(key === 'police' && /^(\d+ ?)*(conform-action transmit ?)?(exceed-action drop ?)?(violate-action drop)?$/.test(more))) return iosBad(c, i + 1);
  return pmapSet(c, key, n / 1000);
}

// ---- IOS: インターフェース・スイッチ ----

async function ifSpeed(c, no) {
  const { device, rest } = c;
  const v = no || isWord(rest[0], 'auto') ? '' : rest[0];
  if (!no && !rest.length) return iosOut(device, '% Incomplete command.');
  const ports = iosCurPorts(c).filter((p) => !/^Po/.test(p.name || 'Po'));
  if (v && (!['10', '100', '1000'].includes(v) || (v === '1000' && ports.some((p) => /^Fa/.test(p.name))))) return iosBad(c, 0);
  if (rest.length > 1) return iosBad(c, 1);
  ports.forEach((p) => setPortSpeed(device, p, v));
  iosApplied();
  return undefined;
}

// このポートに付けられない理由(付けられるなら空)
function qosAttachError(device, port, name, dir) {
  const pm = device.qos.policies.find((p) => p.name === name);
  if (!pm) return `policy map ${name} not configured`;
  if (dir === 'in') return pm.classes.some((x) => x.priority || x.bandwidth || x.fair || x.shape) ? 'CBWFQ : Can be enabled as an output feature only' : '';
  const cap = portCapNow(device, port);
  const sum = policyReserved(pm, cap);
  return sum > cap ? `I/f ${fullIfName(port.name)} requested bandwidth ${sum} (kbps), available only ${cap} (kbps)` : '';
}

async function ifServicePolicy(c, dir, no) {
  const { device, rest } = c;
  const key = dir === 'in' ? 'qosIn' : 'qosOut';
  if (c.st.mode === 'subif') return iosOut(device, '※ サブインターフェースの service-policy は、このシミュレーターでは未対応です(親のインターフェースに付けてください)');
  if (rest.length > 1) return iosBad(c, 1);
  const [name] = rest;
  if (!name && !no) return iosOut(device, '% Incomplete command.');
  for (const p of iosCurPorts(c)) {
    if (no) {
      if (name && p[key] !== name) return iosOut(device, `%${name} is not attached`);
      delete p[key];
    } else {
      if (p[key] && p[key] !== name) return iosOut(device, `Policy map ${p[key]} is already attached`, `(先に no service-policy ${dir === 'in' ? 'input' : 'output'} ${p[key]})`);
      const why = qosAttachError(device, p, name, dir);
      if (why) {
        await iosOut(device, why);
        if (/^CBWFQ/.test(why)) log(`💡 ${device.name}: 優先や帯域の設定(行列)は、出口(output)でしか効きません。入口でできるのは、印の付け直し(set)と制限(police)だけです`);
        return undefined;
      }
      p[key] = name;
    }
  }
  iosApplied();
  return undefined;
}

async function cfgMlsQos(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.mlsQos = on;
  iosApplied();
  if (on && c.device.ports.some((p) => findConnectionByPort(c.device.id, p.id) && !p.qosTrust)) log(`💡 ${c.device.name}: mls qos を入れると、信じていないポートから来た印(DSCP)は 0 に消されます。IP 電話のポートやルーターとの間のポートには、mls qos trust dscp を入れます`);
  return undefined;
}

async function ifTrust(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  iosCurPorts(c).forEach((p) => { p.qosTrust = on; });
  iosApplied();
  if (on && !c.device.mlsQos) log(`💡 ${c.device.name}: mls qos がまだ入っていません。入っていない間は、どのポートの印もそのまま通ります`);
  return undefined;
}

async function ifPrioOut(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  iosCurPorts(c).forEach((p) => { p.prioOut = on; });
  iosApplied();
  if (on && !c.device.mlsQos) log(`💡 ${c.device.name}: 優先の行列は、mls qos を入れるまで動きません`);
  return undefined;
}

// ---- IOS: running-config ----

const qosRateText = (x) => (x.remaining ? `remaining percent ${x.remaining}` : x.percent ? `percent ${x.percent}` : String(x.kbps));
const qosDscpWord = (n) => window.NetLogic.dscpText(n).split(' ')[0];

function qosMatchText(m) {
  if (m.kind === 'any') return 'any';
  if (m.kind === 'dscp') return `ip dscp ${m.val.map(qosDscpWord).join(' ')}`;
  if (m.kind === 'proto') return `protocol ${m.val}`;
  return `access-group ${/^\d+$/.test(m.val) ? '' : 'name '}${m.val}`;
}

function qosClassLines(x) {
  const L = [];
  if (x.priority) L.push(`priority ${qosRateText(x.priority)}`);
  if (x.bandwidth) L.push(`bandwidth ${qosRateText(x.bandwidth)}`);
  if (x.shape) L.push(`shape average ${x.shape * 1000}`);
  if (x.police) L.push(`police ${x.police * 1000}`);
  if (x.fair) L.push('fair-queue');
  if (x.set != null) L.push(`set ip dscp ${qosDscpWord(x.set)}`);
  return L;
}

function iosQosGlobalLines(device) {
  if (device.type === 'switch') return device.mlsQos ? ['mls qos', '!'] : [];
  const L = [];
  device.qos.classes.forEach((x) => L.push(`class-map match-${x.any ? 'any' : 'all'} ${x.name}`, ...x.matches.map((m) => ` match ${qosMatchText(m)}`)));
  if (L.length) L.push('!');
  device.qos.policies.forEach((p) => {
    L.push(`policy-map ${p.name}`);
    p.classes.forEach((x) => L.push(` class ${x.name}`, ...qosClassLines(x).map((t) => `  ${t}`)));
    L.push('!');
  });
  return L;
}

function iosQosPortLines(p) {
  const L = [];
  if (p.qosTrustPhone) L.push(' mls qos trust device cisco-phone');
  if (p.qosTrust) L.push(' mls qos trust dscp');
  if (p.prioOut) L.push(' priority-queue out');
  if (p.qosIn) L.push(` service-policy input ${p.qosIn}`);
  if (p.qosOut) L.push(` service-policy output ${p.qosOut}`);
  return L;
}

// ---- IOS: show ----

async function showMlsQos(c) {
  if (c.rest.length) return iosBad(c, 0);
  return iosOut(c.device, c.device.mlsQos ? 'QoS is enabled' : 'QoS is disabled', ...(c.device.mlsQos ? ['QoS ip packet dscp rewrite is enabled'] : ['(印はどのポートでもそのまま通る)']));
}

// そのポートに IP 電話が見えているか(mls qos trust device cisco-phone の条件)
function qosPhoneSeen(device, p) {
  return window.NetLogic.discNeighbors(state.devices, state.connections, device.id, 'cdp').some((n) => n.my === p && isPhoneDevice(n.dev));
}

async function showMlsQosIf(c) {
  const r = c.rest.length ? parseIfToken(c.device, c.rest.join('')) : null;
  if (c.rest.length && !r) return iosBad(c, 0);
  const ports = r ? [r.port] : c.device.ports;
  await iosOut(c.device, ...ports.flatMap((p) => [
    fullIfName(p.name), `trust state: ${c.device.mlsQos && p.qosTrust && (!p.qosTrustPhone || qosPhoneSeen(c.device, p)) ? 'trust dscp' : 'not trusted'}`, `trust mode: ${p.qosTrust ? 'trust dscp' : 'not trusted'}`,
    `trust enabled flag: ${p.qosTrustPhone && !qosPhoneSeen(c.device, p) ? 'dis' : 'ena'}`, 'COS override: dis', 'default COS: 0', 'DSCP Mutation Map: Default DSCP Mutation Map', `Trust device: ${p.qosTrustPhone ? 'cisco-phone' : 'none'}`, 'qos mode: port-based', `Egress Priority Queue : ${p.prioOut ? 'enabled' : 'disabled'}`, '',
  ]));
  if (!c.device.mlsQos) log(`💡 ${c.device.name}: mls qos が入っていないので、印はどのポートでもそのまま通ります`);
  else if (r && !r.port.qosTrust) log(`💡 ${c.device.name} ${r.port.name}: not trusted なので、ここから入る通信の DSCP は 0 に消されます`);
  return undefined;
}

async function showClassMap(c) {
  const { classes } = c.device.qos;
  const [name] = c.rest;
  if (c.rest.length > 1) return iosBad(c, 1);
  const list = [...classes.map((x) => ({ ...x, id: classes.indexOf(x) + 1 })), { name: 'class-default', any: true, matches: [{ kind: 'any' }], id: 0 }].filter((x) => !name || x.name === name);
  if (!list.length) return iosOut(c.device, `% class map ${name} not configured`);
  return iosOut(c.device, ...list.flatMap((x) => [` Class Map match-${x.any ? 'any' : 'all'} ${x.name} (id ${x.id})`, ...(x.matches.length ? x.matches.map((m) => `   Match ${qosShowMatch(m)}`) : ['   Match none']), '']));
}

const qosShowMatch = (m) => (m.kind === 'dscp' ? `ip dscp ${m.val.map(window.NetLogic.dscpText).join(' ')}` : qosMatchText(m));

async function showPolicyMap(c) {
  const [name] = c.rest;
  if (c.rest.length > 1) return iosBad(c, 1);
  const list = c.device.qos.policies.filter((p) => !name || p.name === name);
  if (name && !list.length) return iosOut(c.device, `% policy map ${name} not configured`);
  return iosOut(c.device, ...list.flatMap((p) => [`  Policy Map ${p.name}`, ...p.classes.flatMap((x) => [`    Class ${x.name}`, ...qosClassLines(x).map((t) => `      ${t.replace(/^(priority|bandwidth) (\d+)$/, '$1 $2 (kbps)')}`)])]));
}

// 30 秒流したとして数える
function qosCount(items, key) {
  const bytes = items.reduce((a, s) => a + (s[key] * 30 * 1000) / 8, 0);
  return { bytes: Math.round(bytes), pkts: Math.round(items.reduce((a, s) => a + (s[key] * 30 * 1000) / 8 / s.flow.kind.bytes, 0)), bps: Math.round(items.reduce((a, s) => a + s[key], 0) * 1000) };
}

async function showPolicyMapIf(c) {
  const { device } = c;
  const N = window.NetLogic;
  const r = c.rest.length ? parseIfToken(device, c.rest.join('').replace(/(in|out)put$/i, '')) : null;
  if (c.rest.length && !r) return iosBad(c, 0);
  const res = qosNow();
  const L = [];
  (r ? [r.port] : device.ports).forEach((p) => [['qosIn', 'input', res.inputs], ['qosOut', 'output', res.ports]].forEach(([key, word, map]) => {
    const pm = p[key] && device.qos.policies.find((x) => x.name === p[key]);
    if (!pm) return;
    const live = map.get(`${device.id}::${p.id}`) || { items: [], cong: false };
    const cap = portCapNow(device, p);
    L.push(` ${fullIfName(p.name)} `, '', `  Service-policy ${word}: ${pm.name}`, '');
    const list = pm.classes.some((x) => x.name === 'class-default') ? pm.classes : [...pm.classes, { name: 'class-default' }];
    list.forEach((x) => {
      const cm = x.name === 'class-default' ? { any: true, matches: [{ kind: 'any' }] } : device.qos.classes.find((y) => y.name === x.name) || { matches: [] };
      const items = live.items.filter((s) => s.cls && s.cls.name === x.name);
      const off = qosCount(items, 'off');
      const got = qosCount(items, 'got');
      const drops = Math.max(0, off.pkts - got.pkts);
      L.push(`    Class-map: ${x.name} (match-${cm.any ? 'any' : 'all'})  `, `      ${off.pkts} packets, ${off.bytes} bytes`, `      30 second offered rate ${off.bps} bps, drop rate ${off.bps - got.bps} bps`, ...cm.matches.map((m) => `      Match: ${qosShowMatch(m)}`));
      if (x.priority) L.push(`      Priority: ${x.priority.percent ? `${x.priority.percent}% (${N.qosRate(x.priority, cap)} kbps)` : `${x.priority.kbps} kbps`}, burst bytes ${Math.round(N.qosRate(x.priority, cap) * 25)}, b/w exceed drops: ${drops}`);
      else if (x.bandwidth || x.fair || x.shape) {
        L.push('      Queueing', `      queue limit 64 packets`, `      (queue depth/total drops/no-buffer drops${x.fair ? '/flowdrops' : ''}) ${drops ? 64 : 0}/${drops}/0${x.fair ? `/${drops}` : ''}`, `      (pkts output/bytes output) ${got.pkts}/${got.bytes}`);
        if (x.bandwidth) L.push(`      bandwidth ${x.bandwidth.remaining ? `remaining ${x.bandwidth.remaining}%` : x.bandwidth.percent ? `${x.bandwidth.percent}% (${N.qosRate(x.bandwidth, cap)} kbps)` : `${x.bandwidth.kbps} kbps`}`);
        if (x.shape) L.push(`      shape (average) cir ${x.shape * 1000}, target shape rate ${x.shape * 1000}`);
        if (x.fair) L.push('      Fair-queue: per-flow queue limit 16 packets');
      }
      if (x.set != null) L.push('      QoS Set', `        dscp ${qosDscpWord(x.set)}`, `          Packets marked ${off.pkts}`);
      if (x.police) L.push('      police:', `          cir ${x.police * 1000} bps, bc ${Math.round((x.police * 1000) / 32)} bytes`, `        conformed ${got.pkts} packets; actions: transmit`, `        exceeded ${drops} packets; actions: drop`);
      L.push('');
    });
  }));
  await iosOut(device, ...L);
  if (!L.length) log(`💡 ${device.name}: service-policy を付けたインターフェースが${r ? `ありません(${r.port.name} には付いていない)` : 'ありません'}`);
  else if (!res.flows.length) log('💡 通信を流していないので、数は全部 0 です。PC の設定の「通信を流す」で、音声やファイルのコピーを流せます');
  return undefined;
}

// show interfaces に足す行(出口の行列と、捨てた数)
function iosQosIfStats(device, p, res) {
  const s = res.ports.get(`${device.id}::${p.id}`);
  const L = [`  Queueing strategy: ${p.qosOut ? 'Class-based queueing' : 'fifo'}`];
  if (!s) return L;
  const off = qosCount(s.items, 'off');
  const got = qosCount(s.items, 'got');
  L.unshift(`  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: ${Math.max(0, off.pkts - got.pkts)}`);
  L.push(`  Output queue: ${s.cong ? 40 : 0}/40 (size/max)`, `  30 second output rate ${got.bps} bits/sec, ${Math.round(got.pkts / 30)} packets/sec`);
  return L;
}
