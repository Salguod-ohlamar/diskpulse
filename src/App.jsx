import { useCallback, useEffect, useState } from 'react';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1000 && unitIndex < units.length - 1) {
    value /= 1000;
    unitIndex += 1;
  }
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${units[unitIndex]}`;
}

function formatNumber(value, suffix = '') {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toLocaleString('pt-BR')}${suffix}`;
}

function formatDate(value) {
  if (!value) return 'Ainda não atualizado';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(value));
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error([data.error, data.details].filter(Boolean).join(' — ') || 'A operação não foi concluída.');
  }
  return data;
}

function getRecommendations(snapshot) {
  if (!snapshot) return [];

  const recommendations = [];
  for (const volume of snapshot.volumes || []) {
    const usage = Number(volume.use);
    const volumeName = volume.mount || volume.fs || 'Volume';
    if (usage >= 90) {
      recommendations.push({
        kind: 'alert',
        title: `${volumeName} está quase cheio`,
        text: `O volume está com ${formatNumber(usage, '%')} de uso. Verifique arquivos grandes e mantenha espaço livre; o painel não apaga arquivos.`,
      });
    } else if (usage >= 80) {
      recommendations.push({
        kind: 'warning',
        title: `${volumeName} está com pouco espaço disponível`,
        text: `O uso chegou a ${formatNumber(usage, '%')}. Vale revisar o espaço antes que isso afete atualizações e gravações.`,
      });
    }
  }

  const unhealthyDisks = (snapshot.reliability?.disks || []).filter((disk) => (
    ['unhealthy', 'warning', 'critical', 'degraded'].includes(String(disk.healthStatus).toLowerCase())
  ));
  for (const disk of unhealthyDisks) {
    recommendations.push({
      kind: 'alert',
      title: `Verifique ${disk.name || `o disco ${disk.deviceId}`}`,
      text: `O Windows reportou o estado “${disk.healthStatus}”. Faça backup dos dados importantes e investigue a unidade.`,
    });
  }

  const smartWarnings = (snapshot.disks || []).filter((disk) => {
    const status = typeof disk.smartStatus === 'string' ? disk.smartStatus : disk.smartStatus?.passed;
    return status === false || ['unhealthy', 'warning', 'critical', 'bad', 'failed'].includes(String(status).toLowerCase());
  });
  for (const disk of smartWarnings) {
    recommendations.push({
      kind: 'alert',
      title: `O SMART sinalizou ${disk.name || disk.device || 'uma unidade'}`,
      text: 'Faça backup dos dados importantes e verifique a saúde do disco. O painel não altera nem repara a unidade.',
    });
  }

  if (snapshot.reliability?.disks?.some((disk) => disk.reliabilityError)) {
    recommendations.push({
      kind: 'info',
      title: 'Alguns contadores SMART não estão acessíveis pelo Windows',
      text: 'A leitura via smartctl pode fornecer mais detalhes, se o smartmontools estiver instalado e o controlador permitir o acesso.',
    });
  }

  if (!recommendations.some((item) => item.kind === 'alert' || item.kind === 'warning')) {
    recommendations.unshift({
      kind: 'good',
      title: 'Nenhum volume está acima do limite de atenção',
      text: 'Continue mantendo backups atualizados. A análise depende dos dados que o sistema e os discos disponibilizam.',
    });
  }

  recommendations.push({
    kind: 'info',
    title: 'Otimização sob demanda',
    text: 'O Windows escolhe a otimização apropriada para cada unidade. Nenhuma manutenção é executada automaticamente.',
  });

  return recommendations;
}

function StatusBadge({ status }) {
  const normalized = String(status || '').toLowerCase();
  const healthy = ['healthy', 'ok', 'true', 'passed'].includes(normalized);
  const alert = status === false || ['unhealthy', 'warning', 'critical', 'degraded', 'bad', 'error'].includes(normalized);
  const label = healthy ? 'Saudável' : alert ? 'Atenção' : status || 'Não informado';
  const style = healthy ? 'badge--good' : alert ? 'badge--alert' : 'badge--muted';
  return <span className={`badge ${style}`}>{label}</span>;
}

function Metric({ label, value }) {
  return (
    <div className="metric">
      <span className="metric__label">{label}</span>
      <strong className="metric__value">{value}</strong>
    </div>
  );
}

function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [smartctlResult, setSmartctlResult] = useState(null);
  const [smartctlLoading, setSmartctlLoading] = useState(false);
  const [smartctlError, setSmartctlError] = useState('');
  const [driverResult, setDriverResult] = useState(null);
  const [driverLoading, setDriverLoading] = useState(false);
  const [driverError, setDriverError] = useState('');
  const [maintenanceDrive, setMaintenanceDrive] = useState('');
  const [maintenanceResult, setMaintenanceResult] = useState('');
  const [maintenanceError, setMaintenanceError] = useState('');
  const [perfmonLoading, setPerfmonLoading] = useState(false);
  const [perfmonMessage, setPerfmonMessage] = useState('');
  const [perfmonError, setPerfmonError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/storage');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Falha ao consultar o armazenamento.');
      setSnapshot(data);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const disks = snapshot?.disks || [];
  const volumes = snapshot?.volumes || [];
  const reliability = snapshot?.reliability;
  const recommendations = getRecommendations(snapshot);
  const reliabilityErrors = [...new Set((reliability?.disks || [])
    .map((disk) => disk.reliabilityError)
    .filter(Boolean))];

  const scanSmartctl = async () => {
    if (!window.confirm('Esta consulta somente lê dados SMART dos discos. Deseja permitir que o smartctl acesse as unidades agora?')) return;
    setSmartctlLoading(true);
    setSmartctlError('');
    try {
      setSmartctlResult(await postJson('/api/smartctl/scan', { confirmed: true }));
    } catch (requestError) {
      setSmartctlError(requestError.message);
    } finally {
      setSmartctlLoading(false);
    }
  };

  const checkDriverUpdates = async () => {
    if (!window.confirm('O painel consultará o Windows Update para procurar atualizações de drivers. A consulta pode contatar a Microsoft, mas não instalará nada. Continuar?')) return;
    setDriverLoading(true);
    setDriverError('');
    try {
      setDriverResult(await postJson('/api/drivers/check', { confirmed: true }));
    } catch (requestError) {
      setDriverError(requestError.message);
    } finally {
      setDriverLoading(false);
    }
  };

  const optimizeVolume = async (mount) => {
    const driveLetter = /^([A-Za-z]):$/.exec(mount || '')?.[1]?.toUpperCase();
    if (!driveLetter) return;
    const confirmed = window.confirm(
      `O Windows executará Optimize-Volume em ${driveLetter}:. Ele escolherá a ação adequada (por exemplo, TRIM ou desfragmentação); a operação pode levar algum tempo e não apaga arquivos. Deseja continuar?`,
    );
    if (!confirmed) return;

    setMaintenanceDrive(driveLetter);
    setMaintenanceResult('');
    setMaintenanceError('');
    try {
      const result = await postJson('/api/maintenance/optimize', {
        confirmed: true,
        driveLetter,
      });
      setMaintenanceResult(`${result.driveLetter} ${result.message}`);
      await refresh();
    } catch (requestError) {
      setMaintenanceError(requestError.message);
    } finally {
      setMaintenanceDrive('');
    }
  };

  const generatePerformanceReport = async () => {
    if (!window.confirm('O comando perfmon /report iniciará uma coleta de diagnóstico do Windows e abrirá o Monitor de Desempenho. A coleta pode levar alguns minutos. Deseja continuar?')) return;
    setPerfmonLoading(true);
    setPerfmonMessage('');
    setPerfmonError('');
    try {
      const result = await postJson('/api/system/perfmon-report', { confirmed: true });
      setPerfmonMessage(result.message);
    } catch (requestError) {
      setPerfmonError(requestError.message);
    } finally {
      setPerfmonLoading(false);
    }
  };

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Painel de discos">
          <span className="brand__mark" aria-hidden="true">D</span>
          <span>DISK<span className="brand__accent">PULSE</span></span>
        </a>
        <span className="local-indicator"><i /> Monitoramento local</span>
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">VISÃO GERAL DO SISTEMA</p>
          <h1>Saúde dos discos</h1>
          <p className="intro__copy">Armazenamento, espaço e indicadores de confiabilidade em um só lugar.</p>
        </div>
        <button className="refresh-button" type="button" onClick={refresh} disabled={loading}>
          <span className={loading ? 'refresh-icon refresh-icon--loading' : 'refresh-icon'} aria-hidden="true">↻</span>
          {loading ? 'Atualizando' : 'Atualizar dados'}
        </button>
      </section>

      {error && <div className="alert" role="alert">{error}</div>}

      {recommendations.length > 0 && (
        <section className="section">
          <div className="section-heading">
            <div>
              <h2>Diagnóstico e recomendações</h2>
              <p>Sugestões baseadas nos dados atuais; nenhuma alteração é feita automaticamente.</p>
            </div>
          </div>
          <div className="recommendation-list">
            {recommendations.map((item, index) => (
              <article className={`recommendation recommendation--${item.kind}`} key={`${item.title}-${index}`}>
                <strong>{item.title}</strong>
                <p>{item.text}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>Unidades físicas</h2>
            <p>Modelo, interface e dados de saúde reportados pelo sistema.</p>
          </div>
          <span className="count-pill">{disks.length} {disks.length === 1 ? 'unidade' : 'unidades'}</span>
        </div>

        {loading && !snapshot ? (
          <div className="empty-state">Consultando as unidades do computador…</div>
        ) : disks.length === 0 ? (
          <div className="empty-state">Nenhuma unidade física foi identificada.</div>
        ) : (
          <div className="disk-grid">
            {disks.map((disk, index) => {
              const label = [disk.vendor, disk.name, disk.type].filter(Boolean).join(' ').trim();
              const temperature = Number(disk.temperature);
              const smartStatus = typeof disk.smartStatus === 'string'
                ? disk.smartStatus
                : disk.smartStatus?.passed;
              return (
                <article className="disk-card" key={`${disk.serialNum || disk.device || disk.name}-${index}`}>
                  <div className="disk-card__top">
                    <span className="disk-icon" aria-hidden="true">▤</span>
                    <StatusBadge status={smartStatus} />
                  </div>
                  <h3>{label || disk.device || `Unidade ${index + 1}`}</h3>
                  <p className="disk-card__device">{disk.device || 'Dispositivo sem identificação'}</p>
                  <div className="disk-card__facts">
                    <Metric label="Capacidade" value={formatBytes(disk.size)} />
                    <Metric label="Interface" value={disk.interfaceType || '—'} />
                    <Metric label="Temperatura" value={Number.isFinite(temperature) && temperature > 0 ? `${temperature} °C` : '—'} />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>Confiabilidade (Windows)</h2>
            <p>Contadores fornecidos pelo driver de armazenamento do Windows.</p>
          </div>
          <span className={`count-pill ${reliability?.available ? 'count-pill--available' : ''}`}>
            {reliability?.available ? 'PowerShell' : 'Indisponível'}
          </span>
        </div>
        {!reliability?.available ? (
          <div className="notice">
            <strong>Os contadores SMART não estão disponíveis.</strong>
            <p>{reliability?.error || 'Aguardando a primeira consulta.'} Alguns discos ou drivers não expõem essas informações; os volumes e o espaço continuam disponíveis abaixo.</p>
          </div>
        ) : reliability.disks.length === 0 ? (
          <div className="empty-state">O Windows não retornou unidades físicas para os contadores de confiabilidade.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Unidade</th>
                  <th>Estado</th>
                  <th>Temperatura (atual / máx.)</th>
                  <th>Desgaste</th>
                  <th>Horas ligado</th>
                  <th>Ciclos de energia</th>
                  <th>Erros leitura / gravação</th>
                </tr>
              </thead>
              <tbody>
                {reliability.disks.map((disk, index) => (
                  <tr key={`${disk.deviceId}-${index}`}>
                    <td>
                      <strong>{disk.name || disk.model || `Disco ${disk.deviceId ?? index + 1}`}</strong>
                      <span className="table-subtitle">{[disk.busType, disk.mediaType].filter(Boolean).join(' · ') || 'Tipo não informado'}</span>
                    </td>
                    <td><StatusBadge status={disk.healthStatus} /></td>
                    <td>
                      {disk.temperatureC == null && disk.temperatureMaxC == null
                        ? '—'
                        : `${disk.temperatureC == null ? '—' : `${formatNumber(disk.temperatureC)} °C`} / ${disk.temperatureMaxC == null ? '—' : `${formatNumber(disk.temperatureMaxC)} °C`}`}
                    </td>
                    <td>{disk.wearPercent == null ? '—' : formatNumber(disk.wearPercent, '%')}</td>
                    <td>{formatNumber(disk.powerOnHours)}</td>
                    <td>{formatNumber(disk.powerCycleCount)}</td>
                    <td>{formatNumber(disk.readErrorsTotal)} / {formatNumber(disk.writeErrorsTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {reliabilityErrors.length > 0 && (
              <p className="table-note">
                Não foi possível obter todos os contadores: {reliabilityErrors.join(' · ')}
              </p>
            )}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>SMART detalhado</h2>
            <p>Consulta somente de leitura pelo smartmontools; a leitura depende do controlador.</p>
          </div>
          <button className="action-button" type="button" onClick={scanSmartctl} disabled={smartctlLoading}>
            {smartctlLoading ? 'Consultando…' : 'Consultar smartctl'}
          </button>
        </div>
        {smartctlError && <div className="alert" role="alert">{smartctlError}</div>}
        {!smartctlResult ? (
          <div className="notice">
            <strong>A consulta só começa quando você confirma.</strong>
            <p>Se o smartmontools não estiver instalado, o painel informa como disponibilizar o smartctl. Ele não baixa nem instala programas.</p>
          </div>
        ) : !smartctlResult.available ? (
          <div className="notice">
            <strong>{smartctlResult.installed ? 'Não foi possível consultar os discos.' : 'smartctl não encontrado.'}</strong>
            <p>{smartctlResult.error}</p>
            {!smartctlResult.installed && (
              <p>Instale o smartmontools manualmente e deixe smartctl.exe no PATH, ou configure a variável SMARTCTL_PATH.</p>
            )}
          </div>
        ) : smartctlResult.devices.length === 0 ? (
          <div className="empty-state">O smartctl não encontrou discos compatíveis para consultar.</div>
        ) : (
          <div className="smart-grid">
            {smartctlResult.devices.map((device, index) => (
              <article className="smart-card" key={`${device.name}-${index}`}>
                <div className="disk-card__top">
                  <span className="disk-icon" aria-hidden="true">⌁</span>
                  <StatusBadge status={device.error ? false : device.smartPassed} />
                </div>
                <h3>{device.model || device.name}</h3>
                <p className="disk-card__device">{device.name}{device.type ? ` · ${device.type}` : ''}</p>
                {device.error ? (
                  <p className="table-note">{device.error}</p>
                ) : (
                  <>
                    {device.criticalWarning > 0 && (
                      <p className="alert">O NVMe reportou critical warning: {device.criticalWarning}.</p>
                    )}
                    <div className="smart-metrics">
                      <Metric label="Temperatura" value={device.temperatureC == null ? '—' : `${formatNumber(device.temperatureC)} °C`} />
                      <Metric label="Desgaste informado" value={device.percentageUsed == null ? '—' : formatNumber(device.percentageUsed, '%')} />
                      <Metric label="Horas ligado" value={formatNumber(device.powerOnHours)} />
                      <Metric label="Ciclos de energia" value={formatNumber(device.powerCycles)} />
                      <Metric label="Dados lidos" value={formatBytes(device.dataUnitsReadBytes)} />
                      <Metric label="Dados gravados" value={formatBytes(device.dataUnitsWrittenBytes)} />
                      <Metric label="Erros de mídia" value={formatNumber(device.mediaErrors)} />
                    </div>
                    {device.ataAttributes?.length > 0 && (
                      <details className="smart-attributes">
                        <summary>Atributos SMART ATA ({device.ataAttributes.length})</summary>
                        <div className="attribute-list">
                          {device.ataAttributes.map((attribute) => (
                            <div className="attribute-row" key={`${attribute.id}-${attribute.name}`}>
                              <span>{attribute.id} · {attribute.name}</span>
                              <strong>{formatNumber(attribute.rawValue)}</strong>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>Atualizações de drivers</h2>
            <p>Consulta somente de leitura ao Windows Update; o painel não instala drivers nem firmware.</p>
          </div>
          <button className="action-button" type="button" onClick={checkDriverUpdates} disabled={driverLoading}>
            {driverLoading ? 'Verificando…' : 'Verificar atualizações'}
          </button>
        </div>
        {driverError && <div className="alert" role="alert">{driverError}</div>}
        {!driverResult ? (
          <div className="empty-state">A verificação só será iniciada após sua confirmação.</div>
        ) : driverResult.updates?.length ? (
          <div className="update-list">
            {driverResult.updates.map((update, index) => (
              <article className="update-card" key={`${update.title}-${index}`}>
                <strong>{update.title}</strong>
                <span>{[update.manufacturer, update.model, update.versionDate].filter(Boolean).join(' · ') || 'Detalhes não fornecidos'}</span>
                {update.rebootRequired && <span className="badge badge--muted">Reinicialização necessária</span>}
              </article>
            ))}
            <p className="table-note">Revise cada atualização nas configurações do Windows antes de instalar. Atualizações de firmware do fabricante podem não aparecer aqui.</p>
          </div>
        ) : (
          <div className="empty-state">
            {driverResult.source ? `Nenhuma atualização de driver foi encontrada em ${driverResult.source}.` : 'Resultado sem atualizações disponíveis.'}
            <p>Firmware específico do fabricante pode não ser listado pelo Windows Update.</p>
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>Volumes e espaço</h2>
            <p>Uso das partições montadas neste computador.</p>
          </div>
          <span className="count-pill">{volumes.length} {volumes.length === 1 ? 'volume' : 'volumes'}</span>
        </div>
        {volumes.length === 0 ? (
          <div className="empty-state">{loading ? 'Carregando volumes…' : 'Nenhum volume montado encontrado.'}</div>
        ) : (
          <div className="volume-list">
            {volumes.map((volume, index) => {
              const usedPercent = Math.min(100, Math.max(0, Number(volume.use) || 0));
              return (
                <article className="volume-card" key={`${volume.mount}-${index}`}>
                  <div className="volume-card__head">
                    <div>
                      <strong>{volume.mount || volume.fs || `Volume ${index + 1}`}</strong>
                      <span>{volume.fs || volume.type || 'Sistema de arquivos não informado'}</span>
                    </div>
                    <strong>{usedPercent.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% usado</strong>
                  </div>
                  <div className="progress-track" role="progressbar" aria-label={`Uso de ${volume.mount || 'volume'}`} aria-valuenow={usedPercent} aria-valuemin="0" aria-valuemax="100">
                    <span style={{ width: `${usedPercent}%` }} />
                  </div>
                  <div className="volume-card__foot">
                    <span>{formatBytes(volume.used)} usados de {formatBytes(volume.size)}</span>
                    <span>{formatBytes(volume.available)} livres</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>Manutenção do Windows</h2>
            <p>Optimize-Volume escolhe a otimização adequada para cada unidade fixa.</p>
          </div>
        </div>
        {maintenanceError && <div className="alert" role="alert">{maintenanceError}</div>}
        {maintenanceResult && <div className="success-message" role="status">{maintenanceResult}</div>}
        <div className="maintenance-list">
          {volumes.map((volume, index) => {
            const driveLetter = /^([A-Za-z]):$/.exec(volume.mount || '')?.[1]?.toUpperCase();
            if (!driveLetter) return null;
            return (
              <article className="maintenance-card" key={`${volume.mount}-${index}`}>
                <div>
                  <strong>Unidade {driveLetter}:</strong>
                  <span>Esta ação exige confirmação e pode exigir execução como administrador.</span>
                </div>
                <button
                  className="action-button action-button--secondary"
                  type="button"
                  onClick={() => optimizeVolume(volume.mount)}
                  disabled={Boolean(maintenanceDrive)}
                >
                  {maintenanceDrive === driveLetter ? 'Otimizando…' : 'Otimizar'}
                </button>
              </article>
            );
          })}
        </div>
      </section>

      <section className="section">
        <div className="section-heading">
          <div>
            <h2>Relatório de desempenho do Windows</h2>
            <p>Executa perfmon /report para gerar um diagnóstico do sistema.</p>
          </div>
        </div>
        {perfmonError && <div className="alert" role="alert">{perfmonError}</div>}
        {perfmonMessage && <div className="success-message" role="status">{perfmonMessage}</div>}
        <article className="maintenance-card">
          <div>
            <strong>perfmon /report</strong>
            <span>O Windows fará uma coleta de diagnóstico; nada é iniciado até você confirmar.</span>
          </div>
          <button
            className="action-button action-button--secondary"
            type="button"
            onClick={generatePerformanceReport}
            disabled={perfmonLoading}
          >
            {perfmonLoading ? 'Iniciando…' : 'Gerar relatório'}
          </button>
        </article>
      </section>

      <footer className="footer">
        <span>Atualizado: {formatDate(snapshot?.collectedAt)}</span>
        <span>Os dados dependem do suporte do disco e do driver instalado.</span>
      </footer>
    </main>
  );
}

export default App;
