import { readFileSync } from "node:fs";

export interface ChatContext {
    roomId: string;
    /** The name of the NPC character answering (e.g. "Zackary" or "Wally"). */
    selfName?: string;
    fromName: string;
    text: string;
    /** Names of the players currently visible in the room. */
    players: string[];
}

export interface Brain {
    generateReply(ctx: ChatContext): Promise<string>;
}

export interface BrainOptions {
    /** OpenAI-compatible base URL, e.g. "https://opencode.ai/zen/v1". */
    baseURL: string;
    apiKey: string;
    model: string;
    /** System prompt (the NPC persona). */
    persona: string;
    timeoutMs?: number;
    /** Test seam. */
    fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * LLM client for the NPC brain: a single non-streaming chat completion against
 * any OpenAI-compatible endpoint (the Hermes "zackary" profile's provider).
 */
export function createBrain(options: BrainOptions): Brain {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchImpl = options.fetchImpl ?? fetch;
    const endpoint = `${options.baseURL.replace(/\/+$/, "")}/chat/completions`;

    return {
        async generateReply(ctx: ChatContext): Promise<string> {
            let system = `${options.persona}\n\nPlayers currently in the room: ${
                ctx.players.length > 0 ? ctx.players.join(", ") : "(none visible)"
            }\nRoom: ${ctx.roomId}`;

            // When a sibling NPC (e.g. Wally) shares this persona, make sure it
            // presents with its own identity instead of the persona's default.
            // Note: this persona file is Zackary's, so we must explicitly resolve the
            // identity rather than merely contradicting it — otherwise a reasoning
            // model burns its token budget arguing with the "You are Zackary" line.
            if (ctx.selfName && ctx.selfName.toLowerCase() !== "zackary") {
                system += `\n\nROLE OVERRIDE: This persona file is Zackary's by default, but you are roleplaying as ${ctx.selfName}. Adopt ${ctx.selfName}'s voice and identity, not Zackary's. Introduce yourself as ${ctx.selfName} when appropriate, and always answer as ${ctx.selfName}.`;
            }

            const res = await fetchImpl(endpoint, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${options.apiKey}`,
                    "content-type": "application/json",
                },
                body: JSON.stringify({
                    model: options.model,
                    messages: [
                        { role: "system", content: system },
                        { role: "user", content: `${ctx.fromName} says: ${ctx.text}` },
                    ],
                    temperature: 0.7,
                    // Reasoning models (e.g. hy3-free) consume a large share of the
                    // token budget on their internal reasoning trace, so the visible
                    // reply can otherwise be empty (finish_reason: "length"). Give it
                    // room to both think and answer.
                    max_tokens: 1500,
                }),
                signal: AbortSignal.timeout(timeoutMs),
            });

            if (!res.ok) {
                throw new Error(`LLM request failed with ${res.status}: ${(await res.text()).slice(0, 300)}`);
            }
            const data = (await res.json()) as {
                choices?: Array<{ message?: { content?: string } }>;
            };
            const reply = data.choices?.[0]?.message?.content?.trim();
            if (!reply) {
                throw new Error("LLM returned an empty reply");
            }
            return reply;
        },
    };
}

export interface BrainEnv {
    baseURL?: string;
    apiKey?: string;
    model?: string;
}

const DEFAULT_BASE_URL = "https://opencode.ai/zen/v1";

/** Builds the brain from environment variables (the Hermes "zackary" profile's provider). */
export function brainFromEnv(env: NodeJS.ProcessEnv = process.env): Brain {
    const baseURL = env.OPENAI_BASE_URL ?? env.OPENCODE_ZEN_BASE_URL ?? DEFAULT_BASE_URL;
    const apiKey = env.OPENAI_API_KEY ?? env.OPENCODE_ZEN_API_KEY ?? "";
    if (!apiKey) {
        throw new Error("No LLM API key configured (set OPENAI_API_KEY or OPENCODE_ZEN_API_KEY)");
    }
    const model = env.OPENAI_MODEL ?? env.OPENCODE_ZEN_MODEL ?? "mimo-v2.5-free";
    const persona = readFileSync(new URL("./persona.md", import.meta.url), "utf8");
    return createBrain({ baseURL, apiKey, model, persona });
}
