/**
 * Live watch check: joins the starter room and prints presence events,
 * including the userMoved stream of anyone walking nearby (e.g. walk-demo).
 */
import { connectBot } from "../client/connectBot";
import { presenceEventFromMessage } from "../presence/presenceEvent";
import { emptyPresenceState, presenceReducer } from "../presence/presenceReducer";

const wsUrl = process.env.BOT_WS_URL ?? "ws://play:3001";
const roomId =
    process.env.BOT_ROOM_ID ??
    "http://play.workadventure.localhost/_/global/maps.workadventure.localhost/starter/map.json";
const name = process.env.BOT_NAME ?? "Zackary-Watcher";

const bot = connectBot({
    wsUrl,
    roomId,
    name,
    position: { x: 300, y: 200, direction: "down", moving: false },
});

let state = emptyPresenceState();

bot.on("message", (msg) => {
    for (const event of presenceEventFromMessage(msg)) {
        state = presenceReducer(state, event);
        if (event.type === "userMoved") {
            console.log(
                `[watch] MOVED #${event.userId} -> ${event.position.x},${event.position.y} dir=${event.position.direction} moving=${event.position.moving}`,
            );
        } else {
            console.log("[watch]", JSON.stringify(event));
        }
    }
});

bot.on("error", (err) => {
    console.error("[watch] error:", err.message);
});

setTimeout(() => {
    const list = [...state.users.values()].map((u) => `${u.name}#${u.userId}`).join(", ");
    console.log(`[watch] users now (${state.users.size}): ${list || "(none)"}`);
    bot.close();
    process.exit(0);
}, 60_000);