import { useState } from "react";
import { MapPin } from "lucide-react";
import { placeLabel } from "../../shared/place.ts";
import type { PlaceField } from "../form/FormView";
import { Popover, anchorOf, type Anchor } from "./cells";
import { PlacePicker } from "./PlacePicker";

/** A form's place question for someone signed in, who can search for one. (On the web it's a box to type in.) */
export const PlaceAnswer: PlaceField = ({ value, labelled, onChange }) => {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  return (
    <>
      <button type="button" {...labelled} className={`kf-input kf-place${value ? "" : " is-empty"}`} onClick={(e) => setAnchor(anchorOf(e.currentTarget))}>
        <MapPin size={16} />
        <span>{placeLabel(value) || "Search for a location"}</span>
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <PlacePicker value={value} onChange={(v) => onChange(typeof v === "string" ? v : "")} />
        </Popover>
      )}
    </>
  );
};
