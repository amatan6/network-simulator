/*
 * ipv6-cli.js
 * IPv6 の画面まわり: IOS のコマンド(ios.js の木に足す)、PC のコマンド(console.js から呼ぶ)、設定パネル(app.js から呼ぶ)
 * 判定は ipv6.js
 */

function isV6Text(text) {
  return window.NetLogic.parse6(String(text || '').split('%')[0]) !== null;
}

function v6Args() {
  return [state.devices, state.connections];
}

// ---- IOS: コマンドの木 ----

function iosV6ConfigKey(no) {
  return {
    h: no ? 'IPv6 の設定を消す' : 'IPv6 の設定',
    k: {
      'unicast-routing': { h: no ? 'IPv6 の転送と RA を止める' : 'IPv6 の転送を有効にする(既定で OFF)', run: (c) => cfgV6Routing(c, !no) },
      route: { h: no ? 'IPv6 の静的ルートを消す' : 'IPv6 の静的ルート', arg: '<プレフィックス/長さ> <ネクストホップ | IF [ネクストホップ]> [AD]', run: (c) => cfgV6Route(c, no) },
    },
  };
}

function iosV6IfKey(no) {
  const ra = (c) => ifV6(c, (v) => { v.raSuppress = !no; });
  return {
    h: no ? 'IPv6 の設定を消す' : 'IPv6 の設定',
    k: {
      address: { h: no ? 'アドレスを消す(指定なしは全部)' : 'IPv6 アドレスを付ける(複数付けられる)', arg: '<アドレス/長さ> [eui-64] | <fe80::…> link-local', run: no ? ifNoV6Address : ifV6Address },
      enable: { h: no ? 'IPv6 をやめる' : 'リンクローカルだけで IPv6 を動かす', run: (c) => ifV6(c, (v) => { v.enabled = !no; }) },
      nd: {
        h: 'NDP の設定',
        k: {
          ra: { h: 'RA(ルーター広告)', k: { suppress: { h: no ? 'RA を出す' : 'RA を止める', arg: '[all]', run: ra } } },
          'suppress-ra': { h: '旧書式。ra suppress と同じ', run: ra },
        },
      },
    },
  };
}

function iosV6ShowKey() {
  return {
    h: 'IPv6 の情報',
    k: {
      interface: { h: 'インターフェースの IPv6', arg: '<インターフェース名>', run: showV6Interface, k: { brief: { h: 'アドレスと状態の一覧', run: showV6IntBrief } } },
      route: { h: 'IPv6 のルーティングテーブル', run: showV6Route },
      neighbors: { h: '近隣キャッシュ(IPv4 の ARP テーブルにあたる)', run: showV6Neighbors },
    },
  };
}

// ---- IOS: 設定コマンド ----

async function cfgV6Routing(c, on) {
  c.device.v6.routing = on;
  iosApplied();
  if (on) log(`💡 ${c.device.name}: IPv6 の転送を始めました。IPv6 を設定したインターフェースから RA も出すので、PC は自動でアドレスを作れます`);
}

// "2001:db8:1::/64" → { n, len, ip } か null
function parseV6Prefix(text) {
  const m = String(text || '').match(/^([^/]+)\/(\d{1,3})$/);
  if (!m || Number(m[2]) > 128) return null;
  const n = window.NetLogic.parse6(m[1]);
  return n === null ? null : { n, len: Number(m[2]), ip: window.NetLogic.fmt6(n) };
}

async function cfgV6Route(c, no) {
  const N = window.NetLogic;
  const { device } = c;
  const w = c.rest;
  if (!w.length) return iosOut(device, '% Incomplete command.');
  const p = parseV6Prefix(w[0]);
  if (!p) return iosBad(c, 0);
  const prefix = N.fmt6(N.net6(p.n, p.len));
  let i = 1;
  let ifName = '';
  let nextHop = '';
  let dist = 1;
  if (w[i] && !isV6Text(w[i])) {
    // "g0/1" と "g 0/1" のどちらでも
    let r = parseIfToken(device, w[i]);
    if (!r && w[i + 1]) {
      r = parseIfToken(device, w[i] + w[i + 1]);
      if (r) i++;
    }
    if (!r) return iosBad(c, i);
    ifName = r.sub == null ? r.port.name : `${r.port.name}.${r.sub}`;
    i++;
  }
  if (w[i] && isV6Text(w[i])) {
    nextHop = N.canon6(w[i]);
    if (N.kind6(N.parse6(nextHop)) === 'multi') return iosBad(c, i);
    i++;
  }
  if (w[i] != null) {
    if (!/^\d+$/.test(w[i]) || Number(w[i]) < 1 || Number(w[i]) > 254) return iosBad(c, i);
    dist = Number(w[i]);
    if (w[i + 1] != null) return iosBad(c, i + 1);
  }
  const routes = device.v6.routes;
  if (no) {
    const left = routes.filter((r) => !(r.prefix === prefix && r.len === p.len && (!nextHop || r.nextHop === nextHop) && (!ifName || r.ifName === ifName)));
    if (left.length === routes.length) return iosOut(device, '%No matching route to delete');
    device.v6.routes = left;
    iosApplied();
    return undefined;
  }
  if (!ifName && !nextHop) return iosOut(device, '% Incomplete command.');
  if (nextHop && !ifName && N.kind6(N.parse6(nextHop)) === 'll') {
    return iosOut(device, '% Interface has to be specified for a link-local nexthop', `(リンクローカルはどのリンクにもあるので、出口も書く。例: ipv6 route ${w[0]} g0/1 ${nextHop})`);
  }
  const old = routes.find((r) => r.prefix === prefix && r.len === p.len && r.nextHop === nextHop && r.ifName === ifName);
  if (old) old.dist = dist;
  else routes.push({ prefix, len: p.len, nextHop, ifName, dist });
  iosApplied();
  if (prefix !== p.ip) log(`💡 ${device.name}: ${w[0]} は、ネットワークの部分だけにした ${prefix}/${p.len} として登録しました`);
  if (!nextHop) log(`💡 ${device.name}: イーサネットで出口だけを指定すると、宛先が直接つながっている扱いになります。ふつうはネクストホップも書きます`);
  if (!device.v6.routing) log(`💡 ${device.name}: ipv6 unicast-routing がまだ無いので、ほかの機器のパケットは転送しません`);
  return undefined;
}

function v6IfName(device, x) {
  if (x.parentPort) return `${iosPortById(device, x.parentPort).name}.${window.NetLogic.subifNum(x)}`;
  return x.name;
}

// IPv6 を設定できるサブインターフェースか(先に encapsulation が要る)
function v6SubReady(c) {
  return c.st.mode !== 'subif' || iosCurL3(c).every((x) => Number.isInteger(x.vlan));
}

function ifV6(c, change) {
  if (!v6SubReady(c)) return iosOut(c.device, '% IPv6 はまだ設定できません(先に encapsulation dot1Q <VLAN番号> を設定します)');
  iosCurL3(c).forEach((x) => {
    x.v6 = Object.assign(window.NetLogic.newV6If(), x.v6);
    change(x.v6);
  });
  iosApplied();
  return undefined;
}

async function ifV6Address(c) {
  const N = window.NetLogic;
  const { device } = c;
  const w = c.rest;
  if (!w.length) return iosOut(device, '% Incomplete command.');
  if (['autoconfig', 'dhcp'].some((k) => k.startsWith(w[0].toLowerCase())) && !isV6Text(w[0])) {
    return iosOut(device, `※ ipv6 address ${w[0]} はこのシミュレーターでは未対応です(PC 側は自動設定に対応しています)`);
  }
  if (!v6SubReady(c)) return iosOut(device, '% IPv6 はまだ設定できません(先に encapsulation dot1Q <VLAN番号> を設定します)');
  const opt = (w[1] || '').toLowerCase();
  const x = iosCurL3(c)[0];

  // リンクローカルを手で決める: 長さは書かない
  if (!w[0].includes('/')) {
    const n = N.parse6(w[0]);
    if (n === null) return iosBad(c, 0);
    if (!opt) {
      return iosOut(device, '% Incomplete command.', N.kind6(n) === 'll' ? '(リンクローカルは、後ろに link-local を付けます)' : '(プレフィックス長を付けます。例: 2001:db8:1::1/64)');
    }
    if (!'link-local'.startsWith(opt)) return iosBad(c, 1);
    if (N.kind6(n) !== 'll') return iosOut(device, '% Invalid link-local address', '(リンクローカルは fe80:: で始まるアドレスです)');
    ifV6(c, (v) => { v.linkLocal = N.fmt6(n); });
    return undefined;
  }

  const p = parseV6Prefix(w[0]);
  if (!p) return iosBad(c, 0);
  const kind = N.kind6(p.n);
  if (kind === 'll') return iosOut(device, '% Invalid link-local address', '(リンクローカルは /長さ を付けず、後ろに link-local を付けます。例: ipv6 address fe80::1 link-local)');
  if (kind === 'multi' || kind === 'loop' || kind === 'unspec' || p.len === 0) return iosBad(c, 0);
  const eui = Boolean(opt) && 'eui-64'.startsWith(opt);
  if (opt && !eui) return iosBad(c, 1);
  if (eui && p.len > 64) return iosOut(device, '% eui-64 は、プレフィックス長が 64 以下のときに使えます');
  if (!eui && p.len < 127 && N.net6(p.n, p.len) === p.n) {
    return iosOut(device, `%${fullIfName(v6IfName(device, x))}: ${p.ip}/${p.len} はネットワークのアドレスそのものです(サブネットルーターエニーキャスト)。::1 などを付けるか、eui-64 を付けます`);
  }
  // 同じルーターの別のインターフェースと、ネットワークが重なっていないか
  const other = device.ports.concat(device.subinterfaces).filter((y) => y !== x && y.v6)
    .flatMap((y) => y.v6.addrs.map((a) => ({ a, y })))
    .find(({ a }) => { const len = Math.min(a.len, p.len); return N.net6(N.parse6(a.ip), len) === N.net6(p.n, len); });
  if (other) {
    const pre = (n, len) => `${N.fmt6(N.net6(n, len)).toUpperCase()}/${len}`;
    return iosOut(device, `%${fullIfName(v6IfName(device, x))}: Error: ${pre(p.n, p.len)} is overlapping with ${pre(N.parse6(other.a.ip), other.a.len)} on ${fullIfName(v6IfName(device, other.y))}`);
  }
  const ip = eui ? N.fmt6(N.net6(p.n, 64)) : p.ip;
  const had = x.v6 ? x.v6.addrs.length : 0;
  ifV6(c, (v) => {
    v.addrs = v.addrs.filter((a) => !(a.ip === ip && a.eui === eui));
    v.addrs.push({ ip, len: p.len, eui });
  });
  if (had && x.v6.addrs.length > had) log(`💡 ${device.name} ${v6IfName(device, x)}: IPv6 アドレスは上書きではなく追加されます。前のアドレスが要らなければ no ipv6 address <アドレス/長さ> で消します`);
  if (x.shutdown) log(`💡 ${device.name} ${x.name} は shutdown 中です。no shutdown で使えるようになります`);
  return undefined;
}

async function ifNoV6Address(c) {
  const N = window.NetLogic;
  const w = c.rest;
  if (!w.length) {
    ifV6(c, (v) => { v.addrs = []; v.linkLocal = ''; });
    return undefined;
  }
  const text = w[0].split('/')[0];
  if (!isV6Text(text)) return iosBad(c, 0);
  const n = N.parse6(text);
  const x = iosCurL3(c)[0];
  const cfg = x && x.v6;
  const isLl = Boolean(cfg) && cfg.linkLocal === N.fmt6(n);
  // eui-64 で付けた分は、eui-64 と書いたときか、できあがったアドレスを書いたときだけ消す
  const eui = 'eui-64'.startsWith((w[1] || '-').toLowerCase());
  const made = N.v6Interfaces(...v6Args(), c.device.id).find((i) => i.cfg === cfg);
  const hit = (a) => {
    if (!a.eui) return !eui && N.parse6(a.ip) === n;
    return eui ? N.parse6(a.ip) === N.net6(n, 64) : Boolean(made) && made.addrs.some((m) => m.eui && N.parse6(m.ip) === n && N.net6(n, 64) === N.parse6(a.ip));
  };
  if (!isLl && !(cfg && cfg.addrs.some(hit))) return iosOut(c.device, '% そのアドレスは、このインターフェースに付いていません');
  ifV6(c, (v) => {
    if (isLl) v.linkLocal = '';
    else v.addrs = v.addrs.filter((a) => !hit(a));
  });
  return undefined;
}

// ---- IOS: running-config ----

function iosV6IfLines(x) {
  const v = x.v6;
  const L = [];
  if (!v) return L;
  if (v.linkLocal) L.push(` ipv6 address ${v.linkLocal.toUpperCase()} link-local`);
  v.addrs.forEach((a) => L.push(` ipv6 address ${a.ip.toUpperCase()}/${a.len}${a.eui ? ' eui-64' : ''}`));
  if (v.enabled) L.push(' ipv6 enable');
  if (v.raSuppress) L.push(' ipv6 nd ra suppress');
  return L;
}

function iosV6RouteLines(device) {
  return device.v6.routes.map((r) => ['ipv6 route', `${r.prefix.toUpperCase()}/${r.len}`, r.ifName ? fullIfName(r.ifName) : '', r.nextHop.toUpperCase(), r.dist > 1 ? r.dist : ''].filter((t) => t !== '').join(' '));
}

// ---- IOS: show ----

function iosV6Row(device) {
  const list = window.NetLogic.v6Interfaces(...v6Args(), device.id);
  const rows = [];
  device.ports.forEach((p) => {
    const s = iosStatus(device, p);
    const word = s === 'admin' ? 'administratively down/down' : s === 'up' ? 'up/up' : 'down/down';
    rows.push({ name: p.name, word, v6: list.find((i) => i.ifName === p.name) });
    device.subinterfaces.filter((x) => x.parentPort === p.id).sort((a, b) => window.NetLogic.subifNum(a) - window.NetLogic.subifNum(b)).forEach((x) => {
      const name = `${p.name}.${window.NetLogic.subifNum(x)}`;
      rows.push({ name, word: s === 'up' && !Number.isInteger(x.vlan) ? 'up/down' : word, v6: list.find((i) => i.ifName === name) });
    });
  });
  return rows;
}

async function showV6IntBrief(c) {
  const lines = [];
  iosV6Row(c.device).forEach((r) => {
    lines.push(`${padEndW(fullIfName(r.name), 23)}[${r.word}]`);
    if (!r.v6) lines.push('    unassigned');
    else [r.v6.ll, ...r.v6.addrs.map((a) => a.ip)].forEach((ip) => lines.push(`    ${ip.toUpperCase()}`));
  });
  await iosOut(c.device, ...lines);
}

async function showV6Interface(c) {
  const N = window.NetLogic;
  const { device } = c;
  let rows = iosV6Row(device);
  if (c.rest.length) {
    const r = parseIfToken(device, c.rest.join(''));
    if (!r) return iosBad(c, 0);
    const name = r.sub == null ? r.port.name : `${r.port.name}.${r.sub}`;
    rows = rows.filter((x) => x.name === name);
    if (!rows.length) return iosBad(c, 0);
    if (!rows[0].v6) return iosOut(device, `※ ${fullIfName(name)} では IPv6 が動いていません(ipv6 address か ipv6 enable で動きます)`);
  }
  const lines = [];
  rows.filter((r) => r.v6).forEach((r) => {
    const [st, pr] = r.word.split('/');
    const i = r.v6;
    lines.push(`${fullIfName(r.name)} is ${st}, line protocol is ${pr}`);
    lines.push(`  IPv6 is enabled, link-local address is ${i.ll.toUpperCase()}`);
    if (i.addrs.length) {
      lines.push('  Global unicast address(es):');
      i.addrs.forEach((a) => lines.push(`    ${a.ip.toUpperCase()}, subnet is ${N.fmt6(N.net6(N.parse6(a.ip), a.len)).toUpperCase()}/${a.len}${a.eui ? ' [EUI]' : ''}`));
    } else {
      lines.push('  No global unicast address is configured');
    }
    const groups = ['ff02::1'];
    if (device.v6.routing) groups.push('ff02::2');
    [i.ll, ...i.addrs.map((a) => a.ip)].forEach((ip) => {
      const g = N.solicited6(N.parse6(ip));
      if (!groups.includes(g)) groups.push(g);
    });
    lines.push('  Joined group address(es):', ...groups.map((g) => `    ${g.toUpperCase()}`));
    lines.push('  MTU is 1500 bytes');
    if (device.v6.routing && !i.cfg.raSuppress) lines.push('  ND router advertisements are sent every 200 seconds', '  Hosts use stateless autoconfig for addresses.');
    else if (device.v6.routing) lines.push('  ND router advertisements are suppressed');
  });
  if (!lines.length) lines.push('※ IPv6 が動いているインターフェースがありません');
  else if (!device.v6.routing) lines.push('', '※ ipv6 unicast-routing が無いので、IPv6 の転送も RA もしていません(FF02::2 にも参加していません)');
  return iosOut(device, ...lines);
}

async function showV6Route(c) {
  const N = window.NetLogic;
  const { device } = c;
  const { list, bad } = N.v6Routes(...v6Args(), device.id);
  const rows = list.slice().sort((a, b) => (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : a.len - b.len));
  const lines = [
    `IPv6 Routing Table - default - ${rows.length + 1} entries`,
    'Codes: C - Connected, L - Local, S - Static, U - Per-user Static route',
    '       O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1, OE2 - OSPF ext 2',
  ];
  rows.forEach((e) => {
    lines.push(`${e.code.padEnd(4)}${N.fmt6(e.prefix).toUpperCase()}/${e.len} [${e.dist}/0]`);
    const name = fullIfName(e.iface.ifName);
    if (e.code === 'C') lines.push(`     via ${name}, directly connected`);
    else if (e.code === 'L') lines.push(`     via ${name}, receive`);
    else {
      const rt = device.v6.routes.find((r) => N.parse6(r.prefix) === e.prefix && r.len === e.len && r.nextHop === e.nextHop);
      lines.push(`     via ${[e.nextHop.toUpperCase(), rt && rt.ifName ? name : ''].filter(Boolean).join(', ')}${e.nextHop ? '' : ', directly connected'}`);
    }
  });
  lines.push('L   FF00::/8 [0/0]', '     via Null0, receive');
  bad.forEach((b) => lines.push('', `※ ipv6 route ${b.route.prefix.toUpperCase()}/${b.route.len} はテーブルに載っていません(${b.why})`));
  if (!device.v6.routing) lines.push('', '※ ipv6 unicast-routing が無いので、ほかの機器のパケットは転送しません');
  await iosOut(device, ...lines);
}

async function showV6Neighbors(c) {
  const rows = window.NetLogic.v6Neighbors(...v6Args(), c.device.id);
  const lines = [`${padEndW('IPv6 Address', 42)}Age Link-layer Addr State Interface`];
  rows.forEach((r) => lines.push(`${padEndW(r.ip.toUpperCase(), 42)}  0 ${ciscoMac(r.mac)}  REACH ${r.ifName}`));
  if (rows.length) lines.push('', '※ シミュレーションのため、L2でつながっている機器はすべて通信済みとして表示しています');
  await iosOut(c.device, ...lines);
}

// ---- IOS: ping / traceroute ----

/** IPv6 の宛先なら、そちらの処理をして true を返す */
async function iosV6Reach(c, run) {
  const w = c.rest.slice();
  if (w[0] && w[0].toLowerCase() === 'ipv6') w.shift();
  if (c.device.type !== 'router' || !isV6Text(w[0])) return false;
  const N = window.NetLogic;
  const ip = N.canon6(w[0]);
  let count = 5;
  const ri = w.findIndex((t, i) => i > 0 && 'repeat'.startsWith(t.toLowerCase()));
  if (ri > 0) count = Math.min(100, Math.max(1, Number(w[ri + 1]) || 5));
  if (N.kind6(N.parse6(ip)) !== 'll') {
    await run(c, ip, count, '');
    return true;
  }
  // リンクローカル宛ては、どのインターフェースから出すかを聞かれる(IOS と同じ)
  c.st.pending = {
    text: 'Output Interface: ',
    async run(answer) {
      const r = parseIfToken(c.device, answer);
      if (!r) {
        await iosOut(c.device, '% Invalid interface. Use full interface name without spaces (e.g. Serial0/1)', '(例: GigabitEthernet0/0。ここでは g0/0 でも受け付けます)');
        return;
      }
      await run(c, ip, count, r.sub == null ? r.port.name : `${r.port.name}.${r.sub}`);
    },
  };
  return true;
}

async function iosPing6(c, ip, count, ifName) {
  const { device, cs, st } = c;
  const up = ip.toUpperCase();
  await iosOut(device, 'Type escape sequence to abort.', `Sending ${count}, 100-byte ICMP Echos to ${up}, timeout is 2 seconds:`);
  refreshDhcp();
  const r = window.NetLogic.ping6(...v6Args(), device.id, ip, ifName);
  simStart([{ type: 'icmp6', srcId: device.id, dstIp: ip, ifName }]);
  log(`📡 ${device.name}# ping ${ip}`);
  showPingResult(r);
  if (r.srcIp) cs.lines.push(`Packet sent with a source address of ${r.srcIp.toUpperCase()}${ifName ? `%${fullIfName(ifName)}` : ''}`);
  if (r.noRoute || r.general) {
    await iosOut(device, '', '% No valid route for destination', 'Success rate is 0 percent (0/1)');
    return;
  }
  const hop = `${r.nextHop}|${ifName}`;
  const firstDrop = r.success && !r.self && !st.arp.has(hop);
  if (r.success) st.arp.add(hop);
  cs.lines.push('');
  let sent = 0;
  const rtts = [];
  for (let i = 0; i < count; i++) {
    if (await waitOrStop(cs, r.success ? 150 : 700)) break;
    sent++;
    if (r.success) rtts.push(i === 0 && firstDrop ? 10 + Math.floor(Math.random() * 8) : 1);
    cs.lines[cs.lines.length - 1] += r.success ? '!' : '.';
    paintConsole(device);
  }
  if (!sent) cs.lines.pop();
  let text = `Success rate is ${sent ? Math.floor((rtts.length / sent) * 100) : 0} percent (${rtts.length}/${sent})`;
  if (rtts.length) text += `, round-trip min/avg/max = ${Math.min(...rtts)}/${Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length)}/${Math.max(...rtts)} ms`;
  await iosOut(device, text);
}

async function iosTrace6(c, ip, count, ifName) {
  const { device, cs } = c;
  await iosOut(device, 'Type escape sequence to abort.', `Tracing the route to ${ip.toUpperCase()}`, '');
  refreshDhcp();
  const r = window.NetLogic.traceRoute6(...v6Args(), device.id, ip, ifName);
  log(`🧭 ${device.name}# traceroute ${ip}: ${r.hops.map((h) => `${h.name}(${h.ip})`).join(' → ') || '(応答なし)'}`);
  if (!r.success) log(`❌ ${r.message}`);
  if (r.problem) {
    await iosOut(device, '% No valid route for destination');
    return;
  }
  animatePing(r.devicePath, r.success, true);
  const ms = () => `${Math.floor(Math.random() * 3)} msec`;
  let n = 0;
  for (const h of r.hops) {
    n++;
    if (await waitOrStop(cs, 400)) return;
    cs.lines.push(`  ${n} ${h.ip.toUpperCase()} ${ms()} ${ms()} ${ms()}`);
    paintConsole(device);
  }
  if (r.success) return;
  for (let k = 0; k < 3; k++) {
    n++;
    if (await waitOrStop(cs, 900)) return;
    cs.lines.push(`  ${n}  *  *  * `);
    paintConsole(device);
  }
  await iosOut(device, '  (この先も 30 ホップまで * が続くため省略。Ctrl+Shift+6 で中断するのと同じ)');
}

// ---- PC のコマンド ----

// ipconfig の IPv6 の行。{ addr: [行], gw: [アドレス] }
function v6ConfigLines(device) {
  if (device.v6.mode === 'off') return { addr: [], gw: [] };
  const info = window.NetLogic.v6HostInfo(...v6Args(), device.id);
  return {
    addr: [
      ...info.iface.addrs.map((a) => `   IPv6 アドレス . . . . . . . . . . . .: ${a.ip}`),
      `   リンクローカル IPv6 アドレス. . . . .: ${info.iface.ll}%5`,
    ],
    gw: info.gateway ? [`${info.gateway}${info.gateway.startsWith('fe80') ? '%5' : ''}`] : [],
  };
}

function v6RouteLines(device) {
  const N = window.NetLogic;
  const lines = ['', 'IPv6 ルート テーブル', '='.repeat(75), 'アクティブ ルート:', ' If メトリック ネットワーク宛先                 ゲートウェイ'];
  const row = (i, m, net, gw) => lines.push(`${padW(i, 3)}${padW(m, 7)} ${padEndW(net, 40)} ${gw}`);
  if (device.v6.mode !== 'off') {
    const info = N.v6HostInfo(...v6Args(), device.id);
    if (info.gateway && info.iface.addrs.length) row(5, 281, '::/0', info.gateway);
    row(1, 331, '::1/128', 'リンク上');
    info.iface.addrs.forEach((a) => {
      row(5, 281, `${N.fmt6(N.net6(N.parse6(a.ip), a.len))}/${a.len}`, 'リンク上');
      row(5, 281, `${a.ip}/128`, 'リンク上');
    });
    row(5, 281, 'fe80::/64', 'リンク上');
    row(5, 281, `${info.iface.ll}/128`, 'リンク上');
    row(5, 281, 'ff00::/8', 'リンク上');
  } else {
    lines.push('  なし');
  }
  lines.push('='.repeat(75));
  return lines;
}

// ipconfig /renew6: RS を送って RA をもらい直す
async function cmdRenew6(device) {
  if (device.v6.mode !== 'auto') {
    await say(device, '', `アダプター ${adapterName(device)} の IPv6 は、自動設定になっていません(設定パネルの「IPv6」で変えられます)。`);
    return;
  }
  const info = window.NetLogic.v6HostInfo(...v6Args(), device.id);
  simStart([{ type: 'slaac', srcId: device.id }]);
  if (info.iface.addrs.length) log(`${device.name}: RA(ルーター広告)から ${info.iface.addrs.map((a) => a.ip).join('、')} を作りました(SLAAC)`);
  else log(`❌ ${device.name}: IPv6 アドレスを作れません — ${info.message}`);
  await printLines(device, ipconfigLines(device, false).map((text, i) => ({ text, delay: i === 0 ? 800 : 0 })));
}

// netsh interface ipv6 show neighbors
async function cmdV6Neighbors(device) {
  const N = window.NetLogic;
  const cs = getConsole(device);
  const info = device.v6.mode === 'off' ? null : N.v6HostInfo(...v6Args(), device.id);
  const lines = ['', `インターフェイス 5: ${adapterName(device)}`, '', `${padEndW('インターネット アドレス', 45)}${padEndW('物理アドレス', 19)}種類`, `${'-'.repeat(43)}  ${'-'.repeat(17)}  ${'-'.repeat(12)}`];
  const row = (ip, mac, kind) => lines.push(`${padEndW(ip, 45)}${padEndW(mac, 19)}${kind}`);
  const seen = N.v6Neighbors(...v6Args(), device.id).filter((x) => cs.seen.has(x.ip) || (info && x.ip === info.gateway));
  seen.forEach((x) => row(x.ip, dashedMac(x.mac), `到達可能${x.router ? ' (ルーター)' : ''}`));
  row('ff02::1', '33-33-00-00-00-01', '恒久');
  row('ff02::2', '33-33-00-00-00-02', '恒久');
  if (!seen.length) lines.push('', '※ まだ IPv6 で誰とも通信していません(ping 等をすると増えます)');
  await say(device, ...lines);
}

// 通信した相手を覚える(同じリンクなら相手、別のネットワークならゲートウェイ)
function v6MarkContact(device, ip) {
  const N = window.NetLogic;
  const info = N.v6HostInfo(...v6Args(), device.id);
  const n = N.parse6(ip);
  const near = N.kind6(n) === 'll' || info.iface.addrs.some((a) => N.net6(N.parse6(a.ip), a.len) === N.net6(n, a.len));
  if (near) getConsole(device).seen.add(N.canon6(ip));
  else if (info.gateway) getConsole(device).seen.add(info.gateway);
}

// ---- Ping モード ----

/** IPv4 を使っていない機器どうしなら、IPv6 で確かめる。宛先アドレスか '' */
function v6PingTarget(src, dst) {
  const N = window.NetLogic;
  const v4 = (d) => (d.type === 'router' ? N.l3Interfaces(d).length > 0 : N.isValidIp(d.ports[0].ip));
  if (!isHostDevice(src) || !(isHostDevice(dst) || dst.type === 'router')) return '';
  if (v4(src) && v4(dst)) return '';
  const main = N.v6Main(...v6Args(), dst.id);
  return N.v6Main(...v6Args(), src.id) ? main : '';
}

function runPing6(srcId, ip) {
  const r = window.NetLogic.ping6(...v6Args(), srcId, ip);
  log(`📡 ${getDevice(srcId).name} → ping ${ip}(IPv4 が未設定なので IPv6 で確かめます)`);
  v6MarkContact(getDevice(srcId), ip);
  if (!simStart([{ type: 'icmp6', srcId, dstIp: ip }], () => showPingResult(r))) showPingResult(r);
}

// ---- 設定パネル ----

function renderV6Host(device) {
  const info = window.NetLogic.v6HostInfo(...v6Args(), device.id);
  let html = '<h4>IPv6</h4>';
  html += `<label>取得方法${pathSelect(device, 'v6.mode', [['auto', '自動で設定(SLAAC)'], ['static', '手動で設定(固定)'], ['off', '使わない']], { rerender: true })}</label>`;
  if (device.v6.mode === 'off') return html;
  if (device.v6.mode === 'static') {
    html += `<label>IPv6 アドレス${pathInput(device, 'v6.ip', '2001:db8:1::10', { rerender: true, check: 'v6' })}</label>`;
    html += `<label>プレフィックス長${pathInput(device, 'v6.len', '64', { num: true, rerender: true, check: 'v6len' })}</label>`;
    html += `<label>デフォルトゲートウェイ${pathInput(device, 'v6.gateway', 'fe80::1', { rerender: true, check: 'v6' })}</label>`;
  } else {
    const from = info.routers.map((r) => r.dev.name).join('、');
    html += info.iface.addrs.length
      ? `<p class="port-status"><span class="lamp up"></span>${escapeHtml(from)} の RA(ルーター広告)から自動で設定</p>`
      : `<p class="cfg-note">リンクローカルだけ: ${escapeHtml(info.message)}</p>`;
  }
  const rows = [];
  if (device.v6.mode === 'auto') {
    info.iface.addrs.forEach((a) => rows.push(['グローバル', `${a.ip}/${a.len}`]));
    if (info.gateway) rows.push(['デフォルトゲートウェイ', info.gateway]);
  }
  rows.push(['リンクローカル', info.iface.ll]);
  html += `<table class="cfg-table kv-table v6-table">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${escapeHtml(v)}</td></tr>`).join('')}</table>`;
  return html;
}

function renderV6Router(device) {
  const list = window.NetLogic.v6Interfaces(...v6Args(), device.id);
  let html = '<h4>IPv6</h4>';
  if (!list.length && !device.v6.routing && !device.v6.routes.length) {
    return `${html}<p class="cfg-note">未設定。CLI で <code>ipv6 unicast-routing</code> → <code>interface g0/0</code> → <code>ipv6 address 2001:db8:1::1/64</code> のように設定します。</p>`;
  }
  html += device.v6.routing
    ? '<p class="port-status"><span class="lamp up"></span>IPv6 の転送: 有効</p>'
    : '<p class="port-status warn">⚠ ipv6 unicast-routing が無いので、IPv6 を転送しません(RA も出しません)</p>';
  html += '<ul class="ospf-list">';
  list.forEach((i) => {
    html += `<li>${escapeHtml(i.ifName)}${i.up ? '' : '(down)'}: ${i.addrs.map((a) => `${escapeHtml(a.ip)}/${a.len}`).join('<br>') || 'グローバルなし'}<br><span class="muted">${escapeHtml(i.ll)}${i.cfg.raSuppress ? ' / RA 停止' : ''}</span></li>`;
  });
  html += '</ul>';
  if (device.v6.routes.length) {
    const { bad } = window.NetLogic.v6Routes(...v6Args(), device.id);
    html += '<ul class="ospf-list">';
    device.v6.routes.forEach((r) => {
      const b = bad.find((x) => x.route === r);
      html += `<li>${escapeHtml(r.prefix)}/${r.len} → ${escapeHtml([r.ifName, r.nextHop].filter(Boolean).join(' '))}${r.dist > 1 ? `(AD ${r.dist})` : ''}${b ? `<br><span class="muted">⚠ 使われていません: ${escapeHtml(b.why)}</span>` : ''}</li>`;
    });
    html += '</ul>';
  }
  return html;
}
