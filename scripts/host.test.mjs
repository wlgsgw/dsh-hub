/**
 * Host 半边契约测试：假 ctx（effect / webServer.register / logger），确认
 *   · apply() 注册了 kind:'prefix' 且 path === '/dsh-hub'
 *   · /__status 由插件层拦截并返回 describe()
 *   · 其余路径转给服务 handler
 *   · dispose 时路由与计时器都被释放
 *   node scripts/host.test.mjs
 */
import { Readable } from 'node:stream';
import { apply, name, inject } from '../lib/index.js';

const results = [];
function check(label, ok, detail = '') {
  results.push({ label, ok });
  process.stdout.write((ok ? 'ok   ' : 'FAIL ') + label + (detail ? ' — ' + detail : '') + '\n');
}

function makeRes() {
  const chunks = [];
  return {
    status: 0,
    headers: {},
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers ?? {};
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk));
      this.writableEnded = true;
    },
    write(chunk) {
      chunks.push(Buffer.from(chunk));
    },
    text: () => Buffer.concat(chunks).toString('utf8'),
  };
}

function makeReq(method, url) {
  const req = Readable.from([]);
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1:60643' };
  return req;
}

const registered = [];
const disposers = [];
const logs = [];
const ctx = {
  logger: { info: (line) => logs.push(line) },
  effect(factory) {
    disposers.push(factory());
  },
  webServer: {
    register(options) {
      registered.push(options);
      return () => {
        options.disposed = true;
      };
    },
  },
};

apply(ctx, {});

check('inject lists webServer', Array.isArray(inject) && inject.includes('webServer'));
check('exports name dsh-hub', name === 'dsh-hub');
check('registers exactly one route', registered.length === 1);
const route = registered[0] ?? {};
check("route kind is 'prefix'", route.kind === 'prefix', String(route.kind));
check("route path is '/dsh-hub'", route.path === '/dsh-hub', String(route.path));

const statusRes = makeRes();
await route.handler(makeReq('GET', '/dsh-hub/__status'), statusRes);
const statusBody = JSON.parse(statusRes.text());
check('/__status answers 200', statusRes.status === 200, 'status=' + statusRes.status);
check('/__status reports the plugin prefix', statusBody.prefix === '/dsh-hub');
check('/__status reports a config file', typeof statusBody.configFile === 'string' && statusBody.configFile.length > 0, statusBody.configFile);
check('/__status reports account count', Number.isInteger(statusBody.accounts), 'accounts=' + statusBody.accounts);

const healthRes = makeRes();
await route.handler(makeReq('GET', '/dsh-hub/healthz'), healthRes);
check('/healthz is proxied to the service', healthRes.status === 200 && /in-process/u.test(healthRes.text()), healthRes.text().slice(0, 80));

const panelRes = makeRes();
await route.handler(makeReq('GET', '/dsh-hub/'), panelRes);
check('panel HTML is proxied', panelRes.status === 200 && /<html|<main/iu.test(panelRes.text()), 'status=' + panelRes.status);

check('one disposer installed for the effect', disposers.length === 1);
for (const dispose of disposers) dispose();
check('dispose releases the route', route.disposed === true);

const failed = results.filter((row) => !row.ok);
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' passed\n');
process.exit(failed.length === 0 ? 0 : 1);
