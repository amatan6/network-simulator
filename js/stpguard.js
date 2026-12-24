// STP の守り: PortFast の既定・BPDU ガード・BPDU フィルター・ルートガード・ループガード(判定だけ。画面は js/stpguard-ui.js)
// ポートの設定は port.stp(Port-channel は po.stp)、機器全体の既定は device.stp に入れる
//   port.stp:   portfast / portfastTrunk / portfastOff / bpduguard / bpduguardOff / bpdufilter('enable'|'disable') / guard('root'|'loop'|'none')
//   device.stp: portfastDefault / bpduguardDefault / bpdufilterDefault / loopguardDefault

// PC 用のポート(PortFast)として動く設定か。トランクでは portfast trunk と書いたときだけ効く
function stpEdgeOn(sw, p) {
  const s = p.stp || {};
  if (s.portfastOff) return false;
  if (s.portfast && s.portfastTrunk) return true;
  return Boolean(s.portfast || sw.stp.portfastDefault) && p.mode !== 'trunk';
}

// BPDU ガード。機器全体の既定(portfast bpduguard default)は、PortFast で動くポートだけに効く
function stpBpduGuardOn(sw, p) {
  const s = p.stp || {};
  if (s.bpduguardOff) return false;
  return Boolean(s.bpduguard) || Boolean(sw.stp.bpduguardDefault && stpEdgeOn(sw, p));
}

// ポートに直接書いた BPDU フィルター。BPDU を送らず、受けても見ない(= このポートだけ STP が無いのと同じ)
// 機器全体の既定(portfast bpdufilter default)は、BPDU を1つでも受けると自動でやめるので、ループの原因にはならない
function stpFilterOn(p) {
  return Boolean(p.stp && p.stp.bpdufilter === 'enable');
}

function stpGuardOf(sw, p) {
  const g = (p.stp && p.stp.guard) || (sw.stp.loopguardDefault ? 'loop' : null);
  return g === 'none' ? null : g;
}

function stpPortGuards(sw, p) {
  return { edge: stpEdgeOn(sw, p), bpduguard: stpBpduGuardOn(sw, p), bpdufilter: stpFilterOn(p), guard: stpGuardOf(sw, p) };
}

/**
 * 守りを入れた STP の結果。compute は network.js の stpCompute
 * ルートガード: ずっと指定ポートでいるはずのポートに、もっと強い BPDU が来たら止める(root-inconsistent)
 * ループガード: 待つ側(Root / Altn)のはずのポートに BPDU が来なくなったら止める(loop-inconsistent)
 * どちらも原因が無くなれば自動で戻る(毎回計算し直すので、覚えておくものは無い)
 */
function stpGuarded(compute) {
  const cut = new Map();
  const key = (n, lp) => `${n.sw.id}|${lp.id}`;
  const each = (s, f) => s.nodes.forEach((n) => n.on && n.lps.forEach((lp) => f(n, lp)));
  // 強い BPDU は近い所のルートガードで止まり、その先には届かない。だからルートに近い順に1つずつ止める
  const withRoot = (opt) => {
    for (;;) {
      const s = compute({ ...opt, cut });
      let hit = null;
      each(s, (n, lp) => {
        if (lp.incons || !lp.desig || lp.desig === lp || stpGuardOf(n.sw, lp.cfg) !== 'root') return;
        if (!hit || lp.desig.node.cost < hit.cost) hit = { key: key(n, lp), cost: lp.desig.node.cost };
      });
      if (!hit) return s;
      cut.set(hit.key, 'root');
    }
  };
  const s = withRoot({});
  const quiet = [];
  each(s, (n, lp) => {
    if (lp.silent && lp.peer.node.on && !stpFilterOn(lp.cfg) && stpGuardOf(n.sw, lp.cfg) === 'loop') quiet.push(key(n, lp));
  });
  if (!quiet.length) return s;
  // BPDU が届いていたら、このポートは何の役だったか
  cut.clear();
  const ideal = withRoot({ hearAll: true });
  const lost = [];
  each(ideal, (n, lp) => {
    if (quiet.includes(key(n, lp)) && lp.role !== 'Desg') lost.push(key(n, lp));
  });
  cut.clear();
  lost.forEach((k) => cut.set(k, 'loop'));
  return withRoot({});
}

// 今、守りで止まっているポートの一覧
function stpInconsistent(devices, connections, swId) {
  return stpInfo(devices, connections, swId).flatMap((v) => v.ports.filter((p) => p.incons).map((p) => ({ vlan: v.vlan, id: p.id, name: p.name, kind: p.incons, peer: p.peer })));
}

Object.assign(window.NetLogic, { stpEdgeOn, stpBpduGuardOn, stpFilterOn, stpGuardOf, stpPortGuards, stpInconsistent });
