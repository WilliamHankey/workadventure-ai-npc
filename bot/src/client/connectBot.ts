import { EventEmitter } from "node:events";
import {
    AnswerMessage,
    apiVersionHash,
    ClientToServerMessage,
    FilterType,
    PositionMessage_Direction,
    QueryMessage,
    ServerToClientMessage,
    SpaceUser,
} from "@workadventure/messages";
import { PusherSocket, type SocketFactory } from "./ws";

export type DirectionString = "up" | "right" | "down" | "left";

export interface Position {
    x: number;
    y: number;
    direction: PositionMessage_Direction | DirectionString;
    moving: boolean;
}

const STRING_DIRECTIONS: Record<DirectionString, PositionMessage_Direction> = {
    up: PositionMessage_Direction.UP,
    right: PositionMessage_Direction.RIGHT,
    down: PositionMessage_Direction.DOWN,
    left: PositionMessage_Direction.LEFT,
};

function normalizeDirection(direction: Position["direction"]): PositionMessage_Direction {
    return typeof direction === "string" ? STRING_DIRECTIONS[direction] : direction;
}

export interface ConnectOptions {
    /** Base pusher URL, e.g. "ws://play:3001". The "/ws/room" path is appended. */
    wsUrl: string;
    /** Room URL accepted by the pusher, e.g. "/_/global/maps.workadventure.localhost/starter/map.json". */
    roomId: string;
    /** In-world display name. */
    name: string;
    /** Initial position + facing in map pixels. */
    position: Position;
    characterTextureIds?: string[];
    companionTextureId?: string;
    tabId?: string;
    /**
     * WorkAdventure auth token (JWT minted by the pusher after OIDC login).
     * Passed to the pusher as the WebSocket *subprotocol* — exactly how the
     * browser authenticates. Without it the bot is an anonymous entity the back
     * cannot place in a communication Space.
     /** WorkAdventure auth token (JWT minted by the pusher after OIDC login). */
     authToken?: string;
     /**
      * Matrix chat id (e.g. "@zackary_workadventure.localhost:matrix.workadventure.localhost").
      * Without it the roster row renders the bot as "unauthorized"/not-connected.
      * If omitted but matrixUserId + matrixServerUrl are supplied, it is derived
      * exactly like the pusher does (`@<bare>:<MATRIX_DOMAIN>`).
      */
     chatID?: string;
     /** Matrix bare user id (used to derive chatID when chatID is absent). */
     matrixUserId?: string;
     /** Matrix server URL (used to derive chatID when chatID is absent). */
     matrixServerUrl?: string;
     /** Test seam: inject a fake socket instead of opening a real connection. */
     socketFactory?: SocketFactory;
     }

export type BotEvents = {
    message: (message: ServerToClientMessage) => void;
    error: (error: Error) => void;
    close: (code: number, reason: string) => void;
};

/**
 * A headless in-world player: connects to the pusher over the same
 * FrontToPusherWebSocketMessage wire format the browser front uses, joins the
 * room, and forwards every ServerToClientMessage to subscribers.
 */
export class BotConnection extends EventEmitter {
    connected = false;
    userUuid: string | undefined;
    private readonly socket: PusherSocket;
    private readonly viewport: { left: number; top: number; right: number; bottom: number };
    /** Numeric WA userId assigned by the back once the room is joined. */
    userId: number | undefined;
    /** Display name (echoed back from roomJoinedMessage / passed in options). */
    name: string;
    /** Full room URL the bot connected to (used for SpaceUser.playUri). */
    roomUrl: string;
    /** Pending WebSocket queries, keyed by query id, awaiting their answer. */
    private queryId = 1;
    private readonly pendingQueries = new Map<
        number,
        { resolve: (answer: unknown) => void; reject: (err: Error) => void }
    >();

    constructor(options: ConnectOptions) {
        super();

        // Derive the Matrix chatID the same way the pusher does
        // (MatrixProvider.getMatrixIdFromEmail: "@" + bareMatrixId + ":" + MATRIX_DOMAIN),
        // so the roster row shows the bot as a connected/authorized user.
        let chatID = options.chatID ?? "";
        if (!chatID && options.matrixUserId && options.matrixServerUrl) {
            try {
                const domain = new URL(options.matrixServerUrl).host;
                chatID = `@${options.matrixUserId}:${domain}`;
            } catch {
                chatID = "";
            }
        }

        const params = new URLSearchParams({
            roomId: options.roomId,
            version: apiVersionHash, // "dev" in dev builds; the pusher rejects mismatches
            chatID,
            roomName: "",
            cameraState: "false",
            microphoneState: "false",
            // Stable per bot session; the back kills duplicates keyed on `userUuid_tabId`
            // (anonymous uuid is "" for everyone, so a colliding tabId silently replaces
            // another bot's connection).
            tabId: options.tabId ?? crypto.randomUUID(),
        });
        for (const texture of options.characterTextureIds ?? []) {
            params.append("characterTextureIds", texture);
        }
        if (options.companionTextureId) {
            params.set("companionTextureId", options.companionTextureId);
        }

        const url = `${options.wsUrl.replace(/\/+$/, "")}/ws/room?${params.toString()}`;
        // The pusher authenticates a connection via the WebSocket *subprotocol*
        // (see PusherRoomSocketController: it reads sec-websocket-protocol as the
        // token). The browser passes its WA authToken here; the bot must do the
        // same so the back treats it as a real, authenticated user.
        const protocols = options.authToken ? [options.authToken] : [];
        this.socket = new PusherSocket({
            url,
            protocols,
            socketFactory: options.socketFactory,
        });
        this.name = options.name;
        this.roomUrl = options.roomId;
        this.viewport = {
            left: options.position.x - 960,
            top: options.position.y - 540,
            right: options.position.x + 960,
            bottom: options.position.y + 540,
        };

        this.socket.on("open", () => {
            this.send({
                message: {
                    $case: "joinRoomFrontMessage",
                    joinRoomFrontMessage: {
                        name: options.name,
                        positionMessage: {
                            x: options.position.x,
                            y: options.position.y,
                            direction: normalizeDirection(options.position.direction),
                            moving: options.position.moving,
                        },
                        viewportMessage: this.viewport,
                        // AvailabilityStatus.ONLINE
                        availabilityStatus: 1,
                    },
                },
            });
        });

        this.socket.on("message", (message: ServerToClientMessage) => {
            this.handleMessage(message);
            this.emit("message", message);
        });
        this.socket.on("error", (error: Error) => this.emit("error", error));
        this.socket.on("close", (code: number, reason: string) => this.emit("close", code, reason));
    }

    send(message: ClientToServerMessage): void {
        this.socket.send(message);
    }

    /**
     * Announces a position change, echoing the join viewport (the pusher uses
     * the viewport to keep zone subscriptions aligned with movement).
     */
    sendUserMoves(position: { x: number; y: number; direction: PositionMessage_Direction; moving: boolean }): void {
        this.send({
            message: {
                $case: "userMovesMessage",
                userMovesMessage: {
                    position: {
                        x: position.x,
                        y: position.y,
                        direction: position.direction,
                        moving: position.moving,
                    },
                    viewport: this.viewport,
                },
            },
        });
    }

    /**
     * Send a WebSocket queryMessage and resolve with the matching answerMessage.
     * Used for joinSpaceQuery (which returns the back-assigned spaceUserId).
     */
    query(query: QueryMessage["query"]): Promise<AnswerMessage["answer"]> {
        const id = this.queryId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingQueries.delete(id);
                reject(new Error(`query ${id} timed out`));
            }, 10_000);
            this.pendingQueries.set(id, {
                resolve: (answer) => {
                    clearTimeout(timer);
                    resolve(answer as AnswerMessage["answer"]);
                },
                reject: (err) => {
                    clearTimeout(timer);
                    reject(err);
                },
            });
            this.send({
                message: {
                    $case: "queryMessage",
                    queryMessage: { id, query },
                },
            } as ClientToServerMessage);
        });
    }

    /** Join a communication Space over the WebSocket (mirrors the front's emitJoinSpace). */
    async joinSpace(
        spaceName: string,
        filterType: FilterType,
        propertiesToSync: string[],
    ): Promise<string> {
        const answer = await this.query({
            $case: "joinSpaceQuery",
            joinSpaceQuery: { spaceName, filterType, propertiesToSync },
        });
        if (!answer || answer.$case !== "joinSpaceAnswer") {
            throw new Error(`Unexpected joinSpace answer: ${JSON.stringify(answer)}`);
        }
        return answer.joinSpaceAnswer.spaceUserId;
    }

    /** Register this bot as a Space *watcher* (triggers the back to send the space user list). */
    addSpaceFilter(spaceName: string): void {
        this.send({
            message: {
                $case: "addSpaceFilterMessage",
                addSpaceFilterMessage: { spaceFilterMessage: { spaceName } },
            },
        });
    }

    /**
     * Update this bot's SpaceUser fields (e.g. availabilityStatus / microphone).
     * The front does this via Space.emitUpdateUser; sending it makes the back
     * treat the bot as a full member of the space (needed so the bot is counted
     * as a LiveKit participant in the bubble room, giving it an audio window and
     * a seat for the voice agent to publish into).
     */
    updateSpaceUserFields(spaceName: string, spaceUserId: string, fields: Partial<SpaceUser>): void {
        this.send({
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName,
                    user: SpaceUser.fromPartial({ ...fields, spaceUserId }),
                    updateMask: Object.keys(fields),
                },
            },
        });
    }

    /** Unregister this bot as a Space watcher. */
    removeSpaceFilter(spaceName: string): void {
        this.send({
            message: {
                $case: "removeSpaceFilterMessage",
                removeSpaceFilterMessage: { spaceFilterMessage: { spaceName } },
            },
        });
    }

    /** Register this bot as a Space user (pusher forwards as addSpaceUserQuery). */
    addSpaceUser(spaceName: string, user: Partial<SpaceUser>): void {
        const spaceUserId = user.spaceUserId;
        if (!spaceUserId) {
            throw new Error("addSpaceUser requires spaceUserId");
        }
        this.send({
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: {
                    spaceName,
                    user: SpaceUser.fromPartial(user),
                },
            },
        });
    }

    /** Register/update this bot as a Space user (pusher forwards as addSpaceUserQuery). */
    updateSpaceUser(spaceName: string, user: Partial<SpaceUser>): void {
        const spaceUserId = user.spaceUserId;
        if (!spaceUserId) {
            throw new Error("updateSpaceUser requires spaceUserId");
        }
        this.send({
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName,
                    user: SpaceUser.fromPartial(user),
                    updateMask: Object.keys(user),
                },
            },
        });
    }

    /** Leave a communication Space. */
    leaveSpace(spaceName: string): void {
        this.send({
            message: {
                $case: "leaveSpaceQuery",
                leaveSpaceQuery: { spaceName },
            },
        });
    }

    close(): void {
        this.socket.close();
    }

    /** Handle a LiveKit invitation / DM (delivered via the space's private event channel). */
    onPrivateEvent?: (spaceName: string, event: unknown) => void;

    private handleMessage(message: ServerToClientMessage): void {
        const inner = message.message;
        if (inner?.$case === "batchMessage") {
            // The pusher drops clients that don't answer its application-level ping
            // (it arrives inside a batch payload, like every room event).
            for (const item of inner.batchMessage.payload) {
                if (item.message?.$case === "pingMessage") {
                    // The pusher expects an echo: the client oneof has no pongMessage —
                    // the front replies to a ping with another pingMessage.
                    this.send({ message: { $case: "pingMessage", pingMessage: {} } });
                    return;
                }
            }
        }
        if (inner?.$case === "privateEventMessage") {
            const ev = inner.privateEventMessage;
            this.onPrivateEvent?.(ev?.spaceName ?? "", ev?.spaceEvent);
            return;
        }
        if (inner?.$case === "roomJoinedMessage") {
            const joined = inner.roomJoinedMessage;
            if (joined?.currentUserId !== undefined && joined.currentUserId !== 0) {
                this.userUuid = String(joined.currentUserId);
                this.userId = joined.currentUserId;
            }
            this.connected = true;
        }
        if (inner?.$case === "answerMessage") {
            const answer = inner.answerMessage;
            if (answer?.id !== undefined) {
                const pending = this.pendingQueries.get(answer.id);
                if (pending) {
                    this.pendingQueries.delete(answer.id);
                    if (answer.answer?.$case === "error") {
                        pending.reject(new Error(answer.answer.error.message ?? "query error"));
                    } else {
                        pending.resolve(answer.answer);
                    }
                }
            }
        }
    }
}

export function connectBot(options: ConnectOptions): BotConnection {
    return new BotConnection(options);
}

export { PositionMessage_Direction as Direction }; // re-exported for external callers