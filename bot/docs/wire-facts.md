# Wire facts — WorkAdventure bot client (local dev stack, 2026-08-11)

Ground truth gathered from the repo at commit a50ab56. If the protocol changes, re-read:
- `play/src/front/Connection/RoomConnection.ts` (client handshake)
- `play/src/pusher/controllers/IoSocketController.ts` (server upgrade/validation)
- `messages/protos/messages.proto` (messages; regenerate `cd messages && npm run ts-proto`)

## 1. WebSocket URL

```
ws://play.workadventure.localhost/ws/room?roomId=<ROOM_URL>&characterTextureIds=<id>&version=dev&chatID=&roomName=<name>&cameraState=false&microphoneState=false&tabId=<bot-tab-id>&screenSharingState=false
```

- Built by the front as `new URL("ws/room", ABSOLUTE_PUSHER_URL)` with protocol http→ws.
- Traefik `play-ws` router (PathPrefix `/ws/`) → pusher container :3001.
- Server `queryValidator` (zod) REQUIRES: `roomId`, `version`, `chatID`, `roomName`, `cameraState`, `microphoneState`, `tabId`. Optional: `characterTextureIds` (string|string[]), `companionTextureId`, `lastCommandId`. Extra params (e.g. `screenSharingState`) are tolerated.
- `roomId` = the **full room URL** — MUST include scheme, e.g. `http://play.workadventure.localhost/_/global/maps.workadventure.localhost/starter/map.json` (START_ROOM_URL in `.env` is the path only; the front interpolates it into `window.location.origin`). A bare path makes the pusher's LocalAdmin `new URL(playUri)` throw → "User cannot access this world".
- **`version` MUST equal `apiVersionHash`** = `"dev"` (dev build; see `libs/messages/src/JsonMessages/ApiVersion.ts`). Wrong version → upgrade rejected (`NEW_VERSION`).
- **Frame nonce**: every client→server frame carries `nonce`; the pusher seeds `lastReceivedNonce = 0` and **silently drops** any frame with `nonce <= lastReceivedNonce`. Start at 1 and increment per message (front starts at 1). A nonce of 0 makes the server eat your join with no error — the #1 bot gotcha. On reconnect, pass the last used nonce as the `lastReceivedNonce` query param (PusherRoomSocketController.ts:200).

## 2. Authentication

- The room JWT is passed as the **WebSocket subprotocol** (front: `subProtocols = [token]`; pusher: `request.token`).
- **Anonymous connections are allowed** when `DISABLE_ANONYMOUS` is falsy (our `.env`): pusher does `if (DISABLE_ANONYMOUS && !tokenData) throw`. → the bot connects with **no subprotocol**.
- With no admin backoffice (`ADMIN_API_URL` empty) the pusher uses **LocalAdmin**: it grants access to any parseable room URL and requires valid character textures. Empty `characterTextureIds` IS valid (local woka service returns `[]` for an empty catalog request; only a missing id sets `isCharacterTexturesValid=false`). `POST /register` does NOT work in this mode (`fetchMemberDataByToken` rejects: "No admin backoffice set!").
- Pusher verification: `jwtTokenManager.verifyJWTToken(token)` (JWT signed with SECRET_KEY).

## 3. First messages (after socket open)

Front sends (see `RoomConnection.emitJoinRoom`):
```
joinRoomFrontMessage {
  name: "<display name>",
  positionMessage: { x, y, direction ("up"|"down"|"left"|"right"), moving: bool },
  viewportMessage: { left, top, right, bottom },   // screen area; bot can send a small box around itself
  availabilityStatus: "..."
}
```
Server replies `RoomJoinedMessage` (check `messages.proto` for fields: userUuid, users, mapUrl, etc.).

## 4. Relevant wire messages (from messages.proto)

- Presence: `UserJoinedMessage`, `UserLeftMessage`, `PositionMessage` (player moved), `UserMovedMessage`
- Chat: `SayMessage` (room chat), `SendUserMessage` (private/whisper)
- Emotes: `EmoteEventMessage` (`EmotePromptMessage` for the prompt UI)
- Follow: `FollowRequestMessage`, `FollowConfirmationMessage`, `FollowAbortMessage`
- Errors/misc: `TokenExpiredMessage`, `DuplicateUserConnectedMessage`, `SilentMessage` (spam mute — see pusher), `PingMessage` (keepalive; the front resets a ping timeout on open — bot should answer/handle Ping as the front does)
- LiveKit call: `LivekitInvitationMessage` carries `{ serverUrl, token }` — the front joins the LiveKit room with those. (Phase 4: find where the pusher/back generate the LiveKit token + room name.)

## 5. Environment / access from the bot

- Bot will run as a compose service on the same network → can reach the pusher at `http://play:3001/ws/room` directly, or via Traefik `ws://play.workadventure.localhost/ws/room`.
- Map JSON (to describe surroundings): `http://maps:80/starter/map.json` (maps container) or the `maps.workadventure.localhost` host.
- Redis: `redis` service (for state persistence, Phase 3).
- Node runtime in dev containers: **v24.18.1**, npm 11.16.0.
- Repo `node_modules` lives on the `wa-node-modules` named volume (Docker Desktop 9p workaround) — run all npm/node commands **inside a container** (`docker compose run`), never on the host.

## 6. Verification commands

```bash
cd /c/Users/wchan/workadventure
# watch pusher accept a join:
docker compose logs -f play | grep -iE "ws/room|FrontController"   # (play service hosts pusher)
# browser check: play.workadventure.localhost + anonymous entry
```