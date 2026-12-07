import { clearSessionCookie, sendJson } from '../../lib/cloud.js';

export default function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return sendJson(response, 405, { error: 'Método não permitido.' });
  }

  response.setHeader('Set-Cookie', clearSessionCookie());
  return sendJson(response, 200, { authenticated: false });
}
