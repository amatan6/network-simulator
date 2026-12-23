/*
 * login.js
 * ルーター・スイッチへのログイン(console / telnet / SSH)の判定。DOM は触らない
 *
 *   device.login = {
 *     users: [{ name, priv: 0〜15, pass, hash, kind: 'secret' | 'password' }],   hash は「secret 5 $1$…」で入れたときだけ
 *     domain, rsa: null | { bits, name, id }, sshVer: 0(決めていない) | 1 | 2, encrypt, banner,
 *     con: 回線, vty: [回線, …]
 *   }
 *   回線 = { login: 'none' | 'line' | 'local', password, telnet, ssh, acl, priv, timeout: null | [分, 秒], sync }
 *     none = no login(確認なし) / line = login(回線のパスワード) / local = login local(ユーザー名とパスワード)
 *
 * telnet は中身がそのまま流れる(TCP 23)。SSH は暗号化される(TCP 22)が、RSA の鍵と、login local + ユーザーが要る
 */

const SSH_V2_BITS = 768; // SSH バージョン 2 に要る鍵の長さ

function newLine(login) {
  return { login, password: '', telnet: true, ssh: true, acl: '', priv: 1, timeout: null, sync: false };
}

function normalizeLogin(device) {
  if (!isLogDevice(device)) return;
  const old = device.login || {};
  device.login = Object.assign({ users: [], domain: '', rsa: null, sshVer: 0, encrypt: false, banner: '' }, old);
  device.login.con = Object.assign(newLine('none'), old.con);
  const n = device.type === 'switch' ? 16 : 5;
  const vty = (old.vty || []).map((v) => Object.assign(newLine('line'), v));
  while (vty.length < n) vty.push(newLine('line'));
  device.login.vty = vty;
  if (!Array.isArray(device.acls)) device.acls = []; // L2 スイッチでも access-class 用に使う
}

// 動いている SSH のバージョン: '' = 動いていない / '1.5' / '1.99'(1 と 2 の両方)/ '2.0'
function sshVersion(device) {
  const { rsa, sshVer } = device.login;
  if (!rsa) return '';
  if (rsa.bits < SSH_V2_BITS) return sshVer === 2 ? '' : '1.5';
  return { 0: '1.99', 1: '1.5', 2: '2.0' }[sshVer];
}

function lineTransportText(line) {
  if (line.telnet && line.ssh) return 'telnet と ssh';
  return line.telnet ? 'telnet だけ' : line.ssh ? 'ssh だけ' : 'どれも通さない(none)';
}

/**
 * ルーター・スイッチが、その TCP ポートで接続を受けるか
 * @returns { open, why, line: 使う vty の番号, aclKey }
 */
function mgmtTcp(device, port, srcIp) {
  const no = (why, more) => ({ open: false, why, line: -1, ...more });
  if (port !== 22 && port !== 23) return no('');
  const proto = port === 22 ? 'ssh' : 'telnet';
  const { vty, rsa } = device.login;
  if (proto === 'ssh' && !rsa) return no(`${device.name} に RSA の鍵が無いので、SSH が動いていません(ip domain-name を決めて crypto key generate rsa)`);
  if (proto === 'ssh' && !sshVersion(device)) return no(`${device.name} の鍵が ${rsa.bits} ビットで短すぎて、SSH バージョン 2 が動いていません(${SSH_V2_BITS} ビット以上が必要)`);
  const allow = vty.map((v, i) => i).filter((i) => vty[i][proto]);
  if (!allow.length) return no(`${device.name} の vty は ${proto} を受け付けません(transport input が「${lineTransportText(vty[0])}」)`);
  const used = typeof vtyUsed === 'function' ? vtyUsed(device) : [];
  const line = allow.find((i) => !used.includes(i));
  if (line === undefined) return no(`${device.name} の vty が全部使われています(${allow.length} 本)`);
  const { acl } = vty[line];
  if (acl) {
    const v = aclEvaluate(device, acl, { proto: 'tcp', src: srcIp, dst: '0.0.0.0', srcPort: 49152, dstPort: port });
    const aclKey = v.missing ? '' : aclHitKey(device.id, acl, v.entry ? v.entry.seq : 'implicit');
    if (!v.permit) return no(`${device.name} の vty の access-class ${acl} が、送信元 ${srcIp} を許可していません${v.implicit ? '(どの行にも当たらず、最後の「暗黙の deny any」)' : ''}`, { aclKey });
    return { open: true, why: '', line, aclKey };
  }
  return { open: true, why: '', line };
}

// 機器がその TCP ポートで待ち受けているか(tcpTest と tcpFrom で共通)
function tcpListen(device, port, srcIp) {
  if (device.type === 'ws3') return { open: port === 53 || port === 80, what: '(WS3はDNS中継の53番と、設定画面の80番で待ち受け)' };
  if (isLogDevice(device)) {
    const m = mgmtTcp(device, port, srcIp);
    return { open: m.open, what: m.why ? `。${m.why}` : '' };
  }
  if (!isHost(device)) return { open: false, what: '' };
  if (port === 21 && device.filed && device.filed.ftp) return { open: true, what: '(FTP サービス)' };
  const open = parsePortList(device.openPorts).has(port);
  return { open, what: open ? '' : '。待ち受けポートは機器の設定で変えられます' };
}

/**
 * PC・サーバー・ルーター・スイッチから TCP でつなぐ
 * @returns tcpTest と同じ形 + { reach(行きも帰りも届く), self, dev, seen(相手から見た送信元) }
 */
function tcpFrom(devices, connections, srcId, ip, port) {
  const src = findDevice(devices, srcId);
  if (isHost(src)) return tcpTest(devices, connections, srcId, ip, port);
  const r = routerPing(devices, connections, srcId, ip, { proto: 'tcp', port });
  const dev = r.self ? src : r.dstId ? findDevice(devices, r.dstId) : null;
  if (!r.success || !dev) {
    const why = String(r.message || '').replace(/^往路\(Echo Request\)失敗: /, '').replace('応答(Echo Reply)', '応答');
    return { ...r, success: false, reach: false, message: `${ip} の TCP/${port} へ届きません: ${why}` };
  }
  const seen = r.self ? ip : r.seen;
  const { open, what } = tcpListen(dev, port, seen);
  return {
    ...r, success: open, reach: true, dev, seen,
    message: open ? `${dev.name}(${ip}) の TCP/${port} に接続できました` : `${dev.name}(${ip}) は TCP/${port} で待ち受けていません(接続を拒否)${what}`,
  };
}

// ---- 名前とパスワードの確認 ----

/**
 * @param proto 'console' | 'telnet' | 'ssh'
 * @returns { ok, priv, why }
 */
function loginAuth(device, line, proto, user, password) {
  if (proto !== 'ssh' && line.login === 'none') return { ok: true, priv: line.priv, why: '' };
  if (line.login === 'line' && proto !== 'ssh') {
    return line.password && line.password === password ? { ok: true, priv: line.priv, why: '' } : { ok: false, priv: 0, why: '回線のパスワード(password)が違います' };
  }
  if (line.login !== 'local') return { ok: false, priv: 0, why: `SSH はユーザー名で確かめるので、vty に login local が必要です(今は ${line.login === 'line' ? 'login' : 'no login'})` };
  const u = device.login.users.find((x) => x.name === user);
  if (!u) return { ok: false, priv: 0, why: device.login.users.length ? `ユーザー「${user}」が登録されていません` : 'ユーザーが1人も登録されていません(username で作る)' };
  const same = u.hash ? fakeMd5Crypt(password) === u.hash : u.pass === password;
  if (!same) return { ok: false, priv: 0, why: `ユーザー「${user}」のパスワードが違います` };
  return { ok: true, priv: Math.max(u.priv, line.priv), why: '' };
}

/**
 * 実際に画面を開かずに、ログインできるかだけ調べる(採点・設定画面用)
 * @returns { ok, priv, stage: 'tcp' | 'auth' | '', why }
 */
function loginTry(devices, connections, srcId, ip, proto, user, password) {
  const r = tcpFrom(devices, connections, srcId, ip, proto === 'ssh' ? 22 : 23);
  if (!r.success) return { ok: false, priv: 0, stage: 'tcp', why: r.message };
  if (!isLogDevice(r.dev)) return { ok: false, priv: 0, stage: 'auth', why: `${r.dev.name} へのログインは未対応です` };
  if (proto === 'ssh' && sshVersion(r.dev) === '1.5') return { ok: false, priv: 0, stage: 'auth', why: `${r.dev.name} は SSH バージョン 1 しか使えません` };
  const line = r.dev.login.vty[mgmtTcp(r.dev, proto === 'ssh' ? 22 : 23, r.seen).line];
  const a = loginAuth(r.dev, line, proto, user, password);
  return { ok: a.ok, priv: a.priv, stage: a.ok ? '' : 'auth', why: a.why };
}

// SSH で入れるようにするのに、足りないもの
function sshMissing(device) {
  const { login } = device;
  const L = [];
  if (!login.rsa) L.push('RSA の鍵(crypto key generate rsa)');
  else if (login.rsa.bits < SSH_V2_BITS) L.push(`${SSH_V2_BITS} ビット以上の鍵(今は ${login.rsa.bits})`);
  if (!login.vty.some((v) => v.ssh)) L.push('vty の transport input ssh');
  if (!login.vty.some((v) => v.ssh && v.login === 'local')) L.push('vty の login local');
  if (!login.users.length) L.push('ユーザー(username)');
  if (!l3Interfaces(device).length) L.push('IP アドレスの付いたインターフェース');
  return L;
}

// ---- password 7(service password-encryption)----
// 決まった文字列との XOR だけなので、誰でも元に戻せる。のぞき見よけにしかならない(secret を使う理由)

const TYPE7_KEY = 'dsfd;kfoA,.iyewrkldJKDHSUB';

function type7(text) {
  const from = 8;
  return `0${from}${[...text].map((ch, i) => ((ch.charCodeAt(0) & 255) ^ TYPE7_KEY.charCodeAt((from + i) % TYPE7_KEY.length)).toString(16).toUpperCase().padStart(2, '0')).join('')}`;
}

function type7Read(hex) {
  if (!/^\d\d([0-9a-f]{2})+$/i.test(hex)) return null;
  const from = Number(hex.slice(0, 2));
  return hex.slice(2).match(/../g).map((h, i) => String.fromCharCode(parseInt(h, 16) ^ TYPE7_KEY.charCodeAt((from + i) % TYPE7_KEY.length))).join('');
}

// ---- シミュレーション: TCP でつないだ後のやりとり(simTcp の最後から呼ばれる)----

/**
 * send(行きか, 種類, 説明, 中身, 届いた側のメモ)
 * login: { proto, user, password, ok, mode }
 */
function simLoginTalk(send, login) {
  const { user, password, ok } = login;
  if (login.proto === 'ssh') {
    send(false, 'SSH', 'バージョンと公開鍵', '公開鍵(RSA)。だれに見られてもよい', '相手が本物かを公開鍵で確かめて、暗号に使う鍵を一緒に決める');
    send(true, 'SSH', '暗号の鍵を決める', '鍵交換(Diffie-Hellman)', 'ここから先は、全部暗号化される');
    send(true, 'SSH', '(暗号化されたデータ)', '読めない。途中でのぞいても、ユーザー名もパスワードも分からない', ok ? '元に戻して、登録してあるユーザーと見くらべる。合っている' : '元に戻して、登録してあるユーザーと見くらべる。合わないので断る');
    send(false, 'SSH', '(暗号化されたデータ)', '読めない', ok ? 'ログインできた' : 'ログインできなかった');
    return;
  }
  if (login.mode === 'local') {
    send(false, 'TELNET', 'Username:', '「Username:」がそのまま読める', '画面に出す');
    send(true, 'TELNET', user || '(空)', `「${user}」がそのまま読める`, 'ユーザー名を受け取る');
  }
  if (login.mode !== 'none') {
    send(false, 'TELNET', 'Password:', '「Password:」がそのまま読める', '画面に出す');
    send(true, 'TELNET', password || '(空)', `「${password}」がそのまま読める。途中でのぞかれたら、パスワードが知られる`, ok ? 'パスワードが合っている' : 'パスワードが合わない');
  }
  send(false, 'TELNET', ok ? '機器のプロンプト' : 'ログイン失敗', '画面の文字がそのまま読める', ok ? 'ログインできた。このあと打つコマンドも、全部そのまま流れる' : 'ログインできなかった');
}

Object.assign(window.NetLogic, {
  sshVersion, mgmtTcp, tcpFrom, loginAuth, loginTry, sshMissing, newLine, lineTransportText,
});
