import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Redis } from '@upstash/redis';

const SESSION_COOKIE = 'diskpulse_session';
const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

export function sendJson(response, statusCode, data) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  return response.status(statusCode).json(data);
}

export function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Configure a variável ${name} no ambiente da Vercel.`);
  return value;
}

export function getRedis() {
  return new Redis({
    url: requireEnv('UPSTASH_REDIS_REST_URL'),
    token: requireEnv('UPSTASH_REDIS_REST_TOKEN'),
  });
}

export function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export async function readJsonBody(request, maxBytes = 256 * 1024) {
  const contentType = request.headers?.['content-type'] || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    const error = new Error('Envie os dados no formato application/json.');
    error.statusCode = 415;
    throw error;
  }

  const contentLength = Number(request.headers?.['content-length'] || 0);
  if (contentLength > maxBytes) {
    const error = new Error('O corpo da solicitação excede o tamanho permitido.');
    error.statusCode = 413;
    throw error;
  }

  if (request.body !== undefined) {
    if (Buffer.isBuffer(request.body)) return parseJson(request.body.toString('utf8'));
    if (typeof request.body === 'string') return parseJson(request.body);
    return request.body;
  }

  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) {
      const error = new Error('O corpo da solicitação excede o tamanho permitido.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('O corpo da solicitação não contém JSON válido.');
    error.statusCode = 400;
    throw error;
  }
}

function getSessionSignature(expiresAt, secret) {
  return createHmac('sha256', secret).update(String(expiresAt)).digest('base64url');
}

export function createSessionCookie() {
  const expiresAt = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const signature = getSessionSignature(expiresAt, requireEnv('SESSION_SECRET'));
  const value = `${expiresAt}.${signature}`;
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

export function isDashboardAuthenticated(request) {
  const cookieHeader = request.headers?.cookie || '';
  const cookie = cookieHeader.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (!cookie) return false;

  const token = cookie.slice(SESSION_COOKIE.length + 1);
  const separator = token.indexOf('.');
  if (separator <= 0) return false;

  const expiresAt = token.slice(0, separator);
  if (!/^\d+$/.test(expiresAt) || Number(expiresAt) <= Date.now()) return false;

  const signature = token.slice(separator + 1);
  const expected = getSessionSignature(expiresAt, requireEnv('SESSION_SECRET'));
  return safeEqual(signature, expected);
}

export function isAgentAuthenticated(request) {
  const authorization = request.headers?.authorization || '';
  if (!authorization.startsWith('Bearer ')) return false;
  return safeEqual(authorization.slice(7), requireEnv('AGENT_API_KEY'));
}

export function getRateLimitKey(request) {
  const forwarded = request.headers?.['x-forwarded-for'];
  const address = typeof forwarded === 'string'
    ? forwarded.split(',')[0].trim()
    : 'unknown';
  return `diskpulse:login:${createHash('sha256').update(address).digest('hex')}`;
}

export function getSessionMaxAgeSeconds() {
  return SESSION_MAX_AGE_SECONDS;
}
