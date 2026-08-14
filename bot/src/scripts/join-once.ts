/**
 * One-shot integration check: connect to the live pusher, join the starter
 * room, and exit as soon as RoomJoinedMessage arrives (or on error/timeout).
 *
 * Usage (inside the compose network):
 *   BOT_WS_URL=ws://play:3001 npx tsx src/scripts/join-once.ts
 */
import { connectBot } from "../client/connectBot";

const wsUrl = process.env.BOT_WS_URL ?? "ws://play:3001";
const roomId =
    process.env.BOT_ROOM_ID ??
    "http://play.workadventure.localhost/_/global/maps.workadventure.localhost/starter/map.json";
const name = process.env.BOT_NAME ?? "Zackary-Debug";

const bot = connectBot({
    wsUrl,
    roomId,
    name,
    position: { x: 548, y: 315, direction: "down", moving: false },
});

bot.on("message", (msg) => {
    const inner = msg.message;
    console.log(`[join-once] msg: $case=${inner?.$case ?? "none"}`);
    if (inner?.$case === "errorScreenMessage") {
        console.log(
            `[join-once] ERROR_SCREEN: ${JSON.stringify(inner.errorScreenMessage)}`,
        );
        process.exit(3);
    }
    if (inner?.$case === "roomJoinedMessage") {
        console.log(
            `[join-once] JOINED room; currentUserId=${inner.roomJoinedMessage.currentUserId} connected=${bot.connected}`,
        );
        bot.close();
        process.exit(0);
    }
});

bot.on("error", (err) => {
    console.error(`[join-once] BOT_ERROR: ${err.message}`);
    process.exit(1);
});

bot.on("close", (code, reason) => {
    console.log(`[join-once] CLOSE code=${code} reason=${reason}`);
});

setTimeout(() => {
    console.error("[join-once] TIMEOUT: no RoomJoinedMessage within 20s");
    process.exit(2);
}, 20_000);