export const authErrors: Record<string, string> = {
  feishu_unavailable: '服务器还没有配置飞书登录。',
  feishu_failed: '飞书登录失败，请重试。',
  not_member: '请使用本企业的飞书账号登录。',
  identity_conflict: '飞书身份和现有账号的关联不一致，请联系管理员核对。',
  kntech_unavailable: '暂时无法验证原有企业身份，请稍后重试。',
  directory_unavailable: '飞书通讯录暂时无法验证身份，请稍后重试。',
  identity_unlinked: '暂时无法确认你在 VSpace 的原账号。已有需求或任务的成员请联系管理员核对。首次使用可创建新账号。',
  join_expired: '首次加入确认已过期，请重新登录。',
  state: '授权已过期，请重新发起。',
  link_session: '关联会话已变更或过期，请从设置重新发起。',
};
