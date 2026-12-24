/*
 * backup-ui.js
 * 設定の保存・バックアップ・復元: IOS の copy / erase / reload(ios.js の木に足す)と、設定パネル(app.js から呼ぶ)
 */

// ---- 設定ファイルを機器に読み込ませる ----

/**
 * 設定の行を、画面に出さずに上から順に打つ
 * @param boot 起動時の読み込み。shutdown と書いていないインターフェースは up になる(実機と同じ)
 * @returns 読めなかった行
 */
async function iosApplyConfig(device, lines, boot) {
  const list = [];
  let open = false; // boot のとき: 今のインターフェースに shutdown が出ていない
  const close = () => {
    if (boot && open) list.push(' no shutdown');
    open = false;
  };
  lines.forEach((raw) => {
    const line = raw.replace(/\s+$/, '');
    if (!line || line.startsWith('!') || /^(version |end$|Building conf|Current conf|spanning-tree extend system-id|ip classless)/.test(line)) return;
    if (!line.startsWith(' ')) {
      close();
      open = /^interface /.test(line);
    } else if (/^ shutdown$/.test(line)) open = false;
    list.push(line);
  });
  close();
  const cs = { lines: [], history: [], histIdx: 0, busy: false, stop: false, seen: new Set(), ios: { ...newIosState(), mode: 'config', priv: 15 } };
  const before = vtyNow.get(device.id);
  const bad = [];
  vtyNow.set(device.id, cs);
  quietApply = true;
  try {
    for (const line of list) {
      const n = cs.lines.length;
      if (!line.startsWith(' ')) cs.ios.mode = 'config';
      await iosExecuteLine(device, line, 0);
      cs.ios.pending = null;
      if (cs.lines.slice(n).some((l) => /^% ?(Invalid|Incomplete|Ambiguous|Unrecognized|Unknown)|^\s*\^$/.test(typeof l === 'string' ? l : l.text))) bad.push(line.trim());
    }
  } finally {
    quietApply = false;
    if (before) vtyNow.set(device.id, before);
    else vtyNow.delete(device.id);
  }
  return bad;
}

function noteBadLines(device, bad) {
  if (bad.length) log(`⚠ ${device.name}: 読めなかった行が ${bad.length} 行あります: ${bad.slice(0, 4).join(' / ')}${bad.length > 4 ? ' …' : ''}`);
}

// 今の設定に重ねる(copy ○○ running-config)。消えるのではなく、足される
async function mergeConfig(device, lines, from) {
  const downBefore = device.ports.filter((p) => p.shutdown);
  const ospfBefore = iosOspfSnapshot(device);
  const bad = await iosApplyConfig(device, lines, false);
  iosApplied();
  iosMsg(device, `%SYS-5-CONFIG_I: Configured from ${from} by ${configBy(device)}`, ...iosOspfDiff(device, ospfBefore));
  noteBadLines(device, bad);
  const still = downBefore.filter((p) => p.shutdown && findConnectionByPort(device.id, p.id) && lines.includes(`interface ${fullIfName(p.name)}`));
  if (still.length) log(`💡 ${device.name}: ${still.map((p) => p.name).join('、')} は shutdown のままです。設定ファイルには「no shutdown」が書かれないので、重ねても up にはなりません`);
}

// ---- 電源を入れ直す ----

function factoryReset(device) {
  const keep = {
    id: device.id, type: device.type, ...(device.layer3 ? { layer3: true } : {}), ...(device.maker ? { maker: device.maker } : {}), name: device.type === 'router' ? 'Router' : 'Switch', x: device.x, y: device.y,
    ports: device.ports.map(({ id, name }) => ({ id, name, ip: '', mask: '' })), gateway: '',
    ios: { startup: device.ios.startup },
    ...(device.type === 'switch' && !device.ios.vlanDatGone ? { vlans: device.vlans } : {}), // VLAN は vlan.dat にあるので、erase しても残る
  };
  const rsa = device.ios.startup ? device.login.rsa : null;
  window.NetLogic.normalizeDevice(keep);
  if (rsa) keep.login.rsa = rsa;
  Object.keys(device).forEach((k) => delete device[k]);
  Object.assign(device, keep);
}

async function rebootDevice(device) {
  const cfg = device.ios.startup;
  factoryReset(device);
  window.NetLogic.updateOspf(state.devices, state.connections); // 落ちている間に、OSPF の DR は BDR に代わる
  const run = logRun(device);
  Object.assign(run, { buffer: [], seq: 0 });
  const bad = cfg ? await iosApplyConfig(device, cfg, true) : [];
  // この機器に入っていた画面と、この機器から入っていた画面を閉じる
  vtySessions(device).forEach((s) => closeRemote(s, 'cut'));
  const own = ownConsole(device);
  own.remote = null;
  own.ios = newIosState();
  own.lines.push('', 'System Bootstrap(シミュレーション)', 'Self decompressing the image : ########################## [OK]', '');
  if (!cfg) own.lines.push('         --- System Configuration Dialog ---', '(startup-config が無いので、空の状態で起動しました。初期設定の質問は省略しています)', '');
  own.lines.push('Press RETURN to get started!', '');
  consoleLogin(device, own);
  iosApplied();
  iosMsg(device, '%SYS-5-RESTART: System restarted --');
  noteBadLines(device, bad);
  log(cfg ? `🔄 ${device.name}: 電源を入れ直しました。startup-config を読み込んで起動しています` : `🔄 ${device.name}: 電源を入れ直しました。startup-config が無いので、工場から出たときの状態です(名前も ${device.name} に戻る)`);
  render();
}

// ---- IOS: コマンドの木 ----

const COPY_ENDS = {
  'running-config': '今動いている設定(コピー先にすると、今の設定に重ねる)',
  'startup-config': '保存した設定(起動するときに読む)',
  'tftp:': 'TFTP サーバー(tftp://<IP>/<ファイル名> でもよい)',
  'ftp:': 'FTP サーバー(ip ftp username / password を使う。ftp://<IP>/<ファイル名> でもよい)',
};

function iosBackupExecKeys(k, device) {
  const node = (src) => ({
    h: COPY_ENDS[src], arg: '<コピー先>', run: iosCopy,
    k: Object.fromEntries(Object.keys(COPY_ENDS).filter((d) => d !== src && (!/tftp|ftp/.test(src) || !/ftp:/.test(d))).map((d) => [d, { h: COPY_ENDS[d], run: iosCopy }])),
  });
  k.copy = { h: '設定をコピーする(バックアップ・復元)', arg: '<コピー元> <コピー先>', run: iosCopy, k: Object.fromEntries(Object.keys(COPY_ENDS).map((s) => [s, node(s)])) };
  k.write.k.erase = { h: '保存した設定を消す(erase startup-config と同じ)', run: iosErase };
  k.erase = { h: '消す', k: { 'startup-config': { h: '保存した設定を消す(今動いている設定は、そのまま)', run: iosErase }, 'nvram:': { h: '保存した設定を消す', run: iosErase } } };
  k.reload = { h: '電源を入れ直す(保存していない設定は消える)', run: iosReload };
  if (device.type === 'switch') k.delete = { h: 'ファイルを消す', arg: 'vlan.dat', run: iosDeleteVlanDat };
}

function iosBackupConfigKeys(k) {
  const add = (at, no) => {
    at.k.ip.k.ftp = {
      h: 'FTP でつなぐときの名前とパスワード',
      k: {
        username: { h: 'ユーザー名', arg: '<名前>', run: (c) => cfgFtp(c, 'user', no) },
        password: { h: 'パスワード', arg: '<パスワード>', run: (c) => cfgFtp(c, 'pass', no) },
      },
    };
  };
  add({ k }, false);
  add(k.no, true);
}

async function cfgFtp(c, key, no) {
  const { device } = c;
  let words = c.rest;
  if (no) {
    device.ftpc[key] = '';
    iosApplied();
    return undefined;
  }
  if (!words.length) return iosOut(device, '% Incomplete command.');
  let v = words[0];
  if (key === 'pass' && words.length > 1 && /^[07]$/.test(words[0])) {
    v = words[0] === '7' ? type7Read(words[1]) : words[1];
    if (v === null) return iosOut(device, 'Invalid encrypted password');
    words = words.slice(1);
  }
  if (words.length > 1) return iosBad(c, 1);
  device.ftpc[key] = v;
  iosApplied();
  return undefined;
}

function iosBackupLines(device) {
  const { user, pass } = device.ftpc;
  const L = [];
  if (user) L.push(`ip ftp username ${user}`);
  if (pass) L.push(`ip ftp password ${device.login.encrypt ? `7 ${type7(pass)}` : pass}`);
  return L.length ? [...L, '!'] : [];
}

// ---- IOS: copy ----

function copyEnd(word) {
  const w = String(word || '').toLowerCase();
  const url = /^(t?ftp):(?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^/]*)(?:\/(.*))?)?$/i.exec(word || '');
  if (url) return { kind: url[1].toLowerCase(), user: url[2], pass: url[3], ip: url[4] || '', name: url[5] || '' };
  if (w && ['tftp:', 'ftp:'].some((x) => x.startsWith(w))) return { kind: w[0] === 't' ? 'tftp' : 'ftp', ip: '', name: '' };
  if (w && 'running-config'.startsWith(w)) return { kind: 'running' };
  if (w && 'startup-config'.startsWith(w)) return { kind: 'startup' };
  return null;
}

// 途中で聞く。Enter だけなら [ ] の中の値
function iosAsk(c, text, def, fn) {
  c.st.pending = {
    text: `${text} [${def}]? `,
    run: async (v) => fn(v || def),
  };
}

async function iosCopy(c) {
  const { device } = c;
  const words = c.toks.slice(1).map((x) => x.t);
  const base = { ...c, base: 1 };
  if (words.length < 2) return iosOut(device, '% Incomplete command.');
  if (words.length > 2) return iosBad(base, 2);
  const [from, to] = words.map(copyEnd);
  if (!from) return iosBad(base, 0);
  const net = (e) => e.kind === 'tftp' || e.kind === 'ftp';
  if (!to || to.kind === from.kind || (net(from) && net(to))) return iosBad(base, 1);
  if (!net(from) && !net(to)) return to.kind === 'startup' ? copyRunToStart(c) : copyStartToRun(c);
  const remote = net(from) ? from : to;
  const put = remote === to;
  const lines = () => (from.kind === 'running' ? iosRunningConfig(device) : device.ios.startup);
  if (put && !lines()) return iosOut(device, '%Error opening nvram:/startup-config (No such file or directory)');
  const defName = put ? `${device.name.toLowerCase()}-confg` : '';
  const askHost = (next) => iosAsk(c, 'Address or name of remote host', remote.ip, async (v) => {
    if (!window.NetLogic.isValidIp(v)) return iosOut(device, `%Error opening ${remote.kind}://${v}/ (${v ? 'Unknown host' : 'Invalid argument'})`, ...(v ? ['(このシミュレーターでは、IP アドレスで書いてください)'] : []));
    remote.ip = v;
    return next();
  });
  if (put) {
    askHost(() => iosAsk(c, 'Destination filename', remote.name || defName, (name) => copyNet(c, remote, name, 'put', lines(), null)));
  } else {
    askHost(() => iosAsk(c, 'Source filename', remote.name, async (name) => {
      if (!name) return iosOut(device, '%Error opening file (Invalid argument)');
      iosAsk(c, 'Destination filename', to.kind === 'running' ? 'running-config' : 'startup-config', () => copyNet(c, remote, name, 'get', null, to.kind));
      return undefined;
    }));
  }
  return undefined;
}

async function copyRunToStart(c) {
  iosAsk(c, 'Destination filename', 'startup-config', (v) => (copyEnd(v) && copyEnd(v).kind === 'startup' ? iosWrite(c) : iosOut(c.device, `%Error opening ${v} (このシミュレーターでは startup-config だけです)`)));
}

async function copyStartToRun(c) {
  iosAsk(c, 'Destination filename', 'running-config', async () => {
    const cfg = c.device.ios.startup;
    if (!cfg) return iosOut(c.device, '%Error opening nvram:/startup-config (No such file or directory)');
    await iosOut(c.device, `${configBytes(cfg)} bytes copied in 0.416 secs`);
    return mergeConfig(c.device, cfg, 'memory');
  });
}

const ftpUser = (device, remote) => (remote.user ? { user: remote.user, pass: remote.pass || '' } : device.ftpc);

// 実際にやりとりする。@returns 成功したら true
async function copyNet(c, remote, name, op, lines, to) {
  const { device } = c;
  const { user, pass } = ftpUser(device, remote);
  const url = `${remote.kind}://${remote.ip}/${name}`;
  const job = { proto: remote.kind, ip: remote.ip, user, pass, op, name };
  const r = window.NetLogic.fileAsk(state.devices, state.connections, device, job);
  const data = op === 'put' ? lines : r.ok ? window.NetLogic.fileOf(r.server, name).lines : [];
  const bytes = configBytes(data);
  if (op === 'get') await iosOut(device, `Accessing ${url}...`);
  simStart([{ type: 'copy', srcId: device.id, dstIp: remote.ip, proto: remote.kind, op, name, bytes, user, pass }]);
  if (!r.ok) {
    if (r.err === 'Timed out') await printLines(device, [{ text: '.....', delay: 1200 }]);
    await iosOut(device, `%Error opening ${url} (${r.err})`);
    log(`❌ ${device.name}: ${op === 'put' ? 'バックアップ' : '読み出し'}できませんでした — ${r.why}`);
    return false;
  }
  const bangs = '!'.repeat(Math.max(1, Math.min(40, Math.ceil(bytes / 512))));
  const secs = (0.9 + bytes / 4000).toFixed(3);
  const copied = `${bytes} bytes copied in ${secs} secs (${Math.round(bytes / secs)} bytes/sec)`;
  if (op === 'put') {
    await printLines(device, [{ text: remote.kind === 'ftp' ? `Writing ${name} ${bangs}` : bangs, delay: 300 }, { text: copied }]);
    saveFile(r.server, name, data, device.name);
    log(`💾 ${device.name} の設定を ${r.server.name} に「${name}」として保存しました(${remote.kind.toUpperCase()}、${bytes} バイト)`);
    return true;
  }
  const out = window.NetLogic.routerPing(state.devices, state.connections, device.id, remote.ip).portPath;
  const via = out && getDevice(out[0].split('::')[0]).ports.find((p) => p.id === out[0].split('::')[1]);
  await printLines(device, [{ text: `Loading ${name} from ${remote.ip}${via ? ` (via ${fullIfName(via.name)})` : ''}: ${bangs}`, delay: 300 }, { text: `[OK - ${bytes} bytes]` }, { text: '' }, { text: copied }]);
  if (to === 'startup') {
    device.ios.startup = data.slice();
    iosApplied();
    log(`💡 ${device.name}: startup-config を書き換えました。今動いている設定は、まだ前のままです。reload すると、この設定で起動します`);
  } else {
    await mergeConfig(device, data, url);
    log(`💡 ${device.name}: 読み込んだのは、今動いている設定だけです。電源を切っても残すには、copy running-config startup-config が要ります`);
  }
  return true;
}

function saveFile(server, name, lines, from) {
  const old = window.NetLogic.fileOf(server, name);
  if (old) Object.assign(old, { lines: lines.slice(), from });
  else server.filed.list.push({ name, lines: lines.slice(), from });
  iosApplied();
}

// ---- IOS: erase / reload ----

async function iosErase(c) {
  if (c.rest.length) return iosBad(c, 0);
  c.st.pending = {
    text: 'Erasing the nvram filesystem will remove all configuration files! Continue? [confirm]',
    run: async (v) => {
      if (v && !/^y/i.test(v)) return undefined;
      c.device.ios.startup = null;
      iosApplied();
      await iosOut(c.device, '[OK]', 'Erase of nvram: complete');
      iosMsg(c.device, '%SYS-7-NV_BLOCK_INIT: Initialized the geometry of nvram');
      log(`💡 ${c.device.name}: 保存した設定を消しました。今動いている設定はそのままです。reload すると、空の状態で起動します${c.device.type === 'switch' ? '(VLAN は vlan.dat に残るので、消すなら delete vlan.dat も)' : ''}`);
      return undefined;
    },
  };
  return undefined;
}

async function iosDeleteVlanDat(c) {
  const [w] = c.rest;
  if (!w) return iosOut(c.device, '% Incomplete command.');
  if (!/^(flash:\/?)?vlan\.dat$/i.test(w)) return iosOut(c.device, `%Error deleting ${w} (No such file or directory)`, '(このシミュレーターで消せるのは vlan.dat だけです)');
  iosAsk(c, 'Delete filename', 'vlan.dat', async () => {
    c.st.pending = {
      text: 'Delete flash:/vlan.dat? [confirm]',
      run: async (v) => {
        if (v && !/^y/i.test(v)) return;
        c.device.ios.vlanDatGone = true;
        autoSave();
        log(`💡 ${c.device.name}: vlan.dat を消しました。次に reload したとき、VLAN が 1 だけに戻ります`);
      },
    };
  });
  return undefined;
}

const configChanged = (device) => !device.ios.startup || device.ios.startup.join('\n') !== iosRunningConfig(device).join('\n');

async function iosReload(c) {
  const { device } = c;
  if (c.rest.length) return iosBad(c, 0);
  const confirm = () => {
    c.st.pending = {
      text: 'Proceed with reload? [confirm]',
      run: async (v) => {
        if (v && !/^y/i.test(v)) return;
        await iosOut(device, '');
        iosMsg(device, `%SYS-5-RELOAD: Reload requested by ${configBy(device)}. Reload Reason: Reload Command.`);
        await rebootDevice(device);
      },
    };
  };
  if (!configChanged(device)) {
    confirm();
    return undefined;
  }
  const ask = () => {
    c.st.pending = {
      text: 'System configuration has been modified. Save? [yes/no]: ',
      run: async (v) => {
        if (/^y/i.test(v)) await iosWrite(c);
        else if (!/^n/i.test(v)) {
          await iosOut(device, "% Please answer 'yes' or 'no'.");
          ask();
          return;
        }
        confirm();
      },
    };
  };
  ask();
  return undefined;
}

// ---- 設定パネル: ルーター・スイッチ ----

const backupForm = new WeakMap(); // 機器 → { proto, ip, name }(入力の途中)

function renderBackup(device) {
  const saved = device.ios.startup;
  const servers = state.devices.filter((d) => d.type === 'server' && (d.filed.tftp || d.filed.ftp));
  const f = backupForm.get(device) || { proto: servers[0] && !servers[0].filed.tftp ? 'ftp' : 'tftp', ip: servers[0] ? servers[0].ports[0].ip : '', name: `${device.name.toLowerCase()}-confg` };
  let html = '<h4>設定の保存とバックアップ</h4>';
  html += saved ? `<p class="port-status ${configChanged(device) ? 'warn' : 'ok'}">${configChanged(device) ? '⚠ 保存したあとに変わった設定があります(電源を切ると消える)' : '✔ 今の設定は保存してあります'}</p>`
    : '<p class="port-status warn">⚠ まだ1度も保存していません(電源を切ると、設定が全部消える)</p>';
  html += '<div class="bk-btns"><button id="bk-save" class="add-btn">保存する(write memory)</button><button id="bk-reload" class="add-btn">電源を入れ直す(reload)</button></div>';
  html += `<label>ファイルサーバー<span class="bk-row"><select id="bk-proto"><option value="tftp"${f.proto === 'tftp' ? ' selected' : ''}>TFTP</option><option value="ftp"${f.proto === 'ftp' ? ' selected' : ''}>FTP</option></select><input id="bk-ip" value="${escapeHtml(f.ip)}" placeholder="サーバーの IP"></span></label>`;
  html += `<label>ファイル名<input id="bk-name" value="${escapeHtml(f.name)}"></label>`;
  if (f.proto === 'ftp') html += `<label>FTP のユーザー名 / パスワード<span class="bk-row"><input id="bk-user" value="${escapeHtml(device.ftpc.user)}" placeholder="例: backup" autocomplete="off"><input id="bk-pass" value="${escapeHtml(device.ftpc.pass)}" placeholder="例: sample-pass1" autocomplete="off"></span></label>`;
  html += '<div class="bk-btns"><button id="bk-put" class="add-btn">サーバーへ保存</button><button id="bk-get" class="add-btn">サーバーから戻す</button></div>';
  return html;
}

function bindBackup(device, refresh) {
  const el = (id) => document.getElementById(id);
  if (!el('bk-save')) return;
  const form = () => ({ proto: el('bk-proto').value, ip: el('bk-ip').value.trim(), name: el('bk-name').value.trim() });
  ['bk-proto', 'bk-ip', 'bk-name'].forEach((id) => el(id).addEventListener('change', () => {
    backupForm.set(device, form());
    if (id === 'bk-proto') refresh();
  }));
  [['bk-user', 'user', 'username'], ['bk-pass', 'pass', 'password']].forEach(([id, key, word]) => {
    if (el(id)) el(id).addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (/\s/.test(v)) {
        e.target.classList.add('invalid');
        log('⚠ 空白は使えません');
        return;
      }
      device.ftpc[key] = v;
      iosLog(device, v ? `ip ftp ${word} ${v}` : `no ip ftp ${word}`);
      refresh();
    });
  });
  el('bk-save').addEventListener('click', () => {
    device.ios.startup = iosRunningConfig(device);
    log(`⌨ [${device.name}] write memory`);
    refresh();
  });
  el('bk-reload').addEventListener('click', async () => {
    if (await askConfirm(`${device.name} の電源を入れ直しますか？${!device.ios.startup ? '1度も保存していないので、設定は全部消えます。' : configChanged(device) ? '保存したあとに変えた設定は消えます。' : ''}`, '入れ直す')) await rebootDevice(device);
  });
  const move = async (op) => {
    const f = form();
    backupForm.set(device, f);
    if (!window.NetLogic.isValidIp(f.ip) || !f.name || /\s/.test(f.name)) {
      log('⚠ サーバーの IP と、ファイル名(空白なし)を入れてください');
      return;
    }
    if (op === 'get' && !(await askConfirm(`${f.ip} の「${f.name}」を、${device.name} の今の設定に重ねますか？`, '重ねる'))) return;
    const cs = getConsole(device);
    if (cs.busy) return;
    cs.busy = true;
    cs.lines.push({ text: `${iosPrompt(device)}copy ${op === 'put' ? `running-config ${f.proto}://${f.ip}/${f.name}` : `${f.proto}://${f.ip}/${f.name} running-config`}`, cls: 'c-prompt' });
    try {
      await copyNet({ device, st: iosState(device), cs }, { kind: f.proto, ip: f.ip }, f.name, op, op === 'put' ? iosRunningConfig(device) : null, 'running');
    } finally {
      cs.busy = false;
      cs.stop = false;
    }
    refresh();
  };
  el('bk-put').addEventListener('click', () => move('put'));
  el('bk-get').addEventListener('click', () => move('get'));
}

// ---- 設定パネル: サーバー ----

function renderFileServer(device) {
  if (device.type !== 'server') return '';
  const { filed } = device;
  let html = '<h4>ファイルサーバー(TFTP / FTP)</h4>';
  html += pathCheck(device, 'filed.tftp', 'TFTP サービスを動かす(名前もパスワードも要らない。UDP/69)');
  html += pathCheck(device, 'filed.ftp', 'FTP サービスを動かす(ユーザー名とパスワードが要る。TCP/21)');
  if (filed.ftp) {
    html += '<table class="cfg-table"><tr><th>FTP のユーザー</th><th>パスワード</th><th></th></tr>';
    filed.users.forEach((u, i) => { html += `<tr data-i="${i}"><td><input class="fu-name" value="${escapeHtml(u.name)}"></td><td><input class="fu-pass" value="${escapeHtml(u.pass)}" autocomplete="off"></td><td><button class="row-delete fu-del">×</button></td></tr>`; });
    html += '</table><button id="fu-add" class="add-btn">+ ユーザーを追加</button>';
  }
  if (!filed.tftp && !filed.ftp && !filed.list.length) return html;
  html += '<p class="cfg-note"><b>預かっているファイル</b></p>';
  if (!filed.list.length) html += '<p class="cfg-note">まだありません。ルーターやスイッチで copy running-config tftp: と打つと、ここに入ります。</p>';
  filed.list.forEach((f, i) => {
    html += `<details class="file-card"><summary>📄 ${escapeHtml(f.name)} <span>${window.NetLogic.fileBytes(f.lines)} バイト${f.from ? ` / ${escapeHtml(f.from)} から` : ''}</span><button class="row-delete ff-del" data-i="${i}" title="消す">×</button></summary><pre>${escapeHtml(f.lines.join('\n'))}</pre></details>`;
  });
  return html;
}

function bindFileServer(device) {
  const done = () => afterConfigChange(true);
  const add = document.getElementById('fu-add');
  if (add) {
    add.addEventListener('click', () => {
      device.filed.users.push({ name: device.filed.users.some((u) => u.name === 'backup') ? `user${device.filed.users.length + 1}` : 'backup', pass: 'sample-pass1' });
      done();
    });
    add.previousElementSibling.querySelectorAll('tr[data-i]').forEach((tr) => {
      const u = device.filed.users[Number(tr.dataset.i)];
      [['.fu-name', 'name'], ['.fu-pass', 'pass']].forEach(([sel, key]) => tr.querySelector(sel).addEventListener('change', (e) => {
        const v = e.target.value.trim();
        if (!v || /[\s:@/]/.test(v)) {
          e.target.classList.add('invalid');
          log('⚠ ユーザー名とパスワードには、空白と : @ / は使えません');
          return;
        }
        u[key] = v;
        done();
      }));
      tr.querySelector('.fu-del').addEventListener('click', () => {
        device.filed.users.splice(Number(tr.dataset.i), 1);
        done();
      });
    });
  }
  document.querySelectorAll('.ff-del').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.preventDefault();
    const i = Number(btn.dataset.i);
    if (!(await askConfirm(`${device.name} の「${device.filed.list[i].name}」を消しますか？`, '消す'))) return;
    device.filed.list.splice(i, 1);
    done();
  }));
}
