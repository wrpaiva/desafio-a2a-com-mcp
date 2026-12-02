#!/usr/bin/env bash
# Execucao reprodutivel do validador oficial contra processos RECEM-INICIADOS.
#
# Sobe servidor-mcp e agente (dist/) em background, espera ficarem prontos, roda
# validador/validar.py, imprime a saida completa e as evidencias do stderr do
# servidor MCP (passos 5 e 6 do "Fluxo do avaliador"), encerra os dois processos
# e sai com o codigo de saida do validador.
#
# Uso: bash scripts/validar.sh [--sem-build] [--logs <dir>]
#   --sem-build    nao roda `npm run build` (exige servidor-mcp/dist e agente/dist)
#   --logs <dir>   grava os logs em <dir> (padrao: diretorio temporario novo)
#
# Ambiente:
#   MCP_PORT (7301), AGENTE_PORT (7300)  portas; as URLs do validador acompanham
#   REQUEST_STATE_SECRET                 opcional (hex, >= 64 digitos); se ausente,
#                                        gera um so em memoria (nunca vai para disco)
#   PRONTIDAO_TIMEOUT_S (30)             prazo para os processos ficarem prontos
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MCP_PORT="${MCP_PORT:-7301}"
AGENTE_PORT="${AGENTE_PORT:-7300}"
PRONTIDAO_TIMEOUT_S="${PRONTIDAO_TIMEOUT_S:-30}"

fazer_build=1
dir_logs=""

erro() {
  printf '[validar.sh] ERRO: %s\n' "$*" >&2
}
info() {
  printf '[validar.sh] %s\n' "$*"
}
uso() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sem-build) fazer_build=0; shift ;;
    --logs)
      [[ $# -ge 2 && -n "$2" ]] || { erro "--logs exige um diretorio"; exit 2; }
      dir_logs="$2"; shift 2 ;;
    --logs=*) dir_logs="${1#--logs=}"; shift ;;
    -h|--help) uso; exit 0 ;;
    *) erro "opcao desconhecida: $1"; uso >&2; exit 2 ;;
  esac
done

# Validacao antes de qualquer aritmetica: `(( 08 ))` e erro de base octal no bash, por isso
# o regex vem primeiro e o valor e lido em base 10 (`10#`). Zero a esquerda e rejeitado
# (o validador e o node receberiam formas diferentes da mesma porta).
for porta_var in MCP_PORT AGENTE_PORT; do
  valor="${!porta_var}"
  if ! [[ "$valor" =~ ^[0-9]+$ ]]; then
    erro "$porta_var invalida: '$valor' (esperado um numero entre 1 e 65535)"; exit 2
  fi
  if (( ${#valor} > 5 || 10#$valor < 1 || 10#$valor > 65535 )); then
    erro "$porta_var invalida: $valor (fora de 1..65535)"; exit 2
  fi
  if [[ "$valor" != "$((10#$valor))" ]]; then
    erro "$porta_var invalida: $valor (sem zeros a esquerda; use $((10#$valor)))"; exit 2
  fi
done
if ! [[ "$PRONTIDAO_TIMEOUT_S" =~ ^[1-9][0-9]{0,3}$ ]]; then
  erro "PRONTIDAO_TIMEOUT_S invalido: '$PRONTIDAO_TIMEOUT_S' (esperado segundos, 1..9999)"; exit 2
fi
if [[ "$MCP_PORT" == "$AGENTE_PORT" ]]; then
  erro "MCP_PORT e AGENTE_PORT nao podem ser iguais"; exit 2
fi

for cmd in node python3 curl; do
  command -v "$cmd" >/dev/null 2>&1 || { erro "comando obrigatorio ausente: $cmd"; exit 2; }
done

cd "$RAIZ"

# --- segredo: do ambiente (validado) ou gerado em memoria; nunca impresso ---
if [[ -n "${REQUEST_STATE_SECRET:-}" ]]; then
  segredo="$REQUEST_STATE_SECRET"
  if ! [[ "$segredo" =~ ^[0-9a-fA-F]+$ ]] || (( ${#segredo} < 64 || ${#segredo} % 2 != 0 )); then
    erro "REQUEST_STATE_SECRET invalido: esperado hex com numero par de digitos e pelo menos 64 digitos"
    exit 2
  fi
  info "usando REQUEST_STATE_SECRET do ambiente"
else
  segredo="$(python3 -c "import secrets; print(secrets.token_hex(32))")"
  info "REQUEST_STATE_SECRET gerado em memoria para esta execucao"
fi
unset REQUEST_STATE_SECRET

# --- build ---
if (( fazer_build )); then
  info "npm run build"
  npm run build >/dev/null
fi
for arquivo in servidor-mcp/dist/main.js agente/dist/main.js; do
  [[ -f "$arquivo" ]] || { erro "$arquivo ausente; rode npm run build (ou omita --sem-build)"; exit 2; }
done

# --- portas livres (depois do build, logo antes de subir: o build pode levar segundos) ---
# Checagem so para uma mensagem clara; a garantia real e a prontidao abaixo, que espera a
# linha "ouvindo" do PROPRIO processo (se outro tomar a porta antes, ele sai com EADDRINUSE).
# Sonda IPv4 e IPv6 de loopback (um listener so em ::1 escaparia da sonda em 127.0.0.1).
porta_ocupada() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null || (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null
}
for porta in "$MCP_PORT" "$AGENTE_PORT"; do
  if porta_ocupada "$porta"; then
    erro "porta $porta ocupada; encerre o processo (ex.: ss -ltnp | grep :$porta) ou use MCP_PORT/AGENTE_PORT"
    exit 2
  fi
done

# --- logs ---
if [[ -z "$dir_logs" ]]; then
  dir_logs="$(mktemp -d "${TMPDIR:-/tmp}/validar.XXXXXX")"
else
  mkdir -p "$dir_logs"
fi
dir_logs="$(cd "$dir_logs" && pwd)"
log_mcp="$dir_logs/servidor-mcp.stderr.log"
log_agente="$dir_logs/agente.stderr.log"
saida_validador="$dir_logs/validador.out"
: >"$log_mcp"
: >"$log_agente"

# --- processos e limpeza garantida ---
pid_mcp=""
pid_agente=""
encerrar() {
  local pid
  for pid in "$pid_agente" "$pid_mcp"; do
    [[ -n "$pid" ]] && kill -TERM "$pid" 2>/dev/null || true
  done
  local i
  for i in $(seq 1 50); do
    local vivos=0
    for pid in "$pid_agente" "$pid_mcp"; do
      [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && vivos=1
    done
    (( vivos )) || break
    sleep 0.1
  done
  for pid in "$pid_agente" "$pid_mcp"; do
    [[ -n "$pid" ]] && kill -KILL "$pid" 2>/dev/null || true
  done
  for pid in "$pid_agente" "$pid_mcp"; do
    [[ -n "$pid" ]] && wait "$pid" 2>/dev/null || true
  done
  pid_mcp=""
  pid_agente=""
}
ao_sair() {
  local rc=$?
  trap - EXIT INT TERM
  encerrar
  info "logs em $dir_logs"
  exit "$rc"
}
trap ao_sair EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

info "subindo servidor-mcp na porta $MCP_PORT"
# Atribuicao como prefixo do comando (e nao `env VAR=valor node ...`): o bash exporta
# o segredo so para o ambiente deste node, sem passar o valor pelo argv de nenhum
# processo (argv e legivel por qualquer usuario via `ps`; o ambiente, so pelo dono).
REQUEST_STATE_SECRET="$segredo" MCP_PORT="$MCP_PORT" \
  node --enable-source-maps servidor-mcp/dist/main.js \
  >"$dir_logs/servidor-mcp.stdout.log" 2>"$log_mcp" &
pid_mcp=$!

esperar() {
  # esperar <descricao> <pid> <comando...>
  local descricao="$1" pid="$2"
  shift 2
  local limite=$((SECONDS + PRONTIDAO_TIMEOUT_S))
  until "$@"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      erro "$descricao terminou antes de ficar pronto"
      return 1
    fi
    if (( SECONDS >= limite )); then
      erro "$descricao nao ficou pronto em ${PRONTIDAO_TIMEOUT_S}s"
      return 1
    fi
    sleep 0.2
  done
}
mcp_ouvindo() {
  grep -q -s -F "[servidor-mcp] ouvindo em http://localhost:$MCP_PORT/" "$log_mcp"
}
agente_ouvindo() {
  grep -q -s -F "[agente] agente.ouvindo a2a=http://localhost:$AGENTE_PORT/" "$log_agente"
}
card_ok() {
  [[ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$AGENTE_PORT/.well-known/agent-card.json")" == "200" ]]
}
descoberta_ok() {
  grep -q 'mcp.descoberta.ok' "$log_agente"
}
agente_pronto() {
  agente_ouvindo && card_ok && descoberta_ok
}

if ! esperar "servidor-mcp" "$pid_mcp" mcp_ouvindo; then
  cat "$log_mcp" >&2
  exit 1
fi

info "subindo agente na porta $AGENTE_PORT (MCP_URL=http://localhost:$MCP_PORT/mcp)"
env -u REQUEST_STATE_SECRET AGENTE_PORT="$AGENTE_PORT" MCP_URL="http://localhost:$MCP_PORT/mcp" \
  node --enable-source-maps agente/dist/main.js \
  >"$dir_logs/agente.stdout.log" 2>"$log_agente" &
pid_agente=$!

if ! esperar "agente (log ouvindo + card 200 + descoberta MCP)" "$pid_agente" agente_pronto; then
  cat "$log_agente" >&2
  exit 1
fi
info "processos prontos; rodando o validador"
echo

# --- validador ---
set +e
python3 -u validador/validar.py \
  --agente "http://localhost:$AGENTE_PORT" \
  --mcp "http://localhost:$MCP_PORT" | tee "$saida_validador"
rc_validador=${PIPESTATUS[0]}
set -e

# Encerra os processos antes de ler os logs (stderr completo e fechado).
encerrar

# --- evidencias do stderr do servidor MCP ---
echo
echo "=== evidencias (stderr do servidor MCP: $log_mcp) ==="

linha_list="$(grep -n 'method=tools/list' "$log_mcp" | head -n 1 || true)"
linha_call="$(grep -n 'method=tools/call' "$log_mcp" | head -n 1 || true)"
echo "primeiro tools/list: ${linha_list:-<nenhum>}"
echo "primeiro tools/call: ${linha_call:-<nenhum>}"
rc_evidencia=0
if [[ -n "$linha_list" && -n "$linha_call" ]] && (( ${linha_list%%:*} < ${linha_call%%:*} )); then
  echo "ok: tools/list (linha ${linha_list%%:*}) antes do primeiro tools/call (linha ${linha_call%%:*})"
else
  echo "FALHA: nao ha tools/list antes do primeiro tools/call"
  rc_evidencia=1
fi

trace_id="$(sed -n 's/^trace-id desta execucao: \([0-9a-f]\{32\}\)$/\1/p' "$saida_validador" | head -n 1)"
echo
if [[ -n "$trace_id" ]]; then
  echo "linhas com o trace-id $trace_id:"
  grep -n -F -- "$trace_id" "$log_mcp" || { echo "FALHA: trace-id ausente no stderr do MCP"; rc_evidencia=1; }
else
  echo "FALHA: trace-id nao encontrado na saida do validador"
  rc_evidencia=1
fi

# Par de tools/call de reservar_sala de uma reserva pausada/retomada: entre as linhas
# com o trace-id do validador, duas chamadas reservar_sala seguidas (o agente le
# politica://uso antes de cada pedido novo, mas nao antes do retry) com ids distintos.
echo
if [[ -n "$trace_id" ]]; then
  par="$(grep -n -F -- "$trace_id" "$log_mcp" | awk '
    function id_de(l,   m) { return match(l, / id=[^ ]+/) ? substr(l, RSTART + 4, RLENGTH - 4) : "" }
    {
      chamada = ($0 ~ /method=tools\/call/ && $0 ~ /name=reservar_sala/)
      if (chamada && anterior != "" && id_de($0) != id_de(anterior)) { print anterior; print $0; exit }
      anterior = chamada ? $0 : ""
    }')"
  if [[ -n "$par" ]]; then
    echo "par reservar_sala de uma reserva pausada e retomada (ids diferentes):"
    printf '%s\n' "$par"
  else
    echo "par reservar_sala pausa/retomada nao identificado automaticamente; confira as linhas acima"
  fi
fi

# --- o segredo nao pode vazar nos logs ---
echo
vazou=0
for arquivo in "$log_mcp" "$log_agente" "$dir_logs/servidor-mcp.stdout.log" "$dir_logs/agente.stdout.log"; do
  # Padrao passado via stdin (printf e builtin): o segredo nao aparece em argv.
  if grep -q -i -F -f <(printf '%s\n' "$segredo") "$arquivo"; then
    erro "o valor de REQUEST_STATE_SECRET aparece em $(basename "$arquivo")"
    vazou=1
  fi
done
unset segredo
if (( vazou )); then
  exit 3
fi
echo "ok: o segredo nao aparece em nenhum log"

if (( rc_validador == 0 && rc_evidencia != 0 )); then
  erro "validador passou, mas a evidencia no stderr do MCP esta incompleta"
  exit 4
fi
exit "$rc_validador"
