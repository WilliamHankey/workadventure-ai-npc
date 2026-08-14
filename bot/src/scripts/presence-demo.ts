/**
 * Live presence check: join the starter room, apply every wire message to the
 * presence reducer, and print the resulting events + final user list.
 *
 * Run with a browser user present to see userJoined/userMoved/userLeft for them.
 */
import { connectBot } from "../client/connectBot";
import { presenceEventFromMessage } from "../presence/presenceEvent";
import { emptyPresenceState, presenceReducer } from "../presence/presenceReducer";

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

let state = emptyPresenceState();

bot.on("message", (msg) => {
    for (const event of presenceEventFromMessage(msg)) {
        state = presenceReducer(state, event);
        console.log("[presence]", JSON.stringify(event));
        if (event.type === "selfJoined") {
            console.log(`SELF_JOINED userId=${event.userId}`);
        }
    }
});

bot.on("error", (err) => {
    console.error("[presence] error:", err.message);
});

bot.on("close", (code, reason) => {
    console.log(`[presence] socket closed code=${code} reason=${reason}`);
});

setTimeout(() => {
    const list = [...state.users.values()]
        .map((u) => `${u.name}#${u.userId}@${u.position.x},${u.position.y}`)
        .join(" | ");
    console.log(`USERS_NOW (${state.users.size}): ${list || "(none)"}`);
    bot.close();
    process.exit(0);
}, 40_000);

setTimeout(() => {
    console.error("[presence] TIMEOUT: connection never delivered roomJoinedMessage");
    process.exit(2);
}, 45_000);