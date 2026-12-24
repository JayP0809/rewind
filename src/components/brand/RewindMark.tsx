import { REWIND_MARK_PATH } from "./mark";

/**
 * The mark beside the "Rewind" wordmark. Decorative on its own: the wordmark or the surrounding
 * control carries the name. The gaps are real holes, so whatever is behind shows through.
 */
export function RewindMark({ size = 26, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" focusable="false">
      <path fill="currentColor" fillRule="evenodd" d={REWIND_MARK_PATH} />
    </svg>
  );
}
