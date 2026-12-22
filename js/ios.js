/*
 * ios.js
 * ルーター/スイッチの Cisco IOS 風 CLI (CCNA 学習用のシミュレーション)
 * 画面(パネル内/大きいウィンドウ)は console.js のものを使う
 *
 * - モード: ユーザーEXEC(>) / 特権EXEC(#) / グローバル設定 / インターフェース / サブインターフェース / VLAN
 * - コマンドは省略形OK(conf t, sh ip int br, int g0/0 など)。? でヘルプ、Tab で補完
 * - 設定コマンドは機器のデータを書き換えるので、GUI の設定パネルや ping の判定にそのまま反映される
 */

const IOS_QUICK = {
  router: ['enable', 'configure terminal', 'show ip interface brief', 'show ip route', 'show ip ospf neighbor', 'show access-lists', 'show ip nat translations', 'show running-config', 'end'],
  switch: ['enable', 'configure terminal', 'show vlan brief', 'show interfaces trunk', 'show interfaces status', 'show mac address-table', 'show running-config', 'end'],
};

const IOS_MODE_SUFFIX = {
  user: '>',
  priv: '#',
  config: '(config)#',
  if: '(config-if)#',
  range: '(config-if-range)#',
  subif: '(config-subif)#',
  svi: '(config-if)#',
  vlan: '(config-vlan)#',
  router: '(config-router)#',
  'nacl-std': '(config-std-nacl)#',
  'nacl-ext': '(config-ext-nacl)#',
};

const IOS_SUB_MODES = ['if', 'range', 'subif', 'svi', 'vlan', 'router', 'nacl-std', 'nacl-ext'];

// [入力の先頭, 機器上の略称, 正式名]
const IF_TYPES = [
  ['gigabitethernet', 'Gi', 'GigabitEthernet'],
  ['fastethernet', 'Fa', 'FastEthernet'],
];

function isIosDevice(device) {
  return Boolean(device) && (device.type === 'router' || device.type === 'switch');
}

function iosState(device) {
  const cs = getConsole(device);
  if (!cs.ios) cs.ios = { mode: 'user', ports: [], subId: null, vlans: [], pending: null, tries: 0, arp: new Set() };
  return cs.ios;
}

function iosPrompt(device) {
  const st = iosState(device);
  if (st.pending) return 'Password: ';
  return device.name + IOS_MODE_SUFFIX[st.mode];
}

function iosInConfig(st) {
  return st.mode !== 'user' && st.mode !== 'priv';
}

// ---- 名前・表記 ----

function fullIfName(name) {
  for (const [, ab, full] of IF_TYPES) {
    if (name.startsWith(ab)) return full + name.slice(ab.length);
  }
  return name;
}

function cdpIfName(name) {
  return name.replace(/^Gi/, 'Gig ').replace(/^Fa/, 'Fas ');
}

function ciscoMac(mac) {
  const h = String(mac).replace(/[:-]/g, '').toLowerCase();
  return `${h.slice(0, 4)}.${h.slice(4, 8)}.${h.slice(8, 12)}`;
}

// "g0/0" "Gig 0/1" "fa0/3" "GigabitEthernet0/0.10" -> { port, sub }
function parseIfToken(device, text) {
  const m = String(text).replace(/\s+/g, '').match(/^([a-z]+)(\d+\/\d+)(?:\.(\d+))?$/i);
  if (!m) return null;
  const t = IF_TYPES.find(([long]) => long.startsWith(m[1].toLowerCase()));
  if (!t) return null;
  const port = device.ports.find((p) => p.name.toLowerCase() === (t[1] + m[2]).toLowerCase());
  if (!port) return null;
  return { port, sub: m[3] != null ? Number(m[3]) : null };
}

// "fa0/1 - 4 , fa0/6" -> [port, ...]
function parseIfRange(device, text) {
  const parts = String(text).replace(/\s+/g, '').split(',').filter(Boolean);
  const ports = [];
  for (const part of parts) {
    const m = part.match(/^([a-z]+)(\d+)\/(\d+)(?:-(\d+))?$/i);
    if (!m) return null;
    const a = Number(m[3]);
    const b = m[4] ? Number(m[4]) : a;
    if (b < a) return null;
    for (let n = a; n <= b; n++) {
      const r = parseIfToken(device, `${m[1]}${m[2]}/${n}`);
      if (!r) return null;
      if (!ports.includes(r.port)) ports.push(r.port);
    }
  }
  return ports.length ? ports : null;
}

function vlanSetText(set) {
  if (set === 'all') return 'all';
  const ids = [...set].sort((a, b) => a - b);
  if (ids.length >= 4094) return 'all';
  if (!ids.length) return 'none';
  const parts = [];
  let a = ids[0];
  let b = ids[0];
  ids.slice(1).forEach((v) => {
    if (v === b + 1) b = v;
    else {
      parts.push(a === b ? `${a}` : `${a}-${b}`);
      a = v;
      b = v;
    }
  });
  parts.push(a === b ? `${a}` : `${a}-${b}`);
  return parts.join(',');
}

function vlanSetOf(text) {
  const s = window.NetLogic.parseVlanList(text);
  if (s === 'all') return new Set(Array.from({ length: 4094 }, (_, i) => i + 1));
  return s || new Set();
}

function validMask(mask) {
  const N = window.NetLogic;
  if (!N.isValidIp(mask)) return false;
  const inv = ~N.ipToInt(mask) >>> 0;
  return (inv & (inv + 1)) === 0;
}

// enable secret の表示用(本物のハッシュではない)
function fakeMd5Crypt(text) {
  const chars = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let h = 2166136261;
  let out = '';
  for (let i = 0; i < 26; i++) {
    for (const c of `${text}#${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    out += chars[h % 64];
  }
  return `$1$${out.slice(0, 4)}$${out.slice(4)}`;
}

function iosPortById(device, id) {
  return device.ports.find((p) => p.id === id);
}

function iosCurPorts(c) {
  return c.st.ports.map((id) => iosPortById(c.device, id)).filter(Boolean);
}

function iosCurSvi(c) {
  return (c.device.svis || []).find((v) => v.vlan === c.st.sviVlan);
}

// "vlan10" "Vlan 10" -> 10
function parseSviToken(text) {
  const m = String(text).replace(/\s+/g, '').match(/^vlan(\d+)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 4094 ? n : null;
}

function iosCurSub(c) {
  return (c.device.subinterfaces || []).find((s) => s.id === c.st.subId);
}

function iosStatus(device, port) {
  return window.NetLogic.portStatus(state.devices, state.connections, device.id, port.id);
}

// 設定を変えたら画面と保存に反映
function iosApplied() {
  refreshDhcp();
  renderDevices();
  renderCables();
  renderConfigPanel();
  updateDock();
  autoSave();
}

// ---- 出力 ----

function iosOut(device, ...lines) {
  return say(device, ...lines);
}

function iosCaret(c, k) {
  const tok = c.toks[c.base + k];
  const at = tok ? tok.at : c.line.length;
  return [`${' '.repeat(c.pw + at)}^`, "% Invalid input detected at '^' marker."];
}

function iosBad(c, k) {
  return iosOut(c.device, ...iosCaret(c, k));
}

// ---- コマンドの木(省略形・? ヘルプ・Tab 補完に使う) ----
// ノード: { h: 説明, k: { キーワード: ノード }, run: 実行関数, arg: 引数の説明(あれば自由入力を受け付ける) }

function iosShowTree(device, priv) {
  const sw = device.type === 'switch';
  const k = {
    ip: { h: 'IPの情報', k: { interface: { h: 'インターフェースのIP', k: { brief: { h: 'IPと状態の一覧', run: showIpIntBrief } } } } },
    interfaces: { h: 'インターフェースの詳しい状態', arg: '<インターフェース名>', run: showInterfaces },
    cdp: { h: 'CDP(隣のCisco機器)の情報', k: { neighbors: { h: '直接つながっているCisco機器', run: showCdpNeighbors } } },
    version: { h: '機種とソフトウェアのバージョン', run: showVersion },
    history: { h: '入力したコマンドの履歴', run: showHistory },
  };
  if (sw) {
    k.interfaces.k = {
      trunk: { h: 'トランクポートの一覧', run: showIfTrunk },
      status: { h: 'ポートの接続状態とVLAN', run: showIfStatus },
    };
    k.vlan = { h: 'VLANの一覧', run: showVlanBrief, k: { brief: { h: 'VLANと所属ポートの一覧', run: showVlanBrief } } };
    k.mac = { h: 'MACアドレス', k: { 'address-table': { h: 'MACアドレステーブル', run: showMacTable } } };
    k['mac-address-table'] = { h: 'MACアドレステーブル(旧書式)', run: showMacTable };
    k.monitor = { h: 'SPAN(ポートミラーリング)', run: showMonitor, k: { session: { h: 'セッション番号', arg: '<1-66>', run: showMonitor } } };
  } else {
    k.ip.k.route = { h: 'ルーティングテーブル', run: showIpRoute };
    k.ip.k.ospf = {
      h: 'OSPFの情報',
      run: showIpOspf,
      k: {
        neighbor: { h: 'OSPFのネイバー', run: showOspfNeighbor },
        interface: { h: 'OSPFが動いているインターフェース', run: showOspfInterface, k: { brief: { h: '一覧', run: showOspfInterface } } },
      },
    };
    k.ip.k.protocols = { h: '動いているルーティングプロトコル', run: showIpProtocols };
    k.ip.k.interface.arg = '<インターフェース名>';
    k.ip.k.interface.run = showIpInterface;
    k.ip.k['access-lists'] = { h: 'ACL の一覧と当たった数', arg: '<ACL 番号/名前>', run: showAccessLists };
    k.ip.k.nat = {
      h: 'NAT の情報',
      k: {
        translations: { h: 'NAT の変換表', run: showNatTranslations },
        statistics: { h: 'NAT の設定と統計', run: showNatStatistics },
      },
    };
    k['access-lists'] = { h: 'ACL の一覧と当たった数', arg: '<ACL 番号/名前>', run: showAccessLists };
    k.arp = { h: 'ARPテーブル', run: showArp };
  }
  if (priv) {
    k['running-config'] = { h: '今動いている設定', run: showRunningConfig };
    k['startup-config'] = { h: '保存済みの設定(起動時に読み込む)', run: showStartupConfig };
  }
  return k;
}

function iosExecTree(device, priv) {
  const k = {
    enable: { h: '特権EXECモード(#)に入る', run: iosEnable },
    exit: { h: 'ログアウトする', run: iosLogout },
    logout: { h: 'ログアウトする', run: iosLogout },
    ping: { h: '疎通確認 (ping <IP> [repeat 回数])', arg: '<IPアドレス>', run: iosPing },
    traceroute: { h: '経由するルーターを表示', arg: '<IPアドレス>', run: iosTraceroute },
    show: { h: '状態を表示する', k: iosShowTree(device, priv) },
  };
  if (priv) {
    Object.assign(k, {
      disable: { h: 'ユーザーEXECモード(>)に戻る', run: iosDisable },
      configure: { h: '設定モードに入る (configure terminal)', run: iosConfigure, k: { terminal: { h: 'このコンソールから設定する', run: iosConfigure } } },
      write: { h: '設定を保存する (write memory)', run: iosWrite, k: { memory: { h: 'startup-config に保存する', run: iosWrite } } },
      copy: { h: '設定をコピーする', k: { 'running-config': { h: '今動いている設定', k: { 'startup-config': { h: '保存先(起動時の設定)', run: iosCopyRunStart } } } } },
    });
    if (device.type === 'router') {
      k.clear = {
        h: '表やカウンターを消す',
        k: {
          ip: { h: 'IP', k: { nat: { h: 'NAT', k: { translation: { h: '変換表', k: { '*': { h: '全部消す', run: clearNat } } } } } } },
          'access-list': { h: 'ACL', k: { counters: { h: '当たった数を0にする', arg: '<ACL>', run: clearAclCounters } } },
        },
      };
    }
  }
  return { k };
}

function iosCommonConfigKeys() {
  return {
    end: { h: '特権EXECモード(#)に戻る', run: iosEnd },
    exit: { h: '1つ上のモードに戻る', run: iosExit },
    do: { h: '設定モードからEXECコマンドを実行 (do show ...)', arg: '<コマンド>', run: iosDo },
  };
}

function iosConfigTree(device) {
  const sw = device.type === 'switch';
  const k = {
    hostname: { h: '機器の名前を変える', arg: '<名前>', run: cfgHostname },
    interface: { h: 'インターフェースの設定に入る', arg: '<インターフェース名 例: g0/0>', run: cfgInterface },
    ip: { h: 'IPの設定', k: { 'domain-lookup': { h: '名前解決を使う(既定でON)', run: (c) => cfgDomainLookup(c, true) } } },
    enable: {
      h: 'enable のパスワード',
      k: {
        secret: { h: '暗号化して保存するパスワード', arg: '<パスワード>', run: cfgEnableSecret },
        password: { h: 'パスワード(secret を推奨)', arg: '<パスワード>', run: cfgEnableSecret },
      },
    },
    no: {
      h: '設定を取り消す',
      k: {
        ip: { h: 'IPの設定', k: { 'domain-lookup': { h: '名前解決を使わない', run: (c) => cfgDomainLookup(c, false) } } },
        enable: { h: 'enable のパスワードを消す', k: { secret: { h: 'secret を消す', run: cfgNoEnableSecret }, password: { h: 'password を消す', run: cfgNoEnableSecret } } },
      },
    },
    ...iosCommonConfigKeys(),
  };
  if (sw) {
    k.interface.k = { range: { h: '複数ポートをまとめて設定', arg: '<範囲 例: fa0/1 - 4>', run: cfgIfRange } };
    k.vlan = { h: 'VLANを作る/設定する', arg: '<VLAN番号 例: 10 / 10,20>', run: cfgVlan };
    k.monitor = { h: 'SPAN(ポートミラーリング)', k: { session: { h: 'セッション', arg: '<1> source|destination interface <ポート>', run: cfgMonitor } } };
    k.no.k.vlan = { h: 'VLANを消す', arg: '<VLAN番号>', run: cfgNoVlan };
    k.ip.k['default-gateway'] = { h: '管理用のデフォルトゲートウェイ', arg: '<IPアドレス>', run: cfgDefaultGateway };
    k.no.k.ip.k['default-gateway'] = { h: 'デフォルトゲートウェイを消す', arg: '<IPアドレス>', run: cfgNoDefaultGateway };
    k.no.k.interface = { h: 'SVI(interface vlan)を消す', arg: '<vlan 番号>', run: cfgNoInterface };
    k.no.k.monitor = { h: 'SPANを消す', k: { session: { h: 'セッション', arg: '<1>', run: cfgNoMonitor } } };
  } else {
    k.ip.k.route = { h: '静的ルート', arg: '<宛先> <マスク> <ネクストホップ>', run: cfgIpRoute };
    k.ip.k.routing = { h: 'ルーティングを有効にする(既定でON)', run: () => Promise.resolve() };
    k.no.k.ip.k.route = { h: '静的ルートを消す', arg: '<宛先> <マスク> [ネクストホップ]', run: cfgNoIpRoute };
    k.no.k.interface = { h: 'サブインターフェースを消す', arg: '<名前 例: g0/0.10>', run: cfgNoInterface };
    k.router = { h: 'ルーティングプロトコルの設定', k: { ospf: { h: 'OSPF', arg: '<プロセスID 例: 1>', run: cfgRouterOspf } } };
    k.no.k.router = { h: 'ルーティングプロトコルを消す', k: { ospf: { h: 'OSPF', arg: '<プロセスID>', run: cfgNoRouterOspf } } };
    k['access-list'] = { h: '番号付きACL(1-99 標準 / 100-199 拡張)', arg: '<番号> permit|deny|remark ...', run: cfgAccessList };
    k.no.k['access-list'] = { h: 'ACL を消す(番号付きは全体が消える)', arg: '<番号>', run: cfgNoAccessList };
    k.ip.k['access-list'] = {
      h: '名前付きACL',
      k: {
        standard: { h: '標準ACL(送信元だけ見る)', arg: '<名前>', run: (c) => cfgIpAccessList(c, 'standard') },
        extended: { h: '拡張ACL(プロトコル・宛先・ポートも見る)', arg: '<名前>', run: (c) => cfgIpAccessList(c, 'extended') },
      },
    };
    k.no.k.ip.k['access-list'] = {
      h: '名前付きACLを消す',
      k: { standard: { h: '標準ACL', arg: '<名前>', run: cfgNoIpAccessList }, extended: { h: '拡張ACL', arg: '<名前>', run: cfgNoIpAccessList } },
    };
    const natSource = (stat, list) => ({ h: 'inside のアドレスを変換', k: { source: { h: '送信元を変換', k: { static: { h: '静的NAT(1対1)', arg: '<内側のIP> <外側のIP>', run: stat }, list: { h: 'ACL に当たるアドレスを変換', arg: '<ACL> interface <IF> overload | pool <名前> [overload]', run: list } } } } });
    k.ip.k.nat = {
      h: 'NAT',
      k: {
        inside: natSource(natStaticCmd, natListCmd),
        pool: { h: '変換に使うアドレスの範囲', arg: '<名前> <開始IP> <終了IP> netmask <マスク>', run: natPoolCmd },
      },
    };
    k.no.k.ip.k.nat = {
      h: 'NAT の設定を消す',
      k: {
        inside: natSource(noNatStatic, noNatList),
        pool: { h: 'プールを消す', arg: '<名前>', run: noNatPool },
      },
    };
  }
  return { k };
}

function iosInterfaceTree(device, mode) {
  const sw = device.type === 'switch';
  const cfg = iosConfigTree(device).k;
  const k = {
    description: { h: '説明を付ける', arg: '<説明>', run: ifDescription },
    shutdown: { h: 'ポートを止める', run: (c) => ifShutdown(c, true) },
    duplex: { h: 'デュプレックス(この画面では変化なし)', arg: '<auto|full|half>', run: ifNoop },
    speed: { h: '速度(この画面では変化なし)', arg: '<auto|10|100|1000>', run: ifNoop },
    interface: cfg.interface,
    no: {
      h: '設定を取り消す',
      k: {
        shutdown: { h: 'ポートを使えるようにする', run: (c) => ifShutdown(c, false) },
        description: { h: '説明を消す', arg: '<説明>', run: ifNoDescription },
      },
    },
    ...iosCommonConfigKeys(),
  };
  if (sw && mode === 'svi') {
    k.ip = { h: 'IPの設定', k: { address: { h: '管理用のIPアドレス', arg: '<IPアドレス> <サブネットマスク>', run: ifIpAddress } } };
    k.no.k.ip = { h: 'IPの設定', k: { address: { h: 'IPアドレスを消す', arg: '<IPアドレス> <マスク>', run: ifNoIpAddress } } };
  } else if (sw) {
    k.switchport = {
      h: 'スイッチポートの設定',
      k: {
        mode: {
          h: 'ポートのモード',
          k: {
            access: { h: 'アクセスポート(1つのVLAN)', run: (c) => spMode(c, 'access') },
            trunk: { h: 'トランクポート(複数VLANをタグ付きで通す)', run: (c) => spMode(c, 'trunk') },
            dynamic: { h: 'DTP(この画面は未対応)', arg: '<auto|desirable>', run: spUnsupported },
          },
        },
        access: { h: 'アクセスポートの設定', k: { vlan: { h: '所属VLAN', arg: '<VLAN番号>', run: spAccessVlan } } },
        trunk: {
          h: 'トランクポートの設定',
          k: {
            allowed: { h: '通すVLAN', k: { vlan: { h: '通すVLAN', arg: '<10,20 | add 30 | remove 20 | all | except 5 | none>', run: spAllowed } } },
            native: { h: 'ネイティブVLAN', k: { vlan: { h: 'タグなしで送るVLAN', arg: '<VLAN番号>', run: spNative } } },
            encapsulation: { h: 'カプセル化', k: { dot1q: { h: 'IEEE 802.1Q', run: ifNoop } } },
          },
        },
        nonegotiate: { h: 'DTPを送らない', run: ifNoop },
      },
    };
    k['spanning-tree'] = { h: 'STP(この画面では変化なし)', k: { portfast: { h: 'PortFast', run: ifNoop } } };
    k.no.k.switchport = {
      h: 'スイッチポートの設定を戻す',
      k: {
        mode: { h: 'access に戻す', arg: '<access|trunk>', run: (c) => spMode(c, 'access') },
        access: { h: 'アクセスVLAN', k: { vlan: { h: 'VLAN 1 に戻す', arg: '<VLAN番号>', run: spNoAccessVlan } } },
        trunk: {
          h: 'トランク',
          k: {
            allowed: { h: '通すVLAN', k: { vlan: { h: 'all に戻す', arg: '<一覧>', run: spNoAllowed } } },
            native: { h: 'ネイティブVLAN', k: { vlan: { h: '1 に戻す', arg: '<VLAN番号>', run: spNoNative } } },
          },
        },
      },
    };
  } else {
    k.ip = {
      h: 'IPの設定',
      k: {
        address: { h: 'IPアドレスを付ける', arg: '<IPアドレス> <サブネットマスク>', run: ifIpAddress },
        'access-group': { h: 'ACL をこのインターフェースに付ける', arg: '<ACL> in|out', run: ifAccessGroup },
        nat: { h: 'NAT の内側/外側', k: { inside: { h: '内側(プライベート側)', run: (c) => ifNat(c, 'inside') }, outside: { h: '外側(インターネット側)', run: (c) => ifNat(c, 'outside') } } },
      },
    };
    k.no.k.ip = {
      h: 'IPの設定',
      k: {
        address: { h: 'IPアドレスを消す', arg: '<IPアドレス> <マスク>', run: ifNoIpAddress },
        'access-group': { h: 'ACL を外す', arg: '[ACL] in|out', run: ifNoAccessGroup },
        nat: { h: 'NAT の内側/外側をやめる', k: { inside: { h: '内側をやめる', run: (c) => ifNat(c, '') }, outside: { h: '外側をやめる', run: (c) => ifNat(c, '') } } },
      },
    };
    if (mode === 'subif') {
      k.encapsulation = { h: 'カプセル化', k: { dot1Q: { h: 'IEEE 802.1Q(VLANタグ)', arg: '<VLAN番号>', run: ifEncapsulation } } };
    }
  }
  return { k };
}

function iosVlanTree() {
  return {
    k: {
      name: { h: 'VLANの名前', arg: '<名前>', run: vlanName },
      no: { h: '設定を取り消す', k: { name: { h: '名前を既定に戻す', run: vlanNoName } } },
      ...iosCommonConfigKeys(),
    },
  };
}

function iosRouterTree() {
  return {
    k: {
      network: { h: 'OSPFを動かすネットワーク', arg: '<アドレス> <ワイルドカード> area <エリア>', run: ospfNetwork },
      'router-id': { h: 'ルーターID', arg: '<A.B.C.D>', run: ospfRouterIdCmd },
      'passive-interface': { h: 'Helloを送らないインターフェース', arg: '<インターフェース名>', run: (c) => ospfPassive(c, true) },
      'default-information': { h: 'デフォルトルートを配る', k: { originate: { h: '自分のデフォルトルートをOSPFで配る', run: (c) => ospfDefaultOriginate(c, true) } } },
      'log-adjacency-changes': { h: 'ネイバーの変化をログに出す(既定でON)', run: ifNoop },
      'auto-cost': { h: '参照帯域幅(この画面では変化なし)', arg: '<reference-bandwidth 値>', run: ifNoop },
      no: {
        h: '設定を取り消す',
        k: {
          network: { h: 'network を消す', arg: '<アドレス> <ワイルドカード> area <エリア>', run: ospfNoNetwork },
          'router-id': { h: 'ルーターIDを自動に戻す', arg: '<A.B.C.D>', run: ospfNoRouterId },
          'passive-interface': { h: 'passive を解除', arg: '<インターフェース名>', run: (c) => ospfPassive(c, false) },
          'default-information': { h: 'デフォルトルートを配らない', k: { originate: { h: '配らない', run: (c) => ospfDefaultOriginate(c, false) } } },
        },
      },
      ...iosCommonConfigKeys(),
    },
  };
}

function iosTree(device, mode) {
  if (mode === 'user') return iosExecTree(device, false);
  if (mode === 'priv') return iosExecTree(device, true);
  if (mode === 'config') return iosConfigTree(device);
  if (mode === 'vlan') return iosVlanTree(device);
  if (mode === 'router') return iosRouterTree(device);
  if (mode === 'nacl-std') return iosAclTree('standard');
  if (mode === 'nacl-ext') return iosAclTree('extended');
  return iosInterfaceTree(device, mode);
}

function iosTokens(line) {
  const toks = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(line))) toks.push({ t: m[0], at: m.index });
  return toks;
}

function iosMatch(node, word) {
  const w = word.toLowerCase();
  const keys = Object.keys(node.k || {});
  const exact = keys.find((k) => k.toLowerCase() === w);
  return exact ? [exact] : keys.filter((k) => k.toLowerCase().startsWith(w));
}

// 木をたどる。{ node, i(使ったトークン数), error: invalid|ambiguous|incomplete }
function iosWalk(root, toks) {
  let node = root;
  let i = 0;
  while (i < toks.length && node.k) {
    const cands = iosMatch(node, toks[i].t);
    if (cands.length === 1) {
      node = node.k[cands[0]];
      i++;
      continue;
    }
    if (cands.length > 1) return { node, i, error: 'ambiguous' };
    if (node.arg) break;
    return { node, i, error: 'invalid' };
  }
  if (i < toks.length && !node.k && !node.arg) return { node, i, error: 'invalid' };
  if (!node.run) return { node, i, error: 'incomplete' };
  return { node, i };
}

// ---- 実行 ----

async function iosError(c, w) {
  const { device, st } = c;
  if (w.error === 'ambiguous') return iosOut(device, `% Ambiguous command:  "${c.line.trim()}"`);
  if (w.error === 'incomplete') return iosOut(device, '% Incomplete command.');
  // EXECモードで知らない単語 → IOS はホスト名とみなして名前解決しようとする
  if (!iosInConfig(st) && !c.viaDo && w.i === 0) {
    const word = c.toks[0].t;
    if (device.ios.domainLookup) {
      await iosOut(device, `Translating "${word}"...domain server (255.255.255.255)`);
      log(`💡 ${device.name}: IOS は知らないコマンドをホスト名とみなして名前解決を試みます(待たされる)。設定モードで no ip domain-lookup にすると、すぐエラーになります`);
      await printLines(device, [{ text: '% Unknown command or computer name, or unable to find computer address', delay: 2500 }]);
      return null;
    }
    return iosOut(device, '% Unknown command or computer name, or unable to find computer address');
  }
  return iosOut(device, ...iosCaret(c, w.i));
}

// "show run | include xxx" の | 以降(include / exclude / begin / section)
function iosParsePipe(line) {
  const m = line.match(/^(.*?)\s\|\s*(\S+)\s*(.*)$/);
  if (!m) return { line, filter: null };
  const kinds = ['include', 'exclude', 'begin', 'section'];
  const kind = kinds.find((k) => k.startsWith(m[2].toLowerCase()));
  return { line: m[1], filter: kind ? { kind, re: m[3] } : { kind: null } };
}

function iosApplyPipe(lines, filter) {
  let re;
  try {
    re = new RegExp(filter.re, 'i');
  } catch (e) {
    re = { test: (t) => t.toLowerCase().includes(filter.re.toLowerCase()) };
  }
  if (filter.kind === 'include') return lines.filter((t) => re.test(t));
  if (filter.kind === 'exclude') return lines.filter((t) => !re.test(t));
  if (filter.kind === 'begin') {
    const i = lines.findIndex((t) => re.test(t));
    return i < 0 ? [] : lines.slice(i);
  }
  // section: 一致した行と、その下の字下げされた行
  const res = [];
  let inSec = false;
  lines.forEach((t) => {
    if (!/^\s/.test(t)) inSec = re.test(t);
    if (inSec) res.push(t);
  });
  return res;
}

async function iosExecute(device, rawLine, pw) {
  const cs = getConsole(device);
  const { line, filter } = iosParsePipe(rawLine);
  if (filter && (!filter.kind || !filter.re)) {
    await iosOut(device, filter.kind ? '% Incomplete command.' : "% Invalid input detected at '^' marker.  (| の後は include / exclude / begin / section)");
    return;
  }
  const start = cs.lines.length;
  await iosExecuteLine(device, line, pw);
  if (filter) {
    const added = cs.lines.splice(start).map((l) => (typeof l === 'string' ? l : l.text));
    cs.lines.push(...iosApplyPipe(added, filter));
  }
}

async function iosExecuteLine(device, line, pw) {
  const st = iosState(device);
  const toks = iosTokens(line);
  const c = { device, st, cs: getConsole(device), line, pw, toks, base: 0 };
  let w = iosWalk(iosTree(device, st.mode), toks);
  // サブモードでグローバル設定のコマンドを打ったら、グローバル設定モードに出て実行する(IOS と同じ)
  if (w.error === 'invalid' && IOS_SUB_MODES.includes(st.mode)) {
    const g = iosWalk(iosConfigTree(device), toks);
    if (!g.error) {
      st.mode = 'config';
      w = g;
    }
  }
  if (w.error) {
    await iosError(c, w);
    return;
  }
  c.base = w.i;
  c.rest = toks.slice(w.i).map((x) => x.t);
  await w.node.run(c);
}

async function iosHelp(device, text) {
  const st = iosState(device);
  const tree = iosTree(device, st.mode);
  const toks = iosTokens(text);
  const partial = text !== '' && !/\s$/.test(text);
  const walkToks = partial ? toks.slice(0, -1) : toks;
  const w = iosWalk(tree, walkToks);
  if (w.error === 'invalid' || w.error === 'ambiguous') {
    await iosOut(device, '% Unrecognized command');
    return;
  }
  const node = w.node;
  if (w.i < walkToks.length) {
    await iosOut(device, `  ${node.arg || 'WORD'}`, '  <cr>');
    return;
  }
  const keys = Object.keys(node.k || {}).sort();
  if (partial) {
    const prefix = toks[toks.length - 1].t.toLowerCase();
    const hits = keys.filter((k) => k.toLowerCase().startsWith(prefix));
    if (!hits.length && !node.arg) {
      await iosOut(device, '% Unrecognized command');
      return;
    }
    await iosOut(device, hits.length ? hits.join('  ') : `  ${node.arg}`);
    return;
  }
  const lines = keys.map((k) => `  ${padEndW(k, 17)}${node.k[k].h || ''}`);
  if (node.arg) lines.push(`  ${node.arg}`);
  if (node.run && walkToks.length) lines.push('  <cr>');
  await iosOut(device, ...lines);
}

// Tab 補完: 補完後の文字列 / null
function iosComplete(device, text) {
  if (!text || /\s$/.test(text)) return null;
  const st = iosState(device);
  const toks = iosTokens(text);
  const w = iosWalk(iosTree(device, st.mode), toks.slice(0, -1));
  if (w.error === 'invalid' || w.error === 'ambiguous' || w.i < toks.length - 1) return null;
  const last = toks[toks.length - 1];
  const hits = iosMatch(w.node, last.t);
  if (hits.length !== 1) return null;
  return `${text.slice(0, last.at)}${hits[0]} `;
}

// 入力欄で ? を押したとき(Enter を待たずにヘルプを出す)
async function iosHelpKey(device, text) {
  const cs = getConsole(device);
  if (cs.busy) return;
  cs.lines.push({ text: `${iosPrompt(device)}${text}?`, cls: 'c-prompt' });
  cs.busy = true;
  try {
    await iosHelp(device, text);
  } finally {
    cs.busy = false;
    paintConsole(device);
  }
}

// Ctrl+Z: 設定モードから特権EXECへ
function iosCtrlZ(device) {
  const cs = getConsole(device);
  const st = iosState(device);
  if (cs.busy || !iosInConfig(st)) return;
  cs.lines.push({ text: `${iosPrompt(device)}^Z`, cls: 'c-prompt' });
  st.mode = 'priv';
  cs.lines.push('%SYS-5-CONFIG_I: Configured from console by console');
  paintConsole(device);
}

async function runIosCommand(device, raw) {
  const cs = getConsole(device);
  const st = iosState(device);
  if (cs.busy) return;

  // enable のパスワード入力中(入力した文字は表示しない)
  if (st.pending === 'enable') {
    cs.lines.push({ text: 'Password: ', cls: 'c-prompt' });
    if (raw.trim() === device.ios.enableSecret) {
      st.pending = null;
      st.mode = 'priv';
    } else if (++st.tries >= 3) {
      st.pending = null;
      cs.lines.push('% Bad secrets');
      log(`❌ ${device.name}: enable のパスワードが3回違いました`);
    }
    paintConsole(device);
    focusConsole(device);
    return;
  }

  const line = raw.replace(/\s+$/, '');
  const prompt = iosPrompt(device);
  if (line.endsWith('?')) {
    await iosHelpKey(device, line.slice(0, -1));
    setConsoleInput(device, line.slice(0, -1));
    return;
  }
  cs.lines.push({ text: prompt + line, cls: 'c-prompt' });
  if (!line.trim()) {
    paintConsole(device);
    return;
  }
  cs.history.push(line.trim());
  cs.histIdx = cs.history.length;
  cs.busy = true;
  cs.stop = false;
  paintConsole(device);
  const ospfBefore = iosOspfSnapshot(device);
  try {
    await iosExecute(device, line, textWidth(prompt));
    const adj = iosOspfDiff(device, ospfBefore);
    if (adj.length) cs.lines.push(...adj);
  } finally {
    if (cs.lines.length > 600) cs.lines.splice(0, cs.lines.length - 600);
    cs.busy = false;
    cs.stop = false;
    paintConsole(device);
    focusConsole(device);
  }
}

// クイックボタン: 設定モード中の show は do を付けて実行する
function iosQuickCommand(device, cmd) {
  const st = iosState(device);
  if (iosInConfig(st) && /^show /.test(cmd)) return `do ${cmd}`;
  return cmd;
}

// ---- EXEC のコマンド ----

async function iosEnable(c) {
  if (c.st.mode !== 'user') return;
  if (c.device.ios.enableSecret) {
    c.st.pending = 'enable';
    c.st.tries = 0;
    return;
  }
  c.st.mode = 'priv';
}

async function iosDisable(c) {
  c.st.mode = 'user';
}

async function iosLogout(c) {
  c.st.mode = 'user';
  await iosOut(c.device, '', '', `${c.device.name} con0 is now available`, '', '', '', 'Press RETURN to get started.', '');
}

async function iosConfigure(c) {
  c.st.mode = 'config';
  await iosOut(c.device, 'Enter configuration commands, one per line.  End with CNTL/Z.');
}

function iosEnd(c) {
  c.st.mode = 'priv';
  return iosOut(c.device, '%SYS-5-CONFIG_I: Configured from console by console');
}

function iosExit(c) {
  if (c.st.mode === 'config') return iosEnd(c);
  c.st.mode = 'config';
  return Promise.resolve();
}

async function iosDo(c) {
  const toks = c.toks.slice(c.base);
  const w = iosWalk(iosExecTree(c.device, true), toks);
  const sub = { ...c, toks, base: 0, viaDo: true };
  if (w.error) {
    await iosError(sub, w);
    return;
  }
  sub.base = w.i;
  sub.rest = toks.slice(w.i).map((x) => x.t);
  await w.node.run(sub);
}

async function iosWrite(c) {
  c.device.ios.startup = iosRunningConfig(c.device);
  autoSave();
  await printLines(c.device, [{ text: 'Building configuration...' }, { text: '[OK]', delay: 600 }]);
}

async function iosCopyRunStart(c) {
  await iosOut(c.device, 'Destination filename [startup-config]? ');
  await iosWrite(c);
}

function iosParseTarget(c) {
  const target = c.rest[0];
  if (!target) return { error: 'incomplete' };
  if (!window.NetLogic.isValidIp(target)) return { error: 'name', target };
  let count = 5;
  for (let i = 1; i < c.rest.length; i++) {
    const a = c.rest[i].toLowerCase();
    if ('repeat'.startsWith(a) && a.length >= 1) count = Math.min(100, Math.max(1, Number(c.rest[++i]) || 5));
  }
  return { ip: target, count };
}

async function iosNameError(c, target) {
  if (c.device.ios.domainLookup) {
    await iosOut(c.device, `Translating "${target}"...domain server (255.255.255.255)`);
    await printLines(c.device, [{ text: '% Unrecognized host or address, or protocol not running.', delay: 2000 }]);
    log(`💡 ${c.device.name}: このシミュレーターのルーター/スイッチは名前解決できません。IPアドレスで指定してください`);
  } else {
    await iosOut(c.device, '% Unrecognized host or address, or protocol not running.');
  }
}

async function iosPing(c) {
  const { device, cs, st } = c;
  const t = iosParseTarget(c);
  if (t.error === 'incomplete') {
    await iosOut(device, '% Incomplete command.  (例: ping 192.168.1.1)');
    return;
  }
  if (t.error === 'name') {
    await iosNameError(c, t.target);
    return;
  }
  await iosOut(device, 'Type escape sequence to abort.', `Sending ${t.count}, 100-byte ICMP Echos to ${t.ip}, timeout is 2 seconds:`);

  refreshDhcp();
  const r = window.NetLogic.routerPing(state.devices, state.connections, device.id, t.ip);
  log(`📡 ${device.name}# ping ${t.ip}`);
  showPingResult(r);

  // ARP を引く前の1発目は落ちる(IOS でおなじみの .!!!!)
  const nextHop = r.hops && r.hops.length ? r.hops[0].ip : t.ip;
  const firstDrop = r.success && !r.self && !iosArpKnown(device, nextHop);
  if (r.success) st.arp.add(nextHop);

  cs.lines.push('');
  const rtts = [];
  let sent = 0;
  for (let i = 0; i < t.count; i++) {
    const ok = r.success && !(firstDrop && i === 0);
    if (await waitOrStop(cs, ok ? 150 : 700)) break;
    sent++;
    if (ok) rtts.push(r.self ? 1 : 1 + Math.floor(Math.random() * 3));
    // ACL で止められたときは、止めたルーターが unreachable を返すので U(実機と同じ)
    cs.lines[cs.lines.length - 1] += ok ? '!' : r.aclDenied ? 'U' : '.';
    paintConsole(device);
  }
  if (!sent) cs.lines.pop();
  const pct = sent ? Math.floor((rtts.length / sent) * 100) : 0;
  let summary = `Success rate is ${pct} percent (${rtts.length}/${sent})`;
  if (rtts.length) {
    const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length);
    summary += `, round-trip min/avg/max = ${Math.min(...rtts)}/${avg}/${Math.max(...rtts)} ms`;
  }
  await iosOut(device, summary);
  if (r.aclDenied) log('💡 「U」は、途中のルーターが ACL で止めて「到達できません(unreachable)」を返したしるしです');
  if (firstDrop) log(`💡 1発目の「.」は、${nextHop} のMACアドレスをARPで調べている間に1つ目のパケットを捨てたためです(2回目からは !!!!!)`);
}

async function iosTraceroute(c) {
  const { device, cs } = c;
  const t = iosParseTarget(c);
  if (t.error === 'incomplete') {
    await iosOut(device, '% Incomplete command.  (例: traceroute 192.168.1.1)');
    return;
  }
  if (t.error === 'name') {
    await iosNameError(c, t.target);
    return;
  }
  await iosOut(device, 'Type escape sequence to abort.', `Tracing the route to ${t.ip}`, 'VRF info: (vrf in name/id, vrf out name/id)');
  refreshDhcp();
  const r = window.NetLogic.routerPing(state.devices, state.connections, device.id, t.ip);
  log(`🧭 ${device.name}# traceroute ${t.ip}: ${r.hops.map((h) => `${h.name}(${h.ip})`).join(' → ') || '(応答なし)'}`);
  if (!r.success) log(`❌ ${r.message}`);
  animatePing(r.devicePath, r.success);
  const ms = () => `${Math.floor(Math.random() * 3)} msec`;
  let n = 0;
  for (const h of r.hops) {
    n++;
    if (await waitOrStop(cs, 400)) break;
    cs.lines.push(`  ${n} ${h.ip} ${ms()} ${ms()} ${ms()}`);
    paintConsole(device);
  }
  if (!r.success && !cs.stop) {
    for (let k = 0; k < 3; k++) {
      n++;
      if (await waitOrStop(cs, 900)) break;
      cs.lines.push(`  ${n}  *  *  * `);
      paintConsole(device);
    }
    if (!cs.stop) cs.lines.push('  (この先も 30 ホップまで * が続くため省略。Ctrl+Shift+6 で中断するのと同じ)');
  }
  paintConsole(device);
}

function iosArpKnown(device, ip) {
  const st = iosState(device);
  if (st.arp.has(ip)) return true;
  // このルーターをデフォルトゲートウェイにしている PC/サーバーは、ARP でお互いを知っている扱い
  const myIps = window.NetLogic.l3Interfaces(device).map((i) => i.ip);
  return state.devices.some((d) => isHostDevice(d) && d.ports[0].ip === ip && myIps.includes(d.gateway));
}

// ---- show ----

async function showIpIntBrief(c) {
  const { device } = c;
  const N = window.NetLogic;
  const row = (name, ip, method, status, proto) => `${padEndW(name, 23)}${padEndW(ip, 16)}YES ${padEndW(method, 7)}${padEndW(status, 22)}${proto}`;
  const word = (s) => (s === 'admin' ? ['administratively down', 'down'] : s === 'up' ? ['up', 'up'] : ['down', 'down']);
  const lines = [`${padEndW('Interface', 23)}${padEndW('IP-Address', 16)}OK? Method Status                Protocol`];
  device.ports.forEach((p) => {
    const s = iosStatus(device, p);
    const ok = device.type === 'router' && N.isValidIp(p.ip);
    lines.push(row(fullIfName(p.name), ok ? p.ip : 'unassigned', ok ? 'manual' : 'unset', ...word(s)));
    if (device.type === 'router') {
      device.subinterfaces.filter((x) => x.parentPort === p.id)
        .sort((a, b) => N.subifNum(a) - N.subifNum(b))
        .forEach((x) => {
          const sok = N.isValidIp(x.ip);
          const [st, pr] = word(s);
          lines.push(row(`${fullIfName(p.name)}.${N.subifNum(x)}`, sok ? x.ip : 'unassigned', sok ? 'manual' : 'unset', st, Number.isInteger(x.vlan) ? pr : 'down'));
        });
    }
  });
  if (device.type === 'switch') {
    device.svis.forEach((v) => {
      const s = N.sviStatus(state.devices, state.connections, device, v);
      const [st, pr] = s === 'admin' ? ['administratively down', 'down'] : s === 'up' ? ['up', 'up'] : s === 'updown' ? ['up', 'down'] : ['down', 'down'];
      const ok = N.isValidIp(v.ip);
      lines.push(row(`Vlan${v.vlan}`, ok ? v.ip : 'unassigned', ok ? 'manual' : 'unset', st, pr));
    });
  }
  await iosOut(device, ...lines);
}

function classfulOf(ip) {
  const N = window.NetLogic;
  const first = Number(ip.split('.')[0]);
  const len = first < 128 ? 8 : first < 192 ? 16 : 24;
  const mask = len === 8 ? 0xff000000 : len === 16 ? 0xffff0000 : 0xffffff00;
  return { net: N.intToIp((N.ipToInt(ip) & mask) >>> 0), len };
}

async function showIpRoute(c) {
  const { device } = c;
  const N = window.NetLogic;
  const entries = N.routingTable(state.devices, state.connections, device.id);
  const def = entries.find((e) => e.code === 'S*') || entries.find((e) => e.code === 'O*E2');
  const lines = [
    'Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP',
    '       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area',
    '       E1 - OSPF external type 1, E2 - OSPF external type 2',
    '       * - candidate default, U - per-user static route, o - ODR',
    '',
    def ? `Gateway of last resort is ${def.nextHop} to network 0.0.0.0` : 'Gateway of last resort is not set',
    '',
  ];
  const text = (e) => {
    if (e.code === 'C' || e.code === 'L') return `is directly connected, ${fullIfName(e.iface)}`;
    if (e.ad === 110) return `[110/${e.metric}] via ${e.nextHop}, 00:00:${String(10 + (N.ipToInt(e.network) % 50)).padStart(2, '0')}, ${fullIfName(e.iface)}`;
    return `[1/0] via ${e.nextHop}`;
  };
  if (def) lines.push(`${def.code.padEnd(6)}0.0.0.0/0 ${text(def)}`);
  const groups = new Map();
  entries.filter((e) => e !== def).forEach((e) => {
    const cf = classfulOf(e.network);
    const key = cf.net;
    if (!groups.has(key)) groups.set(key, { cf, list: [] });
    groups.get(key).list.push(e);
  });
  [...groups.values()]
    .sort((a, b) => N.ipToInt(a.cf.net) - N.ipToInt(b.cf.net))
    .forEach(({ cf, list }) => {
      list.sort((a, b) => N.ipToInt(a.network) - N.ipToInt(b.network) || N.maskLength(a.mask) - N.maskLength(b.mask));
      const lens = new Set(list.map((e) => N.maskLength(e.mask)));
      if (list.length === 1 && N.maskLength(list[0].mask) === cf.len) {
        const e = list[0];
        lines.push(`${e.code.padEnd(6)}${e.network}/${N.maskLength(e.mask)} ${text(e)}`);
        return;
      }
      if (lens.size === 1) {
        lines.push(`      ${cf.net}/${[...lens][0]} is subnetted, ${list.length} subnets`);
      } else {
        lines.push(`      ${cf.net}/${cf.len} is variably subnetted, ${list.length} subnets, ${lens.size} masks`);
      }
      list.forEach((e) => lines.push(`${e.code.padEnd(9)}${e.network}/${N.maskLength(e.mask)} ${text(e)}`));
    });
  const missing = (device.staticRoutes || []).filter((rt) => [rt.network, rt.mask, rt.nextHop].every(N.isValidIp)
    && !entries.some((e) => e.ad === 1 && e.nextHop === rt.nextHop && e.network === rt.network && e.mask === rt.mask));
  if (missing.length) {
    lines.push('', `※ ip route ${missing[0].network} ${missing[0].mask} ${missing[0].nextHop} などはテーブルに載っていません(ネクストホップが、up しているインターフェースのセグメントにありません)`);
  }
  await iosOut(device, ...lines);
}

async function showArp(c) {
  const { device } = c;
  const all = window.NetLogic.routerArp(state.devices, state.connections, device.id);
  const list = all.filter((x) => x.own || iosArpKnown(device, x.ip));
  const lines = [`Protocol  ${padEndW('Address', 17)}Age (min)  Hardware Addr   Type   Interface`];
  list.forEach((x) => {
    lines.push(`Internet  ${padEndW(x.ip, 17)}${(x.own ? '-' : '0').padStart(9)}   ${padEndW(ciscoMac(x.mac), 16)}ARPA   ${fullIfName(x.ifName)}`);
  });
  if (list.length < all.length) lines.push('', '※ まだ通信していない相手は載りません(このルーターから ping すると増えます)');
  await iosOut(device, ...lines);
}

async function showCdpNeighbors(c) {
  const { device } = c;
  const list = window.NetLogic.cdpNeighbors(state.devices, state.connections, device.id);
  const lines = [
    'Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge',
    '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone',
    '',
    'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID',
  ];
  list.forEach((n) => {
    const cap = n.type === 'router' ? 'R' : 'S I';
    const plat = n.type === 'router' ? 'ISR4331' : 'WS-C2960';
    lines.push(`${padEndW(n.name, 17)}${padEndW(cdpIfName(n.localPort), 18)}${padEndW('150', 11)}${cap.padStart(10)}   ${padEndW(plat, 10)}${cdpIfName(n.peerPort)}`);
  });
  lines.push('', `Total cdp entries displayed : ${list.length}`);
  await iosOut(device, ...lines);
}

async function showVersion(c) {
  const { device } = c;
  const router = device.type === 'router';
  const min = Math.max(1, Math.round(performance.now() / 60000));
  await iosOut(
    device,
    'Cisco IOS Software (NetSim シミュレーション), Version 15.2',
    '',
    `${device.name} uptime is ${Math.floor(min / 60)} hours, ${min % 60} minutes`,
    `cisco ${router ? 'ISR4331' : 'WS-C2960-8TC'} (シミュレーション)`,
    `${device.ports.length} ${router ? 'Gigabit Ethernet' : 'FastEthernet'} interfaces`,
    'Configuration register is 0x2102',
  );
}

async function showHistory(c) {
  await iosOut(c.device, ...c.cs.history.slice(-10).map((h) => `  ${h}`));
}

async function showInterfaces(c) {
  const { device } = c;
  const N = window.NetLogic;
  let ports = device.ports;
  let sub = null;
  const vlanNo = device.type === 'switch' && c.rest.length ? parseSviToken(c.rest.join('')) : null;
  if (vlanNo) {
    const v = device.svis.find((x) => x.vlan === vlanNo);
    if (!v) {
      await iosOut(device, `% Vlan${vlanNo} はありません(interface vlan ${vlanNo} で作ります)`);
      return;
    }
    const s = N.sviStatus(state.devices, state.connections, device, v);
    const head = s === 'admin' ? 'is administratively down, line protocol is down'
      : s === 'up' ? 'is up, line protocol is up' : s === 'updown' ? 'is up, line protocol is down' : 'is down, line protocol is down';
    const mac = ciscoMac(N.ifaceMac(device.id, `vlan${vlanNo}`));
    const lines = [`Vlan${vlanNo} ${head}`, `  Hardware is EtherSVI, address is ${mac} (bia ${mac})`];
    if (v.description) lines.push(`  Description: ${v.description}`);
    if (N.isValidIp(v.ip) && N.isValidIp(v.mask)) lines.push(`  Internet address is ${v.ip}/${N.maskLength(v.mask)}`);
    lines.push('  MTU 1500 bytes, BW 1000000 Kbit/sec, DLY 10 usec,');
    await iosOut(device, ...lines);
    return;
  }
  if (c.rest.length) {
    const r = parseIfToken(device, c.rest.join(''));
    if (!r || (r.sub != null && device.type !== 'router')) {
      await iosBad(c, 0);
      return;
    }
    ports = [r.port];
    if (r.sub != null) {
      sub = device.subinterfaces.find((x) => x.parentPort === r.port.id && N.subifNum(x) === r.sub);
      if (!sub) {
        await iosOut(device, `% ${fullIfName(r.port.name)}.${r.sub} はありません`);
        return;
      }
    }
  }
  const lines = [];
  ports.forEach((p) => {
    const s = iosStatus(device, p);
    const name = sub ? `${fullIfName(p.name)}.${N.subifNum(sub)}` : fullIfName(p.name);
    const head = s === 'admin' ? 'is administratively down, line protocol is down (disabled)'
      : s === 'up' ? 'is up, line protocol is up (connected)' : 'is down, line protocol is down (notconnect)';
    const mac = ciscoMac(N.ifaceMac(device.id, p.id));
    lines.push(`${name} ${head}`);
    lines.push(`  Hardware is ${device.type === 'router' ? 'CN Gigabit Ethernet' : 'Fast Ethernet'}, address is ${mac} (bia ${mac})`);
    if (p.description && !sub) lines.push(`  Description: ${p.description}`);
    const ip = sub ? sub.ip : p.ip;
    const mask = sub ? sub.mask : p.mask;
    if (device.type === 'router' && N.isValidIp(ip) && N.isValidIp(mask)) lines.push(`  Internet address is ${ip}/${N.maskLength(mask)}`);
    lines.push(`  MTU 1500 bytes, BW ${device.type === 'router' ? '1000000' : '100000'} Kbit/sec, DLY 10 usec,`);
    if (sub) lines.push(`  Encapsulation 802.1Q Virtual LAN, Vlan ID  ${Number.isInteger(sub.vlan) ? sub.vlan : '(未設定)'}.`);
    else lines.push('  Encapsulation ARPA, loopback not set');
    if (!sub) lines.push(s === 'up' ? `  Full-duplex, ${device.type === 'router' ? '1000Mb/s' : '100Mb/s'}, media type is RJ45` : '  Auto-duplex, Auto-speed, media type is RJ45');
  });
  await iosOut(device, ...lines);
}

async function showIfTrunk(c) {
  const { device } = c;
  const trunks = device.ports.filter((p) => p.mode === 'trunk' && iosStatus(device, p) === 'up');
  if (!trunks.length) {
    await iosOut(device, '', '(trunking 中のポートはありません。switchport mode trunk にして、ケーブルの相手も up になっている必要があります)');
    return;
  }
  const existing = device.vlans.map((v) => v.id);
  const active = (p) => vlanSetText(new Set([...vlanSetOf(p.allowedVlans)].filter((v) => existing.includes(v))));
  const lines = ['', `${'Port'.padEnd(12)}${'Mode'.padEnd(17)}${'Encapsulation'.padEnd(15)}${'Status'.padEnd(14)}Native vlan`];
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${'on'.padEnd(17)}${'802.1q'.padEnd(15)}${'trunking'.padEnd(14)}${p.nativeVlan}`));
  lines.push('', `${'Port'.padEnd(12)}Vlans allowed on trunk`);
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${p.allowedVlans === 'all' ? '1-4094' : p.allowedVlans}`));
  lines.push('', `${'Port'.padEnd(12)}Vlans allowed and active in management domain`);
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${active(p)}`));
  lines.push('', `${'Port'.padEnd(12)}Vlans in spanning tree forwarding state and not pruned`);
  trunks.forEach((p) => lines.push(`${p.name.padEnd(12)}${active(p)}`));
  await iosOut(device, ...lines);
}

async function showIfStatus(c) {
  const { device } = c;
  const lines = ['', `${'Port'.padEnd(10)}${'Name'.padEnd(19)}${'Status'.padEnd(13)}${'Vlan'.padEnd(11)}Duplex  Speed Type`];
  device.ports.forEach((p) => {
    const s = iosStatus(device, p);
    const st = s === 'admin' ? 'disabled' : s === 'up' ? 'connected' : 'notconnect';
    const vlan = p.mode === 'trunk' ? 'trunk' : String(p.accessVlan);
    const dup = s === 'up' ? 'a-full  a-100' : '  auto   auto';
    lines.push(`${p.name.padEnd(10)}${padEndW((p.description || '').slice(0, 18), 19)}${st.padEnd(13)}${vlan.padEnd(11)}${dup} 10/100BaseTX`);
  });
  await iosOut(device, ...lines);
}

async function showVlanBrief(c) {
  const { device } = c;
  const lines = [
    '',
    'VLAN Name                             Status    Ports',
    '---- -------------------------------- --------- -------------------------------',
  ];
  device.vlans.slice().sort((a, b) => a.id - b.id).forEach((v) => {
    const ports = device.ports.filter((p) => p.mode === 'access' && p.accessVlan === v.id).map((p) => p.name);
    const chunks = [];
    for (let i = 0; i < ports.length; i += 4) chunks.push(ports.slice(i, i + 4).join(', '));
    lines.push(`${String(v.id).padEnd(5)}${padEndW(v.name, 33)}${'active'.padEnd(10)}${chunks[0] || ''}`);
    chunks.slice(1).forEach((ch) => lines.push(`${' '.repeat(48)}${ch}`));
  });
  [[1002, 'fddi-default'], [1003, 'token-ring-default'], [1004, 'fddinet-default'], [1005, 'trnet-default']]
    .forEach(([id, name]) => lines.push(`${String(id).padEnd(5)}${name.padEnd(33)}act/unsup`));
  const orphan = device.ports.filter((p) => p.mode === 'access' && !device.vlans.some((v) => v.id === p.accessVlan));
  if (orphan.length) lines.push('', `※ ${orphan.map((p) => `${p.name}(VLAN ${p.accessVlan})`).join(', ')} は所属VLANが無いため一覧に出ません(inactive。通信できません)`);
  const trunks = device.ports.filter((p) => p.mode === 'trunk').map((p) => p.name);
  if (trunks.length) lines.push('', `※ トランクポート(${trunks.join(', ')})はこの一覧に出ません(show interfaces trunk で確認)`);
  await iosOut(device, ...lines);
}

async function showMacTable(c) {
  const { device } = c;
  const rows = window.NetLogic.macTable(state.devices, state.connections, device.id);
  const lines = [
    '          Mac Address Table',
    '-------------------------------------------',
    '',
    'Vlan    Mac Address       Type        Ports',
    '----    -----------       --------    -----',
  ];
  rows.forEach((r) => lines.push(`${String(r.vlan).padStart(4)}    ${ciscoMac(r.mac).padEnd(18)}${'DYNAMIC'.padEnd(12)}${r.portName}`));
  lines.push(`Total Mac Addresses for this criterion: ${rows.length}`);
  if (rows.length) lines.push('', '※ シミュレーションのため、L2でつながっている機器はすべて学習済みとして表示しています');
  await iosOut(device, ...lines);
}

async function showMonitor(c) {
  const { device } = c;
  const m = ensureMirror(device);
  const name = (id) => (iosPortById(device, id) || {}).name;
  if (!m.destinationPort && !m.sourcePorts.length) {
    await iosOut(device, '(SPANセッションは設定されていません)');
    return;
  }
  await iosOut(
    device,
    'Session 1',
    '---------',
    'Type                   : Local Session',
    'Source Ports           :',
    `    Both               : ${m.sourcePorts.map(name).filter(Boolean).join(',') || 'None'}`,
    `Destination Ports      : ${name(m.destinationPort) || 'None'}`,
    '    Encapsulation      : Native',
    '          Ingress      : Disabled',
  );
}

function iosRunningConfig(device) {
  const N = window.NetLogic;
  const L = ['!', 'version 15.2', 'no service timestamps log datetime msec', 'no service timestamps debug datetime msec', 'no service password-encryption', '!', `hostname ${device.name}`, '!'];
  if (device.ios.enableSecret) L.push(`enable secret 5 ${fakeMd5Crypt(device.ios.enableSecret)}`, '!');
  if (!device.ios.domainLookup) L.push('no ip domain-lookup', '!');
  if (device.type === 'router') {
    device.ports.forEach((p) => {
      L.push(`interface ${fullIfName(p.name)}`);
      if (p.description) L.push(` description ${p.description}`);
      L.push(N.isValidIp(p.ip) && N.isValidIp(p.mask) ? ` ip address ${p.ip} ${p.mask}` : ' no ip address');
      L.push(...iosIfAclNatLines(p));
      if (p.shutdown) L.push(' shutdown');
      L.push(' duplex auto', ' speed auto', '!');
      device.subinterfaces.filter((s) => s.parentPort === p.id)
        .sort((a, b) => N.subifNum(a) - N.subifNum(b))
        .forEach((s) => {
          L.push(`interface ${fullIfName(p.name)}.${N.subifNum(s)}`);
          if (Number.isInteger(s.vlan)) L.push(` encapsulation dot1Q ${s.vlan}`);
          L.push(N.isValidIp(s.ip) && N.isValidIp(s.mask) ? ` ip address ${s.ip} ${s.mask}` : ' no ip address');
          L.push(...iosIfAclNatLines(s));
          L.push('!');
        });
    });
    const o = device.ospf;
    if (o) {
      L.push(`router ospf ${o.pid}`);
      if (N.isValidIp(o.routerId)) L.push(` router-id ${o.routerId}`);
      L.push(' log-adjacency-changes');
      (o.passive || []).forEach((n) => L.push(` passive-interface ${fullIfName(n)}`));
      (o.networks || []).forEach((n) => L.push(` network ${n.network} ${n.wildcard} area ${n.area}`));
      if (o.defaultOriginate) L.push(' default-information originate');
      L.push('!');
    }
    L.push(...iosNatConfigLines(device));
    L.push('ip classless');
    (device.staticRoutes || []).filter((r) => [r.network, r.mask, r.nextHop].every(N.isValidIp))
      .forEach((r) => L.push(`ip route ${r.network} ${r.mask} ${r.nextHop}`));
    L.push('!');
    L.push(...iosAclConfigLines(device));
  } else {
    device.ports.forEach((p) => {
      L.push(`interface ${fullIfName(p.name)}`);
      if (p.description) L.push(` description ${p.description}`);
      if (p.mode === 'trunk') {
        if (p.nativeVlan !== 1) L.push(` switchport trunk native vlan ${p.nativeVlan}`);
        if (p.allowedVlans !== 'all') L.push(` switchport trunk allowed vlan ${p.allowedVlans}`);
        L.push(' switchport mode trunk');
      } else if (p.accessVlan !== 1) {
        L.push(` switchport access vlan ${p.accessVlan}`, ' switchport mode access');
      }
      if (p.shutdown) L.push(' shutdown');
      L.push('!');
    });
    device.svis.forEach((v) => {
      L.push(`interface Vlan${v.vlan}`);
      if (v.description) L.push(` description ${v.description}`);
      L.push(N.isValidIp(v.ip) && N.isValidIp(v.mask) ? ` ip address ${v.ip} ${v.mask}` : ' no ip address');
      if (v.shutdown) L.push(' shutdown');
      L.push('!');
    });
    if (N.isValidIp(device.ios.defaultGateway)) L.push(`ip default-gateway ${device.ios.defaultGateway}`, '!');
    const m = ensureMirror(device);
    const name = (id) => (iosPortById(device, id) || {}).name;
    if (m.sourcePorts.length) L.push(`monitor session 1 source interface ${m.sourcePorts.map(name).filter(Boolean).join(' , ')}`);
    if (m.destinationPort) L.push(`monitor session 1 destination interface ${name(m.destinationPort)}`);
    if (m.sourcePorts.length || m.destinationPort) L.push('!');
  }
  L.push('line con 0', '!', 'line vty 0 4', ' login', '!', 'end');
  return L;
}

function configBytes(lines) {
  return lines.join('\n').length;
}

async function showRunningConfig(c) {
  const cfg = iosRunningConfig(c.device);
  await iosOut(c.device, 'Building configuration...', '', `Current configuration : ${configBytes(cfg)} bytes`, ...cfg);
}

async function showStartupConfig(c) {
  const cfg = c.device.ios.startup;
  if (!cfg) {
    await iosOut(c.device, 'startup-config is not present', '(copy running-config startup-config か write memory で保存します)');
    return;
  }
  await iosOut(c.device, `Using ${configBytes(cfg)} out of 262136 bytes`, ...cfg);
}

// ---- グローバル設定 ----

async function cfgHostname(c) {
  const name = c.rest[0];
  if (!name) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  if (c.rest.length > 1) {
    await iosBad(c, 1);
    return;
  }
  if (!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(name)) {
    await iosOut(c.device, '% Hostname contains one or more illegal characters.', '(英字で始まり、英数字とハイフンのみ。例: R1, SW-Floor2)');
    return;
  }
  c.device.name = name;
  iosApplied();
}

async function cfgInterface(c) {
  const { device, st } = c;
  if (!c.rest.length) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  const vlanNo = device.type === 'switch' ? parseSviToken(c.rest.join('')) : null;
  if (vlanNo) {
    let v = device.svis.find((x) => x.vlan === vlanNo);
    if (!v) {
      v = { vlan: vlanNo, ip: '', mask: '', shutdown: false };
      device.svis.push(v);
      device.svis.sort((a, b) => a.vlan - b.vlan);
      iosApplied();
    }
    st.mode = 'svi';
    st.sviVlan = vlanNo;
    st.ports = [];
    return;
  }
  const r = parseIfToken(device, c.rest.join(''));
  if (!r || (r.sub != null && device.type !== 'router')) {
    await iosBad(c, 0);
    return;
  }
  if (r.sub != null) {
    if (r.sub < 1 || r.sub > 4294967295) {
      await iosBad(c, 0);
      return;
    }
    const N = window.NetLogic;
    let s = device.subinterfaces.find((x) => x.parentPort === r.port.id && N.subifNum(x) === r.sub);
    if (!s) {
      s = { id: `sub${idCounter++}`, parentPort: r.port.id, num: r.sub, vlan: null, ip: '', mask: '' };
      device.subinterfaces.push(s);
      iosApplied();
    }
    st.mode = 'subif';
    st.subId = s.id;
    st.ports = [r.port.id];
    return;
  }
  st.mode = 'if';
  st.ports = [r.port.id];
}

async function cfgIfRange(c) {
  const ports = parseIfRange(c.device, c.rest.join(' '));
  if (!ports) {
    await iosBad(c, 0);
    return;
  }
  c.st.mode = 'range';
  c.st.ports = ports.map((p) => p.id);
}

async function cfgNoInterface(c) {
  const vlanNo = c.device.type === 'switch' ? parseSviToken(c.rest.join('')) : null;
  if (vlanNo) {
    if (vlanNo === 1) {
      Object.assign(c.device.svis.find((x) => x.vlan === 1), { ip: '', mask: '', shutdown: true });
    } else {
      c.device.svis = c.device.svis.filter((x) => x.vlan !== vlanNo);
    }
    iosApplied();
    return;
  }
  const r = parseIfToken(c.device, c.rest.join(''));
  if (!r) {
    await iosBad(c, 0);
    return;
  }
  if (r.sub == null) {
    await iosOut(c.device, '% Removal of physical interfaces is not permitted');
    return;
  }
  const N = window.NetLogic;
  const before = c.device.subinterfaces.length;
  c.device.subinterfaces = c.device.subinterfaces.filter((x) => !(x.parentPort === r.port.id && N.subifNum(x) === r.sub));
  if (before !== c.device.subinterfaces.length) iosApplied();
}

async function cfgDomainLookup(c, on) {
  c.device.ios.domainLookup = on;
  autoSave();
}

async function cfgEnableSecret(c) {
  let words = c.rest;
  if (words.length > 1 && (words[0] === '0' || words[0] === '5')) words = words.slice(1);
  if (!words.length) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  c.device.ios.enableSecret = words.join(' ');
  autoSave();
}

async function cfgNoEnableSecret(c) {
  c.device.ios.enableSecret = '';
  autoSave();
}

async function cfgIpRoute(c) {
  const N = window.NetLogic;
  const [net, mask, nh] = c.rest;
  if (!net || !mask || !nh) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  if (!N.isValidIp(net)) return iosBad(c, 0);
  if (!validMask(mask)) return iosBad(c, 1);
  if (!N.isValidIp(nh)) {
    if (parseIfToken(c.device, nh)) {
      await iosOut(c.device, '※ 出口インターフェースでの指定はこのシミュレーターでは未対応です。ネクストホップのIPアドレスで指定してください');
      return;
    }
    await iosBad(c, 2);
    return;
  }
  if (((N.ipToInt(net) & N.ipToInt(mask)) >>> 0) !== N.ipToInt(net)) {
    await iosOut(c.device, '%Inconsistent address and mask');
    return;
  }
  const routes = c.device.staticRoutes;
  if (!routes.some((r) => r.network === net && r.mask === mask && r.nextHop === nh)) {
    routes.push({ network: net, mask, nextHop: nh });
    iosApplied();
  }
}

async function cfgNoIpRoute(c) {
  const [net, mask, nh] = c.rest;
  if (!net || !mask) {
    await iosOut(c.device, '% Incomplete command.');
    return;
  }
  const before = c.device.staticRoutes.length;
  c.device.staticRoutes = c.device.staticRoutes.filter((r) => !(r.network === net && r.mask === mask && (!nh || r.nextHop === nh)));
  if (before === c.device.staticRoutes.length) {
    await iosOut(c.device, '%No matching route to delete');
    return;
  }
  iosApplied();
}

async function cfgVlan(c) {
  const { device, st } = c;
  const set = window.NetLogic.parseVlanList(c.rest.join(''));
  if (!c.rest.length) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (set === null || set === 'all') {
    await iosBad(c, 0);
    return;
  }
  const ids = [...set].sort((a, b) => a - b);
  if (ids.some((v) => v >= 1002 && v <= 1005)) {
    await iosOut(device, '%Default VLAN 1002-1005 may not be modified.');
    return;
  }
  ids.forEach((id) => {
    if (!device.vlans.some((v) => v.id === id)) device.vlans.push({ id, name: `VLAN${String(id).padStart(4, '0')}` });
  });
  st.mode = 'vlan';
  st.vlans = ids;
  iosApplied();
}

async function cfgNoVlan(c) {
  const { device } = c;
  const set = window.NetLogic.parseVlanList(c.rest.join(''));
  if (!c.rest.length || set === null || set === 'all') {
    await iosBad(c, 0);
    return;
  }
  if (set.has(1)) {
    await iosOut(device, '%Default VLAN 1 may not be deleted.');
    return;
  }
  device.vlans = device.vlans.filter((v) => !set.has(v.id));
  const orphan = device.ports.filter((p) => p.mode === 'access' && set.has(p.accessVlan));
  iosApplied();
  if (orphan.length) {
    await iosOut(device, `※ ${orphan.map((p) => p.name).join(', ')} は所属VLANが無くなったため通信できなくなりました(inactive)`);
  }
}

async function cfgMonitor(c) {
  const { device } = c;
  const kw = (tok, word) => Boolean(tok) && word.startsWith(tok.toLowerCase());
  const [num, dir, ifKw, ...rest] = c.rest;
  if (!num || !dir) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (num !== '1') {
    await iosOut(device, '※ このシミュレーターは monitor session 1 だけ対応しています');
    return;
  }
  const isSrc = kw(dir, 'source');
  const isDst = kw(dir, 'destination');
  if (!isSrc && !isDst) return iosBad(c, 1);
  if (!kw(ifKw, 'interface')) return ifKw ? iosBad(c, 2) : iosOut(device, '% Incomplete command.');
  const words = rest.slice();
  let note = '';
  if (words.length && /^(both|rx|tx)$/i.test(words[words.length - 1])) {
    const d = words.pop().toLowerCase();
    if (d !== 'both') note = `※ 方向(${d})はシミュレーターでは both として扱います`;
  }
  const ports = parseIfRange(device, words.join(' '));
  if (!ports) {
    if (!words.length) return iosOut(device, '% Incomplete command.');
    return iosBad(c, 3);
  }
  const m = ensureMirror(device);
  if (isDst) {
    if (ports.length !== 1) return iosBad(c, 3);
    if (m.sourcePorts.includes(ports[0].id)) {
      await iosOut(device, `% Interface(s) ${ports[0].name} already configured as source`);
      return;
    }
    m.destinationPort = ports[0].id;
  } else {
    if (ports.some((p) => p.id === m.destinationPort)) {
      await iosOut(device, `% Interface(s) ${ports.map((p) => p.name).join(',')} already configured as destination`);
      return;
    }
    ports.forEach((p) => {
      if (!m.sourcePorts.includes(p.id)) m.sourcePorts.push(p.id);
    });
  }
  iosApplied();
  if (note) await iosOut(device, note);
}

async function cfgNoMonitor(c) {
  const m = ensureMirror(c.device);
  m.destinationPort = null;
  m.sourcePorts = [];
  iosApplied();
}

// ---- インターフェース設定 ----

async function ifNoop() {}

async function ifDescription(c) {
  if (c.st.mode === 'svi') iosCurSvi(c).description = c.rest.join(' ');
  iosCurPorts(c).forEach((p) => {
    p.description = c.rest.join(' ');
  });
  iosApplied();
}

async function ifNoDescription(c) {
  if (c.st.mode === 'svi') iosCurSvi(c).description = '';
  iosCurPorts(c).forEach((p) => {
    p.description = '';
  });
  iosApplied();
}

async function ifShutdown(c, down) {
  const { device } = c;
  if (c.st.mode === 'subif') {
    await iosOut(device, '※ サブインターフェースの shutdown は未対応です(親のインターフェースで shutdown してください)');
    return;
  }
  if (c.st.mode === 'svi') {
    const v = iosCurSvi(c);
    const was = v.shutdown;
    v.shutdown = down;
    iosApplied();
    const name = `Vlan${v.vlan}`;
    if (down && !was) await iosOut(device, '', `%LINK-5-CHANGED: Interface ${name}, changed state to administratively down`);
    if (!down && was) {
      const st = window.NetLogic.sviStatus(state.devices, state.connections, device, v);
      const lines = ['', `%LINK-5-CHANGED: Interface ${name}, changed state to up`];
      if (st === 'up') lines.push(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${name}, changed state to up`);
      await iosOut(device, ...lines);
      if (st !== 'up') log(`💡 ${device.name} ${name}: VLAN ${v.vlan} ${st === 'down' ? 'が作られていない' : 'に up しているポートが無い'}ため、line protocol は down のままです`);
    }
    return;
  }
  const msgs = [];
  iosCurPorts(c).forEach((p) => {
    const before = iosStatus(device, p);
    p.shutdown = down;
    const after = iosStatus(device, p);
    const full = fullIfName(p.name);
    if (down && before !== 'admin') {
      msgs.push(`%LINK-5-CHANGED: Interface ${full}, changed state to administratively down`);
      if (before === 'up') msgs.push(`%LINEPROTO-5-UPDOWN: Line protocol on Interface ${full}, changed state to down`);
    }
    if (!down && before === 'admin') {
      if (after === 'up') {
        msgs.push(`%LINK-5-CHANGED: Interface ${full}, changed state to up`, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${full}, changed state to up`);
      } else {
        msgs.push(`%LINK-3-UPDOWN: Interface ${full}, changed state to down`);
      }
    }
  });
  iosApplied();
  if (msgs.length) await iosOut(device, '', ...msgs);
}

async function ifIpAddress(c) {
  const { device, st } = c;
  const N = window.NetLogic;
  const [ip, mask] = c.rest;
  if (!ip || !mask) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (!N.isValidIp(ip)) return iosBad(c, 0);
  if (!validMask(mask) || mask === '0.0.0.0') return iosBad(c, 1);
  if (c.rest.length > 2 && c.rest[2].toLowerCase() !== 'secondary') return iosBad(c, 2);
  const len = N.maskLength(mask);
  const host = (N.ipToInt(ip) & (~N.ipToInt(mask) >>> 0)) >>> 0;
  if (len < 31 && (host === 0 || host === (~N.ipToInt(mask) >>> 0))) {
    await iosOut(device, `Bad mask /${len} for address ${ip}`);
    return;
  }
  if (st.mode === 'svi') {
    const v = iosCurSvi(c);
    const clash = device.svis.find((x) => x !== v && N.isValidIp(x.ip) && N.isValidIp(x.mask) && (N.sameSubnet(x.ip, x.mask, ip) || N.sameSubnet(ip, mask, x.ip)));
    if (clash) {
      await iosOut(device, `% ${N.intToIp((N.ipToInt(ip) & N.ipToInt(mask)) >>> 0)} overlaps with Vlan${clash.vlan}`);
      return;
    }
    v.ip = ip;
    v.mask = mask;
    iosApplied();
    if (v.shutdown) log(`💡 ${device.name} Vlan${v.vlan} は shutdown 中です。no shutdown で使えるようになります(Vlan1 は最初 shutdown)`);
    return;
  }
  const sub = st.mode === 'subif' ? iosCurSub(c) : null;
  if (st.mode === 'subif' && !(sub && Number.isInteger(sub.vlan))) {
    await iosOut(
      device,
      '',
      '% Configuring IP routing on a LAN subinterface is only allowed if that',
      'subinterface is already configured as part of an IEEE 802.10, IEEE 802.1Q,',
      'or ISL vLAN.',
      '',
      '(先に encapsulation dot1Q <VLAN番号> を設定します)',
    );
    return;
  }
  const port = iosCurPorts(c)[0];
  // 同じルーターの他のインターフェースとセグメントが重なっていないか
  const others = [];
  device.ports.forEach((p) => {
    if (p !== port || sub) others.push({ ip: p.ip, mask: p.mask, name: fullIfName(p.name) });
  });
  device.subinterfaces.forEach((s) => {
    if (s !== sub) others.push({ ip: s.ip, mask: s.mask, name: `${fullIfName(iosPortById(device, s.parentPort).name)}.${N.subifNum(s)}` });
  });
  const clash = others.find((o) => N.isValidIp(o.ip) && N.isValidIp(o.mask) && (N.sameSubnet(o.ip, o.mask, ip) || N.sameSubnet(ip, mask, o.ip)));
  if (clash) {
    const netAddr = N.intToIp((N.ipToInt(ip) & N.ipToInt(mask)) >>> 0);
    await iosOut(device, `% ${netAddr} overlaps with ${clash.name}`);
    return;
  }
  if (sub) {
    sub.ip = ip;
    sub.mask = mask;
  } else {
    port.ip = ip;
    port.mask = mask;
  }
  iosApplied();
  if (!sub && port.shutdown) log(`💡 ${device.name} ${port.name} は shutdown 中です。no shutdown で使えるようになります`);
}

async function ifNoIpAddress(c) {
  const sub = c.st.mode === 'subif' ? iosCurSub(c) : null;
  const target = c.st.mode === 'svi' ? iosCurSvi(c) : sub || iosCurPorts(c)[0];
  target.ip = '';
  target.mask = '';
  iosApplied();
}

async function ifEncapsulation(c) {
  const { device } = c;
  const N = window.NetLogic;
  const v = Number(c.rest[0]);
  if (!c.rest.length) {
    await iosOut(device, '% Incomplete command.');
    return;
  }
  if (!Number.isInteger(v) || v < 1 || v > 4094) return iosBad(c, 0);
  const sub = iosCurSub(c);
  const dup = device.subinterfaces.find((s) => s !== sub && s.parentPort === sub.parentPort && s.vlan === v);
  if (dup) {
    const parent = iosPortById(device, sub.parentPort);
    await iosOut(
      device,
      '',
      `Configuration of multiple subinterfaces of the same main interface with the same VID (${v}) is not permitted.`,
      `This VID is already configured on ${fullIfName(parent.name)}.${N.subifNum(dup)}.`,
    );
    return;
  }
  if (!Number.isInteger(sub.num)) sub.num = N.subifNum(sub); // 名前(.10 など)は変えない
  sub.vlan = v;
  iosApplied();
}

// ---- switchport ----

async function spUnsupported(c) {
  await iosOut(c.device, '※ このシミュレーターは switchport mode access / trunk のみ対応しています');
}

async function spMode(c, mode) {
  iosCurPorts(c).forEach((p) => {
    p.mode = mode;
  });
  iosApplied();
}

function iosVlanArg(c, k) {
  const v = Number(c.rest[k]);
  return Number.isInteger(v) && v >= 1 && v <= 4094 ? v : null;
}

async function spAccessVlan(c) {
  const { device } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const v = iosVlanArg(c, 0);
  if (v === null) return iosBad(c, 0);
  if (!device.vlans.some((x) => x.id === v)) {
    device.vlans.push({ id: v, name: `VLAN${String(v).padStart(4, '0')}` });
    await iosOut(device, '% Access VLAN does not exist. Creating vlan ' + v);
  }
  iosCurPorts(c).forEach((p) => {
    p.accessVlan = v;
  });
  iosApplied();
  const trunks = iosCurPorts(c).filter((p) => p.mode === 'trunk');
  if (trunks.length) log(`💡 ${trunks.map((p) => p.name).join(', ')} は trunk モードのため、access vlan は switchport mode access にするまで効きません`);
}

async function spNoAccessVlan(c) {
  iosCurPorts(c).forEach((p) => {
    p.accessVlan = 1;
  });
  iosApplied();
}

async function spAllowed(c) {
  const { device } = c;
  const N = window.NetLogic;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const op = c.rest[0].toLowerCase();
  const ports = iosCurPorts(c);
  if (op === 'all' || op === 'none') {
    ports.forEach((p) => {
      p.allowedVlans = op;
    });
    iosApplied();
    return;
  }
  const isOp = ['add', 'remove', 'except'].includes(op);
  const listText = (isOp ? c.rest.slice(1) : c.rest).join('');
  const list = N.parseVlanList(listText);
  if (!listText || list === null || list === 'all') return iosBad(c, isOp ? 1 : 0);
  ports.forEach((p) => {
    let set;
    if (op === 'add') set = p.allowedVlans === 'all' ? 'all' : new Set([...vlanSetOf(p.allowedVlans), ...list]);
    else if (op === 'remove') set = new Set([...vlanSetOf(p.allowedVlans)].filter((v) => !list.has(v)));
    else if (op === 'except') set = new Set([...vlanSetOf('all')].filter((v) => !list.has(v)));
    else set = list;
    p.allowedVlans = vlanSetText(set);
  });
  iosApplied();
}

async function spNoAllowed(c) {
  iosCurPorts(c).forEach((p) => {
    p.allowedVlans = 'all';
  });
  iosApplied();
}

async function spNative(c) {
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  const v = iosVlanArg(c, 0);
  if (v === null) return iosBad(c, 0);
  iosCurPorts(c).forEach((p) => {
    p.nativeVlan = v;
  });
  iosApplied();
}

async function spNoNative(c) {
  iosCurPorts(c).forEach((p) => {
    p.nativeVlan = 1;
  });
  iosApplied();
}

// ---- VLAN モード ----

async function vlanName(c) {
  const { device, st } = c;
  const name = c.rest[0];
  if (!name) return iosOut(device, '% Incomplete command.');
  if (name.length > 32) return iosBad(c, 0);
  if (st.vlans.includes(1)) {
    await iosOut(device, '%Default VLAN 1 may not have its name changed.');
    return;
  }
  device.vlans.filter((v) => st.vlans.includes(v.id)).forEach((v) => {
    v.name = name;
  });
  iosApplied();
}

async function vlanNoName(c) {
  c.device.vlans.filter((v) => c.st.vlans.includes(v.id) && v.id !== 1).forEach((v) => {
    v.name = `VLAN${String(v.id).padStart(4, '0')}`;
  });
  iosApplied();
}

// ---- スイッチの管理IP ----

async function cfgDefaultGateway(c) {
  const ip = c.rest[0];
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  c.device.ios.defaultGateway = ip;
  iosApplied();
}

async function cfgNoDefaultGateway(c) {
  c.device.ios.defaultGateway = '';
  iosApplied();
}

// ---- OSPF ----

async function cfgRouterOspf(c) {
  const { device, st } = c;
  if (!c.rest.length) return iosOut(device, '% Incomplete command.');
  const pid = Number(c.rest[0]);
  if (!Number.isInteger(pid) || pid < 1 || pid > 65535) return iosBad(c, 0);
  if (!device.ospf) {
    device.ospf = { pid, routerId: '', networks: [], passive: [], defaultOriginate: false };
    iosApplied();
  } else if (device.ospf.pid !== pid) {
    await iosOut(device, `※ このシミュレーターは OSPF プロセスを1つだけ扱います。既存の router ospf ${device.ospf.pid} を設定します`);
  }
  st.mode = 'router';
}

async function cfgNoRouterOspf(c) {
  const pid = Number(c.rest[0]);
  if (!c.device.ospf) return;
  if (c.rest.length && pid !== c.device.ospf.pid) return;
  delete c.device.ospf;
  iosApplied();
}

function iosOspf(c) {
  return c.device.ospf;
}

async function ospfNetwork(c) {
  const N = window.NetLogic;
  const [addr, wc, areaKw, area] = c.rest;
  if (!addr || !wc || !areaKw || !area) {
    await iosOut(c.device, '% Incomplete command.  (例: network 192.168.1.0 0.0.0.255 area 0)');
    return;
  }
  if (!N.isValidIp(addr)) return iosBad(c, 0);
  if (!N.isValidIp(wc)) return iosBad(c, 1);
  if (!'area'.startsWith(areaKw.toLowerCase())) return iosBad(c, 2);
  if (!(/^\d+$/.test(area) && Number(area) <= 4294967295) && !N.isValidIp(area)) return iosBad(c, 3);
  const o = iosOspf(c);
  const same = o.networks.find((n) => n.network === addr && n.wildcard === wc);
  if (same) {
    if (String(same.area) !== area) await iosOut(c.device, `% OSPF: "network ${addr} ${wc}" is already configured in area ${same.area}`);
    return;
  }
  o.networks.push({ network: addr, wildcard: wc, area });
  iosApplied();
  if (((N.ipToInt(wc) + 1) & N.ipToInt(wc)) !== 0) log(`💡 ワイルドカード ${wc} は連続していない形です(よく使うのは 0.0.0.255 や 0.0.0.3。サブネットマスクを反転したもの)`);
}

async function ospfNoNetwork(c) {
  const [addr, wc] = c.rest;
  if (!addr || !wc) return iosOut(c.device, '% Incomplete command.');
  const o = iosOspf(c);
  const before = o.networks.length;
  o.networks = o.networks.filter((n) => !(n.network === addr && n.wildcard === wc));
  if (before !== o.networks.length) iosApplied();
}

async function ospfRouterIdCmd(c) {
  const ip = c.rest[0];
  if (!ip) return iosOut(c.device, '% Incomplete command.');
  if (!window.NetLogic.isValidIp(ip)) return iosBad(c, 0);
  const hadNbrs = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id).neighbors.length > 0;
  iosOspf(c).routerId = ip;
  iosApplied();
  if (hadNbrs) await iosOut(c.device, '※ 実機ではネイバーがいると clear ip ospf process まで反映されません(シミュレーターはすぐ反映します)');
}

async function ospfNoRouterId(c) {
  iosOspf(c).routerId = '';
  iosApplied();
}

async function ospfPassive(c, on) {
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (c.rest[0].toLowerCase() === 'default') {
    await iosOut(c.device, '※ passive-interface default はこのシミュレーターでは未対応です(インターフェースごとに指定してください)');
    return;
  }
  const r = parseIfToken(c.device, c.rest.join(''));
  if (!r) return iosBad(c, 0);
  const name = r.sub != null ? `${r.port.name}.${r.sub}` : r.port.name;
  const o = iosOspf(c);
  o.passive = (o.passive || []).filter((n) => n !== name);
  if (on) o.passive.push(name);
  iosApplied();
}

async function ospfDefaultOriginate(c, on) {
  iosOspf(c).defaultOriginate = on;
  iosApplied();
  const hasDefault = (c.device.staticRoutes || []).some((r) => r.network === '0.0.0.0' && r.mask === '0.0.0.0');
  if (on && !hasDefault) log(`💡 ${c.device.name}: デフォルトルート(ip route 0.0.0.0 0.0.0.0 ...)が無いと、default-information originate しても配られません`);
}

function iosNoOspf(c) {
  return iosOut(c.device, '(OSPF は動いていません。router ospf 1 で設定します)');
}

async function showIpOspf(c) {
  const o = c.device.ospf;
  if (!o) return iosNoOspf(c);
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const areas = new Map();
  info.interfaces.forEach((i) => areas.set(i.area, (areas.get(i.area) || 0) + 1));
  const lines = [` Routing Process "ospf ${o.pid}" with ID ${info.routerId}`, ' Reference bandwidth unit is 100 mbps', ` Number of areas in this router is ${areas.size}. ${areas.size} normal 0 stub 0 nssa`];
  areas.forEach((n, a) => {
    lines.push(`    Area ${String(a) === '0' || a === '0.0.0.0' ? 'BACKBONE(0)' : a}`, `        Number of interfaces in this area is ${n}`);
  });
  await iosOut(c.device, ...lines);
}

async function showOspfNeighbor(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = ['', 'Neighbor ID     Pri   State           Dead Time   Address         Interface'];
  info.neighbors.forEach((n) => {
    lines.push(`${n.rid.padEnd(16)}${'1'.padStart(3)}   ${`FULL/${n.role}`.padEnd(16)}${'00:00:3' + (n.ip.length % 10)}    ${n.ip.padEnd(16)}${fullIfName(n.ifName)}`);
  });
  if (!info.neighbors.length) lines.push('', '※ ネイバーがいません。相手も OSPF を設定し、同じセグメント・同じエリア・同じマスクにする必要があります');
  info.issues.forEach((t) => lines.push(`※ ${t}`));
  await iosOut(c.device, ...lines);
}

async function showOspfInterface(c) {
  if (!c.device.ospf) return iosNoOspf(c);
  const N = window.NetLogic;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = [`${'Interface'.padEnd(13)}${'PID'.padEnd(6)}${'Area'.padEnd(16)}${'IP Address/Mask'.padEnd(19)}${'Cost'.padEnd(6)}${'State'.padEnd(6)}Nbrs F/C`];
  info.interfaces.forEach((i) => {
    lines.push(`${i.ifName.padEnd(13)}${String(c.device.ospf.pid).padEnd(6)}${String(i.area).padEnd(16)}${`${i.ip}/${N.maskLength(i.mask)}`.padEnd(19)}${'1'.padEnd(6)}${i.role.padEnd(6)}${i.nbrs}/${i.nbrs}`);
  });
  if (!info.interfaces.length) lines.push('', '※ network コマンドに一致するインターフェースがありません(IPアドレスとワイルドカードを確認)');
  await iosOut(c.device, ...lines);
}

async function showIpProtocols(c) {
  const o = c.device.ospf;
  if (!o) {
    await iosOut(c.device, '(動いているルーティングプロトコルはありません。静的ルートだけです)');
    return;
  }
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, c.device.id);
  const lines = [
    `Routing Protocol is "ospf ${o.pid}"`,
    '  Outgoing update filter list for all interfaces is not set',
    '  Incoming update filter list for all interfaces is not set',
    `  Router ID ${info.routerId}`,
    '  Maximum path: 4',
    '  Routing for Networks:',
    ...o.networks.map((n) => `    ${n.network} ${n.wildcard} area ${n.area}`),
  ];
  if ((o.passive || []).length) lines.push('  Passive Interface(s):', ...o.passive.map((n) => `    ${fullIfName(n)}`));
  lines.push('  Routing Information Sources:', '    Gateway         Distance      Last Update');
  [...new Set(info.neighbors.map((n) => n.rid))].forEach((rid) => lines.push(`    ${rid.padEnd(16)}${'110'.padStart(8)}      00:00:12`));
  lines.push('  Distance: (default is 110)');
  await iosOut(c.device, ...lines);
}

// OSPF のネイバーの変化(コマンドの前後で比べて、実機と同じログを出す)
function iosOspfSnapshot(device) {
  if (device.type !== 'router') return null;
  const info = window.NetLogic.ospfInfo(state.devices, state.connections, device.id);
  return { nbrs: new Map(info.neighbors.map((n) => [`${n.rid}|${n.ifName}`, n])), issues: info.issues };
}

function iosOspfDiff(device, before) {
  if (!before) return [];
  const after = iosOspfSnapshot(device);
  const pid = device.ospf ? device.ospf.pid : 1;
  const lines = [];
  after.nbrs.forEach((n, key) => {
    if (before.nbrs.has(key)) return;
    lines.push(`%OSPF-5-ADJCHG: Process ${pid}, Nbr ${n.rid} on ${fullIfName(n.ifName)} from LOADING to FULL, Loading Done`);
    log(`🤝 OSPF: ${device.name} と ${n.name}(${n.rid}) がネイバー(FULL)になりました`);
  });
  before.nbrs.forEach((n, key) => {
    if (after.nbrs.has(key)) return;
    lines.push(`%OSPF-5-ADJCHG: Process ${pid}, Nbr ${n.rid} on ${fullIfName(n.ifName)} from FULL to DOWN, Neighbor Down: Interface down or detached`);
    log(`💔 OSPF: ${device.name} と ${n.name}(${n.rid}) のネイバーが切れました`);
  });
  after.issues.filter((t) => !before.issues.includes(t)).forEach((t) => log(`⚠ OSPF: ${t}`));
  return lines;
}

// ---- ACL(アクセスリスト) ----

const ACL_ACTIONS = ['permit', 'deny', 'remark'];

function aclActionOf(word) {
  const w = String(word || '').toLowerCase();
  const hits = ACL_ACTIONS.filter((a) => a.startsWith(w));
  return w && hits.length === 1 ? hits[0] : null;
}

function iosCurAcl(c) {
  return window.NetLogic.findAcl(c.device, c.st.acl);
}

// ACL に1行足す。words は permit/deny の後ろ、offset は words の先頭が c.rest の何番目か
async function aclAddEntry(c, acl, action, words, offset, seq) {
  const N = window.NetLogic;
  let entry;
  if (action === 'remark') {
    if (!words.length) return iosOut(c.device, '% Incomplete command.');
    entry = { action: 'remark', remark: words.join(' ') };
  } else {
    const r = N.parseAclEntry(acl.type, words);
    if (r.incomplete) return iosOut(c.device, '% Incomplete command.');
    if (r.bad != null) return iosBad(c, offset + r.bad);
    entry = { action, ...r.entry };
  }
  if (seq != null) {
    if (acl.entries.some((e) => e.seq === seq)) return iosOut(c.device, '% Duplicate sequence number');
    entry.seq = seq;
  } else {
    const text = N.aclEntryText(acl, entry, 'cfg');
    if (action !== 'remark' && acl.entries.some((e) => N.aclEntryText(acl, e, 'cfg') === text)) return null;
    entry.seq = acl.entries.reduce((m, e) => Math.max(m, e.seq), 0) + 10;
  }
  acl.entries.push(entry);
  acl.entries.sort((a, b) => a.seq - b.seq);
  iosApplied();
  const rules = acl.entries.filter((e) => e.action !== 'remark');
  if (action === 'deny' && rules.every((e) => e.action === 'deny') && !acl.hinted) {
    acl.hinted = true;
    log(`💡 ACL ${acl.name}: ACL の最後には見えない「deny any」があります。permit の行が1つも無いと、全部止まります`);
  }
  if (acl.type === 'standard' && action !== 'remark' && !acl.placeHint) {
    acl.placeHint = true;
    log('💡 標準ACLは送信元しか見ないので、宛先の近く(宛先側のルーターの出口)に付けるのが基本です。拡張ACLは送信元の近くに付けます');
  }
  return null;
}

async function cfgAccessList(c) {
  const N = window.NetLogic;
  const [name, act] = c.rest;
  if (!name) return iosOut(c.device, '% Incomplete command.  (例: access-list 1 permit 192.168.1.0 0.0.0.255)');
  const type = N.aclTypeOfNumber(name);
  if (!type) {
    await iosBad(c, 0);
    await iosOut(c.device, '(番号は 1-99 = 標準ACL、100-199 = 拡張ACL。名前を付けるときは ip access-list standard|extended <名前>)');
    return null;
  }
  if (!act) return iosOut(c.device, '% Incomplete command.');
  const action = aclActionOf(act);
  if (!action) return iosBad(c, 1);
  let acl = N.findAcl(c.device, name);
  if (!acl) {
    acl = { name, type, named: false, entries: [] };
    c.device.acls.push(acl);
  }
  return aclAddEntry(c, acl, action, c.rest.slice(2), 2);
}

async function cfgNoAccessList(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  const before = c.device.acls.length;
  c.device.acls = c.device.acls.filter((a) => a.name !== name);
  if (before !== c.device.acls.length) {
    iosApplied();
    if (c.rest.length > 1) log(`💡 番号付きACLでは「no access-list ${name} ...」は1行だけでなく ACL ${name} 全体を消します(1行だけ消すには ip access-list で入って no <番号>)`);
  }
  return null;
}

async function cfgIpAccessList(c, type) {
  const N = window.NetLogic;
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.rest.length > 1) return iosBad(c, 1);
  const numType = N.aclTypeOfNumber(name);
  if ((numType && numType !== type) || (/^\d+$/.test(name) && !numType)) return iosOut(c.device, '% Invalid access list name.');
  let acl = N.findAcl(c.device, name);
  if (acl && acl.type !== type) return iosOut(c.device, `% A named ${acl.type} IP access list with this name already exists`);
  if (!acl) {
    acl = { name, type, named: !numType, entries: [] };
    c.device.acls.push(acl);
    iosApplied();
  }
  c.st.mode = type === 'standard' ? 'nacl-std' : 'nacl-ext';
  c.st.acl = name;
  return null;
}

async function cfgNoIpAccessList(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  c.device.acls = c.device.acls.filter((a) => a.name !== name);
  iosApplied();
  return null;
}

// ip access-list のモードで「10 permit ...」のように番号付きで書いた行(番号でなければグローバル設定のコマンドとして試す)
async function aclSeqLine(c) {
  const first = c.rest[0] || '';
  if (!/^\d+$/.test(first)) {
    const g = iosWalk(iosConfigTree(c.device), c.toks);
    if (!g.error) {
      c.st.mode = 'config';
      const sub = { ...c, base: g.i, rest: c.toks.slice(g.i).map((x) => x.t) };
      return g.node.run(sub);
    }
    return iosError(c, { error: 'invalid', i: 0 });
  }
  const seq = Number(first);
  if (seq < 1 || seq > 2147483647) return iosBad(c, 0);
  if (!c.rest[1]) return iosOut(c.device, '% Incomplete command.');
  const action = aclActionOf(c.rest[1]);
  if (!action) return iosBad(c, 1);
  return aclAddEntry(c, iosCurAcl(c), action, c.rest.slice(2), 2, seq);
}

async function aclLine(c, action) {
  return aclAddEntry(c, iosCurAcl(c), action, c.rest, 0);
}

async function aclNoLine(c) {
  const N = window.NetLogic;
  const acl = iosCurAcl(c);
  if (!c.rest.length) return iosOut(c.device, '% Incomplete command.');
  if (/^\d+$/.test(c.rest[0])) {
    const seq = Number(c.rest[0]);
    acl.entries = acl.entries.filter((e) => e.seq !== seq);
    iosApplied();
    return null;
  }
  const action = aclActionOf(c.rest[0]);
  if (!action || action === 'remark') return iosBad(c, 0);
  const r = N.parseAclEntry(acl.type, c.rest.slice(1));
  if (r.incomplete) return iosOut(c.device, '% Incomplete command.');
  if (r.bad != null) return iosBad(c, 1 + r.bad);
  const text = N.aclEntryText(acl, { action, ...r.entry }, 'cfg');
  acl.entries = acl.entries.filter((e) => N.aclEntryText(acl, e, 'cfg') !== text);
  iosApplied();
  return null;
}

function iosAclTree(type) {
  const what = type === 'standard'
    ? '<送信元>  any / host 192.168.1.10 / 192.168.1.0 0.0.0.255'
    : '<プロトコル ip|icmp|tcp|udp> <送信元> [eq ポート] <宛先> [eq ポート]';
  return {
    arg: '<シーケンス番号> permit|deny ...',
    run: aclSeqLine,
    k: {
      permit: { h: '通す条件', arg: what, run: (c) => aclLine(c, 'permit') },
      deny: { h: '止める条件', arg: what, run: (c) => aclLine(c, 'deny') },
      remark: { h: 'メモ(動作には関係なし)', arg: '<メモ>', run: (c) => aclLine(c, 'remark') },
      no: { h: '行を消す', arg: '<シーケンス番号> | permit ... | deny ...', run: aclNoLine },
      ...iosCommonConfigKeys(),
    },
  };
}

// 今設定しているインターフェース(ポート / サブインターフェース)の設定データ
function iosCurL3(c) {
  if (c.st.mode === 'subif') return [iosCurSub(c)].filter(Boolean);
  return iosCurPorts(c);
}

function aclDirOf(word) {
  const w = String(word || '').toLowerCase();
  if (w && 'in'.startsWith(w)) return 'in';
  if (w && 'out'.startsWith(w)) return 'out';
  return null;
}

async function ifAccessGroup(c) {
  const N = window.NetLogic;
  const [name, d] = c.rest;
  if (!name || !d) return iosOut(c.device, '% Incomplete command.  (例: ip access-group 1 out)');
  const dir = aclDirOf(d);
  if (!dir) return iosBad(c, 1);
  iosCurL3(c).forEach((x) => {
    if (dir === 'in') x.aclIn = name;
    else x.aclOut = name;
  });
  iosApplied();
  const acl = N.findAcl(c.device, name);
  if (!acl) await iosOut(c.device, `※ ACL ${name} はまだありません(無い ACL を付けると、IOS と同じく全部通します)`);
  else if (!acl.entries.some((e) => e.action === 'permit')) log(`⚠ ACL ${name} に permit がありません。このインターフェースの${dir === 'in' ? '入ってくる' : '出ていく'}通信は全部止まります(最後の暗黙の deny any)`);
  return null;
}

async function ifNoAccessGroup(c) {
  const d = c.rest[c.rest.length - 1];
  if (!d) return iosOut(c.device, '% Incomplete command.');
  const dir = aclDirOf(d);
  if (!dir) return iosBad(c, c.rest.length - 1);
  iosCurL3(c).forEach((x) => {
    if (dir === 'in') delete x.aclIn;
    else delete x.aclOut;
  });
  iosApplied();
  return null;
}

async function ifNat(c, role) {
  iosCurL3(c).forEach((x) => {
    x.nat = role;
  });
  iosApplied();
  return null;
}

// ---- NAT ----

async function natStaticCmd(c) {
  const N = window.NetLogic;
  const [local, global] = c.rest;
  if (!local || !global) return iosOut(c.device, '% Incomplete command.  (例: ip nat inside source static 192.168.1.100 203.0.113.5)');
  if (!N.isValidIp(local)) return iosBad(c, 0);
  if (!N.isValidIp(global)) return iosBad(c, 1);
  if (c.rest.length > 2) return iosBad(c, 2);
  const nat = c.device.nat;
  const dup = nat.statics.find((s) => s.local === local || s.global === global);
  if (dup) return iosOut(c.device, `% similar static entry (${dup.local} -> ${dup.global}) already exists`);
  nat.statics.push({ local, global });
  iosApplied();
  return null;
}

async function natListCmd(c) {
  const N = window.NetLogic;
  const [acl, kw] = c.rest;
  if (!acl || !kw) return iosOut(c.device, '% Incomplete command.  (例: ip nat inside source list 1 interface g0/1 overload)');
  const words = c.rest.slice(2);
  const overload = words.length > 0 && 'overload'.startsWith(words[words.length - 1].toLowerCase()) && words[words.length - 1].length >= 2;
  const target = overload ? words.slice(0, -1) : words;
  const k = kw.toLowerCase();
  let rule;
  if (k.length >= 1 && 'interface'.startsWith(k)) {
    const r = parseIfToken(c.device, target.join(''));
    if (!r) return target.length ? iosBad(c, 2) : iosOut(c.device, '% Incomplete command.');
    rule = { acl, iface: r.sub != null ? `${r.port.name}.${r.sub}` : r.port.name, overload: true };
    if (!overload) await iosOut(c.device, '※ interface を使う NAT は overload(PAT)として動かします');
  } else if (k.length >= 1 && 'pool'.startsWith(k)) {
    if (target.length !== 1) return target.length ? iosBad(c, 3) : iosOut(c.device, '% Incomplete command.');
    rule = { acl, pool: target[0], overload };
  } else {
    return iosBad(c, 1);
  }
  const nat = c.device.nat;
  nat.rules = nat.rules.filter((x) => x.acl !== acl);
  nat.rules.push(rule);
  iosApplied();
  if (!N.findAcl(c.device, acl)) log(`💡 ACL ${acl} がまだありません。NAT するアドレスを ACL で決めます(例: access-list ${acl} permit 192.168.1.0 0.0.0.255)`);
  if (rule.pool && !nat.pools.some((p) => p.name === rule.pool)) log(`💡 NAT プール ${rule.pool} がまだありません(ip nat pool ${rule.pool} <開始> <終了> netmask <マスク>)`);
  return null;
}

async function natPoolCmd(c) {
  const N = window.NetLogic;
  const [name, start, end, kw, m] = c.rest;
  if (!name || !start || !end || !kw || !m) return iosOut(c.device, '% Incomplete command.  (例: ip nat pool PUB 203.0.113.10 203.0.113.14 netmask 255.255.255.248)');
  if (!N.isValidIp(start)) return iosBad(c, 1);
  if (!N.isValidIp(end)) return iosBad(c, 2);
  let mask;
  if ('netmask'.startsWith(kw.toLowerCase())) {
    if (!validMask(m)) return iosBad(c, 4);
    mask = m;
  } else if ('prefix-length'.startsWith(kw.toLowerCase())) {
    const n = Number(m);
    if (!Number.isInteger(n) || n < 1 || n > 32) return iosBad(c, 4);
    mask = N.intToIp(n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0);
  } else {
    return iosBad(c, 3);
  }
  if (N.ipToInt(start) > N.ipToInt(end)) return iosOut(c.device, '%End address less than start address');
  if (!N.sameSubnet(start, mask, end)) return iosOut(c.device, '%Start and end addresses on different subnets');
  const nat = c.device.nat;
  nat.pools = nat.pools.filter((p) => p.name !== name);
  nat.pools.push({ name, start, end, mask });
  iosApplied();
  return null;
}

async function noNatStatic(c) {
  const [local, global] = c.rest;
  if (!local || !global) return iosOut(c.device, '% Incomplete command.');
  c.device.nat.statics = c.device.nat.statics.filter((s) => !(s.local === local && s.global === global));
  iosApplied();
  return null;
}

async function noNatList(c) {
  const acl = c.rest[0];
  if (!acl) return iosOut(c.device, '% Incomplete command.');
  c.device.nat.rules = c.device.nat.rules.filter((r) => r.acl !== acl);
  iosApplied();
  return null;
}

async function noNatPool(c) {
  const name = c.rest[0];
  if (!name) return iosOut(c.device, '% Incomplete command.');
  if (c.device.nat.rules.some((r) => r.pool === name)) return iosOut(c.device, `%Pool ${name} in use, cannot destroy`);
  c.device.nat.pools = c.device.nat.pools.filter((p) => p.name !== name);
  iosApplied();
  return null;
}

function natRuleText(r) {
  return `ip nat inside source list ${r.acl} ${r.iface ? `interface ${fullIfName(r.iface)}` : `pool ${r.pool}`}${r.overload ? ' overload' : ''}`;
}

// ---- show / clear ----

async function showAccessLists(c) {
  const N = window.NetLogic;
  const want = c.rest[0];
  const acls = c.device.acls.filter((a) => !want || a.name === want);
  if (!acls.length) {
    await iosOut(c.device, want ? `(ACL ${want} はありません)` : '(ACL はありません。access-list か ip access-list で作ります)');
    return;
  }
  const lines = [];
  acls.forEach((a) => {
    const hits = N.aclMatches(c.device.id, a.name);
    lines.push(`${a.type === 'standard' ? 'Standard' : 'Extended'} IP access list ${a.name}`);
    a.entries.filter((e) => e.action !== 'remark').forEach((e) => {
      const m = hits[e.seq] ? ` (${hits[e.seq]} match${hits[e.seq] > 1 ? 'es' : ''})` : '';
      lines.push(`    ${e.seq} ${N.aclEntryText(a, e, 'show')}${m}`);
    });
    if (hits.implicit) lines.push(`    (暗黙の deny any で止まった数: ${hits.implicit}。実機では表示されません)`);
  });
  await iosOut(c.device, ...lines);
}

function iosL3List(device) {
  const N = window.NetLogic;
  const list = [];
  device.ports.forEach((p) => {
    list.push({ name: p.name, cfg: p, port: p });
    device.subinterfaces.filter((x) => x.parentPort === p.id)
      .sort((a, b) => N.subifNum(a) - N.subifNum(b))
      .forEach((x) => list.push({ name: `${p.name}.${N.subifNum(x)}`, cfg: x, port: p }));
  });
  return list;
}

async function showIpInterface(c) {
  const N = window.NetLogic;
  const { device } = c;
  let list = iosL3List(device);
  if (c.rest.length) {
    const r = parseIfToken(device, c.rest.join(''));
    if (!r) return iosBad(c, 0);
    const name = r.sub != null ? `${r.port.name}.${r.sub}` : r.port.name;
    list = list.filter((x) => x.name === name);
    if (!list.length) return iosBad(c, 0);
  }
  const lines = [];
  list.forEach(({ name, cfg, port }) => {
    const s = iosStatus(device, port);
    const st = s === 'admin' ? 'administratively down, line protocol is down' : s === 'up' ? 'up, line protocol is up' : 'down, line protocol is down';
    lines.push(`${fullIfName(name)} is ${st}`);
    if (!N.isValidIp(cfg.ip) || !N.isValidIp(cfg.mask)) {
      lines.push('  Internet protocol processing disabled');
      return;
    }
    lines.push(
      `  Internet address is ${cfg.ip}/${N.maskLength(cfg.mask)}`,
      '  Broadcast address is 255.255.255.255',
      '  MTU is 1500 bytes',
      '  Helper address is not set',
      `  Outgoing access list is ${cfg.aclOut || 'not set'}`,
      `  Inbound  access list is ${cfg.aclIn || 'not set'}`,
      '  Proxy ARP is enabled',
      '  Security level is default',
      '  ICMP redirects are always sent',
      '  ICMP unreachables are always sent',
    );
    lines.push(cfg.nat ? `  Network address translation is enabled, interface in domain ${cfg.nat}` : '  Network address translation is disabled');
  });
  await iosOut(device, ...lines);
}

async function showNatTranslations(c) {
  const N = window.NetLogic;
  const list = N.natTranslations(state.devices, c.device.id);
  const col = (t) => padEndW(t, 22);
  const ap = (ip, port) => (port != null ? `${ip}:${port}` : ip);
  const lines = [`Pro  ${col('Inside global')}${col('Inside local')}${col('Outside local')}Outside global`];
  list.forEach((e) => {
    if (!e.proto) {
      lines.push(`---  ${col(e.global)}${col(e.local)}${col('---')}---`);
      return;
    }
    const o = ap(e.outside, e.outsidePort);
    lines.push(`${padEndW(e.proto, 5)}${col(ap(e.global, e.globalPort))}${col(ap(e.local, e.localPort))}${col(o)}${o}`);
  });
  if (!list.length) lines.push('', '(変換はまだありません。inside のPCから outside へ ping などをすると増えます)');
  await iosOut(c.device, ...lines);
}

async function showNatStatistics(c) {
  const N = window.NetLogic;
  const { device } = c;
  const nat = device.nat;
  const list = N.natTranslations(state.devices, device.id);
  const statics = list.filter((e) => e.type === 'static' && !e.proto).length;
  const ext = list.filter((e) => e.proto).length;
  const ifs = iosL3List(device);
  const lines = [
    `Total active translations: ${list.length} (${statics} static, ${list.length - statics} dynamic; ${ext} extended)`,
    'Outside interfaces:',
    ...ifs.filter((x) => x.cfg.nat === 'outside').map((x) => `  ${fullIfName(x.name)}`),
    'Inside interfaces:',
    ...ifs.filter((x) => x.cfg.nat === 'inside').map((x) => `  ${fullIfName(x.name)}`),
    `Hits: ${ext}  Misses: 0`,
    'Dynamic mappings:',
    '-- Inside Source',
  ];
  nat.rules.forEach((r, i) => {
    lines.push(`[Id: ${i + 1}] access-list ${r.acl} ${r.iface ? `interface ${fullIfName(r.iface)}` : `pool ${r.pool}`}${r.overload ? ' overload' : ''} refcount ${list.filter((e) => e.proto).length}`);
    const p = r.pool && nat.pools.find((x) => x.name === r.pool);
    if (p) {
      const total = N.natPoolAddrs(p).length;
      const used = list.filter((e) => e.type === 'dynamic' && !e.proto && N.natPoolAddrs(p).includes(e.global)).length;
      lines.push(` pool ${p.name}: netmask ${p.mask}`, `\tstart ${p.start} end ${p.end}`, `\ttype generic, total addresses ${total}, allocated ${used} (${total ? Math.floor((used / total) * 100) : 0}%), misses 0`);
    }
  });
  await iosOut(device, ...lines);
}

async function clearNat(c) {
  window.NetLogic.clearNatTranslations(c.device.id);
  return null;
}

async function clearAclCounters(c) {
  window.NetLogic.clearAclMatches(c.device.id);
  return null;
}

// running-config: インターフェースの ACL / NAT の行
function iosIfAclNatLines(cfg) {
  const L = [];
  if (cfg.aclIn) L.push(` ip access-group ${cfg.aclIn} in`);
  if (cfg.aclOut) L.push(` ip access-group ${cfg.aclOut} out`);
  if (cfg.nat) L.push(` ip nat ${cfg.nat}`);
  return L;
}

// running-config: NAT と ACL の行(グローバル)
function iosNatConfigLines(device) {
  const nat = device.nat;
  const L = [];
  nat.pools.forEach((p) => L.push(`ip nat pool ${p.name} ${p.start} ${p.end} netmask ${p.mask}`));
  nat.rules.forEach((r) => L.push(natRuleText(r)));
  nat.statics.forEach((s) => L.push(`ip nat inside source static ${s.local} ${s.global}`));
  return L;
}

function iosAclConfigLines(device) {
  const N = window.NetLogic;
  const L = [];
  device.acls.filter((a) => a.named).forEach((a) => {
    L.push(`ip access-list ${a.type} ${a.name}`);
    a.entries.forEach((e) => L.push(` ${N.aclEntryText(a, e, 'cfg')}`));
  });
  device.acls.filter((a) => !a.named).forEach((a) => {
    a.entries.forEach((e) => L.push(`access-list ${a.name} ${N.aclEntryText(a, e, 'cfg')}`));
  });
  if (L.length) L.push('!');
  return L;
}
