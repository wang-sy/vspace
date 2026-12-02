#!/usr/bin/env node
// VSpace 命令行：设备码登录，之后通过 /api/tools 调用平台操作。只用 Node 内置模块。
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const CONFIG = process.env.VSPACE_CONFIG || join(homedir(), '.config', 'vspace', 'config.json');

function loadConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG, 'utf8'));
  } catch {
    return null;
  }
}

function saveConfig(cfg) {
  mkdirSync(dirname(CONFIG), { recursive: true });
  writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

function fail(message, code = 'invalid_arguments', status) {
  throw Object.assign(new Error(message), { code, status });
}

async function request(cfg, method, path, body) {
  const res = await fetch(cfg.server + path, {
    method,
    headers: { 'content-type': 'application/json', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; }
  catch { fail('服务未返回 JSON，请核对服务器地址', 'invalid_response', res.status); }
  if (res.status === 401) fail('登录已失效，请运行 vspace login', 'unauthorized', 401);
  if (!res.ok) fail(data?.error?.message ?? data?.message ?? `请求失败（${res.status}）`, data?.error?.code ?? 'http_error', res.status);
  return data;
}

function requireLogin() {
  const cfg = loadConfig();
  if (!cfg?.token) fail('还没有登录，请先运行 vspace login', 'unauthorized');
  return cfg;
}

const call = (cfg, name, input = {}) => request(cfg, 'POST', `/api/tools/${encodeURIComponent(name)}`, input);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(server, json) {
  const cfg = { server: server.replace(/\/+$/, '') };
  const start = await request(cfg, 'POST', '/api/device/code', { clientName: `vspace CLI（${hostname()}）` });
  (json ? console.error : console.log)(`在浏览器中打开并确认：\n\n  ${start.verificationUriComplete}\n\n验证码：${start.userCode}\n`);
  const deadline = Date.now() + start.expiresIn * 1000;
  while (Date.now() < deadline) {
    await sleep(start.interval * 1000);
    const res = await fetch(cfg.server + '/api/device/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceCode: start.deviceCode }),
    });
    const data = await res.json();
    if (res.ok) {
      saveConfig({ server: cfg.server, token: data.accessToken, user: data.user.name });
      console.log(json ? JSON.stringify({ server: cfg.server, user: data.user }) : `已登录：${data.user.name}`);
      return;
    }
    if (data.error !== 'authorization_pending') fail(data.message ?? '登录失败');
  }
  fail('登录码已过期，请重新运行 vspace login');
}

const STATUS = {
  backlog: '待排期', planned: '待开始', in_progress: '进行中', reviewing: '验收中', ready: '待上线',
  rolling_out: '灰度中', done: '已完成', paused: '已暂停', cancelled: '已取消', todo: '待开始', to_review: '待验收',
};
const line = (item) => {
  const who = item.owner?.name ?? item.assignee?.name ?? '';
  const flags = [item.priority, item.blocked ? '阻塞' : '', item.dueDate ? `截止 ${item.dueDate}` : ''].filter(Boolean).join(' ');
  return `  ${(item.statusLabel ?? STATUS[item.status] ?? item.status ?? '').padEnd(4, '　')}  ${item.title ?? item.name}  ${flags}${who ? `  @${who}` : ''}  (${item.id})`;
};
function printList(title, items) {
  if (!items?.length) return;
  console.log(`\n${title}（${items.length}）`);
  for (const it of items) console.log(line(it));
}

// Each entry defines the positional arguments and flags accepted by that command.
const listFlags = 'topic priority status type tag member-id role blocked query mine all limit offset page-info';
const aggregateFlags = 'topic priority status type member-id role blocked query mine overdue unfinished from to include-tasks';
const commands = {
  login: ['[--server URL]', '设备码登录，在浏览器确认', 'server', 0, 0],
  logout: ['', '删除本机令牌；可到设置撤销授权', '', 0, 0],
  whoami: ['', '当前登录账号', '', 0, 0],
  mine: ['', '待我验收、参与事项、阻塞、提及和我提的想法', '', 0, 0],
  reqs: ['[筛选]', '需求列表', listFlags + ' owner due-before due-after', 0, 0],
  tasks: ['[筛选]', '任务列表', listFlags + ' req assignee reviewer', 0, 0],
  'idea add': ['<标题>', '写下想法', 'desc tag idempotency-key', 1, Infinity],
  'req add': ['<标题>', '新建需求', 'desc topic priority owner member tag start due type idempotency-key', 1, Infinity],
  'task add': ['<标题>', '新建任务', 'desc topic req priority assignee reviewer member tag start due type idempotency-key', 1, Infinity],
  'task dates': ['<ID>', '调整排期，--start/--due 可传 none 清除日期', 'start due reason', 1, 1],
  'member add': ['<req|task> <ID> <用户>', '增加成员，请指定 --duty', 'duty role', 3, 3],
  'member remove': ['<req|task> <ID> <用户>', '移除成员，请指定 --duty', 'duty', 3, 3],
  'member update': ['<req|task> <ID> <用户>', '调整成员职责或角色', 'duty role new-duty', 3, 3],
  status: ['<req|task> <ID> <状态>', '暂停或取消需求须写 --reason；完成需求用 --open-tasks keep|done|cancel', 'reason open-tasks', 3, 3],
  block: ['<req|task> <ID> --reason <原因>', '标记阻塞并记录恢复条件', 'reason', 2, 2],
  unblock: ['<req|task> <ID>', '解除阻塞，保留当前状态', '', 2, 2],
  comment: ['<类型> <ID> <内容>', '发表评论', 'idempotency-key', 3, Infinity],
  search: ['<关键词>', '搜索事项；--include-comments 同时查评论和回复', 'limit offset include-comments', 1, Infinity],
  show: ['<事项链接> 或 <类型> <ID>', '读取事项；--include-comments 附带讨论及回复', 'include-comments', 1, 2],
  board: ['[筛选]', '看板汇总，默认只看需求', aggregateFlags + ' include-person-summary', 0, 0],
  timeline: ['[筛选]', '查询时间线，可用 --date-mode gantt|lifecycle', aggregateFlags + ' date-mode include-closed', 0, 0],
  activity: ['[筛选]', '按本人时区查询团队或 Topic 动态；--include-replies 包含回复', 'from to topic include-replies limit offset', 0, 0],
  'topic list': ['', '列出 Topic；--all 包含归档', 'all', 0, 0],
  'topic show': ['<ID>', '查看 Topic', '', 1, 1],
  'topic add': ['<名称>', '建立 Topic', 'owner desc idempotency-key', 1, Infinity],
  'topic edit': ['<ID>', '更新名称、负责人或说明', 'name owner desc', 1, 1],
  'topic archive': ['<ID>', '归档 Topic', '', 1, 1],
  'topic restore': ['<ID>', '恢复已归档 Topic', '', 1, 1],
  tools: ['', '列出服务器的工具；tools describe <工具名> 查看详情', '', 0, 0],
  describe: ['<工具名>', '查看工具的输入结构和示例', '', 1, 1],
  call: ['<工具名> [JSON | @文件 | -]', '调用任意已注册工具；- 从标准输入读取 JSON', '', 1, Infinity],
};
const booleans = new Set('all mine blocked overdue unfinished page-info include-tasks include-person-summary include-comments include-closed include-replies'.split(' '));
const repeatable = new Set(['member', 'tag', 'topic', 'priority', 'status', 'type']);
const subcommands = new Set(Object.keys(commands).filter(name => name.includes(' ')).map(name => name.split(' ')[0]));
const optionNames = new Set(Object.values(commands).flatMap(([, , flags]) => flags.split(' ').filter(Boolean)));
const options = { help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' } };
for (const name of optionNames) {
  options[name] = { type: booleans.has(name) ? 'boolean' : 'string', multiple: repeatable.has(name) };
}

function printHelp(prefix = '') {
  if (!prefix) {
    console.log(`用法：vspace <命令> [参数]

  登录账号     login --server <站点> · whoami
  找到事项     mine · search <关键词> · show <事项链接> · show <类型> <ID>
  创建和跟进   req add · task add · status · block · unblock · comment
  查看进展     board · timeline · activity

vspace help all 列出完整命令，vspace <命令> --help 查看参数。脚本使用 --json。
请在 VSpace 站点的「设置」安装团队工作流 Skill。`);
    return;
  }
  const all = prefix === 'all';
  const lines = Object.entries(commands).filter(([name]) => all || name === prefix || name.startsWith(prefix + ' '));
  if (!lines.length) fail('未知命令：' + prefix);
  console.log('用法：vspace <命令> [参数]\n');
  for (const [name, [usage, description, flags]] of lines) {
    console.log('  ' + (name + ' ' + usage).padEnd(34) + description);
    if (!all && flags) console.log('    ' + flags.split(' ').map(f => '--' + f).join('  '));
  }
  console.log('\n用 vspace <命令> --help 查看选项。--json 输出 JSON；错误写入 stderr，退出码为 1。');
  if (all || ['reqs', 'tasks'].includes(prefix)) {
    console.log('列表：--all 包含已结束事项。--limit 1–200，--offset 从 0 起，--page-info 显示下一页偏移。');
    console.log('reqs --mine 筛选我负责的需求，tasks --mine 筛选我执行的任务。');
    console.log('筛选：--priority P1、--status in_progress、--topic ID、--query 关键词。多值筛选可重复传参。');
  }
  if (prefix === 'show') {
    console.log('读取交接链接：vspace show "https://你的站点/requirements/需求ID?handoff=agent" --include-comments --json');
    console.log('支持当前登录站点的 Topic、需求、任务和想法详情链接。保留未读提示，可用 vspace whoami 核对站点和身份。');
  }
  if (prefix === 'activity') console.log('日期格式 YYYY-MM-DD，--limit 1–200；用返回的 nextOffset 继续查询。');
  if (prefix === 'status') {
    console.log('任务：todo、in_progress、to_review（待验收）、reviewing（验收中）、done、cancelled。');
    console.log('需求：backlog、planned、in_progress、reviewing、ready（待上线）、rolling_out（灰度中）、done、paused、cancelled。');
  }
  if (all || ['req add', 'task add', 'req', 'task', 'member'].includes(prefix)) {
    console.log('多个成员：重复 --member 用户:职责:角色，职责为 owner、reviewer 或 member。');
  }
  if (all || prefix === 'call' || prefix === 'describe') console.log("示例：vspace call search '{\"query\":\"分享\"}'");
}

function parseCommand(argv) {
  if (argv.length === 1 && argv[0] === '--version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(pkg.version);
    return;
  }
  const { values, positionals, tokens } = parseArgs({ args: argv, options, allowPositionals: true, tokens: true });
  if (positionals[0] === 'tools' && positionals[1] === 'describe') positionals.shift();
  if (positionals.join(' ') === 'help tools describe') positionals.splice(1, 1);
  const [cmd, sub, ...tail] = positionals;
  if (!cmd && !values.help && Object.keys(values).length) fail('缺少命令，请运行 vspace --help');
  if (!cmd || cmd === 'help' || values.help) {
    const prefix = cmd === 'help' ? positionals.slice(1).join(' ') : [cmd, subcommands.has(cmd) ? sub : null].filter(Boolean).join(' ');
    printHelp(prefix);
    return;
  }
  const name = subcommands.has(cmd) ? cmd + ' ' + (sub ?? '') : cmd;
  if (!Object.hasOwn(commands, name)) fail('未知命令：' + name + '。请运行 vspace --help');
  const args = subcommands.has(cmd) ? tail : positionals.slice(1);
  const [usage, , flags, min, max] = commands[name];
  if (args.length < min || args.length > max) fail('用法：vspace ' + name + ' ' + usage);
  const allowed = new Set(['json', ...flags.split(' ')]);
  const seen = new Set();
  for (const token of tokens.filter(token => token.kind === 'option')) {
    if (!allowed.has(token.name)) fail(name + ' 不支持 --' + token.name + '；运行 vspace ' + name + ' --help 查看可用选项');
    if (seen.has(token.name) && !repeatable.has(token.name)) fail('--' + token.name + ' 不能重复');
    seen.add(token.name);
  }
  return { name, args, o: values };
}

function one(values, flag) {
  if (!values) return;
  if (values.length !== 1) fail('--' + flag + ' 只能指定一个值');
  return values[0];
}

function integer(value, name, min, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) fail('--' + name + ' 超出范围');
  return Number(value);
}

function nodeType(value) {
  const name = value === 'req' ? 'requirement' : value;
  if (!['topic', 'idea', 'requirement', 'task'].includes(name)) fail('类型应为 topic、idea、req 或 task');
  return name;
}

function showTarget(value, id, server) {
  if (id !== undefined) return { type: nodeType(value), id };
  let url;
  try { url = new URL(value); } catch { fail('请传完整事项链接，或使用 vspace show <类型> <ID>'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.origin !== new URL(server).origin) {
    fail('事项链接必须来自当前登录的 VSpace 站点，请用 vspace whoami 核对');
  }
  // Validate the original route: URL normalizes dot segments and backslashes before exposing pathname.
  const rawPath = value.split(/[?#]/, 1)[0].replace(/^https?:\/\/[^/\\\s]+/i, '');
  const route = /^\/(topics|requirements|tasks|ideas)\/([^/\\\s]+)$/u.exec(rawPath);
  if (!route) fail('请使用 Topic、需求、任务或想法的详情链接');
  let itemId;
  try { itemId = decodeURIComponent(route[2]); } catch { fail('事项链接的 ID 编码无效'); }
  if (itemId === '.' || itemId === '..' || /[/\\\p{Cc}]/u.test(itemId)) fail('事项链接的 ID 无效');
  return { type: nodeType(route[1].slice(0, -1)), id: itemId };
}

function reqOrTask(value) {
  const type = nodeType(value);
  if (!['requirement', 'task'].includes(type)) fail('类型应为 req 或 task');
  return type;
}

function readInput(args) {
  if (!args.length) return {};
  let raw = args.join(' ');
  if (args[0] === '-' || args[0].startsWith('@')) {
    if (args.length !== 1) fail('文件或标准输入不能与其他 JSON 参数混用');
    raw = readFileSync(args[0] === '-' ? 0 : args[0].slice(1), 'utf8');
  }
  let input;
  try { input = JSON.parse(raw); } catch { fail('参数需要是 JSON'); }
  if (!input || Array.isArray(input) || typeof input !== 'object') fail('工具参数须为 JSON 对象');
  return input;
}

function listGroups(groups) {
  for (const [label, items] of Object.entries(groups)) printList(label, items);
  if (!Object.values(groups).some(items => items?.length)) console.log('没有符合条件的事项。');
}

async function dispatch({ name, args, o }) {
  const [first, second, third] = args;
  const json = data => console.log(JSON.stringify(data, null, 2));
  const out = (data, pretty) => o.json || !pretty ? json(data) : pretty(data);
  if (name === 'login') return login(o.server ?? loadConfig()?.server ?? 'http://localhost:8787', o.json);
  if (name === 'logout') {
    rmSync(CONFIG, { force: true });
    return out({ ok: true }, () => console.log('已退出。网页「设置」里可以撤销这个令牌。'));
  }
  const cfg = requireLogin();
  const run = (tool, input) => call(cfg, tool, input);
  const me = () => request(cfg, 'GET', '/api/me');
  const commentRows = comments => comments?.map(c => ({
    id: c.id, title: [c.author?.name ?? '成员', c.node.title, c.body].join(' · '),
  }));
  const pagination = () => ({ limit: integer(o.limit, 'limit', 1, 200), offset: integer(o.offset, 'offset', 0) });
  switch (name) {
    case 'whoami':
      return out(await me(), user => console.log(user.name + '  ' + cfg.server));
    case 'mine':
      return out(await run('list_my_items'), data => {
        listGroups({ 待我验收: data.toReview, 阻塞中: [...data.blocked.requirements, ...data.blocked.tasks],
          我参与的任务: data.doingTasks, 我参与的需求: data.ownedRequirements, 我提的想法: data.ideas,
          '提及和回复': commentRows(data.mentions) });
      });
    case 'reqs':
    case 'tasks': {
      const isReq = name === 'reqs';
      const person = isReq ? o.owner : o.assignee;
      if (o.mine && person) fail('--mine 与指定负责人或执行人不能同时使用');
      const actor = o.mine ? (await me()).id : person;
      const input = { topicId: one(o.topic, 'topic'), includeClosed: o.all, priority: o.priority, status: o.status, type: o.type,
        role: o.role, memberId: o['member-id'], tags: o.tag, blocked: o.blocked, query: o.query, ...pagination(), withPageInfo: o['page-info'] || !o.json || undefined,
        ...(isReq ? { ownerId: actor, dueBefore: o['due-before'], dueAfter: o['due-after'] } : { assigneeId: actor, reviewerId: o.reviewer, requirementId: o.req }) };
      return out(await run(isReq ? 'list_requirements' : 'list_tasks', input), data => {
        listGroups({ [isReq ? '需求' : '任务']: Array.isArray(data) ? data : data.items });
        if (data.hasMore) console.log('下一页：--offset ' + data.nextOffset);
      });
    }
    case 'search':
      return out(await run('search', { query: args.join(' '), ...pagination(), includeComments: o['include-comments'] }), data =>
        listGroups({ Topic: data.topics, 想法: data.ideas, 需求: data.requirements, 任务: data.tasks, 评论: commentRows(data.comments) }));
    case 'show': {
      const { type, id } = showTarget(first, second, cfg.server);
      if (type !== 'requirement' && o['include-comments']) {
        const [detail, comments] = await Promise.all([
          run('get_' + type, { id }),
          run('list_comments', { node: { type, id }, markRead: false }),
        ]);
        return out({ ...detail, comments });
      }
      return out(await run('get_' + type, { id, includeComments: o['include-comments'] }));
    }
    case 'activity':
      return out(await run('get_activity', {
        topicId: one(o.topic, 'topic'), from: o.from, to: o.to, includeReplies: o['include-replies'], ...pagination(),
      }), page => {
        if (!page.items.length) console.log('没有符合条件的动态。');
        for (const item of page.items) {
          const author = item.author?.name ?? item.actor?.name ?? '系统';
          const detail = item.body || (item.retracted ? '已撤回' : JSON.stringify(item.event));
          console.log(`${item.createdAt}  ${item.node.title}  ${author}  ${detail}`);
        }
        if (page.hasMore) console.log('下一页：--offset ' + page.nextOffset);
      });
    case 'board':
    case 'timeline': {
      const filters = { topicIds: o.topic, memberId: o['member-id'], role: o.role, priority: o.priority, status: o.status, type: o.type,
        mine: o.mine, overdue: o.overdue, blocked: o.blocked, unfinished: o.unfinished, query: o.query, from: o.from, to: o.to, includeTasks: !!o['include-tasks'] };
      if (name === 'timeline') return out(await run('timeline', { ...filters, dateMode: o['date-mode'] ?? 'gantt', includeClosed: o['include-closed'] }), data => {
        for (const [label, items] of [['需求', data.requirements], ['任务', data.tasks]]) {
          printList(label, items.map(it => ({ ...it, title: [it.plannedStartDate ?? '未设开始', it.dueDate ?? '未设截止'].join(' → ') + '  ' + it.title })));
        }
        if (!data.requirements.length && !data.tasks.length) console.log('没有符合条件的排期。');
      });
      return out(await run('board_summary', { ...filters, includePersonSummary: o['include-person-summary'] }), data => {
        if (data.byNodeType) {
          const { requirement, task } = data.byNodeType;
          console.log(o['include-tasks'] ? `需求 ${requirement.total} 个，任务 ${task.total} 个` : `需求 ${requirement.total} 个`);
        }
        for (const [label, counts] of [['状态', data.byStatus], ['Topic', data.byTopic], ['成员', data.byPerson]]) {
          if (counts) console.log(label + '：' + (Object.entries(counts).map(([key, count]) => (label === '状态' ? STATUS[key] ?? key : key) + ' ' + count).join('，') || '0'));
        }
        printList('逾期', data.overdue); printList('阻塞', data.blocked);
      });
    }
    case 'topic list':
      return out(await run('list_topics', { includeArchived: o.all }), topics => listGroups({ Topic: topics }));
    case 'topic show':
      return out(await run('get_topic', { id: first }));
    case 'topic add':
      return out(await run('create_topic', { name: args.join(' '), description: o.desc, ownerId: o.owner, idempotencyKey: o['idempotency-key'] }));
    case 'topic edit':
      if (o.name === undefined && o.desc === undefined && o.owner === undefined) fail('请指定 --name、--desc 或 --owner');
      return out(await run('update_topic', { id: first, name: o.name, description: o.desc, ownerId: o.owner }));
    case 'topic archive':
    case 'topic restore':
      return out(await run('update_topic', { id: first, archived: name === 'topic archive' }));
    case 'idea add':
    case 'req add':
    case 'task add': {
      const input = { title: args.join(' '), description: o.desc, tags: o.tag, idempotencyKey: o['idempotency-key'] };
      if (name !== 'idea add') {
        const members = o.member?.map(entry => {
          const [user, duty, role, ...extra] = entry.split(':');
          if (!user || !duty || extra.length) fail('--member 需要 用户:职责[:角色]');
          return { user, duty, role };
        });
        if (name === 'task add' && o.req && o.topic) fail('任务挂到需求后会继承 Topic，请仅指定 --req 或 --topic');
        Object.assign(input, { topicId: one(o.topic, 'topic'), type: one(o.type, 'type'), priority: one(o.priority, 'priority'),
          plannedStartDate: o.start, dueDate: o.due, members });
        if (name === 'req add') input.ownerId = o.owner;
        else Object.assign(input, { requirementId: o.req, assigneeId: o.assignee, reviewerId: o.reviewer });
      }
      return out(await run('create_' + nodeType(name.split(' ')[0]), input), d => console.log('已创建：' + d.title + '  (' + d.id + ')'));
    }
    case 'task dates': {
      if (o.start === undefined && o.due === undefined) fail('请指定 --start 或 --due');
      return out(await run('update_task', { id: first, plannedStartDate: o.start === 'none' ? null : o.start,
        dueDate: o.due === 'none' ? null : o.due, reason: o.reason }));
    }
    case 'member add':
    case 'member remove':
    case 'member update':
      if (!o.duty) fail('请指定 --duty owner|reviewer|member');
      return out(await run('change_member', { action: name.split(' ')[1], node: { type: reqOrTask(first), id: second },
        user: third, duty: o.duty, role: o.role, newDuty: o['new-duty'] }));
    case 'status': {
      const type = reqOrTask(first);
      if (o['open-tasks'] && (type !== 'requirement' || third !== 'done')) fail('--open-tasks 仅用于完成需求');
      return out(await run('update_' + type, { id: second, status: third, reason: o.reason, openTasks: o['open-tasks'] }), data => {
        console.log(data.title + '：' + (data.statusLabel ?? STATUS[data.status] ?? data.status));
        if (data.warning) console.log(data.warning);
      });
    }
    case 'block':
    case 'unblock': {
      const type = reqOrTask(first);
      const blocked = name === 'block';
      if (blocked && !o.reason?.trim()) fail('标记阻塞需要 --reason <原因>');
      return out(await run('update_' + type, { id: second, blocked, blockedReason: o.reason }), item =>
        console.log(item.title + (item.blocked ? ' 已标记阻塞：' + item.blockedReason : ' 已解除阻塞')));
    }
    case 'comment':
      return out(await run('add_comment', { node: { type: nodeType(first), id: second }, body: args.slice(2).join(' '), idempotencyKey: o['idempotency-key'] }), () => console.log('已评论。'));
    case 'tools':
      return out(await request(cfg, 'GET', '/api/tools'), tools => tools.forEach(t => console.log(t.name.padEnd(24) + ' ' + t.description)));
    case 'describe': {
      const tools = await request(cfg, 'GET', '/api/tools');
      const tool = tools.find(t => t.name === first);
      if (!tool) fail('没有这个工具：' + first, 'not_found');
      const example = tool.example ?? tool.inputSchema?.examples?.[0];
      return out(tool, () => {
        console.log(tool.name + '  ' + tool.description);
        if (tool.inputSchema) console.log(JSON.stringify(tool.inputSchema, null, 2));
        if (example) console.log("示例：vspace call " + tool.name + " '" + JSON.stringify(example).replaceAll("'", "'\\''") + "'");
        if (!tool.inputSchema) console.log('当前服务器未提供输入结构。');
      });
    }
    case 'call':
      return json(await run(first, readInput(args.slice(1))));
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const command = parseCommand(argv);
    if (command) await dispatch(command);
  } catch (error) {
    const code = error.cause?.code ?? error.code ?? 'cli_error';
    const message = code === 'ECONNREFUSED' ? '连不上服务器，请检查地址或服务是否启动' : error.message ?? String(error);
    const useJson = argv.slice(0, argv.includes('--') ? argv.indexOf('--') : argv.length).includes('--json');
    console.error(useJson ? JSON.stringify({ error: { code, message, status: error.status } }) : message);
    process.exit(1);
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
