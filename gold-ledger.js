// Resources ledger: the player's stockpiles, shown under the group tabs.
// To add a resource, add one entry to RESOURCE_TYPES.

const PLAYER_FACTION = 'blue';
const GOLD_PER_SECOND_PER_FLAG = 5;

const RESOURCE_TYPES = [
    {
        id: 'gold',
        name: 'Gold',
        unit: 'G',
        startAmount: 1000000,
        incomePerSecond() {
            // Flags only: cannon objectives have objective_type 'object' and pay nothing
            const flags = captureObjectiveManager.objectives.filter(
                o => o.objective_type === 'none' && o.faction === PLAYER_FACTION);
            return flags.length * GOLD_PER_SECOND_PER_FLAG;
        }
    }
];

class ResourceLedger {
    constructor(types) {
        this.types = types;
        this.amounts = {};
        this.rows = {};
        this.refreshTimer = 0;

        this.element = document.createElement('div');
        this.element.id = 'resourceLedger';
        this.element.className = 'resource-ledger';

        for (const type of types) {
            const row = document.createElement('div');
            row.className = `resource-entry resource-${type.id}`;
            const icon = document.createElement('span');
            icon.className = 'resource-icon';
            const value = document.createElement('span');
            value.className = 'resource-value';
            const tooltip = document.createElement('div');
            tooltip.className = 'resource-tooltip';
            row.append(icon, value, tooltip);
            this.element.appendChild(row);
            this.rows[type.id] = { value, tooltip };
        }

        document.body.appendChild(this.element);
        this.reset();
    }

    // Back to the starting stockpiles (for a game restart)
    reset() {
        for (const type of this.types) {
            this.amounts[type.id] = type.startAmount;
        }
        this.refresh();
    }

    // Pays income. Called once per battle step.
    update(deltaTime) {
        // The game stands still while the window is hidden, so don't pay for that gap
        const step = Math.min(deltaTime, 1);
        for (const type of this.types) {
            this.amounts[type.id] += type.incomePerSecond() * step;
        }
    }

    // Refreshes the numbers on screen. Called once per picture with real time.
    updateDisplay(frameTime) {
        this.refreshTimer += frameTime;
        if (this.refreshTimer >= 0.2) {
            this.refreshTimer = 0;
            this.refresh();
        }
    }

    refresh() {
        for (const type of this.types) {
            const { value, tooltip } = this.rows[type.id];
            const amount = Math.floor(this.amounts[type.id]).toLocaleString('en-US');
            const perMinute = Math.round(type.incomePerSecond() * 60).toLocaleString('en-US');
            value.textContent = `${amount} ${type.unit}`;
            tooltip.textContent = `${type.name} income: +${perMinute} ${type.unit}/min`;
        }
        this.position();
    }

    // Sit directly below the group tabs at any UI scale, and keep the FPS counter below us
    position() {
        const tabs = document.getElementById('groupTabsContainer');
        const scale = (typeof uiManager !== 'undefined' && uiManager) ? uiManager.getScale() : 1;
        this.element.style.transform = `scale(${scale})`;
        this.element.style.top = `${tabs.getBoundingClientRect().bottom + 4}px`;

        const fps = document.getElementById('fpsCounter');
        if (fps) fps.style.top = `${this.element.getBoundingClientRect().bottom + 6}px`;
    }
}

const resourceLedger = new ResourceLedger(RESOURCE_TYPES);
window.addEventListener('resize', () => requestAnimationFrame(() => resourceLedger.position()));
