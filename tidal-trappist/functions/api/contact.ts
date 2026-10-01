type Context = {
  request: Request;
  env: {
    STRAPI_URL?: string;
    STRAPI_CONTACT_TOKEN?: string;
    STRAPI_ALLOW_HTTP_LOCAL?: string;
  };
};

const MAX_BODY_BYTES = 32 * 1024;
const LIMITS = { name: 200, phone: 50, email: 254, message: 5000 } as const;

function reply(status: number): Response {
  return new Response(JSON.stringify({ ok: status === 200 }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(status === 405 ? { Allow: 'POST' } : {}),
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class BodyTooLarge extends Error {}

async function readJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error();

  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        // Do not wait for the sender to finish an oversized stream.
        void reader.cancel().catch(() => {});
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export async function onRequest({ request, env }: Context): Promise<Response> {
  if (request.method !== 'POST') return reply(405);
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    return reply(403);
  }
  const mediaType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return reply(415);

  const contentLength = request.headers.get('Content-Length');
  if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > MAX_BODY_BYTES) {
    return reply(413);
  }

  let input: unknown;
  try {
    input = await readJson(request);
  } catch (error) {
    return reply(error instanceof BodyTooLarge ? 413 : 400);
  }
  if (!isRecord(input)) return reply(400);

  const fields = { name: '', phone: '', email: '', message: '' };
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const value = input[key];
    if (typeof value !== 'string') return reply(400);
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > LIMITS[key]) return reply(400);
    fields[key] = trimmed;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) return reply(400);

  const token = env.STRAPI_CONTACT_TOKEN?.trim();
  if (!env.STRAPI_URL?.trim() || !token) {
    console.error('[contact] Missing STRAPI_URL or STRAPI_CONTACT_TOKEN runtime binding.');
    return reply(503);
  }

  const requestHost = new URL(request.url).hostname;
  const allowLocalHttp = env.STRAPI_ALLOW_HTTP_LOCAL === 'true'
    && ['localhost', '127.0.0.1', '[::1]'].includes(requestHost);
  let endpoint: URL;
  try {
    endpoint = new URL(env.STRAPI_URL.trim());
    const allowedProtocol = endpoint.protocol === 'https:'
      || (allowLocalHttp && endpoint.protocol === 'http:');
    if (!allowedProtocol || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      console.error('[contact] Invalid STRAPI_URL. HTTP requires STRAPI_ALLOW_HTTP_LOCAL=true and a localhost request.');
      return reply(503);
    }
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/messages`;
  } catch {
    console.error('[contact] STRAPI_URL is not a valid absolute URL.');
    return reply(503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let phase: 'connect' | 'read-response' = 'connect';
  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        data: {
          Name: fields.name,
          Phone: fields.phone,
          Email: fields.email,
          Message: fields.message,
        },
      }),
      signal: controller.signal,
      // Return redirects for status diagnostics; never forward the bearer token.
      redirect: 'manual',
    });
    if (!upstream.ok) {
      console.error(`[contact] Strapi returned HTTP ${upstream.status}. Check redirects (3xx), token permissions (401/403), API route (404), or field validation (400).`);
      void upstream.body?.cancel().catch(() => {});
      return reply(502);
    }
    phase = 'read-response';
    const result: unknown = await upstream.json();
    if (!isRecord(result) || !isRecord(result.data) || result.error != null) {
      console.error('[contact] Strapi returned an unexpected JSON structure.');
      return reply(502);
    }
    const { documentId, id } = result.data;
    const hasDocumentId = typeof documentId === 'string' && documentId.trim().length > 0;
    const hasNumericId = typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
    if (!hasDocumentId && !hasNumericId) {
      console.error('[contact] Strapi response contains no created record ID.');
      return reply(502);
    }
    return reply(200);
  } catch (error) {
    if (allowLocalHttp) {
      // Log only the exception message locally, never request headers/body or the full error object.
      let detail = error instanceof Error ? error.message : 'Unknown fetch exception';
      for (const value of [token, ...Object.values(fields)]) {
        detail = detail.split(value).join('[redacted]');
      }
      console.error('[contact] Local fetch exception:', JSON.stringify({
        target: endpoint.origin,
        phase,
        message: detail.slice(0, 1000),
      }));
    }
    if (controller.signal.aborted) {
      console.error('[contact] Strapi request timed out. The record may already have been created.');
    } else if (phase === 'connect') {
      console.error('[contact] Cannot connect to Strapi. Check DNS, container network, exposed port, TLS and redirects from the Wrangler environment.');
    } else {
      console.error('[contact] Could not read Strapi response as JSON. The record may already have been created.');
    }
    return reply(502);
  } finally {
    clearTimeout(timeout);
  }
}
