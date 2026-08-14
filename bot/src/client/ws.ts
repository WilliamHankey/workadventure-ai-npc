import { EventEmitter } from "node:events";
import WebSocket from "ws";
import {
    ClientToServerMessage,
    FrontToPusherWebSocketMessage,
    PusherToFrontWebSocketMessage,
    ServerToClientMessage,
} from "@workadventure/messages";

/**
 * Minimal surface of a WebSocket we can talk to. The real `ws` client and the
 * test FakeSocket both implement it, so the bot never depends on one library.
 */
export interface WsLike {
    send(data: Uint8Array): void;
    close(): void;
    on(event: string, listener: (...args: any[]) => void): unknown;
}

export type SocketFactory = (url: string, protocols: string[]) => WsLike;

export interface PusherSocketOptions {
    url: string;
    protocols?: string[];
    socketFactory?: SocketFactory;
}

/**
 * Typed wrapper around the raw WebSocket to the pusher.
 *
 * Follows the front's wire format exactly (see bot/docs/wire-facts.md):
 * - outbound: FrontToPusherWebSocketMessage.encode({ nonce, message }).finish()
 * - inbound:  PusherToFrontWebSocketMessage.decode(bytes) -> frame.message
 */
export class PusherSocket extends EventEmitter {
    private readonly socket: WsLike;
    // Nonce starts at 1: the pusher seeds lastReceivedNonce at 0 and drops any
    // frame with nonce <= lastReceivedNonce (the front mirrors this: starts at 1).
    private nonce = 1;

    constructor(options: PusherSocketOptions) {
        super();
        const { url, protocols = [], socketFactory } = options;

        this.socket = socketFactory
            ? socketFactory(url, protocols)
            : (new WebSocket(url, protocols) as unknown as WsLike);

        this.socket.on("message", (dataRaw: unknown) => {
            const bytes = toUint8Array(dataRaw);
            let frame;
            try {
                frame = PusherToFrontWebSocketMessage.decode(bytes);
            } catch (err) {
                this.emit("error", new Error(`invalid pusher frame: ${String(err)}`));
                return;
            }
            this.emit("message", frame.message as ServerToClientMessage);
        });
        this.socket.on("open", () => this.emit("open"));
        this.socket.on("close", (code: number, reason: string) => this.emit("close", code, reason));
        this.socket.on("error", (err: Error) => this.emit("error", err));
    }

    send(message: ClientToServerMessage): void {
        const payload = FrontToPusherWebSocketMessage.encode({
            nonce: this.nonce,
            message,
        }).finish();
        this.nonce += 1;
        this.socket.send(payload);
    }

    close(): void {
        this.socket.close();
    }
}

function toUint8Array(data: unknown): Uint8Array {
    if (data instanceof Uint8Array) {
        return data;
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data);
    }
    // Node `ws` hands us Buffers.
    const buffer = data as Buffer;
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}