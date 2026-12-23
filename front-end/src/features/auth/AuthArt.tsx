/* The sign-in page's illustrations (decorative: hidden from assistive technology). Drawn from the design tokens, so they follow the theme and
   the workspace colour; no image files. */
const CARD = { fill: "var(--surface)", stroke: "var(--line-2)", strokeWidth: 1.5 } as const;
const BAR = "var(--surface-3)"; const WHITE = "var(--c-white)";
function Person({ cx, cy, color, k = 1 }: { cx: number; cy: number; color: string; k?: number }) {
  return (<><circle cx={cx} cy={cy - 6 * k} r={6.5 * k} stroke={color} strokeWidth={2.5} /><path d={`M${cx - 12 * k} ${cy + 14 * k}c${3 * k} ${-11 * k} ${21 * k} ${-11 * k} ${24 * k} 0`} stroke={color} strokeWidth={2.5} strokeLinecap="round" /></>);
}
const Frame = ({ children }: { children: React.ReactNode }) => <svg className="auth-art" viewBox="0 0 440 400" fill="none" aria-hidden="true" focusable="false">{children}</svg>;
const Ring = ({ x, y, size, r }: { x: number; y: number; size: number; r: number }) => <rect x={x} y={y} width={size} height={size} rx={r} stroke="var(--accent)" strokeWidth={2} opacity={0.45} />;
const Mark = ({ x, y, size, r }: { x: number; y: number; size: number; r: number }) => <rect x={x} y={y} width={size} height={size} rx={r} fill="var(--brand-mark)" />;

/** Sign-in: a checklist of controls, a chart and a shield. */
export function SignInArt() {
  return (
    <Frame>
      <Ring x={160} y={16} size={250} r={60} />
      <rect x={36} y={92} width={240} height={160} rx={18} {...CARD} />
      {[[132, 120], [172, 96], [212, 132]].map(([y, w]) => (
        <g key={y}><circle cx={72} cy={y} r={10} fill="var(--ok-bg)" stroke="var(--ok-ink)" strokeWidth={1.5} /><path d={`M67 ${y}l4 4 6-7`} stroke="var(--ok-ink)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" /><rect x={94} y={y - 5} width={w} height={10} rx={5} fill={BAR} /></g>
      ))}
      <rect x={156} y={176} width={250} height={196} rx={18} {...CARD} /><rect x={178} y={198} width={92} height={10} rx={5} fill={BAR} />
      {[[184, 58, 0.35], [230, 92, 0.6], [276, 74, 0.8], [322, 116, 1]].map(([x, h, o]) => <rect key={x} x={x} y={348 - h} width={30} height={h} rx={6} fill="var(--accent)" opacity={o} />)}
      <path d="M176 349h212" stroke="var(--line-2)" strokeWidth={1.5} strokeLinecap="round" />
      <circle cx={336} cy={124} r={46} fill="var(--btn-primary)" />
      <g transform="translate(310 98) scale(2.17)" stroke={WHITE} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" /><path d="M9 12l2 2 4-4" /></g>
      <Mark x={64} y={288} size={68} r={20} />
    </Frame>
  );
}
/** Invitation: an envelope and a new member joining a workspace. */
export function InviteArt() {
  return (
    <Frame>
      <Ring x={196} y={100} size={230} r={56} />
      <rect x={150} y={56} width={240} height={240} rx={56} {...CARD} />
      {[212, 270].map((cx) => <g key={cx}><circle cx={cx} cy={146} r={25} fill="var(--surface-2)" /><Person cx={cx} cy={146} color="var(--ink-2)" /></g>)}
      <circle cx={328} cy={146} r={25} stroke="var(--accent)" strokeWidth={2} strokeDasharray="5 5" /><path d="M328 137v18M319 146h18" stroke="var(--accent)" strokeWidth={2.5} strokeLinecap="round" />
      <rect x={200} y={204} width={140} height={10} rx={5} fill={BAR} /><rect x={225} y={226} width={90} height={10} rx={5} fill={BAR} />
      <path d="M114 304C240 312 384 272 337 172" stroke="var(--accent)" strokeWidth={2} strokeDasharray="6 7" strokeLinecap="round" />
      <circle cx={78} cy={304} r={36} fill="var(--btn-primary)" /><Person cx={78} cy={304} color={WHITE} k={1.35} />
      <rect x={28} y={84} width={116} height={80} rx={12} {...CARD} /><path d="M30 96l56 38 56-38" stroke="var(--line-2)" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      <Mark x={112} y={140} size={44} r={13} />
    </Frame>
  );
}
/** Request to join: a request card waiting for an admin's approval. */
export function JoinArt() {
  return (
    <Frame>
      <Ring x={150} y={30} size={250} r={60} />
      <rect x={62} y={84} width={310} height={236} rx={20} {...CARD} />
      <circle cx={114} cy={140} r={25} fill="var(--surface-2)" /><Person cx={114} cy={140} color="var(--ink-2)" />
      <rect x={154} y={124} width={130} height={10} rx={5} fill={BAR} /><rect x={154} y={146} width={90} height={10} rx={5} fill={BAR} />
      <path d="M86 196h262" stroke="var(--line)" strokeWidth={1.5} /><rect x={90} y={214} width={170} height={10} rx={5} fill={BAR} />
      <rect x={90} y={252} width={118} height={40} rx={20} fill="var(--btn-primary)" /><path d="M139 272l7 7 12-14" stroke={WHITE} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      <rect x={222} y={252} width={118} height={40} rx={20} stroke="var(--line-2)" strokeWidth={1.5} /><rect x={254} y={267} width={54} height={10} rx={5} fill={BAR} />
      <circle cx={364} cy={90} r={40} fill="var(--warn-bg)" stroke="var(--warn-ink)" strokeWidth={1.5} /><path d="M364 70v22l14 9" stroke="var(--warn-ink)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      <Mark x={30} y={284} size={64} r={19} />
    </Frame>
  );
}
