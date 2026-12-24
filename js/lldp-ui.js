/*
 * lldp-ui.js
 * CDP / LLDP の画面まわり: IOS のコマンド(ios.js の木に足す)と、設定パネル(app.js から呼ぶ)
 */

const discList = (device, proto) => window.NetLogic.discNeighbors(state.devices, state.connections, device.id, proto);
const isOtherMaker = (device) => device.maker === 'other';

// ---- IOS: コマンドの木 ----

function iosDiscShowKeys(k) {
  const node = (proto, h) => ({
    h, run: (c) => showDisc(c, proto),
    k: {
      neighbors: { h: '隣の機器の一覧', run: (c) => showDiscNeighbors(c, proto), k: { detail: { h: 'くわしく(IP・機種まで)', run: (c) => showDiscDetail(c, proto, '') } } },
      entry: { h: '1台分をくわしく', arg: '<機器の名前 | *>', run: (c) => showDiscEntry(c, proto) },
      interface: { h: 'ポートごとの状態', arg: '[インターフェース名]', run: (c) => showDiscIf(c, proto) },
    },
  });
  k.cdp = node('cdp', 'CDP(Cisco の機器どうしの自己紹介)');
  k.lldp = node('lldp', 'LLDP(どのメーカーでも使える自己紹介)');
}

function iosDiscConfigKeys(k) {
  const make = (proto, no) => ({
    h: proto === 'cdp' ? 'CDP(Cisco 専用。既定で動いている)' : 'LLDP(メーカー共通。既定では止まっている)',
    k: {
      run: { h: no ? '機器全体で止める' : '機器全体で動かす', run: (c) => cfgDiscRun(c, proto, !no) },
      timer: { h: no ? '送る間隔を元に戻す' : '送る間隔', ...(no ? {} : { arg: '<秒>' }), run: (c) => cfgDiscTime(c, proto, 'Timer', no) },
      holdtime: { h: no ? '覚えてもらう時間を元に戻す' : '相手に覚えてもらう時間', ...(no ? {} : { arg: '<秒>' }), run: (c) => cfgDiscTime(c, proto, 'Hold', no) },
    },
  });
  ['cdp', 'lldp'].forEach((p) => {
    k[p] = make(p, false);
    k.no.k[p] = make(p, true);
  });
}

function iosDiscIfKeys(k) {
  [false, true].forEach((no) => {
    const at = no ? k.no.k : k;
    at.cdp = { h: 'CDP', k: { enable: { h: no ? 'このポートで CDP を止める' : 'このポートで CDP を使う', run: (c) => ifDisc(c, 'cdpOff', no) } } };
    at.lldp = {
      h: 'LLDP',
      k: {
        transmit: { h: no ? '自分のことを送らない' : '自分のことを送る', run: (c) => ifDisc(c, 'lldpNoTx', no) },
        receive: { h: no ? '相手の話を聞かない' : '相手の話を聞く', run: (c) => ifDisc(c, 'lldpNoRx', no) },
      },
    };
  });
}

// ---- IOS: 設定 ----

async function cfgDiscRun(c, proto, on) {
  const { device } = c;
  if (c.rest.length) return iosBad(c, 0);
  if (proto === 'cdp' && on && isOtherMaker(device)) return iosOut(device, '※ この機器は「他社製」にしているので、CDP は使えません(CDP は Cisco 専用)。LLDP を使います');
  device.disc[proto] = on;
  iosApplied();
  return undefined;
}

async function cfgDiscTime(c, proto, key, no) {
  const { device, rest } = c;
  const name = proto + key;
  if (no) {
    if (rest.length) return iosBad(c, 0);
    device.disc[name] = window.NetLogic.DISC_DEFAULT[name];
    iosApplied();
    return undefined;
  }
  const [min, max] = { cdpTimer: [5, 254], cdpHold: [10, 255], lldpTimer: [5, 65534], lldpHold: [0, 65535] }[name];
  if (!rest.length) return iosOut(device, '% Incomplete command.');
  const n = Number(rest[0]);
  if (!/^\d+$/.test(rest[0]) || n < min || n > max) return iosBad(c, 0);
  if (rest.length > 1) return iosBad(c, 1);
  device.disc[name] = n;
  iosApplied();
  const hold = device.disc[`${proto}Hold`];
  const timer = device.disc[`${proto}Timer`];
  if (hold <= timer) log(`💡 ${device.name}: 覚えてもらう時間(${hold} 秒)が、送る間隔(${timer} 秒)以下です。次が届く前に忘れられて、見えたり消えたりします`);
  return undefined;
}

async function ifDisc(c, key, off) {
  const { device } = c;
  if (c.rest.length) return iosBad(c, 0);
  if (['svi', 'subif'].includes(c.st.mode)) return iosOut(device, '(CDP / LLDP は、ケーブルをつなぐポートで設定します)');
  if (key === 'cdpOff' && !device.disc.cdp) return iosOut(device, '% Cannot enable CDP on this interface, since CDP is not running');
  iosCurPorts(c).forEach((p) => {
    if (off) p[key] = true;
    else delete p[key];
  });
  iosApplied();
  if (key !== 'cdpOff' && !off && !device.disc.lldp) log(`💡 ${device.name}: LLDP が機器全体で止まっています。設定モードで lldp run が要ります`);
  return undefined;
}

// ---- IOS: running-config ----

function iosDiscGlobalLines(device) {
  const d = device.disc;
  const def = window.NetLogic.DISC_DEFAULT;
  const L = [];
  if (!d.cdp && !isOtherMaker(device)) L.push('no cdp run');
  if (d.cdpTimer !== def.cdpTimer) L.push(`cdp timer ${d.cdpTimer}`);
  if (d.cdpHold !== def.cdpHold) L.push(`cdp holdtime ${d.cdpHold}`);
  if (d.lldp) L.push('lldp run');
  else if (isOtherMaker(device)) L.push('no lldp run');
  if (d.lldpTimer !== def.lldpTimer) L.push(`lldp timer ${d.lldpTimer}`);
  if (d.lldpHold !== def.lldpHold) L.push(`lldp holdtime ${d.lldpHold}`);
  return L.length ? [...L, '!'] : [];
}

function iosDiscPortLines(p) {
  const L = [];
  if (p.cdpOff) L.push(' no cdp enable');
  if (p.lldpNoTx) L.push(' no lldp transmit');
  if (p.lldpNoRx) L.push(' no lldp receive');
  return L;
}

// ---- IOS: show ----

const discStopped = (proto) => `% ${proto.toUpperCase()} is not enabled`;

function discIdle(c, proto) {
  if (c.device.disc[proto]) return false;
  log(proto === 'cdp'
    ? `💡 ${c.device.name}: ${isOtherMaker(c.device) ? '他社製の機器なので、CDP(Cisco 専用)は話しません' : 'CDP が止まっています(設定モードの cdp run で動く)'}`
    : `💡 ${c.device.name}: LLDP は、最初は止まっています。設定モードで lldp run と打つと動きます`);
  return true;
}

async function showDisc(c, proto) {
  const d = c.device.disc;
  if (c.rest.length) return iosBad(c, 0);
  if (discIdle(c, proto)) return iosOut(c.device, discStopped(proto));
  if (proto === 'cdp') return iosOut(c.device, 'Global CDP information:', `        Sending CDP packets every ${d.cdpTimer} seconds`, `        Sending a holdtime value of ${d.cdpHold} seconds`, '        Sending CDPv2 advertisements is  enabled');
  return iosOut(c.device, 'Global LLDP Information:', '    Status: ACTIVE', `    LLDP advertisements are sent every ${d.lldpTimer} seconds`, `    LLDP hold time advertised is ${d.lldpHold} seconds`, '    LLDP interface reinitialisation delay is 2 seconds');
}

// 相手の機種(架空のシミュレーションの表示)
function discModel(dev) {
  if (isOtherMaker(dev)) return dev.type === 'router' ? 'OTHER-RT100' : 'OTHER-SW24';
  return { router: 'ISR4331', switch: dev.layer3 ? 'WS-C3560' : 'WS-C2960', ap: 'AIR-AP', wlc: 'AIR-CT', server: 'Server', pc: 'PC', phone: 'IP Phone' }[dev.type];
}

const lldpCap = (dev) => (dev.type === 'router' ? 'R' : dev.type === 'switch' ? (window.NetLogic.isL3Switch(dev) ? 'B,R' : 'B') : dev.type === 'ap' ? 'W' : dev.type === 'wlc' ? 'O' : dev.type === 'phone' ? 'B,T' : 'S');
const peerHold = (n, proto) => Math.max(1, (n.dev.disc || window.NetLogic.DISC_DEFAULT)[`${proto}Hold`] - 8); // 最後に届いてから 8 秒たったところ
// LLDP のポート名は、相手のメーカーの書き方で届く
const lldpPortId = (n) => (isHostDevice(n.dev) || isPhoneDevice(n.dev) ? hyphenMac(n.dev.mac) : isOtherMaker(n.dev) ? `port${n.dev.ports.indexOf(n.port) + 1}` : n.port.name);
const hyphenMac = (mac) => ciscoMac(mac);

function discMissing(c, proto) {
  const miss = window.NetLogic.discLinks(state.devices, state.connections, c.device.id, proto).filter((x) => !x.seen && (x.dev.disc || window.NetLogic.isAirDevice(x.dev)));
  if (miss.length) log(`💡 ${c.device.name}: つながっているのに ${proto.toUpperCase()} で見えない機器があります(${miss.map((x) => x.localPort).join('、')} の先)。${proto === 'cdp' ? '他社製の機器か、どちらかの CDP(cdp run / cdp enable)が止まっています' : '相手の lldp run と送信、こちらの受信(show lldp interface)を見てください'}`);
}

async function showDiscNeighbors(c, proto) {
  const { device } = c;
  if (c.rest.length) return iosBad(c, 0);
  if (discIdle(c, proto)) return iosOut(device, discStopped(proto));
  const list = discList(device, proto);
  if (proto === 'cdp') {
    const lines = [
      'Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge',
      '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone',
      '',
      'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID',
    ];
    list.forEach((n) => {
      const cap = { router: 'R', l3switch: 'R S I', ap: 'T', wlc: 'H', phone: 'H P' }[n.type] || 'S I';
      lines.push(`${padEndW(n.name, 17)}${padEndW(cdpIfName(n.localPort), 18)}${padEndW(String(peerHold(n, 'cdp')), 11)}${cap.padStart(10)}   ${padEndW(discModel(n.dev), 10)}${cdpIfName(n.peerPort)}`);
    });
    await iosOut(device, ...lines, '', `Total cdp entries displayed : ${list.length}`);
  } else {
    await iosOut(
      device,
      'Capability codes:',
      '    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device',
      '    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other',
      '',
      'Device ID           Local Intf     Hold-time  Capability      Port ID',
      ...list.map((n) => `${padEndW(n.name, 20)}${padEndW(n.localPort, 15)}${padEndW(String(peerHold(n, 'lldp')), 11)}${padEndW(lldpCap(n.dev), 16)}${lldpPortId(n)}`),
      '',
      `Total entries displayed: ${list.length}`,
    );
  }
  discMissing(c, proto);
  return undefined;
}

function cdpDetail(n) {
  const sw = n.dev.type === 'switch';
  return [
    '-------------------------',
    `Device ID: ${n.name}`,
    'Entry address(es): ',
    ...(n.ip ? [`  IP address: ${n.ip}`] : []),
    `Platform: cisco ${discModel(n.dev)},  Capabilities: ${{ router: 'Router', l3switch: 'Router Switch IGMP', ap: 'Trans-Bridge', wlc: 'Host', phone: 'Host Phone' }[n.type] || 'Switch IGMP'} `,
    `Interface: ${fullIfName(n.localPort)},  Port ID (outgoing port): ${fullIfName(n.peerPort)}`,
    `Holdtime : ${peerHold(n, 'cdp')} sec`,
    '',
    'Version :',
    'NetSim シミュレーション, Version 15.2',
    '',
    'advertisement version: 2',
    ...(sw && !n.port.routed ? [`Native VLAN: ${n.port.mode === 'trunk' ? n.port.nativeVlan : n.port.accessVlan}`] : []),
    'Duplex: full',
    ...(n.ip ? ['Management address(es): ', `  IP address: ${n.ip}`] : []),
    '',
  ];
}

function lldpDetail(n) {
  const sw = n.dev.type === 'switch';
  const host = isHostDevice(n.dev) || isPhoneDevice(n.dev);
  return [
    '------------------------------------------------',
    `Local Intf: ${n.localPort}`,
    `Chassis id: ${ciscoMac(host ? n.dev.mac : ifaceMac(n.dev.id, n.dev.ports[0].id))}`,
    `Port id: ${lldpPortId(n)}`,
    `Port Description: ${n.port.description || (host ? 'NIC' : isOtherMaker(n.dev) ? lldpPortId(n) : fullIfName(n.peerPort))}`,
    `System Name: ${n.name}`,
    '',
    'System Description: ',
    `${discModel(n.dev)}(シミュレーション)`,
    '',
    `Time remaining: ${peerHold(n, 'lldp')} seconds`,
    `System Capabilities: ${lldpCap(n.dev)}`,
    `Enabled Capabilities: ${lldpCap(n.dev)}`,
    'Management Addresses:',
    n.ip ? `    IP: ${n.ip}` : '    - not advertised',
    ...(sw && !n.port.routed ? [`Vlan ID: ${n.port.mode === 'trunk' ? n.port.nativeVlan : n.port.accessVlan}`] : ['Vlan ID: - not advertised']),
    '',
  ];
}

// トランクのネイティブ VLAN が両端で違う(CDP が見つけてくれる、よくある間違い)
function nativeMismatch(device, list) {
  if (device.type !== 'switch') return;
  const vlan = (p) => (p.mode === 'trunk' ? p.nativeVlan : p.accessVlan);
  list.filter((n) => n.dev.type === 'switch' && !n.my.routed && !n.port.routed && vlan(n.my) !== vlan(n.port))
    .forEach((n) => log(`💡 ${device.name}: タグなしの VLAN が両端で違います — ${n.localPort} は ${vlan(n.my)}、${n.name} ${n.peerPort} は ${vlan(n.port)}(実機は %CDP-4-NATIVE_VLAN_MISMATCH を出し続ける)`));
}

async function showDiscDetail(c, proto, name) {
  const { device } = c;
  if (!name && c.rest.length) return iosBad(c, 0);
  if (discIdle(c, proto)) return iosOut(device, discStopped(proto));
  const list = discList(device, proto).filter((n) => !name || name === '*' || n.name === name);
  await iosOut(device, ...list.flatMap(proto === 'cdp' ? cdpDetail : lldpDetail), proto === 'cdp' ? `Total cdp entries displayed : ${list.length}` : `Total entries displayed: ${list.length}`);
  if (proto === 'cdp') nativeMismatch(device, list);
  if (!name) discMissing(c, proto);
  return undefined;
}

async function showDiscEntry(c, proto) {
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  return showDiscDetail(c, proto, c.rest[0]);
}

async function showDiscIf(c, proto) {
  const { device } = c;
  const r = c.rest.length ? parseIfToken(device, c.rest.join('')) : null;
  if (c.rest.length && !r) return iosBad(c, 0);
  if (discIdle(c, proto)) return iosOut(device, discStopped(proto));
  const d = device.disc;
  const ports = (r ? [r.port] : device.ports);
  return iosOut(device, ...ports.flatMap((p) => {
    const up = iosStatus(device, p) === 'up';
    if (proto === 'lldp') return [`${fullIfName(p.name)}:`, `    Tx: ${p.lldpNoTx ? 'disabled' : 'enabled'}`, `    Rx: ${p.lldpNoRx ? 'disabled' : 'enabled'}`, `    Tx state: ${p.lldpNoTx ? 'INIT' : up ? 'IDLE' : 'INIT'}`, `    Rx state: ${up && !p.lldpNoRx ? 'WAIT FOR FRAME' : 'WAIT PORT OPER'}`, ''];
    if (p.cdpOff) return [];
    return [`${fullIfName(p.name)} is ${p.shutdown ? 'administratively down' : up ? 'up' : 'down'}, line protocol is ${up ? 'up' : 'down'}`, '  Encapsulation ARPA', `  Sending CDP packets every ${d.cdpTimer} seconds`, `  Holdtime is ${d.cdpHold} seconds`];
  }));
}

// ---- 設定パネル: ルーター・スイッチ ----

function renderDisc(device) {
  const N = window.NetLogic;
  const d = device.disc;
  let html = '<h4>隣の機器を見つける(CDP / LLDP)</h4>';
  if (!isOtherMaker(device)) html += `<label class="check-label"><input type="checkbox" id="dc-cdp"${d.cdp ? ' checked' : ''}> CDP を使う(Cisco 専用。cdp run)</label>`;
  html += `<label class="check-label"><input type="checkbox" id="dc-lldp"${d.lldp ? ' checked' : ''}> LLDP を使う(メーカー共通。lldp run)</label>`;
  html += `<label class="check-label"><input type="checkbox" id="dc-other"${isOtherMaker(device) ? ' checked' : ''}> この機器を「他社製」にする(CDP を話さない)</label>`;
  const links = N.discLinks(state.devices, state.connections, device.id, 'lldp');
  if (!links.length) return `${html}<p class="cfg-note">ケーブルをつなぐと、隣の機器がここに出ます。</p>`;
  const cdp = N.discLinks(state.devices, state.connections, device.id, 'cdp');
  const other = isOtherMaker(device);
  html += `<table class="cfg-table disc-table"><tr><th>ポート</th><th>見えている隣</th>${other ? '' : '<th>CDP</th>'}<th>LLDP 送信</th><th>LLDP 受信</th></tr>`;
  links.forEach((l, i) => {
    const by = [cdp[i].seen && 'CDP', l.seen && 'LLDP'].filter(Boolean);
    const box = (key) => `<td><input type="checkbox" class="dc-port" data-port="${l.my.id}" data-key="${key}"${l.my[key] ? '' : ' checked'}></td>`;
    html += `<tr><td>${l.localPort}</td><td${by.length ? '' : ` class="disc-none" title="${escapeHtml(l.why)}"`}>${by.length ? `${escapeHtml(l.name)} ${escapeHtml(l.peerPort)}<br><span>${by.join('・')}</span>` : '見えない'}</td>${other ? '' : box('cdpOff')}${box('lldpNoTx')}${box('lldpNoRx')}</tr>`;
  });
  html += '</table>';
  html += `<div class="bk-btns">${other ? '' : '<button class="add-btn dc-send" data-proto="cdp">CDP を1回送ってみる</button>'}<button class="add-btn dc-send" data-proto="lldp">LLDP を1回送ってみる</button></div>`;
  return html;
}

function bindDisc(device, refresh) {
  const on = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => {
      fn(el.checked);
      refresh();
    });
  };
  ['cdp', 'lldp'].forEach((p) => on(`dc-${p}`, (v) => {
    device.disc[p] = v;
    iosLog(device, `${v ? '' : 'no '}${p} run`);
  }));
  on('dc-other', (v) => {
    if (v) device.maker = 'other';
    else delete device.maker;
    Object.assign(device.disc, { cdp: !v, lldp: v });
    log(v ? `${device.name} を「他社製」にしました。CDP は話さず、LLDP だけを話します(コマンドの形は、この画面では同じです)` : `${device.name} を Cisco の機器に戻しました(CDP は動く、LLDP は止まっている)`);
  });
  document.querySelectorAll('.dc-port').forEach((el) => el.addEventListener('change', () => {
    const p = device.ports.find((x) => x.id === el.dataset.port);
    const { key } = el.dataset;
    if (el.checked) delete p[key];
    else p[key] = true;
    iosLog(device, `interface ${fullIfName(p.name)}`, `${el.checked ? '' : 'no '}${{ cdpOff: 'cdp enable', lldpNoTx: 'lldp transmit', lldpNoRx: 'lldp receive' }[key]}`);
    refresh();
  }));
  bindDiscSend(device);
}

function bindDiscSend(device) {
  document.querySelectorAll('.dc-send').forEach((btn) => btn.addEventListener('click', () => {
    if (!sim.on) log('💡 「シミュレーション」を ON にしてから押すと、隣の機器がどう受け取るかを見られます');
    else simStart([{ type: 'disc', srcId: device.id, proto: btn.dataset.proto }]);
  }));
}

// ---- 設定パネル: PC・サーバー ----

function renderHostDisc(device) {
  let html = '<h4>LLDP(スイッチに自分を知らせる)</h4>';
  html += pathCheck(device, 'lldp', 'LLDP のソフトを動かす');
  if (!device.lldp) return html;
  const list = discList(device, 'lldp');
  html += list.length ? list.map((n) => `<div class="snmp-card"><b>${escapeHtml(n.name)}</b> の ${escapeHtml(lldpPortId(n))} につながっています${n.ip ? ` / 管理用の IP ${n.ip}` : ''}</div>`).join('')
    : '<p class="cfg-note">隣のスイッチは、まだ LLDP で見えていません(スイッチ側にも lldp run が要ります)。</p>';
  return `${html}<div class="bk-btns"><button class="add-btn dc-send" data-proto="lldp">LLDP を1回送ってみる</button></div>`;
}
