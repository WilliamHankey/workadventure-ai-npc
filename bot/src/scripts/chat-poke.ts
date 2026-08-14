/**
 * Live chat poke: joins the starter room, sends a room-chat message as a
 * speech bubble (setPlayerDetailsMessage.sayMessage), and prints any
 * sayMessage replies it sees — the fastest way to verify the NPC brain loop
 * from the CLI without a browser.
 *
 * Env:
 *   POKE_TEXT  the message to send (default "hello zackary!")
 *   BOT_NAME   poke identity (default "ChatPoke")
 *   BOT_WS_URL / BOT_ROOM_ID  as usual
 */
import { SetPlayerDetailsMessage, type ServerToClientMessage } from "@workadventure/messages";
import { connectBot } from "../client/connectBot";

const wsUrl = process.env.BOT_WS_URL ?? "ws://play:3001";
const roomId =
    process.env.BOT_ROOM_ID ??
    "http://play.workadventure.localhost/_/global/maps.workadventure.localhost/starter/map.json";
const name = process.env.BOT_NAME ?? "ChatPoke";
const text = process.env.POKE_TEXT ?? "hello zackary!";
const tabId = crypto.randomUUID();
const DURATION_MS = Number(process.env.POKE_DURATION_MS ?? "30000");

const bot = connectBot({
    wsUrl,
    roomId,
    name,
    tabId,
    position: { x: 548, y: 315, direction: "down", moving: false },
});

let selfId: number | null = null;

function handleMessage(message: ServerToClientMessage): void {
    const inner = message.message;
    if (!inner) {
        return;
    }
    if (inner.$case === "roomJoinedMessage") {
        selfId = inner.roomJoinedMessage.currentUserId ?? null;
        console.log(`[poke] joined as userId ${selfId}; sending: "${text}"`);
        bot.send({
            message: {
                $case: "setPlayerDetailsMessage",
                setPlayerDetailsMessage: SetPlayerDetailsMessage.fromPartial({
                    sayMessage: { message: text, type: 0 },
                }),
            },
        });
        return;
    }
    if (inner.$case !== "batchMessage") {
        return;
    }
    for (const item of inner.batchMessage.payload) {
        const sub = item.message;
        if (!sub) {
            continue;
        }
        if (sub.$case === "userJoinedMessage") {
            console.log(`[poke] user joined: ${sub.userJoinedMessage.name} (userId ${sub.userJoinedMessage.userId})`);
            continue;
        }
        if (sub.$case !== "playerDetailsUpdatedMessage") {
            continue;
        }
        const update = sub.playerDetailsUpdatedMessage;
        const say = update.details?.sayMessage;
        if (!say?.message) {
            continue;
        }
        if (selfId !== null && update.userId === selfId) {
            continue; // our own bubble echo
        }
        console.log(`[poke] REPLY from userId ${update.userId}: "${say.message}"`);
    }
}

bot.on("message", handleMessage);
bot.on("error", (err) => console.error("[poke] error:", err.message));
bot.on("close", (code, reason) => {
    console.log(`[poke] socket closed code=${code} reason=${reason}`);
    process.exit(1);
});

console.log(`[poke] joining ${roomId} as ${name}; watching for replies for ${DURATION_MS}ms`);
setTimeout(() => {
    console.log("[poke] done");
    bot.close();
    process.exit(0);
}, DURATION_MS);
