/* global process, console, URL */
// Local stand-in for the Resend API used by the full end-to-end suite.
// The Worker (APP_ENV=development, EMAIL_API_URL set) POSTs Resend-format JSON here; tests read it back.
//   POST /emails   {from, to: [...], subject, text}  -> stored, answers like Resend: {id}
//   GET  /emails   -> every stored message, oldest first
//   GET  /health   -> ok
import { createServer } from 'node:http';

const PORT = Number(process.env.MAIL_SINK_PORT ?? 8794);
const messages = [];

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
  if (req.method === 'GET' && url.pathname === '/emails') return send(res, 200, messages);
  if (req.method === 'POST' && url.pathname === '/emails') {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        const body = JSON.parse(raw);
        const id = `msg_${messages.length + 1}`;
        messages.push({
          id,
          from: String(body.from ?? ''),
          to: Array.isArray(body.to) ? body.to.map(String) : [String(body.to ?? '')],
          subject: String(body.subject ?? ''),
          text: String(body.text ?? ''),
          receivedAt: new Date().toISOString(),
        });
        send(res, 200, { id });
      } catch {
        send(res, 400, { name: 'validation_error' });
      }
    });
    return undefined;
  }
  return send(res, 404, { name: 'not_found' });
});

server.listen(PORT, '127.0.0.1', () => console.log(`mail sink listening on http://127.0.0.1:${PORT}`));
