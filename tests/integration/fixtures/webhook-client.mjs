import { request } from 'node:http';

// A GitHub webhook is a server-to-server POST. Windows can allocate a local port that browser Fetch blocks.
export function postWebhook(port, headers, body) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: '/github', method: 'POST', headers }, (res) => {
      res.once('error', reject);
      res.once('end', () => resolve(res.statusCode));
      res.resume();
    });
    req.once('error', reject);
    req.end(body);
  });
}
