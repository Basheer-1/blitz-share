# Deployment

Blitz Share has two independently deployed parts: the Next.js frontend and the long-running WebSocket signaling service. The signaling service is not deployed as a Vercel Function because it needs a persistent WebSocket server process.

## 1. Deploy signaling on Render

The repository includes a `render.yaml` Blueprint for the signaling service.

1. Sign in to Render and connect the public `Basheer-1/blitz-share` GitHub repository.
2. Create a new Blueprint Instance and select this repository.
3. Review the `blitz-share-signaling` Web Service. Keep the Free plan for hobby/testing use.
4. Set `ALLOWED_ORIGINS` to the exact Vercel frontend origin, for example `https://blitz-share.vercel.app`. Do not include a trailing slash or path. Add additional exact origins as a comma-separated list only when needed.
5. Deploy the service and wait for its health check to pass.

The service health endpoint is `https://YOUR-SERVICE.onrender.com/health`. Its signaling URL is `wss://YOUR-SERVICE.onrender.com/signal`.

## 2. Deploy the frontend on Vercel

1. Import `Basheer-1/blitz-share` into Vercel.
2. Set the Project Root Directory to `apps/web`. Leave the framework as Next.js and use the standard install/build commands.
3. Add the environment variable:
   - `NEXT_PUBLIC_SIGNALING_URL=wss://YOUR-SERVICE.onrender.com/signal`
4. Deploy the frontend.
5. If the Vercel deployment URL changes, update Render's `ALLOWED_ORIGINS` to the exact production origin and redeploy/restart the signaling service.

The app rejects a non-secure `ws://` signaling URL when the frontend is served over HTTPS.

## 3. Verify the deployment

- Open the Render `/health` endpoint and confirm it returns HTTP 200 with `status: ok`.
- Open the Vercel frontend and create a share link.
- Open the link in a second browser/device and verify both peers connect.
- Transfer a small file and compare the saved file.
- Test a receiver reload with a committed checkpoint, then rejoin within the five-minute reservation grace period and resume using the original sender file.
- Confirm the Render service's `ALLOWED_ORIGINS` exactly matches the browser's `Origin` header.

## Free-tier limitations

Render Free web services accept WebSocket connections, but spin down after 15 minutes without inbound HTTP requests or WebSocket messages. Blitz Share sends a signaling heartbeat every 30 seconds while a session is open so an active room normally remains awake. A sleeping service takes about a minute to wake on the next request/connection. Free services can also restart, and their local process memory is not durable.

Room reservations live only in signaling-process memory. A Render restart, redeploy, or spin-down loses active room reservations; the receiver's OPFS checkpoint remains in that browser, but the same room cannot be rejoined after the signaling state is lost. A free Render service is suitable for a hobby/demo deployment, not a production availability guarantee. The free service also has monthly instance-hour and bandwidth limits.

For a production deployment, use an always-on signaling instance and durable room-reservation storage (or explicitly accept that transfers cannot survive signaling restarts), configure TURN, and run real-device crash/reconnect tests.
