#!/usr/bin/env bash
# Smoke test do caminho do avaliador: sobe os dois processos com `npm run start:mcp`
# e `npm run start:agente` (exatamente os comandos do README), espera ficarem
# prontos, confere o Agent Card (HTTP 200) e faz um SendMessage de sala livre que
# precisa terminar em TASK_STATE_COMPLETED com o artifact "reserva". No fim, encerra
# os dois GRUPOS de processos (npm e o node filho).
#
# Uso: bash scripts/smoke-start.sh   (exige `npm run build` antes)
#
# Ambiente:
#   SMOKE_MCP_PORT (7311), SMOKE_AGENTE_PORT (7310)  portas (diferentes das padrao,
#                                        para nao colidir com processos ja no ar)
#   REQUEST_STATE_SECRET                 opcional; se ausente, gera um so em memoria.
#                                        Vai apenas para o ambiente do npm run start:mcp
#   PRONTIDAO_TIMEOUT_S (30)             prazo para os processos ficarem prontos
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MCP_PORT_SMOKE="${SMOKE_MCP_PORT:-7311}"
AGENTE_PORT_SMOKE="${SMOKE_AGENTE_PORT:-7310}"
PRONTIDAO_TIMEOUT_S="${PRONTIDAO_TIMEOUT_S:-30}"

erro() { printf '[smoke-start] ERRO: %s\n' "$*" >&2; }
info() { printf '[smoke-start] %s\n' "$*"; }

# Portas: so digitos, sem zero a esquerda (evita `(( 08 ))` octal no bash), 1..65535, distintas.
for par in "SMOKE_MCP_PORT=$MCP_PORT_SMOKE" "SMOKE_AGENTE_PORT=$AGENTE_PORT_SMOKE"; do
  valor="${par#*=}"
  if ! [[ "$valor" =~ ^[1-9][0-9]{0,4}$ ]] || (( 10#$valor > 65535 )); then
    erro "${par%%=*} invalida: '$valor' (esperado 1..65535, sem zeros a esquerda)"
    exit 2
  fi
done
if [[ "$MCP_PORT_SMOKE" == "$AGENTE_PORT_SMOKE" ]]; then
  erro "SMOKE_MCP_PORT e SMOKE_AGENTE_PORT nao podem ser iguais"; exit 2
fi
if ! [[ "$PRONTIDAO_TIMEOUT_S" =~ ^[1-9][0-9]{0,3}$ ]]; then
  erro "PRONTIDAO_TIMEOUT_S invalido: '$PRONTIDAO_TIMEOUT_S' (esperado segundos, 1..9999)"; exit 2
fi

for cmd in node npm python3 curl; do
  command -v "$cmd" >/dev/null 2>&1 || { erro "comando obrigatorio ausente: $cmd"; exit 2; }
done
cd "$RAIZ"
for arquivo in servidor-mcp/dist/main.js agente/dist/main.js; do
  [[ -f "$arquivo" ]] || { erro "$arquivo ausente; rode npm run build"; exit 2; }
done

# Sonda IPv4 e IPv6 de loopback (um listener so em ::1 escaparia da sonda em 127.0.0.1).
# Mensagem clara apenas; a garantia real e a prontidao pela linha "ouvindo", mais abaixo.
porta_ocupada() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null || (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null
}
for porta in "$MCP_PORT_SMOKE" "$AGENTE_PORT_SMOKE"; do
  if porta_ocupada "$porta"; then erro "porta $porta ocupada"; exit 2; fi
done

# Segredo: do ambiente ou gerado em memoria; nunca impresso nem passado em argv. Fica numa
# variavel local NAO exportada e sai do ambiente do script, para que nenhum filho (python3,
# curl, agente...) o herde: so o `npm run start:mcp` o recebe, por atribuicao-prefixo.
if [[ -n "${REQUEST_STATE_SECRET:-}" ]]; then
  segredo="$REQUEST_STATE_SECRET"
else
  segredo="$(python3 -c "import secrets; print(secrets.token_hex(32))")"
fi
unset REQUEST_STATE_SECRET

dir_logs="$(mktemp -d "${TMPDIR:-/tmp}/smoke-start.XXXXXX")"
log_mcp="$dir_logs/servidor-mcp.log"
log_agente="$dir_logs/agente.log"
: >"$log_mcp"
: >"$log_agente"

# Controle de jobs ligado: cada job em background vira lider do proprio grupo de
# processos (pgid = pid do job), e `kill -- -<pgid>` derruba o npm e o node filho.
set -m
pid_mcp=""
pid_agente=""
encerrar_grupo() {
  local pgid="$1" i
  [[ -n "$pgid" ]] || return 0
  kill -TERM -- "-$pgid" 2>/dev/null || true
  for i in $(seq 1 50); do
    kill -0 -- "-$pgid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL -- "-$pgid" 2>/dev/null || true
}
ao_sair() {
  local rc=$?
  trap - EXIT INT TERM
  set +m  # sem as notificacoes "Terminado" do controle de jobs; os grupos ja existem
  encerrar_grupo "$pid_agente"
  encerrar_grupo "$pid_mcp"
  wait 2>/dev/null || true
  if (( rc != 0 )); then
    echo "--- stderr/stdout do servidor MCP ---" >&2; cat "$log_mcp" >&2 2>/dev/null || true
    echo "--- stderr/stdout do agente ---" >&2; cat "$log_agente" >&2 2>/dev/null || true
  fi
  # O segredo nao pode aparecer em nenhum log (padrao via stdin, fora do argv).
  # -s: um log que nao chegou a ser criado nao vira "No such file" no stderr.
  if grep -q -s -i -F -f <(printf '%s\n' "$segredo") "$log_mcp" "$log_agente"; then
    erro "o valor de REQUEST_STATE_SECRET aparece nos logs"
    rc=3
  fi
  rm -rf "$dir_logs"
  exit "$rc"
}
trap ao_sair EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

esperar() {
  local descricao="$1" pid="$2"
  shift 2
  local limite=$((SECONDS + PRONTIDAO_TIMEOUT_S))
  until "$@"; do
    kill -0 "$pid" 2>/dev/null || { erro "$descricao terminou antes de ficar pronto"; return 1; }
    (( SECONDS < limite )) || { erro "$descricao nao ficou pronto em ${PRONTIDAO_TIMEOUT_S}s"; return 1; }
    sleep 0.2
  done
}
# Prontidao pela linha "ouvindo" do PROPRIO processo (nao "a porta aceita conexao", que um
# processo alheio que tomou a porta tambem satisfaria; nesse caso o nosso sai com EADDRINUSE).
mcp_ouvindo() {
  grep -q -s -F "[servidor-mcp] ouvindo em http://localhost:$MCP_PORT_SMOKE/" "$log_mcp"
}
agente_pronto() {
  grep -q -s -F "[agente] agente.ouvindo a2a=http://localhost:$AGENTE_PORT_SMOKE/" "$log_agente" \
    && [[ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$AGENTE_PORT_SMOKE/.well-known/agent-card.json")" == "200" ]] \
    && grep -q -s 'mcp.descoberta.ok' "$log_agente"
}

info "npm run start:mcp (MCP_PORT=$MCP_PORT_SMOKE)"
# Atribuicao como prefixo (e nao `env VAR=valor ...`): o bash poe o segredo so no ambiente
# deste npm (e do node que ele inicia), sem passar o valor pelo argv de nenhum processo.
REQUEST_STATE_SECRET="$segredo" MCP_PORT="$MCP_PORT_SMOKE" npm run start:mcp >"$log_mcp" 2>&1 &
pid_mcp=$!
esperar "servidor-mcp" "$pid_mcp" mcp_ouvindo

info "npm run start:agente (AGENTE_PORT=$AGENTE_PORT_SMOKE)"
env -u REQUEST_STATE_SECRET AGENTE_PORT="$AGENTE_PORT_SMOKE" MCP_URL="http://localhost:$MCP_PORT_SMOKE/mcp" \
  npm run start:agente >"$log_agente" 2>&1 &
pid_agente=$!
esperar "agente" "$pid_agente" agente_pronto

codigo_card="$(curl -s -o "$dir_logs/card.json" -w '%{http_code}' "http://localhost:$AGENTE_PORT_SMOKE/.well-known/agent-card.json")"
[[ "$codigo_card" == "200" ]] || { erro "Agent Card respondeu HTTP $codigo_card"; exit 1; }
python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$dir_logs/card.json" \
  || { erro "Agent Card nao e JSON"; exit 1; }
info "ok: Agent Card HTTP 200 com JSON"

corpo='{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"messageId":"smoke-1","role":"ROLE_USER","parts":[{"text":"reservar sala=sala-porao inicio=2026-11-03T09:00:00-03:00 fim=2026-11-03T10:00:00-03:00 responsavel=Smoke"}]}}}'
curl -s "http://localhost:$AGENTE_PORT_SMOKE/a2a" -H 'Content-Type: application/json' \
  -H 'traceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' \
  -d "$corpo" >"$dir_logs/send.json"
python3 - "$dir_logs/send.json" <<'EOF'
import json, sys
task = json.load(open(sys.argv[1]))["result"]["task"]
estado = task["status"]["state"]
nomes = [a.get("name") for a in task.get("artifacts", [])]
if estado != "TASK_STATE_COMPLETED" or "reserva" not in nomes:
    sys.exit(f"[smoke-start] ERRO: esperado TASK_STATE_COMPLETED com artifact reserva; veio {estado} {nomes}")
print(f"[smoke-start] ok: SendMessage {estado}, artifact reserva")
EOF
grep -q -s '0af7651916cd43dd8448eb211c80319c' "$log_mcp" \
  || { erro "trace-id do SendMessage ausente no log do servidor MCP"; exit 1; }
info "ok: trace-id propagado ate o servidor MCP"
info "smoke test do caminho npm run start:* passou"
