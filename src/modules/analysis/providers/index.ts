/**
 * The one place a model is called.
 *
 * The rule the port has to keep: no provider key ever reaches the browser, and
 * swapping a hosted API for a local model is a config change, not a rewrite.
 * So there is exactly one interface (`ModelProvider`), exactly one config value
 * (`settings.aiProvider` = 'local' | 'remote'), and two adapters:
 *
 *  - `local`  — a deterministic, schema-shaped stub. It needs nothing, which is
 *               what lets the Suite run with no provider at all and lets the
 *               tests exercise the whole chain. It is honest about itself:
 *               every result carries `stub: true` and the page says so.
 *  - `remote` — posts one completion to the Suite's own `ai-api` service, which
 *               holds the key in its environment and talks to whichever model is
 *               configured there. The browser only ever sends a prompt to our
 *               own origin, so there is no key in the bundle, in localStorage or
 *               in a request the browser makes to a third party.
 *
 * The remote adapter sends `{system, user, schema}` and expects `{json, raw}`.
 * That is the whole contract between the app and the runner; a different model
 * behind the runner changes nothing here.
 */

export interface CompletionRequest {
  system: string;
  user: string;
  /** JSON Schema the answer should satisfy. The runner passes it to providers that support it. */
  schema?: object;
}

export interface CompletionResult {
  json: unknown;
  raw: string;
  provider: string;
  /** True when no model answered and this is a placeholder. The UI must say so. */
  stub: boolean;
}

export interface ModelProvider {
  readonly id: string;
  readonly label: string;
  readonly stub: boolean;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

export type ProviderKind = 'local' | 'remote';

export interface ProviderConfig {
  kind: ProviderKind;
  /** Where the runner lives. Same origin by default, proxied by Caddy. */
  endpoint?: string;
  /** Returns the caller's Supabase access token. Never a provider key. */
  getToken?: () => string | null;
  timeoutMs?: number;
}

export const DEFAULT_AI_ENDPOINT = '/ai';
export const DEFAULT_TIMEOUT_MS = 120_000;

/** Builds a schema-shaped object with a visible marker in every string. */
export function stubFromSchema(schema: unknown, marker = '—'): any {
  const build = (node: any): any => {
    if (!node || typeof node !== 'object') return marker;
    if (node.type === 'array') return [];
    if (node.type === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, sub] of Object.entries(node.properties || {})) out[key] = build(sub);
      return out;
    }
    if (node.type === 'number' || node.type === 'integer') return 0;
    if (node.type === 'boolean') return false;
    if (Array.isArray(node.enum) && node.enum.length) return node.enum[0];
    return marker;
  };
  const built = build(schema);
  return built && typeof built === 'object' ? { ...built, _stub: true } : built;
}

function localProvider(): ModelProvider {
  return {
    id: 'local',
    label: 'محلي (بلا مزوّد)',
    stub: true,
    async complete(req) {
      const json = stubFromSchema(req.schema, 'لم يُضبط مزوّد نموذج بعد');
      return { json, raw: JSON.stringify(json), provider: 'local', stub: true };
    },
  };
}

function remoteProvider(cfg: ProviderConfig): ModelProvider {
  const endpoint = (cfg.endpoint || DEFAULT_AI_ENDPOINT).replace(/\/$/, '');
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    id: 'remote',
    label: 'مزوّد مُهيّأ على الخادم',
    stub: false,
    async complete(req) {
      const token = cfg.getToken?.() || null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${endpoint}/complete`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(req),
          signal: controller.signal,
        });
        if (!res.ok) {
          // Two causes, two words. A spent day and a broken provider used to arrive as
          // the same sentence, so the reader could not tell whether to wait or to look
          // at their key. The runner names them: budget_exhausted and provider_failed.
          const body = await res.text().catch(() => '');
          let code = '';
          try { code = JSON.parse(body)?.code || ''; } catch { /* not json */ }
          if (code === 'budget_exhausted') {
            throw new Error('خلصت حصة النهاردة من استدعاءات النموذج — جرّب تاني بكرة، أو ارفع الحد اليومي على الخادم.');
          }
          if (code === 'provider_failed') {
            throw new Error('مزوّد النموذج رفض الطلب أو وقع — ده مش حد الاستخدام. راجع المفتاح والحالة عند المزوّد.');
          }
          if (code === 'no_provider' || code === 'budget_unavailable') {
            throw new Error('مفيش مزوّد نموذج متظبّط على الخادم دلوقتي، فالتحليل شغّال على نسخة تجريبية.');
          }
          throw new Error(`تعذّر الوصول إلى مزوّد النموذج (${res.status}) ${body.slice(0, 200)}`.trim());
        }
        const payload = (await res.json()) as { json?: unknown; raw?: string; provider?: string; stub?: boolean };
        return {
          json: payload.json ?? {},
          raw: payload.raw ?? '',
          provider: payload.provider || 'remote',
          stub: Boolean(payload.stub),
        };
      } catch (error: any) {
        if (error?.name === 'AbortError') throw new Error('انتهت مهلة مزوّد النموذج بلا رد');
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createProvider(cfg: ProviderConfig): ModelProvider {
  return cfg.kind === 'remote' ? remoteProvider(cfg) : localProvider();
}

/**
 * Reads the single config value. Anything that is not exactly 'remote' runs local,
 * so a typo fails closed (no model, no spend) rather than silently calling out.
 */
export function providerKind(value: unknown): ProviderKind {
  return value === 'remote' ? 'remote' : 'local';
}
