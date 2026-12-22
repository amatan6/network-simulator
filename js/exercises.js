// CCNA 風の練習問題(構成を読み込み → 問題文どおりに設定 → 自動で採点)
// 問題を足すときは EXERCISES に1つ追加する。
//   build(b)   … 構成を作る(b は exBuilder のヘルパー)。機器は名前で ctx.dev('PC1') のように引ける
//   checks     … { label, test(ctx) }。fault: true は故障の原因(直すまで名前を伏せる)
//   answer     … 解答例。{ dev, cli: [コマンド] } か { dev, gui: '説明', apply(d) }(apply は動作確認用)

const EXERCISE_STORE = 'netsim-exercise-v1';

const EXERCISES = [
  {
    id: 'ip-basic',
    kind: '設定',
    level: 1,
    title: 'IPアドレスを付けて ping',
    goal: [
      'PC1 に <code>192.168.1.10 / 255.255.255.0</code>、PC2 に <code>192.168.1.20 / 255.255.255.0</code> を設定する',
      'PC1 から PC2 に ping が通ることを確かめる(PC1 の設定パネル下のコマンドプロンプトで <code>ping 192.168.1.20</code>)',
    ],
    build(b) {
      const sw = b.sw('SW1', 750, 200);
      const pc1 = b.pc('PC1', 600, 400);
      const pc2 = b.pc('PC2', 900, 400);
      b.link(pc1, 'NIC', sw, 'Fa0/1');
      b.link(pc2, 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'PC1 の IP が 192.168.1.10 /24', test: (x) => x.hostIp('PC1', '192.168.1.10', '255.255.255.0') },
      { label: 'PC2 の IP が 192.168.1.20 /24', test: (x) => x.hostIp('PC2', '192.168.1.20', '255.255.255.0') },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
    ],
    hints: [
      'PC をクリックすると右に設定パネルが開きます。IPアドレスとサブネットマスクを入れます',
      '同じスイッチにつながっていて、同じネットワーク(192.168.1.0/24)なら、デフォルトゲートウェイが無くても通信できます',
    ],
    answer: [
      { dev: 'PC1', gui: '設定パネルで IP 192.168.1.10、マスク 255.255.255.0', apply: (d) => Object.assign(d.ports[0], { ip: '192.168.1.10', mask: '255.255.255.0' }) },
      { dev: 'PC2', gui: '設定パネルで IP 192.168.1.20、マスク 255.255.255.0', apply: (d) => Object.assign(d.ports[0], { ip: '192.168.1.20', mask: '255.255.255.0' }) },
    ],
  },
  {
    id: 'vlan-basic',
    kind: '設定',
    level: 1,
    title: 'VLAN の基本(アクセスポート)',
    goal: [
      'SW1 に VLAN 10(名前 <code>SALES</code>)と VLAN 20(名前 <code>ENG</code>)を作る',
      'Fa0/1・Fa0/2 を VLAN 10、Fa0/3・Fa0/4 を VLAN 20 のアクセスポートにする',
      'PC はすべて同じネットワーク(192.168.1.0/24)。同じ VLAN どうしだけ通信できることを確かめる',
    ],
    build(b) {
      const sw = b.sw('SW1', 800, 180);
      ['PC1', 'PC2', 'PC3', 'PC4'].forEach((n, i) => {
        const pc = b.pc(n, 560 + i * 160, 400, `192.168.1.${11 + i}`, '255.255.255.0');
        b.link(pc, 'NIC', sw, `Fa0/${i + 1}`);
      });
    },
    checks: [
      { label: 'VLAN 10 の名前が SALES', test: (x) => x.vlanName('SW1', 10) === 'SALES' },
      { label: 'VLAN 20 の名前が ENG', test: (x) => x.vlanName('SW1', 20) === 'ENG' },
      { label: 'Fa0/1・Fa0/2 が VLAN 10 のアクセスポート', test: (x) => x.access('SW1', 'Fa0/1', 10) && x.access('SW1', 'Fa0/2', 10) },
      { label: 'Fa0/3・Fa0/4 が VLAN 20 のアクセスポート', test: (x) => x.access('SW1', 'Fa0/3', 20) && x.access('SW1', 'Fa0/4', 20) },
      { label: 'PC1 → PC2、PC3 → PC4 は ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC3', 'PC4') },
      { label: 'PC1 → PC3 は通らない(VLAN で分かれている)', test: (x) => !x.ping('PC1', 'PC3') },
    ],
    hints: [
      'SW1 の CLI で <code>enable</code> → <code>configure terminal</code> → <code>vlan 10</code> → <code>name SALES</code>',
      '2つのポートをまとめて設定するときは <code>interface range f0/1 - 2</code>',
      '<code>switchport mode access</code> → <code>switchport access vlan 10</code>。最後に <code>show vlan brief</code> で確認',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'vlan 10', 'name SALES', 'vlan 20', 'name ENG', 'interface range f0/1 - 2', 'switchport mode access', 'switchport access vlan 10', 'interface range f0/3 - 4', 'switchport mode access', 'switchport access vlan 20', 'end', 'show vlan brief'] },
    ],
  },
  {
    id: 'trunk',
    kind: '設定',
    level: 2,
    title: 'スイッチ2台をトランクでつなぐ',
    goal: [
      'VLAN とアクセスポートは設定済み(PC1・PC3 が VLAN 10、PC2・PC4 が VLAN 20)',
      'SW1 と SW2 をつなぐ Fa0/8 を、両側ともトランクにする',
      'トランクで通す VLAN は 10 と 20 だけにする(allowed vlan)',
      'ネイティブ VLAN は両側とも 99 にそろえる',
    ],
    build(b) {
      const sw1 = b.sw('SW1', 600, 180);
      const sw2 = b.sw('SW2', 1000, 180);
      b.link(sw1, 'Fa0/8', sw2, 'Fa0/8');
      [sw1, sw2].forEach((sw) => {
        b.vlan(sw, 10, 'SALES');
        b.vlan(sw, 20, 'ENG');
        b.vlan(sw, 99, 'NATIVE');
        b.access(sw, 'Fa0/1', 10);
        b.access(sw, 'Fa0/2', 20);
      });
      b.link(b.pc('PC1', 500, 400, '192.168.10.11', '255.255.255.0'), 'NIC', sw1, 'Fa0/1');
      b.link(b.pc('PC2', 700, 400, '192.168.20.12', '255.255.255.0'), 'NIC', sw1, 'Fa0/2');
      b.link(b.pc('PC3', 900, 400, '192.168.10.13', '255.255.255.0'), 'NIC', sw2, 'Fa0/1');
      b.link(b.pc('PC4', 1100, 400, '192.168.20.14', '255.255.255.0'), 'NIC', sw2, 'Fa0/2');
    },
    checks: [
      { label: 'SW1・SW2 の Fa0/8 がトランク', test: (x) => x.trunk('SW1', 'Fa0/8') && x.trunk('SW2', 'Fa0/8') },
      { label: '通す VLAN が 10 と 20 だけ(両側)', test: (x) => x.allowed('SW1', 'Fa0/8') === '10,20' && x.allowed('SW2', 'Fa0/8') === '10,20' },
      { label: 'ネイティブ VLAN が 99(両側)', test: (x) => x.port('SW1', 'Fa0/8').nativeVlan === 99 && x.port('SW2', 'Fa0/8').nativeVlan === 99 },
      { label: 'PC1 → PC3(VLAN 10)に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
      { label: 'PC2 → PC4(VLAN 20)に ping が通る', test: (x) => x.ping('PC2', 'PC4') },
    ],
    hints: [
      '<code>interface f0/8</code> → <code>switchport mode trunk</code>',
      '<code>switchport trunk allowed vlan 10,20</code>、<code>switchport trunk native vlan 99</code>',
      '<code>show interfaces trunk</code> で、モード・ネイティブ VLAN・通す VLAN を確認できます。SW2 も同じ設定が必要です',
    ],
    answer: ['SW1', 'SW2'].map((dev) => ({
      dev,
      cli: ['enable', 'configure terminal', 'interface f0/8', 'switchport mode trunk', 'switchport trunk allowed vlan 10,20', 'switchport trunk native vlan 99', 'end', 'show interfaces trunk'],
    })),
  },
  {
    id: 'roas',
    kind: '設定',
    level: 2,
    title: 'Router-on-a-Stick で VLAN 間ルーティング',
    goal: [
      'SW1 の VLAN とアクセスポートは設定済み(PC1 = VLAN 10、PC2 = VLAN 20)',
      'SW1 の Fa0/8(R1 へのケーブル)をトランクにする',
      'R1 の Gi0/0 にサブインターフェースを作る: Gi0/0.10 = VLAN 10・<code>192.168.10.1/24</code>、Gi0/0.20 = VLAN 20・<code>192.168.20.1/24</code>',
      'PC1(VLAN 10)と PC2(VLAN 20)が R1 経由で通信できるようにする',
    ],
    build(b) {
      const r1 = b.router('R1', 800, 100);
      const sw = b.sw('SW1', 800, 260);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.vlan(sw, 10, 'SALES');
      b.vlan(sw, 20, 'ENG');
      b.access(sw, 'Fa0/1', 10);
      b.access(sw, 'Fa0/2', 20);
      b.link(b.pc('PC1', 650, 430, '192.168.10.11', '255.255.255.0', '192.168.10.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 950, 430, '192.168.20.12', '255.255.255.0', '192.168.20.1'), 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'SW1 の Fa0/8 がトランク', test: (x) => x.trunk('SW1', 'Fa0/8') },
      { label: 'R1 に VLAN 10 のサブインターフェース(192.168.10.1/24)', test: (x) => x.subif('R1', 10, '192.168.10.1', '255.255.255.0') },
      { label: 'R1 に VLAN 20 のサブインターフェース(192.168.20.1/24)', test: (x) => x.subif('R1', 20, '192.168.20.1', '255.255.255.0') },
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
    ],
    hints: [
      'ルーターのサブインターフェースは <code>interface g0/0.10</code> で作ります',
      'サブインターフェースでは IP より先に <code>encapsulation dot1Q 10</code> が必要です',
      'SW1 側は <code>interface f0/8</code> → <code>switchport mode trunk</code>。R1 では <code>show ip interface brief</code>、PC では <code>tracert</code> で確認',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'switchport mode trunk', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0', 'no shutdown', 'interface g0/0.10', 'encapsulation dot1Q 10', 'ip address 192.168.10.1 255.255.255.0', 'interface g0/0.20', 'encapsulation dot1Q 20', 'ip address 192.168.20.1 255.255.255.0', 'end', 'show ip interface brief'] },
    ],
  },
  {
    id: 'static-route',
    kind: '設定',
    level: 2,
    title: '静的ルートとデフォルトルート',
    goal: [
      'IP アドレスは設定済み。ルーターは直接つながったネットワークしか知らない',
      'R1 と R3 は、R2 へ向けたデフォルトルート(<code>0.0.0.0 0.0.0.0</code>)を書く',
      'R2 は 192.168.1.0/24(R1 の先)と 192.168.3.0/24(R3 の先)への静的ルートを書く',
      'OSPF は使わない。PC1 から PC3 に ping が通るようにする',
    ],
    build(b) {
      const r = b.chain3();
      b.link(b.pc('PC1', 520, 400, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r.r1, 'Gi0/0');
      b.link(b.pc('PC3', 1080, 400, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', r.r3, 'Gi0/0');
    },
    checks: [
      { label: 'R1 にデフォルトルート(→ 10.0.12.2)', test: (x) => x.route('R1', '0.0.0.0', '0.0.0.0', '10.0.12.2') },
      { label: 'R3 にデフォルトルート(→ 10.0.23.1)', test: (x) => x.route('R3', '0.0.0.0', '0.0.0.0', '10.0.23.1') },
      { label: 'R2 に 192.168.1.0/24 と 192.168.3.0/24 へのルート', test: (x) => x.route('R2', '192.168.1.0', '255.255.255.0') && x.route('R2', '192.168.3.0', '255.255.255.0') },
      { label: 'OSPF を使っていない', test: (x) => ['R1', 'R2', 'R3'].every((n) => !x.dev(n).ospf) },
      { label: 'PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC3') },
    ],
    hints: [
      '静的ルートは <code>ip route &lt;宛先ネットワーク&gt; &lt;マスク&gt; &lt;ネクストホップ&gt;</code>',
      'R1 のネクストホップは、R2 のうち R1 側のアドレス 10.0.12.2。R3 からは 10.0.23.1',
      'ping は行きと帰りの両方の道が要ります。片方だけ通らないときは、帰り道の側のルーターで <code>show ip route</code>',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'ip route 0.0.0.0 0.0.0.0 10.0.12.2', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'ip route 192.168.1.0 255.255.255.0 10.0.12.1', 'ip route 192.168.3.0 255.255.255.0 10.0.23.2', 'end', 'show ip route'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'ip route 0.0.0.0 0.0.0.0 10.0.23.1', 'end'] },
    ],
  },
  {
    id: 'ospf',
    kind: '設定',
    level: 3,
    title: 'OSPF(シングルエリア)',
    goal: [
      'IP アドレスは設定済み。R1・R2・R3 で OSPF を動かして、経路を自動で覚えさせる',
      'プロセス番号は 1、すべてエリア 0',
      'ルーター ID は R1 = <code>1.1.1.1</code>、R2 = <code>2.2.2.2</code>、R3 = <code>3.3.3.3</code>',
      'PC がつながる Gi0/0 は passive-interface にする(Hello を出さない)',
      '静的ルートは使わない',
    ],
    build(b) {
      const r = b.chain3();
      b.ip(r.r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      b.link(b.pc('PC1', 520, 400, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r.r1, 'Gi0/0');
      b.link(b.pc('PC2', 800, 330, '192.168.2.10', '255.255.255.0', '192.168.2.1'), 'NIC', r.r2, 'Gi0/0');
      b.link(b.pc('PC3', 1080, 400, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', r.r3, 'Gi0/0');
    },
    checks: [
      { label: 'ルーター ID が指定どおり', test: (x) => x.rid('R1') === '1.1.1.1' && x.rid('R2') === '2.2.2.2' && x.rid('R3') === '3.3.3.3' },
      { label: 'R2 のネイバーが2つ(R1・R3 と FULL)', test: (x) => x.nbrs('R2') === 2 },
      { label: '3台とも Gi0/0 が passive-interface', test: (x) => ['R1', 'R2', 'R3'].every((n) => x.passive(n, 'Gi0/0')) },
      { label: '静的ルートを使っていない', test: (x) => ['R1', 'R2', 'R3'].every((n) => !x.dev(n).staticRoutes.length) },
      { label: 'PC1 → PC2、PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC1', 'PC3') },
    ],
    hints: [
      '<code>router ospf 1</code> → <code>router-id 1.1.1.1</code>',
      '<code>network 192.168.1.0 0.0.0.255 area 0</code> のように、ワイルドカード(マスクの反転)で書きます。/30 なら 0.0.0.3',
      '<code>passive-interface g0/0</code>。確認は <code>show ip ospf neighbor</code> と <code>show ip route</code>(O が付いた経路)',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'router ospf 1', 'router-id 1.1.1.1', 'network 192.168.1.0 0.0.0.255 area 0', 'network 10.0.12.0 0.0.0.3 area 0', 'passive-interface g0/0', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'router ospf 1', 'router-id 2.2.2.2', 'network 192.168.2.0 0.0.0.255 area 0', 'network 10.0.12.0 0.0.0.3 area 0', 'network 10.0.23.0 0.0.0.3 area 0', 'passive-interface g0/0', 'end', 'show ip ospf neighbor'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'router ospf 1', 'router-id 3.3.3.3', 'network 192.168.3.0 0.0.0.255 area 0', 'network 10.0.23.0 0.0.0.3 area 0', 'passive-interface g0/0', 'end', 'show ip route'] },
    ],
  },
  {
    id: 'svi',
    kind: '設定',
    level: 1,
    title: 'スイッチの初期設定と管理IP',
    goal: [
      'SW1 の名前を <code>SW-OFFICE</code> にする',
      '<code>enable secret</code> で特権モードのパスワードを設定する(文字は自由)',
      'Vlan1 に <code>192.168.1.2 / 255.255.255.0</code> を付けて有効にする',
      'デフォルトゲートウェイを <code>192.168.1.1</code>(R1)にして、別のネットワークの PC2 からも SW1 に ping が通るようにする',
    ],
    build(b) {
      const r1 = b.router('R1', 950, 120);
      const sw = b.sw('SW1', 700, 230);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.0.1', '255.255.255.0');
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(b.pc('PC1', 560, 420, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 1100, 380, '10.0.0.10', '255.255.255.0', '10.0.0.1'), 'NIC', r1, 'Gi0/1');
    },
    checks: [
      { label: '名前が SW-OFFICE', test: (x) => x.dev('SW1').name === 'SW-OFFICE' },
      { label: 'enable secret が設定されている', test: (x) => Boolean(x.dev('SW1').ios.enableSecret) },
      { label: 'Vlan1 が 192.168.1.2/24 で有効(no shutdown)', test: (x) => x.svi('SW1', 1, '192.168.1.2', '255.255.255.0') },
      { label: 'PC1 → 192.168.1.2(SW1)に ping が通る', test: (x) => x.pingIp('PC1', '192.168.1.2') },
      { label: 'デフォルトゲートウェイが 192.168.1.1', test: (x) => x.dev('SW1').ios.defaultGateway === '192.168.1.1' },
      { label: 'PC2(別のネットワーク)→ SW1 に ping が通る', test: (x) => x.pingIp('PC2', '192.168.1.2') },
    ],
    hints: [
      '<code>hostname SW-OFFICE</code>、<code>enable secret cisco</code>',
      '<code>interface vlan 1</code> → <code>ip address 192.168.1.2 255.255.255.0</code> → <code>no shutdown</code>(Vlan1 は最初 shutdown)',
      'スイッチはルーティングしないので、別のネットワークへ返事をするには <code>ip default-gateway 192.168.1.1</code> が必要です',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'hostname SW-OFFICE', 'enable secret cisco', 'interface vlan 1', 'ip address 192.168.1.2 255.255.255.0', 'no shutdown', 'exit', 'ip default-gateway 192.168.1.1', 'end', 'show ip interface brief'] },
    ],
  },
  {
    id: 'trouble-ping',
    kind: '故障',
    level: 1,
    title: 'PC1 から PC2 に ping が通らない',
    goal: [
      '「PC1 から PC2(192.168.2.10)に ping が通らない」と連絡が来た',
      '原因は <b>3つ</b>。調べて直す',
      '使えるコマンドの例: PC の <code>ipconfig</code>・<code>ping</code>・<code>tracert</code>、スイッチの <code>show vlan brief</code>、ルーターの <code>show ip interface brief</code>',
    ],
    build(b) {
      const r1 = b.router('R1', 900, 110);
      const sw = b.sw('SW1', 680, 240);
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '192.168.2.1', '255.255.255.0');
      b.port(r1, 'Gi0/1').shutdown = true;
      b.vlan(sw, 20, 'VLAN0020');
      b.access(sw, 'Fa0/1', 20);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.link(b.pc('PC1', 540, 420, '192.168.1.10', '255.255.255.0', '192.168.1.254'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 1060, 380, '192.168.2.10', '255.255.255.0', '192.168.2.1'), 'NIC', r1, 'Gi0/1');
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
      { fault: true, label: 'PC1 のデフォルトゲートウェイの間違い(192.168.1.254 → 192.168.1.1)', test: (x) => x.dev('PC1').gateway === '192.168.1.1' },
      { fault: true, label: 'SW1 Fa0/1 が別の VLAN(20)に入っていた', test: (x) => x.pingIp('PC1', '192.168.1.1') },
      { fault: true, label: 'R1 Gi0/1 が shutdown されていた', test: (x) => !x.port('R1', 'Gi0/1').shutdown },
    ],
    hints: [
      'まず PC1 で <code>ipconfig</code>。デフォルトゲートウェイは R1 のアドレスと合っている?',
      'PC1 から R1 の 192.168.1.1 に ping。通らなければ PC1 と R1 の間(スイッチ)を <code>show vlan brief</code> で確認',
      'R1 で <code>show ip interface brief</code>。administratively down は <code>no shutdown</code> で戻します',
    ],
    answer: [
      { dev: 'PC1', gui: 'デフォルトゲートウェイを 192.168.1.1 に直す', apply: (d) => { d.gateway = '192.168.1.1'; } },
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/1', 'switchport access vlan 1', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/1', 'no shutdown', 'end'] },
    ],
  },
  {
    id: 'trouble-vlan',
    kind: '故障',
    level: 2,
    title: 'VLAN 間で通信できない',
    goal: [
      'Router-on-a-Stick の構成。PC1(VLAN 10)と PC2(VLAN 20)が通信できない',
      '原因は <b>3つ</b>。調べて直す',
      'ヒントになるコマンド: <code>show interfaces trunk</code>、<code>show running-config</code>、<code>show ip interface brief</code>、PC の <code>ipconfig</code>',
    ],
    build(b) {
      const r1 = b.router('R1', 800, 100);
      const sw = b.sw('SW1', 800, 260);
      b.link(r1, 'Gi0/0', sw, 'Fa0/8');
      b.vlan(sw, 10, 'SALES');
      b.vlan(sw, 20, 'ENG');
      b.access(sw, 'Fa0/1', 10);
      b.access(sw, 'Fa0/2', 20);
      b.trunk(sw, 'Fa0/8', '10');
      b.subif(r1, 'Gi0/0', 10, 10, '192.168.10.1', '255.255.255.0');
      b.subif(r1, 'Gi0/0', 20, 30, '192.168.20.1', '255.255.255.0');
      b.link(b.pc('PC1', 650, 430, '192.168.10.11', '255.255.255.0', '192.168.10.1'), 'NIC', sw, 'Fa0/1');
      b.link(b.pc('PC2', 950, 430, '192.168.20.12', '255.255.255.0', '192.168.20.254'), 'NIC', sw, 'Fa0/2');
    },
    checks: [
      { label: 'PC1 → PC2 に ping が通る', test: (x) => x.ping('PC1', 'PC2') },
      { label: 'PC2 → PC1 に ping が通る', test: (x) => x.ping('PC2', 'PC1') },
      { fault: true, label: 'R1 Gi0/0.20 の dot1Q が 30 になっていた(→ 20)', test: (x) => x.subif('R1', 20, '192.168.20.1', '255.255.255.0') },
      { fault: true, label: 'SW1 のトランクで VLAN 20 を通していなかった(allowed vlan)', test: (x) => x.allowsVlan('SW1', 'Fa0/8', 20) },
      { fault: true, label: 'PC2 のデフォルトゲートウェイの間違い(→ 192.168.20.1)', test: (x) => x.dev('PC2').gateway === '192.168.20.1' },
    ],
    hints: [
      'SW1 で <code>show interfaces trunk</code>。「Vlans allowed on trunk」に 20 はある?',
      'R1 で <code>show running-config | section interface</code>。Gi0/0.20 の encapsulation dot1Q の番号は?',
      'PC2 で <code>ipconfig</code>。ゲートウェイは R1 のサブインターフェースのアドレス?',
    ],
    answer: [
      { dev: 'SW1', cli: ['enable', 'configure terminal', 'interface f0/8', 'switchport trunk allowed vlan add 20', 'end'] },
      { dev: 'R1', cli: ['enable', 'configure terminal', 'interface g0/0.20', 'encapsulation dot1Q 20', 'end'] },
      { dev: 'PC2', gui: 'デフォルトゲートウェイを 192.168.20.1 に直す', apply: (d) => { d.gateway = '192.168.20.1'; } },
    ],
  },
  {
    id: 'trouble-ospf',
    kind: '故障',
    level: 3,
    title: 'OSPF のネイバーができない',
    goal: [
      'R1・R2・R3 で OSPF を設定したが、ネイバーができず PC どうしが通信できない',
      '原因は <b>3つ</b>。静的ルートは使わずに直す',
      'ヒントになるコマンド: <code>show ip ospf neighbor</code>、<code>show ip ospf interface brief</code>、<code>show ip protocols</code>、<code>show ip interface brief</code>',
    ],
    build(b) {
      const r = b.chain3();
      b.ip(r.r2, 'Gi0/0', '192.168.2.1', '255.255.255.0');
      b.ip(r.r3, 'Gi0/1', '10.0.23.2', '255.255.255.0');
      b.ospf(r.r1, { routerId: '1.1.1.1', networks: [b.net('192.168.1.0', '0.0.0.255', '0'), b.net('10.0.12.0', '0.0.0.3', '0')], passive: ['Gi0/0', 'Gi0/1'] });
      b.ospf(r.r2, { routerId: '2.2.2.2', networks: [b.net('192.168.2.0', '0.0.0.255', '0'), b.net('10.0.12.0', '0.0.0.3', '1'), b.net('10.0.23.0', '0.0.0.3', '0')], passive: ['Gi0/0'] });
      b.ospf(r.r3, { routerId: '3.3.3.3', networks: [b.net('192.168.3.0', '0.0.0.255', '0'), b.net('10.0.23.0', '0.0.0.255', '0')], passive: ['Gi0/0'] });
      b.link(b.pc('PC1', 520, 400, '192.168.1.10', '255.255.255.0', '192.168.1.1'), 'NIC', r.r1, 'Gi0/0');
      b.link(b.pc('PC2', 800, 330, '192.168.2.10', '255.255.255.0', '192.168.2.1'), 'NIC', r.r2, 'Gi0/0');
      b.link(b.pc('PC3', 1080, 400, '192.168.3.10', '255.255.255.0', '192.168.3.1'), 'NIC', r.r3, 'Gi0/0');
    },
    checks: [
      { label: 'R2 のネイバーが2つ(FULL)', test: (x) => x.nbrs('R2') === 2 },
      { label: 'PC1 → PC2、PC1 → PC3 に ping が通る', test: (x) => x.ping('PC1', 'PC2') && x.ping('PC1', 'PC3') },
      { label: '静的ルートを使っていない', test: (x) => ['R1', 'R2', 'R3'].every((n) => !x.dev(n).staticRoutes.length) },
      { fault: true, label: 'R2 の 10.0.12.0 が area 1 になっていた(R1 は area 0)', test: (x) => x.areaOf('R2', '10.0.12.1') === '0' },
      { fault: true, label: 'R1 の Gi0/1(R2 へのリンク)が passive-interface だった', test: (x) => !x.passive('R1', 'Gi0/1') },
      { fault: true, label: 'R3 Gi0/1 のマスクが /24 だった(R2 側は /30)', test: (x) => x.port('R3', 'Gi0/1').mask === '255.255.255.252' },
    ],
    hints: [
      'R2 で <code>show ip ospf neighbor</code>。ネイバーになれない理由が下に出ます',
      'R1 で <code>show ip protocols</code>。Passive Interface に R2 へのリンクが入っていない?',
      'R3 で <code>show ip interface brief</code> と <code>show running-config | section interface</code>。リンクの両端でマスクがそろっている?',
    ],
    answer: [
      { dev: 'R1', cli: ['enable', 'configure terminal', 'router ospf 1', 'no passive-interface g0/1', 'end'] },
      { dev: 'R2', cli: ['enable', 'configure terminal', 'router ospf 1', 'no network 10.0.12.0 0.0.0.3 area 1', 'network 10.0.12.0 0.0.0.3 area 0', 'end'] },
      { dev: 'R3', cli: ['enable', 'configure terminal', 'interface g0/1', 'ip address 10.0.23.2 255.255.255.252', 'end', 'show ip ospf neighbor'] },
    ],
  },
  {
    id: 'ws3-firewall',
    kind: '業務',
    level: 2,
    title: 'WS3 のファイアウォールで 443 だけ外へ出す',
    goal: [
      'PC1 は WS3 → 衛星 → インターネットにつながっている(DHCP)',
      'WS3 のファイアウォールで、PC1 から外へ出る TCP は <b>443(HTTPS)だけ</b>にする。80(HTTP)や 853 などは止める',
      'DNS(UDP 53)と ping は使えるままにする',
      'PC1 のコマンドプロンプトで <code>tnc www.google.com -Port 443</code> / <code>-Port 80</code> を試して確認',
    ],
    build(b) {
      const inet = b.add('internet', 1100, 120, 'インターネット');
      const sat = b.add('satellite', 850, 80, '衛星');
      const ws3 = b.add('ws3', 750, 260, 'WS3-1');
      const pc = b.pc('PC1', 620, 430);
      pc.ipMode = 'dhcp';
      b.link(pc, 'NIC', ws3, 'LAN');
      b.link(ws3, 'アンテナ', sat, '端末側');
      b.link(sat, '地上局側', inet, '回線');
    },
    checks: [
      { label: 'ファイアウォールが有効', test: (x) => x.dev('WS3-1').ws3.firewall.enabled },
      { label: 'TCP 443(www.google.com)は通る', test: (x) => x.tcp('PC1', '142.250.196.100', 443) },
      { label: 'TCP 80(www.google.com)は止まる', test: (x) => !x.tcp('PC1', '142.250.196.100', 80) },
      { label: 'TCP 853(8.8.8.8)も止まる(443 以外は全部)', test: (x) => !x.tcp('PC1', '8.8.8.8', 853) },
      { label: 'DNS の名前解決はできる', test: (x) => x.dns('PC1', 'www.google.com') },
      { label: 'ping 8.8.8.8 は通る', test: (x) => x.pingIp('PC1', '8.8.8.8') },
    ],
    hints: [
      'WS3 をクリック → 設定パネルの「ファイアウォール」。ルールは<b>上から順に</b>見て、最初に当たったものが使われます',
      '1行目に「TCP・許可・ポート 443」、2行目に「TCP・拒否・ポート空欄(全部)」',
      'IP の欄を空にすると「すべて」の意味になります。ping(ICMP)と DNS(UDP)は TCP のルールに当たりません',
    ],
    answer: [
      {
        dev: 'WS3-1',
        gui: 'ファイアウォールを有効にして、ルール1: TCP・許可・ポート 443〜443、ルール2: TCP・拒否・ポート空欄(IP はどちらも空欄)',
        apply: (d) => {
          d.ws3.firewall.enabled = true;
          d.ws3.firewall.rules = [
            { protocol: 'TCP', action: 'allow', srcStart: '', srcEnd: '', dstStart: '', dstEnd: '', portStart: 443, portEnd: 443 },
            { protocol: 'TCP', action: 'deny', srcStart: '', srcEnd: '', dstStart: '', dstEnd: '', portStart: 0, portEnd: 0 },
          ];
        },
      },
    ],
  },
];

// ---- 構成を作るヘルパー ----
function exBuilder(ids) {
  const port = (dev, name) => dev.ports.find((p) => p.name === name);
  const b = {
    add(type, x, y, name) {
      const d = createDevice(type, x, y, name);
      ids[name] = d.id;
      return d;
    },
    pc(name, x, y, ip = '', mask = '', gw = '') {
      const d = b.add('pc', x, y, name);
      Object.assign(d.ports[0], { ip, mask });
      d.gateway = gw;
      return d;
    },
    sw: (name, x, y) => b.add('switch', x, y, name),
    router: (name, x, y) => b.add('router', x, y, name),
    port,
    link(a, ap, c, cp) {
      connectPorts(a, port(a, ap).id, c, port(c, cp).id);
    },
    ip(dev, pname, ip, mask) {
      Object.assign(port(dev, pname), { ip, mask });
    },
    vlan(sw, id, name) {
      if (!sw.vlans.some((v) => v.id === id)) sw.vlans.push({ id, name });
      sw.vlans.sort((p, q) => p.id - q.id);
    },
    access(sw, pname, vlan) {
      Object.assign(port(sw, pname), { mode: 'access', accessVlan: vlan });
    },
    trunk(sw, pname, allowed = 'all', native = 1) {
      Object.assign(port(sw, pname), { mode: 'trunk', allowedVlans: allowed, nativeVlan: native });
    },
    subif(r, pname, num, vlan, ip, mask) {
      r.subinterfaces.push({ id: `sub${idCounter++}`, parentPort: port(r, pname).id, num, vlan, ip, mask });
    },
    net: (network, wildcard, area) => ({ network, wildcard, area }),
    ospf(r, cfg) {
      r.ospf = Object.assign({ pid: 1, routerId: '', networks: [], passive: [], defaultOriginate: false }, cfg);
    },
    // R1 ─ R2 ─ R3(リンクは /30。LAN 側は 192.168.1.1 / 192.168.3.1)
    chain3() {
      const r1 = b.router('R1', 560, 180);
      const r2 = b.router('R2', 800, 120);
      const r3 = b.router('R3', 1040, 180);
      b.link(r1, 'Gi0/1', r2, 'Gi0/1');
      b.link(r2, 'Gi0/2', r3, 'Gi0/1');
      b.ip(r1, 'Gi0/0', '192.168.1.1', '255.255.255.0');
      b.ip(r1, 'Gi0/1', '10.0.12.1', '255.255.255.252');
      b.ip(r2, 'Gi0/1', '10.0.12.2', '255.255.255.252');
      b.ip(r2, 'Gi0/2', '10.0.23.1', '255.255.255.252');
      b.ip(r3, 'Gi0/1', '10.0.23.2', '255.255.255.252');
      b.ip(r3, 'Gi0/0', '192.168.3.1', '255.255.255.0');
      return { r1, r2, r3 };
    },
  };
  return b;
}

// ---- 採点用のヘルパー(機器は問題を作ったときの名前で引く。hostname で名前を変えても大丈夫) ----
function exContext(ids) {
  const N = window.NetLogic;
  const dev = (name) => state.devices.find((d) => d.id === ids[name]);
  const port = (name, pname) => dev(name).ports.find((p) => p.name === pname);
  const all = () => [state.devices, state.connections];
  const x = {
    dev,
    port,
    hostIp: (name, ip, mask) => port(name, 'NIC').ip === ip && port(name, 'NIC').mask === mask,
    ping: (a, c) => N.pingCheck(...all(), dev(a).id, dev(c).id).success,
    pingIp: (a, ip) => N.pingIp(...all(), dev(a).id, ip, 1).success,
    tcp: (a, ip, p) => N.tcpTest(...all(), dev(a).id, ip, p).success,
    dns: (a, name) => Boolean(N.nslookup(...all(), dev(a).id, name).success),
    vlanName: (sw, id) => ((dev(sw).vlans.find((v) => v.id === id) || {}).name || ''),
    access: (sw, pname, vlan) => port(sw, pname).mode === 'access' && port(sw, pname).accessVlan === vlan,
    trunk: (sw, pname) => port(sw, pname).mode === 'trunk',
    allowed(sw, pname) {
      const s = N.parseVlanList(port(sw, pname).allowedVlans);
      return s === 'all' || !s ? String(s) : [...s].sort((p, q) => p - q).join(',');
    },
    allowsVlan(sw, pname, vlan) {
      const s = N.parseVlanList(port(sw, pname).allowedVlans);
      return s === 'all' || Boolean(s && s.has(vlan));
    },
    subif: (r, vlan, ip, mask) => dev(r).subinterfaces.some((s) => s.vlan === vlan && s.ip === ip && s.mask === mask),
    route: (r, network, mask, nextHop) => dev(r).staticRoutes.some((s) => s.network === network && s.mask === mask && (!nextHop || s.nextHop === nextHop)),
    rid: (r) => N.ospfInfo(...all(), dev(r).id).routerId,
    nbrs: (r) => N.ospfInfo(...all(), dev(r).id).neighbors.length,
    passive: (r, ifName) => Boolean(dev(r).ospf && (dev(r).ospf.passive || []).includes(ifName)),
    areaOf(r, ip) {
      const o = dev(r).ospf;
      const n = o && o.networks.find((k) => N.wildcardMatch(ip, k.network, k.wildcard));
      return n ? String(n.area) : null;
    },
    svi: (sw, vlan, ip, mask) => dev(sw).svis.some((v) => v.vlan === vlan && v.ip === ip && v.mask === mask && !v.shutdown),
  };
  return x;
}

// ---- 画面 ----
let exActive = null; // { id, ids, hint, showAnswer, results }

function exStore() {
  try {
    return JSON.parse(localStorage.getItem(EXERCISE_STORE)) || {};
  } catch (e) {
    return {};
  }
}

function exSave(patch) {
  const s = Object.assign(exStore(), patch);
  try {
    localStorage.setItem(EXERCISE_STORE, JSON.stringify(s));
  } catch (e) { /* 保存できなくても続ける */ }
}

function exFind(id) {
  return EXERCISES.find((e) => e.id === id);
}

function exStars(n) {
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

function openExerciseList() {
  const cleared = new Set(exStore().cleared || []);
  const modal = document.getElementById('ex-list-modal');
  const rows = EXERCISES.map((e, i) => `
    <button class="ex-item" data-id="${e.id}">
      <span class="ex-num">${i + 1}</span>
      <span class="ex-kind kind-${e.kind}">${e.kind}</span>
      <span class="ex-title">${escapeHtml(e.title)}</span>
      <span class="ex-level" title="難しさ">${exStars(e.level)}</span>
      <span class="ex-done">${cleared.has(e.id) ? '✅' : ''}</span>
    </button>`).join('');
  modal.querySelector('.ex-list').innerHTML = rows;
  modal.classList.remove('hidden');
  modal.querySelectorAll('.ex-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      modal.classList.add('hidden');
      startExercise(btn.dataset.id);
    });
  });
}

async function startExercise(id, skipConfirm) {
  const ex = exFind(id);
  if (!ex) return;
  if (!skipConfirm && state.devices.length > 0
    && !(await askConfirm(`今の構成を破棄して、練習問題「${ex.title}」を読み込みますか？(必要なら先に「書き出し」で保存してください)`, '問題を読み込む'))) return;
  state = { devices: [], connections: [] };
  idCounter = 1;
  selectedDeviceId = null;
  pendingPort = null;
  pendingPingDevice = null;
  Object.keys(consoleState).forEach((k) => delete consoleState[k]);
  const ids = {};
  ex.build(exBuilder(ids));
  if (typeof refreshDhcp === 'function') refreshDhcp();
  exActive = { id, ids, hint: 0, showAnswer: false, results: null };
  exSave({ active: { id, ids } });
  setMode('select');
  render();
  renderExercisePanel();
  const wrap = document.getElementById('canvas-wrap');
  if (wrap) wrap.scrollTo(0, 0);
  autoSave();
  log(`📝 練習問題「${ex.title}」を読み込みました。左上の問題文を見ながら設定して、「採点」を押してください`);
}

function gradeExercise() {
  const ex = exFind(exActive.id);
  if (typeof refreshDhcp === 'function') refreshDhcp();
  const ctx = exContext(exActive.ids);
  exActive.results = ex.checks.map((c) => {
    try {
      return Boolean(c.test(ctx));
    } catch (e) {
      return false;
    }
  });
  const ok = exActive.results.filter(Boolean).length;
  if (ok === ex.checks.length) {
    const cleared = new Set(exStore().cleared || []);
    cleared.add(ex.id);
    exSave({ cleared: [...cleared] });
    log(`🎉 練習問題「${ex.title}」クリア!`);
  } else {
    log(`📝 採点: ${ok} / ${ex.checks.length}`);
  }
  renderExercisePanel();
}

function exAnswerText(ex) {
  return ex.answer.map((a) => (a.cli ? `${a.dev}:\n${a.cli.map((c) => `  ${c}`).join('\n')}` : `${a.dev}: ${a.gui}`)).join('\n\n');
}

function exitExercise() {
  exActive = null;
  exSave({ active: null });
  renderExercisePanel();
}

function renderExercisePanel() {
  let panel = document.getElementById('ex-panel');
  if (!exActive) {
    if (panel) panel.remove();
    return;
  }
  const ex = exFind(exActive.id);
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'ex-panel';
    panel.className = 'ex-panel';
    document.querySelector('.main').appendChild(panel);
  }
  const res = exActive.results;
  const total = ex.checks.length;
  const passed = res ? res.filter(Boolean).length : 0;
  let html = `<div class="ex-head">
    <span class="ex-kind kind-${ex.kind}">${ex.kind}</span>
    <b class="ex-head-title">${escapeHtml(ex.title)}</b>
    <button class="ex-min" title="たたむ/ひらく">${exActive.min ? '▢' : '－'}</button>
    <button class="ex-close" title="問題を終わる">×</button>
  </div>`;
  if (!exActive.min) {
    html += '<div class="ex-body">';
    html += `<ol class="ex-goal">${ex.goal.map((g) => `<li>${g}</li>`).join('')}</ol>`;
    html += `<div class="ex-actions">
      <button class="ex-grade primary">✔ 採点</button>
      <button class="ex-hint"${exActive.hint >= ex.hints.length ? ' disabled' : ''}>💡 ヒント (${exActive.hint}/${ex.hints.length})</button>
      <button class="ex-answer-btn">📖 解答例</button>
      <button class="ex-reset">↺ 最初から</button>
      <button class="ex-list-btn">一覧</button>
    </div>`;
    if (res) {
      html += `<div class="ex-score${passed === total ? ' clear' : ''}">${passed === total ? '🎉 クリア! ' : ''}${passed} / ${total}</div>`;
      html += '<ul class="ex-results">';
      ex.checks.forEach((c, i) => {
        const label = c.fault && !res[i] ? `原因${ex.checks.slice(0, i + 1).filter((k) => k.fault).length}: ？(まだ見つかっていません)` : c.label;
        html += `<li class="${res[i] ? 'ok' : 'ng'}">${res[i] ? '○' : '×'} ${escapeHtml(label)}</li>`;
      });
      html += '</ul>';
    } else {
      html += '<ul class="ex-results pending">';
      ex.checks.forEach((c, i) => {
        const label = c.fault ? `原因${ex.checks.slice(0, i + 1).filter((k) => k.fault).length}: ？` : c.label;
        html += `<li>・${escapeHtml(label)}</li>`;
      });
      html += '</ul>';
    }
    if (exActive.hint > 0) {
      html += `<div class="ex-hints">${ex.hints.slice(0, exActive.hint).map((h, i) => `<p>💡${i + 1}. ${h}</p>`).join('')}</div>`;
    }
    if (exActive.showAnswer) {
      html += `<pre class="ex-answer">${escapeHtml(exAnswerText(ex))}</pre>`;
    }
    html += '</div>';
  }
  panel.innerHTML = html;
  panel.querySelector('.ex-min').addEventListener('click', () => {
    exActive.min = !exActive.min;
    renderExercisePanel();
  });
  panel.querySelector('.ex-close').addEventListener('click', async () => {
    if (await askConfirm('練習問題を終わりますか？(構成はそのまま残ります)', '終わる')) exitExercise();
  });
  if (exActive.min) return;
  panel.querySelector('.ex-grade').addEventListener('click', gradeExercise);
  panel.querySelector('.ex-hint').addEventListener('click', () => {
    exActive.hint = Math.min(ex.hints.length, exActive.hint + 1);
    renderExercisePanel();
  });
  panel.querySelector('.ex-answer-btn').addEventListener('click', async () => {
    if (!exActive.showAnswer && !(await askConfirm('解答例を表示しますか？', '表示する'))) return;
    exActive.showAnswer = !exActive.showAnswer;
    renderExercisePanel();
  });
  panel.querySelector('.ex-reset').addEventListener('click', async () => {
    if (await askConfirm('この問題を最初の状態に戻しますか？(今の設定は消えます)', '最初から')) startExercise(exActive.id, true);
  });
  panel.querySelector('.ex-list-btn').addEventListener('click', openExerciseList);
}

// 別の構成を読み込んだら、問題の表示を終わる
function exWatchTopology() {
  if (!exActive) return;
  const ids = Object.values(exActive.ids);
  if (!state.devices.some((d) => ids.includes(d.id))) exitExercise();
}

function initExercises() {
  const modal = document.createElement('div');
  modal.id = 'ex-list-modal';
  modal.className = 'modal hidden';
  modal.innerHTML = `<div class="modal-box ex-list-box">
    <p id="ex-list-title"><b>📝 練習問題</b>(CCNA の範囲。選ぶと構成が読み込まれます)</p>
    <div class="ex-list"></div>
    <div class="modal-actions"><button class="ex-list-close">閉じる</button></div>
  </div>`;
  document.body.appendChild(modal);
  modal.querySelector('.ex-list-close').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') modal.classList.add('hidden');
  });
  document.getElementById('btn-exercises').addEventListener('click', openExerciseList);

  const baseRender = render;
  render = function renderWithExercise(...args) {
    baseRender.apply(this, args);
    exWatchTopology();
  };

  const saved = exStore().active;
  if (saved && exFind(saved.id) && state.devices.some((d) => Object.values(saved.ids).includes(d.id))) {
    exActive = { id: saved.id, ids: saved.ids, hint: 0, showAnswer: false, results: null };
    renderExercisePanel();
  }
}

document.addEventListener('DOMContentLoaded', initExercises);
