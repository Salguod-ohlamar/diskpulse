import {
  getRedis,
  isDashboardAuthenticated,
  sendJson,
} from '../lib/cloud.js';

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return sendJson(response, 405, { error: 'Método não permitido.' });
  }

  try {
    if (!isDashboardAuthenticated(request)) {
      return sendJson(response, 401, { error: 'Entre para visualizar os dispositivos.' });
    }

    const redis = getRedis();
    const keys = await redis.keys('diskpulse:device:*');
    const devices = (await Promise.all(keys.map((key) => redis.get(key))))
      .filter(Boolean)
      .sort((left, right) => Date.parse(right.reportedAt) - Date.parse(left.reportedAt));

    return sendJson(response, 200, {
      devices,
      expiresInSeconds: 600,
    });
  } catch (error) {
    console.error('Falha ao carregar dispositivos:', error);
    return sendJson(response, error.statusCode || 503, {
      error: error.statusCode ? error.message : 'Não foi possível consultar os snapshots na nuvem.',
    });
  }
}
