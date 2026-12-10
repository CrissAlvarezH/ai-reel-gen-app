// The motor: Reel Studio with no window and no UI (REEL_STUDIO_MOTOR=1, `npm run motor`, or the desktop app's
// --motor). Same API, agents, automations and renders; what it doesn't do is serve the React app or the live preview
// (no Vite at all), and it only listens on this machine. The UI lives on the web (the cloud's docs/web-y-motor.md):
// the motor keeps every linked project in step with the account by itself, and says it's running with a heartbeat.
export const MOTOR = process.env.REEL_STUDIO_MOTOR === '1';

export const MOTOR_TIMING = {
  // A settings or ideas change goes up this long after the last write (the app with its window waits 30 s).
  groupWait: 5_000,
  // How often it asks the account what changed.
  pullEvery: 10_000,
  // How often it looks for projects made on the web and keys changed there.
  accountEvery: 60_000,
};

// Runs fn now and every `every` ms, one at a time.
export function every(ms: number, fn: () => Promise<unknown>) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    void fn()
      .catch((e) => console.warn('[motor]', (e as Error).message))
      .finally(() => {
        busy = false;
      });
  };
  tick();
  setInterval(tick, ms).unref();
}
