import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import si from 'systeminformation';
import { getSmartctlData } from '../lib/smartctl.js';

const execFileAsync = promisify(execFile);
const REPORT_INTERVAL_MS = 60 * 1000;
const API_KEY = process.env.AGENT_API_KEY;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stateDirectory = path.join(process.env.LOCALAPPDATA || os.homedir(), 'DiskPulse');
const deviceIdPath = path.join(stateDirectory, 'device-id');

const reliabilityScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $result = @(Get-PhysicalDisk | ForEach-Object {
    $disk = $_
    $counter = $null
    $counterError = $null
    try {
      $counter = $disk | Get-StorageReliabilityCounter -ErrorAction Stop
    } catch {
      $counterError = $_.Exception.Message
    }

    [pscustomobject]@{
      deviceId = $disk.DeviceId
      name = $disk.FriendlyName
      model = $disk.Model
      mediaType = [string]$disk.MediaType
      busType = [string]$disk.BusType
      healthStatus = [string]$disk.HealthStatus
      operationalStatus = (@($disk.OperationalStatus) -join ', ')
      temperatureC = if ($counter) { $counter.Temperature } else { $null }
      temperatureMaxC = if ($counter) { $counter.TemperatureMax } else { $null }
      wearPercent = if ($counter) { $counter.Wear } else { $null }
      readErrorsTotal = if ($counter) { $counter.ReadErrorsTotal } else { $null }
      writeErrorsTotal = if ($counter) { $counter.WriteErrorsTotal } else { $null }
      powerOnHours = if ($counter) { $counter.PowerOnHours } else { $null }
      powerCycleCount = if ($counter) { $counter.PowerCycleCount } else { $null }
      reliabilityError = $counterError
    }
  })
  ConvertTo-Json -InputObject $result -Depth 4 -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;

function parseJsonOutput(output) {
  const text = output.trim();
  const objectStart = text.indexOf('{');
  const arrayStart = text.indexOf('[');
  const starts = [objectStart, arrayStart].filter((index) => index >= 0);
  const start = starts.length ? Math.min(...starts) : -1;
  const end = start >= 0 && text[start] === '[' ? text.lastIndexOf(']') : text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('O PowerShell não retornou um JSON válido.');
  return JSON.parse(text.slice(start, end + 1));
}

async function getDeviceId() {
  await mkdir(stateDirectory, { recursive: true });
  try {
    const storedId = (await readFile(deviceIdPath, 'utf8')).trim();
    if (UUID_PATTERN.test(storedId)) return storedId;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const deviceId = randomUUID();
  await writeFile(deviceIdPath, deviceId, { encoding: 'utf8', flag: 'wx' }).catch(async (error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const storedId = (await readFile(deviceIdPath, 'utf8')).trim();
  if (!UUID_PATTERN.test(storedId)) {
    throw new Error('O identificador local do agente está inválido. Verifique o arquivo de estado do DiskPulse.');
  }
  return storedId;
}

async function getReliabilityData() {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', reliabilityScript],
      {
        encoding: 'utf8',
        timeout: 12000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
    );
    const data = parseJsonOutput(stdout);
    return {
      available: true,
      disks: Array.isArray(data) ? data : [data],
    };
  } catch (error) {
    console.error('Contadores de confiabilidade do Windows indisponíveis:', error.stderr?.trim() || error.message);
    return { available: false, disks: [] };
  }
}

async function collectSnapshot(deviceId, deviceName) {
  const [disks, volumes, reliability, smartctl] = await Promise.all([
    si.diskLayout(),
    si.fsSize(),
    getReliabilityData(),
    getSmartctlData(),
  ]);

  return {
    deviceId,
    deviceName,
    disks: disks.map((disk) => ({
      device: disk.device,
      name: disk.name,
      vendor: disk.vendor,
      model: disk.name,
      type: disk.type,
      interfaceType: disk.interfaceType,
      size: disk.size,
      temperature: disk.temperature,
      smartStatus: typeof disk.smartStatus === 'string'
        ? disk.smartStatus
        : disk.smartStatus?.passed ?? null,
    })),
    volumes: volumes.map((volume) => ({
      mount: volume.mount,
      fs: volume.fs,
      type: volume.type,
      size: volume.size,
      used: volume.used,
      available: volume.available,
      use: volume.use,
    })),
    reliability,
    smartctl: {
      available: smartctl.available,
      installed: smartctl.installed,
      devices: smartctl.devices || [],
    },
  };
}

async function sendSnapshot(reportEndpoint, snapshot) {
  const response = await fetch(reportEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(snapshot),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `O servidor respondeu HTTP ${response.status}.`);
  return result;
}

async function main() {
  if (!process.env.AGENT_API_URL || !API_KEY) {
    throw new Error('Defina AGENT_API_URL e AGENT_API_KEY antes de iniciar o agente.');
  }
  const reportEndpoint = new URL('/api/report', process.env.AGENT_API_URL);
  if (reportEndpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(reportEndpoint.hostname)) {
    throw new Error('O agente exige HTTPS para enviar dados a um servidor remoto.');
  }

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await readline.question(
    `Este agente enviará identificadores e modelos de discos/volumes, capacidade, uso e métricas SMART disponíveis para ${reportEndpoint.origin}, a cada 60 segundos. O último snapshot expira após 10 minutos; nenhum histórico ou comando remoto é armazenado. Autoriza? (s/N) `,
  );
  readline.close();
  if (!['s', 'sim', 'y', 'yes'].includes(answer.trim().toLowerCase())) {
    console.log('Envio cancelado; nenhum dado foi coletado ou enviado.');
    return;
  }

  const deviceId = await getDeviceId();
  const deviceName = (process.env.DEVICE_NAME || `Computador-${deviceId.slice(0, 8)}`).slice(0, 64);
  console.log(`Agente iniciado para ${deviceName}. Pressione Ctrl+C para interromper.`);

  while (true) {
    try {
      const snapshot = await collectSnapshot(deviceId, deviceName);
      const result = await sendSnapshot(reportEndpoint, snapshot);
      console.log(`Snapshot enviado às ${new Date().toLocaleTimeString('pt-BR')}; expira em ${result.expiresInSeconds} segundos sem novos envios.`);
    } catch (error) {
      console.error('Falha ao coletar ou enviar o snapshot:', error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, REPORT_INTERVAL_MS));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
