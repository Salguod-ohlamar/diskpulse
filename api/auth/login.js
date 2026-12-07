import {
  createSessionCookie,
  getRateLimitKey,
  getRedis,
  readJsonBody,
  requireEnv,
  safeEqual,
  sendJson,
} from '../../lib/cloud.js';

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return sendJson(response, 405, { error: 'Método não permitido.' });
  }

  try {
    const body = await readJsonBody(request, 4096);
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof body.password !== 'string' || body.password.length === 0 || body.password.length > 256) {
      return sendJson(response, 400, { error: 'Informe a senha do painel.' });
    }

    const expectedPassword = requireEnv('DASHBOARD_PASSWORD');
    const redis = getRedis();
    const rateLimitKey = getRateLimitKey(request);
    const attempts = await redis.incr(rateLimitKey);
    if (attempts === 1) await redis.expire(rateLimitKey, 600);
    if (attempts > 5) {
      return sendJson(response, 429, { error: 'Muitas tentativas. Aguarde 10 minutos e tente novamente.' });
    }

    if (!safeEqual(body.password, expectedPassword)) {
      return sendJson(response, 401, { error: 'Senha incorreta.' });
    }

    const sessionCookie = createSessionCookie();
    await redis.del(rateLimitKey);
    response.setHeader('Set-Cookie', sessionCookie);
    return sendJson(response, 200, { authenticated: true });
  } catch (error) {
    console.error('Falha no login do painel:', error);
    return sendJson(response, error.statusCode || 503, {
      error: error.statusCode ? error.message : 'Autenticação indisponível. Confira as variáveis de ambiente da Vercel.',
    });
  }
}
