import { describe, expect, it } from "vitest";
import type { ServerToClientMessage, SubMessage } from "@workadventure/messages";
import {
    PositionMessage_Direction,
    RoomJoinedMessage,
    UserJoinedMessage,
    VariableMessage,
} from "@workadventure/messages";
import { presenceEventFromBatchItem, presenceEventFromMessage } from "../src/presence/presenceEvent";

function wire(partial: Partial<ServerToClientMessage>): ServerToClientMessage {
    return partial as ServerToClientMessage;
}

function sub(item: SubMessage["message"]): SubMessage {
    return { message: item };
}

describe("presenceEventFromMessage", () => {
    it("maps a batch of presence events to events, in order", () => {
        const msg = wire({
            message: {
                $case: "batchMessage",
                batchMessage: {
                    event: "some event",
                    payload: [
                        sub({
                            $case: "userJoinedMessage",
                            userJoinedMessage: UserJoinedMessage.fromPartial({
                                userId: 7,
                                userUuid: "uuid-7",
                                name: "Zackary",
                                position: { x: 12, y: 34, direction: PositionMessage_Direction.DOWN, moving: false },
                                characterTextures: [{ id: "male1" }],
                            }),
                        }),
                        sub({
                            $case: "userMovedMessage",
                            userMovedMessage: {
                                userId: 7,
                                position: { x: 50, y: 60, direction: PositionMessage_Direction.LEFT, moving: true },
                            },
                        }),
                        sub({ $case: "userLeftMessage", userLeftMessage: { userId: 7 } }),
                    ],
                },
            },
        });
        expect(presenceEventFromMessage(msg)).toEqual([
            {
                type: "userJoined",
                user: {
                    userId: 7,
                    uuid: "uuid-7",
                    name: "Zackary",
                    position: { x: 12, y: 34, direction: 2, moving: false },
                    characterTextures: ["male1"],
                },
            },
            { type: "userMoved", userId: 7, position: { x: 50, y: 60, direction: 3, moving: true } },
            { type: "userLeft", userId: 7 },
        ]);
    });

    it("ignores non-presence batch items", () => {
        const msg = wire({
            message: {
                $case: "batchMessage",
                batchMessage: {
                    event: "x",
                    payload: [
                        sub({ $case: "emoteEventMessage", emoteEventMessage: { actorUserId: 999, emote: "wave" } }),
                        sub({ $case: "pingMessage", pingMessage: {} }),
                    ],
                },
            },
        });
        expect(presenceEventFromMessage(msg)).toEqual([]);
    });

    it("maps RoomJoinedMessage to a selfJoined event", () => {
        const msg = wire({
            message: {
                $case: "roomJoinedMessage",
                roomJoinedMessage: RoomJoinedMessage.fromPartial({ currentUserId: 2 }),
            },
        });
        expect(presenceEventFromMessage(msg)).toEqual([{ type: "selfJoined", userId: 2 }]);
    });

    it("returns [] for unrelated messages", () => {
        const msg = wire({ message: { $case: "teleportMessageMessage", teleportMessageMessage: {} as never } });
        expect(presenceEventFromMessage(msg)).toEqual([]);
    });
});

describe("presenceEventFromBatchItem", () => {
    it("returns undefined for unknown items", () => {
        expect(
            presenceEventFromBatchItem(sub({ $case: "variableMessage", variableMessage: VariableMessage.fromPartial({}) })),
        ).toBeUndefined();
    });
});