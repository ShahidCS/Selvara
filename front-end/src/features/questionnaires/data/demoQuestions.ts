/* Demonstration only, synthetic: the customer's questions of the seeded questionnaires, which the prototype kept as a count. The first two are
   in the answer library word for word, question 20 matches an unverified answer and question 21 is only similar to one, so the demonstration
   shows each case. */
const TOPICS = ["access reviews", "privileged accounts", "laptop encryption", "network segmentation", "penetration tests", "vulnerability management", "patching", "secure development", "code review", "change management", "backups", "disaster recovery",
  "incident response", "log retention", "security monitoring", "staff screening", "security training", "supplier reviews", "data retention", "data deletion", "physical security", "mobile devices", "email protection", "key management", "remote working"];
const ASKS = [(x: string) => `Do you have a written standard for ${x}?`, (x: string) => `Who is responsible for ${x}?`, (x: string) => `How often do you review ${x}?`, (x: string) => `What evidence can you share about ${x}?`,
  (x: string) => `How are exceptions to ${x} approved?`, (x: string) => `Which tools support ${x}?`, (x: string) => `How do you measure ${x}?`, (x: string) => `What changed in ${x} during the last year?`,
  (x: string) => `Has an independent party assessed ${x}?`, (x: string) => `How do your suppliers handle ${x}?`, (x: string) => `How do you report on ${x} to management?`];
const FIXED: Record<number, string> = { 1: "Do you encrypt data at rest?", 2: "Do you hold SOC 2 Type II?", 20: "What is your RTO/RPO?", 21: "Do you encrypt data at rest and in your backups?" };
export const demoQuestions = (total: number): string[] => Array.from({ length: total }, (_, i) => FIXED[i + 1] ?? ASKS[Math.floor(i / TOPICS.length) % ASKS.length](TOPICS[i % TOPICS.length]));
/** The answers the seeded progress counts, as a colleague wrote them. */
export const DEMO_WRITTEN = { by: "Priya Nair", a: "Covered by our security policy, owned by the security lead and reviewed every year." };
