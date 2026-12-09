function cloneValue(value) {
  if (!value || typeof value !== "object") return value;
  return Object.freeze({ ...value });
}

export function makeScript(title, description, commands) {
  let last = -1;
  if (!commands.length) throw new RangeError("An edit sequence needs commands");
  const steps = commands.map(command => {
    if (!Number.isFinite(command.at) || command.at < 0 || command.at < last) {
      throw new RangeError("Edit sequence offsets must be ordered and non-negative");
    }
    if (typeof command.story !== "string" || !command.kind) {
      throw new TypeError("A sequence command needs a story and an action");
    }
    last = command.at;
    return Object.freeze({ ...command, value: cloneValue(command.value) });
  });
  return Object.freeze({
    title,
    description,
    steps: Object.freeze(steps),
    duration: last
  });
}

export function applyReplayCommand(desk, step) {
  const story = desk.get(step.story);
  switch (step.kind) {
    case "select":
      desk.select(step.story);
      return desk.get();
    case "append": {
      const byId = step.blockId ? story.blocks.find(block => block.id === step.blockId) : null;
      const block = byId ?? story.blocks.find(item => item.role === "body") ?? story.blocks[0];
      return desk.apply({
        kind: "paragraph",
        blockId: block.id,
        value: { text: block.text + step.value }
      }, step.story);
    }
    case "shift-width": {
      const min = 240;
      const max = 920;
      const width = story.format.width + step.value;
      return desk.apply({
        kind: "format",
        value: { width: width < min || width > max ? story.format.width - step.value : width }
      }, step.story);
    }
    case "undo":
    case "redo":
      return desk.travel(step.kind, step.story);
    default:
      return desk.apply(step, step.story);
  }
}

function groupSteps(steps) {
  const groups = [];
  for (const step of steps) {
    const last = groups[groups.length - 1];
    if (last && last.at === step.at) last.steps.push(step);
    else groups.push({ at: step.at, steps: [step] });
  }
  return groups;
}

export class EditReplay {
  constructor(driver, desk, report) {
    this.driver = driver;
    this.desk = desk;
    this.report = report;
    this.active = null;
    this.runId = 0;
  }

  run(script, rate) {
    if (!Number.isFinite(rate) || rate < 0.25 || rate > 4) throw new RangeError("Invalid replay speed");
    this.stop("replaced");
    const id = ++this.runId;
    const run = {
      id,
      script,
      rate,
      groups: groupSteps(script.steps),
      started: this.driver.clock.now(),
      position: 0,
      applied: 0,
      owner: "replay-" + id
    };
    this.active = run;
    this.driver.submit({
      owner: run.owner,
      label: "replay",
      lane: "input",
      kind: "replay",
      fail: error => {
        if (this.active !== run) return;
        this.active = null;
        this.describe("error", run, { error: String(error.message ?? error) });
      },
      step: () => this.pump(run)
    });
    this.describe("start", run);
    return run.id;
  }

  pump(run) {
    if (this.active !== run) return true;
    const group = run.groups[run.position];
    const now = this.driver.clock.now();
    const target = run.started + group.at / run.rate;
    if (now < target) return false;
    for (const step of group.steps) {
      const revision = applyReplayCommand(this.desk, step).revision;
      run.applied++;
      this.describe("step", run, { story: step.story, revision, lag: now - target });
    }
    run.position++;
    if (run.position < run.groups.length) return false;
    this.active = null;
    this.describe("finish", run);
    return true;
  }

  describe(state, run, extra = {}) {
    this.report({
      state,
      id: run.id,
      title: run.script.title,
      at: this.driver.clock.now(),
      position: run.applied,
      length: run.script.steps.length,
      ...extra
    });
  }

  stop(reason = "stopped") {
    const run = this.active;
    if (!run) return false;
    this.active = null;
    this.driver.cancelOwner(run.owner);
    this.describe("stop", run, { reason });
    return true;
  }
}
