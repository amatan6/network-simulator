/*
 * ipsg-ui.js
 * IP ソースガードの画面まわり: IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)、捨てたときのお知らせ
 * 判定は ipsg.js
 */

// ---- お知らせ(refreshDhcp から呼ばれる)----

const ipsgSeen = new WeakMap(); // スイッチ → 捨てていることを知らせた組

function notifyIpsg() {
  const denied = window.NetLogic.ipsgDenied(state.devices, state.connections);
  state.devices.filter((d) => d.type === 'switch').forEach((sw) => {
    const rows = denied.filter((r) => r.sw === sw);
    const key = (r) => `${r.port.id}|${r.vlan}|${r.ip}|${r.name}`;
    const before = ipsgSeen.get(sw);
    ipsgSeen.set(sw, new Set(rows.map(key)));
    if (!before) return; // 初めて見る機器は知らせない
    rows.filter((r) => !before.has(key(r))).forEach((r) => log(`🛑 ${r.name}: ${r.why}。実機のスイッチは、捨てても何も表示しません`));
  });
}

// ---- IOS: コマンドの木 ----

function iosAddIpKey(k, key, node) {
  if (!k.ip) k.ip = { h: 'IPの設定', k: {} };
  k.ip.k[key] = node;
}

// スイッチのグローバル設定: (no) ip source binding
function iosIpsgConfigKeys(k) {
  const node = (no) => ({
    h: 'IP ソースガードの表',
    k: { binding: { h: no ? '手書きの組を消す' : '固定 IP の機器の組(MAC・VLAN・IP・ポート)を手書きする', arg: '<H.H.H> vlan <VLAN> <IP> interface <ポート>', run: (c) => cfgIpBinding(c, no) } },
  });
  iosAddIpKey(k, 'source', node(false));
  iosAddIpKey(k.no.k, 'source', node(true));
}

// スイッチのポート: (no) ip verify source [port-security]
function iosIpsgIfKeys(k, guard) {
  const node = (no) => {
    const mac = { h: 'MAC アドレスも見る(ポートセキュリティも必要)', run: (c) => ifIpsg(c, !no, true) };
    return {
      h: 'IP ソースガード',
      k: {
        source: {
          h: no ? 'IP ソースガードをやめる' : 'IP ソースガード(表に無い送信元 IP を捨てる)を動かす',
          run: (c) => ifIpsg(c, !no, false),
          k: { 'port-security': mac, 'mac-check': { ...mac, h: 'MAC アドレスも見る(新しい機種での書き方)' } },
        },
      },
    };
  };
  [[k, node(false)], [k.no.k, node(true)]].forEach(([at, n]) => {
    if (guard) guard(n);
    iosAddIpKey(at, 'verify', n);
  });
}

function iosIpsgShowKeys(k) {
  iosAddIpKey(k, 'verify', { h: 'IP ソースガード', k: { source: { h: 'ポートごとの状態と、通す IP', arg: '[interface <ポート>]', run: showIpsg } } });
  iosAddIpKey(k, 'source', { h: 'IP ソースガードの表', k: { binding: { h: 'DHCP で配った組と、手書きの組', run: showIpBinding } } });
}

// ---- IOS: 設定 ----

async function ifIpsg(c, on, mac) {
  if (c.rest.length) return iosBad(c, 0);
  const N = window.NetLogic;
  const ports = iosCurPorts(c);
  if (c.st.po != null || ports.some((p) => p.channel)) {
    return iosOut(c.device, '% EtherChannel(Port-channel とメンバーのポート)では、IP ソースガードは使えません');
  }
  ports.forEach((p) => {
    if (on) p.ipsg = { mac };
    else delete p.ipsg;
  });
  iosApplied();
  if (!on) return undefined;
  if (mac && ports.some((p) => !N.ipsgByMac(p))) log(`💡 ${c.device.name}: MAC も見るには、このポートで switchport port-security も動かします。それまでは IP だけを見ます`);
  ipsgTip(c.device);
  return undefined;
}

// 設定したのに働いていないポートの手がかり
function ipsgTip(device) {
  const rows = window.NetLogic.ipsgRows(state.devices, device);
  const names = (mode) => rows.filter((r) => r.mode === mode).map((r) => r.port.name).join('・');
  const trust = names('inactive-trust-port');
  const off = names('inactive-no-snooping-vlan');
  if (trust) log(`💡 ${device.name}: ${trust} は DHCP スヌーピングの信頼ポートなので、IP ソースガードは働きません`);
  if (off) log(`💡 ${device.name}: ${off} の VLAN で DHCP スヌーピングが動いていないので、IP ソースガードも働きません(ip dhcp snooping と ip dhcp snooping vlan の両方が要る)`);
}

async function cfgIpBinding(c, no) {
  const N = window.NetLogic;
  const [macText, vlanWord, vlanText, ip, ifWord, ...ifName] = c.rest;
  const is = (w, full) => full.startsWith(w.toLowerCase());
  const mac = parseCiscoMac(macText);
  const vlan = Number(vlanText);
  // 左から順に見て、最初におかしい所を指す
  const checks = [
    [macText, mac],
    [vlanWord, vlanWord && is(vlanWord, 'vlan')],
    [vlanText, /^\d+$/.test(vlanText || '') && vlan >= 1 && vlan <= 4094],
    [ip, N.isValidIp(ip)],
    [ifWord, ifWord && is(ifWord, 'interface')],
  ];
  for (let i = 0; i < checks.length; i++) {
    if (checks[i][0] === undefined) return iosOut(c.device, '% Incomplete command.');
    if (!checks[i][1]) return iosBad(c, i);
  }
  if (!ifName.length) return iosOut(c.device, '% Incomplete command.');
  const t = parseIfToken(c.device, ifName.join(''));
  if (!t || t.sub !== null) return iosBad(c, 5);
  const { device } = c;
  const same = (b) => b.mac === mac && b.vlan === vlan;
  if (no) {
    const at = device.ipBindings.findIndex((b) => same(b) && b.ip === ip && b.port === t.port.id);
    if (at < 0) return iosOut(device, '% その組は、表にありません(show ip source binding で確認)');
    device.ipBindings.splice(at, 1);
  } else {
    // 同じ MAC・VLAN の組は1つだけ。打ち直すと置きかわる
    device.ipBindings = device.ipBindings.filter((b) => !same(b));
    device.ipBindings.push({ mac, vlan, ip, port: t.port.id });
  }
  iosApplied();
  if (!no && !t.port.ipsg) log(`💡 ${device.name}: ${t.port.name} には、まだ ip verify source が入っていません。表に書いただけでは、何も止めません`);
  return undefined;
}

// ---- IOS: running-config ----

function ipBindingText(device, b) {
  const port = device.ports.find((p) => p.id === b.port);
  return `ip source binding ${ciscoMac(b.mac)} vlan ${b.vlan} ${b.ip} interface ${port ? port.name : '?'}`;
}

function iosIpsgGlobalLines(device) {
  return device.ipBindings.length ? [...device.ipBindings.map((b) => ipBindingText(device, b)), '!'] : [];
}

function iosIpsgPortLines(p) {
  return p.ipsg ? [` ip verify source${p.ipsg.mac ? ' port-security' : ''}`] : [];
}

// ---- IOS: show ----

async function showIpsg(c) {
  const d = c.device;
  let only = null;
  if (c.rest.length) {
    if (!'interface'.startsWith(c.rest[0].toLowerCase())) return iosBad(c, 0);
    if (c.rest.length < 2) return iosOut(d, '% Incomplete command.');
    const t = parseIfToken(d, c.rest.slice(1).join(''));
    if (!t) return iosBad(c, 1);
    only = t.port;
  }
  refreshDhcp();
  const rows = window.NetLogic.ipsgRows(state.devices, d).filter((r) => !only || r.port === only);
  await iosOut(
    d,
    'Interface  Filter-type  Filter-mode                IP-address       Mac-address        Vlan',
    '---------  -----------  -------------------------  ---------------  -----------------  ----',
    ...rows.map((r) => `${r.port.name.padEnd(11)}${r.type.padEnd(13)}${r.mode.padEnd(27)}${r.ip.padEnd(17)}${r.mac.toUpperCase().replace(/^(DENY|PERMIT)-ALL$/, (x) => x.toLowerCase()).padEnd(19)}${r.vlan}`.trimEnd()),
  );
  if (!rows.length) log(`💡 ${d.name}: IP ソースガードは、まだ${only ? `この` : 'どの'}ポートでも動いていません。PC をつなぐポートで ip verify source を打つと動き始めます`);
  else ipsgTip(d);
  return undefined;
}

async function showIpBinding(c) {
  if (c.rest.length) return iosBad(c, 0);
  refreshDhcp();
  const rows = window.NetLogic.ipsgTable(state.devices, c.device);
  await iosOut(
    c.device,
    'MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface',
    '------------------  ---------------  ----------  -------------  ----  --------------------',
    ...rows.map((r) => `${r.mac.toUpperCase().padEnd(20)}${r.ip.padEnd(17)}${(r.type === 'static' ? 'infinite' : '86400').padEnd(12)}${r.type.padEnd(15)}${String(r.vlan).padEnd(6)}${fullIfName(r.port.name)}`),
    `Total number of bindings: ${rows.length}`,
  );
  return undefined;
}

// ---- 設定パネル ----

function renderIpsg(device) {
  const N = window.NetLogic;
  const ports = device.ports.filter((p) => !p.routed && !p.channel);
  const on = ports.filter((p) => p.ipsg);
  let html = '<h4>IP ソースガード</h4>';
  html += '<p class="cfg-note">勝手な IP を付けた機器の通信を、入口で捨てる機能。DHCP スヌーピングの表と見くらべるので、先にそちらを動かす。</p>';
  html += '<div class="snoop-ports"><span>検査するポート(PC などをつなぐ側)</span>';
  ports.forEach((p) => {
    html += `<label class="check-label"><input type="checkbox" class="ipsg-box" data-port="${p.id}"${p.ipsg ? ' checked' : ''}> ${p.name}</label>`;
  });
  html += '</div>';
  if (!on.length && !device.ipBindings.length) return html;

  const rows = N.ipsgRows(state.devices, device);
  const names = (mode) => rows.filter((r) => r.mode === mode).map((r) => r.port.name).join('・');
  if (names('inactive-no-snooping-vlan')) html += `<p class="port-status warn">⚠ ${names('inactive-no-snooping-vlan')} の VLAN で DHCP スヌーピングが動いていないので、まだ働いていません</p>`;
  if (names('inactive-trust-port')) html += `<p class="port-status warn">⚠ ${names('inactive-trust-port')} は信頼ポートなので、働きません</p>`;

  const live = rows.filter((r) => r.mode === 'active');
  if (live.length) html += `<table class="cfg-table"><thead><tr><th>ポート</th><th>通す IP</th><th>VLAN</th></tr></thead><tbody>${live.map((r) => `<tr><td>${r.port.name}</td><td>${r.ip === 'deny-all' ? 'なし(全部捨てる)' : escapeHtml(r.ip)}</td><td>${r.vlan}</td></tr>`).join('')}</tbody></table>`;

  html += '<p class="cfg-note"><b>固定 IP の機器(手書きの組)</b>: DHCP の表に載らないので、IP・MAC・ポートの組を書いておく。</p>';
  if (device.ipBindings.length) {
    html += `<table class="cfg-table"><thead><tr><th>IP / MAC</th><th>VLAN</th><th>ポート</th><th></th></tr></thead><tbody>${device.ipBindings.map((b, i) => {
      const port = device.ports.find((p) => p.id === b.port);
      return `<tr><td>${escapeHtml(b.ip)}<br>${escapeHtml(b.mac)}</td><td>${b.vlan}</td><td>${port ? port.name : '?'}</td><td><button class="row-delete ipsg-del" data-at="${i}" title="消す">×</button></td></tr>`;
    }).join('')}</tbody></table>`;
  }
  const denied = N.ipsgDenied(state.devices, state.connections).filter((r) => r.sw === device);
  const hosts = ipsgFixedHosts(device).sort((a, b) => denied.some((r) => r.name === b.host.name) - denied.some((r) => r.name === a.host.name));
  if (hosts.length) html += `<div class="inline-add"><select id="ipsg-host">${hosts.map((h) => `<option value="${escapeHtml(h.host.id)}">${escapeHtml(`${h.host.name}(${h.host.ports[0].ip}、${h.port.name})`)}</option>`).join('')}</select><button id="ipsg-add" class="add-btn">+ 許可</button></div>`;
  if (on.length) {
    html += denied.length
      ? `<table class="cfg-table"><thead><tr><th>捨てている IP</th><th>機器</th><th>ポート</th></tr></thead><tbody>${denied.map((r) => `<tr><td>${escapeHtml(r.ip)}</td><td>${escapeHtml(r.name)}</td><td>${r.port.name}</td></tr>`).join('')}</tbody></table>`
      : '<p class="cfg-note">今、捨てている機器はありません(直接つながっている機器の分)</p>';
  }
  return html;
}

// このスイッチに直接つながっている、固定 IP の PC・サーバー
function ipsgFixedHosts(device) {
  const list = [];
  state.connections.forEach((c) => {
    [[c.fromDevice, c.fromPort, c.toDevice], [c.toDevice, c.toPort, c.fromDevice]].forEach(([sw, portId, other]) => {
      const host = sw === device.id && state.devices.find((d) => d.id === other);
      const port = device.ports.find((p) => p.id === portId);
      if (host && port && !port.routed && isHostDevice(host) && host.ipMode !== 'dhcp' && window.NetLogic.isValidIp(host.ports[0].ip)) list.push({ host, port });
    });
  });
  return list;
}

function bindIpsg(device, refresh) {
  const N = window.NetLogic;
  configContentEl.querySelectorAll('.ipsg-box').forEach((el) => el.addEventListener('change', () => {
    const port = device.ports.find((p) => p.id === el.dataset.port);
    if (el.checked) port.ipsg = { mac: false };
    else delete port.ipsg;
    iosLog(device, `interface ${port.name}`, `${el.checked ? '' : 'no '}ip verify source`);
    refresh();
  }));
  configContentEl.querySelectorAll('.ipsg-del').forEach((el) => el.addEventListener('click', () => {
    const [gone] = device.ipBindings.splice(Number(el.dataset.at), 1);
    iosLog(device, `no ${ipBindingText(device, gone)}`);
    refresh();
  }));
  const add = document.getElementById('ipsg-add');
  if (add) add.addEventListener('click', () => {
    const { host, port } = ipsgFixedHosts(device).find((h) => h.host.id === document.getElementById('ipsg-host').value);
    const b = { mac: host.mac, vlan: N.accessVlanOf(port), ip: host.ports[0].ip, port: port.id };
    device.ipBindings = device.ipBindings.filter((x) => x.mac !== b.mac || x.vlan !== b.vlan);
    device.ipBindings.push(b);
    iosLog(device, ipBindingText(device, b));
    refresh();
  });
}
