// AI Assignment Coordinator
// Connects AIJobsManager (targets) with AIGroupManager (groups) for coordinated attacks
// Includes Rally & Muster system to prevent groups from being picked off one-by-one

// ============================================================================
// Helper Functions
// ============================================================================

// True if a point is inside a wall or water
function isBlockedPoint(x, y) {
    if (typeof TerrainManager === 'undefined') return false;
    const terrain = TerrainManager.getTerrainType(x, y);
    return terrain === 'wall' || terrain === 'water';
}

// True if the straight line between two points crosses no wall or water
function isStraightLineClear(x1, y1, x2, y2) {
    const samples = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 10);
    for (let i = 1; i <= samples; i++) {
        const t = i / samples;
        if (isBlockedPoint(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return false;
    }
    return true;
}

// Random spot around a destination that is not in a wall or water. With an inner
// radius the spot lies in a ring and has a clear line to the centre; null if
// no such spot is found.
function pickScatterSpot(x, y, scatterRadius, innerRadius = 0) {
    for (let attempt = 0; attempt < 10; attempt++) {
        const angle = Math.random() * Math.PI * 2;
        const distance = innerRadius + Math.random() * (scatterRadius - innerRadius);
        const spotX = x + Math.cos(angle) * distance;
        const spotY = y + Math.sin(angle) * distance;
        if (isBlockedPoint(spotX, spotY)) continue;
        if (innerRadius > 0 && !isStraightLineClear(spotX, spotY, x, y)) continue;
        return { x: spotX, y: spotY };
    }
    return innerRadius > 0 ? null : { x, y };
}

// A unit or cannon is on a macro order while it still heads for the spot it was given
function isOnMacroOrder(mover) {
    return !!mover.macroOrder &&
        mover.targetX === mover.macroOrder.x &&
        mover.targetY === mover.macroOrder.y;
}

// Direction of the route a unit or cannon on a macro order should follow, or null to
// move as usual. A direct route is dropped once the straight line is clear of wall
// and water; a careful one only near the target or near the middle of the formation
// it leads to.
function followRoute(mover) {
    const order = mover.macroOrder;
    if (!order || !order.followRoute || !mover.flowField || !isOnMacroOrder(mover)) return null;
    let direction = mover.flowField.getDirection(mover.x, mover.y);
    if (!direction) return null;
    // A careful route leads to the middle of a formation. A man whose own place is far
    // from the middle must leave it before he gets there, or the route keeps pulling
    // him back and the men pile up in the middle.
    const goal = order.goal;
    const nearTarget = Math.hypot(mover.targetX - mover.x, mover.targetY - mover.y) <= TACTICS.routeArriveDistance;
    const nearGoal = !!goal && Math.hypot(goal.x - mover.x, goal.y - mover.y) <=
        TACTICS.routeArriveDistance + Math.hypot(mover.targetX - goal.x, mover.targetY - goal.y);
    if ((!order.careful || nearTarget || nearGoal) &&
        isStraightLineClear(mover.x, mover.y, mover.targetX, mover.targetY)) {
        order.followRoute = false;
        return null;
    }
    // Every man of an order shares one route, which ends at one point, so in open country
    // they would funnel together on the way. With nothing between a man and his own place,
    // he walks the route shifted by his offset from that point: side by side with the rest.
    if (goal && isStraightLineClear(mover.x, mover.y, mover.targetX, mover.targetY)) {
        const own = mover.flowField.getDirection(
            mover.x - (mover.targetX - goal.x), mover.y - (mover.targetY - goal.y));
        if (own) direction = own;
    }
    return direction;
}

// Men sent to one spot spread over a disc that grows with their number, so that they
// stand about a pace apart instead of on top of each other
function rallyScatter(menCount) {
    return Math.min(130, Math.max(40, 8.5 * Math.sqrt(menCount)));
}

// No wall between the gun and its target, and (except for a mortar) no ally in the way
function hasClearShot(cannon, target) {
    if (!threatMap.noWallBetween(cannon.x, cannon.y, target.x, target.y)) return false;
    if (cannon.type === 'mortar') return true;

    const dx = target.x - cannon.x;
    const dy = target.y - cannon.y;
    const lengthSquared = dx * dx + dy * dy;
    return !entityManager.entities.some(e => {
        if (e.faction !== cannon.faction || e.isDying || e.health <= 0 || e.assignedCannonId === cannon.id) return false;
        const t = ((e.x - cannon.x) * dx + (e.y - cannon.y) * dy) / lengthSquared;
        return t > 0 && t < 1 && Math.hypot(cannon.x + dx * t - e.x, cannon.y + dy * t - e.y) <= e.radius + 2;
    });
}

// Should this gun stay where it is and fire? It stops early for a clear shot within
// 85% of its range, or for any clear shot in range when it has just been hit, and
// stays while that target remains in range.
function gunShouldStop(cannon) {
    const now = gameClock.time;
    if (cannon.seenHealth !== undefined && cannon.health < cannon.seenHealth) cannon.lastHitTime = now;
    cannon.seenHealth = cannon.health;

    const target = cannon.lockedTarget;
    const distance = target ? Math.hypot(target.x - cannon.x, target.y - cannon.y) : Infinity;
    if (!target || target.isDying || target.health <= 0 || distance > cannon.weaponRange ||
        !hasClearShot(cannon, target)) {
        cannon.gunHold = false;
        return false;
    }
    if (distance <= cannon.weaponRange * TACTICS.gunRangeShare ||
        now - cannon.lastHitTime < TACTICS.gunHitMemory) {
        cannon.gunHold = true;
    }
    return !!cannon.gunHold;
}

// Send one unit or cannon towards a destination, unless it is already on its way or there.
// options.route: a careful route to follow to the destination
// options.exact: go to exactly (x, y) instead of a spot scattered around it
function orderMover(mover, x, y, scatterRadius, innerRadius = 0, options = {}) {
    const order = mover.macroOrder;
    const sameSpot = options.exact ? 1 : 50;
    const arrived = options.exact ? TACTICS.placeArrived : scatterRadius + 10;
    if (order && Math.hypot(order.destX - x, order.destY - y) <= sameSpot) {
        if (mover.isMoving && isOnMacroOrder(mover)) {
            if (options.route && order.careful && mover.flowField !== options.route) {
                mover.setFlowField(options.route);  // A newer field is ready
                return;
            }
            if (!options.route || order.careful) return;
        }
        if (Math.hypot(mover.x - x, mover.y - y) <= arrived) return;
    } else if (options.exact && Math.hypot(mover.x - x, mover.y - y) <= arrived) {
        return;
    }

    const spot = options.exact ? { x, y } : pickScatterSpot(x, y, scatterRadius, innerRadius);
    if (!spot) return;
    mover.moveTo(spot.x, spot.y);
    mover.macroOrder = { x: spot.x, y: spot.y, destX: x, destY: y,
        followRoute: true, careful: !!options.route, goal: options.goal || { x, y } };

    // After moveTo: a careful route, or a direct one if something is in the way
    mover.setFlowField(options.route ||
        (isStraightLineClear(mover.x, mover.y, spot.x, spot.y) ? null : aiAssignmentCoordinator.getRoute(
            options.goal ? options.goal.x : x, options.goal ? options.goal.y : y)));
}

// Move all entities in a group to target position WITH SCATTER
// Skips crew members (they follow their cannon automatically)
// Moves any red cannons whose crew belong to this group
function issueGroupMovement(groupId, x, y, entityManager, scatterRadius = 50, careful = false, moveCannons = true) {
    const group = entityManager.groups.find(g => g.id === groupId);
    if (!group) return;

    // A careful order waits until its route is built (and isn't remembered until then)
    let options = {};
    if (careful) {
        const route = aiAssignmentCoordinator.getCarefulRoute(x, y);
        if (route === undefined) return;
        if (route) options = { route };
    }

    // The same order is not repeated for 2 seconds
    const now = gameClock.time;
    const orders = aiAssignmentCoordinator.groupOrders;
    const last = orders.get(groupId);
    if (last && Math.hypot(last.x - x, last.y - y) <= 50 && now - last.time < 2) return;
    orders.set(groupId, { x, y, time: now });

    const movedCannonIds = new Set();
    const orderCannon = cannonId => {
        movedCannonIds.add(cannonId);
        const cannon = cannonManager.cannons.find(c => c.id === cannonId);
        if (moveCannons && cannon && !cannon.isDying && cannon.health > 0 && !gunShouldStop(cannon)) {
            orderMover(cannon, x, y, scatterRadius, 0, options);
        }
    };

    for (const entity of group.getEntities(entityManager)) {
        if (!entity.isDying && entity.health > 0) {
            // Skip crew members - they follow their cannon automatically
            if (entity.isCrewMember) {
                // Move the cannon instead (once per cannon)
                if (entity.assignedCannonId != null && !movedCannonIds.has(entity.assignedCannonId)) {
                    orderCannon(entity.assignedCannonId);
                }
                continue;
            }

            if (entity.isPanicking || entity.isRetreating || entity.isHealthRetreat ||
                entity.isOnCaptureDuty()) continue;

            orderMover(entity, x, y, scatterRadius, 0, options);
        }
    }

    // Also move red cannons linked to this group (cannon crew groups)
    if (group.isCannonCrewGroup && group.linkedCannonId != null && !movedCannonIds.has(group.linkedCannonId)) {
        orderCannon(group.linkedCannonId);
    }
}

// End a group's macro order. With onlyEngaged, only armed units with a living
// enemy in their sights are released (their auto-engage then takes over);
// cannons are released only together with the whole group.
function releaseGroupOrder(groupId, entityManager, onlyEngaged = false) {
    const group = entityManager.groups.find(g => g.id === groupId);
    if (!group) return;

    const release = mover => {
        mover.targetX = null;
        mover.targetY = null;
        mover.finalTargetX = null;
        mover.finalTargetY = null;
        mover.isMoving = false;
        mover.velocity = { x: 0, y: 0 };
        mover.flowField = null;
        mover.macroOrder = null;
        if ('desiredHeading' in mover) mover.desiredHeading = null;
    };
    const cannonIds = new Set();

    for (const entity of group.getEntities(entityManager)) {
        if (entity.isDying || entity.health <= 0) continue;
        if (entity.isCrewMember) {
            if (entity.assignedCannonId != null) cannonIds.add(entity.assignedCannonId);
            continue;
        }
        if (!isOnMacroOrder(entity)) continue;
        if (entity.isOnCaptureDuty() || entity.isPanicking ||
            entity.aiControlled || entity.rubberBandActive) continue;
        if (onlyEngaged) {
            const enemy = entity.lockedTarget;
            if (entity.weaponRange <= 20 || !enemy || enemy.faction !== 'blue' || enemy.isDying) continue;
        }
        release(entity);
    }

    if (onlyEngaged) return;
    if (group.isCannonCrewGroup && group.linkedCannonId != null) cannonIds.add(group.linkedCannonId);
    for (const cannonId of cannonIds) {
        const cannon = cannonManager.cannons.find(c => c.id === cannonId);
        if (cannon && isOnMacroOrder(cannon)) release(cannon);
    }
}

// NOTE: We no longer forcibly stop entities - this was causing the freezing bug.
// Instead, we just stop issuing movement commands (via inFight flag) and let
// the micro behavior naturally take over as entities engage enemies.

// Calculate distance between two points
function coordinatorCalculateDistance(x1, y1, x2, y2) {
    return Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
}

// Calculate group strength (health plus damage, weighted by range)
function calculateGroupStrength(groupStats) {
    return groupStats.combatStrength;
}

// Check line of sight between two points (blocked by walls only)
function hasLineOfSightBetweenPoints(x1, y1, x2, y2) {
    if (typeof TerrainManager === 'undefined') return true;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const distance = Math.sqrt(dx * dx + dy * dy);

    if (distance < 1) return true;

    const samples = Math.ceil(distance / 10); // Check every 10px

    for (let i = 1; i <= samples; i++) {
        const t = i / samples;
        const checkX = x1 + dx * t;
        const checkY = y1 + dy * t;

        const terrainType = TerrainManager.getTerrainType(checkX, checkY);

        if (terrainType === 'wall') {
            return false; // Blocked by wall
        }
    }

    return true; // Clear line of sight
}

// ============================================================================
// JobAssignment Class - Tracks assignment by the job's lasting ID
// ============================================================================

class JobAssignment {
    constructor(job) {
        this.job = job;
        this.jobId = job.id;
        this.targetGridX = job.centerTile.gridX;  // Job center tile X
        this.targetGridY = job.centerTile.gridY;  // Job center tile Y
        this.assignedGroupIds = [];
        this.rallyPoint = null;              // {x, y, gridX, gridY}
        this.rallyAim = null;                // Aim point the rally point was chosen for
        this.status = 'collecting';          // collecting -> mustered -> approaching -> executing
                                             // or 'shaping' (a manoeuvre before executing),
                                             // 'defending' (defence jobs), 'falling back'
        this.contactSince = null;            // Start of the current contact
        this.fallBackCheckAt = 0;
        this.defence = null;                 // Line in front of the flag
        this.approach = null;                // Spots, places and timing of an attack in line
        this.manoeuvre = null;               // The play under way: roles, target, timing
        this.shapeCount = 0;                 // Plays started for this job
        this.playTried = false;
        this.pressed = false;                // Losing the fight around the contact point
        this.lastStrikeAt = -Infinity;
        this.flankRoles = null;              // Group ids that flank, chosen once per job
        this.flankRechosen = false;

        this.groupsAtRally = new Set();
        this.musterStartTime = null;
        this.musterTimeout = 90.0;           // Max wait seconds

        this.requiredStrength = 0;
        this.arrivedStrength = 0;

        // Track which groups are in combat (inFight)
        this.groupsInFight = new Set();
    }

    // The job this assignment works on. A job merged into another one is no
    // longer listed, but stays valid until its area is cleared.
    getCurrentJob() {
        return aiJobsManager.jobs.find(job => job.id === this.jobId) || this.job;
    }
}

// ============================================================================
// AIAssignmentCoordinator Class - Main coordinator
// ============================================================================

class AIAssignmentCoordinator {
    constructor() {
        this.jobAssignments = new Map();  // job id -> JobAssignment
        this.updateTimer = 0;
        this.updateInterval = 5.0;
        this.groupOrders = new Map();     // group id -> last macro order
        this.groupCooldowns = new Map();  // group id -> time it becomes available again
        this.jobEndCooldown = 8.0;        // seconds

        // Gathering around an objective after red takes it
        this.gatherings = new Map();      // group id -> gathering record
        this.gatherMinRadius = 60;        // px
        this.gatherMaxRadius = 120;       // px
        this.gatherTolerance = 15;        // px allowed beyond the radius
        this.gatherShare = 0.7;           // share of members that must be there
        this.gatherHoldTime = 5.0;        // seconds together before leaving
        this.gatherTimeout = 45.0;        // longest gathering, seconds
        this.gatherMaxDistance = 700;     // px, groups farther away don't gather
        this.gatherOrderGap = 2.0;        // seconds between orders
        this.routes = new Map();          // flow fields for the AI, least recently used first
        this.maxRoutes = 8;
        this.carefulRoutes = new Map();   // fields that avoid blue, least recently used first
        this.carefulBuild = null;         // the one careful field being built
        this.holdingGroups = new Set();   // groups that march on without breaking off
        this.contactUntil = new Map();    // group id -> time its contact ends
        this.contactCheckedAt = new Map();
        this.splits = new Map();          // split-off flank group id -> the group it left
        this.fallBacks = [];              // places a force fell back from: {x, y, until}
        this.lastFallBack = new Map();    // group id -> time it last fell back
        this.raidJobId = null;            // job of the one raid under way
        this.enabled = false;             // Toggle via god menu
        this.debugEnabled = false;

    }

    // Red has taken an objective: every group that took part will gather around it
    onObjectiveCaptured(objective) {
        const living = group => group.getEntities(entityManager)
            .filter(e => !e.isDying && e.health > 0);

        const participants = entityManager.groups.filter(group => {
            if (group.isCannonCrewGroup) return false;
            const members = living(group);
            if (members.length === 0 || members[0].faction !== 'red') return false;

            return members.some(e => e.getCaptureCallId() === objective.id ||
                    Math.hypot(e.x - objective.x, e.y - objective.y) <= objective.capture_radius) ||
                (this.enabled && this.isAssignedToObjective(group.id, objective));
        });

        const total = participants.reduce((sum, group) => sum + living(group).length, 0);
        const radius = Math.max(this.gatherMinRadius,
            Math.min(this.gatherMaxRadius, 10 * Math.sqrt(total)));

        for (const group of participants) {
            this.gatherings.set(group.id, {
                objective,
                x: objective.x,           // Position now: a captured cannon may drive off
                y: objective.y,
                radius,
                state: 'waiting',
                timeGathering: 0,
                timeTogether: 0,
                timeSinceOrder: 0
            });
        }
    }

    // A group with a gathering takes no new job, unless it is stuck waiting while
    // it sees enemies it can't reach
    isHeldByGathering(groupId, entityManager) {
        const record = this.gatherings.get(groupId);
        if (!record) return false;
        if (record.state !== 'waiting') return true;

        const group = entityManager.groups.find(g => g.id === groupId);
        const onDuty = !!group && group.getEntities(entityManager).some(e => e.isOnCaptureDuty());
        return onDuty || !this.checkGroupInFight(groupId, entityManager);
    }

    // A group given a job while its gathering is pending gathers after that job
    gatherAfterJob(groupId) {
        const record = this.gatherings.get(groupId);
        if (record) record.afterJob = true;
    }

    // True if the group is assigned to any job
    isAssigned(groupId) {
        return [...this.jobAssignments.values()].some(a => a.assignedGroupIds.includes(groupId));
    }

    // True while a group is walking to, or waiting at, its gathering
    isGathering(groupId) {
        return this.gatherings.get(groupId)?.state === 'gathering';
    }

    // Close groups up around the objective they took
    updateGatherings(deltaTime, entityManager) {
        for (const [groupId, record] of this.gatherings) {
            const group = entityManager.groups.find(g => g.id === groupId);
            const living = group
                ? group.getEntities(entityManager).filter(e => !e.isDying && e.health > 0)
                : [];
            const objective = record.objective;

            if (living.length === 0 || objective.faction !== 'red' ||
                !captureObjectiveManager.objectives.includes(objective)) {
                this.gatherings.delete(groupId);
                continue;
            }

            // Wait for the job around this objective, or one taken on since the capture
            if (this.enabled && (this.isAssignedToObjective(groupId, objective) ||
                    (record.afterJob && this.isAssigned(groupId)))) {
                record.state = 'waiting';
                continue;
            }

            // Fighting (and capture duty) comes first
            if (this.checkGroupInFight(groupId, entityManager)) {
                if (record.state === 'gathering') {
                    const onDuty = living.some(e => e.isOnCaptureDuty());
                    releaseGroupOrder(groupId, entityManager, !onDuty);
                    record.timeTogether = 0;
                }
                record.state = 'waiting';
                continue;
            }

            const members = living.filter(e => !e.isCrewMember && !e.isPanicking &&
                !e.isRetreating && !e.isHealthRetreat);
            if (members.length === 0) {
                record.state = 'waiting';
                continue;
            }

            if (record.state === 'waiting') {
                const avgX = members.reduce((sum, e) => sum + e.x, 0) / members.length;
                const avgY = members.reduce((sum, e) => sum + e.y, 0) / members.length;
                if (Math.hypot(avgX - record.x, avgY - record.y) > this.gatherMaxDistance) {
                    this.gatherings.delete(groupId);
                    continue;
                }
                record.state = 'gathering';
                record.timeSinceOrder = this.gatherOrderGap;  // Order straight away
            }

            record.timeGathering += deltaTime;
            record.timeSinceOrder += deltaTime;

            const isThere = e => Math.hypot(e.x - record.x, e.y - record.y) <=
                record.radius + this.gatherTolerance;

            if (record.timeSinceOrder >= this.gatherOrderGap) {
                record.timeSinceOrder = 0;
                this.orderGathering(record, members.filter(e => !isThere(e)));
            }

            const there = members.filter(isThere).length;
            record.timeTogether = there >= members.length * this.gatherShare
                ? record.timeTogether + deltaTime
                : 0;

            if (record.timeTogether >= this.gatherHoldTime ||
                record.timeGathering >= this.gatherTimeout) {
                releaseGroupOrder(groupId, entityManager);
                this.groupOrders.delete(groupId);
                this.gatherings.delete(groupId);
            }
        }
    }

    // Send units into a ring around the gather point, clear of the icon or cannon
    orderGathering(record, units) {
        const objective = record.objective;
        const cannon = objective.linkedObject?.crewIds !== undefined ? objective.linkedObject : null;
        const route = units.length > 0 ? this.getRoute(record.x, record.y) : null;

        for (const unit of units) {
            // Leave a unit with other orders (for example a move order given by hand)
            if (unit.targetX !== null && !isOnMacroOrder(unit) && !unit.rubberBandActive) continue;
            if (route && !Number.isFinite(route.getCost(unit.x, unit.y))) continue;

            const inner = cannon
                ? Math.max(objective.capture_radius, cannon.expandedCollisionRadius) + unit.radius
                : objective.collisionRadius + unit.radius + objective.standingIconMargin;

            orderMover(unit, record.x, record.y, record.radius, Math.min(inner, record.radius));
        }
    }

    // True if the group's job area contains the objective
    isAssignedToObjective(groupId, objective) {
        for (const assignment of this.jobAssignments.values()) {
            if (!assignment.assignedGroupIds.includes(groupId)) continue;
            if (assignment.getCurrentJob().tiles.some(t => t.containsPoint(objective.x, objective.y))) {
                return true;
            }
        }
        return false;
    }

    // Flow field leading to a spot, or null when no map is loaded
    getRoute(x, y) {
        if (typeof terrainImageData === 'undefined' || !terrainImageData) return null;

        const goalX = Math.max(0, Math.min(MAP_WIDTH - 1, x));
        const goalY = Math.max(0, Math.min(MAP_HEIGHT - 1, y));
        const key = `${Math.floor(goalX / 50)}_${Math.floor(goalY / 50)}`;
        const isCurrent = field => field && field.walkableCells ===
            getWalkableCells(field.cols, field.rows, MAP_WIDTH, MAP_HEIGHT, field.cellSize);

        // Reuse the player's field for the same spot, without adding to that store
        const playerField = entityManager.flowFieldCache.get(key);
        if (isCurrent(playerField)) return playerField;

        let field = this.routes.get(key);
        if (!isCurrent(field)) field = new FlowField(goalX, goalY, MAP_WIDTH, MAP_HEIGHT);

        this.routes.delete(key);
        this.routes.set(key, field);
        if (this.routes.size > this.maxRoutes) {
            this.routes.delete(this.routes.keys().next().value);
        }
        return field;
    }

    // A route that avoids blue: the field, null when a direct order will do (no blue
    // to avoid), or undefined while the first field is still being built
    getCarefulRoute(x, y) {
        if (threatMap.empty) return null;

        const goalX = Math.max(0, Math.min(MAP_WIDTH - 1, x));
        const goalY = Math.max(0, Math.min(MAP_HEIGHT - 1, y));
        const key = `${Math.floor(goalX / 50)}_${Math.floor(goalY / 50)}`;
        const now = gameClock.time;

        let entry = this.carefulRoutes.get(key);
        if (entry && entry.field.walkableCells !== getWalkableCells(
                entry.field.cols, entry.field.rows, MAP_WIDTH, MAP_HEIGHT, entry.field.cellSize)) {
            this.carefulRoutes.delete(key);   // The map changed
            entry = null;
        }

        const outdated = !entry || (entry.version !== threatMap.version &&
            now - entry.builtAt > TACTICS.carefulRouteMaxAge);
        if (outdated && !this.carefulBuild) {
            this.carefulBuild = {
                key,
                version: threatMap.version,
                field: new FlowField(goalX, goalY, MAP_WIDTH, MAP_HEIGHT, 10,
                    { stepCost: threatMap.costFunction(), sliced: true })
            };
        }

        if (!entry) return undefined;
        this.carefulRoutes.delete(key);
        this.carefulRoutes.set(key, entry);
        return entry.field;
    }

    // One slice of the careful field being built
    buildCarefulRoute() {
        const build = this.carefulBuild;
        if (!build || !build.field.process(TACTICS.routeCellsPerFrame).done) return;

        this.carefulBuild = null;
        this.carefulRoutes.delete(build.key);
        this.carefulRoutes.set(build.key,
            { field: build.field, version: build.version, builtAt: gameClock.time });
        if (this.carefulRoutes.size > TACTICS.carefulRouteStore) {
            this.carefulRoutes.delete(this.carefulRoutes.keys().next().value);
        }
    }

    // True while any living member of the group is hit, close to blue, aimed at or
    // on capture duty, and for a few seconds after
    isGroupInContact(groupId, entityManager) {
        const group = entityManager.groups.find(g => g.id === groupId);
        if (!group || !group.getEntities(entityManager).some(e => !e.isDying && e.health > 0)) return false;
        const now = gameClock.time;
        const checked = this.contactCheckedAt.get(groupId);
        if (checked === undefined || now - checked >= TACTICS.contactCheckInterval) {
            this.contactCheckedAt.set(groupId, now);
            if (this.hasContactReason(groupId, entityManager)) {
                this.contactUntil.set(groupId, now + TACTICS.contactHold);
            }
        }
        return this.contactUntil.get(groupId) > now;
    }

    hasContactReason(groupId, entityManager) {
        const group = entityManager.groups.find(g => g.id === groupId);
        if (!group) return false;
        const members = group.getEntities(entityManager).filter(e => !e.isDying && e.health > 0);

        if (members.some(e => e.isOnCaptureDuty() ||
                (e.lastHitAt !== undefined && e.clock - e.lastHitAt < TACTICS.contactHitMemory))) {
            return true;
        }

        // A gun and its crew stand close to blue on purpose: only being hit or capture
        // duty (above) counts for them
        const fighters = members.filter(e => !e.isCrewMember);
        const memberIds = new Set(fighters.map(e => e.id));
        for (const blue of entityManager.entities) {
            if (blue.isDying || blue.faction !== 'blue') continue;
            const target = blue.lockedTarget;
            if (target && memberIds.has(target.id) &&
                Math.hypot(target.x - blue.x, target.y - blue.y) <= blue.weaponRange) {
                return true;
            }
            if (fighters.some(e => Math.hypot(blue.x - e.x, blue.y - e.y) <= e.weaponRange * TACTICS.contactRangeFactor &&
                    e.hasLineOfSightToPosition(blue.x, blue.y))) {
                return true;
            }
        }
        return false;
    }

    // Groups marching into place that nothing has found yet
    updateHoldingGroups(entityManager) {
        this.holdingGroups.clear();
        for (const assignment of this.jobAssignments.values()) {
            const status = assignment.status;
            if (status !== 'collecting' && status !== 'approaching' &&
                status !== 'defending' && status !== 'falling back' &&
                status !== 'shaping' && status !== 'executing') continue;
            for (const groupId of assignment.assignedGroupIds) {
                if (this.keepsOrders(assignment, groupId) || (status !== 'executing' &&
                        !assignment.groupsInFight.has(groupId) &&
                        !this.isGroupInContact(groupId, entityManager))) {
                    this.holdingGroups.add(groupId);
                }
            }
        }
    }

    // True while a group is moving up to its forming-up spot
    isApproaching(groupId) {
        for (const assignment of this.jobAssignments.values()) {
            if ((assignment.status === 'approaching' || assignment.status === 'falling back' ||
                    assignment.status === 'shaping') &&
                assignment.assignedGroupIds.includes(groupId)) return true;
        }
        return false;
    }

    // True while a group keeps its places in an attack line
    isInLine(groupId) {
        for (const assignment of this.jobAssignments.values()) {
            const plan = assignment.approach && assignment.approach.plans.get(groupId);
            if (plan && assignment.assignedGroupIds.includes(groupId)) {
                return assignment.status === 'executing' && !plan.broken && !plan.done;
            }
        }
        return false;
    }

    // Stop red cannons on the march as soon as they have something to shoot at
    haltCannonsWithTargets(entityManager) {
        for (const cannon of cannonManager.cannons) {
            if (cannon.faction !== 'red' || cannon.isDying || !gunShouldStop(cannon) || !isOnMacroOrder(cannon)) continue;
            cannon.targetX = null;
            cannon.targetY = null;
            cannon.finalTargetX = null;
            cannon.finalTargetY = null;
            cannon.isMoving = false;
            cannon.velocity = { x: 0, y: 0 };
            cannon.flowField = null;
            cannon.macroOrder = null;
        }
    }

    // ========================================================================
    // Forming up and attacking in line
    // ========================================================================

    enemyPoint(job) {
        return aiJobsManager.findEnemyPoint(job, entityManager.entities, cannonManager.cannons);
    }

    // Men of a group who can take a place in a line
    lineMembers(groupId) {
        const group = entityManager.groups.find(g => g.id === groupId);
        return group ? group.getEntities(entityManager).filter(e => !e.isDying && e.health > 0 &&
            !e.isCrewMember && !e.isPanicking) : [];
    }

    groupCannons(groupId) {
        const group = entityManager.groups.find(g => g.id === groupId);
        if (!group) return [];
        const ids = new Set();
        if (group.isCannonCrewGroup && group.linkedCannonId != null) ids.add(group.linkedCannonId);
        for (const e of group.getEntities(entityManager)) {
            if (e.isCrewMember && e.assignedCannonId != null && !e.isDying) ids.add(e.assignedCannonId);
        }
        return cannonManager.cannons.filter(c => ids.has(c.id) && !c.isDying && c.health > 0);
    }

    // ========================================================================
    // Flanking: who goes round, and splitting and merging groups
    // ========================================================================

    refreshStats(group) {
        aiGroupManager.registerGroup(group);
        aiGroupManager.updateGroupStats(group, entityManager, cannonManager, heatmapManager);
    }

    groupPosition(groupId) {
        const men = this.lineMembers(groupId);
        return {
            x: men.reduce((s, e) => s + e.x, 0) / men.length,
            y: men.reduce((s, e) => s + e.y, 0) / men.length,
            speed: men.reduce((s, e) => s + e.movement_speed, 0) / men.length
        };
    }

    // Choose the flanking groups for a job. Returns their ids (possibly none).
    chooseFlanks(assignment, job, enemy, infantry, front) {
        const facing = blueFacing(job, entityManager.entities, cannonManager.cannons);
        const route = this.getRoute(enemy.x, enemy.y);
        const strength = id => {
            const stats = aiGroupManager.getGroupStats(id);
            return stats ? calculateGroupStrength(stats) : 0;
        };
        const force = infantry.reduce((sum, id) => sum + strength(id), 0);
        const needed = assignment.requiredStrength;
        const frontTime = ids => {
            const times = ids.map(id => {
                const at = this.groupPosition(id);
                return walkDistance(at.x, at.y, front.x, front.y) / Math.max(1, at.speed);
            });
            return times.length ? Math.max(...times) : 0;
        };
        const spotFor = (id, others, side = 0) => {
            const at = this.groupPosition(id);
            return findFlankSpot(job, enemy, facing, at, at.speed, front, frontTime(others), route, side);
        };

        if (infantry.length >= 2) {
            // The group that can get there soonest: 8 men or more, at most half the strength
            const soonest = (candidates, taken, side) => {
                let best = null;
                for (const id of candidates) {
                    const men = this.lineMembers(id);
                    if (men.length < TACTICS.flankMinMen ||
                        taken.reduce((s, t) => s + strength(t), strength(id)) > force / 2) continue;
                    const others = infantry.filter(o => o !== id && !taken.includes(o));
                    const spot = spotFor(id, others, side);
                    if (!spot) continue;
                    const at = this.groupPosition(id);
                    const time = walkDistance(at.x, at.y, spot.x, spot.y) / Math.max(1, at.speed);
                    if (!best || time < best.time) best = { id, spot, time };
                }
                return best;
            };

            if (infantry.length >= 3 && force >= needed * TACTICS.flankTwoStrength) {
                const left = soonest(infantry, [], 1);
                const right = left && soonest(infantry.filter(id => id !== left.id), [left.id], -1);
                if (left && right) return [{ id: left.id, side: 1 }, { id: right.id, side: -1 }];
            }
            const one = soonest(infantry, [], 0);
            return one ? [{ id: one.id, side: 0 }] : [];
        }

        if (infantry.length !== 1) return [];
        const id = infantry[0];
        const men = this.lineMembers(id);
        const spot = spotFor(id, [id]);
        if (!spot) return [];

        if (men.length >= TACTICS.flankSplitMen && force >= needed * TACTICS.flankSplitStrength) {
            const split = this.splitOff(assignment, id, spot, Math.round(men.length * TACTICS.flankSplitShare));
            return split === null ? [] : [{ id: split, side: 0 }];
        }
        return spot.extra < TACTICS.flankDetour ? [{ id, side: 0 }] : [];
    }

    // Make a new group of the men nearest the flank spot; the leader stays
    splitOff(assignment, groupId, spot, count) {
        const group = entityManager.groups.find(g => g.id === groupId);
        const men = this.lineMembers(groupId).filter(e => !e.leader)
            .sort((a, b) => Math.hypot(a.x - spot.x, a.y - spot.y) - Math.hypot(b.x - spot.x, b.y - spot.y))
            .slice(0, count);
        if (!group || men.length < 2) return null;

        const split = entityManager.splitGroup(group, men);
        this.refreshStats(split);
        this.refreshStats(group);
        this.splits.set(split.id, group.id);
        assignment.assignedGroupIds.push(split.id);
        if (assignment.groupsAtRally.has(groupId)) assignment.groupsAtRally.add(split.id);
        this.groupOrders.delete(groupId);
        console.log(`[AI Coordinator] Group ${groupId} splits off ${men.length} men as group ${split.id}`);
        return split.id;
    }

    // Split-off groups rejoin once both are idle and close together
    mergeSplitGroups() {
        for (const [splitId, oldId] of this.splits) {
            const split = entityManager.groups.find(g => g.id === splitId);
            const old = entityManager.groups.find(g => g.id === oldId);
            const living = g => g ? g.getEntities(entityManager).filter(e => !e.isDying && e.health > 0) : [];
            if (living(split).length === 0 || living(old).length === 0) {
                this.splits.delete(splitId);     // The one left carries on alone
                continue;
            }
            const busy = id => (this.enabled && (this.isAssigned(id) || this.isGroupInContact(id, entityManager))) ||
                this.gatherings.has(id);
            if (busy(splitId) || busy(oldId)) continue;

            const middle = men => ({
                x: men.reduce((s, e) => s + e.x, 0) / men.length,
                y: men.reduce((s, e) => s + e.y, 0) / men.length
            });
            const a = middle(living(split));
            const b = middle(living(old));
            if (Math.hypot(a.x - b.x, a.y - b.y) > TACTICS.mergeDistance) continue;

            releaseGroupOrder(splitId, entityManager);
            this.mergeInto(split, old);
            this.splits.delete(splitId);
            console.log(`[AI Coordinator] Group ${splitId} rejoins group ${oldId}`);
        }
    }

    // Merge one group into another and forget everything about the empty one
    mergeInto(from, into) {
        entityManager.mergeGroups(from, into);
        this.refreshStats(into);
        for (const [key, assignment] of this.jobAssignments) {
            assignment.assignedGroupIds = assignment.assignedGroupIds.filter(id => id !== from.id);
            assignment.groupsAtRally.delete(from.id);
            assignment.groupsInFight.delete(from.id);
            if (assignment.approach) assignment.approach.plans.delete(from.id);
            if (assignment.assignedGroupIds.length === 0) this.jobAssignments.delete(key);
        }
        for (const store of [this.gatherings, this.groupOrders, this.groupCooldowns,
                this.contactUntil, this.contactCheckedAt, this.lastFallBack]) {
            store.delete(from.id);
        }
    }

    // The 30% bonus lasts only while a group is on its way round
    updateFlankBonus() {
        const flanking = new Set();
        if (this.enabled) {
            for (const assignment of this.jobAssignments.values()) {
                const shaping = assignment.status === 'shaping';
                if (assignment.status !== 'approaching' && assignment.status !== 'executing' && !shaping) continue;
                if (!assignment.approach) continue;
                for (const [groupId, plan] of assignment.approach.plans) {
                    if (plan.wing === 'flank' && !plan.broken && !plan.done &&
                        assignment.assignedGroupIds.includes(groupId) &&
                        (shaping || !assignment.groupsInFight.has(groupId))) flanking.add(groupId);
                }
            }
        }
        for (const entity of entityManager.entities) {
            if (entity.flanking && entity.faction === 'red' && !flanking.has(entity.groupId)) {
                entity.deactivateFlank();
            }
        }
    }

    // Choose spots and places. Returns false when there is nothing to line up for.
    startApproach(assignment, enemy) {
        const now = gameClock.time;
        const job = assignment.getCurrentJob();
        const groups = assignment.assignedGroupIds
            .filter(id => !this.isGathering(id) && aiGroupManager.getGroupStats(id));
        let infantry = groups.filter(id => this.lineMembers(id).length > 0);

        const centre = ids => {
            const men = ids.flatMap(id => this.lineMembers(id));
            return men.length > 0
                ? { x: men.reduce((s, e) => s + e.x, 0) / men.length, y: men.reduce((s, e) => s + e.y, 0) / men.length }
                : assignment.rallyPoint;
        };
        const route = this.getRoute(enemy.x, enemy.y);
        const approach = { enemy, chosenAt: now, firstReadyAt: null, plans: new Map(), dir: null };

        // Roles are chosen once per job: who holds blue's attention and who goes round
        let front = findFormUpSpot(enemy, centre(infantry), route, { holdAttention: true });
        let flanks = [];
        if (front) {
            if (!assignment.flankRoles) {
                assignment.flankRoles = this.chooseFlanks(assignment, job, enemy, infantry, front);
            }
            infantry = assignment.assignedGroupIds
                .filter(id => !this.isGathering(id) && this.lineMembers(id).length > 0);
            flanks = assignment.flankRoles.filter(f => infantry.includes(f.id));
        }
        const flankIds = new Set(flanks.map(f => f.id));
        let frontGroups = infantry.filter(id => !flankIds.has(id));

        // Without a flank the front prefers to stay out of sight
        if (flanks.length === 0) front = findFormUpSpot(enemy, centre(infantry), route);
        else if (frontGroups.length > 0) {
            front = findFormUpSpot(enemy, centre(frontGroups), route, { holdAttention: true }) || front;
        }
        if (!front) {
            // Groups already nearer than the assembly point just attack
            const rallyDistance = Math.hypot(assignment.rallyPoint.x - enemy.x, assignment.rallyPoint.y - enemy.y);
            frontGroups = infantry.filter(id => {
                const stats = aiGroupManager.getGroupStats(id);
                return Math.hypot(stats.avgX - enemy.x, stats.avgY - enemy.y) >= rallyDistance;
            });
            if (frontGroups.length === 0) return false;
            front = assignment.rallyPoint;
        }

        const directionFrom = spot => {
            const length = Math.hypot(enemy.x - spot.x, enemy.y - spot.y) || 1;
            return { x: (enemy.x - spot.x) / length, y: (enemy.y - spot.y) / length };
        };
        const addLine = (ids, spot, wing) => {
            const dir = directionFrom(spot);
            const places = lineSlots(spot, dir, ids.map(id => this.lineMembers(id)));
            for (const id of ids) {
                const plan = this.makePlan(spot, dir, places, this.lineMembers(id));
                plan.wing = wing;
                approach.plans.set(id, plan);
            }
        };
        approach.dir = directionFrom(front);

        // Two groups that can't flank still come from two directions
        const second = flanks.length === 0 && frontGroups.length === 2
            ? findFormUpSpot(enemy, centre([frontGroups[1]]), route,
                { apartFrom: Math.atan2(front.y - enemy.y, front.x - enemy.x) })
            : null;
        if (second) {
            addLine([frontGroups[0]], front, 'front');
            addLine([frontGroups[1]], second, 'front');
        } else if (frontGroups.length > 0) {
            addLine(frontGroups, front, 'front');
        }

        const facing = blueFacing(job, entityManager.entities, cannonManager.cannons);
        const frontTime = Math.max(0, ...frontGroups.map(id => {
            const at = this.groupPosition(id);
            return walkDistance(at.x, at.y, front.x, front.y) / Math.max(1, at.speed);
        }));
        for (const flank of flanks) {
            const at = this.groupPosition(flank.id);
            const spot = findFlankSpot(job, enemy, facing, at, at.speed, front, frontTime, route, flank.side);
            if (!spot) {
                addLine([flank.id], front, 'front');   // No way round after all
                continue;
            }
            addLine([flank.id], spot, 'flank');
            const plan = approach.plans.get(flank.id);
            plan.side = flank.side;
            plan.facingOff = facing === null ? Math.PI
                : angleBetween(Math.atan2(spot.y - enemy.y, spot.x - enemy.x), facing);
        }
        if (approach.plans.size === 0) return false;

        // The slowest to get into firing range leaves first, the others wait the difference.
        // Flanks are timed to get there a little after the front.
        const times = new Map();
        for (const [id, plan] of approach.plans) {
            const stats = aiGroupManager.getGroupStats(id);
            const range = this.averageRange(this.lineMembers(id));
            const length = Math.hypot(enemy.x - plan.spot.x, enemy.y - plan.spot.y);
            const distance = walkDistance(stats.avgX, stats.avgY, plan.spot.x, plan.spot.y) + Math.max(0, length - range);
            const lead = plan.wing === 'flank' ? TACTICS.flankLead : 0;
            times.set(id, distance / Math.max(1, stats.avgMovementSpeed) - lead);
        }
        const slowest = Math.max(...times.values());
        for (const [id, plan] of approach.plans) plan.startAt = now + slowest - times.get(id);

        assignment.manoeuvre = null;
        assignment.approach = approach;
        assignment.status = 'approaching';
        for (const id of assignment.assignedGroupIds) this.groupOrders.delete(id);
        console.log(`[AI Coordinator] APPROACH - ${[...approach.plans].map(([id, p]) =>
            `G${id} ${p.wing} (${Math.round(p.spot.x)}, ${Math.round(p.spot.y)})`).join(', ')}`);
        return true;
    }

    // A flank has arrived: if blue has turned to face it, pick another spot (once)
    recheckFlank(assignment, job, groupId, plan, enemy) {
        if (assignment.flankRechosen) return;
        const facing = blueFacing(job, entityManager.entities, cannonManager.cannons);
        if (facing === null) return;
        const off = angleBetween(Math.atan2(plan.spot.y - enemy.y, plan.spot.x - enemy.x), facing);
        if (off >= TACTICS.flankTurnAngle || off > plan.facingOff - TACTICS.flankTurnBy) return;

        assignment.flankRechosen = true;
        const approach = assignment.approach;
        const front = [...approach.plans.values()].find(p => p.wing === 'front')?.spot || assignment.rallyPoint;
        const at = this.groupPosition(groupId);
        const spot = findFlankSpot(job, enemy, facing, at, at.speed, front, 0, this.getRoute(enemy.x, enemy.y));
        if (!spot || Math.hypot(spot.x - plan.spot.x, spot.y - plan.spot.y) < 100) return;

        const length = Math.hypot(enemy.x - spot.x, enemy.y - spot.y) || 1;
        const dir = { x: (enemy.x - spot.x) / length, y: (enemy.y - spot.y) / length };
        const next = this.makePlan(spot, dir, lineSlots(spot, dir, [this.lineMembers(groupId)]),
            this.lineMembers(groupId));
        Object.assign(next, { wing: 'flank', side: plan.side, facingOff: Math.PI });
        approach.plans.set(groupId, next);
        console.log(`[AI Coordinator] Blue turned: group ${groupId} flanks from (${Math.round(spot.x)}, ${Math.round(spot.y)}) instead`);
    }

    averageRange(men) {
        return men.length ? men.reduce((sum, e) => sum + e.weaponRange, 0) / men.length : 0;
    }

    makePlan(spot, dir, places, men) {
        const own = new Map();
        for (const man of men) own.set(man.id, places.get(man.id));
        return { spot, dir, places: own, startAt: 0, ready: false, broken: false, done: false, orderedAt: -Infinity };
    }

    // Send the men of a group to their places (shifted by offset), at most every 2 s
    orderPlaces(groupId, plan, offset, careful) {
        const now = gameClock.time;
        if (now - plan.orderedAt < 2) return;

        const goal = { x: plan.spot.x + offset.x, y: plan.spot.y + offset.y };
        let route = null;
        if (careful) {
            route = this.getCarefulRoute(goal.x, goal.y);
            if (route === undefined) return;   // Not built yet
        }
        plan.orderedAt = now;

        const heading = Math.atan2(plan.dir.y, plan.dir.x);
        for (const man of this.lineMembers(groupId)) {
            if (man.isRetreating || man.isHealthRetreat || man.isOnCaptureDuty()) continue;
            const place = plan.places.get(man.id);
            if (!place) continue;
            let x = place.x + offset.x;
            let y = place.y + offset.y;
            if (isBlockedPoint(x, y)) { x = goal.x; y = goal.y; }
            orderMover(man, x, y, 0, 0, { exact: true, goal, route });
            man.desiredHeading = heading;
            if (plan.wing === 'flank' && !man.flanking) man.startFlank(goal.x, goal.y);
            if (!man.isMoving && !man.lockedTarget && Math.hypot(man.x - x, man.y - y) <= TACTICS.placeArrived) {
                man.targetHeading = heading;
                man.isRotating = true;
            }
        }
    }

    // Share of a group's men within reach of their places
    shareAtPlaces(groupId, plan, offset) {
        const men = this.lineMembers(groupId).filter(e => plan.places.has(e.id));
        if (men.length === 0) return 1;
        return men.filter(e => {
            const place = plan.places.get(e.id);
            return Math.hypot(e.x - place.x - offset.x, e.y - place.y - offset.y) <= TACTICS.readyDistance;
        }).length / men.length;
    }

    // Guns go to a spot of their own, never to the enemy. Returns the seconds still to travel.
    runGuns(assignment, groupId, enemy, attackDir) {
        const now = gameClock.time;
        let travel = 0;
        for (const cannon of this.groupCannons(groupId)) {
            if (gunShouldStop(cannon)) {
                cannon.gunIdleSince = null;
                continue;
            }
            const spot = cannon.gunSpot;
            const stale = !spot || cannon.gunJob !== assignment.jobId ||
                Math.hypot(spot.x - enemy.x, spot.y - enemy.y) > cannon.weaponRange;
            const target = cannon.lockedTarget;
            const inRange = !!target && !target.isDying &&
                Math.hypot(target.x - cannon.x, target.y - cannon.y) <= cannon.weaponRange;
            // Standing with nothing to shoot at, at its spot or where it stopped early
            const idle = !cannon.isMoving && !inRange;
            if (!idle) cannon.gunIdleSince = null;
            else if (cannon.gunIdleSince == null) cannon.gunIdleSince = now;

            if (stale || (idle && now - cannon.gunIdleSince >= TACTICS.gunNoTargetTime)) {
                cannon.gunSpot = findGunSpot(enemy, cannon, attackDir, this.getRoute(enemy.x, enemy.y));
                cannon.gunJob = assignment.jobId;
                cannon.gunIdleSince = null;
            }
            if (!cannon.gunSpot) continue;

            const route = assignment.status === 'approaching'
                ? this.getCarefulRoute(cannon.gunSpot.x, cannon.gunSpot.y) : null;
            if (route === undefined) { travel = Infinity; continue; }
            orderMover(cannon, cannon.gunSpot.x, cannon.gunSpot.y, 0, 0, { exact: true, route });
            const distance = Math.hypot(cannon.x - cannon.gunSpot.x, cannon.y - cannon.gunSpot.y);
            if (distance > 40) travel = Math.max(travel, distance / Math.max(1, cannon.calculateMovementSpeed()));
        }
        return travel;
    }

    // Direction of the attack on the enemy point, for placing guns
    attackDirection(assignment, enemy) {
        if (assignment.approach && assignment.approach.dir) return assignment.approach.dir;
        const from = assignment.rallyPoint;
        const length = Math.hypot(enemy.x - from.x, enemy.y - from.y) || 1;
        return { x: (enemy.x - from.x) / length, y: (enemy.y - from.y) / length };
    }

    maintainApproach(assignment, job, entityManager) {
        const now = gameClock.time;
        const approach = assignment.approach;
        const enemy = this.enemyPoint(job);
        if (!enemy || assignment.assignedGroupIds.some(id => assignment.groupsInFight.has(id))) {
            // Met on the way in: change shape rather than walk on piecemeal
            if (enemy && ([...approach.plans.values()].some(p => p.wing === 'flank' && !p.ready) ||
                    this.strengthRatio(assignment) < TACTICS.pressedRatio) &&
                this.startShaping(assignment, 'met on the way')) return;
            this.startAttack(assignment, enemy ? 'contact' : 'no enemy left');
            return;
        }
        if (Math.hypot(enemy.x - approach.enemy.x, enemy.y - approach.enemy.y) > TACTICS.respotEnemyMove &&
            now - approach.chosenAt >= TACTICS.respotMinGap) {
            if (!this.startApproach(assignment, enemy)) this.startAttack(assignment, 'no spot');
            return;
        }

        let waitingFor = 0;
        let counted = 0;
        for (const groupId of assignment.assignedGroupIds) {
            if (this.isGathering(groupId)) continue;

            const travel = this.runGuns(assignment, groupId, enemy, approach.dir);
            if (this.lineMembers(groupId).length === 0) {
                // A gun is only waited for when it is nearly there
                if (travel > 0 && travel < TACTICS.gunWaitTime) waitingFor++;
                continue;
            }

            let plan = approach.plans.get(groupId);
            if (!plan) {
                // A late group lines up behind the front
                const spot = [...approach.plans.values()][0]?.spot || assignment.rallyPoint;
                plan = this.makePlan(spot, approach.dir,
                    lineSlots(spot, approach.dir, [this.lineMembers(groupId)], 4 * TACTICS.lineSpacing),
                    this.lineMembers(groupId));
                plan.late = true;
                plan.wing = 'front';
                approach.plans.set(groupId, plan);
            }
            if (!plan.late) counted++;
            if (now < plan.startAt) {
                if (!plan.late) waitingFor++;
                continue;
            }

            this.orderPlaces(groupId, plan, { x: 0, y: 0 }, true);
            plan.ready = this.shareAtPlaces(groupId, plan, { x: 0, y: 0 }) >= TACTICS.readyShare;
            if (plan.ready && plan.wing === 'flank') {
                this.recheckFlank(assignment, job, groupId, plan, enemy);
                plan.ready = approach.plans.get(groupId).ready;
            }
            if (plan.ready) {
                if (approach.firstReadyAt === null) approach.firstReadyAt = now;
            } else if (!plan.late) {
                waitingFor++;
            }
        }

        if (waitingFor === 0 && (counted > 0 || approach.plans.size === 0)) {
            this.startAttack(assignment, 'all ready');
        } else if (approach.firstReadyAt !== null && now - approach.firstReadyAt >= TACTICS.readyTimeout) {
            this.startAttack(assignment, 'waited long enough');
        }
    }

    startAttack(assignment, why) {
        assignment.status = 'executing';
        for (const id of assignment.assignedGroupIds) {
            this.groupOrders.delete(id);
            const plan = assignment.approach && assignment.approach.plans.get(id);
            if (plan) plan.orderedAt = -Infinity;
        }
        console.log(`[AI Coordinator] ATTACK (${why})`);
    }

    // Orders for one group of an attack that is under way
    advanceGroup(assignment, job, groupId, entityManager) {
        const enemy = this.aimFor(assignment, job);
        if (!enemy) {
            issueGroupMovement(groupId, job.aimX, job.aimY, entityManager, 40);
            return;
        }

        this.runGuns(assignment, groupId, enemy, this.attackDirection(assignment, enemy));

        const plan = assignment.approach && assignment.approach.plans.get(groupId);
        if (plan && !plan.broken && !plan.done) {
            // The line moves up with its places kept, to 80% of its range
            const range = this.averageRange(this.lineMembers(groupId)) * TACTICS.attackRangeShare;
            const offset = {
                x: enemy.x - plan.dir.x * range - plan.spot.x,
                y: enemy.y - plan.dir.y * range - plan.spot.y
            };
            if (!plan.offset || Math.hypot(offset.x - plan.offset.x, offset.y - plan.offset.y) > 50) {
                plan.offset = offset;
                plan.orderedAt = -Infinity;
            }
            this.orderPlaces(groupId, plan, plan.offset, false);
            if (this.shareAtPlaces(groupId, plan, plan.offset) >= TACTICS.readyShare) {
                plan.done = true;          // Arrived without finding anyone: on to the objective
                this.groupOrders.delete(groupId);
            }
            return;
        }

        const goal = plan && plan.done ? { x: job.aimX, y: job.aimY } : enemy;
        if (this.lineMembers(groupId).length > 0) {
            issueGroupMovement(groupId, goal.x, goal.y, entityManager, 40, false, false);
        }
    }

    // Main update method - called every frame
    updateAll(deltaTime, entityManager) {
        if (!this.enabled) {
            this.holdingGroups.clear();
            this.updateFlankBonus();
            this.mergeSplitGroups();
            // Flags are captured with the AI off too
            this.updateGatherings(deltaTime, entityManager);
            return;
        }

        // Clean up dead groups and finished assignments every frame
        this.cleanupAssignments(entityManager);

        this.updateGatherings(deltaTime, entityManager);

        // Update inFight status for all assigned groups
        this.updateInFightStatus(entityManager);

        this.haltCannonsWithTargets(entityManager);
        this.updateFlankBonus();
        this.updateHoldingGroups(entityManager);

        // Always update phase transitions every frame
        this.updatePhases(deltaTime, entityManager);
        this.buildCarefulRoute();

        this.updateTimer += deltaTime;
        if (this.updateTimer < this.updateInterval) {
            return;
        }
        this.updateTimer = 0;

        this.mergeSplitGroups();

        threatMap.rebuild(entityManager.entities, cannonManager.cannons);
        this.reviewBattles(entityManager);

        // Re-evaluate assignments every 5 seconds
        this.evaluateAssignments(entityManager);
    }

    // ========================================================================
    // InFight Detection
    // ========================================================================

    updateInFightStatus(entityManager) {
        for (const [, assignment] of this.jobAssignments) {
            for (const groupId of assignment.assignedGroupIds) {
                const isInFight = this.isGroupInContact(groupId, entityManager);

                if (isInFight) {
                    if (!assignment.groupsInFight.has(groupId)) {
                        assignment.groupsInFight.add(groupId);
                        console.log(`[AI Coordinator] Group ${groupId} entered combat (inFight) - micro behavior active`);
                    }

                    // While capturing, the whole group stops so the others don't march away.
                    // Otherwise only those with an enemy in their sights stop.
                    // A force falling back keeps walking and shoots on the way
                    if (!this.keepsOrders(assignment, groupId)) {
                        const group = entityManager.groups.find(g => g.id === groupId);
                        const capturing = group.getEntities(entityManager).some(e => e.isOnCaptureDuty());
                        releaseGroupOrder(groupId, entityManager, !capturing);
                    }
                } else {
                    if (assignment.groupsInFight.has(groupId)) {
                        assignment.groupsInFight.delete(groupId);
                        this.groupOrders.delete(groupId);  // Gets a fresh order
                        console.log(`[AI Coordinator] Group ${groupId} exited combat (inFight cleared)`);
                    }
                }
            }
        }
    }

    checkGroupInFight(groupId, entityManager) {
        const group = entityManager.groups.find(g => g.id === groupId);
        if (!group) return false;

        const entities = group.getEntities(entityManager);
        const livingEntities = entities.filter(e => !e.isDying && e.health > 0);

        if (livingEntities.length === 0) return false;

        // Condition 1: Any entity has locked onto a blue unit
        for (const entity of livingEntities) {
            if (entity.lockedTarget &&
                entity.lockedTarget.faction === 'blue' &&
                !entity.lockedTarget.isDying) {
                return true;
            }
        }

        // Condition 2: A blue unit has locked onto a member within its own weapon range
        const groupEntityIds = new Set(livingEntities.map(e => e.id));
        for (const entity of entityManager.entities) {
            if (entity.isDying || entity.faction !== 'blue') continue;
            const target = entity.lockedTarget;
            if (target && groupEntityIds.has(target.id) &&
                Math.hypot(target.x - entity.x, target.y - entity.y) <= entity.weaponRange) {
                return true;  // A blue unit can hit our group
            }
        }

        // Condition 3: Any entity is responding to a capture objective's call
        return livingEntities.some(entity => entity.isOnCaptureDuty());
    }

    // Check if a group is currently in fight (used by evaluateAssignments)
    isGroupInFight(groupId) {
        for (const assignment of this.jobAssignments.values()) {
            if (assignment.groupsInFight.has(groupId)) {
                return true;
            }
        }
        return false;
    }

    // ========================================================================
    // Assignment Logic
    // ========================================================================

    evaluateAssignments(entityManager) {
        const jobs = aiJobsManager.jobs;
        const allGroupStats = aiGroupManager.getAllRedGroupStats();

        if (jobs.length === 0 || allGroupStats.length === 0) return;

        // Filter jobs that have actual targets (enemies OR objectives)
        const activeJobs = jobs.filter(job => !this.isJobOver(job, entityManager));

        if (activeJobs.length === 0) {
            this.cleanupAssignments(entityManager);
            return;
        }

        // Step 1: Update requiredStrength for all existing assignments (enemy strength may have changed)
        for (const [, assignment] of this.jobAssignments) {
            const job = assignment.getCurrentJob();
            if (job && job.type !== 'defend') {
                assignment.requiredStrength = neededStrength(job, entityManager.entities, cannonManager.cannons);
            }
        }

        // Step 2: Rebalance - release excess groups from over-strength assignments
        // Only release groups that are NOT inFight (fighting groups stay committed)
        for (const [, assignment] of this.jobAssignments) {
            if (assignment.assignedGroupIds.length <= 1) continue; // Keep at least 1 group
            if (assignment.status === 'defending' || assignment.status === 'falling back' ||
                assignment.status === 'shaping') continue;

            let assignedStrength = 0;
            const groupStrengths = [];
            for (const gid of assignment.assignedGroupIds) {
                const gs = aiGroupManager.getGroupStats(gid);
                const strength = gs ? calculateGroupStrength(gs) : 0;
                assignedStrength += strength;
                groupStrengths.push({ groupId: gid, strength });
            }

            // Release groups if we have more than 150% of required strength (clear overkill)
            const excessThreshold = assignment.requiredStrength * 1.5;
            if (assignedStrength > excessThreshold && assignment.assignedGroupIds.length > 1) {
                // Sort weakest first - release weakest groups to where they're needed more
                groupStrengths.sort((a, b) => a.strength - b.strength);

                for (const { groupId, strength } of groupStrengths) {
                    // Don't release groups that are actively fighting
                    if (assignment.groupsInFight.has(groupId)) continue;
                    // Nor a flank that is part of the attack
                    if (assignment.approach && (assignment.flankRoles || []).some(f => f.id === groupId)) continue;
                    // Keep at least one group
                    if (assignment.assignedGroupIds.length <= 1) break;
                    // Stop releasing if we'd drop below 110% required
                    if (assignedStrength - strength < assignment.requiredStrength * 1.1) break;

                    // Release this group
                    assignment.assignedGroupIds = assignment.assignedGroupIds.filter(id => id !== groupId);
                    assignment.groupsAtRally.delete(groupId);
                    assignment.groupsInFight.delete(groupId);
                    assignedStrength -= strength;

                    console.log(`[AI Coordinator] Released group ${groupId} from job at (${assignment.targetGridX}, ${assignment.targetGridY}) - over-strength`);
                }
            }
        }

        // Step 3: Build available groups list (unassigned, alive, not inFight)
        const assignedGroupIds = new Set();
        for (const assignment of this.jobAssignments.values()) {
            assignment.assignedGroupIds.forEach(id => assignedGroupIds.add(id));
        }

        const now = gameClock.time;
        const availableGroups = allGroupStats.filter(stats =>
            !assignedGroupIds.has(stats.groupId) &&
            !(this.groupCooldowns.get(stats.groupId) > now) &&
            stats.entityCount > 0 &&
            !this.isGroupInFight(stats.groupId) &&
            !this.isHeldByGathering(stats.groupId, entityManager)
        );

        this.mergeSurvivors(entityManager);
        for (let i = availableGroups.length - 1; i >= 0; i--) {
            if (!aiGroupManager.getGroupStats(availableGroups[i].groupId)) availableGroups.splice(i, 1);
        }

        // Step 4: defend threatened flags first, then give out the attacks
        this.assignDefences(activeJobs, availableGroups, entityManager);
        this.assignAttacks(activeJobs.filter(job => job.type !== 'defend'), availableGroups, entityManager);

        this.poolWeakGroups();

        // Step 5: Reinforce under-strength assignments (regardless of phase)
        // Prioritize biggest strength deficit first
        while (availableGroups.length > 0) {
            let assignedAny = false;

            const jobsByNeed = activeJobs
                .map(job => {
                    const assignment = this.jobAssignments.get(job.id);
                    if (!assignment || assignment.status === 'defending' ||
                        assignment.status === 'falling back') return null;

                    let assignedStrength = 0;
                    for (const gid of assignment.assignedGroupIds) {
                        const gs = aiGroupManager.getGroupStats(gid);
                        if (gs) assignedStrength += calculateGroupStrength(gs);
                    }

                    const deficit = assignment.requiredStrength - assignedStrength;
                    return { job, assignment, deficit };
                })
                .filter(e => e !== null && e.deficit > 0) // Only reinforce jobs that actually need it
                .sort((a, b) => b.deficit - a.deficit);

            for (const { job, assignment } of jobsByNeed) {
                if (availableGroups.length === 0) break;

                const bestGroup = this.selectGroupForJob(job, availableGroups);
                if (!bestGroup) continue;

                assignment.assignedGroupIds.push(bestGroup.groupId);
                this.gatherAfterJob(bestGroup.groupId);

                console.log(`[AI Coordinator] Reinforcing job at (${job.centerTile.gridX}, ${job.centerTile.gridY}) with group ${bestGroup.groupId} [${assignment.status}] - now has ${assignment.assignedGroupIds.length} groups`);

                const idx = availableGroups.indexOf(bestGroup);
                if (idx > -1) availableGroups.splice(idx, 1);

                assignedAny = true;
            }

            if (!assignedAny) break;
        }
    }

    // Combine the groups of jobs that are too weak to attack on their own
    poolWeakGroups() {
        const strengthOf = groupId => {
            const stats = aiGroupManager.getGroupStats(groupId);
            return stats ? calculateGroupStrength(stats) : 0;
        };
        const assignedStrength = assignment =>
            assignment.assignedGroupIds.reduce((sum, id) => sum + strengthOf(id), 0);

        const weak = [...this.jobAssignments.values()].filter(a =>
            a.status === 'collecting' && assignedStrength(a) < a.requiredStrength * 0.9);
        if (weak.length < 2) return;

        // The weak job that needs the least receives
        const receiver = weak.reduce((best, a) => a.requiredStrength < best.requiredStrength ? a : best);
        const donors = [];
        for (const assignment of weak) {
            if (assignment === receiver) continue;
            for (const groupId of assignment.assignedGroupIds) {
                if (assignment.groupsInFight.has(groupId)) continue;
                const stats = aiGroupManager.getGroupStats(groupId);
                if (stats) donors.push({ assignment, groupId, stats });
            }
        }

        // Only worthwhile if all together are strong enough
        let strength = assignedStrength(receiver);
        const total = donors.reduce((sum, d) => sum + calculateGroupStrength(d.stats), strength);
        if (total < receiver.requiredStrength * 0.9) return;

        const rally = receiver.rallyPoint;
        const distanceToRally = d => coordinatorCalculateDistance(d.stats.avgX, d.stats.avgY, rally.x, rally.y);
        donors.sort((a, b) => distanceToRally(a) - distanceToRally(b));

        for (const { assignment, groupId, stats } of donors) {
            if (strength >= receiver.requiredStrength * 1.1) break;

            assignment.assignedGroupIds = assignment.assignedGroupIds.filter(id => id !== groupId);
            assignment.groupsAtRally.delete(groupId);
            receiver.assignedGroupIds.push(groupId);
            this.groupOrders.delete(groupId);
            strength += calculateGroupStrength(stats);
            console.log(`[AI Coordinator] Group ${groupId} joins job at (${receiver.targetGridX}, ${receiver.targetGridY})`);
        }

        for (const [key, assignment] of this.jobAssignments) {
            if (assignment.assignedGroupIds.length === 0) this.jobAssignments.delete(key);
        }
    }

    // The group that can get there soonest
    selectGroupForJob(job, availableGroups) {
        let best = null;
        for (const stats of availableGroups) {
            if (!best || this.travelTime(stats, job.aimX, job.aimY) < this.travelTime(best, job.aimX, job.aimY)) {
                best = stats;
            }
        }
        return best;
    }

    // Seconds for a group to get somewhere (no routes are built for this)
    travelTime(stats, x, y) {
        return walkDistance(stats.avgX, stats.avgY, x, y) / Math.max(1, stats.avgMovementSpeed);
    }

    // A force that fell back from here lately: the job needs more than usual
    fellBackFrom(job) {
        const now = gameClock.time;
        this.fallBacks = this.fallBacks.filter(f => f.until > now);
        return this.fallBacks.some(f => Math.hypot(f.x - job.aimX, f.y - job.aimY) <= TACTICS.fallBackSameJob);
    }

    // The force for a job from the groups still free, or null when it can't be done now
    proposeForce(job, available, entityManager) {
        const needed = neededStrength(job, entityManager.entities, cannonManager.cannons);
        const byTime = [...available].sort((a, b) =>
            this.travelTime(a, job.aimX, job.aimY) - this.travelTime(b, job.aimX, job.aimY));
        let force = [];
        let share = TACTICS.forceCap;

        if (needed <= 0) {
            const one = byTime.find(g => g.entityCount >= TACTICS.emptyJobMen) ||
                byTime.find(g => g.entityCount >= TACTICS.captureMen);
            if (one) force = [one];
        } else {
            const banned = this.fellBackFrom(job);
            const goal = needed * (banned ? TACTICS.fallBackBanStrength : TACTICS.forceShare);
            let strength = 0;
            for (const group of byTime) {
                if (strength >= goal) break;
                force.push(group);
                strength += calculateGroupStrength(group);
            }
            if (strength < needed * (banned ? TACTICS.fallBackBanStrength : TACTICS.forceMinimum)) return null;
            share = Math.min(strength / needed, TACTICS.forceCap);
        }
        if (force.length === 0) return null;

        const travel = Math.max(...force.map(g => this.travelTime(g, job.aimX, job.aimY)));
        return { job, force, needed, score: job.worth * share / (TACTICS.travelOffset + travel) };
    }

    assignForce(job, force, needed, available) {
        const assignment = new JobAssignment(job);
        assignment.requiredStrength = needed;
        assignment.rallyPoint = this.selectRallyPoint(job, force, this.gatherDistance(job, force));
        assignment.rallyAim = { x: job.aimX, y: job.aimY };

        const strength = force.reduce((sum, g) => sum + calculateGroupStrength(g), 0);
        for (const group of force) {
            assignment.assignedGroupIds.push(group.groupId);
            this.gatherAfterJob(group.groupId);
            available.splice(available.indexOf(group), 1);
            console.log(`[AI Coordinator] Assigned group ${group.groupId} to job at (${job.centerTile.gridX}, ${job.centerTile.gridY})`);
        }

        // Already nearer to the target than the rally point and strong enough: go now
        const nearer = force.filter(g =>
            coordinatorCalculateDistance(g.avgX, g.avgY, job.aimX, job.aimY) <
            coordinatorCalculateDistance(g.avgX, g.avgY, assignment.rallyPoint.x, assignment.rallyPoint.y));
        if (nearer.length === force.length && strength >= needed * TACTICS.forceMinimum) {
            assignment.status = 'mustered';
            force.forEach(g => assignment.groupsAtRally.add(g.groupId));
        }
        this.jobAssignments.set(job.id, assignment);
    }

    assignAttacks(jobs, available, entityManager) {
        while (available.length > 0) {
            let best = null;
            for (const job of jobs) {
                if (this.jobAssignments.has(job.id)) continue;
                const proposal = this.proposeForce(job, available, entityManager);
                if (proposal && (!best || proposal.score > best.score)) best = proposal;
            }
            if (!best) break;
            this.assignForce(best.job, best.force, best.needed, available);
        }

        // Nothing is possible and nothing is under way: gather for the easiest job
        const busy = [...this.jobAssignments.values()].some(a => a.status !== 'defending');
        if (busy || available.length === 0) return;
        const open = jobs.filter(job => !this.jobAssignments.has(job.id) && !this.fellBackFrom(job))
            .map(job => ({ job, needed: neededStrength(job, entityManager.entities, cannonManager.cannons) }))
            .sort((a, b) => a.needed - b.needed);
        if (open.length === 0 || open[0].needed <= 0) return;
        this.assignForce(open[0].job, [...available], open[0].needed, available);
    }

    // ========================================================================
    // Defending flags
    // ========================================================================

    // Send enough, soon enough, or nobody. Groups already attacking stay.
    assignDefences(activeJobs, available, entityManager) {
        for (const job of activeJobs) {
            if (job.type !== 'defend') continue;
            const flag = job.objective;
            const blue = blueAround(flag.x, flag.y, TACTICS.defenceWatch,
                entityManager.entities, cannonManager.cannons);
            if (blue.strength <= 0) continue;

            const existing = this.jobAssignments.get(job.id);
            let have = existing ? existing.assignedGroupIds.reduce((sum, id) => {
                const stats = aiGroupManager.getGroupStats(id);
                return sum + (stats ? calculateGroupStrength(stats) : 0);
            }, 0) : 0;
            const needed = blue.strength * TACTICS.defenceStrength;
            if (existing) existing.requiredStrength = blue.strength;
            if (have >= needed) continue;

            // When blue's nearest man or gun can be there
            const blueTime = Math.min(...[...blue.soldiers, ...blue.cannons].map(o =>
                Math.hypot(o.x - flag.x, o.y - flag.y) / Math.max(1, o.movement_speed || 20)));

            const candidates = [...available];
            for (const assignment of this.jobAssignments.values()) {
                if (assignment.status !== 'collecting' && assignment.status !== 'approaching') continue;
                for (const id of assignment.assignedGroupIds) {
                    if (assignment.groupsInFight.has(id)) continue;
                    const stats = aiGroupManager.getGroupStats(id);
                    if (stats) candidates.push(stats);
                }
            }
            const inTime = candidates
                .map(stats => ({ stats, time: this.travelTime(stats, flag.x, flag.y) }))
                .filter(c => c.time <= blueTime + TACTICS.defenceSlack)
                .sort((a, b) => a.time - b.time);

            const chosen = [];
            for (const candidate of inTime) {
                if (have >= needed) break;
                chosen.push(candidate.stats);
                have += calculateGroupStrength(candidate.stats);
            }
            if (have < needed || chosen.length === 0) continue;

            let assignment = existing;
            if (!assignment) {
                assignment = new JobAssignment(job);
                assignment.status = 'defending';
                assignment.requiredStrength = blue.strength;
                assignment.rallyPoint = { x: flag.x, y: flag.y };
                assignment.rallyAim = { x: flag.x, y: flag.y };
                this.jobAssignments.set(job.id, assignment);
            }
            for (const stats of chosen) {
                this.leaveJob(stats.groupId, assignment);
                const index = available.indexOf(stats);
                if (index > -1) available.splice(index, 1);
                assignment.assignedGroupIds.push(stats.groupId);
                this.gatherAfterJob(stats.groupId);
                this.groupOrders.delete(stats.groupId);
                console.log(`[AI Coordinator] Group ${stats.groupId} goes to defend the flag at (${Math.round(flag.x)}, ${Math.round(flag.y)})`);
            }
        }
    }

    // Take a group off any other job; an approach left too weak collects again
    leaveJob(groupId, keep) {
        for (const [key, assignment] of this.jobAssignments) {
            if (assignment === keep || !assignment.assignedGroupIds.includes(groupId)) continue;
            assignment.assignedGroupIds = assignment.assignedGroupIds.filter(id => id !== groupId);
            assignment.groupsAtRally.delete(groupId);
            assignment.groupsInFight.delete(groupId);
            if (assignment.approach) assignment.approach.plans.delete(groupId);
            if (assignment.assignedGroupIds.length === 0) {
                this.jobAssignments.delete(key);
                continue;
            }
            if (assignment.status !== 'approaching') continue;
            const strength = assignment.assignedGroupIds.reduce((sum, id) => {
                const stats = aiGroupManager.getGroupStats(id);
                return sum + (stats ? calculateGroupStrength(stats) : 0);
            }, 0);
            if (strength < assignment.requiredStrength * TACTICS.forceMinimum) {
                assignment.status = 'collecting';
                assignment.approach = null;
                assignment.flankRoles = null;
                assignment.musterStartTime = null;
                assignment.assignedGroupIds.forEach(id => this.groupOrders.delete(id));
            }
        }
    }

    // A line in front of the flag, held until something comes into contact
    maintainDefence(assignment, job, entityManager) {
        const flag = job.objective;
        const blue = blueAround(flag.x, flag.y, TACTICS.defenceEndRadius,
            entityManager.entities, cannonManager.cannons);
        const threats = [...blue.soldiers, ...blue.cannons];

        let defence = assignment.defence;
        if (threats.length > 0) {
            const midX = threats.reduce((s, o) => s + o.x, 0) / threats.length;
            const midY = threats.reduce((s, o) => s + o.y, 0) / threats.length;
            const angle = Math.atan2(midY - flag.y, midX - flag.x);
            const groups = assignment.assignedGroupIds.join();
            if (!defence || defence.groups !== groups || angleBetween(angle, defence.angle) > Math.PI / 6) {
                const spot = { x: flag.x + Math.cos(angle) * TACTICS.defenceFront,
                    y: flag.y + Math.sin(angle) * TACTICS.defenceFront };
                const dir = { x: Math.cos(angle), y: Math.sin(angle) };
                const ids = assignment.assignedGroupIds.filter(id => this.lineMembers(id).length > 0);
                const places = lineSlots(spot, dir, ids.map(id => this.lineMembers(id)));
                defence = assignment.defence = { angle, groups, plans: new Map(), enemy: { x: midX, y: midY } };
                for (const id of ids) defence.plans.set(id, this.makePlan(spot, dir, places, this.lineMembers(id)));
            }
        }
        if (!defence) return;

        for (const groupId of assignment.assignedGroupIds) {
            if (this.isGathering(groupId)) continue;
            this.runGuns(assignment, groupId, defence.enemy,
                { x: Math.cos(defence.angle), y: Math.sin(defence.angle) });
            const plan = defence.plans.get(groupId);
            if (!plan) continue;
            const men = this.lineMembers(groupId);
            if (men.length === 0) continue;
            const middleX = men.reduce((s, e) => s + e.x, 0) / men.length;
            const middleY = men.reduce((s, e) => s + e.y, 0) / men.length;
            const strayed = Math.hypot(middleX - flag.x, middleY - flag.y) > TACTICS.defenceLeash;
            if (assignment.groupsInFight.has(groupId) && !strayed) continue;
            this.orderPlaces(groupId, plan, { x: 0, y: 0 }, false);
        }
    }

    // ========================================================================
    // Falling back and survivors
    // ========================================================================

    // ========================================================================
    // Judging a fight, and falling back only as a last resort
    // ========================================================================

    jobStrength(assignment) {
        return assignment.assignedGroupIds.reduce((sum, id) => {
            const stats = aiGroupManager.getGroupStats(id);
            return sum + (stats ? calculateGroupStrength(stats) : 0);
        }, 0);
    }

    // Where the job's men meet blue, or the middle of them all
    contactPoint(assignment) {
        const men = assignment.assignedGroupIds.flatMap(id => this.lineMembers(id));
        if (men.length === 0) return null;
        const blue = livingBlueSoldiers(entityManager.entities);
        const touching = men.filter(e => {
            const reach = e.weaponRange * TACTICS.contactRangeFactor;
            return blue.some(o => Math.abs(o.x - e.x) <= reach && Math.abs(o.y - e.y) <= reach &&
                Math.hypot(o.x - e.x, o.y - e.y) <= reach);
        });
        const of = touching.length ? touching : men;
        return {
            x: of.reduce((s, e) => s + e.x, 0) / of.length,
            y: of.reduce((s, e) => s + e.y, 0) / of.length
        };
    }

    // All red near the fight (and the rest of this job) against all blue near it
    strengthRatio(assignment) {
        const at = this.contactPoint(assignment);
        if (!at) return Infinity;
        const blue = blueAround(at.x, at.y, TACTICS.fallBackRadius, entityManager.entities, cannonManager.cannons);
        if (blue.strength <= 0) return Infinity;
        const red = redAround(at.x, at.y, TACTICS.fallBackRadius, entityManager.entities, cannonManager.cannons);
        let own = red.strength;
        const counted = new Set([...red.soldiers, ...red.cannons]);
        for (const id of assignment.assignedGroupIds) {
            for (const man of this.lineMembers(id)) {
                if (!counted.has(man)) own += soldierStrength(man);
            }
            for (const cannon of this.groupCannons(id)) {
                if (!counted.has(cannon) && cannon.crewIds.length > 0) own += cannonStrength(cannon);
            }
        }
        return own / blue.strength;
    }

    // Every few seconds: is a fight going badly, and what to do about it
    reviewBattles(entityManager) {
        const now = gameClock.time;
        for (const assignment of [...this.jobAssignments.values()]) {
            if (assignment.status === 'falling back' || assignment.status === 'defending') continue;
            if (!assignment.assignedGroupIds.some(id => assignment.groupsInFight.has(id))) {
                assignment.contactSince = null;
                assignment.hopelessChecks = 0;
                continue;
            }
            if (assignment.contactSince === null) assignment.contactSince = now;

            const ratio = this.strengthRatio(assignment);
            if (ratio < TACTICS.pressedRatio) assignment.pressed = true;
            else if (ratio > TACTICS.pressedEndRatio) assignment.pressed = false;
            assignment.hopelessChecks = ratio < TACTICS.hopelessRatio ? (assignment.hopelessChecks || 0) + 1 : 0;

            const contact = now - assignment.contactSince;
            const men = assignment.assignedGroupIds.reduce((n, id) => n + this.lineMembers(id).length, 0);
            if (assignment.hopelessChecks >= 2 && contact >= TACTICS.fallBackAfter &&
                (assignment.playTried || men < TACTICS.shapeMinMen) &&
                this.fallBack(assignment, entityManager, ratio)) continue;

            const fresh = () => !assignment.playTried && assignment.assignedGroupIds.some(id =>
                !assignment.groupsInFight.has(id) && this.lineMembers(id).length >= TACTICS.elementMinMen);
            if (contact >= TACTICS.shapeContact && (assignment.pressed || fresh())) {
                this.startShaping(assignment, assignment.pressed ? 'pressed' : 'spare men');
            }
            if (assignment.pressed) this.startRaid(assignment, entityManager);
        }
    }

    fallBack(assignment, entityManager, ratio) {
        const now = gameClock.time;
        if (assignment.assignedGroupIds.some(id => now - this.lastFallBack.get(id) < TACTICS.fallBackGap)) return false;
        const stats = assignment.assignedGroupIds.map(id => aiGroupManager.getGroupStats(id)).filter(s => s);
        const at = this.contactPoint(assignment);
        if (!at || stats.length === 0) return false;
        const blue = blueAround(at.x, at.y, TACTICS.fallBackRadius, entityManager.entities, cannonManager.cannons);
        if (blue.soldiers.length < TACTICS.fallBackMinBlue) return false;

        const job = assignment.getCurrentJob();
        assignment.status = 'falling back';
        assignment.fallBackAt = now;
        assignment.approach = null;
        assignment.manoeuvre = null;
        assignment.rallyPoint = this.selectRallyPoint(job, stats, TACTICS.fallBackDistance);
        assignment.groupsAtRally.clear();
        for (const groupId of assignment.assignedGroupIds) {
            this.lastFallBack.set(groupId, now);
            this.groupOrders.delete(groupId);
            for (const man of this.lineMembers(groupId)) man.cancelCaptureMovement();
        }
        console.log(`[AI Coordinator] FALLING BACK from (${Math.round(at.x)}, ${Math.round(at.y)}): ${ratio.toFixed(2)} of blue's strength`);
        return true;
    }

    // ========================================================================
    // Manoeuvre: shaping around blue, then striking together
    // ========================================================================

    // True when a group goes on to its place even though it has met blue
    keepsOrders(assignment, groupId) {
        if (assignment.status === 'falling back') return true;
        const m = assignment.manoeuvre;
        if (!m) return false;
        if (assignment.status === 'shaping') {
            return !(m.pinMode === 'fight' && this.roleOf(m, groupId) === 'pin');
        }
        return assignment.status === 'executing' && m.startAt !== undefined &&
            gameClock.time < m.startAt.get(groupId);
    }

    roleOf(manoeuvre, groupId) {
        return manoeuvre.elements.find(e => e.ids.includes(groupId))?.role;
    }

    menOf(ids) {
        return ids.flatMap(id => this.lineMembers(id));
    }

    middleOf(men) {
        return {
            x: men.reduce((s, e) => s + e.x, 0) / men.length,
            y: men.reduce((s, e) => s + e.y, 0) / men.length
        };
    }

    nearestOf(list, at) {
        let best = null, distance = Infinity;
        for (const o of list) {
            const d = Math.hypot(o.x - at.x, o.y - at.y);
            if (d < distance) { best = o; distance = d; }
        }
        return best;
    }

    livingOf(objects) {
        return objects.filter(o => !o.isDying && o.health > 0 && (o.crewIds === undefined || o.crewIds.length > 0));
    }

    directionTo(from, to) {
        const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    }

    // A line for some groups at a spot, facing `towards`
    planLine(plans, ids, spot, towards, wing) {
        const dir = this.directionTo(spot, towards);
        const places = lineSlots(spot, dir, ids.map(id => this.lineMembers(id)));
        for (const id of ids) {
            const plan = this.makePlan(spot, dir, places, this.lineMembers(id));
            plan.wing = wing;
            plans.set(id, plan);
        }
    }

    // Where a screening pin should stand: just out of reach of the nearest man
    screenSpot(object, from) {
        const man = this.nearestOf(this.livingOf(object.members), from);
        if (!man) return from;
        const away = this.directionTo(man, from);
        const wanted = object.range + TACTICS.screenMargin;
        const x = man.x + away.x * wanted;
        const y = man.y + away.y * wanted;
        return isBlockedPoint(x, y) ? from : { x, y };
    }

    // Choose a play and hand out the roles. Nothing changes unless a play starts.
    startShaping(assignment, why) {
        const now = gameClock.time;
        if (['defending', 'falling back', 'shaping'].includes(assignment.status)) return false;
        if ((assignment.shapeCount || 0) >= TACTICS.shapeMax) return false;
        if (now - assignment.lastStrikeAt < TACTICS.shapeGap) return false;

        const job = assignment.getCurrentJob();
        const enemy = this.enemyPoint(job);
        if (!enemy) return false;
        const groups = assignment.assignedGroupIds.filter(id => !this.isGathering(id) &&
            aiGroupManager.getGroupStats(id) && this.lineMembers(id).length > 0);
        const size = id => this.lineMembers(id).length;
        const total = groups.reduce((n, id) => n + size(id), 0);
        if (total < TACTICS.shapeMinMen) return false;

        const bodies = blueBodies(enemy.x, enemy.y, TACTICS.fallBackRadius,
            entityManager.entities, cannonManager.cannons);
        const soldiers = bodies.reduce((n, b) => n + b.members.filter(o => o.crewIds === undefined).length, 0);
        const guns = bodies.some(b => b.members.some(o => o.crewIds !== undefined));
        if (soldiers < 5 && !guns) return false;

        const all = this.middleOf(this.menOf(groups));
        const { target, other, isolate } = chooseTarget(bodies, this.jobStrength(assignment), all);
        const object = isolate ? other : target;      // what the pin faces
        const share = isolate ? TACTICS.pinShareIsolate : TACTICS.pinShare;

        // The pin: groups already fighting first, then those nearest to what it faces
        const inContact = id => assignment.groupsInFight.has(id);
        const byPin = [...groups].sort((a, b) => (inContact(b) - inContact(a)) ||
            (Math.hypot(this.groupPosition(a).x - object.x, this.groupPosition(a).y - object.y) -
             Math.hypot(this.groupPosition(b).x - object.x, this.groupPosition(b).y - object.y)));
        const pin = [];
        let pinMen = 0;
        for (const id of byPin) {
            if (pinMen >= total * share) break;
            pin.push(id);
            pinMen += size(id);
        }
        const rest = groups.filter(id => !pin.includes(id));

        let reserve = null;
        if (total >= TACTICS.shapeReserveMen && groups.length >= 4) {
            const far = [...rest].sort((a, b) => {
                const d = id => Math.hypot(this.groupPosition(id).x - target.x, this.groupPosition(id).y - target.y);
                return d(b) - d(a);
            })[0];
            if (far !== undefined && size(far) <= total / 4) reserve = far;
        }
        const free = rest.filter(id => id !== reserve);

        // Where the hooks would go
        const pinAt = this.middleOf(this.menOf(pin));
        const refAngle = isolate ? Math.atan2(other.y - target.y, other.x - target.x)
            : Math.atan2(pinAt.y - target.y, pinAt.x - target.x);
        const hookers = this.menOf(free.length ? free : pin);
        const from = this.middleOf(hookers);
        const speed = hookers.reduce((s, e) => s + e.movement_speed, 0) / hookers.length;
        const count = total >= TACTICS.shapeTwoHooksMen ? 2 : 1;
        const degrees = isolate ? (count === 2 ? 135 : 180) : (count === 2 ? 120 : 135);
        const route = this.getRoute(job.aimX, job.aimY);
        let spots = hookSpots(target, refAngle, from, speed, route, count, degrees * Math.PI / 180);
        if (spots.length === 0) {
            assignment.playTried = true;     // No way round: nothing more to try here
            return false;
        }

        // Each free group goes to the hook it reaches sooner, keeping them even
        const hooks = spots.map(spot => ({ spot, ids: [] }));
        for (const id of free) {
            const at = this.groupPosition(id);
            const order = [...hooks].sort((a, b) =>
                roundDistance(at, a.spot, target) - roundDistance(at, b.spot, target));
            const fewest = Math.min(...hooks.map(h => h.ids.length));
            (order.find(h => h.ids.length <= fewest) || order[0]).ids.push(id);
        }

        // Men split off the pin for a hook that has nobody, or when the pin holds too many
        const splits = [];
        const spare = new Map(pin.map(id => [id, size(id)]));
        const needsMen = hooks.filter(h => h.ids.length === 0);
        if (needsMen.length === 0 && pinMen > total * (share + 0.2)) {
            needsMen.push([...hooks].sort((a, b) => a.ids.reduce((n, id) => n + size(id), 0) -
                b.ids.reduce((n, id) => n + size(id), 0))[0]);
        }
        for (const hook of needsMen) {
            const donor = pin.filter(id => !this.splits.has(id) && !splits.some(s => s.id === id))
                .sort((a, b) => spare.get(b) - spare.get(a))[0];
            if (donor === undefined || spare.get(donor) < TACTICS.elementMinMen * 2) continue;
            const followers = this.lineMembers(donor).filter(e => !e.leader).length;
            const wanted = Math.round(total * (1 - share) / hooks.length);
            const take = Math.min(followers, spare.get(donor) - TACTICS.elementMinMen,
                Math.max(TACTICS.elementMinMen, wanted));
            if (take < TACTICS.elementMinMen) continue;
            splits.push({ id: donor, hook, take });
            spare.set(donor, spare.get(donor) - take);
        }
        const manned = hooks.filter(h => h.ids.length > 0 || splits.some(s => s.hook === h));
        if (manned.length === 0) return false;

        // From here on the play starts
        for (const split of splits) {
            const id = this.splitOff(assignment, split.id, split.hook.spot, split.take);
            if (id !== null) split.hook.ids.push(id);
        }
        const used = manned.filter(h => h.ids.length > 0);
        if (used.length === 0) return false;

        const play = isolate ? 'isolate' : used.length >= 2 ? 'encircle' : 'flank';
        const pinMode = !isolate && !assignment.pressed && pin.some(inContact) ? 'fight' : 'screen';
        const elements = [{ role: 'pin', ids: pin, side: 0 }];
        for (const hook of used) elements.push({ role: 'hook', ids: hook.ids, side: hook.spot.side, spot: hook.spot });
        if (reserve !== null) elements.push({ role: 'reserve', ids: [reserve], side: 0 });

        const plans = new Map();
        const pinSpot = this.screenSpot(object, this.middleOf(this.menOf(pin)));
        if (pinMode === 'screen') this.planLine(plans, pin, pinSpot, object, 'front');
        for (const hook of used) this.planLine(plans, hook.ids, hook.spot, target, 'flank');
        const pinDir = this.directionTo(pinSpot, object);
        if (reserve !== null) {
            this.planLine(plans, [reserve], { x: pinSpot.x - pinDir.x * 150, y: pinSpot.y - pinDir.y * 150 },
                object, 'front');
        }

        const slowest = Math.max(...used.map(h => h.spot.time));
        assignment.manoeuvre = {
            play, pinMode, targetIds: target.members, otherIds: isolate ? other.members : null,
            object, elements, range: object.range, startedAt: now, checkedAt: -Infinity,
            deadline: now + Math.min(TACTICS.shapeTimeout, 1.3 * slowest + 10),
            struckAt: null, pinStart: null, aimedAt: { x: target.x, y: target.y }, choseAt: now,
            pinMen: this.menOf(pin).length, swapped: false, underFire: new Map()
        };
        assignment.approach = { enemy, chosenAt: now, firstReadyAt: null, plans, dir: pinDir };
        assignment.flankRoles = used.flatMap(h => h.ids.map(id => ({ id, side: h.spot.side })));
        assignment.status = 'shaping';
        assignment.shapeCount = (assignment.shapeCount || 0) + 1;
        assignment.playTried = true;
        for (const id of assignment.assignedGroupIds) {
            this.groupOrders.delete(id);
            if (pinMode === 'fight' && pin.includes(id)) continue;
            for (const man of this.lineMembers(id)) man.cancelCaptureMovement();
        }
        console.log(`[AI Coordinator] APPROACH - ${play}, pin ${pinMode} (${why}): ${elements.map(e =>
            `${e.role} G${e.ids.join(' G')}`).join(', ')}`);
        return true;
    }

    // A screening pin keeps just out of reach: it gives ground and follows again
    screenPin(assignment, groupId) {
        const m = assignment.manoeuvre;
        const plan = assignment.approach && assignment.approach.plans.get(groupId);
        const men = this.lineMembers(groupId);
        if (!plan || men.length === 0) return false;
        const at = this.middleOf(men);
        const man = this.nearestOf(this.livingOf(m.object.members), at);
        const offset = plan.offset || { x: 0, y: 0 };
        let spent = false;

        if (m.pinStart === null && this.shareAtPlaces(groupId, plan, offset) >= TACTICS.readyShare) {
            m.pinStart = at;
        }
        if (man) {
            const distance = Math.hypot(at.x - man.x, at.y - man.y);
            const wanted = m.range + TACTICS.screenMargin;
            if (distance < wanted - TACTICS.screenSlackIn || distance > wanted + TACTICS.screenSlackOut) {
                const away = this.directionTo(man, at);
                let x = at.x + away.x * (wanted - distance);
                let y = at.y + away.y * (wanted - distance);
                if (m.pinStart) {
                    const given = Math.hypot(x - m.pinStart.x, y - m.pinStart.y);
                    if (given > TACTICS.screenLeash && distance < wanted) {
                        spent = true;
                        x = m.pinStart.x + (x - m.pinStart.x) * TACTICS.screenLeash / given;
                        y = m.pinStart.y + (y - m.pinStart.y) * TACTICS.screenLeash / given;
                    }
                }
                const next = { x: x - plan.spot.x, y: y - plan.spot.y };
                if (!isBlockedPoint(x, y) && Math.hypot(next.x - offset.x, next.y - offset.y) > 30) {
                    plan.offset = next;
                    plan.dir = { x: -away.x, y: -away.y };
                    plan.orderedAt = -Infinity;
                }
            }
        }
        const now = plan.offset || { x: 0, y: 0 };
        const far = Math.hypot(plan.spot.x + now.x - at.x, plan.spot.y + now.y - at.y) > 200;
        this.orderPlaces(groupId, plan, now, far);
        return spent;
    }

    // New spots for the hooks that are out, keeping who goes where
    respotHooks(assignment, job, target, refAngle) {
        const m = assignment.manoeuvre;
        const hooks = m.elements.filter(e => e.role === 'hook' && this.menOf(e.ids).length > 0);
        const route = this.getRoute(job.aimX, job.aimY);
        for (const hook of hooks) {
            const men = this.menOf(hook.ids);
            const speed = men.reduce((s, e) => s + e.movement_speed, 0) / men.length;
            const found = hookSpots(target, refAngle, this.middleOf(men), speed, route, 2,
                (m.play === 'isolate' ? 135 : 120) * Math.PI / 180);
            const spot = found.find(s => s.side === hook.side) || found[0];
            if (!spot) continue;
            hook.spot = spot;
            hook.side = spot.side;
            this.planLine(assignment.approach.plans, hook.ids, spot, target, 'flank');
        }
    }

    maintainShaping(assignment, job, entityManager) {
        const now = gameClock.time;
        const m = assignment.manoeuvre;
        if (!m) { assignment.status = 'executing'; return; }
        if (now - m.checkedAt < 1) return;
        m.checkedAt = now;

        const approach = assignment.approach;
        const assigned = assignment.assignedGroupIds.filter(id => !this.isGathering(id));
        for (const element of m.elements) {
            element.ids = element.ids.filter(id => assignment.assignedGroupIds.includes(id));
        }
        const pin = m.elements.find(e => e.role === 'pin');

        let target = this.livingOf(m.targetIds);
        if (target.length === 0) {
            const enemy = this.enemyPoint(job);
            const bodies = enemy ? blueBodies(enemy.x, enemy.y, TACTICS.fallBackRadius,
                entityManager.entities, cannonManager.cannons) : [];
            if (bodies.length === 0) { this.strike(assignment, 'no enemy left'); return; }
            const next = chooseTarget(bodies, this.jobStrength(assignment), this.middleOf(this.menOf(assigned))).target;
            m.targetIds = next.members;
            m.object = next;
            m.range = next.range;
            target = next.members;
        }
        const centre = this.middleOf(target);
        const object = this.livingOf(m.object.members);
        if (object.length === 0) { m.object = { members: target, range: m.range }; }
        const facingAt = object.length ? this.middleOf(object) : centre;

        // A group that joins now waits behind the pin
        for (const id of assigned) {
            if (this.lineMembers(id).length === 0 || this.roleOf(m, id)) continue;
            let reserve = m.elements.find(e => e.role === 'reserve');
            if (!reserve) m.elements.push(reserve = { role: 'reserve', ids: [], side: 0 });
            reserve.ids.push(id);
        }

        const pinMen = this.menOf(pin.ids);
        const pinAt = pinMen.length ? this.middleOf(pinMen) : assignment.rallyPoint;
        const pinDir = this.directionTo(pinAt, facingAt);
        approach.dir = pinDir;

        let spent = false;
        for (const groupId of assigned) {
            this.runGuns(assignment, groupId, centre, pinDir);
            if (this.lineMembers(groupId).length === 0) continue;
            const role = this.roleOf(m, groupId);
            let plan = approach.plans.get(groupId);

            if (role === 'pin') {
                if (m.pinMode === 'fight') {
                    if (!assignment.groupsInFight.has(groupId)) this.advanceGroup(assignment, job, groupId, entityManager);
                } else {
                    if (!plan) this.planLine(approach.plans, [groupId], pinAt, facingAt, 'front');
                    spent = this.screenPin(assignment, groupId) || spent;
                }
            } else if (role === 'reserve') {
                const behind = { x: pinAt.x - pinDir.x * 150, y: pinAt.y - pinDir.y * 150 };
                if (!plan) this.planLine(approach.plans, [groupId], behind, facingAt, 'front');
                plan = approach.plans.get(groupId);
                const next = { x: behind.x - plan.spot.x, y: behind.y - plan.spot.y };
                const old = plan.offset || { x: 0, y: 0 };
                if (Math.hypot(next.x - old.x, next.y - old.y) > 50) {
                    plan.offset = next;
                    plan.orderedAt = -Infinity;
                }
                this.orderPlaces(groupId, plan, plan.offset || { x: 0, y: 0 }, false);
            } else if (plan) {
                this.orderPlaces(groupId, plan, { x: 0, y: 0 }, true);
                plan.ready = this.shareAtPlaces(groupId, plan, { x: 0, y: 0 }) >= TACTICS.readyShare;
            }
        }

        // A pin that has lost heavily takes in the reserve
        const reserve = m.elements.find(e => e.role === 'reserve');
        if (reserve && reserve.ids.length && pinMen.length < m.pinMen * 0.6) {
            for (const id of reserve.ids) approach.plans.delete(id);
            pin.ids.push(...reserve.ids);
            reserve.ids = [];
            m.pinMen = this.menOf(pin.ids).length;
        }

        const hooks = m.elements.filter(e => e.role === 'hook' && this.menOf(e.ids).length > 0);
        let why = null;
        if (hooks.length === 0) why = 'no hooks left';
        else if (hooks.every(h => h.ids.every(id => this.lineMembers(id).length === 0 ||
            approach.plans.get(id)?.ready))) why = 'all ready';

        // A hook that has been found doesn't wait to be shot down
        const blue = livingBlueSoldiers(entityManager.entities);
        for (const hook of hooks) {
            const found = this.menOf(hook.ids).some(e =>
                blue.filter(o => Math.hypot(o.x - e.x, o.y - e.y) <= e.weaponRange).length >= 3);
            if (!found) m.underFire.delete(hook);
            else if (!m.underFire.has(hook)) m.underFire.set(hook, now);
            else if (now - m.underFire.get(hook) >= 5) why = why || 'hook found';
        }
        const menNow = this.menOf(assigned).length;
        if (!why && spent) why = 'no more ground to give';
        if (!why && now >= m.deadline) why = 'waited long enough';
        if (!why && menNow < TACTICS.shapeMinMen) why = 'too few left';
        if (why) { this.strike(assignment, why); return; }

        // Blue turns on a hook: that hook holds its attention instead, and the pin goes round
        const sin = target.reduce((s, o) => s + Math.sin(o.heading), 0);
        const cos = target.reduce((s, o) => s + Math.cos(o.heading), 0);
        const facing = Math.atan2(sin, cos);
        const bearing = at => Math.atan2(at.y - centre.y, at.x - centre.x);
        if (!m.swapped && m.pinMode === 'screen' && m.play !== 'isolate' && pinMen.length &&
            angleBetween(facing, bearing(pinAt)) > Math.PI / 2) {
            const faced = hooks.find(h => angleBetween(facing, bearing(this.middleOf(this.menOf(h.ids)))) < Math.PI / 4);
            if (faced) {
                m.swapped = true;
                m.pinStart = null;
                const oldPin = pin.ids;
                pin.ids = faced.ids;
                faced.ids = oldPin;
                m.pinMen = this.menOf(pin.ids).length;
                const holders = this.middleOf(this.menOf(pin.ids));
                this.planLine(approach.plans, pin.ids, this.screenSpot(m.object, holders), facingAt, 'front');
                this.respotHooks(assignment, job, { x: centre.x, y: centre.y }, bearing(holders));
                assignment.flankRoles = m.elements.filter(e => e.role === 'hook')
                    .flatMap(e => e.ids.map(id => ({ id, side: e.side })));
                console.log('[AI Coordinator] Blue turned: pin and hook swap roles');
            }
        }

        if (now - m.choseAt >= 10 && Math.hypot(centre.x - m.aimedAt.x, centre.y - m.aimedAt.y) > 200) {
            m.choseAt = now;
            m.aimedAt = centre;
            const ref = m.otherIds && this.livingOf(m.otherIds).length
                ? this.middleOf(this.livingOf(m.otherIds)) : pinAt;
            this.respotHooks(assignment, job, centre, Math.atan2(ref.y - centre.y, ref.x - centre.x));
        }
    }

    // All close in, timed to arrive together
    strike(assignment, why) {
        const now = gameClock.time;
        const m = assignment.manoeuvre;
        const approach = assignment.approach;
        assignment.status = 'executing';
        assignment.lastStrikeAt = now;
        m.struckAt = now;
        m.startAt = new Map();

        const target = this.livingOf(m.targetIds);
        const times = new Map();
        for (const id of assignment.assignedGroupIds) {
            this.groupOrders.delete(id);
            const men = this.lineMembers(id);
            const role = this.roleOf(m, id);
            if (men.length === 0 || !role || target.length === 0) continue;
            if (role === 'pin' && m.play === 'isolate') continue;
            const at = this.middleOf(men);
            const man = this.nearestOf(target, at);
            const speed = men.reduce((s, e) => s + e.movement_speed, 0) / men.length;
            const range = this.averageRange(men) * TACTICS.attackRangeShare;
            times.set(id, Math.max(0, Math.hypot(man.x - at.x, man.y - at.y) - range) / Math.max(1, speed));
        }

        // The group blue faces most directly goes first
        let faced = null;
        if (target.length) {
            const centre = this.middleOf(target);
            const facing = Math.atan2(target.reduce((s, o) => s + Math.sin(o.heading), 0),
                target.reduce((s, o) => s + Math.cos(o.heading), 0));
            const off = id => {
                const at = this.groupPosition(id);
                return angleBetween(facing, Math.atan2(at.y - centre.y, at.x - centre.x));
            };
            faced = [...times.keys()].filter(id => this.roleOf(m, id) !== 'reserve')
                .sort((a, b) => off(a) - off(b))[0];
        }
        const longest = Math.max(0, ...times.values());
        for (const [id, time] of times) {
            const wait = this.roleOf(m, id) === 'reserve' ? TACTICS.reserveDelay
                : Math.min(TACTICS.strikeMaxWait, longest - time + (id === faced ? 0 : TACTICS.strikeLead));
            m.startAt.set(id, now + wait);
            // A fresh line from where they stand
            if (approach.plans.has(id)) {
                const at = this.groupPosition(id);
                this.planLine(approach.plans, [id], { x: at.x, y: at.y }, this.middleOf(target),
                    approach.plans.get(id).wing);
            }
        }
        if (m.play === 'isolate') {
            for (const id of assignment.assignedGroupIds) {
                if (this.roleOf(m, id) === 'pin') m.startAt.set(id, now + TACTICS.isolateScreen);
            }
        }
        console.log(`[AI Coordinator] ATTACK (${why})`);
    }

    // During a strike: true while a group still waits for its turn
    waitsToStrike(assignment, groupId, entityManager) {
        const m = assignment.manoeuvre;
        if (!m || !m.startAt || !m.startAt.has(groupId)) return false;
        const now = gameClock.time;
        const role = this.roleOf(m, groupId);
        if (now < m.startAt.get(groupId) && role === 'pin' && m.play === 'isolate') {
            // Released early once the other part comes on, or the target is broken
            const range = this.averageRange(this.lineMembers(groupId));
            const others = this.livingOf(m.otherIds || []);
            const close = this.lineMembers(groupId).length === 0 ? 0 : others.filter(o =>
                this.lineMembers(groupId).some(e => Math.hypot(o.x - e.x, o.y - e.y) <= range)).length;
            if (close >= 3 || this.livingOf(m.targetIds).length < m.targetIds.length * 0.25) {
                m.startAt.set(groupId, now);
            }
        }
        if (now >= m.startAt.get(groupId)) {
            m.startAt.delete(groupId);
            this.groupOrders.delete(groupId);
            const plan = assignment.approach && assignment.approach.plans.get(groupId);
            if (plan) plan.orderedAt = -Infinity;
            return false;
        }
        if (role === 'pin' && m.play === 'isolate') this.screenPin(assignment, groupId);
        return true;
    }

    // What an attack goes for: the chosen part of blue for a minute after a strike
    aimFor(assignment, job) {
        const m = assignment.manoeuvre;
        if (m && m.struckAt !== null && gameClock.time - m.struckAt < 60) {
            const target = this.livingOf(m.targetIds);
            if (target.length) {
                const man = this.nearestOf(target, this.middleOf(target));
                return { x: man.x, y: man.y };
            }
        }
        return this.enemyPoint(job);
    }

    // Pressed, and a flag elsewhere is weakly held: one group goes to take it
    startRaid(assignment, entityManager) {
        if (this.raidJobId !== null && this.jobAssignments.has(this.raidJobId)) return;
        if (assignment.status === 'defending' || assignment.status === 'falling back') return;
        const groups = assignment.assignedGroupIds.filter(id => this.lineMembers(id).length > 0);
        const men = groups.reduce((n, id) => n + this.lineMembers(id).length, 0);
        if (men < TACTICS.shapeReserveMen || groups.length < 2) return;
        const at = this.contactPoint(assignment);
        if (!at) return;

        const m = assignment.manoeuvre;
        const force = this.jobStrength(assignment);
        const mayLeave = id => {
            if (assignment.groupsInFight.has(id) || this.isGathering(id)) return false;
            const role = m ? this.roleOf(m, id) : null;
            if (role === 'pin') return false;
            return !(role === 'hook' && !(assignment.status === 'shaping' && gameClock.time - m.startedAt < 10));
        };
        const candidates = groups.filter(mayLeave).sort((a, b) =>
            (m && this.roleOf(m, b) === 'reserve') - (m && this.roleOf(m, a) === 'reserve'));

        for (const job of aiJobsManager.jobs) {
            if (job.type === 'defend' || this.jobAssignments.has(job.id)) continue;
            if (Math.hypot(job.aimX - at.x, job.aimY - at.y) <= TACTICS.fallBackRadius) continue;
            if (!captureObjectiveManager.objectives.some(o => o.faction !== 'red' &&
                    job.tiles.some(t => t.containsPoint(o.x, o.y)))) continue;
            const needed = neededStrength(job, entityManager.entities, cannonManager.cannons);
            const id = candidates.find(gid => {
                const stats = aiGroupManager.getGroupStats(gid);
                if (!stats || stats.entityCount < TACTICS.captureMen) return false;
                const strength = calculateGroupStrength(stats);
                return strength >= needed * TACTICS.forceShare && force - strength >= force * TACTICS.raidKeep;
            });
            if (id === undefined) continue;
            const stats = aiGroupManager.getGroupStats(id);
            this.leaveJob(id, null);
            if (m) for (const element of m.elements) element.ids = element.ids.filter(o => o !== id);
            this.groupOrders.delete(id);
            this.assignForce(job, [stats], needed, [stats]);
            this.raidJobId = job.id;
            console.log(`[AI Coordinator] RAID - group ${id} goes for the flag at (${Math.round(job.aimX)}, ${Math.round(job.aimY)})`);
            return;
        }
    }

    maintainFallBack(assignment, job, entityManager) {
        const now = gameClock.time;
        const { x, y } = assignment.rallyPoint;
        const scatter = rallyScatter(assignment.assignedGroupIds.reduce((n, id) => n + this.lineMembers(id).length, 0));
        let arrived = 0;
        for (const groupId of assignment.assignedGroupIds) {
            const men = this.lineMembers(groupId);
            const near = men.filter(e => Math.hypot(e.x - x, e.y - y) <= 150).length;
            if (men.length === 0 || near >= men.length * TACTICS.readyShare) arrived++;
            issueGroupMovement(groupId, x, y, entityManager, scatter, true);
        }
        if (arrived < assignment.assignedGroupIds.length && now - assignment.fallBackAt < TACTICS.fallBackTimeout) return;

        for (const groupId of assignment.assignedGroupIds) {
            releaseGroupOrder(groupId, entityManager);
            this.groupOrders.delete(groupId);
            this.groupCooldowns.set(groupId, now + TACTICS.fallBackRest);
        }
        this.fallBacks.push({ x: job.aimX, y: job.aimY, until: now + TACTICS.fallBackBan });
        this.jobAssignments.delete(assignment.jobId);
        console.log('[AI Coordinator] Fall back complete');
    }

    // A handful of survivors joins the nearest group that is free or collecting
    mergeSurvivors(entityManager) {
        const isRed = g => !g.isCannonCrewGroup && this.lineMembers(g.id).length > 0 &&
            this.lineMembers(g.id)[0].faction === 'red';
        const freeOrCollecting = id => [...this.jobAssignments.values()]
            .every(a => !a.assignedGroupIds.includes(id) || a.status === 'collecting');

        for (const group of [...entityManager.groups]) {
            if (!entityManager.groups.includes(group) || !isRed(group)) continue;
            const men = this.lineMembers(group.id);
            if (men.length >= TACTICS.survivorMen || this.isGroupInContact(group.id, entityManager)) continue;

            const at = this.groupPosition(group.id);
            const distance = other => {
                const to = this.groupPosition(other.id);
                return Math.hypot(to.x - at.x, to.y - at.y);
            };
            const host = entityManager.groups
                .filter(g => g !== group && isRed(g) && freeOrCollecting(g.id) &&
                    distance(g) <= TACTICS.survivorDistance)
                .sort((a, b) => distance(a) - distance(b))[0];
            if (!host) continue;

            releaseGroupOrder(group.id, entityManager);
            this.mergeInto(group, host);
            this.splits.delete(group.id);
            console.log(`[AI Coordinator] ${men.length} survivor(s) of group ${group.id} join group ${host.id}`);
        }
    }

    // ========================================================================
    // Rally Point Selection
    // ========================================================================

    // How far from the job to gather: no further back than the nearest group already is
    gatherDistance(job, groups) {
        const nearest = Math.min(...groups.map(g =>
            coordinatorCalculateDistance(g.avgX, g.avgY, job.aimX, job.aimY)));
        return Math.max(TACTICS.forwardAssembly, Math.min(TACTICS.assemblyDistance, nearest - 50));
    }

    selectRallyPoint(job, assignedGroups, minDistance = TACTICS.assemblyDistance) {
        const candidates = [];

        // Minimum distance from job target: 110% of typical weapon range
        // This ensures units reach rally before locking onto enemies
        const minDistanceFromJob = minDistance;

        // Route to the target, used to reject rally points that cannot reach it
        const route = this.getRoute(job.aimX, job.aimY);

        // Search tiles at distance 2-6 from job center (expanded range to find far enough tiles)
        for (let distance = 2; distance <= 6; distance++) {
            for (let dy = -distance; dy <= distance; dy++) {
                for (let dx = -distance; dx <= distance; dx++) {
                    // Only check perimeter (not interior already checked)
                    if (Math.abs(dx) < distance && Math.abs(dy) < distance) continue;

                    const tile = heatmapManager.getTile(
                        job.centerTile.gridX + dx,
                        job.centerTile.gridY + dy
                    );
                    if (!tile) continue;

                    // Check actual pixel distance from rally point to job center
                    const pixelDistToJob = coordinatorCalculateDistance(
                        tile.centerX, tile.centerY,
                        job.centerTile.centerX, job.centerTile.centerY
                    );

                    // Skip if too close - units would lock onto enemies before reaching rally
                    if (pixelDistToJob < minDistanceFromJob) continue;

                    if (isBlockedPoint(tile.centerX, tile.centerY)) continue;
                    if (route && !Number.isFinite(route.getCost(tile.centerX, tile.centerY))) continue;
                    if (threatMap.levelAt(tile.centerX, tile.centerY) >= 2) continue;

                    const safety = this.evaluateTileSafety(tile);
                    if (safety > 0.5) {
                        candidates.push({ tile, safety, distance, pixelDistToJob });
                    }
                }
            }
        }

        if (candidates.length === 0) {
            return this.findFallbackRallyPoint(job, assignedGroups, minDistance);
        }

        // Select best rally point
        let best = candidates[0];
        let bestScore = -Infinity;

        const avgGroupX = assignedGroups.reduce((sum, g) => sum + g.avgX, 0) / assignedGroups.length;
        const avgGroupY = assignedGroups.reduce((sum, g) => sum + g.avgY, 0) / assignedGroups.length;

        for (const rally of candidates) {
            let score = rally.safety * 100;

            // Prefer tiles that are just beyond minimum distance (not too far)
            // Ideal distance is minDistanceFromJob + 50px buffer
            const idealDist = minDistanceFromJob + 50;
            const distanceBonus = 1.0 - Math.abs(rally.pixelDistToJob - idealDist) / 200;
            score += distanceBonus * 30;

            // Prefer rally points closer to groups (minimize travel)
            const centralityDist = coordinatorCalculateDistance(
                rally.tile.centerX, rally.tile.centerY,
                avgGroupX, avgGroupY
            );
            score -= centralityDist / 50;

            if (score > bestScore) {
                bestScore = score;
                best = rally;
            }
        }

        return {
            x: best.tile.centerX,
            y: best.tile.centerY,
            gridX: best.tile.gridX,
            gridY: best.tile.gridY
        };
    }

    evaluateTileSafety(tile) {
        let safety = 1.0;

        // Major safety penalties
        if (tile.dangerZone) safety -= 0.8;
        if (tile.faction === 'blue') safety -= 0.4;

        // Check neighboring tiles for safety buffer
        const neighbors = heatmapManager.getNeighbors(tile.gridX, tile.gridY);
        let dangerousNeighbors = 0;
        for (const neighbor of neighbors) {
            if (neighbor.dangerZone) dangerousNeighbors++;
        }
        safety -= dangerousNeighbors * 0.1;

        return Math.max(safety, 0.0);
    }

    findFallbackRallyPoint(job, assignedGroups, minDistance = TACTICS.assemblyDistance) {
        // Use average group position as fallback, but ensure minimum distance from job
        const avgX = assignedGroups.reduce((sum, g) => sum + g.avgX, 0) / assignedGroups.length;
        const avgY = assignedGroups.reduce((sum, g) => sum + g.avgY, 0) / assignedGroups.length;

        const minDistanceFromJob = minDistance;

        // Check if group position is already far enough from job
        const distToJob = coordinatorCalculateDistance(avgX, avgY, job.centerTile.centerX, job.centerTile.centerY);

        let rallyX = avgX;
        let rallyY = avgY;

        if (distToJob < minDistanceFromJob) {
            // Group is too close - push rally point away from job
            const dx = avgX - job.centerTile.centerX;
            const dy = avgY - job.centerTile.centerY;
            const angle = Math.atan2(dy, dx);

            // Place rally at minimum safe distance in direction away from job
            rallyX = job.centerTile.centerX + Math.cos(angle) * minDistanceFromJob;
            rallyY = job.centerTile.centerY + Math.sin(angle) * minDistanceFromJob;
        }

        // Try to get tile at position for grid coordinates
        let gridX = 0, gridY = 0;
        if (typeof heatmapManager.getTileAtWorldPos === 'function') {
            const tile = heatmapManager.getTileAtWorldPos(rallyX, rallyY);
            if (tile) {
                gridX = tile.gridX;
                gridY = tile.gridY;
            }
        }

        return {
            x: rallyX,
            y: rallyY,
            gridX: gridX,
            gridY: gridY
        };
    }

    // ========================================================================
    // Phase Execution
    // ========================================================================

    updatePhases(deltaTime, entityManager) {
        const currentTime = gameClock.time;

        for (const [key, assignment] of this.jobAssignments) {
            const job = assignment.getCurrentJob();
            if (!job) continue;

            // A target that has moved far needs a new rally point (only while collecting)
            if (assignment.status === 'collecting' && coordinatorCalculateDistance(
                    job.aimX, job.aimY, assignment.rallyAim.x, assignment.rallyAim.y) > 500) {
                const groupStats = assignment.assignedGroupIds
                    .map(id => aiGroupManager.getGroupStats(id))
                    .filter(stats => stats !== null);
                if (groupStats.length > 0) {
                    assignment.rallyPoint = this.selectRallyPoint(job, groupStats,
                        this.gatherDistance(job, groupStats));
                    assignment.rallyAim = { x: job.aimX, y: job.aimY };
                    assignment.groupsAtRally.clear();
                    assignment.musterStartTime = null;
                    assignment.arrivedStrength = 0;
                }
            }

            switch (assignment.status) {
                case 'collecting':
                    this.executeRallyPhase(assignment, entityManager, currentTime);
                    break;
                case 'mustered':
                    this.executeAdvancePhase(assignment, job, entityManager);
                    break;
                case 'approaching':
                    this.maintainApproach(assignment, job, entityManager);
                    break;
                case 'shaping':
                    this.maintainShaping(assignment, job, entityManager);
                    break;
                case 'executing':
                    this.maintainAdvance(assignment, job, entityManager);
                    break;
                case 'defending':
                    this.maintainDefence(assignment, job, entityManager);
                    break;
                case 'falling back':
                    this.maintainFallBack(assignment, job, entityManager);
                    break;
            }
        }
    }

    executeRallyPhase(assignment, entityManager, currentTime) {
        const RALLY_RADIUS = 100;
        const scatter = rallyScatter(assignment.assignedGroupIds.reduce((n, id) => n + this.lineMembers(id).length, 0));

        for (const groupId of assignment.assignedGroupIds) {
            const stats = aiGroupManager.getGroupStats(groupId);
            if (!stats) continue;

            const distanceToRally = coordinatorCalculateDistance(
                stats.avgX, stats.avgY,
                assignment.rallyPoint.x, assignment.rallyPoint.y
            );

            // Stragglers don't hold back the group: 70% of its members close by is enough
            const group = entityManager.groups.find(g => g.id === groupId);
            const members = group
                ? group.getEntities(entityManager).filter(e => !e.isDying && e.health > 0)
                : [];
            const nearRally = members.filter(e => coordinatorCalculateDistance(
                e.x, e.y, assignment.rallyPoint.x, assignment.rallyPoint.y) <= 150).length;

            if (distanceToRally < RALLY_RADIUS ||
                (members.length > 0 && nearRally >= members.length * 0.7)) {
                // Group has arrived at rally point
                if (!assignment.groupsAtRally.has(groupId)) {
                    assignment.groupsAtRally.add(groupId);
                    console.log(`[AI Coordinator] Group ${groupId} arrived at rally (${assignment.groupsAtRally.size}/${assignment.assignedGroupIds.length})`);
                }
            }

            // Arrival counts for every group, but don't order those inFight or gathering
            if (assignment.groupsInFight.has(groupId) || this.isGathering(groupId)) {
                continue;
            }

            // Keep moving toward rally (with scatter)
            issueGroupMovement(groupId, assignment.rallyPoint.x, assignment.rallyPoint.y, entityManager, scatter, true);
        }

        // Check muster conditions
        if (this.checkMusterConditions(assignment, currentTime)) {
            assignment.status = 'mustered';
            console.log(`[AI Coordinator] Force mustered (${assignment.groupsAtRally.size} groups, ${Math.floor(assignment.arrivedStrength)} strength), ready to advance`);
        }
    }

    checkMusterConditions(assignment, currentTime) {
        // Recalculate arrived strength from living groups actually at rally
        assignment.arrivedStrength = 0;
        for (const groupId of assignment.groupsAtRally) {
            const gs = aiGroupManager.getGroupStats(groupId);
            if (gs) assignment.arrivedStrength += calculateGroupStrength(gs);
        }

        // Every assigned group is at the rally point: advance, whatever else holds
        if (assignment.assignedGroupIds.length > 0 &&
            assignment.assignedGroupIds.every(id => assignment.groupsAtRally.has(id))) {
            return true;
        }

        // Otherwise the strength threshold must be met (90%)
        const hasMinimumStrength = assignment.arrivedStrength >= assignment.requiredStrength * 0.9;

        // Start timeout on first arrival
        if (assignment.groupsAtRally.size > 0 && assignment.musterStartTime === null) {
            assignment.musterStartTime = currentTime;
        }

        // Check timeout - but ONLY advance if strength threshold is also met
        if (assignment.musterStartTime !== null) {
            const waitTime = currentTime - assignment.musterStartTime;
            if (waitTime > assignment.musterTimeout && hasMinimumStrength) {
                console.log(`[AI Coordinator] Muster timeout (${waitTime.toFixed(1)}s) + strength met, advancing with ${assignment.groupsAtRally.size} available groups`);
                return true;
            }
        }

        const hasMultipleGroups = assignment.groupsAtRally.size >= 2;

        return hasMinimumStrength && hasMultipleGroups;
    }

    executeAdvancePhase(assignment, job, entityManager) {
        // Against living blue troops: form up first. Unguarded flags, and fights
        // already under way, go straight in.
        const enemy = this.enemyPoint(job);
        const inContact = assignment.assignedGroupIds.some(id => assignment.groupsInFight.has(id));
        assignment.approach = null;
        if (enemy && !inContact) {
            const groups = assignment.assignedGroupIds.filter(id => !this.isGathering(id));
            const men = groups.reduce((n, id) => n + this.lineMembers(id).length, 0);
            // A big force, or a weak one, doesn't walk in at the front
            if ((men >= TACTICS.shapeTwoHooksMen ||
                    this.jobStrength(assignment) < assignment.requiredStrength * TACTICS.forceMinimum) &&
                this.startShaping(assignment, 'attack')) return;
            if (this.startApproach(assignment, enemy)) return;
        }

        console.log(`[AI Coordinator] COORDINATED ADVANCE - ${assignment.groupsAtRally.size} groups moving to target`);

        for (const groupId of assignment.assignedGroupIds) {
            // Skip movement for groups that are inFight or gathering
            if (assignment.groupsInFight.has(groupId) || this.isGathering(groupId)) {
                continue;
            }

            // Only advance groups that are at rally
            if (!assignment.groupsAtRally.has(groupId)) continue;

            this.advanceGroup(assignment, job, groupId, entityManager);
        }

        assignment.status = 'executing';
    }

    maintainAdvance(assignment, job, entityManager) {
        // Reissue movement for all assigned groups (including reinforcements that joined mid-execution)
        for (const groupId of assignment.assignedGroupIds) {
            // A group still waiting for its strike time keeps its orders
            if (this.waitsToStrike(assignment, groupId, entityManager)) continue;

            // Skip movement for groups that are inFight or gathering
            if (assignment.groupsInFight.has(groupId) || this.isGathering(groupId)) {
                const plan = assignment.approach && assignment.approach.plans.get(groupId);
                if (plan && assignment.groupsInFight.has(groupId)) plan.broken = true;
                continue;
            }

            this.advanceGroup(assignment, job, groupId, entityManager);
        }
    }

    // ========================================================================
    // Cleanup
    // ========================================================================

    // A job is over when its area holds no living blue unit or cannon and no
    // objective that red doesn't own (checked against the game as it is now)
    isJobOver(job, entityManager) {
        if (job.type === 'defend') {
            // Over when the flag is lost, or no blue has been near for a while
            const flag = job.objective;
            if (flag.faction !== 'red' || !captureObjectiveManager.objectives.includes(flag)) return true;
            const near = blueAround(flag.x, flag.y, TACTICS.defenceEndRadius,
                entityManager.entities, cannonManager.cannons);
            const now = gameClock.time;
            if (near.soldiers.length > 0 || near.cannons.length > 0) job.quietSince = null;
            else if (job.quietSince == null) job.quietSince = now;
            return job.quietSince != null && now - job.quietSince >= TACTICS.defenceEndTime;
        }

        const inArea = o => job.tiles.some(tile => tile.containsPoint(o.x, o.y));
        const isBlue = o => !o.isDying && o.faction === 'blue' && inArea(o);

        return !entityManager.entities.some(isBlue) &&
            !cannonManager.cannons.some(isBlue) &&
            !captureObjectiveManager.objectives.some(o => o.faction !== 'red' && inArea(o));
    }

    cleanupAssignments(entityManager) {
        for (const [key, assignment] of this.jobAssignments) {
            const job = assignment.getCurrentJob();

            if (this.isJobOver(job, entityManager)) {
                const until = gameClock.time + this.jobEndCooldown;
                for (const groupId of assignment.assignedGroupIds) {
                    releaseGroupOrder(groupId, entityManager);
                    this.groupOrders.delete(groupId);
                    this.groupCooldowns.set(groupId, until);
                }
                this.jobAssignments.delete(key);
                console.log(`[AI Coordinator] Assignment removed (job DONE - area cleared)`);
                continue;
            }

            assignment.targetGridX = job.centerTile.gridX;
            assignment.targetGridY = job.centerTile.gridY;

            // Remove dead groups from assignment
            assignment.assignedGroupIds = assignment.assignedGroupIds.filter(id =>
                aiGroupManager.getGroupStats(id) !== null
            );

            assignment.groupsAtRally = new Set(
                [...assignment.groupsAtRally].filter(id =>
                    assignment.assignedGroupIds.includes(id)
                )
            );

            // Also clean up groupsInFight
            assignment.groupsInFight = new Set(
                [...assignment.groupsInFight].filter(id =>
                    assignment.assignedGroupIds.includes(id)
                )
            );

            // Recalculate arrivedStrength from living groups at rally
            assignment.arrivedStrength = 0;
            for (const groupId of assignment.groupsAtRally) {
                const gs = aiGroupManager.getGroupStats(groupId);
                if (gs) assignment.arrivedStrength += calculateGroupStrength(gs);
            }

            // Remove if all groups dead
            if (assignment.assignedGroupIds.length === 0) {
                this.jobAssignments.delete(key);
                console.log(`[AI Coordinator] Assignment removed (all groups destroyed)`);
            }
        }
    }

    // ========================================================================
    // Get assigned groups for a job (used by AIJobsManager for debug display)
    // ========================================================================

    getAssignedGroupsForJob(jobId) {
        const assignment = this.jobAssignments.get(jobId);
        if (!assignment) return { groups: [], inFightGroups: [] };

        return {
            groups: [...assignment.assignedGroupIds],
            inFightGroups: [...assignment.groupsInFight],
            status: assignment.status
        };
    }

    // ========================================================================
    // Debug Visualization
    // ========================================================================

    draw(ctx, camera) {
        if (!this.debugEnabled) return;

        for (const [key, assignment] of this.jobAssignments) {
            if (!assignment.rallyPoint) continue;

            const rallyX = assignment.rallyPoint.x - camera.x;
            const rallyY = assignment.rallyPoint.y - camera.y;

            ctx.save();

            // Draw rally point circle (gold, dashed)
            ctx.strokeStyle = '#FFD700';
            ctx.lineWidth = 3;
            ctx.setLineDash([10, 5]);

            ctx.beginPath();
            ctx.arc(rallyX, rallyY, 80, 0, Math.PI * 2);
            ctx.stroke();

            // Draw rally flag marker
            ctx.fillStyle = '#FFD700';
            ctx.setLineDash([]);
            ctx.fillRect(rallyX - 2, rallyY - 40, 4, 40);  // Flag pole

            // Flag triangle
            ctx.beginPath();
            ctx.moveTo(rallyX, rallyY - 40);
            ctx.lineTo(rallyX + 20, rallyY - 30);
            ctx.lineTo(rallyX, rallyY - 20);
            ctx.fill();

            // Status text
            ctx.font = 'bold 12px Arial';
            ctx.fillStyle = '#FFFFFF';
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 3;

            const inFightCount = assignment.groupsInFight.size;
            const statusText = `${assignment.groupsAtRally.size}/${assignment.assignedGroupIds.length} ready [${assignment.status}]${inFightCount > 0 ? ` (${inFightCount} fighting)` : ''}`;
            ctx.strokeText(statusText, rallyX + 25, rallyY);
            ctx.fillText(statusText, rallyX + 25, rallyY);

            // Phase-specific visualization
            if (assignment.status === 'collecting') {
                // Draw lines from groups to rally (faded yellow, red for inFight)
                ctx.lineWidth = 2;
                ctx.setLineDash([5, 5]);
                ctx.globalAlpha = 0.4;

                for (const groupId of assignment.assignedGroupIds) {
                    const stats = aiGroupManager.getGroupStats(groupId);
                    if (!stats) continue;

                    const groupX = stats.avgX - camera.x;
                    const groupY = stats.avgY - camera.y;

                    // Use red for inFight groups, yellow for others
                    ctx.strokeStyle = assignment.groupsInFight.has(groupId) ? '#FF4444' : '#FFD700';

                    ctx.beginPath();
                    ctx.moveTo(groupX, groupY);
                    ctx.lineTo(rallyX, rallyY);
                    ctx.stroke();
                }
            } else if (assignment.status !== 'collecting') {
                // Draw advance arrow to target (bold red)
                const job = assignment.getCurrentJob();
                if (job) {
                    const targetX = job.centerTile.centerX - camera.x;
                    const targetY = job.centerTile.centerY - camera.y;

                    ctx.strokeStyle = '#FF6B6B';
                    ctx.lineWidth = 4;
                    ctx.setLineDash([10, 5]);
                    ctx.globalAlpha = 0.8;

                    ctx.beginPath();
                    ctx.moveTo(rallyX, rallyY);
                    ctx.lineTo(targetX, targetY);
                    ctx.stroke();

                    // Arrowhead
                    const angle = Math.atan2(targetY - rallyY, targetX - rallyX);
                    const arrowSize = 20;

                    ctx.fillStyle = '#FF6B6B';
                    ctx.setLineDash([]);
                    ctx.beginPath();
                    ctx.moveTo(targetX, targetY);
                    ctx.lineTo(
                        targetX - arrowSize * Math.cos(angle - Math.PI / 6),
                        targetY - arrowSize * Math.sin(angle - Math.PI / 6)
                    );
                    ctx.lineTo(
                        targetX - arrowSize * Math.cos(angle + Math.PI / 6),
                        targetY - arrowSize * Math.sin(angle + Math.PI / 6)
                    );
                    ctx.fill();
                }
            }

            // Line in front of a defended flag
            if (assignment.defence) {
                ctx.setLineDash([]);
                ctx.fillStyle = '#00E5FF';
                for (const plan of assignment.defence.plans.values()) {
                    for (const place of plan.places.values()) {
                        ctx.fillRect(place.x - camera.x - 1, place.y - camera.y - 1, 2, 2);
                    }
                }
            }

            // The play, each group's role and the body it is after
            const play = assignment.manoeuvre;
            if (play) {
                ctx.setLineDash([]);
                ctx.fillStyle = '#FFFFFF';
                const label = (text, x, y) => { ctx.strokeText(text, x, y); ctx.fillText(text, x, y); };
                label(`${play.play}, pin ${play.pinMode}`, rallyX + 25, rallyY + 16);
                for (const element of play.elements) {
                    for (const groupId of element.ids) {
                        const stats = aiGroupManager.getGroupStats(groupId);
                        if (stats) label(element.role, stats.avgX - camera.x, stats.avgY - camera.y - 24);
                    }
                }
                const target = this.livingOf(play.targetIds);
                if (target.length) {
                    const middle = this.middleOf(target);
                    ctx.strokeStyle = '#FF3333';
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.arc(middle.x - camera.x, middle.y - camera.y,
                        Math.max(30, ...target.map(o => Math.hypot(o.x - middle.x, o.y - middle.y))), 0, Math.PI * 2);
                    ctx.stroke();
                }
            }

            // Forming-up spots and where each group's route ends
            if (assignment.approach) {
                ctx.setLineDash([]);
                ctx.fillStyle = '#00E5FF';
                for (const [groupId, plan] of assignment.approach.plans) {
                    const x = plan.spot.x - camera.x;
                    const y = plan.spot.y - camera.y;
                    ctx.fillRect(x - 5, y - 5, 10, 10);
                    ctx.fillText(`G${groupId} ${plan.wing || 'front'} [${assignment.status}]`, x + 8, y);
                    for (const place of plan.places.values()) {
                        const off = plan.offset && assignment.status === 'executing' ? plan.offset : { x: 0, y: 0 };
                        ctx.fillRect(place.x + off.x - camera.x - 1, place.y + off.y - camera.y - 1, 2, 2);
                    }
                }
            }

            ctx.restore();
        }
    }
}

// Create singleton instance
const aiAssignmentCoordinator = new AIAssignmentCoordinator();
