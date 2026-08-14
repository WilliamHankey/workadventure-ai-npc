import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";

const fakeBrain = {
    generateReply: async (ctx: { roomId: string; fromName: string; text: string; players: string[] }) =>
        `hi ${ctx.fromName}, you said "${ctx.text}" in ${ctx.roomId}`,
};

describe("bridge POST /chat", () => {
    it("returns a reply from the brain", async () => {
        const app = buildApp({ brain: fakeBrain });
        const res = await app.inject({
            method: "POST",
            url: "/chat",
            payload: { roomId: "r1", fromName: "Alice", text: "hello", players: ["Alice"] },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ reply: 'hi Alice, you said "hello" in r1' });
        await app.close();
    });

    it("rejects a request without text", async () => {
        const app = buildApp({ brain: fakeBrain });
        const res = await app.inject({
            method: "POST",
            url: "/chat",
            payload: { roomId: "r1", fromName: "Alice" },
        });
        expect(res.statusCode).toBe(400);
        await app.close();
    });

    it("forwards the players list to the brain", async () => {
        let seen: unknown;
        const app = buildApp({
            brain: {
                generateReply: async (ctx) => {
                    seen = ctx;
                    return "ok";
                },
            },
        });
        const res = await app.inject({
            method: "POST",
            url: "/chat",
            payload: { roomId: "r1", fromName: "Alice", text: "hello", players: ["Alice", "Bob"] },
        });
        expect(res.statusCode).toBe(200);
        expect(seen).toMatchObject({ roomId: "r1", fromName: "Alice", text: "hello", players: ["Alice", "Bob"] });
        await app.close();
    });

    it("forwards the optional selfName to the brain", async () => {
        let seen: unknown;
        const app = buildApp({
            brain: {
                generateReply: async (ctx) => {
                    seen = ctx;
                    return "ok";
                },
            },
        });
        const res = await app.inject({
            method: "POST",
            url: "/chat",
            payload: { roomId: "r1", selfName: "Wally", fromName: "Alice", text: "hi" },
        });
        expect(res.statusCode).toBe(200);
        expect(seen).toMatchObject({ selfName: "Wally" });
        await app.close();
    });

    it("returns 502 when the brain fails", async () => {
        const app = buildApp({
            brain: {
                generateReply: async () => {
                    throw new Error("LLM down");
                },
            },
        });
        const res = await app.inject({
            method: "POST",
            url: "/chat",
            payload: { roomId: "r1", fromName: "Alice", text: "hello" },
        });
        expect(res.statusCode).toBe(502);
        await app.close();
    });
});
