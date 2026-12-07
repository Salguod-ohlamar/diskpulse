import { useCallback, useEffect, useState } from 'react';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index += 1;
  }
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${units[index]}`;
}

function formatNumber(value, suffix = '') {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toLocaleString('pt-BR')}${suffix}`;
}

function formatDate(value) {
  if (!value) return 'Sem atualização';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(value));
}

function StatusBadge({ value }) {
  const status = String(value ?? '').toLowerCase();
  const healthy = ['healthy', 'ok', 'true', 'passed'].includes(status);
  const alert = value === false || ['unhealthy', 'warning', 'critical', 'degraded', 'bad', 'error'].includes(status);
  const label = healthy ? 'Saudável' : alert ? 'Atenção' : value || 'Não informado';
  return <span className={`badge ${healthy ? 'badge--good' : alert ? 'badge--alert' : 'badge--muted'}`}>{label}</span>;
}

function Metric({ label, value }) {
  return (
    <div className="metric">
      <span className="metric__label">{label}</span>
      <strong className="metric__value">{value}</strong>
    </div>
  );
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'Não foi possível concluir a solicitação.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function CloudApp() {
  const [authenticated, setAuthenticated] = useState(null);
  const [password, setPassword] = useState('');
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);

  const loadDevices = useCallback(async () => {
    try {
      const result = await requestJson('/api/devices');
      setDevices(result.devices);
      setAuthenticated(true);
      setError('');
      setUpdatedAt(new Date().toISOString());
    } catch (requestError) {
      if (requestError.status === 401) {
        setAuthenticated(false);
        setDevices([]);
        setError('');
      } else {
        setError(requestError.message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  useEffect(() => {
    if (!authenticated) return undefined;
    const timer = setInterval(loadDevices, 30000);
    return () => clearInterval(timer);
  }, [authenticated, loadDevices]);

  const login = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await requestJson('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      setPassword('');
      await loadDevices();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  };

  const logout = async () => {
    setSubmitting(true);
    setError('');
    try {
      await requestJson('/api/auth/logout', { method: 'POST' });
      setAuthenticated(false);
      setDevices([]);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  };

  if (authenticated === null && loading) {
    return <main className="shell"><div className="empty-state">Conectando ao painel online…</div></main>;
  }

  if (!authenticated) {
    return (
      <main className="shell cloud-login-shell">
        <header className="topbar">
          <a className="brand" href="/" aria-label="DiskPulse">
            <span className="brand__mark" aria-hidden="true">D</span>
            <span>DISK<span className="brand__accent">PULSE</span></span>
          </a>
          <span className="local-indicator"><i /> Painel online</span>
        </header>
        <section className="cloud-login">
          <p className="eyebrow">ACESSO PRIVADO</p>
          <h1>Monitoramento de discos</h1>
          <p className="intro__copy">Entre para consultar o último estado reportado pelos seus computadores.</p>
          {error && <div className="alert" role="alert">{error}</div>}
          <form className="login-form" onSubmit={login}>
            <label htmlFor="dashboard-password">Senha do painel</label>
            <input
              id="dashboard-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              maxLength={256}
            />
            <button className="action-button" type="submit" disabled={submitting}>
              {submitting ? 'Entrando…' : 'Entrar'}
            </button>
          </form>
          <p className="privacy-note">Os snapshots atuais expiram após 10 minutos sem atualização. O painel não guarda histórico nem envia comandos aos computadores.</p>
        </section>
      </main>
    );
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="DiskPulse">
          <span className="brand__mark" aria-hidden="true">D</span>
          <span>DISK<span className="brand__accent">PULSE</span></span>
        </a>
        <div className="cloud-header-actions">
          <span className="local-indicator"><i /> Painel online</span>
          <button className="action-button action-button--secondary" type="button" onClick={logout} disabled={submitting}>Sair</button>
        </div>
      </header>

      <section className="intro">
        <div>
          <p className="eyebrow">ESTADO ATUAL · SEM HISTÓRICO</p>
          <h1>Seus computadores</h1>
          <p className="intro__copy">O painel atualiza automaticamente. Última consulta: {formatDate(updatedAt)}.</p>
        </div>
        <button className="refresh-button" type="button" onClick={loadDevices} disabled={loading}>
          <span className={loading ? 'refresh-icon refresh-icon--loading' : 'refresh-icon'} aria-hidden="true">↻</span>
          Atualizar
        </button>
      </section>

      {error && <div className="alert" role="alert">{error}</div>}
      {devices.length === 0 ? (
        <section className="empty-state cloud-empty">
          <strong>Nenhum computador reportou dados recentemente.</strong>
          <p>Inicie o agente Windows em cada computador e confirme o envio. Snapshots são removidos após 10 minutos sem atualização.</p>
        </section>
      ) : (
        <div className="cloud-device-list">
          {devices.map((device) => (
            <section className="cloud-device" key={device.deviceId}>
              <div className="cloud-device__heading">
                <div>
                  <p className="eyebrow">DISPOSITIVO</p>
                  <h2>{device.deviceName}</h2>
                  <p>Último envio: {formatDate(device.reportedAt)}</p>
                </div>
                <span className="count-pill count-pill--available">{device.disks.length} {device.disks.length === 1 ? 'disco' : 'discos'}</span>
              </div>

              <div className="disk-grid">
                {device.disks.map((disk, index) => {
                  const label = [disk.vendor, disk.name || disk.model, disk.type].filter(Boolean).join(' ').trim();
                  const smartStatus = typeof disk.smartStatus === 'string'
                    ? disk.smartStatus
                    : disk.smartStatus?.passed;
                  return (
                    <article className="disk-card" key={`${disk.device || disk.model}-${index}`}>
                      <div className="disk-card__top">
                        <span className="disk-icon" aria-hidden="true">▤</span>
                        <StatusBadge value={smartStatus} />
                      </div>
                      <h3>{label || disk.device || `Disco ${index + 1}`}</h3>
                      <p className="disk-card__device">{disk.device || 'Dispositivo sem identificação'}</p>
                      <div className="disk-card__facts">
                        <Metric label="Capacidade" value={formatBytes(disk.size)} />
                        <Metric label="Interface" value={disk.interfaceType || '—'} />
                        <Metric label="Temperatura" value={disk.temperature == null ? '—' : `${formatNumber(disk.temperature)} °C`} />
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="section-heading cloud-subheading">
                <div>
                  <h3>Volumes</h3>
                  <p>Uso atual das partições.</p>
                </div>
              </div>
              <div className="volume-list">
                {device.volumes.map((volume, index) => {
                  const usage = Math.min(100, Math.max(0, Number(volume.use) || 0));
                  return (
                    <article className="volume-card" key={`${volume.mount}-${index}`}>
                      <div className="volume-card__head">
                        <div>
                          <strong>{volume.mount || `Volume ${index + 1}`}</strong>
                          <span>{volume.fs || volume.type || 'Sistema de arquivos não informado'}</span>
                        </div>
                        <strong>{usage.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% usado</strong>
                      </div>
                      <div className="progress-track" role="progressbar" aria-label={`Uso de ${volume.mount || 'volume'}`} aria-valuenow={usage} aria-valuemin="0" aria-valuemax="100">
                        <span style={{ width: `${usage}%` }} />
                      </div>
                      <div className="volume-card__foot">
                        <span>{formatBytes(volume.used)} usados de {formatBytes(volume.size)}</span>
                        <span>{formatBytes(volume.available)} livres</span>
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="section-heading cloud-subheading">
                <div>
                  <h3>Confiabilidade do Windows</h3>
                  <p>Contadores fornecidos pelo disco e pelo driver.</p>
                </div>
              </div>
              {!device.reliability.available || device.reliability.disks.length === 0 ? (
                <div className="empty-state">Os contadores detalhados não foram disponibilizados pelo Windows.</div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Unidade</th>
                        <th>Estado</th>
                        <th>Temperatura atual / máx.</th>
                        <th>Desgaste</th>
                        <th>Horas ligado</th>
                        <th>Ciclos</th>
                        <th>Erros leitura / gravação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {device.reliability.disks.map((disk, index) => (
                        <tr key={`${disk.deviceId}-${index}`}>
                          <td>
                            <strong>{disk.name || disk.model || `Disco ${index + 1}`}</strong>
                            <span className="table-subtitle">{[disk.busType, disk.mediaType].filter(Boolean).join(' · ') || 'Tipo não informado'}</span>
                          </td>
                          <td><StatusBadge value={disk.healthStatus} /></td>
                          <td>{disk.temperatureC == null && disk.temperatureMaxC == null ? '—' : `${formatNumber(disk.temperatureC)} / ${formatNumber(disk.temperatureMaxC)} °C`}</td>
                          <td>{disk.wearPercent == null ? '—' : formatNumber(disk.wearPercent, '%')}</td>
                          <td>{formatNumber(disk.powerOnHours)}</td>
                          <td>{formatNumber(disk.powerCycleCount)}</td>
                          <td>{formatNumber(disk.readErrorsTotal)} / {formatNumber(disk.writeErrorsTotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {device.reliability.available
                && device.reliability.disks.some((disk) => !disk.countersAvailable) && (
                  <p className="table-note">Alguns contadores detalhados não foram disponibilizados pelo Windows ou pelo driver.</p>
                )}
              {device.smartctl.available && device.smartctl.devices.length > 0 && (
                <>
                  <div className="section-heading cloud-subheading">
                    <div>
                      <h3>SMART detalhado</h3>
                      <p>Métricas disponibilizadas pelo smartmontools.</p>
                    </div>
                  </div>
                  <div className="smart-grid">
                    {device.smartctl.devices.map((smartDevice, index) => (
                      <article className="smart-card" key={`${smartDevice.name}-${index}`}>
                        <div className="disk-card__top">
                          <span className="disk-icon" aria-hidden="true">⌁</span>
                          <StatusBadge value={smartDevice.queryError ? false : smartDevice.smartPassed} />
                        </div>
                        <h3>{smartDevice.model || smartDevice.name || `Unidade ${index + 1}`}</h3>
                        <p className="disk-card__device">{smartDevice.name}{smartDevice.type ? ` · ${smartDevice.type}` : ''}</p>
                        {smartDevice.queryError ? (
                          <p className="table-note">Não foi possível consultar os detalhes SMART desta unidade.</p>
                        ) : (
                          <>
                            {smartDevice.criticalWarning > 0 && (
                              <p className="alert">O NVMe reportou critical warning: {smartDevice.criticalWarning}.</p>
                            )}
                            <div className="smart-metrics">
                              <Metric label="Temperatura" value={smartDevice.temperatureC == null ? '—' : `${formatNumber(smartDevice.temperatureC)} °C`} />
                              <Metric label="Desgaste informado" value={smartDevice.percentageUsed == null ? '—' : formatNumber(smartDevice.percentageUsed, '%')} />
                              <Metric label="Horas ligado" value={formatNumber(smartDevice.powerOnHours)} />
                              <Metric label="Ciclos de energia" value={formatNumber(smartDevice.powerCycles)} />
                              <Metric label="Dados lidos" value={formatBytes(smartDevice.dataUnitsReadBytes)} />
                              <Metric label="Dados gravados" value={formatBytes(smartDevice.dataUnitsWrittenBytes)} />
                              <Metric label="Erros de mídia" value={formatNumber(smartDevice.mediaErrors)} />
                            </div>
                            {smartDevice.ataAttributes.length > 0 && (
                              <details className="smart-attributes">
                                <summary>Atributos SMART ATA ({smartDevice.ataAttributes.length})</summary>
                                <div className="attribute-list">
                                  {smartDevice.ataAttributes.map((attribute, attributeIndex) => (
                                    <div className="attribute-row" key={`${attribute.id}-${attribute.name}-${attributeIndex}`}>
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
                </>
              )}
            </section>
          ))}
        </div>
      )}

      <footer className="footer">
        <span>Os dados vêm dos agentes Windows autorizados por você.</span>
        <span>Sem histórico; snapshots expiram após 10 minutos sem envio.</span>
      </footer>
    </main>
  );
}

export default CloudApp;
