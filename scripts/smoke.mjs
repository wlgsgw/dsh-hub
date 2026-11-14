/**
 * 冒烟测试：不起端口，直接把假的 req/res 喂给服务 handler。
 *   node scripts/smoke.mjs
 */
import { Readable } from 'node:stream';
import { createHubService } from '../src/server.mjs';

function makeReq(method, url, { headers = {}, body = null } = {}) {
  const req = Readable.from(body === null ? [] : [Buffer.from(body)]);
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:60643', ...headers };
  return req;
}

function makeRes() {
  const chunks = [];
  const res = {
    status: 0,
    headers: {},
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers ?? {};
      this.headersSent = true;
      return this;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk));
      this.writableEnded = true;
    },
    write(chunk) {
      chunks.push(Buffer.from(chunk));
      return true;
    },
    on() {
      return this;
    },
    once() {
      return this;
    },
    text() {
      return Buffer.concat(chunks).toString('utf8');
    },
  };
  return res;
}

async function call(service, method, url, options) {
  const req = makeReq(method, url, options);
  const res = makeRes();
  await service.handler(req, res);
  return res;
}

const service = createHubService({ onLog: () => {} });
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  process.stdout.write((ok ? 'ok   ' : 'FAIL ') + name + (detail ? ' — ' + detail : '') + '\n');
}

const health = await call(service, 'GET', '/healthz');
check('GET /healthz 200', health.status === 200, health.text().slice(0, 120));

const root = await call(service, 'GET', '/');
check('GET / serves the panel HTML', root.status === 200 && /<html|<main/iu.test(root.text()), 'status=' + root.status);

const status = await call(service, 'GET', '/__status');
check('/__status is a Host-route-only endpoint', status.status === 404, 'service ignores it; lib/index.js intercepts');

const state = await call(service, 'GET', '/api/state?refresh=0', { headers: { 'x-api-key': service.describe().configFile ? 'x' : 'x' } });
check('GET /api/state answers (200 or a handled 500)', [200, 500].includes(state.status), 'status=' + state.status + ' ' + state.text().slice(0, 160));

const missing = await call(service, 'GET', '/api/nope', { headers: { 'x-api-key': 'x' } });
check('unknown route 401/404', [401, 404].includes(missing.status), 'status=' + missing.status);

const failed = results.filter((row) => !row.ok);
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' passed\n');
process.exit(failed.length === 0 ? 0 : 1);
