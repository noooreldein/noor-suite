import { describe, it, expect, vi, afterEach } from 'vitest';
import { createProvider } from './index';

const reply = (status: number, body: unknown) => Promise.resolve({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
} as any);

afterEach(() => vi.restoreAllMocks());

describe('the model provider boundary', () => {
  it('posts one completion to our own origin, never a provider', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() => reply(200, { json: { a: 1 }, raw: '{"a":1}', stub: false }));
    const p = createProvider({ kind: 'remote', endpoint: '/ai' });
    const out = await p.complete({ system: 's', user: 'u' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/ai/complete');
    expect(out.json).toEqual({ a: 1 });
    expect(out.stub).toBe(false);
  });

  it('a spent day and a broken provider are two different sentences', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => reply(429, { code: 'budget_exhausted', limit: 100, used: 100 }));
    const p = createProvider({ kind: 'remote', endpoint: '/ai' });
    const spent = await p.complete({ system: 's', user: 'u' }).catch((e: Error) => e.message);

    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => reply(502, { code: 'provider_failed' }));
    const broke = await createProvider({ kind: 'remote', endpoint: '/ai' }).complete({ system: 's', user: 'u' }).catch((e: Error) => e.message);

    expect(spent).toContain('حصة');
    expect(broke).toContain('مزوّد النموذج');
    expect(spent).not.toBe(broke);
    // the reader is never told to wait when the truth is a broken key
    expect(broke).not.toContain('بكرة');
  });

  it('the local provider is honest about being a stub', async () => {
    const out = await createProvider({ kind: 'local' }).complete({ system: 's', user: 'u', schema: { type: 'object', properties: { a: { type: 'string' } } } });
    expect(out.stub).toBe(true);
  });
});
