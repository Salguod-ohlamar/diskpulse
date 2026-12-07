# Painel de saúde dos discos

Aplicação para Windows com um painel local e uma opção de painel online. O inventário e o uso dos volumes vêm de `systeminformation`; os contadores de confiabilidade são consultados pelo `Get-PhysicalDisk` e `Get-StorageReliabilityCounter` do PowerShell.

## Requisitos

- Windows 10 ou 11
- Node.js 20 ou superior
- PowerShell e os módulos de armazenamento disponíveis no Windows
- smartmontools opcional, para leitura SMART detalhada

## Executar localmente

No PowerShell:

```powershell
npm install
npm run dev
```

Abra `http://127.0.0.1:5173`. A interface e a API escutam apenas em `localhost`; a API também fica disponível em `http://127.0.0.1:3001/api/storage`.

Para criar e executar a versão local de produção:

```powershell
npm run build
$env:NODE_ENV = "production"
npm start
```

Abra `http://127.0.0.1:3001`.

## Recursos e confirmações

- O diagnóstico de espaço e estado apresenta recomendações; não apaga nem altera arquivos.
- A consulta SMART pelo `smartctl` é iniciada somente após confirmação no painel local. O aplicativo não baixa nem instala o smartmontools.
- A verificação de drivers consulta o Windows Update somente após confirmação e apenas lista resultados. Nenhuma atualização de driver ou firmware é instalada pelo painel.
- A otimização do Windows exige confirmação separada para cada volume. Ela usa `Optimize-Volume`, pode levar algum tempo e pode exigir executar o terminal como administrador.
- O botão `perfmon /report` também pede confirmação antes de iniciar a coleta de diagnóstico do Windows e abrir o Monitor de Desempenho.

Para localizar um `smartctl.exe` instalado fora do `PATH`, defina `SMARTCTL_PATH` antes de iniciar o servidor:

```powershell
$env:SMARTCTL_PATH = "C:\Program Files\smartmontools\bin\smartctl.exe"
npm run dev
```

Se a otimização retornar “Access denied”, feche o servidor e inicie-o em um PowerShell aberto com **Executar como administrador**. Para produção, rode `npm run build`, defina `$env:NODE_ENV = "production"` e execute `npm start` nesse terminal elevado. O painel não eleva privilégios nem repete a otimização automaticamente.

## Preparar o painel online (Vercel + Upstash)

O painel online é uma implantação separada do servidor local. Ele publica a página `cloud.html` e as funções da pasta `api/`; os snapshots atuais são guardados no Upstash Redis e substituídos a cada envio. Esta configuração não foi implantada automaticamente.

1. Coloque o projeto em um repositório Git privado e importe-o como projeto na Vercel.
2. Crie um banco Redis compatível com Upstash e obtenha `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`.
3. Configure estas variáveis no projeto Vercel, em **Settings → Environment Variables**:
   - `DASHBOARD_PASSWORD`: senha forte para abrir o painel web.
   - `SESSION_SECRET`: segredo aleatório, longo e exclusivo, usado para assinar a sessão.
   - `AGENT_API_KEY`: segredo aleatório, longo e exclusivo, compartilhado somente com os agentes autorizados.
   - `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`: credenciais do banco Upstash.
4. Faça o deploy e abra a URL atribuída pela Vercel. O `vercel.json` configura a página cloud na raiz.

Use um gerenciador de senhas ou um gerador criptograficamente seguro para criar os segredos. Não publique, envie em capturas de tela ou coloque valores reais em arquivos versionados. O arquivo `.env.example` contém apenas exemplos.

## Conectar um computador Windows ao painel online

Instale as dependências do projeto nesse computador. No **CMD**, abra a pasta do projeto e defina os valores da sua implantação e a mesma `AGENT_API_KEY` configurada na Vercel:

```cmd
set "AGENT_API_URL=https://seu-projeto.vercel.app"
set "AGENT_API_KEY=COLE_A_CHAVE_CONFIGURADA_NA_VERCEL"
set "DEVICE_NAME=Computador da sala"
npm install
npm run agent
```

O agente também pode ser iniciado pelo PowerShell, mas `npm run agent` pode ser executado pelo CMD. A cada inicialização ele pede autorização antes de coletar ou enviar dados e, após autorizado, envia um snapshot a cada 60 segundos. Mantenha o processo aberto para continuar atualizando. Use `Ctrl+C` para interrompê-lo.

O agente envia um UUID local do dispositivo, o nome escolhido em `DEVICE_NAME` (ou um alias gerado), identificadores e modelos de discos, capacidade, uso e métricas SMART/reliability que o Windows e o smartmontools disponibilizarem. Não envia números de série conhecidos pelo leitor SMART nem aceita comandos remotos. O endpoint exige HTTPS para servidores remotos.

## Dados e limitações do painel online

- O painel exibe somente o estado mais recente; não mantém histórico.
- Cada snapshot expira após 10 minutos sem atualização. Se o agente parar, o computador deixa de aparecer depois desse prazo.
- A disponibilidade de temperatura, desgaste, horas ligado, ciclos e erros depende do disco, do driver, do Windows e, para SMART detalhado, da instalação do smartmontools.
- Alguns contadores podem ficar vazios mesmo quando o inventário e o uso do volume estão disponíveis.
- O agente coleta somente após o consentimento dado no próprio computador. A autorização é solicitada novamente a cada inicialização.
