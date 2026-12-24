/*
 * snoop-ui.js
 * DHCP スヌーピングの画面まわり: IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)、DHCP の相手が変わったときのお知らせ
 * 判定は snoop.js
 */

function snoopObj(p) {
  p.snoop = Object.assign({ trust: false, rate: null }, p.snoop);
  return p.snoop;
}

// 何も設定が残っていなければ、ポートの snoop ごと消す
function snoopTidy(p) {
  if (p.snoop && !p.snoop.trust && !p.snoop.rate) delete p.snoop;
}

// ---- DHCP の相手が変わったときのお知らせ(refreshDhcp から呼ばれる)----

const dhcpSeen = new WeakMap(); // PC → 前にアドレスをもらった相手

function notifyDhcp() {
  state.devices.filter((d) => isHostDevice(d) || isPhoneDevice(d)).forEach((d) => {
    const info = d.ipMode === 'dhcp' && !d.dhcpReleased && d.dhcpInfo;
    const now = info ? (info.ok ? info.server : '') : null;
    const before = dhcpSeen.get(d);
    dhcpSeen.set(d, now);
    // 初めて見る機器と、DHCP を使っていなかった機器は知らせない
    if (before === undefined || before === null || now === null || before === now) return;
    if (now) log(`📬 ${d.name}: ${now} から ${d.ports[0].ip} をもらいました(ゲートウェイ ${d.gateway || 'なし'})${before ? `。前の相手は ${before}` : ''}`);
    else log(`📭 ${d.name}: DHCP でアドレスをもらえなくなりました — ${info.message || ''}`);
  });
}

// ---- IOS: コマンドの木 ----

// スイッチのグローバル設定: (no) ip dhcp snooping ...
function iosSnoopConfigKey(no) {
  return {
    h: no ? 'DHCP スヌーピングをやめる' : 'DHCP スヌーピング(偽の DHCP サーバーを使わせない)を動かす',
    run: (c) => cfgSnoop(c, !no),
    k: {
      vlan: { h: no ? '対象から VLAN を外す' : '対象の VLAN(これも無いと動かない)', arg: '<VLAN 例: 1 / 10,20-30>', run: (c) => cfgSnoopVlan(c, !no) },
      information: {
        h: 'オプション82',
        k: {
          option: {
            h: no ? 'オプション82を付けない' : 'オプション82(どのポートから来たかの印)を付ける(既定)',
            run: (c) => cfgSnoopFlag(c, 'option82', !no),
            k: { 'allow-untrusted': { h: no ? '信頼しないポートに届いたオプション82付きは捨てる(既定)' : '信頼しないポートに届いた、オプション82付きも通す', run: (c) => cfgSnoopFlag(c, 'allowUntrusted', !no) } },
          },
        },
      },
    },
  };
}

// スイッチのポート: (no) ip dhcp snooping trust | limit rate
function iosSnoopIfKey(no) {
  return {
    h: 'DHCP スヌーピング',
    k: {
      trust: { h: no ? '信頼ポートをやめる(既定)' : '信頼ポートにする(正しい DHCP サーバーの側)', run: (c) => ifSnoopTrust(c, !no) },
      limit: { h: 'DHCP の数の制限', k: { rate: { h: no ? '制限をやめる' : '1秒に受け取る DHCP の数', arg: no ? '[数]' : '<1-2048>', run: (c) => ifSnoopRate(c, no) } } },
    },
  };
}

// ルーター・L3 スイッチ: オプション82付きの Discover を受け取るか
function iosRelayInfoKey(no, inIf) {
  return {
    h: 'DHCP リレーの設定',
    k: {
      information: {
        h: 'オプション82の扱い',
        k: inIf
          ? { trusted: { h: no ? 'オプション82付きで giaddr が 0 なら捨てる(既定)' : 'オプション82付きの Discover も、このインターフェースで受け取る', run: (c) => ifRelayTrusted(c, !no) } }
          : { 'trust-all': { h: no ? 'オプション82付きで giaddr が 0 なら捨てる(既定)' : 'オプション82付きの Discover も、全部のインターフェースで受け取る', run: (c) => cfgRelayTrustAll(c, !no) } },
      },
    },
  };
}

function iosSnoopShowKey() {
  return {
    h: 'DHCP スヌーピングの状態',
    run: showSnoop,
    k: { binding: { h: 'バインディング表(だれに何番を配ったか)', run: showSnoopBinding } },
  };
}

// node(ip のキー)に dhcp の枝を足す。すでに dhcp があれば中に混ぜる
function iosAddDhcpKey(k, key, node) {
  if (!k.ip) k.ip = { h: 'IPの設定', k: {} };
  if (!k.ip.k.dhcp) k.ip.k.dhcp = { h: 'DHCP', k: {} };
  k.ip.k.dhcp.k[key] = node;
}

// ---- IOS: 設定 ----

async function cfgSnoop(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  const s = c.device.snoop;
  s.enabled = on;
  iosApplied();
  if (on && !window.NetLogic.snoopVlans(c.device).length) log(`💡 ${c.device.name}: まだ対象の VLAN がありません。ip dhcp snooping vlan 1 のように、VLAN も指定すると動き始めます`);
  else if (on) snoopTrustTip(c.device);
  return undefined;
}

// 信頼ポートが1つも無いと、だれもアドレスをもらえない
function snoopTrustTip(device) {
  const N = window.NetLogic;
  if (!device.snoop.enabled || !N.snoopVlans(device).length || device.ports.some((p) => N.snoopTrusted(device, p))) return;
  log(`💡 ${device.name}: 信頼ポートが1つもありません。正しい DHCP サーバーの側のポートに ip dhcp snooping trust を入れないと、PC はアドレスをもらえません`);
}

async function cfgSnoopVlan(c, on) {
  const N = window.NetLogic;
  const text = c.rest.join('');
  if (!text) return iosOut(c.device, '% Incomplete command.');
  const set = N.parseVlanList(text);
  if (!set || set === 'all') return iosBad(c, 0);
  const now = new Set(N.snoopVlans(c.device));
  set.forEach((v) => (on ? now.add(v) : now.delete(v)));
  c.device.snoop.vlans = N.vlanRangeText([...now]);
  iosApplied();
  if (on && !c.device.snoop.enabled) log(`💡 ${c.device.name}: 全体の ip dhcp snooping がまだ無いので、VLAN を指定しただけでは動きません`);
  else if (on) snoopTrustTip(c.device);
  return undefined;
}

async function cfgSnoopFlag(c, key, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.snoop[key] = on;
  iosApplied();
  return undefined;
}

async function ifSnoopTrust(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  iosCurPorts(c).forEach((p) => {
    snoopObj(p).trust = on;
    snoopTidy(p);
  });
  iosApplied();
  return undefined;
}

async function ifSnoopRate(c, no) {
  const n = Number(c.rest[0]);
  if (!no) {
    if (c.rest[0] === undefined) return iosOut(c.device, '% Incomplete command.');
    if (!Number.isInteger(n) || n < 1 || n > 2048) return iosBad(c, 0);
    if (c.rest.length > 1) return iosBad(c, 1);
  }
  iosCurPorts(c).forEach((p) => {
    snoopObj(p).rate = no ? null : n;
    snoopTidy(p);
  });
  iosApplied();
  if (!no) log('💡 実機では、この数を超えるとポートが err-disabled で止まります。このシミュレーターでは設定が残るだけで、数は数えません');
  return undefined;
}

async function cfgRelayTrustAll(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.dhcp.relayTrustAll = on;
  iosApplied();
  return undefined;
}

async function ifRelayTrusted(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  iosCurL3(c).forEach((x) => {
    if (on) x.relayTrusted = true;
    else delete x.relayTrusted;
  });
  iosApplied();
  return undefined;
}

// ---- IOS: running-config ----

function iosSnoopGlobalLines(device) {
  const N = window.NetLogic;
  const s = device.snoop;
  const L = [];
  const vlans = N.vlanRangeText(N.snoopVlans(device));
  if (vlans) L.push(`ip dhcp snooping vlan ${vlans}`);
  if (s.allowUntrusted) L.push('ip dhcp snooping information option allow-untrusted');
  if (!s.option82) L.push('no ip dhcp snooping information option');
  if (s.enabled) L.push('ip dhcp snooping');
  if (L.length) L.push('!');
  return L;
}

function iosSnoopPortLines(p) {
  if (!p.snoop) return [];
  return [...(p.snoop.rate ? [` ip dhcp snooping limit rate ${p.snoop.rate}`] : []), ...(p.snoop.trust ? [' ip dhcp snooping trust'] : [])];
}

// ---- IOS: show ----

async function showSnoop(c) {
  if (c.rest.length) return iosBad(c, 0);
  const N = window.NetLogic;
  const d = c.device;
  const s = d.snoop;
  const vlans = N.snoopVlans(d);
  const live = s.enabled ? vlans.filter((v) => N.switchHasVlan(d, v)) : [];
  const ports = d.ports.concat(d.portChannels || []).filter((p) => p.snoop && (p.snoop.trust || p.snoop.rate));
  await iosOut(
    d,
    `Switch DHCP snooping is ${s.enabled ? 'enabled' : 'disabled'}`,
    'DHCP snooping is configured on following VLANs:',
    N.vlanRangeText(vlans) || 'none',
    'DHCP snooping is operational on following VLANs:',
    N.vlanRangeText(live) || 'none',
    `Insertion of option 82 is ${s.option82 ? 'enabled' : 'disabled'}`,
    '   circuit-id default format: vlan-mod-port',
    `Option 82 on untrusted port is ${s.allowUntrusted ? 'allowed' : 'not allowed'}`,
    'Verification of hwaddr field is enabled',
    'Verification of giaddr field is enabled',
    'DHCP snooping trust/rate is configured on the following Interfaces:',
    '',
    'Interface                  Trusted    Allow option    Rate limit (pps)',
    '-----------------------    -------    ------------    ----------------',
    ...ports.map((p) => `${fullIfName(p.name).padEnd(27)}${(p.snoop.trust ? 'yes' : 'no').padEnd(11)}${(p.snoop.trust || s.allowUntrusted ? 'yes' : 'no').padEnd(16)}${p.snoop.rate || 'unlimited'}`),
  );
  if (s.enabled && !vlans.length) log(`💡 ${d.name}: ip dhcp snooping vlan <番号> が無いので、まだどの VLAN でも動いていません`);
  else if (!s.enabled && vlans.length) log(`💡 ${d.name}: VLAN は指定してありますが、全体の ip dhcp snooping が無いので動いていません`);
  else snoopTrustTip(d);
  return undefined;
}

async function showSnoopBinding(c) {
  if (c.rest.length) return iosBad(c, 0);
  refreshDhcp();
  const rows = window.NetLogic.snoopBindings(state.devices, state.connections, c.device.id);
  await iosOut(
    c.device,
    'MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface',
    '------------------  ---------------  ----------  -------------  ----  --------------------',
    ...rows.map((r) => `${r.mac.toUpperCase().padEnd(20)}${r.ip.padEnd(17)}${'86400'.padEnd(12)}${'dhcp-snooping'.padEnd(15)}${String(r.vlan).padEnd(6)}${fullIfName(r.ifName)}`),
    `Total number of bindings: ${rows.length}`,
  );
  return undefined;
}

// ---- 設定パネル ----

function renderSnoop(device) {
  const N = window.NetLogic;
  const s = device.snoop;
  let html = '<h4>DHCP スヌーピング</h4>';
  html += '<p class="cfg-note">偽の DHCP サーバーを使わせない機能。正しいサーバーの側だけを「信頼ポート」にする。</p>';
  html += `<label class="check-label"><input type="checkbox" id="snoop-on"${s.enabled ? ' checked' : ''}> 動かす(ip dhcp snooping)</label>`;
  const ports = device.ports.filter((p) => !p.routed);
  const trusted = ports.filter((p) => N.snoopTrusted(device, p));
  if (!s.enabled && !s.vlans && !trusted.length) return html;

  html += `<label>対象の VLAN<input id="snoop-vlans" value="${escapeHtml(s.vlans)}" placeholder="例: 1 / 10,20-30"></label>`;
  const live = s.enabled && N.snoopVlans(device).length > 0;
  if (s.enabled && !live) html += '<p class="port-status warn">⚠ 対象の VLAN が空なので、まだ動いていません</p>';
  if (!s.enabled) html += '<p class="port-status warn">⚠ 全体が OFF なので、下の設定があっても動いていません</p>';
  if (live && !trusted.length) html += '<p class="port-status warn">⚠ 信頼ポートが1つもないので、PC はアドレスをもらえません</p>';
  html += '<div class="snoop-ports"><span>信頼ポート</span>';
  ports.forEach((p) => {
    html += `<label class="check-label"><input type="checkbox" class="snoop-trust-box" data-port="${p.id}"${N.snoopTrusted(device, p) ? ' checked' : ''}> ${p.name}</label>`;
  });
  html += '</div>';
  html += `<label class="check-label"><input type="checkbox" id="snoop-82"${s.option82 ? ' checked' : ''}> オプション82を付ける(既定。ルーターが DHCP サーバーのときは、外さないと捨てられる)</label>`;
  html += `<label class="check-label"><input type="checkbox" id="snoop-allow"${s.allowUntrusted ? ' checked' : ''}> 信頼しないポートに届いた、オプション82付きも通す(allow-untrusted)</label>`;
  if (live) {
    const rows = N.snoopBindings(state.devices, state.connections, device.id);
    html += rows.length
      ? `<table class="cfg-table"><thead><tr><th>配られた IP</th><th>機器</th><th>VLAN</th><th>ポート</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${escapeHtml(r.ip)}</td><td>${escapeHtml(r.host)}</td><td>${r.vlan}</td><td>${escapeHtml(r.ifName)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="cfg-note">バインディング表は空です(DHCP でアドレスをもらった PC がまだいない)</p>';
  }
  return html;
}

function bindSnoop(device, refresh) {
  const N = window.NetLogic;
  const s = device.snoop;
  const $ = (id) => document.getElementById(id);
  $('snoop-on').addEventListener('change', (e) => {
    s.enabled = e.target.checked;
    const cmds = [`${s.enabled ? '' : 'no '}ip dhcp snooping`];
    // VLAN がまだ空なら、この機器にある VLAN を全部入れておく
    if (s.enabled && !N.snoopVlans(device).length) {
      s.vlans = N.vlanRangeText(device.vlans.map((v) => v.id));
      cmds.unshift(`ip dhcp snooping vlan ${s.vlans}`);
    }
    iosLog(device, ...cmds);
    refresh();
  });
  if (!$('snoop-vlans')) return;
  $('snoop-vlans').addEventListener('change', (e) => {
    const text = e.target.value.trim();
    const set = text ? N.parseVlanList(text) : new Set();
    if (!set || set === 'all') {
      e.target.classList.add('invalid');
      log('⚠ VLAN は 1〜4094 の番号で入力してください(例: 1 / 10,20-30)');
      return;
    }
    const before = N.snoopVlans(device);
    s.vlans = N.vlanRangeText([...set]);
    const gone = before.filter((v) => !set.has(v));
    iosLog(device, ...(gone.length ? [`no ip dhcp snooping vlan ${N.vlanRangeText(gone)}`] : []), ...(s.vlans ? [`ip dhcp snooping vlan ${s.vlans}`] : []));
    refresh();
  });
  const flag = (id, key, cmd) => $(id).addEventListener('change', (e) => {
    s[key] = e.target.checked;
    iosLog(device, `${s[key] ? '' : 'no '}ip dhcp snooping information option${cmd}`);
    refresh();
  });
  flag('snoop-82', 'option82', '');
  flag('snoop-allow', 'allowUntrusted', ' allow-untrusted');
  configContentEl.querySelectorAll('.snoop-trust-box').forEach((el) => el.addEventListener('change', () => {
    const port = device.ports.find((p) => p.id === el.dataset.port);
    // EtherChannel のメンバーは、Port-channel と全メンバーに同じ設定を入れる
    const po = port.channel && device.portChannels.find((x) => x.id === port.channel.group);
    const list = po ? [po, ...device.ports.filter((p) => p.channel && p.channel.group === po.id)] : [port];
    list.forEach((p) => {
      snoopObj(p).trust = el.checked;
      snoopTidy(p);
    });
    iosLog(device, `interface ${po ? po.name : port.name}`, `${el.checked ? '' : 'no '}ip dhcp snooping trust`);
    refresh();
  }));
}
