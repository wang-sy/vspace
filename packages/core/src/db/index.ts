import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

type Entity = { id: string };
type Constructor<T extends Entity> = new () => T;
type Client = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;
type Delegate = {
  findMany(args?: unknown): Promise<Record<string, unknown>[]>;
  upsert(args: unknown): Promise<unknown>;
};
const coreDir = resolve(fileURLToPath(new URL('../../', import.meta.url)));

function where(input: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (k === '$or') result.OR = (v as Record<string, unknown>[]).map(where);
    else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      const o = v as Record<string, unknown>;
      result[k] =
        '$in' in o
          ? { in: o.$in }
          : '$like' in o
            ? { contains: String(o.$like).replace(/^%|%$/g, '') }
            : v;
    } else result[k] = v;
  }
  return result;
}

/** Small unit-of-work adapter for the existing domain model, backed exclusively by Prisma. */
export class EntityManager {
  private identity = new Map<string, { model: string; value: Entity }>();
  constructor(private client: Client) {}
  private delegate(model: string): Delegate {
    return (this.client as unknown as Record<string, Delegate>)[model]!;
  }
  private model<T extends Entity>(cls: Constructor<T>): string {
    return cls.name[0]!.toLowerCase() + cls.name.slice(1);
  }
  create<T extends Entity>(cls: Constructor<T>, values: Partial<T>): T {
    return Object.assign(new cls(), values);
  }
  persist<T extends Entity>(entity: T): void {
    const name = entity.constructor.name;
    const model = name[0]!.toLowerCase() + name.slice(1);
    this.identity.set(`${model}:${entity.id}`, { model, value: entity });
  }
  async find<T extends Entity>(
    cls: Constructor<T>,
    filter: Record<string, unknown>,
    options?: { orderBy?: Record<string, 'asc' | 'desc'> },
  ): Promise<T[]> {
    const model = this.model(cls);
    const rows = await this.delegate(model).findMany({
      where: where(filter),
      ...(options?.orderBy ? { orderBy: options.orderBy } : {}),
    });
    return rows.map((row) => {
      const key = `${model}:${row.id}`;
      const cached = this.identity.get(key);
      if (cached) return cached.value as T;
      const entity = Object.assign(new cls(), row);
      this.identity.set(key, { model, value: entity });
      return entity;
    });
  }
  async findOne<T extends Entity>(
    cls: Constructor<T>,
    filter: Record<string, unknown>,
  ): Promise<T | null> {
    return (await this.find(cls, filter))[0] ?? null;
  }
  async flush(): Promise<void> {
    for (const { model, value } of this.identity.values()) {
      const data = Object.fromEntries(
        Object.entries(value).filter(
          ([key, v]) => v !== undefined && !(v === null && ['payload', 'data'].includes(key)),
        ),
      );
      await this.delegate(model).upsert({ where: { id: value.id }, create: data, update: data });
    }
  }
  fork(): EntityManager {
    return new EntityManager(this.client);
  }
}
export class Database {
  readonly em: EntityManager & {
    transactional<T>(fn: (em: EntityManager) => Promise<T>): Promise<T>;
  };
  readonly schema: { create(): Promise<void>; update(): Promise<void> };
  constructor(
    readonly client: PrismaClient,
    readonly url: string,
    readonly provider: string,
  ) {
    const manager = new EntityManager(client);
    this.em = Object.assign(manager, {
      transactional: async <T>(fn: (em: EntityManager) => Promise<T>) =>
        client.$transaction(
          async (tx) => {
            const em = new EntityManager(tx);
            const result = await fn(em);
            await em.flush();
            return result;
          },
          { timeout: 30000 },
        ),
    });
    this.schema = { create: async () => this.migrate(), update: async () => this.migrate() };
  }
  private async migrate() {
    const p = spawnSync(
      'pnpm',
      [
        'exec',
        'prisma',
        'db',
        'push',
        '--skip-generate',
        '--schema',
        `prisma/${this.provider}/schema.prisma`,
      ],
      { cwd: coreDir, env: { ...process.env, DATABASE_URL: this.url }, encoding: 'utf8' },
    );
    if (p.status !== 0) throw new Error(p.stderr || p.stdout);
  }
  async close() {
    await this.client.$disconnect();
  }
}
export async function openDatabase(
  provider = process.env.DB_PROVIDER ?? process.env.DB_DRIVER ?? 'sqlite',
  url = process.env.DATABASE_URL,
) {
  if (!['sqlite', 'postgresql'].includes(provider))
    throw new Error(`Unsupported DB_PROVIDER: ${provider}`);
  if (provider === 'sqlite')
    url =
      url === ':memory:'
        ? `file:${join(tmpdir(), `vspace-${randomUUID()}.sqlite`)}`
        : !url
          ? `file:${resolve(coreDir, '../../vspace.sqlite')}`
          : url.startsWith('file:')
            ? url
            : `file:${resolve(url)}`;
  if (!url) throw new Error('DATABASE_URL is required for PostgreSQL');
  return new Database(new PrismaClient({ datasources: { db: { url } } }), url, provider);
}
