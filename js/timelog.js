/*
 * timelog.js
 * 時計(NTP)とログ(Syslog)の判定とシミュレーション。DOM は触らない
 *
 *   ルーター・スイッチ
 *     device.clock   = { offset(PC の本当の時刻との差。ミリ秒。null = まだ合わせていない), source: '' | user | ntp, zone: { name, min } }
 *     device.ntp     = { servers: [{ ip, prefer }], master: null | 1〜15 }
 *     device.logging = { on, console: 0〜7 | null, buffered: 0〜7 | null, size, trap: 0〜7 | null, hosts: [ip], stamp: null | { kind, msec, local, zone, year }, debugStamp, seq }
 *   サーバー
 *     device.ntpd    = { enabled, stratum }   時刻は、この PC の本当の時刻
 *     device.syslogd = { enabled }
 *
 * NTP: 階層(stratum)の小さいサーバーに合わせる。合わせた機器の階層は「相手 + 1」で、自分もサーバーとして答えられるようになる。
 * Syslog: 送りっぱなし(UDP 514)。届かなくても、送った機器には分からない
 */

const LOG_LEVELS = ['emergencies', 'alerts', 'critical', 'errors', 'warnings', 'notifications', 'informational', 'debugging'];
const LOG_LEVELS_JA = ['使えない', 'すぐ対応', '危険', 'エラー', '警告', '通知(リンクの up/down など)', '情報', 'デバッグ'];
const NTP_PORT = 123;
const SYSLOG_PORT = 514;
const CLOCK_COLD = Date.UTC(1993, 2, 1); // 電源を入れたばかりで、時計が合っていないとき
const CLOCK_BOOT = Date.now() - performance.now();

function newLogging() {
  return { on: true, console: 7, buffered: null, size: 4096, trap: 6, hosts: [], stamp: null, debugStamp: null, seq: false };
}

function isLogDevice(device) {
  return device.type === 'router' || device.type === 'switch';
}

function normalizeTimelog(device) {
  if (isLogDevice(device)) {
    device.clock = Object.assign({ offset: null, source: '', zone: { name: 'UTC', min: 0 } }, device.clock);
    device.ntp = Object.assign({ servers: [], master: null }, device.ntp);
    device.logging = Object.assign(newLogging(), device.logging);
  }
  if (device.type === 'server') {
    device.ntpd = Object.assign({ enabled: false, stratum: 1 }, device.ntpd);
    device.syslogd = Object.assign({ enabled: false }, device.syslogd);
  }
}

// ---- 時計 ----

// 機器 → { synced, stratum, ref, refName, offset, chain, rows }(refreshDhcp のたびに決め直す。保存はしない)
const ntpNow = new WeakMap();

function ntpState(device) {
  return ntpNow.get(device) || null;
}

// この PC の本当の時刻との差
function clockOffset(device) {
  const n = ntpState(device);
  if (n && n.synced) return n.offset;
  return device.clock.offset !== null ? device.clock.offset : CLOCK_COLD - CLOCK_BOOT;
}

function clockNow(device) {
  return Date.now() + clockOffset(device);
}

// 時刻の前に付く印。* = 合わせたことがない / . = NTP で合わせたことはあるが、今は同期していない
function clockMark(device) {
  const n = ntpState(device);
  if (n && n.synced) return '';
  if (device.clock.source === 'ntp') return '.';
  return device.clock.source === 'user' ? '' : '*';
}

const CLOCK_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CLOCK_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function clockParts(ms, zone) {
  const d = new Date(ms + zone.min * 60000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return {
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`,
    msec: p(d.getUTCMilliseconds(), 3),
    month: CLOCK_MONTHS[d.getUTCMonth()],
    day: d.getUTCDate(),
    dow: CLOCK_DAYS[d.getUTCDay()],
    year: d.getUTCFullYear(),
  };
}

// "13:52:17.123 JST Wed Dec 23 2026"(show clock の形)
function clockText(ms, zone) {
  const t = clockParts(ms, zone);
  return `${t.time}.${t.msec} ${zone.name} ${t.dow} ${t.month} ${t.day} ${t.year}`;
}

// ログの先頭に付く時刻。service timestamps が無ければ空
function logStampText(device, seqNo) {
  const { stamp, seq } = device.logging;
  const head = seq ? `${String(seqNo).padStart(6, '0')}: ` : '';
  if (!stamp) return head;
  if (stamp.kind === 'uptime') {
    const s = Math.floor(performance.now() / 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${head}${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}: `;
  }
  const zone = stamp.local ? device.clock.zone : { name: 'UTC', min: 0 };
  const t = clockParts(clockNow(device), zone);
  return `${head}${clockMark(device)}${t.month} ${String(t.day).padStart(2)}${stamp.year ? ` ${t.year}` : ''} ${t.time}${stamp.msec ? `.${t.msec}` : ''}${stamp.zone ? ` ${zone.name}` : ''}: `;
}

// ---- UDP で相手に届くか(NTP・Syslog・RADIUS で共通)----

// PC・サーバーから UDP を送って、返事をもらう(routerPing と同じ形で返す)
function hostUdp(devices, connections, src, ip, kind) {
  const net = makeNet(devices, connections);
  const from = hostIface(src);
  const problem = hostSetupProblem(net, src);
  if (problem) return { success: false, message: problem, srcIp: from.ip };
  if (from.ip === ip) return { success: true, self: true, srcIp: ip };
  const target = resolveDestination(net, ip);
  if (!target || !target.dev) return { success: false, message: `${ip} を持つ機器がこのトポロジー内にありません`, srcIp: from.ip };
  const { forward, reply } = exchange(net, from, target.iface, target.dev, kind, () => oneWay(net, src, target.iface));
  if (!forward.success) return { success: false, message: forward.message, srcIp: from.ip, portPath: forward.portPath };
  return {
    success: reply.success, message: reply.success ? '' : `${target.dev.name} までは届きましたが、応答が戻れません: ${reply.message}`,
    srcIp: from.ip, portPath: forward.portPath, replyPortPath: reply.portPath,
  };
}

/**
 * @returns { arrived, back(返事も戻るか), dev(届いた機器), seen(相手から見た自分のアドレス), why, self, srcIp, path, backPath, goTrace, backTrace }
 */
function udpProbe(devices, connections, fromId, ip, port, srcPort, proto = 'udp') {
  const src = findDevice(devices, fromId);
  const kind = { proto, port, srcPort };
  const { result: r, trace } = simRun(() => (isHost(src) ? hostUdp(devices, connections, src, ip, kind) : routerPing(devices, connections, fromId, ip, kind)));
  const cut = trace.findIndex((t) => t.start === 'reply');
  const start = trace.find((t) => t.start === 'forward');
  return {
    arrived: cut >= 0,
    back: r.success && cut >= 0,
    self: Boolean(r.self),
    dev: cut < 0 ? null : findDevice(devices, trace[cut].dev),
    seen: cut < 0 ? '' : trace[cut].pkt.dst,
    why: String(r.message || '').replace(/^往路\(Echo Request\)失敗: /, '').replace('応答(Echo Reply)', '応答'),
    srcIp: (start && start.pkt.src) || r.srcIp || '',
    path: r.portPath,
    backPath: r.replyPortPath,
    goTrace: cut < 0 ? trace : trace.slice(0, cut),
    backTrace: cut < 0 ? [] : trace.slice(cut),
  };
}

// ---- NTP ----

// ntp server の1行について、相手がどんな機器で、返事が来るか(相手の同期の状態は、まだ見ない)
function ntpProbe(devices, connections, device, srv) {
  const p = udpProbe(devices, connections, device.id, srv.ip, NTP_PORT, NTP_PORT);
  const row = { ip: srv.ip, prefer: Boolean(srv.prefer), p, ok: false, why: '', stratum: 16 };
  if (p.self) row.why = `${srv.ip} は ${device.name} 自身のアドレスです`;
  else if (!p.arrived) row.why = `${srv.ip} に届きません: ${p.why}`;
  else if (p.dev.type === 'server' ? !p.dev.ntpd.enabled : !isLogDevice(p.dev)) row.why = `${p.dev.name} で NTP サービスが動いていません`;
  else if (!p.back) row.why = p.why;
  else row.ok = true;
  return row;
}

/**
 * 全部の機器の NTP の状態を決め直して、同期した機器の時計を合わせる。
 * 何も同期していない状態から始めて、上の階層から順に広げる(お互いを見合っているだけの機器は、いつまでも同期しない)
 */
function updateNtp(devices, connections) {
  const list = devices.filter((d) => isLogDevice(d) && (d.ntp.servers.length || d.ntp.master !== null));
  devices.filter((d) => isLogDevice(d) && !list.includes(d)).forEach((d) => ntpNow.delete(d));
  if (!list.length) return;
  const probes = new Map(list.map((d) => [d, d.ntp.servers.map((s) => ntpProbe(devices, connections, d, s))]));
  let now = new Map();
  for (let turn = 0; turn < 16; turn++) {
    const next = new Map(list.map((d) => [d, ntpJudge(d, probes.get(d), now)]));
    const same = turn > 0 && list.every((d) => next.get(d).stratum === now.get(d).stratum && next.get(d).ref === now.get(d).ref);
    now = next;
    if (same) break;
  }
  list.forEach((d) => {
    const st = now.get(d);
    ntpNow.set(d, st);
    // 合わせた時刻は残る(同期が切れても、そこから進み続ける)
    if (st.synced && st.ref !== NTP_LOCAL) Object.assign(d.clock, { offset: st.offset, source: 'ntp' });
  });
}

const NTP_LOCAL = '127.127.1.1'; // ntp master が使う、自分の時計の印

function ntpJudge(device, probes, now) {
  const rows = probes.map((r) => {
    if (!r.ok) return r;
    const srv = r.p.dev;
    if (srv.type === 'server') return { ...r, stratum: srv.ntpd.stratum, ref: '.GPS.', offset: 0, chain: [] };
    const st = now.get(srv);
    if (!st || !st.synced) return { ...r, ok: false, why: `${srv.name} の時計がまだ合っていないので、答えられません(${srv.name} が NTP で同期するか、ntp master を入れると答える)` };
    if (st.chain.includes(device.id)) return { ...r, ok: false, why: `${srv.name} は ${device.name} に合わせているので、使いません(お互いに合わせ合うのを防ぐ)` };
    return { ...r, stratum: st.stratum, ref: st.ref, offset: st.offset, chain: [...st.chain, srv.id] };
  });
  const pool = rows.filter((r) => r.ok && r.stratum < 15);
  if (device.ntp.master !== null) pool.push({ ip: NTP_LOCAL, stratum: device.ntp.master - 1, offset: clockOffsetAlone(device), chain: [], local: true });
  pool.sort((a, b) => Number(Boolean(b.prefer)) - Number(Boolean(a.prefer)) || a.stratum - b.stratum);
  const best = pool[0];
  if (!best) return { synced: false, stratum: 16, ref: '', offset: null, chain: [], rows };
  return { synced: true, stratum: best.stratum + 1, ref: best.ip, refName: best.local ? '自分の時計' : best.p.dev.name, offset: best.offset, chain: best.chain, rows };
}

// NTP を考えない、自分だけの時計のずれ
function clockOffsetAlone(device) {
  return device.clock.offset !== null ? device.clock.offset : CLOCK_COLD - CLOCK_BOOT;
}

// ---- Syslog ----

/**
 * このサーバーにログが届くか。UDP なので、返事は待たない(戻りの経路が無くても届く)
 * @returns { ok, why, p }
 */
function syslogProbe(devices, connections, device, ip) {
  const p = udpProbe(devices, connections, device.id, ip, SYSLOG_PORT);
  if (p.self) return { ok: false, p, why: `${ip} は ${device.name} 自身のアドレスです` };
  if (!p.arrived) return { ok: false, p, why: p.why };
  if (p.dev.type !== 'server' || !p.dev.syslogd.enabled) return { ok: false, p, why: `${p.dev.name} で Syslog サービスが動いていません` };
  return { ok: true, p, why: '' };
}

// ---- シミュレーション ----

function simNtp(net, b, o) {
  const dev = net.deviceMap.get(o.srcId);
  const st = ntpState(dev);
  const row = (st && st.rows.find((r) => r.ip === o.dstIp)) || ntpProbe(net.devices, net.connections, dev, { ip: o.dstIp });
  const { p } = row;
  const base = { type: 'NTP', proto: 'UDP(17)' };
  const ports = [['送信元ポート', '123(NTP)'], ['宛先ポート', '123(NTP)']];
  const silent = p.arrived && !row.ok && p.back;
  b.walk({
    ...base, path: p.path || [portKey(dev.id, dev.ports[0].id)], pkt: { src: p.srcIp || '0.0.0.0', dst: o.dstIp }, trace: simPhaseTrace(p.goTrace, 'udp', false),
    info: '今、何時?(NTP クライアント)', flow: 'ntp-go', l4: [...ports, ['モード', '3(クライアント)'], ['階層(stratum)', '16(まだ合っていない)']],
    okNote: '自分の時刻と階層を書いて、返事をする', fail: p.arrived && !silent ? '' : row.why || p.why,
  });
  if (!p.arrived || silent) return { success: false, message: row.why };
  b.walk({
    ...base, path: p.backPath, pkt: { src: o.dstIp, dst: p.seen }, trace: simPhaseTrace(p.backTrace, 'udp', true),
    info: `${clockText(Date.now() + (row.ok ? row.offset : 0), { name: 'UTC', min: 0 }).replace(/\.\d+/, '')}(階層 ${row.stratum})`, flow: 'ntp-back',
    l4: [...ports, ['モード', '4(サーバー)'], ['階層(stratum)', row.stratum]],
    okNote: st && st.synced && st.ref === row.ip ? `往復にかかった時間も計算に入れて、時計を合わせる。${dev.name} の階層は、相手の ${row.stratum} に1足して ${st.stratum}`
      : `返事は来たが、今は ${st && st.synced ? `${st.ref === NTP_LOCAL ? '自分の時計(ntp master)' : st.ref}(階層 ${st.stratum - 1})` : 'ほかの相手'} のほうを使う`,
    fail: row.ok ? '' : row.why,
  });
  return { success: row.ok, message: row.ok ? `${dev.name} は ${o.dstIp}(階層 ${row.stratum})から時刻をもらえます` : row.why };
}

function simSyslog(net, b, o) {
  const dev = net.deviceMap.get(o.srcId);
  const { ok, why, p } = syslogProbe(net.devices, net.connections, dev, o.dstIp);
  const sev = Number((/%[A-Z0-9_]+-(\d)-/.exec(o.text) || [0, 6])[1]);
  b.walk({
    type: 'SYSLOG', proto: 'UDP(17)', path: p.path || [portKey(dev.id, dev.ports[0].id)], pkt: { src: p.srcIp || '0.0.0.0', dst: o.dstIp }, trace: simPhaseTrace(p.goTrace, 'udp', false),
    info: `ログ: ${o.text.length > 60 ? `${o.text.slice(0, 60)}…` : o.text}`, flow: 'syslog',
    l4: [['送信元ポート', 49152], ['宛先ポート', '514(Syslog)'], ['レベル', `${sev}(${LOG_LEVELS[sev]})`], ['メッセージ', o.text]],
    okNote: '保存する。UDP なので返事はしない(届いたかどうかは、送った機器には分からない)', fail: ok ? '' : `${why}。UDP なので、${dev.name} は届かなかったことに気づかない`,
  });
  return { success: ok, message: ok ? `${dev.name} のログが ${p.dev.name} に届きました` : why };
}

Object.assign(window.NetLogic, {
  LOG_LEVELS, LOG_LEVELS_JA, NTP_LOCAL, newLogging, isLogDevice, ntpState, updateNtp, clockNow, clockMark, clockText, clockOffset, logStampText, udpProbe, syslogProbe,
});
