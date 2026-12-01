#!/usr/bin/env bash
# Roda todos os cenarios da POC contra processos novos do servidor.
# O segredo so existe no ambiente deste shell; nunca e gravado em arquivo.
set -euo pipefail
cd "$(dirname "$0")"
: "${REQUEST_STATE_SECRET:=$(python3 -c "import secrets; print(secrets.token_hex(32))")}"
export REQUEST_STATE_SECRET
LOGDIR="${LOGDIR:-$(mktemp -d)}"
ESTADO="$LOGDIR/input-required.json"

subir() { node server.mjs 2>>"$LOGDIR/server.err" & PID=$!; for _ in $(seq 50); do curl -s -o /dev/null http://127.0.0.1:7301/ && break; sleep 0.1; done; }
descer() { kill "$PID"; wait "$PID" 2>/dev/null || true; }

subir
echo "########## SDK client (accept)";  node client.mjs accept
echo "########## SDK client (decline)"; node client.mjs decline
for c in toolsList meta semElicitation headers adulterado argsAdulterados foraDoEnum recusa desconhecidos outroMetodo; do node raw.mjs "$c"; done
node raw.mjs restart1 "$ESTADO"
descer
echo "########## servidor reiniciado (pid antigo $PID)"
subir
node raw.mjs restart2 "$ESTADO"
descer
echo "########## servidor com TTL de 2s (so para provar expiracao)"
REQUEST_STATE_TTL_SECONDS=2 subir
node raw.mjs expirado
descer
echo "########## stderr do servidor"; cat "$LOGDIR/server.err"
