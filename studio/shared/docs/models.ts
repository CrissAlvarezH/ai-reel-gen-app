// Claude's models as a plan allows them (the cloud's docs/motor-central.md §5): a plan names the families its agents
// may run (plans.models; none named, all of them). The account checks a model a user picks against it, and the central
// motor checks each turn's again before it runs (server/agent.ts), putting the plan's best in place of one it doesn't
// allow or of the CLI's default.
export const MODEL_FAMILIES = ['haiku', 'sonnet', 'opus', 'fable'] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

// The family of an alias ('opus') or an id ('claude-opus-5-5', 'claude-sonnet-5-5[1m]'); null when it names none.
export function modelFamily(model: string): ModelFamily | null {
  const m = model.toLowerCase();
  if (m.includes('mythos')) return 'fable';
  return MODEL_FAMILIES.find((f) => m.includes(f)) ?? null;
}

// Whether a plan with these families lets its agents run this model. '' (the CLI's default) always: the motor runs the
// plan's best there.
export function modelAllowed(model: string, allowed: readonly string[]) {
  if (!allowed.length || !model) return true;
  const f = modelFamily(model);
  return !!f && allowed.includes(f);
}

// The model a turn runs on under a plan: the one asked for if the plan allows it, else the plan's best (the dearest of
// its families). No families: as asked.
export function modelFor(model: string | undefined, allowed: readonly string[]): string | undefined {
  if (!allowed.length) return model;
  if (model && modelAllowed(model, allowed)) return model;
  return [...MODEL_FAMILIES].reverse().find((f) => allowed.includes(f)) ?? model;
}
