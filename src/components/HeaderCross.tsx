/** Decorative cross (Tabler Icons) for page headers. Place <HeaderCross />
 *  wherever it should appear; size and colour come from the props. */
export default function HeaderCross({ size = '2.5rem', className = '' }: { size?: string; className?: string }) {
  return <i className={`ti ti-cross block text-[var(--wine,#783645)] ${className}`} style={{ fontSize: size }} aria-hidden="true" />
}
