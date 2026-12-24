/*
 * snoop.js
 * DHCP スヌーピング(偽の DHCP サーバーを使わせないスイッチの機能)の判定。DOM は触らない
 *
 *   スイッチ   device.snoop = { enabled, vlans: "1,10-20", option82, allowUntrusted }
 *   ポート     port.snoop = { trust, rate }(Port-channel にも入る。何も無ければ持たない)
 *   ルーター   device.dhcp.relayTrustAll / インターフェースの relayTrusted … オプション82付きの Discover を受け取るか
 *
 * 決まり:
 *   - PC からの Discover / Request は、信頼ポート(trust)にだけ流す
 *   - サーバーからの Offer / Ack は、信頼ポートから来たものだけ通す
 *   - 信頼しないポートで受けた Discover には、オプション82(どのスイッチのどのポートか)を付ける
 *   - オプション82が付いた Discover を、信頼しないポートで受けたら捨てる(allow-untrusted で通せる)
 *   - ルーターは「オプション82付きなのに giaddr が 0」の Discover を捨てる(trust-all / trusted で通せる)
 */

function newSnoop() {
  return { enabled: false, vlans: '', option82: true, allowUntrusted: false };
}

function normalizeSnoop(device) {
  if (device.type === 'switch') {
    device.snoop = Object.assign(newSnoop(), device.snoop);
    device.ports.concat(device.portChannels || []).forEach((p) => {
      if (p.snoop) p.snoop = Object.assign({ trust: false, rate: null }, p.snoop);
    });
  }
  if (device.dhcp) device.dhcp.relayTrustAll = Boolean(device.dhcp.relayTrustAll);
}

// "1,10-12" → [1, 10, 11, 12](空なら、どの VLAN も入らない)
function vlanNumbers(text) {
  const set = text ? parseVlanList(text) : null;
  return set && set !== 'all' ? [...set].sort((a, b) => a - b) : [];
}

// 対象の VLAN の一覧(空なら、どの VLAN でも動かない)
function snoopVlans(sw) {
  return vlanNumbers(sw.snoop && sw.snoop.vlans);
}

// 番号の一覧 → "1,10-12"
function vlanRangeText(list) {
  const out = [];
  [...new Set(list)].sort((a, b) => a - b).forEach((v) => {
    const last = out[out.length - 1];
    if (last && last[1] === v - 1) last[1] = v;
    else out.push([v, v]);
  });
  return out.map(([a, b]) => (a === b ? `${a}` : b === a + 1 ? `${a},${b}` : `${a}-${b}`)).join(',');
}

// この VLAN でスヌーピングが動いているか。全体の ip dhcp snooping と VLAN の指定の両方が要る
function snoopOn(sw, vlan) {
  return Boolean(sw.snoop && sw.snoop.enabled && snoopVlans(sw).includes(vlan));
}

// 信頼ポートか。EtherChannel のメンバーは、Port-channel の設定も見る
function snoopTrusted(sw, port) {
  if (port.snoop && port.snoop.trust) return true;
  const po = port.channel && (sw.portChannels || []).find((p) => p.id === port.channel.group);
  return Boolean(po && po.snoop && po.snoop.trust);
}

// 信頼しないポートで Discover を受けたとき: { drop: 捨てる理由, opt82: 付いているオプション82を付けた機器のID }
function snoopReceive(sw, port, vlan, opt82) {
  if (!snoopOn(sw, vlan) || snoopTrusted(sw, port)) return { drop: '', opt82 };
  if (opt82 && !sw.snoop.allowUntrusted) {
    return { drop: `オプション82が付いた DHCP が、信頼していないポート ${port.name} に届いた(手前のスイッチが付けた。この線を ip dhcp snooping trust にするか、手前で no ip dhcp snooping information option)`, opt82 };
  }
  return { drop: '', opt82: opt82 || (sw.snoop.option82 ? sw.id : null) };
}

function snoopUntrustText(swName, ports) {
  return `${swName} の DHCP スヌーピング: ${ports.join('・')} は信頼ポートではないので、その先の DHCP サーバーは使わせない(正しいサーバーの側なら ip dhcp snooping trust を入れる)`;
}

// DHCP が失敗した理由を、1つの文にまとめる。同じスイッチの「信頼ポートではない」は1つにする
function snoopFailText(fails) {
  const seen = new Set();
  const list = [];
  fails.forEach((c) => {
    const u = c.up.untrust;
    const text = u ? snoopUntrustText(u.sw, [...new Set(fails.map((x) => x.up.untrust).filter((x) => x && x.sw === u.sw).map((x) => x.port))]) : c.why;
    if (!seen.has(text)) list.push(text);
    seen.add(text);
  });
  return list.slice(0, 3).join(' / ');
}

/**
 * PC から DHCP サーバー(かリレーのルーター)までの経路を、スヌーピングの目で見る
 * @returns { block: 止まる理由, opt82: オプション82を付けたスイッチのID, seen: [{ sw, port, vlan, trusted }] }
 *   seen は通ったスイッチと、PC 側のポート(バインディング表に載る場所)
 */
function snoopUp(net, path, startKey) {
  const seg = simTxOf(net, path);
  simTagSegment(net, seg, hostTag(simDev(net, startKey)), startKey);
  const r = { block: '', opt82: null, seen: [] };
  for (let i = 0; i < seg.length; i++) {
    const { dev, port } = getPort(net, seg[i].to);
    if (!dev || !port || dev.type !== 'switch' || port.routed) continue;
    const { vlan } = seg[i];
    if (!snoopOn(dev, vlan)) continue;
    const got = snoopReceive(dev, port, vlan, r.opt82);
    if (got.drop) return { ...r, block: `${dev.name} の DHCP スヌーピング: ${got.drop}` };
    r.opt82 = got.opt82;
    r.seen.push({ sw: dev, port, vlan, trusted: snoopTrusted(dev, port) });
    const next = !seg[i].l3 && seg[i + 1];
    if (!next) continue; // このスイッチ自身(SVI)が受け取る
    const out = getPort(net, next.from).port;
    if (!snoopTrusted(dev, out)) {
      return { ...r, block: snoopUntrustText(dev.name, [out.name]), untrust: { sw: dev.name, port: out.name } };
    }
  }
  return r;
}

/**
 * リレーのルーターと DHCP サーバーの間(ユニキャスト)。途中のスイッチでは、入ってくるポートが信頼ポートでないと捨てられる
 * trace は routerPing の行きの記録(どのインターフェースから出たか)
 * @returns 止まる理由(通るなら空)
 */
function snoopRelayBlock(net, path, trace, what) {
  const list = simTxOf(net, path || []);
  const outs = new Map(trace.filter((t) => t.outIf && t.pkt && !t.pkt.reply).map((t) => [t.dev, t.outIf]));
  let i = 0;
  while (i < list.length) {
    let j = i;
    while (j < list.length - 1 && simDev(net, list[j].to).type === 'switch' && !list[j].l3) j += 1;
    const seg = list.slice(i, j + 1).map((x) => ({ ...x }));
    const outIf = outs.get(deviceIdFromPortKey(seg[0].from));
    const svi = outIf && /^vlan\d+$/.test(outIf.portId);
    simTagSegment(net, seg, outIf ? outIf.tag : null, svi ? portKey(outIf.deviceId, outIf.portId) : seg[0].from);
    for (const tx of seg) {
      const { dev, port } = getPort(net, tx.to);
      if (dev && port && dev.type === 'switch' && !port.routed && snoopOn(dev, tx.vlan) && !snoopTrusted(dev, port)) {
        return `${dev.name} の DHCP スヌーピング: ${what}が、信頼していないポート ${port.name} に届いたので捨てる`;
      }
    }
    i = j + 1;
  }
  return '';
}

// オプション82付きの Discover を、このルーター(L3 スイッチ)が受け取らない理由。受け取るなら空
function snoopOpt82Block(net, router, cfg, ifName, opt82) {
  if (!opt82 || opt82 === router.id || router.dhcp.relayTrustAll || (cfg && cfg.relayTrusted)) return '';
  const by = net.deviceMap.get(opt82);
  return `${router.name} ${ifName} は、オプション82付きで giaddr が 0 の Discover を捨てる(オプション82は ${by.name} が付けた。${by.name} で no ip dhcp snooping information option、または ${router.name} で ip dhcp relay information trust-all)`;
}

// バインディング表に載る場所(アドレスを配ったときに dhcpInfo.bind へ残す。ARP の検査(js/arp.js)が見る)
function snoopSeats(up) {
  return up.seen.filter((s) => !s.trusted).map((s) => ({ sw: s.sw.id, vlan: s.vlan, port: s.port.id }));
}

/**
 * バインディング表(show ip dhcp snooping binding): 信頼しないポートの先で、DHCP でアドレスをもらった機器
 */
function snoopBindings(devices, connections, swId) {
  const net = makeNet(devices, connections);
  const rows = [];
  devices.filter((d) => isHost(d) && d.ipMode === 'dhcp' && d.dhcpInfo && d.dhcpInfo.ok).forEach((host) => {
    const c = dhcpChosen(net, host);
    if (!c) return;
    c.up.seen.filter((s) => s.sw.id === swId && !s.trusted).forEach((s) => {
      const po = ecGroupOf(net, portKey(swId, s.port.id));
      rows.push({ mac: host.mac, ip: host.ports[0].ip, vlan: s.vlan, port: s.port, ifName: po !== null ? `Po${po}` : s.port.name, host: host.name });
    });
  });
  return rows.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
}

Object.assign(window.NetLogic, { newSnoop, snoopVlans, snoopOn, snoopTrusted, snoopBindings, vlanRangeText });
