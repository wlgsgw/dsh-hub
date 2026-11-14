/**
 * dsh-hub — Host half.
 *
 * Serves the WorkBuddy account hub panel on a same-origin Host route prefix (/dsh-hub) and
 * exposes its JSON API underneath it. The service runs INSIDE the Host process
 * (src/server.mjs + src/*.mjs), so the plugin needs no second node process, no port and no
 * IPC: the sidebar panel talks to `/dsh-hub/api/*` and the Host hands those requests
 * straight to the service handler.
 *
 *   Browser (Host origin)  --/dsh-hub/api/state-->  this route  -->  src/server.mjs handler
 *                                                                    --> WorkBuddy API / proxy files
 *
 * The browser half (dist/client.js) registers two slots:
 *   sidebar.panellist  -> a "DSH Hub" row in the left sidebar
 *   main               -> the panel page for key 'dsh-hub'
 *
 * Zero runtime dependencies: a plugin with no deps cannot break the profile graph.
 */
import { createHubService } from '../src/server.mjs';

export const name = 'dsh-hub';

/** webServer may mount later than this plugin; waiting is normal, failing is not. */
export const inject = ['webServer'];

const PREFIX = '/dsh-hub';

const DEFAULT_LOG_PREFIX = 'dsh-hub: ';

function normalizeLog(value, ctx) {
  if (typeof value === 'function') return value;
  return (entry) => {
    try {
      ctx.logger?.info?.(DEFAULT_LOG_PREFIX + JSON.stringify(entry));
    } catch {
      /* logger absent in headless hosts */
    }
  };
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': body.length,
  });
  res.end(body);
}

export function apply(ctx, config) {
  const onLog = normalizeLog(config?.log, ctx);
  const service = createHubService({ onLog });

  ctx.effect(() => {
    const disposeTimer = service.start({ onLog });
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: async (req, res) => {
        const url = req.url || '/';
        const queryIndex = url.indexOf('?');
        const pathname = queryIndex < 0 ? url : url.slice(0, queryIndex);
        if (pathname === PREFIX + '/__status' || pathname === '/__status') {
          return sendJson(res, 200, { ok: true, plugin: name, prefix: PREFIX, ...service.describe() });
        }
        try {
          // webServer prefix routes hand over the FULL url (/dsh-hub/api/state); the service
          // parses request paths as if it owned the root, so the prefix is stripped here.
          const url = req.url || '/';
          const queryIndex = url.indexOf('?');
          const pathname = queryIndex < 0 ? url : url.slice(0, queryIndex);
          const search = queryIndex < 0 ? '' : url.slice(queryIndex);
          const subPath = pathname.startsWith(PREFIX) ? pathname.slice(PREFIX.length) || '/' : pathname;
          req.url = subPath + search;
          await service.handler(req, res);
        } catch (error) {
          if (res.headersSent) {
            res.end();
            return;
          }
          sendJson(res, 500, { ok: false, error: 'dsh-hub: ' + String((error && error.message) || error) });
        }
      },
    });
    return () => {
      disposeRoute?.();
      disposeTimer?.();
    };
  });
}
