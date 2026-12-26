/* BP-029: the person in a demonstration test who confirms it is them whenever a privileged approval or a role change asks (the shell's
   IdentityHost does this on screen, with the demonstration's code). Import it for its effect; the refusals are tested in bpPeopleStepUp.test.ts. */
import { confirmStepUp, stepUpOptions } from "@/services/exports";
import { onStepUpNeeded } from "@/services/http";

export const confirmDemo = async (purpose: string) => confirmStepUp(purpose, { method: "totp", password: "", code: (await stepUpOptions(purpose)).demoCode! });
onStepUpNeeded(confirmDemo);
