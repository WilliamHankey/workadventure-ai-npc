# Bridge — the NPC brain daemon

Fastify daemon that gives in-world bots a chat brain. The bot posts room chat
to `POST /chat`; the bridge asks an OpenAI-compatible LLM and returns a reply.

## Running it

```bash
# From the repo root (uses the `play` image + the shared node_modules volume):
docker compose run --rm --no-deps --label traefik.enable=false -p 3210:3210 \
  -e BRIDGE_PORT=3210 \
  -e OPENAI_BASE_URL=https://opencode.ai/zen/v1 \
  -e OPENAI_MODEL=mimo-v2.5-free \
  -e "OPENAI_API_KEY=<the zackary profile's OPENCODE_ZEN_API_KEY>" \
  --entrypoint bash play -c 'cd /usr/src/app/bridge && ../node_modules/.bin/tsx src/index.ts'
```

Health check: `curl http://127.0.0.1:3210/health`.

## The brain

- `src/brain.ts` — `createBrain()`: a thin OpenAI-compatible chat-completions
  client (native `fetch`, zero extra deps). `brainFromEnv()` reads
  `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL`.
- `src/persona.md` — Zackary's persona; loaded as the system prompt.
- The brain is created **lazily** (first `/chat` call) so `/health` works even
  when the LLM is misconfigured; `/chat` then answers 502.

## LLM credentials ("the zackary profile")

The NPC's brain is driven by its own Hermes profile (`zackary`), so it has its
own identity/config. The profile was created with:

```bash
hermes profile create zackary --description "Zackary - WorkAdventure in-world AI NPC"
hermes -p zackary config set model.provider opencode-zen
hermes -p zackary config set model.default mimo-v2.5-free
# copy OPENCODE_ZEN_API_KEY from ~/AppData/Local/hermes/.env into
# ~/AppData/Local/hermes/profiles/zackary/.env
```

The bridge container receives the key via `OPENAI_API_KEY`.

## Testing

```bash
cd /usr/src/app/bridge && ../node_modules/.bin/vitest run   # 9 tests
../node_modules/.bin/tsc --noEmit
```

`tests/chat.test.ts` covers the endpoint with an injected fake brain;
`tests/brain.test.ts` covers the LLM call with a mocked fetch.