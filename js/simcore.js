/*
 * simcore.js
 * シミュレーションモードのロジック(DOM は触らない)
 * network.js の判定結果(ポートの列)と、ルーターの判断の記録(simTrace)から、
 * 「1区間 = 1イベント」のパケットの流れを組み立てる。
 *
 * イベント: {
 *   step          同じ番号のものは同時に動く(ブロードキャスト)
 *   from, to      { id, key }。drop(捨てた・止まった)のときは from = to
 *   type          ARP | ICMP | TCP | DNS | DHCP | NDP | ICMPv6 | EAPOL | RADIUS
 *   info          一覧に出す短い説明
 *   note          受け取った機器が何をしたか
 *   frame         { src, dst, srcName, dstName, tag, medium }。衛星区間などは null
 *   ip            { src, dst, ttl, proto, v6 }
 *   l4            [[項目, 値], ...]
 *   flow          同じ流れ(前のイベントと見比べるため)の名前
 *   drop          止まった理由があるとき true
 * }
 */

const SIM_BCAST = 'ff:ff:ff:ff:ff:ff';

function simPortName(net, key) {
  const { dev, port } = getPort(net, key);
  if (!dev) return '';
  if (port) return port.name;
  const m = portIdFromPortKey(key).match(/^vlan(\d+)$/);
  return m ? `Vlan${m[1]}` : portIdFromPortKey(key).replace(/^po/, 'Po');
}

function simDev(net, key) {
  return net.deviceMap.get(deviceIdFromPortKey(key));
}

function simMac(dev, portId) {
  return isHost(dev) ? dev.mac : ifaceMac(dev.id, portId);
}

function simIfaces(dev) {
  return isHost(dev) ? [hostIface(dev)] : l3Interfaces(dev);
}

// 仮想 IP(HSRP)も含めた、機器のインターフェース
function simIfacesV(net, dev) {
  return simIfaces(dev).concat(hsrpVips(net).filter((v) => v.deviceId === dev.id));
}

// 初期 TTL: Windows の PC は 128、ルーター・スイッチは 255
function simStartTtl(dev) {
  if (dev.type === 'internet') return 116; // 途中で減ってから届く分
  return isHost(dev) ? 128 : 255;
}

// ip が HSRP の仮想 IP なら、そのインターフェース(Active のルーター)
function simVip(net, ip) {
  return hsrpVips(net).find((v) => v.ip === ip) || null;
}

// 仮想 IP のグループに入っているが、今は Active ではないルーターか
function simHsrpPeer(net, dev, ip) {
  return Boolean(simVip(net, ip)) && hsrpState(net).rows.some((x) => x.r === dev && x.g.vip === ip && x.state !== 'Active');
}

function simPsecWhy(port) {
  return `送信元の MAC がポートセキュリティで許可していないアドレス(${port.name}: 最大 ${port.psec.max} 個、違反時 ${port.psec.violation})`;
}

/**
 * ブロードキャストが届く範囲。スイッチは受け取ったポート以外の、同じ VLAN のポート全部に流す
 * frame.arp: ARP の中身 { ip, mac }。検査(DAI)をしているスイッチで、捨てるかどうかを見る(js/arp.js)
 * dhcp: PC からの DHCP なら true。DHCP スヌーピングのスイッチは、信頼ポートにだけ流す(js/snoop.js)
 * @returns [[{ from, to, tag, state, vlan }]] 段ごと。state: relay(スイッチが受けて流す) / air(AP・WLC・CAPWAP の途中) / end(端末・ルーター) / drop
 */
function simFlood(net, startKey, startTag, frame, dhcp) {
  const layers = [];
  const visited = new Set();
  const srcMac = keyMac(net, startKey);
  const isBundled = (devId, portId) => ecGroupOf(net, portKey(devId, portId));
  // 束ねた線のうち、ブロードキャストを出す1本(負荷分散の方式で決まる)
  const lane = (devId, group) => {
    const pick = ecPick(net, devId, group, { srcMac, dstMac: SIM_BCAST, ...frame });
    return (pick ? pick.port : ecActive(net, devId, group)[0]).id;
  };
  // スイッチから出す。束ねたポートは1本だけ使い、受け取った束には返さない
  const fanOut = (sw, vlan, inPortId) => {
    const out = [];
    const used = new Set();
    const inGroup = inPortId ? isBundled(sw.id, inPortId) : null;
    if (inGroup != null) used.add(inGroup);
    sw.ports.forEach((p) => {
      if (p.id === inPortId) return;
      const outKey = portKey(sw.id, p.id);
      const peer = net.cables.get(outKey);
      if (!peer) return;
      const tag = switchEgress(p, vlan);
      if (tag === undefined || l2PortBlocked(net, sw, p.id, vlan)) return;
      if (dhcp && snoopOn(sw, vlan) && !snoopTrusted(sw, p)) return;
      const g = isBundled(sw.id, p.id);
      if (g != null) {
        if (used.has(g) || p.id !== lane(sw.id, g)) return;
        used.add(g);
      }
      out.push({ from: outKey, to: peer, tag });
    });
    return out;
  };

  let layer = isSviKey(net, startKey)
    ? fanOut(simDev(net, startKey), Number(portIdFromPortKey(startKey).slice(4)), null)
    : (net.links.get(startKey) || []).map((to) => ({ from: startKey, to, tag: startTag }));
  if (isPoKey(net, startKey)) { // L3 の Port-channel: 束ねたうちの1本だけ使う
    const swId = deviceIdFromPortKey(startKey);
    layer = poPorts(net, startKey).filter((p) => p.id === lane(swId, Number(portIdFromPortKey(startKey).slice(2)))).map((p) => portKey(swId, p.id)).map((from) => ({ from, to: net.cables.get(from), tag: startTag }));
  }
  // WLC・AP 自身が送るときは、自分の先にいる Wi-Fi の端末にも流す
  if (isPhone(simDev(net, startKey))) layer.push(...[phonePass(net, simDev(net, startKey), portIdFromPortKey(startKey), startTag)].filter(Boolean).map((x) => ({ from: x.from, to: x.to, tag: null })));
  if (isAirDevice(simDev(net, startKey))) layer.push(...airFlood(net, { to: startKey, tag: startTag }).next);

  while (layer.length) {
    const next = [];
    const cur = [];
    layer.forEach((tx) => {
      const id = `${tx.to}|${tx.tag}${tx.tun ? `|${tx.tun.arrive.ap.id}|${tx.tun.arrive.dir}` : ''}`;
      if (visited.has(id)) return;
      visited.add(id);
      const { dev, port } = getPort(net, tx.to);
      if (!dev || !port) return;
      if (tx.tun || isAirDevice(dev)) { // CAPWAP で運ばれている途中・AP や WLC に着いた(js/wlan.js)
        const r = airFlood(net, tx);
        const at = { ...tx, state: r.state, airNote: r.airNote, deliver: r.deliver };
        cur.push(at);
        next.push(...r.next.map((x) => ({ ...x, prev: at })));
        return;
      }
      if (isPhone(dev)) { // 電話の中の小さなスイッチ(js/voice.js)
        const r = phoneFlood(net, dev, port, tx);
        cur.push(r.at);
        if (r.next) next.push({ from: r.next.from, to: r.next.to, tag: null, prev: r.at });
        return;
      }
      if (dev.type !== 'switch' || port.routed) {
        cur.push({ ...tx, state: 'end' });
        return;
      }
      const vlan = switchIngress(dev, port, tx.tag);
      if (vlan === undefined) {
        cur.push({ ...tx, state: 'drop', why: tx.tag != null && port.mode !== 'trunk' ? 'アクセスポートなのにタグ付きで届いた' : 'この VLAN を通さないポート(または VLAN が無い)' });
        return;
      }
      const blk = l2PortBlocked(net, dev, port.id, vlan);
      if (blk) {
        const why = { blocked: 'STP でブロック中のポート', rootinc: 'ルートガードが止めているポート(root-inconsistent)', loopinc: 'ループガードが止めているポート(loop-inconsistent)', suspended: 'EtherChannel の設定違いで止まっているポート', storm: 'ループでストームが起きている', dot1x: `802.1X の認証が済んでいないポート(${port.name})。EAPOL 以外は通さない` }[blk] || blk;
        cur.push({ ...tx, state: 'drop', vlan, why });
        return;
      }
      if (srcMac && psecBlocked(dev, port, srcMac)) {
        cur.push({ ...tx, state: 'drop', vlan, why: simPsecWhy(port) });
        return;
      }
      const held = frame.arp && daiJudge(net, dev, port, vlan, frame.arp).why;
      if (held) {
        cur.push({ ...tx, state: 'drop', vlan, why: held });
        return;
      }
      const snoop = dhcp && snoopOn(dev, vlan);
      const got = snoop ? snoopReceive(dev, port, vlan, tx.opt82) : { drop: '', opt82: tx.opt82 };
      if (got.drop) {
        cur.push({ ...tx, state: 'drop', vlan, why: `DHCP スヌーピング: ${got.drop}` });
        return;
      }
      const relay = { ...tx, state: 'relay', vlan, snoop, add82: got.opt82 && got.opt82 !== tx.opt82 };
      cur.push(relay);
      next.push(...fanOut(dev, vlan, port.id).map((x) => ({ ...x, prev: relay, opt82: got.opt82 })));
    });
    if (cur.length) layers.push(cur);
    layer = next;
  }
  return layers;
}

// 経路のうち、機器から機器へ動くところだけ取り出す
function simTxOf(net, path) {
  const list = [];
  for (let i = 0; i + 1 < path.length; i++) {
    if (deviceIdFromPortKey(path[i]) !== deviceIdFromPortKey(path[i + 1])) {
      // l3: 着いたスイッチの中で IP として受け取るインターフェース(SVI / routed port / L3 の Port-channel)。L2 で通り抜けるだけなら null
      const arrived = (getPort(net, path[i + 1]).port || {}).routed ? receiverKey(net, path[i + 1]) : null;
      list.push({ from: path[i], to: path[i + 1], l3: arrived });
    } else if (list.length && !list[list.length - 1].l3 && (isSviKey(net, path[i + 1]) || isPoKey(net, path[i + 1])
      || (i + 2 === path.length && (isPhone(simDev(net, path[i + 1])) || isAirDevice(simDev(net, path[i + 1])))))) list[list.length - 1].l3 = path[i + 1]; // WLC 自身宛てが、トンネルで着いたときも同じ
  }
  return list;
}

// スイッチを通るごとの VLAN とタグを付ける
function simTagSegment(net, seg, startTag, startKey) {
  let tag = startTag;
  if (isSviKey(net, startKey)) {
    const { port } = getPort(net, seg[0].from);
    const t = switchEgress(port, Number(portIdFromPortKey(startKey).slice(4)));
    tag = t === undefined ? null : t;
  }
  seg.forEach((tx, i) => {
    tx.tag = tag == null ? null : tag;
    const { dev, port } = getPort(net, tx.to);
    if (isAirDevice(dev)) tag = airOutTag(net, seg, i);
    if (dev.type !== 'switch') return;
    tx.vlan = switchIngress(dev, port, tx.tag);
    const nx = seg[i + 1];
    if (!nx) return;
    const t = switchEgress(getPort(net, nx.from).port, tx.vlan);
    tag = t === undefined ? null : t;
    tx.outTag = tag;
  });
}

// 1回分のシミュレーションの組み立て役
function simBuilder(net, opts) {
  const events = [];
  let step = 0;
  const arpKnown = new Set(); // "機器ID|IP"
  const label = (dev) => (dev ? dev.name : '?');
  const macOwner = new Map();
  net.devices.forEach((d) => {
    if (isHost(d)) macOwner.set(d.mac, d.name);
    else simIfaces(d).forEach((i) => macOwner.set(simMac(d, i.portId), `${d.name} ${simPortName(net, portKey(d.id, i.portId))}`));
  });
  hsrpVips(net).forEach((v) => macOwner.set(v.mac, `${simDev(net, portKey(v.deviceId, v.portId)).name} の仮想 MAC(HSRP グループ ${v.hsrp})`));
  net.devices.forEach((d) => ifaces6(net, d).forEach((i) => { if (!macOwner.has(i.mac)) macOwner.set(i.mac, isHost(d) ? d.name : `${d.name} ${simPortName(net, portKey(d.id, i.portId))}`); }));
  const mcastNames = { '01:80:c2:00:00:03': 'PAE グループ(EAPOL 専用)', '33:33:00:00:00:01': '全ノード(ff02::1)', '33:33:00:00:00:02': '全ルーター(ff02::2)' };
  const nameOf = (mac) => (mac === SIM_BCAST ? '全員(ブロードキャスト)' : macOwner.get(mac) || mcastNames[mac] || (mac.startsWith('33:33:') ? '要請ノードマルチキャスト' : ''));

  const mkFrame = (src, dst, tag, key) => ({
    src,
    dst,
    srcName: nameOf(src),
    dstName: nameOf(dst),
    tag: tag == null ? null : tag,
    medium: portIdFromPortKey(key) === 'wlan' || (isHost(simDev(net, key)) && simDev(net, key).conn === 'wifi') ? 'Wi-Fi' : 'Ethernet',
  });
  // CAPWAP で包まれている区間は、外側のヘッダーを frame / ip に、端末のパケットを inner に入れる
  const wrap = (e) => {
    const { tx, ...ev } = e;
    if (tx && tx.passNote) Object.assign(ev, { note: `${ev.note}。${tx.passNote}`, discard: false });
    if (!tx || !tx.outer) return ev;
    const o = tx.outer;
    return {
      ...ev,
      flow: `${ev.flow}-cw`,
      info: `[CAPWAP] ${ev.info}`,
      inner: { type: ev.type, frame: { ...ev.frame, tag: null, medium: 'Wi-Fi' }, ip: ev.ip, l4: ev.l4 },
      frame: mkFrame(o.srcMac, o.dstMac, tx.tag, ev.fromKey),
      ip: { src: o.src, dst: o.dst, ttl: o.ttl, proto: 'UDP(17)' },
      l4: o.up ? [['送信元ポート', 5248], ['宛先ポート', '5247(CAPWAP データ)']] : [['送信元ポート', '5247(CAPWAP データ)'], ['宛先ポート', 5248]],
    };
  };
  const flip = (tx) => ({ ...tx, from: tx.to, to: tx.from, outer: tx.outer ? { ...tx.outer, src: tx.outer.dst, dst: tx.outer.src, srcMac: tx.outer.dstMac, dstMac: tx.outer.srcMac, up: !tx.outer.up } : null });
  // 来た区間を逆に戻る(トンネルはまだ広げていない seg を渡す)
  // 束ねた区間の線は、返事を送る側のスイッチが選び直す。f: 返事のフレームのアドレス
  const goBack = (seg, f) => airExpand(net, seg.slice().reverse().map((x) => {
    const group = ecGroupOf(net, x.to);
    const pick = group === null ? null : ecPick(net, deviceIdFromPortKey(x.to), group, f);
    const from = pick ? portKey(deviceIdFromPortKey(x.to), pick.port.id) : x.to;
    return { from, to: pick ? net.cables.get(from) : x.from, tag: x.tag };
  }));
  // 束に出すときの説明(どの線を、なぜ選んだか)
  const laneNote = (key, srcMac, dstMac, ip) => {
    const group = ecGroupOf(net, key);
    const pick = group === null ? null : ecPick(net, deviceIdFromPortKey(key), group, { srcMac, dstMac, srcIp: ip && ip.src, dstIp: ip && ip.dst });
    return pick && pick.port.id === portIdFromPortKey(key) ? pick : null;
  };
  const add = (x) => { const e = wrap(x); events.push({ step, ...e, from: { id: deviceIdFromPortKey(e.fromKey), key: e.fromKey, port: simPortName(net, e.fromKey) }, to: { id: deviceIdFromPortKey(e.toKey), key: e.toKey, port: simPortName(net, e.toKey) } }); };
  const nextStep = () => { step += 1; };

  const txOf = (path) => simTxOf(net, path);
  const tagSegment = (seg, startTag, startKey) => simTagSegment(net, seg, startTag, startKey);

  const switchNote = (tx, nx, dstMac, learnMac, srcMac, ip) => {
    const inName = simPortName(net, tx.to);
    const outName = simPortName(net, nx.from);
    const lane = laneNote(nx.from, srcMac, dstMac, ip);
    const parts = [];
    if (learnMac) parts.push(`${inName} に ${nameOf(learnMac) || learnMac} がいると覚える(MAC アドレステーブル)`);
    parts.push(`VLAN ${tx.vlan} の MAC アドレステーブルで宛先 ${nameOf(dstMac) || dstMac} を探し、${lane ? `Po${ecGroupOf(net, nx.from)}` : outName} だけに出す`);
    if (lane) parts.push(`束のどの線にするかは ${lane.text}`);
    if (tx.tag == null && tx.outTag != null) parts.push(`トランクなので VLAN ${tx.outTag} のタグを付ける`);
    if (tx.tag != null && tx.outTag == null) parts.push('タグを外す');
    return parts.join('。');
  };

  // ---- ARP ----

  /**
   * ARP で next hop の MAC を調べる。seg があれば返事が来る経路、無ければ誰も答えない
   * v6: IPv6 のときは { me: 送信元アドレス }。ARP の代わりに NDP(NS / NA)を使う
   */
  const arpKey = (devId, ip, portId, v6) => `${devId}|${ip}${v6 ? `|${portId}` : ''}`;
  const arpWords = (nh, v6, me, srcMac) => {
    if (!v6) {
      return {
        type: 'ARP', dstMac: SIM_BCAST, ip: null, info: `${nh} の MAC を教えて(全員へ)`, reply: '', table: 'ARP テーブル',
        l4: [['種類', 'ARP Request(1)'], ['送信元', `${me} / ${srcMac}`], ['探しているIP', nh], ['宛先MAC', '00:00:00:00:00:00(まだ分からない)']],
        cast: '宛先が全員(ブロードキャスト)なので', kind: 'ARP Reply(2)',
      };
    }
    const group = solicited6(parse6(nh));
    return {
      type: 'NDP', dstMac: mcastMac6(parse6(group)), ip: { src: me, dst: group, ttl: 255, proto: 'ICMPv6(58)', v6: true },
      info: `NS: ${nh} の MAC を教えて`, reply: 'NA: ', table: '近隣キャッシュ',
      l4: [['種類', '近隣要請 NS(ICMPv6 タイプ 135)'], ['送信元', `${me} / ${srcMac}`], ['宛先', `${group}(要請ノードマルチキャスト)`], ['探しているアドレス', nh]],
      cast: '宛先がマルチキャストなので', kind: '近隣広告 NA(ICMPv6 タイプ 136)',
    };
  };
  const arp = (dev, outIf, nh, seg, dstMac, v6) => {
    if (!opts.arp || arpKnown.has(arpKey(dev.id, nh, outIf.portId, v6))) return true;
    const startKey = portKey(dev.id, outIf.portId);
    const srcMac = simMac(dev, outIf.portId);
    const me = v6 ? v6.me : outIf.realIp || outIf.ip;
    const w = arpWords(nh, v6, me, srcMac);
    const backIp = v6 ? { src: nh, dst: me, ttl: 255, proto: 'ICMPv6(58)', v6: true } : null;
    const targetKey = seg ? airExpand(net, seg).slice(-1)[0].to : null;
    const targetDevId = targetKey ? deviceIdFromPortKey(targetKey) : null;
    const lost = []; // 届いたのに、返事が途中のスイッチ(ポートセキュリティ・ARP の検査)で捨てられるもの { mac, chain, why }
    const mine = v6 ? null : { ip: me, mac: srcMac };
    const liars = v6 ? [] : arpSpoofers(net).filter((a) => a.arpSpoof.ip === nh && a !== dev);
    const fooled = liars.some((a) => a.id === targetDevId); // 本物ではなく、なりすましの返事を信じてしまうとき
    // tx の先にいる機器(MAC は mac)の返事が、来た道を戻る途中で捨てられるなら lost に入れる
    const backLost = (tx, mac) => {
      const chain = [];
      for (let t = tx; t; t = t.prev) chain.push(t);
      const why = (t) => {
        const f = getPort(net, t.from);
        if (t.outer || f.dev.type !== 'switch' || !f.port || f.port.routed) return '';
        if (psecBlocked(f.dev, f.port, mac)) return simPsecWhy(f.port);
        const vlan = t.prev ? t.prev.vlan : isSviKey(net, startKey) ? Number(portIdFromPortKey(startKey).slice(4)) : null;
        return v6 ? '' : daiJudge(net, f.dev, f.port, vlan, { ip: nh, mac }).why;
      };
      const at = chain.findIndex((t) => why(t));
      if (at >= 0 && !lost.some((x) => x.mac === mac)) lost.push({ mac, chain: chain.slice(0, at + 1), why: why(chain[at]) });
      return at >= 0;
    };
    simFlood(net, startKey, outIf.tag == null ? null : outIf.tag, { dstMac: w.dstMac, srcIp: w.ip && w.ip.src, dstIp: w.ip && w.ip.dst, arp: mine }).forEach((layer) => {
      nextStep();
      layer.forEach((tx) => {
        const to = simDev(net, tx.to);
        let note;
        const owner = (tx.state === 'end' || (tx.state === 'air' && !tx.outer)) && (v6 ? ifaces6(net, to) : simIfacesV(net, to)).find((i) => (v6 ? has6(i, parse6(nh)) : i.ip === nh) && portKey(to.id, i.portId) === receiverKey(net, tx.to));
        const isTarget = to.id === targetDevId && tx.to === targetKey && (!tx.outer || tx.deliver);
        const liar = tx.state !== 'drop' && liars.includes(to) && (tx.state === 'end' || tx.deliver);
        const stopped = !isTarget && (liar || (owner && !seg)) && backLost(tx, liar ? to.mac : owner.mac || simMac(to, owner.portId));
        const hit = isTarget || Boolean(owner && !seg && stopped);
        if (liar) note = `なりすまし: 本当は ${to.ports[0].ip || 'IP なし'} なのに、「${nh} は自分」と、自分の MAC ${to.mac} で返事をする`;
        else if (owner && fooled) note = `本物。返事はするが、${simDev(net, targetKey).name} が嘘の返事を送り続けるので、すぐに上書きされる`;
        else if (tx.state === 'drop') note = `捨てる: ${tx.why}`;
        else if (hit) note = `「${nh} は自分${simVip(net, nh) ? '(HSRP の Active)。仮想 MAC で答える' : ''}」。${me} の MAC も覚えて、返事をする`;
        else if (tx.state === 'relay') note = `${v6 ? '' : daiNote(net, tx.to, tx.vlan, mine)}${w.cast}、VLAN ${tx.vlan} のほかのポート全部に流す`;
        else if (tx.state === 'air') note = tx.airNote;
        else if (v6) note = '自分が聞いているマルチキャストではないので、NIC の段階で捨てる(ARP と違って、関係ない機器の CPU を使わない)';
        else note = simHsrpPeer(net, to, nh) ? `${nh} は HSRP の仮想 IP。自分は Active ではないので答えない` : `${nh} は自分ではないので捨てる`;
        add({
          tx, fromKey: tx.from, toKey: tx.to, type: w.type, flow: `arp-${dev.id}-${nh}`,
          info: w.info, note,
          frame: mkFrame(srcMac, w.dstMac, tx.tag, tx.from), ip: w.ip, l4: w.l4,
          discard: tx.state === 'drop' || (tx.state === 'end' && !hit && !liar && !(owner && fooled)),
        });
      });
    });
    lost.forEach((x) => {
      x.chain.map(flip).forEach((tx, i, all) => {
        nextStep();
        const last = i === all.length - 1;
        add({
          tx, fromKey: tx.from, toKey: tx.to, type: w.type, flow: `arpr-${dev.id}-${nh}`, info: `${w.reply}${nh} は ${x.mac}`,
          note: last ? `捨てる: ${x.why}` : simDev(net, tx.to).type !== 'switch' ? 'PC のいる方へ送り返す' : `MAC アドレステーブルを見て ${simPortName(net, all[i + 1].from)} だけに出す`,
          frame: mkFrame(x.mac, srcMac, tx.tag, tx.from), ip: backIp, discard: last,
          l4: [['種類', w.kind], ['送信元', `${nh} / ${x.mac}`], ['宛先', `${me} / ${srcMac}`]],
        });
      });
    });
    if (!seg) return false;
    // 返事はユニキャスト(来た道を戻る)
    const back = goBack(seg, { srcMac: dstMac, dstMac: srcMac, srcIp: backIp && backIp.src, dstIp: backIp && backIp.dst });
    back.forEach((tx, i) => {
      nextStep();
      const last = i === back.length - 1;
      const { dev: via, port: viaPort } = getPort(net, tx.to);
      const checked = v6 || last || via.type !== 'switch' || !viaPort ? '' : daiNote(net, tx.to, switchIngress(via, viaPort, tx.tag), { ip: nh, mac: dstMac });
      add({
        tx, fromKey: tx.from, toKey: tx.to, type: w.type, flow: `arpr-${dev.id}-${nh}`,
        info: `${w.reply}${nh} は ${dstMac}`,
        note: last ? `${nh} = ${dstMac} を${v6 ? '' : ' '}${w.table}に覚える。${fooled ? '嘘だと気づけないので、このあとのパケットを偽物に送ってしまう' : 'これで本来のパケットを送れる'}` : tx.airNote || `${checked}MAC アドレステーブルを見て ${simPortName(net, back[i + 1].from)} だけに出す`,
        frame: mkFrame(dstMac, srcMac, tx.tag, tx.from), ip: backIp,
        l4: [['種類', w.kind], ['送信元', `${nh} / ${dstMac}`], ['宛先', `${me} / ${srcMac}`]],
      });
    });
    arpKnown.add(arpKey(dev.id, nh, outIf.portId, v6));
    if (targetDevId) arpKnown.add(arpKey(targetDevId, me, portIdFromPortKey(targetKey), v6));
    return true;
  };

  // ---- IP パケットの片道 ----

  // 送信元の機器が使うインターフェースと次の宛先。ルーターは記録(outs)、端末・スイッチは自分の設定から
  const egressOf = (dev, fromKey, endKey, pkt, outs) => {
    const o = outs.get(dev.id);
    if (o) return { outIf: o.outIf, nh: o.nh, how: o.how, pkt: o.pkt };
    if (isHost(dev) || (dev.type === 'switch' && !canRoute(dev))) {
      const outIf = isHost(dev) ? hostIface(dev) : switchSrcIf(dev, pkt.dst);
      if (!outIf) return null;
      const near = sameSubnet(outIf.ip, outIf.mask, pkt.dst);
      const gw = isHost(dev) ? dev.gateway : dev.ios && dev.ios.defaultGateway;
      return { outIf, nh: near ? pkt.dst : gw, how: near ? '同じネットワークなので直接送る' : `別のネットワークなのでデフォルトゲートウェイ ${gw} に渡す` };
    }
    // 記録が無い(WS3 から LAN へ戻るときなど): 両端のインターフェースから決める
    if (!fromKey || !endKey) return null;
    const mine = simIfaces(dev).filter((i) => i.portId === portIdFromPortKey(fromKey));
    const peers = simIfaces(simDev(net, endKey)).filter((i) => i.portId === portIdFromPortKey(endKey));
    for (const a of mine) {
      const b = peers.find((x) => sameSubnet(a.ip, a.mask, x.ip));
      if (b) return { outIf: a, nh: b.ip, how: 'つながっているネットワークの宛先' };
    }
    return mine.length && peers.length ? { outIf: mine[0], nh: peers[0].ip, how: '' } : null;
  };

  /**
   * ph: { path, pkt: { src, dst }, trace: [記録], rewrite: { 機器ID: { src, dst, why } }, type, info, l4(pkt), proto, flow,
   *       ttl, okNote(最後に受け取った機器の動き), fail(失敗の理由) }
   */
  const walk = (ph) => {
    const outs = new Map();
    (ph.trace || []).forEach((t) => { if (t.outIf) outs.set(t.dev, t); });
    const path = ph.path && ph.path.length ? ph.path : [];
    const list = txOf(path);
    let cut = false; // 途中のスイッチの IP ソースガードで捨てられた
    let pkt = { ...ph.pkt };
    const firstDev = path.length ? simDev(net, path[0]) : null;
    let ttl = ph.ttl || (firstDev ? simStartTtl(firstDev) : 128);
    let hopped = false; // 送信元の機器を出たか
    let i = 0;
    let lastKey = path[0];
    // IPv6 は、使うインターフェースと次の宛先がすべて記録(trace)に入っている
    const egress = ph.v6 ? (d) => outs.get(d.id) || null : egressOf;
    const v6Of = (outIf) => (ph.v6 ? { me: has6(outIf, parse6(pkt.src)) ? pkt.src : outIf.ll } : null);

    // 次の区間の宛先 MAC(HSRP の仮想 IP に渡すなら仮想 MAC)
    const frameDst = (eg, endDev, endKey) => {
      const vip = eg && simVip(net, eg.nh);
      return vip && vip.deviceId === endDev.id ? vip.mac : simMac(endDev, portIdFromPortKey(endKey));
    };

    // 中継する機器の動き。pre: ルートを探す前(宛先の NAT) / post: 探した後(TTL・送信元の NAT)
    const passL3 = (dev, eg) => {
      const pre = [];
      const post = [];
      if (hopped && dev.type !== 'satellite') {
        ttl -= 1;
        if (dev.type !== 'internet') post.push(`${ph.v6 ? 'Hop Limit' : 'TTL'} を1減らして ${ttl}`);
      }
      const before = { ...pkt };
      const rw = ph.rewrite && ph.rewrite[dev.id];
      const after = rw || (eg && eg.pkt);
      if (after) pkt = { ...pkt, src: after.src, dst: after.dst };
      const why = (rw && rw.why) || 'NAT';
      const srcText = before.src !== pkt.src ? `送信元 ${before.src} → ${pkt.src}` : '';
      const dstText = before.dst !== pkt.dst ? `宛先 ${before.dst} → ${pkt.dst}` : '';
      if (srcText && dstText) pre.push(`${why}: ${srcText}、${dstText}`);
      else if (dstText) pre.push(`${why}: ${dstText}`);
      else if (srcText) post.push(`${why}: ${srcText}`);
      return { pre, post };
    };

    while (i < list.length) {
      const dev = simDev(net, list[i].from);
      let j = i;
      while (j < list.length - 1 && (isAirDevice(simDev(net, list[j].to)) || isPhone(simDev(net, list[j].to)) || (simDev(net, list[j].to).type === 'switch' && !list[j].l3))) j += 1;
      const seg = list.slice(i, j + 1).map((x) => ({ ...x }));
      // 届くのは線のつながったポート。スイッチの SVI が受け取るときだけ、中の仮想ポート
      const endKey = seg[seg.length - 1].l3 || seg[seg.length - 1].to;
      const endDev = simDev(net, endKey);

      const space = dev.type === 'satellite' || dev.type === 'internet' || endDev.type === 'satellite' || endDev.type === 'internet';
      const eg = space ? null : egress(dev, seg[0].from, endKey, pkt, outs);
      const { pre, post } = passL3(dev, eg);
      // 受け取ったルーターの動きを、直前のイベント(ルーターに着いたところ)に書き足す
      const prev = hopped && events.length ? events[events.length - 1] : null;
      if (prev && prev.to.id === dev.id) {
        const parts = dev.type === 'satellite' ? ['電波を中継する(中身は見ない)'] : [];
        if (eg && eg.how) {
          if (!prev.sat) parts.push('自分宛ての MAC なので IP を見る');
          const svi = String(eg.outIf.portId).match(/^vlan(\d+)$/);
          const via = isPoKey(net, portKey(dev.id, eg.outIf.portId)) ? `${eg.outIf.ifName} から出す。使う線は ${(laneNote(seg[0].from, simMac(dev, eg.outIf.portId), frameDst(eg, endDev, endKey), pkt) || {}).text || simPortName(net, seg[0].from)}`
            : svi ? `${eg.outIf.ifName} から VLAN ${svi[1]} の中へ。出口は ${simPortName(net, seg[0].from)}` : `${eg.outIf.ifName || simPortName(net, seg[0].from)} から出す`;
          parts.push(...pre, `宛先 ${pkt.dst} → ${eg.how}(${via})`, ...post);
          parts.push(prev.sat ? 'イーサネットの MAC アドレスを付ける' : 'MAC アドレスを次の区間用に付け替える');
        } else {
          if (dev.type === 'ws3' && space) parts.push('宛先が LAN の外なので、衛星回線へ出す');
          parts.push(...pre, ...post);
        }
        prev.note = parts.join('。');
      }

      let srcMac = null;
      let dstMac = null;
      if (space) {
        seg.forEach((x) => { x.tag = null; });
      } else {
        const outIf = eg ? eg.outIf : { tag: null, portId: portIdFromPortKey(seg[0].from), ip: pkt.src };
        const originKey = isSviKey(net, path[0]) && i === 0 ? path[0] : portKey(dev.id, outIf.portId);
        tagSegment(seg, outIf.tag, originKey);
        srcMac = simMac(dev, outIf.portId);
        dstMac = frameDst(eg, endDev, endKey);
        // 失敗して、L2 スイッチのポートで終わっている = IP ソースガード。ARP は済んでいるので、本当の宛先を調べ直す
        const goal = ph.fail && !ph.v6 && eg && j === list.length - 1 && endDev.type === 'switch' && !seg[seg.length - 1].l3 ? ipsgGoal(net, outIf, eg.nh) : null;
        let arpSeg = seg;
        if (goal) {
          cut = true;
          arpSeg = txOf(goal).map((x) => ({ ...x }));
          tagSegment(arpSeg, outIf.tag, originKey);
          const goalKey = arpSeg[arpSeg.length - 1].l3 || arpSeg[arpSeg.length - 1].to;
          dstMac = frameDst(eg, simDev(net, goalKey), goalKey);
        }
        if (eg) arp(dev, outIf, eg.nh, arpSeg, dstMac, v6Of(outIf));
      }

      const run = airExpand(net, seg);
      run.forEach((tx, k) => {
        nextStep();
        const isLast = j === list.length - 1 && k === run.length - 1;
        let note;
        if (tx.airNote) note = tx.airNote;
        else if (k < run.length - 1 && isPhone(simDev(net, tx.to))) note = `電話あてではないので、電話の中の小さなスイッチが、そのまま ${simPortName(net, run[k + 1].from)} ポートへ渡す`;
        else if (k < run.length - 1) note = (ph.v6 ? '' : ipsgNote(net, tx.to, tx.vlan, pkt.src, srcMac)) + switchNote(tx, run[k + 1], dstMac, opts.arp ? null : srcMac, srcMac, pkt);
        else if (isLast && !ph.fail) note = ph.okNote || '';
        else note = `${label(endDev)} に届いた`;
        add({
          tx, fromKey: tx.from, toKey: tx.to, type: ph.type, flow: ph.flow, info: typeof ph.info === 'function' ? ph.info(pkt) : ph.info, note,
          frame: srcMac ? mkFrame(srcMac, dstMac, tx.tag, tx.from) : null,
          link: srcMac ? '' : '衛星回線',
          ip: { src: pkt.src, dst: pkt.dst, ttl, proto: ph.proto, v6: ph.v6 },
          l4: ph.l4 || [],
          sat: !srcMac,
        });
      });
      hopped = true;
      lastKey = run[run.length - 1].to;
      i = j + 1;
    }

    if (!ph.fail) return true;

    // ---- 失敗: 止まった機器で何が起きたか ----
    const why = ph.fail.replace(/^往路\(Echo Request\)失敗: /, '');
    const endKey = path.length ? path[path.length - 1] : null;
    const at = endKey ? simDev(net, endKey) : net.deviceMap.get(ph.atId);
    if (!at) return false;
    let gaveArp = false;
    // 転送しないスイッチ(L2、または ip routing が OFF の L3)に、よそ宛てのパケットが届いた: ARP はせずに捨てる
    // 自分宛てのパケットは届いている(その先の、コミュニティ名やパスワードなどで断られた)
    const mine = !cut && hopped && at.type === 'switch' && !ph.v6 && l3Interfaces(at).some((x) => x.ip === pkt.dst);
    const noForward = !cut && !mine && hopped && at.type === 'switch' && !canRoute(at);
    if (noForward) {
      const prev = events[events.length - 1];
      if (prev && prev.to.id === at.id && prev.frame) prev.note = `自分宛ての MAC なので IP を見る。宛先 ${pkt.dst} は自分の IP ではないが、ルーティングをしないので転送できない`;
    }
    if (!cut && !mine && !noForward && !ph.noArpFail && !['satellite', 'internet'].includes(at.type) && !(hopped && isHost(at))) {
      const eg = outs.get(at.id) || (!ph.v6 && (isHost(at) || (at.type === 'switch' && !canRoute(at))) ? egressOf(at, null, null, pkt, outs) : null);
      const usable = ph.v6 ? Boolean(eg) : eg && eg.outIf && isValidIp(eg.nh) && sameSubnet(eg.outIf.ip, eg.outIf.mask, eg.nh)
        && !(isHost(at) && hostSetupProblem(net, at));
      const prev = hopped && events.length ? events[events.length - 1] : null;
      if (usable && eg.how && prev && prev.to.id === at.id) {
        prev.note = `自分宛ての MAC なので IP を見る。宛先 ${pkt.dst} → ${eg.how}(${eg.outIf.ifName || simPortName(net, portKey(at.id, eg.outIf.portId))} から出そうとする)`;
      }
      if (usable && opts.arp && !arpKnown.has(arpKey(at.id, eg.nh, eg.outIf.portId, ph.v6))) {
        arp(at, eg.outIf, eg.nh, null, null, v6Of(eg.outIf));
        gaveArp = eg.nh;
      }
    }
    nextStep();
    const k = lastKey && deviceIdFromPortKey(lastKey) === at.id ? lastKey : portKey(at.id, at.ports[0].id);
    add({
      fromKey: k, toKey: k, type: ph.type, flow: ph.flow, info: gaveArp ? `${ph.v6 ? 'NDP' : 'ARP'} の返事が来ない(${gaveArp})` : 'ここで止まった',
      note: gaveArp ? `${gaveArp} の MAC が分からないので送れない。${why}` : why,
      frame: null, ip: { src: pkt.src, dst: pkt.dst, ttl, proto: ph.proto, v6: ph.v6 }, l4: ph.l4 || [], drop: true,
    });
    return false;
  };

  return { events, add, nextStep, walk, mkFrame, txOf, tagSegment, goBack };
}

// network.js の判定を、記録を取りながら・統計を増やさずに実行する
function simRun(fn) {
  const prevQuiet = quietProbe;
  quietProbe = true;
  simTrace = [];
  try {
    const result = fn();
    return { result, trace: simTrace };
  } finally {
    simTrace = null;
    quietProbe = prevQuiet;
  }
}

function simPhaseTrace(trace, proto, reply) {
  return trace.filter((t) => t.pkt && t.pkt.proto === proto && Boolean(t.pkt.reply) === reply);
}

// WS3 から衛星に出るときの NAT(戻りはその逆)
function simWs3Rewrite(net, path, srcIp, dstIp) {
  const ws3 = (path || []).map((k) => simDev(net, k)).find((d) => d.type === 'ws3');
  if (!ws3) return { go: null, back: null, global: srcIp };
  const global = `${ws3.name} のグローバルIP`;
  return {
    global,
    go: { [ws3.id]: { src: global, dst: dstIp, why: 'NAT' } },
    back: { [ws3.id]: { src: dstIp, dst: srcIp, why: 'NAT(元に戻す)' } },
  };
}

function simOutside(net, path) {
  return (path || []).some((k) => simDev(net, k).type === 'satellite' || simDev(net, k).type === 'internet');
}

// ---- 種類ごと ----

function simIcmp(net, b, o) {
  const src = net.deviceMap.get(o.srcId);
  const host = isHost(src);
  const dstIp = o.dstIp || ((simIfaces(net.deviceMap.get(o.dstId) || { type: 'pc', ports: [{}] })[0] || {}).ip);
  const { result: r, trace } = simRun(() => (host
    ? (o.dstId ? pingCheck(net.devices, net.connections, o.srcId, o.dstId) : pingIp(net.devices, net.connections, o.srcId, dstIp, 1))
    : routerPing(net.devices, net.connections, o.srcId, dstIp)));
  const start = trace.find((t) => t.start === 'forward');
  const rStart = trace.find((t) => t.start === 'reply');
  const srcIp = (start && start.pkt.src) || r.srcIp || src.ports[0].ip || '0.0.0.0';
  if (r.self || (r.success && !r.portPath)) return { success: true, message: r.message };
  const l4 = (type, code) => [['種類', `${type}(タイプ ${code})`], ['識別子 / 番号', '1 / 1']];
  const ph = { type: 'ICMP', proto: 'ICMP(1)' };
  const outside = simOutside(net, r.portPath);
  const rw = simWs3Rewrite(net, outside ? r.portPath : null, srcIp, dstIp);
  const arrived = r.success || Boolean(r.replyPortPath);
  b.walk({
    ...ph, path: r.portPath || [portKey(src.id, src.ports[0].id)], pkt: { src: srcIp, dst: dstIp }, trace: simPhaseTrace(trace, 'icmp', false), rewrite: rw.go,
    info: (k) => `Echo Request → ${k.dst}`, l4: l4('Echo Request', 8), flow: 'icmp-go',
    okNote: '自分宛てなので受け取り、Echo Reply を送り返す', fail: arrived ? '' : r.message,
  });
  if (!arrived) return r;
  const backPkt = rStart ? rStart.pkt : { src: dstIp, dst: rw.global };
  const inet = outside ? net.devices.find((d) => d.type === 'internet') : null;
  const ihost = inet && findInternetHost(inet, dstIp);
  b.walk({
    ...ph, path: r.replyPortPath, pkt: { src: backPkt.src, dst: backPkt.dst }, trace: simPhaseTrace(trace, 'icmp', true), rewrite: rw.back,
    ttl: ihost ? (ihost.ttl || 115) + 1 : 0,
    info: (k) => `Echo Reply → ${k.dst}`, l4: l4('Echo Reply', 0), flow: 'icmp-back',
    okNote: '返事が届いた。ping 成功', fail: r.success ? '' : r.message,
  });
  return r;
}

function simTcp(net, b, o) {
  const src = net.deviceMap.get(o.srcId);
  const { result: r, trace } = simRun(() => tcpFrom(net.devices, net.connections, o.srcId, o.dstIp, o.port)); // js/login.js
  if (r.self) return { success: r.success, message: r.message };
  const start = trace.find((t) => t.start === 'forward' && t.pkt.proto === 'tcp');
  const rStart = trace.find((t) => t.start === 'reply' && t.pkt.proto === 'tcp');
  const srcIp = (start && start.pkt.src) || r.srcIp;
  const outside = simOutside(net, r.portPath);
  const rw = simWs3Rewrite(net, outside ? r.portPath : null, srcIp, o.dstIp);
  const refused = !r.success && Boolean(r.replyPortPath) && /待ち受けていません/.test(r.message);
  const arrived = Boolean(r.replyPortPath);
  const l4 = (sp, dp, flags) => [['送信元ポート', sp], ['宛先ポート', dp], ['フラグ', flags]];
  const base = { type: 'TCP', proto: 'TCP(6)' };
  const go = { path: r.portPath || [portKey(src.id, src.ports[0].id)], pkt: { src: srcIp, dst: o.dstIp }, trace: simPhaseTrace(trace, 'tcp', false), rewrite: rw.go };
  b.walk({
    ...base, ...go, info: (k) => `SYN → ${k.dst}:${o.port}`, l4: l4(49152, o.port, 'SYN'), flow: 'tcp-go',
    okNote: refused ? `TCP/${o.port} では待ち受けていないので、RST(拒否)を返す` : `TCP/${o.port} で待ち受け中なので、SYN, ACK を返す`,
    fail: arrived ? '' : r.message,
  });
  if (!arrived) return r;
  const back = rStart ? rStart.pkt : { src: o.dstIp, dst: rw.global };
  const lost = !r.success && !refused;
  const ok = b.walk({
    ...base, path: r.replyPortPath, pkt: { src: back.src, dst: back.dst }, trace: simPhaseTrace(trace, 'tcp', true), rewrite: rw.back,
    info: refused ? 'RST, ACK(接続を拒否)' : 'SYN, ACK', l4: l4(o.port, 49152, refused ? 'RST, ACK' : 'SYN, ACK'), flow: 'tcp-back',
    okNote: refused ? '接続を断られた。ここまでは届いているので、経路は正しい' : '相手も準備OK。最後に ACK を返す',
    fail: lost ? r.message : '',
  });
  if (!ok || refused) return r;
  b.walk({ ...base, ...go, info: (k) => `ACK → ${k.dst}:${o.port}`, l4: l4(49152, o.port, 'ACK'), flow: 'tcp-go', okNote: '3ウェイハンドシェイク完了。ここから通信できる' });
  if (o.login) {
    simLoginTalk((out, type, info, body, okNote) => b.walk({
      ...base, type, info, okNote, flow: out ? 'tcp-go' : 'tcp-back', l4: [...l4(out ? 49152 : o.port, out ? o.port : 49152, 'PSH, ACK'), ['中身', body]],
      ...(out ? go : { path: r.replyPortPath, pkt: { src: back.src, dst: back.dst }, trace: simPhaseTrace(trace, 'tcp', true), rewrite: rw.back }),
    }), o.login);
    return { ...r, success: o.login.ok, message: o.login.ok ? `${r.dev.name} にログインできました` : `${r.dev.name} にログインできませんでした: ${o.login.why || ''}` };
  }
  return r;
}

function simDns(net, b, o) {
  const src = net.deviceMap.get(o.srcId);
  const { result: r } = simRun(() => nslookup(net.devices, net.connections, o.srcId, o.name, o.server));
  const server = (o.server || hostDnsServer(src) || '').trim();
  const srcIp = src.ports[0].ip;
  const path = r.portPath || [portKey(src.id, src.ports[0].id)];
  const outside = simOutside(net, path);
  const rw = simWs3Rewrite(net, outside ? path : null, srcIp, r.upstream || server);
  const proxied = r.upstream && r.upstream !== r.server;
  if (proxied) {
    Object.values(rw.go)[0].why = 'DNS の中継';
    Object.assign(Object.values(rw.back)[0], { src: server, why: 'DNS の中継' });
  }
  const replied = Boolean(r.replyPortPath);
  b.walk({
    type: 'DNS', proto: 'UDP(17)', path, pkt: { src: srcIp, dst: server }, rewrite: rw.go,
    info: `${o.name} の IP は?`, l4: [['送信元ポート', 49153], ['宛先ポート', '53(DNS)'], ['問い合わせ', `${o.name}(A レコード)`]], flow: 'dns-go',
    okNote: r.ip ? `${o.name} = ${r.ip} を見つけたので返事をする` : `${o.name} は登録が無いので「存在しない」と返事をする`, fail: replied ? '' : r.message,
    noArpFail: !isValidIp(server),
  });
  if (!replied) return r;
  b.walk({
    type: 'DNS', proto: 'UDP(17)', path: r.replyPortPath, pkt: { src: r.upstream, dst: rw.global }, rewrite: rw.back,
    info: r.ip ? `${o.name} = ${r.ip}` : '存在しない名前', l4: [['送信元ポート', '53(DNS)'], ['宛先ポート', 49153], ['答え', r.ip || 'NXDOMAIN(存在しない)']], flow: 'dns-back',
    okNote: r.ip ? `${o.name} の IP が分かった` : '名前が見つからなかった',
  });
  return r;
}

function simDhcp(net, b, o) {
  const host = net.deviceMap.get(o.srcId);
  const info = host.dhcpInfo || {};
  const startKey = portKey(host.id, host.ports[0].id);
  const l4 = (msg, client, more) => [['メッセージ', msg], ['ポート', client ? '68 → 67(UDP)' : '67 → 68(UDP)'], ['PC の MAC(chaddr)', host.mac], ...(more || [])];

  // 配る役(WS3 / ルーター)と、PC から見て最初に受け取るインターフェース
  let recvKey = null;
  let recvIf = null;
  let relay = null;
  let cands = []; // Discover が届く(はずの)DHCP サーバー・ルーター全部
  let chosen = null;
  const assoc = host.conn === 'wifi' ? net.assoc.get(host.id) : null;
  if (host.conn === 'wifi' && !(assoc && assoc.ok && assoc.ap)) {
    const a = assoc;
    if (a && a.ok) {
      recvIf = l3Interfaces(a.ws3).find((i) => i.portId === 'wlan');
      recvKey = portKey(a.ws3.id, 'wlan');
    }
  } else {
    const f = dhcpFind(net, startKey);
    cands = f.cands;
    chosen = info.ok ? f.list.find((c) => c.key === info.offer) || null : null;
    if (chosen) {
      recvIf = chosen.recvIf;
      recvKey = portKey(recvIf.deviceId, recvIf.portId);
      if (chosen.relay) relay = { router: chosen.relay.router, server: chosen.server, serverIp: chosen.serverIp, giaddr: chosen.relay.giaddr };
    }
  }
  const ok = Boolean(info.ok && recvIf);
  const recvDev = recvIf ? net.deviceMap.get(recvIf.deviceId) : null;
  const ip = ok ? host.ports[0].ip : '';
  const myTag = hostTag(host); // IP 電話なら音声 VLAN
  const downPath = ok ? l2Search(net, startKey, myTag, ifaceTarget(recvIf)) : null;

  // スヌーピングのスイッチの、この VLAN で動いている信頼ポート
  const heldText = (sw, vlan) => {
    const list = sw.ports.filter((p) => snoopTrusted(sw, p) && net.cables.get(portKey(sw.id, p.id)) && switchEgress(p, vlan) !== undefined).map((p) => p.name);
    return list.length ? `(${list.join(', ')})` : '(1つも無い)';
  };
  // 使わなかった DHCP サーバーに届いたとき
  const candNote = (tx, msg) => {
    if (tx.outer) return '';
    const c = cands.find((x) => portKey(x.recvIf.deviceId, x.recvIf.portId) === receiverKey(net, tx.to) && x.recvIf.tag === tx.tag);
    if (!c) return '';
    if (!c.ok) return `捨てる: ${c.why}`;
    return msg === 'DHCP Discover' ? 'こちらも DHCP サーバーなので Offer を返す。ただし PC は、先に届いた別の Offer を使う' : '「選んだサーバー」が自分ではないので、出した Offer を取り下げる';
  };

  const broadcast = (msg, line, more, hitNote) => {
    simFlood(net, startKey, myTag, { srcIp: '0.0.0.0', dstIp: '255.255.255.255' }, true).forEach((layer) => {
      b.nextStep();
      layer.forEach((tx) => {
        const to = simDev(net, tx.to);
        const svi = ok && isSviKey(net, recvKey); // L3 スイッチは、VLAN の中の SVI が受け取る
        const hit = ok && (svi ? tx.state === 'relay' && to.id === recvDev.id && recvIf.portId === `vlan${tx.vlan}` : receiverKey(net, tx.to) === recvKey && tx.tag === recvIf.tag && !tx.outer);
        let note;
        if (tx.state === 'drop') note = `捨てる: ${tx.why}`;
        else if (tx.state === 'relay') {
          note = tx.snoop
            ? `DHCP スヌーピング: PC からの ${msg} なので、信頼ポート${heldText(to, tx.vlan)}にだけ流す${tx.add82 ? '。オプション82(このスイッチのこのポートから来た、という印)を付ける' : ''}`
            : `ブロードキャストなので、VLAN ${tx.vlan} のほかのポート全部に流す`;
          if (hit) note += `。${recvIf.ifName} も受け取る: ${hitNote}`;
        }
        else if (hit) note = hitNote;
        else if (tx.state === 'air') note = tx.airNote;
        else if (candNote(tx, msg)) note = candNote(tx, msg);
        else note = canRoute(to) ? 'DHCP のプールも ip helper-address も使えないので捨てる(ルーターはブロードキャストを通さない)' : 'DHCP サーバーではないので捨てる';
        b.add({
          tx, fromKey: tx.from, toKey: tx.to, type: 'DHCP', flow: `dhcp-${msg}`, info: line, note,
          frame: b.mkFrame(host.mac, SIM_BCAST, tx.tag, tx.from),
          ip: { src: '0.0.0.0', dst: '255.255.255.255', ttl: 128, proto: 'UDP(17)' }, l4: l4(msg, true, more),
          discard: tx.state === 'drop' || (tx.state === 'end' && !hit),
        });
      });
    });
  };
  const viaRelay = (msg, line, more, toServer, okNote) => {
    const [a, dst] = toServer ? [relay.router, relay.serverIp] : [relay.server, relay.giaddr];
    const { result, trace } = simRun(() => routerPing(net.devices, net.connections, a.id, dst));
    if (!result.portPath) return;
    b.walk({
      type: 'DHCP', proto: 'UDP(17)', path: result.portPath, trace: simPhaseTrace(trace, 'icmp', false).map((t) => ({ ...t, pkt: null })),
      pkt: { src: toServer ? relay.giaddr : relay.serverIp, dst }, info: line, flow: `dhcp-relay-${msg}`,
      l4: [['メッセージ', msg], ['ポート', '67 → 67(UDP)'], ['PC の MAC(chaddr)', host.mac], ['giaddr(中継したルーター)', relay.giaddr], ...(more || [])], okNote,
    });
  };
  const snoopNote = (tx, msg) => {
    const s = chosen && chosen.up.seen.find((x) => x.sw.id === deviceIdFromPortKey(tx.to));
    if (!s) return '';
    const bind = msg === 'DHCP Ack' && !s.trusted ? `。バインディング表に「${host.name} の MAC・${ip}・VLAN ${s.vlan}・${s.port.name}」を書く` : '';
    return `DHCP スヌーピング: 信頼ポート ${simPortName(net, tx.to)} から来たので通す${bind}。`;
  };
  const down = (msg, line, more, okNote) => {
    const seg = b.txOf(downPath);
    b.tagSegment(seg, myTag, startKey);
    const srcMac = simMac(recvDev, recvIf.portId);
    b.goBack(seg, { srcMac, dstMac: host.mac, srcIp: recvIf.ip, dstIp: ip }).forEach((tx, i, all) => {
      b.nextStep();
      b.add({
        tx, fromKey: tx.from, toKey: tx.to, type: 'DHCP', flow: `dhcp-${msg}`, info: line,
        note: i === all.length - 1 ? okNote : tx.airNote || `${snoopNote(tx, msg)}MAC アドレステーブルを見て ${simPortName(net, all[i + 1].from)} だけに出す`,
        frame: b.mkFrame(srcMac, host.mac, tx.tag, tx.from),
        ip: { src: recvIf.ip, dst: ip, ttl: 255, proto: 'UDP(17)' }, l4: l4(msg, false, more),
      });
    });
  };

  const linked = (net.links.get(startKey) || []).length > 0;
  const offer = [['配るアドレス', `${ip} / ${host.ports[0].mask}`], ['ゲートウェイ', host.gateway || 'なし'], ['DNS サーバー', info.dns || 'なし']];
  if (linked) {
    broadcast('DHCP Discover', 'DHCP サーバーいますか?(全員へ)', null, relay
      ? `ip helper-address があるので、${relay.serverIp} 宛てのユニキャストに変えて中継する(giaddr に ${relay.giaddr} を書く)`
      : `空いているアドレス ${ip} を選んで、Offer を返す`);
  }
  if (!ok) {
    b.nextStep();
    b.add({
      fromKey: startKey, toKey: startKey, type: 'DHCP', flow: 'dhcp-fail', info: 'Offer が来ない', drop: true,
      note: `返事が無いので、自動構成アドレス(169.254.x.x)になる。${info.message || ''}`, frame: null, ip: null, l4: l4('DHCP Discover', true),
    });
    return { success: false, message: info.message || 'DHCP でアドレスを取得できませんでした' };
  }
  if (relay) {
    viaRelay('DHCP Discover', `Discover を ${relay.serverIp} へ中継`, null, true, `giaddr ${relay.giaddr} のネットワーク用のプールから ${ip} を選び、Offer を返す`);
    viaRelay('DHCP Offer', `Offer: ${ip}`, offer, false, 'リレーのルーターが受け取り、PC のいる側へ渡す');
  }
  down('DHCP Offer', `Offer: ${ip} はどう?`, offer, 'このアドレスを使うことに決める');
  broadcast('DHCP Request', `${ip} を使います(全員へ)`, [['ほしいアドレス', ip], ['選んだサーバー', info.serverIp || '']], relay
    ? `Request も ${relay.serverIp} へ中継する`
    : `${ip} をこの機器に貸したと記録して、Ack を返す`);
  if (relay) {
    viaRelay('DHCP Request', `Request を ${relay.serverIp} へ中継`, [['ほしいアドレス', ip]], true, `${ip} をこの機器に貸したと記録して、Ack を返す(show ip dhcp binding に載る)`);
    viaRelay('DHCP Ack', `Ack: ${ip}`, offer, false, 'リレーのルーターが受け取り、PC のいる側へ渡す');
  }
  down('DHCP Ack', `Ack: ${ip} を貸します`, offer, `IP アドレス ${ip} が決まった(Discover → Offer → Request → Ack)`);
  return { success: true, message: `${info.server} から ${ip} を取得` };
}

/**
 * シミュレーションのイベント列を作る
 * jobs: [{ type: 'icmp'|'tcp'|'dns'|'dhcp', srcId, dstId?, dstIp?, port?, name?, server? }]
 * opts: { arp: ARP も出すか }
 * @returns { events, steps, success, message }
 */
function simulatePackets(devices, connections, jobs, opts) {
  const net = makeNet(devices, connections);
  const b = simBuilder(net, { arp: true, ...opts });
  const run = { icmp: simIcmp, tcp: simTcp, dns: simDns, dhcp: simDhcp, icmp6: simIcmp6, slaac: simSlaac, dot1x: simDot1x, ntp: simNtp, syslog: simSyslog, snmp: simSnmp, flow: simFlow, copy: simCopy, disc: simDisc, call: simCall };
  let last = { success: false, message: '' };
  let failed = null;
  for (const job of jobs) {
    last = run[job.type](net, b, job);
    if (!last.success && !failed) failed = last;
    if (!last.success && !job.keep) break; // keep: 続きに関係のない別々の通信なので、失敗しても次を見せる
  }
  if (failed) last = failed;
  return { events: b.events, steps: b.events.length ? b.events[b.events.length - 1].step : 0, success: last.success, message: last.message };
}
