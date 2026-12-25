import type { CardSize, Property, PropertyValue } from "../api";

// ── Card lines ───────────────────────────────────────────────────────────────
// What board cards, gallery cards and list rows show besides the title: the
// view's visible properties, and of those only the ones a row has a value for.

/** The properties a view shows on its cards, in order, leaving out the hidden ones (and any it uses for itself). */
export function cardProperties(properties: Property[], hidden: string[], skip?: string | null): Property[] {
  return properties.filter((p) => p.id !== skip && !hidden.includes(p.id));
}

/** Whether a value has anything to show (an unchecked box does: it reads as "no"). */
export function hasValue(value: PropertyValue | undefined): boolean {
  return !(value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length));
}

/** Whether a card has a line for a property: when the row has a value for it, or it's a button, which every row has. */
export const showsOnCard = (prop: Property, value: PropertyValue | undefined): boolean => prop.type === "button" || hasValue(value);

/** The narrowest a gallery card gets at each size; the grid fits as many columns as that allows. */
export const CARD_MIN_WIDTH: Record<CardSize, number> = { small: 180, medium: 240, large: 320 };

export const CARD_SIZE_LABEL: Record<CardSize, string> = { small: "Small", medium: "Medium", large: "Large" };
