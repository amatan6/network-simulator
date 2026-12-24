/*
 * voice-ui.js
 * IP 電話と音声 VLAN の画面まわり: 電話の設定パネル、IOS のコマンド(ios.js の木に足す)、スイッチの設定パネル
 */

const isPhoneDevice = (device) => window.NetLogic.isPhone(device);

function phoneState(device) {
  return window.NetLogic.phoneInfo(state.devices, state.connections, device.id);
}

function phoneBadge(device) {
  const s = phoneState(device);
  if (!s.port) return '';
  if (s.port.mode === 'trunk') return '<div class="vlan-badge trunk-badge">trunk</div>';
  if (window.NetLogic.dot1xBlocked(s.port)) return accessBadge(s.port);
  return `<div class="vlan-badge" style="background:${vlanColor(s.inVlan)}" title="${escapeHtml(s.vlan ? `音声 VLAN ${s.vlan}(${s.by} で教わった)` : s.why)}">${s.vlan ? '音声' : 'VLAN'} ${s.inVlan}</div>`;
}

// ---- 入る VLAN が変わったら知らせる(refreshDhcp から呼ばれる)----

const phoneSeenVlan = new WeakMap(); // 電話 → 前に入っていた VLAN の説明

function notifyPhones() {
  state.devices.filter(isPhoneDevice).forEach((d) => {
    const s = phoneState(d);
    const now = s.port ? `${s.vlan}|${s.inVlan}` : '';
    const before = phoneSeenVlan.get(d);
    phoneSeenVlan.set(d, now);
    if (before === undefined || before === now || !s.port) return;
    if (s.vlan) log(`☎ ${d.name}: ${s.sw.name} ${s.port.name} から ${s.by} で「音声 VLAN は ${s.vlan}」と教わり、タグを付けて話すようになりました`);
    else if (s.inVlan) log(`☎ ${d.name}: 音声 VLAN を使っていません。PC と同じ VLAN ${s.inVlan} にいます(${s.why})`);
  });
}

// ---- 設定パネル: IP 電話 ----

const phoneCalls = new WeakMap(); // 電話 → 最後にかけた結果(保存しない)

function renderPhoneConfig(device) {
  const N = window.NetLogic;
  const s = phoneState(device);
  const pcConn = findConnectionByPort(device.id, device.ports[1].id);
  const behind = pcConn && getDevice(pcConn.fromDevice === device.id ? pcConn.toDevice : pcConn.fromDevice);
  let html = '<h4>つながり</h4>';
  html += `<p class="port-status">SW ポート(上の●): ${portStateIcon(device, device.ports[0])} ${s.sw ? `${escapeHtml(s.sw.name)} ${s.port.name}` : 'スイッチにつながっていません'}</p>`;
  html += `<p class="port-status">PC ポート(下の●): ${portStateIcon(device, device.ports[1])} ${behind ? escapeHtml(behind.name) : '空き'}</p>`;
  html += s.vlan
    ? `<p class="port-status"><span class="lamp up"></span>音声 VLAN ${s.vlan}(${s.by} で教わった)。PC は VLAN ${N.accessVlanOf(s.port)}</p>`
    : `<p class="port-status warn">⚠ 音声 VLAN に入っていません: ${escapeHtml(s.why)}</p>`;
  if (s.noVlan) html += `<p class="port-status warn">⚠ VLAN ${s.inVlan} が ${escapeHtml(s.sw.name)} にありません(vlan ${s.inVlan} で作る)</p>`;
  html += '<h4>電話</h4>';
  html += `<label>内線番号${pathInput(device, 'ext', '例: 101', { check: 'ext', rerender: true })}</label>`;
  const others = state.devices.filter((d) => isPhoneDevice(d) && d !== device && d.ext);
  if (others.length) {
    const last = phoneCalls.get(device);
    html += `<div class="inline-add"><select id="ph-to">${others.map((d) => `<option value="${escapeHtml(d.ext)}"${last && last.ext === d.ext ? ' selected' : ''}>${escapeHtml(`${d.ext} ${d.name}`)}</option>`).join('')}</select><button id="ph-call" class="add-btn">電話をかける</button></div>`;
    if (last) {
      const r = N.phoneCall(state.devices, state.connections, device.id, last.ext); // 設定が変わったら、結果も変わる
      html += `<div class="snmp-card${r.good ? '' : ' bad'}">内線 ${escapeHtml(last.ext)}: ${r.good ? 'つながる' : r.ok ? 'つながるが、音が悪い' : 'つながらない'}<br><span>${escapeHtml(r.text)}</span></div>`;
    }
  } else html += '<p class="cfg-note">ほかにも IP 電話を置いて、内線番号を付けると、電話をかけられます。</p>';
  html += renderHostIp(device);
  html += `<p class="cfg-note">MACアドレス: ${escapeHtml(device.mac)}</p>`;
  html += '<p class="cfg-note">電話の中には小さなスイッチが入っていて、壁の LAN の口が1つでも、電話と PC の両方をつなげます。電話の音声だけに VLAN のタグが付きます。</p>';
  return html;
}

function bindPhone(device) {
  const btn = document.getElementById('ph-call');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const N = window.NetLogic;
    const ext = document.getElementById('ph-to').value;
    const r = N.phoneCall(state.devices, state.connections, device.id, ext);
    phoneCalls.set(device, { ext });
    log(`${r.good ? '☎' : r.ok ? '📉' : '❌'} ${device.name} → 内線 ${ext}: ${r.good ? 'つながりました。' : r.ok ? 'つながりましたが、音が悪いです。' : 'つながりません。'}${r.text}`);
    if (r.go && r.to) {
      if (!simStart([{ type: 'call', srcId: device.id, dstId: r.to.id }]) && r.go.path) animatePing(N.pathToDeviceIds(r.go.path), r.go.ok);
    }
    renderConfigPanel();
  });
}

// ---- 設定パネル: スイッチ ----

function renderVoice(device) {
  const N = window.NetLogic;
  let html = '<h4>音声 VLAN(IP 電話)</h4>';
  const list = device.ports.filter((p) => !p.routed && p.mode === 'access' && (p.voiceVlan || findConnectionByPort(device.id, p.id)));
  if (!list.length) return `${html}<p class="cfg-note">アクセスポートに IP 電話をつなぐと、ここで音声 VLAN を選べます。</p>`;
  html += '<table class="cfg-table voice-table"><tr><th>ポート</th><th>先にいる機器</th><th>音声 VLAN</th></tr>';
  list.forEach((p) => {
    const c = findConnectionByPort(device.id, p.id);
    const peer = c && getDevice(c.fromDevice === device.id ? c.toDevice : c.fromDevice);
    const ids = [...new Set([...device.vlans.map((v) => v.id), ...(p.voiceVlan ? [p.voiceVlan] : [])])].sort((a, b) => a - b);
    html += `<tr data-port="${p.id}"><td>${p.name}</td><td>${peer ? escapeHtml(peer.name) : '-'}</td><td><select class="vo-vlan"><option value="">なし</option>${ids.map((v) => `<option value="${v}"${p.voiceVlan === v ? ' selected' : ''}>${v}${N.switchHasVlan(device, v) ? '' : '(未作成)'}</option>`).join('')}</select></td></tr>`;
  });
  return `${html}</table>`;
}

function bindVoice(device, refresh) {
  configContentEl.querySelectorAll('.voice-table tr[data-port]').forEach((tr) => {
    tr.querySelector('.vo-vlan').addEventListener('change', (e) => {
      const p = device.ports.find((x) => x.id === tr.dataset.port);
      if (e.target.value) p.voiceVlan = Number(e.target.value);
      else delete p.voiceVlan;
      iosLog(device, `interface ${p.name}`, e.target.value ? `switchport voice vlan ${e.target.value}` : 'no switchport voice vlan');
      refresh();
    });
  });
}

// ---- IOS: コマンド ----

// interface のコマンド: (no) switchport voice vlan
function iosVoiceIfKeys(k) {
  k.switchport.k.voice = {
    h: '音声(IP 電話)の設定',
    k: { vlan: { h: 'IP 電話だけを入れる VLAN(CDP で電話に教える)', arg: '<VLAN番号 | none>', run: (c) => spVoiceVlan(c, false) } },
  };
  k.no.k.switchport.k.voice = { h: '音声の設定を消す', k: { vlan: { h: '音声 VLAN をやめる', run: (c) => spVoiceVlan(c, true) } } };
}

async function spVoiceVlan(c, no) {
  const { device } = c;
  const word = (c.rest[0] || '').toLowerCase();
  if (no || word === 'none') {
    if (c.rest.length > (no ? 0 : 1)) return iosBad(c, no ? 0 : 1);
    iosCurPorts(c).forEach((p) => { delete p.voiceVlan; });
    iosApplied();
    return undefined;
  }
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  if (word === 'dot1p' || word === 'untagged') return iosOut(device, `※ ${word} は、このシミュレーターでは未対応です。VLAN 番号を使ってください`);
  const v = iosVlanArg(c, 0);
  if (v === null) return iosBad(c, 0);
  if (c.rest.length > 1) return iosBad(c, 1);
  if (!device.vlans.some((x) => x.id === v)) {
    device.vlans.push({ id: v, name: `VLAN${String(v).padStart(4, '0')}` });
    await iosOut(device, `% Voice VLAN does not exist. Creating vlan ${v}`);
  }
  const ports = iosCurPorts(c);
  ports.forEach((p) => { p.voiceVlan = v; });
  iosApplied();
  const N = window.NetLogic;
  const trunks = ports.filter((p) => p.mode === 'trunk');
  if (trunks.length) log(`💡 ${trunks.map((p) => p.name).join(', ')} は trunk なので、音声 VLAN は switchport mode access にするまで効きません`);
  const mute = ports.filter((p) => !trunks.includes(p) && !['cdp', 'lldp'].some((x) => N.discOn(device, p, x).tx));
  if (mute.length) log(`💡 ${device.name} ${mute.map((p) => p.name).join(', ')} は CDP も LLDP も止まっています。電話に音声 VLAN を教えられないので、cdp enable(または lldp run)が要ります`);
  const same = ports.filter((p) => !trunks.includes(p) && p.accessVlan === v);
  if (same.length) log(`💡 ${same.map((p) => p.name).join(', ')} は、PC の VLAN と音声 VLAN が同じ ${v} です。分けないと、音声 VLAN の意味がありません`);
  return undefined;
}

function iosVoicePortLines(p) {
  return p.voiceVlan ? [` switchport voice vlan ${p.voiceVlan}`] : [];
}

// (no) mls qos trust device cisco-phone
async function ifTrustPhone(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  const ports = iosCurPorts(c);
  ports.forEach((p) => {
    if (on) p.qosTrustPhone = true;
    else delete p.qosTrustPhone;
  });
  iosApplied();
  if (on && ports.some((p) => !p.qosTrust)) log(`💡 ${c.device.name}: これは「電話がいるときだけ信じる」という条件です。何を信じるかも要ります(mls qos trust dscp)`);
  return undefined;
}

// show interfaces [IF] switchport
async function showIfSwitchport(c, words) {
  const { device } = c;
  const N = window.NetLogic;
  const r = words.length ? parseIfToken(device, words.join('')) : null;
  if (words.length && (!r || r.sub != null)) return iosBad(c, 0);
  const name = (v) => {
    const x = device.vlans.find((y) => y.id === v);
    return `${v} (${x ? x.name : 'Inactive'})`;
  };
  return iosOut(device, ...(r ? [r.port] : device.ports).flatMap((p) => {
    if (p.routed) return [`Name: ${p.name}`, 'Switchport: Disabled', ''];
    const trunk = p.mode === 'trunk';
    const mode = trunk ? 'trunk' : p.modeSet ? 'static access' : 'dynamic auto';
    return [
      `Name: ${p.name}`,
      'Switchport: Enabled',
      `Administrative Mode: ${mode}`,
      `Operational Mode: ${iosStatus(device, p) === 'up' ? (trunk ? 'trunk' : 'static access') : 'down'}`,
      'Administrative Trunking Encapsulation: dot1q',
      `Access Mode VLAN: ${name(N.accessVlanOf(p))}`,
      `Trunking Native Mode VLAN: ${name(p.nativeVlan)}`,
      `Voice VLAN: ${p.voiceVlan ? name(p.voiceVlan) : 'none'}`,
      `Trunking VLANs Enabled: ${p.allowedVlans === 'all' ? 'ALL' : p.allowedVlans}`,
      '',
    ];
  }));
}
