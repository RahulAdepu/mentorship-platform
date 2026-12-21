// Local mail sink for the API end-to-end suite.
//
// The Worker (APP_ENV development/test with EMAIL_API_URL set) POSTs Resend-format JSON
// ({ from, to: [...], subject, text }) here instead of calling Resend. Tests read what arrived.
//
//   POST   /emails            record one email (500 if a recipient is in the fail list)
//   GET    /emails?to=addr    list recorded emails, optionally only those to one address
//   DELETE /emails            forget everything
//   POST   /control/fail      { email, fail: boolean } make delivery to that address fail
//   GET    /health            liveness
/* global process, console, URL -- plain Node script */
import { createServer } from 'node:http';

const port = Number(process.env.MAIL_SINK_PORT || process.argv[2] || 8792);
const emails = [];
const failing = new Set();
let seq = 0;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  try {
    if (url.pathname === '/health') return send(res, 200, { ok: true });

    if (url.pathname === '/emails' && req.method === 'POST') {
      const msg = JSON.parse((await readBody(req)) || '{}');
      const to = (Array.isArray(msg.to) ? msg.to : [msg.to]).map((a) => String(a).toLowerCase());
      if (to.some((a) => failing.has(a))) return send(res, 500, { name: 'sink_forced_failure' });
      const id = `sink_${++seq}`;
      emails.push({
        id,
        seq,
        from: msg.from,
        to,
        subject: msg.subject,
        text: msg.text,
        html: msg.html ?? null,
        auth: req.headers.authorization ?? null,
        receivedAt: new Date().toISOString(),
      });
      return send(res, 200, { id });
    }

    if (url.pathname === '/emails' && req.method === 'GET') {
      const to = url.searchParams.get('to')?.toLowerCase();
      return send(res, 200, to ? emails.filter((e) => e.to.includes(to)) : emails);
    }

    if (url.pathname === '/emails' && req.method === 'DELETE') {
      emails.length = 0;
      return send(res, 200, { cleared: true });
    }

    if (url.pathname === '/control/fail' && req.method === 'POST') {
      const { email, fail } = JSON.parse((await readBody(req)) || '{}');
      const addr = String(email).toLowerCase();
      if (fail) failing.add(addr);
      else failing.delete(addr);
      return send(res, 200, { failing: [...failing] });
    }

    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 400, { error: String(err) });
  }
});

server.listen(port, '127.0.0.1', () => console.log(`mail sink listening on http://127.0.0.1:${port}`));
