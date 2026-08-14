export interface PresencePosition {
    x: number;
    y: number;
    direction: number;
    moving: boolean;
}

export interface PresenceUser {
    userId: number;
    uuid: string;
    name: string;
    position: PresencePosition;
    characterTextures: string[];
}

export interface PresenceState {
    /** Keyed by the server-assigned userId (stable across reconnects within a room). */
    users: Map<number, PresenceUser>;
    selfUserId: number | null;
}

export type PresenceEvent =
    | { type: "selfJoined"; userId: number }
    | { type: "userJoined"; user: PresenceUser }
    | { type: "userMoved"; userId: number; position: PresencePosition }
    | { type: "userLeft"; userId: number }
    | { type: "userDisconnected"; userId: number };

export function emptyPresenceState(): PresenceState {
    return { users: new Map(), selfUserId: null };
}

export function presenceReducer(state: PresenceState, event: PresenceEvent): PresenceState {
    switch (event.type) {
        case "selfJoined":
            return { ...state, selfUserId: event.userId };
        case "userJoined": {
            const users = new Map(state.users);
            users.set(event.user.userId, event.user);
            return { ...state, users };
        }
        case "userMoved": {
            const existing = state.users.get(event.userId);
            if (!existing) {
                return state;
            }
            const users = new Map(state.users);
            users.set(event.userId, { ...existing, position: event.position });
            return { ...state, users };
        }
        case "userLeft":
        case "userDisconnected": {
            if (!state.users.has(event.userId)) {
                return state;
            }
            const users = new Map(state.users);
            users.delete(event.userId);
            return { ...state, users };
        }
    }
}