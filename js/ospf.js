// OSPF の判定(画面には触らない)
//   device.ospf = { pid, routerId, networks: [{ network, wildcard, area }], passive: [IF名], passiveDefault, active: [IF名], defaultOriginate, refBw }
//   インターフェースの ospf = { cost, priority, hello, dead, type: 'point-to-point', area(ip ospf 1 area 0 で動かしたとき) }
//   インターフェースの ospfDr = 'DR' | 'BDR' | 'DROTHER'(今の役割。一度決まると、優先度を変えても交代しない)

const OSPF_REF_BW = 100; // 参照帯域幅(Mbps)。コスト = これ ÷ 線の速さ(1 より小さくはならない)

function normalizeOspf(device) {
  if (device.ospf) {
    const o = device.ospf;
    if (!Array.isArray(o.networks)) o.networks = [];
    if (!Array.isArray(o.passive)) o.passive = [];
    if (!Array.isArray(o.active)) o.active = [];
    o.passiveDefault = Boolean(o.passiveDefault);
    if (!Number.isInteger(o.refBw)) o.refBw = OSPF_REF_BW;
  }
}

// OSPF の network <アドレス> <ワイルドカード> area <番号>
function wildcardMatch(ip, network, wildcard) {
  if (![ip, network, wildcard].every(isValidIp)) return false;
  const care = ~ipToInt(wildcard) >>> 0;
  return ((ipToInt(ip) & care) >>> 0) === ((ipToInt(network) & care) >>> 0);
}

function normArea(a) {
  const t = String(a).trim();
  return isValidIp(t) ? String(ipToInt(t)) : String(Number(t));
}

function ospfIsPassive(o, ifName) {
  return o.passiveDefault ? !(o.active || []).includes(ifName) : (o.passive || []).includes(ifName);
}

// ルーターID: router-id の設定 → 無ければインターフェースの一番大きいIP
function ospfRouterId(device) {
  if (device.ospf && isValidIp(device.ospf.routerId)) return device.ospf.routerId;
  const ips = l3Interfaces(device).map((i) => i.ip).filter(isValidIp);
  if (!ips.length) return '0.0.0.0';
  return ips.reduce((x, y) => (ipToInt(y) > ipToInt(x) ? y : x));
}

// インターフェースの速さ(kbps)。束ねた口は足し算、VLAN の口(SVI)は 1 Gbps
function ospfIfKbps(net, r, portId) {
  const one = (p) => {
    const key = portKey(r.id, p.id);
    const peer = net.cables.get(key);
    const k = peer ? linkKbps(net, key, peer) : portMaxKbps(r, p);
    return Number.isFinite(k) ? k : portMaxKbps(r, p);
  };
  const phys = r.ports.find((p) => p.id === portId);
  if (phys) return one(phys);
  if (/^po\d+$/.test(portId)) {
    const members = r.ports.filter((p) => p.channel && `po${p.channel.group}` === portId && portStatus(net.devices, net.connections, r.id, p.id) === 'up');
    return members.reduce((s, p) => s + one(p), 0) || 100000;
  }
  return 1000000;
}

// 優先度が高い順。同じならルーターID が大きい順
const ospfBetter = (a, b) => b.prio - a.prio || ipToInt(b.rid) - ipToInt(a.rid);

/**
 * DR / BDR を決める。すでに DR がいれば交代しない。DR が抜けたら BDR が繰り上がる
 * 優先度 0 は、DR にも BDR にもならない
 */
function ospfElect(seg) {
  const able = seg.filter((x) => x.prio > 0).sort(ospfBetter);
  const was = (role) => able.find((x) => x.cfg.ospfDr === role) || null;
  let dr = was('DR');
  let bdr = was('BDR');
  if (!dr) {
    dr = bdr || able[0] || null;
    bdr = null;
  }
  if (!bdr) bdr = able.find((x) => x !== dr) || null;
  seg.forEach((x) => { Object.assign(x, { seg, dr, bdr, role: x === dr ? 'DR' : x === bdr ? 'BDR' : 'DROTHER' }); });
}

/**
 * OSPF の状態(ネットワーク全体)。makeNet の結果ごとに1回だけ計算する
 * ifs: OSPF が動いているインターフェース
 * adj: ネイバーの組 { a, b, full: FULL(2WAY で止まる組は false), spf: 経路の計算に使えるか }
 * issues: ネイバーになれない理由
 */
function ospfState(net) {
  if (net.ospfCache) return net.ospfCache;
  const ifs = [];
  const routers = net.devices.filter((d) => canRoute(d) && d.ospf);
  routers.forEach((r) => {
    const rid = ospfRouterId(r);
    l3Interfaces(r).filter((i) => isValidIp(i.mask)).forEach((i) => {
      const cfg = ifConfigOf(r, i.portId, i.tag) || {};
      const c = cfg.ospf || {};
      const nw = (r.ospf.networks || []).find((n) => wildcardMatch(i.ip, n.network, n.wildcard));
      if (c.area === undefined && !nw) return;
      const area = c.area === undefined ? nw.area : c.area;
      const hello = c.hello || 10;
      ifs.push({
        r,
        i,
        cfg,
        rid,
        area: normArea(area),
        areaText: String(area),
        byIf: c.area !== undefined,
        passive: ospfIsPassive(r.ospf, i.ifName),
        up: portStatus(net.devices, net.connections, r.id, i.portId) === 'up',
        cost: c.cost || Math.min(65535, Math.max(1, Math.floor(((r.ospf.refBw || OSPF_REF_BW) * 1000) / ospfIfKbps(net, r, i.portId)))),
        costSet: Boolean(c.cost),
        prio: Number.isInteger(c.priority) ? c.priority : 1,
        hello,
        dead: c.dead || hello * 4,
        p2p: c.type === 'point-to-point',
        role: null,
        dr: null,
        bdr: null,
        seg: null,
      });
    });
  });
  const adj = [];
  const issues = [];
  for (let x = 0; x < ifs.length; x++) {
    for (let y = x + 1; y < ifs.length; y++) {
      const a = ifs[x];
      const b = ifs[y];
      if (a.r === b.r || !a.up || !b.up || a.passive || b.passive) continue;
      if (net.ospfSkip === a.r.id || net.ospfSkip === b.r.id) continue;
      if (!sameSubnet(a.i.ip, a.i.mask, b.i.ip) && !sameSubnet(b.i.ip, b.i.mask, a.i.ip)) continue;
      const link = l2Search(net, portKey(a.r.id, a.i.portId), a.i.tag, ifaceTarget(b.i));
      if (!link) continue;
      const where = `${a.r.name} ${a.i.ifName} ↔ ${b.r.name} ${b.i.ifName}`;
      const issue = (text) => issues.push({ routers: [a.r.id, b.r.id], text: `${where}: ${text}` });
      if (a.i.mask !== b.i.mask) { issue(`サブネットマスクが違う(${a.i.mask} / ${b.i.mask})ためネイバーになれません`); continue; }
      if (a.area !== b.area) { issue(`エリア番号が違う(area ${a.areaText} / area ${b.areaText})ためネイバーになれません`); continue; }
      if (a.hello !== b.hello || a.dead !== b.dead) { issue(`Hello / Dead の間隔が違う(${a.hello}/${a.dead} 秒と ${b.hello}/${b.dead} 秒)ためネイバーになれません`); continue; }
      if (a.rid === b.rid) { issue(`ルーターIDが同じ(${a.rid})ためネイバーになれません`); continue; }
      const blocked = ospfAclBlock(a, b) || ospfAclBlock(b, a);
      if (blocked) { issue(blocked); continue; }
      const held = ipsgHeld(net, link, portKey(a.r.id, a.i.portId), a.i.tag, a.i.ip) || ipsgHeld(net, reversePath(link), portKey(b.r.id, b.i.portId), b.i.tag, b.i.ip);
      if (held) { issue(held.why); continue; }
      if (a.p2p !== b.p2p) issue('ネットワークの種類が違う(point-to-point と broadcast)ため、ネイバーは FULL でも経路が使えません');
      adj.push({ a, b, full: true, spf: a.p2p === b.p2p });
    }
  }
  // 同じセグメント(broadcast)ごとに DR / BDR を決める
  ifs.filter((x) => x.up && !x.p2p && net.ospfSkip !== x.r.id).forEach((start) => {
    if (start.seg) return;
    const seg = [start];
    for (let i = 0; i < seg.length; i++) {
      adj.filter((p) => p.a === seg[i] || p.b === seg[i]).forEach((p) => {
        const o = p.a === seg[i] ? p.b : p.a;
        if (!o.p2p && !seg.includes(o)) seg.push(o);
      });
    }
    ospfElect(seg);
    if (!seg[0].dr && seg.length > 1) {
      issues.push({ routers: seg.map((x) => x.r.id), text: `${seg.map((x) => `${x.r.name} ${x.i.ifName}`).join(' ↔ ')}: 全員が ip ospf priority 0 なので DR が決まらず、2WAY のまま経路を交換しません` });
    }
  });
  adj.forEach((p) => {
    if (p.a.p2p || p.b.p2p) return;
    p.full = [p.a.role, p.b.role].some((x) => x === 'DR' || x === 'BDR');
    p.spf = Boolean(p.a.dr);
  });
  // 片方だけ passive も、理由として出す
  routers.forEach((r) => {
    ifs.filter((x) => x.r === r && x.passive && x.up).forEach((x) => {
      issues.push({ routers: [r.id], text: `${r.name} ${x.i.ifName} は passive-interface のため Hello を送りません(このインターフェースではネイバーを作りません)` });
    });
  });
  net.ospfCache = { ifs, adj, issues };
  return net.ospfCache;
}

// 受け取る側の ACL(in)が OSPF の Hello を止めていないか
function ospfAclBlock(x, from) {
  if (!x.cfg.aclIn) return null;
  const v = aclEvaluate(x.r, x.cfg.aclIn, { proto: 'ospf', src: from.i.ip, dst: '224.0.0.5' });
  if (v.permit) return null;
  return `${x.r.name} ${x.i.ifName} の ACL ${x.cfg.aclIn}(in)が OSPF の Hello(${from.i.ip} → 224.0.0.5)を拒否しているためネイバーになれません`;
}

/**
 * 今の役割(DR / BDR)を覚えておく。構成が変わるたびに呼ぶ
 * skipId: このルーターがいない間に選び直す(clear ip ospf process)
 */
function updateOspf(devices, connections, skipId) {
  if (!devices.some((d) => l3Configs2(d).some(({ cfg }) => cfg.ospfDr) || (d.ospf && canRoute(d)))) return;
  const net = makeNet(devices, connections);
  if (skipId) net.ospfSkip = skipId;
  const now = new Map(ospfState(net).ifs.filter((x) => x.role).map((x) => [x.cfg, x.role]));
  devices.forEach((d) => l3Configs2(d).forEach(({ cfg }) => {
    if (now.has(cfg)) cfg.ospfDr = now.get(cfg);
    else delete cfg.ospfDr;
  }));
}

const l3Configs2 = (d) => (d.type === 'router' || isL3Switch(d) ? l3Configs(d) : []);

// OSPF を起動し直す: このルーターが抜けている間に、BDR が DR に繰り上がる。戻ってきても取り返さない
function restartOspf(devices, connections, routerId) {
  updateOspf(devices, connections, routerId);
  updateOspf(devices, connections);
}

// OSPF で覚えたルート(コスト = 通るインターフェース(出口側)のコストの合計。同じコストの道は全部載せる)
function ospfRoutes(net, router) {
  const s = ospfState(net);
  if (!s.ifs.some((x) => x.r.id === router.id)) return [];
  const dist = new Map([[router.id, 0]]);
  const first = new Map([[router.id, []]]); // ルーター → 最初の1歩(同じコストなら何通りも)
  const join = (list, add) => add.forEach((f) => { if (!list.some((x) => x.nextHop === f.nextHop)) list.push(f); });
  const done = new Set();
  for (;;) {
    const u = [...dist.keys()].filter((id) => !done.has(id)).sort((a, b) => dist.get(a) - dist.get(b))[0];
    if (!u) break;
    done.add(u);
    s.adj.filter((p) => p.spf).forEach((p) => {
      [[p.a, p.b], [p.b, p.a]].forEach(([x, y]) => {
        if (x.r.id !== u || done.has(y.r.id)) return;
        const d = dist.get(u) + x.cost;
        const hop = u === router.id ? [{ nextHop: y.i.ip, outIf: x.i.ifName, area: x.area }] : first.get(u);
        const old = dist.has(y.r.id) ? dist.get(y.r.id) : Infinity;
        if (d < old) {
          dist.set(y.r.id, d);
          first.set(y.r.id, hop.slice());
        } else if (d === old) join(first.get(y.r.id), hop);
      });
    });
  }
  const connected = upInterfaces(net, router)
    .map((i) => `${intToIp((ipToInt(i.ip) & ipToInt(i.mask)) >>> 0)}/${i.mask}`);
  const best = new Map();
  const offer = (network, mask, metric, far, hops, codeOf) => {
    const key = `${network}/${mask}`;
    const cur = best.get(key);
    // 同じエリアの中の道(O)を、ほかのエリアの道(O IA)より先に選ぶ。その次がコスト
    const rank = [codeOf(hops[0]) === 'O IA' ? 1 : 0, metric, far];
    const c = cur ? rank.map((v, i) => v - cur.rank[i]).find((v) => v !== 0) || 0 : -1;
    if (c > 0) return;
    if (c < 0) best.set(key, { rank, network, mask, metric, code: codeOf(hops[0]), hops: hops.slice() });
    else join(cur.hops, hops);
  };
  s.ifs.forEach((x) => {
    if (x.r.id === router.id || !dist.has(x.r.id) || !x.up) return;
    const network = intToIp((ipToInt(x.i.ip) & ipToInt(x.i.mask)) >>> 0);
    if (connected.includes(`${network}/${x.i.mask}`)) return;
    offer(network, x.i.mask, dist.get(x.r.id) + x.cost, 0, first.get(x.r.id), (f) => (f.area === x.area ? 'O' : 'O IA'));
  });
  // default-information originate: デフォルトルートを持つルーターが OSPF で配る(E2 のコストは、どこから見ても 1)
  net.devices.filter((d) => canRoute(d) && d.ospf && d.ospf.defaultOriginate && d.id !== router.id && dist.has(d.id)).forEach((d) => {
    if (!validStaticRoutes(d).some((r) => r.code === 'S*' && routeUsable(net, d, r))) return;
    offer('0.0.0.0', '0.0.0.0', 1, dist.get(d.id), first.get(d.id), () => 'O*E2');
  });
  return [...best.values()].flatMap((b) => b.hops.slice(0, 4).map((f) => ({ network: b.network, mask: b.mask, nextHop: f.nextHop, iface: f.outIf, metric: b.metric, code: b.code, ad: 110 })));
}

/**
 * show ip ospf neighbor / interface 用
 * @returns { enabled, routerId, neighbors: [{ rid, ip, ifName, role, full, prio, name }], interfaces: [...], issues: [文字列] }
 */
function ospfInfo(devices, connections, routerId) {
  const r = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  const s = ospfState(net);
  const neighbors = [];
  s.adj.forEach((p) => {
    [[p.a, p.b], [p.b, p.a]].forEach(([me, nb]) => {
      if (me.r.id !== routerId) return;
      neighbors.push({ rid: nb.rid, ip: nb.i.ip, ifName: me.i.ifName, role: nb.p2p ? '' : nb.role, full: p.full, prio: nb.prio, dead: me.dead, name: nb.r.name });
    });
  });
  const who = (x) => (x ? { rid: x.rid, ip: x.i.ip, name: x.r.name } : null);
  const interfaces = s.ifs.filter((x) => x.r.id === routerId).map((x) => ({
    ifName: x.i.ifName,
    ip: x.i.ip,
    mask: x.i.mask,
    area: x.areaText,
    byIf: x.byIf,
    passive: x.passive,
    up: x.up,
    cost: x.cost,
    costSet: x.costSet,
    prio: x.prio,
    hello: x.hello,
    dead: x.dead,
    p2p: x.p2p,
    role: !x.up ? 'DOWN' : x.p2p ? 'P2P' : x.role,
    dr: who(x.dr),
    bdr: who(x.bdr),
    // 今 DR を選び直したら、だれになるか(優先度を変えても交代していないときの案内用)
    ideal: x.seg ? who(x.seg.filter((y) => y.prio > 0).sort(ospfBetter)[0]) : null,
    nbrs: s.adj.filter((p) => p.a === x || p.b === x).length,
    full: s.adj.filter((p) => p.full && (p.a === x || p.b === x)).length,
  }));
  return {
    enabled: Boolean(r && r.ospf),
    routerId: r ? ospfRouterId(r) : '0.0.0.0',
    neighbors,
    interfaces,
    issues: s.issues.filter((x) => x.routers.includes(routerId)).map((x) => x.text),
  };
}

Object.assign(window.NetLogic, { wildcardMatch, ospfInfo, updateOspf, restartOspf, ospfIsPassive });
