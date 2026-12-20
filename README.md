# PortalTab (2-Window Edition) — Cross-Window Physics Handoff

A two-window physics sandbox built using **pure Vanilla HTML5, CSS3, and ES6+ JavaScript** with zero physics engines or frontend frameworks. Opened side-by-side in two browser windows, PortalTab maps local viewport coordinates into shared desktop space via the **BroadcastChannel API**, detects adjacent edges, glows along the active portal seam, and transfers a slingshot-launched ball seamlessly across windows while reverting edges to solid walls within ~1.2 seconds if a peer closes.

- **Repository:** https://github.com/gowriharshitha9/portaltab-2window
- **Live Demo:** [https://portaltab-2window.vercel.app/]
- **Screen Recording:** [Watch Demo Video](https://drive.google.com/file/d/1f2HohMhAv1mTnYuNCOu1zS1eHiC5W4dp/view?usp=sharing)

---

## How to Run Side-by-Side (2-Window Setup)

1. Open the **Live Demo** URL in **Browser Window 1** and resize it to occupy the left half of your screen (`Win + Left Arrow` on Windows).
2. Open the exact same URL in **Browser Window 2** and snap it to the right half of your screen (`Win + Right Arrow` on Windows).
3. Both windows automatically discover each other via `BroadcastChannel('portaltab-sync')`, display `Connected` in the HUD, and illuminate the shared edge in green.
4. Click and drag anywhere inside either window to slingshot the ball across the glowing portal seam into the neighboring window.

---

## Hackathon README Questions

### Question 01
> What exact values are you sending over BroadcastChannel when the ball crosses over? If Window B is placed slightly lower than Window A on my screen, show me where you adjust the ball's y position so it lines up.

#### 1. Exact Payload Sent Over `BroadcastChannel` (`dispatchBallHandoff`)
When the ball's center crosses an open portal edge, `dispatchBallHandoff(link)` in **`script.js`** converts the ball's local viewport coordinates (`b.x`, `b.y`) into shared desktop screen coordinates (`me.x + b.x`, `me.y + b.y`) and posts this exact message object over `channel`:

```javascript
{
  type: "BALL_HANDOFF",
  fromId: WINDOW_ID,      // Sender window ID (e.g., "A4F91C02")
  toId: link.peer.id,     // Target neighbor window ID (e.g., "8B31E7D4")
  side: link.side,        // Exit edge ("right", "left", "bottom", or "top")
  screenX: screenBallX,   // Shared desktop X coordinate (me.x + b.x)
  screenY: screenBallY,   // Shared desktop Y coordinate (me.y + b.y)
  vx: b.vx,               // Horizontal velocity in px/sec
  vy: b.vy,               // Vertical velocity in px/sec
  radius: b.radius,       // Ball radius in px (24)
  color: b.color          // Ball fill hex color ("#ff5c8a")
}
```

#### 2. Adjusting the Ball's `y` Position When Window B Is Lower Than Window A
In **`script.js`**, both windows compute their true viewport origin in desktop space via `getWindowBounds()`, which adds `chromeOffsetY = Math.max(0, window.outerHeight - window.innerHeight)` to `window.screenY`. When Window B receives `BALL_HANDOFF`, `receiveBallHandoff(msg)` subtracts Window B's own desktop viewport origin (`me.y`) from the incoming `msg.screenY`:

```javascript
function receiveBallHandoff(msg) {
  if (msg.toId !== WINDOW_ID) return;

  const me = getWindowBounds(WINDOW_ID);
  let localX = msg.screenX - me.x;
  let localY = msg.screenY - me.y;

  if (msg.side === "right") {
    // Ball exited peer's right edge -> enters our left edge cleanly
    localX = 0;
    localY = clamp(localY, msg.radius + 8, me.height - msg.radius - 8);
  } else if (msg.side === "left") {
    // Ball exited peer's left edge -> enters our right edge cleanly
    localX = me.width;
    localY = clamp(localY, msg.radius + 8, me.height - msg.radius - 8);
  }
  // ...
}
```
If Window B sits 100px lower on the desktop than Window A (`me.y` is 100px larger), `localY = msg.screenY - me.y` automatically shifts `localY` upward by 100px inside Window B's viewport so the ball enters at the exact same physical screen height.

---

### Question 02
> Walk me through the exact frame where the ball hits the portal edge. How do you stop the first window from sending multiple handoff messages and spawning duplicate balls?

During the transition across the shared seam, the ball remains visible in Window A until its trailing edge clears the viewport (`b.x - b.radius > w` or `b.x + b.radius < 0`) so there is no abrupt visual pop. Because `updatePhysics(dt)` runs every animation frame while the ball is still finishing its exit, **`script.js`** prevents duplicate `BALL_HANDOFF` messages using a single-shot boolean flag (`b.handoffSent`) on the ball object:

1. **Trigger Frame (`b.x >= w` on right exit, or `b.x <= 0` on left exit):** On the exact `requestAnimationFrame` tick where the ball's center reaches or crosses the portal seam, `updatePhysics(dt)` checks `if (b.x >= w && !b.handoffSent)` and calls `dispatchBallHandoff(link)`.
2. **Immediate Lock (`b.handoffSent = true`):** The very first line inside `dispatchBallHandoff(link)` checks `if (!b || b.handoffSent) return;` and immediately sets `b.handoffSent = true` before calling `channel.postMessage(...)`.
3. **Subsequent Exit Frames & Cleanup:** On the next 1–3 frames while the remaining half of the ball slides off-screen (`w <= b.x <= w + b.radius`), `!b.handoffSent` evaluates to `false`, so zero additional handoff messages are dispatched. Once `b.x - b.radius > w`, Window A sets `state.ball = null` and clears `state.trail = []`:

```javascript
// Inside updatePhysics(dt):
if (link && link.side === "right" && b.vx > 0 && isWithinPortalSpan(b.y, link)) {
  if (b.x >= w && !b.handoffSent) {
    dispatchBallHandoff(link);
  }
  // Remove local ball once fully past the right border
  if (b.x - b.radius > w) {
    state.ball = null;
    state.trail = [];
    return;
  }
}

// Inside dispatchBallHandoff(link):
function dispatchBallHandoff(link) {
  const b = state.ball;
  if (!b || b.handoffSent) return;

  b.handoffSent = true; // Single-shot lock prevents duplicate ball spawns
  const me = getWindowBounds(WINDOW_ID);
  // ...posts single BALL_HANDOFF message
}
```
