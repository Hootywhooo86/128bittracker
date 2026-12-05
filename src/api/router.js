// A tiny method + path router. Patterns use :params, e.g. /items/:id.
export function createRouter() {
  const routes = [];
  const add = (method) => (path, scope, handler) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, scope, handler });
  };
  return {
    get: add('GET'),
    post: add('POST'),
    patch: add('PATCH'),
    put: add('PUT'),
    delete: add('DELETE'),
    match(method, pathname) {
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        return { route: r, params };
      }
      return { route: null, pathMatched };
    },
  };
}

/**
 * A non-JSON response (the .ics feed): the server writes `body` as is with this
 * content type; the phone's in-process transport hands the object to the UI.
 */
export const rawBody = (body, contentType, filename = null) => ({ __raw: { body: String(body), content_type: contentType, filename } });
