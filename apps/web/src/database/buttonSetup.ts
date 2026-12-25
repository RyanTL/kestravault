import type { Property } from "../api";

// Where a button property is set up: one dialog for the whole app
// (ButtonDialog.tsx), opened from a column's menu, a button that has nothing to
// do yet, or right after adding one.

export interface ButtonToSetUp {
  databaseId: string;
  prop: Property;
  /** The row it was opened from, for what formulas give there. */
  rowId?: string;
}

export const BUTTON_SETUP = "kv-button-setup";
export const openButtonSetup = (detail: ButtonToSetUp): void => void dispatchEvent(new CustomEvent(BUTTON_SETUP, { detail }));
