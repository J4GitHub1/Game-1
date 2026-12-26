// ai-manoeuvre.js
// Stateless helpers for red's manoeuvres: strengths around a point, blue seen as
// bodies of men, the choice of a target and the spots for hooks.

// Red around a point: the mirror of blueAround
function redAround(x, y, radius, allEntities, allCannons) {
    const near = o => Math.hypot(o.x - x, o.y - y) <= radius;
    const soldiers = allEntities.filter(e => !e.isDying && e.health > 0 && e.faction === 'red' && near(e));
    const cannons = allCannons.filter(c => !c.isDying && c.health > 0 && c.faction === 'red' &&
        c.crewIds.length > 0 && near(c));
    return {
        soldiers,
        cannons,
        strength: soldiers.reduce((s, e) => s + soldierStrength(e), 0) +
            cannons.reduce((s, c) => s + cannonStrength(c), 0)
    };
}

function bodyOf(members) {
    const n = members.length;
    const x = members.reduce((s, m) => s + m.x, 0) / n;
    const y = members.reduce((s, m) => s + m.y, 0) / n;
    const isGun = m => m.crewIds !== undefined;
    return {
        members,
        x,
        y,
        radius: Math.max(...members.map(m => Math.hypot(m.x - x, m.y - y))),
        strength: members.reduce((s, m) => s + (isGun(m) ? cannonStrength(m) : soldierStrength(m)), 0),
        facing: Math.atan2(members.reduce((s, m) => s + Math.sin(m.heading), 0),
            members.reduce((s, m) => s + Math.cos(m.heading), 0)),
        // A gun's range is left out: a screening force can't stand outside it anyway
        range: Math.max(20, ...members.filter(m => !isGun(m)).map(m => m.weaponRange))
    };
}

function nearestGap(a, b) {
    let best = Infinity;
    for (const m of a) for (const o of b) best = Math.min(best, Math.hypot(m.x - o.x, m.y - o.y));
    return best;
}

// A long line with enough men is cut once, at its widest gap near the middle
function cutLongLine(members) {
    if (members.length < 16) return [members];
    const n = members.length;
    const x = members.reduce((s, m) => s + m.x, 0) / n;
    const y = members.reduce((s, m) => s + m.y, 0) / n;
    let xx = 0, yy = 0, xy = 0;
    for (const m of members) {
        xx += (m.x - x) * (m.x - x);
        yy += (m.y - y) * (m.y - y);
        xy += (m.x - x) * (m.y - y);
    }
    const axis = 0.5 * Math.atan2(2 * xy, xx - yy);
    const along = m => (m.x - x) * Math.cos(axis) + (m.y - y) * Math.sin(axis);
    const sorted = [...members].sort((a, b) => along(a) - along(b));
    const low = along(sorted[0]);
    const length = along(sorted[n - 1]) - low;
    if (length <= TACTICS.bodyLongLine) return [members];
    let cut = -1, widest = -1;
    for (let i = 1; i < n; i++) {
        const middle = (along(sorted[i - 1]) + along(sorted[i])) / 2 - low;
        if (middle < length * 0.2 || middle > length * 0.8) continue;
        const gap = along(sorted[i]) - along(sorted[i - 1]);
        // Equal gaps: the one nearest the middle
        const score = gap - Math.abs(middle - length / 2) / length * 0.001;
        if (score > widest) { widest = score; cut = i; }
    }
    return cut < 0 ? [members] : [sorted.slice(0, cut), sorted.slice(cut)];
}

// Living blue soldiers and crewed cannons near a point, as bodies of men
function blueBodies(x, y, radius, allEntities, allCannons) {
    const near = o => Math.hypot(o.x - x, o.y - y) <= radius;
    const all = [...livingBlueSoldiers(allEntities).filter(near), ...crewedBlueCannons(allCannons).filter(near)];
    const size = TACTICS.bodyLink;
    const cells = new Map();
    const key = (cx, cy) => cx * 100000 + cy;
    all.forEach((m, i) => {
        const k = key(Math.floor(m.x / size), Math.floor(m.y / size));
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(i);
    });
    const parent = all.map((_, i) => i);
    const root = i => {
        while (parent[i] !== i) i = parent[i] = parent[parent[i]];
        return i;
    };
    all.forEach((m, i) => {
        const cx = Math.floor(m.x / size), cy = Math.floor(m.y / size);
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (const j of cells.get(key(cx + dx, cy + dy)) || []) {
                    if (j > i && Math.hypot(all[j].x - m.x, all[j].y - m.y) <= size) parent[root(j)] = root(i);
                }
            }
        }
    });
    const groups = new Map();
    all.forEach((m, i) => {
        const r = root(i);
        if (!groups.has(r)) groups.set(r, []);
        groups.get(r).push(m);
    });

    const big = [...groups.values()].filter(g => g.length >= TACTICS.bodyMinMen);
    const strays = [];
    for (const small of [...groups.values()].filter(g => g.length < TACTICS.bodyMinMen)) {
        let best = null, bestGap = 300;
        for (const body of big) {
            const gap = nearestGap(small, body);
            if (gap <= bestGap) { best = body; bestGap = gap; }
        }
        if (best) best.push(...small);
        else strays.push(small);
    }
    const bodies = big.flatMap(cutLongLine).map(bodyOf);
    return bodies.length ? bodies : strays.map(bodyOf);
}

// The body to go for, whether it can be cut off from the rest, and the strongest other
function chooseTarget(bodies, force, from) {
    const total = bodies.reduce((s, b) => s + b.strength, 0);
    let candidates = bodies.filter(b => b.strength >= total * 0.1);
    if (candidates.length === 0) candidates = bodies;
    let best = null;
    for (const body of candidates) {
        let support = 0;
        for (const other of bodies) {
            if (other === body) continue;
            const gap = nearestGap(body.members, other.members);
            support += other.strength * (gap <= TACTICS.bodySupportNear ? 1 : gap <= TACTICS.bodySupportFar ? 0.5 : 0);
        }
        const score = TACTICS.advantageWeight * Math.min(force / (body.strength + support), 3) + body.strength / total -
            Math.hypot(body.x - from.x, body.y - from.y) / 1200;
        if (!best || score > best.score) best = { body, score };
    }
    const target = best.body;
    const other = bodies.filter(b => b !== target).sort((a, b) => b.strength - a.strength)[0] || null;
    return { target, other, isolate: !!other && target.strength <= total * TACTICS.isolateShare };
}

// Walking distance to a spot on the far side, keeping out of range of the centre
function roundDistance(from, spot, centre) {
    const dx = spot.x - from.x, dy = spot.y - from.y;
    const t = Math.max(0, Math.min(1, ((centre.x - from.x) * dx + (centre.y - from.y) * dy) / (dx * dx + dy * dy || 1)));
    let distance = Math.hypot(dx, dy);
    if (Math.hypot(from.x + dx * t - centre.x, from.y + dy * t - centre.y) < 410) {
        const r1 = Math.hypot(from.x - centre.x, from.y - centre.y);
        const r2 = Math.hypot(spot.x - centre.x, spot.y - centre.y);
        const angle = angleBetween(Math.atan2(from.y - centre.y, from.x - centre.x),
            Math.atan2(spot.y - centre.y, spot.x - centre.x));
        distance = Math.max(distance, Math.abs(r1 - r2) + angle * Math.min(r1, r2));
    }
    return isStraightLineClear(from.x, from.y, spot.x, spot.y) ? distance : distance * 1.3;
}

// Spots from which to strike a body at `centre`. refAngle is where its attention is
// held. With count 2, the best on each side (a side without one is closed to us).
function hookSpots(centre, refAngle, from, speed, route, count, ideal) {
    const best = { '1': null, '-1': null };
    for (const spot of spotCandidates(centre, route)) {
        const offset = Math.atan2(Math.sin(spot.angle - refAngle), Math.cos(spot.angle - refAngle));
        if (Math.abs(offset) < 75 * Math.PI / 180) continue;
        const side = offset >= 0 ? 1 : -1;
        const time = roundDistance(from, spot, centre) / Math.max(1, speed);
        // Far spots cost extra: from there the hook arrives long after the fight has started
        const score = -Math.abs(Math.abs(offset) - ideal) / (Math.PI / 6) - time / 15 + (spot.level === 0 ? 1 : 0) -
            Math.max(0, spot.distance - TACTICS.hookNear) / TACTICS.hookFarPenalty;
        if (!best[side] || score > best[side].score) best[side] = { x: spot.x, y: spot.y, side, time, score };
    }
    const found = [best['1'], best['-1']].filter(s => s);
    return count >= 2 ? found : found.sort((a, b) => b.score - a.score).slice(0, 1);
}
