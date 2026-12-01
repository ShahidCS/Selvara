/* R24: a grid of document or evidence cards. Each card is the shared attachment card (components/kit/Attachment.tsx, WS2): a type badge
   from its extension, the name, a meta line, and View, Download and the surface's own actions. */
import type { ReactNode } from "react";

export const DocGrid = ({ children }: { children: ReactNode }) => <div className="doc-grid">{children}</div>;
