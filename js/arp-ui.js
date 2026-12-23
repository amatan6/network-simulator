/*
 * arp-ui.js
 * ARP の検査(DAI)と、ARP のなりすましの画面まわり: IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)、捨てたときのお知らせ
 * 判定は arp.js
 */

function daiObj(p) {
  p.dai = Object.assign({ trust: false, rate: null }, p.dai);
  return p.dai;
}

// 何も設定が残っていなければ、ポートの dai ごと消す
function daiTidy(p) {
  if (p.dai && !p.dai.trust && p.dai.rate === null) delete p.dai;
}

// ---- お知らせ(refreshDhcp から呼ばれる)----

const daiSeen = new WeakMap(); // スイッチ → 捨てていることを知らせた ARP
const poisonSeen = new WeakMap(); // PC → 前にゲートウェイの MAC を書き換えていた機器の名前

function notifyArp() {
  const N = window.NetLogic;
  const denied = N.daiDenied(state.devices, state.connections);
  state.devices.filter((d) => d.type === 'switch').forEach((sw) => {
    const rows = denied.filter((r) => r.sw === sw);
    const key = (r) => `${r.port.id}|${r.vlan}|${r.arp.ip}|${r.arp.mac}`;
    const before = daiSeen.get(sw);
    daiSeen.set(sw, new Set(rows.map(key)));
    if (!before) return; // 初めて見る機器は知らせない
    rows.filter((r) => !before.has(key(r))).forEach((r) => {
      getConsole(sw).lines.push(`%SW_DAI-4-${r.by === 'acl' ? 'ACL_DENY' : 'DHCP_SNOOPING_DENY'}: 1 Invalid ARPs (Req) on ${r.port.name}, vlan ${r.vlan}.([${ciscoMac(r.arp.mac)}/${r.arp.ip}/0000.0000.0000/${r.arp.ip}])`);
      log(`🛑 ${r.why}`);
    });
  });
  const poisoned = new Map(N.arpPoisoned(state.devices, state.connections).map((r) => [r.host, r.by]));
  state.devices.filter((d) => isHostDevice(d)).forEach((d) => {
    const by = poisoned.get(d);
    const now = by ? by.name : '';
    const before = poisonSeen.get(d);
    poisonSeen.set(d, now);
    if (before === undefined || before === now) return;
    if (now) log(`🎭 ${d.name}: ゲートウェイ ${d.gateway} の MAC が、${now} のもの(${by.mac})に書き換えられました。arp -a で見られます`);
    else if (d.gateway) log(`✅ ${d.name}: ゲートウェイ ${d.gateway} の MAC の書き換えがなくなりました`);
  });
}

// ---- IOS: コマンドの木 ----

// ip の下に arp の枝を足す。すでに arp があれば(L3 の show ip arp)中に混ぜる
function iosAddArpKey(k, key, node) {
  if (!k.ip) k.ip = { h: 'IPの設定', k: {} };
  if (!k.ip.k.arp) k.ip.k.arp = { h: 'ARP', k: {} };
  if (!k.ip.k.arp.k) k.ip.k.arp.k = {};
  k.ip.k.arp.k[key] = node;
}

// スイッチのグローバル設定: (no) ip arp inspection ... / (no) arp access-list
function iosDaiConfigKeys(k) {
  const node = (no) => ({
    h: 'ARP の検査(DAI。なりすましの ARP を捨てる)',
    k: {
      vlan: { h: no ? '検査をやめる VLAN' : '検査する VLAN', arg: '<VLAN 例: 1 / 10,20-30>', run: (c) => cfgDaiVlan(c, !no) },
      validate: { h: no ? '追加の確認をやめる' : '追加の確認(打つたびに、前の指定と入れ替わる)', arg: 'src-mac | dst-mac | ip', run: (c) => cfgDaiValidate(c, !no) },
      filter: { h: no ? 'ARP ACL を外す' : '固定 IP の機器を ARP ACL で許可する', arg: '<ARP ACL 名> vlan <VLAN> [static]', run: (c) => cfgDaiFilter(c, !no) },
    },
  });
  iosAddArpKey(k, 'inspection', node(false));
  iosAddArpKey(k.no.k, 'inspection', node(true));
  k.arp = { h: 'ARP の設定', k: { 'access-list': { h: 'ARP ACL(IP と MAC の組)を作る/設定する', arg: '<名前>', run: cfgArpAcl } } };
  k.no.k.arp = { h: 'ARP の設定を消す', k: { 'access-list': { h: 'ARP ACL を消す', arg: '<名前>', run: cfgNoArpAcl } } };
}

// スイッチのポート: (no) ip arp inspection trust | limit rate
function iosDaiIfKeys(k, guard) {
  const node = (no) => ({
    h: 'ARP の検査(DAI)',
    k: {
      trust: { h: no ? '信頼ポートをやめる(既定)' : '信頼ポートにする(検査しない。ルーターやほかのスイッチの側)', run: (c) => ifDaiTrust(c, !no) },
      limit: { h: 'ARP の数の制限', k: { rate: { h: no ? '既定(1秒に15個)に戻す' : '1秒に受け取る ARP の数(既定は15)', arg: no ? '[数]' : '<0-2048>', run: (c) => ifDaiRate(c, no) } } },
    },
  });
  [[k, node(false)], [k.no.k, node(true)]].forEach(([at, n]) => {
    if (guard) guard(n);
    iosAddArpKey(at, 'inspection', n);
  });
}

function iosArpAclTree() {
  const what = 'ip host <IP> | <IP> <ワイルドカード> | any   mac host <H.H.H> | any';
  return {
    k: {
      permit: { h: '通す組', arg: what, run: (c) => arpAclLine(c, 'permit') },
      deny: { h: '捨てる組', arg: what, run: (c) => arpAclLine(c, 'deny') },
      no: { h: '行を消す', k: { permit: { h: '通す組を消す', arg: what, run: (c) => arpAclLine(c, 'permit', true) }, deny: { h: '捨てる組を消す', arg: what, run: (c) => arpAclLine(c, 'deny', true) } } },
      ...iosCommonConfigKeys(),
    },
  };
}

function iosDaiShowKeys(k) {
  // L2 スイッチにも、管理用 IP(interface vlan)の ARP テーブルがある
  if (!k.arp) k.arp = { h: 'ARPテーブル', run: showArp };
  if (!k.ip.k.arp) k.ip.k.arp = { h: 'ARPテーブル', run: showArp };
  iosAddArpKey(k, 'inspection', {
    h: 'ARP の検査(DAI)の状態',
    run: (c) => showDai(c, 'all'),
    k: {
      vlan: { h: 'VLAN ごとの設定', arg: '<VLAN>', run: (c) => showDai(c, 'vlan') },
      interfaces: { h: 'ポートの信頼と数の制限', arg: '[インターフェース名]', run: showDaiIfs },
      statistics: { h: '通した数・捨てた数', run: (c) => showDai(c, 'stats') },
    },
  });
  k.arp.k = { ...(k.arp.k || {}), 'access-list': { h: 'ARP ACL の一覧', arg: '[名前]', run: showArpAcl } };
}

function iosDaiExecKeys(k) {
  if (!k.clear.k.ip) k.clear.k.ip = { h: 'IP', k: {} };
  k.clear.k.ip.k.arp = { h: 'ARP', k: { inspection: { h: 'ARP の検査', k: { statistics: { h: '通した数・捨てた数を0にする', run: clearDai } } } } };
}

// ---- IOS: 設定 ----

// 検査を始めたのに、信頼ポートも表も無いときの手がかり
function daiTip(device) {
  const N = window.NetLogic;
  const vlans = N.daiVlans(device);
  if (!vlans.length) return;
  if (!device.ports.some((p) => N.daiTrusted(device, p))) log(`💡 ${device.name}: 信頼ポートが1つもありません。ルーターやほかのスイッチの側のポートに ip arp inspection trust を入れないと、ゲートウェイの ARP も捨てられます`);
  const off = vlans.filter((v) => N.switchHasVlan(device, v) && !N.snoopOn(device, v));
  if (off.length) log(`💡 ${device.name}: VLAN ${N.vlanRangeText(off)} で DHCP スヌーピングが動いていないので、見くらべるバインディング表が空です。DHCP の PC の ARP も捨てられます`);
}

function daiVlanArg(c, words, at) {
  const N = window.NetLogic;
  const text = words.join('');
  if (!text) return { stop: iosOut(c.device, '% Incomplete command.') };
  const set = N.parseVlanList(text);
  if (!set || set === 'all') return { stop: iosBad(c, at) };
  return { list: [...set] };
}

async function cfgDaiVlan(c, on) {
  const N = window.NetLogic;
  const r = daiVlanArg(c, c.rest, 0);
  if (r.stop) return r.stop;
  const now = new Set(N.daiVlans(c.device));
  r.list.forEach((v) => (on ? now.add(v) : now.delete(v)));
  c.device.dai.vlans = N.vlanRangeText([...now]);
  iosApplied();
  if (on) daiTip(c.device);
  return undefined;
}

async function cfgDaiValidate(c, on) {
  const all = window.NetLogic.DAI_VALIDATE;
  const got = [];
  for (let i = 0; i < c.rest.length; i++) {
    const m = all.filter((x) => x.startsWith(c.rest[i].toLowerCase()));
    if (m.length !== 1) return iosBad(c, i);
    got.push(m[0]);
  }
  if (!got.length && on) return iosOut(c.device, '% Incomplete command.');
  // IOS と同じく、後から打ったほうで置きかわる
  c.device.dai.validate = on ? all.filter((x) => got.includes(x)) : all.filter((x) => got.length && c.device.dai.validate.includes(x) && !got.includes(x));
  iosApplied();
  if (on) log('💡 validate は、ARP の中身と外側の MAC が食い違う・IP がおかしい ARP も捨てる設定です。このシミュレーターの ARP は食い違わないので、設定が残るだけです');
  return undefined;
}

async function cfgDaiFilter(c, on) {
  const N = window.NetLogic;
  const [name, word, ...tail] = c.rest;
  if (!name || !word) return iosOut(c.device, '% Incomplete command.');
  if (!'vlan'.startsWith(word.toLowerCase())) return iosBad(c, 1);
  const last = (tail[tail.length - 1] || '').toLowerCase();
  const isStatic = last !== '' && 'static'.startsWith(last);
  const r = daiVlanArg(c, isStatic ? tail.slice(0, -1) : tail, 2);
  if (r.stop) return r.stop;
  const { dai } = c.device;
  // 1つの VLAN に付く ARP ACL は1つ。外すときは、名前の合うものだけ
  dai.filters = dai.filters
    .map((f) => ({ ...f, vlans: on || f.acl === name ? N.vlanRangeText(N.vlanNumbers(f.vlans).filter((v) => !r.list.includes(v))) : f.vlans }))
    .filter((f) => f.vlans);
  if (on) {
    const same = dai.filters.find((f) => f.acl === name && f.static === isStatic);
    if (same) same.vlans = N.vlanRangeText([...N.vlanNumbers(same.vlans), ...r.list]);
    else dai.filters.push({ acl: name, vlans: N.vlanRangeText(r.list), static: isStatic });
  }
  iosApplied();
  if (on && !c.device.arpAcls.some((a) => a.name === name)) log(`💡 ${c.device.name}: ARP ACL ${name} はまだありません。arp access-list ${name} で作ると働きます`);
  return undefined;
}

async function cfgArpAcl(c) {
  const [name] = c.rest;
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  if (!c.device.arpAcls.some((a) => a.name === name)) {
    c.device.arpAcls.push({ name, entries: [] });
    iosApplied();
  }
  c.st.mode = 'arp-nacl';
  c.st.acl = name;
  return undefined;
}

async function cfgNoArpAcl(c) {
  const [name] = c.rest;
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  if (!c.device.arpAcls.some((a) => a.name === name)) return iosOut(c.device, `% ARP access list ${name} does not exist`);
  c.device.arpAcls = c.device.arpAcls.filter((a) => a.name !== name);
  iosApplied();
  return undefined;
}

// "ip host 192.168.1.5 mac host aaaa.bbbb.cccc" → { ip, wc, mac }。だめなら { bad: 何番目か } / { incomplete }
function parseArpAclLine(words) {
  const N = window.NetLogic;
  const is = (w, full) => Boolean(w) && full.startsWith(w.toLowerCase());
  let i = 0;
  const need = (ok) => (words[i] === undefined ? { incomplete: true } : ok ? null : { bad: i });
  let e = need(is(words[i], 'ip'));
  if (e) return e;
  i = 1;
  const r = { ip: '0.0.0.0', wc: '255.255.255.255', mac: null };
  if (is(words[i], 'any')) i += 1;
  else if (is(words[i], 'host')) {
    i += 1;
    e = need(N.isValidIp(words[i]));
    if (e) return e;
    Object.assign(r, { ip: words[i], wc: '0.0.0.0' });
    i += 1;
  } else {
    e = need(N.isValidIp(words[i]));
    if (e) return e;
    r.ip = words[i];
    i += 1;
    e = need(N.isValidIp(words[i]));
    if (e) return e;
    r.wc = words[i];
    i += 1;
  }
  e = need(is(words[i], 'mac'));
  if (e) return e;
  i += 1;
  if (is(words[i], 'any')) i += 1;
  else {
    e = need(is(words[i], 'host'));
    if (e) return e;
    i += 1;
    r.mac = parseCiscoMac(words[i]);
    e = need(r.mac);
    if (e) return e;
    i += 1;
  }
  return i < words.length ? { bad: i } : r;
}

function arpAclText(e) {
  const ip = e.wc === '255.255.255.255' ? 'any' : e.wc === '0.0.0.0' ? `host ${e.ip}` : `${e.ip} ${e.wc}`;
  return `${e.action} ip ${ip} mac ${e.mac ? `host ${ciscoMac(e.mac)}` : 'any'}`;
}

async function arpAclLine(c, action, remove) {
  const acl = c.device.arpAcls.find((a) => a.name === c.st.acl);
  if (!acl) return iosOut(c.device, `% ARP access list ${c.st.acl} does not exist`);
  const r = parseArpAclLine(c.rest);
  if (r.incomplete) return iosOut(c.device, '% Incomplete command.');
  if (r.bad !== undefined) return iosBad(c, r.bad);
  const entry = { action, ...r };
  const at = acl.entries.findIndex((x) => arpAclText(x) === arpAclText(entry));
  if (remove) {
    if (at < 0) return iosOut(c.device, '% Entry does not exist');
    acl.entries.splice(at, 1);
  } else if (at < 0) acl.entries.push(entry);
  iosApplied();
  return undefined;
}

async function ifDaiTrust(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  iosCurPorts(c).forEach((p) => {
    daiObj(p).trust = on;
    daiTidy(p);
  });
  iosApplied();
  return undefined;
}

async function ifDaiRate(c, no) {
  const n = Number(c.rest[0]);
  if (!no) {
    if (c.rest[0] === undefined) return iosOut(c.device, '% Incomplete command.');
    if (!/^\d+$/.test(c.rest[0]) || n > 2048) return iosBad(c, 0);
    if (c.rest.length > 1) return iosBad(c, 1);
  }
  iosCurPorts(c).forEach((p) => {
    daiObj(p).rate = no ? null : n;
    daiTidy(p);
  });
  iosApplied();
  if (!no) log('💡 実機では、この数を超えるとポートが err-disabled で止まります(信頼しないポートは、何も書かなくても1秒15個まで)。このシミュレーターでは設定が残るだけで、数は数えません');
  return undefined;
}

// ---- IOS: running-config ----

function iosDaiGlobalLines(device) {
  const { dai } = device;
  const L = [];
  if (dai.vlans) L.push(`ip arp inspection vlan ${dai.vlans}`);
  if (dai.validate.length) L.push(`ip arp inspection validate ${dai.validate.join(' ')}`);
  dai.filters.forEach((f) => L.push(`ip arp inspection filter ${f.acl} vlan ${f.vlans}${f.static ? ' static' : ''}`));
  if (L.length) L.push('!');
  device.arpAcls.forEach((a) => L.push(`arp access-list ${a.name}`, ...a.entries.map((e) => ` ${arpAclText(e)}`), '!'));
  return L;
}

function iosDaiPortLines(p) {
  if (!p.dai) return [];
  return [...(p.dai.trust ? [' ip arp inspection trust'] : []), ...(p.dai.rate !== null ? [` ip arp inspection limit rate ${p.dai.rate}`] : [])];
}

// ---- IOS: show ----

async function showDai(c, what) {
  const N = window.NetLogic;
  const d = c.device;
  let vlans = N.daiVlans(d);
  if (what === 'vlan') {
    const r = daiVlanArg(c, c.rest, 0);
    if (r.stop) return r.stop;
    vlans = r.list;
  } else if (c.rest.length) return iosBad(c, 0);
  const cell = (v, n) => String(v).padStart(n);
  const L = [];
  if (what !== 'stats') {
    const on = (key) => (d.dai.validate.includes(key) ? 'Enabled' : 'Disabled');
    L.push('', `Source Mac Validation      : ${on('src-mac')}`, `Destination Mac Validation : ${on('dst-mac')}`, `IP Address Validation      : ${on('ip')}`, '');
    L.push(' Vlan     Configuration    Operation   ACL Match          Static ACL', ' ----     -------------    ---------   ---------          ----------');
    vlans.forEach((v) => {
      const f = N.daiFilter(d, v);
      const set = N.daiOn(d, v);
      L.push(`${cell(v, 5)}     ${(set ? 'Enabled' : 'Disabled').padEnd(17)}${(set && N.switchHasVlan(d, v) ? 'Active' : 'Inactive').padEnd(12)}${(f ? f.acl : '').padEnd(19)}${f ? (f.static ? 'Yes' : 'No') : ''}`.trimEnd());
    });
    L.push('', ' Vlan     ACL Logging      DHCP Logging      Probe Logging', ' ----     -----------      ------------      -------------');
    vlans.forEach((v) => L.push(`${cell(v, 5)}     Deny             Deny              Off`));
  }
  if (what !== 'vlan') {
    const s = vlans.map((v) => [v, N.daiStats(d, v)]);
    L.push('', ' Vlan      Forwarded        Dropped     DHCP Drops      ACL Drops', ' ----      ---------        -------     ----------      ---------');
    s.forEach(([v, x]) => L.push(`${cell(v, 5)}${cell(x.ok, 15)}${cell(x.ng, 15)}${cell(x.dhcpNg, 15)}${cell(x.aclNg, 15)}`));
    L.push('', ' Vlan   DHCP Permits    ACL Permits  Probe Permits   Source MAC Failures', ' ----   ------------    -----------  -------------   -------------------');
    s.forEach(([v, x]) => L.push(`${cell(v, 5)}${cell(x.dhcpOk, 15)}${cell(x.aclOk, 15)}${cell(0, 15)}${cell(0, 22)}`));
  }
  await iosOut(d, ...L);
  if (!N.daiVlans(d).length) log(`💡 ${d.name}: 検査する VLAN がまだありません。ip arp inspection vlan 1 のように指定すると動き始めます`);
  else daiTip(d);
  return undefined;
}

async function showDaiIfs(c) {
  const d = c.device;
  let list = d.ports.concat(d.portChannels || []).filter((p) => !p.routed);
  if (c.rest.length) {
    const t = parseIfToken(d, c.rest.join(''));
    if (!t || !t.port) return iosBad(c, 0);
    list = [t.port];
  }
  await iosOut(
    d,
    '',
    ' Interface        Trust State     Rate (pps)    Burst Interval',
    ' ---------------  -----------     ----------    --------------',
    ...list.map((p) => {
      const x = Object.assign({ trust: false, rate: null }, p.dai);
      const rate = x.rate !== null ? x.rate : x.trust ? 'None' : 15;
      return ` ${p.name.padEnd(17)}${(x.trust ? 'Trusted' : 'Untrusted').padEnd(16)}${String(rate).padStart(10)}${(rate === 'None' ? 'N/A' : '1').padStart(18)}`;
    }),
  );
  return undefined;
}

async function showArpAcl(c) {
  const [name] = c.rest;
  const list = c.device.arpAcls.filter((a) => !name || a.name === name);
  await iosOut(c.device, ...list.flatMap((a) => [`ARP access list ${a.name}`, ...a.entries.map((e) => `    ${arpAclText(e)}`)]));
  return undefined;
}

async function clearDai(c) {
  if (c.rest.length) return iosBad(c, 0);
  window.NetLogic.daiClearStats(c.device);
  return undefined;
}

// ---- 設定パネル: スイッチ ----

function renderDai(device) {
  const N = window.NetLogic;
  const { dai } = device;
  let html = '<h4>ARP の検査(DAI)</h4>';
  html += '<p class="cfg-note">「この IP は自分」という嘘の ARP を捨てる機能。DHCP スヌーピングの表と見くらべるので、先にそちらを動かす。</p>';
  html += `<label>検査する VLAN<input id="dai-vlans" value="${escapeHtml(dai.vlans)}" placeholder="空欄 = 検査しない。例: 1 / 10,20-30"></label>`;
  const ports = device.ports.filter((p) => !p.routed);
  const trusted = ports.filter((p) => N.daiTrusted(device, p));
  if (!dai.vlans && !trusted.length && !device.arpAcls.length) return html;

  if (dai.vlans && !trusted.length) html += '<p class="port-status warn">⚠ 信頼ポートが1つもないので、ルーターの ARP も捨てられます</p>';
  const off = N.daiVlans(device).filter((v) => N.switchHasVlan(device, v) && !N.snoopOn(device, v));
  if (off.length) html += `<p class="port-status warn">⚠ VLAN ${N.vlanRangeText(off)} で DHCP スヌーピングが動いていないので、見くらべる表が空です</p>`;
  html += '<div class="snoop-ports"><span>信頼ポート(検査しない)</span>';
  ports.forEach((p) => {
    html += `<label class="check-label"><input type="checkbox" class="dai-trust-box" data-port="${p.id}"${N.daiTrusted(device, p) ? ' checked' : ''}> ${p.name}</label>`;
  });
  html += '</div>';

  html += '<p class="cfg-note"><b>固定 IP の許可(ARP ACL)</b>: 表に載らない機器は、IP と MAC の組を書いておく。</p>';
  if (device.arpAcls.some((a) => a.entries.length)) {
    html += '<table class="cfg-table"><thead><tr><th>名前</th><th>条件</th><th></th></tr></thead><tbody>';
    device.arpAcls.forEach((a, i) => a.entries.forEach((e, j) => {
      html += `<tr><td>${escapeHtml(a.name)}</td><td>${escapeHtml(arpAclText(e))}</td><td><button class="row-delete dai-acl-del" data-acl="${i}" data-line="${j}" title="消す">×</button></td></tr>`;
    }));
    html += '</tbody></table>';
  }
  const unused = device.arpAcls.filter((a) => !dai.filters.some((f) => f.acl === a.name)).map((a) => a.name);
  if (unused.length) html += `<p class="port-status warn">⚠ ${escapeHtml(unused.join(', '))} は、まだどの VLAN にも付いていません(ip arp inspection filter)</p>`;
  const rows = dai.vlans ? N.daiDenied(state.devices, state.connections).filter((r) => r.sw === device) : [];
  // 今捨てられている機器を先に並べる
  const stopped = (d) => rows.some((r) => !r.spoof && r.arp.mac === d.mac);
  const fixed = state.devices.filter((d) => isHostDevice(d) && d.ipMode !== 'dhcp' && N.isValidIp(d.ports[0].ip)).sort((a, b) => stopped(b) - stopped(a));
  if (dai.vlans && fixed.length) {
    html += `<div class="inline-add"><select id="dai-host">${fixed.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(`${d.name}(${d.ports[0].ip})`)}</option>`).join('')}</select><button id="dai-permit" class="add-btn">この機器を許可</button></div>`;
  }

  if (dai.vlans) {
    html += rows.length
      ? `<table class="cfg-table"><thead><tr><th>捨てている ARP</th><th>機器</th><th>ポート</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${escapeHtml(r.arp.ip)}<br>${escapeHtml(r.arp.mac)}</td><td>${escapeHtml(r.name)}${r.spoof ? '(なりすまし)' : ''}</td><td>${escapeHtml(r.port.name)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="cfg-note">今、捨てている ARP はありません(直接つながっている機器の分)</p>';
  }
  return html;
}

function bindDai(device, refresh) {
  const N = window.NetLogic;
  const { dai } = device;
  const $ = (id) => document.getElementById(id);
  $('dai-vlans').addEventListener('change', (e) => {
    const text = e.target.value.trim();
    const set = text ? N.parseVlanList(text) : new Set();
    if (!set || set === 'all') {
      e.target.classList.add('invalid');
      log('⚠ VLAN は 1〜4094 の番号で入力してください(例: 1 / 10,20-30)');
      return;
    }
    const gone = N.daiVlans(device).filter((v) => !set.has(v));
    dai.vlans = N.vlanRangeText([...set]);
    iosLog(device, ...(gone.length ? [`no ip arp inspection vlan ${N.vlanRangeText(gone)}`] : []), ...(dai.vlans ? [`ip arp inspection vlan ${dai.vlans}`] : []));
    refresh();
  });
  configContentEl.querySelectorAll('.dai-trust-box').forEach((el) => el.addEventListener('change', () => {
    const port = device.ports.find((p) => p.id === el.dataset.port);
    // EtherChannel のメンバーは、Port-channel と全メンバーに同じ設定を入れる
    const po = port.channel && device.portChannels.find((x) => x.id === port.channel.group);
    const list = po ? [po, ...device.ports.filter((p) => p.channel && p.channel.group === po.id)] : [port];
    list.forEach((p) => {
      daiObj(p).trust = el.checked;
      daiTidy(p);
    });
    iosLog(device, `interface ${po ? po.name : port.name}`, `${el.checked ? '' : 'no '}ip arp inspection trust`);
    refresh();
  }));
  configContentEl.querySelectorAll('.dai-acl-del').forEach((el) => el.addEventListener('click', () => {
    const acl = device.arpAcls[Number(el.dataset.acl)];
    const [gone] = acl.entries.splice(Number(el.dataset.line), 1);
    iosLog(device, `arp access-list ${acl.name}`, `no ${arpAclText(gone)}`);
    refresh();
  }));
  if ($('dai-permit')) $('dai-permit').addEventListener('click', () => {
    const host = state.devices.find((d) => d.id === $('dai-host').value);
    // 検査中の VLAN に付いている ARP ACL に足す。まだ無ければ作って、検査中の VLAN 全部に付ける
    const used = dai.filters.find((f) => N.daiVlans(device).some((v) => N.vlanNumbers(f.vlans).includes(v)));
    const name = used ? used.acl : 'STATIC-HOSTS';
    let acl = device.arpAcls.find((a) => a.name === name);
    if (!acl) {
      acl = { name, entries: [] };
      device.arpAcls.push(acl);
    }
    const entry = { action: 'permit', ip: host.ports[0].ip, wc: '0.0.0.0', mac: host.mac };
    if (acl.entries.some((e) => arpAclText(e) === arpAclText(entry))) {
      log(`${host.name} は、もう ${name} で許可しています`);
      return;
    }
    acl.entries.push(entry);
    if (!used) dai.filters.push({ acl: name, vlans: dai.vlans, static: false });
    iosLog(device, `arp access-list ${name}`, arpAclText(entry), ...(used ? [] : ['exit', `ip arp inspection filter ${name} vlan ${dai.vlans}`]));
    refresh();
  });
}

// ---- 設定パネル: PC・サーバー(練習用の攻撃役)----

function renderArpSpoof(device) {
  let html = '<h4>ARP のなりすまし(練習用)</h4>';
  html += pathCheck(device, 'arpSpoof.enabled', '嘘の ARP を流す(攻撃する側の役)');
  if (!device.arpSpoof.enabled) return html;
  html += `<label>なりすます IP${pathInput(device, 'arpSpoof.ip', '例: 192.168.1.1(ゲートウェイ)', { ip: true, rerender: true })}</label>`;
  html += '<p class="cfg-note">同じネットワークの機器が、この IP あての通信を、この機器に送ってしまうようになります。スイッチの「ARP の検査(DAI)」で防げます。</p>';
  const by = window.NetLogic.arpPoisoned(state.devices, state.connections).filter((r) => r.by === device).map((r) => r.host.name);
  if (by.length) html += `<p class="port-status warn">🎭 だまされている機器: ${escapeHtml(by.join(', '))}</p>`;
  return html;
}
