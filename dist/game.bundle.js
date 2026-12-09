/**
 * Auto-bundled Standalone Build for 羽智双星 · 2v2 Doubles Badminton AI Platform
 * Supports zero-config file:// opening and local HTTP servers.
 * Generated at: 2026-12-09T09:47:07.197Z
 */
(function () {
  'use strict';
  // --- Module: src/config.js ---
/**
 * Global Configuration & BWF Doubles Court Constants
 * World coordinate system uses meters:
 *   x in [0, 13.40] (Left baseline = 0, Net = 6.70, Right baseline = 13.40)
 *   y in [0, 9.50]  (Floor = 0, Net top = 1.55, Upwards is +y)
 */

const COURT = Object.freeze({
  LENGTH: 13.4,
  NET_X: 6.7,
  NET_HEIGHT: 1.55,
  NET_HALF_WIDTH: 0.05,
  SHORT_SERVICE_DIST: 1.98, // Distance from net to short service line
  DOUBLES_BACK_SERVICE_MARGIN: 0.76, // Doubles long service line inset from back boundary
  CEILING: 9.6,
  OUT_MARGIN_X: 1.8, // Extra side space outside baselines for player movement & out-of-bounds visual
});

const PHYSICS = Object.freeze({
  FIXED_DT: 1 / 120, // High-precision 120Hz physics step
  GRAVITY: 17.2, // m/s^2 tuned for crisp arcade feel + realistic hang time
  DRAG_COEFF: 0.135, // Quadratic aerodynamic drag coefficient C_d (1/m)
  SHUTTLE_RADIUS: 0.09,
  NET_RESTITUTION: 0.28, // Shuttle loses energy when clipping the net tape/mesh
  FLOOR_FRICTION: 0.45,
});

const PLAYER_CFG = Object.freeze({
  BASE_SPEED: 5.9, // m/s normal horizontal run speed
  SPRINT_MULTIPLIER: 1.36, // +36% burst speed when sprinting
  ACCEL: 42.0, // Horizontal acceleration (m/s^2)
  FRICTION: 35.0, // Horizontal stopping deceleration
  JUMP_VELOCITY: 8.0, // Initial vertical velocity on jump
  GRAVITY: 21.5, // Character gravity (snappy jump & landing)
  BODY_HEIGHT: 1.45, // Standing shoulder/head height
  REACH_RADIUS: 0.76, // Crisp racket reach radius around swing origin
  SWING_COOLDOWN: 0.28, // Seconds before same player can swing again
  SWING_ACTIVE_TIME: 0.14, // Visual swing animation window
});

const STAMINA_CFG = Object.freeze({
  MAX: 100,
  MOVE_DRAIN_PER_SEC: 3.2, // Moving at full normal speed
  SPRINT_DRAIN_PER_SEC: 21.0, // Holding sprint while moving
  IDLE_REGEN_PER_SEC: 14.5, // Standing still / tactical resting while partner covers!
  WALK_REGEN_PER_SEC: 5.0, // Slow micro-adjustment recovery
  BETWEEN_POINT_RECOVERY: 26, // Partial recovery between rallies (long rallies carry strategic fatigue!)
  JUMP_COST: 9.5,
  SHOT_COST: Object.freeze({
    drop: 4.0,
    drive: 6.5,
    clear: 8.0,
    smash: 15.5,
    serve: 3.0,
  }),
  TIRED_THRESHOLD: 55, // < 55%: Mild fatigue (Amber)
  EXHAUSTED_THRESHOLD: 25, // < 25%: Exhausted (Red - cannot sprint, weaker smashes & jump)
});

const SHOT_TYPES = Object.freeze({
  SERVE_SHORT: 'serve_short',
  SERVE_FLICK: 'serve_flick',
  CLEAR: 'clear',
  DROP: 'drop',
  DRIVE: 'drive',
  SMASH: 'smash',
});

const MATCH_CFG = Object.freeze({
  DEFAULT_TARGET_SCORE: 11,
  WIN_BY_TWO_CAP: 15,
  POINT_PAUSE_DURATION: 1.35, // Seconds pause after shuttle hits floor before next serve
});

/**
 * Helper to compute court boundary lines for a given team side ('left' | 'right').
 * In BWF Singles ('singles'), back service line is the full back baseline (0m / 13.4m);
 * in BWF Doubles ('doubles'), back service line is inset by 0.76m.
 */
function getServiceBounds(receiverTeam, matchMode = 'doubles') {
  const backInset =
    matchMode === 'singles' ? 0 : COURT.DOUBLES_BACK_SERVICE_MARGIN;
  if (receiverTeam === 'left') {
    return {
      minX: backInset,
      maxX: COURT.NET_X - COURT.SHORT_SERVICE_DIST,
    };
  }
  return {
    minX: COURT.NET_X + COURT.SHORT_SERVICE_DIST,
    maxX: COURT.LENGTH - backInset,
  };
}

function isShuttleInCourt(
  x,
  side,
  isServeShot = false,
  matchMode = 'doubles'
) {
  if (isServeShot) {
    const bounds = getServiceBounds(side, matchMode);
    return x >= bounds.minX && x <= bounds.maxX;
  }
  if (side === 'left') {
    return x >= 0 && x <= COURT.NET_X;
  }
  return x >= COURT.NET_X && x <= COURT.LENGTH;
}


  // --- Module: src/physics.js ---


/**
 * Creates a fresh shuttlecock physics state.
 */
function createShuttle(x = 4.2, y = 1.15) {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    inPlay: false,
    isServeShot: false, // True right after serve until returned or landed
    lastHitTeam: null, // 'left' | 'right'
    lastHitPlayerId: null,
    lastShotType: null,
    crossedNet: false,
    touchedNet: false,
    grounded: false,
    peakHeight: y,
    speedKmh: 0, // Scaled display speed for broadcast HUD
    trail: [], // Recent [{x, y, speed, shotType}] for rendering motion ribbon
  };
}

/**
 * Computes instantaneous acceleration under gravity + quadratic aerodynamic drag:
 *   a = g_vec - C_d * |v| * v
 */
function computeShuttleAccel(vx, vy) {
  const speed = Math.hypot(vx, vy);
  const dragFactor = PHYSICS.DRAG_COEFF * speed;
  return {
    ax: -dragFactor * vx,
    ay: -PHYSICS.GRAVITY - dragFactor * vy,
  };
}

/**
 * Advances shuttlecock physics by dt seconds using semi-implicit Midpoint / RK2 integration
 * for high stability under strong initial smash drag.
 *
 * Returns an event descriptor:
 *   { hitFloor: boolean, hitNet: boolean, crossedNetNow: boolean }
 */
function stepShuttle(shuttle, dt = PHYSICS.FIXED_DT, recordTrail = true) {
  const events = {
    hitFloor: false,
    hitNet: false,
    crossedNetNow: false,
  };

  if (!shuttle.inPlay || shuttle.grounded) {
    return events;
  }

  const prevX = shuttle.x;
  const prevY = shuttle.y;

  // RK2 (Midpoint) integration for accurate quadratic drag deceleration
  const a1 = computeShuttleAccel(shuttle.vx, shuttle.vy);
  const midVx = shuttle.vx + 0.5 * dt * a1.ax;
  const midVy = shuttle.vy + 0.5 * dt * a1.ay;
  const a2 = computeShuttleAccel(midVx, midVy);

  shuttle.vx += dt * a2.ax;
  shuttle.vy += dt * a2.ay;
  shuttle.x += dt * midVx;
  shuttle.y += dt * midVy;

  if (shuttle.y > shuttle.peakHeight) {
    shuttle.peakHeight = shuttle.y;
  }

  // Ceiling safety clamp
  if (shuttle.y > COURT.CEILING) {
    shuttle.y = COURT.CEILING;
    if (shuttle.vy > 0) shuttle.vy *= -0.35;
  }

  // Check net plane crossing / collision at x = COURT.NET_X
  const netX = COURT.NET_X;
  const crossedLeftToRight = prevX < netX && shuttle.x >= netX;
  const crossedRightToLeft = prevX > netX && shuttle.x <= netX;

  if (crossedLeftToRight || crossedRightToLeft) {
    const denom = shuttle.x - prevX;
    const t = Math.abs(denom) > 1e-8 ? (netX - prevX) / denom : 0.5;
    const yAtNet = prevY + t * (shuttle.y - prevY);

    if (yAtNet <= COURT.NET_HEIGHT + PHYSICS.SHUTTLE_RADIUS * 0.55) {
      // Shuttle hit the net or net tape!
      events.hitNet = true;
      shuttle.touchedNet = true;

      // Net-cord effect: if it clips the very top tape (1.49m .. 1.59m), it may tumble over slowly!
      if (yAtNet >= COURT.NET_HEIGHT - 0.05 && Math.abs(shuttle.vx) > 3.5) {
        shuttle.vx *= 0.28;
        shuttle.vy = Math.max(shuttle.vy * 0.25, 1.1);
        shuttle.y = COURT.NET_HEIGHT + 0.05;
        if (
          (shuttle.lastHitTeam === 'left' && shuttle.x >= netX) ||
          (shuttle.lastHitTeam === 'right' && shuttle.x <= netX)
        ) {
          shuttle.crossedNet = true;
          events.crossedNetNow = true;
        }
      } else {
        // Blocked by the net mesh and drops on current side
        const sign = crossedLeftToRight ? -1 : 1;
        shuttle.x = netX + sign * (COURT.NET_HALF_WIDTH + PHYSICS.SHUTTLE_RADIUS);
        shuttle.vx = -shuttle.vx * PHYSICS.NET_RESTITUTION;
        shuttle.vy *= 0.45;
      }
    } else {
      // Cleanly cleared over the net!
      if (
        (shuttle.lastHitTeam === 'left' && crossedLeftToRight) ||
        (shuttle.lastHitTeam === 'right' && crossedRightToLeft)
      ) {
        shuttle.crossedNet = true;
        events.crossedNetNow = true;
      }
    }
  }

  // Floor collision check
  if (shuttle.y <= PHYSICS.SHUTTLE_RADIUS) {
    shuttle.y = PHYSICS.SHUTTLE_RADIUS;
    shuttle.vy = 0;
    shuttle.vx *= PHYSICS.FLOOR_FRICTION;
    shuttle.grounded = true;
    shuttle.inPlay = false;
    events.hitFloor = true;
  }

  const rawSpeed = Math.hypot(shuttle.vx, shuttle.vy);
  // Map simulation m/s to realistic BWF broadcast km/h display (e.g., 28 m/s -> ~340 km/h smash!)
  shuttle.speedKmh = Math.round(rawSpeed * 11.8);

  if (recordTrail) {
    shuttle.trail.push({
      x: shuttle.x,
      y: shuttle.y,
      speed: rawSpeed,
      shotType: shuttle.lastShotType,
    });
    if (shuttle.trail.length > 26) {
      shuttle.trail.shift();
    }
  }

  return events;
}

/**
 * Launches the shuttlecock with velocity (vx, vy) from a specific team/player.
 */
function launchShuttle(shuttle, { x, y, vx, vy, team, playerId, shotType, isServe = false }) {
  shuttle.x = x;
  shuttle.y = y;
  shuttle.vx = vx;
  shuttle.vy = vy;
  shuttle.inPlay = true;
  shuttle.grounded = false;
  shuttle.isServeShot = isServe;
  shuttle.lastHitTeam = team;
  shuttle.lastHitPlayerId = playerId;
  shuttle.lastShotType = shotType;
  shuttle.crossedNet = false;
  shuttle.touchedNet = false;
  shuttle.peakHeight = y;
  shuttle.speedKmh = Math.round(Math.hypot(vx, vy) * 11.8);
  shuttle.trail = [{ x, y, speed: Math.hypot(vx, vy), shotType }];
}

/**
 * Solves initial velocity vector (vx, vy) needed to send the shuttle from (x0, y0)
 * to target landing xTarget at floor y=0.10 with a desired launch angle (in radians),
 * taking quadratic aerodynamic drag into account via fast 8-step binary search.
 */
function solveBallisticVelocity(x0, y0, xTarget, launchAngleRad, minSpeed = 7.5, maxSpeed = 34.0) {
  const dir = xTarget >= x0 ? 1 : -1;
  const targetDist = Math.abs(xTarget - x0);
  const cosA = Math.cos(launchAngleRad);
  const sinA = Math.sin(launchAngleRad);

  let lo = minSpeed;
  let hi = maxSpeed;

  for (let iter = 0; iter < 11; iter++) {
    const mid = 0.5 * (lo + hi);
    let sx = 0;
    let sy = y0;
    let vx = mid * cosA;
    let vy = mid * sinA;
    const dt = PHYSICS.FIXED_DT * 2; // 60Hz RK2 matches 120Hz RK2 within < 0.02m

    // Simulate until descending below floor or timeout
    for (let step = 0; step < 240; step++) {
      const a1 = computeShuttleAccel(vx, vy);
      const midVx = vx + 0.5 * dt * a1.ax;
      const midVy = vy + 0.5 * dt * a1.ay;
      const a2 = computeShuttleAccel(midVx, midVy);

      vx += dt * a2.ax;
      vy += dt * a2.ay;
      sx += dt * midVx;
      sy += dt * midVy;
      if (sy <= PHYSICS.SHUTTLE_RADIUS && vy <= 0) {
        break;
      }
    }

    if (sx < targetDist) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const bestSpeed = 0.5 * (lo + hi);
  return {
    vx: dir * bestSpeed * cosA,
    vy: bestSpeed * sinA,
    speed: bestSpeed,
  };
}


  // --- Module: src/player.js ---



/**
 * Creates one player in a 2v2 doubles match.
 * @param {object} opts
 * @param {string} opts.id - 'L1' | 'L2' | 'R1' | 'R2'
 * @param {string} opts.name
 * @param {'left'|'right'} opts.team
 * @param {0|1} opts.slot - 0 = Front/Primary (#1), 1 = Back/Partner (#2)
 * @param {string} opts.controller - 'human_p1' | 'human_p2' | 'ai_fsm' | 'ai_utility' | 'ai_neural'
 */
function createPlayer({
  id,
  name,
  team,
  slot,
  controller,
  skinId = 'bwf_pro',
  isSingles = false,
}) {
  const isLeft = team === 'left';
  const homeX = isLeft
    ? isSingles
      ? 3.4
      : slot === 0
        ? 4.3
        : 2.1
    : isSingles
      ? COURT.LENGTH - 3.4
      : slot === 0
        ? COURT.LENGTH - 4.3
        : COURT.LENGTH - 2.1;

  return {
    id,
    name,
    team,
    slot,
    skinId,
    laneZ: isSingles ? 0 : slot === 0 ? -1 : 1, // Centered (0) in 1v1 Singles, parallel lanes (-1/+1) in 2v2 Doubles
    facing: isLeft ? 1 : -1,
    controller,
    x: homeX,
    y: 0,
    vx: 0,
    vy: 0,
    onGround: true,

    // Stamina & fatigue state
    stamina: STAMINA_CFG.MAX,
    fatigueState: 'fresh', // 'fresh' | 'tired' | 'exhausted'
    isSprinting: false,

    // Action & animation state
    swingCooldown: 0,
    swingTimer: 0,
    lastSwingType: null,
    isJumpSmash: false,
    roleLabel: slot === 0 ? '前场封网' : '后场重炮',
    targetDebugX: homeX, // Used by AI overlay to draw desired court anchor

    // Match telemetry stats
    stats: {
      shotsHit: 0,
      smashes: 0,
      drops: 0,
      clears: 0,
      drives: 0,
      staminaSpent: 0,
    },
  };
}

/**
 * Computes fatigue state and physical capability multipliers from current stamina.
 */
function getFatigueModifiers(stamina) {
  if (stamina < STAMINA_CFG.EXHAUSTED_THRESHOLD) {
    return {
      state: 'exhausted',
      speedMult: 0.75,
      jumpMult: 0.77,
      powerMult: 0.74,
      canSprint: false,
    };
  }
  if (stamina < STAMINA_CFG.TIRED_THRESHOLD) {
    return {
      state: 'tired',
      speedMult: 0.91,
      jumpMult: 0.93,
      powerMult: 0.91,
      canSprint: true,
    };
  }
  return {
    state: 'fresh',
    speedMult: 1.0,
    jumpMult: 1.0,
    powerMult: 1.0,
    canSprint: true,
  };
}

/**
 * Consumes stamina cleanly and records stats.
 */
function spendStamina(player, amount) {
  const actual = Math.max(0, Math.min(player.stamina, amount));
  player.stamina = Math.max(0, player.stamina - actual);
  player.stats.staminaSpent += actual;
  player.fatigueState = getFatigueModifiers(player.stamina).state;
}

/**
 * Recovers stamina (clamped to MAX).
 */
function recoverStamina(player, amount) {
  player.stamina = Math.min(STAMINA_CFG.MAX, player.stamina + Math.max(0, amount));
  player.fatigueState = getFatigueModifiers(player.stamina).state;
}

/**
 * Updates player movement, jumping, cooldowns, and continuous stamina drain/regen.
 * Note: Swing/strike resolution against the shuttle is handled separately via tryStrikeShuttle.
 */
function stepPlayerKinematics(player, action = {}, dt = PHYSICS.FIXED_DT) {
  const moveInput = Math.max(-1, Math.min(1, action.move || 0));
  const mods = getFatigueModifiers(player.stamina);
  player.fatigueState = mods.state;

  // Sprint check: requires movement input, sprint button, and non-exhausted stamina
  const wantsSprint = Boolean(action.sprint) && Math.abs(moveInput) > 0.15;
  player.isSprinting = wantsSprint && mods.canSprint;

  const maxSpeed =
    PLAYER_CFG.BASE_SPEED *
    mods.speedMult *
    (player.isSprinting ? PLAYER_CFG.SPRINT_MULTIPLIER : 1.0);

  if (Math.abs(moveInput) > 0.05) {
    const targetVx = moveInput * maxSpeed;
    const diff = targetVx - player.vx;
    const maxStep = PLAYER_CFG.ACCEL * dt;
    if (Math.abs(diff) <= maxStep) {
      player.vx = targetVx;
    } else {
      player.vx += Math.sign(diff) * maxStep;
    }
  } else {
    // Apply ground/air friction
    const decel = PLAYER_CFG.FRICTION * dt;
    if (Math.abs(player.vx) <= decel) {
      player.vx = 0;
    } else {
      player.vx -= Math.sign(player.vx) * decel;
    }
  }

  // Jump initiation
  if (action.jump && player.onGround) {
    player.vy = PLAYER_CFG.JUMP_VELOCITY * mods.jumpMult;
    player.onGround = false;
    spendStamina(player, STAMINA_CFG.JUMP_COST);
  }

  // Integrate position
  player.x += player.vx * dt;
  if (!player.onGround) {
    player.vy -= PLAYER_CFG.GRAVITY * dt;
    player.y += player.vy * dt;
    if (player.y <= 0) {
      player.y = 0;
      player.vy = 0;
      player.onGround = true;
      player.isJumpSmash = false;
    }
  }

  // Clamp horizontal court bounds per team side
  if (player.team === 'left') {
    player.x = Math.max(-0.65, Math.min(COURT.NET_X - 0.34, player.x));
  } else {
    player.x = Math.max(
      COURT.NET_X + 0.34,
      Math.min(COURT.LENGTH + 0.65, player.x)
    );
  }

  // Continuous Stamina Drain & Tactical Resting Recovery
  const absSpeed = Math.abs(player.vx);
  if (player.isSprinting && absSpeed > 1.5) {
    spendStamina(player, STAMINA_CFG.SPRINT_DRAIN_PER_SEC * dt);
  } else if (absSpeed > 2.6) {
    spendStamina(player, STAMINA_CFG.MOVE_DRAIN_PER_SEC * dt);
  } else if (player.onGround && absSpeed < 0.45) {
    // Standing still / holding formation allows rapid recovery while partner covers!
    recoverStamina(player, STAMINA_CFG.IDLE_REGEN_PER_SEC * dt);
  } else if (player.onGround && absSpeed <= 2.6) {
    recoverStamina(player, STAMINA_CFG.WALK_REGEN_PER_SEC * dt);
  }

  // Cooldown timers
  if (player.swingCooldown > 0) {
    player.swingCooldown = Math.max(0, player.swingCooldown - dt);
  }
  if (player.swingTimer > 0) {
    player.swingTimer = Math.max(0, player.swingTimer - dt);
  }
}

/**
 * Computes the racket strike center in world coordinates.
 */
function getStrikeOrigin(player) {
  return {
    x: player.x + player.facing * 0.28,
    y: player.y + 1.18,
  };
}

/**
 * Checks if shuttlecock is within the player's elliptical racket reach.
 */
function canPlayerReachShuttle(player, shuttle) {
  if (player.swingCooldown > 0) return false;
  if (!shuttle.inPlay || shuttle.grounded) return false;
  if (shuttle.lastHitTeam === player.team) return false;

  // Must be on player's side of the net (with tiny 0.08m overhang tolerance above net height)
  const netAllowance = shuttle.y > COURT.NET_HEIGHT + 0.12 ? 0.08 : -0.02;
  if (player.team === 'left' && shuttle.x > COURT.NET_X + netAllowance) {
    return false;
  }
  if (player.team === 'right' && shuttle.x < COURT.NET_X - netAllowance) {
    return false;
  }

  const origin = getStrikeOrigin(player);
  // Fast incoming smashes (>17 m/s) shrink defensive reaction reach slightly, especially when fatigued!
  const incomingSpeed = Math.hypot(shuttle.vx, shuttle.vy);
  const fatigueReachScale =
    player.fatigueState === 'exhausted' ? 0.84 : player.fatigueState === 'tired' ? 0.93 : 1.0;
  const smashShrink = incomingSpeed > 17.5 ? 0.86 : 1.0;
  const effReach = PLAYER_CFG.REACH_RADIUS * fatigueReachScale * smashShrink;

  const dx = (shuttle.x - origin.x) / effReach;
  // Slightly taller vertical reach ellipse so low lunging digs (y~0.18m) and overhead jumps feel natural
  const dy = (shuttle.y - origin.y) / (effReach * 1.16);
  return dx * dx + dy * dy <= 1.0;
}

/**
 * Computes a smash launch velocity (vx, vy) at given smashSpeed that safely clears the net
 * at netClearanceY (e.g. 1.69m) and drives downward onto the opponent's court.
 */
function solveSmashVelocity(x0, y0, team, smashSpeed, netClearanceY = 1.69) {
  const dir = team === 'left' ? 1 : -1;
  const distToNet = Math.max(0.38, Math.abs(COURT.NET_X - x0));

  // Binary search launch angle in [-38 deg, +16 deg] so y(NET_X) == netClearanceY
  let lo = (-38 * Math.PI) / 180;
  let hi = (16 * Math.PI) / 180;

  for (let iter = 0; iter < 10; iter++) {
    const mid = 0.5 * (lo + hi);
    let sx = 0;
    let sy = y0;
    let vx = smashSpeed * Math.cos(mid);
    let vy = smashSpeed * Math.sin(mid);
    const dt = 1 / 120;

    for (let step = 0; step < 90 && sx < distToNet; step++) {
      const a1 = computeShuttleAccel(vx, vy);
      const mvx = vx + 0.5 * dt * a1.ax;
      const mvy = vy + 0.5 * dt * a1.ay;
      const a2 = computeShuttleAccel(mvx, mvy);
      vx += dt * a2.ax;
      vy += dt * a2.ay;
      sx += dt * mvx;
      sy += dt * mvy;
    }

    if (sy < netClearanceY) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const angle = 0.5 * (lo + hi);
  return {
    vx: dir * smashSpeed * Math.cos(angle),
    vy: smashSpeed * Math.sin(angle),
  };
}

/**
 * Resolves a swing command during active rally play.
 * If shuttle is within reach, strikes it with the chosen shot type and applies stamina costs & fatigue effects.
 * If shuttle is NOT within reach (and quite far), triggers a whiff cooldown + small whiff stamina cost.
 *
 * Returns { hit: boolean, shotType?: string, isJumpSmash?: boolean, whiffed?: boolean }
 */
function tryStrikeShuttle(player, shuttle, action = {}) {
  if (!action.swing || player.swingCooldown > 0) {
    return { hit: false };
  }

  const reachable = canPlayerReachShuttle(player, shuttle);
  if (!reachable) {
    // Only trigger whiff animation/penalty if shuttle isn't imminently entering reach within 3 frames
    const origin = getStrikeOrigin(player);
    const dist = Math.hypot(shuttle.x - origin.x, shuttle.y - origin.y);
    if (dist > PLAYER_CFG.REACH_RADIUS * 1.45) {
      player.swingCooldown = PLAYER_CFG.SWING_COOLDOWN;
      player.swingTimer = PLAYER_CFG.SWING_ACTIVE_TIME;
      player.lastSwingType = 'whiff';
      spendStamina(player, 2.0);
      return { hit: false, whiffed: true };
    }
    return { hit: false };
  }

  const mods = getFatigueModifiers(player.stamina);
  const aimBias = Math.max(-1, Math.min(1, action.aimBias || 0)); // -1 = shallower/front, +1 = deeper/back
  const isLeft = player.team === 'left';
  const contactX = shuttle.x;
  const contactY = Math.max(0.22, shuttle.y);
  const distToNet = Math.abs(COURT.NET_X - contactX);

  // Determine actual shot type from requested command + physical contact height
  let requested = action.swing;
  if (requested === 'auto') {
    if (!player.onGround && contactY >= 2.15) {
      requested = SHOT_TYPES.SMASH;
    } else if (contactY < 1.15 && distToNet < 2.3) {
      requested = SHOT_TYPES.DROP;
    } else if (contactY >= 1.55 && distToNet < 3.6) {
      requested = SHOT_TYPES.DRIVE;
    } else {
      requested = SHOT_TYPES.CLEAR;
    }
  }

  // Cannot smash from below net-tape height (< 1.70m): converts to Drive or Clear
  if (requested === SHOT_TYPES.SMASH && contactY < 1.70) {
    requested = contactY >= 1.25 ? SHOT_TYPES.DRIVE : SHOT_TYPES.CLEAR;
  }

  let vx = 0;
  let vy = 0;
  let isJumpSmash = false;

  if (requested === SHOT_TYPES.SMASH) {
    isJumpSmash = !player.onGround && contactY >= 2.15;
    const baseSmashSpeed = isJumpSmash ? 34.0 : 28.8;
    const actualSpeed = baseSmashSpeed * mods.powerMult;
    // aimBias (-1..+1) controls steep short-angle smash (1.60m skim) vs deep corner laser (1.77m)
    const baseClearance = isJumpSmash ? 1.63 : 1.68;
    const aimedClearance = Math.max(1.59, baseClearance + aimBias * 0.08);
    const clearance =
      mods.state === 'exhausted' ? aimedClearance + 0.22 : aimedClearance;
    const solved = solveSmashVelocity(
      contactX,
      contactY,
      player.team,
      actualSpeed,
      clearance
    );
    vx = solved.vx;
    vy = solved.vy;
    spendStamina(player, STAMINA_CFG.SHOT_COST.smash);
    player.stats.smashes++;
  } else if (requested === SHOT_TYPES.DROP) {
    // Tight drop shot landing 0.78m..1.65m past the net
    const dropOffset = 1.15 + aimBias * 0.4 + (mods.state === 'exhausted' ? 0.48 : 0);
    const xTarget = isLeft
      ? COURT.NET_X + dropOffset
      : COURT.NET_X - dropOffset;
    // Ensure low underhand net-drops lift cleanly above the 1.55m net tape!
    const minClearAngle =
      (Math.atan2(Math.max(0.35, 1.88 - contactY), Math.max(0.45, distToNet)) *
        180) /
        Math.PI +
      11;
    const baseAngle = distToNet < 2.2 ? 33 : distToNet < 4.0 ? 30 : 33;
    const angleDeg = Math.min(58, Math.max(baseAngle, minClearAngle));
    const solved = solveBallisticVelocity(
      contactX,
      contactY,
      xTarget,
      (angleDeg * Math.PI) / 180,
      6.5,
      24.0
    );
    vx = solved.vx;
    vy = solved.vy;
    spendStamina(player, STAMINA_CFG.SHOT_COST.drop);
    player.stats.drops++;
  } else if (requested === SHOT_TYPES.DRIVE) {
    // Fast flat mid-court drive targeting 3.8m..5.3m past the net
    const driveDepth = (4.55 + aimBias * 0.65) * (mods.state === 'exhausted' ? 0.82 : 1.0);
    const xTarget = isLeft
      ? Math.min(COURT.LENGTH - 0.55, COURT.NET_X + driveDepth)
      : Math.max(0.55, COURT.NET_X - driveDepth);
    // Low angle when contact is high, safer lift angle when digging low
    const angleDeg = contactY >= 1.65 ? 16 : contactY >= 1.2 ? 23 : 30;
    const solved = solveBallisticVelocity(
      contactX,
      contactY,
      xTarget,
      (angleDeg * Math.PI) / 180,
      10.0,
      27.5 * mods.powerMult
    );
    vx = solved.vx;
    vy = solved.vy;
    spendStamina(player, STAMINA_CFG.SHOT_COST.drive);
    player.stats.drives++;
  } else {
    // SHOT_TYPES.CLEAR: High defensive/tactical clear to deep backcourt
    requested = SHOT_TYPES.CLEAR;
    // Exhausted clear falls short into mid-backcourt ("半场肉球"!), opening up opponent's smash!
    const baseDepth = mods.state === 'exhausted' ? 3.55 : mods.state === 'tired' ? 5.05 : 5.65;
    const clearDepth = Math.max(2.8, Math.min(6.2, baseDepth + aimBias * 0.45));
    const xTarget = isLeft
      ? COURT.NET_X + clearDepth
      : COURT.NET_X - clearDepth;
    const angleDeg = 51;
    const solved = solveBallisticVelocity(
      contactX,
      contactY,
      xTarget,
      (angleDeg * Math.PI) / 180,
      11.0,
      31.5 * mods.powerMult
    );
    vx = solved.vx;
    vy = solved.vy;
    spendStamina(player, STAMINA_CFG.SHOT_COST.clear);
    player.stats.clears++;
  }

  launchShuttle(shuttle, {
    x: contactX,
    y: contactY,
    vx,
    vy,
    team: player.team,
    playerId: player.id,
    shotType: requested,
    isServe: false,
  });

  player.swingCooldown = PLAYER_CFG.SWING_COOLDOWN;
  player.swingTimer = PLAYER_CFG.SWING_ACTIVE_TIME;
  player.lastSwingType = requested;
  player.isJumpSmash = isJumpSmash;
  player.stats.shotsHit++;

  return {
    hit: true,
    shotType: requested,
    isJumpSmash,
  };
}

/**
 * Executes a legal BWF Doubles Serve (either Low Short Serve or Flick Long Serve).
 */
function executeDoublesServe(server, shuttle, serveStyle = SHOT_TYPES.SERVE_SHORT) {
  const isLeft = server.team === 'left';
  const contactX = server.x + server.facing * 0.32;
  const contactY = 1.12; // BWF rule: serve below 1.15m waist/rib height!

  let xTarget;
  let angleDeg;
  let shotType;

  if (serveStyle === SHOT_TYPES.SERVE_FLICK || serveStyle === SHOT_TYPES.CLEAR || serveStyle === SHOT_TYPES.SMASH) {
    // Surprise Doubles Flick Serve: aims just inside the doubles back service line (0.76m inset)
    shotType = SHOT_TYPES.SERVE_FLICK;
    const flickDepth = COURT.NET_X - COURT.DOUBLES_BACK_SERVICE_MARGIN - 0.35; // ~5.59m past net
    xTarget = isLeft ? COURT.NET_X + flickDepth : COURT.NET_X - flickDepth;
    angleDeg = 41;
  } else {
    // Classic Doubles Low Short Serve: skims tape and lands just past the 1.98m short service line
    shotType = SHOT_TYPES.SERVE_SHORT;
    const shortDepth = COURT.SHORT_SERVICE_DIST + 0.36; // ~2.34m past net
    xTarget = isLeft ? COURT.NET_X + shortDepth : COURT.NET_X - shortDepth;
    angleDeg = 29;
  }

  const solved = solveBallisticVelocity(
    contactX,
    contactY,
    xTarget,
    (angleDeg * Math.PI) / 180,
    8.0,
    27.0
  );

  launchShuttle(shuttle, {
    x: contactX,
    y: contactY,
    vx: solved.vx,
    vy: solved.vy,
    team: server.team,
    playerId: server.id,
    shotType,
    isServe: true,
  });

  spendStamina(server, STAMINA_CFG.SHOT_COST.serve);
  server.swingCooldown = PLAYER_CFG.SWING_COOLDOWN;
  server.swingTimer = PLAYER_CFG.SWING_ACTIVE_TIME;
  server.lastSwingType = shotType;
  server.stats.shotsHit++;

  return { shotType };
}


  // --- Module: src/match.js ---




/**
 * Builds the player roster for either 1v1 Singles ('singles') or 2v2 Doubles ('doubles').
 */
function buildRoster(matchMode, controllers, skins = {}) {
  if (matchMode === 'singles') {
    return [
      createPlayer({
        id: 'L1',
        name: '蓝方主将',
        team: 'left',
        slot: 0,
        controller: controllers.L1,
        skinId: skins.L1 || 'bluebox_cyan',
        isSingles: true,
      }),
      createPlayer({
        id: 'R1',
        name: '红方主将',
        team: 'right',
        slot: 0,
        controller: controllers.R1,
        skinId: skins.R1 || 'rymans_blaze',
        isSingles: true,
      }),
    ];
  }

  return [
    createPlayer({
      id: 'L1',
      name: '蓝方一号',
      team: 'left',
      slot: 0,
      controller: controllers.L1,
      skinId: skins.L1 || 'bluebox_cyan',
    }),
    createPlayer({
      id: 'L2',
      name: '蓝方二号',
      team: 'left',
      slot: 1,
      controller: controllers.L2,
      skinId: skins.L2 || 'hanebado_ribbon',
    }),
    createPlayer({
      id: 'R1',
      name: '红方一号',
      team: 'right',
      slot: 0,
      controller: controllers.R1,
      skinId: skins.R1 || 'rymans_blaze',
    }),
    createPlayer({
      id: 'R2',
      name: '红方二号',
      team: 'right',
      slot: 1,
      controller: controllers.R2,
      skinId: skins.R2 || 'telemetry_phantom',
    }),
  ];
}

/**
 * Creates a full 1v1 Singles or 2v2 Doubles Badminton match state.
 * Defaults to 'doubles' so all existing 2v2 physics, tactical, and RL pipelines remain 100% compatible.
 */
function createMatch(options = {}) {
  const matchMode = options.matchMode ?? 'doubles'; // 'singles' | 'doubles'
  const targetScore = options.targetScore ?? MATCH_CFG.DEFAULT_TARGET_SCORE;
  const headless = Boolean(options.headless);

  const controllers = {
    L1: options.controllers?.L1 ?? 'human_p1',
    L2: options.controllers?.L2 ?? 'ai_utility',
    R1: options.controllers?.R1 ?? 'ai_utility',
    R2: options.controllers?.R2 ?? 'ai_fsm',
  };

  const skins = {
    L1: options.skins?.L1 ?? 'bluebox_cyan',
    L2: options.skins?.L2 ?? 'hanebado_ribbon',
    R1: options.skins?.R1 ?? 'rymans_blaze',
    R2: options.skins?.R2 ?? 'telemetry_phantom',
  };

  const players = buildRoster(matchMode, controllers, skins);

  const match = {
    matchMode,
    seatControllers: controllers,
    seatSkins: skins,
    players,
    playerMap: Object.fromEntries(players.map((p) => [p.id, p])),
    shuttle: createShuttle(),
    score: { left: 0, right: 0 },
    targetScore,
    headless,

    phase: 'serve', // 'serve' | 'rally' | 'point_pause' | 'game_over'
    servingTeam: options.initialServingTeam ?? 'left',
    teamServerSlot: { left: 0, right: 0 }, // Rotates between teammate 0 and 1 on side-out in doubles
    serverId: 'L1',
    receiverId: 'R1',
    aiServeTimer: headless ? 0 : 0.65,
    pauseTimer: 0,

    // Tactical formation preference per team ('auto' | 'attack_fb' | 'defense_ss')
    teamFormationMode: {
      left: 'auto',
      right: 'auto',
    },

    // Rally & match statistics
    rallyHits: 0,
    totalShotsInMatch: 0,
    rallyTime: 0,
    totalRallies: 0,
    longestRally: 0,
    fastestSmashKmh: 0,
    peakSpeedKmh: 0,
    lastPointInfo: null, // { winnerTeam, reason, landingX, isInBounds, rallyHits }
    winnerTeam: null,

    // Frame events consumed by renderer, audio, and RL rewards
    events: [],
  };

  setupServePositions(match);
  return match;
}

/**
 * Places all 4 players into authentic BWF Doubles serve & receive positions
 * and attaches shuttle to the designated server.
 */
function setupServePositions(match) {
  const isSingles = match.matchMode === 'singles';
  const sTeam = match.servingTeam;
  const rTeam = sTeam === 'left' ? 'right' : 'left';
  const sSlot = isSingles ? 0 : match.teamServerSlot[sTeam];

  const server = match.players.find((p) => p.team === sTeam && p.slot === sSlot) || match.players.find((p) => p.team === sTeam);
  const receiver = match.players.find((p) => p.team === rTeam && p.slot === sSlot) || match.players.find((p) => p.team === rTeam);

  match.serverId = server.id;
  match.receiverId = receiver.id;
  match.phase = 'serve';
  match.rallyHits = 0;
  match.rallyTime = 0;
  match.aiServeTimer = match.headless ? 0 : 0.62;

  if (isSingles) {
    // 1v1 Singles: Server stands slightly deeper behind short service line (~1.1m behind); Receiver near mid-court base (~3.2m from net)
    if (sTeam === 'left') {
      server.x = COURT.NET_X - COURT.SHORT_SERVICE_DIST - 0.85; // ~3.87m
      receiver.x = COURT.NET_X + 3.25; // ~9.95m
    } else {
      server.x = COURT.NET_X + COURT.SHORT_SERVICE_DIST + 0.85; // ~9.53m
      receiver.x = COURT.NET_X - 3.25; // ~3.45m
    }
    server.roleLabel = '单打发球';
    receiver.roleLabel = '单打接发';
  } else {
    const serverPartner = match.players.find((p) => p.team === sTeam && p.slot !== sSlot);
    const receiverPartner = match.players.find((p) => p.team === rTeam && p.slot !== sSlot);
    // Position serving pair: Server near short service line, Partner mid-backcourt
    if (sTeam === 'left') {
      server.x = COURT.NET_X - COURT.SHORT_SERVICE_DIST - 0.35; // ~4.37m
      serverPartner.x = 2.15;
      receiver.x = COURT.NET_X + COURT.SHORT_SERVICE_DIST + 0.45; // ~9.13m
      receiverPartner.x = COURT.LENGTH - 2.15; // ~11.25m
    } else {
      server.x = COURT.NET_X + COURT.SHORT_SERVICE_DIST + 0.35; // ~9.03m
      serverPartner.x = COURT.LENGTH - 2.15;
      receiver.x = COURT.NET_X - COURT.SHORT_SERVICE_DIST - 0.45; // ~4.27m
      receiverPartner.x = 2.15;
    }
    server.roleLabel = '发球主控';
    serverPartner.roleLabel = '后场封杀';
    receiver.roleLabel = '接发抢网';
    receiverPartner.roleLabel = '后场防偷';
  }

  for (const p of match.players) {
    p.y = 0;
    p.vx = 0;
    p.vy = 0;
    p.onGround = true;
    p.isJumpSmash = false;
    p.swingCooldown = 0;
    p.swingTimer = 0;
  }

  // Hold shuttle in server's hand
  match.shuttle.inPlay = false;
  match.shuttle.grounded = false;
  match.shuttle.vx = 0;
  match.shuttle.vy = 0;
  match.shuttle.x = server.x + server.facing * 0.32;
  match.shuttle.y = 1.08;
  match.shuttle.speedKmh = 0;
  match.shuttle.trail = [];
}

/**
 * Checks if either team has won the match (Win by 2, capped at WIN_BY_TWO_CAP).
 */
function checkMatchWinner(score, targetScore) {
  const cap = Math.max(targetScore + 4, MATCH_CFG.WIN_BY_TWO_CAP);
  if (score.left >= targetScore || score.right >= targetScore) {
    if (Math.abs(score.left - score.right) >= 2 || score.left >= cap || score.right >= cap) {
      return score.left > score.right ? 'left' : 'right';
    }
  }
  return null;
}

/**
 * Adjudicates who wins the point when the shuttle hits the floor.
 */
function adjudicatePoint(match) {
  const s = match.shuttle;
  const hitterTeam = s.lastHitTeam || match.servingTeam;
  const otherTeam = hitterTeam === 'left' ? 'right' : 'left';

  const landedOnOpponentSide =
    (hitterTeam === 'left' && s.x >= COURT.NET_X) ||
    (hitterTeam === 'right' && s.x <= COURT.NET_X);

  let winnerTeam;
  let reason;
  let isInBounds = false;

  if (!landedOnOpponentSide) {
    winnerTeam = otherTeam;
    reason = s.touchedNet ? '触网未过界' : '击球未过网';
  } else {
    const isIn = isShuttleInCourt(s.x, otherTeam, s.isServeShot, match.matchMode);
    isInBounds = isIn;
    if (isIn) {
      winnerTeam = hitterTeam;
      if (s.isServeShot) {
        reason = '发球直接得分';
      } else if (s.lastShotType === SHOT_TYPES.SMASH) {
        reason = '扣杀得分';
      } else if (s.lastShotType === SHOT_TYPES.DROP) {
        reason = '吊球得分';
      } else {
        reason = '界内落地得分';
      }
    } else {
      winnerTeam = otherTeam;
      if (s.isServeShot) {
        const distFromNet = Math.abs(s.x - COURT.NET_X);
        reason =
          distFromNet < COURT.SHORT_SERVICE_DIST
            ? '发球未过前发球线'
            : match.matchMode === 'singles'
              ? '单打发球出底线'
              : '双打发球出后发球线';
      } else {
        reason = '击球出底线界外';
      }
    }
  }

  match.score[winnerTeam] += 1;
  match.totalRallies += 1;
  if (match.rallyHits > match.longestRally) {
    match.longestRally = match.rallyHits;
  }

  // BWF Service Rotation:
  if (winnerTeam !== match.servingTeam) {
    match.servingTeam = winnerTeam;
    if (match.matchMode === 'doubles') {
      match.teamServerSlot[winnerTeam] = (match.teamServerSlot[winnerTeam] + 1) % 2;
    } else {
      match.teamServerSlot[winnerTeam] = 0;
    }
  }

  // Partial stamina recovery between rallies (preserves strategic multi-rally fatigue!)
  for (const p of match.players) {
    recoverStamina(p, STAMINA_CFG.BETWEEN_POINT_RECOVERY);
  }

  match.lastPointInfo = {
    winnerTeam,
    reason,
    landingX: s.x,
    isInBounds,
    rallyHits: match.rallyHits,
    lastHitterId: s.lastHitPlayerId,
    lastShotType: s.lastShotType,
  };

  match.events.push({
    type: 'point',
    ...match.lastPointInfo,
    score: { ...match.score },
  });

  const matchWinner = checkMatchWinner(match.score, match.targetScore);
  if (matchWinner) {
    match.winnerTeam = matchWinner;
    match.phase = 'game_over';
    match.events.push({ type: 'game_over', winnerTeam: matchWinner });
    return;
  }

  if (match.headless) {
    setupServePositions(match);
  } else {
    match.phase = 'point_pause';
    match.pauseTimer = MATCH_CFG.POINT_PAUSE_DURATION;
  }
}

/**
 * Advances the entire 2v2 doubles match by dt seconds.
 * @param {object} match
 * @param {Record<string, object>} actionsByPlayerId - Map of playerId -> Action
 * @param {number} dt
 */
function stepMatch(match, actionsByPlayerId = {}, dt = PHYSICS.FIXED_DT) {
  match.events.length = 0;

  if (match.phase === 'game_over') {
    return match.events;
  }

  if (match.phase === 'point_pause') {
    match.pauseTimer -= dt;
    // Let players gently decelerate & breathe during celebration pause
    for (const p of match.players) {
      stepPlayerKinematics(p, { move: 0 }, dt);
    }
    if (match.pauseTimer <= 0) {
      setupServePositions(match);
    }
    return match.events;
  }

  if (match.phase === 'serve') {
    const server = match.playerMap[match.serverId];
    const serverAction = actionsByPlayerId[server.id] || {};

    // Allow server minor horizontal positioning inside their valid service zone before serving
    stepPlayerKinematics(server, { move: serverAction.move || 0, sprint: false, jump: false }, dt);
    if (server.team === 'left') {
      server.x = Math.max(1.1, Math.min(COURT.NET_X - COURT.SHORT_SERVICE_DIST - 0.2, server.x));
    } else {
      server.x = Math.max(
        COURT.NET_X + COURT.SHORT_SERVICE_DIST + 0.2,
        Math.min(COURT.LENGTH - 1.1, server.x)
      );
    }

    // Other 3 players can also adjust stance before serve
    for (const p of match.players) {
      if (p.id === server.id) continue;
      const act = actionsByPlayerId[p.id] || {};
      stepPlayerKinematics(p, { move: act.move || 0, sprint: false, jump: false }, dt);
    }

    // Keep shuttle tracking server's hand
    match.shuttle.x = server.x + server.facing * 0.32;
    match.shuttle.y = 1.08;

    const isHumanServer =
      server.controller === 'human_p1' || server.controller === 'human_p2';

    if (!isHumanServer && match.aiServeTimer > 0) {
      match.aiServeTimer -= dt;
    }

    const shouldServeNow = isHumanServer
      ? Boolean(serverAction.swing)
      : match.aiServeTimer <= 0 && Boolean(serverAction.swing || true);

    if (shouldServeNow) {
      const requestedServe =
        serverAction.swing === SHOT_TYPES.CLEAR ||
        serverAction.swing === SHOT_TYPES.SMASH ||
        serverAction.swing === SHOT_TYPES.SERVE_FLICK
          ? SHOT_TYPES.SERVE_FLICK
          : SHOT_TYPES.SERVE_SHORT;

      const { shotType } = executeDoublesServe(server, match.shuttle, requestedServe);
      match.phase = 'rally';
      match.rallyHits = 1;
      match.totalShotsInMatch += 1;
      match.rallyTime = 0;
      if (match.shuttle.speedKmh > match.peakSpeedKmh) {
        match.peakSpeedKmh = match.shuttle.speedKmh;
      }
      match.events.push({
        type: 'serve',
        playerId: server.id,
        team: server.team,
        shotType,
        x: match.shuttle.x,
        y: match.shuttle.y,
        speedKmh: match.shuttle.speedKmh,
      });
    }

    return match.events;
  }

  // Active 'rally' phase
  match.rallyTime += dt;

  // 1. Update all 4 players' movement & stamina
  for (const p of match.players) {
    const act = actionsByPlayerId[p.id] || {};
    stepPlayerKinematics(p, act, dt);
  }

  // 2. Resolve swing attempts (only players on non-lastHitTeam can strike shuttle)
  for (const p of match.players) {
    const act = actionsByPlayerId[p.id];
    if (!act || !act.swing) continue;
    const strike = tryStrikeShuttle(p, match.shuttle, act);
    if (strike.hit) {
      match.rallyHits += 1;
      match.totalShotsInMatch += 1;
      if (match.shuttle.speedKmh > match.peakSpeedKmh) {
        match.peakSpeedKmh = match.shuttle.speedKmh;
      }
      if (
        strike.shotType === SHOT_TYPES.SMASH &&
        match.shuttle.speedKmh > match.fastestSmashKmh
      ) {
        match.fastestSmashKmh = match.shuttle.speedKmh;
      }
      match.events.push({
        type: 'hit',
        playerId: p.id,
        team: p.team,
        shotType: strike.shotType,
        isJumpSmash: strike.isJumpSmash,
        x: match.shuttle.x,
        y: match.shuttle.y,
        speedKmh: match.shuttle.speedKmh,
      });
    } else if (strike.whiffed) {
      match.events.push({
        type: 'whiff',
        playerId: p.id,
        team: p.team,
        x: p.x,
        y: p.y + 1.1,
      });
    }
  }

  // 3. Advance shuttlecock aerodynamics
  const shuttleEvents = stepShuttle(match.shuttle, dt, !match.headless);
  if (shuttleEvents.hitNet) {
    match.events.push({
      type: 'net',
      x: COURT.NET_X,
      y: match.shuttle.y,
    });
  }

  if (shuttleEvents.hitFloor) {
    adjudicatePoint(match);
  }

  return match.events;
}

/**
 * Resets scores, player stamina, and stats for a brand-new game while preserving controller assignments.
 */
function resetMatch(match, newOptions = {}) {
  if (newOptions.targetScore) {
    match.targetScore = newOptions.targetScore;
  }
  if (newOptions.controllers) {
    match.seatControllers = { ...match.seatControllers, ...newOptions.controllers };
  }
  if (newOptions.skins) {
    match.seatSkins = { ...match.seatSkins, ...newOptions.skins };
  }

  const modeChanged =
    newOptions.matchMode && newOptions.matchMode !== match.matchMode;
  if (modeChanged) {
    match.matchMode = newOptions.matchMode;
  }

  if (modeChanged || newOptions.rebuildRoster) {
    match.players = buildRoster(
      match.matchMode,
      match.seatControllers,
      match.seatSkins
    );
    match.playerMap = Object.fromEntries(match.players.map((p) => [p.id, p]));
  } else {
    for (const p of match.players) {
      if (match.seatControllers[p.id]) {
        p.controller = match.seatControllers[p.id];
      }
      if (match.seatSkins[p.id]) {
        p.skinId = match.seatSkins[p.id];
      }
    }
  }

  match.score.left = 0;
  match.score.right = 0;
  match.servingTeam = 'left';
  match.teamServerSlot = { left: 0, right: 0 };
  match.totalRallies = 0;
  match.totalShotsInMatch = 0;
  match.longestRally = 0;
  match.fastestSmashKmh = 0;
  match.peakSpeedKmh = 0;
  match.lastPointInfo = null;
  match.winnerTeam = null;

  for (const p of match.players) {
    p.stamina = STAMINA_CFG.MAX;
    p.fatigueState = 'fresh';
    p.stats = {
      shotsHit: 0,
      smashes: 0,
      drops: 0,
      clears: 0,
      drives: 0,
      staminaSpent: 0,
    };
  }

  setupServePositions(match);
}


  // --- Module: src/ai/predictor.js ---



/**
 * Simulates the shuttlecock trajectory forward in time using the exact RK2 aerodynamic drag
 * & net collision physics to predict landing spot, flight curve, and optimal strike windows.
 */
function predictShuttleTrajectory(
  shuttle,
  maxHorizonSec = 2.6,
  matchMode = 'doubles'
) {
  if (!shuttle.inPlay || shuttle.grounded) {
    return {
      valid: false,
      points: [],
      landingX: shuttle.x,
      landingTime: 0,
      targetSide: shuttle.x < COURT.NET_X ? 'left' : 'right',
      willCrossNet: false,
      willLandIn: true,
      netClearanceY: null,
      jumpSmashPoint: null,
      standingStrikePoint: null,
      lowSavePoint: null,
    };
  }

  const dt = 1 / 60;
  const maxSteps = Math.ceil(maxHorizonSec / dt);

  let x = shuttle.x;
  let y = shuttle.y;
  let vx = shuttle.vx;
  let vy = shuttle.vy;
  let crossedNet = shuttle.crossedNet;
  let netClearanceY = null;

  const hitterTeam = shuttle.lastHitTeam;
  const receivingTeam = hitterTeam === 'left' ? 'right' : 'left';

  const points = [{ x, y, t: 0 }];
  let jumpSmashPoint = null;
  let standingStrikePoint = null;
  let lowSavePoint = null;
  let t = 0;

  for (let step = 1; step <= maxSteps; step++) {
    const prevX = x;
    const prevY = y;

    const a1 = computeShuttleAccel(vx, vy);
    const mvx = vx + 0.5 * dt * a1.ax;
    const mvy = vy + 0.5 * dt * a1.ay;
    const a2 = computeShuttleAccel(mvx, mvy);

    vx += dt * a2.ax;
    vy += dt * a2.ay;
    x += dt * mvx;
    y += dt * mvy;
    t += dt;

    if (y > COURT.CEILING) {
      y = COURT.CEILING;
      if (vy > 0) vy *= -0.35;
    }

    // Net crossing check
    const crossedLR = prevX < COURT.NET_X && x >= COURT.NET_X;
    const crossedRL = prevX > COURT.NET_X && x <= COURT.NET_X;
    if (crossedLR || crossedRL) {
      const ratio =
        Math.abs(x - prevX) > 1e-8 ? (COURT.NET_X - prevX) / (x - prevX) : 0.5;
      const yAtNet = prevY + ratio * (y - prevY);
      netClearanceY = yAtNet;

      if (yAtNet <= COURT.NET_HEIGHT + PHYSICS.SHUTTLE_RADIUS * 0.55) {
        if (yAtNet >= COURT.NET_HEIGHT - 0.05 && Math.abs(vx) > 3.5) {
          vx *= 0.28;
          vy = Math.max(vy * 0.25, 1.1);
          y = COURT.NET_HEIGHT + 0.05;
          crossedNet = true;
        } else {
          const sign = crossedLR ? -1 : 1;
          x = COURT.NET_X + sign * (COURT.NET_HALF_WIDTH + PHYSICS.SHUTTLE_RADIUS);
          vx = -vx * PHYSICS.NET_RESTITUTION;
          vy *= 0.45;
        }
      } else {
        crossedNet = true;
      }
    }

    if (step % 2 === 0) {
      points.push({ x, y, t });
    }

    const onReceiverSide =
      (receivingTeam === 'left' && x <= COURT.NET_X - 0.12) ||
      (receivingTeam === 'right' && x >= COURT.NET_X + 0.12);

    if (onReceiverSide) {
      // High Jump-Smash window: shuttle between 2.28m and 2.95m and descending (or near peak)
      if (!jumpSmashPoint && y >= 2.25 && y <= 3.05 && vy <= 2.2) {
        jumpSmashPoint = { x, y, t };
      }
      // Comfortable standing overhead/drive interception: descending through ~1.55m..1.78m
      if (!standingStrikePoint && y <= 1.76 && y >= 1.18 && vy <= 0.8) {
        standingStrikePoint = { x, y, t };
      }
      // Low lunging dig save: descending through ~0.62m
      if (!lowSavePoint && y <= 0.72 && y >= 0.25 && vy < 0) {
        lowSavePoint = { x, y, t };
      }
    }

    if (y <= PHYSICS.SHUTTLE_RADIUS) {
      y = PHYSICS.SHUTTLE_RADIUS;
      points.push({ x, y, t });
      break;
    }
  }

  const targetSide = x < COURT.NET_X ? 'left' : 'right';
  const willLandIn =
    targetSide === receivingTeam &&
    isShuttleInCourt(x, receivingTeam, shuttle.isServeShot, matchMode);

  return {
    valid: true,
    points,
    landingX: x,
    landingTime: t,
    targetSide,
    willCrossNet: crossedNet || targetSide === receivingTeam,
    willLandIn,
    netClearanceY,
    jumpSmashPoint,
    standingStrikePoint:
      standingStrikePoint || lowSavePoint || { x, y: 0.9, t },
    lowSavePoint: lowSavePoint || { x, y: 0.45, t },
  };
}


  // --- Module: src/ai/coordinator.js ---



/**
 * Doubles Tactical Coordinator (2v2 Responsibility & Formation Engine)
 * Computes:
 *  - Who on each team is responsible for intercepting an incoming shuttle (Interceptor vs Cover Partner)
 *  - Dynamic Front-Back Attack (前封后攻) vs Staggered Zone Defense (分区接杀) anchor coordinates
 *  - Stamina-aware rotation: fresher teammate covers larger zone so fatigued teammate can hold net & recover!
 */
function computeTeamCoordination(match, team, prediction) {
  const teammates = match.players.filter((p) => p.team === team);
  const [p0, p1] = teammates;
  const isLeft = team === 'left';
  const netDir = isLeft ? 1 : -1; // Direction pointing toward the net

  // Helper to convert "distance from net" into world X coordinate for this team
  const xAtDistFromNet = (dist) =>
    isLeft ? COURT.NET_X - dist : COURT.NET_X + dist;

  // Serve phase: keep serve/receive preset anchors
  if (match.phase !== 'rally' || !prediction.valid) {
    const assignments = {};
    for (const p of teammates) {
      assignments[p.id] = { role: 'ready', targetX: p.x, shouldJumpSmash: false };
    }
    return {
      mode: 'serve_ready',
      interceptorId: match.receiverId,
      assignments,
    };
  }

  // 1v1 Singles Mode: Lone player handles both interception and center-base recovery (单打回中待机)
  if (teammates.length === 1) {
    const solo = p0;
    const shuttleIncoming =
      match.shuttle.lastHitTeam !== team &&
      (prediction.targetSide === team ||
        (isLeft && match.shuttle.vx < 0) ||
        (!isLeft && match.shuttle.vx > 0));

    if (!shuttleIncoming) {
      const baseCenterX = xAtDistFromNet(3.3);
      solo.roleLabel = '单打回中';
      solo.targetDebugX = baseCenterX;
      return {
        mode: 'singles_base',
        interceptorId: null,
        assignments: {
          [solo.id]: { role: 'formation_center', targetX: baseCenterX, shouldJumpSmash: false },
        },
      };
    }

    const strikePt = prediction.standingStrikePoint || {
      x: prediction.landingX,
      y: 1.2,
      t: prediction.landingTime,
    };
    const clampedX = isLeft
      ? Math.max(-0.35, Math.min(COURT.NET_X - 0.38, strikePt.x))
      : Math.max(COURT.NET_X + 0.38, Math.min(COURT.LENGTH + 0.35, strikePt.x));

    let finalInterceptX = clampedX - netDir * 0.24;
    let shouldJumpSmash = false;
    if (
      prediction.jumpSmashPoint &&
      solo.stamina >= 36 &&
      prediction.jumpSmashPoint.t >= 0.22
    ) {
      const jsX = prediction.jumpSmashPoint.x;
      const timeNeeded = Math.abs(jsX - solo.x) / (PLAYER_CFG.BASE_SPEED * 0.95);
      if (timeNeeded <= prediction.jumpSmashPoint.t - 0.12) {
        finalInterceptX = jsX - netDir * 0.24;
        shouldJumpSmash = true;
      }
    }

    finalInterceptX = isLeft
      ? Math.max(-0.45, Math.min(COURT.NET_X - 0.36, finalInterceptX))
      : Math.max(COURT.NET_X + 0.36, Math.min(COURT.LENGTH + 0.45, finalInterceptX));

    solo.roleLabel = shouldJumpSmash ? '单打跳杀' : '单打迎球';
    solo.targetDebugX = finalInterceptX;

    return {
      mode: 'intercept',
      interceptorId: solo.id,
      assignments: {
        [solo.id]: {
          role: 'interceptor',
          targetX: finalInterceptX,
          strikeTime: shouldJumpSmash ? prediction.jumpSmashPoint.t : strikePt.t,
          shouldJumpSmash,
        },
      },
    };
  }

  const shuttleIncoming =
    match.shuttle.lastHitTeam !== team &&
    (prediction.targetSide === team ||
      (isLeft && match.shuttle.vx < 0) ||
      (!isLeft && match.shuttle.vx > 0));

  if (shuttleIncoming) {
    // Choose best strike target point (standing strike or low save)
    const strikePt = prediction.standingStrikePoint || {
      x: prediction.landingX,
      y: 1.2,
      t: prediction.landingTime,
    };

    // Clamp target X inside playable court reach
    const targetX = isLeft
      ? Math.max(-0.35, Math.min(COURT.NET_X - 0.38, strikePt.x))
      : Math.max(COURT.NET_X + 0.38, Math.min(COURT.LENGTH + 0.35, strikePt.x));

    // Evaluate Responsibility Cost J_i for both teammates (accounting for Stamina & Human UX!)
    const evalCost = (player) => {
      const mods = getFatigueModifiers(player.stamina);
      const effSpeed = PLAYER_CFG.BASE_SPEED * mods.speedMult;
      const dist = Math.abs(targetX - player.x);
      const travelTime = dist / Math.max(2.5, effSpeed);

      // Stamina bonus: fresher teammate eagerly takes contested mid-court balls to let tired partner rest!
      const staminaPenalty = (1 - player.stamina / 100) * 0.42;

      // Human priority zone: if human P1/P2 is already close (< 1.55m), let human enjoy hitting it!
      const isHuman = player.controller.startsWith('human');
      const humanBonus = isHuman && dist < 1.55 ? -0.26 : 0;

      return travelTime + staminaPenalty + humanBonus;
    };

    const cost0 = evalCost(p0);
    const cost1 = evalCost(p1);
    const interceptor = cost0 <= cost1 ? p0 : p1;
    const coverPartner = interceptor.id === p0.id ? p1 : p0;

    // Check if interceptor has enough time & stamina to set up an airborne Jump Smash!
    let finalInterceptX = targetX;
    let shouldJumpSmash = false;
    if (
      prediction.jumpSmashPoint &&
      interceptor.stamina >= 36 &&
      prediction.jumpSmashPoint.t >= 0.22
    ) {
      const jsX = prediction.jumpSmashPoint.x;
      const distToJs = Math.abs(jsX - interceptor.x);
      const timeNeeded = distToJs / (PLAYER_CFG.BASE_SPEED * 0.95);
      if (timeNeeded <= prediction.jumpSmashPoint.t - 0.12) {
        // Position slightly behind shuttle (-netDir * 0.26m) so racket sweet-spot meets shuttle in front!
        finalInterceptX = jsX - netDir * 0.24;
        shouldJumpSmash = true;
      }
    } else {
      // Position slightly behind strike point so strikeOrigin (x + facing*0.28) aligns squarely
      finalInterceptX = targetX - netDir * 0.24;
    }

    finalInterceptX = isLeft
      ? Math.max(-0.45, Math.min(COURT.NET_X - 0.36, finalInterceptX))
      : Math.max(COURT.NET_X + 0.36, Math.min(COURT.LENGTH + 0.45, finalInterceptX));

    // Complementary Rotation for Cover Partner:
    // If interceptor goes Backcourt (distFromNet > 3.0m), partner rotates to Front Net (1.90m) & rests!
    // If interceptor goes Frontcourt (distFromNet <= 3.0m), partner drops to Mid-Backcourt (4.45m)!
    const interceptDistFromNet = Math.abs(COURT.NET_X - finalInterceptX);
    const coverDistFromNet = interceptDistFromNet > 3.0 ? 1.92 : 4.45;
    const coverX = xAtDistFromNet(coverDistFromNet);

    interceptor.roleLabel = shouldJumpSmash ? '起跳重杀' : '主接迎球';
    coverPartner.roleLabel =
      interceptDistFromNet > 3.0 ? '前场封网·回体' : '后场补位·回体';
    interceptor.targetDebugX = finalInterceptX;
    coverPartner.targetDebugX = coverX;

    return {
      mode: 'intercept',
      interceptorId: interceptor.id,
      assignments: {
        [interceptor.id]: {
          role: 'interceptor',
          targetX: finalInterceptX,
          strikeTime: shouldJumpSmash
            ? prediction.jumpSmashPoint.t
            : strikePt.t,
          shouldJumpSmash,
        },
        [coverPartner.id]: {
          role: 'cover',
          targetX: coverX,
          shouldJumpSmash: false,
        },
      },
    };
  }

  // Shuttle is flying AWAY toward opponents: form Tactical Formation!
  const pref = match.teamFormationMode[team] || 'auto';
  const lastShot = match.shuttle.lastShotType;

  let formation = pref;
  if (formation === 'auto') {
    // Attacking Front-Back when we played an aggressive/downward/short shot;
    // Defensive Staggered Zones when we lifted a high Clear or Flick Serve!
    const isAttackingShot =
      lastShot === SHOT_TYPES.SMASH ||
      lastShot === SHOT_TYPES.DROP ||
      lastShot === SHOT_TYPES.DRIVE ||
      lastShot === SHOT_TYPES.SERVE_SHORT;
    formation = isAttackingShot ? 'attack_fb' : 'defense_ss';
  }

  // Decide who takes front anchor vs back anchor:
  // If one teammate is much lower on stamina (< 42%) while the other is fresher,
  // put the tired teammate at the Front anchor (shorter travel + faster recovery) and fresher in Backcourt!
  let frontPlayer;
  let backPlayer;

  const stamDiff = p0.stamina - p1.stamina;
  if (Math.abs(stamDiff) > 22) {
    frontPlayer = stamDiff < 0 ? p0 : p1; // Lower stamina rests/guards front net
    backPlayer = frontPlayer.id === p0.id ? p1 : p0;
  } else {
    // Otherwise assign whoever is already closer to the net to minimize wasted running stamina!
    const d0 = Math.abs(COURT.NET_X - p0.x);
    const d1 = Math.abs(COURT.NET_X - p1.x);
    frontPlayer = d0 <= d1 ? p0 : p1;
    backPlayer = frontPlayer.id === p0.id ? p1 : p0;
  }

  let frontDist;
  let backDist;
  if (formation === 'attack_fb') {
    frontDist = 1.95; // Tight net-kill readiness
    backDist = 4.45; // Coiled backcourt cannon
    frontPlayer.roleLabel = '前封抢网';
    backPlayer.roleLabel = '后攻重炮';
  } else {
    frontDist = 2.65; // Defensive front-mid digger
    backDist = 4.75; // Defensive deep smash/clear cover
    frontPlayer.roleLabel = '接杀前防';
    backPlayer.roleLabel = '接杀深防';
  }

  const frontX = xAtDistFromNet(frontDist);
  const backX = xAtDistFromNet(backDist);
  frontPlayer.targetDebugX = frontX;
  backPlayer.targetDebugX = backX;

  return {
    mode: formation,
    interceptorId: null,
    assignments: {
      [frontPlayer.id]: {
        role: 'formation_front',
        targetX: frontX,
        shouldJumpSmash: false,
      },
      [backPlayer.id]: {
        role: 'formation_back',
        targetX: backX,
        shouldJumpSmash: false,
      },
    },
  };
}


  // --- Module: src/ai/tactical_ai.js ---



/**
 * Shared movement helper to glide a player to targetX with a clean deadzone
 * so non-chasing doubles partners come to a full stop (vx=0) and rapidly regenerate Stamina!
 */
function computeMoveToward(player, targetX, urgency = 'normal') {
  const dx = targetX - player.x;
  const deadzone = urgency === 'urgent' ? 0.08 : 0.18;

  if (Math.abs(dx) <= deadzone) {
    return { move: 0, sprint: false };
  }

  const dir = Math.sign(dx);
  const wantsSprint =
    urgency === 'urgent' && Math.abs(dx) > 1.15 && player.stamina > 30;

  // Smooth proportional slowdown when approaching formation spot so AI doesn't jitter back and forth
  const scale =
    urgency !== 'urgent' && Math.abs(dx) < 0.55
      ? Math.max(0.35, Math.abs(dx) / 0.55)
      : 1.0;

  return {
    move: dir * scale,
    sprint: wantsSprint,
  };
}

/**
 * Tier 1 AI: Finite State Machine (FSM) Doubles Bot ('ai_fsm')
 * States: SERVE -> FORMATION_ROTATE -> INTERCEPT_CHASE -> JUMP_ATTACK / STRIKE
 */
function decideFsmAction(player, match, coordination, prediction) {
  // 1. Serving logic
  if (match.phase === 'serve') {
    if (match.serverId === player.id) {
      // 82% tight doubles short serve, 18% surprise flick serve
      const serveChoice =
        ((match.totalRallies + player.slot) % 5 === 3)
          ? SHOT_TYPES.SERVE_FLICK
          : SHOT_TYPES.SERVE_SHORT;
      return {
        move: 0,
        jump: false,
        sprint: false,
        swing: serveChoice,
        probs: { clear: 0.18, drop: 0.82, drive: 0, smash: 0 },
      };
    }
    return { move: 0, jump: false, sprint: false, swing: null };
  }

  if (match.phase !== 'rally') {
    return { move: 0, jump: false, sprint: false, swing: null };
  }

  const assign = coordination.assignments[player.id];
  if (!assign) {
    return { move: 0, jump: false, sprint: false, swing: null };
  }

  // Non-intercepting partner holds tactical formation & regenerates stamina
  if (assign.role !== 'interceptor') {
    const mv = computeMoveToward(player, assign.targetX, 'formation');
    return { ...mv, jump: false, swing: null };
  }

  // Active Interceptor state
  // Tier 1 FSM has a realistic 0.14s human reaction delay against fast opponent smashes/drives
  const shuttleSpeed = Math.hypot(match.shuttle.vx, match.shuttle.vy);
  if (
    (match.shuttle.lastShotType === SHOT_TYPES.SMASH ||
      match.shuttle.lastShotType === SHOT_TYPES.DRIVE) &&
    shuttleSpeed > 19.5 &&
    !match.shuttle.crossedNet
  ) {
    return { move: 0, jump: false, sprint: false, swing: null };
  }

  const mv = computeMoveToward(player, assign.targetX, 'urgent');

  // Check jump timing for high jump-smash
  let jump = false;
  if (
    assign.shouldJumpSmash &&
    player.onGround &&
    Math.abs(assign.targetX - player.x) < 0.65 &&
    assign.strikeTime <= 0.34 &&
    assign.strikeTime >= 0.14
  ) {
    jump = true;
  }

  // Check if shuttle is currently inside racket reach
  let swing = null;
  let probs = { clear: 0.45, drop: 0.2, drive: 0.2, smash: 0.15 };

  if (canPlayerReachShuttle(player, match.shuttle)) {
    const sy = match.shuttle.y;
    const distToNet = Math.abs(COURT.NET_X - match.shuttle.x);

    if (sy >= 1.95 && player.stamina >= 32) {
      swing = SHOT_TYPES.SMASH;
      probs = { clear: 0.15, drop: 0.15, drive: 0.1, smash: 0.6 };
    } else if (distToNet < 2.25 && sy < 1.35) {
      // Frontcourt net exchange: alternate drop and defensive high lift
      swing = match.rallyHits % 3 === 0 ? SHOT_TYPES.DROP : SHOT_TYPES.CLEAR;
      probs = { clear: 0.5, drop: 0.4, drive: 0.1, smash: 0 };
    } else if (sy >= 1.48 && distToNet < 4.2) {
      swing = SHOT_TYPES.DRIVE;
      probs = { clear: 0.25, drop: 0.15, drive: 0.5, smash: 0.1 };
    } else {
      swing = SHOT_TYPES.CLEAR;
      probs = { clear: 0.68, drop: 0.17, drive: 0.15, smash: 0 };
    }
  }

  return {
    ...mv,
    jump,
    swing,
    aimBias: 0,
    probs,
  };
}

/**
 * Evaluates spatial open-court gaps & opponent stamina vulnerability to score all 4 shot types:
 *   U(a) = OpenSpace(a) + FatigueExploit(a) + KillPotential(a) - SelfStaminaRisk(a)
 */
function evaluateShotUtilities(player, match) {
  const opponents = match.players.filter((p) => p.team !== player.team);
  const sy = match.shuttle.y;
  const distToNet = Math.abs(COURT.NET_X - match.shuttle.x);

  // Compute opponent distances from net (sorted closest to farthest)
  const oppDists = opponents
    .map((o) => ({ dist: Math.abs(COURT.NET_X - o.x), stamina: o.stamina }))
    .sort((a, b) => a.dist - b.dist);

  const frontOpp = oppDists[0];
  const backOpp = oppDists[1] || oppDists[0];
  const minOppStamina = Math.min(frontOpp.stamina, backOpp.stamina);

  // 1. CLEAR Utility: great when backcourt is left unguarded (< 4.3m) or when WE need time to recover stamina!
  let uClear = 0.35;
  if (backOpp.dist < 4.15) uClear += 0.48; // Lob over shallow defenders!
  if (player.stamina < 38) uClear += 0.45; // High clear buys ~1.6s hang-time for stamina recovery!
  if (backOpp.stamina < 35) uClear += 0.25; // Punish exhausted backcourt opponent

  // 2. DROP Utility: lethal when both opponents are pushed deep (frontOpp.dist > 2.65m) or tired!
  let uDrop = 0.3;
  if (frontOpp.dist > 2.65) uDrop += 0.58; // Wide-open frontcourt!
  if (minOppStamina < 42 && frontOpp.dist > 2.2) uDrop += 0.32; // Force exhausted sprint to net!
  if (distToNet > 4.9 && sy < 1.35) uDrop -= 0.25; // Risky to slow-drop from low deep corner

  // 3. DRIVE Utility: fast flat midcourt pass when opponents are split too wide or stuck mid-transition
  let uDrive = 0.28;
  const gapBetweenOpps = backOpp.dist - frontOpp.dist;
  if (gapBetweenOpps > 2.9 && sy >= 1.32) uDrive += 0.42;
  if (sy >= 1.45 && sy < 1.85 && distToNet < 3.6) uDrive += 0.3;

  // 4. SMASH Utility: devastating when high contact point (y >= 1.82m / airborne) and good stamina!
  let uSmash = 0.05;
  if (sy >= 1.74) {
    uSmash = 0.45 + Math.min(0.65, (sy - 1.74) * 0.62);
    if (!player.onGround && sy >= 2.2) uSmash += 0.42; // Jump-smash opportunity!
    if (frontOpp.dist < 2.1 || gapBetweenOpps > 2.6) uSmash += 0.22;
    if (player.stamina < 28) uSmash -= 0.65; // Avoid draining last stamina into a weak floater smash!
  } else {
    uSmash = -1.2; // Physically below smash height
  }

  // Convert utilities to clean Softmax probabilities (Temperature = 0.32) for explainable HUD visualization
  const temp = 0.32;
  const raw = {
    clear: Math.exp(uClear / temp),
    drop: Math.exp(uDrop / temp),
    drive: Math.exp(uDrive / temp),
    smash: sy >= 1.74 ? Math.exp(uSmash / temp) : 0.01,
  };
  const sum = raw.clear + raw.drop + raw.drive + raw.smash;
  const probs = {
    clear: raw.clear / sum,
    drop: raw.drop / sum,
    drive: raw.drive / sum,
    smash: raw.smash / sum,
  };

  // Pick highest-utility action
  let bestShot = SHOT_TYPES.CLEAR;
  let bestProb = probs.clear;
  if (probs.drop > bestProb) {
    bestShot = SHOT_TYPES.DROP;
    bestProb = probs.drop;
  }
  if (probs.drive > bestProb) {
    bestShot = SHOT_TYPES.DRIVE;
    bestProb = probs.drive;
  }
  if (probs.smash > bestProb && sy >= 1.74) {
    bestShot = SHOT_TYPES.SMASH;
    bestProb = probs.smash;
  }

  // Aim bias: place drops tighter (-0.75) when front opponent is far; aim smashes into widest court gap!
  let aimBias = 0.25;
  if (bestShot === SHOT_TYPES.DROP) {
    aimBias = frontOpp.dist > 2.3 ? -0.78 : -0.35;
  } else if (bestShot === SHOT_TYPES.SMASH) {
    // Steep short smash (-0.85) if front defender is deep; deep corner smash (+0.85) if back defender is shallow!
    aimBias = frontOpp.dist > 2.45 ? -0.85 : backOpp.dist < 4.5 ? 0.85 : -0.45;
  } else if (bestShot === SHOT_TYPES.CLEAR) {
    aimBias = 0.72;
  }

  return { bestShot, aimBias, probs };
}

/**
 * Tier 2 AI: Spatial Utility & Fatigue-Exploiting Doubles AI ('ai_utility')
 */
function decideUtilityAction(player, match, coordination, prediction) {
  if (match.phase === 'serve') {
    if (match.serverId === player.id) {
      // Check if receiver is standing too close to short service line -> punish with Flick Serve!
      const receiver = match.playerMap[match.receiverId];
      const recDist = receiver ? Math.abs(COURT.NET_X - receiver.x) : 2.5;
      const flick = recDist < 2.25 || (match.totalRallies % 6 === 4);
      return {
        move: 0,
        jump: false,
        sprint: false,
        swing: flick ? SHOT_TYPES.SERVE_FLICK : SHOT_TYPES.SERVE_SHORT,
        probs: flick
          ? { clear: 0.78, drop: 0.22, drive: 0, smash: 0 }
          : { clear: 0.14, drop: 0.86, drive: 0, smash: 0 },
      };
    }
    return { move: 0, jump: false, sprint: false, swing: null };
  }

  if (match.phase !== 'rally') {
    return { move: 0, jump: false, sprint: false, swing: null };
  }

  const assign = coordination.assignments[player.id];
  if (!assign || assign.role !== 'interceptor') {
    const targetX = assign ? assign.targetX : player.x;
    const mv = computeMoveToward(player, targetX, 'formation');
    return { ...mv, jump: false, swing: null };
  }

  // Smart Out-Ball Judgement: if shuttle is clearly flying >0.42m out past back baseline, leave it!
  if (
    prediction.valid &&
    !prediction.willLandIn &&
    (prediction.landingX < -0.42 || prediction.landingX > COURT.LENGTH + 0.42)
  ) {
    player.roleLabel = '判断出界·让球!';
    const mv = computeMoveToward(player, player.x, 'formation');
    return { ...mv, jump: false, swing: null };
  }

  const mv = computeMoveToward(player, assign.targetX, 'urgent');

  let jump = false;
  if (
    assign.shouldJumpSmash &&
    player.onGround &&
    Math.abs(assign.targetX - player.x) < 0.62 &&
    assign.strikeTime <= 0.35 &&
    assign.strikeTime >= 0.13
  ) {
    jump = true;
  }

  const { bestShot, aimBias, probs } = evaluateShotUtilities(player, match);
  let swing = null;
  if (canPlayerReachShuttle(player, match.shuttle)) {
    swing = bestShot;
  }

  return {
    ...mv,
    jump,
    swing,
    aimBias,
    probs,
  };
}


  // --- Module: src/ai/pretrained_weights.js ---
/**
 * Auto-generated by `node scripts/train_rl.js`
 * Contains 3 empirical RL training checkpoints (Novice / Club / Master) for the 14->24->16->8 Doubles Policy MLP
 * along with the recorded training reward & win-rate curve.
 */
const PRETRAINED_RL = {
  "architecture": [
    14,
    24,
    16,
    8
  ],
  "benchmarks": {
    "noviceWinRate": 16.7,
    "clubWinRate": 50,
    "masterWinRate": 100
  },
  "history": [
    {
      "epoch": 0,
      "reward": 3.12,
      "winRate": 43.8
    },
    {
      "epoch": 1,
      "reward": -6.26,
      "winRate": 0
    },
    {
      "epoch": 2,
      "reward": -8,
      "winRate": 0
    },
    {
      "epoch": 4,
      "reward": -4.82,
      "winRate": 0
    },
    {
      "epoch": 6,
      "reward": 3.77,
      "winRate": 0
    },
    {
      "epoch": 8,
      "reward": 9.56,
      "winRate": 0
    },
    {
      "epoch": 10,
      "reward": -1.44,
      "winRate": 0
    },
    {
      "epoch": 12,
      "reward": -2.28,
      "winRate": 0
    },
    {
      "epoch": 14,
      "reward": 0.74,
      "winRate": 6.3
    },
    {
      "epoch": 16,
      "reward": 4.44,
      "winRate": 25
    },
    {
      "epoch": 18,
      "reward": 11.89,
      "winRate": 50
    },
    {
      "epoch": 20,
      "reward": 11.69,
      "winRate": 50
    },
    {
      "epoch": 22,
      "reward": 17.02,
      "winRate": 100
    },
    {
      "epoch": 24,
      "reward": 17.02,
      "winRate": 100
    },
    {
      "epoch": 26,
      "reward": 15.81,
      "winRate": 90
    },
    {
      "epoch": 28,
      "reward": 15.81,
      "winRate": 90
    },
    {
      "epoch": 30,
      "reward": 15.81,
      "winRate": 90
    },
    {
      "epoch": 32,
      "reward": 15.81,
      "winRate": 90
    },
    {
      "epoch": 34,
      "reward": 16.6,
      "winRate": 100
    },
    {
      "epoch": 36,
      "reward": 16.6,
      "winRate": 100
    }
  ],
  "checkpoints": {
    "novice": [
      0.3778,
      1.3372,
      -0.4266,
      0.5118,
      -0.0886,
      -0.0759,
      0.4197,
      -0.2644,
      1.0416,
      0.7365,
      -0.3137,
      0.1071,
      -0.2634,
      -0.2819,
      -0.7595,
      0.7101,
      -0.128,
      0.0664,
      -0.0854,
      -0.0448,
      0.0159,
      -0.4587,
      2.1139,
      3.1075,
      0.0585,
      0.8677,
      -0.4451,
      -0.003,
      -0.1716,
      0.3619,
      -0.1667,
      0.0872,
      0.1687,
      0.1031,
      0.0443,
      0.4972,
      -0.2683,
      4.7997,
      -0.0721,
      -0.0748,
      0.0898,
      -0.0618,
      0.5862,
      0.5704,
      0.025,
      0.3183,
      0.2961,
      -0.0332,
      0.3139,
      0.211,
      -0.767,
      -1.4907,
      0.0363,
      -0.3289,
      -2.236,
      -0.0972,
      -0.0304,
      -0.1241,
      -0.0878,
      0.4752,
      -0.0378,
      -0.2994,
      0.4392,
      0.2038,
      0.2654,
      -3.681,
      -0.1488,
      -0.1976,
      0.3884,
      0.0165,
      0.3356,
      0.0233,
      -0.0959,
      -0.4981,
      0.4136,
      0.3432,
      0.106,
      0.6453,
      0.2437,
      0.1977,
      -0.1855,
      0.4581,
      2.0998,
      -0.4825,
      0.5062,
      0.3101,
      -0.0342,
      0.2867,
      0.2999,
      0.208,
      0.0108,
      -0.7072,
      0.4859,
      3.2804,
      0.0147,
      0.246,
      0.7267,
      -0.2069,
      -0.0632,
      0.1104,
      0.0855,
      -0.5412,
      0.0019,
      -0.0214,
      0.4376,
      -1.0432,
      -0.0615,
      0.653,
      0.1205,
      0.1813,
      1.2405,
      -0.0388,
      -0.3823,
      -0.3486,
      0.0449,
      0.5005,
      -0.2844,
      -0.1464,
      -0.1631,
      -1.6366,
      0.1907,
      1.3542,
      0.1579,
      -0.0589,
      0.2313,
      0.0077,
      0.2665,
      -0.7131,
      -0.1744,
      0.1319,
      -0.008,
      -0.0263,
      -0.2507,
      -1.9563,
      -0.4985,
      0.5582,
      -0.0358,
      -0.7314,
      -0.5468,
      -0.1909,
      0.0894,
      -0.1701,
      0.1384,
      -0.3934,
      -0.0493,
      0.0705,
      -0.0798,
      1.0583,
      -0.3958,
      2.4515,
      -0.2153,
      -0.0093,
      -0.0738,
      0.0674,
      -0.1845,
      -0.273,
      0.1297,
      0.4095,
      0.0183,
      -0.2101,
      0.1025,
      0.6269,
      0.5784,
      3.3594,
      0.0755,
      -0.0317,
      -0.0773,
      0.0471,
      0.2012,
      1.0759,
      0.0642,
      -0.1258,
      0.349,
      0.335,
      -0.0939,
      -0.7418,
      -0.1727,
      -0.3148,
      0.0909,
      -0.2755,
      -1.9616,
      -0.1024,
      0.3558,
      0.8388,
      0.2132,
      -0.6861,
      0.1911,
      0.1123,
      -0.1763,
      -0.7092,
      -0.0152,
      -0.058,
      0.1221,
      -0.3066,
      2.9504,
      -0.0838,
      0.0614,
      -0.2328,
      0.2965,
      1.9232,
      0.1306,
      0.0126,
      0.4838,
      -0.7615,
      -0.0999,
      0.3898,
      -0.2311,
      0.0568,
      0.2281,
      -0.0734,
      0.1435,
      -0.4186,
      -0.0695,
      -0.0863,
      -0.2579,
      0.1216,
      0.1254,
      -0.1705,
      -0.7529,
      4.0086,
      0.0482,
      -0.5041,
      -0.1981,
      0.2029,
      0.1076,
      -0.1483,
      0.0279,
      -0.1955,
      0.2803,
      -0.12,
      -0.0842,
      0.0362,
      0.2208,
      4.5331,
      0.0834,
      -0.0703,
      -0.3228,
      -0.165,
      -0.1773,
      -0.4252,
      -0.0749,
      -0.0894,
      -0.012,
      0.0497,
      -0.1568,
      0.1677,
      0.4178,
      -6.6765,
      0.1012,
      0.0403,
      -0.2662,
      0.0045,
      -0.0255,
      -0.2189,
      0.1409,
      -0.9051,
      -0.0046,
      0.1191,
      0.3899,
      0.352,
      -0.0518,
      0.371,
      -0.0408,
      -0.0742,
      -1.4017,
      0.0095,
      0.2057,
      0.2669,
      -0.1542,
      0.081,
      0.1609,
      -0.071,
      -0.2166,
      3.389,
      -0.0848,
      0.4199,
      0.117,
      0.1086,
      -0.0555,
      -0.0378,
      -0.1294,
      0.6245,
      -0.0619,
      0.3342,
      -0.0713,
      0.1846,
      0.0896,
      0.0763,
      -0.3509,
      1.0568,
      0.4199,
      -0.7042,
      1.0155,
      -0.0047,
      0.2788,
      0.8804,
      -0.235,
      -0.1364,
      0.2024,
      0.1381,
      -0.0809,
      -3.1021,
      0.0402,
      0.2662,
      -0.1924,
      0.8173,
      -0.2845,
      -0.0408,
      -0.1433,
      0.5066,
      0.0085,
      0.6105,
      0.0991,
      0.1519,
      0.1306,
      0.7209,
      0.1734,
      -1.399,
      -0.1216,
      0.0388,
      1.0415,
      -0.3317,
      -0.1303,
      0.1661,
      0.0954,
      -0.0826,
      0.5407,
      -0.4996,
      0.0954,
      -0.6134,
      0.6575,
      -1.1439,
      0.1536,
      0.1659,
      1.4974,
      -0.0788,
      -0.8637,
      -0.1765,
      -0.1859,
      0.0124,
      0.1195,
      -0.2454,
      -0.096,
      -0.4471,
      -0.2709,
      0.1184,
      -0.3186,
      -0.4476,
      0.0182,
      -0.1814,
      0.3458,
      -0.3625,
      -0.2211,
      0.366,
      -0.5316,
      -0.2286,
      -0.5665,
      -0.7006,
      0.3503,
      0.1099,
      -0.803,
      0.0522,
      0.2919,
      0.8542,
      0.1769,
      0.1992,
      0.0649,
      -0.2115,
      -0.9019,
      0.4121,
      -0.3021,
      -0.1673,
      0.1665,
      -0.397,
      0.6737,
      -0.0029,
      0.2647,
      -0.7693,
      -0.0132,
      0.4735,
      -0.4368,
      0.352,
      -0.5533,
      -0.0359,
      0.3752,
      -0.232,
      0.2235,
      0.382,
      -0.4283,
      -0.5907,
      0.639,
      -1.2407,
      0.4422,
      0.024,
      -0.7103,
      0.0153,
      -0.4643,
      -0.7413,
      1.8651,
      -0.2649,
      0.2348,
      -0.0231,
      -1.3183,
      0.1773,
      0.3685,
      -0.3166,
      0.6379,
      -0.2982,
      -0.9611,
      0.1645,
      0.0584,
      0.2615,
      0.5407,
      0.1453,
      0.1333,
      -0.3186,
      -0.1442,
      0.7432,
      -0.3486,
      0.1868,
      0.1829,
      -0.3515,
      0.2311,
      0.2215,
      -0.1342,
      -0.9347,
      -0.3227,
      0.3456,
      -0.6024,
      0.8118,
      -0.3278,
      -0.1852,
      0.3766,
      1.3852,
      3.374,
      -0.4651,
      -1.3475,
      -0.1074,
      1.6398,
      0.479,
      0.7171,
      0.687,
      1.5069,
      2.2973,
      -0.379,
      -0.101,
      0.2139,
      2.695,
      3.6061,
      -4.0069,
      0.286,
      0.4397,
      0.7773,
      0.2549,
      -0.6992,
      -0.4351,
      0.2265,
      0.9232,
      2.1007,
      -0.6264,
      -0.8467,
      -0.2157,
      1.3065,
      0.1958,
      0.4549,
      0.4549,
      0.8848,
      1.5797,
      -0.0159,
      -0.1762,
      0.0433,
      2.1196,
      2.5841,
      -2.9932,
      0.6413,
      0.4077,
      0.4137,
      0.1571,
      -0.3155,
      -0.3097,
      0.7341,
      -0.7926,
      0.1967,
      0.0331,
      0.966,
      -0.1135,
      -0.1061,
      -0.5027,
      -0.6732,
      -0.5757,
      0.4526,
      0.6098,
      -0.4485,
      0.3581,
      0.6389,
      0.4123,
      -0.2142,
      0.254,
      1.2225,
      0.971,
      0.6914,
      0.6316,
      0.0301,
      0.3632,
      -0.0874,
      -0.041,
      0.151,
      -0.2724,
      -0.5309,
      0.2791,
      -0.2832,
      -1.0844,
      -0.7271,
      -0.205,
      0.4538,
      0.6284,
      -0.2609,
      -0.1763,
      -0.3271,
      -0.2605,
      0.1469,
      0.418,
      -0.3633,
      2.3551,
      -0.239,
      -1.6441,
      0.3458,
      -0.3939,
      0.0793,
      0.5841,
      0.1243,
      0.8623,
      0.0742,
      -1.4927,
      0.0022,
      -0.8082,
      0.0756,
      -0.4648,
      0.1832,
      0.4937,
      1.5864,
      -1.4817,
      -0.5244,
      -0.0279,
      0.0952,
      0.434,
      1.1611,
      0.0221,
      -0.873,
      0.2618,
      -0.8868,
      -0.6776,
      -0.0492,
      0.3229,
      -0.1036,
      2.0161,
      -0.3835,
      -0.3739,
      -1.0444,
      -0.2241,
      0.1326,
      0.4918,
      0.0846,
      0.1235,
      1.3683,
      -0.6342,
      0.3339,
      0.0788,
      0.1808,
      0.4301,
      0.2222,
      -0.104,
      -0.7324,
      0.0895,
      -0.8411,
      -1.114,
      0.8825,
      -0.2789,
      -0.3606,
      -0.3634,
      -0.4498,
      0.5395,
      -0.7988,
      0.6965,
      -0.5688,
      -0.0483,
      0.5724,
      -0.1655,
      0.0019,
      0.7457,
      -0.3161,
      -0.0745,
      0.0567,
      0.9364,
      1.3811,
      -0.7679,
      -0.3583,
      0.2746,
      -0.4707,
      0.1433,
      -0.3814,
      -0.2139,
      0.0803,
      0.6666,
      0.1786,
      0.2379,
      0.1193,
      -0.3948,
      0.084,
      0.4426,
      -0.0421,
      -0.4029,
      0.3931,
      0.4785,
      0.0712,
      -0.6203,
      -0.6221,
      0.2787,
      0.2574,
      0.3043,
      -0.4299,
      -0.235,
      0.1455,
      0.2,
      -0.3085,
      0.166,
      -0.516,
      -0.4225,
      -0.6325,
      -0.4425,
      0.5382,
      0.204,
      0.7065,
      1.5402,
      -0.7332,
      -0.3997,
      0.3525,
      0.161,
      -0.1996,
      -0.0641,
      0.2536,
      0.0004,
      -0.9383,
      -1.2807,
      -0.1729,
      0.702,
      -0.4694,
      0.3238,
      0.3345,
      -0.6692,
      -0.276,
      0.0307,
      0.0087,
      -0.3181,
      0.5491,
      -0.3241,
      0.156,
      -0.7291,
      0.165,
      0.6469,
      1.1335,
      -0.1352,
      -0.0255,
      -0.1729,
      0.7448,
      0.1937,
      0.3952,
      0.1994,
      0.4187,
      0.4583,
      -0.5947,
      0.3431,
      0.4431,
      0.1908,
      0.866,
      -0.53,
      -0.5561,
      0.0342,
      1.0932,
      0.1853,
      0.0634,
      0.3346,
      0.5808,
      1.0247,
      0.0296,
      -0.5145,
      -0.0347,
      0.2972,
      1.1778,
      -0.9401,
      0.3144,
      0.1995,
      0.6179,
      -0.1294,
      -0.2818,
      0.0575,
      -0.247,
      0.0851,
      0.4653,
      0.4024,
      -0.0214,
      0.1103,
      -0.1185,
      0.1406,
      -0.2067,
      0.3737,
      -0.3444,
      -0.6852,
      -0.1037,
      -0.7714,
      0.3291,
      0.0296,
      -0.2027,
      -0.9192,
      -0.2318,
      -0.2657,
      -0.579,
      -0.5877,
      -0.5444,
      -0.3924,
      -0.0602,
      -0.7423,
      -0.4991,
      -0.6721,
      0.5623,
      0.2097,
      0.2094,
      -0.1357,
      -0.6295,
      -0.0603,
      -0.1593,
      -0.5705,
      0.3494,
      -0.5851,
      -0.1135,
      -0.3,
      -0.2891,
      -0.5623,
      -0.1232,
      -0.2875,
      0.2699,
      0.0877,
      -0.1265,
      0.2975,
      0.6938,
      0.431,
      0.5797,
      -0.0292,
      -0.1838,
      -1.2773,
      0.4679,
      0.3882,
      0.0523,
      -0.5878,
      0.7726,
      0.6068,
      -0.7163,
      -0.3718,
      0.0322,
      -0.2053,
      0.5111,
      -0.0202,
      -0.3849,
      0.0119,
      -0.0083,
      0.7419,
      1.5154,
      0.0164,
      0.0145,
      -0.2122,
      -0.0104,
      -1.2479,
      0.0017,
      0.008,
      -0.2649,
      -0.0119,
      -0.2363,
      0.0197,
      0.2256,
      -0.2554,
      0.2829,
      0.9333,
      -0.0097,
      -0.004,
      -0.0091,
      0.0687,
      -0.0172,
      0.0124,
      -0.0017,
      -0.0344,
      0.1655,
      0.0265,
      -0.5415,
      -0.0253,
      -0.4106,
      -0.0592,
      0.0793,
      0.0298,
      -0.0039,
      0.0185,
      -0.0363,
      -0.1867,
      -0.0239,
      0.0224,
      0.0147,
      0.0014,
      0.5793,
      0.0063,
      -0.1718,
      -1.1045,
      -0.0116,
      -0.7709,
      -0.1064,
      0.0639,
      -0.0062,
      0.1354,
      0.0933,
      -0.6832,
      -0.0879,
      0.0098,
      -0.5416,
      0.3844,
      0.049,
      0.3842,
      0.2426,
      -0.0289,
      0.1774,
      -0.773,
      -0.1042,
      -0.0773,
      -0.0336,
      -0.7275,
      0.0579,
      -0.3772,
      0.0545,
      -0.0716,
      -0.4582,
      0.3175,
      -0.2879,
      0.2954,
      0.275,
      0.1751,
      0.0393,
      -0.4261,
      -0.2463,
      0.0861,
      -0.0734,
      0.2469,
      -0.2686,
      0.1334,
      0.6804,
      0.0237,
      0.5461,
      -0.5633,
      0.7833,
      -0.6445,
      -0.3579,
      0.958,
      -0.2252,
      1.883,
      0.5518,
      -0.0763,
      0.1158,
      0.3566,
      0.1176,
      0.901,
      -0.6473,
      0.0411,
      0.4452,
      -0.1518,
      -0.5478,
      -0.0203,
      -0.5372,
      -0.7862,
      0.21,
      0.0591,
      0.1152,
      -0.0227,
      0.0118,
      0.313,
      0.8802,
      -0.6553,
      -0.6364,
      -0.1531,
      -1.2045,
      -0.2633,
      -0.4766,
      0.0892,
      0.3327,
      0.2388,
      -0.3174,
      0.7147,
      0.1965,
      -0.3638,
      -0.5447,
      -0.332
    ],
    "club": [
      0.3718,
      2.0458,
      -0.4502,
      0.5937,
      -0.1746,
      0.0229,
      0.3417,
      -0.7059,
      1.5998,
      0.6295,
      -0.5157,
      0.5571,
      -0.8833,
      -0.306,
      -1.0271,
      0.9739,
      -0.1504,
      -0.0004,
      -0.2631,
      0.0564,
      -0.0146,
      -0.4171,
      2.6588,
      3.3763,
      0.1407,
      0.8543,
      -0.6008,
      -0.0051,
      -0.1577,
      0.3473,
      -0.1345,
      0.1171,
      0.0784,
      0.1245,
      0.0257,
      0.5249,
      -0.2269,
      5.7719,
      -0.0649,
      0.0472,
      0.0494,
      -0.0105,
      0.3604,
      0.3019,
      -0.0108,
      0.4996,
      0.2863,
      -0.1083,
      0.2985,
      0.1286,
      -0.536,
      -1.5086,
      0.0959,
      -0.544,
      -2.4077,
      -0.1022,
      0.0609,
      -0.1471,
      -0.0118,
      0.5018,
      0.0336,
      -0.1385,
      0.4956,
      0.1715,
      0.4364,
      -4.3684,
      -0.1385,
      -0.426,
      0.355,
      0.0375,
      0.3445,
      -0.3171,
      -0.1361,
      -0.3739,
      0.5358,
      0.4264,
      0.1168,
      0.3551,
      0.2313,
      0.2405,
      -0.0877,
      0.7297,
      2.9454,
      -0.4245,
      0.6343,
      0.2996,
      -0.0345,
      0.4244,
      0.3103,
      0.3424,
      -0.0503,
      -0.7151,
      0.7698,
      3.7298,
      0.0111,
      0.3449,
      0.7655,
      -0.3757,
      -0.0208,
      0.055,
      0.2043,
      -0.5683,
      -0.1874,
      -0.21,
      0.4208,
      -0.798,
      0.093,
      0.5609,
      0.1154,
      -0.0747,
      1.2228,
      -0.0069,
      -0.4115,
      -0.508,
      0.052,
      0.4802,
      -0.4261,
      -0.1077,
      -0.2384,
      -2.1661,
      0.1893,
      1.4807,
      0.1975,
      0.1223,
      0.041,
      0.0953,
      0.4885,
      -0.5246,
      -0.1191,
      0.0877,
      0.315,
      -0.0906,
      -0.3585,
      -2.1794,
      -0.6677,
      0.4852,
      -0.1493,
      -0.7081,
      -0.7498,
      -0.2724,
      0.0089,
      -0.1698,
      0.1635,
      -0.3822,
      -0.0161,
      0.0544,
      -0.2009,
      1.1887,
      -0.4313,
      2.7119,
      -0.2346,
      -0.1188,
      0.0347,
      0.1804,
      -0.1469,
      -0.3684,
      0.2342,
      0.3435,
      0.0744,
      -0.238,
      0.1134,
      0.6196,
      0.7671,
      3.8277,
      0.0684,
      0.0027,
      -0.1731,
      0.0608,
      0.1959,
      1.5939,
      0.0637,
      -0.0933,
      0.3037,
      0.3596,
      -0.1438,
      -0.8456,
      -0.1896,
      -0.2585,
      0.2535,
      -0.2156,
      -2.2717,
      -0.0389,
      0.241,
      0.923,
      0.2516,
      -0.559,
      0.0952,
      0.0874,
      -0.1596,
      -0.7236,
      -0.1163,
      -0.0856,
      0.0663,
      -0.2327,
      4.3435,
      -0.089,
      0.0429,
      -0.3742,
      0.3749,
      2.2558,
      0.1611,
      -0.033,
      0.4754,
      -0.5997,
      0.1238,
      0.3591,
      -0.1902,
      -0.1032,
      0.0419,
      -0.0267,
      0.0812,
      -0.4023,
      -0.0302,
      -0.1125,
      -0.2801,
      0.0888,
      0.1423,
      -0.1546,
      -1.0225,
      4.7695,
      0.0919,
      -0.5963,
      -0.0681,
      0.1894,
      0.0637,
      -0.284,
      -0.006,
      -0.1932,
      0.3063,
      -0.1476,
      -0.078,
      0.0418,
      0.4087,
      5.3964,
      0.0973,
      -0.0535,
      -0.2972,
      -0.098,
      -0.1409,
      -0.4469,
      -0.0649,
      -0.0594,
      -0.0351,
      0.0393,
      -0.1282,
      0.0822,
      0.3697,
      -7.7935,
      0.1243,
      0.0123,
      -0.2547,
      -0.031,
      -0.065,
      -0.4115,
      0.0807,
      -1.1073,
      0.0793,
      0.1641,
      0.4115,
      0.2632,
      0.1094,
      0.3337,
      -0.1116,
      -0.1847,
      -1.7762,
      -0.0224,
      0.3389,
      0.3343,
      -0.1561,
      -0.0022,
      0.2239,
      -0.0992,
      -0.2254,
      4.7391,
      -0.148,
      0.4461,
      0.2188,
      0.118,
      -0.2906,
      -0.0391,
      -0.4192,
      0.5039,
      -0.1532,
      0.3487,
      -0.2485,
      0.1643,
      0.029,
      0.2112,
      -0.4602,
      1.1349,
      0.2392,
      -0.7296,
      1.4123,
      -0.1359,
      0.5811,
      0.7319,
      -0.2444,
      -0.1171,
      0.3347,
      0.1131,
      -0.1305,
      -4.5767,
      -0.1486,
      0.394,
      0.2633,
      0.8043,
      -0.3716,
      -0.0224,
      -0.1505,
      0.1772,
      -0.0436,
      0.8491,
      0.0681,
      -0.0055,
      0.1173,
      0.6511,
      0.173,
      -1.3852,
      -0.0319,
      -0.1754,
      1.2254,
      -0.1777,
      -0.2008,
      -0.2094,
      0.1444,
      0.0168,
      0.4807,
      -0.5382,
      0.2151,
      -0.6135,
      0.4721,
      -1.0026,
      0.4341,
      0.1888,
      1.9299,
      0.0117,
      -1.0889,
      -0.1365,
      -0.2653,
      0.0093,
      0.1114,
      -0.269,
      -0.1887,
      -0.4513,
      -0.3603,
      0.2149,
      -0.4043,
      -0.5263,
      -0.0348,
      -0.1326,
      0.4546,
      -0.484,
      -0.2789,
      0.5306,
      -0.5611,
      -0.3222,
      -0.7495,
      -0.7143,
      0.3225,
      0.2037,
      -0.7919,
      0.2583,
      0.2288,
      0.7556,
      0.1412,
      0.3222,
      0.0722,
      -0.0284,
      -1.3032,
      1.0268,
      -0.2626,
      0.0089,
      0.4972,
      -0.3471,
      1.0376,
      -0.096,
      0.353,
      -0.6567,
      -0.1135,
      0.5016,
      -0.6773,
      0.3501,
      -0.7596,
      -0.3085,
      0.3444,
      -0.1746,
      0.3576,
      0.3801,
      -0.5235,
      -0.4959,
      0.5029,
      -1.1874,
      0.4682,
      -0.0111,
      -0.6935,
      -0.1672,
      -0.5254,
      -0.7401,
      1.9267,
      -0.103,
      0.2544,
      -0.0928,
      -1.3873,
      0.2112,
      0.3967,
      -0.2634,
      0.7445,
      -0.1948,
      -1.4597,
      0.4106,
      0.1533,
      0.4644,
      0.4599,
      0.2569,
      0.2028,
      -0.3906,
      -0.679,
      1.0965,
      -0.6258,
      0.1399,
      0.2534,
      0.1126,
      -0.0437,
      0.2994,
      -0.1224,
      -0.9508,
      -0.9247,
      0.7818,
      -1.1821,
      1.3109,
      -0.3806,
      -0.2296,
      0.4186,
      1.2943,
      3.9209,
      -0.4563,
      -1.4772,
      -0.1622,
      1.709,
      0.4807,
      0.582,
      0.521,
      1.3825,
      2.3942,
      -0.2228,
      -0.1572,
      0.1344,
      3.0051,
      4.1545,
      -5.9004,
      0.1736,
      0.3502,
      0.7617,
      0.2813,
      -0.4298,
      -0.3014,
      0.4336,
      0.7179,
      2.1162,
      -0.5924,
      -0.891,
      -0.5282,
      1.0953,
      0.1554,
      0.4548,
      0.3578,
      0.9183,
      1.8821,
      0.0983,
      -0.4118,
      0.0999,
      2.4177,
      2.8347,
      -4.3174,
      0.5847,
      0.4733,
      0.3606,
      0.1869,
      -0.308,
      -0.2992,
      1.0512,
      -1.2033,
      0.1898,
      0.3004,
      1.3449,
      -0.2374,
      -0.0469,
      -0.7181,
      -0.8162,
      -0.6315,
      0.6448,
      0.7553,
      -1.012,
      0.3533,
      1.1474,
      0.6053,
      -0.2022,
      0.0306,
      1.6083,
      1.3253,
      0.8552,
      1.0394,
      0.0978,
      0.1064,
      -0.2925,
      0.0531,
      0.1783,
      -0.3133,
      -0.603,
      0.0447,
      -0.1068,
      -0.8886,
      -0.6748,
      -0.3754,
      0.4136,
      0.5129,
      -0.1038,
      0.0466,
      -0.0788,
      -0.3673,
      0.1285,
      0.4114,
      -0.5416,
      3.0503,
      -0.348,
      -2.0461,
      0.1507,
      -0.3416,
      -0.0362,
      0.6815,
      0.102,
      0.9792,
      -0.1095,
      -2.1955,
      -0.1127,
      -0.7557,
      0.3348,
      -0.4192,
      0.1559,
      0.5799,
      2.052,
      -3.0273,
      -0.4652,
      0.0607,
      0.0734,
      0.5228,
      1.4719,
      -0.0925,
      -1.4985,
      0.1421,
      -1.1838,
      -0.9238,
      0.0116,
      0.2305,
      0.0205,
      1.9161,
      -0.4398,
      -0.3517,
      -1.2016,
      -0.1641,
      0.1306,
      0.5844,
      0.0305,
      -0.0613,
      1.2432,
      -0.9017,
      0.4231,
      -0.0922,
      0.2403,
      0.3684,
      0.2263,
      0.1172,
      -0.57,
      0.128,
      -0.953,
      -1.234,
      1.107,
      -0.2692,
      -0.331,
      -0.6257,
      -0.4748,
      0.7157,
      -0.9563,
      0.7426,
      -0.6291,
      0.0056,
      0.571,
      -0.1446,
      0.3345,
      0.7775,
      -0.6641,
      0.1303,
      -0.0269,
      1.5751,
      1.6278,
      -0.5328,
      -0.3904,
      0.1581,
      -0.5742,
      0.1152,
      -0.2811,
      -0.4219,
      0.1992,
      0.5593,
      0.0947,
      0.194,
      0.2305,
      -0.3895,
      0.1341,
      0.2873,
      -0.1826,
      -0.5573,
      0.1425,
      0.7003,
      -0.0356,
      -0.8248,
      -0.5185,
      0.1736,
      0.4625,
      0.2872,
      -0.5722,
      -0.1034,
      0.3235,
      0.1895,
      -0.308,
      0.1352,
      -0.5762,
      -0.727,
      -0.6411,
      -0.5051,
      0.5195,
      0.223,
      0.9647,
      2.0476,
      -0.8574,
      -0.4291,
      0.5557,
      0.1478,
      -0.1444,
      -0.0871,
      0.1867,
      0.0235,
      -1.0185,
      -2.6936,
      -0.4146,
      1.2104,
      -0.7761,
      0.3602,
      0.499,
      -0.9032,
      -0.3085,
      -0.2187,
      0.1257,
      -0.4234,
      0.6392,
      -0.3309,
      0.1616,
      -0.7199,
      0.2171,
      0.645,
      1.2551,
      -0.2461,
      -0.0358,
      -0.1649,
      0.7847,
      0.1884,
      0.4445,
      0.4208,
      0.4588,
      0.5118,
      -0.6275,
      0.5525,
      0.4339,
      0.1228,
      0.6366,
      -0.3785,
      -0.3117,
      -0.0989,
      1.0968,
      0.3962,
      0.0082,
      0.0615,
      0.6749,
      1.0583,
      0.2661,
      -0.4009,
      -0.1455,
      0.3387,
      1.4261,
      -1.0372,
      0.0192,
      0.0079,
      0.6967,
      -0.1001,
      -0.1046,
      0.4231,
      -0.4193,
      0.0698,
      0.5505,
      0.4138,
      -0.2074,
      0.3393,
      -0.5042,
      0.0082,
      -0.1678,
      0.4117,
      -0.4247,
      -0.8312,
      -0.4901,
      -0.5236,
      0.3674,
      0.0599,
      -0.2046,
      -1.014,
      -0.2846,
      -0.1722,
      -0.3218,
      -0.401,
      -0.3776,
      -0.391,
      -0.2221,
      -0.4288,
      -0.3213,
      -1.0907,
      0.3812,
      0.2067,
      0.1613,
      -0.038,
      -0.3568,
      0.2489,
      -0.4424,
      -0.6169,
      -0.1546,
      -0.869,
      -0.2343,
      -0.1535,
      -0.5669,
      -1.0115,
      0.1105,
      -0.0268,
      0.2928,
      0.0146,
      0.2482,
      0.2958,
      1.0172,
      0.5005,
      1.5313,
      -0.0307,
      -0.3284,
      -1.8642,
      0.9024,
      0.6643,
      0.2551,
      -0.5811,
      0.9408,
      0.9125,
      -0.8009,
      -0.5012,
      -0.0224,
      -0.092,
      0.2564,
      0.0043,
      -0.1445,
      0.0016,
      0.0051,
      0.672,
      1.5078,
      -0.0137,
      0.0092,
      0.0231,
      -0.0008,
      -1.284,
      -0.0101,
      -0.0001,
      -0.0844,
      -0.015,
      -0.018,
      0.0033,
      0.0463,
      -0.0759,
      0.0946,
      0.8677,
      -0.0114,
      0.0065,
      0.0012,
      0.0179,
      -0.0084,
      -0.0007,
      -0.0002,
      -0.0232,
      0.0379,
      0.0064,
      -0.1411,
      -0.0267,
      -0.8413,
      -0.039,
      0.0337,
      -0.0028,
      0.0057,
      0.0373,
      -0.0295,
      -0.0698,
      0.0039,
      0.0067,
      0.0149,
      0.003,
      0.1208,
      0.0076,
      -0.1699,
      -1.0591,
      0.0013,
      -0.6875,
      -0.0968,
      0.0235,
      -0.0001,
      0.1572,
      0.1223,
      -0.6433,
      -0.121,
      -0.009,
      -0.4863,
      0.258,
      -0.1302,
      0.5123,
      0.4035,
      0.0138,
      -0.0988,
      -0.7749,
      0.0039,
      -0.0494,
      -0.0256,
      -0.7195,
      -0.005,
      -0.2617,
      0.0792,
      -0.0307,
      -0.4419,
      0.2068,
      -0.3057,
      0.2445,
      0.1024,
      0.0161,
      0.1088,
      -0.5201,
      -0.2101,
      0.0735,
      -0.0664,
      0.3294,
      -0.2715,
      -0.11,
      0.6466,
      0.0138,
      0.6199,
      -0.4741,
      0.9272,
      -0.6579,
      -0.3215,
      1.0266,
      -0.0191,
      1.9432,
      0.3613,
      -0.0459,
      0.0893,
      0.2202,
      0.1558,
      1.0172,
      -0.6107,
      0.0305,
      0.3163,
      0.0106,
      -0.4961,
      -0.1042,
      -0.6249,
      -0.7726,
      0.1828,
      0.0414,
      0.0104,
      0.0196,
      -0.0346,
      0.1701,
      0.9523,
      -0.6063,
      -0.7132,
      -0.1304,
      -1.1733,
      -0.2407,
      -0.1668,
      0.237,
      0.4064,
      0.1762,
      0.2358,
      0.7955,
      0.3034,
      -0.4744,
      -0.6162,
      -0.4327
    ],
    "master": [
      0.3464,
      2.4553,
      -0.495,
      0.5252,
      -0.1718,
      -0.2829,
      0.4722,
      -0.8571,
      1.8566,
      0.6029,
      -0.525,
      0.7379,
      -1.1706,
      -0.3141,
      -0.8367,
      1.0097,
      -0.0217,
      -0.1649,
      -0.3883,
      0.0187,
      0.0945,
      -0.2885,
      2.9037,
      3.488,
      0.0245,
      0.7714,
      -0.5682,
      -0.0988,
      0.0195,
      0.5063,
      -0.364,
      0.0446,
      -0.0073,
      0.2841,
      -0.1459,
      0.4749,
      -0.2505,
      6.1207,
      -0.0718,
      -0.1345,
      -0.0763,
      0.0889,
      0.2193,
      0.3894,
      -0.1954,
      0.4372,
      0.1202,
      -0.105,
      0.4686,
      0.1008,
      -0.6061,
      -1.582,
      0.1733,
      -0.5716,
      -2.1683,
      -0.1374,
      0.0364,
      -0.2766,
      0.0348,
      0.6705,
      0.0654,
      0.0688,
      0.6289,
      0.065,
      0.2833,
      -4.8089,
      -0.0331,
      -0.3116,
      0.1065,
      0.1813,
      0.3452,
      -0.4748,
      -0.0565,
      -0.4552,
      0.4626,
      0.473,
      0.1075,
      0.2335,
      0.0897,
      0.2717,
      -0.2498,
      0.8478,
      3.4674,
      -0.2586,
      0.9228,
      0.4602,
      -0.1922,
      0.4675,
      0.3866,
      0.1415,
      -0.1051,
      -0.7961,
      0.9301,
      3.9699,
      -0.0043,
      0.3049,
      0.6571,
      -0.6268,
      0.0767,
      0.2113,
      0.448,
      -0.5424,
      -0.4713,
      -0.5482,
      0.3835,
      -0.8915,
      -0.0077,
      0.5378,
      0.2476,
      -0.4215,
      0.9228,
      0.0143,
      -0.169,
      -0.6006,
      -0.1612,
      0.3785,
      -1.0755,
      -0.1326,
      -0.1898,
      -2.3268,
      0.0526,
      1.7106,
      0.2237,
      0.2478,
      -0.2079,
      0.0564,
      0.5564,
      -0.5704,
      -0.2585,
      0.0006,
      0.3548,
      -0.1881,
      -0.3762,
      -1.7615,
      -0.6077,
      0.5259,
      -0.2206,
      -1.0956,
      -0.8299,
      -0.1646,
      0.1335,
      -0.3191,
      0.1514,
      -0.3994,
      -0.2733,
      -0.0913,
      -0.1691,
      1.1984,
      -0.7026,
      2.8724,
      -0.2373,
      -0.1859,
      0.3054,
      0.2125,
      -0.0435,
      -0.4132,
      0.1738,
      0.743,
      0.2891,
      -0.3712,
      0.4465,
      0.4816,
      1.0237,
      4.1445,
      -0.0246,
      -0.0923,
      0.013,
      -0.0461,
      0.3131,
      2.0964,
      0.2603,
      -0.336,
      0.162,
      0.318,
      -0.2441,
      -0.7318,
      -0.3219,
      -0.2982,
      0.5026,
      -0.4059,
      -2.5516,
      -0.0488,
      -0.0641,
      1.1221,
      0.1153,
      -0.5521,
      0.0045,
      0.0396,
      -0.1139,
      -0.5524,
      -0.0852,
      0.0202,
      -0.368,
      -0.2215,
      5.0498,
      -0.402,
      0.1208,
      -0.6162,
      0.3176,
      2.4923,
      0.0923,
      -0.3873,
      0.3187,
      -0.3679,
      0.4886,
      0.3055,
      -0.3662,
      -0.0654,
      -0.3405,
      0.0423,
      0.0991,
      -0.3557,
      0.0502,
      -0.1823,
      -0.4012,
      0.0028,
      0.0011,
      -0.3881,
      -1.2155,
      5.324,
      0.1373,
      -0.6776,
      0.1659,
      0.3118,
      0.3378,
      -0.52,
      -0.0447,
      -0.0299,
      0.3762,
      -0.3347,
      0.0167,
      -0.0272,
      0.374,
      5.9101,
      0.1271,
      -0.3882,
      -0.3556,
      -0.2523,
      -0.2932,
      -0.4638,
      0.0286,
      0.1317,
      0.3045,
      0.2029,
      -0.0234,
      -0.0534,
      0.3772,
      -8.453,
      0.0155,
      0.0643,
      -0.2733,
      0.1392,
      0.0784,
      -0.6538,
      0.2997,
      -1.3675,
      0.0167,
      0.1158,
      0.4508,
      0.2606,
      0.1269,
      -0.0014,
      -0.1682,
      -0.1369,
      -1.9494,
      -0.1328,
      0.3399,
      0.4561,
      -0.046,
      -0.1425,
      0.2157,
      0.0378,
      -0.3239,
      5.4407,
      -0.1679,
      0.4567,
      0.1798,
      0.5116,
      -0.2926,
      0.1644,
      -0.5911,
      0.4413,
      -0.2215,
      0.4346,
      -0.7026,
      0.3507,
      -0.2125,
      0.2856,
      -0.4474,
      1.5311,
      0.0044,
      -0.7329,
      1.4528,
      -0.2955,
      0.8309,
      0.7128,
      -0.432,
      -0.0895,
      0.4735,
      -0.1286,
      -0.275,
      -5.3915,
      -0.4868,
      0.4661,
      0.4191,
      0.6668,
      -0.3311,
      -0.0544,
      -0.1496,
      0.0279,
      -0.057,
      0.6268,
      0.17,
      -0.1176,
      0.0439,
      0.6782,
      -0.0474,
      -1.2728,
      -0.1385,
      -0.3915,
      1.2949,
      -0.0143,
      -0.1809,
      -0.1725,
      0.1176,
      -0.0173,
      0.6864,
      -0.5209,
      0.1937,
      -0.4254,
      0.2369,
      -1.0082,
      0.6346,
      0.2346,
      2.0422,
      0.3817,
      -0.863,
      -0.2395,
      -0.3405,
      -0.0327,
      -0.0119,
      -0.1183,
      -0.1964,
      -0.2655,
      -0.3699,
      0.2036,
      -0.5148,
      -0.6957,
      0.0937,
      0.0201,
      0.3101,
      -0.8794,
      -0.4043,
      0.4164,
      -0.5421,
      -0.1405,
      -0.6686,
      -0.5735,
      0.2127,
      0.319,
      -0.5966,
      0.1567,
      0.0428,
      0.5996,
      0.0035,
      0.039,
      -0.0012,
      0.182,
      -1.8745,
      1.4067,
      -0.1436,
      -0.0481,
      0.7387,
      -0.6472,
      1.0368,
      -0.2071,
      0.1711,
      -0.2099,
      0.2371,
      0.6246,
      -0.8147,
      -0.1918,
      -0.5831,
      -0.5988,
      0.1708,
      -0.006,
      0.4778,
      0.3327,
      -0.4505,
      -0.3656,
      0.2168,
      -0.8915,
      0.4852,
      -0.0252,
      -0.7013,
      -0.3615,
      -0.4363,
      -0.6499,
      1.9904,
      -0.2395,
      0.4348,
      0.0062,
      -1.384,
      0.0615,
      0.4842,
      -0.3214,
      0.8835,
      -0.2697,
      -1.6173,
      0.7063,
      0.3773,
      0.7475,
      0.4314,
      0.0618,
      0.1275,
      -0.337,
      -0.7584,
      1.4323,
      -0.7837,
      0.183,
      0.406,
      0.1136,
      0.0493,
      0.462,
      -0.0962,
      -1.2051,
      -1.4949,
      1.4088,
      -1.4057,
      1.7924,
      -0.0845,
      -0.4119,
      0.5006,
      1.2166,
      4.015,
      -0.4899,
      -1.7701,
      0.1143,
      1.7584,
      0.4716,
      0.761,
      0.3813,
      1.2225,
      2.2747,
      -0.0268,
      -0.3315,
      -0.3216,
      3.1008,
      4.3878,
      -7.2943,
      0.2796,
      0.1917,
      0.7047,
      0.23,
      -0.2425,
      -0.4143,
      0.721,
      0.5062,
      1.514,
      -0.3632,
      -0.6192,
      -0.6289,
      0.9337,
      0.3774,
      0.739,
      0.1603,
      1.0432,
      2.0362,
      0.3483,
      -0.561,
      0.0593,
      2.5972,
      3.0148,
      -5.0688,
      0.8577,
      0.342,
      0.3769,
      0.3094,
      -0.6429,
      -0.4279,
      1.1566,
      -1.574,
      -0.0753,
      0.6624,
      1.7356,
      -0.2441,
      -0.0461,
      -0.9372,
      -0.7886,
      -0.8665,
      0.6399,
      0.8313,
      -1.4097,
      0.3223,
      1.2496,
      0.6707,
      -0.003,
      -0.3168,
      1.5873,
      1.2469,
      1.0469,
      1.3292,
      0.1863,
      0.0323,
      -0.6839,
      0.281,
      0.3231,
      -0.3721,
      -0.4921,
      0.0567,
      -0.2288,
      -0.9088,
      -0.2381,
      -0.2484,
      0.4013,
      0.4776,
      -0.3306,
      -0.0002,
      0.0838,
      -0.3506,
      0.2461,
      0.3194,
      -0.6771,
      3.3696,
      -0.6814,
      -2.3117,
      -0.1149,
      -0.3002,
      -0.0467,
      0.7125,
      0.3313,
      1.1597,
      -0.1255,
      -2.2256,
      -0.1991,
      -0.5652,
      0.3915,
      -0.3562,
      -0.015,
      0.4814,
      2.077,
      -3.5641,
      -0.5416,
      -0.0662,
      0.0883,
      0.4088,
      1.4968,
      -0.1559,
      -1.954,
      0.2598,
      -1.2261,
      -0.6936,
      0.2608,
      0.4226,
      0.2405,
      1.7333,
      -0.4251,
      -0.5196,
      -1.2135,
      -0.1741,
      0.0389,
      0.4095,
      -0.2029,
      -0.3908,
      1.4447,
      -1.1379,
      0.3305,
      -0.1503,
      0.5489,
      0.5537,
      0.3134,
      0.412,
      -0.3588,
      -0.0287,
      -0.8937,
      -1.3075,
      1.226,
      -0.4254,
      -0.3845,
      -0.6739,
      -0.4772,
      0.7998,
      -1.0286,
      0.7241,
      -0.7013,
      0.0828,
      0.7092,
      -0.0402,
      0.475,
      0.7271,
      -0.9343,
      0.0832,
      0.0386,
      2.0531,
      1.7459,
      -0.5398,
      -0.3656,
      0.0705,
      -0.498,
      0.3519,
      -0.1295,
      -0.4557,
      0.045,
      0.5848,
      -0.1517,
      0.2009,
      0.2251,
      -0.5497,
      0.1989,
      0.3228,
      -0.2295,
      -0.7688,
      0.1369,
      0.9205,
      0.109,
      -1.1,
      -0.2557,
      0.1572,
      0.4798,
      0.3357,
      -0.8239,
      0.1185,
      0.4624,
      0.3294,
      -0.3982,
      -0.0737,
      -0.5793,
      -0.8486,
      -0.5903,
      -0.434,
      0.211,
      -0.0834,
      0.9768,
      2.0837,
      -0.9413,
      -0.4177,
      0.6365,
      0.3908,
      -0.0766,
      -0.0461,
      0.224,
      0.051,
      -0.9714,
      -3.5619,
      -0.3508,
      1.6575,
      -1.0588,
      0.5124,
      0.623,
      -1.0602,
      -0.0142,
      -0.2651,
      0.0487,
      -0.6758,
      0.6496,
      -0.3353,
      -0.0321,
      -0.7097,
      0.1878,
      0.5927,
      1.4134,
      -0.2194,
      -0.0335,
      -0.111,
      0.8434,
      0.2041,
      0.4448,
      0.4986,
      0.6072,
      0.6197,
      -0.6839,
      0.6869,
      0.6274,
      0.2506,
      0.706,
      -0.4426,
      -0.1125,
      -0.0841,
      0.8769,
      0.2377,
      0.1155,
      -0.0432,
      0.8204,
      1.1264,
      0.5576,
      -0.3031,
      -0.2765,
      0.7285,
      1.4617,
      -1.331,
      -0.1094,
      -0.0358,
      0.6912,
      -0.0877,
      -0.0743,
      0.3539,
      -0.0059,
      0.1153,
      0.775,
      0.6879,
      -0.3553,
      0.134,
      -0.5928,
      -0.1513,
      -0.1432,
      0.3024,
      -0.3784,
      -0.7058,
      -0.6518,
      -0.3442,
      0.1192,
      0.0045,
      -0.1281,
      -1.2404,
      0.0812,
      -0.2287,
      -0.1163,
      -0.5975,
      -0.2798,
      -0.152,
      -0.524,
      -0.2264,
      -0.3049,
      -1.0186,
      0.352,
      0.444,
      0.1003,
      -0.0419,
      -0.1979,
      0.5131,
      -0.472,
      -0.4656,
      -0.1399,
      -1.0811,
      -0.2846,
      -0.2436,
      -0.528,
      -1.3075,
      0.1821,
      -0.1803,
      0.2422,
      -0.136,
      0.3299,
      0.2756,
      1.0605,
      0.5487,
      1.9393,
      -0.1687,
      -0.52,
      -2.085,
      1.3386,
      0.806,
      0.4423,
      -0.4126,
      1.2144,
      0.923,
      -0.9191,
      -0.7263,
      0.1788,
      0.0071,
      0.1326,
      -0.2351,
      -0.03,
      -0.0535,
      0.0076,
      0.7358,
      1.6323,
      -0.0196,
      -0.0579,
      -0.1918,
      0.0373,
      -1.3673,
      0.0809,
      0.0562,
      0.0087,
      -0.172,
      0.2766,
      -0.1884,
      -0.0014,
      0.0965,
      -0.0701,
      0.8042,
      0.063,
      -0.0904,
      -0.1093,
      0.1768,
      -0.2056,
      0.0744,
      -0.0001,
      -0.0418,
      0.0922,
      0.1344,
      -0.015,
      -0.0615,
      -0.9696,
      -0.142,
      0.0687,
      -0.111,
      0.1408,
      -0.1409,
      -0.0371,
      0.047,
      -0.1291,
      0.0538,
      -0.045,
      0.0263,
      0.1251,
      -0.2046,
      -0.3117,
      -1.1098,
      -0.0275,
      -0.7328,
      -0.0027,
      -0.1787,
      0.1071,
      0.028,
      0.2357,
      -0.7917,
      -0.1564,
      0.2337,
      -0.5934,
      0.0781,
      0.0445,
      0.5543,
      0.3824,
      0.1198,
      0.0342,
      -0.6822,
      -0.2693,
      0.0338,
      -0.0102,
      -0.9178,
      0.1318,
      -0.1194,
      0.1831,
      -0.0701,
      -0.3752,
      0.2759,
      -0.1795,
      0.2649,
      0.099,
      -0.15,
      0.228,
      -0.555,
      -0.1074,
      0.0087,
      -0.2844,
      0.4132,
      -0.2712,
      -0.4249,
      0.5751,
      0.0716,
      0.566,
      -0.3933,
      0.934,
      -0.5979,
      -0.2883,
      1.0936,
      -0.2923,
      1.9528,
      0.2951,
      -0.2087,
      0.122,
      0.0345,
      0.0551,
      1.1277,
      -0.4793,
      0.0695,
      0.0728,
      -0.0981,
      -0.5005,
      -0.321,
      -0.7502,
      -0.9318,
      0.0889,
      0.1114,
      0.0764,
      0.0328,
      -0.0636,
      0.0257,
      0.8553,
      -0.3452,
      -0.7061,
      0.0131,
      -0.8777,
      -0.3689,
      0.0266,
      0.3289,
      0.3232,
      0.0578,
      0.2377,
      0.9906,
      0.0293,
      -0.4762,
      -0.6695,
      -0.4385
    ]
  }
};


  // --- Module: src/ai/neural_ai.js ---








/**
 * Network Architecture: 14 Inputs -> 24 Hidden (Tanh) -> 16 Hidden (Tanh) -> 8 Outputs
 * Total parameters: (14*24 + 24) + (24*16 + 16) + (16*8 + 8) = 360 + 400 + 136 = 896 floats.
 */
const NN_ARCH = Object.freeze([14, 24, 16, 8]);
const NN_PARAM_COUNT = 360 + 400 + 136;

/**
 * Deterministic PRNG (Mulberry32) for reproducible Xavier initialization & RL evolution.
 */
function createRng(seed = 42) {
  let a = seed >>> 0;
  return function nextRand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randGaussian(rng) {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Creates a Xavier-initialized flat parameter vector of length 896.
 */
function createRandomWeights(seed = 2026) {
  const rng = createRng(seed);
  const w = new Float32Array(NN_PARAM_COUNT);
  let offset = 0;

  for (let l = 0; l < NN_ARCH.length - 1; l++) {
    const fanIn = NN_ARCH[l];
    const fanOut = NN_ARCH[l + 1];
    const scale = Math.sqrt(2.0 / (fanIn + fanOut));
    for (let i = 0; i < fanIn * fanOut; i++) {
      w[offset++] = randGaussian(rng) * scale;
    }
    for (let b = 0; b < fanOut; b++) {
      w[offset++] = 0;
    }
  }
  return w;
}

/**
 * Encodes the side-invariant 14-dimensional normalized state vector for any player on Left or Right team.
 * Using net-relative coordinates allows a single policy network to play both Left & Right sides and #1 & #2 slots!
 */
function encodeObservation(player, match, coordination, prediction) {
  const isLeft = player.team === 'left';
  const towardNetSign = isLeft ? 1 : -1;

  const selfDistFromNet = Math.abs(COURT.NET_X - player.x);
  const partner = match.players.find(
    (p) => p.team === player.team && p.id !== player.id
  );
  const partnerDistFromNet = partner ? Math.abs(COURT.NET_X - partner.x) : 3.5;

  const assign = coordination.assignments[player.id];
  const isInterceptor = assign && assign.role === 'interceptor' ? 1.0 : -1.0;
  const targetX = assign ? assign.targetX : player.x;
  const targetDistFromNet = Math.abs(COURT.NET_X - targetX);

  // Positive dx toward net means target is closer to net than player currently is
  const signedDeltaToTargetTowardNet =
    (targetX - player.x) * towardNetSign;

  // Shuttle relative to net (> 0 means on OUR side of net, < 0 on OPPONENT side)
  const shuttleSignedOurSide =
    (COURT.NET_X - match.shuttle.x) * towardNetSign;
  // Positive when shuttle is flying toward our court
  const shuttleVxTowardUs = -match.shuttle.vx * towardNetSign;

  const opponents = match.players.filter((p) => p.team !== player.team);
  const oppDists = opponents
    .map((o) => ({ dist: Math.abs(COURT.NET_X - o.x), stamina: o.stamina }))
    .sort((a, b) => a.dist - b.dist);

  const frontOppDist = oppDists[0]?.dist ?? 2.4;
  const minOppStamina = Math.min(
    oppDists[0]?.stamina ?? 100,
    oppDists[1]?.stamina ?? 100
  );

  const obs = new Float32Array(14);
  obs[0] = (selfDistFromNet - 3.35) / 3.35; // [-1..+1] court depth
  obs[1] = player.y / 1.8; // [0..1] jump height
  obs[2] = (player.vx * towardNetSign) / 7.5; // velocity toward net
  obs[3] = (player.stamina - 50) / 50; // [-1..+1] self stamina
  obs[4] = (partnerDistFromNet - 3.35) / 3.35; // partner depth
  obs[5] = ((partner?.stamina ?? 100) - 50) / 50; // partner stamina
  obs[6] = isInterceptor; // +1 interceptor, -1 cover/formation
  obs[7] = Math.max(-1.5, Math.min(1.5, signedDeltaToTargetTowardNet / 3.0)); // relative target error
  obs[8] = Math.max(-1.5, Math.min(1.5, shuttleSignedOurSide / 6.7));
  obs[9] = (match.shuttle.y - 1.55) / 2.5; // height relative to net tape
  obs[10] = shuttleVxTowardUs / 28.0;
  obs[11] = match.shuttle.vy / 20.0;
  obs[12] = (frontOppDist - 2.5) / 3.0; // opponent frontcourt gap indicator
  obs[13] = (minOppStamina - 50) / 50; // opponent fatigue vulnerability
  return obs;
}

/**
 * Fast allocation-minimal MLP forward pass: 14 -> 24 (Tanh) -> 16 (Tanh) -> 8 outputs.
 */
function forwardPolicy(weights, obs) {
  let offset = 0;

  // Layer 1: 14 -> 24
  const h1 = new Float32Array(24);
  for (let o = 0; o < 24; o++) {
    let sum = 0;
    for (let i = 0; i < 14; i++) {
      sum += obs[i] * weights[offset++];
    }
    h1[o] = sum;
  }
  for (let o = 0; o < 24; o++) {
    h1[o] = Math.tanh(h1[o] + weights[offset++]);
  }

  // Layer 2: 24 -> 16
  const h2 = new Float32Array(16);
  for (let o = 0; o < 16; o++) {
    let sum = 0;
    for (let i = 0; i < 24; i++) {
      sum += h1[i] * weights[offset++];
    }
    h2[o] = sum;
  }
  for (let o = 0; o < 16; o++) {
    h2[o] = Math.tanh(h2[o] + weights[offset++]);
  }

  // Layer 3: 16 -> 8
  const out = new Float32Array(8);
  for (let o = 0; o < 8; o++) {
    let sum = 0;
    for (let i = 0; i < 16; i++) {
      sum += h2[i] * weights[offset++];
    }
    out[o] = sum;
  }
  for (let o = 0; o < 8; o++) {
    out[o] += weights[offset++];
  }

  return out;
}

/**
 * Live Mutable RL Policy Manager (supports switching Novice / Club / Master checkpoints
 * AND running live in-browser evolutionary RL training!).
 */
class NeuralPolicyBank {
  constructor() {
    this.checkpoints = {
      novice: PRETRAINED_RL.checkpoints.novice
        ? Float32Array.from(PRETRAINED_RL.checkpoints.novice)
        : createRandomWeights(101),
      club: PRETRAINED_RL.checkpoints.club
        ? Float32Array.from(PRETRAINED_RL.checkpoints.club)
        : createRandomWeights(202),
      master: PRETRAINED_RL.checkpoints.master
        ? Float32Array.from(PRETRAINED_RL.checkpoints.master)
        : createRandomWeights(303),
    };

    // Active live-evolving policy initialized from Master (or resettable to Novice for live demo!)
    this.liveWeights = Float32Array.from(this.checkpoints.master);
    this.trainingHistory = Array.isArray(PRETRAINED_RL.history)
      ? PRETRAINED_RL.history.map((h) => ({ ...h }))
      : [];
    this.liveGeneration = this.trainingHistory.length;
    this.rng = createRng(98765);
  }

  getWeightsForController(controllerName) {
    if (controllerName === 'ai_rl_novice') return this.checkpoints.novice;
    if (controllerName === 'ai_rl_club') return this.checkpoints.club;
    if (controllerName === 'ai_rl_live') return this.liveWeights;
    return this.liveWeights; // 'ai_rl_master' uses latest evolved master weights!
  }

  /**
   * Decides an executable player Action from the neural policy network.
   */
  decideAction(player, match, coordination, prediction, customWeights = null) {
    const weights =
      customWeights || this.getWeightsForController(player.controller);
    const isLeft = player.team === 'left';
    const towardNetSign = isLeft ? 1 : -1;

    const obs = encodeObservation(player, match, coordination, prediction);
    const out = forwardPolicy(weights, obs);

    // Softmax over 4 shot logits: out[3]=Clear, out[4]=Drop, out[5]=Drive, out[6]=Smash
    const maxLogit = Math.max(out[3], out[4], out[5], out[6]);
    const eClear = Math.exp(out[3] - maxLogit);
    const eDrop = Math.exp(out[4] - maxLogit);
    const eDrive = Math.exp(out[5] - maxLogit);
    const eSmash = Math.exp(out[6] - maxLogit);
    const sumExp = eClear + eDrop + eDrive + eSmash;

    const probs = {
      clear: eClear / sumExp,
      drop: eDrop / sumExp,
      drive: eDrive / sumExp,
      smash: eSmash / sumExp,
    };

    // Serving phase decision
    if (match.phase === 'serve') {
      if (match.serverId === player.id) {
        const useFlick = probs.clear + probs.smash > 0.62;
        return {
          move: 0,
          jump: false,
          sprint: false,
          swing: useFlick ? SHOT_TYPES.SERVE_FLICK : SHOT_TYPES.SERVE_SHORT,
          probs,
          obs,
        };
      }
      return { move: 0, jump: false, sprint: false, swing: null, probs, obs };
    }

    if (match.phase !== 'rally') {
      return { move: 0, jump: false, sprint: false, swing: null, probs, obs };
    }

    // out[0]: movement toward net (+1) vs toward baseline (-1)
    const moveNetVal = Math.tanh(out[0]);
    const moveWorld =
      Math.abs(moveNetVal) < 0.14 ? 0 : moveNetVal * towardNetSign;
    const sprint = out[1] > 0.35 && Math.abs(moveNetVal) > 0.45;

    // out[2]: jump trigger (gated when onGround & shuttle incoming in jump-smash window)
    const assign = coordination.assignments[player.id];
    const jump =
      out[2] > 0.15 &&
      player.onGround &&
      assign?.role === 'interceptor' &&
      assign?.shouldJumpSmash &&
      Math.abs(assign.targetX - player.x) < 0.65 &&
      (assign?.strikeTime ?? 1) <= 0.36 &&
      (assign?.strikeTime ?? 0) >= 0.12;

    // Select argmax shot type from policy distribution when shuttle is in reach
    let swing = null;
    if (canPlayerReachShuttle(player, match.shuttle)) {
      const sy = match.shuttle.y;
      let bestShot = SHOT_TYPES.CLEAR;
      let bestP = probs.clear;
      if (probs.drop > bestP) {
        bestShot = SHOT_TYPES.DROP;
        bestP = probs.drop;
      }
      if (probs.drive > bestP) {
        bestShot = SHOT_TYPES.DRIVE;
        bestP = probs.drive;
      }
      if (probs.smash > bestP && sy >= 1.72) {
        bestShot = SHOT_TYPES.SMASH;
      }
      swing = bestShot;
    }

    const aimBias = Math.tanh(out[7]);

    return {
      move: moveWorld,
      sprint,
      jump,
      swing,
      aimBias,
      probs,
      obs,
    };
  }

  /**
   * Runs one fast In-Browser Headless RL Evolution Batch (e.g. 40 simulated rallies)
   * using (1 + lambda) Evolution Strategy with Advantage Reward Shaping against FSM/Utility opponents!
   * Finishes in ~90-160ms on a standard browser thread without freezing UI!
   */
  runFastBrowserEvolutionBatch(totalRalliesBudget = 40) {
    const candidatesCount = 5;
    const ralliesPerCandidate = Math.max(
      4,
      Math.floor(totalRalliesBudget / candidatesCount)
    );
    const sigma = 0.085;

    // Evaluate current incumbent first
    const baseEval = evaluatePolicyHeadless(
      this,
      this.liveWeights,
      ralliesPerCandidate,
      'ai_fsm'
    );
    let bestWeights = this.liveWeights;
    let bestReward = baseEval.avgReward;
    let bestWinRate = baseEval.winRate;

    for (let c = 0; c < candidatesCount - 1; c++) {
      const mutated = new Float32Array(NN_PARAM_COUNT);
      for (let i = 0; i < NN_PARAM_COUNT; i++) {
        mutated[i] = this.liveWeights[i] + randGaussian(this.rng) * sigma;
      }
      const res = evaluatePolicyHeadless(
        this,
        mutated,
        ralliesPerCandidate,
        c % 2 === 0 ? 'ai_fsm' : 'ai_utility'
      );
      if (res.avgReward > bestReward) {
        bestReward = res.avgReward;
        bestWinRate = res.winRate;
        bestWeights = mutated;
      }
    }

    this.liveWeights = bestWeights;
    this.checkpoints.master = Float32Array.from(bestWeights);
    this.liveGeneration += 1;

    const record = {
      epoch: this.liveGeneration,
      reward: Number(bestReward.toFixed(2)),
      winRate: Number((bestWinRate * 100).toFixed(1)),
    };
    this.trainingHistory.push(record);
    if (this.trainingHistory.length > 90) {
      this.trainingHistory.shift();
    }
    return record;
  }
}

/**
 * Headless RL Episode Evaluator: simulates `numRallies` 2v2 doubles rallies where Left Team
 * uses `candidateWeights` and Right Team uses `opponentType` ('ai_fsm' | 'ai_utility').
 * Computes shaped RL reward (point win/loss + successful return + smash winner + stamina conservation).
 */
function evaluatePolicyHeadless(
  policyBank,
  candidateWeights,
  numRallies = 10,
  opponentType = 'ai_fsm'
) {
  const match = createMatch({
    headless: true,
    targetScore: numRallies + 15, // Run exact numRallies points
    controllers: {
      L1: 'ai_rl_live',
      L2: 'ai_rl_live',
      R1: opponentType,
      R2: opponentType,
    },
  });

  let totalReward = 0;
  let pointsWon = 0;
  let ralliesCompleted = 0;
  let hitsThisRally = 0;
  let framesThisRally = 0;

  while (ralliesCompleted < numRallies) {
    const pred = predictShuttleTrajectory(match.shuttle);
    const leftCoord = computeTeamCoordination(match, 'left', pred);
    const rightCoord = computeTeamCoordination(match, 'right', pred);

    const decideOpp =
      opponentType === 'ai_utility' ? decideUtilityAction : decideFsmAction;

    const actions = {
      L1: policyBank.decideAction(
        match.playerMap.L1,
        match,
        leftCoord,
        pred,
        candidateWeights
      ),
      L2: policyBank.decideAction(
        match.playerMap.L2,
        match,
        leftCoord,
        pred,
        candidateWeights
      ),
      R1: decideOpp(match.playerMap.R1, match, rightCoord, pred),
      R2: decideOpp(match.playerMap.R2, match, rightCoord, pred),
    };

    // Small positioning penalty if far from coordinated target
    for (const pid of ['L1', 'L2']) {
      const p = match.playerMap[pid];
      const targetX = leftCoord.assignments[pid]?.targetX ?? p.x;
      const distErr = Math.abs(targetX - p.x);
      totalReward -= distErr * 0.0012;
    }

    const events = stepMatch(match, actions, PHYSICS.FIXED_DT);
    framesThisRally++;

    for (const ev of events) {
      if (ev.type === 'hit' && ev.team === 'left') {
        hitsThisRally++;
        // Cap survival hit bonus at 3 returns per rally so policy seeks point-winning smashes/drops!
        if (hitsThisRally <= 3) {
          totalReward += 0.65;
        }
        if (ev.shotType === SHOT_TYPES.SMASH) {
          totalReward += ev.isJumpSmash ? 1.15 : 0.6;
        } else if (ev.shotType === SHOT_TYPES.DROP) {
          totalReward += 0.35;
        }
      } else if (ev.type === 'point') {
        ralliesCompleted++;
        if (ev.winnerTeam === 'left') {
          pointsWon++;
          // Higher reward for decisive attack finishes + healthy remaining stamina
          const speedBonus = Math.max(0, 1.8 - hitsThisRally * 0.08);
          const avgStam =
            (match.playerMap.L1.stamina + match.playerMap.L2.stamina) * 0.5;
          totalReward += 9.5 + speedBonus + (avgStam / 100) * 1.5;
        } else {
          totalReward -= 6.5;
        }
        // Alternate serving team & slot across evaluation rallies so both Serve & Receive Defense are tested!
        match.servingTeam = ralliesCompleted % 2 === 0 ? 'left' : 'right';
        match.teamServerSlot.left = Math.floor(ralliesCompleted / 2) % 2;
        match.teamServerSlot.right = Math.floor((ralliesCompleted + 1) / 2) % 2;
        hitsThisRally = 0;
        framesThisRally = 0;
      }
    }

    // Anti-stalemate guard: if a passive rally drags past 28 seconds (3360 frames), adjudicate draw/timeout
    if (framesThisRally > 3360) {
      ralliesCompleted++;
      totalReward -= 2.5;
      hitsThisRally = 0;
      framesThisRally = 0;
      match.shuttle.y = 0;
      stepMatch(match, {}, PHYSICS.FIXED_DT);
    }
  }

  return {
    avgReward: totalReward / numRallies,
    winRate: pointsWon / numRallies,
    ralliesCompleted,
  };
}


  // --- Module: src/audio.js ---
/**
 * Zero-dependency Web Audio API Procedural Sound Synthesizer
 * Produces authentic badminton string impacts, jump-smash thunder cracks, net tape thuds, and referee whistles.
 */

class SoundEffects {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.enabled = true;
    this.mutedForAttract = false;
    this.volume = 0.8; // 0.0 .. 1.0
  }

  ensureContext() {
    if (!this.enabled || this.mutedForAttract || this.volume <= 0.001) {
      return null;
    }
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
    return this.ctx;
  }

  getDestination() {
    return this.masterGain || this.ctx?.destination;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
  }

  setAttractMute(muted) {
    this.mutedForAttract = Boolean(muted);
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, Number(val) || 0));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
  }

  playHit(shotType, isJumpSmash = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    if (shotType === 'smash') {
      // Crisp high-tension string crack + punchy low-end boom
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isJumpSmash ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(isJumpSmash ? 520 : 410, now);
      osc.frequency.exponentialRampToValueAtTime(68, now + 0.14);

      gain.gain.setValueAtTime(isJumpSmash ? 0.34 : 0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

      osc.connect(gain);
      gain.connect(this.getDestination());
      osc.start(now);
      osc.stop(now + 0.17);

      // White-noise whip snap transient
      this.playNoiseBurst(now, 0.07, isJumpSmash ? 0.28 : 0.18, 1800);
    } else if (shotType === 'drop' || shotType === 'serve_short') {
      // Delicate feather tap
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.exponentialRampToValueAtTime(260, now + 0.055);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.connect(gain);
      gain.connect(this.getDestination());
      osc.start(now);
      osc.stop(now + 0.065);
    } else {
      // Crisp badminton string "pop" for clears & drives
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(590, now);
      osc.frequency.exponentialRampToValueAtTime(155, now + 0.09);
      gain.gain.setValueAtTime(0.21, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.connect(gain);
      gain.connect(this.getDestination());
      osc.start(now);
      osc.stop(now + 0.11);
      this.playNoiseBurst(now, 0.035, 0.1, 2400);
    }
  }

  playWhiff() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playNoiseBurst(ctx.currentTime, 0.08, 0.07, 650);
  }

  playNetCord() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.09);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain);
    gain.connect(this.getDestination());
    osc.start(now);
    osc.stop(now + 0.11);
  }

  playPoint(isLeftTeam) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = isLeftTeam ? [523.25, 659.25] : [440, 554.37];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.08;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.14, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
      osc.connect(gain);
      gain.connect(this.getDestination());
      osc.start(t0);
      osc.stop(t0 + 0.19);
    });
  }

  playNoiseBurst(startTime, duration, volume, filterFreq) {
    const ctx = this.ctx;
    if (!ctx) return;
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.getDestination());
    noise.start(startTime);
    noise.stop(startTime + duration);
  }
}


  // --- Module: src/storage.js ---
/**
 * Safe Local Career Statistics & Settings Persistence (`src/storage.js`)
 * Wraps all `localStorage` reads/writes in try/catch with an in-memory fallback
 * so opening `index.html` directly over `file://` or in restricted sandboxes never throws.
 */

const STATS_KEY = 'badminton_ai_career_v1';
const SETTINGS_KEY = 'badminton_ai_settings_v1';

const DEFAULT_STATS = Object.freeze({
  peakSpeedKmh: 0,
  matchesPlayed: 0,
  humanWins: 0,
  longestRally: 0,
  totalShots: 0,
  totalSmashes: 0,
});

const DEFAULT_SETTINGS = Object.freeze({
  soundEnabled: true,
  volume: 0.8, // 0.0 .. 1.0
  aiOverlay: true,
  matchMode: 'doubles', // 'doubles' | 'singles'
  targetScore: 11, // 7 | 11 | 21
  difficulty: 'ai_utility', // 'ai_rl_novice' | 'ai_utility' | 'ai_rl_master'
  venue: 'classic',
});

const memoryFallback = {
  [STATS_KEY]: null,
  [SETTINGS_KEY]: null,
};

function safeReadJson(key, defaults) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return { ...defaults, ...parsed };
        }
      }
    }
  } catch {
    // Fallback to in-memory cache if file:// or privacy settings block localStorage
  }
  if (memoryFallback[key]) {
    return { ...defaults, ...memoryFallback[key] };
  }
  return { ...defaults };
}

function safeWriteJson(key, data) {
  memoryFallback[key] = { ...data };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(data));
    }
  } catch {
    // Ignore storage quota / file:// restriction errors gracefully
  }
}

class CareerStore {
  constructor() {
    this.stats = safeReadJson(STATS_KEY, DEFAULT_STATS);
    this.settings = safeReadJson(SETTINGS_KEY, DEFAULT_SETTINGS);
  }

  getStats() {
    return { ...this.stats };
  }

  getSettings() {
    return { ...this.settings };
  }

  updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    safeWriteJson(SETTINGS_KEY, this.settings);
    return this.getSettings();
  }

  /**
   * Live-updates peak smash speed & longest rally during a non-attract match.
   */
  recordLiveTelemetry(match) {
    let changed = false;
    if ((match.peakSpeedKmh || 0) > this.stats.peakSpeedKmh) {
      this.stats.peakSpeedKmh = match.peakSpeedKmh;
      changed = true;
    }
    if ((match.rallyHits || 0) > this.stats.longestRally) {
      this.stats.longestRally = match.rallyHits;
      changed = true;
    }
    if ((match.longestRally || 0) > this.stats.longestRally) {
      this.stats.longestRally = match.longestRally;
      changed = true;
    }
    if (changed) {
      safeWriteJson(STATS_KEY, this.stats);
    }
    return changed;
  }

  /**
   * Records completed match outcome when `game_over` triggers in a real match.
   */
  recordMatchFinished(match) {
    this.stats.matchesPlayed += 1;
    this.stats.totalShots += match.totalShotsInMatch || 0;

    const matchSmashes = match.players.reduce(
      (sum, p) => sum + (p.stats?.smashes || 0),
      0
    );
    this.stats.totalSmashes += matchSmashes;

    if ((match.peakSpeedKmh || 0) > this.stats.peakSpeedKmh) {
      this.stats.peakSpeedKmh = match.peakSpeedKmh;
    }
    if ((match.longestRally || 0) > this.stats.longestRally) {
      this.stats.longestRally = match.longestRally;
    }

    // Count a Human Win if any human player was on the winning team
    const winner = match.winnerTeam;
    const humanOnWinner = match.players.some(
      (p) => p.team === winner && p.controller.startsWith('human')
    );
    if (humanOnWinner) {
      this.stats.humanWins += 1;
    }

    safeWriteJson(STATS_KEY, this.stats);
    return this.getStats();
  }

  resetStats() {
    this.stats = { ...DEFAULT_STATS };
    safeWriteJson(STATS_KEY, this.stats);
    return this.getStats();
  }
}


  // --- Module: src/skins.js ---
/**
 * Anime Athlete Skin Registry & 2D Skeletal Modeling Specs
 * Combines high-res generated anime portrait assets (`./assets/skins/*.png`)
 * with procedural Canvas 2D articulated anime character rigging (hair physics, skirts/tights, sleeves, custom swing arcs).
 */

const SKIN_CATALOG = Object.freeze({
  bwf_pro: {
    id: 'bwf_pro',
    name: '经典球衣',
    subtitle: '经典双色队服',
    tag: '经典赛事',
    portrait: null, // Uses crisp vector jersey emblem badge
    useTeamPalette: true,
    hairStyle: 'short_sport',
    hairColor: '#1e293b',
    bandColor: null, // Uses team semantic color
    skinTone: '#fde2c8',
    jerseyPrimary: null, // Uses team semantic color (#38bdf8 / #fb923c)
    jerseySecondary: '#0f172a',
    jerseyTrim: '#f8fafc',
    bottomStyle: 'shorts', // 'shorts' | 'pleated_skirt' | 'tights_shorts'
    bottomColor: '#0f172a',
    legWear: 'ankle_socks',
    hasArmSleeve: false,
    racketFrame: null, // Team color
    swingArcRgb: null, // Team color
  },

  bluebox_cyan: {
    id: 'bluebox_cyan',
    name: '苍箱清风 · 天翔',
    subtitle: '白青翻领球衣',
    tag: '青春学园',
    portrait: './assets/skins/bluebox_cyan.jpg',
    useTeamPalette: false,
    hairStyle: 'spiky_ace',
    hairColor: '#172554',
    hairHighlight: '#38bdf8',
    bandColor: '#f8fafc',
    skinTone: '#fce3cc',
    jerseyPrimary: '#f8fafc',
    jerseySecondary: '#0284c7',
    jerseyTrim: '#38bdf8',
    bottomStyle: 'shorts',
    bottomColor: '#0f172a',
    legWear: 'ankle_socks',
    hasArmSleeve: false,
    racketFrame: '#38bdf8',
    swingArcRgb: '56, 189, 248',
  },

  hanebado_ribbon: {
    id: 'hanebado_ribbon',
    name: '轻羽绯樱 · 绫音',
    subtitle: '深蓝白尖领球衣，双马尾缎带',
    tag: '王牌少女',
    portrait: './assets/skins/hanebado_ribbon.jpg',
    useTeamPalette: false,
    hairStyle: 'twin_ribbon',
    hairColor: '#312e43',
    hairHighlight: '#fb7185',
    bandColor: '#f43f5e',
    skinTone: '#ffe8d6',
    jerseyPrimary: '#f8fafc',
    jerseySecondary: '#1e293b',
    jerseyTrim: '#f43f5e',
    bottomStyle: 'pleated_skirt',
    bottomColor: '#1e293b',
    legWear: 'knee_socks',
    hasArmSleeve: false,
    racketFrame: '#fb7185',
    swingArcRgb: '251, 113, 133',
  },

  rymans_blaze: {
    id: 'rymans_blaze',
    name: '炽阳重炮 · 白鸟',
    subtitle: '橙黑拼色球衣，配护臂',
    tag: '暴力重杀',
    portrait: './assets/skins/rymans_blaze.jpg',
    useTeamPalette: false,
    hairStyle: 'windswept_gold',
    hairColor: '#f59e0b',
    hairHighlight: '#fef08a',
    bandColor: '#ea580c',
    skinTone: '#fbd8b8',
    jerseyPrimary: '#ea580c',
    jerseySecondary: '#18181b',
    jerseyTrim: '#facc15',
    bottomStyle: 'tights_shorts',
    bottomColor: '#18181b',
    legWear: 'compression_tights',
    hasArmSleeve: true,
    racketFrame: '#fb923c',
    swingArcRgb: '251, 146, 60',
  },

  telemetry_phantom: {
    id: 'telemetry_phantom',
    name: '极夜机巧 · 零式',
    subtitle: '深蓝球衣，银白高马尾',
    tag: '银发选手',
    portrait: './assets/skins/telemetry_phantom.jpg',
    useTeamPalette: false,
    hairStyle: 'high_ponytail',
    hairColor: '#e2e8f0',
    hairHighlight: '#34d399',
    bandColor: '#10b981',
    skinTone: '#fdf0e6',
    jerseyPrimary: '#13233a',
    jerseySecondary: '#065f46',
    jerseyTrim: '#34d399',
    bottomStyle: 'pleated_skirt',
    bottomColor: '#0f172a',
    legWear: 'compression_tights',
    hasArmSleeve: true,
    racketFrame: '#34d399',
    swingArcRgb: '52, 211, 153',
  },
});

const SKIN_LIST = Object.freeze(Object.values(SKIN_CATALOG));

const DEFAULT_PLAYER_SKINS = Object.freeze({
  L1: 'bluebox_cyan',
  L2: 'hanebado_ribbon',
  R1: 'rymans_blaze',
  R2: 'telemetry_phantom',
});

function getSkinSpec(skinId) {
  return SKIN_CATALOG[skinId] || SKIN_CATALOG.bwf_pro;
}


  // --- Module: src/renderer.js ---




/**
 * HiDPI 2.5D BWF Broadcast Arena Renderer
 * Features:
 *  - DevicePixelRatio (Retina / HiDPI) crisp vector scaling
 *  - Singles (1v1) & Doubles (2v2) court boundary awareness + Net ground shadow + LED perimeter boards
 *  - Hawk-Eye (鹰眼) landing shockwave ripples & IN / OUT floor badges
 *  - Articulated 2D Anime Athlete Skeletal Rig with velocity-reactive hair, skirts/tights, sleeves, & Swing Arcs
 *  - High-visibility pulsing floor locator halo under Human P1 / P2
 */
class ArenaRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.logicalWidth = 1200;
    this.logicalHeight = 480;
    this.width = this.logicalWidth;
    this.height = this.logicalHeight;
    this.displayScale = 1;

    this.showAiOverlay = true;
    this.particles = [];
    this.floatingTexts = [];
    this.landingMarkers = []; // Hawk-Eye IN/OUT floor ripple markers
    this.cutInFlash = null; // Brief circular anime portrait cut-in on Jump Smash
    this.shakeMagnitude = 0;
    this.animClock = 0;
    this.backdrop = null;
    this.backdropImages = new Map();

    this.prefersReducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    // Preload generated anime skin portraits for Canvas Jump-Smash cut-in medallions
    this.portraitImages = {};
    if (typeof Image !== 'undefined') {
      for (const skin of SKIN_LIST) {
        if (skin.portrait) {
          const img = new Image();
          img.src = skin.portrait;
          this.portraitImages[skin.id] = img;
        }
      }
    }

    this.syncDpi();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(([{ contentRect: { width, height } }]) => {
        if (!width || !height) return;
        this.displayScale = width / this.logicalWidth;
        this.logicalHeight = Math.max(300, Math.round(height / this.displayScale));
        this.syncDpi();
      });
      this.resizeObserver.observe(canvas);
    }
  }

  setBackdrop(src) {
    if (!src || typeof Image === 'undefined') {
      this.backdrop = null;
      return;
    }
    if (!this.backdropImages.has(src)) {
      const img = new Image();
      img.src = src;
      this.backdropImages.set(src, img);
    }
    this.backdrop = this.backdropImages.get(src);
  }

  /**
   * Match the drawing surface to the visible court while keeping the horizontal world scale fixed.
   */
  syncDpi() {
    const rawDpr =
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    const dpr = Math.max(1, Math.min(2.5, rawDpr * Math.max(1, this.displayScale)));
    const pixelWidth = Math.round(this.logicalWidth * dpr);
    const pixelHeight = Math.round(this.logicalHeight * dpr);
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    this.width = this.logicalWidth;
    this.height = this.logicalHeight;
    if (typeof this.ctx.setTransform === 'function') {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  /**
   * Maps world coordinates (x in meters [0..13.4], y height in meters, laneZ in [-1, 1])
   * to 2.5D Canvas logical pixel coordinates.
   */
  worldToScreen(wx, wy = 0, laneZ = 0) {
    const padX = 92;
    const courtPxWidth = this.width - padX * 2;
    const scale = courtPxWidth / COURT.LENGTH; // ~75.8 px per meter

    const floorCenterY = this.height - 68;
    const laneOffsetPx = laneZ * 13;

    return {
      x: padX + wx * scale,
      y: floorCenterY + laneOffsetPx - wy * scale,
      floorY: floorCenterY + laneOffsetPx,
      scale,
    };
  }

  triggerImpactVfx(event, playerMap = null) {
    if (event.type === 'hit' || event.type === 'serve') {
      const isSmash = event.shotType === SHOT_TYPES.SMASH;
      const color = isSmash
        ? '#f97316'
        : event.shotType === SHOT_TYPES.DROP ||
            event.shotType === SHOT_TYPES.SERVE_SHORT
          ? '#34d399'
          : event.shotType === SHOT_TYPES.DRIVE
            ? '#facc15'
            : '#38bdf8';

      const count = event.isJumpSmash ? 20 : isSmash ? 13 : 7;
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = (isSmash ? 3.4 : 1.9) * (0.4 + Math.random());
        this.particles.push({
          wx: event.x,
          wy: event.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 1.0,
          decay: isSmash ? 2.7 : 3.5,
          size: isSmash ? 3.5 : 2.3,
          color,
        });
      }

      if (event.isJumpSmash) {
        if (!this.prefersReducedMotion) {
          this.shakeMagnitude = 6.5;
        }
        this.addFloatingText(
          event.x,
          event.y + 0.48,
          `⚡ 跳杀 ${event.speedKmh} 公里/时!`,
          '#fb923c'
        );

        // Trigger sleek circular Anime Portrait Cut-In badge if hitter has a portrait skin
        const hitter = playerMap?.[event.playerId];
        if (hitter && this.portraitImages[hitter.skinId]) {
          this.cutInFlash = {
            skinId: hitter.skinId,
            team: hitter.team,
            name: getSkinSpec(hitter.skinId).name,
            speedKmh: event.speedKmh,
            life: 1.0,
          };
        }
      } else if (isSmash) {
        if (!this.prefersReducedMotion) {
          this.shakeMagnitude = 3.0;
        }
        this.addFloatingText(
          event.x,
          event.y + 0.36,
          `扣杀 ${event.speedKmh} 公里/时`,
          '#fdba74'
        );
      } else if (event.shotType === SHOT_TYPES.DROP) {
        this.addFloatingText(event.x, event.y + 0.3, '网前轻吊', '#6ee7b7');
      } else if (event.shotType === SHOT_TYPES.SERVE_FLICK) {
        this.addFloatingText(event.x, event.y + 0.34, '偷发后场!', '#fde047');
      }
    } else if (event.type === 'net') {
      this.addFloatingText(
        COURT.NET_X,
        COURT.NET_HEIGHT + 0.32,
        '擦网!',
        '#fcd34d'
      );
    } else if (event.type === 'point') {
      // Hawk-Eye Landing Ripple & IN / OUT Judge Badge
      this.landingMarkers.push({
        wx: event.landingX,
        isIn: Boolean(event.isInBounds),
        life: 1.0,
      });

      const bannerColor = event.winnerTeam === 'left' ? '#38bdf8' : '#fb923c';
      const teamLabel = event.winnerTeam === 'left' ? '蓝方得分' : '红方得分';
      this.addFloatingText(
        COURT.NET_X,
        3.35,
        `${teamLabel} · ${event.reason}`,
        bannerColor,
        1.25,
        true
      );
    }
  }

  addFloatingText(
    wx,
    wy,
    text,
    color = '#f8fafc',
    duration = 0.75,
    isBanner = false
  ) {
    this.floatingTexts.push({
      wx,
      wy,
      text,
      color,
      life: 1.0,
      decay: 1 / duration,
      isBanner,
    });
  }

  stepVfx(dt) {
    this.animClock += dt;
    if (this.shakeMagnitude > 0) {
      this.shakeMagnitude = Math.max(0, this.shakeMagnitude - dt * 28);
    }

    if (this.cutInFlash) {
      this.cutInFlash.life -= dt * 1.35;
      if (this.cutInFlash.life <= 0) this.cutInFlash = null;
    }

    for (let i = this.landingMarkers.length - 1; i >= 0; i--) {
      this.landingMarkers[i].life -= dt * 0.82;
      if (this.landingMarkers[i].life <= 0) {
        this.landingMarkers.splice(i, 1);
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.wx += p.vx * dt;
      p.wy += p.vy * dt;
      p.vy -= 9.8 * dt;
      p.life -= p.decay * dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.wy += (ft.isBanner ? 0.22 : 0.7) * dt;
      ft.life -= ft.decay * dt;
      if (ft.life <= 0) this.floatingTexts.splice(i, 1);
    }
  }

  render(match, prediction, leftCoord, rightCoord, aiDecisions) {
    this.syncDpi();
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.save();
    if (!this.prefersReducedMotion && this.shakeMagnitude > 0.2) {
      const sx = (Math.random() * 2 - 1) * this.shakeMagnitude;
      const sy = (Math.random() * 2 - 1) * this.shakeMagnitude;
      ctx.translate(sx, sy);
    }

    // 1. Arena Backdrop, Overhead Spotlights & BWF LED Perimeter Boards
    this.drawArenaBackground(ctx, w, h);

    // 2. 2.5D Perspective BWF Court Mat, Net Shadow & Boundary Lines
    this.drawCourtFloor(ctx, match);

    // 3. Hawk-Eye IN/OUT Landing Ripples on Floor
    this.drawHawkEyeMarkers(ctx);

    // 4. AI Telemetry Overlay (Floor Tethers & Predicted Aerodynamic Curve)
    if (this.showAiOverlay) {
      this.drawAiOverlay(ctx, match, prediction);
    }

    // 5. Depth-Sorted Athlete Rendering: Far Lane -> Net -> Center/Front Lane
    const getDepthLane = (p) =>
      match.matchMode === 'singles' ? 0 : p.slot === 1 ? -1 : 1;

    for (const p of match.players) {
      const dl = getDepthLane(p);
      if (dl < 0) {
        this.drawPlayer(ctx, p, match, dl, aiDecisions?.[p.id]);
      }
    }

    this.drawNet(ctx);

    for (const p of match.players) {
      const dl = getDepthLane(p);
      if (dl >= 0) {
        this.drawPlayer(ctx, p, match, dl, aiDecisions?.[p.id]);
      }
    }

    // 6. Shuttlecock Motion Ribbon & Feather Sprite
    this.drawShuttle(ctx, match.shuttle);

    // 7. Particles, Jump-Smash Portrait Cut-In & Floating Callouts
    this.drawParticlesAndCallouts(ctx);
    this.drawJumpSmashCutIn(ctx);

    ctx.restore();
  }

  drawArenaBackground(ctx, w, h) {
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#050912');
    bgGrad.addColorStop(0.68, '#0b1426');
    bgGrad.addColorStop(1, '#08101e');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const image = this.backdrop;
    if (image?.complete && image.naturalWidth && image.naturalHeight) {
      const sceneryHeight = h - 102;
      const scale = Math.max(w / image.naturalWidth, sceneryHeight / image.naturalHeight);
      const cropWidth = w / scale;
      const cropHeight = sceneryHeight / scale;
      ctx.drawImage(
        image,
        (image.naturalWidth - cropWidth) / 2,
        0,
        cropWidth, cropHeight,
        0, 0, w, sceneryHeight
      );
      ctx.fillStyle = 'rgba(5, 12, 22, 0.28)';
      ctx.fillRect(0, 0, w, sceneryHeight);
      return;
    }

    // Upper arena roof truss line
    ctx.strokeStyle = 'rgba(30, 46, 77, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 22);
    ctx.lineTo(w, 22);
    ctx.stroke();

    // Soft overhead stadium spotlight beams
    const beams = [
      { topX: w * 0.22, botL: w * 0.04, botR: w * 0.44, col: 'rgba(56, 189, 248, 0.035)' },
      { topX: w * 0.5,  botL: w * 0.34, botR: w * 0.66, col: 'rgba(248, 250, 252, 0.024)' },
      { topX: w * 0.78, botL: w * 0.56, botR: w * 0.96, col: 'rgba(251, 146, 60, 0.032)' },
    ];
    for (const b of beams) {
      ctx.fillStyle = b.col;
      ctx.beginPath();
      ctx.moveTo(b.topX - 18, 0);
      ctx.lineTo(b.topX + 18, 0);
      ctx.lineTo(b.botR, h - 85);
      ctx.lineTo(b.botL, h - 85);
      ctx.closePath();
      ctx.fill();
    }

    // Perimeter BWF LED Telemetry Advertising Boards
    const boardY = h - 118;
    const boardH = 26;
    ctx.fillStyle = '#0d182c';
    ctx.fillRect(0, boardY, w, boardH);

    // Segmented LED board panels
    const panelCount = 5;
    const segW = (w - 140) / panelCount;
    for (let i = 0; i < panelCount; i++) {
      const px = 70 + i * segW;
      ctx.fillStyle = i % 2 === 0 ? '#101f38' : '#0d192e';
      ctx.fillRect(px + 3, boardY + 3, segW - 6, boardH - 6);
      ctx.strokeStyle = i === 2 ? 'rgba(16, 185, 129, 0.45)' : 'rgba(56, 189, 248, 0.24)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 3, boardY + 3, segW - 6, boardH - 6);
    }

    // Top edge accent trim on perimeter barrier
    ctx.strokeStyle = '#23385e';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, boardY);
    ctx.lineTo(w, boardY);
    ctx.stroke();
  }

  drawCourtFloor(ctx, match) {
    const isSingles = match.matchMode === 'singles';
    const leftBack = this.worldToScreen(0, 0, -1.55);
    const rightBack = this.worldToScreen(COURT.LENGTH, 0, -1.55);
    const leftFront = this.worldToScreen(0, 0, 1.55);
    const rightFront = this.worldToScreen(COURT.LENGTH, 0, 1.55);

    // Outer surrounding dark green PVC tournament floor
    ctx.fillStyle = '#0b3320';
    ctx.fillRect(
      0,
      leftBack.floorY - 14,
      this.width,
      this.height - (leftBack.floorY - 14)
    );

    // Perspective trapezoid BWF Emerald Court surface
    ctx.fillStyle = '#146c38';
    ctx.beginPath();
    ctx.moveTo(leftBack.x + 14, leftBack.floorY);
    ctx.lineTo(rightBack.x - 14, rightBack.floorY);
    ctx.lineTo(rightFront.x + 14, rightFront.floorY);
    ctx.lineTo(leftFront.x - 14, leftFront.floorY);
    ctx.closePath();
    ctx.fill();

    // Inner Singles Tramline lane subtle highlight when in 1v1 Singles mode
    if (isSingles) {
      const sLB = this.worldToScreen(0, 0, -1.05);
      const sRB = this.worldToScreen(COURT.LENGTH, 0, -1.05);
      const sLF = this.worldToScreen(0, 0, 1.05);
      const sRF = this.worldToScreen(COURT.LENGTH, 0, 1.05);
      ctx.fillStyle = 'rgba(22, 163, 74, 0.25)';
      ctx.beginPath();
      ctx.moveTo(sLB.x + 10, sLB.floorY);
      ctx.lineTo(sRB.x - 10, sRB.floorY);
      ctx.lineTo(sRF.x + 10, sRF.floorY);
      ctx.lineTo(sLF.x - 10, sLF.floorY);
      ctx.closePath();
      ctx.fill();
    }

    // Net Ground Shadow cast diagonally onto court mat
    const netBaseB = this.worldToScreen(COURT.NET_X, 0, -1.48);
    const netBaseF = this.worldToScreen(COURT.NET_X, 0, 1.48);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.beginPath();
    ctx.moveTo(netBaseB.x, netBaseB.floorY);
    ctx.lineTo(netBaseB.x + 18, netBaseB.floorY);
    ctx.lineTo(netBaseF.x + 18, netBaseF.floorY);
    ctx.lineTo(netBaseF.x, netBaseF.floorY);
    ctx.closePath();
    ctx.fill();

    // Highlight valid Service Box during 'serve' phase (Singles full baseline vs Doubles inset!)
    if (match.phase === 'serve') {
      const recvTeam = match.servingTeam === 'left' ? 'right' : 'left';
      const backInset = isSingles ? 0 : COURT.DOUBLES_BACK_SERVICE_MARGIN;
      const minX =
        recvTeam === 'left'
          ? backInset
          : COURT.NET_X + COURT.SHORT_SERVICE_DIST;
      const maxX =
        recvTeam === 'left'
          ? COURT.NET_X - COURT.SHORT_SERVICE_DIST
          : COURT.LENGTH - backInset;
      const zLim = isSingles ? 1.05 : 1.55;

      const sb1 = this.worldToScreen(minX, 0, -zLim);
      const sb2 = this.worldToScreen(maxX, 0, -zLim);
      const sf1 = this.worldToScreen(minX, 0, zLim);
      const sf2 = this.worldToScreen(maxX, 0, zLim);

      const pulse = this.prefersReducedMotion
        ? 0.14
        : 0.11 + 0.05 * Math.sin(this.animClock * 4.5);
      ctx.fillStyle = `rgba(52, 211, 153, ${pulse.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(sb1.x + 6, sb1.floorY);
      ctx.lineTo(sb2.x - 4, sb2.floorY);
      ctx.lineTo(sf2.x + 4, sf2.floorY);
      ctx.lineTo(sf1.x - 6, sf1.floorY);
      ctx.closePath();
      ctx.fill();
    }

    // Crisp white BWF court boundary lines
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.9)';
    ctx.lineWidth = 2;

    // Outer Doubles perimeter
    ctx.beginPath();
    ctx.moveTo(leftBack.x + 14, leftBack.floorY);
    ctx.lineTo(rightBack.x - 14, rightBack.floorY);
    ctx.lineTo(rightFront.x + 14, rightFront.floorY);
    ctx.lineTo(leftFront.x - 14, leftFront.floorY);
    ctx.closePath();
    ctx.stroke();

    // Inner Singles side tramlines (z = -1.05 and z = +1.05)
    ctx.lineWidth = isSingles ? 1.8 : 1.1;
    ctx.strokeStyle = isSingles
      ? 'rgba(248, 250, 252, 0.92)'
      : 'rgba(248, 250, 252, 0.52)';
    for (const sz of [-1.05, 1.05]) {
      const sl = this.worldToScreen(0, 0, sz);
      const sr = this.worldToScreen(COURT.LENGTH, 0, sz);
      const skew = (-sz / 1.55) * 14;
      ctx.beginPath();
      ctx.moveTo(sl.x - skew, sl.floorY);
      ctx.lineTo(sr.x + skew, sr.floorY);
      ctx.stroke();
    }

    // Center dividing line
    const midLeft = this.worldToScreen(0, 0, 0);
    const midShortL = this.worldToScreen(
      COURT.NET_X - COURT.SHORT_SERVICE_DIST,
      0,
      0
    );
    const midShortR = this.worldToScreen(
      COURT.NET_X + COURT.SHORT_SERVICE_DIST,
      0,
      0
    );
    const midRight = this.worldToScreen(COURT.LENGTH, 0, 0);

    ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(midLeft.x, midLeft.floorY);
    ctx.lineTo(midShortL.x, midShortL.floorY);
    ctx.moveTo(midShortR.x, midShortR.floorY);
    ctx.lineTo(midRight.x, midRight.floorY);
    ctx.stroke();

    // Vertical court lines: Doubles Long Service Lines (0.76m inset) & Short Service Lines (1.98m)
    const lineSpecs = [
      { x: COURT.DOUBLES_BACK_SERVICE_MARGIN, dim: isSingles },
      { x: COURT.NET_X - COURT.SHORT_SERVICE_DIST, dim: false },
      { x: COURT.NET_X, dim: false },
      { x: COURT.NET_X + COURT.SHORT_SERVICE_DIST, dim: false },
      { x: COURT.LENGTH - COURT.DOUBLES_BACK_SERVICE_MARGIN, dim: isSingles },
    ];

    for (const ls of lineSpecs) {
      const tRatio = (ls.x - COURT.NET_X) / (COURT.LENGTH * 0.5);
      const perspectiveSkew = -tRatio * 14;
      const pTop = this.worldToScreen(ls.x, 0, -1.55);
      const pBot = this.worldToScreen(ls.x, 0, 1.55);
      ctx.strokeStyle = ls.dim
        ? 'rgba(248, 250, 252, 0.35)'
        : 'rgba(248, 250, 252, 0.88)';
      ctx.lineWidth = ls.dim ? 1.1 : 1.7;
      ctx.beginPath();
      ctx.moveTo(pTop.x + perspectiveSkew, pTop.floorY);
      ctx.lineTo(pBot.x - perspectiveSkew, pBot.floorY);
      ctx.stroke();
    }
  }

  drawHawkEyeMarkers(ctx) {
    for (const m of this.landingMarkers) {
      const pt = this.worldToScreen(m.wx, 0, 0);
      const progress = 1 - m.life;
      const rx = 10 + progress * 28;
      const ry = 3.5 + progress * 9.5;
      const col = m.isIn ? '#10b981' : '#ef4444';

      ctx.save();
      ctx.globalAlpha = Math.max(0, m.life);

      // Shockwave ellipse ripple on court floor
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(pt.x, pt.floorY, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Inner impact dot
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(pt.x, pt.floorY, 4.5, 1.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Broadcast Hawk-Eye IN / OUT pill badge
      const tag = m.isIn ? '界内' : '失分';
      const badgeY = pt.floorY - 18 - progress * 8;
      ctx.fillStyle = m.isIn
        ? 'rgba(6, 78, 59, 0.92)'
        : 'rgba(127, 29, 29, 0.92)';
      ctx.fillRect(pt.x - 28, badgeY - 11, 56, 15);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(pt.x - 28, badgeY - 11, 56, 15);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 9.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(tag, pt.x, badgeY);

      ctx.restore();
    }
  }

  drawNet(ctx) {
    const baseBack = this.worldToScreen(COURT.NET_X, 0, -1.48);
    const baseFront = this.worldToScreen(COURT.NET_X, 0, 1.48);
    const topBack = this.worldToScreen(COURT.NET_X, COURT.NET_HEIGHT, -1.48);
    const topFront = this.worldToScreen(COURT.NET_X, COURT.NET_HEIGHT, 1.48);

    // Fine dark-burgundy/slate BWF tournament net mesh
    ctx.fillStyle = 'rgba(203, 213, 225, 0.14)';
    ctx.beginPath();
    ctx.moveTo(topBack.x, topBack.y);
    ctx.lineTo(topFront.x, topFront.y);
    ctx.lineTo(baseFront.x, baseFront.floorY);
    ctx.lineTo(baseBack.x, baseBack.floorY);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(203, 213, 225, 0.28)';
    ctx.lineWidth = 0.9;
    for (let hRatio = 0.18; hRatio < 0.98; hRatio += 0.18) {
      const yB = baseBack.floorY + (topBack.y - baseBack.floorY) * hRatio;
      const yF = baseFront.floorY + (topFront.y - baseFront.floorY) * hRatio;
      ctx.beginPath();
      ctx.moveTo(baseBack.x, yB);
      ctx.lineTo(baseFront.x, yF);
      ctx.stroke();
    }

    // Net posts
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(baseBack.x, baseBack.floorY);
    ctx.lineTo(topBack.x, topBack.y);
    ctx.moveTo(baseFront.x, baseFront.floorY);
    ctx.lineTo(topFront.x, topFront.y);
    ctx.stroke();

    // Crisp white BWF top net tape
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.moveTo(topBack.x, topBack.y);
    ctx.lineTo(topFront.x, topFront.y);
    ctx.stroke();
  }

  /**
   * Articulated 2D Anime Athlete Skeletal Rig + Custom Skin Outfit & Swing Arc VFX
   */
  drawPlayer(ctx, player, match, depthLane, decision) {
    const pos = this.worldToScreen(player.x, player.y, depthLane);
    // Subtle perspective scale & brightness difference between far lane (-1) and front lane (+1)
    const persp = depthLane < 0 ? 0.95 : 1.0;
    const scale = pos.scale * persp;
    const isLeft = player.team === 'left';
    const f = player.facing; // +1 facing right, -1 facing left

    const skin = getSkinSpec(player.skinId);
    const factionColor = isLeft ? '#38bdf8' : '#fb923c';
    const jerseyMain = skin.jerseyPrimary || factionColor;
    const jerseySub = skin.jerseySecondary || '#0f172a';
    const jerseyTrim = skin.jerseyTrim || '#f8fafc';
    const bandColor = skin.bandColor || factionColor;
    const racketColor = skin.racketFrame || factionColor;
    const arcRgb =
      skin.swingArcRgb || (isLeft ? '56, 189, 248' : '251, 146, 60');

    const isHuman = player.controller.startsWith('human');

    ctx.save();
    if (depthLane < 0) {
      ctx.globalAlpha = 0.94;
    }

    // 1. High-Visibility Pulsing Floor Locator Halo for Human P1 / P2
    if (isHuman) {
      const haloCol =
        player.controller === 'human_p1' ? '#38bdf8' : '#34d399';
      const pulse = this.prefersReducedMotion
        ? 0
        : Math.sin(this.animClock * 6) * 3.5;

      ctx.strokeStyle = haloCol;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(
        pos.x,
        pos.floorY,
        25 + pulse,
        7.5 + pulse * 0.25,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();

      ctx.fillStyle =
        player.controller === 'human_p1'
          ? 'rgba(56, 189, 248, 0.16)'
          : 'rgba(52, 211, 153, 0.16)';
      ctx.beginPath();
      ctx.ellipse(pos.x, pos.floorY, 22, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Floor Drop Shadow
    const shadowScale = Math.max(0.42, 1 - player.y * 0.24) * persp;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(
      pos.x,
      pos.floorY,
      19 * shadowScale,
      5.2 * shadowScale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // 3. Racket Reach Indicator Ring when shuttle enters strike range
    if (match.phase === 'rally' && canPlayerReachShuttle(player, match.shuttle)) {
      const strikeOrig = getStrikeOrigin(player);
      const sp = this.worldToScreen(strikeOrig.x, strikeOrig.y, depthLane);
      ctx.strokeStyle = isLeft
        ? 'rgba(56, 189, 248, 0.36)'
        : 'rgba(251, 146, 60, 0.36)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, PLAYER_CFG.REACH_RADIUS * scale * 0.85, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Anatomical Anchor Points (refined anime athletic proportions)
    const lean = Math.max(-6, Math.min(6, player.vx * 0.9));
    const hipX = pos.x + lean * 0.35;
    const hipY = pos.y - 0.62 * scale;
    const shoulderX = hipX + f * 2.5 + lean * 0.55;
    const shoulderY = pos.y - 1.12 * scale;
    const headX = shoulderX + f * 1.5;
    const headY = pos.y - 1.36 * scale;

    // 4. Off-Hand Back Arm (counter-balance athletic pose)
    const backElbowX = shoulderX - f * 10;
    const backElbowY = shoulderY + 11;
    const backHandX = backElbowX - f * 5;
    const backHandY = player.onGround ? backElbowY + 9 : backElbowY - 6;

    ctx.strokeStyle = skin.skinTone;
    ctx.lineWidth = 3.6 * persp;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(shoulderX, shoulderY + 2);
    ctx.lineTo(backElbowX, backElbowY);
    ctx.lineTo(backHandX, backHandY);
    ctx.stroke();

    // 5. Two-Segment Articulated Legs, Socks/Tights & BWF Court Shoes
    const isRunning = player.onGround && Math.abs(player.vx) > 0.35;
    const phase = this.animClock * 16 + player.slot * 2.1;
    const strideA = isRunning ? Math.sin(phase) * 13 : -5;
    const strideB = isRunning ? -Math.sin(phase) * 13 : 6;

    const drawLeg = (footOffsetX, liftY, isBackLeg) => {
      const footX = pos.x + footOffsetX * persp;
      const footY = pos.y - liftY * persp;
      const kneeX = (hipX + footX) * 0.5 + f * 3.5;
      const kneeY = (hipY + footY) * 0.5 - 2;

      // Upper thigh / compression tights
      ctx.strokeStyle =
        skin.legWear === 'compression_tights'
          ? '#1e293b'
          : isBackLeg
            ? '#e2c6ad'
            : skin.skinTone;
      ctx.lineWidth = 4.6 * persp;
      ctx.beginPath();
      ctx.moveTo(hipX, hipY);
      ctx.lineTo(kneeX, kneeY);
      ctx.stroke();

      // Lower calf / knee socks
      ctx.strokeStyle =
        skin.legWear === 'compression_tights'
          ? '#1e293b'
          : skin.legWear === 'knee_socks'
            ? '#f1f5f9'
            : isBackLeg
              ? '#e2c6ad'
              : skin.skinTone;
      ctx.lineWidth = 4.0 * persp;
      ctx.beginPath();
      ctx.moveTo(kneeX, kneeY);
      ctx.lineTo(footX, footY - 3);
      ctx.stroke();

      // Two-tone BWF Court Shoe
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.ellipse(
        footX + f * 3,
        footY - 2,
        6.5 * persp,
        3.2 * persp,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.fillStyle = factionColor;
      ctx.fillRect(footX - 3, footY - 2, 7 * persp, 2);
    };

    if (!player.onGround) {
      // Airborne jump-smash athletic tucked legs!
      drawLeg(-f * 9, 13, true);
      drawLeg(f * 7, 7, false);
    } else {
      const liftA = isRunning ? Math.max(0, Math.cos(phase) * 5) : 0;
      const liftB = isRunning ? Math.max(0, -Math.cos(phase) * 5) : 0;
      drawLeg(strideA, liftA, true);
      drawLeg(strideB, liftB, false);
    }

    // 6. Lower Uniform: Pleated Anime Sports Skirt OR Pro Shorts
    if (skin.bottomStyle === 'pleated_skirt') {
      const flare = (!player.onGround ? 4 : 1.5) + Math.abs(player.vx) * 0.4;
      ctx.fillStyle = skin.bottomColor;
      ctx.beginPath();
      ctx.moveTo(hipX - 7 * persp, hipY - 3);
      ctx.lineTo(hipX + 7 * persp, hipY - 3);
      ctx.lineTo(hipX + (10 + flare) * persp, hipY + 10 * persp);
      ctx.lineTo(hipX - (10 + flare) * persp, hipY + 10 * persp);
      ctx.closePath();
      ctx.fill();

      // Skirt trim stripe
      ctx.strokeStyle = jerseyTrim;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(hipX - (9 + flare) * persp, hipY + 8.5 * persp);
      ctx.lineTo(hipX + (9 + flare) * persp, hipY + 8.5 * persp);
      ctx.stroke();
    } else {
      // Pro Athletic Shorts
      ctx.fillStyle = skin.bottomColor;
      ctx.beginPath();
      ctx.moveTo(hipX - 7 * persp, hipY - 2);
      ctx.lineTo(hipX + 7 * persp, hipY - 2);
      ctx.lineTo(hipX + 8.5 * persp, hipY + 10 * persp);
      ctx.lineTo(hipX - 8.5 * persp, hipY + 10 * persp);
      ctx.closePath();
      ctx.fill();
    }

    // 7. Sculpted Competitive Badminton Jersey Torso + Side Piping + Number Plate
    ctx.fillStyle = jerseyMain;
    ctx.beginPath();
    ctx.moveTo(shoulderX - 8.5 * persp, shoulderY);
    ctx.lineTo(shoulderX + 8.5 * persp, shoulderY);
    ctx.lineTo(hipX + 6.8 * persp, hipY);
    ctx.lineTo(hipX - 6.8 * persp, hipY);
    ctx.closePath();
    ctx.fill();

    // Contrasting athletic side panel
    ctx.fillStyle = jerseySub;
    ctx.beginPath();
    ctx.moveTo(shoulderX - f * 8.5 * persp, shoulderY);
    ctx.lineTo(shoulderX - f * 4.2 * persp, shoulderY);
    ctx.lineTo(hipX - f * 3.2 * persp, hipY);
    ctx.lineTo(hipX - f * 6.8 * persp, hipY);
    ctx.closePath();
    ctx.fill();

    // V-neck collar accent
    ctx.strokeStyle = jerseyTrim;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(shoulderX - 3.5, shoulderY + 1);
    ctx.lineTo(shoulderX + f * 1.5, shoulderY + 6.5);
    ctx.lineTo(shoulderX + 4.5, shoulderY + 1);
    ctx.stroke();

    // Faction / Slot Number Plate on Chest
    ctx.fillStyle =
      jerseyMain === '#f8fafc' ? '#0f172a' : '#f8fafc';
    ctx.font = `800 ${Math.round(9.5 * persp)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(
      String(player.slot + 1),
      (shoulderX + hipX) * 0.5 + f * 1.5,
      (shoulderY + hipY) * 0.5 + 4
    );

    // 8. Dynamic Flowing Back Hair (Twin-Tails / High Ponytail reactive to velocity!)
    const hairLagX = -player.vx * 1.4 - f * 4;
    const hairLagY = Math.max(-5, Math.min(8, player.vy * 0.65));

    if (skin.hairStyle === 'twin_ribbon' || skin.hairStyle === 'high_ponytail') {
      ctx.fillStyle = skin.hairColor;
      const anchorX = headX - f * 6;
      const anchorY = headY - 4;
      ctx.beginPath();
      ctx.moveTo(anchorX, anchorY);
      ctx.lineTo(anchorX + hairLagX - f * 9, anchorY + 7 + hairLagY);
      ctx.lineTo(anchorX + hairLagX - f * 15, anchorY + 19 + hairLagY);
      ctx.lineTo(anchorX - f * 3, anchorY + 10);
      ctx.closePath();
      ctx.fill();

      // Signature Hair Ribbon Bow / Emerald Clip
      ctx.fillStyle = bandColor;
      ctx.beginPath();
      ctx.moveTo(anchorX - 1, anchorY - 4);
      ctx.lineTo(anchorX - f * 7, anchorY - 7);
      ctx.lineTo(anchorX - f * 5, anchorY + 3);
      ctx.closePath();
      ctx.fill();
    }

    // 9. Anime Head, Hair Crown & Focused Eyes
    ctx.fillStyle = skin.skinTone;
    ctx.beginPath();
    ctx.arc(headX, headY, 10 * persp, 0, Math.PI * 2);
    ctx.fill();

    // Styled Anime Hair Crown & Bangs
    ctx.fillStyle = skin.hairColor;
    ctx.beginPath();
    ctx.arc(headX, headY - 1.5, 10.6 * persp, Math.PI * 0.92, Math.PI * 2.08);
    if (skin.hairStyle === 'spiky_ace' || skin.hairStyle === 'windswept_gold') {
      // Dynamic spiky top tufts
      ctx.lineTo(headX + f * 7, headY - 13 * persp);
      ctx.lineTo(headX + f * 1, headY - 11 * persp);
      ctx.lineTo(headX - f * 4, headY - 15 * persp);
      ctx.lineTo(headX - f * 8, headY - 10 * persp);
      ctx.lineTo(headX - f * 13, headY - 6 * persp);
    }
    ctx.closePath();
    ctx.fill();

    // Headband (for sporty / spiky skins)
    if (skin.hairStyle === 'spiky_ace' || skin.hairStyle === 'short_sport') {
      ctx.strokeStyle = bandColor;
      ctx.lineWidth = 3 * persp;
      ctx.beginPath();
      ctx.moveTo(headX - 9.5 * persp, headY - 3.5);
      ctx.lineTo(headX + 9.5 * persp, headY - 3.5);
      ctx.stroke();
    }

    // Focused Anime Eye looking toward shuttlecock
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(headX + f * 4.8 * persp, headY + 0.5, 1.8 * persp, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(headX + f * 5.2 * persp, headY - 0.2, 0.7 * persp, 0, Math.PI * 2);
    ctx.fill();

    // Fatigue sweat droplets when tired/exhausted
    if (player.stamina < STAMINA_CFG.TIRED_THRESHOLD) {
      const sweatBounce = (this.animClock * 32) % 10;
      ctx.fillStyle = '#7dd3fc';
      ctx.beginPath();
      ctx.arc(
        headX - f * (11 + sweatBounce * 0.45),
        headY - 4 + sweatBounce * 0.55,
        2.1,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }

    // 10. Foreground Racket Arm (with optional Compression Sleeve), Carbon Racket & Swing Arc!
    const swingProgress =
      player.swingTimer > 0
        ? 1 - player.swingTimer / PLAYER_CFG.SWING_ACTIVE_TIME
        : 0;
    let racketAngle;
    if (player.swingTimer > 0) {
      racketAngle =
        f > 0
          ? -1.75 + swingProgress * 2.45
          : Math.PI + 1.75 - swingProgress * 2.45;
    } else {
      racketAngle = f > 0 ? -0.68 : Math.PI + 0.68;
    }

    const rShoulderX = shoulderX + f * 3.5;
    const elbowX = rShoulderX + Math.cos(racketAngle - f * 0.25) * 10 * persp;
    const elbowY = shoulderY + Math.sin(racketAngle - f * 0.25) * 10 * persp;
    const handX = elbowX + Math.cos(racketAngle) * 10 * persp;
    const handY = elbowY + Math.sin(racketAngle) * 10 * persp;

    // Smooth Tapered Swing Arc Slash VFX!
    if (player.swingTimer > 0 && player.lastSwingType !== 'whiff') {
      const isSmashSwing = player.lastSwingType === SHOT_TYPES.SMASH;
      const slashRgb = isSmashSwing ? '249, 115, 22' : arcRgb;
      const arcStart = f > 0 ? -1.85 : Math.PI + 1.85;
      const arcRadius = 38 * persp;

      ctx.strokeStyle = `rgba(${slashRgb}, ${(0.65 * (1 - swingProgress * 0.6)).toFixed(2)})`;
      ctx.lineWidth = (isSmashSwing ? 7.5 : 4.8) * persp;
      ctx.beginPath();
      ctx.arc(
        rShoulderX,
        shoulderY,
        arcRadius,
        f > 0 ? arcStart : racketAngle,
        f > 0 ? racketAngle : arcStart
      );
      ctx.stroke();
    }

    // Racket Arm (Compression sleeve or skin tone)
    ctx.strokeStyle = skin.hasArmSleeve ? '#18181b' : skin.skinTone;
    ctx.lineWidth = 3.8 * persp;
    ctx.beginPath();
    ctx.moveTo(rShoulderX, shoulderY + 1);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(handX, handY);
    ctx.stroke();

    // Wristband accent
    ctx.strokeStyle = bandColor;
    ctx.lineWidth = 4.2 * persp;
    ctx.beginPath();
    ctx.moveTo(
      handX - Math.cos(racketAngle) * 2.5,
      handY - Math.sin(racketAngle) * 2.5
    );
    ctx.lineTo(handX, handY);
    ctx.stroke();

    // Carbon Racket Shaft & Isometric String Head
    const shaftEndX = handX + Math.cos(racketAngle) * 13 * persp;
    const shaftEndY = handY + Math.sin(racketAngle) * 13 * persp;
    const headCenterX = handX + Math.cos(racketAngle) * 23.5 * persp;
    const headCenterY = handY + Math.sin(racketAngle) * 23.5 * persp;

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2.0 * persp;
    ctx.beginPath();
    ctx.moveTo(handX, handY);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.stroke();

    ctx.save();
    ctx.translate(headCenterX, headCenterY);
    ctx.rotate(racketAngle);
    ctx.strokeStyle = racketColor;
    ctx.lineWidth = 2.2 * persp;
    ctx.fillStyle = 'rgba(248, 250, 252, 0.16)';
    ctx.beginPath();
    ctx.ellipse(0, 0, 11 * persp, 7.4 * persp, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 11. Overhead Player Identifier Badge
    const tagY = headY - 21 * persp;
    ctx.textAlign = 'center';
    if (isHuman) {
      const pTag = player.controller === 'human_p1' ? '▼ 玩家一' : '▼ 玩家二';
      ctx.font = '800 11px sans-serif';
      ctx.fillStyle = player.controller === 'human_p1' ? '#38bdf8' : '#34d399';
      ctx.fillText(pTag, headX, tagY);
    } else if (this.showAiOverlay && decision?.probs) {
      const entries = Object.entries(decision.probs).sort((a, b) => b[1] - a[1]);
      const [topShot, topProb] = entries[0];
      const shotCn =
        { clear: '高远', drop: '吊球', drive: '平抽', smash: '扣杀' }[topShot] ||
        topShot;
      ctx.font = '600 9.5px sans-serif';
      ctx.fillStyle = 'rgba(12, 20, 36, 0.86)';
      ctx.fillRect(headX - 33, tagY - 10, 66, 13);
      ctx.strokeStyle = isLeft
        ? 'rgba(56, 189, 248, 0.4)'
        : 'rgba(251, 146, 60, 0.4)';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(headX - 33, tagY - 10, 66, 13);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(`${shotCn} ${Math.round(topProb * 100)}%`, headX, tagY);
    }

    // 12. On-Court Mini Stamina Bar under Feet
    const barW = 42 * persp;
    const barH = 4.5;
    const barX = pos.x - barW * 0.5;
    const barY = pos.floorY + 9;

    ctx.fillStyle = 'rgba(6, 11, 20, 0.88)';
    ctx.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);

    const stamColor =
      player.stamina < STAMINA_CFG.EXHAUSTED_THRESHOLD
        ? '#ef4444'
        : player.stamina < STAMINA_CFG.TIRED_THRESHOLD
          ? '#f59e0b'
          : '#22c55e';
    ctx.fillStyle = stamColor;
    ctx.fillRect(barX, barY, (barW * Math.max(0, player.stamina)) / 100, barH);

    if (player.stamina < STAMINA_CFG.EXHAUSTED_THRESHOLD) {
      ctx.font = '700 9px sans-serif';
      ctx.fillStyle = '#fca5a5';
      ctx.fillText('力竭', pos.x, barY + 13);
    }

    ctx.restore();
  }

  drawShuttle(ctx, shuttle) {
    if (shuttle.trail && shuttle.trail.length > 1) {
      const isSmash = shuttle.lastShotType === SHOT_TYPES.SMASH;
      const baseRgb = isSmash
        ? '249, 115, 22'
        : shuttle.lastShotType === SHOT_TYPES.DROP
          ? '52, 211, 153'
          : shuttle.lastShotType === SHOT_TYPES.DRIVE
            ? '250, 204, 21'
            : '56, 189, 248';

      for (let i = 1; i < shuttle.trail.length; i++) {
        const pt0 = this.worldToScreen(
          shuttle.trail[i - 1].x,
          shuttle.trail[i - 1].y,
          0
        );
        const pt1 = this.worldToScreen(
          shuttle.trail[i].x,
          shuttle.trail[i].y,
          0
        );
        const ratio = i / shuttle.trail.length;

        ctx.strokeStyle = `rgba(${baseRgb}, ${(ratio * (isSmash ? 0.8 : 0.5)).toFixed(2)})`;
        ctx.lineWidth = ratio * (isSmash ? 7.2 : 4.4);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(pt0.x, pt0.y);
        ctx.lineTo(pt1.x, pt1.y);
        ctx.stroke();
      }
    }

    const floorPos = this.worldToScreen(shuttle.x, 0, 0);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.ellipse(floorPos.x, floorPos.floorY, 7, 2.4, 0, 0, Math.PI * 2);
    ctx.fill();

    const sp = this.worldToScreen(shuttle.x, shuttle.y, 0);
    const angle =
      Math.hypot(shuttle.vx, shuttle.vy) > 0.4
        ? Math.atan2(-shuttle.vy, shuttle.vx)
        : shuttle.x < COURT.NET_X
          ? -0.3
          : Math.PI + 0.3;

    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate(angle);

    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(2, -3.5);
    ctx.lineTo(-11, -7.5);
    ctx.lineTo(-9, 0);
    ctx.lineTo(-11, 7.5);
    ctx.lineTo(2, 3.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle =
      shuttle.lastShotType === SHOT_TYPES.SMASH ? '#fb923c' : '#fde047';
    ctx.beginPath();
    ctx.arc(3.5, 0, 3.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  drawAiOverlay(ctx, match, prediction) {
    const isSingles = match.matchMode === 'singles';
    for (const p of match.players) {
      const depthLane = isSingles ? 0 : p.slot === 1 ? -1 : 1;
      const cur = this.worldToScreen(p.x, 0, depthLane);
      const tgt = this.worldToScreen(p.targetDebugX ?? p.x, 0, depthLane);

      if (Math.abs(tgt.x - cur.x) > 8) {
        ctx.strokeStyle =
          p.team === 'left'
            ? 'rgba(56, 189, 248, 0.34)'
            : 'rgba(251, 146, 60, 0.34)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(cur.x, cur.floorY);
        ctx.lineTo(tgt.x, tgt.floorY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.fillStyle =
        p.team === 'left'
          ? 'rgba(56, 189, 248, 0.55)'
          : 'rgba(251, 146, 60, 0.55)';
      ctx.beginPath();
      ctx.arc(tgt.x, tgt.floorY, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    if (
      match.phase === 'rally' &&
      prediction &&
      prediction.valid &&
      prediction.points.length > 1
    ) {
      ctx.strokeStyle = prediction.willLandIn
        ? 'rgba(52, 211, 153, 0.65)'
        : 'rgba(248, 113, 113, 0.72)';
      ctx.lineWidth = 1.9;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      prediction.points.forEach((pt, idx) => {
        const sc = this.worldToScreen(pt.x, pt.y, 0);
        if (idx === 0) ctx.moveTo(sc.x, sc.y);
        else ctx.lineTo(sc.x, sc.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      const land = this.worldToScreen(prediction.landingX, 0, 0);
      const reticleColor = prediction.willLandIn ? '#34d399' : '#ef4444';
      ctx.strokeStyle = reticleColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(land.x, land.floorY, 13, 4.5, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.font = '700 9.5px sans-serif';
      ctx.fillStyle = reticleColor;
      ctx.textAlign = 'center';
      ctx.fillText(
        prediction.willLandIn
          ? `预计落点 ${prediction.landingX.toFixed(1)} 米`
          : `预计出界（${prediction.landingX.toFixed(1)} 米）`,
        land.x,
        land.floorY + 17
      );

      if (prediction.jumpSmashPoint) {
        const jp = this.worldToScreen(
          prediction.jumpSmashPoint.x,
          prediction.jumpSmashPoint.y,
          0
        );
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(jp.x, jp.y - 6.5);
        ctx.lineTo(jp.x + 6.5, jp.y);
        ctx.lineTo(jp.x, jp.y + 6.5);
        ctx.lineTo(jp.x - 6.5, jp.y);
        ctx.closePath();
        ctx.stroke();
      }
    }
  }

  drawParticlesAndCallouts(ctx) {
    for (const p of this.particles) {
      const sc = this.worldToScreen(p.wx, p.wy, 0);
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    for (const ft of this.floatingTexts) {
      const sc = this.worldToScreen(ft.wx, ft.wy, 0);
      ctx.globalAlpha = Math.max(0, Math.min(1, ft.life * 1.3));
      ctx.textAlign = 'center';
      if (ft.isBanner) {
        ctx.font = '800 18px sans-serif';
        ctx.fillStyle = 'rgba(8, 14, 26, 0.85)';
        ctx.fillRect(sc.x - 160, sc.y - 20, 320, 29);
        ctx.strokeStyle = ft.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(sc.x - 160, sc.y - 20, 320, 29);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, sc.x, sc.y);
      } else {
        ctx.font = '700 11.5px sans-serif';
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, sc.x, sc.y);
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Renders a sleek broadcast-style Anime Character Cut-In Medallion in top corner on Jump Smash!
   */
  drawJumpSmashCutIn(ctx) {
    const cf = this.cutInFlash;
    if (!cf) return;
    const img = this.portraitImages[cf.skinId];
    if (!img || !img.complete || !img.naturalWidth || typeof ctx.clip !== 'function' || typeof ctx.drawImage !== 'function') {
      return;
    }

    const isLeft = cf.team === 'left';
    const boxX = isLeft ? 18 : this.width - 214;
    const boxY = 14;
    const accent = isLeft ? '#38bdf8' : '#fb923c';

    ctx.save();
    ctx.globalAlpha = Math.min(1, cf.life * 1.4);

    // Card plate
    ctx.fillStyle = 'rgba(12, 20, 36, 0.9)';
    ctx.fillRect(boxX, boxY, 196, 52);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(boxX, boxY, 196, 52);

    // Circular clipped Anime Portrait
    const cx = boxX + 26;
    const cy = boxY + 26;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 19, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, cx - 21, cy - 21, 42, 42);
    ctx.restore();

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 19, 0, Math.PI * 2);
    ctx.stroke();

    // Text callout
    ctx.textAlign = 'left';
    ctx.fillStyle = accent;
    ctx.font = '800 10px sans-serif';
    ctx.fillText(`跳杀 · ${cf.speedKmh} 公里/时`, boxX + 52, boxY + 21);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 11.5px sans-serif';
    ctx.fillText(cf.name, boxX + 52, boxY + 38);

    ctx.restore();
  }
}


  // --- Module: src/ui.js ---


const FALLBACK_AVATAR_DATA_URI =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0f172a"/><circle cx="32" cy="24" r="11" fill="#38bdf8"/><path d="M14 56c3-12 12-18 18-18s15 6 18 18" fill="#38bdf8"/></svg>'
  );

function getPresetControllers(presetKey, matchMode = 'doubles') {
  if (matchMode === 'singles') {
    const singlesMap = {
      p1_ai_vs_tactical: { L1: 'human_p1', R1: 'ai_utility' },
      p1_ai_vs_rl_master: { L1: 'human_p1', R1: 'ai_rl_master' },
      coop_vs_ai: { L1: 'human_p1', R1: 'human_p2' }, // 1v1 PvP Dual Human!
      ai_duel_rl_vs_fsm: { L1: 'ai_rl_master', R1: 'ai_fsm' },
    };
    return singlesMap[presetKey] || null;
  }

  const doublesMap = {
    p1_ai_vs_tactical: {
      L1: 'human_p1',
      L2: 'ai_utility',
      R1: 'ai_utility',
      R2: 'ai_fsm',
    },
    p1_ai_vs_rl_master: {
      L1: 'human_p1',
      L2: 'ai_rl_master',
      R1: 'ai_rl_master',
      R2: 'ai_rl_master',
    },
    coop_vs_ai: {
      L1: 'human_p1',
      L2: 'human_p2',
      R1: 'ai_utility',
      R2: 'ai_rl_master',
    },
    ai_duel_rl_vs_fsm: {
      L1: 'ai_rl_master',
      L2: 'ai_rl_master',
      R1: 'ai_fsm',
      R2: 'ai_fsm',
    },
  };
  return doublesMap[presetKey] || null;
}

const MODE_PRESETS = {
  p1_ai_vs_tactical: getPresetControllers('p1_ai_vs_tactical', 'doubles'),
  p1_ai_vs_rl_master: getPresetControllers('p1_ai_vs_rl_master', 'doubles'),
  coop_vs_ai: getPresetControllers('coop_vs_ai', 'doubles'),
  ai_duel_rl_vs_fsm: getPresetControllers('ai_duel_rl_vs_fsm', 'doubles'),
};

function resolveAvatarSrc(skinId) {
  const spec = getSkinSpec(skinId);
  return spec.portrait || FALLBACK_AVATAR_DATA_URI;
}

/**
 * Match controls, scoreboard, overlays, and the training chart.
 */
class DashboardUI {
  constructor({
    match,
    policyBank,
    onMatchModeChange,
    onApplyControllers,
    onApplySkins,
    onToggleOverlay,
    onCycleSpeed,
    onToggleSound,
    onRestart,
    onFormationChange,
    onTargetScoreChange,
    onTrainStep,
    onDeployTrainedRl,
  }) {
    this.match = match;
    this.policyBank = policyBank;
    this.prevScore = { left: 0, right: 0 };
    this.lastGameOverShown = false;
    this.activeSkinTargetSeat = 'L1';

    // Topbar & Mode Elements
    this.elModeSingles = document.getElementById('btn-mode-singles');
    this.elModeDoubles = document.getElementById('btn-mode-doubles');

    // Scorebug Elements
    this.elScoreLeft = document.getElementById('score-left');
    this.elScoreRight = document.getElementById('score-right');
    this.elServeLeft = document.getElementById('serve-left-indicator');
    this.elServeRight = document.getElementById('serve-right-indicator');
    this.elAvatarLeft = document.getElementById('scorebug-avatar-left');
    this.elAvatarRight = document.getElementById('scorebug-avatar-right');
    this.elTargetLabel = document.getElementById('match-target-label');
    this.elBadgeDeuce = document.getElementById('badge-deuce');
    this.elBadgeGp = document.getElementById('badge-gamepoint');
    this.elRallySpeed = document.getElementById('rally-speed-readout');

    // Toolbar & Collapsible Drawers
    this.elPreset = document.getElementById('preset-select');
    this.elBtnSeatDrawer = document.getElementById('btn-seat-drawer');
    this.elBtnSkinDrawer = document.getElementById('btn-skin-drawer');
    this.elSeatDrawer = document.getElementById('seat-config-bar');
    this.elSkinDrawer = document.getElementById('skin-drawer');

    this.elBtnOverlay = document.getElementById('btn-ai-overlay');
    this.elBtnSpeed = document.getElementById('btn-speed');
    this.elBtnSound = document.getElementById('btn-sound');
    this.elBtnRestart = document.getElementById('btn-restart');

    this.seatSelects = {
      L1: document.getElementById('ctrl-L1'),
      L2: document.getElementById('ctrl-L2'),
      R1: document.getElementById('ctrl-R1'),
      R2: document.getElementById('ctrl-R2'),
    };
    this.seatWraps = {
      L2: document.getElementById('seat-wrap-L2'),
      R2: document.getElementById('seat-wrap-R2'),
      formation: document.getElementById('seat-wrap-formation'),
    };
    this.elFormationLeft = document.getElementById('formation-left');
    this.elScoreLimit = document.getElementById('score-limit-select');

    // Skin Wardrobe Elements
    this.elSkinGallery = document.getElementById('skin-gallery');
    this.skinSelects = {
      L1: document.getElementById('skin-L1'),
      L2: document.getElementById('skin-L2'),
      R1: document.getElementById('skin-R1'),
      R2: document.getElementById('skin-R2'),
    };
    this.skinWraps = {
      L2: document.getElementById('skin-wrap-L2'),
      R2: document.getElementById('skin-wrap-R2'),
    };

    // DOM Arena Overlays & Keymap Popover
    this.elServeOverlay = document.getElementById('dom-serve-overlay');
    this.elServeAvatar = document.getElementById('serve-guide-avatar');
    this.elServeWho = document.getElementById('serve-guide-who');
    this.elServeKeys = document.getElementById('serve-guide-keys');

    this.elGameOverOverlay = document.getElementById('dom-gameover-overlay');
    this.elGoAvatar = document.getElementById('gameover-mvp-avatar');
    this.elGoMvpTag = document.getElementById('gameover-mvp-tag');
    this.elGoTitle = document.getElementById('gameover-title');
    this.elGoScorePill = document.getElementById('gameover-score-pill');
    this.elGoRallyStat = document.getElementById('go-rally-stat');
    this.elGoPeakStat = document.getElementById('go-peak-stat');
    this.elGoLeftAtk = document.getElementById('go-left-atk');
    this.elGoRightAtk = document.getElementById('go-right-atk');
    this.elBtnOverlayRestart = document.getElementById('btn-overlay-restart');
    this.elBtnOverlayDeployRl = document.getElementById('btn-overlay-deploy-rl');

    this.elLegendDoublesOnly = document.getElementById('legend-doubles-only');
    this.elBtnKeymap = document.getElementById('btn-keymap-toggle');
    this.elKeymapPopover = document.getElementById('keymap-popover');
    this.elBtnKeymapClose = document.getElementById('btn-keymap-close');

    this.elRlStatus = document.getElementById('rl-status-text');
    this.elRlKpiGen = document.getElementById('rl-kpi-gen');
    this.elRlKpiWin = document.getElementById('rl-kpi-win');
    this.elRlKpiReward = document.getElementById('rl-kpi-reward');
    this.elBtnTrain = document.getElementById('btn-train-step');
    this.elBtnApplyRl = document.getElementById('btn-apply-rl');
    this.rlChartCanvas = document.getElementById('rl-chart-canvas');
    this.rlChartCtx = this.rlChartCanvas
      ? this.rlChartCanvas.getContext('2d')
      : null;

    this.initSkinWardrobe(onApplySkins);
    this.syncModeVisuals();
    this.refreshAvatars();
    this.bindEvents({
      onMatchModeChange,
      onApplyControllers,
      onApplySkins,
      onToggleOverlay,
      onCycleSpeed,
      onToggleSound,
      onRestart,
      onFormationChange,
      onTargetScoreChange,
      onTrainStep,
      onDeployTrainedRl,
    });
    this.drawRlChart();
  }

  initSkinWardrobe(onApplySkins) {
    // Populate per-seat skin <select> dropdowns
    for (const seatId of ['L1', 'L2', 'R1', 'R2']) {
      const sel = this.skinSelects[seatId];
      if (!sel) continue;
      sel.innerHTML = '';
      for (const skin of SKIN_LIST) {
        const opt = document.createElement('option');
        opt.value = skin.id;
        opt.textContent = `${skin.name} (${skin.tag})`;
        if (this.match.seatSkins?.[seatId] === skin.id) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }

      sel.addEventListener('change', () => {
        this.activeSkinTargetSeat = seatId;
        onApplySkins?.({ [seatId]: sel.value });
        this.refreshSkinSelectionHighlight();
        this.refreshAvatars();
      });
    }

    // Populate visual Anime Skin Gallery cards
    if (!this.elSkinGallery) return;
    this.elSkinGallery.innerHTML = '';
    for (const skin of SKIN_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skin-card';
      btn.dataset.skinId = skin.id;

      const thumbHtml = skin.portrait
        ? `<img class="skin-thumb" src="${skin.portrait}" alt="${skin.name}" />`
        : `<div class="skin-thumb-fallback" aria-hidden="true"></div>`;

      btn.innerHTML = `
        ${thumbHtml}
        <div class="skin-meta">
          <span class="skin-tag">${skin.tag}</span>
          <strong class="skin-title">${skin.name}</strong>
          <span class="skin-sub">${skin.subtitle}</span>
        </div>
      `;

      btn.addEventListener('click', () => {
        // Apply clicked skin card to the primary human player (or L1) for instant preview!
        const humanPlayer = this.match.players.find((p) =>
          p.controller.startsWith('human')
        );
        const targetSeat = humanPlayer ? humanPlayer.id : this.activeSkinTargetSeat;
        if (this.skinSelects[targetSeat]) {
          this.skinSelects[targetSeat].value = skin.id;
        }
        onApplySkins?.({ [targetSeat]: skin.id });
        this.refreshSkinSelectionHighlight();
        this.refreshAvatars();
      });

      this.elSkinGallery.appendChild(btn);
    }

    this.refreshSkinSelectionHighlight();
  }

  refreshSkinSelectionHighlight() {
    if (!this.elSkinGallery) return;
    const activeSkins = new Set(this.match.players.map((p) => p.skinId));
    const cards = this.elSkinGallery.querySelectorAll?.('.skin-card') || [];
    for (const card of cards) {
      card.classList.toggle(
        'skin-selected',
        activeSkins.has(card.dataset.skinId)
      );
    }
  }

  refreshAvatars() {
    const l1Skin = this.match.seatSkins?.L1 || 'bluebox_cyan';
    const r1Skin = this.match.seatSkins?.R1 || 'rymans_blaze';
    if (this.elAvatarLeft) this.elAvatarLeft.src = resolveAvatarSrc(l1Skin);
    if (this.elAvatarRight) this.elAvatarRight.src = resolveAvatarSrc(r1Skin);
  }

  syncModeVisuals() {
    const isSingles = this.match.matchMode === 'singles';

    if (this.elModeSingles && this.elModeDoubles) {
      this.elModeSingles.classList.toggle('seg-active', isSingles);
      this.elModeSingles.setAttribute('aria-pressed', String(isSingles));
      this.elModeDoubles.classList.toggle('seg-active', !isSingles);
      this.elModeDoubles.setAttribute('aria-pressed', String(!isSingles));
    }

    if (this.elTargetLabel) {
      this.elTargetLabel.textContent = `${this.match.targetScore}分制 · ${isSingles ? '单打' : '双打'}`;
    }
    // Update preset dropdown descriptions dynamically for Singles vs Doubles
    if (this.elPreset && this.elPreset.options) {
      const opts = Array.from(this.elPreset.options);
      const labelMap = isSingles
        ? {
            p1_ai_vs_tactical: '单人挑战',
            p1_ai_vs_rl_master: '大师挑战',
            coop_vs_ai: '双人同屏对决',
            ai_duel_rl_vs_fsm: '观战',
            custom: '自定义对局',
          }
        : {
            p1_ai_vs_tactical: '单人挑战',
            p1_ai_vs_rl_master: '大师挑战',
            coop_vs_ai: '双人同屏合作',
            ai_duel_rl_vs_fsm: '观战',
            custom: '自定义对局',
          };
      for (const o of opts) {
        if (labelMap[o.value]) o.textContent = labelMap[o.value];
      }
    }

    // Dim partner seats (#2) & doubles formation in Singles mode
    for (const el of [
      this.seatWraps.L2,
      this.seatWraps.R2,
      this.seatWraps.formation,
      this.skinWraps.L2,
      this.skinWraps.R2,
    ]) {
      if (el) el.classList.toggle('disabled-seat', isSingles);
    }
    if (this.elLegendDoublesOnly) {
      this.elLegendDoublesOnly.classList.toggle('hidden', isSingles);
    }

  }

  setDrawerOpen(which, forceOpen = null) {
    const targetDrawer =
      which === 'seat' ? this.elSeatDrawer : this.elSkinDrawer;
    const targetBtn =
      which === 'seat' ? this.elBtnSeatDrawer : this.elBtnSkinDrawer;
    const otherDrawer =
      which === 'seat' ? this.elSkinDrawer : this.elSeatDrawer;
    const otherBtn =
      which === 'seat' ? this.elBtnSkinDrawer : this.elBtnSeatDrawer;

    if (!targetDrawer || !targetBtn) return;
    const isCurrentlyOpen = !targetDrawer.classList.contains('collapsed');
    const nextOpen = forceOpen !== null ? forceOpen : !isCurrentlyOpen;

    targetDrawer.classList.toggle('collapsed', !nextOpen);
    targetBtn.setAttribute('aria-expanded', String(nextOpen));
    targetBtn.classList.toggle('ui-btn-active', nextOpen);

    if (nextOpen && otherDrawer && otherBtn) {
      otherDrawer.classList.add('collapsed');
      otherBtn.setAttribute('aria-expanded', 'false');
      otherBtn.classList.remove('ui-btn-active');
    }
  }

  toggleKeymapPopover(forceState = null) {
    if (!this.elKeymapPopover || !this.elBtnKeymap) return;
    const isHidden = this.elKeymapPopover.classList.contains('hidden');
    const show = forceState !== null ? forceState : isHidden;
    this.elKeymapPopover.classList.toggle('hidden', !show);
    this.elBtnKeymap.setAttribute('aria-expanded', String(show));
  }

  bindEvents(handlers) {
    const switchMode = (newMode) => {
      if (this.match.matchMode === newMode) return;
      const presetVal = this.elPreset.value;
      const mapped = getPresetControllers(presetVal, newMode);
      handlers.onMatchModeChange?.(newMode, mapped);
      this.syncSeatDropdownsFromMatch();
      this.syncModeVisuals();
      this.refreshAvatars();
      this.refreshSkinSelectionHighlight();
    };

    this.elModeSingles?.addEventListener('click', () => switchMode('singles'));
    this.elModeDoubles?.addEventListener('click', () => switchMode('doubles'));

    this.elBtnSeatDrawer?.addEventListener('click', () =>
      this.setDrawerOpen('seat')
    );
    this.elBtnSkinDrawer?.addEventListener('click', () =>
      this.setDrawerOpen('skin')
    );

    this.elBtnKeymap?.addEventListener('click', () =>
      this.toggleKeymapPopover()
    );
    this.elBtnKeymapClose?.addEventListener('click', () =>
      this.toggleKeymapPopover(false)
    );

    this.elPreset.addEventListener('change', () => {
      const val = this.elPreset.value;
      if (val === 'custom') {
        this.setDrawerOpen('seat', true);
        return;
      }
      const preset = getPresetControllers(val, this.match.matchMode);
      if (preset) {
        for (const [id, ctrl] of Object.entries(preset)) {
          if (this.seatSelects[id]) this.seatSelects[id].value = ctrl;
        }
        this.setDrawerOpen('seat', false);
        handlers.onApplyControllers(preset);
        this.refreshAvatars();
      }
    });

    for (const id of ['L1', 'L2', 'R1', 'R2']) {
      this.seatSelects[id]?.addEventListener('change', () => {
        this.elPreset.value = 'custom';
        const customMap = {
          L1: this.seatSelects.L1.value,
          L2: this.seatSelects.L2.value,
          R1: this.seatSelects.R1.value,
          R2: this.seatSelects.R2.value,
        };
        handlers.onApplyControllers(customMap);
        this.refreshAvatars();
      });
    }

    this.elFormationLeft?.addEventListener('change', () => {
      handlers.onFormationChange('left', this.elFormationLeft.value);
    });

    this.elScoreLimit?.addEventListener('change', () => {
      const target = Number(this.elScoreLimit.value) || 11;
      const modeStr = this.match.matchMode === 'singles' ? '单打' : '双打';
      this.elTargetLabel.textContent = `${target}分制 · ${modeStr}`;
      handlers.onTargetScoreChange(target);
    });

    this.elBtnOverlay?.addEventListener('click', () => {
      const enabled = handlers.onToggleOverlay();
      this.elBtnOverlay.textContent = `落点提示 · ${enabled ? '开' : '关'}`;
      this.elBtnOverlay.setAttribute('aria-pressed', String(enabled));
      this.elBtnOverlay.classList.toggle('ui-btn-active', enabled);
    });

    this.elBtnSpeed?.addEventListener('click', () => {
      const mult = handlers.onCycleSpeed();
      this.elBtnSpeed.textContent = `${mult} 倍速`;
      this.elBtnSpeed.classList.toggle('ui-btn-active', mult > 1);
    });

    this.elBtnSound?.addEventListener('click', () => {
      const enabled = handlers.onToggleSound();
      this.elBtnSound.textContent = `音效 · ${enabled ? '开' : '关'}`;
      this.elBtnSound.setAttribute('aria-pressed', String(enabled));
      this.elBtnSound.classList.toggle('ui-btn-active', enabled);
    });

    this.elBtnRestart?.addEventListener('click', () => {
      handlers.onRestart();
    });

    this.elBtnOverlayRestart?.addEventListener('click', () => {
      handlers.onRestart();
    });

    this.elBtnOverlayDeployRl?.addEventListener('click', () => {
      handlers.onDeployTrainedRl();
      this.syncSeatDropdownsFromMatch();
      this.refreshAvatars();
    });

    this.elBtnTrain?.addEventListener('click', () => {
      this.elBtnTrain.disabled = true;
      this.elBtnTrain.textContent = '正在训练';
      requestAnimationFrame(() => {
        const rec = handlers.onTrainStep();
        this.elRlStatus.textContent = `完成第 ${rec.epoch} 轮 · 胜率 ${rec.winRate}%`;
        this.drawRlChart();
        this.elBtnTrain.disabled = false;
        this.elBtnTrain.textContent = '训练 40 局';
      });
    });

    this.elBtnApplyRl?.addEventListener('click', () => {
      handlers.onDeployTrainedRl();
      this.syncSeatDropdownsFromMatch();
      this.refreshAvatars();
    });
  }

  syncExternalSettings({ soundEnabled, overlayEnabled, presetHint, targetScore, formationLeft }) {
    if (typeof soundEnabled === 'boolean' && this.elBtnSound) {
      this.elBtnSound.textContent = `音效 · ${soundEnabled ? '开' : '关'}`;
      this.elBtnSound.setAttribute('aria-pressed', String(soundEnabled));
      this.elBtnSound.classList.toggle('ui-btn-active', soundEnabled);
    }
    if (typeof overlayEnabled === 'boolean' && this.elBtnOverlay) {
      this.elBtnOverlay.textContent = `落点提示 · ${overlayEnabled ? '开' : '关'}`;
      this.elBtnOverlay.setAttribute('aria-pressed', String(overlayEnabled));
      this.elBtnOverlay.classList.toggle('ui-btn-active', overlayEnabled);
    }
    if (presetHint && this.elPreset) {
      this.elPreset.value = presetHint;
    }
    if (targetScore && this.elScoreLimit) {
      this.elScoreLimit.value = String(targetScore);
    }
    if (formationLeft && this.elFormationLeft) {
      this.elFormationLeft.value = formationLeft;
    }
    for (const seatId of ['L1', 'L2', 'R1', 'R2']) {
      if (this.skinSelects[seatId] && this.match.seatSkins?.[seatId]) {
        this.skinSelects[seatId].value = this.match.seatSkins[seatId];
      }
    }
    this.syncSeatDropdownsFromMatch();
    this.syncModeVisuals();
    this.refreshAvatars();
    this.refreshSkinSelectionHighlight();
  }

  hasOpenInGamePopover() {
    const seatOpen = this.elSeatDrawer && !this.elSeatDrawer.classList.contains('collapsed');
    const skinOpen = this.elSkinDrawer && !this.elSkinDrawer.classList.contains('collapsed');
    const keyOpen = this.elKeymapPopover && !this.elKeymapPopover.classList.contains('hidden');
    return Boolean(seatOpen || skinOpen || keyOpen);
  }

  syncSeatDropdownsFromMatch() {
    const c = this.match.seatControllers || {};
    for (const id of ['L1', 'L2', 'R1', 'R2']) {
      if (this.seatSelects[id] && c[id]) {
        const val = c[id] === 'ai_rl_live' ? 'ai_rl_master' : c[id];
        this.seatSelects[id].value = val;
      }
    }
  }

  triggerScorePop(el) {
    if (!el) return;
    el.classList.remove('score-pop');
    // Force reflow only if offsetWidth exists
    if (typeof el.offsetWidth === 'number') {
      void el.offsetWidth;
    }
    el.classList.add('score-pop');
  }

  update(suppressOverlays = false) {
    const m = this.match;

    // Score, current rally speed, and game point indicators.
    if (m.score.left !== this.prevScore.left) {
      this.elScoreLeft.textContent = String(m.score.left);
      if (m.score.left > this.prevScore.left) this.triggerScorePop(this.elScoreLeft);
      this.prevScore.left = m.score.left;
    } else {
      this.elScoreLeft.textContent = String(m.score.left);
    }

    if (m.score.right !== this.prevScore.right) {
      this.elScoreRight.textContent = String(m.score.right);
      if (m.score.right > this.prevScore.right) this.triggerScorePop(this.elScoreRight);
      this.prevScore.right = m.score.right;
    } else {
      this.elScoreRight.textContent = String(m.score.right);
    }

    this.elServeLeft.classList.toggle('hidden', m.servingTeam !== 'left');
    this.elServeRight.classList.toggle('hidden', m.servingTeam !== 'right');
    this.elRallySpeed.textContent = `${m.rallyHits} 拍 · ${m.shuttle.speedKmh} 公里/时`;
    const sl = m.score.left;
    const sr = m.score.right;
    const tgt = m.targetScore;
    const isDeuce =
      m.phase !== 'game_over' && sl >= tgt - 1 && sr >= tgt - 1 && sl === sr;
    const isGamePoint =
      m.phase !== 'game_over' &&
      !isDeuce &&
      ((sl >= tgt - 1 && sl - sr >= 1) || (sr >= tgt - 1 && sr - sl >= 1));

    this.elBadgeDeuce?.classList.toggle('hidden', !isDeuce);
    if (this.elBadgeGp) {
      this.elBadgeGp.classList.toggle('hidden', !isGamePoint);
      if (isGamePoint) {
        this.elBadgeGp.textContent = sl > sr ? '蓝方局点' : '红方局点';
      }
    }

    // 2. DOM Serve Guide Overlay & Post-Match Game Over Battle Report (suppressed during Start Menu / Attract Mode)
    if (this.elServeOverlay) {
      const server = m.playerMap[m.serverId];
      const showServeGuide =
        !suppressOverlays &&
        m.phase === 'serve' &&
        server &&
        server.controller.startsWith('human');
      this.elServeOverlay.classList.toggle('hidden', !showServeGuide);
      if (showServeGuide) {
        if (this.elServeAvatar) {
          this.elServeAvatar.src = resolveAvatarSrc(server.skinId);
        }
        if (this.elServeWho) {
          this.elServeWho.textContent = `轮到你发球 · ${server.name}`;
        }
        if (this.elServeKeys) {
          this.elServeKeys.innerHTML =
            server.controller === 'human_p1'
              ? '按 <kbd>J</kbd> 发网前小球 · 按 <kbd>L</kbd> / <kbd>空格</kbd> 偷发后场球 · <kbd>A</kbd> <kbd>D</kbd> 调整站位'
              : '按 <kbd>U</kbd>/<kbd>1</kbd> 发网前小球 · 按 <kbd>O</kbd>/<kbd>3</kbd> 偷发后场球 · <kbd>←</kbd> <kbd>→</kbd> 调整站位';
        }
      }
    }

    if (this.elGameOverOverlay) {
      const isOver = !suppressOverlays && m.phase === 'game_over';
      this.elGameOverOverlay.classList.toggle('hidden', !isOver);
      if (isOver && !this.lastGameOverShown) {
        this.lastGameOverShown = true;
        this.populateGameOverReport();
      } else if (!isOver) {
        this.lastGameOverShown = false;
      }
    }
  }

  populateGameOverReport() {
    const m = this.match;
    const winTeam = m.winnerTeam || 'left';
    const isSingles = m.matchMode === 'singles';

    // Determine MVP from winning team
    const winners = m.players.filter((p) => p.team === winTeam);
    const mvp =
      winners.sort(
        (a, b) =>
          b.stats.shotsHit +
          b.stats.smashes * 2 -
          (a.stats.shotsHit + a.stats.smashes * 2)
      )[0] || m.players[0];

    const skin = getSkinSpec(mvp.skinId);
    if (this.elGoAvatar) {
      this.elGoAvatar.src = resolveAvatarSrc(mvp.skinId);
      this.elGoAvatar.style.borderColor =
        winTeam === 'left' ? '#38bdf8' : '#fb923c';
    }
    if (this.elGoMvpTag) {
      this.elGoMvpTag.textContent = `本场最佳 · ${mvp.name}（${skin.name}）`;
    }
    if (this.elGoTitle) {
      const label =
        winTeam === 'left'
          ? isSingles
            ? '🏆 蓝方主将赢得单打胜利!'
            : '🏆 蓝方双打组合获胜!'
          : isSingles
            ? '🏆 红方主将赢得单打胜利!'
            : '🏆 红方双打组合获胜!';
      this.elGoTitle.textContent = label;
      this.elGoTitle.style.color = winTeam === 'left' ? '#38bdf8' : '#fb923c';
    }
    if (this.elGoScorePill) {
      this.elGoScorePill.textContent = `${m.score.left} : ${m.score.right}`;
    }
    if (this.elGoRallyStat) {
      this.elGoRallyStat.textContent = `${m.totalShotsInMatch || 0} 拍 / 最长 ${m.longestRally} 拍`;
    }
    if (this.elGoPeakStat) {
      this.elGoPeakStat.textContent = `${m.peakSpeedKmh || m.fastestSmashKmh || 0} 公里/时`;
    }

    const sumTeam = (t) => {
      const ps = m.players.filter((p) => p.team === t);
      return {
        smashes: ps.reduce((acc, x) => acc + x.stats.smashes, 0),
        drops: ps.reduce((acc, x) => acc + x.stats.drops, 0),
      };
    };
    const lStat = sumTeam('left');
    const rStat = sumTeam('right');
    if (this.elGoLeftAtk) {
      this.elGoLeftAtk.textContent = `${lStat.smashes} 次扣杀 / ${lStat.drops} 次吊球`;
    }
    if (this.elGoRightAtk) {
      this.elGoRightAtk.textContent = `${rStat.smashes} 次扣杀 / ${rStat.drops} 次吊球`;
    }

    this.elBtnOverlayRestart?.focus?.();
  }

  /**
   * Renders the Lab-Grade HiDPI RL Win-Rate & Reward Dual-Curve Telemetry Chart on #rl-chart-canvas.
   */
  drawRlChart() {
    const ctx = this.rlChartCtx;
    if (!ctx || !this.rlChartCanvas) return;

    const logicalW = 380;
    const logicalH = 82;
    const rawDpr =
      typeof window !== 'undefined' && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    const dpr = Math.max(1, Math.min(2.5, rawDpr));

    if (this.rlChartCanvas.width !== Math.round(logicalW * dpr)) {
      this.rlChartCanvas.width = Math.round(logicalW * dpr);
      this.rlChartCanvas.height = Math.round(logicalH * dpr);
    }
    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const w = logicalW;
    const h = logicalH;
    ctx.clearRect(0, 0, w, h);

    const hist = this.policyBank.trainingHistory;
    if (!hist || hist.length < 2) return;

    const last = hist[hist.length - 1];
    if (this.elRlKpiGen) this.elRlKpiGen.textContent = `第 ${last.epoch} 轮`;
    if (this.elRlKpiWin) this.elRlKpiWin.textContent = `${last.winRate.toFixed(1)}%`;
    if (this.elRlKpiReward) {
      this.elRlKpiReward.textContent = `${last.reward >= 0 ? '+' : ''}${last.reward.toFixed(2)}`;
    }

    const padL = 10;
    const padR = 12;
    const padT = 16;
    const padB = 9;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    // Subtle Lab Coordinate Reference Grid (horizontal & vertical)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let gy = 0; gy <= 1; gy += 0.5) {
      const y = padT + plotH * gy;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }
    for (let gx = 0.25; gx < 1; gx += 0.25) {
      const x = padL + plotW * gx;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }

    const getWinPt = (pt, idx) => ({
      x: padL + (idx / (hist.length - 1)) * plotW,
      y: padT + plotH * (1 - Math.max(0, Math.min(100, pt.winRate)) / 100),
    });

    // 1. Emerald Gradient Area Fill under Win-Rate Curve
    const areaGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    areaGrad.addColorStop(0, 'rgba(16, 185, 129, 0.30)');
    areaGrad.addColorStop(1, 'rgba(16, 185, 129, 0.01)');
    ctx.fillStyle = areaGrad;
    ctx.beginPath();
    const firstWin = getWinPt(hist[0], 0);
    ctx.moveTo(firstWin.x, padT + plotH);
    hist.forEach((pt, idx) => {
      const p = getWinPt(pt, idx);
      ctx.lineTo(p.x, p.y);
    });
    const lastWin = getWinPt(last, hist.length - 1);
    ctx.lineTo(lastWin.x, padT + plotH);
    ctx.closePath();
    ctx.fill();

    // 2. Crisp Win-Rate Line (Emerald #34d399)
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    ctx.beginPath();
    hist.forEach((pt, idx) => {
      const p = getWinPt(pt, idx);
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();

    // 3. Normalized Avg Reward Dashed Line (Sky Blue #38bdf8)
    const rewards = hist.map((d) => d.reward);
    const minR = Math.min(...rewards, -6);
    const maxR = Math.max(...rewards, 12);
    const spanR = Math.max(1, maxR - minR);
    const getRewPt = (pt, idx) => ({
      x: padL + (idx / (hist.length - 1)) * plotW,
      y: padT + plotH * (1 - (pt.reward - minR) / spanR),
    });

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    hist.forEach((pt, idx) => {
      const p = getRewPt(pt, idx);
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // 4. Latest-Epoch Highlight Nodes
    const lastRew = getRewPt(last, hist.length - 1);
    ctx.fillStyle = 'rgba(52, 211, 153, 0.28)';
    ctx.beginPath();
    ctx.arc(lastWin.x, lastWin.y, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#34d399';
    ctx.beginPath();
    ctx.arc(lastWin.x, lastWin.y, 2.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(lastRew.x, lastRew.y, 2.4, 0, Math.PI * 2);
    ctx.fill();

    // Compact Axis Legend
    ctx.font = '600 9.5px sans-serif';
    ctx.fillStyle = '#34d399';
    ctx.fillText('● 胜率', padL, 11);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('— 训练评分', w - 76, 11);
  }
}


  // --- Module: src/start_menu.js ---


const VENUE_IMAGES = {
  classic: null,
  morning: './assets/venues/morning.jpg',
  night: './assets/venues/night.jpg',
  rain: './assets/venues/rain.jpg',
};

/**
 * Start Menu / Title Screen & Sub-Modal Controller (`src/start_menu.js`)
 * Manages:
 *  - Full-viewport title screen with direct audio and fullscreen controls
 *  - Pre-match quick pills (2v2/1v1 mode, 7/11/21 target score, single-player difficulty)
 *  - 4 Play Mode CTA cards + inline expandable 4-seat Custom Lobby
 *  - 4 Sub-Modals (Controls & Rules, Anime Skin Gallery, Game Settings, AI Architecture & Career Stats)
 *  - Accessible keyboard navigation & Esc hierarchy (Sub-Modal -> Custom Lobby -> Resume Active Match)
 */
class StartMenuController {
  constructor({
    match,
    store,
    sfx,
    renderer,
    onStartConfiguredMatch,
    onResumeMatch,
    onSyncInGameSettings,
    onApplySkins,
  }) {
    this.match = match;
    this.store = store;
    this.sfx = sfx;
    this.renderer = renderer;

    this.onStartConfiguredMatch = onStartConfiguredMatch;
    this.onResumeMatch = onResumeMatch;
    this.onSyncInGameSettings = onSyncInGameSettings;
    this.onApplySkins = onApplySkins;

    this.isOpen = true;
    this.hasActiveMatch = false;
    this.desktop = window.chrome?.webview;
    this.desktopFullscreen = false;
    this.matchRequestedFullscreen = false;
    this.activeSubModal = null; // null | 'controls' | 'skins' | 'settings' | 'algo' | 'venues'
    this.customLobbyOpen = false;
    this.resetConfirmArmed = false;
    this.resetConfirmTimer = null;

    const saved = this.store.getSettings();
    this.quickState = {
      matchMode: saved.matchMode || 'doubles',
      targetScore: Number(saved.targetScore) || 11,
      difficulty: saved.difficulty || 'ai_utility',
    };

    this.cacheElements();
    this.initSkinSubModal();
    this.bindEvents();
    this.selectVenue(saved.venue);
    this.syncQuickPillsUI();
    this.syncSettingsUI();
    this.refreshCareerUI();
  }

  cacheElements() {
    this.elOverlay = document.getElementById('start-menu-overlay');
    this.elGameShell = document.getElementById('game-shell');
    this.elCourt = document.getElementById('court-canvas');
    this.elBtnResume = document.getElementById('btn-menu-resume');
    this.elBtnTopOpen = document.getElementById('btn-open-menu');
    this.elMenuSound = document.getElementById('btn-menu-sound');
    this.elMenuSoundLabel = document.getElementById('menu-sound-label');
    this.elMenuFullscreen = document.getElementById('btn-menu-fullscreen');
    this.elMenuFullscreenLabel = document.getElementById('menu-fullscreen-label');
    this.elDisplayStatus = document.getElementById('menu-display-status');
    this.elVenueSelect = document.getElementById('venue-select');
    this.venueButtons = Object.fromEntries(
      Object.keys(VENUE_IMAGES).map((key) => [key, document.getElementById(`btn-venue-${key}`)])
    );

    // Career strip
    this.elCareerPeak = document.getElementById('career-peak');
    this.elCareerMatches = document.getElementById('career-matches');
    this.elCareerWins = document.getElementById('career-wins');
    this.elCareerRally = document.getElementById('career-rally');

    // Main view vs Sub-modal view
    this.elMainView = document.getElementById('smenu-main-view');
    this.elSubContainer = document.getElementById('smenu-submodal-container');
    this.elSubHeading = document.getElementById('submodal-heading');
    this.elBtnSubBack = document.getElementById('btn-submodal-back');

    // Quick config pills
    this.modePills = Array.from(
      document.querySelectorAll?.('[data-qmode]') || []
    );
    this.scorePills = Array.from(
      document.querySelectorAll?.('[data-qscore]') || []
    );
    this.diffPills = Array.from(
      document.querySelectorAll?.('[data-qdiff]') || []
    );

    // 4 Mode Cards & Custom Lobby
    this.elCardSingle = document.getElementById('card-mode-single');
    this.elCardSingleTitle = document.getElementById('mcard-single-title');
    this.elCardSingleDesc = document.getElementById('mcard-single-desc');
    this.elCardCoop = document.getElementById('card-mode-coop');
    this.elCardCoopTitle = document.getElementById('mcard-coop-title');
    this.elCardCoopDesc = document.getElementById('mcard-coop-desc');
    this.elCardSpectate = document.getElementById('card-mode-spectate');
    this.elCardCustom = document.getElementById('card-mode-custom');
    this.elCustomChevron = document.getElementById('custom-card-chevron');

    this.elCustomLobby = document.getElementById('menu-custom-lobby');
    this.lobbySelects = {
      L1: document.getElementById('menu-ctrl-L1'),
      L2: document.getElementById('menu-ctrl-L2'),
      R1: document.getElementById('menu-ctrl-R1'),
      R2: document.getElementById('menu-ctrl-R2'),
    };
    this.lobbyWraps = {
      L2: document.getElementById('menu-wrap-L2'),
      R2: document.getElementById('menu-wrap-R2'),
      formation: document.getElementById('menu-wrap-formation'),
    };
    this.elLobbyFormation = document.getElementById('menu-formation-left');
    this.elBtnStartCustom = document.getElementById('btn-start-custom');

    // Sub-panels & Footer Buttons
    this.subPanels = {
      controls: document.getElementById('subpanel-controls'),
      skins: document.getElementById('subpanel-skins'),
      settings: document.getElementById('subpanel-settings'),
      algo: document.getElementById('subpanel-algo'),
      venues: document.getElementById('subpanel-venues'),
    };
    this.footBtns = {
      controls: document.getElementById('btn-sub-controls'),
      skins: document.getElementById('btn-sub-skins'),
      settings: document.getElementById('btn-sub-settings'),
      algo: document.getElementById('btn-sub-algo'),
      venues: document.getElementById('btn-sub-venues'),
    };

    // Skins sub-modal
    this.elSkinCards = document.getElementById('smenu-skin-cards');
    this.menuSkinSelects = {
      L1: document.getElementById('smenu-skin-L1'),
      L2: document.getElementById('smenu-skin-L2'),
      R1: document.getElementById('smenu-skin-R1'),
      R2: document.getElementById('smenu-skin-R2'),
    };

    // Settings sub-modal
    this.elToggleSound = document.getElementById('smenu-toggle-sound');
    this.elVolLabel = document.getElementById('smenu-vol-label');
    this.elVolSlider = document.getElementById('smenu-vol-slider');
    this.elToggleOverlay = document.getElementById('smenu-toggle-overlay');
    this.elApplyTraining = document.getElementById('btn-apply-rl');
    this.elToggleFullscreen = document.getElementById(
      'smenu-toggle-fullscreen'
    );

    // Career detail elements
    this.elBtnResetCareer = document.getElementById('btn-reset-career');
    this.elCdMatches = document.getElementById('cd-matches');
    this.elCdWins = document.getElementById('cd-wins');
    this.elCdPeak = document.getElementById('cd-peak');
    this.elCdRally = document.getElementById('cd-rally');
    this.elCdShots = document.getElementById('cd-shots');
    this.elCdSmashes = document.getElementById('cd-smashes');
  }

  initSkinSubModal() {
    for (const seatId of ['L1', 'L2', 'R1', 'R2']) {
      const sel = this.menuSkinSelects[seatId];
      if (!sel) continue;
      sel.innerHTML = '';
      for (const skin of SKIN_LIST) {
        const opt = document.createElement('option');
        opt.value = skin.id;
        opt.textContent = `${skin.name} (${skin.tag})`;
        if (this.match.seatSkins?.[seatId] === skin.id) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        this.onApplySkins?.({ [seatId]: sel.value });
      });
    }

    if (!this.elSkinCards) return;
    this.elSkinCards.innerHTML = '';
    for (const skin of SKIN_LIST) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'smenu-skin-item';
      const imgHtml = skin.portrait
        ? `<img class="smenu-skin-portrait" src="${skin.portrait}" alt="${skin.name}" />`
        : `<div class="smenu-skin-fallback" aria-hidden="true"></div>`;
      item.innerHTML = `
        ${imgHtml}
        <span class="skin-tag">${skin.tag}</span>
        <strong class="skin-title">${skin.name}</strong>
        <span class="skin-sub">${skin.subtitle}</span>
      `;
      item.addEventListener('click', () => {
        if (this.menuSkinSelects.L1) {
          this.menuSkinSelects.L1.value = skin.id;
        }
        this.onApplySkins?.({ L1: skin.id });
      });
      this.elSkinCards.appendChild(item);
    }
  }

  syncSkinDropdowns() {
    const skins = this.match.seatSkins || {};
    for (const seatId of ['L1', 'L2', 'R1', 'R2']) {
      if (this.menuSkinSelects[seatId] && skins[seatId]) {
        this.menuSkinSelects[seatId].value = skins[seatId];
      }
    }
  }

  bindEvents() {
    this.elVenueSelect?.addEventListener('change', () => {
      this.selectVenue(this.elVenueSelect.value);
    });
    for (const [key, button] of Object.entries(this.venueButtons)) {
      button?.addEventListener('click', () => this.selectVenue(key));
    }

    this.elBtnTopOpen?.addEventListener('click', () => {
      this.openMenu();
    });

    this.elBtnResume?.addEventListener('click', () => {
      if (this.hasActiveMatch) {
        this.resumeMatch();
      }
    });

    // Quick Mode Pills (2v2 Doubles / 1v1 Singles)
    for (const pill of this.modePills) {
      pill.addEventListener('click', () => {
        this.quickState.matchMode = pill.dataset.qmode || 'doubles';
        this.store.updateSettings({ matchMode: this.quickState.matchMode });
        this.syncQuickPillsUI();
      });
    }

    // Quick Score Pills (7 / 11 / 21)
    for (const pill of this.scorePills) {
      pill.addEventListener('click', () => {
        this.quickState.targetScore = Number(pill.dataset.qscore) || 11;
        this.store.updateSettings({ targetScore: this.quickState.targetScore });
        this.syncQuickPillsUI();
      });
    }

    // Quick Difficulty Pills
    for (const pill of this.diffPills) {
      pill.addEventListener('click', () => {
        this.quickState.difficulty = pill.dataset.qdiff || 'ai_utility';
        this.store.updateSettings({ difficulty: this.quickState.difficulty });
        this.syncQuickPillsUI();
      });
    }

    // Card 1: Single Player Challenge (PvE)
    this.elCardSingle?.addEventListener('click', () => {
      const diff = this.quickState.difficulty;
      const partnerAi = diff === 'ai_rl_master' ? 'ai_rl_master' : 'ai_utility';
      const opp2Ai = diff === 'ai_rl_novice' ? 'ai_fsm' : diff;

      const controllers =
        this.quickState.matchMode === 'singles'
          ? { L1: 'human_p1', R1: diff }
          : { L1: 'human_p1', L2: partnerAi, R1: diff, R2: opp2Ai };

      this.launchMatch({
        matchMode: this.quickState.matchMode,
        targetScore: this.quickState.targetScore,
        controllers,
        formationLeft: 'auto',
        presetHint:
          diff === 'ai_rl_master'
            ? 'p1_ai_vs_rl_master'
            : diff === 'ai_utility'
              ? 'p1_ai_vs_tactical'
              : 'custom',
      });
    });

    // Card 2: Local 2-Player Co-op / PvP
    this.elCardCoop?.addEventListener('click', () => {
      const diff = this.quickState.difficulty;
      const controllers =
        this.quickState.matchMode === 'singles'
          ? { L1: 'human_p1', R1: 'human_p2' }
          : {
              L1: 'human_p1',
              L2: 'human_p2',
              R1: diff,
              R2: diff === 'ai_rl_novice' ? 'ai_fsm' : 'ai_rl_master',
            };

      this.launchMatch({
        matchMode: this.quickState.matchMode,
        targetScore: this.quickState.targetScore,
        controllers,
        formationLeft: 'auto',
        presetHint: 'coop_vs_ai',
      });
    });

    // Card 3: AI vs AI Algorithm Duel (auto-enables AI Overlay!)
    this.elCardSpectate?.addEventListener('click', () => {
      this.store.updateSettings({ aiOverlay: true });
      this.renderer.showAiOverlay = true;
      this.syncSettingsUI();
      this.onSyncInGameSettings?.();

      const controllers =
        this.quickState.matchMode === 'singles'
          ? { L1: 'ai_rl_master', R1: 'ai_fsm' }
          : {
              L1: 'ai_rl_master',
              L2: 'ai_rl_master',
              R1: 'ai_fsm',
              R2: 'ai_fsm',
            };

      this.launchMatch({
        matchMode: this.quickState.matchMode,
        targetScore: this.quickState.targetScore,
        controllers,
        formationLeft: 'auto',
        presetHint: 'ai_duel_rl_vs_fsm',
      });
    });

    // Card 4: Toggle Custom 4-Seat Lobby
    this.elCardCustom?.addEventListener('click', () => {
      this.toggleCustomLobby();
    });

    this.elBtnStartCustom?.addEventListener('click', () => {
      const controllers = {
        L1: this.lobbySelects.L1?.value || 'human_p1',
        L2: this.lobbySelects.L2?.value || 'ai_utility',
        R1: this.lobbySelects.R1?.value || 'ai_utility',
        R2: this.lobbySelects.R2?.value || 'ai_fsm',
      };
      const formationLeft = this.elLobbyFormation?.value || 'auto';
      this.launchMatch({
        matchMode: this.quickState.matchMode,
        targetScore: this.quickState.targetScore,
        controllers,
        formationLeft,
        presetHint: 'custom',
      });
    });

    // Footer Sub-Modal Triggers
    const titles = {
      controls: '操作说明',
      skins: '角色皮肤',
      settings: '游戏设置',
      algo: '本地战绩',
      venues: '选择球馆',
    };

    for (const [key, btn] of Object.entries(this.footBtns)) {
      btn?.addEventListener('click', () => {
        if (this.activeSubModal === key) {
          this.closeSubModal();
        } else {
          this.openSubModal(key, titles[key]);
        }
      });
    }

    this.elBtnSubBack?.addEventListener('click', () => {
      this.closeSubModal();
    });

    // Settings Sub-Modal Controls
    const toggleSound = () => {
      const next = !this.store.getSettings().soundEnabled;
      this.store.updateSettings({ soundEnabled: next });
      this.sfx.setEnabled(next);
      this.syncSettingsUI();
      this.onSyncInGameSettings?.();
    };
    this.elMenuSound?.addEventListener('click', toggleSound);
    this.elToggleSound?.addEventListener('click', toggleSound);

    this.elVolSlider?.addEventListener('input', () => {
      const pct = Number(this.elVolSlider.value) || 0;
      const vol = Math.max(0, Math.min(1, pct / 100));
      this.store.updateSettings({ volume: vol });
      this.sfx.setVolume(vol);
      if (this.elVolLabel) this.elVolLabel.textContent = `${pct}%`;
    });

    this.elToggleOverlay?.addEventListener('click', () => {
      const next = !this.renderer.showAiOverlay;
      this.renderer.showAiOverlay = next;
      this.store.updateSettings({ aiOverlay: next });
      this.syncSettingsUI();
      this.onSyncInGameSettings?.();
    });

    const toggleFullscreen = () => this.toggleFullscreen();
    this.elMenuFullscreen?.addEventListener('click', toggleFullscreen);
    this.elToggleFullscreen?.addEventListener('click', toggleFullscreen);
    this.desktop?.addEventListener('message', ({ data }) => {
      if (data === 'fullscreen-on' || data === 'fullscreen-off') {
        this.desktopFullscreen = data === 'fullscreen-on';
        this.updateFullscreenButtonLabel();
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', () => {
        this.elDisplayStatus?.classList.add('hidden');
        this.updateFullscreenButtonLabel();
      });
    }

    // Two-step Reset Career Records button
    this.elBtnResetCareer?.addEventListener('click', () => {
      if (!this.resetConfirmArmed) {
        this.resetConfirmArmed = true;
        this.elBtnResetCareer.textContent = '再次点击，确认清空';
        clearTimeout(this.resetConfirmTimer);
        this.resetConfirmTimer = setTimeout(() => {
          this.resetConfirmArmed = false;
          if (this.elBtnResetCareer) {
            this.elBtnResetCareer.textContent = '重置本地战绩';
          }
        }, 3200);
        return;
      }
      clearTimeout(this.resetConfirmTimer);
      this.resetConfirmArmed = false;
      this.store.resetStats();
      this.elBtnResetCareer.textContent = '已重置';
      this.refreshCareerUI();
      setTimeout(() => {
        if (this.elBtnResetCareer) {
          this.elBtnResetCareer.textContent = '重置本地战绩';
        }
      }, 1200);
    });
  }

  selectVenue(key) {
    const venue = Object.hasOwn(VENUE_IMAGES, key) ? key : 'classic';
    this.renderer.setBackdrop(VENUE_IMAGES[venue]);
    if (this.store.getSettings().venue !== venue) this.store.updateSettings({ venue });
    if (this.elVenueSelect) this.elVenueSelect.value = venue;
    for (const [key, button] of Object.entries(this.venueButtons)) {
      button?.setAttribute('aria-pressed', String(key === venue));
    }
  }

  syncQuickPillsUI() {
    const isSingles = this.quickState.matchMode === 'singles';

    for (const pill of this.modePills) {
      const active = pill.dataset.qmode === this.quickState.matchMode;
      pill.classList.toggle('qpill-active', active);
      pill.setAttribute('aria-pressed', String(active));
    }
    for (const pill of this.scorePills) {
      const active = Number(pill.dataset.qscore) === this.quickState.targetScore;
      pill.classList.toggle('qpill-active', active);
      pill.setAttribute('aria-pressed', String(active));
    }
    for (const pill of this.diffPills) {
      const active = pill.dataset.qdiff === this.quickState.difficulty;
      pill.classList.toggle('qpill-active', active);
      pill.setAttribute('aria-pressed', String(active));
    }

    // Dynamically update Play Mode Card titles for 2v2 Doubles vs 1v1 Singles
    if (this.elCardSingleTitle && this.elCardSingleDesc) {
      this.elCardSingleTitle.textContent = isSingles
        ? '单人单打'
        : '单人双打';
      this.elCardSingleDesc.textContent = isSingles
        ? '独自挑战所选难度的电脑对手。'
        : '与电脑搭档组队，挑战所选对手。';
    }

    if (this.elCardCoopTitle && this.elCardCoopDesc) {
      this.elCardCoopTitle.textContent = isSingles
        ? '双人同屏对决'
        : '双人同屏合作';
      this.elCardCoopDesc.textContent = isSingles
        ? '两人共用键盘，进行单打'
        : '两人组队对战电脑';
    }

    for (const el of [
      this.lobbyWraps.L2,
      this.lobbyWraps.R2,
      this.lobbyWraps.formation,
    ]) {
      el?.classList.toggle('disabled-seat', isSingles);
    }
  }

  syncSettingsUI() {
    const s = this.store.getSettings();
    const soundOn = Boolean(s.soundEnabled);
    const volPct = Math.round((s.volume ?? 0.8) * 100);
    const overlayOn = Boolean(this.renderer.showAiOverlay);
    if (this.elApplyTraining) this.elApplyTraining.disabled = !this.hasActiveMatch;

    if (this.elToggleSound) {
      this.elToggleSound.textContent = `音效 · ${soundOn ? '开启' : '关闭'}`;
      this.elToggleSound.setAttribute('aria-pressed', String(soundOn));
      this.elToggleSound.classList.toggle('ui-btn-active', soundOn);
    }
    this.elMenuSound?.setAttribute('aria-pressed', String(soundOn));
    if (this.elMenuSoundLabel) this.elMenuSoundLabel.textContent = soundOn ? '音效开' : '音效关';
    if (this.elVolSlider) this.elVolSlider.value = String(volPct);
    if (this.elVolLabel) this.elVolLabel.textContent = `${volPct}%`;

    if (this.elToggleOverlay) {
      this.elToggleOverlay.textContent = `落点提示 · ${overlayOn ? '开启' : '关闭'}`;
      this.elToggleOverlay.setAttribute('aria-pressed', String(overlayOn));
      this.elToggleOverlay.classList.toggle('ui-btn-active', overlayOn);
    }
    this.updateFullscreenButtonLabel();
  }

  updateFullscreenButtonLabel() {
    const isFs = this.isFullscreen();
    if (this.elToggleFullscreen) {
      this.elToggleFullscreen.textContent = isFs ? '退出全屏' : '进入全屏';
      this.elToggleFullscreen.classList.toggle('ui-btn-active', isFs);
    }
    this.elMenuFullscreen?.setAttribute('aria-pressed', String(isFs));
    if (this.elMenuFullscreenLabel) this.elMenuFullscreenLabel.textContent = isFs ? '退出全屏' : '全屏';
  }

  isFullscreen() {
    return this.desktopFullscreen || Boolean(document.fullscreenElement);
  }

  toggleFullscreen() {
    return this.setFullscreen(!this.isFullscreen(), true);
  }

  async setFullscreen(enabled, showError = false) {
    this.elDisplayStatus?.classList.add('hidden');
    if (this.desktop) {
      this.desktop.postMessage(enabled ? 'enter-fullscreen' : 'exit-fullscreen');
      return;
    }
    try {
      if (enabled && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!enabled && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      if (showError && this.elDisplayStatus) {
        this.elDisplayStatus.textContent = '浏览器无法切换全屏，请使用浏览器的全屏功能。';
        this.elDisplayStatus.classList.remove('hidden');
      }
    }
  }

  toggleCustomLobby(forceState = null) {
    const next = forceState !== null ? forceState : !this.customLobbyOpen;
    this.customLobbyOpen = next;
    this.elCustomLobby?.classList.toggle('hidden', !next);
    this.elCardCustom?.setAttribute('aria-expanded', String(next));
    if (this.elCustomChevron) {
      this.elCustomChevron.textContent = next ? '▴' : '▾';
    }
  }

  openSubModal(key, headingText) {
    this.activeSubModal = key;
    this.elMainView?.classList.add('hidden');
    this.elSubContainer?.classList.remove('hidden');
    if (this.elSubHeading) this.elSubHeading.textContent = headingText;

    for (const [k, panel] of Object.entries(this.subPanels)) {
      panel?.classList.toggle('hidden', k !== key);
    }
    for (const [k, btn] of Object.entries(this.footBtns)) {
      btn?.classList.toggle('foot-active', k === key);
    }

    if (key === 'algo') this.refreshCareerUI();
    if (key === 'settings') this.syncSettingsUI();
    if (key === 'skins') this.syncSkinDropdowns();

    this.elBtnSubBack?.focus?.();
  }

  closeSubModal() {
    const prevKey = this.activeSubModal;
    this.activeSubModal = null;
    this.elSubContainer?.classList.add('hidden');
    this.elMainView?.classList.remove('hidden');
    for (const btn of Object.values(this.footBtns)) {
      btn?.classList.remove('foot-active');
    }
    if (prevKey && this.footBtns[prevKey]) {
      this.footBtns[prevKey].focus?.();
    }
  }

  refreshCareerUI() {
    const st = this.store.getStats();
    const winPct =
      st.matchesPlayed > 0
        ? Math.round((st.humanWins / st.matchesPlayed) * 100)
        : 0;

    if (this.elCareerPeak) this.elCareerPeak.textContent = `${st.peakSpeedKmh} 公里/时`;
    if (this.elCareerMatches) this.elCareerMatches.textContent = `${st.matchesPlayed} 场`;
    if (this.elCareerWins) this.elCareerWins.textContent = `${st.humanWins} 胜`;
    if (this.elCareerRally) this.elCareerRally.textContent = `${st.longestRally} 拍`;

    if (this.elCdMatches) this.elCdMatches.textContent = `${st.matchesPlayed} 场`;
    if (this.elCdWins) this.elCdWins.textContent = `${st.humanWins} 胜 (${winPct}%)`;
    if (this.elCdPeak) this.elCdPeak.textContent = `${st.peakSpeedKmh} 公里/时`;
    if (this.elCdRally) this.elCdRally.textContent = `${st.longestRally} 拍`;
    if (this.elCdShots) this.elCdShots.textContent = `${st.totalShots} 拍`;
    if (this.elCdSmashes) this.elCdSmashes.textContent = `${st.totalSmashes} 次`;
  }

  launchMatch(config) {
    this.hasActiveMatch = true;
    this.closeSubModal();
    this.closeMenu();
    this.enterMatchFullscreen();
    this.onStartConfiguredMatch?.(config);
  }

  resumeMatch() {
    this.closeMenu();
    this.enterMatchFullscreen();
    this.onResumeMatch?.();
  }

  async enterMatchFullscreen() {
    if (this.isFullscreen()) return;
    this.matchRequestedFullscreen = true;
    await this.setFullscreen(true);
    if (!this.desktop && this.isOpen && !this.matchRequestedFullscreen) {
      await this.setFullscreen(false);
    }
  }

  openMenu() {
    this.isOpen = true;
    if (this.matchRequestedFullscreen) {
      this.matchRequestedFullscreen = false;
      this.setFullscreen(false);
    }
    this.closeSubModal();
    this.refreshCareerUI();
    this.syncSettingsUI();
    this.syncSkinDropdowns();
    this.elDisplayStatus?.classList.add('hidden');
    this.elBtnResume?.classList.toggle('hidden', !this.hasActiveMatch);
    this.elOverlay?.classList.remove('menu-hidden');
    if (this.elGameShell) this.elGameShell.inert = true;
    (this.hasActiveMatch ? this.elBtnResume : this.elCardSingle)?.focus?.();
  }

  closeMenu() {
    this.isOpen = false;
    this.elOverlay?.classList.add('menu-hidden');
    if (this.elGameShell) this.elGameShell.inert = false;
    this.elCourt?.focus?.({ preventScroll: true });
  }

  /**
   * Handles Escape key presses cleanly across Sub-Modals -> Custom Lobby -> Main Menu -> In-Game.
   * Returns true if Escape was consumed by the Start Menu.
   */
  handleEscapeKey() {
    if (this.isOpen) {
      if (this.activeSubModal) {
        this.closeSubModal();
        return true;
      }
      if (this.customLobbyOpen) {
        this.toggleCustomLobby(false);
        this.elCardCustom?.focus?.();
        return true;
      }
      if (this.hasActiveMatch) {
        this.resumeMatch();
        return true;
      }
      return true;
    }
    return false;
  }
}


  // --- Module: src/main.js ---












/**
 * Keyboard Input Manager supporting P1 & P2 simultaneous controls,
 * plus Q (swap doubles active human), Tab (cycle doubles formation), ?/H (toggle keymap),
 * R (quick restart), and Escape (hierarchical menu / popover navigation).
 */
class InputController {
  constructor({
    isGameplayBlocked,
    onSwapLeftHuman,
    onCycleFormation,
    onQuickRestart,
    onToggleHelp,
    onEscapePressed,
  }) {
    this.keys = new Set();
    this.justPressed = new Set();

    window.addEventListener('keydown', (e) => {
      const code = e.code;

      if (code === 'Escape') {
        e.preventDefault();
        onEscapePressed?.();
        return;
      }

      // When Start Menu is open or focus is inside form controls, do not hijack gameplay keys
      if (isGameplayBlocked?.()) {
        return;
      }

      if (
        e.target &&
        (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT')
      ) {
        return;
      }

      if (
        [
          'Space',
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'Tab',
        ].includes(code)
      ) {
        e.preventDefault();
      }

      if (!this.keys.has(code)) {
        this.justPressed.add(code);
        if (code === 'KeyQ') onSwapLeftHuman?.();
        if (code === 'Tab') onCycleFormation?.();
        if (code === 'KeyR') onQuickRestart?.();
        if (code === 'KeyH' || (e.key === '?' && e.shiftKey)) onToggleHelp?.();
      }
      this.keys.add(code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.justPressed.clear();
    });
  }

  clearAll() {
    this.keys.clear();
    this.justPressed.clear();
  }

  consumeFrame() {
    this.justPressed.clear();
  }

  readP1Action() {
    let move = 0;
    if (this.keys.has('KeyA')) move -= 1;
    if (this.keys.has('KeyD')) move += 1;

    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const jump = this.justPressed.has('KeyW');

    let swing = null;
    if (this.justPressed.has('KeyL') || this.justPressed.has('Space')) {
      swing = SHOT_TYPES.SMASH;
    } else if (this.justPressed.has('KeyK')) {
      swing = SHOT_TYPES.DROP;
    } else if (this.justPressed.has('KeyJ')) {
      swing = this.keys.has('KeyS') ? SHOT_TYPES.DRIVE : SHOT_TYPES.CLEAR;
    }

    const aimBias = this.keys.has('KeyW')
      ? 0.65
      : this.keys.has('KeyS')
        ? -0.65
        : 0;

    return { move, sprint, jump, swing, aimBias };
  }

  readP2Action() {
    let move = 0;
    if (this.keys.has('ArrowLeft')) move -= 1;
    if (this.keys.has('ArrowRight')) move += 1;

    const sprint =
      this.keys.has('ControlRight') ||
      (this.keys.has('Slash') &&
        !this.keys.has('ShiftLeft') &&
        !this.keys.has('ShiftRight'));
    const jump = this.justPressed.has('ArrowUp');

    let swing = null;
    if (
      this.justPressed.has('KeyO') ||
      this.justPressed.has('Digit3') ||
      this.justPressed.has('Numpad3')
    ) {
      swing = SHOT_TYPES.SMASH;
    } else if (
      this.justPressed.has('KeyI') ||
      this.justPressed.has('Digit2') ||
      this.justPressed.has('Numpad2')
    ) {
      swing = SHOT_TYPES.DROP;
    } else if (
      this.justPressed.has('KeyU') ||
      this.justPressed.has('Digit1') ||
      this.justPressed.has('Numpad1')
    ) {
      swing = this.keys.has('ArrowDown') ? SHOT_TYPES.DRIVE : SHOT_TYPES.CLEAR;
    }

    const aimBias = this.keys.has('ArrowUp')
      ? 0.65
      : this.keys.has('ArrowDown')
        ? -0.65
        : 0;
    return { move, sprint, jump, swing, aimBias };
  }
}

function bootstrapGame() {
  const canvas = document.getElementById('court-canvas');
  if (!canvas) return;

  const store = new CareerStore();
  const savedSettings = store.getSettings();

  const policyBank = new NeuralPolicyBank();
  const sfx = new SoundEffects();
  sfx.setEnabled(savedSettings.soundEnabled);
  sfx.setVolume(savedSettings.volume);

  const renderer = new ArenaRenderer(canvas);
  renderer.showAiOverlay = Boolean(savedSettings.aiOverlay);

  // Boot into live muted 2v2 High-Tier AI Exhibition (Attract Mode) underneath Start Menu!
  let isAttractMode = true;
  sfx.setAttractMute(true);

  const match = createMatch({
    matchMode: 'doubles',
    headless: false,
    targetScore: 11,
    controllers: {
      L1: 'ai_rl_master',
      L2: 'ai_utility',
      R1: 'ai_rl_master',
      R2: 'ai_utility',
    },
  });

  let simSpeedMultiplier = 1;
  const speedChoices = [1, 2, 4];
  let startMenu = null;

  const applySkinsPatch = (skinPatch) => {
    match.seatSkins = { ...match.seatSkins, ...skinPatch };
    for (const p of match.players) {
      if (match.seatSkins[p.id]) {
        p.skinId = match.seatSkins[p.id];
      }
    }
  };

  const ui = new DashboardUI({
    match,
    policyBank,
    onMatchModeChange: (newMode, mappedControllers) => {
      isAttractMode = false;
      sfx.setAttractMute(false);
      store.updateSettings({ matchMode: newMode });
      resetMatch(match, {
        matchMode: newMode,
        controllers: mappedControllers || undefined,
        rebuildRoster: true,
      });
    },
    onApplyControllers: (newControllers) => {
      isAttractMode = false;
      sfx.setAttractMute(false);
      resetMatch(match, { controllers: newControllers });
    },
    onApplySkins: (skinPatch) => {
      applySkinsPatch(skinPatch);
      startMenu?.syncSkinDropdowns();
    },
    onToggleOverlay: () => {
      renderer.showAiOverlay = !renderer.showAiOverlay;
      store.updateSettings({ aiOverlay: renderer.showAiOverlay });
      startMenu?.syncSettingsUI();
      return renderer.showAiOverlay;
    },
    onCycleSpeed: () => {
      const idx =
        (speedChoices.indexOf(simSpeedMultiplier) + 1) % speedChoices.length;
      simSpeedMultiplier = speedChoices[idx];
      return simSpeedMultiplier;
    },
    onToggleSound: () => {
      sfx.setEnabled(!sfx.enabled);
      store.updateSettings({ soundEnabled: sfx.enabled });
      startMenu?.syncSettingsUI();
      return sfx.enabled;
    },
    onRestart: () => {
      resetMatch(match);
    },
    onFormationChange: (team, mode) => {
      match.teamFormationMode[team] = mode;
    },
    onTargetScoreChange: (newTarget) => {
      store.updateSettings({ targetScore: newTarget });
      resetMatch(match, { targetScore: newTarget });
    },
    onTrainStep: () => {
      return policyBank.runFastBrowserEvolutionBatch(40);
    },
    onDeployTrainedRl: () => {
      isAttractMode = false;
      sfx.setAttractMute(false);
      const updated = { ...match.seatControllers };
      for (const id of ['L1', 'L2', 'R1', 'R2']) {
        if (!String(updated[id]).startsWith('human')) {
          updated[id] = 'ai_rl_master';
        }
      }
      if (match.players.every((p) => p.controller.startsWith('human'))) {
        updated.R1 = 'ai_rl_master';
        updated.R2 = 'ai_rl_master';
      }
      resetMatch(match, { controllers: updated });
    },
  });

  // Sync topbar buttons with persisted settings on initial load
  ui.syncExternalSettings({
    soundEnabled: savedSettings.soundEnabled,
    overlayEnabled: savedSettings.aiOverlay,
  });

  startMenu = new StartMenuController({
    match,
    store,
    sfx,
    renderer,
    onStartConfiguredMatch: ({
      matchMode,
      targetScore,
      controllers,
      formationLeft,
      presetHint,
    }) => {
      isAttractMode = false;
      const curSettings = store.getSettings();
      sfx.setAttractMute(false);
      sfx.setEnabled(curSettings.soundEnabled);
      sfx.setVolume(curSettings.volume);

      match.teamFormationMode.left = formationLeft || 'auto';
      resetMatch(match, {
        matchMode,
        targetScore,
        controllers,
        rebuildRoster: true,
      });

      ui.syncExternalSettings({
        soundEnabled: curSettings.soundEnabled,
        overlayEnabled: renderer.showAiOverlay,
        presetHint,
        targetScore,
        formationLeft: match.teamFormationMode.left,
      });
      input.clearAll();
    },
    onResumeMatch: () => {
      sfx.setAttractMute(false);
      input.clearAll();
    },
    onSyncInGameSettings: () => {
      const s = store.getSettings();
      ui.syncExternalSettings({
        soundEnabled: s.soundEnabled,
        overlayEnabled: renderer.showAiOverlay,
      });
    },
    onApplySkins: (skinPatch) => {
      applySkinsPatch(skinPatch);
      ui.syncExternalSettings({});
    },
  });

  const input = new InputController({
    isGameplayBlocked: () => Boolean(startMenu?.isOpen),
    onSwapLeftHuman: () => {
      if (match.matchMode !== 'doubles') return;
      const l1 = match.playerMap.L1;
      const l2 = match.playerMap.L2;
      if (!l1 || !l2) return;
      if (l1.controller === 'human_p1' && !l2.controller.startsWith('human')) {
        const tmp = l2.controller;
        l2.controller = 'human_p1';
        l1.controller = tmp;
        match.seatControllers.L1 = l1.controller;
        match.seatControllers.L2 = l2.controller;
        ui.syncSeatDropdownsFromMatch();
        renderer.addFloatingText(l2.x, 2.2, '已切换主控: 蓝方二号', '#38bdf8');
      } else if (
        l2.controller === 'human_p1' &&
        !l1.controller.startsWith('human')
      ) {
        const tmp = l1.controller;
        l1.controller = 'human_p1';
        l2.controller = tmp;
        match.seatControllers.L1 = l1.controller;
        match.seatControllers.L2 = l2.controller;
        ui.syncSeatDropdownsFromMatch();
        renderer.addFloatingText(l1.x, 2.2, '已切换主控: 蓝方一号', '#38bdf8');
      }
    },
    onCycleFormation: () => {
      if (match.matchMode !== 'doubles') return;
      const modes = ['auto', 'attack_fb', 'defense_ss'];
      const names = {
        auto: '智能攻防轮转',
        attack_fb: '前封后攻阵型',
        defense_ss: '分区协防阵型',
      };
      const next =
        modes[(modes.indexOf(match.teamFormationMode.left) + 1) % modes.length];
      match.teamFormationMode.left = next;
      const el = document.getElementById('formation-left');
      if (el) el.value = next;
      renderer.addFloatingText(3.3, 2.6, `蓝方阵型: ${names[next]}`, '#34d399');
    },
    onQuickRestart: () => {
      if (match.phase === 'game_over') {
        resetMatch(match);
      }
    },
    onToggleHelp: () => {
      ui.toggleKeymapPopover();
    },
    onEscapePressed: () => {
      if (startMenu?.isOpen) {
        startMenu.handleEscapeKey();
        return;
      }
      if (ui.hasOpenInGamePopover()) {
        ui.toggleKeymapPopover(false);
        ui.setDrawerOpen('seat', false);
        ui.setDrawerOpen('skin', false);
        return;
      }
      startMenu?.openMenu();
    },
  });

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => {
      renderer.syncDpi();
      ui.drawRlChart();
    });
  }

  let lastTimestamp = performance.now();
  let accumulator = 0;

  let latestPrediction = predictShuttleTrajectory(
    match.shuttle,
    2.6,
    match.matchMode
  );
  let latestLeftCoord = computeTeamCoordination(match, 'left', latestPrediction);
  let latestRightCoord = computeTeamCoordination(
    match,
    'right',
    latestPrediction
  );
  let latestAiDecisions = {};
  function decideActionForPlayer(player, coord, pred, p1Act, p2Act) {
    if (player.controller === 'human_p1') return p1Act;
    if (player.controller === 'human_p2') return p2Act;
    if (player.controller === 'ai_fsm') {
      return decideFsmAction(player, match, coord, pred);
    }
    if (player.controller === 'ai_utility') {
      return decideUtilityAction(player, match, coord, pred);
    }
    return policyBank.decideAction(player, match, coord, pred);
  }

  function frameLoop(now) {
    const rawDt = Math.min(0.05, Math.max(0, (now - lastTimestamp) / 1000));
    lastTimestamp = now;

    // Pause simulation when Start Menu is opened mid-game, EXCEPT during initial Attract Mode exhibition!
    const simulationPaused = Boolean(startMenu?.isOpen) && !isAttractMode;
    if (!simulationPaused) {
      accumulator += rawDt * (isAttractMode ? 1 : simSpeedMultiplier);
    }

    const p1Act = input.readP1Action();
    const p2Act = input.readP2Action();
    let consumedHumanTriggers = false;

    const maxSubsteps = 12;
    let substeps = 0;

    while (
      !simulationPaused &&
      accumulator >= PHYSICS.FIXED_DT &&
      substeps < maxSubsteps
    ) {
      latestPrediction = predictShuttleTrajectory(
        match.shuttle,
        2.6,
        match.matchMode
      );
      latestLeftCoord = computeTeamCoordination(match, 'left', latestPrediction);
      latestRightCoord = computeTeamCoordination(
        match,
        'right',
        latestPrediction
      );

      const effP1 = consumedHumanTriggers
        ? { ...p1Act, jump: false, swing: null }
        : p1Act;
      const effP2 = consumedHumanTriggers
        ? { ...p2Act, jump: false, swing: null }
        : p2Act;
      consumedHumanTriggers = true;

      const actions = {};
      latestAiDecisions = {};

      for (const p of match.players) {
        const coord = p.team === 'left' ? latestLeftCoord : latestRightCoord;
        const act = decideActionForPlayer(p, coord, latestPrediction, effP1, effP2);
        actions[p.id] = act;
        if (!p.controller.startsWith('human')) {
          latestAiDecisions[p.id] = act;
        }
      }

      const events = stepMatch(match, actions, PHYSICS.FIXED_DT);
      for (const ev of events) {
        renderer.triggerImpactVfx(ev, match.playerMap);
        if (ev.type === 'hit' || ev.type === 'serve') {
          sfx.playHit(ev.shotType, ev.isJumpSmash);
          if (!isAttractMode) {
            store.recordLiveTelemetry(match);
          }
        } else if (ev.type === 'whiff') {
          sfx.playWhiff();
        } else if (ev.type === 'net') {
          sfx.playNetCord();
        } else if (ev.type === 'point') {
          sfx.playPoint(ev.winnerTeam === 'left');
          if (!isAttractMode) {
            store.recordLiveTelemetry(match);
          }
        } else if (ev.type === 'game_over') {
          if (isAttractMode) {
            // Seamlessly loop background exhibition match while user browses Start Menu
            resetMatch(match);
          } else {
            store.recordMatchFinished(match);
          }
        }
      }

      renderer.stepVfx(PHYSICS.FIXED_DT);
      accumulator -= PHYSICS.FIXED_DT;
      substeps++;
    }

    if (consumedHumanTriggers || simulationPaused) input.consumeFrame();
    renderer.render(
      match,
      latestPrediction,
      latestLeftCoord,
      latestRightCoord,
      latestAiDecisions
    );
    ui.update(Boolean(startMenu?.isOpen) || isAttractMode);

    requestAnimationFrame(frameLoop);
  }

  requestAnimationFrame(frameLoop);
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapGame);
  } else {
    bootstrapGame();
  }
}


})();
