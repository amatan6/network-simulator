/*
 * timelog-ui.js
 * 時計(NTP)とログ(Syslog)の画面まわり: IOS のメッセージの出口、IOS のコマンド(ios.js の木に足す)、設定パネル(app.js から呼ぶ)
 * 判定は timelog.js
 */

// ---- IOS のメッセージの出口 ----

const logRuns = new WeakMap(); // 機器 → { buffer: [行], count: { console, buffer, trap }, seq, hosts: Map(IP → { sent, ok }) }
const syslogBoxes = new WeakMap(); // サーバー → [{ at, from, sev, text }](届いたログ。保存はしない)
const SYSLOG_BOX_MAX = 200;
let syslogSimJob = null; // 今打ったコマンドで送ったログ(シミュレーション用)

function logRun(device) {
  if (!logRuns.has(device)) logRuns.set(device, { buffer: [], count: { console: 0, monitor: 0, buffer: 0, trap: 0 }, seq: 0, hosts: new Map() });
  return logRuns.get(device);
}

/**
 * IOS のメッセージ(%SYS-5-CONFIG_I など)を出す。時刻を付けて、コンソール・バッファ・Syslog サーバーへ、レベルに応じて送る。
 * メッセージの形ではない行は、そのままコンソールに出す
 */
function iosMsg(device, ...lines) {
  const cfg = device.logging;
  const run = logRun(device);
  const shown = [];
  const sent = [];
  const texts = [];
  lines.forEach((line) => {
    const m = /^%[A-Z0-9_]+-(\d)-[A-Z0-9_]+: /.exec(line);
    if (!m) {
      shown.push(line);
      return;
    }
    const sev = Number(m[1]);
    run.seq += 1;
    const text = logStampText(device, run.seq) + line;
    texts.push(text);
    if (cfg.console !== null && sev <= cfg.console) {
      shown.push(text);
      run.count.console += 1;
    }
    if (!cfg.on) return; // no logging on: コンソール以外には出さない
    if (cfg.buffered !== null && sev <= cfg.buffered) {
      run.buffer.push(text);
      run.count.buffer += 1;
      while (run.buffer.length > 1 && run.buffer.join('\n').length > cfg.size) run.buffer.shift();
    }
    if (cfg.trap !== null && sev <= cfg.trap) sent.push({ sev, text });
  });
  if (shown.some((l) => l !== '')) {
    ownConsole(device).lines.push(...shown); // リモートの画面には出ない(terminal monitor を打った画面だけに出る)
    paintWindow(device);
  }
  if (cfg.on && texts.length) vtySessions(device).filter((s) => s.monitor).forEach((s) => {
    s.cs.lines.push(...texts);
    run.count.monitor += texts.length;
    paintWindow(getDevice(s.hostId) || device);
  });
  if (sent.length && cfg.hosts.length) syslogSend(device, sent);
  snmpTrapMsgs(device, lines); // js/snmp-ui.js
}

function syslogSend(device, list) {
  const run = logRun(device);
  run.count.trap += list.length;
  device.logging.hosts.forEach((ip) => {
    const r = window.NetLogic.syslogProbe(state.devices, state.connections, device, ip);
    if (!run.hosts.has(ip)) run.hosts.set(ip, { sent: 0, ok: null });
    const h = run.hosts.get(ip);
    h.sent += list.length;
    if (r.ok) {
      if (!syslogBoxes.has(r.p.dev)) syslogBoxes.set(r.p.dev, []);
      const box = syslogBoxes.get(r.p.dev);
      list.forEach((x) => box.push({ at: Date.now(), from: r.p.seen || r.p.srcIp, name: device.name, sev: x.sev, text: x.text }));
      if (box.length > SYSLOG_BOX_MAX) box.splice(0, box.length - SYSLOG_BOX_MAX);
      const d = getDevice(selectedDeviceId);
      if (d === r.p.dev && !document.getElementById('config-content').contains(document.activeElement)) renderConfigPanel();
    }
    if (h.ok !== r.ok) log(r.ok ? `📨 ${device.name} のログが、${r.p.dev.name}(${ip})に届いています` : `📭 ${device.name} のログが、Syslog サーバー ${ip} に届きません — ${r.why}`);
    h.ok = r.ok;
    syslogSimJob = { type: 'syslog', srcId: device.id, dstIp: ip, text: list[list.length - 1].text };
  });
}

// コマンドが終わったとき: シミュレーションが ON で、ほかの流れを見せていなければ、送ったログ・トラップの流れを見せる
function syslogSimAfter(device, jobsBefore) {
  const jobs = [syslogSimJob, snmpSimJob].filter((j) => j && j.srcId === device.id).map((j) => ({ ...j, keep: true }));
  syslogSimJob = null;
  snmpSimJob = null; // js/snmp-ui.js
  if (jobs.length && sim.on && sim.jobs === jobsBefore) simStart(jobs);
}

// ---- 構成が変わったとき(refreshDhcp から呼ばれる)----

const ntpSeen = new WeakMap(); // 機器 → 前に知らせた、合わせている相手
const linkSeen = new WeakMap(); // 機器 → { ポートの ID: 状態 }

function notifyNtp() {
  const N = window.NetLogic;
  N.updateNtp(state.devices, state.connections);
  const list = state.devices.filter((d) => N.isLogDevice(d));
  list.forEach((d) => {
    const st = N.ntpState(d);
    const now = st && st.synced ? st.ref : '';
    const before = ntpSeen.get(d);
    ntpSeen.set(d, now);
    if (before === undefined || before === now) return;
    if (now === N.NTP_LOCAL) log(`🕒 ${d.name}: 自分の時計を基準にします(ntp master。階層 ${st.stratum})`);
    else if (now) log(`🕒 ${d.name}: NTP で ${st.refName}(${now})に時計を合わせました(階層 ${st.stratum})。実機では、合うまで数分かかります`);
    else if (st) log(`🕒 ${d.name}: NTP の同期が切れました${st.rows.length ? ` — ${st.rows[0].why}` : ''}`);
  });
  // 相手の都合やケーブルの抜き差しで、ポートの up / down が変わったとき(自分の shutdown は、コマンドの側で出す)
  list.forEach((d) => {
    const before = linkSeen.get(d);
    const now = {};
    d.ports.forEach((p) => { now[p.id] = N.portStatus(state.devices, state.connections, d.id, p.id); });
    linkSeen.set(d, now);
    if (!before) return;
    d.ports.forEach((p) => {
      const [a, b] = [before[p.id], now[p.id]];
      if (a === b || !a || a === 'admin' || b === 'admin' || p.errdis) return;
      const name = fullIfName(p.name);
      if (b === 'up') iosMsg(d, `%LINK-3-UPDOWN: Interface ${name}, changed state to up`, ...(dot1xActive(d, p) ? [] : [`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${name}, changed state to up`])); // 802.1X のポートは、認証のあとで up になる
      else iosMsg(d, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${name}, changed state to down`, `%LINK-3-UPDOWN: Interface ${name}, changed state to down`);
    });
  });
}

// ---- IOS: コマンドの木 ----

const LOG_LEVEL_ARG = '[レベル 0〜7 | emergencies … debugging]';

function iosTimelogConfigKeys(k) {
  const node = (no) => ({
    logging: {
      h: no ? 'ログの設定を消す' : 'ログの設定(logging <IP> で Syslog サーバーへ送る)',
      arg: '<Syslog サーバーの IP>',
      run: (c) => cfgLogHost(c, !no),
      k: {
        host: { h: no ? 'Syslog サーバーをやめる' : 'Syslog サーバーへ送る', arg: '<IPアドレス>', run: (c) => cfgLogHost(c, !no) },
        trap: { h: no ? 'Syslog サーバーへは送らない' : 'Syslog サーバーへ送るレベル(既定は informational = 6 まで)', arg: LOG_LEVEL_ARG, run: (c) => cfgLogLevel(c, 'trap', no) },
        console: { h: no ? 'コンソールに出さない' : 'コンソールに出すレベル(既定は全部)', arg: LOG_LEVEL_ARG, run: (c) => cfgLogLevel(c, 'console', no) },
        buffered: { h: no ? '機器の中に残さない' : '機器の中(メモリ)に残す。show logging で見る', arg: `[大きさ 4096〜] ${LOG_LEVEL_ARG}`, run: (c) => cfgLogLevel(c, 'buffered', no) },
        on: { h: no ? 'コンソール以外のログを全部止める' : 'ログを使う(既定)', run: (c) => cfgLogOn(c, !no) },
      },
    },
    clock: { h: '時計の設定', k: { timezone: { h: no ? 'UTC に戻す' : '時間帯(日本は JST 9)', arg: no ? '' : '<名前> <UTC との時差> [分]', run: (c) => cfgTimezone(c, no) } } },
    ntp: {
      h: 'NTP(時計を合わせる)',
      k: {
        server: { h: no ? 'NTP サーバーをやめる' : '時刻を教えてもらう NTP サーバー', arg: no ? '<IPアドレス>' : '<IPアドレス> [prefer]', run: (c) => cfgNtpServer(c, !no) },
        master: { h: no ? '自分の時計を基準にするのをやめる' : '自分の時計を基準にして、ほかの機器に教える', arg: '[階層 1〜15。既定は 8]', run: (c) => cfgNtpMaster(c, !no) },
      },
    },
  });
  Object.assign(k, node(false));
  Object.assign(k.no.k, node(true));
  [[k, false], [k.no.k, true]].forEach(([at, no]) => {
    if (!at.service) at.service = { h: no ? 'サービスを止める' : 'サービスの設定', k: {} };
    const what = 'datetime [msec] [localtime] [show-timezone] [year] | uptime';
    at.service.k.timestamps = {
      h: no ? '時刻を付けない' : 'メッセージに時刻を付ける',
      k: { log: { h: 'ログのメッセージ', arg: what, run: (c) => cfgStamps(c, 'stamp', no) }, debug: { h: 'デバッグのメッセージ', arg: what, run: (c) => cfgStamps(c, 'debugStamp', no) } },
    };
    at.service.k['sequence-numbers'] = { h: no ? '通し番号を付けない(既定)' : 'メッセージに通し番号を付ける', run: (c) => cfgLogSeq(c, !no) };
  });
}

function iosTimelogShowKeys(k) {
  k.clock = { h: '今の時刻', run: (c) => showClock(c, false), k: { detail: { h: '何に合わせたかも出す', run: (c) => showClock(c, true) } } };
  k.logging = { h: 'ログの設定と、機器の中に残ったログ', run: showLogging };
  k.ntp = { h: 'NTP の状態', k: { status: { h: '同期しているか・階層', run: showNtpStatus }, associations: { h: 'NTP サーバーの一覧', run: showNtpAssoc } } };
}

function iosTimelogExecKeys(k) {
  k.clock = { h: '時計を合わせる', k: { set: { h: '手で合わせる', arg: '<時:分:秒> <日> <月 例: Dec> <年>', run: execClockSet } } };
  if (!k.clear) k.clear = { h: '表やカウンターを消す', k: {} };
  k.clear.k.logging = { h: '機器の中に残ったログを消す', run: clearLogging };
}

// ---- IOS: 設定 ----

function logLevelOf(word) {
  const w = String(word || '').toLowerCase();
  if (/^[0-7]$/.test(w)) return Number(w);
  const hit = window.NetLogic.LOG_LEVELS.map((x, i) => [x, i]).filter(([x]) => w && x.startsWith(w));
  return hit.length === 1 ? hit[0][1] : null;
}

async function cfgLogHost(c, on) {
  const [ip] = c.rest;
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  if (c.rest.length > 1) return iosBad(c, 1);
  const { logging } = c.device;
  const had = logging.hosts.includes(ip);
  logging.hosts = logging.hosts.filter((x) => x !== ip);
  if (on) logging.hosts.push(ip);
  logRun(c.device).hosts.delete(ip); // 届くかどうかを、もう一度知らせる
  iosApplied();
  if (on && !had) iosMsg(c.device, `%SYS-6-LOGGINGHOST_STARTSTOP: Logging to host ${ip} port 514 started - CLI initiated`);
  if (on && logging.trap === null) log(`💡 ${c.device.name}: no logging trap が入っているので、Syslog サーバーへは何も送りません`);
  return undefined;
}

async function cfgLogLevel(c, key, no) {
  const { logging } = c.device;
  if (no) {
    logging[key] = null;
    if (key === 'buffered') logRun(c.device).buffer = [];
    iosApplied();
    return undefined;
  }
  let level = key === 'trap' ? 6 : 7;
  let { size } = logging;
  let i = 0;
  if (key === 'buffered') {
    size = 4096;
    if (/^\d{2,}$/.test(c.rest[0] || '')) {
      size = Number(c.rest[0]);
      if (size < 4096 || size > 2147483647) return iosBad(c, 0);
      i = 1;
    }
  }
  if (c.rest[i] !== undefined) {
    level = logLevelOf(c.rest[i]);
    if (level === null) return iosBad(c, i);
    i += 1;
  }
  if (c.rest.length > i) return iosBad(c, i);
  logging[key] = level;
  logging.size = size;
  iosApplied();
  return undefined;
}

async function cfgLogOn(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.logging.on = on;
  iosApplied();
  return undefined;
}

async function cfgLogSeq(c, on) {
  if (c.rest.length) return iosBad(c, 0);
  c.device.logging.seq = on;
  iosApplied();
  return undefined;
}

async function cfgStamps(c, key, no) {
  if (no) {
    c.device.logging[key] = null;
    iosApplied();
    return undefined;
  }
  const is = (w, full) => Boolean(w) && full.startsWith(w.toLowerCase());
  const r = { kind: 'uptime', msec: false, local: false, zone: false, year: false };
  if (is(c.rest[0], 'datetime')) {
    r.kind = 'datetime';
    for (let i = 1; i < c.rest.length; i++) {
      const hit = [['msec', 'msec'], ['localtime', 'local'], ['show-timezone', 'zone'], ['year', 'year']].find(([w]) => is(c.rest[i], w));
      if (!hit) return iosBad(c, i);
      r[hit[1]] = true;
    }
  } else if (c.rest.length && !is(c.rest[0], 'uptime')) return iosBad(c, 0);
  else if (c.rest.length > 1) return iosBad(c, 1);
  c.device.logging[key] = r;
  iosApplied();
  return undefined;
}

// 時計が変わったときのメッセージ。change の中で時計の設定を変える
function clockChanged(device, change) {
  const N = window.NetLogic;
  const text = () => N.clockText(N.clockNow(device), device.clock.zone).replace(/\.\d+/, '');
  const before = text();
  change();
  iosApplied();
  iosMsg(device, `%SYS-6-CLOCKUPDATE: System clock has been updated from ${before} to ${text()}, configured from console by console.`);
}

async function cfgTimezone(c, no) {
  const { clock } = c.device;
  if (no) {
    clockChanged(c.device, () => { clock.zone = { name: 'UTC', min: 0 }; });
    return undefined;
  }
  const [name, h, m] = c.rest;
  if (!name || h === undefined) return iosOut(c.device, '% Incomplete command.');
  if (!/^[A-Za-z][\w+-]{0,15}$/.test(name)) return iosBad(c, 0);
  if (!/^[+-]?\d+$/.test(h) || Math.abs(Number(h)) > 23) return iosBad(c, 1);
  if (m !== undefined && (!/^\d+$/.test(m) || Number(m) > 59)) return iosBad(c, 2);
  if (c.rest.length > 3) return iosBad(c, 3);
  const sign = h.startsWith('-') ? -1 : 1;
  clockChanged(c.device, () => { clock.zone = { name, min: sign * (Math.abs(Number(h)) * 60 + Number(m || 0)) }; });
  return undefined;
}

async function cfgNtpServer(c, on) {
  const N = window.NetLogic;
  const { device } = c;
  const [ip, opt] = c.rest;
  if (!ip) return iosOut(device, '% Incomplete command.');
  if (!N.isValidIp(ip)) return iosBad(c, 0);
  const prefer = Boolean(opt) && 'prefer'.startsWith(opt.toLowerCase());
  if (on && opt !== undefined && !prefer) return iosBad(c, 1);
  if (c.rest.length > 2) return iosBad(c, 2);
  const at = device.ntp.servers.findIndex((s) => s.ip === ip);
  if (!on) {
    if (at >= 0) device.ntp.servers.splice(at, 1);
  } else if (at >= 0) device.ntp.servers[at].prefer = prefer;
  else device.ntp.servers.push({ ip, prefer });
  iosApplied();
  if (!on) return undefined;
  const st = N.ntpState(device);
  const row = st && st.rows.find((r) => r.ip === ip);
  if (row && !row.ok) log(`📭 ${device.name}: NTP サーバー ${ip} から時刻をもらえません — ${row.why}`);
  simStart([{ type: 'ntp', srcId: device.id, dstIp: ip }]);
  return undefined;
}

async function cfgNtpMaster(c, on) {
  const [n] = c.rest;
  if (n !== undefined && (!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > 15)) return iosBad(c, 0);
  if (c.rest.length > 1) return iosBad(c, 1);
  c.device.ntp.master = on ? Number(n || 8) : null;
  iosApplied();
  if (on && window.NetLogic.clockMark(c.device) === '' && c.device.clock.offset === null) log(`💡 ${c.device.name}: まだ時計を合わせていません(1993年のまま)。このまま基準にすると、ほかの機器も 1993年になります。先に clock set で合わせます`);
  return undefined;
}

// clock set 13:45:00 23 Dec 2026 / clock set 13:45:00 Dec 23 2026
async function execClockSet(c) {
  const [time, a, b, year] = c.rest;
  if (!time || !a || !b || !year) return iosOut(c.device, '% Incomplete command.  (例: clock set 13:45:00 23 Dec 2026)');
  const t = /^(\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(time);
  if (!t || Number(t[1]) > 23 || Number(t[2]) > 59 || Number(t[3]) > 59) return iosBad(c, 0);
  const monthOf = (w) => (w.length < 3 ? -1 : ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].findIndex((x) => x.startsWith(w.toLowerCase())));
  const dayFirst = /^\d+$/.test(a);
  const day = Number(dayFirst ? a : b);
  const month = monthOf(dayFirst ? b : a);
  if (month < 0) return iosBad(c, dayFirst ? 2 : 1);
  if (!/^\d{4}$/.test(year) || Number(year) < 1993 || Number(year) > 2035) return iosBad(c, 3);
  const at = new Date(Date.UTC(Number(year), month, day, Number(t[1]), Number(t[2]), Number(t[3])));
  if (!Number.isInteger(day) || at.getUTCMonth() !== month || at.getUTCDate() !== day) return iosBad(c, dayFirst ? 1 : 2);
  if (c.rest.length > 4) return iosBad(c, 4);
  const { clock } = c.device;
  clockChanged(c.device, () => { Object.assign(clock, { offset: at.getTime() - clock.zone.min * 60000 - Date.now(), source: 'user' }); });
  const st = window.NetLogic.ntpState(c.device);
  if (st && st.synced && st.ref !== window.NetLogic.NTP_LOCAL) log(`💡 ${c.device.name}: NTP で ${st.ref} に同期しているので、手で合わせても、すぐ NTP の時刻に戻ります`);
  return undefined;
}

// ---- IOS: running-config ----

function iosStampLines(device) {
  const line = (what, r) => {
    if (!r) return `no service timestamps ${what} datetime msec`;
    return `service timestamps ${what} ${r.kind}${r.msec ? ' msec' : ''}${r.local ? ' localtime' : ''}${r.zone ? ' show-timezone' : ''}${r.year ? ' year' : ''}`;
  };
  return [line('log', device.logging.stamp), line('debug', device.logging.debugStamp), device.login.encrypt ? 'service password-encryption' : 'no service password-encryption', ...(device.logging.seq ? ['service sequence-numbers'] : [])];
}

// hostname のすぐ後に出る分
function iosTimelogHeadLines(device) {
  const { logging, clock } = device;
  const level = window.NetLogic.LOG_LEVELS;
  const L = [];
  if (!logging.on) L.push('no logging on');
  if (logging.buffered !== null) L.push(`logging buffered ${logging.size}${logging.buffered === 7 ? '' : ` ${level[logging.buffered]}`}`);
  if (logging.console === null) L.push('no logging console');
  else if (logging.console !== 7) L.push(`logging console ${level[logging.console]}`);
  const { name, min } = clock.zone;
  if (name !== 'UTC' || min) L.push(`clock timezone ${name} ${min < 0 ? '-' : ''}${Math.floor(Math.abs(min) / 60)} ${Math.abs(min) % 60}`);
  if (L.length) L.push('!');
  return L;
}

// 最後(line の手前)に出る分
function iosTimelogTailLines(device) {
  const { logging, ntp } = device;
  const A = [];
  if (logging.trap === null) A.push('no logging trap');
  else if (logging.trap !== 6) A.push(`logging trap ${window.NetLogic.LOG_LEVELS[logging.trap]}`);
  logging.hosts.forEach((ip) => A.push(`logging host ${ip}`));
  if (A.length) A.push('!');
  const B = [];
  if (ntp.master !== null) B.push(`ntp master${ntp.master === 8 ? '' : ` ${ntp.master}`}`);
  ntp.servers.forEach((s) => B.push(`ntp server ${s.ip}${s.prefer ? ' prefer' : ''}`));
  if (B.length) B.push('!');
  return [...A, ...B];
}

// ---- IOS: show ----

async function showClock(c, detail) {
  if (c.rest.length) return iosBad(c, 0);
  refreshDhcp();
  const N = window.NetLogic;
  const d = c.device;
  const st = N.ntpState(d);
  const mark = N.clockMark(d);
  const L = [`${mark}${N.clockText(N.clockNow(d), d.clock.zone)}`];
  if (detail) L.push(st && st.synced ? 'Time source is NTP' : d.clock.source === 'ntp' ? 'Time source is NTP' : d.clock.source === 'user' ? 'Time source is user configuration' : 'No time source');
  await iosOut(d, ...L);
  if (mark === '*') log('💡 先頭の「*」は、時計をまだ合わせていないしるしです。ntp server か clock set で合わせます');
  if (mark === '.') log('💡 先頭の「.」は、前に NTP で合わせたけれど、今は同期していないしるしです');
  return undefined;
}

async function showNtpStatus(c) {
  if (c.rest.length) return iosBad(c, 0);
  refreshDhcp();
  const N = window.NetLogic;
  const d = c.device;
  const st = N.ntpState(d);
  if (!st) return iosOut(d, '%NTP is not enabled.');
  if (!st.synced) {
    await iosOut(d, 'Clock is unsynchronized, stratum 16, no reference clock', 'nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**10', 'clock offset is 0.0000 msec, root delay is 0.00 msec', 'loopfilter state is \'FSET\' (Drift set from file), drift is 0.000000000 s/s', 'system poll interval is 64, never updated.');
    st.rows.forEach((r) => log(`💡 ${d.name}: ${r.ip} を使えない理由 — ${r.why}`));
    return undefined;
  }
  const now = N.clockText(N.clockNow(d), d.clock.zone);
  await iosOut(
    d,
    `Clock is synchronized, stratum ${st.stratum}, reference is ${st.ref}`,
    'nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**10',
    `reference time is ${now}`,
    'clock offset is 0.5000 msec, root delay is 1.00 msec',
    'root dispersion is 3.20 msec, peer dispersion is 0.10 msec',
    'loopfilter state is \'CTRL\' (Normal Controlled Loop), drift is 0.000000000 s/s',
    'system poll interval is 64, last update was 12 sec ago.',
  );
  return undefined;
}

async function showNtpAssoc(c) {
  if (c.rest.length) return iosBad(c, 0);
  refreshDhcp();
  const N = window.NetLogic;
  const d = c.device;
  const st = N.ntpState(d);
  if (!st) return iosOut(d, '%NTP is not enabled.');
  const row = (mark, ip, ref, stratum, up) => `${mark}~${ip.padEnd(16)}${ref.padEnd(16)}${String(stratum).padStart(2)}${(up ? '12' : '-').padStart(7)}${'64'.padStart(6)}${(up ? '377' : '0').padStart(6)}${(up ? '1.000' : '0.000').padStart(8)}${(up ? '0.500' : '0.000').padStart(8)}${(up ? '0.100' : '15937.').padStart(8)}`;
  await iosOut(
    d,
    '  address         ref clock       st   when  poll reach   delay  offset    disp',
    ...(d.ntp.master !== null ? [row(st.ref === N.NTP_LOCAL ? '*' : ' ', N.NTP_LOCAL, '.LOCL.', d.ntp.master - 1, true)] : []),
    ...st.rows.map((r) => row(st.synced && st.ref === r.ip ? '*' : r.ok ? '+' : ' ', r.ip, r.ok ? r.ref : r.p.back && r.p.dev.type !== 'server' && N.ntpState(r.p.dev) ? '.STEP.' : '.INIT.', r.ok ? r.stratum : 16, r.ok)),
    ' * sys.peer, # selected, + candidate, - outlyer, x falseticker, ~ configured',
  );
  st.rows.filter((r) => !r.ok).forEach((r) => log(`💡 ${d.name}: ${r.ip} を使えない理由 — ${r.why}`));
  return undefined;
}

async function showLogging(c) {
  if (c.rest.length) return iosBad(c, 0);
  const d = c.device;
  const { logging } = d;
  const run = logRun(d);
  const level = window.NetLogic.LOG_LEVELS;
  const row = (name, lv, n) => `    ${name} logging: ${lv === null ? 'disabled' : `level ${level[lv]}, ${n} messages logged`}, xml disabled, filtering disabled`;
  const L = [
    `Syslog logging: ${logging.on ? 'enabled' : 'disabled'} (0 messages dropped, 0 messages rate-limited, 0 flushes, 0 overruns, xml disabled, filtering disabled)`,
    '',
    row('Console', logging.console, run.count.console),
    row('Monitor', 7, run.count.monitor),
    row('Buffer', logging.buffered, run.count.buffer),
    '    Count and timestamp logging messages: disabled',
    '',
    `    Trap logging: ${logging.trap === null ? 'disabled' : `level ${level[logging.trap]}, ${run.count.trap} message lines logged`}`,
    ...logging.hosts.map((ip) => `        Logging to ${ip}  (udp port 514, audit disabled, link up), ${(run.hosts.get(ip) || { sent: 0 }).sent} message lines logged`),
  ];
  if (logging.buffered !== null) L.push('', `Log Buffer (${logging.size} bytes):`, '', ...run.buffer);
  await iosOut(d, ...L);
  logging.hosts.forEach((ip) => {
    const r = window.NetLogic.syslogProbe(state.devices, state.connections, d, ip);
    if (!r.ok) log(`💡 ${d.name}: ${ip} にはログが届いていません — ${r.why}。機器の側では「送った」としか数えないので、ping やサーバーの側で確かめます`);
  });
  if (logging.buffered === null && !logging.hosts.length) log(`💡 ${d.name}: ログをどこにも残していません。logging buffered(機器の中)か logging host(Syslog サーバー)で残せます`);
  return undefined;
}

async function clearLogging(c) {
  if (c.rest.length) return iosBad(c, 0);
  logRun(c.device).buffer = [];
  return undefined;
}

// ---- 設定パネル: ルーター・スイッチ ----

function renderTimelog(device) {
  const N = window.NetLogic;
  const { logging, ntp, clock } = device;
  const st = N.ntpState(device);
  const ip = (id, v, ph) => `<input id="${id}" value="${escapeHtml(v || '')}" placeholder="${ph}">`;
  let html = '<h4>時計とログ(NTP・Syslog)</h4>';
  html += `<p class="cfg-note">今の時計: <b id="tl-clock">${escapeHtml(N.clockMark(device) + N.clockText(N.clockNow(device), clock.zone).replace(/\.\d+/, ''))}</b></p>`;
  html += `<label>NTP サーバー(時刻を教えてもらう相手)${ip('tl-ntp', (ntp.servers[0] || {}).ip, '例: 10.0.0.10。空欄 = 使わない')}</label>`;
  if (ntp.servers.length > 1) html += `<p class="cfg-note">2台目から: ${escapeHtml(ntp.servers.slice(1).map((s) => s.ip).join(', '))}(CLI で設定)</p>`;
  if (st && st.synced) html += `<p class="port-status"><span class="lamp up"></span>${escapeHtml(st.refName)}${st.ref === N.NTP_LOCAL ? '' : `(${escapeHtml(st.ref)})`} に同期中。階層 ${st.stratum}</p>`;
  else if (st) html += `<p class="port-status warn">⚠ 同期していません: ${escapeHtml(st.rows.length ? st.rows[0].why : '')}</p>`;
  html += `<label class="check-label"><input type="checkbox" id="tl-jst"${clock.zone.min === 540 ? ' checked' : ''}> 日本時間にする(clock timezone JST 9)</label>`;
  html += `<label class="check-label"><input type="checkbox" id="tl-stamp"${logging.stamp ? ' checked' : ''}> ログに時刻を付ける(service timestamps log datetime msec localtime)</label>`;
  html += `<label>Syslog サーバー(ログの送り先)${ip('tl-host', logging.hosts[0], '例: 10.0.0.10。空欄 = 送らない')}</label>`;
  if (logging.hosts.length > 1) html += `<p class="cfg-note">2台目から: ${escapeHtml(logging.hosts.slice(1).join(', '))}(CLI で設定)</p>`;
  if (logging.hosts.length) {
    const r = N.syslogProbe(state.devices, state.connections, device, logging.hosts[0]);
    html += r.ok ? `<p class="port-status"><span class="lamp up"></span>${escapeHtml(r.p.dev.name)} に届きます</p>` : `<p class="port-status warn">⚠ 届きません: ${escapeHtml(r.why)}</p>`;
  }
  html += `<label>Syslog サーバーへ送るレベル<select id="tl-trap"><option value="">送らない</option>${N.LOG_LEVELS.map((x, i) => `<option value="${i}"${logging.trap === i ? ' selected' : ''}>${i} ${x}(${N.LOG_LEVELS_JA[i]})まで</option>`).join('')}</select></label>`;
  html += '<p class="cfg-note">数字が小さいほど重大。選んだレベルと、それより重大なものを送ります。</p>';
  html += `<label class="check-label"><input type="checkbox" id="tl-buffer"${logging.buffered !== null ? ' checked' : ''}> 機器の中にも残す(logging buffered)</label>`;
  return html;
}

function bindTimelog(device, refresh) {
  const { logging, ntp, clock } = device;
  const $ = (id) => document.getElementById(id);
  if (!$('tl-ntp')) return;
  const ipField = (id, apply) => $(id).addEventListener('change', (e) => {
    const v = e.target.value.trim();
    if (v && !window.NetLogic.isValidIp(v)) {
      e.target.classList.add('invalid');
      log('⚠ IPアドレスの形式が正しくありません(例: 10.0.0.10)');
      return;
    }
    apply(v);
    refresh();
  });
  ipField('tl-ntp', (v) => {
    const old = ntp.servers[0];
    if (old) iosLog(device, `no ntp server ${old.ip}`);
    ntp.servers = [...(v ? [{ ip: v, prefer: Boolean(old && old.prefer) }] : []), ...ntp.servers.slice(1).filter((s) => s.ip !== v)];
    if (v) iosLog(device, `ntp server ${v}`);
  });
  ipField('tl-host', (v) => {
    const old = logging.hosts[0];
    if (old) iosLog(device, `no logging host ${old}`);
    logging.hosts = [...(v ? [v] : []), ...logging.hosts.slice(1).filter((x) => x !== v)];
    if (v) {
      logRun(device).hosts.delete(v);
      iosLog(device, `logging host ${v}`);
      iosMsg(device, `%SYS-6-LOGGINGHOST_STARTSTOP: Logging to host ${v} port 514 started - CLI initiated`);
    }
  });
  const check = (id, apply) => $(id).addEventListener('change', (e) => {
    iosLog(device, apply(e.target.checked));
    refresh();
  });
  check('tl-jst', (on) => {
    clock.zone = on ? { name: 'JST', min: 540 } : { name: 'UTC', min: 0 };
    return on ? 'clock timezone JST 9' : 'no clock timezone';
  });
  check('tl-stamp', (on) => {
    logging.stamp = on ? { kind: 'datetime', msec: true, local: true, zone: false, year: false } : null;
    return on ? 'service timestamps log datetime msec localtime' : 'no service timestamps log';
  });
  check('tl-buffer', (on) => {
    logging.buffered = on ? 7 : null;
    if (!on) logRun(device).buffer = [];
    return on ? 'logging buffered 4096' : 'no logging buffered';
  });
  $('tl-trap').addEventListener('change', (e) => {
    logging.trap = e.target.value === '' ? null : Number(e.target.value);
    iosLog(device, logging.trap === null ? 'no logging trap' : `logging trap ${window.NetLogic.LOG_LEVELS[logging.trap]}`);
    refresh();
  });
}

// パネルの時計を進める
setInterval(() => {
  const el = document.getElementById('tl-clock');
  const d = el && getDevice(selectedDeviceId);
  if (!d || !d.clock) return;
  const N = window.NetLogic;
  el.textContent = N.clockMark(d) + N.clockText(N.clockNow(d), d.clock.zone).replace(/\.\d+/, '');
}, 1000);

// ---- 設定パネル: サーバー ----

function renderTimelogServer(device) {
  if (device.type !== 'server') return '';
  const N = window.NetLogic;
  let html = '<h4>NTP サーバー</h4>';
  html += pathCheck(device, 'ntpd.enabled', 'NTP サービスを動かす(ルーターやスイッチに時刻を教える)');
  if (device.ntpd.enabled) {
    html += `<label>階層(stratum)${pathInput(device, 'ntpd.stratum', '1', { num: true, check: 'stratum', rerender: true })}</label>`;
    html += '<p class="cfg-note">1 = GPS や原子時計に直接つながったサーバー。教わった機器は1つずつ増えます。時刻は、この PC の時刻です。</p>';
  }
  html += '<h4>Syslog サーバー</h4>';
  html += pathCheck(device, 'syslogd.enabled', 'Syslog サービスを動かす(ログを集める)');
  if (!device.syslogd.enabled) return html;
  const box = syslogBoxes.get(device) || [];
  if (!box.length) return `${html}<p class="cfg-note">まだログが届いていません。ルーターやスイッチで logging host を設定すると、ここに出ます。</p>`;
  html += '<div class="syslog-box"><table class="cfg-table"><thead><tr><th>送信元</th><th>レベル</th><th>メッセージ</th></tr></thead><tbody>';
  box.slice().reverse().forEach((x) => {
    html += `<tr class="sev-${x.sev <= 3 ? 'high' : x.sev === 4 ? 'mid' : 'low'}"><td>${escapeHtml(x.from)}<br>${escapeHtml(x.name)}</td><td>${x.sev}<br>${N.LOG_LEVELS[x.sev]}</td><td>${escapeHtml(x.text)}</td></tr>`;
  });
  html += `</tbody></table></div><button id="syslog-clear" class="add-btn">届いたログを消す(${box.length} 件)</button>`;
  return html;
}

function bindTimelogServer(device) {
  const el = document.getElementById('syslog-clear');
  if (!el) return;
  el.addEventListener('click', () => {
    syslogBoxes.delete(device);
    renderConfigPanel();
  });
}
