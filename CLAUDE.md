# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

This is the "A Ponte" challenge (MBA Full Cycle, MCP + A2A course), delivered on the fork `wrpaiva/desafio-a2a-com-mcp` (`origin`; `upstream` is devfullcycle). Phases 00–07 are done, and the official validator passes 36/36.
- **MCP side of the bridge:** `servidor-mcp/src/tools/conflito-reserva.ts`, called from `reservar-sala.ts`.
- **Agent side:** `agente/src/bridge/comum.ts` `aplicarResultado` turns `input_required` into `TASK_STATE_INPUT_REQUIRED`, and `agente/src/bridge/continuacao.ts` `continuarTarefa` → `retomarTool` sends the requestState back. Comments marked `A PONTE (ida)` and `A PONTE (volta)` flag both points, and `bridge/index.ts` has an overview header.

Phase 08 is done as well: the README is the delivery documentation, it was verified from a clean clone, and `poc/` was removed from the repo (it is still in history at `cbf248c`). Planning docs live in `docs/`, which is gitignored and exists only on the author's machine (not in clones): `SDR-001.md` (RF-001..RF-026), `IMPLEMENTATION-PLAN.md` (phases and gates), `TEST-PLAN.md` (CT-xxx), `MATRIZ-VERIFICACOES.md` (each of the 36 validator checks, its exact pass condition and its pitfalls; read it before implementing an endpoint), and `POC-MCP.md` / `POC-A2A.md` (phase 00 evidence). `poc/` (gitignored, local only) holds the throwaway phase 00 POC code.

Stack decisions from phase 00:
- **servidor-mcp:** official SDK `@modelcontextprotocol/server` 2.4.0 + `@modelcontextprotocol/node` 2.1.2.
  - Use `createMcpHandler(factory, { legacy: 'reject', responseMode: 'json' })` with a fresh `McpServer` per request. The validator calls `json.loads` on the body, so responses must be JSON, never SSE.
  - The SDK natively returns `-32602` and HTTP 400 for missing `_meta`, `-32021` for a missing form-elicitation capability, `-32020` for a header mismatch, and `-32602` for a bad `requestState` or an unknown tool/resource. Don't reimplement any of these.
  - MRTR: return `inputRequired({ inputRequests: { <key>: inputRequired.elicit(...) }, requestState })`. On retry, read `ctx.mcpReq.inputResponses` and `ctx.mcpReq.requestState()`. Sign with `createRequestStateCodec({ key, ttlSeconds: 900 })` (HMAC-SHA256). Keep domain state outside the per-request factory.
- **agente:** `@modelcontextprotocol/client` 2.4.0.
  - Pin `versionNegotiation` to `2026-07-28` and set `inputRequired: { autoFulfill: false }`.
  - Use `client.request({method:'tools/call',...}, { allowInputRequired: true })`, not `callTool()`, which throws on `input_required` for tools that have an `outputSchema`.
  - The A2A side is a **hand-rolled JSON-RPC handler on `node:http`**, not `@a2a-js/sdk`. That SDK treats a request without an `A2A-Version` header as v0.3, and the validator never sends that header.

All docs and domain strings are in Portuguese. Error messages must match **byte for byte**, without accents (e.g. `Duracao acima do limite: a politica permite no maximo 2 horas`). The canonical list is in the original challenge README (`git show 263f17e:README.md`, § "Regras de negócio e semântica de erros"; the current README no longer has that section) and the constants at the top of `validador/validar.py`.

## Protected files: never modify

`dados/`, `validador/` and `exemplos/` must not change. The grader runs the original validator from upstream. `README.md` is the delivery documentation. Keep its four required sections and titles: Como rodar, Onde a ponte acontece, Decisões técnicas, and Saída do validador (real output, never simulated). Its `file:line` references go stale when code moves, so re-check them with `grep -n` after editing `src/`.

## Commands

npm workspaces (`servidor-mcp`, `agente`), TypeScript 6.0.3 strict with NodeNext ESM, built by `tsc` into `<ws>/dist`, Vitest 4.1.12 and ESLint 10 with typescript-eslint. Pins are exact.
- TypeScript is capped below 6.1 because typescript-eslint requires that.
- Vitest stays on 4.x because Vitest 5 does not support Node 25, which is installed locally.
- Node versions: the delivery must RUN on Node ≥20.3 (the challenge requires Node 20+; `engines` is `>=20.3` because `agente/src/a2a/descoberta.ts` uses `AbortSignal.any`, added in 20.3; `tsconfig.base.json` targets ES2023). Don't use APIs newer than Node 20.3 in `src/` (e.g. `Promise.withResolvers`, Set methods, `Object.groupBy`, `process.loadEnvFile`, `--env-file*` flags). Test suites and lint run on Node 24 in CI; the test/lint tooling declares Node 20.19+ on the 20 line (Vite 8 `^20.19.0 || >=22.12.0`, ESLint 10 `^20.19.0 || ^22.13.0 || >=24`; Vitest 4 `^20.0.0 || ^22.0.0 || >=24.0.0`, typescript-eslint 8 `^20.9.0 || >=21.1.0`).

```bash
npm ci
npm run build        # tsc -p tsconfig.build.json in each workspace (src only)
npm run typecheck    # tsc -p tsconfig.json (src + test, noEmit)
npm run lint         # eslint . (type-aware; ignores poc/, docs/, protected dirs)
npm test             # unit tests only: --project servidor-mcp --project agente (~7s). Vitest's '!project' negation does NOT filter, so list the unit projects explicitly
npm run test:e2e     # build + e2e projects (CI uses `npm run test:e2e:sem-build` after its own build: e2e projects only, on existing dist/)
#                      e2e projects servidor-mcp-e2e, agente-e2e, sistema-e2e (e2e/*.e2e.ts spawns BOTH dist processes on ephemeral ports; ready = each child's own "ouvindo" stderr line, and an EADDRINUSE at boot retries on a fresh port, bounded)
npm run validar:local # scripts/validar.sh: fresh MCP + agent on 7300/7301, official validator (must be 36/36), prints log evidence, checks the secret never hits logs
npx vitest run servidor-mcp/test/config.test.ts -t "segredo ausente"   # single file / single test
npx vitest run --project agente                                        # single workspace
npm run start:mcp    # node servidor-mcp/dist/main.js; does NOT load .env: export REQUEST_STATE_SECRET (or `set -a; . ./.env; set +a`)
npm run start:agente # node agente/dist/main.js (AGENTE_PORT=7300, MCP_URL=http://localhost:7301/mcp)
npm run validar      # the validator command below
bash scripts/smoke-start.sh   # starts both via npm run start:* on 7311/7310, card 200 + one COMPLETED SendMessage, kills the process groups
```

CI (`.github/workflows/ci.yml`) has four jobs: `build-test` (Node 24: npm ci, build, lint, typecheck, test, then `npm run test:e2e:sem-build` on the dist/ from that build), `validador` (Node 24: smoke-start.sh + validar.sh, 36/36), `runtime-node` (matrix Node 20/22: npm ci, build, smoke-start.sh, validar.sh) and `arquivos-protegidos` (fails if `dados/`, `validador/` or `exemplos/` differ from starter commit `263f17e`). `servidor-mcp` exits 1 at startup if the secret is missing, not hex, or shorter than 32 bytes. The config exposes the key as a non-enumerable property, so logging the config never prints it.

```bash
# Conformance validator (36 checks: 01-20 MCP over raw HTTP, 21-36 A2A). Exit 0 only if all pass.
# Always run against FRESHLY STARTED processes: reservations created by one run change the next.
python3 validador/validar.py --agente http://localhost:7300 --mcp http://localhost:7301

# Generate the integrity key (export it as REQUEST_STATE_SECRET; never commit the value)
python3 -c "import secrets; print(secrets.token_hex(32))"
```

The validator prints the trace-id it uses on its first line. Use it to grep the MCP server's stderr.

## Architecture (two separate processes)

```
A2A client ──JSON-RPC──▶ agente (:7300 /a2a, card at /.well-known/agent-card.json)
                              │  MCP host/client over real HTTP (never import tool code)
                              ▼
                         servidor-mcp (:7301 /mcp, Streamable HTTP, stateless)
```

Ports can be overridden by env var, but the defaults must stay as shown. Required: official MCP SDK v2 aligned with spec revision `2026-07-28` (`@modelcontextprotocol/server` or Python `mcp`), A2A v1.0 over the JSON-RPC binding, and pinned versions plus a lockfile. No LLM and no LLM provider SDK anywhere: the agent is deterministic and rule-based.

**servidor-mcp** owns *all* domain logic. That covers loading `dados/*.json` and the policy, validating the 08:00–20:00 window at -03:00, the 2h maximum, and `fim > inicio`. Timestamps are parsed with the full 4-digit year (`lerInstante` in `servidor-mcp/src/domain/tempo.ts` avoids `Date.UTC`, which maps years 0000–0099 to 19xx). It detects overlap (`inicio < fimExistente && fim > inicioExistente`, so adjacent intervals are fine), computes alternatives, and stores reservations in memory. It exposes the tools `listar_salas`, `consultar_disponibilidade` and `reservar_sala` (each returns `structuredContent` plus a text block with the JSON) and the resource `politica://uso` (`text/markdown`). It logs method, id and `_meta.traceparent` to stderr for every request.

**agente** translates protocol and never implements room rules. It runs `tools/list` before the first `tools/call`, with no hardcoded tool list. It reads `politica://uso` and takes the version from the first line (`versao: 2026-11-01`), which goes into the artifact's `politica` field. It runs the A2A Task state machine and parses the fixed-format input:
- request: `reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>`
- continuation (same `taskId`): `escolha=<id>` or `escolha=recusar`

### The bridge (what the challenge grades)

1. When `reservar_sala` hits a conflict, the MCP server returns `resultType: "input_required"`. The result holds a single-entry `inputRequests` map (key chosen by the server) containing an `elicitation/create` in `mode: "form"` whose flat `requestedSchema` has `sala` as an `enum` (this server always emits `enum`, even with one alternative; the validator also accepts `const`), plus a signed `requestState`. Alternatives are free rooms with capacity ≥ the requested room's, at most 3, sorted by capacity ascending and then id. If there are none, return `isError` with `Sem alternativas disponiveis no intervalo` and no elicitation.
2. The agent moves the Task to `TASK_STATE_INPUT_REQUIRED`. The message text is exactly `alternativas: <id>, <id>` in enum order (compared byte for byte). It stores `{toolName, originalArguments, inputRequestKey, requestState, alternatives}` per Task. That pending state must never appear in any A2A response (card, artifact, messages, GetTask), so keep a separate public DTO.
3. On continuation, the agent re-sends the same `tools/call` with a **new JSON-RPC id**, the original arguments, `inputResponses` under the same key (`accept` + `content.sala`, or `decline` for `recusar`), and the `requestState` echoed unchanged. The agent treats `requestState` as opaque: it never decodes or rebuilds it. A choice outside the enum keeps the Task paused and repeats the list.
4. Outcomes: COMPLETED with artifact `name: "reserva"` (JSON text including `politica`), CANCELED on decline, FAILED on tool `isError`. The exact tool message must be in `status.message`, which is where the validator reads both the pause and the failure text, and it should also be in history. Terminal states are final, and a SendMessage to a terminal Task returns an error.

Don't make the server call back to the client mid-tool. The stateless transport has no back channel. MRTR means the server *ends* the response asking for input.

### Stateless invariants

- Every MCP request carries `_meta` with `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities`. If either is missing, return `-32602` with HTTP 400. Never infer these from earlier requests.
- The agent always declares `{"elicitation": {"form": {}}}`. If the client lacks form elicitation and a conflict needs it, the server answers `-32021` with `data.requiredCapabilities` and HTTP 400.
- Headers mirror the body: `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` (on `tools/call` and `resources/read`). A mismatch returns `-32020`.
- `requestState` is integrity-protected with HMAC/AEAD using the SDK's official utility, keyed from `REQUEST_STATE_SECRET` (≥32 bytes, never hardcoded), with a TTL of 5–30 min (planned: 15). It carries everything needed to rebuild the request, and the server keeps no pending state. A retry must still work after an MCP server restart, which needs the same secret. A tampered or expired state returns `-32602`. The codec's `verify` also rejects non-canonical base64url tokens (`codificacaoCanonica` in `servidor-mcp/src/protocol/request-state.ts`), because the SDK decoder (`atob`) ignores the 2 spare bits of the MAC's last char. Arguments re-sent on retry are untrusted: use the sealed values or reject. Known trade-off: being stateless, a valid `requestState` can be presented more than once until it expires. The whole pause is bounded by one TTL from the FIRST conflict: the sealed payload carries `prazo`, and every re-minted state in the same pause (invalid choice, chosen room taken meanwhile) reuses it (`CodecRequestState.mint(payload, ctx, expiraEm)`). A re-ask after an invalid choice recomputes the alternatives read-only (`ServicoSalas.alternativasPara`), never re-emitting stale sealed ones.
- `decline`/`cancel` gives a `complete` result with no `isError`, `structuredContent` containing `reservado: false` and a `motivo`.
- An unknown resource URI returns `-32602` (an empty `contents` is forbidden). An unknown tool returns `-32602` or `isError` (either is accepted).
- Propagate the trace-id from the A2A `traceparent` header into `_meta.traceparent` of every MCP request for that Task. The span-id may change.
- Paused Tasks are isolated: two concurrent conflicting Tasks each finish with their own `requestState`.
- Transport failure on the retry: the pause is restored only with proof the request never reached the MCP, i.e. the network error's `syscall` is `connect` (ECONNREFUSED/EHOSTUNREACH/ENETUNREACH) or `getaddrinfo` (ENOTFOUND/EAI_AGAIN); for a happy-eyeballs AggregateError every attempt must qualify (`provaDeNaoEnvio` in `agente/src/mcp/cliente.ts`). Any ambiguous failure (timeout, connection cut after sending, any other network error code, HTTP non-OK such as 5xx, malformed response, a JSON-RPC error outside the pre-execution set) ends the Task FAILED with exactly `Resultado da reserva desconhecido: o servidor MCP nao confirmou a operacao`, since the server isn't idempotent. A JSON-RPC error proves "refused, nothing reserved" only if its code is one the server SDK emits BEFORE running the tool handler: `CODIGOS_PRE_EXECUCAO` in `agente/src/mcp/contrato.ts` (-32700, -32600, -32601, -32602, -32020, -32021, -32022; `recusadoAntesDaExecucao`, which treats the post-handler `-32602 Invalid tools/call result` as ambiguous) → FAILED with the generic `Falha ao processar o pedido no servidor MCP`. -32603 and server-defined codes (incl. -32000) are ambiguous. The initial `tools/call` follows the same rule (ambiguous → `Resultado da reserva desconhecido...`; refused pre-execution or provably not sent → generic message). A tool not announced in `tools/list` → FAILED with the generic message, nothing sent. A `complete` result with `reservado: true` but missing/invalid fields → FAILED `Resultado da reserva desconhecido: ...` (the reservation likely exists); `reservado` not true → FAILED `Resposta inesperada do servidor MCP` (on a decline, anything but `reservado: false` → same message). No automatic retry.
- Agent memory is bounded: the A2A layer (`agente/src/a2a/servidor.ts`) rejects with `-32602`, storing nothing, a message with >16 parts, >2048 text chars total, or a `messageId`/`taskId`/`contextId` >128 chars; the body cap is 64 KiB (413). The store (`agente/src/task/store.ts`) evicts above 10,000 Tasks: oldest terminal first, then oldest `INPUT_REQUIRED`; never `WORKING`. Any failure before the `tools/call` is written (connect, implicit `tools/list`, even with a JSON-RPC code) is `naoEnviado` → generic message, never "resultado desconhecido" and never a re-pause when it carries a code.
- Smaller hardening rules: `lerInstante(texto, 'baixo'|'cima')` reads sub-ms fractions exactly and rounds conservatively (`inicio` floor, `fim` ceil, also for existing reservations in overlap checks), so the interval never shrinks (`10:00:00.0005` after 08:00 → Duracao). The MCP stderr log quotes client values containing whitespace/`=`/`"`/`\` as JSON with `\uXXXX` escapes, replaces C0/DEL/C1/bidi/invisible chars with `?`, caps each value at 256 chars; SDK `onerror` and adapter messages go through `textoSeguroParaLog` (one line, ≤1024) — normal values unchanged (scripts grep `method=`, `name=`, `traceparent=`). The parser rejects a repeated key preceded by any whitespace (incl. NBSP) inside `responsavel`. A continuation with a `contextId` different from the Task's → A2A `-32602`, Task untouched (absent = OK; the validator never sends it). `paraErroMcp` keeps a JSON-RPC code only for the SDK's `ProtocolError`. `smoke-start.sh`/`validar.sh` pass the secret only as a prefix assignment to the MCP process. Re-asks use `prazo: estado.prazo ?? codec.novoPrazo()` (legacy states without `prazo` get one).
- Tool inputs have zod length bounds in `servidor-mcp` (`servidor-mcp/src/tools/entrada.ts`: `sala` 1–64, `inicio`/`fim` 1–40, `responsavel` 1–200, published as minLength/maxLength); empty or oversized values get the SDK's `Input validation error` (`isError`) before the handler, so a >64-char room id doesn't get `Sala inexistente: <id>`.

`exemplos/wire/01..11-*.json` are the exact request/response shapes the validator sends and expects. Read them before implementing any endpoint, and when they disagree with the challenge README prose, the wire examples and validator win. Where the two official SDKs differ (error prefix like `Error executing tool <nome>:`, `enum` vs `const`, unknown-tool error style), both forms are accepted, so don't bend the SDK to imitate the other one. If the SDK has a real limitation, document it in the README with evidence instead of rewriting the protocol.

## Out of scope

Leave these out entirely: auth, `securitySchemes`, streaming/SSE/push, `SendStreamingMessage`, `referenceTaskIds`, signed or extended cards, MCP prompts, subscriptions and progress, OpenTelemetry spans, containers and deploy, a database, ORM or disk persistence, and any GUI.
