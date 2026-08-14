import { describe, expect, it } from "vitest";
import {
    PositionMessage_Direction,
    RoomJoinedMessage,
    type ServerToClientMessage,
} from "@workadventure/messages";
import { connectBot, type ConnectOptions } from "../src/client/connectBot";
import type { WsLike } from "../src/client/ws";
import { FakeSocket } from "./helpers/fakeSocket";

function makeOptions(
    socket: WsLike,
    overrides: Partial<ConnectOptions> = {},
): ConnectOptions {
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

function roomJoinedMessage(): ServerToClientMessage {
    return {
        message: {
            $case: "roomJoinedMessage",
            roomJoinedMessage: RoomJoinedMessage.fromPartial({ currentUserId: 42 }),
        },
    };
}

describe("connectBot", () => {
    it("sends a JoinRoomFrontMessage with name and position when the socket opens", () => {
        const socket = new FakeSocket();
        connectBot(makeOptions(socket));

        socket.open();

        expect(socket.sentMessages).toHaveLength(1);
        const inner = socket.sentMessages[0]?.message;
        expect(inner?.$case).toBe("joinRoomFrontMessage");
        if (inner?.$case !== "joinRoomFrontMessage") {
            return;
        }
        const join = inner.joinRoomFrontMessage;
        expect(join.name).toBe("Zackary");
        expect(join.positionMessage?.x).toBe(548);
        expect(join.positionMessage?.y).toBe(315);
        expect(join.positionMessage?.direction).toBe(2); // DOWN
        expect(join.positionMessage?.moving).toBe(false);
        expect(join.availabilityStatus).toBe(1); // ONLINE
    });

    it("marks the connection as connected when RoomJoinedMessage arrives", () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));

        socket.open();
        expect(bot.connected).toBe(false);

        socket.receive(roomJoinedMessage());

        expect(bot.connected).toBe(true);
    });

    it("answers pingMessage with a pingMessage", () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));

        socket.open();
        socket.receive({
            message: {
                $case: "batchMessage",
                batchMessage: { event: "", payload: [{ message: { $case: "pingMessage", pingMessage: {} } }] },
            },
        });

        const pong = socket.sentMessages[1]?.message;
        expect(pong?.$case).toBe("pingMessage");
        bot.close();
    });

    it("passes a stable tabId into the connection URL", () => {
        let seenUrl = "";
        const socket = new FakeSocket();
        const bot = connectBot({
            ...makeOptions(socket),
            tabId: "tab-1",
            socketFactory: (url) => {
                seenUrl = url;
                return socket;
            },
        });
        expect(seenUrl).toContain("tabId=tab-1");
        bot.close();
    });

    it("generates a unique tabId per bot by default", () => {
        const urls: string[] = [];
        for (let i = 0; i < 2; i++) {
            const socket = new FakeSocket();
            connectBot({
                ...makeOptions(socket),
                socketFactory: (url) => {
                    urls.push(url);
                    return socket;
                },
            });
        }
        expect(urls[0]).not.toBe(urls[1]);
    });

    it("forwards incoming messages to subscribers", () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));
        const seen: string[] = [];

        bot.on("message", (msg) => {
            seen.push(msg.message?.$case ?? "none");
        });

        socket.open();
        socket.receive(roomJoinedMessage());

        expect(seen).toContain("roomJoinedMessage");
    });

    it("returns a connection that starts disconnected and can be closed", () => {
        const socket = new FakeSocket();
        const bot = connectBot(makeOptions(socket));

        expect(bot.connected).toBe(false);
        bot.close();
        expect(socket.closed).toBe(true);
    });
});