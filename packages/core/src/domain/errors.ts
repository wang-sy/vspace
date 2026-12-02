export type DomainErrorCode = 'not_found' | 'invalid' | 'forbidden' | 'conflict';

/** 领域层抛出的可预期错误；REST 和 MCP 把它翻译成对应的状态码和提示。 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

export const notFound = (what: string) => new DomainError('not_found', `${what}不存在`);
export const invalid = (message: string) => new DomainError('invalid', message);
export const forbidden = (message: string) => new DomainError('forbidden', message);
export const conflict = (message: string) => new DomainError('conflict', message);
