// ai-tactics.js
// Tactical helpers for the red AI: the threat map that careful routes avoid.

const TACTICS = {
    // Threat map
    threatCellSize: 50,            // px
    threatDangerMargin: 150,       // px beyond a blue soldier's weapon range that still counts as level 2
    threatDangerMinimum: 410,      // px, a soldier's level 2 is never smaller than this
    threatCannonMargin: 60,        // px beyond a blue cannon's range that still counts as level 2
    threatSightRange: 1000,        // px, how far blue watches (level 1)
    threatSightAngle: 145 * Math.PI / 180,
    threatCannonAngle: 160 * Math.PI / 180,  // view of a cannon: its level 2 covers only this
    threatDangerCost: 6,           // route step cost multiplier on level 2
    threatSeenCost: 2.5,           // route step cost multiplier on level 1

    // Careful routes
    carefulRouteStore: 6,          // fields kept, least recently used dropped
    carefulRouteMaxAge: 20,        // s before a field may be rebuilt for a changed threat map
    routeCellsPerFrame: 12000,     // slice size while building a field
    routeArriveDistance: 150,      // px, a careful route is followed until this close

    // Contact
    contactHitMemory: 3,           // s after being hit
    contactRangeFactor: 1.3,       // x own weapon range
    contactHold: 4,                // s without any reason before contact ends
    contactCheckInterval: 0.2,     // s between checks

    // Assembly and forming up
    assemblyDistance: 1200,        // px from the job, beyond sight range
    spotDirections: 16,
    spotMinDistance: 400,          // px from the enemy point
    spotMaxDistance: 1000,
    spotDistanceStep: 100,
    spotClearLine: 300,            // px, clear line needed at the end of the attack
    spotHiddenPoints: 3,           // out of sight
    spotDistancePenalty: 100,      // px per point lost, from the enemy point
    spotHeightPoints: 0.15,        // per metre above the enemy
    spotHeightLimit: 13,           // m, either way
    spotWalkPenalty: 300,          // px of walking per point lost

    // Line formation
    lineSpacing: 16,
    lineMinSpacing: 12,
    lineMaxWidth: 400,
    lineTwoRankLimit: 40,          // men; above this 3 ranks
    placeArrived: 15,              // px, a man this close is at his place

    // Timing and attack
    readyShare: 0.7,
    readyDistance: 40,             // px from his place
    readyTimeout: 120,             // s after the first group is ready
    respotEnemyMove: 500,          // px the enemy point may move before new spots
    respotMinGap: 15,              // s
    attackRangeShare: 0.8,         // line stops at this share of weapon range

    // Guns
    gunRangeShare: 0.85,           // of range: where the gun's spot is, and how near a target stops it
    gunHitMemory: 3,               // s; a gun just hit stops for any target in range
    gunMinAngle: 30 * Math.PI / 180,  // off the front group's line of attack
    gunNoTargetTime: 10,           // s without a target before a new spot
    gunWaitTime: 20,               // s, infantry waits for a gun only if it is this close

    // Flanking
    flankMinDistance: 350,         // px from the enemy point
    flankMaxDistance: 900,
    flankRearPoints: 4,            // 0 where blue faces, up to this in its rear
    flankSidePoints: 2,            // 90 to 135 degrees off the front group's direction
    flankHiddenPoints: 1,
    flankExtraPenalty: 15,         // s of extra walking per point lost
    flankMaxExtra: 90,             // s longer than the front group at most
    flankMinMen: 8,
    flankTwoStrength: 1.5,         // x needed strength, for two flanks (3+ groups)
    flankSplitMen: 20,             // one group this big is split...
    flankSplitStrength: 1.1,       // ...if it has this much of the needed strength
    flankSplitShare: 0.4,
    flankDetour: 50,               // s a small group may lose by going round
    flankLead: 4,                  // s the front reaches firing range before the flank
    flankTurnAngle: 145 * Math.PI / 360,  // blue turned to face the spot: within this...
    flankTurnBy: 20 * Math.PI / 180,      // ...after turning at least this much towards it
    frontSeparation: 60 * Math.PI / 180,  // between two groups that can't flank
    mergeDistance: 700,            // px, a split-off group rejoins within this

    // Judging strength
    rifleRange: 260,               // px; a soldier's damage counts by range / this
    rangeFactorMin: 0.75,
    rangeFactorMax: 1.5,
    cannonDps: { light: 25, heavy: 45, mortar: 12 },  // at full crew
    cannonCrew: 5,
    ringShare: 0.5,                // of blue in the ring of tiles around a job

    // Choosing targets
    attackJobs: 5,
    forceShare: 1.2,               // of needed strength sent
    forceMinimum: 0.9,             // under this with every group, not now
    forceCap: 1.5,
    travelOffset: 60,              // s
    emptyJobMen: 8,                // group sent to a job without blue
    captureMen: 5,

    // Defending
    defenceJobs: 2,
    defenceMinBlue: 5,             // soldiers, or a crewed cannon
    defenceWatch: 900,             // px
    defenceSlack: 20,              // s later than blue a defender may arrive
    defenceStrength: 0.7,          // of blue's, or nobody goes
    defenceFront: 80,              // px in front of the flag
    defenceLeash: 500,             // px
    defenceEndRadius: 1100,        // px
    defenceEndTime: 10,            // s without blue

    // Falling back
    fallBackAfter: 20,             // s of contact
    fallBackCheck: 5,              // s
    fallBackRadius: 900,           // px
    fallBackMinBlue: 5,
    fallBackRest: 15,              // s the groups rest after arriving
    fallBackBan: 60,               // s the job needs a stronger force
    fallBackBanStrength: 1.3,
    fallBackTimeout: 120,          // s to reach the assembly point at most
    fallBackSameJob: 500,          // px, a job this near counts as the same one

    // Manoeuvre
    pressedRatio: 0.9,             // red / blue strength under this: pressed
    pressedEndRatio: 1.1,          // ...until above this
    hopelessRatio: 0.3,            // under this twice, after a play: fall back
    fallBackGap: 180,              // s before the same group may fall back again
    fallBackDistance: 700,         // px from the target
    forwardAssembly: 700,          // px, nearest a gathering point may be
    bodyLink: 100,                 // px, men this close belong to one body
    bodyMinMen: 3,
    bodyLongLine: 520,             // px, a longer body is cut in two
    bodySupportNear: 260,          // px, other bodies count fully as support
    bodySupportFar: 520,           // px, ...or half
    advantageWeight: 2,            // local advantage against sheer size, when picking a body
    isolateShare: 0.6,             // a part of blue at most this large can be isolated
    shapeMinMen: 16,
    shapeTwoHooksMen: 24,
    shapeReserveMen: 40,
    elementMinMen: 8,              // smallest hook
    pinShare: 0.4,
    pinShareIsolate: 0.3,
    reserveShare: 0.15,
    shapeContact: 6,               // s of contact before a play may start
    shapeGap: 40,                  // s after a strike before another play
    shapeMax: 3,                   // plays per job
    shapeTimeout: 150,             // s, longest shaping
    hookNear: 500,                 // px from the body, a hook's spot costs nothing extra up to here
    hookFarPenalty: 100,           // px further out per point lost
    screenMargin: 60,              // px beyond blue soldiers' range
    screenSlackIn: 40,
    screenSlackOut: 120,           // the pin moves only outside this band
    screenLeash: 1000,              // px, most ground the pin gives
    strikeLead: 4,                 // s the group blue faces arrives this much earlier
    strikeMaxWait: 20,             // s
    isolateScreen: 45,             // s the pin goes on screening after the strike
    reserveDelay: 10,              // s after the strike
    raidKeep: 0.7,                 // share of strength that must stay

    // Survivors
    survivorMen: 5,
    survivorDistance: 1200         // px
};

class ThreatMap {
    constructor() {
        this.cellSize = TACTICS.threatCellSize;
        this.cols = 0;
        this.rows = 0;
        this.levels = null;        // 0 safe, 1 seen, 2 in weapon range
        this.rearOnly = null;      // level 1 that comes only from the back of a blue cannon
        this.version = 0;          // bumped when the levels change
        this.empty = true;
        this.wallCache = { image: null, cells: null, cols: 0 };
    }

    // Is there a wall at this point? (cached per 10 px cell)
    isWall(x, y) {
        if (typeof TerrainManager === 'undefined' || typeof terrainImageData === 'undefined' || !terrainImageData) return false;
        const cache = this.wallCache;
        if (cache.image !== terrainImageData) {
            cache.image = terrainImageData;
            cache.cols = Math.ceil(MAP_WIDTH / 10);
            cache.cells = new Uint8Array(cache.cols * Math.ceil(MAP_HEIGHT / 10));
        }
        const col = Math.floor(x / 10);
        const row = Math.floor(y / 10);
        const index = row * cache.cols + col;
        if (index < 0 || index >= cache.cells.length) return false;
        if (cache.cells[index] === 0) {
            cache.cells[index] = TerrainManager.getTerrainType(col * 10 + 5, row * 10 + 5) === 'wall' ? 2 : 1;
        }
        return cache.cells[index] === 2;
    }

    noWallBetween(x1, y1, x2, y2) {
        const samples = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 10);
        for (let i = 1; i <= samples; i++) {
            const t = i / samples;
            if (this.isWall(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return false;
        }
        return true;
    }

    // One source per heatmap tile with living blue soldiers, one per crewed blue cannon
    findSources(allEntities, allCannons) {
        const tiles = new Map();
        for (const entity of allEntities) {
            if (entity.isDying || entity.health <= 0 || entity.faction !== 'blue') continue;
            const tile = heatmapManager.getTileAtWorldPos(entity.x, entity.y);
            if (!tile) continue;
            let entry = tiles.get(tile);
            if (!entry) tiles.set(tile, entry = { x: 0, y: 0, count: 0, range: 0, heading: 0 });
            entry.x += entity.x;
            entry.y += entity.y;
            entry.count++;
            entry.range = Math.max(entry.range, entity.weaponRange);
        }

        const sources = [];
        for (const [tile, entry] of tiles) {
            sources.push({
                x: entry.x / entry.count,
                y: entry.y / entry.count,
                heading: tile.calculateAverageBlueFacing(allEntities, allCannons),
                range: entry.range,
                cannon: false
            });
        }
        for (const cannon of allCannons) {
            if (cannon.isDying || cannon.faction !== 'blue' || cannon.crewIds.length === 0) continue;
            sources.push({ x: cannon.x, y: cannon.y, heading: cannon.heading, range: cannon.weaponRange, cannon: true });
        }
        return sources;
    }

    rebuild(allEntities, allCannons) {
        const size = this.cellSize;
        const cols = Math.ceil(MAP_WIDTH / size);
        const rows = Math.ceil(MAP_HEIGHT / size);
        const levels = new Uint8Array(cols * rows);
        const rearOnly = new Uint8Array(cols * rows);
        let empty = true;

        for (const source of this.findSources(allEntities, allCannons)) {
            const danger = source.cannon
                ? source.range + TACTICS.threatCannonMargin
                : Math.max(TACTICS.threatDangerMinimum, source.range + TACTICS.threatDangerMargin);
            const reach = Math.max(TACTICS.threatSightRange, danger);
            const firstCol = Math.max(0, Math.floor((source.x - reach) / size));
            const lastCol = Math.min(cols - 1, Math.floor((source.x + reach) / size));
            const firstRow = Math.max(0, Math.floor((source.y - reach) / size));
            const lastRow = Math.min(rows - 1, Math.floor((source.y + reach) / size));

            for (let row = firstRow; row <= lastRow; row++) {
                for (let col = firstCol; col <= lastCol; col++) {
                    const x = (col + 0.5) * size;
                    const y = (row + 0.5) * size;
                    const distance = Math.hypot(x - source.x, y - source.y);
                    if (distance > reach) continue;

                    const angle = Math.atan2(y - source.y, x - source.x) - source.heading;
                    const off = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));
                    let level = 0;
                    let rear = false;
                    if (distance <= danger && (!source.cannon || off <= TACTICS.threatCannonAngle / 2)) {
                        level = 2;
                    } else if (distance <= TACTICS.threatSightRange && off <= TACTICS.threatSightAngle / 2) {
                        level = 1;
                    } else if (source.cannon && distance <= source.range) {
                        level = 1;      // Behind a cannon: it must turn before it can fire
                        rear = true;
                    }

                    const index = row * cols + col;
                    if (level === 0 || level < levels[index]) continue;
                    if (level === levels[index] && (rear || !rearOnly[index])) continue;
                    if (!this.noWallBetween(source.x, source.y, x, y)) continue;
                    levels[index] = level;
                    rearOnly[index] = rear ? 1 : 0;
                    empty = false;
                }
            }
        }

        const old = this.levels;
        if (!old || old.length !== levels.length || levels.some((level, i) => level !== old[i])) this.version++;
        this.cols = cols;
        this.rows = rows;
        this.levels = levels;
        this.rearOnly = rearOnly;
        this.empty = empty;
    }

    indexAt(x, y) {
        const col = Math.floor(x / this.cellSize);
        const row = Math.floor(y / this.cellSize);
        if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return -1;
        return row * this.cols + col;
    }

    levelAt(x, y) {
        const index = this.levels ? this.indexAt(x, y) : -1;
        return index < 0 ? 0 : this.levels[index];
    }

    // Step cost by position, frozen at this moment (a field is built over several frames)
    costFunction() {
        const levels = this.levels;
        const cols = this.cols;
        const size = this.cellSize;
        const costs = [1, TACTICS.threatSeenCost, TACTICS.threatDangerCost];
        return (x, y) => costs[levels[Math.floor(y / size) * cols + Math.floor(x / size)] || 0];
    }
}

const threatMap = new ThreatMap();

// ----------------------------------------------------------------------------
// Forming-up spots and lines
// ----------------------------------------------------------------------------

function walkDistance(x1, y1, x2, y2) {
    const distance = Math.hypot(x2 - x1, y2 - y1);
    return isStraightLineClear(x1, y1, x2, y2) ? distance : distance * 1.3;
}

function heightAt(x, y) {
    return typeof TerrainManager !== 'undefined' ? TerrainManager.getHeightAt(x, y) : 0;
}

// Points on rings around the enemy point from which an attack can be started
function spotCandidates(enemy, route) {
    const spots = [];
    for (let i = 0; i < TACTICS.spotDirections; i++) {
        const angle = (i / TACTICS.spotDirections) * Math.PI * 2;
        for (let r = TACTICS.spotMinDistance; r <= TACTICS.spotMaxDistance; r += TACTICS.spotDistanceStep) {
            const x = enemy.x + Math.cos(angle) * r;
            const y = enemy.y + Math.sin(angle) * r;
            if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT || isBlockedPoint(x, y)) continue;
            if (route && !Number.isFinite(route.getCost(x, y))) continue;
            const level = threatMap.levelAt(x, y);
            if (level >= 2) continue;
            const clear = Math.min(r, TACTICS.spotClearLine);
            if (!isStraightLineClear(enemy.x + Math.cos(angle) * clear, enemy.y + Math.sin(angle) * clear,
                    enemy.x, enemy.y)) continue;
            spots.push({ x, y, angle, distance: r, level });
        }
    }
    return spots;
}

// Angle between two directions, 0 to PI
function angleBetween(a, b) {
    return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

// Where the blue troops in a job's area look, or null
function blueFacing(job, allEntities, allCannons) {
    let sin = 0, cos = 0, count = 0;
    for (const o of [...allEntities, ...allCannons]) {
        if (o.isDying || o.faction !== 'blue' || !job.tiles.some(t => t.containsPoint(o.x, o.y))) continue;
        sin += Math.sin(o.heading);
        cos += Math.cos(o.heading);
        count++;
    }
    return count ? Math.atan2(sin / count, cos / count) : null;
}

// Best spot for a force standing at `from`, or null.
// options.holdAttention: there is a flank, so this force should be seen but out of range
// options.apartFrom: keep this far (angle) from another group's direction
function findFormUpSpot(enemy, from, route, options = {}) {
    const enemyHeight = heightAt(enemy.x, enemy.y);
    let best = null;
    for (const spot of spotCandidates(enemy, route)) {
        const rise = Math.max(-TACTICS.spotHeightLimit,
            Math.min(TACTICS.spotHeightLimit, heightAt(spot.x, spot.y) - enemyHeight));
        if (options.apartFrom !== undefined &&
            angleBetween(spot.angle, options.apartFrom) < TACTICS.frontSeparation) continue;
        // Seen from the back of a cannon is still within its range, so no points for that
        const wanted = options.holdAttention
            ? spot.level === 1 && !threatMap.rearOnly[threatMap.indexAt(spot.x, spot.y)]
            : spot.level === 0;
        const score = (wanted ? TACTICS.spotHiddenPoints : 0)
            - spot.distance / TACTICS.spotDistancePenalty
            + rise * TACTICS.spotHeightPoints
            - walkDistance(from.x, from.y, spot.x, spot.y) / TACTICS.spotWalkPenalty;
        if (!best || score > best.score) best = { x: spot.x, y: spot.y, score };
    }
    return best;
}

// Places for the men of one or more groups in a line at `spot`, facing the enemy
// along dir. Each group stands together. Returns a Map of unit id -> place.
// setBack moves the whole line further from the enemy.
function lineSlots(spot, dir, groupsOfMen, setBack = 0) {
    const axis = { x: -dir.y, y: dir.x };
    const along = man => (man.x - spot.x) * axis.x + (man.y - spot.y) * axis.y;
    const mean = men => men.reduce((sum, man) => sum + along(man), 0) / men.length;

    // Sorted along the line so that nobody has to cross
    const men = groupsOfMen.filter(g => g.length > 0)
        .sort((a, b) => mean(a) - mean(b))
        .flatMap(g => [...g].sort((a, b) => along(a) - along(b)));

    const places = new Map();
    if (men.length === 0) return places;

    const ranks = men.length <= TACTICS.lineTwoRankLimit ? 2 : 3;
    const files = Math.ceil(men.length / ranks);
    let spacing = TACTICS.lineSpacing;
    if (files > 1 && (files - 1) * spacing > TACTICS.lineMaxWidth) {
        spacing = Math.max(TACTICS.lineMinSpacing, TACTICS.lineMaxWidth / (files - 1));
    }

    men.forEach((man, i) => {
        const file = Math.floor(i / ranks);
        const rank = i % ranks;
        const side = (file - (files - 1) / 2) * spacing;
        const back = setBack + rank * spacing;
        places.set(man.id, fitPlace(spot,
            spot.x + axis.x * side - dir.x * back,
            spot.y + axis.y * side - dir.y * back));
    });
    return places;
}

// A blocked place, or one with no clear line to the middle, is moved towards the middle
function fitPlace(middle, x, y) {
    for (let t = 0; t <= 0.75; t += 0.25) {
        const px = x + (middle.x - x) * t;
        const py = y + (middle.y - y) * t;
        if (!isBlockedPoint(px, py) && isStraightLineClear(px, py, middle.x, middle.y)) return { x: px, y: py };
    }
    return pickScatterSpot(middle.x, middle.y, 40);
}

// Where a gun should stand: in range with a clear line, off to the side of the attack
function findGunSpot(enemy, cannon, attackDir, route) {
    const radius = cannon.weaponRange * TACTICS.gunRangeShare;
    const back = Math.atan2(-attackDir.y, -attackDir.x);   // from the enemy towards the front
    let best = null;
    for (let i = 0; i < 24; i++) {
        const angle = (i / 24) * Math.PI * 2;
        const off = Math.abs(Math.atan2(Math.sin(angle - back), Math.cos(angle - back)));
        if (off < TACTICS.gunMinAngle - 0.001) continue;
        const x = enemy.x + Math.cos(angle) * radius;
        const y = enemy.y + Math.sin(angle) * radius;
        if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT || isBlockedPoint(x, y)) continue;
        if (route && !Number.isFinite(route.getCost(x, y))) continue;
        if (!threatMap.noWallBetween(x, y, enemy.x, enemy.y)) continue;
        const score = -walkDistance(cannon.x, cannon.y, x, y) - off * 200;
        if (!best || score > best.score) best = { x, y, score };
    }
    return best;
}

// ----------------------------------------------------------------------------
// Flanking
// ----------------------------------------------------------------------------

// Spot to strike from the side or rear: a flank tile near the job whose arrow points
// into it. `front` is the front group's spot, `frontTime` its walking time in seconds.
// side (+1 or -1) restricts the spot to one side of the front group's direction.
// Returns { x, y, extra } (extra = seconds longer than the front group) or null.
function findFlankSpot(job, enemy, facing, from, speed, front, frontTime, route, side = 0) {
    const frontAngle = Math.atan2(front.y - enemy.y, front.x - enemy.x);
    let best = null;
    for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) < 2) continue;
            const tile = heatmapManager.getTile(job.centerTile.gridX + dx, job.centerTile.gridY + dy);
            if (!tile || !tile.flankOption || !tile.arrowTarget) continue;
            if (!job.tiles.some(t => t.gridX === tile.arrowTarget.gridX && t.gridY === tile.arrowTarget.gridY)) continue;

            const x = tile.centerX;
            const y = tile.centerY;
            const distance = Math.hypot(x - enemy.x, y - enemy.y);
            if (distance < TACTICS.flankMinDistance || distance > TACTICS.flankMaxDistance) continue;
            if (isBlockedPoint(x, y) || threatMap.levelAt(x, y) >= 2) continue;
            if (route && !Number.isFinite(route.getCost(x, y))) continue;

            const angle = Math.atan2(y - enemy.y, x - enemy.x);
            if (side && Math.sign(Math.sin(angle - frontAngle)) !== side) continue;
            const extra = walkDistance(from.x, from.y, x, y) / Math.max(1, speed) - frontTime;
            if (extra > TACTICS.flankMaxExtra) continue;

            const offFront = angleBetween(angle, frontAngle);
            const score = (facing === null ? 0 : angleBetween(angle, facing) / Math.PI * TACTICS.flankRearPoints)
                + (offFront >= Math.PI / 2 && offFront <= Math.PI * 0.75 ? TACTICS.flankSidePoints : 0)
                + (threatMap.levelAt(x, y) === 0 ? TACTICS.flankHiddenPoints : 0)
                - extra / TACTICS.flankExtraPenalty;
            if (!best || score > best.score) best = { x, y, extra, score };
        }
    }
    return best;
}

// ----------------------------------------------------------------------------
// Judging strength (the same estimate for both sides)
// ----------------------------------------------------------------------------

function soldierStrength(soldier) {
    const range = Math.max(TACTICS.rangeFactorMin,
        Math.min(TACTICS.rangeFactorMax, soldier.weaponRange / TACTICS.rifleRange));
    return soldier.health + 10 * (soldier.damagePerSecond || 0) * range;
}

function cannonStrength(cannon) {
    return cannon.health + 10 * (TACTICS.cannonDps[cannon.type] || 0) * cannon.crewIds.length / TACTICS.cannonCrew;
}

const livingBlueSoldiers = allEntities =>
    allEntities.filter(e => !e.isDying && e.health > 0 && e.faction === 'blue');
const crewedBlueCannons = allCannons =>
    allCannons.filter(c => !c.isDying && c.health > 0 && c.faction === 'blue' && c.crewIds.length > 0);

// Everything blue in the job's 3 x 3 tiles plus half of the ring around them
function neededStrength(job, allEntities, allCannons) {
    let total = 0;
    const add = (object, strength) => {
        const tile = heatmapManager.getTileAtWorldPos(object.x, object.y);
        if (!tile) return;
        const distance = Math.max(Math.abs(tile.gridX - job.centerTile.gridX),
            Math.abs(tile.gridY - job.centerTile.gridY));
        if (distance <= 1) total += strength;
        else if (distance === 2) total += strength * TACTICS.ringShare;
    };
    for (const soldier of livingBlueSoldiers(allEntities)) add(soldier, soldierStrength(soldier));
    for (const cannon of crewedBlueCannons(allCannons)) add(cannon, cannonStrength(cannon));
    return total;
}

// Blue around a point: strength, soldiers, crewed cannons
function blueAround(x, y, radius, allEntities, allCannons) {
    const near = o => Math.hypot(o.x - x, o.y - y) <= radius;
    const soldiers = livingBlueSoldiers(allEntities).filter(near);
    const cannons = crewedBlueCannons(allCannons).filter(near);
    return {
        soldiers,
        cannons,
        strength: soldiers.reduce((s, e) => s + soldierStrength(e), 0) +
            cannons.reduce((s, c) => s + cannonStrength(c), 0)
    };
}
