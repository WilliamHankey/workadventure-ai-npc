import { createServer, type Server } from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
    PositionMessage_Direction,
    RoomJoinedMessage,
    SayMessageType,
    SetPlayerDetailsMessage,
    UserJoinedMessage,
    type ServerToClientMessage,
} from "@workadventure/messages";
import { connectBot, type ConnectOptions } from "../src/client/connectBot";
import { startChat } from "../src/client/chat";
import type { WsLike } from "../src/client/ws";
import { FakeSocket } from "./helpers/fakeSocket";

function makeOptions(socket: WsLike, overrides: Partial<ConnectOptions> = {}): ConnectOptions {
    return {
        wsUrl: "ws://play:3001",
        roomId: "/_/global/maps.workadventure.localhost/starter/map.json",
        name: "Zackary",
        position: {
            x: 548,
            y: 315,
            direction: PositionMessage_Direction.DOWN,
            moving: false,
        },
        socketFactory: () => socket,
        ...overrides,
    };
}

function roomJoinedMessage(userId: number): ServerToClientMessage {
    return {
        message: {
            $case: "roomJoinedMessage",
            roomJoinedMessage: RoomJoinedMessage.fromPartial({ currentUserId: userId }),
        },
    };
}

function userJoined(userId: number, name: string): ServerToClientMessage {
    return {
        message: {
            $case: "batchMessage",
            batchMessage: {
                event: "",
                payload: [
                    {
                        message: {
                            $case: "userJoinedMessage",
                            userJoinedMessage: UserJoinedMessage.fromPartial({
                                userId,
                                name,
                                userUuid: `u-${userId}`,
                                position: { x: 100, y: 100, direction: 0, moving: false },
                                characterTextures: [],
                            }),
                        },
                    },
                ],
            },
        },
    };
}

function chatUpdate(userId: number, message: string, type = SayMessageType.SpeechBubble): ServerToClientMessage {
    return {
        message: {
            $case: "batchMessage",
            batchMessage: {
                event: "",
                payload: [
                    {
                        message: {
                            $case: "playerDetailsUpdatedMessage",
                            playerDetailsUpdatedMessage: {
                                userId,
                                details: SetPlayerDetailsMessage.fromPartial({
                                    sayMessage: { message, type },
                                }),
                            },
                        },
                    },
                ],
            },
        },
    };
}

interface FakeBridge {
    url: string;
    requests: Array<Record<string, unknown>>;
    close: () => Promise<void>;
}

async function startFakeBridge(reply = "Hello, Alice!", status = 200): Promise<FakeBridge> {
    const requests: Array<Record<string, unknown>> = [];
    const server: Server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += String(chunk)));
        req.on("end", () => {
            requests.push(JSON.parse(body || "{}") as Record<string, unknown>);
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify({ reply }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") {
        throw new Error("fake bridge failed to bind");
    }
    return {
        url: `http://127.0.0.1:${address.port}`,
        requests,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

function sayMessages(socket: FakeSocket): Array<{ message: string; type: number }> {
    const out: Array<{ message: string; type: number }> = [];
    for (const sent of socket.sentMessages) {
        const inner = sent.message;
        if (inner?.$case === "setPlayerDetailsMessage") {
            const say = inner.setPlayerDetailsMessage.sayMessage;
            if (say) {
                out.push({ message: say.message, type: say.type });
            }
        }
    }
    return out;
}

describe("chat", () => {
    it("replies to a player's room chat through the bridge, with the think delay applied", async () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));
        socket.open();

        const bridge = await startFakeBridge("Hello, Alice!");
        const stop = startChat(bot, {
            bridgeUrl: bridge.url,
            roomId: "/_/global/maps.workadventure.localhost/starter/map.json",
            thinkDelayMs: 100,
            minReplyDelayMs: 60_000, // only one reply in this test
            bubbleClearMs: 200,
        });

        socket.receive(roomJoinedMessage(2)); // bot is user 2
        socket.receive(userJoined(1, "Alice"));

        const t0 = Date.now();
        socket.receive(chatUpdate(1, "hi zackary"));

        await vi.waitFor(
            () => {
                const says = sayMessages(socket);
                expect(says.some((s) => s.message === "Hello, Alice!")).toBe(true);
                expect(Date.now() - t0).toBeGreaterThanOrEqual(100);
            },
            { timeout: 3000 },
        );
        expect(bridge.requests).toHaveLength(1);
        expect(bridge.requests[0]).toMatchObject({
            roomId: "/_/global/maps.workadventure.localhost/starter/map.json",
            fromName: "Alice",
            text: "hi zackary",
            players: ["Alice"],
        });

        // The bubble clears a moment later.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(sayMessages(socket).some((s) => s.message === "")).toBe(true);

        stop();
        await bridge.close();
    });

    it("does not reply to itself", async () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));
        socket.open();

        const bridge = await startFakeBridge();
        const stop = startChat(bot, {
            bridgeUrl: bridge.url,
            roomId: "r",
            thinkDelayMs: 10,
            minReplyDelayMs: 10,
        });

        socket.receive(roomJoinedMessage(2));
        socket.receive(userJoined(1, "Alice"));

        socket.receive(chatUpdate(2, "hi zackary")); // from user 2 = the bot

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(sayMessages(socket)).toEqual([]);
        expect(bridge.requests).toHaveLength(0);

        stop();
        await bridge.close();
    });

    it("ignores empty bubbles and thinking clouds", async () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));
        socket.open();

        const bridge = await startFakeBridge();
        const stop = startChat(bot, {
            bridgeUrl: bridge.url,
            roomId: "r",
            thinkDelayMs: 10,
            minReplyDelayMs: 10,
        });

        socket.receive(roomJoinedMessage(2));
        socket.receive(userJoined(1, "Alice"));

        socket.receive(chatUpdate(1, "", SayMessageType.SpeechBubble));
        socket.receive(chatUpdate(1, "thinking...", SayMessageType.ThinkingCloud));

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(bridge.requests).toHaveLength(0);
        expect(sayMessages(socket)).toEqual([]);

        stop();
        await bridge.close();
    });

    it("rate-limits rapid messages to one reply per interval", async () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));
        socket.open();

        const bridge = await startFakeBridge("hi");
        const stop = startChat(bot, {
            bridgeUrl: bridge.url,
            roomId: "r",
            thinkDelayMs: 10,
            minReplyDelayMs: 60_000, // one token for the whole test
            bubbleClearMs: 50,
        });

        socket.receive(roomJoinedMessage(2));
        socket.receive(userJoined(1, "Alice"));

        for (let i = 0; i < 10; i++) {
            socket.receive(chatUpdate(1, `msg ${i}`));
        }

        await vi.waitFor(() => expect(bridge.requests.length).toBe(1), { timeout: 3000 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(bridge.requests).toHaveLength(1); // 9 dropped, no queueing

        stop();
        await bridge.close();
    });

    it("does not reply when the bridge errors", async () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));
        socket.open();

        const bridge = await startFakeBridge("", 500);
        const errors: unknown[] = [];
        const stop = startChat(bot, {
            bridgeUrl: bridge.url,
            roomId: "r",
            thinkDelayMs: 10,
            minReplyDelayMs: 10,
            onError: (err) => errors.push(err),
        });

        socket.receive(roomJoinedMessage(2));
        socket.receive(userJoined(1, "Alice"));

        socket.receive(chatUpdate(1, "hi"));
        await vi.waitFor(() => expect(errors.length).toBe(1), { timeout: 3000 });
        expect(sayMessages(socket)).toEqual([]);

        stop();
        await bridge.close();
    });

    describe("name targeting", () => {
        async function setupTargeted(overrides: { botName: string; primary?: boolean; peerNames?: string[] }) {
            const socket = new FakeSocket();
            const bot = connectBot(makeOptions(socket, { name: overrides.botName }));
            socket.open();
            const bridge = await startFakeBridge("hi there");
            const stop = startChat(bot, {
                bridgeUrl: bridge.url,
                roomId: "r",
                thinkDelayMs: 10,
                minReplyDelayMs: 10,
                botName: overrides.botName,
                peerNames: overrides.peerNames ?? [],
                primary: overrides.primary ?? false,
            });
            socket.receive(roomJoinedMessage(2));
            socket.receive(userJoined(1, "Alice"));
            return { socket, bot, bridge, stop };
        }

        it("answers only when addressed by name, plus unaddressed messages when primary", async () => {
            const { socket, bridge, stop } = await setupTargeted({
                botName: "Zackary",
                primary: true,
                peerNames: ["Wally"],
            });

            socket.receive(chatUpdate(1, "hi zackary!")); // addressed to me
            await vi.waitFor(() => expect(bridge.requests.length).toBe(1), { timeout: 3000 });

            socket.receive(chatUpdate(1, "hi wally!")); // addressed to a sibling: skipped
            socket.receive(chatUpdate(1, "hello everyone")); // unaddressed: primary takes it
            await vi.waitFor(() => expect(bridge.requests.length).toBe(2), { timeout: 3000 });
            await new Promise((resolve) => setTimeout(resolve, 200));

            expect(bridge.requests).toHaveLength(2);
            expect(bridge.requests.map((r) => r.text)).toEqual(["hi zackary!", "hello everyone"]);
            expect(bridge.requests[0]).toMatchObject({ selfName: "Zackary", fromName: "Alice" });

            // A sibling bot's reply — even one mentioning our name — must be ignored.
            socket.receive(userJoined(3, "Wally"));
            socket.receive(chatUpdate(3, "I'm Wally, not Zackary! What do you think?"));
            await new Promise((resolve) => setTimeout(resolve, 200));
            expect(bridge.requests).toHaveLength(2);

            stop();
            await bridge.close();
        });

        it("sibling bot stays silent unless it is the one addressed", async () => {
            const { socket, bridge, stop } = await setupTargeted({ botName: "Wally", peerNames: ["Zackary"] });

            socket.receive(chatUpdate(1, "hi zackary!")); // not me: skipped
            socket.receive(chatUpdate(1, "hello")); // unaddressed, not primary: skipped
            await new Promise((resolve) => setTimeout(resolve, 200));
            expect(bridge.requests).toHaveLength(0);
            expect(sayMessages(socket)).toEqual([]);

            socket.receive(chatUpdate(1, "hi wally!")); // addressed to me
            await vi.waitFor(() => expect(bridge.requests.length).toBe(1), { timeout: 3000 });
            expect(bridge.requests[0]).toMatchObject({ selfName: "Wally", text: "hi wally!" });

            // Zackary's chatter must be ignored too.
            socket.receive(userJoined(3, "Zackary"));
            socket.receive(chatUpdate(3, "Hey Wally, thanks for helping out!"));
            await new Promise((resolve) => setTimeout(resolve, 200));
            expect(bridge.requests).toHaveLength(1);

            stop();
            await bridge.close();
        });
    });
});
