import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import si from 'systeminformation';
import { getSmartctlData } from '../lib/smartctl.js';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const distDirectory = path.join(projectRoot, 'dist');
const port = Number(process.env.PORT || 3001);
const perfmonExecutable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'perfmon.exe');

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

function parseJsonOutput(output, source) {
  const text = output.trim();
  const objectStart = text.indexOf('{');
  const arrayStart = text.indexOf('[');
  const starts = [objectStart, arrayStart].filter((index) => index >= 0);
  const start = starts.length ? Math.min(...starts) : -1;
  const end = start >= 0 && text[start] === '[' ? text.lastIndexOf(']') : text.lastIndexOf('}');
  if (start < 0 || end < start) {
    throw new Error(`${source} não retornou um JSON válido.`);
  }
  return JSON.parse(text.slice(start, end + 1));
}

async function runPowerShellJson(script, timeout = 12000) {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      timeout,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    },
  );
  return parseJsonOutput(stdout, 'PowerShell');
}

function getCommandError(error) {
  return error.stderr?.trim() || error.message;
}

async function getReliabilityData() {
  try {
    const disks = await runPowerShellJson(reliabilityScript);
    return {
      available: true,
      disks: Array.isArray(disks) ? disks : [disks],
      error: null,
    };
  } catch (error) {
    return {
      available: false,
      disks: [],
      error: getCommandError(error),
    };
  }
}

const driverUpdatesScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $searcher = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
  $result = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Driver'")
  $updates = @(
    for ($index = 0; $index -lt $result.Updates.Count; $index++) {
      $update = $result.Updates.Item($index)
      [pscustomobject]@{
        title = $update.Title
        manufacturer = $update.DriverManufacturer
        model = $update.DriverModel
        versionDate = if ($update.DriverVerDate) { $update.DriverVerDate.ToString('yyyy-MM-dd') } else { $null }
        rebootRequired = [bool]$update.RebootRequired
      }
    }
  )
  [pscustomobject]@{
    checkedAt = [DateTime]::UtcNow.ToString('o')
    source = 'Windows Update'
    updates = $updates
  } | ConvertTo-Json -Depth 4 -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;

async function readJsonBody(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    const error = new Error('Envie os dados no formato application/json.');
    error.statusCode = 415;
    throw error;
  }

  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 4096) {
      const error = new Error('A solicitação excede o tamanho permitido.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('O corpo da solicitação não contém JSON válido.');
    error.statusCode = 400;
    throw error;
  }
}

async function requireConfirmation(request) {
  const body = await readJsonBody(request);
  if (body.confirmed !== true) {
    const error = new Error('Confirme a operação antes de continuar.');
    error.statusCode = 400;
    throw error;
  }
  return body;
}

function launchPerfmonReport() {
  return new Promise((resolve, reject) => {
    const child = spawn(perfmonExecutable, ['/report'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });

    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function getStorageSnapshot() {
  const [disks, volumes, reliability] = await Promise.all([
    si.diskLayout(),
    si.fsSize(),
    getReliabilityData(),
  ]);

  return {
    collectedAt: new Date().toISOString(),
    disks,
    volumes,
    reliability,
  };
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

async function serveBuiltFile(requestPath, response) {
  let requestedPath = decodeURIComponent(requestPath);
  if (requestedPath === '/') requestedPath = '/index.html';

  const filePath = path.resolve(distDirectory, `.${requestedPath}`);
  if (!filePath.startsWith(`${distDirectory}${path.sep}`) && filePath !== path.join(distDirectory, 'index.html')) {
    return false;
  }

  try {
    await access(filePath);
    const body = await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(body);
    return true;
  } catch {
    return false;
  }
}

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');

  if (requestUrl.pathname === '/api/health') {
    return sendJson(response, 200, { ok: true });
  }

  if (requestUrl.pathname === '/api/system/perfmon-report') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, { error: 'Método não permitido.' });
    }
    try {
      await requireConfirmation(request);
      await launchPerfmonReport();
      return sendJson(response, 202, {
        message: 'O Monitor de Desempenho do Windows foi iniciado com /report. A coleta pode levar alguns minutos.',
      });
    } catch (error) {
      console.error('Falha ao iniciar o relatório do Monitor de Desempenho:', error);
      return sendJson(response, error.statusCode || 500, {
        error: 'Não foi possível iniciar perfmon /report.',
        details: getCommandError(error),
      });
    }
  }

  if (requestUrl.pathname === '/api/smartctl/scan') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, { error: 'Método não permitido.' });
    }
    try {
      await requireConfirmation(request);
      return sendJson(response, 200, await getSmartctlData());
    } catch (error) {
      console.error('Falha ao consultar dados SMART:', error);
      return sendJson(response, error.statusCode || 500, {
        error: 'Não foi possível consultar os dados do smartctl.',
        details: getCommandError(error),
      });
    }
  }

  if (requestUrl.pathname === '/api/drivers/check') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, { error: 'Método não permitido.' });
    }
    try {
      await requireConfirmation(request);
      const result = await runPowerShellJson(driverUpdatesScript, 120000);
      return sendJson(response, 200, result);
    } catch (error) {
      console.error('Falha ao verificar atualizações de drivers:', error);
      return sendJson(response, error.statusCode || 500, {
        error: 'Não foi possível consultar o Windows Update.',
        details: getCommandError(error),
      });
    }
  }

  if (requestUrl.pathname === '/api/maintenance/optimize') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, { error: 'Método não permitido.' });
    }
    try {
      const body = await requireConfirmation(request);
      const driveLetter = String(body.driveLetter || '').toUpperCase();
      if (!/^[A-Z]$/.test(driveLetter)) {
        return sendJson(response, 400, { error: 'Informe uma letra de unidade válida.' });
      }

      const volumes = await si.fsSize();
      const isMounted = volumes.some((volume) => volume.mount?.toUpperCase() === `${driveLetter}:`);
      if (!isMounted) {
        return sendJson(response, 404, { error: 'A unidade não está montada neste computador.' });
      }

      const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'DISKPULSE_ADMIN_REQUIRED'
  }
  $volume = Get-Volume -DriveLetter '${driveLetter}' -ErrorAction Stop
  if ([string]$volume.DriveType -ne 'Fixed') {
    throw 'A otimização está disponível somente para unidades fixas.'
  }
  Optimize-Volume -DriveLetter '${driveLetter}' -ErrorAction Stop | Out-Null
  [pscustomobject]@{
    driveLetter = '${driveLetter}:'
    completedAt = [DateTime]::UtcNow.ToString('o')
    message = 'O Windows concluiu a solicitação de otimização.'
  } | ConvertTo-Json -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;
      const result = await runPowerShellJson(script, 900000);
      return sendJson(response, 200, result);
    } catch (error) {
      console.error('Falha ao otimizar volume:', error);
      const details = getCommandError(error);
      const adminRequired = /DISKPULSE_ADMIN_REQUIRED|access denied|acesso negado|0x80070005/i.test(details);
      return sendJson(response, adminRequired ? 403 : error.statusCode || 500, {
        error: adminRequired
          ? 'O Windows bloqueou a otimização por falta de privilégios de administrador.'
          : 'Não foi possível otimizar o volume.',
        details: adminRequired
          ? 'Feche o painel e reinicie o servidor em um terminal aberto com “Executar como administrador”.'
          : details,
      });
    }
  }

  if (requestUrl.pathname === '/api/storage') {
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return sendJson(response, 405, { error: 'Método não permitido.' });
    }

    try {
      return sendJson(response, 200, await getStorageSnapshot());
    } catch (error) {
      console.error('Falha ao consultar informações de armazenamento:', error);
      return sendJson(response, 500, {
        error: 'Não foi possível consultar os discos e volumes.',
        details: error.message,
      });
    }
  }

  if (request.method === 'GET' && process.env.NODE_ENV === 'production') {
    try {
      if (await serveBuiltFile(requestUrl.pathname, response)) return;
      if (await serveBuiltFile('/index.html', response)) return;
    } catch (error) {
      console.error('Falha ao servir o painel:', error);
      return sendJson(response, 500, { error: 'Não foi possível abrir o painel.' });
    }
  }

  return sendJson(response, 404, { error: 'Rota não encontrada.' });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`API local disponível em http://127.0.0.1:${port}`);
});
