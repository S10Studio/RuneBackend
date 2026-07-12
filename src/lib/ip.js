/** Render (and most PaaS hosts) sit behind a proxy, so req.ip is only correct once
 *  app.set('trust proxy', ...) is configured — see server.js. This helper is a small
 *  extra safety net that falls back to parsing X-Forwarded-For directly. */
function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) {
    // X-Forwarded-For can be a comma-separated list; the first entry is the original client.
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

module.exports = { getClientIp };
