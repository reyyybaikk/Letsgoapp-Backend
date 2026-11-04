const { randomUUID } = require('node:crypto');

const RESPONSE_BODY_LOG_LIMIT = 2000;
const SENSITIVE_RESPONSE_KEY = /password|token|secret|authorization|cookie|signature|(^|_)sig_|signed.?url|url/i;

function redactResponseValue(value, depth = 0) {
  if (depth > 8) return '[truncated]';
  if (Array.isArray(value)) {
    return value.map(item => redactResponseValue(item, depth + 1));
  }
  if (!value || typeof value !== 'object') {
    return typeof value === 'string'
      ? value.replace(/https?:\/\/\S+/gi, '[redacted-url]').slice(0, 500)
      : value;
  }

  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    SENSITIVE_RESPONSE_KEY.test(key)
      ? '[redacted]'
      : redactResponseValue(child, depth + 1)
  ]));
}

function formatResponseBody(value) {
  const serialized = JSON.stringify(redactResponseValue(value));
  return serialized.length > RESPONSE_BODY_LOG_LIMIT
    ? `${serialized.slice(0, RESPONSE_BODY_LOG_LIMIT)}...[truncated]`
    : serialized;
}

function createRequestLogger({
  write = record => console.log(record),
  now = () => process.hrtime.bigint()
} = {}) {
  return function requestLogger(req, res, next) {
    const requestId = randomUUID();
    const startedAt = now();
    let logged = false;
    let responseBody;

    res.setHeader('X-Request-Id', requestId);
    const sendJson = res.json;
    res.json = function loggedJson(body) {
      responseBody = formatResponseBody(body);
      return sendJson.call(this, body);
    };

    const logRequest = (aborted = false) => {
      if (logged) return;
      logged = true;

      const status = aborted && !res.writableFinished ? 499 : res.statusCode;
      const durationMs = Number(now() - startedAt) / 1e6;
      const record = {
        timestamp: new Date().toISOString(),
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        event: 'http_request',
        request_id: requestId,
        method: req.method,
        path: (req.originalUrl || req.path || '/').split('?')[0],
        status,
        duration_ms: Number(durationMs.toFixed(2))
      };

      if (status >= 400 && responseBody !== undefined) {
        record.response_body = responseBody;
      }
      if (req.user?.id) record.actor_id = req.user.id;
      if (req.user?.role) record.actor_role = req.user.role;

      write(JSON.stringify(record));
    };

    res.once('finish', () => logRequest());
    res.once('close', () => logRequest(true));
    next();
  };
}

module.exports = createRequestLogger;
