import { describe, expect, it } from "vitest";
import { connectBot } from "../src/client/connectBot";
import { FakeSocket } from "./helpers/fakeSocket";

describe("connectBot", () => {
    it("returns a handle that is not connected yet", () => {
        const socket = new FakeSocket();
        const handle = connectBot({
            wsUrl: "ws://localhost:1",
            roomId: "/_/global/maps.workadventure.localhost/starter/map.json",
            name: "Zackary",
            position: { x: 0, y: 0, direction: "down", moving: false },
            socketFactory: () => socket,
        });
        expect(handle.connected).toBe(false);
        handle.close();
    });
});