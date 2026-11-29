import { openDatabase } from './db/index.js';
import { Service } from './service.js';

const db = await openDatabase();
const service = new Service(db);
try {
  const names = ['林夏', '周舟', '陈默', '许宁', '老唐'];
  const users = await Promise.all(
    names.map((name) =>
      db.client.user.upsert({
        where: { imId: `example:${name}` },
        create: { id: `example:${name}`, imId: `example:${name}`, name },
        update: {},
      }),
    ),
  );
  const [lin, zhou, chen, xu, tang] = users.map((user) => user!.id) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const actor = { id: lin, source: 'web' };
  if (
    (await service.list('topic', { includeClosed: 'true' })).some(
      (n) => n.title === '会员与支付' && n.createdBy === lin,
    )
  ) {
    console.log('示例数据已存在');
  } else {
    const payments = await service.create('topic', { title: '会员与支付', ownerId: lin }, actor);
    const account = await service.create('topic', { title: '账号与安全', ownerId: chen }, actor);
    await service.create('topic', { title: '基础架构', ownerId: chen }, actor);
    const tag = await service.tag({ name: '支付渠道', description: '支付方式及渠道' }, actor);
    const req = await service.create(
      'requirement',
      {
        title: '会员自动续费',
        topicId: payments.id,
        priority: 'P1',
        ownerId: lin,
        participantIds: [zhou, chen, xu],
        status: '待开始',
        planEnd: '2026-12-20',
      },
      actor,
    );
    await service.addComment(
      {
        node: { kind: 'requirement', id: req.id },
        content: 'PRD 和设计稿：https://example.com/prd https://example.com/design',
      },
      actor,
    );
    const task = await service.create(
      'task',
      { title: '续费设置页', requirementId: req.id, assigneeId: zhou, reviewerId: xu },
      actor,
    );
    await service.update(
      'task',
      task.id,
      { status: '进行中', blocked: true, blockedReason: '等待支付渠道测试账号' },
      { id: zhou, source: 'web' },
    );
    await service.create(
      'task',
      {
        title: '续费扣款服务',
        requirementId: req.id,
        assigneeId: chen,
        reviewerId: zhou,
        status: '待验收',
      },
      actor,
    );
    await service.create(
      'task',
      { title: '续费流程测试', requirementId: req.id, assigneeId: xu },
      actor,
    );
    await service.create(
      'task',
      { title: '修改用户协议条款', topicId: account.id, assigneeId: chen },
      actor,
    );
    const discount = await service.create(
      'requirement',
      { title: '会员专属折扣', topicId: payments.id, ownerId: lin },
      actor,
    );
    await service.link(req.id, discount.id, actor);
    const idea = await service.create(
      'idea',
      {
        title: '团队需求协作工具',
        ownerId: tang,
        status: '已有结论',
        conclusion: '建设团队自己的协作工具',
      },
      { id: tang, source: 'web' },
    );
    await service.convertIdea(
      idea.id,
      { title: '协作工具后端与数据模型' },
      { id: tang, source: 'web' },
    );
    const apple = await service.create(
      'requirement',
      { title: '支持 Apple Pay', ownerId: tang },
      { id: tang, source: 'web' },
    );
    await service.setTag(apple.id, tag.id, true, actor);
    console.log('已生成虚构团队示例数据');
  }
} finally {
  await db.close();
}
