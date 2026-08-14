import { describe, expect, it } from "vitest";
import {
    PresenceEvent,
    presenceReducer,
    PresenceState,
    PresenceUser,
} from "../src/presence/presenceReducer";

function user(partial: Partial<PresenceUser> = {}): PresenceUser {
    return {
        userId: 1,
        uuid: "u1",
        name: "Alice",
        position: { x: 100, y: 200, direction: 1, moving: false },
        characterTextures: ["male1"],
        ...partial,
    };
}

function emptyState(): PresenceState {
    return { users: new Map(), selfUserId: null };
}

describe("presenceReducer", () => {
    it("adds a user on userJoined", () => {
        const state = presenceReducer(emptyState(), { type: "userJoined", user: user() });
        expect(state.users.get(1)?.name).toBe("Alice");
        expect(state.users.get(1)?.position).toEqual({ x: 100, y: 200, direction: 1, moving: false });
        expect(state.selfUserId).toBeNull();
    });

    it("replaces a user re-joining with the same userId", () => {
        const s1 = presenceReducer(emptyState(), { type: "userJoined", user: user() });
        const s2 = presenceReducer(s1, {
            type: "userJoined",
            user: user({ name: "Alice2", position: { x: 5, y: 6, direction: 0, moving: true } }),
        });
        expect(s2.users.size).toBe(1);
        expect(s2.users.get(1)?.name).toBe("Alice2");
        expect(s2.users.get(1)?.position.x).toBe(5);
    });

    it("updates position on userMoved, keeping other fields", () => {
        const s1 = presenceReducer(emptyState(), { type: "userJoined", user: user() });
        const s2 = presenceReducer(s1, {
            type: "userMoved",
            userId: 1,
            position: { x: 300, y: 400, direction: 3, moving: true },
        });
        expect(s2.users.get(1)?.position).toEqual({ x: 300, y: 400, direction: 3, moving: true });
        expect(s2.users.get(1)?.name).toBe("Alice");
    });

    it("ignores userMoved for unknown users without changing state", () => {
        const s1 = presenceReducer(emptyState(), { type: "userJoined", user: user() });
        const s2 = presenceReducer(s1, { type: "userMoved", userId: 99, position: { x: 1, y: 1, direction: 0, moving: false } });
        expect(s2).toBe(s1);
    });

    it("removes a user on userLeft and userDisconnected", () => {
        const s1 = presenceReducer(emptyState(), { type: "userJoined", user: user() });
        const s2 = presenceReducer(s1, { type: "userLeft", userId: 1 });
        expect(s2.users.size).toBe(0);
        const s3 = presenceReducer(emptyState(), { type: "userJoined", user: user() });
        const s4 = presenceReducer(s3, { type: "userDisconnected", userId: 1 });
        expect(s4.users.size).toBe(0);
    });

    it("records selfUserId on selfJoined", () => {
        const state = presenceReducer(emptyState(), { type: "selfJoined", userId: 42 });
        expect(state.selfUserId).toBe(42);
    });
});