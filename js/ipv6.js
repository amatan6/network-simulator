/*
 * ipv6.js
 * IPv6 のロジック(DOM は触らない)。ケーブル・VLAN・STP・ポートセキュリティの判定は network.js の l2Search を使う
 *
 * 設定の持ち方
 *   ルーター        device.v6 = { routing(ipv6 unicast-routing), routes: [{ prefix, len, nextHop, ifName, dist }] }
 *   ルーターのポート・サブインターフェース
 *                   x.v6 = { enabled, addrs: [{ ip, len, eui }], linkLocal, raSuppress }(eui: true なら ip はプレフィックス)
 *   PC・サーバー    device.v6 = { mode: auto(SLAAC) | static | off, ip, len, gateway }
 *
 * 簡略化していること: 重複アドレス検出(DAD)・一時アドレス・DHCPv6・OSPFv3・IPv6 の ACL は扱わない。
 * SLAAC のインターフェース ID は EUI-64 で作る(Windows の既定はランダム)
 */

const V6_ALL = (1n << 128n) - 1n;

// ---- アドレスの計算(計算は BigInt、保存と表示は文字列) ----

function parse6(text) {
  const s = String(text == null ? '' : text).trim().toLowerCase();
  if (!/^[0-9a-f:]+$/.test(s) || !s.includes(':')) return null;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (h) => (h === '' ? [] : h.split(':'));
  const a = part(halves[0]);
  const b = halves.length === 2 ? part(halves[1]) : [];
  if (a.concat(b).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const miss = 8 - a.length - b.length;
  if (halves.length === 2 ? miss < 1 : miss !== 0) return null;
  return [...a, ...Array(miss).fill('0'), ...b].reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n);
}

// いちばん短い書き方(RFC 5952): 先頭の 0 を省き、いちばん長い 0 の並びを1か所だけ :: にする
function fmt6(n) {
  const g = [];
  for (let i = 7; i >= 0; i--) g.push(Number((n >> BigInt(i * 16)) & 0xffffn));
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8; i++) {
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) {
      best = i;
      bestLen = j - i;
    }
    if (j > i) i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

function canon6(text) {
  const n = parse6(text);
  return n === null ? '' : fmt6(n);
}

function net6(n, len) {
  return n & (V6_ALL ^ ((1n << BigInt(128 - len)) - 1n));
}

// unspec(::) / loop(::1) / multi(ff00::/8) / ll(fe80::/10) / ula(fc00::/7) / gua(2000::/3) / other
function kind6(n) {
  if (n === 0n) return 'unspec';
  if (n === 1n) return 'loop';
  if (n >> 120n === 0xffn) return 'multi';
  if (n >> 118n === 0x3fan) return 'll';
  if (n >> 121n === 0x7en) return 'ula';
  return n >> 125n === 1n ? 'gua' : 'other';
}

// MAC の真ん中に ff:fe を入れ、先頭から7ビット目を反転する
function eui64(mac) {
  const b = String(mac).split(/[:-]/).map((x) => parseInt(x, 16));
  return [b[0] ^ 2, b[1], b[2], 0xff, 0xfe, b[3], b[4], b[5]].reduce((n, x) => (n << 8n) | BigInt(x), 0n);
}

function linkLocalOf(mac) {
  return fmt6((0xfe80n << 112n) | eui64(mac));
}

// 要請ノードマルチキャスト(NS の宛先)とその MAC
function solicited6(n) {
  return fmt6((0xff02n << 112n) | (0x1ffn << 24n) | (n & 0xffffffn));
}

function mcastMac6(n) {
  const h = (n & 0xffffffffn).toString(16).padStart(8, '0');
  return `33:33:${h.match(/../g).join(':')}`;
}

function commonBits6(a, b) {
  const x = a ^ b;
  return x === 0n ? 128 : 128 - x.toString(2).length;
}

// ---- 設定の形をそろえる ----

function newV6If() {
  return { enabled: false, addrs: [], linkLocal: '', raSuppress: false };
}

function normalizeV6(device) {
  if (device.type === 'router') {
    device.v6 = Object.assign({ routing: false, routes: [] }, device.v6);
    device.ports.concat(device.subinterfaces || []).forEach((x) => {
      if (x.v6) x.v6 = Object.assign(newV6If(), x.v6);
    });
  } else if (device.type === 'pc' || device.type === 'server') {
    device.v6 = Object.assign({ mode: 'auto', ip: '', len: 64, gateway: '' }, device.v6);
    if (!['auto', 'static', 'off'].includes(device.v6.mode)) device.v6.mode = 'auto';
  }
}

// ---- インターフェース ----

/**
 * その機器の IPv6 が動いているインターフェース(down も含む。up で見分ける)
 * @returns [{ deviceId, portId, tag, ifName, label, mac, ll, addrs: [{ ip, len, eui }], up, cfg }]
 */
function ifaces6(net, dev) {
  if (!net.v6ifs) net.v6ifs = new Map();
  if (net.v6ifs.has(dev.id)) return net.v6ifs.get(dev.id);
  let list = [];
  if (dev.type === 'router') {
    const add = (x, port, tag, ifName, ready) => {
      const c = x.v6;
      if (!c || !(c.enabled || c.addrs.length || c.linkLocal)) return;
      const mac = ifaceMac(dev.id, port.id);
      list.push({
        deviceId: dev.id, portId: port.id, tag, ifName, label: `${dev.name} ${ifName}`, mac,
        ll: canon6(c.linkLocal) || linkLocalOf(mac),
        addrs: c.addrs.map((a) => ({ ip: a.eui ? fmt6(net6(parse6(a.ip), 64) | eui64(mac)) : canon6(a.ip), len: a.len, eui: Boolean(a.eui) })),
        up: ready && portStatus(net.devices, net.connections, dev.id, port.id) === 'up',
        cfg: c,
      });
    };
    dev.ports.forEach((p) => {
      add(p, p, null, p.name, true);
      (dev.subinterfaces || []).filter((s) => s.parentPort === p.id)
        .forEach((s) => add(s, p, Number.isInteger(s.vlan) ? s.vlan : null, `${p.name}.${subifNum(s)}`, Number.isInteger(s.vlan)));
    });
  } else if (isHost(dev) && dev.v6 && dev.v6.mode !== 'off') {
    list = [hostV6(net, dev).iface];
  }
  net.v6ifs.set(dev.id, list);
  return list;
}

function has6(iface, n) {
  return parse6(iface.ll) === n || iface.addrs.some((a) => parse6(a.ip) === n);
}

function linkPath6(net, from, to) {
  return l2Search(net, portKey(from.deviceId, from.portId), from.tag, ifaceTarget(to));
}

/**
 * PC・サーバーの IPv6。auto なら、同じリンクのルーターが出す RA からアドレスとデフォルトゲートウェイを作る
 * @returns { iface, gateway, routers: [{ dev, iface, prefixes }], message(アドレスを作れない理由) }
 */
function hostV6(net, host) {
  if (!net.v6hosts) net.v6hosts = new Map();
  if (net.v6hosts.has(host.id)) return net.v6hosts.get(host.id);
  const c = host.v6;
  const port = host.ports[0];
  const a = net.assoc.get(host.id);
  const iface = {
    deviceId: host.id, portId: port.id, tag: null, ifName: port.name, label: host.name, mac: host.mac,
    ll: linkLocalOf(host.mac), addrs: [], cfg: c,
    up: host.conn === 'wifi' ? Boolean(a && a.ok) : portStatus(net.devices, net.connections, host.id, port.id) === 'up',
  };
  const info = { iface, gateway: '', routers: [], message: '' };
  net.v6hosts.set(host.id, info);
  if (c.mode === 'static') {
    const len = Number(c.len);
    if (canon6(c.ip) && len >= 1 && len <= 128) iface.addrs.push({ ip: canon6(c.ip), len, eui: false });
    else info.message = 'IPv6 アドレスが未設定です(リンクローカルだけ)';
    info.gateway = canon6(c.gateway);
    return info;
  }
  if (c.mode !== 'auto') return info;
  if (!iface.up) {
    info.message = 'ネットワークにつながっていません';
    return info;
  }
  const notes = [];
  net.devices.filter((d) => d.type === 'router').forEach((r) => {
    ifaces6(net, r).filter((i) => i.up).forEach((i) => {
      if (!linkPath6(net, i, iface)) {
        const guard = physicallyConnected(net, portKey(host.id, port.id), portKey(r.id, i.portId)) && psecDiagnosis(net, [iface, i]);
        if (guard) notes.push(guard);
        return;
      }
      if (!r.v6.routing) {
        notes.push(`${r.name} に ipv6 unicast-routing が無いので、RA(ルーター広告)が来ません`);
        return;
      }
      if (i.cfg.raSuppress) {
        notes.push(`${i.label} が RA を止めています(ipv6 nd ra suppress)`);
        return;
      }
      const prefixes = [];
      i.addrs.forEach((x) => {
        const p = fmt6(net6(parse6(x.ip), x.len));
        if (x.len !== 64) {
          notes.push(`${i.label} のプレフィックスが /${x.len} です。SLAAC でアドレスを作れるのは /64 だけです`);
          return;
        }
        if (!prefixes.includes(p)) prefixes.push(p);
        const ip = fmt6(parse6(p) | eui64(host.mac));
        if (!iface.addrs.some((q) => q.ip === ip)) iface.addrs.push({ ip, len: 64, eui: true });
      });
      if (!i.addrs.length) notes.push(`${i.label} にグローバルアドレスが無いので、配るプレフィックスがありません`);
      info.routers.push({ dev: r, iface: i, prefixes });
      if (!info.gateway) info.gateway = i.ll;
    });
  });
  if (!iface.addrs.length) info.message = notes[0] || '同じネットワークに、RA(ルーター広告)を出す IPv6 ルーターがいません';
  return info;
}

// ---- ルーティング ----

/**
 * ルーターの IPv6 ルーティングテーブル
 * @returns { list: [{ code: C|L|S, prefix(BigInt), len, iface, nextHop, dist }], bad: [{ route, why }] }
 */
function routes6(net, router) {
  if (!net.v6ribs) net.v6ribs = new Map();
  if (net.v6ribs.has(router.id)) return net.v6ribs.get(router.id);
  const list = [];
  const bad = [];
  const up = ifaces6(net, router).filter((i) => i.up);
  up.forEach((i) => i.addrs.forEach((a) => {
    const n = parse6(a.ip);
    if (a.len < 128) list.push({ code: 'C', prefix: net6(n, a.len), len: a.len, iface: i, nextHop: '', dist: 0 });
    list.push({ code: 'L', prefix: n, len: 128, iface: i, nextHop: '', dist: 0 });
  }));
  const conn = list.filter((r) => r.code === 'C');
  const statics = [];
  (router.v6.routes || []).forEach((rt) => {
    const nh = parse6(rt.nextHop);
    let iface = null;
    if (rt.ifName) {
      iface = up.find((i) => i.ifName === rt.ifName);
      if (!iface) return bad.push({ route: rt, why: `${rt.ifName} が down か、IPv6 が設定されていません` });
    } else {
      const c = conn.filter((r) => net6(nh, r.len) === r.prefix).sort((p, q) => q.len - p.len)[0];
      if (!c) return bad.push({ route: rt, why: 'ネクストホップが、up しているインターフェースのネットワークにありません' });
      iface = c.iface;
    }
    if (nh !== null && has6(iface, nh)) return bad.push({ route: rt, why: 'ネクストホップが自分自身のアドレスです' });
    statics.push({ code: 'S', prefix: parse6(rt.prefix), len: rt.len, iface, nextHop: canon6(rt.nextHop), dist: rt.dist || 1 });
    return undefined;
  });
  // 同じ宛先なら、AD(管理距離)の小さいものだけ載る
  statics.forEach((s) => {
    const same = list.concat(statics).filter((x) => x.prefix === s.prefix && x.len === s.len);
    if (same.every((x) => x.dist >= s.dist)) list.push(s);
  });
  const res = { list, bad };
  net.v6ribs.set(router.id, res);
  return res;
}

function routeText6(e) {
  const pre = `${fmt6(e.prefix)}/${e.len}`;
  if (e.code !== 'S') return `直接接続 ${pre}`;
  return `スタティック ${pre} → ${e.nextHop || '直接'}`;
}

// 次にどこへ渡すか。{ outIf, nh, how } か { error, noRoute }
function egress6(net, dev, dst, outHint) {
  const up = ifaces6(net, dev).filter((i) => i.up);
  if (kind6(dst) === 'll') {
    const outIf = outHint || (isHost(dev) ? up[0] : null);
    if (!outIf) return { error: `リンクローカルアドレス ${fmt6(dst)} は、どのインターフェースから出すかの指定が要ります` };
    return { outIf, nh: fmt6(dst), how: '同じリンクなので直接送る' };
  }
  if (isHost(dev)) {
    const me = up[0];
    if (!me) return { error: dev.v6.mode === 'off' ? `${dev.name} は IPv6 が無効です` : `${dev.name} がネットワークにつながっていません`, general: true };
    if (!me.addrs.length) return { error: `${dev.name} にグローバルアドレスがありません(リンクローカルだけ)。${hostV6(net, dev).message}`, general: true };
    if (me.addrs.some((a) => net6(parse6(a.ip), a.len) === net6(dst, a.len))) return { outIf: me, nh: fmt6(dst), how: '同じネットワークなので直接送る' };
    const gw = hostV6(net, dev).gateway;
    if (!gw) return { error: `${dev.name} に IPv6 のデフォルトゲートウェイがありません`, noRoute: true };
    const g = parse6(gw);
    if (kind6(g) !== 'll' && !me.addrs.some((a) => net6(parse6(a.ip), a.len) === net6(g, a.len))) {
      return { error: `${dev.name} のデフォルトゲートウェイ ${gw} が、自分と同じネットワークにありません`, noRoute: true };
    }
    return { outIf: me, nh: gw, how: `別のネットワークなのでデフォルトゲートウェイ ${gw} に渡す` };
  }
  const e = routes6(net, dev).list.filter((r) => net6(dst, r.len) === r.prefix).sort((p, q) => q.len - p.len)[0];
  if (!e) return { error: `${dev.name} に ${fmt6(dst)} へのルートがありません(show ipv6 route)`, noRoute: true };
  return { outIf: e.iface, nh: e.nextHop || fmt6(dst), how: routeText6(e) };
}

// NDP で nh の持ち主を探す。{ iface, path } か { error }
function neighbor6(net, outIf, nh) {
  const n = parse6(nh);
  const cands = [];
  net.devices.forEach((d) => ifaces6(net, d).forEach((i) => {
    if (has6(i, n) && !(i.deviceId === outIf.deviceId && i.portId === outIf.portId && i.tag === outIf.tag)) cands.push(i);
  }));
  for (const i of cands.filter((x) => x.up)) {
    const path = linkPath6(net, outIf, i);
    // NS は届いても、NA(返事)が戻れなければ MAC は分からない
    if (path && linkPath6(net, i, outIf)) return { iface: i, path };
  }
  if (!cands.length) return { error: `${nh} を持つ機器がありません(NDP の問い合わせに返事が来ない)` };
  const near = cands.find((i) => physicallyConnected(net, portKey(outIf.deviceId, outIf.portId), portKey(i.deviceId, i.portId)));
  if (!near) return { error: `${nh} を持つ機器が、${outIf.label} の先にいません(NDP の問い合わせに返事が来ない)` };
  return { error: near.up ? diagnoseL2(net, outIf, near) : `${near.label} が down しています` };
}

/**
 * src から dst までの片道
 * @returns { ok, path, dev, iface, inIf, trace: [{ dev, outIf, nh, how, inIf }], message, noRoute, general }
 */
function walk6(net, src, dst, outHint) {
  const trace = [];
  let path = [];
  let cur = src;
  let inIf = null;
  for (let n = 0; n < 32; n++) {
    const here = inIf;
    const own = ifaces6(net, cur).find((i) => i.up && has6(i, dst) && (kind6(dst) !== 'll' || i === (here || outHint) || (!here && !outHint)));
    if (own) return { ok: true, path, dev: cur, iface: own, inIf: inIf || own, trace };
    const fail = (message, more) => ({ ok: false, path: path.length ? path : [portKey(cur.id, cur.ports[0].id)], dev: cur, trace, message, ...more });
    if (n > 0 && isHost(cur)) return fail(`${cur.name} はルーターではないので、他の機器宛てのパケットを転送しません`);
    if (n > 0 && !cur.v6.routing) return fail(`${cur.name} は IPv6 を転送しません(ipv6 unicast-routing が無い)`);
    const eg = egress6(net, cur, dst, n === 0 ? outHint : null);
    if (eg.error) return fail(eg.error, { noRoute: eg.noRoute, general: eg.general });
    trace.push({ dev: cur.id, outIf: eg.outIf, nh: eg.nh, how: eg.how, inIf });
    const nb = neighbor6(net, eg.outIf, eg.nh);
    if (nb.error) return fail(`${cur.name}: ${nb.error}`, { noNeighbor: true });
    path = joinPaths(path, nb.path);
    cur = net.deviceMap.get(nb.iface.deviceId);
    inIf = nb.iface;
  }
  return { ok: false, path, dev: cur, trace: trace.slice(0, 32), message: 'ルーティングがループしています(ルーターの間を回り続け、Hop Limit が 0 になったところで捨てられる)' };
}

// 送信元アドレスを選ぶ。リンクローカル宛てはリンクローカル、それ以外は宛先に近いグローバルアドレス
function source6(net, dev, outIf, dst) {
  if (kind6(dst) === 'll') return outIf.ll;
  const near = (list) => list.slice().sort((a, b) => commonBits6(parse6(b.ip), dst) - commonBits6(parse6(a.ip), dst))[0];
  const best = near(outIf.addrs) || near(ifaces6(net, dev).filter((i) => i.up).flatMap((i) => i.addrs));
  return best ? best.ip : '';
}

function run6(net, srcId, dstText, ifName) {
  const src = net.deviceMap.get(srcId);
  const dst = parse6(dstText);
  const start = [portKey(src.id, src.ports[0].id)];
  const stop = (message, more) => ({ success: false, message, portPath: start, forward: { trace: [] }, src, ...more });
  if (dst === null) return stop(`${dstText} は IPv6 アドレスの形ではありません`);
  if (kind6(dst) === 'multi') return stop('マルチキャスト宛ての ping はこのシミュレーターでは未対応です', { general: true });
  if (kind6(dst) === 'loop') return { success: true, self: true, message: '自分自身(::1)への ping', src, dst };
  const hint = ifName ? ifaces6(net, src).find((i) => i.up && i.ifName === ifName) : null;
  if (ifName && !hint) return stop(`${src.name} の ${ifName} は down か、IPv6 が設定されていません`);
  let forward = walk6(net, src, dst, hint);
  if (forward.ok && forward.dev === src) return { success: true, self: true, message: `自分自身(${fmt6(dst)})への ping`, src, dst };
  const first = forward.trace[0];
  const srcIp = first ? source6(net, src, first.outIf, dst) : '';
  if (first && !srcIp) return stop(`${src.name} に、送信元にできるグローバルアドレスがありません`, { general: true });
  // 送信元アドレスが決まったので、EtherChannel のどの線を通るかを決め直す
  const flow = (a, b, fn) => withFlow(net, a, b, fn);
  if (srcIp && net.devices.some((d) => (d.portChannels || []).length)) forward = flow(srcIp, fmt6(dst), () => walk6(net, src, dst, hint));
  if (!forward.ok) {
    return { success: false, message: `往路(Echo Request)失敗: ${forward.message}`, portPath: forward.path, forward, src, dst, srcIp, noRoute: forward.noRoute && forward.dev === src, general: forward.general, local: forward.dev === src };
  }
  const s = parse6(srcIp);
  const reply = flow(fmt6(dst), srcIp, () => walk6(net, forward.dev, s, kind6(s) === 'll' ? forward.inIf : null));
  const base = { portPath: forward.path, replyPortPath: reply.path, forward, reply, src, dst, srcIp, dstId: forward.dev.id };
  if (!reply.ok) return { ...base, success: false, message: `${forward.dev.name} までは届きましたが、応答(Echo Reply)が戻れません: ${reply.message}` };
  return { ...base, success: true, message: `${fmt6(dst)}(${forward.dev.name}) へ疎通成功(IPv6)` };
}

/** IPv6 の ping。結果の形は pingIp とそろえる(lines は Windows の1行分) */
function ping6(devices, connections, srcId, dstText, ifName) {
  const r = run6(makeNet(devices, connections), srcId, dstText, ifName);
  const ip = canon6(dstText) || dstText;
  let line = '要求がタイムアウトしました。';
  if (r.self) line = `${ip} からの応答: 時間 <1ms`;
  else if (r.success) line = `${ip} からの応答: 時間 =${1 + Math.floor(Math.random() * 3)}ms`;
  else if (r.general) line = 'PING: 転送に失敗しました。一般エラーです。';
  else if (r.local) line = '宛先ホストに到達できません。';
  return {
    success: r.success, self: Boolean(r.self), message: r.message, noRoute: Boolean(r.noRoute), general: Boolean(r.general),
    srcIp: r.srcIp || '', dstId: r.dstId || null, lines: ['', line],
    portPath: r.portPath, replyPortPath: r.replyPortPath,
    devicePath: r.self ? [srcId] : pathToDeviceIds(joinPaths(r.portPath, r.replyPortPath)),
    nextHop: r.forward && r.forward.trace && r.forward.trace[0] ? r.forward.trace[0].nh : '',
  };
}

/** IPv6 の tracert。途中のルーターは、受け取った側のインターフェースのアドレスで返事をする */
function traceRoute6(devices, connections, srcId, dstText, ifName) {
  const net = makeNet(devices, connections);
  const r = run6(net, srcId, dstText, ifName);
  const hops = [];
  const s = parse6(r.srcIp);
  let lost = false;
  ((r.forward && r.forward.trace) || []).slice(1).forEach((t) => {
    if (lost) return;
    const dev = net.deviceMap.get(t.dev);
    const back = s === null ? { ok: false } : walk6(net, dev, s, kind6(s) === 'll' ? t.inIf : null);
    const from = t.inIf.addrs[0] || ifaces6(net, dev).filter((i) => i.up).flatMap((i) => i.addrs)[0];
    // 返事が戻れないルーターは * になる
    if (!back.ok || !from) lost = true;
    else hops.push({ ip: from.ip, name: dev.name, rtt: 1 });
  });
  if (r.success) hops.push({ ip: canon6(dstText), name: r.self ? r.src.name : r.forward.dev.name, rtt: 1, dst: true });
  return {
    success: r.success, problem: Boolean(r.general || r.noRoute), message: r.message, hops,
    devicePath: pathToDeviceIds(r.portPath || [portKey(srcId, r.src.ports[0].id)]), portPath: r.portPath, replyPortPath: r.replyPortPath,
  };
}

// ---- 表示用 ----

/** 機器の IPv6 インターフェース(show ipv6 interface・設定パネル用) */
function v6Interfaces(devices, connections, deviceId) {
  const net = makeNet(devices, connections);
  return ifaces6(net, net.deviceMap.get(deviceId));
}

function v6HostInfo(devices, connections, hostId) {
  const net = makeNet(devices, connections);
  return hostV6(net, net.deviceMap.get(hostId));
}

function v6Routes(devices, connections, routerId) {
  const net = makeNet(devices, connections);
  return routes6(net, net.deviceMap.get(routerId));
}

/** 近隣キャッシュ(IPv4 の ARP テーブルにあたる)。L2 でつながっている相手はすべて出す */
function v6Neighbors(devices, connections, deviceId) {
  const net = makeNet(devices, connections);
  const rows = [];
  ifaces6(net, net.deviceMap.get(deviceId)).filter((i) => i.up).forEach((me) => {
    net.devices.filter((d) => d.id !== deviceId).forEach((d) => ifaces6(net, d).filter((i) => i.up).forEach((i) => {
      if (!linkPath6(net, me, i) || !linkPath6(net, i, me)) return;
      [i.ll, ...i.addrs.map((a) => a.ip)].forEach((ip) => rows.push({ ip, mac: i.mac, ifName: me.ifName, name: d.name, router: d.type === 'router' && d.v6.routing }));
    }));
  });
  return rows;
}

/** 図のラベル・Ping モードで使う、代表のグローバルアドレス(無ければ空) */
function v6Main(devices, connections, deviceId) {
  const list = v6Interfaces(devices, connections, deviceId);
  const a = list.filter((i) => i.up).concat(list).flatMap((i) => i.addrs)[0];
  return a ? a.ip : '';
}

// ---- シミュレーションモード ----

function simIcmp6(net, b, o) {
  const r = run6(net, o.srcId, o.dstIp, o.ifName);
  if (r.self) return { success: true, message: r.message };
  const dst = canon6(o.dstIp) || o.dstIp;
  const src = r.srcIp || '::';
  const l4 = (type, code) => [['種類', `${type}(ICMPv6 タイプ ${code})`], ['識別子 / 番号', '1 / 1']];
  const ph = { type: 'ICMPv6', proto: 'ICMPv6(58)', v6: true };
  const hop = (d) => (isHost(d) ? 128 : 64);
  const arrived = r.success || Boolean(r.reply);
  b.walk({
    ...ph, path: r.portPath, pkt: { src, dst }, trace: r.forward.trace, ttl: hop(r.src),
    info: `Echo Request → ${dst}`, l4: l4('Echo Request', 128), flow: 'icmp6-go',
    okNote: '自分宛てなので受け取り、Echo Reply を送り返す', fail: arrived ? '' : r.message,
  });
  if (!arrived) return r;
  b.walk({
    ...ph, path: r.replyPortPath, pkt: { src: dst, dst: src }, trace: r.reply.trace, ttl: hop(r.forward.dev),
    info: `Echo Reply → ${src}`, l4: l4('Echo Reply', 129), flow: 'icmp6-back',
    okNote: '返事が届いた。ping 成功', fail: r.success ? '' : r.reply.message,
  });
  return r;
}

// SLAAC: PC が RS(ルーターはいますか)を送り、ルーターが RA(プレフィックスとゲートウェイ)を返す
function simSlaac(net, b, o) {
  const host = net.deviceMap.get(o.srcId);
  if (host.v6.mode !== 'auto') return { success: false, message: `${host.name} の IPv6 は自動設定(SLAAC)ではありません` };
  const info = hostV6(net, host);
  const me = info.iface;
  const send = (from, dstIp, flow, text, l4, endNote) => {
    const dstMac = mcastMac6(parse6(dstIp));
    simFlood(net, portKey(from.deviceId, from.portId), from.tag, { dstMac, srcIp: from.ll, dstIp }).forEach((layer) => {
      b.nextStep();
      layer.forEach((tx) => {
        const to = simDev(net, tx.to);
        const end = tx.state === 'end' ? endNote(to, tx) : null;
        b.add({
          tx, fromKey: tx.from, toKey: tx.to, type: 'NDP', flow, info: text,
          note: tx.state === 'drop' ? `捨てる: ${tx.why}` : tx.state === 'relay' ? `宛先がマルチキャストなので、VLAN ${tx.vlan} のほかのポート全部に流す` : tx.state === 'air' ? tx.airNote : end.note,
          frame: b.mkFrame(from.mac, dstMac, tx.tag, tx.from),
          ip: { src: from.ll, dst: dstIp, ttl: 255, proto: 'ICMPv6(58)', v6: true }, l4,
          discard: tx.state === 'drop' || Boolean(end && !end.use),
        });
      });
    });
  };
  if (me.up) {
    send(me, 'ff02::2', 'rs', 'RS: ルーターはいますか？', [['種類', 'ルーター要請 RS(ICMPv6 タイプ 133)'], ['送信元', me.ll], ['宛先', 'ff02::2(全ルーター)']], (to, tx) => {
      if (info.routers.some((x) => x.dev === to && portKey(to.id, x.iface.portId) === tx.to)) return { use: true, note: '自分は IPv6 ルーターなので、RA(ルーター広告)を返す' };
      if (to.type !== 'router') return { note: 'ルーターではないので捨てる' };
      const i = ifaces6(net, to).find((x) => portKey(to.id, x.portId) === tx.to && x.tag === tx.tag);
      if (!i) return { note: 'このインターフェースは IPv6 が動いていないので捨てる' };
      return { note: to.v6.routing ? 'RA を止めているので答えない(ipv6 nd ra suppress)' : 'ipv6 unicast-routing が無いので、ルーターとして答えない' };
    });
  }
  info.routers.forEach((x) => {
    const pre = x.prefixes.map((p) => `${p}/64`).join('、') || 'なし';
    send(x.iface, 'ff02::1', `ra-${x.dev.id}`, `RA: プレフィックスは ${pre}`, [
      ['種類', 'ルーター広告 RA(ICMPv6 タイプ 134)'], ['送信元', `${x.iface.ll}(これがゲートウェイになる)`], ['宛先', 'ff02::1(全ノード)'], ['プレフィックス', pre], ['フラグ', 'A=1(自分でアドレスを作ってよい) M=0 O=0'],
    ], (to) => {
      if (to === host) {
        const mine = me.addrs.filter((a) => x.prefixes.includes(fmt6(net6(parse6(a.ip), 64)))).map((a) => a.ip);
        return { use: true, note: mine.length ? `プレフィックスの後ろに、MAC から作った EUI-64 を付けて ${mine.join('、')} を自分のアドレスにする。デフォルトゲートウェイは送信元の ${x.iface.ll}` : `使える /64 のプレフィックスが無い。デフォルトゲートウェイだけ ${x.iface.ll} にする` };
      }
      return isHost(to) && to.v6 && to.v6.mode === 'auto' ? { use: true, note: '全員宛てなので、この機器もアドレスとゲートウェイを更新する' } : { note: '自動設定ではないので使わない' };
    });
  });
  if (me.addrs.length) return { success: true, message: `${host.name} が ${me.addrs.map((a) => a.ip).join('、')} を作りました` };
  b.nextStep();
  const k = portKey(host.id, host.ports[0].id);
  b.add({ fromKey: k, toKey: k, type: 'NDP', flow: 'rs', info: 'アドレスを作れない', note: `${info.message}。使えるのはリンクローカル ${me.ll} だけ`, frame: null, ip: null, l4: [], drop: true });
  return { success: false, message: info.message };
}

Object.assign(window.NetLogic, {
  parse6, fmt6, canon6, net6, kind6, eui64, solicited6, newV6If,
  ping6, traceRoute6, v6Interfaces, v6HostInfo, v6Routes, v6Neighbors, v6Main,
});
