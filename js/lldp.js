/*
 * lldp.js
 * 隣の機器を見つける: CDP(Cisco 専用)と LLDP(どのメーカーでも使える、IEEE 802.1AB)
 * 判定だけ。DOM は触らない(画面とコマンドは lldp-ui.js)
 *
 * データの持ち方:
 *   ルーター・スイッチ device.disc = { cdp, lldp, cdpTimer, cdpHold, lldpTimer, lldpHold }
 *                      device.maker = 'other' のときは他社製(CDP を話さない)
 *                      port.cdpOff(no cdp enable)、port.lldpNoTx / port.lldpNoRx(no lldp transmit / receive)
 *   PC・サーバー       device.lldp(LLDP のソフトを動かす)
 *   AP・WLC・IP 電話   いつも CDP と LLDP の両方を話す
 */

const DISC_DEFAULT = { cdp: true, lldp: false, cdpTimer: 60, cdpHold: 180, lldpTimer: 30, lldpHold: 120 };
const DISC_MAC = { cdp: '01:00:0c:cc:cc:cc', lldp: '01:80:c2:00:00:0e' };

function normalizeDisc(device) {
  if (device.type === 'router' || device.type === 'switch') {
    if (device.maker !== 'other') delete device.maker;
    device.disc = Object.assign({}, DISC_DEFAULT, device.maker ? { lldp: true } : {}, device.disc);
    if (device.maker) device.disc.cdp = false;
    device.ports.forEach((p) => ['cdpOff', 'lldpNoTx', 'lldpNoRx'].forEach((k) => { if (!p[k]) delete p[k]; }));
  } else if (isHost(device)) device.lldp = Boolean(device.lldp);
}

/**
 * この機器のこのポートで、CDP / LLDP を送るか・受け取るか
 * @returns { tx, rx, why }(why は、動いていないときの理由)
 */
function discOn(device, port, proto) {
  const no = (why) => ({ tx: false, rx: false, why });
  if (isAirDevice(device) || (isPhone(device) && port === device.ports[0])) return { tx: true, rx: true, why: '' };
  if (isPhone(device)) return no(`${device.name} の PC ポートでは ${proto.toUpperCase()} を使わない`);
  if (isHost(device)) return proto === 'lldp' && device.lldp ? { tx: true, rx: true, why: '' } : no(proto === 'lldp' ? `${device.name} で LLDP のソフトが動いていない` : `${device.name} は CDP を話さない`);
  if (!device.disc) return no(`${device.name} は ${proto.toUpperCase()} を話さない`);
  if (proto === 'cdp') {
    if (device.maker) return no(`${device.name} は他社製なので、CDP(Cisco 専用)を話さない`);
    if (!device.disc.cdp) return no(`${device.name} で CDP が止まっている(no cdp run)`);
    return port.cdpOff ? no(`${device.name} ${port.name} で CDP が止まっている(no cdp enable)`) : { tx: true, rx: true, why: '' };
  }
  if (!device.disc.lldp) return no(`${device.name} で LLDP が動いていない(lldp run が無い)`);
  const off = [port.lldpNoTx && 'transmit', port.lldpNoRx && 'receive'].filter(Boolean);
  return { tx: !port.lldpNoTx, rx: !port.lldpNoRx, why: off.length ? `${device.name} ${port.name} で LLDP の${off.length === 2 ? '送受信' : port.lldpNoTx ? '送信' : '受信'}が止まっている(no lldp ${off.join(' / ')})` : '' };
}

// 相手に教える管理用の IP(つながっているポートの IP。無ければ、ほかの IP)
function discIp(device, port) {
  if (isHost(device) || isAirDevice(device)) return isValidIp(device.ports[0].ip) ? device.ports[0].ip : '';
  const list = l3Interfaces(device);
  const own = isValidIp(port.ip) && (device.type === 'router' || port.routed) ? port.ip : '';
  return own || (list[0] ? list[0].ip : '');
}

/**
 * ケーブルで直接つながっている機器の全部について、CDP / LLDP で見えるか
 * @returns [{ dev, type, name, localPort, peerPort(名前), my, port(相手のポート), seen(こちらに相手が見える), sees(相手にこちらが見える), why, ip }]
 */
function discLinks(devices, connections, deviceId, proto) {
  const me = findDevice(devices, deviceId);
  const list = [];
  connections.forEach((c) => {
    [[c.fromDevice, c.fromPort, c.toDevice, c.toPort], [c.toDevice, c.toPort, c.fromDevice, c.fromPort]].forEach(([a, ap, b, bp]) => {
      if (a !== deviceId) return;
      const dev = findDevice(devices, b);
      const my = me && me.ports.find((p) => p.id === ap);
      const port = dev && dev.ports.find((p) => p.id === bp);
      if (!my || !port) return;
      const row = { dev, type: isL3Switch(dev) ? 'l3switch' : dev.type, name: dev.name, localPort: my.name, peerPort: port.name, my, port, seen: false, sees: false, why: '', ip: discIp(dev, port) };
      list.push(row);
      const down = [[me, my], [dev, port]].find(([, p]) => p.shutdown || p.errdis);
      if (down) {
        row.why = `${down[0].name} ${down[1].name} が${down[1].shutdown ? ' shutdown' : ' err-disabled'} で止まっている`;
        return;
      }
      if ((isHost(me) && me.conn === 'wifi') || (isHost(dev) && dev.conn === 'wifi')) {
        row.why = 'Wi-Fi で使っているので、ケーブルは使っていない';
        return;
      }
      const x = discOn(me, my, proto);
      const y = discOn(dev, port, proto);
      row.seen = y.tx && x.rx;
      row.sees = x.tx && y.rx;
      row.why = row.seen ? '' : !y.tx ? y.why : x.why;
      row.peerWhy = row.sees ? '' : !y.rx ? y.why : x.why;
    });
  });
  return list;
}

const discNeighbors = (devices, connections, deviceId, proto) => discLinks(devices, connections, deviceId, proto).filter((x) => x.seen);

// show cdp neighbors 用(AP・WLC の画面からも呼ばれる)
function cdpNeighbors(devices, connections, deviceId) {
  return discNeighbors(devices, connections, deviceId, 'cdp');
}

// ---- シミュレーション: 自己紹介を、全部のポートから1回送る ----

/**
 * job: { type: 'disc', srcId, proto: 'cdp' | 'lldp' }
 */
function simDisc(net, b, o) {
  const dev = net.deviceMap.get(o.srcId);
  const P = o.proto.toUpperCase();
  const hold = (dev.disc || DISC_DEFAULT)[o.proto === 'cdp' ? 'cdpHold' : 'lldpHold'];
  const links = discLinks(net.devices, net.connections, dev.id, o.proto);
  const out = links.filter((l) => !l.my.shutdown && !l.port.shutdown && !l.my.errdis && !l.port.errdis && discOn(dev, l.my, o.proto).tx);
  b.nextStep();
  if (!out.length) {
    const message = (links[0] && discOn(dev, links[0].my, o.proto).why) || `${dev.name} に、つながっている機器がありません`;
    const key = portKey(dev.id, dev.ports[0].id);
    b.add({ fromKey: key, toKey: key, type: P, flow: 'disc-stop', info: 'ここで止まった', note: `${message}。何も送らない`, frame: null, ip: null, l4: [], drop: true });
    return { success: false, message };
  }
  out.forEach((l) => {
    const from = portKey(dev.id, l.my.id);
    const rx = discOn(l.dev, l.port, o.proto);
    const ip = discIp(dev, l.my);
    b.add({
      fromKey: from, toKey: portKey(l.dev.id, l.port.id), type: P, flow: `disc-${l.my.id}`,
      info: `わたしは ${dev.name} の ${l.my.name}`,
      note: rx.rx ? `「${l.port.name} の先は ${dev.name} の ${l.my.name}」と覚える(${hold} 秒たっても次が来なければ忘れる)。ほかのポートには流さない` : `${rx.why}。読まずに捨てる`,
      frame: { ...b.mkFrame(isHost(dev) ? dev.mac : ifaceMac(dev.id, l.my.id), DISC_MAC[o.proto], null, from), srcName: isHost(dev) ? dev.name : `${dev.name} ${l.my.name}`, dstName: o.proto === 'cdp' ? 'CDP 専用(Cisco の機器どうし)' : 'LLDP 専用(隣の機器まで。スイッチは中継しない)' },
      ip: null,
      l4: [['機器の名前', dev.name], ['ポート', l.my.name], ['できること', discCaps(dev).join('、')], ...(dev.type === 'switch' && voiceVlanOf(l.my) ? [['音声 VLAN', `${l.my.voiceVlan}(IP 電話はこの VLAN を使う)`]] : []), ['管理用の IP', ip || '(なし)'], ['覚えておく時間', `${hold} 秒`]],
      ...(rx.rx ? {} : { discard: true }),
    });
  });
  const heard = out.filter((l) => l.sees).map((l) => l.name);
  return { success: heard.length > 0, message: heard.length ? `${heard.join('、')} が ${dev.name} を覚えました` : `${dev.name} は送りましたが、覚えた機器はありません` };
}

function discCaps(dev) {
  if (dev.type === 'router') return ['ルーター'];
  if (dev.type === 'switch') return isL3Switch(dev) ? ['スイッチ', 'ルーター'] : ['スイッチ'];
  if (dev.type === 'ap') return ['アクセスポイント'];
  if (dev.type === 'wlc') return ['無線 LAN の親機'];
  if (isPhone(dev)) return ['電話', '端末'];
  return ['端末'];
}

Object.assign(window.NetLogic, { cdpNeighbors, discLinks, discNeighbors, discOn, DISC_DEFAULT });
