/*
 * backup.js
 * TFTP / FTP のファイルサーバーと、設定ファイルのやりとり(判定だけ。DOM は触らない。画面とコマンドは backup-ui.js)
 *
 * データの持ち方:
 *   サーバー           device.filed = { tftp, ftp, users: [{ name, pass }], list: [{ name, lines: [], from }] }
 *   ルーター・スイッチ device.ftpc = { user, pass }(ip ftp username / password)、保存した設定は device.ios.startup(行の配列)
 */

const TFTP_PORT = 69;
const FTP_PORT = 21;

function normalizeBackup(device) {
  if (device.type === 'server') {
    device.filed = Object.assign({ tftp: false, ftp: false, users: [], list: [] }, device.filed);
  } else if (device.type === 'router' || device.type === 'switch') {
    device.ftpc = Object.assign({ user: '', pass: '' }, device.ftpc);
  }
}

const fileBytes = (lines) => lines.join('\n').length;
const fileOf = (server, name) => server.filed.list.find((f) => f.name === name) || null; // 大文字と小文字は別のもの

/**
 * ファイルサーバーとやりとりできるか
 * @param job { proto: 'tftp' | 'ftp', ip, user, pass, op: 'put' | 'get', name }
 * @returns { ok, stage: 'net' | 'service' | 'auth' | 'file' | '', err(IOS の文), why, server, p }
 */
function fileAsk(devices, connections, device, job) {
  const ftp = job.proto === 'ftp';
  const label = ftp ? 'FTP' : 'TFTP';
  const p = udpProbe(devices, connections, device.id, job.ip, ftp ? FTP_PORT : TFTP_PORT, 49152, ftp ? 'tcp' : 'udp');
  const no = (stage, err, why) => ({ ok: false, stage, err, why, server: p.dev, p });
  if (p.self) return no('net', 'Timed out', `${job.ip} は ${device.name} 自身のアドレスです`);
  if (!p.arrived) return no('net', 'Timed out', `${job.ip} の ${label}(${ftp ? 'TCP/21' : 'UDP/69'})に届きません: ${p.why}`);
  if (!isServerWith(p.dev, job.proto)) return no('service', ftp ? 'Connection refused by remote host' : 'Timed out', `${p.dev.name} で ${label} のサービスが動いていません`);
  if (!p.back) return no('net', 'Timed out', p.why);
  if (ftp) {
    const u = p.dev.filed.users.find((x) => x.name === job.user);
    if (!u) return no('auth', 'Incorrect Login/Password', job.user ? `ユーザー「${job.user}」は ${p.dev.name} の FTP に登録されていません` : 'FTP のユーザー名が決まっていません(ip ftp username / ip ftp password)');
    if (u.pass !== job.pass) return no('auth', 'Incorrect Login/Password', `ユーザー「${job.user}」のパスワードが違います`);
  }
  if (job.op === 'get' && !fileOf(p.dev, job.name)) {
    const near = p.dev.filed.list.find((f) => f.name.toLowerCase() === String(job.name).toLowerCase());
    return no('file', 'No such file or directory', `${p.dev.name} に「${job.name}」というファイルがありません${near ? `(「${near.name}」ならあります。大文字と小文字は別のものです)` : ''}`);
  }
  return { ok: true, stage: '', err: '', why: '', server: p.dev, p };
}

const isServerWith = (dev, proto) => dev.type === 'server' && Boolean(dev.filed[proto]);

// ---- シミュレーション ----

/**
 * job: { type: 'copy', srcId, dstIp, proto, op, name, bytes, user, pass }
 */
function simCopy(net, b, o) {
  const dev = net.deviceMap.get(o.srcId);
  const ftp = o.proto === 'ftp';
  const r = fileAsk(net.devices, net.connections, dev, { ...o, ip: o.dstIp });
  const { p } = r;
  const proto = ftp ? 'tcp' : 'udp';
  const base = { type: ftp ? 'FTP' : 'TFTP', proto: ftp ? 'TCP(6)' : 'UDP(17)' };
  const port = ftp ? '21(FTP)' : '69(TFTP)';
  const go = (info, body, okNote, fail) => b.walk({
    ...base, path: p.path || [portKey(dev.id, dev.ports[0].id)], pkt: { src: p.srcIp || '0.0.0.0', dst: o.dstIp }, trace: simPhaseTrace(p.goTrace, proto, false),
    info, flow: 'copy-go', l4: [['送信元ポート', 49152], ['宛先ポート', port], ...body], okNote, fail: fail || '',
  });
  const back = (info, body, okNote, fail) => b.walk({
    ...base, path: p.backPath, pkt: { src: o.dstIp, dst: p.seen }, trace: simPhaseTrace(p.backTrace, proto, true),
    info, flow: 'copy-back', l4: [['送信元ポート', port], ['宛先ポート', 49152], ...body], okNote, fail: fail || '',
  });
  const put = o.op === 'put';
  const done = { success: r.ok, message: r.ok ? (put ? `${dev.name} の設定を ${r.server.name} の「${o.name}」に保存しました` : `${r.server.name} の「${o.name}」を ${dev.name} が受け取りました`) : r.why };
  const early = r.ok || r.stage === 'auth' || r.stage === 'file' || (r.stage === 'net' && p.arrived && !p.self) ? '' : r.why;
  const size = `${o.bytes} バイト`;
  const blocks = Math.floor(o.bytes / 512) + 1;
  const stopBack = r.stage === 'net' ? r.why : '';

  if (!ftp) {
    const ask = put ? `書き込みたい(WRQ): ${o.name}` : `読み出したい(RRQ): ${o.name}`;
    go(ask, [['種類', put ? 'WRQ(書き込みの依頼)' : 'RRQ(読み出しの依頼)'], ['ファイル名', o.name]], put ? 'TFTP には名前もパスワードも無い。だれの依頼でも受ける' : 'ファイルを探す。TFTP には名前もパスワードも無い', early);
    if (early) return done;
    if (r.stage === 'file') {
      back('ERROR: File not found', [['種類', 'ERROR(1)']], 'その名前のファイルは無い', '');
      return done;
    }
    if (put) {
      back('ACK 0: 送ってよい', [['種類', 'ACK'], ['ブロック', 0]], '1ブロック目から送り始める', stopBack);
      if (stopBack) return done;
      go(`DATA: 設定ファイル(${size})`, [['種類', 'DATA'], ['ブロック', `1〜${blocks}(512 バイトずつ)`], ['中身', '暗号化されない文字']], '1ブロックもらうごとに ACK を返して、最後まで書き込む');
      back(`ACK ${blocks}: 全部受け取った`, [['種類', 'ACK'], ['ブロック', blocks]], '保存できた。UDP なので、届いたことは TFTP 自身の ACK で確かめている');
    } else {
      back(`DATA: 設定ファイル(${size})`, [['種類', 'DATA'], ['ブロック', `1〜${blocks}(512 バイトずつ)`], ['中身', '暗号化されない文字']], '1ブロックもらうごとに ACK を返して、最後まで受け取る', stopBack);
      if (stopBack) return done;
      go(`ACK ${blocks}: 全部受け取った`, [['種類', 'ACK'], ['ブロック', blocks]], '読み出し終わり');
    }
    return done;
  }

  go(`USER ${o.user || 'anonymous'}`, [['FTP', `USER ${o.user || 'anonymous'}`]], 'TCP でつないだ後、ユーザー名を受け取る', early);
  if (early) return done;
  back('331 パスワードをどうぞ', [['FTP', '331 Password required']], 'パスワードを送る', stopBack);
  if (stopBack) return done;
  go(`PASS ${o.pass || '(空)'}`, [['FTP', `PASS ${o.pass || ''}`]], 'パスワードを確かめる。暗号化されないので、途中でのぞけば読める');
  if (r.stage === 'auth') {
    back('530 ログインできない', [['FTP', '530 Login incorrect']], '名前かパスワードが違う');
    return done;
  }
  back('230 ログインできた', [['FTP', '230 Logged in']], put ? '保存したいファイルの名前を送る' : 'ほしいファイルの名前を送る');
  go(put ? `STOR ${o.name}` : `RETR ${o.name}`, [['FTP', put ? `STOR ${o.name}` : `RETR ${o.name}`]], put ? '中身を受け取って保存する(実物は、データ用にもう1本 TCP をつなぐ)' : 'ファイルを探す');
  if (r.stage === 'file') {
    back('550 ファイルが無い', [['FTP', '550 No such file']], 'その名前のファイルは無い');
    return done;
  }
  back(put ? '226 保存できた' : `226 送り終わった(${size})`, [['FTP', '226 Transfer complete'], ['大きさ', size]], put ? '保存できた' : '受け取った(実物は、データ用にもう1本 TCP をつなぐ)');
  return done;
}

Object.assign(window.NetLogic, { fileAsk, fileOf, fileBytes });
