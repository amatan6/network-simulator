/*
 * dot1x.js
 * 802.1X(つないだ人を確認してからポートを開ける)の判定とシミュレーション。DOM は触らない
 *
 * 登場するもの:
 *   サプリカント     PC・サーバー。device.dot1x = { enabled, user, password }
 *   オーセンティケーター スイッチ。device.dot1x = { aaa, method, authz, enabled, servers: [{ name, ip, authPort, acctPort, key }] }
 *                    ポートは port.dot1x = { control, pae, guest, fail, critical }
 *   認証サーバー     サーバー。device.radius = { enabled, port, clients: [{ ip, key }], users: [{ name, password, vlan }] }
 *
 * makeNet のたびに dot1xUpdate で各ポートの状態を決めて、dot1xNow に入れる(保存はしない)。
 * スイッチが RADIUS サーバーまで本当に届くかも、ほかの通信と同じ計算で確かめる。
 */

const DOT1X_PAE_MAC = '01:80:c2:00:00:03'; // EAPOL の宛先(PAE グループアドレス)

// ポート → { status: auth | unauth | down, blocked, by: server | guest | fail | critical, vlan, code, text, user, host, mac, tries }
const dot1xNow = new WeakMap();
let dot1xBusy = false;

function newDot1xPort() {
  return { control: 'force-authorized', pae: false, guest: null, fail: null, critical: null };
}

function normalizeDot1x(device) {
  if (device.type === 'switch') {
    device.dot1x = Object.assign({ aaa: false, method: false, authz: false, enabled: false, servers: [] }, device.dot1x);
    device.ports.forEach((p) => { if (p.dot1x) p.dot1x = Object.assign(newDot1xPort(), p.dot1x); });
  }
  if (device.type === 'pc' || device.type === 'server') {
    device.dot1x = Object.assign({ enabled: false, user: '', password: '' }, device.dot1x);
  }
  if (device.type === 'server') {
    device.radius = Object.assign({ enabled: false, port: 1812, clients: [], users: [] }, device.radius);
  }
}

// 認証で開け閉めするポートか。system-auth-control が無いと、ポートの設定があっても素通しになる
function dot1xActive(sw, port) {
  return Boolean(sw.dot1x && sw.dot1x.enabled && port.dot1x && port.dot1x.control !== 'force-authorized'
    && port.mode === 'access' && !port.routed && !port.channel);
}

function dot1xState(port) {
  return (port && dot1xNow.get(port)) || null;
}

function dot1xBlocked(port) {
  const s = dot1xState(port);
  return Boolean(s && s.blocked);
}

// 今のアクセス VLAN(認証の結果で、設定と違う VLAN に入っていることがある)
function accessVlanOf(port) {
  const s = dot1xState(port);
  return (s && s.vlan) || port.accessVlan || 1;
}

// ---- RADIUS サーバーへの問い合わせ ----

/**
 * RADIUS サーバー1台に聞く
 * @returns { name, ip, port, answered, accept, code, why, vlan, dev, seen, path, back, goTrace, backTrace, srcIp }
 *   answered: false は返事が無い(タイムアウト)。why はその理由
 */
function radiusTry(devices, connections, sw, srv, user, password) {
  const base = { name: srv.name, ip: srv.ip, port: srv.authPort, answered: false, accept: false, code: '', why: '', vlan: null };
  const ng = (code, why, more) => ({ ...base, code, why, ...more });
  if (!isValidIp(srv.ip)) return ng('noaddr', `radius server ${srv.name} に address ipv4 がありません`);
  if (!srv.key) return ng('nokey', `radius server ${srv.name} に key(共有キー)がありません`);
  const { result: r, trace } = simRun(() => routerPing(devices, connections, sw.id, srv.ip, { proto: 'udp', port: srv.authPort }));
  const cut = trace.findIndex((t) => t.start === 'reply');
  const start = trace.find((t) => t.start === 'forward');
  const at = {
    srcIp: (start && start.pkt.src) || r.srcIp || '',
    path: r.portPath, back: r.replyPortPath,
    goTrace: cut < 0 ? trace : trace.slice(0, cut), backTrace: cut < 0 ? [] : trace.slice(cut),
  };
  const why = String(r.message || '').replace(/^往路\(Echo Request\)失敗: /, '').replace('応答(Echo Reply)', '応答');
  if (cut < 0) return ng('unreachable', r.self ? `${srv.ip} は ${sw.name} 自身のアドレスです` : `${srv.ip} に届きません: ${why}`, at);
  const dev = findDevice(devices, trace[cut].dev);
  const seen = trace[cut].pkt.dst; // サーバーから見たスイッチのアドレス
  Object.assign(at, { dev, seen });
  const rad = dev.type === 'server' ? dev.radius : null;
  if (!rad || !rad.enabled) return ng('noservice', `${dev.name} で RADIUS サービスが動いていません`, at);
  if (rad.port !== srv.authPort) return ng('port', `ポート番号が違います(${sw.name} は UDP ${srv.authPort} に送っていて、${dev.name} は UDP ${rad.port} で待っている)`, at);
  const client = rad.clients.find((c) => c.ip === seen);
  if (!client) return ng('client', `${dev.name} に、クライアントとして ${sw.name} の IP(${seen})が登録されていません。知らない相手なので返事をしません`, at);
  if (client.key !== srv.key) return ng('key', `共有キーが ${sw.name} と ${dev.name} で違います。${dev.name} は返事をしません`, at);
  if (!r.success) return ng('noreturn', why, at);
  const u = rad.users.find((x) => x.name === user);
  if (!u) return { ...base, ...at, answered: true, code: 'user', why: `${dev.name} にユーザー「${user}」が登録されていません` };
  if (u.password !== password) return { ...base, ...at, answered: true, code: 'password', why: `ユーザー「${user}」のパスワードが違います` };
  return { ...base, ...at, answered: true, accept: true, code: 'ok', vlan: Number.isInteger(u.vlan) ? u.vlan : null };
}

// 登録した順に聞いて、最初に返事をしたサーバーの答えで決まる(断られたら、次のサーバーには聞かない)
// host: 認証を受ける機器。それがサーバー自身なら、まだ閉じているポートの先なので聞けない
function radiusAsk(devices, connections, sw, user, password, host) {
  const tries = [];
  for (const srv of sw.dot1x.servers) {
    const t = host && host.ports[0].ip === srv.ip
      ? { name: srv.name, ip: srv.ip, port: srv.authPort, answered: false, code: 'self', why: `${host.name} 自身がこのサーバーなので、${host.name} のポートが開くまで聞けません(サーバーのポートには 802.1X を入れません)`, vlan: null }
      : radiusTry(devices, connections, sw, srv, user, password);
    tries.push(t);
    if (t.answered) break;
  }
  const last = tries[tries.length - 1];
  return { tries, answer: last && last.answered ? last : null };
}

// ---- ポートの状態 ----

function dot1xJudge(net, sw, port, ask) {
  const cfg = port.dot1x;
  const peerKey = net.cables.get(portKey(sw.id, port.id));
  if (!peerKey) return { status: 'down', blocked: true, code: 'down', text: 'リンクが down', tries: [] };
  const host = net.deviceMap.get(deviceIdFromPortKey(peerKey));
  const base = { host, mac: keyMac(net, peerKey) || '', user: '', vlan: null, tries: [], by: '' };
  const closed = (code, text, more) => ({ ...base, status: 'unauth', blocked: true, code, text, ...more });
  // 認証できなかったときに、代わりに入れる VLAN
  const into = (by, vlan, label, why, more) => {
    if (!switchHasVlan(sw, vlan)) return closed('novlan', `${label} VLAN ${vlan} が ${sw.name} にありません(入れようとした理由: ${why})`, more);
    return { ...base, status: 'auth', blocked: false, by, vlan, code: by, text: `${label} VLAN ${vlan} に入れています(理由: ${why})`, ...more };
  };
  if (cfg.control === 'force-unauthorized') return closed('force', 'force-unauthorized(いつも閉じる設定)になっています');
  if (!cfg.pae) return closed('nopae', 'dot1x pae authenticator が無いので、認証が始まりません');

  const sup = host.type === 'pc' || host.type === 'server' ? host.dot1x : null;
  if (!sup || !sup.enabled) {
    const why = sup ? `${host.name} の 802.1X が OFF で、認証の問い合わせに答えません` : `${host.name} は 802.1X に答えない機器です`;
    return cfg.guest ? into('guest', cfg.guest, 'ゲスト', why) : closed('silent', why);
  }
  const user = sup.user;
  if (!sw.dot1x.method) return closed('nomethod', 'aaa authentication dot1x default group radius が無いので、確認する方法が決まっていません', { user });
  if (!sw.dot1x.servers.length) return closed('noserver', 'radius server が1台も登録されていません', { user });

  const { tries, answer } = ask(user, sup.password, host);
  const more = { user, tries };
  if (!answer) {
    const why = `RADIUS サーバーから返事がありません(${tries.map((t) => `${t.name}: ${t.why}`).join(' / ')})`;
    return cfg.critical ? into('critical', cfg.critical, 'サーバー停止時の', why, more) : closed('dead', why, more);
  }
  if (!answer.accept) {
    return cfg.fail ? into('fail', cfg.fail, '認証失敗時の', answer.why, more) : closed('reject', `認証に失敗しました: ${answer.why}`, more);
  }
  const ok = { ...base, ...more, status: 'auth', blocked: false, by: 'server', code: 'ok', server: answer.name };
  if (answer.vlan === null) return { ...ok, text: `${user} の認証に成功(VLAN ${port.accessVlan})` };
  if (!sw.dot1x.authz) return { ...ok, text: `${user} の認証に成功(VLAN ${port.accessVlan})。RADIUS は VLAN ${answer.vlan} を指定していますが、aaa authorization network が無いので使いません` };
  if (!switchHasVlan(sw, answer.vlan)) return closed('novlan', `認証には成功しましたが、RADIUS が指定した VLAN ${answer.vlan} が ${sw.name} にありません`, more);
  return { ...ok, vlan: answer.vlan, text: `${user} の認証に成功。RADIUS の指定で VLAN ${answer.vlan} に入れています` };
}

/**
 * 全ポートの状態を決め直す。最初は全部閉じておき、サーバーへ届くポートから順に開いていく
 * (サーバー自身が閉じたポートの先にいると、いつまでも開かない。実機と同じ)
 */
function dot1xUpdate(devices, connections) {
  if (dot1xBusy) return;
  const list = [];
  devices.forEach((sw) => {
    if (sw.type !== 'switch') return;
    sw.ports.forEach((port) => {
      if (dot1xActive(sw, port)) list.push({ sw, port });
      else dot1xNow.delete(port);
    });
  });
  if (!list.length) return;
  const keep = { trace: simTrace, quiet: quietProbe };
  dot1xBusy = true;
  try {
    list.forEach(({ port }) => dot1xNow.set(port, { status: 'unauth', blocked: true, code: 'start', text: '認証の途中', tries: [], vlan: null }));
    for (let turn = 0; turn < 6; turn++) {
      const net = makeNet(devices, connections);
      const memo = new Map();
      const next = list.map(({ sw, port }) => dot1xJudge(net, sw, port, (user, password, host) => {
        const k = JSON.stringify([sw.id, user, password, host.type === 'server' ? host.id : '']);
        if (!memo.has(k)) memo.set(k, radiusAsk(devices, connections, sw, user, password, host));
        return memo.get(k);
      }));
      let moved = false;
      list.forEach(({ port }, i) => {
        const old = dot1xNow.get(port);
        if (old.blocked !== next[i].blocked || old.vlan !== next[i].vlan) moved = true;
        dot1xNow.set(port, next[i]);
      });
      if (!moved) break;
    }
  } finally {
    dot1xBusy = false;
    simTrace = keep.trace;
    quietProbe = keep.quiet;
  }
}

// 機器の口の先が、認証で閉じたポートなら、その理由(通信できない理由の説明に使う)
function dot1xReason(net, key) {
  const peer = net.cables.get(key);
  const { dev, port } = peer ? getPort(net, peer) : {};
  if (!dev || dev.type !== 'switch' || !dot1xBlocked(port)) return '';
  if (dot1xBusy) return `その手前の ${dev.name} ${port.name} が 802.1X で閉じています(RADIUS サーバーのポートには 802.1X を入れません)`;
  return `${dev.name} ${port.name} は 802.1X の認証が済んでいないので、通信を止めています: ${dot1xState(port).text}`;
}

// 途中(スイッチどうし・ルーターなど)の線が、認証で閉じているところ
function dot1xIssues(net) {
  return net.devices.filter((d) => d.type === 'switch').flatMap((sw) => sw.ports.filter((p) => {
    const s = dot1xState(p);
    return s && s.blocked && s.host && !['pc', 'server'].includes(s.host.type);
  }).map((p) => `${sw.name} ${p.name} が 802.1X で閉じています(${dot1xState(p).text})`));
}

const DOT1X_BY = { guest: 'ゲスト', fail: '認証失敗時の', critical: 'サーバー停止時の', server: 'RADIUS が指定した' };

// VLAN の番号に添える説明(設定と違う VLAN に入っているとき)
function dot1xVlanNote(port) {
  const s = dot1xState(port);
  return s && s.vlan ? `802.1X: ${DOT1X_BY[s.by]} VLAN` : '';
}

// 802.1X の設定が入っているポートの一覧: [{ port, cfg, active, st }]
function dot1xPorts(devices, connections, swId) {
  makeNet(devices, connections);
  const sw = findDevice(devices, swId);
  return sw.ports.filter((p) => p.dot1x).map((port) => ({ port, cfg: port.dot1x, active: dot1xActive(sw, port), st: dot1xState(port) }));
}

// PC から見た状態: { sw, port, active, st }。スイッチにつながっていなければ null
function dot1xHost(devices, connections, hostId) {
  const host = findDevice(devices, hostId);
  if (!host || host.conn === 'wifi') return null;
  const at = attachedSwitchPort(devices, connections, hostId, host.ports[0].id);
  if (!at) return null;
  return { sw: at.switchDevice, port: at.port, active: dot1xActive(at.switchDevice, at.port), st: dot1xState(at.port) };
}

// ---- シミュレーション ----

/**
 * 認証のやりとり。job: { srcId: PC }
 * 実機の PEAP などは EAP の往復がもっと多い。ここでは1往復にまとめる
 */
function simDot1x(net, b, o) {
  // 認証が終わるまでは閉じているものとして見せる(サーバー探しの ARP などが、このポートに流れないように)
  const at = (net.cables.get(portKey(o.srcId, net.deviceMap.get(o.srcId).ports[0].id)) || '');
  const { port } = at ? getPort(net, at) : {};
  const st = dot1xState(port);
  if (!st) return simDot1xRun(net, b, o, null);
  dot1xNow.set(port, { ...st, blocked: true, vlan: null });
  try {
    return simDot1xRun(net, b, o, st);
  } finally {
    dot1xNow.set(port, st);
  }
}

function simDot1xRun(net, b, o, st) {
  const host = net.deviceMap.get(o.srcId);
  const hostKey = portKey(host.id, host.ports[0].id);
  const peer = net.cables.get(hostKey);
  const at = peer ? getPort(net, peer) : {};
  const stop = (key, type, note, info = 'ここで止まった') => {
    b.nextStep();
    b.add({ fromKey: key, toKey: key, type, flow: `eap-stop-${key}`, info, note, frame: null, ip: null, l4: [], drop: true });
  };
  if (!at.dev || at.dev.type !== 'switch') {
    const message = peer ? `${host.name} の相手 ${at.dev.name} は 802.1X のスイッチではありません` : `${host.name} にケーブルがつながっていません`;
    stop(hostKey, 'EAPOL', message);
    return { success: false, message };
  }
  const { dev: sw, port } = at;
  const swKey = peer;
  const sup = host.dot1x || {};
  let n = 0;
  const eap = (up, info, note, rows, more) => {
    n += 1;
    b.nextStep();
    const f = b.mkFrame(up ? host.mac : ifaceMac(sw.id, port.id), DOT1X_PAE_MAC, null, hostKey);
    b.add({
      fromKey: up ? hostKey : swKey, toKey: up ? swKey : hostKey, type: 'EAPOL', flow: `eap-${n}`, info, note,
      frame: { ...f, srcName: up ? host.name : `${sw.name} ${port.name}`, dstName: 'PAE グループ(EAPOL 専用。スイッチは中継しない)' },
      ip: null, l4: rows, ...more,
    });
  };
  const inSwitch = (info, note) => {
    b.nextStep();
    b.add({ fromKey: swKey, toKey: swKey, type: 'EAPOL', flow: 'eap-in', info, note, frame: null, ip: null, l4: [] });
  };
  const id = `「${sup.user}」`;

  if (!st) {
    if (sup.enabled) eap(true, 'EAPOL-Start(認証を始めて)', `${port.name} では 802.1X を使っていないので、返事をしない。ポートは最初から開いている`, [['種類', 'EAPOL-Start']], { discard: true });
    else inSwitch('認証なし', `${port.name} では 802.1X を使っていないので、認証なしで通す`);
    return { success: true, message: `${sw.name} ${port.name} は 802.1X を使っていないので、認証なしで通ります` };
  }
  if (st.code === 'force' || st.code === 'nopae') {
    if (sup.enabled) eap(true, 'EAPOL-Start(認証を始めて)', '認証を受け付けていないので、返事をしない', [['種類', 'EAPOL-Start']], { discard: true });
    stop(swKey, 'EAPOL', st.text);
    return { success: false, message: st.text };
  }
  if (!sup.enabled) {
    const ask = [['EAP', 'Request(要求) / Identity']];
    eap(false, 'EAP-Request / Identity(誰ですか?)', '802.1X が OFF なので、何のことか分からず捨てる', ask, { discard: true });
    eap(false, 'もう一度: 誰ですか?', '返事をしない。スイッチは何度か聞いてから、あきらめる', ask, { discard: true });
    if (st.blocked) stop(swKey, 'EAPOL', `${st.text}。EAPOL 以外のフレームは全部捨てる`);
    else inSwitch(`ゲスト VLAN ${st.vlan} に入れる`, `返事が無いので、802.1X を使えない機器とみなす。${port.name} をゲスト VLAN ${st.vlan} で開ける`);
    return { success: !st.blocked, message: st.text };
  }

  eap(true, 'EAPOL-Start(認証を始めて)', `${port.name} はまだ閉じているが、EAPOL だけは受け取る。だれなのかを聞く`, [['種類', 'EAPOL-Start']]);
  eap(false, 'EAP-Request / Identity(誰ですか?)', `ユーザー名 ${id} を答える`, [['EAP', 'Request(要求) / Identity']]);
  eap(true, `EAP-Response / Identity: ${sup.user}`, st.code === 'nomethod' || st.code === 'noserver' ? 'ユーザー名は聞けたが、確かめる先が決まっていない' : 'スイッチは自分では判断しない。EAP の中身を RADIUS に詰め替えて、サーバーに聞く', [['EAP', 'Response(応答) / Identity'], ['ユーザー名', sup.user]]);

  const radius = (t, i, up, msg, info, okNote, rows, fail) => b.walk({
    type: 'RADIUS', proto: 'UDP(17)', path: (up ? t.path : t.back) || [portKey(sw.id, port.id)],
    pkt: up ? { src: t.srcIp, dst: t.ip } : { src: t.ip, dst: t.seen },
    trace: simPhaseTrace(up ? t.goTrace : t.backTrace, 'udp', !up), info, flow: `rad-${i}-${msg}`,
    l4: [...(up ? [['送信元ポート', 1645], ['宛先ポート', `${t.port}(RADIUS 認証)`]] : [['送信元ポート', `${t.port}(RADIUS 認証)`], ['宛先ポート', 1645]]), ['メッセージ', msg], ...rows],
    okNote, fail: fail || '',
  });
  const who = [['User-Name', sup.user]];
  let answer = null;
  st.tries.forEach((t, i) => {
    const req = 'Access-Request(この人を通していい?)';
    if (['noaddr', 'nokey', 'self'].includes(t.code)) {
      stop(swKey, 'RADIUS', t.why, `${t.name} に聞けない`);
      return;
    }
    if (!t.answered) {
      const lost = t.code === 'noreturn';
      radius(t, i, true, 'Access-Request', req, 'ユーザーを確かめて、返事をする', who, lost ? '' : t.why);
      if (lost) radius(t, i, false, 'Access-Challenge', 'Access-Challenge', '', [], t.why);
      return;
    }
    answer = t;
    radius(t, i, true, 'Access-Request', req, `登録してあるクライアント(${t.seen})からで、共有キーも合っている。パスワードの証明を求める`, who);
    radius(t, i, false, 'Access-Challenge', 'Access-Challenge(証明して)', 'RADIUS から EAP を取り出して、PC に渡す', [['EAP', 'Request(PEAP)']]);
    eap(false, 'EAP-Request(PEAP): 証明して', 'パスワードをそのまま送らずに、知っていることだけを暗号の中で証明する', [['EAP', 'Request(要求) / PEAP']]);
    eap(true, 'EAP-Response(PEAP): 証明', 'また RADIUS に詰め替えて、サーバーに送る', [['EAP', 'Response(応答) / PEAP']]);
    const vlan = t.accept && t.vlan !== null ? [['Tunnel-Private-Group-ID', `${t.vlan}(入れてほしい VLAN)`]] : [];
    radius(t, i, true, 'Access-Request 2', 'Access-Request(証明を渡す)', t.accept ? '登録と合っている。通してよいと返事をする' : `${t.why}。断る返事をする`, who);
    if (t.accept) radius(t, i, false, 'Access-Accept', 'Access-Accept(通してよい)', `${port.name} ${st.blocked ? 'は開けられない' : 'を開ける'}。${st.text}`, vlan);
    else radius(t, i, false, 'Access-Reject', 'Access-Reject(通さない)', st.blocked ? `${port.name} は閉じたままにする` : st.text, []);
  });

  if (st.by === 'server') eap(false, 'EAP-Success', '認証 OK。ここからふつうの通信ができる', [['EAP', 'Success(成功)']]);
  else {
    if (!answer) inSwitch(st.tries.length ? '時間切れ' : '確かめられない', st.text);
    if (st.by === 'critical') eap(false, 'EAP-Success', `確かめられなかったが、サーバー停止時の VLAN ${st.vlan} で開けてもらえた`, [['EAP', 'Success(成功)']]);
    else eap(false, 'EAP-Failure', st.blocked ? `認証に失敗。ポートは閉じたままで、EAPOL 以外は捨てられる${answer ? `(${st.text})` : ''}` : `認証に失敗。代わりに VLAN ${st.vlan} で開けてもらえた`, [['EAP', 'Failure(失敗)']]);
  }
  return { success: !st.blocked, message: st.text };
}

Object.assign(window.NetLogic, {
  newDot1xPort, dot1xActive, dot1xState, dot1xBlocked, accessVlanOf, dot1xVlanNote, dot1xPorts, dot1xHost, radiusAsk, switchHasVlan, DOT1X_BY,
});
