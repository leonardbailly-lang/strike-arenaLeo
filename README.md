# Strike Arena Online

The game plus a tiny room server, so anyone with the link can play together. No Claude account needed.

## Put it online (free)
1. Create a new GitHub repository and upload everything in this folder (keep `public/`, `server.js`, `package.json`, `render.yaml`).
2. On render.com: New > Web Service > connect that repo. It reads `render.yaml`, so just press Deploy.
3. Open the `https://....onrender.com` link. In the game: Online > Create room > send the 4-letter code (or the link) to friends.

Free Render services sleep after ~15 min idle; the first visit afterwards takes about 30 s to wake. Rooms live in memory, so a restart empties them.

## Run locally
    npm install
    npm start        # http://localhost:3000

Everything the game sends goes through `public/shim.js` (WebSocket to `/ws`).

## Online rooms
The room host (whoever created the room) picks:
- Mode: Bomb defusal (default, normal rounds, buy menu, plant and defuse) or Team deathmatch.
- Bots: fill each team with bots up to 5v5, or players only.
- Teams: friends on opposite teams, or friends together (Counter-Terrorists or Terrorists).
The first player in a match runs the bots; if they leave, the next player takes over.
