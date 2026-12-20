/* =========================================================
   PortalTab (2-Window Edition) — Cross-Window Physics Handoff
   Pure ES6+ Vanilla JS | BroadcastChannel API & Desktop Geometry
   ========================================================= */

(() => {
  "use strict";

  const CHANNEL_NAME = "portaltab-sync";
  const HEARTBEAT_INTERVAL_MS = 300;
  const PEER_TIMEOUT_MS = 1200; // Reverts portal to solid wall within 1.2s (< 2s requirement)
  const SEAM_TOLERANCE_PX = 140; // Forgiving desktop alignment tolerance for side-by-side windows
  const BALL_RADIUS = 24;
  const RESTITUTION = 0.92;
  const FRICTION_PER_SEC = 0.985;
  const MAX_SPEED = 1850;
  const SLINGSHOT_MULTIPLIER = 4.6;

  // Unique Window Identity
  const WINDOW_ID =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8).toUpperCase()
      : Math.random().toString(36).slice(2, 10).toUpperCase();

  const channel = new BroadcastChannel(CHANNEL_NAME);

  // DOM Elements
  const dom = {
    canvas: document.getElementById("physicsCanvas"),
    windowIdDisplay: document.getElementById("windowIdDisplay"),
    peerStatusBadge: document.getElementById("peerStatusBadge"),
    portalDirectionDisplay: document.getElementById("portalDirectionDisplay"),
    screenCoordsDisplay: document.getElementById("screenCoordsDisplay"),
    spawnBallBtn: document.getElementById("spawnBallBtn"),
    glowLeft: document.getElementById("portalGlowLeft"),
    glowRight: document.getElementById("portalGlowRight"),
    glowTop: document.getElementById("portalGlowTop"),
    glowBottom: document.getElementById("portalGlowBottom")
  };

  const ctx = dom.canvas.getContext("2d");

  // Shared Application State
  const state = {
    peers: new Map(), // peerId -> { id, x, y, width, height, timestamp, hasBall }
    portalLink: null, // { side: "left"|"right"|"top"|"bottom", peer, overlapStart, overlapEnd }
    ball: null, // { x, y, vx, vy, radius, color, handoffSent }
    trail: [], // Recent positions for subtle motion trail
    slingshot: {
      active: false,
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0
    },
    lastFrameTime: performance.now(),
    lastGeometrySignature: "",
    initialPeerCheckDone: false
  };

  /* =========================================================
     1. Window Geometry & Shared Desktop Coordinate Mapping
     ========================================================= */

  function getWindowBounds(id = WINDOW_ID) {
    // Account for browser chrome (title bar + address bar + bookmarks bar)
    const chromeOffsetY = Math.max(0, window.outerHeight - window.innerHeight);
    const chromeOffsetX = Math.max(0, Math.round((window.outerWidth - window.innerWidth) / 2));

    return {
      id,
      x: window.screenX + chromeOffsetX,
      y: window.screenY + chromeOffsetY,
      width: window.innerWidth,
      height: window.innerHeight,
      hasBall: Boolean(state.ball && !state.ball.handoffSent),
      timestamp: Date.now()
    };
  }

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    dom.canvas.width = Math.floor(window.innerWidth * dpr);
    dom.canvas.height = Math.floor(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* =========================================================
     2. Peer Discovery, Heartbeat & Portal Alignment Solver
     ========================================================= */

  function broadcastHeartbeat(type = "HEARTBEAT") {
    const bounds = getWindowBounds(WINDOW_ID);
    dom.screenCoordsDisplay.textContent = `${Math.round(bounds.x)}, ${Math.round(bounds.y)}`;

    channel.postMessage({
      type,
      bounds
    });
  }

  /**
   * Computes whether an active peer window sits adjacent to this window
   * (Left, Right, Top, or Bottom) with overlapping vertical/horizontal span.
   */
  function evaluatePortalAlignment() {
    const me = getWindowBounds(WINDOW_ID);
    let detectedLink = null;

    for (const peer of state.peers.values()) {
      // Check horizontal adjacency (Left / Right side-by-side)
      const verticalOverlapTop = Math.max(me.y, peer.y);
      const verticalOverlapBottom = Math.min(me.y + me.height, peer.y + peer.height);
      const verticalOverlapHeight = verticalOverlapBottom - verticalOverlapTop;

      if (verticalOverlapHeight > BALL_RADIUS * 2) {
        // Is peer to our RIGHT? (Peer's left edge meets our right edge)
        const rightGap = Math.abs(peer.x - (me.x + me.width));
        if (rightGap <= SEAM_TOLERANCE_PX) {
          detectedLink = {
            side: "right",
            peer,
            overlapStart: verticalOverlapTop - me.y,
            overlapEnd: verticalOverlapBottom - me.y
          };
          break;
        }

        // Is peer to our LEFT? (Peer's right edge meets our left edge)
        const leftGap = Math.abs(peer.x + peer.width - me.x);
        if (leftGap <= SEAM_TOLERANCE_PX) {
          detectedLink = {
            side: "left",
            peer,
            overlapStart: verticalOverlapTop - me.y,
            overlapEnd: verticalOverlapBottom - me.y
          };
          break;
        }
      }

      // Bonus: Check vertical adjacency (Top / Bottom stacked)
      const horizontalOverlapLeft = Math.max(me.x, peer.x);
      const horizontalOverlapRight = Math.min(me.x + me.width, peer.x + peer.width);
      const horizontalOverlapWidth = horizontalOverlapRight - horizontalOverlapLeft;

      if (horizontalOverlapWidth > BALL_RADIUS * 2) {
        const bottomGap = Math.abs(peer.y - (me.y + me.height));
        if (bottomGap <= SEAM_TOLERANCE_PX) {
          detectedLink = {
            side: "bottom",
            peer,
            overlapStart: horizontalOverlapLeft - me.x,
            overlapEnd: horizontalOverlapRight - me.x
          };
          break;
        }

        const topGap = Math.abs(peer.y + peer.height - me.y);
        if (topGap <= SEAM_TOLERANCE_PX) {
          detectedLink = {
            side: "top",
            peer,
            overlapStart: horizontalOverlapLeft - me.x,
            overlapEnd: horizontalOverlapRight - me.x
          };
          break;
        }
      }
    }

    state.portalLink = detectedLink;
    updatePortalUI();
  }

  function pruneStalePeers() {
    const now = Date.now();
    let changed = false;

    for (const [peerId, peer] of state.peers.entries()) {
      if (now - peer.timestamp > PEER_TIMEOUT_MS) {
        state.peers.delete(peerId);
        changed = true;
      }
    }

    if (changed) {
      evaluatePortalAlignment();
    }
  }

  function updatePortalUI() {
    const peerCount = state.peers.size;

    if (peerCount > 0) {
      const firstPeer = state.peers.values().next().value;
      dom.peerStatusBadge.textContent = `Connected (${firstPeer.id})`;
      dom.peerStatusBadge.className = "status-pill connected";
    } else {
      dom.peerStatusBadge.textContent = "Searching for Peer...";
      dom.peerStatusBadge.className = "status-pill searching";
    }

    // Reset all edge glows first
    dom.glowLeft.classList.remove("active");
    dom.glowRight.classList.remove("active");
    dom.glowTop.classList.remove("active");
    dom.glowBottom.classList.remove("active");

    if (!state.portalLink) {
      dom.portalDirectionDisplay.textContent = "Closed (Solid Walls)";
      return;
    }

    const { side, peer, overlapStart, overlapEnd } = state.portalLink;
    const clampedStart = Math.max(0, overlapStart);
    const clampedSpan = Math.max(40, Math.min(
      side === "left" || side === "right" ? window.innerHeight : window.innerWidth,
      overlapEnd
    ) - clampedStart);

    if (side === "right") {
      dom.glowRight.classList.add("active");
      dom.glowRight.style.top = `${clampedStart}px`;
      dom.glowRight.style.height = `${clampedSpan}px`;
      dom.portalDirectionDisplay.textContent = `OPEN RIGHT → ${peer.id}`;
    } else if (side === "left") {
      dom.glowLeft.classList.add("active");
      dom.glowLeft.style.top = `${clampedStart}px`;
      dom.glowLeft.style.height = `${clampedSpan}px`;
      dom.portalDirectionDisplay.textContent = `OPEN LEFT ← ${peer.id}`;
    } else if (side === "bottom") {
      dom.glowBottom.classList.add("active");
      dom.glowBottom.style.left = `${clampedStart}px`;
      dom.glowBottom.style.width = `${clampedSpan}px`;
      dom.portalDirectionDisplay.textContent = `OPEN BOTTOM ↓ ${peer.id}`;
    } else if (side === "top") {
      dom.glowTop.classList.add("active");
      dom.glowTop.style.left = `${clampedStart}px`;
      dom.glowTop.style.width = `${clampedSpan}px`;
      dom.portalDirectionDisplay.textContent = `OPEN TOP ↑ ${peer.id}`;
    }
  }

  /* =========================================================
     3. Ball Spawning, Cross-Window Handoff & Incoming Catch
     ========================================================= */

  function spawnLocalBall(broadcastRecall = true) {
    state.ball = {
      x: Math.round(window.innerWidth * 0.5),
      y: Math.round(window.innerHeight * 0.54),
      vx: 360,
      vy: -240,
      radius: BALL_RADIUS,
      color: "#ff5c8a",
      handoffSent: false
    };
    state.trail = [];

    if (broadcastRecall) {
      channel.postMessage({
        type: "RECALL_BALL",
        ownerId: WINDOW_ID
      });
    }
    broadcastHeartbeat("HEARTBEAT");
  }

  /**
   * Dispatches exact desktop-space trajectory payload once when the ball's
   * center crosses an open portal edge, setting handoffSent = true so subsequent
   * frames never send duplicate handoff messages.
   */
  function dispatchBallHandoff(link) {
    const b = state.ball;
    if (!b || b.handoffSent) return;

    b.handoffSent = true; // Single-shot lock prevents duplicate ball spawns
    const me = getWindowBounds(WINDOW_ID);

    // Convert local viewport center into shared desktop coordinates
    const screenBallX = me.x + b.x;
    const screenBallY = me.y + b.y;

    channel.postMessage({
      type: "BALL_HANDOFF",
      fromId: WINDOW_ID,
      toId: link.peer.id,
      side: link.side,
      screenX: screenBallX,
      screenY: screenBallY,
      vx: b.vx,
      vy: b.vy,
      radius: b.radius,
      color: b.color
    });
  }

  /**
   * Receives an incoming ball from a neighbor window and maps shared desktop
   * coordinates into this window's local viewport coordinates (compensating
   * for vertical/horizontal window offsets).
   */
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
    } else if (msg.side === "bottom") {
      localY = 0;
      localX = clamp(localX, msg.radius + 8, me.width - msg.radius - 8);
    } else if (msg.side === "top") {
      localY = me.height;
      localX = clamp(localX, msg.radius + 8, me.width - msg.radius - 8);
    }

    state.ball = {
      x: localX,
      y: localY,
      vx: msg.vx,
      vy: msg.vy,
      radius: msg.radius || BALL_RADIUS,
      color: msg.color || "#ff5c8a",
      handoffSent: false
    };
    state.trail = [];
    broadcastHeartbeat("HEARTBEAT");
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  /* =========================================================
     4. Frame-Rate Independent Physics Loop (requestAnimationFrame)
     ========================================================= */

  function updatePhysics(dt) {
    const b = state.ball;
    if (!b) return;

    // While user is holding slingshot, pause ball integration
    if (state.slingshot.active) return;

    // Apply subtle air damping & integrate position
    const damping = Math.pow(FRICTION_PER_SEC, dt);
    b.vx *= damping;
    b.vy *= damping;

    b.x += b.vx * dt;
    b.y += b.vy * dt;

    // Record motion trail
    state.trail.push({ x: b.x, y: b.y });
    if (state.trail.length > 14) {
      state.trail.shift();
    }

    const w = window.innerWidth;
    const h = window.innerHeight;
    const link = state.portalLink;

    // --- RIGHT EDGE CHECK ---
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
    } else if (b.x + b.radius > w) {
      b.x = w - b.radius;
      b.vx = -Math.abs(b.vx) * RESTITUTION;
    }

    // --- LEFT EDGE CHECK ---
    if (link && link.side === "left" && b.vx < 0 && isWithinPortalSpan(b.y, link)) {
      if (b.x <= 0 && !b.handoffSent) {
        dispatchBallHandoff(link);
      }
      // Remove local ball once fully past the left border
      if (b.x + b.radius < 0) {
        state.ball = null;
        state.trail = [];
        return;
      }
    } else if (b.x - b.radius < 0) {
      b.x = b.radius;
      b.vx = Math.abs(b.vx) * RESTITUTION;
    }

    // --- BOTTOM EDGE CHECK ---
    if (link && link.side === "bottom" && b.vy > 0 && isWithinPortalSpan(b.x, link)) {
      if (b.y >= h && !b.handoffSent) {
        dispatchBallHandoff(link);
      }
      if (b.y - b.radius > h) {
        state.ball = null;
        state.trail = [];
        return;
      }
    } else if (b.y + b.radius > h) {
      b.y = h - b.radius;
      b.vy = -Math.abs(b.vy) * RESTITUTION;
    }

    // --- TOP EDGE CHECK ---
    if (link && link.side === "top" && b.vy < 0 && isWithinPortalSpan(b.x, link)) {
      if (b.y <= 0 && !b.handoffSent) {
        dispatchBallHandoff(link);
      }
      if (b.y + b.radius < 0) {
        state.ball = null;
        state.trail = [];
        return;
      }
    } else if (b.y - b.radius < 0) {
      b.y = b.radius;
      b.vy = Math.abs(b.vy) * RESTITUTION;
    }
  }

  function isWithinPortalSpan(coord, link) {
    return coord >= link.overlapStart - BALL_RADIUS && coord <= link.overlapEnd + BALL_RADIUS;
  }

  function renderScene() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    // Draw subtle empty-state prompt when ball is currently in the peer window
    if (!state.ball) {
      ctx.save();
      ctx.fillStyle = "rgba(87, 96, 106, 0.55)";
      ctx.font = "600 13px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(
        state.peers.size > 0
          ? "BALL ACTIVE IN NEIGHBOR WINDOW · PASS BACK THROUGH GLOWING PORTAL"
          : "NO BALL IN THIS WINDOW · CLICK 'RESET / SPAWN BALL' TO LAUNCH",
        w / 2,
        h / 2
      );
      ctx.restore();
      return;
    }

    const b = state.ball;

    // 1. Render Soft Motion Trail
    for (let i = 0; i < state.trail.length; i++) {
      const pt = state.trail[i];
      const ratio = (i + 1) / state.trail.length;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, b.radius * ratio * 0.78, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 92, 138, ${ratio * 0.16})`;
      ctx.fill();
    }

    // 2. Render Slingshot Aim Guide when Dragging
    if (state.slingshot.active) {
      const pullDx = state.slingshot.startX - state.slingshot.currentX;
      const pullDy = state.slingshot.startY - state.slingshot.currentY;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x + pullDx, b.y + pullDy);
      ctx.strokeStyle = "#1f2328";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([6, 5]);
      ctx.stroke();

      // Aim reticle dot
      ctx.beginPath();
      ctx.arc(b.x + pullDx, b.y + pullDy, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#10b981";
      ctx.fill();
      ctx.restore();
    }

    // 3. Render Main Tactile Ball
    ctx.save();
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
    ctx.fillStyle = b.color;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#1f2328";
    ctx.stroke();

    // Specular highlight dot
    ctx.beginPath();
    ctx.arc(b.x - b.radius * 0.3, b.y - b.radius * 0.3, b.radius * 0.22, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.65)";
    ctx.fill();
    ctx.restore();
  }

  function frameLoop(now) {
    const rawDt = (now - state.lastFrameTime) / 1000;
    state.lastFrameTime = now;
    // Clamp delta time so switching tabs never causes giant tunneling jumps
    const dt = Math.min(rawDt, 0.05);

    // Detect window drag/move on desktop even when window isn't resizing
    const sig = `${window.screenX},${window.screenY},${window.innerWidth},${window.innerHeight}`;
    if (sig !== state.lastGeometrySignature) {
      state.lastGeometrySignature = sig;
      broadcastHeartbeat("HEARTBEAT");
      evaluatePortalAlignment();
    }

    updatePhysics(dt);
    renderScene();
    requestAnimationFrame(frameLoop);
  }

  /* =========================================================
     5. Click-and-Flick Slingshot Controls & Channel Listeners
     ========================================================= */

  function handlePointerDown(event) {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (!state.ball) {
      spawnLocalBall(true);
    }

    // Snap ball to pointer if clicked outside ball, or grab directly if clicked on ball
    const b = state.ball;
    const dist = Math.hypot(event.clientX - b.x, event.clientY - b.y);
    if (dist > b.radius * 2.2) {
      b.x = clamp(event.clientX, b.radius, window.innerWidth - b.radius);
      b.y = clamp(event.clientY, b.radius, window.innerHeight - b.radius);
    }

    b.vx = 0;
    b.vy = 0;
    b.handoffSent = false;
    state.trail = [];

    state.slingshot.active = true;
    state.slingshot.startX = event.clientX;
    state.slingshot.startY = event.clientY;
    state.slingshot.currentX = event.clientX;
    state.slingshot.currentY = event.clientY;
  }

  function handlePointerMove(event) {
    if (!state.slingshot.active) return;
    state.slingshot.currentX = event.clientX;
    state.slingshot.currentY = event.clientY;
  }

  function handlePointerUp() {
    if (!state.slingshot.active || !state.ball) return;

    const pullDx = state.slingshot.startX - state.slingshot.currentX;
    const pullDy = state.slingshot.startY - state.slingshot.currentY;
    state.slingshot.active = false;

    // Launch velocity proportional to drag vector (or gentle tap impulse)
    if (Math.hypot(pullDx, pullDy) < 8) {
      state.ball.vx = (Math.random() > 0.5 ? 1 : -1) * 440;
      state.ball.vy = -340;
    } else {
      const rawVx = pullDx * SLINGSHOT_MULTIPLIER;
      const rawVy = pullDy * SLINGSHOT_MULTIPLIER;
      const speed = Math.hypot(rawVx, rawVy);
      const scale = speed > MAX_SPEED ? MAX_SPEED / speed : 1;
      state.ball.vx = rawVx * scale;
      state.ball.vy = rawVy * scale;
    }
  }

  channel.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || !msg.type) return;

    if (msg.type === "HELLO" || msg.type === "HEARTBEAT") {
      const peer = msg.bounds;
      if (!peer || peer.id === WINDOW_ID) return;

      state.peers.set(peer.id, peer);
      evaluatePortalAlignment();

      // Reply immediately to HELLO so newly opened windows discover us in <50ms
      if (msg.type === "HELLO") {
        broadcastHeartbeat("HEARTBEAT");
      }
    } else if (msg.type === "BALL_HANDOFF") {
      receiveBallHandoff(msg);
    } else if (msg.type === "RECALL_BALL") {
      if (msg.ownerId !== WINDOW_ID) {
        state.ball = null;
        state.trail = [];
      }
    } else if (msg.type === "GOODBYE") {
      state.peers.delete(msg.id);
      evaluatePortalAlignment();
    }
  });

  // Bind UI & Lifecycle Events
  dom.windowIdDisplay.textContent = WINDOW_ID;
  dom.canvas.addEventListener("pointerdown", handlePointerDown);
  window.addEventListener("pointermove", handlePointerMove);
  window.addEventListener("pointerup", handlePointerUp);
  window.addEventListener("resize", () => {
    resizeCanvas();
    broadcastHeartbeat("HEARTBEAT");
    evaluatePortalAlignment();
  });
  dom.spawnBallBtn.addEventListener("click", () => spawnLocalBall(true));

  window.addEventListener("beforeunload", () => {
    channel.postMessage({ type: "GOODBYE", id: WINDOW_ID });
    channel.close();
  });

  // Boot Sequence
  resizeCanvas();
  broadcastHeartbeat("HELLO");

  // Wait 140ms to see if an existing peer already owns the ball; if not, spawn it here
  setTimeout(() => {
    let peerAlreadyHasBall = false;
    for (const peer of state.peers.values()) {
      if (peer.hasBall) {
        peerAlreadyHasBall = true;
        break;
      }
    }
    if (!peerAlreadyHasBall && !state.ball) {
      spawnLocalBall(false);
    }
    state.initialPeerCheckDone = true;
  }, 140);

  setInterval(() => {
    broadcastHeartbeat("HEARTBEAT");
    pruneStalePeers();
  }, HEARTBEAT_INTERVAL_MS);

  requestAnimationFrame(frameLoop);
})();