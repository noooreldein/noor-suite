/**
 * The one door to file storage.
 *
 * The bucket holds every company's files, so nothing may reach it without a
 * check: this service verifies the caller's session, resolves the company from
 * the membership table, refuses anything over the size cap, and only then talks
 * to S3. Downloads go through the same door, so a key from another company is
 * a 404 whether or not the caller knows it exists.
 *
 * No dependencies: the S3 request is signed here with node:crypto.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 8090);
const S3_ENDPOINT = process.env.S3_ENDPOINT || 'http://files:8333';
const BUCKET = process.env.BUCKET || 'noor-files';
const ACCESS_KEY = process.env.FILES_ACCESS_KEY || '';
const SECRET_KEY = process.env.FILES_SECRET_KEY || '';
const JWT_SECRET = process.env.JWT_SECRET || '';
const REST = process.env.POSTGREST_URL || 'http://rest:3000';
const MAX_BYTES = Number(process.env.MAX_FILE_BYTES || 10 * 1024 * 1024);
const REGION = process.env.S3_REGION || 'us-east-1';

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

function verifyJwt(token) {
  const parts = (token || '').split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const want = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  const a = Buffer.from(s), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let claims;
  try { claims = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { return null; }
  if (claims.exp && Date.now() / 1000 > claims.exp + 30) return null;
  return claims;
}

/** Resolves the caller's company, and only if they are a member of it. */
async function memberOf(token, sub, orgId) {
  if (!orgId || !sub) return null;
  const r = await fetch(`${REST}/ns_members?user_id=eq.${encodeURIComponent(sub)}&org_id=eq.${encodeURIComponent(orgId)}&select=org_id,role`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const rows = await r.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

function sigv4(method, key, bodyHash, extra = {}) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const date = amzDate.slice(0, 8);
  const path = '/' + BUCKET + '/' + key.split('/').map(encodeURIComponent).join('/');
  const host = new URL(S3_ENDPOINT).host;
  const headers = { host, 'x-amz-content-sha256': bodyHash, 'x-amz-date': amzDate, ...extra };
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort().map(k => `${k}:${headers[k]}\n`).join('');
  const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders, bodyHash].join('\n');
  const scope = `${date}/${REGION}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const k = hmac(hmac(hmac(hmac('AWS4' + SECRET_KEY, date), REGION), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', k).update(stringToSign).digest('hex');
  return {
    url: `${S3_ENDPOINT}${path}`,
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

// a storage call that never answers must not hold a customer's upload open
const withDeadline = (ms) => AbortSignal.timeout(ms);

const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
};

const safeName = n => (n || 'file').replace(/[^\w.\-\u0600-\u06FF]+/g, '_').slice(0, 120) || 'file';

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const claims = verifyJwt(token);
    if (!claims) return json(res, 401, { ok: false, code: 'unauthorized' });

    // ---- upload: POST /files?org=<org>&name=<filename>
    if (req.method === 'POST' && url.pathname === '/files') {
      const org = url.searchParams.get('org');
      if (!(await memberOf(token, claims.sub, org))) return json(res, 403, { ok: false, code: 'not_a_member' });

      const declared = Number(req.headers['content-length'] || 0);
      if (declared > MAX_BYTES) return json(res, 413, { ok: false, code: 'too_large', limit: MAX_BYTES });

      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > MAX_BYTES) return json(res, 413, { ok: false, code: 'too_large', limit: MAX_BYTES });
        chunks.push(chunk);
      }
      if (!total) return json(res, 400, { ok: false, code: 'empty' });

      const body = Buffer.concat(chunks);
      const id = 'fil_' + crypto.randomBytes(8).toString('hex');
      const name = safeName(url.searchParams.get('name'));
      const key = `org/${org}/${id}/${name}`;
      const signed = sigv4('PUT', key, sha256(body), { 'content-type': req.headers['content-type'] || 'application/octet-stream' });
      const put = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body, signal: withDeadline(30000) });
      if (!put.ok) return json(res, 502, { ok: false, code: 'storage_failed', status: put.status });

      const row = { id, org_id: org, user_id: claims.sub, key, filename: name,
        mime: req.headers['content-type'] || 'application/octet-stream', size: total,
        data: { ref: url.searchParams.get('ref') || null } };
      const ins = await fetch(`${REST}/ns_files`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=minimal' },
        body: JSON.stringify(row),
      });
      if (!ins.ok) return json(res, 502, { ok: false, code: 'row_failed', status: ins.status, detail: (await ins.text()).slice(0, 200) });
      return json(res, 201, { ok: true, id, key, size: total, filename: name });
    }

    // ---- download: GET /files/<id>
    const m = url.pathname.match(/^\/files\/([\w-]+)$/);
    if (req.method === 'GET' && m) {
      // the row is read with the caller's own token, so RLS decides: another
      // company's file simply is not there
      const r = await fetch(`${REST}/ns_files?id=eq.${encodeURIComponent(m[1])}&select=id,org_id,key,filename,mime,size`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!r.ok) return json(res, 502, { ok: false, code: 'lookup_failed' });
      const rows = await r.json();
      if (!Array.isArray(rows) || !rows.length) return json(res, 404, { ok: false, code: 'not_found' });
      const row = rows[0];
      const signed = sigv4('GET', row.key, sha256(''));
      const got = await fetch(signed.url, { headers: signed.headers, signal: withDeadline(30000) });
      if (!got.ok) return json(res, 502, { ok: false, code: 'storage_failed', status: got.status });
      const buf = Buffer.from(await got.arrayBuffer());
      res.writeHead(200, {
        'content-type': row.mime || 'application/octet-stream',
        'content-length': buf.length,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      });
      return res.end(buf);
    }

    return json(res, 404, { ok: false, code: 'no_route' });
  } catch (e) {
    return json(res, 500, { ok: false, code: 'error', message: String(e).slice(0, 200) });
  }
});

server.listen(PORT, () => console.log(`files-api: listening on ${PORT}, cap ${MAX_BYTES} bytes, bucket ${BUCKET}`));
