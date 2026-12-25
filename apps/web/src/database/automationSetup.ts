import type { Automation } from "../api";

// Where an automation is set up: one dialog for the whole app
// (AutomationDialog.tsx), opened from a database's ⚡ menu (AutomationsMenu.tsx).

export interface AutomationToSetUp {
  databaseId: string;
  /** null: a new one. */
  automation: Automation | null;
}

export const AUTOMATION_SETUP = "kv-automation-setup";
export const openAutomationSetup = (detail: AutomationToSetUp): void => void dispatchEvent(new CustomEvent(AUTOMATION_SETUP, { detail }));
