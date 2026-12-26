// Time controls: the game clock, pause and speed.
// Loaded before every other script so that they can all read the game clock.
// Rule: anything that affects the battle measures time with the step length or
// gameClock.time, never with the real clock.

const TIME_SETTINGS = {
    speeds: [1, 2, 4],          // Selectable speeds
    maxFrameTime: 0.1,          // Most real time (s) one picture may account for
    stepLength: 1 / 30,         // Longest battle step (s) used in fast forward
    stepBudgetMs: 12            // Fast forward stops adding steps after this much work
};

// Battle time in seconds. Only a battle step moves it.
const gameClock = {
    time: 0,
    advance(deltaTime) {
        this.time += deltaTime;
    }
};

// Pause and speed state
const timeControls = {
    paused: false,
    speed: 1,
    lastStepMs: 0,          // Real time the most recent battle step took to work out
    measuredBattle: 0,      // Battle time and real time since the real speed
    measuredReal: 0,        // was last worked out
    slowSpeed: null,        // Real speed while it lags behind the chosen one

    togglePause() {
        this.paused = !this.paused;
        this.resetMeasure();
        this.refresh();
    },

    // Choosing a speed while paused keeps the game paused
    setSpeed(speed) {
        if (speed === this.speed) return;
        this.speed = speed;
        this.resetMeasure();
        this.refresh();
    },

    // +1 or -1 through the list of speeds, stopping at the ends
    changeSpeed(direction) {
        const speeds = TIME_SETTINGS.speeds;
        const index = speeds.indexOf(this.speed) + direction;
        this.setSpeed(speeds[Math.max(0, Math.min(speeds.length - 1, index))]);
    },

    resetMeasure() {
        this.measuredBattle = 0;
        this.measuredReal = 0;
        this.slowSpeed = null;
    },

    // Real speed, averaged over one second. Called once per picture.
    measure(realTime, battleTime) {
        if (this.paused) return;
        this.measuredReal += realTime;
        this.measuredBattle += battleTime;
        if (this.measuredReal < 1) return;

        const real = this.measuredBattle / this.measuredReal;
        this.slowSpeed = real < this.speed * 0.9 ? real : null;
        this.measuredBattle = 0;
        this.measuredReal = 0;
        this.refresh();
    },

    // Brings the bar and the pause frame up to date
    refresh() {
        const pauseButton = document.getElementById('timePauseBtn');
        if (!pauseButton) return;

        pauseButton.textContent = this.paused ? 'Play' : 'Pause';
        pauseButton.classList.toggle('active', this.paused);
        for (const button of document.querySelectorAll('.time-speed')) {
            button.classList.toggle('active', Number(button.dataset.speed) === this.speed);
        }
        document.getElementById('pauseFrame').classList.toggle('hidden', !this.paused);

        const status = document.getElementById('timeStatus');
        if (this.paused) {
            status.textContent = 'PAUSED';
        } else if (this.slowSpeed !== null) {
            status.textContent = `(now ${this.slowSpeed.toFixed(1)}\u00d7)`;
        } else {
            status.textContent = '';
        }
        status.classList.toggle('paused', this.paused);
    },

    // Runs one battle step and notes how long it took
    timedStep(step, deltaTime) {
        const start = performance.now();
        step(deltaTime);
        this.lastStepMs = performance.now() - start;
    },

    // Runs the battle steps for one picture. frameTime is the real time since the
    // last picture and step(seconds) runs one battle step. Fast forward takes more
    // steps, never longer ones than a slow picture at 1x would. Returns the battle
    // time passed.
    runBattle(frameTime, step) {
        if (this.paused) return 0;

        const speed = this.speed;
        // When a single step already uses up the budget there is no room to go
        // faster, and cutting the picture into parts would make it slower than 1x.
        // Then do exactly what 1x does.
        if (speed === 1 || this.lastStepMs > TIME_SETTINGS.stepBudgetMs) {
            this.timedStep(step, frameTime);
            return frameTime;
        }

        // A slow picture is cut into parts of normal step length
        const parts = Math.max(1, Math.ceil(frameTime / TIME_SETTINGS.stepLength - 1e-9));
        const stepSize = frameTime / parts;
        const wanted = parts * speed;

        let done = 0;
        let spent = 0;
        while (done < wanted) {
            // The first `parts` steps always run. Steps left over are dropped,
            // not saved up.
            if (done >= parts && spent + this.lastStepMs > TIME_SETTINGS.stepBudgetMs) break;
            this.timedStep(step, stepSize);
            spent += this.lastStepMs;
            done++;
        }
        return done * stepSize;
    }
};

// ===== BAR AND KEYS =====

document.getElementById('timePauseBtn').addEventListener('click', (e) => {
    timeControls.togglePause();
    e.currentTarget.blur();
});

for (const button of document.querySelectorAll('.time-speed')) {
    button.addEventListener('click', (e) => {
        timeControls.setSpeed(Number(button.dataset.speed));
        e.currentTarget.blur();
    });
}

// Keys belong to the field while the cursor is in one
function isTypingTarget(element) {
    if (!element) return false;
    // A field in a window that has just closed can hold the cursor for a moment
    if (element.getClientRects && element !== document.body && element.getClientRects().length === 0) return false;
    if (element.isContentEditable) return true;
    if (element.tagName === 'SELECT' || element.tagName === 'TEXTAREA') return true;
    return element.tagName === 'INPUT' && ['text', 'number', 'search'].includes(element.type);
}

// Set while Space is in use for pausing, so that letting go of it does nothing else
let spaceUsedForPause = false;

window.addEventListener('keydown', (e) => {
    if (isTypingTarget(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;

    if (e.code === 'Space') {
        e.preventDefault(); // or a focused button would be pressed
        spaceUsedForPause = true;
        if (!e.repeat) timeControls.togglePause();
    } else if (!e.repeat && (e.key === '+' || e.key === '=')) {
        timeControls.changeSpeed(1);
    } else if (!e.repeat && e.key === '-') {
        timeControls.changeSpeed(-1);
    }
});

window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && spaceUsedForPause) {
        e.preventDefault();
        spaceUsedForPause = false;
    }
});

timeControls.refresh();
