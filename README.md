# A Ponte: agente A2A com MCP por dentro

Entrega do desafio "A Ponte" (MBA Engenharia de Software com IA, curso de MCP e A2A). São dois processos Node.js/TypeScript separados:

- `servidor-mcp/`: servidor MCP em Streamable HTTP, na porta `7301` e no caminho `/mcp`. Usa o SDK oficial `@modelcontextprotocol/server` 2.4.0, alinhado à revisão `2026-07-28`. Expõe as tools `listar_salas`, `consultar_disponibilidade` e `reservar_sala` (esta com MRTR) e o resource `politica://uso`.
- `agente/`: agente A2A v1.0 com binding JSON-RPC, na porta `7300`. O endpoint fica em `/a2a` e o card em `/.well-known/agent-card.json`. Por dentro, ele é host MCP e usa `@modelcontextprotocol/client` 2.4.0 sobre HTTP real.

O agente não usa LLM. Ele interpreta um pedido em formato fixo e decide por regra.

## Como rodar

### Pré-requisitos

- Node.js 20.3 ou superior, com npm, para instalar, compilar e rodar a entrega (`npm ci`, `npm run build`, `npm run start:*` e o validador). O mínimo é 20.3 porque o agente usa `AbortSignal.any` (`engines` declara `>=20.3`). A CI roda esse caminho em Node 20, 22 e 24 (job `runtime-node` e job `validador`), e ele também foi executado localmente com Node 20.20.2, 22.23.5 e 25.9.0 (npm 11.12.1).
- Para as suítes de teste e o lint (`npm test`, `npm run test:e2e`, `npm run lint`), use preferencialmente Node 24 ou superior, que é a versão em que a CI as roda (localmente, elas também passaram em Node 20.20.2). As ferramentas de teste e lint declaram suporte a Node 20.19 ou superior na linha 20 (`engines` de Vite 8: `^20.19.0 || >=22.12.0`; ESLint 10: `^20.19.0 || ^22.13.0 || >=24`). Num Node 20 entre 20.3 e 20.18, o `npm ci` só emite avisos `EBADENGINE` dessas devDependencies (o npm não usa `engine-strict` por padrão), a instalação segue normalmente e o build e a execução da entrega não dependem delas.
- Python 3.10 ou superior, só para o validador. Testado com 3.12.
- `curl` e `bash`, para os exemplos manuais e para `scripts/validar.sh` (que usa `/dev/tcp`). Testado em Linux; no macOS deve funcionar igual, e no Windows use WSL.

### Instalação e build (a partir de um clone limpo)

```bash
git clone https://github.com/wrpaiva/desafio-a2a-com-mcp.git
cd desafio-a2a-com-mcp
npm ci
npm run build
```

### Segredo do `requestState`

O servidor MCP precisa de `REQUEST_STATE_SECRET`, uma chave hexadecimal com pelo menos 32 bytes (64 dígitos hex). Sem ela, ou com um valor inválido, o processo não sobe e termina com código 1. Gere e exporte a chave no terminal em que o servidor MCP vai rodar:

```bash
export REQUEST_STATE_SECRET=$(python3 -c "import secrets; print(secrets.token_hex(32))")
```

Nunca versione esse valor. Exportar a variável no terminal é o caminho principal: os scripts `start:*` não carregam nenhum arquivo `.env` (a opção `--env-file-if-exists` do Node só existe a partir do 22.9, e a entrega roda a partir do Node 20.3). Se preferir um arquivo, copie `.env.example` para `.env` (ignorado pelo git), preencha `REQUEST_STATE_SECRET` e carregue-o no shell (bash) antes de `npm run start:*`:

```bash
set -a; . ./.env; set +a
```

Para que um retry funcione depois de reiniciar o servidor MCP, use o mesmo valor de segredo.

### Subir os processos (um terminal para cada)

```bash
# terminal 1: servidor MCP (o stderr, com o log dos requests, fica visivel aqui)
export REQUEST_STATE_SECRET=$(python3 -c "import secrets; print(secrets.token_hex(32))")
npm run start:mcp

# terminal 2: agente A2A (nao precisa do segredo)
npm run start:agente
```

O agente conecta no MCP e faz `tools/list` no boot. A ordem de subida não importa: se o MCP ainda não estiver no ar, o agente tenta de novo com backoff. O log `mcp.descoberta.ok` no stderr do agente indica que ele está pronto.

### Rodar o validador

```bash
# terminal 3
python3 validador/validar.py --agente http://localhost:7300 --mcp http://localhost:7301
# ou, equivalente:
npm run validar
```

O validador precisa de processos **recém-iniciados**. As reservas criadas numa execução mudam o resultado da seguinte, então reinicie os dois processos (Ctrl+C e `npm run start:*` de novo) antes de cada nova execução.

Alternativa em um comando: `npm run validar:local` (`scripts/validar.sh`). O script:

1. roda o build;
2. confere se as portas estão livres (e se `MCP_PORT`/`AGENTE_PORT` são números de 1 a 65535, sem zeros à esquerda);
3. sobe os dois processos do zero, com um segredo gerado só em memória se `REQUEST_STATE_SECRET` não estiver definido, e espera a linha "ouvindo" que cada processo escreve no próprio stderr (se um deles terminar antes, por exemplo com `EADDRINUSE`, o script falha na hora e mostra o log);
4. roda o validador;
5. imprime as evidências do stderr do MCP: `tools/list` antes do primeiro `tools/call`, as linhas com o trace-id e o par de `tools/call` da pausa e da retomada com ids diferentes;
6. confere que o segredo não aparece em nenhum log;
7. encerra os processos e sai com o código do validador.

### Variáveis de ambiente

| Variável | Processo | Padrão | Uso |
|---|---|---|---|
| `REQUEST_STATE_SECRET` | servidor-mcp | (obrigatória) | Chave HMAC do `requestState`, em hex, com no mínimo 32 bytes |
| `MCP_PORT` | servidor-mcp | `7301` | Porta do servidor MCP (endpoint `/mcp`) |
| `AGENTE_PORT` | agente | `7300` | Porta do agente (`/a2a` e `/.well-known/agent-card.json`) |
| `MCP_URL` | agente | `http://localhost:7301/mcp` | Endpoint MCP que o agente chama. Ajuste junto com `MCP_PORT` |
| `AGENTE_URL_PUBLICA` | agente | `http://localhost:<AGENTE_PORT>/a2a` | URL anunciada no Agent Card (`supportedInterfaces[].url`) |

### Fluxo manual do avaliador (comandos testados)

Rode com os dois processos recém-iniciados, a partir da raiz do repositório, **num único shell bash**. Se o validador (passo 4) acabou de rodar, reinicie os dois processos antes do passo 7: o validador reserva a `sala-fusca` e a `sala-mirante` em 03/11 das 14h às 15h, e com elas ocupadas o passo 7 termina em `FAILED` com `Sem alternativas disponiveis no intervalo` em vez de pausar. O bloco dos passos 11 a 13 reutiliza a variável `$T` criada no primeiro bloco e usa um array bash (`H=(...)`).

```bash
# passo 3: Agent Card
curl -s http://localhost:7300/.well-known/agent-card.json

# passo 7: SendMessage com o corpo de exemplos/wire/08 (sala-garagem, 14h-15h de 03/11/2026)
T=$(mktemp -d)
python3 -c "import json; print(json.dumps(json.load(open('exemplos/wire/08-a2a-send-message.json'))['request']['body']))" > $T/08.json
R=$(curl -s http://localhost:7300/a2a -H 'Content-Type: application/json' \
  -H 'traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' -d @$T/08.json); echo "$R"
# -> "state":"TASK_STATE_INPUT_REQUIRED" ... "text":"alternativas: sala-fusca, sala-mirante"
TASK=$(echo "$R" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['task']['id'])")

# passo 8: continuacao na mesma Task e GetTask
curl -s http://localhost:7300/a2a -H 'Content-Type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"SendMessage\",\"params\":{\"message\":{\"messageId\":\"msg-2\",\"role\":\"ROLE_USER\",\"parts\":[{\"text\":\"escolha=sala-mirante\"}],\"taskId\":\"$TASK\"}}}"
curl -s http://localhost:7300/a2a -H 'Content-Type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"GetTask\",\"params\":{\"id\":\"$TASK\"}}"
# -> TASK_STATE_COMPLETED, artifact "reserva" com "sala":"sala-mirante" e "politica":"2026-11-01"

# passo 9: repete o passo 7 (mesmo corpo, Task nova) e recusa
R=$(curl -s http://localhost:7300/a2a -H 'Content-Type: application/json' \
  -H 'traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' -d @$T/08.json); echo "$R"
# -> "state":"TASK_STATE_INPUT_REQUIRED" ... "text":"alternativas: sala-fusca" (a sala-mirante ja foi reservada no passo 8)
TASK2=$(echo "$R" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['task']['id'])")
curl -s http://localhost:7300/a2a -H 'Content-Type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"SendMessage\",\"params\":{\"message\":{\"messageId\":\"msg-9\",\"role\":\"ROLE_USER\",\"parts\":[{\"text\":\"escolha=recusar\"}],\"taskId\":\"$TASK2\"}}}"
# -> "state":"TASK_STATE_CANCELED"

# passo 10: SendMessage com sala=sala-inexistente (corpo de exemplos/wire/08 com a sala trocada)
python3 -c "import json; b=json.load(open('exemplos/wire/08-a2a-send-message.json'))['request']['body']; m=b['params']['message']; m['messageId']='msg-10'; m['parts'][0]['text']=m['parts'][0]['text'].replace('sala=sala-garagem','sala=sala-inexistente'); print(json.dumps(b))" > $T/10.json
curl -s http://localhost:7300/a2a -H 'Content-Type: application/json' -d @$T/10.json
# -> "state":"TASK_STATE_FAILED" ... "text":"Sala inexistente: sala-inexistente" (em status.message e no history)
```

No passo 9, a lista tem só `sala-fusca`, e isso é o esperado: o passo 8 reservou a `sala-mirante` no mesmo intervalo, então ela deixou de ser alternativa. Se o passo 9 for rodado com processos recém-iniciados (sem o passo 8), a lista volta a ser `sala-fusca, sala-mirante`.

Saída real do passo 7 numa execução com processos novos:

```json
{"jsonrpc":"2.0","id":1,"result":{"task":{"id":"task-7897bc3fcfb8","contextId":"ctx-234d7490a4fe","status":{"state":"TASK_STATE_INPUT_REQUIRED","message":{"messageId":"msg-0a005f069814","role":"ROLE_AGENT","parts":[{"text":"alternativas: sala-fusca, sala-mirante"}],"taskId":"task-7897bc3fcfb8","contextId":"ctx-234d7490a4fe"}},"history":[{"messageId":"msg-6ae2ad6802e5","role":"ROLE_USER","parts":[{"text":"reservar sala=sala-garagem inicio=2026-11-03T14:00:00-03:00 fim=2026-11-03T15:00:00-03:00 responsavel=Marty"}]},{"messageId":"msg-0a005f069814","role":"ROLE_AGENT","parts":[{"text":"alternativas: sala-fusca, sala-mirante"}],"taskId":"task-7897bc3fcfb8","contextId":"ctx-234d7490a4fe"}],"artifacts":[]}}}
```

No stderr do servidor MCP, esse fluxo aparece assim: todos os requests da Task têm o mesmo trace-id e um span-id novo, e o retry usa um id diferente (`2` e depois `3`):

```
[mcp] method=resources/read id=1 name=politica://uso traceparent=00-4bf92f3577b34da6a3ce929d0e0e4736-878af7895a1c88e2-01
[mcp] method=tools/call id=2 name=reservar_sala traceparent=00-4bf92f3577b34da6a3ce929d0e0e4736-19ff67388d74f2f6-01
[mcp] method=tools/call id=3 name=reservar_sala traceparent=00-4bf92f3577b34da6a3ce929d0e0e4736-8eaba5affdca0706-01
```

Para os passos 5 e 6 (conferir o stderr do MCP), o caminho mais simples é `npm run validar:local`, que imprime essas evidências no final (`tools/list` antes do primeiro `tools/call`, as linhas com o trace-id e o par de `tools/call` com ids diferentes; ver "Saída do validador"). Para conferir à mão, suba o MCP no terminal 1 gravando também o stderr num arquivo (o stderr continua visível no terminal; `*.log` é ignorado pelo git) e, depois do validador e dos passos acima, procure no arquivo. O `tee -a` acrescenta ao arquivo em vez de truncá-lo, então o log acumula as subidas do fluxo (o restart depois do validador, antes do passo 7, e o do passo 12). Apague o arquivo antes da primeira subida para começar limpo; assim, os primeiros `tools/list` e `tools/call` do arquivo são os da execução do validador.

```bash
# terminal 1, no lugar de `npm run start:mcp` (antes da primeira subida: rm -f mcp-stderr.log)
npm run start:mcp 2> >(tee -a mcp-stderr.log >&2)

# passo 5: o primeiro tools/list vem antes do primeiro tools/call; e as linhas com o trace-id impresso pelo validador
grep -n -m1 'method=tools/list' mcp-stderr.log; grep -n -m1 'method=tools/call' mcp-stderr.log
grep -n '<trace-id da primeira linha do validador>' mcp-stderr.log
# passo 6: os pares de reservar_sala dos passos 7/8 e 9 (mesmo trace-id; em cada par, o id do retry e diferente do inicial)
# os curls diretos dos passos 11-13 (wires 03/04/06) usam o mesmo trace-id, ids numericos (3, 4, 6) e o span-id
# 00f067aa0ba902b7 do header; o agente sempre manda um span-id novo (filhoDe), entao o grep -v deixa so o agente
grep -n 'name=reservar_sala traceparent=00-4bf92f3577b34da6a3ce929d0e0e4736-' mcp-stderr.log | grep -v -- '-00f067aa0ba902b7-01'
```

Os passos 11 a 13 vão direto ao servidor MCP. Como o passo 8 já reservou a `sala-mirante`, o `input_required` do passo 11 oferece só `sala-fusca` (o `enum` tem uma entrada), o que é o comportamento esperado.

```bash
H=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
   -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: tools/call' -H 'Mcp-Name: reservar_sala')
python3 -c "import json; print(json.dumps(json.load(open('exemplos/wire/03-tools-call-conflito-input-required.json'))['request']['body']))" > $T/03.json
curl -s http://localhost:7301/mcp "${H[@]}" -d @$T/03.json > $T/03.out   # input_required + requestState
# monta o retry (corpo de exemplos/wire/04 com a chave e o requestState recebidos) e uma copia com 1 caractere do meio trocado
python3 - $T <<'EOF'
import json, sys
d = sys.argv[1]
r = json.load(open(d + '/03.out'))['result']
req = json.load(open('exemplos/wire/04-tools-call-retry.json'))['request']['body']
req['params']['inputResponses'] = {next(iter(r['inputRequests'])): {'action': 'accept', 'content': {'sala': 'sala-fusca'}}}
req['params']['requestState'] = r['requestState']
json.dump(req, open(d + '/retry.json', 'w'))
s = r['requestState']
req['params']['requestState'] = s[:10] + ('A' if s[10] != 'A' else 'B') + s[11:]
json.dump(req, open(d + '/retry-adulterado.json', 'w'))
EOF
curl -s -w ' HTTP %{http_code}\n' http://localhost:7301/mcp "${H[@]}" -d @$T/retry-adulterado.json
# passo 11 -> {"jsonrpc":"2.0","id":4,"error":{"code":-32602,"message":"Invalid or expired requestState","data":{"reason":"invalid_request_state"}}} HTTP 200

# passo 12: Ctrl+C no terminal 1, `npm run start:mcp` de novo (mesmo segredo exportado; se estiver gravando o log, com o mesmo `tee -a`), e entao:
curl -s -w ' HTTP %{http_code}\n' http://localhost:7301/mcp "${H[@]}" -d @$T/retry.json
# -> "resultType":"complete", "reservado":true, "sala":"sala-fusca"

# passo 13: mesmo conflito sem declarar elicitation (corpo de exemplos/wire/06)
python3 -c "import json; print(json.dumps(json.load(open('exemplos/wire/06-erro-32021-sem-elicitation.json'))['request']['body']))" > $T/06.json
curl -s -w ' HTTP %{http_code}\n' http://localhost:7301/mcp "${H[@]}" -d @$T/06.json
# -> {"jsonrpc":"2.0","id":6,"error":{"code":-32021,...,"data":{"requiredCapabilities":{"elicitation":{"form":{}}}}}} HTTP 400
```

O passo 13 só chega ao `-32021` enquanto ainda existe alguma alternativa livre. Na sequência acima, o restart do passo 12 apaga as reservas em memória, inclusive a `sala-mirante` do passo 8. Se o retry do passo 12 foi feito sem reiniciar o servidor MCP, `sala-fusca` e `sala-mirante` ficam ocupadas e o servidor responde corretamente `isError` com `Sem alternativas disponiveis no intervalo`, já que nesse caso não há elicitation. Nessa situação, reinicie o servidor MCP antes do passo 13.

### Testes e qualidade

```bash
npm test            # unitarios (servidor-mcp + agente)
npm run test:e2e    # build + e2e: sobe os dois dist/ reais em portas efemeras
npm run typecheck   # tsc em src + test + e2e
npm run lint        # eslint (type-aware)
```

## Onde a ponte acontece

**Ida (MCP para A2A).** Quando `reservar_sala` encontra conflito com alternativas, o handler em `servidor-mcp/src/tools/reservar-sala.ts` (`registrarReservarSala`, l. 52–55) chama `pedirEscolha`. Essa função fica em `servidor-mcp/src/tools/conflito-reserva.ts` (l. 58) e delega para `pedirDeNovo` (l. 76). Nenhuma das duas chama o cliente de volta: elas *terminam* a resposta com `inputRequired({ inputRequests: { escolha_de_sala: inputRequired.elicit(...) }, requestState })`. A elicitation fica em form mode, com `sala` em `enum`, e o `requestState` sai de `codec.mint(...)` (l. 99), selado com o pedido original, as alternativas e o prazo da pausa.

No agente, `agente/src/mcp/mapeamento.ts` (`mapearInputRequired`, l. 97) lê o resultado cru. Em seguida, `aplicarResultado`, em `agente/src/bridge/comum.ts` (l. 104), guarda o estado pausado e transforma `resultType: "input_required"` em `TASK_STATE_INPUT_REQUIRED` com a mensagem `alternativas: <ids>`. O ponto está marcado com `// A PONTE (ida)` (l. 128–129). O estado pausado é `{toolName, argumentos, chave, requestState, alternativas}` e fica no campo interno `pendente` do registro da Task (`agente/src/task/registro.ts`, interface `Pendente` l. 20, campo l. 42). Ele nunca entra no DTO público, que `paraDto` (l. 156) monta por whitelist explícita.

**Volta (A2A para MCP).** Um `SendMessage` com o mesmo `taskId` e `escolha=<id>` chega a `continuarTarefa`, em `agente/src/bridge/continuacao.ts` (l. 69). A função toma o `pendente` e chama `retomarTool`, num ponto marcado com `// A PONTE (volta)` (l. 98–106). `retomarTool` fica em `agente/src/mcp/cliente.ts` (l. 229) e reenvia o mesmo `tools/call` com:

- um id JSON-RPC novo, que o `client.request` do SDK gera a cada chamada;
- os argumentos originais;
- `inputResponses` na mesma chave, com `accept` + `content.sala`, ou `decline` para `escolha=recusar`;
- o `requestState` ecoado byte a byte, sem decodificar.

No servidor, o SDK verifica o estado antes do handler (`McpServer({ requestState: { verify } })`, em `servidor-mcp/src/server.ts`, l. 39). Depois, `retomar`, em `reservar-sala.ts` (l. 63), usa só o payload verificado (`lerEstadoSelado` e `lerEscolha`, em `conflito-reserva.ts`, l. 110 e l. 121) e conclui a reserva com os valores selados. O arquivo `agente/src/bridge/index.ts` tem um cabeçalho com esse mapa.

```mermaid
sequenceDiagram
    participant C as Cliente A2A
    participant A as agente :7300
    participant M as servidor-mcp :7301
    C->>A: SendMessage "reservar sala=sala-garagem ..." (traceparent)
    A->>M: resources/read politica://uso (id 1)
    A->>M: tools/call reservar_sala (id 2)
    M-->>A: resultType input_required, inputRequests{escolha_de_sala}, requestState (HMAC)
    Note over A: aplicarResultado: guarda pendente na Task,<br/>TASK_STATE_INPUT_REQUIRED
    A-->>C: Task INPUT_REQUIRED "alternativas: sala-fusca, sala-mirante"
    C->>A: SendMessage taskId, "escolha=sala-mirante"
    Note over A: continuarTarefa -> retomarTool
    A->>M: tools/call reservar_sala (id 3), inputResponses{escolha_de_sala: accept}, requestState ecoado
    Note over M: SDK verifica HMAC/TTL/metodo; retomar usa os valores selados
    M-->>A: resultType complete, reservado true
    A-->>C: Task COMPLETED + artifact "reserva" (com politica)
```

## Decisões técnicas

### Proteção e validade do `requestState`

- **Utilitário oficial do SDK.** O `requestState` é criado com `createRequestStateCodec` de `@modelcontextprotocol/server`, que usa HMAC-SHA256, em `servidor-mcp/src/protocol/request-state.ts` (`criarCodecRequestState`, l. 60). O estado é **assinado, não cifrado**: o conteúdo é legível, mas qualquer alteração é detectada, como o enunciado permite. O codec está ligado ao método (`bind: ctx => ctx.mcpReq.method`), então um estado criado em `tools/call` não vale em outro método. O payload também é validado contra o schema da tool (`lerEstadoSelado`), e um estado assinado de outro formato vira `-32602`.
- **Validade.** O TTL é de **15 minutos (900 s)**, e o código recusa configurar qualquer valor fora da faixa de 300 a 1800 s exigida pelo desafio. Além do `exp` do SDK, o envelope leva uma expiração própria coberta pelo HMAC, que permite testar a expiração com relógio injetado. O TTL conta do **primeiro** conflito da pausa: estados reemitidos na mesma pausa não ganham mais 15 minutos (ver "Argumentos do retry" e o trade-off abaixo).
- **Chave.** A chave vem de `REQUEST_STATE_SECRET`, em hex com pelo menos 32 bytes, e é validada no boot (`servidor-mcp/src/config.ts`, `lerSegredo`). Se faltar, se não for hex ou se for curta, o processo termina com código 1 e uma mensagem que não ecoa o valor. A chave fica numa propriedade não enumerável da config, então `console.log` e `JSON.stringify` não a expõem. Ela nunca é logada, e `scripts/validar.sh` confere isso em todos os logs.
- **Sem estado no servidor.** O servidor não guarda nada entre a pausa e o retry. O payload selado (`{v, tool, chave, pedido, alternativas, prazo}`) tem tudo o que é preciso, então o retry funciona depois de um restart do servidor MCP com o mesmo segredo (passo 12 acima).
- **Argumentos do retry.** Os argumentos reenviados são ignorados e valem os valores selados (`retomar`). A escolha é conferida contra as alternativas seladas. Uma escolha fora delas gera um novo `input_required`, com um estado novo que herda o `prazo` selado no primeiro conflito: `CodecRequestState.mint(payload, ctx, expiraEm)` faz o estado expirar no menor entre `prazo` e agora + TTL, então o prazo da pausa não recomeça. A nova pergunta traz as alternativas **atuais**, recalculadas sem reservar nada (`alternativasPara`).
- **Estado inválido.** Um estado adulterado, expirado ou apresentado em outro método é rejeitado pelo próprio SDK com `-32602`, antes do handler.
- **Codificação canônica.** O decoder do SDK usa `atob`, que ignora os 2 bits de sobra do último caractere do MAC (32 bytes viram 43 caracteres base64url) e aceita `+`, `/`, `=` e espaços. Sem uma checagem extra, trocar o último caractere do token por um "vizinho" passaria pela verificação, e a frase "qualquer alteração é detectada" seria falsa. Por isso o `verify` do codec rejeita como `malformed` (`-32602`) qualquer token que não esteja no formato `v1.<corpo>.<mac>` com os dois segmentos em base64url canônico, ou seja, cuja recodificação não devolve exatamente a mesma string (`servidor-mcp/src/protocol/request-state.ts`, `codificacaoCanonica` l. 52, chamada em `verify` l. 83).
- **Trade-off: o mesmo `requestState` pode ser apresentado mais de uma vez.** Como o servidor é stateless, ele não tem como saber se um estado válido já foi usado. Até expirar, o mesmo `requestState` pode voltar várias vezes, já que nada no protocolo marca um estado como consumido (o próprio validador guarda o estado da verificação 13 e o reapresenta nas verificações 17 e 19), e cada apresentação aceita roda o domínio de novo. Se a sala escolhida já estiver reservada, o domínio responde com um conflito novo. Mas um segundo `accept` com **outra** alternativa ainda livre criaria uma segunda reserva. A mitigação seria um nonce de uso único guardado no servidor, o que contraria a regra de que o servidor não guarda nada entre a pausa e o retry. Do lado do agente, a continuação toma o `pendente` antes do primeiro `await`, então o agente nunca reapresenta o mesmo estado. Para a janela não crescer, a pausa inteira vale no máximo um TTL contado do **primeiro** conflito: o payload selado carrega esse prazo (`prazo`), e todo estado reemitido na mesma pausa (escolha inválida, ou sala escolhida ocupada nesse meio tempo) expira no mesmo instante, em vez de ganhar mais 15 minutos (`CodecRequestState`, em `request-state.ts`). E a nova pergunta depois de uma escolha inválida traz as alternativas **atuais**, recalculadas sem reservar nada (`alternativasPara` do domínio), e não as seladas, que podem ter sido ocupadas por outra Task.

### Onde fica o estado das Tasks

- **Memória do processo do agente.** As Tasks vivem num `Map` em `agente/src/task/store.ts` (`criarStoreTarefas`). Acima de 10.000 Tasks, as Tasks terminais mais antigas são removidas; se não houver terminais, saem as pausadas (`INPUT_REQUIRED`) mais antigas, cujo `requestState` expira de qualquer jeito no máximo 15 minutos depois do primeiro conflito da pausa. Sem isso, pedidos repetidos em conflito criariam Tasks pausadas sem limite. Uma Task em `WORKING` (chamada MCP em andamento) nunca é removida. Para a memória por Task também ser limitada, o servidor A2A recusa com `-32602` (sem guardar nada) uma mensagem com mais de 16 partes, mais de 2.048 caracteres somando os textos ou um `messageId`/`taskId`/`contextId` com mais de 128 caracteres, e o corpo do request vai até 64 KiB (acima disso, HTTP 413). Os comandos do protocolo ficam muito abaixo desses limites; sem eles, mensagens de 1 MB repetidas esgotavam o heap do agente.
- **Registro interno e DTO público.** O registro interno (`RegistroTarefa`) guarda o `pendente` com o `requestState`, o traceparent da Task e a versão da política. Toda resposta A2A é um DTO novo montado por `paraDto` com whitelist explícita (id, contextId, status, history, artifacts), então nenhum campo interno vaza. A verificação 34 do validador confirma isso.
- **Isolamento.** O `pendente` é por Task. Duas Tasks pausadas ao mesmo tempo guardam e ecoam cada uma o seu `requestState`. A continuação toma o `pendente` e passa a Task para `WORKING` antes do primeiro `await`, então uma continuação concorrente da mesma Task é recusada.
- **Reservas.** As reservas ficam em memória no servidor MCP (`ServicoSalas`, singleton do processo, fora da fábrica de `McpServer`). Elas não são persistidas, o que é fora de escopo.

### Outras decisões

- **A2A escrito à mão.** O lado A2A é um handler JSON-RPC 2.0 sobre `node:http` (`agente/src/a2a/servidor.ts`), sem `@a2a-js/sdk` (ver limitação (a) abaixo). Ele atende `SendMessage` e `GetTask` de forma síncrona, com a resposta em `result.task`, como nos wires 08 a 10. A mensagem de pausa vai em `status.message` e no `history`.
- **MCP stateless com respostas JSON.** O servidor usa `createMcpHandler(factory, { legacy: 'reject', responseMode: 'json' })`, com um `McpServer` novo por request e `inputRequired: { legacyShim: false }`, então não existe canal de volta (`servidor-mcp/src/server.ts`). A validação de `_meta`, de headers espelhados (`-32020`), de capability (`-32021`) e de `requestState` é nativa do SDK. A primeira linha do stderr do MCP é um aviso do próprio SDK sobre `responseMode: 'json'`.
- **Cliente MCP sem auto-atendimento.** O agente cria o `Client` com `versionNegotiation` fixo em `2026-07-28`, `capabilities: { elicitation: { form: {} } }` e `inputRequired: { autoFulfill: false }`, então ele enxerga o `input_required` cru (`agente/src/mcp/cliente.ts`, l. 127–131). O SDK monta o `_meta` e os headers `MCP-Protocol-Version`, `Mcp-Method` e `Mcp-Name` a cada request.
- **Descoberta no boot.** `agente/src/a2a/descoberta.ts` conecta e faz `tools/list` sem traceparent antes de atender qualquer Task, com backoff se o MCP ainda não estiver no ar. `chamar` (`cliente.ts`, l. 181) também garante um `tools/list` antes do primeiro `tools/call` e recusa uma tool que não foi anunciada. Não há lista de tools fixa no código. Tasks concorrentes que esperam essa descoberta implícita dividem um único `tools/list`, que leva só o traceparent da Task que o disparou: o traceparent de cada linha de log mostra quem originou aquele request.
- **traceparent.** O header da requisição que abre a Task é guardado nela. Cada request MCP da Task (`resources/read`, `tools/call` e o retry) leva em `_meta.traceparent` o mesmo trace-id com um span-id novo (`filhoDe`). Se o header vier ausente ou inválido, o agente gera um trace por Task. As continuações reusam o trace da Task.
- **Falha de transporte na continuação.** O servidor não é idempotente, e reenviar poderia duplicar uma reserva que talvez já exista; por isso o agente separa o que ele consegue provar do que é ambíguo:
  - **Prova de não envio → pausa restaurada.** A pausa só é restaurada quando há prova de que o retry não chegou ao servidor MCP: a conexão nem foi aberta, ou seja, o erro de rede tem `syscall` igual a `connect` (`ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`) ou `getaddrinfo` (`ENOTFOUND`, `EAI_AGAIN`); o mesmo código com outro `syscall` (por exemplo, `ECONNREFUSED` reportado num socket já aberto) não conta como prova. Num `AggregateError` do happy eyeballs, todas as tentativas precisam provar o não envio (`provaDeNaoEnvio`, em `agente/src/mcp/cliente.ts`, l. 87). Nesse caso, o `pendente` volta intacto, a Task volta a `INPUT_REQUIRED` com a mesma lista, e basta o cliente reenviar a escolha (`continuacao.ts`, l. 110–117).
  - **Recusa antes da execução → mensagem genérica.** Um erro JSON-RPC só prova que nada foi reservado quando o código é um dos que o SDK do servidor emite **antes** de executar o handler da tool: `-32700`, `-32600`, `-32601`, `-32602`, `-32020`, `-32021` e `-32022` (`CODIGOS_PRE_EXECUCAO` e `recusadoAntesDaExecucao`, em `agente/src/mcp/contrato.ts`, l. 96 e l. 105). Nesse caso, como num `requestState` expirado ou adulterado (`-32602`), a Task termina em `FAILED`, mas com a mensagem genérica `Falha ao processar o pedido no servidor MCP` (o detalhe vai só para o log). A exceção é o `-32602` com `Invalid tools/call result`, que o SDK emite *depois* do handler (resultado fora do schema de fio) e que conta como ambíguo.
  - **Ambíguo → `Resultado da reserva desconhecido…`.** Qualquer falha ambígua (timeout, conexão cortada depois do envio, um código de erro de rede sem prova de não envio, resposta HTTP não-OK como um 5xx, resposta malformada, erro JSON-RPC fora do conjunto acima) termina a Task em `FAILED` com exatamente `Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao` (`continuacao.ts`, l. 126–127). Isso inclui qualquer outro código JSON-RPC, como `-32603` (que o SDK também emite depois do handler) ou um código definido pelo servidor (inclusive `-32000`).
  - **Chamada inicial: mesma regra.** A primeira chamada de `reservar_sala` segue a mesma regra: falha ambígua dá `Resultado da reserva desconhecido…`, e recusa antes da execução ou falha comprovadamente sem envio dá a mensagem genérica (`agente/src/bridge/index.ts`, `abrirTarefa`).
  - **Falha antes do envio ou tool não anunciada → mensagem genérica.** Uma tool que não foi anunciada no `tools/list` também dá a mensagem genérica, sem que nada seja enviado, e o mesmo vale para qualquer falha antes do envio do `tools/call` (conexão ou `tools/list` da descoberta implícita, mesmo com erro JSON-RPC como `-32603`): nenhuma reserva foi pedida, então não cabe "resultado desconhecido".
  - **Sem retry automático.** O agente nunca reenvia sozinho.
- **Resultado `complete` inesperado.** Um resultado `complete` com `reservado: true` mas sem os campos da reserva (ou com campos inválidos) indica que a reserva provavelmente foi criada, então a Task termina em `FAILED` com `Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao`, e não com uma mensagem que sugira que nada aconteceu. Num pedido de reserva, um `complete` sem `isError` em que `reservado` não é `true` termina em `FAILED` com `Resposta inesperada do servidor MCP`; numa recusa, só `reservado: false` leva a `CANCELED`, e qualquer outra resposta também dá `Resposta inesperada do servidor MCP` (`aplicarResultado`, em `agente/src/bridge/comum.ts`, l. 104).
- **Limites de entrada das tools.** Os campos de texto das tools têm limites de tamanho no schema zod (`servidor-mcp/src/tools/entrada.ts`), publicados como `minLength`/`maxLength` no `inputSchema`: `sala` de 1 a 64 caracteres, `inicio` e `fim` de 1 a 40, e `responsavel` de 1 a 200. Um valor vazio ou maior que o limite recebe o erro de validação de entrada do próprio SDK (`isError` com `Input validation error: ...`), antes do handler. O motivo é que, sem teto, um `responsavel` enorme ficaria na memória e, num conflito, geraria um `requestState` maior que o limite de corpo HTTP, e o retry nunca concluiria. Consequência aceita: um id de sala com mais de 64 caracteres recebe o erro de schema em vez de `Sala inexistente: <id>`; os ids e horários do enunciado e do validador ficam bem abaixo dos limites, então nenhuma mensagem canônica muda.
- **Chave repetida no pedido.** Como `responsavel` é a última chave e leva o resto da linha, `responsavel=Marty sala=z` viraria o nome "Marty sala=z". O parser (`agente/src/parser/pedido.ts`) rejeita qualquer chave do pedido (`sala=`, `inicio=`, `fim=`, `responsavel=`) precedida de qualquer espaço em branco (inclusive NBSP e outros espaços Unicode) dentro do valor do responsável, e a Task termina em `FAILED` com `Pedido invalido: chave <k> repetida depois de responsavel; ...`. Nomes com espaços (`responsavel=Marty McFly`) ou com `=` continuam aceitos.
- **`contextId` na continuação.** Uma continuação sem `contextId` é aceita e vale o da Task, que é o que o validador envia. Se o `contextId` vier e for diferente do da Task, o agente responde com o erro A2A `-32602` (`contextId nao corresponde ao da Task <id>`), como pede o A2A v1.0; a Task continua pausada e o MCP não é chamado.
- **Código JSON-RPC só de erro de protocolo.** O agente só trata uma falha como erro JSON-RPC (com código) quando ela é um `ProtocolError` do SDK, isto é, uma resposta de erro do servidor. Qualquer outro erro com `code` numérico (por exemplo, um `DOMException` `AbortError`, código 20) é falha de transporte: ambígua, a menos que haja prova de não envio.
- **Frações de segundo.** Frações com dígitos não nulos além do milissegundo são lidas exatamente e arredondadas de forma conservadora: o `inicio` para baixo e o `fim` para cima (`lerInstante(texto, 'baixo' | 'cima')`, em `servidor-mcp/src/domain/tempo.ts`), então o intervalo considerado nunca fica menor que o real. Assim `08:00 → 10:00:00.0005` dá `Duracao acima do limite: a politica permite no maximo 2 horas` e `19:00 → 20:00:00.0004` dá `Fora da janela de uso: a politica permite reservas entre 08:00 e 20:00`, em vez de passar raspando. A mesma regra vale para as reservas existentes na checagem de sobreposição. Zeros extras (`.123000`, `.000000000`) continuam exatos, e os horários são guardados como recebidos.
- **Log sem injeção de campos.** Na linha `[mcp] method=... id=... name=... traceparent=...` (`servidor-mcp/src/protocol/log.ts`), todo valor do cliente vazio ou com espaço, `"`, `=` ou `\` sai como string JSON, com espaços e `=` escapados como `\uXXXX`, então um `method` como `tools/list traceparent=00-...` não forja um campo `traceparent=` nem casa com um grep pelo trace-id. Controles C0, DEL e C1 (U+0080–U+009F), os separadores U+2028/U+2029 e os caracteres invisíveis ou de direção (U+200B–U+200F, U+202A–U+202E, U+2066–U+2069, U+FEFF) viram `?`, e cada valor é cortado em 256 caracteres seguidos de `...`, para que um `method` de 3 MB não vire uma linha de 3 MB. As mensagens de erro do SDK (`onerror`, que num `-32020` repetem o `method` do corpo) e do adaptador HTTP passam pelo mesmo `textoSeguroParaLog`, com teto de 1024 caracteres, então um `\n` no `method` não cria uma linha `[mcp]` falsa. Valores normais saem exatamente como antes.
- **Determinismo.** Não há LLM nem SDK de provedor de LLM. O parser aceita só os formatos fixos (`reservar sala=... inicio=... fim=... responsavel=...` e `escolha=<id>|recusar`), e as mensagens do agente são fixas.
- **Alternativas no retry.** Se a sala escolhida tiver sido ocupada entre a pausa e o retry, o domínio decide de novo e as novas alternativas são calculadas a partir da sala pedida originalmente (`salaBase`, em `reservar-sala.ts`, l. 77–86), não da escolhida.

### Limitações dos SDKs (com evidência)

Nenhuma delas impediu um requisito. Todas foram verificadas nos pacotes instalados.

**(a) `@a2a-js/sdk` 1.3.0 trata request sem header `A2A-Version` como v0.3.** O validador e os wires nunca mandam esse header. Com o card declarando só `protocolVersion: "1.0"`, todo `SendMessage` e todo `GetTask` voltou `-32009 VersionNotSupported` na POC da fase 00. Por isso o SDK não foi usado, e ele **não é dependência da entrega**: o trecho abaixo vem do pacote instalado na POC da fase 00 (para conferir sem alterar o projeto: `npm i --no-save @a2a-js/sdk@1.3.0`, ou o mesmo comando num diretório temporário), arquivo `node_modules/@a2a-js/sdk/dist/server/express/index.js`:

```js
// l. 2069
var ABSENT_HEADER_VERSION = "0.3";
// l. 2098
    this._requestedVersion = options?.requestedVersion || ABSENT_HEADER_VERSION;
// l. 2164
function validateVersion(requestedVersion, agentCard, protocolBinding) {
  const supported = getSupportedVersions(agentCard, protocolBinding);
  if (!supported.has(requestedVersion)) {
    throw new VersionNotSupportedError(
```

**(b) `client.callTool()` lança erro em `input_required` quando a tool declara `outputSchema`, mesmo com `allowInputRequired: true`.** Isso acontece porque o resultado `input_required` não tem `structuredContent`. Por isso o agente usa `client.request({ method: 'tools/call', params }, { allowInputRequired: true })` (`agente/src/mcp/cliente.ts`, l. 201). Trecho de `node_modules/@modelcontextprotocol/client/dist/public-CvV4ZHkX.mjs`, l. 3919:

```js
if (result.structuredContent === void 0 && !result.isError) throw new ProtocolError(ProtocolErrorCode.InvalidRequest, `Tool ${params.name} has an output schema but did not return structured content`);
```

**(c) `requestState` inválido vira `-32602` com HTTP 200 e uma mensagem fixa.** O motivo real (`mac`, `expired`, `bind` ou `malformed`) só aparece no `onerror`, que este servidor manda para o stderr. O validador só exige o código `-32602` (verificação 17) e não exige HTTP 400 nesse caso. Trecho de `node_modules/@modelcontextprotocol/server/dist/mcp-oHn3ureC.mjs`, l. 1078–1079:

```js
this.onerror?.(/* @__PURE__ */ new Error(`requestState verification rejected ${method}: ${error instanceof Error ? error.message : String(error)}`));
throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid or expired requestState", { reason: "invalid_request_state" });
```

O comentário de `httpStatusForErrorCode`, em `node_modules/@modelcontextprotocol/server/dist/src-DdvbAHrR.mjs` (l. 4977–5009), confirma: *"`-32602` (invalid params) deliberately has NO entry ... A dispatch- or handler-produced invalid-params error is always in-band."* No stderr da execução abaixo, a adulteração da verificação 17 aparece como `[servidor-mcp] [server.onerror] requestState verification rejected tools/call: mac`.

**(d) O cliente MCP manda um probe `server/discover` ao conectar, sem traceparent.** O id vem de `node_modules/@modelcontextprotocol/client/dist/public-CvV4ZHkX.mjs`, l. 2292: `` const id = `server-discover-probe-${++this._probeCounter}`; ``. Para que esse request não apareça dentro da primeira Task sem o trace-id, o agente conecta e descobre as tools no boot, antes de atender qualquer Task (`agente/src/a2a/descoberta.ts` e `agente/src/main.ts`). No stderr do MCP, ele aparece logo depois do servidor subir:

```
[mcp] method=server/discover id="server-discover-probe-1" traceparent=-
[mcp] method=tools/list id=0 traceparent=-
```

## Saída do validador

Esta é a saída completa de uma execução real em 2026-12-02, produzida por `bash scripts/validar.sh` (equivale a `npm run validar:local`) com os dois processos recém-iniciados, Node v25.9.0 e Python 3.12.3. O bloco do validador abaixo não foi editado.

```
trace-id desta execucao: 42f7af6620c8b07be97acd3e12486272
procure esse valor no stderr do servidor MCP para conferir a propagacao do traceparent.

PASS 01 tools/list traz as tres tools
PASS 02 toda tool tem inputSchema de objeto
PASS 03 listar_salas devolve structuredContent e o mesmo JSON em texto
PASS 04 _meta sem protocolVersion devolve -32602 e HTTP 400
PASS 05 _meta sem clientCapabilities devolve -32602 e HTTP 400
PASS 06 tool inexistente e recusada, por -32602 ou por isError
PASS 07 resources/read de politica://uso devolve a politica
PASS 08 resources/read de URI inexistente devolve -32602
PASS 09 sala inexistente devolve isError com a mensagem exata
PASS 10 fora da janela devolve isError com a mensagem exata
PASS 11 duracao acima de 2h devolve isError com a mensagem exata
PASS 12 intervalo invertido devolve isError com a mensagem exata
PASS 13 conflito devolve input_required com inputRequests e requestState
PASS 14 a elicitation e form mode e oferece as alternativas na ordem certa
PASS 15 conflito sem a capability elicitation devolve -32021 e HTTP 400
PASS 16 retry com inputResponses e requestState conclui a reserva
PASS 17 requestState adulterado e rejeitado com -32602
PASS 18 argumentos adulterados no retry nao tomam efeito
PASS 19 recusa conclui sem reservar e sem isError
PASS 20 conflito sem alternativa possivel devolve isError com a mensagem exata

PASS 21 agent card responde 200 no well-known com JSON
PASS 22 o card declara a interface JSON-RPC com url e versao 1.0
PASS 23 o card declara a skill reservar-sala
PASS 24 SendMessage com sala livre conclui a Task
PASS 25 o artifact chama reserva e traz a versao da politica
PASS 26 GetTask devolve id, contextId e estado corrente
PASS 27 SendMessage com sala ocupada pausa a Task
PASS 28 a Task pausada lista as alternativas na ordem certa
PASS 29 escolha fora do enum mantem a Task pausada
PASS 30 a continuacao conclui a Task na sala escolhida
PASS 31 SendMessage em Task terminal e recusado
PASS 32 a recusa termina a Task em CANCELED
PASS 33 duas Tasks pausadas ao mesmo tempo concluem cada uma com a sua reserva
PASS 34 nenhuma resposta A2A carrega o requestState
PASS 35 sala inexistente termina a Task em FAILED com a mensagem da tool
PASS 36 o agente e deterministico: o mesmo pedido produz a mesma pausa

resumo: 36 passaram, 0 falharam, de 36 verificacoes
```

O código de saída foi 0. Na mesma execução, o script imprimiu as evidências abaixo, tiradas do stderr do servidor MCP. Nesse segundo bloco, a única edição foi trocar o caminho local do diretório de logs por `<dir de --logs>`. Requests com id numérico vêm do agente. Os ids em string vêm das chamadas diretas do validador ao MCP, com uma exceção: `server-discover-probe-1`, o probe que o SDK cliente do agente manda ao conectar (limitação (d) acima).

```
=== evidencias (stderr do servidor MCP: <dir de --logs>/servidor-mcp.stderr.log) ===
primeiro tools/list: 4:[mcp] method=tools/list id=0 traceparent=-
primeiro tools/call: 6:[mcp] method=tools/call id="823a6b5f5331" name=listar_salas traceparent=-
ok: tools/list (linha 4) antes do primeiro tools/call (linha 6)

linhas com o trace-id 42f7af6620c8b07be97acd3e12486272:
18:[mcp] method=tools/call id="b1cdf1a7ea28" name=reservar_sala traceparent=00-42f7af6620c8b07be97acd3e12486272-d94173ca365441b7-01
30:[mcp] method=resources/read id=1 name=politica://uso traceparent=00-42f7af6620c8b07be97acd3e12486272-be87ecbf44691117-01
31:[mcp] method=tools/call id=2 name=reservar_sala traceparent=00-42f7af6620c8b07be97acd3e12486272-fce8f24e9b5ab419-01
32:[mcp] method=resources/read id=3 name=politica://uso traceparent=00-42f7af6620c8b07be97acd3e12486272-030e43699b70b731-01
33:[mcp] method=tools/call id=4 name=reservar_sala traceparent=00-42f7af6620c8b07be97acd3e12486272-fbcd6a60c451a483-01
34:[mcp] method=tools/call id=5 name=reservar_sala traceparent=00-42f7af6620c8b07be97acd3e12486272-385b1a0165f1ef6a-01

par reservar_sala de uma reserva pausada e retomada (ids diferentes):
33:[mcp] method=tools/call id=4 name=reservar_sala traceparent=00-42f7af6620c8b07be97acd3e12486272-fbcd6a60c451a483-01
34:[mcp] method=tools/call id=5 name=reservar_sala traceparent=00-42f7af6620c8b07be97acd3e12486272-385b1a0165f1ef6a-01

ok: o segredo nao aparece em nenhum log
```

Os números de linha acima são do stderr gravado por `scripts/validar.sh`. O mesmo script também terminou com `36 passaram, 0 falharam` em execuções locais com Node 20.20.2 e 22.23.5, e é o que os jobs `validador` (Node 24) e `runtime-node` (Node 20 e 22) da CI rodam.

## Estrutura do repositório

```
.
├── servidor-mcp/        servidor MCP: src/{domain,repository,tools,resources,protocol}, test/
├── agente/              agente A2A + host MCP: src/{a2a,bridge,mcp,task,parser,observability}, test/
├── e2e/                 testes de sistema (sobem os dois dist/ reais em portas efemeras)
├── scripts/validar.sh   validador oficial contra processos recem-iniciados + evidencias do log
├── scripts/smoke-start.sh  smoke test de npm run start:mcp / start:agente (card 200 + reserva COMPLETED)
├── .github/workflows/   CI: build, lint, typecheck, testes, validador, runtime em Node 20/22 e arquivos protegidos
├── .env.example         modelo de configuracao (sem segredo)
├── CLAUDE.md            notas de arquitetura para assistentes de codigo (nao e necessario para rodar)
├── dados/               (inalterado) salas, reservas iniciais e politica de uso
├── validador/           (inalterado) validar.py
└── exemplos/            (inalterado) wire/01..11
```

Os diretórios `dados/`, `validador/` e `exemplos/` são idênticos aos do starter. A CI compara esses diretórios com o commit `263f17e` do upstream.

## Testes

Resultados das execuções em 2026-12-02 (Node v25.9.0):

- `npm test`: 17 arquivos, **520 testes passando**. São testes unitários do domínio, das tools (incluindo os limites de entrada), do codec de `requestState`, do log, do parser, do cliente MCP, da máquina de estados da Task, da ponte e do servidor A2A.
- `npm run test:e2e`: 11 arquivos, **52 testes passando**. Eles cobrem o fluxo do avaliador, as bordas do A2A, o isolamento de Tasks concorrentes, o determinismo, a ordem de boot e a resiliência, incluindo restart do MCP e MCP fora do ar durante a continuação, e o boot de cada processo com a porta já ocupada (`EADDRINUSE`: mensagem clara e exit 1). Os harnesses consideram um processo pronto só quando ele escreve a própria linha "ouvindo" no stderr (não basta a porta aceitar conexão) e, se a porta efêmera sorteada for tomada antes do bind, tentam outra (número limitado de tentativas).
- `npm run typecheck` e `npm run lint` passam sem erros.

A CI (`.github/workflows/ci.yml`) tem quatro jobs; os dois que rodam o validador (`validador` e `runtime-node`) instalam Python 3.12:

- `build-test` (Node 24): npm ci, build, lint, typecheck, `npm test` e `npm run test:e2e:sem-build` (os testes e2e sobre os `dist/` do build anterior, sem compilar de novo; localmente, `npm run test:e2e` continua fazendo o build antes);
- `validador` (Node 24): `scripts/smoke-start.sh` e `scripts/validar.sh` (36/36). Os dois scripts passam o `REQUEST_STATE_SECRET` só ao processo do servidor MCP (atribuição no prefixo do comando, nunca em argv nem exportado para os outros processos) e, na checagem de porta ocupada, sondam 127.0.0.1 e ::1;
- `runtime-node` (matriz Node 20 e 22): npm ci, build, `scripts/smoke-start.sh` e `scripts/validar.sh`, provando o caminho do avaliador no Node mínimo do enunciado. O smoke test sobe os processos com `npm run start:mcp` e `npm run start:agente`, confere o Agent Card (HTTP 200) e faz um `SendMessage` de sala livre que termina em `COMPLETED`;
- `arquivos-protegidos`: falha se `dados/`, `validador/` ou `exemplos/` divergirem do starter.
