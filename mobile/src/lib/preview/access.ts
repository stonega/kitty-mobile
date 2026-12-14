import { trustedTransport } from '../development.ts';

export type Connection = { base: string; token: string };
export type Scope = { path: string; kind: 'file' | 'directory' };
export type Choice = Scope & { label: 'file' | 'folder' | 'project' | 'parent' };
type Grant = Scope & { id: string; persistent: boolean; expiresAt?: number };
const statuses = [
  'pending',
  'approved',
  'cancelled',
  'denied',
  'expired',
  'dialog',
  'storage',
  'unavailable',
] as const;
export type Approval = Grant & { status: (typeof statuses)[number]; deadline: number };
export type Access = {
  policy: 'manual' | 'ask' | 'auto';
  roots: string[];
  grants: Grant[];
  pending: Approval | null;
};

function isScope(value: any): value is Scope {
  return (
    typeof value?.path === 'string' &&
    value.path.startsWith('/') &&
    ['file', 'directory'].includes(value.kind)
  );
}
function isId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
}
function isGrant(value: Grant): boolean {
  return isScope(value) && isId(value.id) && typeof value.persistent === 'boolean';
}
function isApproval(value: Approval): boolean {
  return isGrant(value) && statuses.includes(value.status) && Number.isSafeInteger(value.deadline);
}
export class AccessRequired extends Error {
  choices: Choice[];
  constructor(choices: Choice[]) {
    super('access_required');
    this.choices = choices;
  }
}
export function accessRequired(data: any) {
  const choices: Choice[] = data?.choices;
  if (data?.error !== 'access_required' || !Array.isArray(choices) || !choices.length || choices.length > 3)
    return;
  if (
    choices[0]?.kind === 'file' &&
    choices.every(
      (c) =>
        isScope(c) &&
        (c.kind === 'file' ? c.label === 'file' : ['folder', 'project', 'parent'].includes(c.label)),
    )
  )
    return new AccessRequired(choices);
}

async function call(ctx: Connection, route: string, method = 'GET', body?: object) {
  if (!trustedTransport(ctx.base) || !ctx.token) throw Error('secure');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(ctx.base + '/api/preview/' + route, {
      method,
      signal: controller.signal,
      headers: { Authorization: 'Bearer ' + ctx.token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Error(data?.error || (res.status === 404 ? 'upgrade' : 'network'));
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function readAccess(ctx: Connection): Promise<Access> {
  const data = await call(ctx, 'access');
  if (
    !['manual', 'ask', 'auto'].includes(data?.policy) ||
    !Array.isArray(data.roots) ||
    !data.roots.every((r: unknown) => typeof r === 'string') ||
    !Array.isArray(data.grants) ||
    !data.grants.every(isGrant) ||
    (data.pending !== null && !isApproval(data.pending))
  )
    throw Error('upgrade');
  return data;
}

export async function requestAccess(
  ctx: Connection,
  { kind, path }: Scope,
  persistent: boolean,
): Promise<Approval> {
  const data = await call(ctx, 'requests', 'POST', { kind, path, persistent });
  if (!isApproval(data)) throw Error('invalid');
  return data;
}

export async function requestStatus(ctx: Connection, id: string, cancel = false): Promise<Approval> {
  if (!isId(id)) throw Error('invalid');
  const data = await call(ctx, 'requests/' + id, cancel ? 'DELETE' : 'GET');
  if (!isApproval(data) || data.id !== id) throw Error('invalid');
  return data;
}

export async function revoke(ctx: Connection, id: string) {
  if (!isId(id)) throw Error('invalid');
  await call(ctx, 'grants/' + id, 'DELETE');
}
