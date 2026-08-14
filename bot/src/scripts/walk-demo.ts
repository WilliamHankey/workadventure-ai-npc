/**
 * Live walk demo: joins the starter room and walks a closed loop around the
 * spawn (120px square), announcing every step via userMovesMessage.
 *
 * With BOT_LOOP=1 it walks forever and reconnects after any socket close —
 * use this to park "Zackary" in the world for browser watching.
 */
import { connectBot } from "../client/connectBot";
import { startChat } from "../client/chat";
import { SpaceConnection } from "../client/spaceConnection";
import { oidcLogin } from "../client/oidcLogin";
import { startListenConfirm } from "../client/listenConfirm";
import { SayMessageType } from "@workadventure/messages";
import { WaypointWalker } from "../movement/movementLoop";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const wsUrl = process.env.BOT_WS_URL ?? "ws://play:3001";
// The pusher WebSocket `roomId` param expects the FULL http(s) room URL
// (e.g. "http://play.workadventure.localhost/_/global/...").
const roomId =
    process.env.BOT_ROOM_ID ??
    "http://play.workadventure.localhost/_/global/maps.workadventure.localhost/starter/map.json";
const name = process.env.BOT_NAME ?? "Zackary";
const loop = process.env.BOT_LOOP === "1";
// When set to "0" the bot stays a spatial-only entity (legacy behaviour) and
// does NOT join the communication Space. Default: join the space so the bot is
// visible in the proximity roster and shares the player's LiveKit room.
const joinSpace = process.env.BOT_JOIN_SPACE !== "0";
const stand = process.env.BOT_STAND === "1"; // join and stay put (parked at a spot)
const stayAlive = loop || stand;
const bridgeUrl = process.env.BRIDGE_URL; // when set, the bot also chats via the bridge brain
// --- Identity provider credentials (headless OIDC login, option B) ---
// The bot logs in as a REAL WorkAdventure user via the OIDC mock, exactly like
// the browser does. Provide a username/password that exists in the mock's
// USERS_CONFIGURATION_INLINE (docker-compose.yaml). Leave BOT_OIDC_USERNAME
// unset to fall back to anonymous (not recommended — anonymous bots cannot join
// the proximity Space).
const oidcUsername = process.env.BOT_OIDC_USERNAME;
const oidcPassword = process.env.BOT_OIDC_PASSWORD ?? "pwd";
const oidcPusherUrl = process.env.BOT_OIDC_PUSHER_URL ?? "http://play.workadventure.localhost";
const oidcIssuerUrl = process.env.BOT_OIDC_ISSUER_URL ?? "http://oidc.workadventure.localhost";
// A default Woka design chosen from the catalog (the front's default when the
// room provides one). Override with BOT_WOKA.
const woka = process.env.BOT_WOKA ?? process.env.BOT_CHARACTER_TEXTURE ?? "";
const spawn = {
    x: Number(process.env.BOT_X ?? "548"),
    y: Number(process.env.BOT_Y ?? "315"),
};

const route = [
    { x: spawn.x + 120, y: spawn.y },
    { x: spawn.x + 120, y: spawn.y + 120 },
    { x: spawn.x, y: spawn.y + 120 },
    { x: spawn.x, y: spawn.y },
];

// Stable across reconnects so the back treats it as the same tab, not a duplicate.
const tabId = crypto.randomUUID();

function startBot(): void {
    // Perform the headless OIDC login so the bot is a REAL authenticated WA user.
    // This mirrors the browser: authorize -> submit credentials -> exchange code
    // at the pusher -> receive a WA authToken, which we then pass as the WS
    // subprotocol. Without it the back treats the bot as anonymous and refuses to
    // place it in the proximity Space.
    const characterTextureIds = woka ? [woka] : [];

    const doConnect = (authToken?: string, matrixUserId?: string, matrixServerUrl?: string) => {
        const bot = connectBot({
            wsUrl,
            roomId,
            name,
            tabId,
            authToken,
            matrixUserId,
            matrixServerUrl,
            characterTextureIds: characterTextureIds.length ? characterTextureIds : undefined,
            position: { ...spawn, direction: "down", moving: false },
        });

        let started = false;

        if (bridgeUrl) {
            const peerNames = (process.env.BOT_PEERS ?? "")
                .split(",")
                .map((peer) => peer.trim())
                .filter(Boolean);
            startChat(bot, {
                bridgeUrl,
                roomId,
                botName: name,
                peerNames,
                primary: process.env.BOT_PRIMARY === "1",
            });
            console.log(`[chat] brain via ${bridgeUrl}${peerNames.length > 0 ? `; peers: ${peerNames.join(", ")}` : ""}`);
        }

        const walker = new WaypointWalker({
            start: spawn,
            waypoints: route,
            speed: 60,
            tickMs: 200,
            onStep: (step) => bot.sendUserMoves(step),
            onComplete: () => {
                if (loop) {
                    console.log("[walk] lap complete — looping");
                    walker.reset();
                    walker.start();
                } else {
                    console.log("WALK_COMPLETE");
                    setTimeout(() => {
                        bot.close();
                        process.exit(0);
                    }, 3000);
                }
            },
        });

        let space: SpaceConnection | undefined;

        bot.on("message", (msg) => {
            if (!started && msg.message?.$case === "roomJoinedMessage") {
                started = true;
                // Publish our WA userId so the host-side voice agent (bot/voice/)
                // can claim this character in the LiveKit room.
                const userId = msg.message.roomJoinedMessage.currentUserId;
                if (userId !== undefined) {
                    try {
                        writeFileSync(join(process.cwd(), "voice", `.userid-${name.toLowerCase()}.txt`), String(userId));
                    } catch (err) {
                        console.error(`[stand] could not write userid file:`, err);
                    }
                }
                // Join the communication Space so the bot is a member of the player's
                // proximity space (roster, audio window, shared LiveKit room). This
                // mirrors what the browser front does automatically. We also register
                // the bot as a Space *user* (addSpaceUserQuery) so it appears in the
                // proximity roster — not just as a space watcher.
                if (joinSpace) {
                    space = new SpaceConnection(bot, {
                        // Join the proximity (bubble) space too, so the bot receives bubble
                        // chat / DMs and becomes a member of the bubble's LiveKit audio room
                        // (giving it an audio window and a seat for the voice agent to sing into).
                        joinProximity: true,
                        onPrivateEvent: (spaceName, event) => {
                            const ev = event as { $case?: string; livekitInvitationMessage?: { token?: string; serverUrl?: string } };
                            if (ev?.$case === "livekitInvitationMessage") {
                                console.log(
                                    `[space] LiveKit invite for "${spaceName}": serverUrl=${ev.livekitInvitationMessage?.serverUrl}`,
                                );
                            }
                        },
                    });
                    // join() is async (awaits the joinSpaceQuery answer); fire and forget.
                    space.join().catch((err) => console.error("[space] join failed:", err.message));
                }

                // Optional: this NPC confirms, in-world, that the singing NPC is
                // actually live (mirrors the assistant's offline listener probe).
                // Set BOT_LISTEN_CONFIRM=1 on Wally; he will speak a confirmation
                // bubble once he verifies voice-<anchor> is publishing audio.
                if (process.env.BOT_LISTEN_CONFIRM === "1" && process.env.BOT_LISTEN_ANCHOR) {
                    const anchor = process.env.BOT_LISTEN_ANCHOR;
                    const confirmLine =
                        process.env.BOT_LISTEN_CONFIRM_LINE ??
                        `Hey, I can hear ${anchor === "wally" ? "Wally" : "Zackary"} singing over here!`;
                    startListenConfirm({
                        anchor,
                        onHeard: () => {
                            console.log(`[listenConfirm] ${name} confirming: "${confirmLine}"`);
                            bot.send({
                                message: {
                                    $case: "setPlayerDetailsMessage",
                                    setPlayerDetailsMessage: {
                                        sayMessage: { message: confirmLine, type: SayMessageType.SpeechBubble },
                                    },
                                },
                            });
                        },
                    });
                    console.log(`[listenConfirm] watching for singing anchor "${anchor}"`);
                }
                if (stand) {
                    console.log(`[stand] joined as ${name} at (${spawn.x}, ${spawn.y}) — staying put`);
                } else {
                    console.log(`[walk] joined as ${name}; walking ${route.length} waypoints`);
                    walker.start();
                }
            }
        });

        bot.on("error", (err) => {
            console.error("[walk] error:", err.message);
        });

        bot.on("close", (code, reason) => {
            console.log(`[walk] socket closed code=${code} reason=${reason}`);
            space?.leave();
            space = undefined;
            if (stayAlive) {
                console.log("[walk] reconnecting in 3s...");
                setTimeout(startBot, 3000);
            } else {
                process.exit(0);
            }
        });
    };

    if (oidcUsername) {
        console.log(`[oidc] logging in as ${oidcUsername} via ${oidcIssuerUrl}`);
        oidcLogin({
            pusherUrl: oidcPusherUrl,
            oidcUrl: oidcIssuerUrl,
            roomUrl: roomId,
            username: oidcUsername,
            password: oidcPassword,
        })
            .then(({ authToken, matrixUserId, matrixServerUrl }) => {
                console.log(`[oidc] got WA authToken (len ${authToken.length}) — connecting as authenticated user`);
                doConnect(authToken, matrixUserId, matrixServerUrl);
            })
            .catch((err) => {
                console.error(`[oidc] login failed: ${err.message} — falling back to anonymous`);
                doConnect();
            });
    } else {
        console.log("[oidc] no BOT_OIDC_USERNAME set — connecting anonymously");
        doConnect();
    }
}

startBot();