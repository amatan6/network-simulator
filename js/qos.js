/*
 * qos.js
 * QoS(急ぐ通信を優先する)の計算とシミュレーション。DOM は触らない
 *
 *   PC・サーバー  device.traffic = [{ kind: voice | video | web | file, ip, kbps, mark(端末が DSCP を付けるか) }]  流し続ける通信
 *   ルーター      device.qos = { classes: [{ name, any, matches: [{ kind: acl | dscp | proto | any, val }] }], policies: [{ name, classes: [{ name, ... }] }] }
 *                 port.qosIn / port.qosOut = ポリシーの名前(service-policy)
 *   スイッチ      device.mlsQos(mls qos)、port.qosTrust(DSCP を信じる)、port.qosTrustPhone(電話がいるときだけ。js/voice.js)、port.prioOut(priority-queue out)
 *   共通          port.speed = 10 | 100 | 1000(speed。無ければ自動)
 *
 * 時間は進まないので、「流し続けたら、どの線がどれだけ混んで、だれの分が捨てられるか」を割合で計算する。
 * 混んだ線では、入りきらない分が捨てられる。優先の設定が無ければ、大事な通信もほかと同じ割合で捨てられる
 */

const DSCP_NAMES = {
  default: 0, cs1: 8, af11: 10, af12: 12, af13: 14, cs2: 16, af21: 18, af22: 20, af23: 22, cs3: 24, af31: 26, af32: 28, af33: 30,
  cs4: 32, af41: 34, af42: 36, af43: 38, cs5: 40, ef: 46, cs6: 48, cs7: 56,
};
const TRAFFIC_KINDS = {
  voice: { label: '音声通話(IP 電話)', short: '音声', proto: 'udp', port: 16384, dscp: 46, bytes: 200, kbps: 2000 },
  video: { label: 'ビデオ会議', short: 'ビデオ', proto: 'udp', port: 20000, dscp: 34, bytes: 1200, kbps: 3000 },
  web: { label: 'Web を見る', short: 'Web', proto: 'tcp', port: 80, dscp: 0, bytes: 1500, kbps: 2000 },
  file: { label: 'ファイルのコピー', short: 'ファイル', proto: 'tcp', port: 445, dscp: 0, bytes: 1500, kbps: 20000 },
};
// match protocol で見分けられる通信(NBAR)
const QOS_PROTOCOLS = {
  rtp: (p) => p.proto === 'udp' && p.dstPort >= 16384 && p.dstPort <= 32767,
  http: (p) => p.proto === 'tcp' && p.dstPort === 80,
  'secure-http': (p) => p.proto === 'tcp' && p.dstPort === 443,
  ftp: (p) => p.proto === 'tcp' && (p.dstPort === 21 || p.dstPort === 20),
  cifs: (p) => p.proto === 'tcp' && p.dstPort === 445,
  ip: () => true,
};
const VOICE_DELAY_MAX = 150; // ミリ秒。片道でこれより遅いと、会話がずれる
const QOS_LOSS_MAX = 0.01;

function normalizeQos(device) {
  if (device.type === 'router') device.qos = Object.assign({ classes: [], policies: [] }, device.qos);
  if (device.type === 'switch') device.mlsQos = Boolean(device.mlsQos);
  if (device.type === 'pc' || device.type === 'server') device.traffic = Array.isArray(device.traffic) ? device.traffic : [];
}

function dscpText(n) {
  const name = Object.keys(DSCP_NAMES).find((k) => DSCP_NAMES[k] === n);
  return name ? `${name} (${n})` : String(n);
}

// "ef" "46" "af41" → 数字(分からなければ null)
function dscpOf(word) {
  const w = String(word || '').toLowerCase();
  if (/^\d{1,2}$/.test(w)) return Number(w) <= 63 ? Number(w) : null;
  return w in DSCP_NAMES ? DSCP_NAMES[w] : null;
}

// ---- 線の速さ ----

// そのポートだけで見た、いちばん速い速さ(kbps)。電波や衛星の区間は数えない
function portMaxKbps(dev, port) {
  if (!port || dev.type === 'satellite' || dev.type === 'internet') return Infinity;
  if (port.speed) return port.speed * 1000;
  return /^Fa/.test(port.name) ? 100000 : 1000000;
}

function linkKbps(net, fromKey, toKey) {
  const [a, b] = [fromKey, toKey].map((k) => ({ dev: net.deviceMap.get(deviceIdFromPortKey(k)), port: getPort(net, k).port }));
  if (!a.port || !b.port || portIdFromPortKey(fromKey) === 'wlan' || portIdFromPortKey(toKey) === 'wlan') return Infinity;
  if ([a.dev, b.dev].some((d) => isHost(d) && d.conn === 'wifi')) return Infinity;
  return Math.min(portMaxKbps(a.dev, a.port), portMaxKbps(b.dev, b.port));
}

// ---- 分ける(class-map)----

function qosMatch(device, m, pkt, dscp) {
  if (m.kind === 'any') return true;
  if (m.kind === 'dscp') return m.val.includes(dscp);
  if (m.kind === 'proto') return Boolean(QOS_PROTOCOLS[m.val]) && QOS_PROTOCOLS[m.val](pkt);
  const v = aclEvaluate(device, m.val, pkt);
  return v.permit && !v.missing;
}

// このパケットが、ポリシーのどのクラスに入るか(上から順。どれでもなければ class-default)
function qosClassOf(device, policy, pkt, dscp) {
  for (const pc of policy.classes) {
    if (pc.name === 'class-default') continue;
    const cm = device.qos.classes.find((c) => c.name === pc.name);
    if (cm && cm.matches.length && cm.matches[cm.any ? 'some' : 'every']((m) => qosMatch(device, m, pkt, dscp))) return pc;
  }
  return policy.classes.find((c) => c.name === 'class-default') || { name: 'class-default' };
}

const qosPolicy = (device, name) => (name && device.qos ? device.qos.policies.find((p) => p.name === name) || null : null);

// priority / bandwidth の「○○ kbps」。percent はその線の速さに対する割合
function qosRate(spec, cap) {
  if (!spec) return 0;
  return spec.kbps || (Number.isFinite(cap) ? (cap * spec.percent) / 100 : 0);
}

// ---- 並べる(出口の行列)----

// 大きさ want の並びに、cap を分ける。weights の比で配り、余った分は足りない所へ回す
function qosShare(want, cap, weights) {
  const got = want.map(() => 0);
  let left = cap;
  let open = want.map((_, i) => i).filter((i) => want[i] > 0);
  while (open.length && left > 0.001) {
    const sum = open.reduce((a, i) => a + weights[i], 0);
    const full = open.filter((i) => want[i] <= (left * weights[i]) / sum + 0.001);
    if (!full.length) {
      open.forEach((i) => { got[i] = (left * weights[i]) / sum; });
      break;
    }
    full.forEach((i) => { got[i] = want[i]; });
    left -= full.reduce((a, i) => a + want[i], 0);
    open = open.filter((i) => !full.includes(i));
  }
  return got;
}

const qosSum = (list, key) => list.reduce((a, x) => a + x[key], 0);

/**
 * 1つの出口で、流れてきた通信(list の off)をどれだけ通せるか決めて、got と wait(ミリ秒)を入れる
 * @returns { off, got, cong(混んでいるか), queues: [{ name, off, got, wait, kind }] }
 */
function qosQueue(list, cap, policy, prioOut) {
  const ser = Number.isFinite(cap) ? 12000 / cap : 0; // 1500 バイトを送り出す時間(ミリ秒)
  // クラスごとの行列に分ける。帯域の指定が無いクラスは、class-default の行列に一緒に並ぶ
  const queues = [];
  const queueOf = (x) => {
    const c = x.cls;
    const own = c && (c.priority || c.bandwidth || c.fair || c.shape);
    const name = prioOut ? (x.dscp >= 40 && x.dscp <= 47 ? 'priority' : 'class-default') : own ? c.name : 'class-default';
    let q = queues.find((y) => y.name === name);
    if (!q) {
      q = { name, items: [], cfg: own ? c : (policy && policy.classes.find((y) => y.name === 'class-default')) || {}, prio: prioOut ? name === 'priority' : Boolean(own && c.priority) };
      queues.push(q);
    }
    return q;
  };
  list.forEach((x) => {
    x.in = x.off;
    queueOf(x).items.push(x);
  });
  // police: 決めた速さを超えた分は、混んでいなくても捨てる
  const byClass = new Map();
  list.forEach((x) => { if (x.cls && x.cls.police) byClass.set(x.cls, [...(byClass.get(x.cls) || []), x]); });
  byClass.forEach((xs, c) => {
    const sum = qosSum(xs, 'off');
    if (sum > c.police) xs.forEach((x) => { x.in = (x.off * c.police) / sum; });
  });
  queues.forEach((q) => {
    q.want = qosSum(q.items, 'in');
    if (q.cfg.shape) q.want = Math.min(q.want, q.cfg.shape);
  });
  const want = qosSum(queues, 'want');
  const cong = want > cap * 1.0001;
  if (!cong) queues.forEach((q) => { q.got = q.want; });
  else {
    let left = cap;
    queues.filter((q) => q.prio).forEach((q) => {
      q.got = Math.min(q.want, prioOut ? left : qosRate(q.cfg.priority, cap), left);
      left -= q.got;
    });
    const rest = queues.filter((q) => !q.prio);
    const spoken = policy ? policy.classes.reduce((a, c) => a + qosRate(c.priority, cap) + (c.bandwidth && !c.bandwidth.remaining ? qosRate(c.bandwidth, cap) : 0), 0) : 0;
    const spare = Math.max(cap - spoken, cap * 0.01);
    const weights = rest.map((q) => (q.cfg.bandwidth ? (q.cfg.bandwidth.remaining ? (spare * q.cfg.bandwidth.remaining) / 100 : qosRate(q.cfg.bandwidth, cap)) : spare) || 1);
    qosShare(rest.map((q) => q.want), left, weights).forEach((g, i) => { rest[i].got = g; });
  }
  queues.forEach((q) => {
    const sum = qosSum(q.items, 'in');
    const short = q.got < sum * 0.9999;
    const parts = q.cfg.fair && !q.prio ? qosShare(q.items.map((x) => x.in), q.got, q.items.map(() => 1)) : q.items.map((x) => (sum ? (x.in * q.got) / sum : 0));
    q.items.forEach((x, i) => {
      x.got = parts[i];
      const cut = x.got < x.in * 0.9999;
      if (q.prio) x.wait = ser * 2;
      else if (short && (cut || !q.cfg.fair)) x.wait = ((policy ? 64 : 40) * 12000) / Math.max(q.got, 1);
      else x.wait = cong ? ser * 4 : ser;
    });
  });
  return {
    off: qosSum(list, 'off'), got: qosSum(list, 'got'), cong,
    queues: queues.map((q) => ({ name: q.name, prio: q.prio, off: qosSum(q.items, 'off'), got: qosSum(q.items, 'got') })),
  };
}

// ---- 全部の通信を流してみる ----

function trafficPkt(src, row) {
  const k = TRAFFIC_KINDS[row.kind];
  return { proto: k.proto, src, dst: row.ip, srcPort: 49152, dstPort: k.port, reply: false };
}

/**
 * 通信1つの通り道と、途中で通る入口・出口
 * steps: [{ out: 出口か, key, devId, dscp(判定に使う印), after(出て行くときの印), cls, policy }]
 */
function qosFlow(net, devices, connections, host, row, index) {
  const kind = TRAFFIC_KINDS[row.kind];
  const f = { hostId: host.id, index, row, kind, ok: false, why: '', steps: [], path: null };
  if (!isValidIp(row.ip)) return { ...f, why: '宛先の IP アドレスがありません' };
  if (!(row.kbps > 0)) return { ...f, why: '量がありません' };
  const { result: r, trace } = simRun(() => hostUdp(devices, connections, host, row.ip, { proto: kind.proto, port: kind.port }));
  const cut = trace.findIndex((t) => t.start === 'reply');
  const go = cut < 0 ? trace : trace.slice(0, cut);
  Object.assign(f, { path: r.portPath || null, trace: go, seenIp: r.srcIp });
  if (r.self) return { ...f, why: `${row.ip} は自分自身のアドレスです` };
  if (cut < 0 || (kind.proto === 'tcp' && !r.success)) return { ...f, why: String(r.message || '').replace(/^往路\(Echo Request\)失敗: /, '').replace('応答(Echo Reply)', '応答') };
  f.ok = true;
  const pkts = new Map(go.filter((t) => t.outIf && t.pkt).map((t) => [t.dev, t.pkt]));
  let dscp = row.mark ? kind.dscp : 0;
  f.dscp = dscp;
  const txs = simTxOf(net, r.portPath || []);
  txs.forEach((tx, i) => {
    const dev = net.deviceMap.get(deviceIdFromPortKey(tx.from));
    const pkt = pkts.get(dev.id) || trafficPkt(r.srcIp, row);
    if (i > 0) { // この機器に入ってきたところ
      const key = txs[i - 1].to;
      const { port } = getPort(net, key);
      const st = { out: false, key, devId: dev.id, dscp, after: dscp };
      if (dev.type === 'switch' && dev.mlsQos && port && port.qosTrust && port.qosTrustPhone && dscp && !phoneSeen(net, dev, port)) Object.assign(st, { after: 0, why: 'mls qos trust device cisco-phone が入っていて、このポートに IP 電話が見えない(CDP)ので、印を信じずに 0 に書き換える' });
      if (dev.type === 'switch' && dev.mlsQos && port && !port.qosTrust && dscp) Object.assign(st, { after: 0, why: 'mls qos が入っていて、このポートの印を信じていない(mls qos trust dscp が無い)ので、0 に書き換える' });
      const policy = dev.type === 'router' && port ? qosPolicy(dev, port.qosIn) : null;
      if (policy) {
        const cls = qosClassOf(dev, policy, trafficPkt(r.srcIp, row), dscp);
        Object.assign(st, { policy, cls, after: cls.set == null ? dscp : cls.set });
      }
      dscp = st.after;
      if (st.policy || st.why) f.steps.push(st);
    }
    const { port } = getPort(net, tx.from);
    const policy = dev.type === 'router' && port ? qosPolicy(dev, port.qosOut) : null;
    const cls = policy ? qosClassOf(dev, policy, pkt, dscp) : null;
    const after = cls && cls.set != null ? cls.set : dscp;
    f.steps.push({ out: true, key: tx.from, peer: tx.to, devId: dev.id, dscp, after, policy, cls, cap: linkKbps(net, tx.from, tx.to), prioOut: dev.type === 'switch' && dev.mlsQos && Boolean(port && port.prioOut) });
    dscp = after;
  });
  f.lastDscp = dscp;
  return f;
}

/**
 * 全部の PC・サーバーの通信を同時に流したときの結果
 * @returns { flows: [...], ports: Map(ポートのキー → { cap, off, got, cong, queues, policy, items }), inputs: Map }
 */
function qosRun(devices, connections) {
  const flows = [];
  const ports = new Map();
  const inputs = new Map();
  const hosts = devices.filter((d) => isHost(d) && (d.traffic || []).length);
  if (!hosts.length) return { flows, ports, inputs };
  const net = makeNet(devices, connections);
  hosts.forEach((h) => h.traffic.forEach((row, i) => flows.push(qosFlow(net, devices, connections, h, row, i))));
  const live = flows.filter((f) => f.ok);
  live.forEach((f) => f.steps.forEach((s, i) => {
    Object.assign(s, { flow: f, at: i, off: f.row.kbps, got: f.row.kbps, wait: 0 });
    const map = s.out ? ports : inputs;
    if (!map.has(s.key)) map.set(s.key, { key: s.key, devId: s.devId, cap: s.out ? s.cap : Infinity, policy: s.policy, prioOut: s.prioOut, items: [] });
    map.get(s.key).items.push(s);
  }));
  // 手前で捨てられた分は、次の線には流れない。変わらなくなるまで、順に計算し直す
  for (let turn = 0; turn < 20; turn++) {
    let moved = 0;
    [...inputs.values(), ...ports.values()].forEach((p) => Object.assign(p, qosQueue(p.items, p.cap, p.policy, p.prioOut)));
    live.forEach((f) => f.steps.forEach((s, i) => {
      const off = i ? f.steps[i - 1].got : f.row.kbps;
      moved = Math.max(moved, Math.abs(off - s.off));
      s.off = off;
    }));
    if (moved < 0.5) break;
  }
  live.forEach((f) => {
    const last = f.steps[f.steps.length - 1];
    f.got = last ? last.got : f.row.kbps;
    f.loss = Math.max(0, 1 - f.got / f.row.kbps);
    if (f.loss < 0.0005) f.loss = 0;
    f.delay = f.steps.reduce((a, s) => a + s.wait, 0);
    Object.assign(f, qosVerdict(f));
  });
  flows.filter((f) => !f.ok).forEach((f) => Object.assign(f, { got: 0, loss: 1, delay: 0, good: false, text: '届かない' }));
  return { flows, ports, inputs };
}

function kbpsText(k) {
  return k >= 1000 ? `${(k / 1000).toFixed(k >= 10000 || k % 1000 === 0 ? 0 : 1)} Mbps` : `${Math.round(k)} kbps`;
}

// 使う人から見て、どうなるか
function qosVerdict(f) {
  const pct = `${(f.loss * 100).toFixed(f.loss < 0.1 ? 1 : 0)}%`;
  if (f.kind.proto === 'udp') {
    if (f.loss > QOS_LOSS_MAX) return { good: false, text: f.row.kind === 'voice' ? `音声が途切れる(${pct} が捨てられる)` : `映像が乱れる(${pct} が捨てられる)` };
    if (f.delay > VOICE_DELAY_MAX) return { good: false, text: `遅れる(片道 ${Math.round(f.delay)} ミリ秒)` };
    return { good: true, text: `${f.row.kind === 'voice' ? 'きれいに聞こえる' : 'なめらかに映る'}(待ち時間 ${f.delay < 10 ? f.delay.toFixed(1) : Math.round(f.delay)} ミリ秒)` };
  }
  return f.loss > QOS_LOSS_MAX ? { good: true, slow: true, text: `届くが遅い(${kbpsText(f.got)}。入りきらない分は送り直す)` } : { good: true, text: `そのままの速さで届く(${kbpsText(f.got)})` };
}

// ---- シミュレーション ----

function simFlow(net, b, o) {
  const host = net.deviceMap.get(o.srcId);
  const res = qosRun(net.devices, net.connections);
  const f = res.flows.find((x) => x.hostId === o.srcId && x.index === o.index);
  if (!f) return { success: false, message: 'その通信はありません' };
  const name = (key) => simPortName(net, key);
  const from = b.events.length;
  b.walk({
    type: f.kind.proto === 'udp' ? 'RTP' : 'TCP', proto: f.kind.proto === 'udp' ? 'UDP(17)' : 'TCP(6)', path: f.path || [portKey(host.id, host.ports[0].id)],
    pkt: { src: f.seenIp || '0.0.0.0', dst: f.row.ip || '0.0.0.0' }, trace: simPhaseTrace(f.trace || [], f.kind.proto, false),
    info: f.kind.label, flow: 'qos-go', l4: [['送信元ポート', 49152], ['宛先ポート', f.kind.port]],
    okNote: `届いた。${f.text}`, fail: f.ok ? '' : f.why,
  });
  if (!f.ok) return { success: false, message: f.why };
  const outs = f.steps.filter((s) => s.out);
  b.events.slice(from).filter((e) => e.flow === 'qos-go' && !e.drop).forEach((e) => {
    const mine = outs.find((s) => s.key === e.from.key);
    if (mine) e.l4 = [...e.l4, ['優先度の印(DSCP。IP ヘッダーの中)', dscpText(mine.after)]];
    const notes = [];
    f.steps.filter((s) => s.devId === e.to.id && s.devId !== host.id).forEach((s) => {
      if (!s.out) {
        if (s.why) notes.push(`DSCP ${dscpText(s.dscp)}: ${s.why}`);
        else if (s.after !== s.dscp) notes.push(`${name(s.key)} のポリシー ${s.policy.name}: クラス ${s.cls.name} なので、DSCP を ${dscpText(s.after)} に書き換える`);
        return;
      }
      const p = res.ports.get(s.key);
      if (s.after !== s.dscp) notes.push(`DSCP を ${dscpText(s.after)} に書き換える`);
      if (!p.cong) {
        if (s.policy) notes.push(`${name(s.key)} のクラス ${s.cls.name}。空いているので、すぐ出せる`);
        return;
      }
      const lost = s.off ? 1 - s.got / s.off : 0;
      const how = s.prioOut ? (s.dscp >= 40 && s.dscp <= 47 ? '優先の行列で先に出す' : '優先ではない行列に並ぶ') : !s.policy ? '優先の設定が無いので、来た順に並ぶ' : s.cls.priority ? `クラス ${s.cls.name} の優先の行列(LLQ)で先に出す` : `クラス ${s.cls.name} の行列に並ぶ`;
      notes.push(`出口の ${name(s.key)} は混んでいる(${kbpsText(p.off)} が来て、${kbpsText(p.cap)} しか出せない)。${how}${lost > 0.001 ? `。${Math.round(lost * 100)}% が捨てられる` : ''}`);
    });
    if (notes.length) e.note = `${e.note}。${notes.join('。')}`;
  });
  return { success: f.good, message: f.text };
}

Object.assign(window.NetLogic, {
  DSCP_NAMES, TRAFFIC_KINDS, QOS_PROTOCOLS, dscpOf, dscpText, qosRun, qosRate, kbpsText, linkKbps,
});
