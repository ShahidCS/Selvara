/* BP-018: when a custom test (Settings › Developers) runs and how long its result counts, shared by the server (server/ws/apikeys.ts), the
   screens and the demonstration build. No job runs custom tests: a test runs when an event for its target is pushed, or when an admin presses
   Run. So a new test is always "On push", and a test saved earlier with another schedule says what is true of it. */

/** The only schedule a new custom test can have. */
export const ON_PUSH = "On push";
export const TEST_SCHEDULES = [ON_PUSH];
/** A test's result counts only while the pass or fail event it came from is at most this many days old; after that it reads "No data", never Pass. */
export const EVENT_MAX_AGE_DAYS = 30;
/** What the Schedule column says. */
export const scheduleLabel = (schedule: string) => (schedule === ON_PUSH ? ON_PUSH : "Runs when an admin presses Run");
export const SCHEDULE_REFUSED = "A custom test runs when an event for its target is pushed. Choose \"On push\".";
export const TEST_AGE_NOTE = `A result counts for ${EVENT_MAX_AGE_DAYS} days after its newest pass or fail event. After that it reads "No data" until a new one arrives.`;
/** The result an event of this status gives; null for one that only informs, which never changes a test's result. */
export const eventResult = (status: string): "Pass" | "Fail" | null => (/^(pass|ok|success)$/i.test(status) ? "Pass" : /^(fail|error|failed)$/i.test(status) ? "Fail" : null);
/** What a custom test does not do: its result stays in Developers. */
export const TEST_SCOPE_NOTE = "A custom test here only shows the newest pass or fail event for its target. It does not change the status of a control.";
/** Whether an event of this time is too old to give a result (an unknown time is too old). */
export const eventTooOld = (at: number | undefined, now: number) => at === undefined || now - at > EVENT_MAX_AGE_DAYS * 86_400_000;
