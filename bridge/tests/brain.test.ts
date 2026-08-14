import { describe, expect, it, vi } from "vitest";
import { createBrain } from "../src/brain";

/** Minimal OpenAI-compatible response. */
function okBody(content: string): unknown {
    return {
        choices: [{ message: { role: "assistant", content } }],
    };
}

describe("bridge brain", () => {
    it("calls the OpenAI-compatible endpoint with persona + message", async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify(okBody("Hello there!")), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        );
        const brain = createBrain({
            baseURL: "https://example.test/v1",
            apiKey: "sekrit",
            model: "test-model",
            persona: "You are Zackary, the guide.",
            fetchImpl: fetchMock,
        });

        const reply = await brain.generateReply({
            roomId: "room-1",
            fromName: "Alice",
            text: "hi zackary",
            players: ["Alice", "Bob"],
        });

        expect(reply).toBe("Hello there!");
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("https://example.test/v1/chat/completions");
        expect(init.method).toBe("POST");
        expect((init.headers as Record<string, string>).authorization).toBe("Bearer sekrit");
        const body = JSON.parse(String(init.body));
        expect(body.model).toBe("test-model");
        const system = body.messages.find((m: { role: string }) => m.role === "system");
        expect(system.content).toContain("You are Zackary, the guide.");
        expect(system.content).toContain("Alice");
        expect(body.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("hi zackary") });
    });

    it("injects a sibling character identity when selfName is not Zackary", async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify(okBody("Sure thing!")), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        );
        const brain = createBrain({
            baseURL: "https://example.test/v1",
            apiKey: "sekrit",
            model: "test-model",
            persona: "You are Zackary, the guide.",
            fetchImpl: fetchMock,
        });

        await brain.generateReply({
            roomId: "room-1",
            selfName: "Wally",
            fromName: "Alice",
            text: "hi wally",
            players: [],
        });

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toContain("/chat/completions");
        const body = JSON.parse(String(init.body));
        const system = body.messages.find((m: { role: string }) => m.role === "system");
        expect(system.content).toContain("you are Wally");
        expect(system.content).not.toContain("you are Zackary");
    });

    it("does not inject an identity block when selfName is Zackary", async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify(okBody("ok")), { status: 200 }),
        );
        const brain = createBrain({
            baseURL: "https://example.test/v1",
            apiKey: "sekrit",
            model: "m",
            persona: "You are Zackary, the guide.",
            fetchImpl: fetchMock,
        });
        await brain.generateReply({
            roomId: "r",
            selfName: "Zackary",
            fromName: "A",
            text: "t",
            players: [],
        });
        const [_, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        const body = JSON.parse(String(init.body));
        const system = body.messages.find((m: { role: string }) => m.role === "system");
        expect(system.content).not.toContain("IMPORTANT: you are");
    });

    it("strips a trailing slash from the base URL", async () => {
        const fetchMock = vi.fn(async () =>
            new Response(JSON.stringify(okBody("ok")), { status: 200 }),
        );
        const brain = createBrain({
            baseURL: "https://example.test/v1/",
            apiKey: "k",
            model: "m",
            persona: "p",
            fetchImpl: fetchMock,
        });
        await brain.generateReply({ roomId: "r", fromName: "A", text: "t", players: [] });
        const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("https://example.test/v1/chat/completions");
    });

    it("throws on a non-2xx response", async () => {
        const fetchMock = vi.fn(async () =>
            new Response("rate limited", { status: 429 }),
        );
        const brain = createBrain({
            baseURL: "https://example.test/v1",
            apiKey: "k",
            model: "m",
            persona: "p",
            fetchImpl: fetchMock,
        });
        await expect(brain.generateReply({ roomId: "r", fromName: "A", text: "t", players: [] })).rejects.toThrow(
            /429/,
        );
    });

    it("throws when the reply body has no content", async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }));
        const brain = createBrain({
            baseURL: "https://example.test/v1",
            apiKey: "k",
            model: "m",
            persona: "p",
            fetchImpl: fetchMock,
        });
        await expect(brain.generateReply({ roomId: "r", fromName: "A", text: "t", players: [] })).rejects.toThrow(
            /empty/i,
        );
    });
});
