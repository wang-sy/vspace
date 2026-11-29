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
  return error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join('.')}：${issue.message}` : issue.message))
    .join('；');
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
