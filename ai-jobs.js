// AI Jobs System - Identifies top 3 most valuable tactical targets

class AIJob {
    static nextId = 0;

    constructor(centerTile) {
        this.id = AIJob.nextId++;  // Stays with the job for life
        this.type = 'attack';      // or 'defend'
        this.worth = 0;            // Value of what there is to attack
        this.objective = null;     // The flag a defence job guards
        this.centerTile = centerTile;
        this.aimX = centerTile.centerX;  // Exact spot groups are sent to
        this.aimY = centerTile.centerY;
        this.enemyX = null;              // Blue unit or cannon to attack, if any
        this.enemyY = null;
        this.tiles = [];           // 9 tiles in 3x3 area
        this.tileNames = '';       // Formatted tile coordinates
        this.value = 0;            // Sum of all tile scores
        this.objectiveCount = 0;   // Capturable objectives in area
        this.blueUnitCount = 0;    // Blue units (entities + cannons)
        this.totalHP = 0;          // Aggregated HP of blue units
        this.totalDPS = 0;         // Aggregated DPS of blue units
        this.flankable = false;    // Any of 40 surrounding tiles has flankOption
    }
}

class AIJobsManager {
    constructor() {
        this.jobs = [];            // Top 3 AIJob objects
        this.updateTimer = 0;
        this.updateInterval = 5.0; // Update every 5 seconds
    }

    // Main update method called from game loop
    updateAll(deltaTime, allEntities, allCannons, allObjectives) {
        this.updateTimer += deltaTime;

        if (this.updateTimer < this.updateInterval) {
            return;
        }
        this.updateTimer = 0;

        // Check if heatmap manager exists
        if (typeof heatmapManager === 'undefined') {
            return;
        }

        const values = this.findTileValues(allEntities, allCannons, allObjectives);
        const assignedIds = new Set();
        if (typeof aiAssignmentCoordinator !== 'undefined') {
            for (const assignment of aiAssignmentCoordinator.jobAssignments.values()) {
                assignedIds.add(assignment.jobId);
            }
        }

        // Keep every job the coordinator is working on, following its targets.
        // Defence jobs stay on their flag.
        const kept = [];
        for (const job of this.jobs) {
            if (job.type === 'defend' || !assignedIds.has(job.id)) continue;

            let best = null;
            for (const [tile, value] of values) {
                if (this.tileDistance(tile, job.centerTile) > 2) continue;
                if (kept.some(k => this.tileDistance(tile, k.centerTile) <= 2)) continue;
                if (!best || value > best.value) best = { tile, value };
            }
            if (!best) continue;

            const current = values.get(job.centerTile) || 0;
            const currentTaken = kept.some(k => this.tileDistance(job.centerTile, k.centerTile) <= 2);
            if (current <= 0 || currentTaken || best.value > current * 1.5) {
                job.centerTile = best.tile;
            }
            kept.push(job);
        }

        // Fill up to the number of from the highest-valued tiles
        const ranked = [...values].sort((a, b) => b[1] - a[1]);
        for (const [tile] of ranked) {
            if (kept.length >= TACTICS.attackJobs) break;
            if (kept.some(k => this.tileDistance(tile, k.centerTile) < 3)) continue;
            kept.push(new AIJob(tile));
        }

        for (const job of kept) {
            this.calculateJobStats(job, allEntities, allCannons, allObjectives);
            this.calculateAimPoint(job, allEntities, allCannons, allObjectives);
            const enemy = this.findEnemyPoint(job, allEntities, allCannons);
            job.enemyX = enemy ? enemy.x : null;
            job.enemyY = enemy ? enemy.y : null;
            job.worth = job.tiles.reduce((sum, tile) => sum + (values.get(tile) || 0), 0);
        }

        // Jobs exist only where blue units or non-red objectives exist
        const defences = this.jobs.filter(job => job.type === 'defend');
        this.jobs = kept.filter(job => job.blueUnitCount > 0 || job.objectiveCount > 0).concat(defences);
        this.updateDefenceJobs(allEntities, allCannons, allObjectives);
    }

    // A defence job for a red flag that blue is closing on or taking back
    updateDefenceJobs(allEntities, allCannons, allObjectives) {
        const assigned = typeof aiAssignmentCoordinator !== 'undefined'
            ? aiAssignmentCoordinator.jobAssignments : new Map();
        const threatened = objective => {
            if (objective.faction !== 'red' || !allObjectives.includes(objective)) return false;
            const blue = blueAround(objective.x, objective.y, TACTICS.defenceWatch, allEntities, allCannons);
            const beingUndone = objective.captureProgress > -0.99 &&
                livingBlueSoldiers(allEntities).some(e =>
                    Math.hypot(e.x - objective.x, e.y - objective.y) <= objective.capture_radius);
            return blue.soldiers.length >= TACTICS.defenceMinBlue || blue.cannons.length > 0 || beingUndone;
        };

        let jobs = this.jobs.filter(job => job.type === 'defend' &&
            (assigned.has(job.id) || threatened(job.objective)));
        for (const objective of allObjectives) {
            if (jobs.length >= TACTICS.defenceJobs) break;
            if (jobs.some(job => job.objective === objective) || !threatened(objective)) continue;
            const tile = heatmapManager.getTileAtWorldPos(objective.x, objective.y);
            if (!tile) continue;
            const job = new AIJob(tile);
            job.type = 'defend';
            job.objective = objective;
            jobs.push(job);
        }
        for (const job of jobs) {
            this.calculateJobStats(job, allEntities, allCannons, allObjectives);
            job.aimX = job.objective.x;
            job.aimY = job.objective.y;
        }
        this.jobs = this.jobs.filter(job => job.type !== 'defend').concat(jobs);
    }

    // Value of every tile that has something to attack (tile -> value)
    findTileValues(allEntities, allCannons, allObjectives) {
        const values = new Map();
        const add = (x, y, value) => {
            const tile = heatmapManager.getTileAtWorldPos(x, y);
            if (tile) values.set(tile, (values.get(tile) || 0) + value);
        };

        for (const obj of allObjectives) {
            if (obj.faction !== 'red') add(obj.x, obj.y, obj.objective_type === 'none' ? 20 : 10);
        }
        for (const cannon of allCannons) {
            if (!cannon.isDying && cannon.faction === 'blue') add(cannon.x, cannon.y, 10);
        }
        for (const entity of allEntities) {
            if (!entity.isDying && entity.faction === 'blue') add(entity.x, entity.y, entity.mounted ? 1 : 0.5);
        }
        return values;
    }

    // Distance between two tiles in tiles (diagonals count as 1)
    tileDistance(a, b) {
        return Math.max(Math.abs(a.gridX - b.gridX), Math.abs(a.gridY - b.gridY));
    }

    // Aim at a real position: a capturable objective, otherwise a blue unit.
    // A tile centre could be inside a wall.
    calculateAimPoint(job, allEntities, allCannons, allObjectives) {
        const inArea = o => job.tiles.some(tile => tile.containsPoint(o.x, o.y));
        const nearest = (list, x, y) => list.reduce((best, o) =>
            !best || Math.hypot(o.x - x, o.y - y) < Math.hypot(best.x - x, best.y - y) ? o : best, null);

        let target = nearest(
            allObjectives.filter(o => o.faction !== 'red' && inArea(o)),
            job.centerTile.centerX, job.centerTile.centerY);

        if (!target) {
            const blue = [...allEntities, ...allCannons].filter(o =>
                !o.isDying && o.faction === 'blue' && inArea(o));
            if (blue.length === 0) return;
            const midX = blue.reduce((sum, o) => sum + o.x, 0) / blue.length;
            const midY = blue.reduce((sum, o) => sum + o.y, 0) / blue.length;
            target = nearest(blue, midX, midY);
        }

        job.aimX = target.x;
        job.aimY = target.y;
    }

    // The blue unit or cannon nearest the middle of the blue force in the job's area,
    // or null when there is none
    findEnemyPoint(job, allEntities, allCannons) {
        const inArea = o => job.tiles.some(tile => tile.containsPoint(o.x, o.y));
        const blue = [...allEntities, ...allCannons].filter(o =>
            !o.isDying && o.health > 0 && o.faction === 'blue' && inArea(o));
        if (blue.length === 0) return null;

        const midX = blue.reduce((sum, o) => sum + o.x, 0) / blue.length;
        const midY = blue.reduce((sum, o) => sum + o.y, 0) / blue.length;
        const best = blue.reduce((a, b) =>
            Math.hypot(b.x - midX, b.y - midY) < Math.hypot(a.x - midX, a.y - midY) ? b : a);
        return { x: best.x, y: best.y };
    }

    // Find top 3 highest-score tiles (with minimum separation)
    findTopTiles() {
        const allTiles = [];
        for (let y = 0; y < heatmapManager.gridSize; y++) {
            for (let x = 0; x < heatmapManager.gridSize; x++) {
                allTiles.push(heatmapManager.tiles[y][x]);
            }
        }

        // Sort by score descending
        allTiles.sort((a, b) => b.score - a.score);

        // Get top 3, ensuring they don't overlap (at least 3 tiles apart)
        const selected = [];
        for (const tile of allTiles) {
            if (selected.length >= 3) break;

            // Check if too close to already selected tiles
            const tooClose = selected.some(s =>
                Math.abs(s.gridX - tile.gridX) < 3 &&
                Math.abs(s.gridY - tile.gridY) < 3
            );

            if (!tooClose) {
                selected.push(tile);
            }
        }

        return selected;
    }

    // Calculate all stats for a job's 3x3 area
    calculateJobStats(job, allEntities, allCannons, allObjectives) {
        const cx = job.centerTile.gridX;
        const cy = job.centerTile.gridY;

        // Collect 3x3 tiles
        job.tiles = [];
        job.value = 0;
        const tileLabels = [];

        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const tile = heatmapManager.getTile(cx + dx, cy + dy);
                if (tile) {
                    job.tiles.push(tile);
                    job.value += tile.score;
                    tileLabels.push(`${cx + dx},${cy + dy}`);
                }
            }
        }
        job.tileNames = tileLabels.join(', ');

        // Count objectives, blue units, HP, DPS
        job.objectiveCount = 0;
        job.blueUnitCount = 0;
        job.totalHP = 0;
        job.totalDPS = 0;

        for (const tile of job.tiles) {
            // Count capturable objectives (not red-owned)
            for (const obj of allObjectives) {
                if (obj.faction !== 'red' && tile.containsPoint(obj.x, obj.y)) {
                    job.objectiveCount++;
                }
            }

            // Count blue entities
            for (const entity of allEntities) {
                if (!entity.isDying && entity.faction === 'blue' &&
                    tile.containsPoint(entity.x, entity.y)) {
                    job.blueUnitCount++;
                    job.totalHP += entity.health;
                    job.totalDPS += entity.damagePerSecond || 0;
                }
            }

            // Count blue cannons
            for (const cannon of allCannons) {
                if (!cannon.isDying && cannon.faction === 'blue' &&
                    tile.containsPoint(cannon.x, cannon.y)) {
                    job.blueUnitCount++;
                    job.totalHP += cannon.health || 0;
                    // Cannons have different DPS - could add if needed
                }
            }
        }

        // Check flankable (40 surrounding tiles at distance 2-3)
        job.flankable = this.checkFlankable(cx, cy);
    }

    // Check if any of the 40 indirectly surrounding tiles is flankable
    checkFlankable(centerX, centerY) {
        // Check tiles at Chebyshev distance 2 and 3 (40 tiles total)
        for (let dy = -3; dy <= 3; dy++) {
            for (let dx = -3; dx <= 3; dx++) {
                const dist = Math.max(Math.abs(dx), Math.abs(dy));
                if (dist < 2) continue; // Skip inner 3x3 (distance 0-1)

                const tile = heatmapManager.getTile(centerX + dx, centerY + dy);
                if (tile && tile.flankOption) {
                    return true;
                }
            }
        }
        return false;
    }

    // Draw debug display centered on left side of screen
    draw(ctx, canvas) {
        if (this.jobs.length === 0) return;

        ctx.save();

        // Calculate panel height and center vertically (80px per job to fit assigned groups line)
        const panelHeight = 30 + this.jobs.length * 80;
        const panelY = (canvas.height - panelHeight) / 2;

        // Semi-transparent background for readability
        ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
        ctx.fillRect(5, panelY, 450, panelHeight);

        // Title
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 14px Arial';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText('AI JOBS:', 10, panelY + 10);

        // Job details
        ctx.font = '12px Arial';
        let y = panelY + 30;

        for (let i = 0; i < this.jobs.length; i++) {
            const job = this.jobs[i];
            const flankText = job.flankable ? 'TRUE' : 'FALSE';

            // Job header (gold)
            ctx.fillStyle = '#FFD700';
            ctx.fillText(
                `Job ${i + 1} (Value: ${job.value}):`,
                10, y
            );

            // Job details (white)
            ctx.fillStyle = '#FFFFFF';
            ctx.fillText(
                `Eliminate ${job.blueUnitCount} troops, capture ${job.objectiveCount} objectives`,
                20, y + 15
            );
            ctx.fillText(
                `Tiles: ${job.tileNames}`,
                20, y + 30
            );
            ctx.fillText(
                `HP: ${Math.floor(job.totalHP)} | DPS: ${job.totalDPS.toFixed(1)} | Flankable: ${flankText}`,
                20, y + 45
            );

            // Get assigned groups from coordinator (if available)
            if (typeof aiAssignmentCoordinator !== 'undefined') {
                const assignmentInfo = aiAssignmentCoordinator.getAssignedGroupsForJob(job.id);

                if (assignmentInfo.groups.length > 0) {
                    // Build group list with inFight status
                    const groupStrings = assignmentInfo.groups.map(gId => {
                        const inFight = assignmentInfo.inFightGroups.includes(gId);
                        return inFight ? `G${gId}*` : `G${gId}`;
                    });

                    ctx.fillStyle = '#90EE90'; // Light green for assigned groups
                    ctx.fillText(
                        `Assigned: [${groupStrings.join(', ')}] (${assignmentInfo.status})`,
                        20, y + 60
                    );
                } else {
                    ctx.fillStyle = '#888888'; // Gray for unassigned
                    ctx.fillText(
                        `Assigned: none`,
                        20, y + 60
                    );
                }
            }

            y += 80;
        }

        ctx.restore();
    }
}

// Singleton instance
const aiJobsManager = new AIJobsManager();
