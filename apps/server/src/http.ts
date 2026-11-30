// 请求上下文：依赖、当前用户、错误翻译。
import type { Actor, Ctx, Db } from '@vspace/core';
import { DomainError } from '@vspace/core';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import type { Config } from './config.ts';
import type { ImAdapter } from './im/adapter.ts';

export interface Deps {
  db: Db;
  config: Config;
  im: ImAdapter;
}

export type AppEnv = {
  Variables: {
    actor: Actor | null;
  };
};

export type AppContext = Context<AppEnv>;

export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const unauthorized = () => new HttpError(401, 'unauthorized', '请先登录');

export function requireActor(c: AppContext): Actor {
  const actor = c.get('actor');
  if (!actor) throw unauthorized();
  return actor;
}

export function ctxOf(c: AppContext, db: Db): Ctx {
  return { db, actor: requireActor(c) };
}

/** 把 zod 校验错误整理成一句中文。 */
export function zodMessage(error: ZodError): string {
  const names: Record<string, string> = { title: '标题', status: '状态', priority: '优先级', type: '类型', reason: '原因', description: '描述', name: '名称' };
  return error.issues.map((issue) => {
    const key = String(issue.path.at(-1) ?? '');
    const field = names[key] ?? (key || '参数');
    if (issue.code === 'invalid_enum_value') return `${field}取值无效，可选：${issue.options.join('、')}`;
    if (issue.code === 'too_big') return issue.type === 'string' ? `${field}不能超过 ${issue.maximum} 字` : `${field}不能超过 ${issue.maximum} 项`;
    if (issue.code === 'too_small') return issue.type === 'string' ? `${field}至少需要 ${issue.minimum} 字` : `${field}至少需要 ${issue.minimum} 项`;
    if (issue.code === 'invalid_type') return `${field}格式不正确${issue.received === 'undefined' ? '，请填写' : ''}`;
    if (issue.code === 'invalid_string') return `${field}格式不正确`;
    return /[一-鿿]/.test(issue.message) ? issue.message : `${field}不符合要求`;
  }).join('；');
}

const DOMAIN_STATUS: Record<DomainError['code'], ContentfulStatusCode> = {
  not_found: 404,
  invalid: 400,
  forbidden: 403,
  conflict: 409,
};

export function toErrorResponse(error: unknown): { status: ContentfulStatusCode; code: string; message: string } {
  if (error instanceof HttpError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof DomainError) {
    return { status: DOMAIN_STATUS[error.code], code: error.code, message: error.message };
  }
  if (error instanceof ZodError) return { status: 400, code: 'invalid', message: zodMessage(error) };
  console.error(error);
  return { status: 500, code: 'internal', message: '服务器出错了，请稍后再试' };
}
