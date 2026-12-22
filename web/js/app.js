// TideWatch Web 监测台主逻辑（D1）
// 数据来源：MQTT tidewatch/+/data（实时） + http://localhost:8000/api/state（初始快照）
// 所有数据更新来自 MQTT 回调，不做轮询

const REACH_IDS = ['reach-a', 'reach-b', 'reach-c'];
const REACH_POS = { 'reach-a': '上游', 'reach-b': '中游', 'reach-c': '下游' };
const STATE_API = 'http://localhost:8000/api/state';

// ===================== D2 优先关注状态 =====================
const anomalyCount = { 'reach-a': 0, 'reach-b': 0, 'reach-c': 0 };        // 连续异常次数
const latestData = { 'reach-a': null, 'reach-b': null, 'reach-c': null }; // 每断面最新 {status, flowLevel}

// ===================== D3 事件状态 =====================
const EVENTS_API = 'http://localhost:8001/api/events';
const EVENT_TOPIC_TEMPLATE = 'tidewatch/events/{reachId}';
const EVENT_STATES = {
  OPEN:      { color: '#f5222d', label: '待处理' },
  HANDLING:  { color: '#faad14', label: '处理中' },
  RECOVERED: { color: '#52c41a', label: '已恢复' },
  CLOSED:    { color: '#6b7280', label: '已关闭' },
};
const events = {};   // eventId -> 事件对象（来自 event_manager 的权威广播）
const lastSeq = {};  // eventId -> 已处理的最大 seq（事件消息去重）

// ===================== 辅助函数 =====================

/** 水流等级 → 中文描述（优先使用 rules.js 的 FLOW_LEVELS） */
function getFlowText(flowLevel) {
  const fallback = { 0: '缓流', 1: '平稳', 2: '湍急', 3: '湍流' };
  const map = (typeof FLOW_LEVELS !== 'undefined') ? FLOW_LEVELS : fallback;
  return map[flowLevel] || '未知';
}

/** 状态 → 颜色（优先使用 rules.js 的 STATUS_COLORS） */
function getStatusColor(status) {
  const fallback = {
    '正常': '#52c41a',
    '高水位警戒': '#faad14',
    '洪水预警': '#f5222d',
    '水质浑浊': '#13c2c2',
  };
  const map = (typeof STATUS_COLORS !== 'undefined') ? STATUS_COLORS : fallback;
  return map[status] || '#6b7280';
}

/** 用统一判级规则计算期望状态（兼容 dict/str 返回） */
function expectedStatus(data) {
  const result = judge(data.waterLevel, data.turbidity);
  return (result && result.status) ? result.status : result;
}

/** 更新卡片在线指示 */
function setOnline(card, online) {
  const dot = card.querySelector('.dot');
  const text = card.querySelector('.online-text');
  if (dot) dot.classList.toggle('off', !online);
  if (text) text.textContent = online ? '在线' : '离线';
}

/** 渲染单个断面卡片（严格按 reachId 定位 DOM，保证不串线） */
function renderCard(reachId, data, opts) {
  opts = opts || {};
  if (!REACH_IDS.includes(reachId)) {
    console.warn('[app] 忽略未知断面:', reachId);
    return;
  }
  const card = document.getElementById('card-' + reachId);
  if (!card) {
    console.warn('[app] 未找到卡片元素: card-' + reachId);
    return;
  }

  const set = (field, text) => {
    const el = card.querySelector(`[data-field="${field}"]`);
    if (el) el.textContent = text;
  };

  set('waterLevel', data.waterLevel);
  set('turbidity', data.turbidity);
  set('flowLevel', `${data.flowLevel} · ${getFlowText(data.flowLevel)}`);
  set('time', data.time || '—');

  // status 用统一规则二次校验；不一致时以规则结果为准
  let status = data.status;
  const expected = expectedStatus(data);
  if (status !== expected) {
    console.warn(`[app] ${reachId} status 不一致: 消息="${status}"，规则="${expected}"，以规则结果为准`);
    status = expected;
  }
  const badge = card.querySelector('[data-field="status"]');
  if (badge) {
    badge.textContent = status;
    badge.style.background = getStatusColor(status);
  }
  card.style.setProperty('--c', getStatusColor(status));
  card.style.setProperty('--level', Number.isFinite(Number(data.waterLevel)) ? Number(data.waterLevel) : 0);
  card.style.setProperty('--turbidity', Number.isFinite(Number(data.turbidity)) ? Number(data.turbidity) : 0);

  setOnline(card, opts.online === undefined ? true : !!opts.online);
  return status;
}

/** 顶部"最后更新"时间（本地时间，反映链路活性） */
function updateLastUpdate() {
  const el = document.getElementById('last-update');
  if (el) el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

// ===================== D2 优先关注 =====================

/** 处理一条断面数据：渲染卡片 + 更新连续异常计数（返回校验后的 status） */
function handleReachData(reachId, data, opts) {
  const status = renderCard(reachId, data, opts);
  if (!status) return null;
  latestData[reachId] = { status: status, flowLevel: data.flowLevel };
  if (status !== '正常') {
    anomalyCount[reachId] += 1;
  } else {
    anomalyCount[reachId] = 0;
  }
  return status;
}

/** 生成优先关注理由文本，如：环境:洪水预警(8) + 水流:湍急(2) + 连续异常:3次(1.5) = 11.5 */
function getPriorityReason(status, flowLevel, anomalyCountValue, score) {
  const weight = (typeof STATUS_WEIGHTS !== 'undefined' && STATUS_WEIGHTS[status]) || 0;
  const parts = [`环境:${status}(${weight * 2})`];
  if (flowLevel) parts.push(`水流:${getFlowText(flowLevel)}(${flowLevel})`);
  if (anomalyCountValue) parts.push(`连续异常:${anomalyCountValue}次(${anomalyCountValue * 0.5})`);
  return parts.join(' + ') + ` = ${score}`;
}

/** 重算优先度最高的断面，更新面板与卡片高亮（同分取 REACH_IDS 中靠前者；不写死任何断面） */
function updatePriority() {
  let best = null;
  REACH_IDS.forEach((rid) => {
    const d = latestData[rid];
    if (!d) return;
    const score = calcPriority(d.status, d.flowLevel, anomalyCount[rid]);
    if (best === null || score > best.score) {
      best = { reachId: rid, status: d.status, flowLevel: d.flowLevel, count: anomalyCount[rid], score: score };
    }
  });
  if (!best) return;

  const reachEl = document.getElementById('priority-reach');
  const reasonEl = document.getElementById('priority-reason');
  const scoreEl = document.getElementById('priority-score');
  if (reachEl) reachEl.textContent = `${best.reachId}（${REACH_POS[best.reachId]}）`;
  if (reasonEl) reasonEl.textContent = getPriorityReason(best.status, best.flowLevel, best.count, best.score);
  if (scoreEl) scoreEl.textContent = best.score;

  REACH_IDS.forEach((rid) => {
    const card = document.getElementById('card-' + rid);
    if (card) card.classList.toggle('priority', rid === best.reachId);
  });
}

// ===================== MQTT =====================

function onMessage(data) {
  if (!data || !REACH_IDS.includes(data.reachId)) {
    console.warn('[app] 忽略未知断面消息:', data && data.reachId);
    return;
  }
  recordMonitorTrend(data);
  handleReachData(data.reachId, data, { online: true });
  updateLastUpdate();
  updatePriority();
  console.log(`[app] ${data.reachId} 卡片已更新:`, data);
}

function setConnStatus(connected) {
  monitorTrendConnected = Boolean(connected);
  const dot = document.getElementById('conn-dot');
  const text = document.getElementById('conn-text');
  const banner = document.getElementById('disconnect-banner');
  if (dot) {
    dot.classList.remove('connecting');
    dot.classList.toggle('off', !connected);
  }
  if (text) text.textContent = connected ? 'MQTT 已连接' : 'MQTT 未连接';
  if (banner) banner.classList.toggle('hidden', connected);
}

// ===================== 初始状态快照 =====================

async function fetchInitialState() {
  try {
    const res = await fetch(STATE_API);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const state = await res.json();
    let n = 0;
    REACH_IDS.forEach((rid) => {
      if (state[rid]) {
        handleReachData(rid, state[rid], { online: !!state[rid].online });
        n++;
      }
    });
    if (n > 0) {
      updateLastUpdate();
      updatePriority();
    }
    console.log(`[app] 初始状态已加载（${n}/${REACH_IDS.length} 个断面）`);
  } catch (e) {
    console.warn('[app] 初始状态拉取失败（shared_state 未启动？），等待 MQTT 实时数据：', e.message);
  }
}

// ===================== D3 事件管理 =====================

const fmt = (v) => (v === undefined || v === null) ? '—' : v;

/** 当前时间字符串（与后端格式一致） */
function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
         `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 收到事件广播（只有 event_manager 的权威广播带 seq+state；指令回显忽略） */
function onEventMessage(data) {
  if (!data || !data.eventId || !data.reachId) {
    console.warn('[app] 非法事件消息:', data);
    return;
  }
  if (data.seq === undefined || data.state === undefined) {
    console.log('[app] 忽略事件指令回显:', data.action, data.eventId);
    return;
  }
  if (lastSeq[data.eventId] !== undefined && data.seq <= lastSeq[data.eventId]) {
    console.warn(`[app] 丢弃过期/重复事件广播 ${data.eventId} seq=${data.seq} <= ${lastSeq[data.eventId]}`);
    return;
  }
  lastSeq[data.eventId] = data.seq;
  events[data.eventId] = Object.assign(events[data.eventId] || {}, data);
  renderEventList();
  console.log(`[app] 事件更新 ${data.eventId} → ${data.state} (seq=${data.seq})`);
}

/** 通过 MQTT 发布事件操作指令（状态转移由 event_manager 权威执行） */
function sendEventAction(ev, action) {
  const topic = EVENT_TOPIC_TEMPLATE.replace('{reachId}', ev.reachId);
  const msg = {
    eventId: ev.eventId,
    reachId: ev.reachId,
    action: action,
    operator: 'web-user',
    time: nowStr(),
    timestamp: Date.now(),
  };
  TideWatchMQTT.publishTopic(topic, msg);
}

/** 单个事件卡片 HTML（按状态显示不同按钮） */
function eventCardHtml(ev) {
  const meta = EVENT_STATES[ev.state] || EVENT_STATES.CLOSED;
  const times = [`创建 ${ev.open_time || '—'}`];
  if (ev.handling_time) times.push(`处理 ${ev.handling_time}`);
  if (ev.recovered_time) times.push(`恢复 ${ev.recovered_time}`);
  if (ev.closed_time) times.push(`关闭 ${ev.closed_time}`);

  let buttons = '';
  if (ev.state === 'OPEN') {
    buttons = '<button class="ev-btn handle" data-action="handling">开始处理</button>';
  } else if (ev.state === 'HANDLING') {
    buttons = '<button class="ev-btn recover" data-action="recovered">验证恢复</button>' +
              '<button class="ev-btn close" data-action="closed">关闭事件</button>';
  }

  const flow = (ev.flowLevel === undefined || ev.flowLevel === null)
    ? '—' : `${ev.flowLevel} ${getFlowText(ev.flowLevel)}`;

  return `
    <div class="event-card" id="ev-card-${ev.eventId}" data-state="${ev.state}">
      <div class="event-head">
        <span class="event-id">${ev.eventId}</span>
        <span class="event-reach">${ev.reachId}（${REACH_POS[ev.reachId] || '未知'}）</span>
        <span class="event-badge" style="background:${meta.color}">${ev.state} · ${meta.label}</span>
      </div>
      <div class="event-data">水位 ${fmt(ev.waterLevel)} 米 · 浊度 ${fmt(ev.turbidity)} NTU · 水流 ${flow} · ${ev.status || '—'}</div>
      <div class="event-timeline">${times.join(' ｜ ')}</div>
      ${buttons ? `<div class="event-actions">${buttons}</div>` : ''}
    </div>`;
}

/** 渲染事件列表：活动事件在前，其余按创建时间倒序 */
function renderEventList() {
  const listEl = document.getElementById('event-list');
  if (!listEl) return;
  const rank = (ev) => (ev.state === 'OPEN' || ev.state === 'HANDLING') ? 0 : 1;
  const list = Object.values(events).sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    return (b.open_time || '').localeCompare(a.open_time || '');
  });
  if (!list.length) {
    listEl.innerHTML = '<div class="event-empty">暂无事件</div>';
    return;
  }
  listEl.innerHTML = list.map(eventCardHtml).join('');
  list.forEach((ev) => {
    const card = document.getElementById('ev-card-' + ev.eventId);
    if (!card) return;
    card.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendEventAction(ev, btn.dataset.action);
        btn.disabled = true;  // 防重复点击，等待权威广播刷新
        setTimeout(() => { btn.disabled = false; }, 2000);
      });
    });
  });
}

/** 页面加载时从 event_manager API 拉一次初始事件列表 */
async function fetchInitialEvents() {
  try {
    const res = await fetch(EVENTS_API);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    Object.values(data.events || {}).forEach((ev) => {
      events[ev.eventId] = ev;
      if (typeof ev.seq === 'number') {
        lastSeq[ev.eventId] = Math.max(lastSeq[ev.eventId] || 0, ev.seq);
      }
    });
    renderEventList();
    console.log(`[app] 初始事件已加载（${Object.keys(events).length} 个）`);
  } catch (e) {
    console.warn('[app] 初始事件拉取失败（event_manager 未启动？）：', e.message);
  }
}

// ===================== 启动 =====================

document.addEventListener('DOMContentLoaded', () => {
  TideWatchMQTT.onConnectionChange(setConnStatus);
  TideWatchMQTT.connect();
  TideWatchMQTT.subscribe(onMessage);
  TideWatchMQTT.subscribeTopic('tidewatch/events/+', onEventMessage);
  fetchInitialState();
  fetchInitialEvents();
});

// ===================== 监测首页展示联动 =====================

/** 复用已有 DOM 更新 KPI，不新增订阅、请求或观测状态。 */
function initMonitorLayout() {
  const content = document.getElementById('mon-content');
  if (!content) return;
  const photo = document.getElementById('mon-hero-image');
  if (photo) {
    photo.onload = () => { document.getElementById('mon-hero').hidden = false; };
    photo.onerror = () => { document.getElementById('mon-hero').hidden = true; };
    if (!photo.getAttribute('src')) photo.src = photo.dataset.monSrc;
  }

  window.monitorReachSelected = (reachId) => {
    document.querySelectorAll('.mon-reaches .card').forEach(card => {
      card.classList.toggle('mon-selected', card.id === 'card-' + reachId);
    });
  };

  const reach = document.getElementById('priority-reach');
  const list = document.getElementById('event-list');
  const cards = document.getElementById('mon-reaches');
  let eventDataLoaded = list.querySelector('.event-card') !== null;
  const set = (id, text) => { document.getElementById(id).textContent = text; };
  const readNumber = (card, field) => {
    const text = card?.querySelector('[data-field="' + field + '"]')?.textContent.trim();
    return text && Number.isFinite(Number(text)) ? text : '—';
  };
  function updateKpis() {
    const text = reach.textContent.trim();
    const reachId = REACH_IDS.find(id => text.startsWith(id));
    const card = reachId ? document.getElementById('card-' + reachId) : null;
    set('mon-kpi-reach', text || '—');
    set('mon-kpi-water', readNumber(card, 'waterLevel'));
    set('mon-kpi-turbidity', readNumber(card, 'turbidity'));
    set('mon-kpi-events', eventDataLoaded
      ? String(list.querySelectorAll('.event-card:not([data-state="CLOSED"]):not([data-state="RECOVERED"])').length)
      : '—');
    updateMonitorContext(reachId, card, eventDataLoaded);
  }
  function markBadges() {
    document.querySelectorAll('.badge, .event-badge').forEach(badge => {
      const color = getComputedStyle(badge).backgroundColor;
      badge.dataset.status = ({'rgb(250, 173, 20)': 'amber', 'rgb(82, 196, 26)': 'green',
        'rgb(245, 34, 45)': 'red', 'rgb(19, 194, 194)': 'cyan'})[color] || 'idle';
    });
  }
  new MutationObserver(updateKpis).observe(reach, {childList: true, subtree: true});
  new MutationObserver(() => { updateKpis(); markBadges(); }).observe(cards,
    {childList: true, subtree: true, attributes: true, attributeFilter: ['style']});
  new MutationObserver(() => { eventDataLoaded = true; updateKpis(); markBadges(); }).observe(list,
    {childList: true, subtree: true});
  updateKpis();
  markBadges();
  initMonitorTrends();
}

document.addEventListener('DOMContentLoaded', initMonitorLayout);
// ===================== 监测首页趋势与读数上下文 =====================

/** 从现有 judge 比较常量读取阈值；解析失败显示缺省，不复制判级算法。 */
function readMonitorRuleLimits() {
  const source = typeof judge === 'function' ? judge.toString() : '';
  const read = field => Array.from(source.matchAll(new RegExp('\\b' + field + '\\s*>=\\s*(\\d+(?:\\.\\d+)?)', 'g')), match => Number(match[1]));
  const water = Array.from(new Set(read('waterLevel'))).sort((a, b) => a - b);
  const turbidity = read('turbidity');
  return Object.freeze({ water: water[0] ?? null, flood: water[1] ?? null, turbidity: turbidity[0] ?? null });
}

const MONITOR_RULE_LIMITS = readMonitorRuleLimits();
const monitorTrendBuffers = Object.fromEntries(REACH_IDS.map(id => [id, { values: new Array(30), next: 0, size: 0 }]));
let monitorTrendConnected = false, monitorChartState = null, monitorPlotFrame = null, monitorPlotQueue = [];

/** 只保存真实推送的最近三十条；环形缓冲不改消息与原业务状态。 */
function recordMonitorTrend(data) {
  if (!monitorTrendConnected || !monitorTrendBuffers[data.reachId]) return;
  const number = value => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const receivedAt = Date.now();
  const eventTime = typeof data.time === 'string' ? Date.parse(data.time.replace(' ', 'T')) : NaN;
  const ring = monitorTrendBuffers[data.reachId];
  ring.values[ring.next] = { water: number(data.waterLevel), turbidity: number(data.turbidity), receivedAt,
    time: Number.isFinite(eventTime) ? eventTime : receivedAt };
  ring.next = (ring.next + 1) % ring.values.length;
  ring.size = Math.min(ring.size + 1, ring.values.length);
  updateMonitorTrends();
}

/** 以推送顺序读取现有缓存，不补点、不外推。 */
function monitorTrendSamples(reachId) {
  const ring = monitorTrendBuffers[reachId];
  return Array.from({ length: ring.size }, (_, index) => ring.values[(ring.next - ring.size + index + ring.values.length) % ring.values.length]);
}

/** KPI 的阈值、差值与进度均由规则和已渲染读数计算。 */
function updateMonitorContext(reachId, card, eventDataLoaded) {
  const set = (id, text) => { const element = document.getElementById(id); if (element) element.textContent = text; };
  const read = field => {
    const text = card?.querySelector('[data-field="' + field + '"]')?.textContent.trim();
    return text && Number.isFinite(Number(text)) ? Number(text) : null;
  };
  const list = document.getElementById('event-list');
  const active = Array.from(list.querySelectorAll('.event-card')).filter(event => !['CLOSED', 'RECOVERED'].includes(event.dataset.state));
  const handling = active.filter(event => event.dataset.state === 'HANDLING').length;
  const pending = active.filter(event => event.dataset.state === 'OPEN').length;
  const badge = document.getElementById('mon-nav-event-count');
  badge.textContent = eventDataLoaded ? String(active.length) : '';
  badge.hidden = !eventDataLoaded || active.length === 0;
  badge.title = '活动事件，不含已恢复和已关闭';
  const short = reachId ? reachId.slice(-1).toUpperCase() : '—';
  document.querySelectorAll('[data-mon-kpi-source]').forEach(element => { element.textContent = short; });
  document.querySelector('#mon-kpi-events').closest('.mon-kpi').querySelector('[data-mon-kpi-source]').textContent = 'A / B / C';
  const score = document.getElementById('priority-score').textContent.trim();
  set('mon-context-reach', score && score !== '—' ? '优先度 ' + score + ' · 未设阈值' : '等待数据');
  for (const [key, field, limit] of [['water', 'waterLevel', MONITOR_RULE_LIMITS.water], ['turbidity', 'turbidity', MONITOR_RULE_LIMITS.turbidity]]) {
    const value = read(field);
    const track = document.getElementById('mon-track-' + key);
    const fill = track.querySelector('.mon-kpi-fill'), marker = track.querySelector('.mon-kpi-limit');
    const valid = Number.isFinite(limit) && limit > 0;
    const domain = valid ? Math.max(limit * 2, value ?? 0) : null;
    fill.style.width = valid && value !== null ? Math.min(100, Math.max(0, value / domain * 100)) + '%' : '0';
    marker.hidden = !valid;
    if (valid) marker.style.left = limit / domain * 100 + '%';
    const threshold = key === 'water' && valid ? limit.toFixed(1) : String(limit);
    const gap = value === null ? '等待数据' : value < limit ? '距警戒 ' + (limit - value).toFixed(1) : '超 ' + (value - limit).toFixed(1);
    set('mon-context-' + key, valid ? '阈值 ' + threshold + ' · ' + gap : '规则未提供阈值');
  }
  set('mon-context-events', eventDataLoaded ? handling + ' 处理中 · ' + pending + ' 待处理' : '等待事件数据');
  document.querySelector('#mon-track-events .mon-kpi-fill').style.width = active.length ? handling / active.length * 100 + '%' : '0';
  document.getElementById('mon-track-events').title = '处理中事件占活动事件比例；规则未设事件数量阈值';
  REACH_IDS.forEach(id => {
    const status = document.querySelector('#card-' + id + ' [data-field="status"]').textContent.trim();
    const dot = document.querySelector('#mon-chain-' + id.slice(-1) + ' i');
    dot.style.borderColor = getStatusColor(status);
    dot.parentElement.title = id + '：' + status;
  });
  set('mon-reach-count', String(REACH_IDS.length));
  set('mon-site-reaches', REACH_IDS.map(id => id.slice(-1).toUpperCase()).join(' / '));
  const measured = (reachId ? [reachId] : REACH_IDS).map(monitorTrendSamples).find(samples => samples.length > 1);
  const seconds = measured ? (measured[measured.length - 1].receivedAt - measured[measured.length - 2].receivedAt) / 1000 : null;
  set('mon-push-frequency', seconds !== null && seconds > 0 ? seconds.toFixed(1) + ' s / 断面（实测）' : '—');
}

/** 一次性创建 SVG 图元；更新帧仅修改已有 polyline 的 points。 */
function initMonitorTrends() {
  if (monitorChartState || !document.getElementById('mon-chart-water')) return;
  const make = (tag, attributes, parent) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
    parent.appendChild(element);
    return element;
  };
  monitorChartState = {};
  for (const metric of ['water', 'turbidity']) {
    const svg = document.getElementById('mon-chart-' + metric);
    const group = svg.querySelector('.mon-chart-series');
    const series = REACH_IDS.map((id, index) => Array.from({ length: 30 }, () => (metric === 'water'
      ? make('polyline', {
        class: 'mon-chart-line mon-series-' + id.slice(-1), points: '', 'aria-label': id
      }, group)
      : make('rect', {
        class: 'mon-chart-bar mon-series-' + id.slice(-1),
        x: 0, y: 0, width: 0, height: 0, 'aria-label': id
      }, group))));
    const limits = (metric === 'water' ? [MONITOR_RULE_LIMITS.water, MONITOR_RULE_LIMITS.flood] : [MONITOR_RULE_LIMITS.turbidity]).filter(Number.isFinite);
    const thresholds = limits.map(limit => {
      const line = make('polyline', { class: 'mon-chart-rule', points: '' }, svg.querySelector('.mon-chart-thresholds'));
      const text = make('text', { x: 44, y: 0 }, svg.querySelector('.mon-chart-thresholds'));
      text.textContent = metric === 'water' ? limit.toFixed(1) : limit + ' NTU';
      return { limit, line, text };
    });
    monitorChartState[metric] = { svg, series, thresholds };
  }
  document.querySelectorAll('.mon-ruler').forEach(ruler => {
    for (const [name, limit] of [['warn', MONITOR_RULE_LIMITS.water], ['danger', MONITOR_RULE_LIMITS.flood]]) {
      const marker = ruler.querySelector('.mon-threshold-' + name);
      marker.textContent = Number.isFinite(limit) ? limit.toFixed(1) : '—';
      marker.hidden = !Number.isFinite(limit);
      if (!marker.hidden) marker.style.bottom = limit / 10 * 100 + '%';
    }
  });
  new ResizeObserver(updateMonitorTrends).observe(document.querySelector('.mon-trends'));
  const clock = document.getElementById('mon-current-time');
  const updateClock = () => { clock.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }); };
  updateClock();
  setInterval(updateClock, 1000);
  updateMonitorTrends();
}

/** 数据到达时准备几何，下一绘制帧只提交 points，不重建 SVG。 */
function updateMonitorTrends() {
  if (!monitorChartState) return;
  const samples = REACH_IDS.map(monitorTrendSamples);
  const all = samples.flat();
  const minTime = all.length ? Math.min(...all.map(sample => sample.time)) : null;
  const maxTime = all.length ? Math.max(...all.map(sample => sample.time)) : null;
  const plotWidth = Math.max(1, monitorChartState.water.svg.clientWidth - 44);
  const x = time => maxTime > minTime ? 40 + (time - minTime) / (maxTime - minTime) * plotWidth : 40 + plotWidth / 2;
  const timeText = time => time === null ? '—' : new Date(time).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  monitorPlotQueue = [];
  for (const metric of ['water', 'turbidity']) {
    const chart = monitorChartState[metric];
    chart.svg.setAttribute('viewBox', '0 0 ' + (plotWidth + 44) + ' 120');
    chart.svg.querySelector('.mon-axis-end').setAttribute('x', plotWidth + 40);
    chart.svg.querySelector('.mon-chart-empty').setAttribute('x', 40 + plotWidth / 2);
    const values = all.map(sample => sample[metric]).filter(Number.isFinite);
    const low = Math.min(0, ...values);
    const high = Math.max(1, ...values, ...chart.thresholds.map(item => item.limit));
    const ceiling = high + (high - low) * .12;
    const y = value => 96 - (value - low) / (ceiling - low) * 84;
    chart.svg.querySelector('.mon-chart-empty').style.display = values.length ? 'none' : '';
    chart.svg.querySelector('.mon-axis-max').textContent = values.length ? ceiling.toFixed(metric === 'water' ? 1 : 0) : '—';
    chart.svg.querySelector('.mon-axis-min').textContent = values.length ? String(low) : '—';
    chart.svg.querySelector('.mon-axis-start').textContent = timeText(minTime);
    chart.svg.querySelector('.mon-axis-end').textContent = timeText(maxTime);
    chart.thresholds.forEach(item => {
      monitorPlotQueue.push([item.line, '40,' + y(item.limit) + ' ' + (plotWidth + 40) + ',' + y(item.limit)]);
      item.text.setAttribute('y', Math.max(10, y(item.limit) - 4));
    });
    samples.forEach((rows, index) => {
      const nodes = chart.series[index];
      if (metric === 'water') {
        const runs = []; let run = [];
        rows.forEach(sample => {
          if (sample.water === null) { if (run.length) runs.push(run); run = []; }
          else run.push(x(sample.time) + ',' + y(sample.water));
        });
        if (run.length) runs.push(run);
        nodes.forEach((node, i) => {
          const points = runs[i] || [];
          // 单个观测以圆端点显示，不补第二个时刻或虚构历史样本。
          monitorPlotQueue.push([node, points.length === 1 ? points[0] + ' ' + points[0] : points.join(' ')]);
        });
      } else {
        const width = Math.max(2, Math.min(7, plotWidth / Math.max(1, ...samples.map(series => series.length)) / 4));
        nodes.forEach((node, i) => {
          const sample = rows[i];
          if (!sample || sample.turbidity === null) { monitorPlotQueue.push([node, { width: 0 }]); return; }
          const center = x(sample.time) + (index - 1) * (width + 1);
          const top = y(sample.turbidity);
          // 浊度用柱状：底边固定在水位零点，柱高按数值换算。
          monitorPlotQueue.push([node, {
            x: center - width / 2, y: top, width, height: Math.max(0, y(0) - top)
          }]);
        });
      }
    });
  }
  if (monitorPlotFrame === null) monitorPlotFrame = requestAnimationFrame(() => {
    monitorPlotQueue.forEach(([node, value]) => {
      if (value && typeof value === 'object') {
        Object.entries(value).forEach(([name, raw]) => node.setAttribute(name, raw));
      } else {
        node.setAttribute('points', value);
      }
    });
    monitorPlotFrame = null;
  });
}

// 以本地文件方式打开时提示：接口不可用，需通过本地服务访问
(function () {
  if (location.protocol !== 'file:') return;
  var bar = document.createElement('div');
  bar.textContent = '当前以本地文件方式打开，接口不可用。请在项目根目录执行 bash scripts/run-demo.sh，然后访问 http://127.0.0.1:8011/monitor/';
  bar.setAttribute('style', [
    'position:fixed', 'left:0', 'right:0', 'top:0', 'z-index:9999',
    'padding:10px 16px', 'font-size:13px', 'line-height:1.6',
    'background:#2a1518', 'color:#ffb4b0',
    'border-bottom:1px solid #f5222d', 'font-family:-apple-system,"PingFang SC",sans-serif'
  ].join(';'));
  if (document.body) document.body.insertBefore(bar, document.body.firstChild);
})();
