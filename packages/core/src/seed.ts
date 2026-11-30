// 示例数据：一个小游戏平台团队的日常。用于本地体验和界面验证。
// 用法：pnpm db:seed（已有数据时跳过）。开发登录时输入下面的成员名即可切换身份。
import { createDb } from './db.ts';
import type { Ctx } from './domain/context.ts';
import { addComment } from './domain/comments.ts';
import { convertIdea, createIdea, updateIdea } from './domain/ideas.ts';
import { createRequirement, updateRequirement } from './domain/requirements.ts';
import { createTask, updateTask } from './domain/tasks.ts';
import { createTopic } from './domain/topics.ts';
import { upsertUser } from './domain/users.ts';

const NAMES = ['周舟', '林夏', '许诺', '陈默', '沈清'] as const;
type Name = (typeof NAMES)[number];

const day = (offset: number) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return d.toISOString().slice(0, 10);
};

async function main() {
  const db = createDb();
  if ((await db.topic.count()) > 0) {
    console.log('已有数据，跳过示例数据。');
    await db.$disconnect();
    return;
  }
  const ids = {} as Record<Name, string>;
  const as = {} as Record<Name, Ctx>;
  for (const name of NAMES) {
    const u = await upsertUser(db, { imUserId: `dev_${name}`, name });
    ids[name] = u.id;
    as[name] = { db, actor: { userId: u.id, via: 'web', clientName: null } };
  }
  const agent = (name: Name): Ctx => ({ db, actor: { userId: ids[name], via: 'agent', clientName: 'Claude Code' } });
  const { 周舟: wang, 林夏: li, 许诺: zhang, 陈默: chen, 沈清: liu } = as;

  const growth = await createTopic(wang, { name: '增长', description: '新用户获取、分享裂变和留存。', ownerId: ids.周舟 });
  const creator = await createTopic(li, { name: '创作者工具', description: '让创作者更快做出可玩的 H5 小游戏。', ownerId: ids.林夏 });
  const infra = await createTopic(chen, { name: '基础体验', description: '加载速度、稳定性和兼容性。', ownerId: ids.陈默 });

  // ---------- 需求与任务 ----------
  const share = await createRequirement(wang, {
    title: '游戏结算页分享卡片',
    description: '玩家通关后生成带成绩的分享卡片，可以一键发到飞书群和微信。\n\n**验收标准**\n- 卡片 1 秒内生成\n- 点击卡片直接进入游戏',
    topicId: growth.id,
    type: 'product',
    priority: 'P1',
    members: [
      { user: ids.许诺, duty: 'owner', role: '产品' },
      { user: ids.陈默, duty: 'owner', role: '前端' },
      { user: ids.沈清, duty: 'member', role: '后端' },
      { user: ids.周舟, duty: 'member', role: '测试' },
    ],
    tags: ['分享', 'Q4 目标'],
    plannedStartDate: day(-10),
    dueDate: day(4),
    status: 'planned',
  });
  await updateRequirement(zhang, { id: share.id, status: 'in_progress' });
  const card = await createTask(zhang, { title: '卡片模板设计稿', requirementId: share.id, assigneeId: ids.许诺, reviewerId: ids.周舟, dueDate: day(-2), tags: ['设计'] });
  await updateTask(zhang, { id: card.id, status: 'in_progress' });
  await updateTask(zhang, { id: card.id, status: 'to_review' });
  const render = await createTask(liu, { title: '服务端渲染分享图', description: '用 Satori 渲染，结果缓存到对象存储。', requirementId: share.id, assigneeId: ids.沈清, reviewerId: ids.陈默, dueDate: day(2), priority: 'P1' });
  await updateTask(liu, { id: render.id, status: 'in_progress' });
  await updateTask(liu, { id: render.id, blocked: true, blockedReason: '对象存储的生产 Bucket 还没开通，已找运维申请。' });
  await createTask(chen, { title: '分享落地页埋点', requirementId: share.id, assigneeId: ids.陈默, dueDate: day(3) });
  await addComment(zhang, { node: { type: 'requirement', id: share.id }, body: '设计稿初版在这里，@周舟 帮忙看看配色 https://www.figma.com/file/demo/share-card', mentionIds: [ids.周舟] });
  const c1 = await addComment(wang, { node: { type: 'requirement', id: share.id }, body: '卡片只放成绩和游戏封面，不放二维码，扫码转化太低。' });
  await addComment(liu, { node: { type: 'requirement', id: share.id }, parentId: c1.id, body: '收到，那渲染这边就不用生成二维码了。' });

  const invite = await createRequirement(wang, { title: '邀请好友得体力', topicId: growth.id, priority: 'P2', ownerId: ids.周舟, tags: ['分享'], status: 'backlog' });
  await addComment(wang, { node: { type: 'requirement', id: invite.id }, body: '等分享卡片上线后看数据再定奖励规则。' });

  const editor = await createRequirement(li, {
    title: '编辑器支持图层分组',
    description: '图层多了以后很难找，支持把图层拖进分组、折叠分组。',
    topicId: creator.id,
    type: 'product',
    priority: 'P1',
    ownerId: ids.林夏,
    tags: ['编辑器'],
    dueDate: day(9),
    status: 'planned',
  });
  await updateRequirement(li, { id: editor.id, status: 'in_progress' });
  const g1 = await createTask(li, { title: '图层树数据结构改造', requirementId: editor.id, assigneeId: ids.林夏, dueDate: day(1) });
  await updateTask(li, { id: g1.id, status: 'in_progress' });
  await updateTask(li, { id: g1.id, status: 'done' });
  const g2 = await createTask(li, { title: '分组拖拽交互', requirementId: editor.id, assigneeId: ids.林夏, reviewerId: ids.许诺, dueDate: day(5) });
  await updateTask(li, { id: g2.id, status: 'in_progress' });
  await addComment(agent('林夏'), { node: { type: 'task', id: g2.id }, body: '已完成拖拽排序，正在处理跨分组拖动。MR: https://gitlab.example.com/combos/editor/-/merge_requests/128' });

  const assets = await createRequirement(li, { title: 'AI 生成素材的版权标记', topicId: creator.id, priority: 'P2', ownerId: ids.许诺, status: 'backlog', tags: ['合规'] });
  await updateRequirement(li, { id: assets.id, status: 'paused', reason: '等法务给出统一口径后再做。' });

  const loading = await createRequirement(chen, {
    title: '首屏加载降到 1.5 秒以内',
    description: '目前 P75 首屏 2.8 秒。拆包 + 预加载 + 资源压缩。',
    topicId: infra.id,
    type: 'tech',
    priority: 'P0',
    ownerId: ids.陈默,
    participantIds: [ids.沈清],
    tags: ['性能', 'Q4 目标'],
    dueDate: day(-1),
    status: 'planned',
  });
  await updateRequirement(chen, { id: loading.id, status: 'in_progress' });
  await updateRequirement(chen, { id: loading.id, dueDate: day(6), reason: '预加载方案需要和 CDN 联调，多两天。' });
  const l1 = await createTask(chen, { title: '引擎代码拆包', requirementId: loading.id, assigneeId: ids.陈默, reviewerId: ids.沈清 });
  await updateTask(chen, { id: l1.id, status: 'in_progress' });
  await updateTask(chen, { id: l1.id, status: 'to_review' });
  await updateTask(liu, { id: l1.id, status: 'reviewing' });
  await createTask(liu, { title: '图片资源转 WebP', requirementId: loading.id, assigneeId: ids.沈清, dueDate: day(4) });
  await addComment(chen, { node: { type: 'requirement', id: loading.id }, body: '先不上 HTTP/3，CDN 那边灰度还不稳定。' });

  const crash = await createRequirement(liu, { title: 'iOS 15 上音频偶发无声', topicId: infra.id, type: 'bug', priority: 'P1', ownerId: ids.沈清, status: 'in_progress', tags: ['兼容性'] });
  await updateRequirement(liu, { id: crash.id, blocked: true, blockedReason: '复现不了，需要有 iOS 15 设备的同学帮忙抓日志。' });

  const done = await createRequirement(wang, { title: '新手引导改成三步', topicId: growth.id, ownerId: ids.许诺, status: 'in_progress', priority: 'P2' });
  await updateRequirement(zhang, { id: done.id, status: 'reviewing' });
  await updateRequirement(wang, { id: done.id, status: 'done' });

  // 零散任务：直接挂在 Topic 下 / 完全未归类
  await createTask(chen, { title: '整理本周线上错误 Top 10', topicId: infra.id, assigneeId: ids.陈默, dueDate: day(1) });
  await createTask(wang, { title: '准备周会数据', assigneeId: ids.周舟, dueDate: day(0) });
  await createRequirement(liu, { title: '登录页文案统一', priority: 'P3', ownerId: ids.沈清 });

  // ---------- 想法 ----------
  const daily = await createIdea(zhang, { title: '每日挑战关卡', description: '每天一个固定关卡，全服排行，第二天公布前十。', tags: ['留存'] });
  await addComment(wang, { node: { type: 'idea', id: daily.id }, body: '方向不错，排行榜要防刷。' });
  await addComment(chen, { node: { type: 'idea', id: daily.id }, body: '关卡可以复用创作者投稿的精选游戏。' });
  await updateIdea(zhang, { id: daily.id, status: 'discussing' });
  await createIdea(liu, { title: '游戏内语音聊天', tags: ['社交'] });
  await createIdea(chen, { title: '创作者收益看板', description: '让创作者看到自己游戏带来的游玩时长和分成。' });
  const tpl = await createIdea(li, { title: '提供 10 个可改造的模板游戏', tags: ['编辑器'] });
  await updateIdea(li, { id: tpl.id, conclusion: '先做 5 个最常见玩法的模板，验证使用率后再扩充。' });
  await convertIdea(li, { id: tpl.id, requirements: [{ title: '首批 5 个模板游戏', topicId: creator.id, ownerId: ids.林夏, priority: 'P2' }] });

  console.log(`示例数据已写入。开发登录可用：${NAMES.join('、')}`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
