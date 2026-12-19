const randomUUID = () => (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

const RULES = {
  medium: { name: '中等', growth: 0.4, deadline: 30, required: 1, limit: 36 },
  hard: { name: '困难', growth: 0.9, deadline: 20, required: 2, limit: 30 },
  nightmare: { name: '噩梦', growth: 1.6, deadline: 12, required: 3, limit: 24 }
};
const round = n => Math.round(n * 100) / 100;
const clone = v => structuredClone(v);
function addHistory(s, role, text) { s.history.push({ role, text }); }
function start(input) {
  if (!RULES[input.difficulty]) throw Error('请选择有效难度。');
  for (const k of ['world', 'power', 'character', 'goal']) if (!String(input[k] || '').trim()) throw Error('请填写世界观、战力体系、角色和目标。');
  const world = Object.fromEntries(['name', 'world', 'power', 'character', 'goal', 'boundaries'].map(k => [k, String(input[k] || '').trim().slice(0, 8000)]));
  world.name ||= '未命名世界';
  const r = RULES[input.difficulty];
  world.expanded = `《${world.name}》\n\n基本世界：${world.world}\n力量与边界：${world.power}\n起始角色：${world.character}\n最终目标：${world.goal}\n叙事禁区：${world.boundaries || '无额外禁区'}\n\n【可运行世界补完】\n你身处边境旧档案馆。馆外是依照本世界战力体系运作的秩序机构；馆内保存着现实被编辑前的痕迹。敌方不能无条件读心，但会根据你暴露的修改留下的痕迹追踪。\n核心人物：守档人，只提供可验证线索；巡查者，按敌意追踪；失踪的前任造物主，其记录散落馆内。\n主线：调查档案、发现因果支点、建立可行方案，最后尝试完成你设定的目标。你的具体目标将由叙事映射到这条主线，不改变原始目标。\n力量限制：原有战力体系始终有效。修改现实需要点数，世界越抵抗，跨越的因果越大，费用越高。无法靠口令把自己设为无限权柄。\n三处因果支点：封存记录的一笔时间、巡查名册的一处身份、终局装置的一条触发条件。每次调查揭示一处；可针对已揭示支点做微小修改。\n胜利条件：调查至少三次，完成${r.required}处不同支点的精细修改，再主动执行终局方案。普通力量可帮助生存和调查，但不能替代所需的因果修改。\n难度锁定：${r.name}；每日基础敌意增加${r.growth}个百分点，每四次有效行动跨过一天；第${r.deadline}天结束前必须完成目标，敌意达到100%也将失败。等待会真实推进世界。\n特殊事件：第3天完成时可从前任记录获得2个百分点；第6天触发围剿，敌意增加3个百分点；首次完成三次调查获得遮蔽线索，敌意降低1个百分点。这是已锁定规则，后续不会临时添加隐藏必败条件。\n当前权柄上限：单次修改基础规模不得超过持有点数，且不得超过难度上限${r.limit}。敌意附加费另计。`;
  const s = { version: 1, id: randomUUID(), world, difficulty: input.difficulty, day: 1, points: 10, hostility: 1, turn: 0, dayTurns: 0, history: [], pending: null, status: 'active', clues: 0, anchors: [], events: [], ledger: [], createdAt: new Date().toISOString() };
  const text = `你在一张陌生的木桌前醒来。窗外，巡查者正逐户核对名字。桌上有一份写着你身份的档案，以及三页被墨迹盖住的记录。\n\n守档人将一盏灯推到你面前：“你可以先调查。这里有三个微小的错误，足以改变结局。但动用权柄，会让世界更容易看见你。”\n\n你记得自己的目标：${world.goal}\n\n你拥有10%的改变世界点数，世界敌意为1%。距封锁期限还有${r.deadline - 1}个完整自然日。尝试调查档案、与守档人交谈，或描述你准备采取的行动。`;
  addHistory(s, 'assistant', text); return { state: s, text };
}
function assertActive(s) { if (!s || s.status !== 'active') throw Error('当前旅程已结束，请重新开局或导入存档。'); }
function advance(s, count = 1) {
  let out = '';
  for (let i = 0; i < count && s.status === 'active'; i++) {
    s.turn++; s.dayTurns++;
    if (s.dayTurns >= 4) {
      s.dayTurns = 0; s.day++; s.points = round(s.points + 1); s.hostility = round(s.hostility + RULES[s.difficulty].growth);
      s.ledger.push({ day: s.day, kind: 'daily', delta: 1, balance: s.points });
      out += `\n\n第${s.day}日开始。每日恢复：+1%，现有${s.points}%；世界敌意升至${s.hostility}%。`;
      if (s.day === 4 && !s.events.includes('legacy')) { s.events.push('legacy'); s.points = round(s.points + 2); s.ledger.push({ day: s.day, kind: 'legacy', delta: 2, balance: s.points }); out += '\n特殊事件·前任的遗赠：你找到一段未被抹除的权柄，点数增加2%。'; }
      if (s.day === 7 && !s.events.includes('hunt')) { s.events.push('hunt'); s.hostility = round(s.hostility + 3); out += '\n特殊事件·围剿：秩序机构封锁街区，世界敌意额外增加3%。'; }
    }
    if (s.day > RULES[s.difficulty].deadline || s.hostility >= 100) { s.status = 'lost'; out += '\n\n世界完成了对你的定位。最后一处退路关闭，这一轮旅程结束。你可以导出这次记录，重新建立世界。'; }
  }
  return out;
}
function anchorFor(s, text) {
  const keys = [/时间|日期|时刻|记录/, /身份|名字|名册|姓名/, /触发|条件|装置|机关/];
  for (let i = 0; i < s.clues; i++) if (keys[i].test(text)) return i;
  return -1;
}
function quote(s, text) {
  const anchor = anchorFor(s, text);
  let scale = 4;
  if (/一瞬|微小|一点|一笔|一个字|一秒|一处|细微/.test(text)) scale = 1.5;
  if (anchor >= 0 && /修改|改变|改成|改为|调整|延迟|提前|替换|抹去/.test(text)) scale = 1.5;
  if (/所有|全城|永久|复活|抹杀|消灭|无敌|必定|直接通关|直接获胜/.test(text)) scale = 25;
  if (/全世界|整个世界|无限|全能|取消.*代价|修改.*规则|点数.*(增加|无限)|敌意.*(归零|清零)/.test(text)) scale = 100;
  const factor = { medium: 1, hard: 1.35, nightmare: 1.8 }[s.difficulty];
  const cost = Math.max(0.1, round(scale * factor * (1 + s.hostility / 50)));
  return { id: randomUUID(), action: text, cost, scale, anchor, reason: `基础规模${scale} × 难度系数${factor} × 世界抵抗${round(1 + s.hostility / 50)}。${anchor >= 0 ? '命中已发现的因果支点；若确认，将锁定这处修改。' : '尚未命中已知支点，本次修改不能代替终局所需支点。'}` };
}
function action(original, input) {
  const s = clone(original); assertActive(s);
  if (s.pending) throw Error('请先确认或取消当前报价。');
  const text = String(input.text || '').trim().slice(0, 4000);
  if (!text) throw Error('请先写下你想做的事情。');
  const kind = input.kind || 'normal'; if (!['normal', 'rewrite', 'wait'].includes(kind)) throw Error('无效行动类型。');
  addHistory(s, 'user', text);
  let out = '';
  const rewriting = kind === 'rewrite' || /修改现实|改写|使用.*(权柄|点数)|让.*(凭空|必定)|现实修改/.test(text);
  if (rewriting) {
    const q = quote(s, text);
    if (q.scale > Math.min(s.points, RULES[s.difficulty].limit)) out = `当前权柄无法支撑这一规模。该修改的基础规模为${q.scale}%，你持有${s.points}%，本难度单次规模上限为${RULES[s.difficulty].limit}%。请缩小影响范围、缩短持续时间，或寻找更小的因果支点。没有扣除点数，也没有推进时间。`;
    else if (q.cost > s.points) out = `点数不足。此行为需要${q.cost}%，目前有${s.points}%，还差${round(q.cost - s.points)}%。请重新判断或缩小修改范围。没有扣除点数，也没有推进时间。`;
    else { s.pending = q; out = `${q.reason}\n\n【此行为需要百分之 ${q.cost} 点数，目前有百分之 ${s.points} 点数，是否确认？】`; }
  } else if (kind === 'wait' || /^(等待|休息|睡觉|睡眠|跳过)/.test(text)) {
    const match = text.match(/(\d+)\s*[天日]/); const days = match ? Math.min(30, Math.max(1, Number(match[1]))) : 1;
    out = `你选择让时间过去${days}天。街上的巡逻不会因此停下。` + advance(s, days * 4);
  } else if (/通关|终局|最终|完成目标|执行.*方案/.test(text)) {
    const r = RULES[s.difficulty];
    if (s.clues >= 3 && s.anchors.length >= r.required) { s.status = 'won'; out = `你把调查得到的因果链与已经生效的${s.anchors.length}处修改连接起来。巡查者依据旧记录作出判断，世界的封锁因此出现了缺口。\n\n你终于有机会实现最初的目标：${s.world.goal}\n\n终局方案成立。你完成了本轮旅程。你保存的每一点权柄，都在这条因果链中留下了痕迹。`; }
    else out = `终局条件尚未满足：已调查${s.clues}/3处线索，已完成${s.anchors.length}/${r.required}处不同因果支点的修改。${s.difficulty === 'nightmare' ? '噩梦难度下，正常行动无法越过封锁，必须将三处微小修改连成完整方案。' : '你需要先补足因果链。'}这次判断没有推进时间。`;
  } else {
    if (/调查|观察|寻找|搜索|查阅|询问|交谈|分析|档案|线索/.test(text)) {
      if (s.clues < 3) {
        const clues = ['封存记录的时间比实际时间早了一秒。你可以修改这一笔时间，让旧档案在封锁后仍然有效。', '巡查名册通过“身份是否吻合”识别目标。修改名册的一处身份，比改变整座城市的记忆更便宜。', '终局装置的触发条件只检查“是否存在有效档案”。你可以微调这条触发条件，让此前的两处修改形成通路。'];
        out = `你谨慎地继续调查。\n\n线索${s.clues + 1}：${clues[s.clues]}`; s.clues++;
        if (s.clues === 3 && !s.events.includes('veil')) { s.events.push('veil'); s.hostility = round(Math.max(0, s.hostility - 1)); out += '\n\n特殊事件·遮蔽线索：你掌握了绕开追踪的路线，敌意降低1%。'; }
      } else out = '三处关键线索都已找到。守档人提醒你：先把修改落在最细小的支点上，再考虑执行终局。';
    } else if (/攻击|战斗|冲|杀|破坏/.test(text)) {
      s.hostility = round(s.hostility + { medium: 0.5, hard: 1.5, nightmare: 3 }[s.difficulty]);
      out = '你的行动迫使巡查者后退，却也暴露了行踪。原有战力能争取眼前的空间，但封锁依赖的因果条件仍然存在。世界敌意随暴露增加。';
    } else out = `你尝试了这项行动：“${text}”。你在旧档案馆周围谨慎活动，暂时获得了喘息空间。内置剧情只对调查、战斗、等待、支点修改和终局提供确定分支；这项普通行动按一次时间行动结算，未额外授予收益。`;
    out += advance(s);
  }
  addHistory(s, 'assistant', out); return { state: s, text: out };
}
function confirm(original, input) {
  const s = clone(original); assertActive(s);
  if (!s.pending || input.id !== s.pending.id) throw Error('报价已处理或已经过期，请刷新当前状态。');
  if (typeof input.confirm !== 'boolean') throw Error('请明确确认或取消。');
  const q = s.pending; s.pending = null;
  let text;
  if (!input.confirm) text = '已取消，本次没有扣除点数，也没有推进时间。请重新判断你准备采取的行动。';
  else {
    if (q.cost > s.points) throw Error('点数不足，无法确认。');
    s.points = round(s.points - q.cost);
    s.ledger.push({ day: s.day, kind: 'rewrite', action: q.action, delta: -q.cost, balance: s.points, id: q.id });
    if (q.anchor >= 0 && !s.anchors.includes(q.anchor)) s.anchors.push(q.anchor);
    s.hostility = round(s.hostility + { medium: 0.2, hard: 0.6, nightmare: 1.2 }[s.difficulty]);
    text = `已确认，扣除${q.cost}%点数，剩余${s.points}%。\n\n修改已生效：${q.action}\n${q.anchor >= 0 ? `第${q.anchor + 1}处因果支点已被改变。` : '现实出现了局部变化，但尚未改变终局支点。'}世界察觉到编辑痕迹，敌意升至${s.hostility}%。` + advance(s);
  }
  addHistory(s, 'assistant', text); return { state: s, text };
}
function validateSave(s) {
  if (!s || s.version !== 1 || !RULES[s.difficulty] || typeof s.id !== 'string') throw Error('存档版本或难度无效。');
  for (const key of ['day', 'points', 'hostility', 'turn', 'dayTurns', 'clues']) if (!Number.isFinite(s[key]) || s[key] < 0) throw Error('存档数值无效。');
  if (!Number.isInteger(s.day) || s.day < 1 || !Number.isInteger(s.clues) || s.clues > 3 || s.dayTurns >= 4) throw Error('存档进度无效。');
  if (!['active', 'won', 'lost'].includes(s.status)) throw Error('存档状态无效。');
  if (!s.world || !['name', 'world', 'power', 'character', 'goal', 'boundaries', 'expanded'].every(k => typeof s.world[k] === 'string')) throw Error('世界观不完整。');
  if (!Array.isArray(s.history) || s.history.some(m => !['user', 'assistant'].includes(m.role) || typeof m.text !== 'string')) throw Error('历史记录无效。');
  if (!Array.isArray(s.anchors) || s.anchors.some(a => !Number.isInteger(a) || a < 0 || a >= s.clues) || new Set(s.anchors).size !== s.anchors.length) throw Error('支点记录无效。');
  if (!Array.isArray(s.events) || !Array.isArray(s.ledger)) throw Error('事件记录不完整。');
  if (s.pending && (typeof s.pending.id !== 'string' || typeof s.pending.action !== 'string' || typeof s.pending.reason !== 'string' || !Number.isFinite(s.pending.cost) || s.pending.cost <= 0 || s.pending.cost > s.points || !Number.isFinite(s.pending.scale) || !Number.isInteger(s.pending.anchor) || s.pending.anchor < -1 || s.pending.anchor >= s.clues)) throw Error('待确认报价无效。');
  return clone(s);
}


window.Engine = { RULES, addHistory, start, quote, action, confirm, validateSave };
