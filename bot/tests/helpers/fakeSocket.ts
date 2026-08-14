import type {
    ClientToServerMessage,
    ServerToClientMessage,
} from "@workadventure/messages";
import {
    FrontToPusherWebSocketMessage,
    PusherToFrontWebSocketMessage,
} from "@workadventure/messages";
import type { WsLike } from "../../src/client/ws";

/**
 * In-memory stand-in for the `ws` socket: captures encoded ClientToServer
 * messages and lets tests push ServerToClient frames back into the bot.
 */
export class FakeSocket implements WsLike {
    readonly sent: Uint8Array[] = [];
    readonly sentMessages: ClientToServerMessage[] = [];
    readonly listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    closed = false;

    on(event: string, listener: (...args: unknown[]) => void): unknown {
        (this.listeners[event] ??= []).push(listener);
        return this;
    }

    send(data: Uint8Array): void {
        this.sent.push(data);
        const frame = FrontToPusherWebSocketMessage.decode(data);
        if (frame.message) {
            this.sentMessages.push(frame.message);
        }
    }

    close(): void {
        this.closed = true;
    }

    /** Simulate the server side: fire the socket "open" event (client joins). */
    open(): void {
        for (const listener of this.listeners["open"] ?? []) {
            listener();
        }
    }

    /** Simulate an inbound ServerToClientMessage from the pusher. */
    receive(message: ServerToClientMessage): void {
        const frame = PusherToFrontWebSocketMessage.encode({
            nonce: 1,
            message,
        }).finish();
        for (const listener of this.listeners["message"] ?? []) {
            listener(frame);
        }
    }
}