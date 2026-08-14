import Fastify from "fastify";
import type { Brain, ChatContext } from "./brain";
import { brainFromEnv } from "./brain";

export interface AppOptions {
    brain?: Brain;
}

interface ChatBody {
    roomId?: unknown;
    selfName?: unknown;
    fromName?: unknown;
    text?: unknown;
    players?: unknown;
}

export function buildApp(options: AppOptions = {}) {
    const app = Fastify({ logger: false });
    // Created lazily so /health works even when the LLM is misconfigured.
    let brain: Brain | undefined = options.brain;

    app.get("/health", async () => ({ status: "ok" }));

    app.post("/chat", async (request, reply) => {
        const body = (request.body ?? {}) as ChatBody;
        if (typeof body.text !== "string" || body.text.trim() === "") {
            return reply.code(400).send({ error: "text is required" });
        }
        if (typeof body.fromName !== "string" || body.fromName.trim() === "") {
            return reply.code(400).send({ error: "fromName is required" });
        }
        if (typeof body.roomId !== "string" || body.roomId.trim() === "") {
            return reply.code(400).send({ error: "roomId is required" });
        }
        const ctx: ChatContext = {
            roomId: body.roomId,
            selfName: typeof body.selfName === "string" ? body.selfName : undefined,
            fromName: body.fromName,
            text: body.text,
            players: Array.isArray(body.players) ? body.players.map(String) : [],
        };
        try {
            brain ??= brainFromEnv();
            const replyText = await brain.generateReply(ctx);
            return { reply: replyText };
        } catch (err) {
            request.log.error(err);
            return reply.code(502).send({ error: "brain failed" });
        }
    });

    return app;
}
