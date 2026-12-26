// Capturable Objective System
// Objectives that can be captured by teams (flags, artillery, etc.)

class CaptureObjective {
    static nextId = 0;

    constructor(x, y, options = {}) {
        this.id = CaptureObjective.nextId++;
        this.x = x;
        this.y = y;

        // Core properties
        this.is_moveable = options.is_moveable ?? false;
        this.objective_name = options.objective_name ?? "None";
        this.objective_type = options.objective_type ?? "none";

        // Apply type-specific defaults
        if (this.objective_type === 'object') {
            // Object type: halved radius, 3s capture time, no icon
            this.capture_radius = options.capture_radius ?? 25;
            this.capture_time = options.capture_time ?? 3.0;
            this.showIcon = false;
        } else {
            // Default "none" type (flag)
            this.capture_radius = options.capture_radius ?? 50;
            this.capture_time = options.capture_time ?? 5.0;
            this.showIcon = true;
        }

        this.capture_amount = options.capture_amount ?? 5;

        // Ownership and capture state
        this.faction = "none";  // "none", "blue", "red"
        this.previousFaction = "none";  // Track previous owner for recapture visualization
        this.captureProgress = 0.0;  // -1.0 (red) to +1.0 (blue), 0 = neutral
        this.isCaptureInProgress = false;
        this.capturingFaction = null;
        this.progressDecayFactor = 0.5;  // Unattended progress drifts back at this share of capture speed

        // Visual properties
        this.iconSize = 10;
        this.collisionRadius = 12;  // Small hitbox for repulsion
        this.standingIconMargin = 2;   // Standing points keep this far outside the push zone
        this.standingOuterMargin = 4;  // ...and this far inside the capture radius

        // Success animation
        this.successAnimationActive = false;
        this.successAnimationRadius = 0;
        this.successAnimationDuration = 1.0;  // 1 second
        this.successAnimationTimer = 0;

        // Linked object (for "object" type objectives bound to cannons, etc.)
        this.linkedObject = options.linkedObject ?? null;

        // Repulsion wave system (attracts red units to capture)
        this.repulsionCheckTimer = 0;
        this.repulsionCheckInterval = 5.0; // Check every 5 seconds
        this.repulsionWaveActive = false;
        this.repulsionWaveRadius = 0;
        this.repulsionWaveTimer = 0;
        this.repulsionMaxRadius = 450;
        this.repulsionExpansionTime = 2.0; // 2 seconds to full expansion
        this.repulsionHitUnits = new Set(); // Track units already hit by current wave

        // Calls that can't succeed (see updateCallState)
        this.calledCount = 0;          // Units on duty for this objective
        this.isShortOfUnits = false;   // All holding, too few, nobody left to make up the number
        this.shortTimer = 0;
        this.shortTimeLimit = 10.0;    // Give up after being short this long
        this.allHoldingTimer = 0;
        this.holdTimeLimit = 60.0;     // Give up after holding this long without a capture
        this.quietTimer = 0;
        this.quietDuration = 15.0;     // No new calls for this long after giving up
        this.rivalRange = 900;         // Short objectives this close give up one at a time

        console.log(`CaptureObjective ${this.id} created: "${this.objective_name}" at (${Math.floor(x)}, ${Math.floor(y)})`);
    }

    update(deltaTime, entities) {
        // Follow linked object's position if bound
        if (this.linkedObject) {
            this.x = this.linkedObject.x;
            this.y = this.linkedObject.y;
        }

        // Count units in capture radius by faction
        let blueCount = 0;
        let redCount = 0;

        for (const entity of entities) {
            if (entity.isDying) continue;

            const dx = entity.x - this.x;
            const dy = entity.y - this.y;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance <= this.capture_radius) {
                if (entity.faction === 'blue') blueCount++;
                else if (entity.faction === 'red') redCount++;
            }
        }

        // Determine capture direction based on unit counts
        let captureDirection = 0;  // -1 = toward red, 0 = neutral, +1 = toward blue

        // ONLY ONE FACTION can capture - if contested, move toward neutral but don't capture
        if (blueCount >= this.capture_amount && redCount < this.capture_amount) {
            // Only blue present - can capture
            captureDirection = 1;
            this.capturingFaction = 'blue';
            this.isCaptureInProgress = true;
        } else if (redCount >= this.capture_amount && blueCount < this.capture_amount) {
            // Only red present - can capture
            captureDirection = -1;
            this.capturingFaction = 'red';
            this.isCaptureInProgress = true;
        } else if (blueCount >= this.capture_amount && redCount >= this.capture_amount) {
            // CONTESTED - both factions present
            // Can move toward neutral but CANNOT capture
            const netForce = blueCount - redCount;
           if (netForce !== 0) {
                captureDirection = Math.sign(netForce);
                this.capturingFaction = netForce > 0 ? 'blue' : 'red';
                this.isCaptureInProgress = true;
            } else {
                // Perfectly balanced - no movement
                this.isCaptureInProgress = false;
                this.capturingFaction = null;
            }
        } else {
            // Not enough units from either faction
            this.isCaptureInProgress = false;
            this.capturingFaction = null;
        }

        // Update capture progress
        if (this.isCaptureInProgress) {
            const progressRate = 1.0 / this.capture_time;  // Progress per second
            const oldProgress = this.captureProgress;

            this.captureProgress += captureDirection * progressRate * deltaTime;

            // When contested, clamp progress to prevent capture (stop at ±0.99)
            const isContested = blueCount >= this.capture_amount && redCount >= this.capture_amount;
            if (isContested) {
                // Can move toward neutral but not complete capture
                if (this.captureProgress > 0) {
                    this.captureProgress = Math.max(0, Math.min(0.99, this.captureProgress)); //CHECK
                } else {
                    this.captureProgress = Math.max(-0.99, Math.min(0, this.captureProgress));
                }
            } else {
                // Normal clamp when not contested
                this.captureProgress = Math.max(-1.0, Math.min(1.0, this.captureProgress));
            }

            // RECAPTURE DETECTION: Progress crosses zero from either direction
            if ((oldProgress > 0 && this.captureProgress <= 0) || (oldProgress < 0 && this.captureProgress >= 0)) {
                // Store the previous owner before resetting
                this.previousFaction = this.faction;
                // Reset to neutral when crossing zero during recapture
                this.faction = 'none';

                // Sync linked object to neutral
                if (this.linkedObject) {
                    this.linkedObject.faction = 'none';

                    // If linked object has crew system, clear crew on neutralization
                    if (this.linkedObject.crewIds !== undefined) {
                        this.clearLinkedObjectCrew(this.linkedObject);

                        // Dissolve cannon crew group
                        if (this.linkedObject.crewGroupId !== null) {
                            entityManager.dissolveCannonCrewGroup(this.linkedObject);
                            if (typeof updateGroupTabs === 'function') updateGroupTabs();
                        }
                    }
                }

                console.log(`Objective ${this.id} reset to neutral (was: ${this.previousFaction}, recapture in progress)`);
            }

            // Check for capture completion (only when NOT contested)
            if (!isContested) {
                if (this.captureProgress >= 1.0 && this.faction !== 'blue') {
                    this.completeCaptureForFaction('blue', entities);
                } else if (this.captureProgress <= -1.0 && this.faction !== 'red') {
                    this.completeCaptureForFaction('red', entities);
                }
            }
        }

        // Neither side has enough units: partial progress drifts back, to full for
        // the owner or to 0 if neutral. Kept apart from the capture block above so it
        // never triggers the recapture logic.
        if (blueCount < this.capture_amount && redCount < this.capture_amount) {
            const restingProgress = this.faction === 'blue' ? 1.0 : this.faction === 'red' ? -1.0 : 0.0;
            const step = (this.progressDecayFactor / this.capture_time) * deltaTime;
            const gap = restingProgress - this.captureProgress;
            this.captureProgress += Math.sign(gap) * Math.min(Math.abs(gap), step);
        }

        // Update success animation
        if (this.successAnimationActive) {
            this.successAnimationTimer += deltaTime;
            this.successAnimationRadius = (this.successAnimationTimer / this.successAnimationDuration) * (this.capture_radius * 1.5);

            if (this.successAnimationTimer >= this.successAnimationDuration) {
                this.successAnimationActive = false;
                this.successAnimationTimer = 0;
                this.successAnimationRadius = 0;
            }
        }

        // Repulsion wave system - blue/white objectives on red tiles attract red units
        this.updateRepulsionWave(deltaTime, entities);

        return { stillActive: true };  // Objectives persist
    }

    // Check if objective is on a red-controlled heatmap tile
    isOnRedTile() {
        if (typeof heatmapManager === 'undefined') return false;

        const tileWidth = heatmapManager.tileWidth;
        const tileHeight = heatmapManager.tileHeight;
        const gridX = Math.floor(this.x / tileWidth);
        const gridY = Math.floor(this.y / tileHeight);

        const tile = heatmapManager.getTile(gridX, gridY);
        return tile && tile.faction === 'red';
    }

    // Update repulsion wave system
    updateRepulsionWave(deltaTime, entities) {
        // Only blue or white (none) objectives emit repulsion waves
        if (this.faction === 'red') {
            this.repulsionWaveActive = false;
            return;
        }

        // Stay silent for a while after giving up
        if (this.quietTimer > 0) {
            this.quietTimer -= deltaTime;
            this.repulsionWaveActive = false;
            return;
        }

        // Update check timer
        this.repulsionCheckTimer += deltaTime;

        // Check every 5 seconds if we should start a new wave
        if (!this.repulsionWaveActive && this.repulsionCheckTimer >= this.repulsionCheckInterval) {
            this.repulsionCheckTimer = 0;

            // Check if on red tile, and whether enough units could answer
            if (this.isOnRedTile() && this.hasEnoughUnitsToCall(entities)) {
                // Start repulsion wave
                this.repulsionWaveActive = true;
                this.repulsionWaveRadius = 0;
                this.repulsionWaveTimer = 0;
                this.repulsionHitUnits.clear();
            }
        }

        // Update active wave
        if (this.repulsionWaveActive) {
            this.repulsionWaveTimer += deltaTime;
            const previousRadius = this.repulsionWaveRadius;
            this.repulsionWaveRadius = (this.repulsionWaveTimer / this.repulsionExpansionTime) * this.repulsionMaxRadius;

            // Check for red units hit by the expanding wave
            for (const entity of entities) {
                if (entity.faction !== 'red') continue;
                if (entity.isDying) continue;
                if (this.repulsionHitUnits.has(entity.id)) continue; // Already processed

                const dx = entity.x - this.x;
                const dy = entity.y - this.y;
                const distance = Math.sqrt(dx * dx + dy * dy);

                // Check if entity was just hit by the expanding wave edge
                if (distance <= this.repulsionWaveRadius && distance > previousRadius) {
                    this.repulsionHitUnits.add(entity.id);

                    // Only free units are called, with a 70% chance
                    if (entity.canAnswerCall() && Math.random() < 0.7) {
                        this.triggerUnitCapture(entity);
                    }
                }
            }

            // End wave when fully expanded
            if (this.repulsionWaveTimer >= this.repulsionExpansionTime) {
                this.repulsionWaveActive = false;
                this.repulsionWaveRadius = 0;
                this.repulsionWaveTimer = 0;
            }
        }
    }

    // Red units currently on duty for this objective
    getCalledUnits(entities) {
        return entities.filter(e => e.faction === 'red' && e.isOnCaptureDuty() &&
            e.getCaptureCallId() === this.id);
    }

    // Free red units within call range with a clear line, counted up to `needed`
    countFreeUnits(entities, needed) {
        let count = 0;
        for (const entity of entities) {
            if (count >= needed) break;
            if (!entity.canAnswerCall()) continue;
            if (Math.hypot(entity.x - this.x, entity.y - this.y) > this.repulsionMaxRadius) continue;
            if (this.hasUnobstructedLine(entity.x, entity.y)) count++;
        }
        return count;
    }

    hasEnoughUnitsToCall(entities) {
        const missing = this.capture_amount - this.getCalledUnits(entities).length;
        return missing <= 0 || this.countFreeUnits(entities, missing) >= missing;
    }

    // Track how long the current call has been stuck
    updateCallState(deltaTime, entities) {
        const called = this.faction === 'red' ? [] : this.getCalledUnits(entities);
        const allHolding = called.length > 0 && called.every(e => e.captureHolding);
        this.calledCount = called.length;
        this.allHoldingTimer = allHolding ? this.allHoldingTimer + deltaTime : 0;

        this.isShortOfUnits = false;
        if (allHolding) {
            // Other red units already inside the circle count towards the capture too
            const others = entities.filter(e => e.faction === 'red' && !e.isDying &&
                !called.includes(e) &&
                Math.hypot(e.x - this.x, e.y - this.y) <= this.capture_radius).length;
            const missing = this.capture_amount - called.length - others;
            this.isShortOfUnits = missing > 0 && this.countFreeUnits(entities, missing) < missing;
        }
        this.shortTimer = this.isShortOfUnits ? this.shortTimer + deltaTime : 0;
    }

    // Release everyone called here and stay quiet for a while
    giveUpCall(entities) {
        for (const entity of this.getCalledUnits(entities)) {
            entity.stopCaptureMovement(entities);
        }
        this.quietTimer = this.quietDuration;
        this.repulsionWaveActive = false;
        this.calledCount = 0;
        this.isShortOfUnits = false;
        this.shortTimer = 0;
        this.allHoldingTimer = 0;
    }

    // Check line of sight from unit to objective (blocked by walls AND water)
    hasUnobstructedLine(fromX, fromY) {
        const dx = this.x - fromX;
        const dy = this.y - fromY;
        const distance = Math.sqrt(dx * dx + dy * dy);

        if (distance < 1) return true;

        const samples = Math.ceil(distance / 10); // Check every 10px

        for (let i = 1; i <= samples; i++) {
            const t = i / samples;
            const checkX = fromX + dx * t;
            const checkY = fromY + dy * t;

            const terrainType = TerrainManager.getTerrainType(checkX, checkY);

            if (terrainType === 'wall' || terrainType === 'water') {
                return false; // Blocked
            }
        }

        return true;
    }

    // Trigger a red unit to move towards this objective (with random delay)
    triggerUnitCapture(entity) {
        // Check for unobstructed line to objective
        if (!this.hasUnobstructedLine(entity.x, entity.y)) {
            return; // Blocked by wall or water
        }

        const point = this.getStandingPoint(entity);

        // Queue capture movement with random 0-1s delay
        entity.queueCaptureMovement({
            x: point.x,
            y: point.y,
            objectiveId: this.id,
            objectiveX: this.x,
            objectiveY: this.y
        });
    }

    // Random reachable point for a unit: a ring outside the icon's push zone and
    // inside the capture circle, spread evenly by area
    getStandingPoint(entity) {
        const pushRadius = Math.max(this.collisionRadius,
            this.linkedObject?.expandedCollisionRadius ?? 0);
        const outer = this.capture_radius - this.standingOuterMargin;
        const inner = Math.min(outer, pushRadius + entity.radius + this.standingIconMargin);

        const angle = Math.random() * Math.PI * 2;
        const radius = Math.sqrt(inner * inner + Math.random() * (outer * outer - inner * inner));
        return {
            x: this.x + Math.cos(angle) * radius,
            y: this.y + Math.sin(angle) * radius
        };
    }

    completeCaptureForFaction(newFaction, entities) {
        const oldFaction = this.faction;
        this.faction = newFaction;
        this.previousFaction = 'none';  // Clear previous faction on successful capture

        // Sync faction to linked object (cannon, etc.)
        if (this.linkedObject) {
            this.linkedObject.faction = newFaction;
            console.log(`Linked object ${this.linkedObject.id} faction set to ${newFaction}`);

            // If linked object has crew system, clear old crew and reset cooldown for immediate recruitment
            if (this.linkedObject.crewIds !== undefined) {
                this.clearLinkedObjectCrew(this.linkedObject);
                this.linkedObject.recruitmentCooldown = 0; // Allow immediate recruitment
            }
        }

        console.log(`Objective ${this.id} "${this.objective_name}" captured by ${newFaction} (was: ${oldFaction})`);

        // Start success animation
        this.successAnimationActive = true;
        this.successAnimationTimer = 0;
        this.successAnimationRadius = 0;

        // Apply distress reduction to friendly units
        this.applyDistressReduction(entities, newFaction);

        // Red groups that took part gather around the objective
        if (newFaction === 'red' && typeof aiAssignmentCoordinator !== 'undefined') {
            aiAssignmentCoordinator.onObjectiveCaptured(this);
        }
    }

    applyDistressReduction(entities, capturingFaction) {
        const effectRadius = this.capture_radius * 1.5;

        for (const entity of entities) {
            if (entity.faction !== capturingFaction) continue;
            if (entity.isDying) continue;

            const dx = entity.x - this.x;
            const dy = entity.y - this.y;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance <= effectRadius) {
                entity.distress = Math.max(0, entity.distress - 50);
                console.log(`Unit ${entity.id} distress reduced by 50 (capture success)`);
            }
        }
    }

    clearLinkedObjectCrew(linkedObject) {
        // Clear crew status from all assigned entities
        for (const crewId of linkedObject.crewIds) {
            const entity = entityManager.getEntity(crewId);
            if (entity) {
                entity.isCrewMember = false;
                entity.assignedCannonId = null;
                console.log(`Entity ${entity.id} removed from cannon ${linkedObject.id} crew`);
            }
        }
        linkedObject.crewIds = [];
        console.log(`Cannon ${linkedObject.id} crew cleared`);
    }

    // Check if unit should be repelled (for collision)
    shouldRepelUnit(unitX, unitY, unitRadius) {
        const dx = unitX - this.x;
        const dy = unitY - this.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        return distance <= this.collisionRadius + unitRadius;
    }

    // Calculate repulsion force for unit
    getRepulsionForce(unitX, unitY) {
        const dx = unitX - this.x;
        const dy = unitY - this.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        if (distance === 0) return { x: 0, y: 0 };

        // Normalize and apply force
        const strength = 1.0;  // Constant repulsion strength
        return {
            x: (dx / distance) * strength,
            y: (dy / distance) * strength
        };
    }

    draw(ctx, camera) {
        const screenX = this.x - camera.x;
        const screenY = this.y - camera.y;

        // Draw capture radius (dotted white circle)
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(screenX, screenY, this.capture_radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw capture progress visualization
        // Show circle whenever there's significant progress OR capture in progress
        const shouldShowProgress = this.isCaptureInProgress || Math.abs(this.captureProgress) > 0.05;

        if (shouldShowProgress && Math.abs(this.captureProgress) < 1.0) {
            // Determine if capturing (expanding from center) or recapturing (shrinking from edge)
            let progressRadius;
            let progressColor;

            if (this.faction === 'none') {
                // Initial capture: expand from center to edge
                progressRadius = this.capture_radius * Math.abs(this.captureProgress);
                // Colour of whoever the progress belongs to (above 0 blue, below 0 red)
                progressColor = this.captureProgress > 0
                    ? 'rgba(0, 100, 255, 0.5)'
                    : 'rgba(255, 50, 50, 0.5)';
            } else {
                //Shrinking circle (LOSING team's color) - inward from edge
                
                const factionProgress = this.faction === 'blue' ? this.captureProgress : -this.captureProgress;
                const shrinkRadius = this.capture_radius * Math.abs(factionProgress);

                // Draw shrinking circle (CURRENT OWNER'S color - they are losing)
                if (shrinkRadius > 0) {
                    const losingColor = this.faction === 'blue'
                        ? 'rgba(0, 100, 255, 0.5)'
                        : 'rgba(255, 50, 50, 0.5)';

                    ctx.fillStyle = losingColor;
                    ctx.beginPath();
                    ctx.arc(screenX, screenY, shrinkRadius, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // Only draw if radius is positive (for initial capture case)
            if (progressRadius > 0) {
                ctx.fillStyle = progressColor;
                ctx.beginPath();
                ctx.arc(screenX, screenY, progressRadius, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Draw objective icon (10x10 square, colored by faction) - skip for "object" type
        if (this.showIcon) {
            let iconColor;
            // Icon stays white during active capture
            if (this.isCaptureInProgress && Math.abs(this.captureProgress) < 1.0) {
                iconColor = 'rgb(255, 255, 255)';
            } else if (this.faction === 'blue') {
                iconColor = 'rgb(0, 100, 255)';
            } else if (this.faction === 'red') {
                iconColor = 'rgb(255, 50, 50)';
            } else {
                iconColor = 'rgb(255, 255, 255)';
            }

            ctx.fillStyle = iconColor;
            ctx.fillRect(
                screenX - this.iconSize / 2,
                screenY - this.iconSize / 2,
                this.iconSize,
                this.iconSize
            );
        }

        // Draw success animation (expanding green circle)
        if (this.successAnimationActive) {
            const opacity = 1.0 - (this.successAnimationTimer / this.successAnimationDuration);
            ctx.strokeStyle = `rgba(0, 255, 100, ${opacity * 0.8})`;
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(screenX, screenY, this.successAnimationRadius, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    // Draw repulsion wave (only when heatmap is visible)
    drawRepulsionWave(ctx, camera) {
        if (!this.repulsionWaveActive) return;

        const screenX = this.x - camera.x;
        const screenY = this.y - camera.y;

        // Calculate opacity (fade out as it expands)
        const progress = this.repulsionWaveTimer / this.repulsionExpansionTime;
        const opacity = 0.6 * (1.0 - progress * 0.5); // Start at 0.6, fade to 0.3

        // Draw magenta expanding circle
        ctx.strokeStyle = `rgba(255, 0, 255, ${opacity})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(screenX, screenY, this.repulsionWaveRadius, 0, Math.PI * 2);
        ctx.stroke();

        // Also draw a filled version with low opacity
        ctx.fillStyle = `rgba(255, 0, 255, ${opacity * 0.15})`;
        ctx.beginPath();
        ctx.arc(screenX, screenY, this.repulsionWaveRadius, 0, Math.PI * 2);
        ctx.fill();
    }
}

class CaptureObjectiveManager {
    constructor() {
        this.objectives = [];
    }

    addObjective(x, y, options = {}) {
        const objective = new CaptureObjective(x, y, options);
        this.objectives.push(objective);
        return objective;
    }

    updateAll(deltaTime, entities) {
        for (const objective of this.objectives) {
            objective.update(deltaTime, entities);
        }
        this.releaseStuckCalls(deltaTime, entities);
    }

    // Give up calls that can't succeed. Of two nearby objectives that are both short,
    // only one gives up (fewer units, or the later one if equal) so its units can
    // join the other.
    releaseStuckCalls(deltaTime, entities) {
        for (const objective of this.objectives) {
            objective.updateCallState(deltaTime, entities);
        }

        this.objectives.forEach((objective, index) => {
            if (objective.allHoldingTimer >= objective.holdTimeLimit) {
                objective.giveUpCall(entities);
                return;
            }
            if (objective.shortTimer < objective.shortTimeLimit) return;

            const rivalGivesUpInstead = this.objectives.some((other, otherIndex) =>
                other !== objective && other.isShortOfUnits &&
                Math.hypot(other.x - objective.x, other.y - objective.y) <= objective.rivalRange &&
                (other.calledCount < objective.calledCount ||
                    (other.calledCount === objective.calledCount && otherIndex > index)));

            if (!rivalGivesUpInstead) objective.giveUpCall(entities);
        });
    }

    drawAll(ctx, camera) {
        for (const objective of this.objectives) {
            objective.draw(ctx, camera);
        }
    }

    // Draw repulsion waves (only when heatmap is visible)
    drawRepulsionWaves(ctx, camera) {
        for (const objective of this.objectives) {
            objective.drawRepulsionWave(ctx, camera);
        }
    }

    getAllObjectives() {
        return this.objectives;
    }

    clear() {
        this.objectives = [];
    }
}

// Global manager instance
const captureObjectiveManager = new CaptureObjectiveManager();
