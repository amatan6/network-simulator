// 経路の選び方(画面には触らない)
// ルートには AD(アドミニストレーティブディスタンス = 情報の信用度。小さいほど優先)が付く
//   静的ルートは 1、OSPF は 110。ip route の最後に数字を書くと、静的ルートの AD を変えられる
//   同じ宛先のルートが2つあるときは、AD が小さいほうだけを表に載せる。落ちたら、控えていたほうが表に出る
//   (わざと AD を大きくした控えの静的ルート = フローティングスタティック)

const STATIC_AD = 1;

// 静的ルートの AD。書いていなければ 1
function staticAd(rt) {
  return Number.isInteger(rt.ad) ? rt.ad : STATIC_AD;
}

function validStaticRoutes(router) {
  return (router.staticRoutes || [])
    .filter((r) => [r.network, r.mask, r.nextHop].every(isValidIp))
    .map((r) => ({ network: r.network, mask: r.mask, nextHop: r.nextHop, code: maskLength(r.mask) === 0 ? 'S*' : 'S', ad: staticAd(r), metric: 0 }));
}

// up しているインターフェース(この先のネットワークだけが、直接接続として表に載る)
function upInterfaces(net, router) {
  if (!net.upIfs) net.upIfs = new Map();
  if (!net.upIfs.has(router.id)) {
    net.upIfs.set(router.id, l3Interfaces(router).filter((i) => isValidIp(i.mask) && portStatus(net.devices, net.connections, router.id, i.portId) === 'up'));
  }
  return net.upIfs.get(router.id);
}

// ネクストホップが、up しているインターフェースの先にあるルートだけ使える
function routeUsable(net, router, rt) {
  return upInterfaces(net, router).some((i) => sameSubnet(i.ip, i.mask, rt.nextHop));
}

/**
 * 宛先ごとに、使えるルートのうち AD が一番小さいものだけを残す
 * 使えるルートが1つも無い宛先は down: true を付けて返す(表には載らない。止まった理由を出すために使う)
 */
function bestRoutes(net, router, list) {
  const groups = new Map();
  list.filter((r) => r.ad < 255).forEach((r) => { // AD 255 は「信用しない」= 使わない
    const key = `${r.network}/${r.mask}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  });
  const least = (rs) => rs.filter((r) => r.ad === Math.min(...rs.map((x) => x.ad)));
  return [...groups.values()].flatMap((rs) => {
    const live = rs.filter((r) => routeUsable(net, router, r));
    return live.length ? least(live) : least(rs).map((r) => ({ ...r, down: true }));
  });
}

// ルーターが使うルート(静的ルート + OSPF で覚えたルート)
function routerRoutes(net, router) {
  if (!canRoute(router)) return router.type === 'switch' ? [] : validStaticRoutes(router);
  if (!net.ribs) net.ribs = new Map();
  if (!net.ribs.has(router.id)) net.ribs.set(router.id, bestRoutes(net, router, validStaticRoutes(router).concat(ospfRoutes(net, router))));
  return net.ribs.get(router.id);
}

/**
 * dstIp に使うルート。プレフィックスが一番長いものを選び、同じ条件のものが何本もあれば、送信元と宛先の組ごとに振り分ける
 * @returns ルート1つ(無ければ null)
 */
function pickRoute(net, router, dstIp) {
  const hit = routerRoutes(net, router).filter((r) => ipInNetwork(dstIp, r.network, r.mask));
  const live = hit.filter((r) => !r.down);
  const list = live.length ? live : hit;
  if (!list.length) return null;
  const len = Math.max(...list.map((r) => maskLength(r.mask)));
  const same = list.filter((r) => maskLength(r.mask) === len).sort((a, b) => ipToInt(a.nextHop) - ipToInt(b.nextHop));
  const src = net.pkt && isValidIp(net.pkt.src) ? ipToInt(net.pkt.src) : 0;
  return same[(src % 251 + ipToInt(dstIp) % 251) % same.length];
}

// 直接つながっているネットワーク。down のインターフェースのネットワークは、ほかに道が無いときだけ返す(止まった理由を出すため)
function connectedIface(net, router, dstIp) {
  const near = (i) => isValidIp(i.mask) && sameSubnet(i.ip, i.mask, dstIp);
  if (!canRoute(router)) return l3Interfaces(router).find(near) || null;
  const up = upInterfaces(net, router).find(near);
  if (up) return up;
  const rt = pickRoute(net, router, dstIp);
  return rt && !rt.down ? null : l3Interfaces(router).find(near) || null;
}

/**
 * 控えの静的ルート(AD で負けて、表に載っていないもの)
 * @returns [{ route: 設定, ad, best: 今使っているルート }]
 */
function standbyRoutes(devices, connections, routerId) {
  const r = findDevice(devices, routerId);
  const net = makeNet(devices, connections);
  if (!canRoute(r)) return [];
  const rib = routerRoutes(net, r).filter((x) => !x.down);
  return (r.staticRoutes || []).filter((s) => [s.network, s.mask, s.nextHop].every(isValidIp)).flatMap((s) => {
    const best = rib.find((x) => x.network === s.network && x.mask === s.mask);
    return best && best.ad < staticAd(s) ? [{ route: s, ad: staticAd(s), best, usable: routeUsable(net, r, s) }] : [];
  });
}

/**
 * 控えのある宛先で、今どのルートを使っているか(切り替わりをログに出すため)
 * @returns [{ key, text, route: 使っているルート(どれも使えなければ null) }]
 */
function floatingNow(devices, connections, routerId) {
  const r = findDevice(devices, routerId);
  if (!canRoute(r)) return [];
  const net = makeNet(devices, connections);
  const all = validStaticRoutes(r).concat(ospfRoutes(net, r));
  const rib = routerRoutes(net, r);
  const seen = new Set();
  return validStaticRoutes(r).filter((s) => s.ad > STATIC_AD).flatMap((s) => {
    const key = `${s.network}/${maskLength(s.mask)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const now = rib.find((x) => x.network === s.network && x.mask === s.mask && !x.down);
    return [{ key, route: now || null, others: all.filter((x) => x.network === s.network && x.mask === s.mask).length }];
  });
}

window.NetLogic.staticAd = staticAd;
window.NetLogic.standbyRoutes = standbyRoutes;
window.NetLogic.floatingNow = floatingNow;
