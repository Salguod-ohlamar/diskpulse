import { execFile } from 'node:child_process';

const smartctlExecutable = process.env.SMARTCTL_PATH || 'smartctl.exe';

function parseJsonOutput(output) {
  const text = output.trim();
  const objectStart = text.indexOf('{');
  const arrayStart = text.indexOf('[');
  const starts = [objectStart, arrayStart].filter((index) => index >= 0);
  const start = starts.length ? Math.min(...starts) : -1;
  const end = start >= 0 && text[start] === '[' ? text.lastIndexOf(']') : text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('smartctl não retornou um JSON válido.');
  return JSON.parse(text.slice(start, end + 1));
}

function runSmartctl(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(
      smartctlExecutable,
      args,
      {
        encoding: 'utf8',
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error && (error.code === 'ENOENT' || error.killed || error.signal)) {
          reject(error);
          return;
        }
        resolve({
          stdout,
          stderr,
          exitCode: typeof error?.code === 'number' ? error.code : 0,
        });
      },
    );
  });
}

function getSmartctlSummary(data, device, exitCode) {
  const nvme = data.nvme_smart_health_information_log || {};
  const ataAttributes = data.ata_smart_attributes?.table || [];
  const unitsToBytes = (units) => (
    units !== null && units !== undefined && units !== '' && Number.isFinite(Number(units))
      ? Number(units) * 512000
      : null
  );

  return {
    name: device.name,
    type: device.type || device.protocol || null,
    protocol: device.protocol || null,
    model: data.model_name || data.model_family || null,
    smartPassed: data.smart_status?.passed ?? null,
    temperatureC: nvme.temperature ?? data.temperature?.current ?? null,
    percentageUsed: nvme.percentage_used ?? null,
    dataUnitsReadBytes: unitsToBytes(nvme.data_units_read),
    dataUnitsWrittenBytes: unitsToBytes(nvme.data_units_written),
    powerOnHours: nvme.power_on_hours ?? data.power_on_time?.hours ?? null,
    powerCycles: nvme.power_cycles ?? data.power_cycle_count ?? null,
    mediaErrors: nvme.media_errors ?? null,
    criticalWarning: nvme.critical_warning ?? null,
    ataAttributes: ataAttributes.map((attribute) => ({
      id: attribute.id,
      name: attribute.name,
      value: attribute.value,
      rawValue: attribute.raw?.value ?? null,
    })),
    exitCode,
  };
}

export async function getSmartctlData() {
  let scan;
  try {
    const result = await runSmartctl(['--scan-open', '--json']);
    scan = parseJsonOutput(result.stdout);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {
        available: false,
        installed: false,
        error: 'smartctl.exe não foi encontrado. Instale o smartmontools e adicione o executável ao PATH ou configure SMARTCTL_PATH.',
      };
    }
    return {
      available: false,
      installed: true,
      error: error.stderr?.trim() || error.message,
    };
  }

  const discoveredDevices = Array.isArray(scan.devices) ? scan.devices : [];
  const devices = [];
  for (const device of discoveredDevices) {
    if (!device.name) continue;

    const args = ['--all', '--json'];
    if (device.type) args.push('--device', String(device.type));
    args.push(String(device.name));

    try {
      const result = await runSmartctl(args);
      const data = parseJsonOutput(result.stdout);
      devices.push(getSmartctlSummary(data, device, result.exitCode));
    } catch (error) {
      devices.push({
        name: device.name,
        type: device.type || null,
        error: error.stderr?.trim() || error.message,
      });
    }
  }

  return {
    available: true,
    installed: true,
    devices,
    scannedAt: new Date().toISOString(),
    error: null,
  };
}
