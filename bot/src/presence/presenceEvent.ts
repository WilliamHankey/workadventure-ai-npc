import type { ServerToClientMessage, SubMessage } from "@workadventure/messages";
import type { PresenceEvent, PresencePosition } from "./presenceReducer";

function positionOf(position: { x: number; y: number; direction: number; moving: boolean }): PresencePosition {
    return {
        x: position.x,
        y: position.y,
        direction: position.direction,
        moving: position.moving,
    };
}

/**
 * Maps a single batch payload item to a presence event, or undefined for
 * items that do not affect presence.
 */
export function presenceEventFromBatchItem(item: SubMessage): PresenceEvent | undefined {
    const inner = item.message;
    if (!inner) {
        return undefined;
    }
    switch (inner.$case) {
        case "userJoinedMessage": {
            const m = inner.userJoinedMessage;
            if (!m.position) {
                return undefined;
            }
            return {
                type: "userJoined",
                user: {
                    userId: m.userId,
                    uuid: m.userUuid,
                    name: m.name,
                    position: positionOf(m.position),
                    characterTextures: m.characterTextures.map((t) => t.id),
                },
            };
        }
        case "userMovedMessage": {
            const m = inner.userMovedMessage;
            if (!m.position) {
                return undefined;
            }
            return { type: "userMoved", userId: m.userId, position: positionOf(m.position) };
        }
        case "userLeftMessage":
            return { type: "userLeft", userId: inner.userLeftMessage.userId };
        default:
            return undefined;
    }
}

/**
 * Maps a server→client wire message to presence events.
 *
 * Presence updates ride inside `batchMessage` (the back batches room events
 * into `SubMessage[]`); `roomJoinedMessage` carries our own user id.
 */
export function presenceEventFromMessage(message: ServerToClientMessage): PresenceEvent[] {
    const inner = message.message;
    if (!inner) {
        return [];
    }
    if (inner.$case === "batchMessage") {
        const events: PresenceEvent[] = [];
        for (const item of inner.batchMessage.payload) {
            const event = presenceEventFromBatchItem(item);
            if (event) {
                events.push(event);
            }
        }
        return events;
    }
    if (inner.$case === "roomJoinedMessage") {
        return [{ type: "selfJoined", userId: inner.roomJoinedMessage.currentUserId }];
    }
    return [];
}