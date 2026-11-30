#!/usr/bin/env node
// VSpace 命令行：设备码登录，之后通过 /api/tools 调用与 MCP 相同的工具。只用 Node 内置模块。
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const CONFIG = process.env.VSPACE_CONFIG || join(homedir(), '.config', 'vspace', 'config.json');

const HELP = `用法：vspace <命令> [参数]

  login [--server URL]        在浏览器里确认后登录（默认 http://localhost:8787）
  logout                      退出并删除本机令牌
  whoami                      当前登录的账号
  mine                        和我相关：待我验收、我在做的、阻塞、@我
  reqs [--topic T] [--mine]   需求列表（--all 含已结束）
  tasks [--req ID] [--mine]   任务列表（--all 含已结束）
  idea add <标题> [--desc 描述]
  req add <标题> [--topic T] [--owner 用户ID] [--priority P1]
  task add <标题> [--req 需求ID] [--topic T] [--assignee 用户ID]
  task dates <ID> [--start YYYY-MM-DD|none] [--due YYYY-MM-DD|none]
  member <add|remove|update> <req|task> <节点ID> <用户> --duty owner|reviewer|member [--role 角色] [--new-duty 职责]
  新建时可重复 --member 用户:职责:角色 以指定多个成员
  status <req|task> <ID> <状态>   例如 vspace status task t_123 done
  comment <类型> <ID> <内容>
  tools                       列出全部工具
  call <工具名> [JSON]          直接调用任意工具，例如 vspace call search '{"query":"分享"}'

加 --json 输出原始 JSON。`;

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

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function request(cfg, method, path, body) {
  const res = await fetch(cfg.server + path, {
    method,
    headers: { 'content-type': 'application/json', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (res.status === 401) fail('登录已失效，请运行 vspace login');
  if (!res.ok) fail(data?.error?.message ?? data?.message ?? `请求失败（${res.status}）`);
  return data;
}

function requireLogin() {
  const cfg = loadConfig();
  if (!cfg?.token) fail('还没有登录，请先运行 vspace login');
  return cfg;
}

const call = (cfg, name, input = {}) => request(cfg, 'POST', `/api/tools/${name}`, input);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(server) {
  const cfg = { server: server.replace(/\/+$/, '') };
  const start = await request(cfg, 'POST', '/api/device/code', { clientName: `vspace CLI（${hostname()}）` });
  console.log(`在浏览器中打开并确认：\n\n  ${start.verificationUriComplete}\n\n验证码：${start.userCode}\n`);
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
      console.log(`已登录：${data.user.name}`);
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
  return `  ${(STATUS[item.status] ?? item.status ?? '').padEnd(4, '　')}  ${item.title}  ${flags}${who ? `  @${who}` : ''}  (${item.id})`;
};
function printList(title, items) {
  if (!items?.length) return;
  console.log(`\n${title}（${items.length}）`);
  for (const it of items) console.log(line(it));
}

export async function main(argv = process.argv.slice(2)) {
  const { values: o, positionals: args } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      server: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      topic: { type: 'string' }, req: { type: 'string' }, owner: { type: 'string' }, assignee: { type: 'string' },
      member: { type: 'string', multiple: true }, duty: { type: 'string' }, role: { type: 'string' }, 'new-duty': { type: 'string' },
      start: { type: 'string' }, due: { type: 'string' },
      priority: { type: 'string' }, desc: { type: 'string' }, mine: { type: 'boolean' }, all: { type: 'boolean' },
    },
  });
  const [cmd, sub, ...rest] = args;
  const out = (data, pretty) => (o.json || !pretty ? console.log(JSON.stringify(data, null, 2)) : pretty(data));
  if (!cmd || o.help || cmd === 'help') return console.log(HELP);

  if (cmd === 'login') return login(o.server ?? loadConfig()?.server ?? 'http://localhost:8787');
  if (cmd === 'logout') {
    rmSync(CONFIG, { force: true });
    return console.log('已退出。网页「设置」里可以撤销这个令牌。');
  }
  const cfg = requireLogin();
  const meId = async () => (await request(cfg, 'GET', '/api/me')).id;

  switch (cmd) {
    case 'member': {
      const [type, id, user] = rest;
      if (!['add', 'remove', 'update'].includes(sub) || !['req', 'task'].includes(type) || !id || !user || !o.duty) fail('用法：member <add|remove|update> <req|task> <节点ID> <用户> --duty 职责');
      return out(await call(cfg, 'change_member', { action: sub, node: { type: type === 'req' ? 'requirement' : 'task', id }, user, duty: o.duty, role: o.role, newDuty: o['new-duty'] }));
    }
    case 'whoami': {
      const me = await request(cfg, 'GET', '/api/me');
      return out(me, () => console.log(`${me.name}  ${cfg.server}`));
    }
    case 'mine': {
      const d = await call(cfg, 'list_my_items');
      return out(d, () => {
        printList('待我验收', d.toReview);
        printList('阻塞中', [...d.blocked.requirements, ...d.blocked.tasks]);
        printList('我在做的任务', d.doingTasks);
        printList('我负责的需求', d.ownedRequirements);
        if (d.mentions.length) console.log(`\n@我的评论 ${d.mentions.length} 条，请在网页查看。`);
      });
    }
    case 'reqs': {
      const input = { topicId: o.topic, includeClosed: o.all || undefined, ownerId: o.mine ? await meId() : undefined };
      const d = await call(cfg, 'list_requirements', input);
      return out(d, () => printList('需求', d));
    }
    case 'tasks': {
      const input = { requirementId: o.req, topicId: o.topic, includeClosed: o.all || undefined, assigneeId: o.mine ? await meId() : undefined };
      const d = await call(cfg, 'list_tasks', input);
      return out(d, () => printList('任务', d));
    }
    case 'idea':
    case 'req':
    case 'task': {
      if (cmd === 'task' && sub === 'dates' && rest[0] && (o.start !== undefined || o.due !== undefined)) {
        return out(await call(cfg, 'update_task', { id: rest[0], ...(o.start !== undefined ? { plannedStartDate: o.start === 'none' ? null : o.start } : {}), ...(o.due !== undefined ? { dueDate: o.due === 'none' ? null : o.due } : {}) }));
      }
      if (sub !== 'add' || !rest[0]) fail(HELP);
      const title = rest.join(' ');
      const name = { idea: 'create_idea', req: 'create_requirement', task: 'create_task' }[cmd];
      const members = o.member?.map((entry) => { const [user, duty, role] = entry.split(':'); return { user, duty, role }; });
      const input = { title, description: o.desc, topicId: o.topic, requirementId: o.req, ownerId: o.owner, assigneeId: o.assignee, priority: o.priority, members, ...(cmd === 'task' ? { plannedStartDate: o.start, dueDate: o.due } : {}) };
      if (cmd === 'idea') for (const k of ['topicId', 'requirementId', 'ownerId', 'assigneeId', 'priority']) delete input[k];
      if (cmd === 'req') for (const k of ['requirementId', 'assigneeId']) delete input[k];
      if (cmd === 'task') delete input.ownerId;
      const d = await call(cfg, name, input);
      return out(d, () => console.log(`已创建：${d.title}  (${d.id})`));
    }
    case 'status': {
      const [id, status] = rest;
      if (!['req', 'task'].includes(sub) || !id || !status) fail(HELP);
      const d = await call(cfg, sub === 'req' ? 'update_requirement' : 'update_task', { id, status });
      return out(d, () => console.log(`${d.title}：${STATUS[d.status] ?? d.status}`));
    }
    case 'comment': {
      const [id, ...words] = rest;
      const type = { req: 'requirement', task: 'task', idea: 'idea', topic: 'topic' }[sub] ?? sub;
      if (!id || !words.length) fail(HELP);
      const d = await call(cfg, 'add_comment', { node: { type, id }, body: words.join(' ') });
      return out(d, () => console.log('已评论。'));
    }
    case 'tools': {
      const d = await request(cfg, 'GET', '/api/tools');
      return out(d, () => d.forEach((t) => console.log(`${t.name.padEnd(22)} ${t.description}`)));
    }
    case 'call': {
      if (!sub) fail('用法：vspace call <工具名> [JSON]');
      let input = {};
      if (rest[0]) {
        try {
          input = JSON.parse(rest.join(' '));
        } catch {
          fail('参数需要是 JSON');
        }
      }
      return console.log(JSON.stringify(await call(cfg, sub, input), null, 2));
    }
    default:
      fail(`未知命令：${cmd}\n\n${HELP}`);
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => fail(e?.cause?.code === 'ECONNREFUSED' ? '连不上服务器，请检查地址或服务是否启动' : String(e?.message ?? e)));
}
