import {
  getRedis,
  isAgentAuthenticated,
  readJsonBody,
  sendJson,
} from '../lib/cloud.js';

const SNAPSHOT_TTL_SECONDS = 600;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function cleanText(value, maxLength = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maxLength);
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeSmartStatus(value) {
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (value && typeof value === 'object') return normalizeSmartStatus(value.passed);
  return null;
}

function requireRecordArray(value, name) {
  if (!Array.isArray(value) || value.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
    const error = new Error(`O campo ${name} deve ser uma lista de objetos.`);
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function sanitizeSnapshot(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const error = new Error('Relatório inválido.');
    error.statusCode = 400;
    throw error;
  }
  if (typeof body.deviceId !== 'string' || !UUID_PATTERN.test(body.deviceId)) {
    const error = new Error('Identificador de dispositivo inválido.');
    error.statusCode = 400;
    throw error;
  }
  const disks = requireRecordArray(body.disks, 'disks');
  const volumes = requireRecordArray(body.volumes, 'volumes');

  const reliability = body.reliability === undefined
    ? {}
    : body.reliability;
  const smartctl = body.smartctl === undefined
    ? {}
    : body.smartctl;
  if (!reliability || typeof reliability !== 'object' || Array.isArray(reliability)) {
    const error = new Error('O campo reliability deve ser um objeto.');
    error.statusCode = 400;
    throw error;
  }
  if (!smartctl || typeof smartctl !== 'object' || Array.isArray(smartctl)) {
    const error = new Error('O campo smartctl deve ser um objeto.');
    error.statusCode = 400;
    throw error;
  }
  const reliabilityDisks = reliability.disks === undefined
    ? []
    : requireRecordArray(reliability.disks, 'reliability.disks');
  const smartDevices = smartctl.devices === undefined
    ? []
    : requireRecordArray(smartctl.devices, 'smartctl.devices');

  return {
    deviceId: body.deviceId,
    deviceName: cleanText(body.deviceName, 64) || `Computador-${body.deviceId.slice(0, 8)}`,
    reportedAt: new Date().toISOString(),
    disks: disks.slice(0, 32).map((disk) => ({
      device: cleanText(disk.device),
      name: cleanText(disk.name),
      vendor: cleanText(disk.vendor),
      model: cleanText(disk.model),
      type: cleanText(disk.type),
      interfaceType: cleanText(disk.interfaceType),
      size: optionalNumber(disk.size),
      temperature: optionalNumber(disk.temperature),
      smartStatus: normalizeSmartStatus(disk.smartStatus),
    })),
    volumes: volumes.slice(0, 64).map((volume) => ({
      mount: cleanText(volume.mount, 32),
      fs: cleanText(volume.fs, 32),
      type: cleanText(volume.type, 32),
      size: optionalNumber(volume.size),
      used: optionalNumber(volume.used),
      available: optionalNumber(volume.available),
      use: optionalNumber(volume.use),
    })),
    reliability: {
      available: Boolean(reliability.available),
      disks: reliabilityDisks.slice(0, 32).map((disk) => ({
        deviceId: cleanText(String(disk.deviceId ?? ''), 32),
        name: cleanText(disk.name),
        model: cleanText(disk.model),
        mediaType: cleanText(disk.mediaType, 32),
        busType: cleanText(disk.busType, 32),
        healthStatus: cleanText(disk.healthStatus, 32),
        operationalStatus: cleanText(disk.operationalStatus, 80),
        temperatureC: optionalNumber(disk.temperatureC),
        temperatureMaxC: optionalNumber(disk.temperatureMaxC),
        wearPercent: optionalNumber(disk.wearPercent),
        readErrorsTotal: optionalNumber(disk.readErrorsTotal),
        writeErrorsTotal: optionalNumber(disk.writeErrorsTotal),
        powerOnHours: optionalNumber(disk.powerOnHours),
        powerCycleCount: optionalNumber(disk.powerCycleCount),
        countersAvailable: !disk.reliabilityError,
      })),
    },
    smartctl: {
      available: Boolean(smartctl.available),
      installed: Boolean(smartctl.installed),
      devices: smartDevices.slice(0, 32).map((device) => {
        const ataAttributes = device.ataAttributes === undefined
          ? []
          : requireRecordArray(device.ataAttributes, 'smartctl.devices.ataAttributes');
        return {
          name: cleanText(device.name),
          type: cleanText(device.type, 32),
          protocol: cleanText(device.protocol, 32),
          model: cleanText(device.model),
          queryError: Boolean(device.error),
          smartPassed: normalizeSmartStatus(device.smartPassed),
          temperatureC: optionalNumber(device.temperatureC),
          percentageUsed: optionalNumber(device.percentageUsed),
          dataUnitsReadBytes: optionalNumber(device.dataUnitsReadBytes),
          dataUnitsWrittenBytes: optionalNumber(device.dataUnitsWrittenBytes),
          powerOnHours: optionalNumber(device.powerOnHours),
          powerCycles: optionalNumber(device.powerCycles),
          mediaErrors: optionalNumber(device.mediaErrors),
          criticalWarning: optionalNumber(device.criticalWarning),
          ataAttributes: ataAttributes.slice(0, 100).map((attribute) => ({
            id: optionalNumber(attribute.id),
            name: cleanText(attribute.name, 80),
            value: optionalNumber(attribute.value),
            rawValue: optionalNumber(attribute.rawValue),
          })),
        };
      }),
    },
  };
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return sendJson(response, 405, { error: 'Método não permitido.' });
  }

  try {
    if (!isAgentAuthenticated(request)) {
      return sendJson(response, 401, { error: 'Agente não autorizado.' });
    }

    const body = await readJsonBody(request);
    const snapshot = sanitizeSnapshot(body);
    const redis = getRedis();
    await redis.set(`diskpulse:device:${snapshot.deviceId}`, snapshot, {
      ex: SNAPSHOT_TTL_SECONDS,
    });

    return sendJson(response, 202, {
      accepted: true,
      expiresInSeconds: SNAPSHOT_TTL_SECONDS,
    });
  } catch (error) {
    console.error('Falha ao receber relatório do agente:', error);
    return sendJson(response, error.statusCode || 503, {
      error: error.statusCode ? error.message : 'Não foi possível salvar o snapshot atual.',
    });
  }
}
