import type { CSSProperties, Ref, SelectHTMLAttributes } from "react";

/** WS8 (owner decision D11): the kit's one native select. A real <select>, so the browser's keyboard, the screen reader's own announcement
 *  and the phone's native picker all stay, drawn the same everywhere:
 *  - the browser's arrow is replaced by the kit's chevron (the one `Listbox` draws), in a gutter at the end of the field that the text never
 *    enters: the chosen text is cut with an ellipsis before it;
 *  - the text is centred vertically at every size (the 44px touch height below 760px, the compact pager size, large text);
 *  - hover, focus and disabled come from the tokens (`--line-2`, `--muted`, `--accent`, `--surface-2`); in forced colours the chevron takes
 *    the system's text colour.
 *  The wrapper owns the size: `boxStyle` sizes it in a row (flex, width); `inline` lets it follow the chosen text (the pager); `compact` is the
 *  toolbar size. Name it with a <label htmlFor={id}> or `aria-label`, as any field. In dialogs, `SelectList` (the list that opens in the dialog's
 *  own flow) stays the choice; a list of many people to search through stays `AssigneePicker` (a search box above this select). */
export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "multiple" | "size"> & {
  ref?: Ref<HTMLSelectElement>;
  /** The toolbar and pager size (1.75rem high, smaller text). */
  compact?: boolean;
  /** As wide as the chosen text needs, instead of the whole row. */
  inline?: boolean;
  /** The wrapper's style: flex sizing or a fixed width in a row. `style` stays on the select itself. */
  boxStyle?: CSSProperties;
};

export function Select({ ref, className, compact, inline, boxStyle, ...rest }: SelectProps) {
  return (
    <span className={`sel${compact ? " sel-sm" : ""}${inline ? " sel-inline" : ""}`} style={boxStyle}>
      <select ref={ref} {...rest} className={`select${className ? " " + className : ""}`} />
      <svg className="sel-chev" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
    </span>
  );
}
