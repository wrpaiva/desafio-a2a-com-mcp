#!/usr/bin/env bash
# Dirige um servidor POC com curl usando os corpos de exemplos/wire/08 e 10 (ids ajustados).
# Uso: ./drive.sh http://127.0.0.1:7390 [saida-dir]
set -u
BASE=${1:-http://127.0.0.1:7390}
OUT=${2:-out}
mkdir -p "$OUT"
WIRE=../../exemplos/wire
TP='00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'

post() { # nome corpo
  curl -s -o "$OUT/$1.json" -w '%{http_code}' -X POST "$BASE/a2a" -H 'Content-Type: application/json' -H "traceparent: $TP" -d "$2" > "$OUT/$1.http"
  echo "== $1 (HTTP $(cat "$OUT/$1.http"))"; jq -c . "$OUT/$1.json" 2>/dev/null || cat "$OUT/$1.json"; echo
}
send() { # nome id texto [taskId]
  local msg
  if [ -n "${4:-}" ]; then
    msg=$(jq -c --arg t "$3" --arg tid "$4" --arg mid "msg-$2-$RANDOM" '.request.body.params.message | .messageId=$mid | .parts=[{text:$t}] | .taskId=$tid' "$WIRE/10-a2a-send-message-continuacao.json")
  else
    msg=$(jq -c --arg t "$3" --arg mid "msg-$2-$RANDOM" '.request.body.params.message | .messageId=$mid | .parts=[{text:$t}]' "$WIRE/08-a2a-send-message.json")
  fi
  post "$1" "{\"jsonrpc\":\"2.0\",\"id\":\"$2\",\"method\":\"SendMessage\",\"params\":{\"message\":$msg}}"
}
tid() { jq -r '(.result.task // .result).id' "$OUT/$1.json"; }

curl -s "$BASE/.well-known/agent-card.json" > "$OUT/card.json"
echo "== card"; jq -c . "$OUT/card.json"; echo

# 1) corpo de 08 literalmente (id 1)
post send08 "$(jq -c '.request.body' "$WIRE/08-a2a-send-message.json")"
T1=$(tid send08)
# 2) GetTask (corpo de 09 com id ajustado)
post get09 "$(jq -c --arg id "$T1" '.request.body | .params.id=$id' "$WIRE/09-a2a-get-task-input-required.json")"
# 3) escolha invalida mantem INPUT_REQUIRED
send invalida a1 'escolha=sala-aquario' "$T1"
# 4) corpo de 10 com taskId ajustado
post cont10 "$(jq -c --arg id "$T1" '.request.body | .params.message.taskId=$id' "$WIRE/10-a2a-send-message-continuacao.json")"
# 5) continuacao em Task terminal -> erro
send terminal a2 'escolha=sala-fusca' "$T1"
# 6) recusa -> CANCELED
send pedido2 a3 'reservar sala=sala-garagem inicio=2026-11-03T14:30:00-03:00 fim=2026-11-03T15:30:00-03:00 responsavel=Biff'
T2=$(tid pedido2)
send recusa a4 'escolha=recusar' "$T2"
# 7) sala livre -> COMPLETED direto; sala inexistente -> FAILED
send livre a5 'reservar sala=sala-porao inicio=2026-11-03T09:00:00-03:00 fim=2026-11-03T10:00:00-03:00 responsavel=Doc'
send falha a6 'reservar sala=sala-delorean inicio=2026-11-03T09:00:00-03:00 fim=2026-11-03T10:00:00-03:00 responsavel=Doc'
# 8) taskId inexistente
send naoexiste a7 'escolha=sala-fusca' 'task-nao-existe'
# 9) vazamento do requestState fake em qualquer resposta A2A
if grep -l 'rs-SEGREDO' "$OUT"/*.json; then echo "VAZOU requestState"; else echo "requestState nao vazou em nenhuma resposta"; fi
